import fs from "node:fs";
import { dialog, shell, type BrowserWindow } from "electron";
import type {
  AgentProvider,
  ChromeCsvCommitInput,
  ChromeCsvPreviewInput,
  CodeReviewConfig,
  CredentialUpsertInput,
  IntegrationMode,
  PreferredLanguage,
  QuotaDisplayMode,
  SubagentGuardrailConfig,
  TailnetNodeUpsertInput,
  UsageBudgetSettings,
} from "../../shared/types.js";
import type { ConductorController } from "../conductor-controller.js";
import {
  normalizePathForOsShell,
  resolveExistingPathWithLineSuffixFallback,
} from "../platform.js";
import type { IpcMainHandleLike } from "../project-files.js";

export interface ConductorCoreIpcContext {
  getController: () => ConductorController | null;
  getMainWindow: () => BrowserWindow | null;
  resolveFallbackFilePathOrUrl: (pathOrUrl: string) => string;
  /** Optional dialog override for unit tests */
  showOpenDialog?: (
    window: BrowserWindow,
    options: Electron.OpenDialogOptions,
  ) => Promise<Electron.OpenDialogReturnValue>;
}

export function registerConductorCoreIpcHandlers(
  ipcMain: IpcMainHandleLike,
  ctx: ConductorCoreIpcContext,
): void {
  const { getController, getMainWindow, resolveFallbackFilePathOrUrl } = ctx;

  ipcMain.handle("conductor:getSnapshot", () => getController()?.getActiveDesktopSnapshot());
  ipcMain.handle("conductor:reconnect", () => {
    const controller = getController();
    if (controller?.isRemoteTailnetActive()) {
      return controller.getTailnetManager().reconnectActiveNode().then(() => undefined);
    }
    return controller?.start();
  });
  ipcMain.handle("conductor:setChatProvider", (_e, provider: AgentProvider) =>
    getController()?.setChatProvider(provider),
  );
  ipcMain.handle("conductor:setWorkerProvider", (_e, provider: AgentProvider) =>
    getController()?.setWorkerProvider(provider),
  );
  ipcMain.handle("conductor:setChatModel", (_e, model: string, effort?: string) =>
    getController()?.setChatModel(model, effort),
  );
  ipcMain.handle("conductor:setWorkerModel", (_e, model: string, effort?: string) =>
    getController()?.setWorkerModel(model, effort),
  );
  ipcMain.handle("conductor:dismissError", () => {
    const controller = getController();
    if (controller?.isRemoteTailnetActive()) {
      controller.getTailnetManager().dismissConnectionError();
    }
    return controller?.dismissError();
  });
  ipcMain.handle(
    "conductor:setLayout",
    (_e, patch: { showTaskSidebar?: boolean; showBrowserPane?: boolean }) =>
      getController()?.setLayout(patch),
  );

  ipcMain.handle("conductor:addProjectDialog", async () => {
    const mainWindow = getMainWindow();
    if (!mainWindow || !getController()) return [];
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "プロジェクトフォルダを追加",
      properties: ["openDirectory", "multiSelections"],
      buttonLabel: "追加",
    });
    if (res.canceled) return [];
    const activeController = getController();
    if (!activeController) return [];
    return res.filePaths
      .map((p) => activeController.registerProject(p))
      .filter((p): p is NonNullable<typeof p> => Boolean(p));
  });

  ipcMain.handle("conductor:scanDirectoryDialog", async () => {
    const mainWindow = getMainWindow();
    if (!mainWindow || !getController()) return [];
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "配下のプロジェクトを一括スキャンする親ディレクトリを選択",
      properties: ["openDirectory", "multiSelections"],
      buttonLabel: "配下を一括追加",
    });
    if (res.canceled) return [];
    const activeController = getController();
    if (!activeController) return [];
    return res.filePaths.flatMap((dir) => activeController.scanDirectoryAndRegisterProjects(dir));
  });

  ipcMain.handle("conductor:rescanProjects", () => getController()?.rescanAllProjects());
  ipcMain.handle("conductor:removeProject", (_e, projectId: string) =>
    getController()?.removeProject(projectId),
  );
  ipcMain.handle("conductor:openPathInFinder", (_e, targetPath: string) => {
    if (typeof targetPath !== "string") return;
    const resolvedTarget = resolveFallbackFilePathOrUrl(targetPath);
    const normalized = resolveExistingPathWithLineSuffixFallback(
      normalizePathForOsShell(resolvedTarget),
    );
    if (normalized) {
      shell.showItemInFolder(normalized);
    }
  });
  ipcMain.handle("conductor:openPathInDefaultApp", async (_e, targetPath: string) => {
    if (typeof targetPath !== "string" || !targetPath.trim()) {
      return { ok: false, error: "File path is empty" };
    }
    const resolvedTarget = resolveFallbackFilePathOrUrl(targetPath);
    const normalized = resolveExistingPathWithLineSuffixFallback(
      normalizePathForOsShell(resolvedTarget),
    );
    if (!normalized) {
      return { ok: false, error: "Invalid file path" };
    }
    if (!fs.existsSync(normalized)) {
      return { ok: false, error: `File not found: ${normalized}` };
    }
    try {
      const errMsg = await shell.openPath(normalized);
      if (errMsg && errMsg.trim()) {
        return { ok: false, error: errMsg.trim() };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle("conductor:setDefaultIntegrationMode", (_e, mode: IntegrationMode) =>
    getController()?.setDefaultIntegrationMode(mode),
  );
  ipcMain.handle("conductor:setAutoLandOnComplete", (_e, enabled: boolean) =>
    getController()?.setAutoLandOnComplete(Boolean(enabled)),
  );
  ipcMain.handle(
    "conductor:setProjectIntegrationMode",
    (_e, projectId: string, mode: IntegrationMode | null) =>
      getController()?.setProjectIntegrationMode(projectId, mode),
  );
  ipcMain.handle("conductor:setPreferredLanguage", (_e, language: PreferredLanguage) =>
    getController()?.setPreferredLanguage(language),
  );
  ipcMain.handle("conductor:setRemoteAccessEnabled", (_e, enabled: boolean) =>
    getController()?.setRemoteAccessEnabled(Boolean(enabled)),
  );
  ipcMain.handle("conductor:setRemoteAccessPort", (_e, port: number) =>
    getController()?.setRemoteAccessPort(Number(port)),
  );
  ipcMain.handle("conductor:regenerateRemoteAccessToken", () =>
    getController()?.regenerateRemoteAccessToken(),
  );
  ipcMain.handle("conductor:refreshRemoteAccessStatus", () =>
    getController()?.refreshRemoteAccessStatusAsync(),
  );
  ipcMain.handle("conductor:getTailnetState", () => getController()?.getTailnetState());
  ipcMain.handle("conductor:upsertTailnetNode", (_e, input: TailnetNodeUpsertInput) =>
    getController()?.upsertTailnetNode(input),
  );
  ipcMain.handle("conductor:removeTailnetNode", (_e, nodeId: string) =>
    getController()?.removeTailnetNode(nodeId),
  );
  ipcMain.handle("conductor:selectTailnetNode", (_e, nodeId: string) =>
    getController()?.selectTailnetNode(nodeId),
  );
  ipcMain.handle("conductor:checkTailnetNodeHealth", (_e, nodeId: string) =>
    getController()?.checkTailnetNodeHealth(nodeId),
  );
  ipcMain.handle("conductor:checkAllTailnetNodesHealth", () =>
    getController()?.checkAllTailnetNodesHealth(),
  );
  ipcMain.handle("conductor:discoverTailnetPeers", () =>
    getController()?.discoverTailnetPeersAsync(),
  );
  ipcMain.handle("conductor:clearUsageRecords", () => getController()?.clearUsageRecords());
  ipcMain.handle("conductor:setUsageBudgets", (_e, budgets: UsageBudgetSettings) =>
    getController()?.setUsageBudgets(budgets),
  );
  ipcMain.handle("conductor:setQuotaDisplayMode", (_e, mode: QuotaDisplayMode) =>
    getController()?.setQuotaDisplayMode(mode),
  );
  ipcMain.handle(
    "conductor:refreshProviderQuotas",
    () => getController()?.refreshProviderQuotas() ?? {},
  );
  ipcMain.handle(
    "conductor:setSubagentGuardrails",
    (_e, config: Partial<SubagentGuardrailConfig>) =>
      getController()?.setSubagentGuardrails(config),
  );
  ipcMain.handle(
    "conductor:setCodeReviewConfig",
    (_e, patch: Partial<CodeReviewConfig>) =>
      getController()?.setCodeReviewConfig(patch),
  );
  ipcMain.handle(
    "conductor:setProjectReviewConfig",
    (_e, projectId: string, config: Partial<CodeReviewConfig> | null) =>
      getController()?.setProjectReviewConfig(projectId, config),
  );
  ipcMain.handle("conductor:getCredentials", () => getController()?.getCredentials());
  ipcMain.handle("conductor:upsertCredential", (_e, input: CredentialUpsertInput) =>
    getController()?.upsertCredential(input),
  );
  ipcMain.handle("conductor:deleteCredential", (_e, credentialId: string) =>
    getController()?.deleteCredential(credentialId),
  );
  ipcMain.handle("conductor:pickAndPreviewChromeCsv", async () => {
    const mainWindow = getMainWindow();
    const activeController = getController();
    if (!mainWindow || !activeController) {
      return { ok: false, error: "Window or controller is not ready." };
    }
    const openDialog =
      ctx.showOpenDialog ??
      ((win: BrowserWindow, opts: Electron.OpenDialogOptions) =>
        dialog.showOpenDialog(win, opts));
    const res = await openDialog(mainWindow, {
      title: "Chrome パスワード CSV を選択",
      properties: ["openFile"],
      filters: [{ name: "CSV", extensions: ["csv"] }],
      buttonLabel: "読み込む",
    });
    if (res.canceled || res.filePaths.length === 0) {
      return { ok: true, canceled: true };
    }
    return activeController.previewChromeCsvImport({ filePath: res.filePaths[0] });
  });
  ipcMain.handle("conductor:previewChromeCsv", (_e, input: ChromeCsvPreviewInput) =>
    getController()?.previewChromeCsvImport(input ?? {}) ?? {
      ok: false,
      error: "Controller is not ready.",
    },
  );
  ipcMain.handle("conductor:commitChromeCsvImport", (_e, input: ChromeCsvCommitInput) =>
    getController()?.commitChromeCsvImport(input) ?? {
      ok: false,
      error: "Controller is not ready.",
      selectedSiteCount: 0,
      createdCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      importedKeys: [],
      updatedKeys: [],
      skippedKeys: [],
      errors: [],
    },
  );
  ipcMain.handle("conductor:cancelChromeCsvImport", (_e, sessionId: string) =>
    getController()?.cancelChromeCsvImport(sessionId) ?? { ok: true },
  );
  ipcMain.handle("conductor:getPasskeys", () => getController()?.getPasskeys());
  ipcMain.handle("conductor:setPasskeyAutoRespond", (_e, enabled: boolean) =>
    getController()?.setPasskeyAutoRespond(Boolean(enabled)),
  );
  ipcMain.handle("conductor:deletePasskey", (_e, passkeyId: string) =>
    getController()?.deletePasskey(passkeyId),
  );
}
