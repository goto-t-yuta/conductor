import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { registerProjectFileTreeIpcHandlers } from "../src/main/project-files.js";
import {
  formatFileTreeIpcError,
  PROJECT_FILE_TREE_IPC_CHANNELS,
  type ListDirectoryResult,
  type TextFileReadResult,
} from "../src/shared/file-tree.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const KNOWN_CHANNEL_CONSTANTS: Record<string, string> = {
  "PROJECT_FILE_TREE_IPC_CHANNELS.listDir": PROJECT_FILE_TREE_IPC_CHANNELS.listDir,
  "PROJECT_FILE_TREE_IPC_CHANNELS.readTextFile": PROJECT_FILE_TREE_IPC_CHANNELS.readTextFile,
};

function parseSourceFile(relPath: string): ts.SourceFile {
  const fullPath = path.join(repoRoot, relPath);
  const content = fs.readFileSync(fullPath, "utf8");
  return ts.createSourceFile(fullPath, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function listMainIpcModulePaths(): string[] {
  const ipcDir = path.join(repoRoot, "src/main/ipc");
  if (!fs.existsSync(ipcDir)) return [];
  return fs
    .readdirSync(ipcDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts"))
    .map((entry) => path.posix.join("src/main/ipc", entry.name))
    .sort();
}

function resolveChannelExpr(expr: ts.Expression | undefined, sf: ts.SourceFile): string | null {
  if (!expr) return null;
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text;
  }
  const text = expr.getText(sf).trim();
  if (text in KNOWN_CHANNEL_CONSTANTS) {
    return KNOWN_CHANNEL_CONSTANTS[text];
  }
  return null;
}

function collectCallChannels(
  sf: ts.SourceFile,
  matcher: (calleeText: string) => boolean,
): string[] {
  const channels: string[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const calleeText = node.expression.getText(sf).trim();
      if (matcher(calleeText)) {
        const channel = resolveChannelExpr(node.arguments[0], sf);
        if (!channel) {
          throw new Error(
            `Could not statically resolve IPC channel argument in ${sf.fileName}: ${node.getText(sf)}`,
          );
        }
        channels.push(channel);
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return channels;
}

describe("IPC handler registration & preload channel parity", () => {
  it("registers fs:list-dir and fs:read-text-file via registerProjectFileTreeIpcHandlers and executes end-to-end", async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();

    registerProjectFileTreeIpcHandlers({
      handle: (channel, listener) => {
        expect(handlers.has(channel)).toBe(false);
        handlers.set(channel, listener);
      },
    });

    expect(Array.from(handlers.keys()).sort()).toEqual(["fs:list-dir", "fs:read-text-file"]);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-ipc-fs-"));
    try {
      fs.mkdirSync(path.join(tmpRoot, "src"));
      const filePath = path.join(tmpRoot, "src", "hello.ts");
      fs.writeFileSync(filePath, "export const answer = 42;\n", "utf8");

      const listHandler = handlers.get("fs:list-dir")!;
      const listResult = (await listHandler({}, tmpRoot, {
        rootPath: tmpRoot,
      })) as ListDirectoryResult;
      expect(listResult.ok).toBe(true);
      expect(listResult.entries?.map((e) => e.name)).toEqual(["src"]);

      const readHandler = handlers.get("fs:read-text-file")!;
      const readResult = (await readHandler({}, filePath, {
        rootPath: tmpRoot,
      })) as TextFileReadResult;
      expect(readResult.ok).toBe(true);
      expect(readResult.document?.fileName).toBe("hello.ts");
      expect(readResult.document?.content).toBe("export const answer = 42;\n");
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("maintains 100% channel parity between src/preload/index.ts and main IPC modules with no duplicates", () => {
    const mainSf = parseSourceFile("src/main/index.ts");
    const appMenuSf = parseSourceFile("src/main/app-menu.ts");
    const ipcModulePaths = listMainIpcModulePaths();
    expect(ipcModulePaths.length).toBeGreaterThan(0);
    const ipcModuleSfs = ipcModulePaths.map((relPath) => parseSourceFile(relPath));
    const preloadSf = parseSourceFile("src/preload/index.ts");

    // Collect ipcMain.handle(...) registrations across src/main/index.ts and src/main/ipc/*.ts
    const directMainHandles = [mainSf, ...ipcModuleSfs].flatMap((sf) =>
      collectCallChannels(sf, (callee) => callee === "ipcMain.handle"),
    );

    // Verify all domain IPC registrars & file-tree registrar are invoked inside registerIpcHandlers()
    const requiredRegistrations = [
      "registerConductorCoreIpcHandlers(ipcMain",
      "registerChatAndVoiceIpcHandlers(ipcMain",
      "registerTaskAndInboxIpcHandlers(ipcMain",
      "registerWorkspaceToolsIpcHandlers(ipcMain",
      "registerProjectFileTreeIpcHandlers(ipcMain)",
    ];
    let registerIpcBody = "";
    let registerIpcCalledBeforeCreateWindow = false;

    const visitMain = (node: ts.Node): void => {
      if (ts.isFunctionDeclaration(node) && node.name?.text === "registerIpcHandlers") {
        registerIpcBody = node.getText(mainSf);
      }
      if (
        ts.isCallExpression(node) &&
        node.expression.getText(mainSf).includes("app.whenReady().then")
      ) {
        const blockText = node.getText(mainSf);
        const registerPos = blockText.indexOf("registerIpcHandlers()");
        const createWindowPos = blockText.indexOf("createWindow()");
        registerIpcCalledBeforeCreateWindow =
          registerPos !== -1 && createWindowPos !== -1 && registerPos < createWindowPos;
      }
      ts.forEachChild(node, visitMain);
    };
    visitMain(mainSf);

    for (const registrationCall of requiredRegistrations) {
      expect(registerIpcBody).toContain(registrationCall);
    }
    expect(registerIpcCalledBeforeCreateWindow).toBe(true);

    // Collect runtime-registered file-tree channels from registerProjectFileTreeIpcHandlers
    const fileTreeHandles: string[] = [];
    registerProjectFileTreeIpcHandlers({
      handle: (channel) => {
        fileTreeHandles.push(channel);
      },
    });

    const allMainHandles = [...directMainHandles, ...fileTreeHandles];
    const preloadInvokes = collectCallChannels(
      preloadSf,
      (callee) => callee === "ipcRenderer.invoke",
    );

    // No duplicate ipcMain.handle registrations (duplicates throw at runtime in Electron)
    const mainDuplicates = allMainHandles.filter((ch, idx) => allMainHandles.indexOf(ch) !== idx);
    expect(mainDuplicates).toEqual([]);

    // Explicit guard for file tree, markdown write & terminal channels
    expect(allMainHandles).toContain("fs:list-dir");
    expect(allMainHandles).toContain("fs:read-text-file");
    expect(allMainHandles).toContain("markdown:write-file");
    expect(allMainHandles).toContain("terminal:create");
    expect(allMainHandles).toContain("terminal:write");
    expect(allMainHandles).toContain("terminal:resize");
    expect(allMainHandles).toContain("terminal:close");
    expect(allMainHandles).toContain("updater:getState");
    expect(allMainHandles).toContain("updater:check");
    expect(allMainHandles).toContain("updater:downloadAndOpen");
    expect(allMainHandles).toContain("updater:installAndRestart");
    expect(allMainHandles).toContain("updater:setApplyOnQuit");
    expect(allMainHandles).toContain("updater:openReleasePage");
    expect(allMainHandles).toContain("conductor:getTailnetState");
    expect(allMainHandles).toContain("conductor:upsertTailnetNode");
    expect(allMainHandles).toContain("conductor:removeTailnetNode");
    expect(allMainHandles).toContain("conductor:selectTailnetNode");
    expect(allMainHandles).toContain("conductor:checkTailnetNodeHealth");
    expect(allMainHandles).toContain("conductor:checkAllTailnetNodesHealth");
    expect(allMainHandles).toContain("conductor:discoverTailnetPeers");
    expect(allMainHandles).toContain("conductor:getCredentials");
    expect(allMainHandles).toContain("conductor:upsertCredential");
    expect(allMainHandles).toContain("conductor:deleteCredential");
    expect(allMainHandles).toContain("conductor:pickAndPreviewChromeCsv");
    expect(allMainHandles).toContain("conductor:previewChromeCsv");
    expect(allMainHandles).toContain("conductor:commitChromeCsvImport");
    expect(allMainHandles).toContain("conductor:cancelChromeCsvImport");
    expect(allMainHandles).toContain("conductor:getPasskeys");
    expect(allMainHandles).toContain("conductor:setPasskeyAutoRespond");
    expect(allMainHandles).toContain("conductor:deletePasskey");
    expect(allMainHandles).toContain("browser:autofillCredential");
    expect(allMainHandles).toContain("browser:getAutofillState");
    expect(allMainHandles).toContain("browser:getCredentialSavePrompt");
    expect(allMainHandles).toContain("browser:saveCredentialPrompt");
    expect(allMainHandles).toContain("browser:dismissCredentialSavePrompt");
    expect(allMainHandles).toContain("browser:neverSaveCredentialSite");
    expect(allMainHandles).toContain("browser:revealPendingSavePassword");
    expect(allMainHandles).toContain("conductor:openExternalUrl");
    expect(allMainHandles).toContain("conductor:listInboxItems");
    expect(allMainHandles).toContain("conductor:upsertInboxItem");
    expect(allMainHandles).toContain("conductor:updateInboxItem");
    expect(allMainHandles).toContain("conductor:deleteInboxItem");
    expect(allMainHandles).toContain("conductor:convertInboxItemToTask");
    expect(allMainHandles).toContain("conductor:listScheduledJobs");
    expect(allMainHandles).toContain("conductor:upsertScheduledJob");
    expect(allMainHandles).toContain("conductor:deleteScheduledJob");
    expect(allMainHandles).toContain("conductor:toggleScheduledJob");
    expect(allMainHandles).toContain("conductor:runScheduledJobNow");
    expect(allMainHandles).toContain("conductor:cancelScheduledJob");
    expect(preloadInvokes).toContain("fs:list-dir");
    expect(preloadInvokes).toContain("fs:read-text-file");
    expect(preloadInvokes).toContain("markdown:write-file");
    expect(preloadInvokes).toContain("terminal:create");
    expect(preloadInvokes).toContain("terminal:write");
    expect(preloadInvokes).toContain("terminal:resize");
    expect(preloadInvokes).toContain("terminal:close");

    // Exact 1:1 parity between preload ipcRenderer.invoke and main ipcMain.handle
    const mainSet = new Set(allMainHandles);
    const preloadSet = new Set(preloadInvokes);
    const missingInMain = [...preloadSet].filter((ch) => !mainSet.has(ch));
    const unusedInPreload = [...mainSet].filter((ch) => !preloadSet.has(ch));

    expect(missingInMain).toEqual([]);
    expect(unusedInPreload).toEqual([]);

    // Main -> Renderer push event channel parity
    const mainEvents = new Set(
      [mainSf, appMenuSf, ...ipcModuleSfs].flatMap((sf) =>
        collectCallChannels(
          sf,
          (callee) => callee === "sendToRenderer" || callee.endsWith(".sendToRenderer"),
        ),
      ),
    );
    const preloadOnEvents = new Set(
      collectCallChannels(preloadSf, (callee) => callee === "ipcRenderer.on"),
    );
    const preloadOffEvents = new Set(
      collectCallChannels(preloadSf, (callee) => callee === "ipcRenderer.off"),
    );

    expect([...preloadOnEvents].sort()).toEqual([...mainEvents].sort());
    expect([...preloadOffEvents].sort()).toEqual([...preloadOnEvents].sort());
    expect(mainEvents.has("terminal:data")).toBe(true);
    expect(mainEvents.has("terminal:exit")).toBe(true);
    expect(mainEvents.has("updater:stateChanged")).toBe(true);
    expect(mainEvents.has("browser:autofillState")).toBe(true);
    expect(mainEvents.has("browser:credentialSavePrompt")).toBe(true);
  });

  it("formats stale main-process IPC handler errors with a restart guidance message", () => {
    const staleErr = new Error(
      "Error invoking remote method 'fs:list-dir': Error: No handler registered for 'fs:list-dir'",
    );
    const formatted = formatFileTreeIpcError(staleErr, "fallback");
    expect(formatted).toContain("fs:list-dir");
    expect(formatted).toContain("再起動");

    expect(formatFileTreeIpcError(new Error("EACCES: permission denied"), "fallback")).toBe(
      "EACCES: permission denied",
    );
    expect(formatFileTreeIpcError(null, "fallback")).toBe("fallback");
  });
});
