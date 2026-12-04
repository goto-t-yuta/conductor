import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ensureCompatMp4ForVideo,
  handleConductorMediaRequest,
  inspectLocalVideoFile,
  shouldAutoTranscodeVideoForUserAgent,
} from "../src/main/media-viewer.js";
import {
  inspectAndReadRemoteFile,
  parseLineRangeHash,
} from "../src/main/remote-file-viewer.js";
import {
  RemoteBridgeServer,
  type RemoteBridgeController,
} from "../src/main/remote-server.js";
import type { AppSnapshot } from "../src/shared/types.js";

const T119_WEBM_PATH =
  "/Users/yutagoto/.gemini/antigravity-cli/brain/850f41ec-a133-45f7-9279-495111e367f9/screenshots/pc-action-demo.webm";

const tempDirs: string[] = [];
const activeServers: RemoteBridgeServer[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createMockController(snapshotOverrides: Partial<AppSnapshot> = {}): RemoteBridgeController {
  const snapshot = {
    projects: [],
    scanRoots: [],
    tasks: [],
    messages: [],
    activeChatSessionId: "sess-1",
    chatSessions: [],
    browserTabs: [],
    activeBrowserTabId: null,
    isPickingElement: false,
    showTaskSidebar: true,
    showBrowserPane: false,
    isConnected: true,
    connectionStatus: "Ready",
    activeResponderCount: 0,
    providers: {} as AppSnapshot["providers"],
    chatProvider: "codex",
    workerProvider: "codex",
    models: [],
    chatModel: null,
    chatEffort: null,
    workerModel: null,
    workerEffort: null,
    defaultIntegrationMode: "feature-branch",
    autoLandOnComplete: false,
    preferredLanguage: "ja",
    lastErrorBanner: null,
    ...snapshotOverrides,
  } as AppSnapshot;
  return {
    getSnapshot: () => snapshot,
    sendMessage: async () => {},
    stopMessage: async () => {},
    stopAllResponders: async () => {},
    startFreshChat: async () => {},
    updateTaskStatus: () => ({ ok: true }),
    stopTaskWorker: async () => {},
    landTask: async () => ({ ok: true, mode: "feature-branch", action: "landed", message: "ok" }),
    getTaskGitStatus: () => null,
    getTaskWorktreeStatus: () => null,
  };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.stop();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe("WebM H.264 MP4 compatibility transcoding & mobile streaming", () => {
  it("detects iOS/Safari User-Agents that require WebM -> MP4 transcoding", () => {
    expect(
      shouldAutoTranscodeVideoForUserAgent(
        "/tmp/demo.webm",
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      ),
    ).toBe(true);
    expect(
      shouldAutoTranscodeVideoForUserAgent(
        "/tmp/demo.webm",
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
      ),
    ).toBe(true);
    expect(
      shouldAutoTranscodeVideoForUserAgent(
        "/tmp/demo.webm",
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36",
      ),
    ).toBe(false);
    expect(
      shouldAutoTranscodeVideoForUserAgent(
        "/tmp/demo.mp4",
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1",
      ),
    ).toBe(false);
  });

  it("transcodes real T119 pc-action-demo.webm to cached H.264 MP4 and streams Range 206 with Bearer, iOS Safari auto-transcode, and mediaSig", async () => {
    if (!fs.existsSync(T119_WEBM_PATH)) {
      return;
    }

    const inspected = inspectLocalVideoFile(T119_WEBM_PATH);
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) return;

    const cacheDir = makeTempDir("conductor-vid-cache-");
    const first = await ensureCompatMp4ForVideo(inspected, { cacheDir });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.cached).toBe(false);
    expect(first.mimeType).toBe("video/mp4");
    expect(first.sizeBytes).toBeGreaterThan(10_000);

    // Second call hits disk cache immediately
    const second = await ensureCompatMp4ForVideo(inspected, { cacheDir });
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.cached).toBe(true);
      expect(second.filePath).toBe(first.filePath);
    }

    // Desktop Electron protocol handler serves raw WebM with 206 Partial Content
    const desktopReq = new Request(
      `conductor-media://local/video?path=${encodeURIComponent(T119_WEBM_PATH)}`,
      { headers: { Range: "bytes=0-1023" } },
    );
    const desktopRes = await handleConductorMediaRequest(desktopReq);
    expect(desktopRes.status).toBe(206);
    expect(desktopRes.headers.get("content-type")).toBe("video/webm");
    expect(desktopRes.headers.get("accept-ranges")).toBe("bytes");
    expect((await desktopRes.arrayBuffer()).byteLength).toBe(1024);

    // RemoteBridgeServer tests
    const srv = new RemoteBridgeServer(createMockController(), {
      host: "127.0.0.1",
      port: 0,
      token: "t119-video-token-123456",
      detectNetwork: () => ({ tailscaleIp: null, magicDnsName: null, lanIp: "127.0.0.1" }),
    });
    activeServers.push(srv);
    await srv.start();
    const baseUrl = `http://127.0.0.1:${srv.getPort()}`;
    const authHeaders = { Authorization: "Bearer t119-video-token-123456" };

    // 1. Explicit ?format=mp4 returns H.264 MP4 with Range 206
    const mp4Full = await fetch(
      `${baseUrl}/api/media/video?path=${encodeURIComponent(T119_WEBM_PATH)}&format=mp4`,
      { headers: authHeaders },
    );
    expect(mp4Full.status).toBe(200);
    expect(mp4Full.headers.get("content-type")).toBe("video/mp4");
    expect(mp4Full.headers.get("x-conductor-transcoded")).toBe("h264-mp4");
    expect(mp4Full.headers.get("accept-ranges")).toBe("bytes");
    expect(mp4Full.headers.get("content-security-policy")).not.toContain("sandbox");
    const mp4Buf = Buffer.from(await mp4Full.arrayBuffer());
    // Valid MP4 header contains 'ftyp' at byte offset 4
    expect(mp4Buf.subarray(4, 8).toString("ascii")).toBe("ftyp");

    const mp4Range = await fetch(
      `${baseUrl}/api/media/video?path=${encodeURIComponent(T119_WEBM_PATH)}&format=mp4`,
      { headers: { ...authHeaders, Range: "bytes=0-1023" } },
    );
    expect(mp4Range.status).toBe(206);
    expect(mp4Range.headers.get("content-type")).toBe("video/mp4");
    expect(mp4Range.headers.get("content-range")).toBe(`bytes 0-1023/${mp4Buf.length}`);
    expect(Buffer.from(await mp4Range.arrayBuffer()).equals(mp4Buf.subarray(0, 1024))).toBe(true);

    // 2. Auto-transcodes .webm for iOS Safari User-Agent even without ?format=mp4
    const safariRange = await fetch(
      `${baseUrl}/api/media/video?path=${encodeURIComponent(T119_WEBM_PATH)}`,
      {
        headers: {
          ...authHeaders,
          "User-Agent":
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
          Range: "bytes=0-1",
        },
      },
    );
    expect(safariRange.status).toBe(206);
    expect(safariRange.headers.get("content-type")).toBe("video/mp4");
    expect(safariRange.headers.get("x-conductor-transcoded")).toBe("h264-mp4");
    expect((await safariRange.arrayBuffer()).byteLength).toBe(2);

    // 3. mediaSig returned by POST /api/media/session authorizes Range requests without cookies,
    //    while raw ?token=... stays 401 and token rotation immediately invalidates mediaSig
    const sessionRes = await fetch(`${baseUrl}/api/media/session`, {
      method: "POST",
      headers: authHeaders,
    });
    expect(sessionRes.status).toBe(200);
    const sessionJson = (await sessionRes.json()) as { ok: boolean; mediaSig?: string };
    expect(sessionJson.ok).toBe(true);
    expect(typeof sessionJson.mediaSig).toBe("string");
    expect(sessionJson.mediaSig!.length).toBeGreaterThan(16);

    const sigVideo = await fetch(
      `${baseUrl}/api/media/video?path=${encodeURIComponent(T119_WEBM_PATH)}&format=mp4&sig=${encodeURIComponent(sessionJson.mediaSig!)}`,
      { headers: { Range: "bytes=0-255" } },
    );
    expect(sigVideo.status).toBe(206);
    expect(sigVideo.headers.get("content-type")).toBe("video/mp4");

    const rawTokenVideo = await fetch(
      `${baseUrl}/api/media/video?path=${encodeURIComponent(T119_WEBM_PATH)}&token=t119-video-token-123456`,
    );
    expect(rawTokenVideo.status).toBe(401);

    // Rotating token invalidates previous mediaSig
    srv.setToken("rotated-t119-token-999999");
    const staleSigVideo = await fetch(
      `${baseUrl}/api/media/video?path=${encodeURIComponent(T119_WEBM_PATH)}&format=mp4&sig=${encodeURIComponent(sessionJson.mediaSig!)}`,
    );
    expect(staleSigVideo.status).toBe(401);
  });
});

describe("Remote local file viewer API (/api/media/file) & security guards", () => {
  it("parses #L10, #L10-L25, and #10-20 hash fragments cleanly", () => {
    expect(parseLineRangeHash("#L10")).toEqual({ startLine: 10, endLine: 10, hash: "L10" });
    expect(parseLineRangeHash("#L10-L25")).toEqual({ startLine: 10, endLine: 25, hash: "L10-L25" });
    expect(parseLineRangeHash("#L5-12")).toEqual({ startLine: 5, endLine: 12, hash: "L5-12" });
    expect(parseLineRangeHash("#overview")).toEqual({ startLine: null, endLine: null, hash: "overview" });
  });

  it("blocks path traversal, symlinks escaping base, sensitive home dirs, and outside-root absolute paths", () => {
    const fakeHome = makeTempDir("conductor-fake-home-");
    const repoDir = path.join(fakeHome, "repo");
    const outsideDir = path.join(fakeHome, "outside");
    const sshDir = path.join(fakeHome, ".ssh");
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.mkdirSync(sshDir, { recursive: true });

    const insideFile = path.join(repoDir, "src.ts");
    const outsideFile = path.join(outsideDir, "secret.txt");
    const sshKey = path.join(sshDir, "id_rsa");
    const escapeSymlink = path.join(repoDir, "escape.txt");
    fs.writeFileSync(insideFile, "export const x = 1;\n");
    fs.writeFileSync(outsideFile, "TOP_SECRET");
    fs.writeFileSync(sshKey, "PRIVATE KEY");
    fs.symlinkSync(outsideFile, escapeSymlink);

    // Allowed relative inside base
    const okRel = inspectAndReadRemoteFile("./src.ts#L1", {
      baseFilePath: path.join(repoDir, "__task_report__.md"),
      homeDir: fakeHome,
      tmpDir: path.join(fakeHome, "tmp"),
    });
    expect(okRel.ok).toBe(true);
    if (okRel.ok) {
      expect(okRel.kind).toBe("code");
      expect(okRel.language).toBe("TypeScript");
      expect(okRel.startLine).toBe(1);
    }

    // Blocked relative traversal escaping base
    const traversal = inspectAndReadRemoteFile("../outside/secret.txt", {
      baseFilePath: path.join(repoDir, "__task_report__.md"),
      homeDir: fakeHome,
      tmpDir: path.join(fakeHome, "tmp"),
    });
    expect(traversal.ok).toBe(false);
    if (!traversal.ok) expect(traversal.errorCode).toBe("forbidden");

    // Blocked symlink escaping base
    const symlinkEscape = inspectAndReadRemoteFile("./escape.txt", {
      baseFilePath: path.join(repoDir, "__task_report__.md"),
      homeDir: fakeHome,
      tmpDir: path.join(fakeHome, "tmp"),
    });
    expect(symlinkEscape.ok).toBe(false);
    if (!symlinkEscape.ok) expect(symlinkEscape.errorCode).toBe("forbidden");

    // Blocked sensitive ~/.ssh file
    const sshRead = inspectAndReadRemoteFile(sshKey, {
      homeDir: fakeHome,
      tmpDir: path.join(fakeHome, "tmp"),
    });
    expect(sshRead.ok).toBe(false);
    if (!sshRead.ok) expect(sshRead.errorCode).toBe("forbidden");

    // Blocked /etc/hosts outside home/tmp/allowedRoots
    if (fs.existsSync("/etc/hosts")) {
      const etcRead = inspectAndReadRemoteFile("/etc/hosts", {
        homeDir: fakeHome,
        tmpDir: path.join(fakeHome, "tmp"),
      });
      expect(etcRead.ok).toBe(false);
      if (!etcRead.ok) expect(etcRead.errorCode).toBe("forbidden");
    }
  });

  it("serves code, markdown, image, video, and binary metadata via GET /api/media/file with strict Bearer auth", async () => {
    const tmpDir = makeTempDir("conductor-remote-file-api-");
    const tsFile = path.join(tmpDir, "App.tsx");
    const mdFile = path.join(tmpDir, "README.md");
    const imgFile = path.join(tmpDir, "shot.png");
    const binFile = path.join(tmpDir, "blob.bin");
    fs.writeFileSync(tsFile, "import React from 'react';\nexport const App = () => <div />;\n");
    fs.writeFileSync(mdFile, "# Hello\n\nSee [App](./App.tsx#L2).\n");
    fs.writeFileSync(imgFile, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    fs.writeFileSync(binFile, Buffer.from([0x00, 0x01, 0x02, 0x03, 0x00]));

    const srv = new RemoteBridgeServer(
      createMockController({
        projects: [
          {
            id: "p1",
            name: "demo",
            path: tmpDir,
            colorHex: "#6366F1",
            gitBranch: "main",
            addedAt: "2026-11-29T00:00:00Z",
          },
        ],
      }),
      {
        host: "127.0.0.1",
        port: 0,
        token: "file-api-token-123456",
        detectNetwork: () => ({ tailscaleIp: null, magicDnsName: null, lanIp: "127.0.0.1" }),
      },
    );
    activeServers.push(srv);
    await srv.start();
    const baseUrl = `http://127.0.0.1:${srv.getPort()}`;
    const authHeaders = { Authorization: "Bearer file-api-token-123456" };

    // 1. Auth guards: no auth, query token, media cookie, and mediaSig MUST all be rejected on /api/media/file
    const sessionRes = await fetch(`${baseUrl}/api/media/session`, { method: "POST", headers: authHeaders });
    const cookiePair = (sessionRes.headers.get("set-cookie") ?? "").split(";")[0]!;
    const { mediaSig } = (await sessionRes.json()) as { mediaSig: string };

    expect((await fetch(`${baseUrl}/api/media/file?path=${encodeURIComponent(tsFile)}`)).status).toBe(401);
    expect(
      (await fetch(`${baseUrl}/api/media/file?path=${encodeURIComponent(tsFile)}&token=file-api-token-123456`)).status,
    ).toBe(401);
    expect(
      (await fetch(`${baseUrl}/api/media/file?path=${encodeURIComponent(tsFile)}`, { headers: { Cookie: cookiePair } }))
        .status,
    ).toBe(401);
    expect(
      (await fetch(`${baseUrl}/api/media/file?path=${encodeURIComponent(tsFile)}&sig=${encodeURIComponent(mediaSig)}`))
        .status,
    ).toBe(401);

    // 2. Code file via file:// URL with #L2
    const tsFileUrl = `file://${tsFile}#L2`;
    const tsRes = await fetch(`${baseUrl}/api/media/file?path=${encodeURIComponent(tsFileUrl)}`, {
      headers: authHeaders,
    });
    expect(tsRes.status).toBe(200);
    const tsJson = (await tsRes.json()) as Record<string, unknown>;
    expect(tsJson.ok).toBe(true);
    expect(tsJson.kind).toBe("code");
    expect(tsJson.language).toBe("TSX");
    expect(tsJson.startLine).toBe(2);
    expect(tsJson.endLine).toBe(2);
    expect(String(tsJson.content)).toContain("export const App");

    // 3. Markdown file via relative path + base
    const mdRes = await fetch(
      `${baseUrl}/api/media/file?path=${encodeURIComponent("./README.md")}&base=${encodeURIComponent(path.join(tmpDir, "__task_report__.md"))}`,
      { headers: authHeaders },
    );
    expect(mdRes.status).toBe(200);
    const mdJson = (await mdRes.json()) as Record<string, unknown>;
    expect(mdJson.kind).toBe("markdown");
    expect(String(mdJson.content)).toContain("# Hello");

    // 4. Image & binary classification
    const imgJson = (await (
      await fetch(`${baseUrl}/api/media/file?path=${encodeURIComponent(imgFile)}`, { headers: authHeaders })
    ).json()) as Record<string, unknown>;
    expect(imgJson.kind).toBe("image");
    expect(imgJson.mimeType).toBe("image/png");

    const binJson = (await (
      await fetch(`${baseUrl}/api/media/file?path=${encodeURIComponent(binFile)}`, { headers: authHeaders })
    ).json()) as Record<string, unknown>;
    expect(binJson.kind).toBe("binary");

    // 5. Real T119 .webm video file link
    if (fs.existsSync(T119_WEBM_PATH)) {
      const vidJson = (await (
        await fetch(
          `${baseUrl}/api/media/file?path=${encodeURIComponent(`file://${T119_WEBM_PATH}`)}`,
          { headers: authHeaders },
        )
      ).json()) as Record<string, unknown>;
      expect(vidJson.ok).toBe(true);
      expect(vidJson.kind).toBe("video");
      expect(vidJson.mimeType).toBe("video/webm");
      expect(vidJson.fileName).toBe("pc-action-demo.webm");
    }

    // 6. Traversal rejected with 403
    const travRes = await fetch(
      `${baseUrl}/api/media/file?path=${encodeURIComponent("../../etc/passwd")}&base=${encodeURIComponent(path.join(tmpDir, "__task_report__.md"))}`,
      { headers: authHeaders },
    );
    expect(travRes.status).toBe(403);
  });

  it("renders file:// and relative links as clickable in-app file viewer links and supports multi-line <video> blocks in Mobile Web UI", async () => {
    const srv = new RemoteBridgeServer(createMockController(), {
      host: "127.0.0.1",
      port: 0,
      token: "web-file-links-token-123456",
      detectNetwork: () => ({ tailscaleIp: null, magicDnsName: null, lanIp: "127.0.0.1" }),
    });
    activeServers.push(srv);
    await srv.start();
    const baseUrl = `http://127.0.0.1:${srv.getPort()}`;

    const html = await (await fetch(`${baseUrl}/`)).text();
    const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
    expect(scriptMatch).not.toBeNull();
    const scriptBody = scriptMatch![1]!;
    expect(() => new Function(scriptBody)).not.toThrow();

    const bootIdx = scriptBody.indexOf("// Auto-extract token");
    const trimmedScript = scriptBody
      .slice(0, bootIdx)
      .replace(/document\.addEventListener\([\s\S]*?\}\);/g, "")
      .replace(/\(function initMobileTerminalListeners[\s\S]*?\}\)\(\);/g, "");
    const loadHelpers = new Function(
      "localStorage",
      `${trimmedScript}\nreturn { renderMarkdown, isLocalFileLinkTarget, highlightCodeLine };`,
    ) as (ls: { getItem: (k: string) => string | null }) => {
      renderMarkdown: (md: string, base: string) => string;
      isLocalFileLinkTarget: (u: string) => boolean;
      highlightCodeLine: (l: string, lang: string) => string;
    };
    const helpers = loadHelpers({ getItem: () => null });

    expect(helpers.isLocalFileLinkTarget("file:///Users/dev/App.tsx#L10-L20")).toBe(true);
    expect(helpers.isLocalFileLinkTarget("./src/App.tsx")).toBe(true);
    expect(helpers.isLocalFileLinkTarget("app/frontend/src/App.tsx")).toBe(true);
    expect(helpers.isLocalFileLinkTarget("https://example.com/a.tsx")).toBe(false);
    expect(helpers.isLocalFileLinkTarget("javascript:alert(1)")).toBe(false);

    const rendered = helpers.renderMarkdown(
      [
        "- [App.tsx](file:///Users/dev/poker-app/app/frontend/src/App.tsx#L12-L20)",
        "- [`pc-action-demo.webm`](file:///Users/dev/screenshots/pc-action-demo.webm)",
        "- [README](./README.md)",
        "<video controls>",
        '  <source src="./demo.webm" type="video/webm" />',
        "</video>",
      ].join("\n"),
      "/Users/dev/poker-app/__task_report__.md",
    );

    expect(rendered).toContain('class="file-link"');
    expect(rendered).toContain('data-file-target="file:///Users/dev/poker-app/app/frontend/src/App.tsx#L12-L20"');
    expect(rendered).toContain('data-file-target="file:///Users/dev/screenshots/pc-action-demo.webm"');
    expect(rendered).toContain("<code>pc-action-demo.webm</code>");
    expect(rendered).toContain('data-file-target="./README.md"');
    expect(rendered).toContain("openFileLinkFromEl(this)");
    expect(rendered).toContain("/api/media/video?path=.%2Fdemo.webm");

    const highlighted = helpers.highlightCodeLine('const name = "Conductor"; // ok', "TypeScript");
    expect(highlighted).toContain("tok-kw");
    expect(highlighted).toContain("tok-str");
    expect(highlighted).toContain("tok-cmt");
  });

  it("serves full HTML reports (>512 KB) via /api/media/file, guards /api/media/raw strictly, and supports sandboxed HTML preview & file:// links in Mobile Web UI", async () => {
    const tmpDir = makeTempDir("conductor-html-preview-api-");
    const subDir = path.join(tmpDir, "reports");
    const assetsDir = path.join(subDir, "assets");
    const outsideDir = path.join(tmpDir, "outside");
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    const largePadding = "<!-- " + "x".repeat(600 * 1024) + " -->";
    const htmlFile = path.join(subDir, "surplus-report.html");
    const htmFile = path.join(subDir, "legacy.htm");
    const cssFile = path.join(assetsDir, "styles.css");
    const largeTxtFile = path.join(subDir, "big.txt");
    const outsideSecret = path.join(outsideDir, "secret.css");
    const escapeLink = path.join(subDir, "escape.css");

    fs.writeFileSync(
      htmlFile,
      `<!DOCTYPE html><html><head><title>PV Surplus</title><link rel="stylesheet" href="./assets/styles.css"></head><body><h1>Report</h1>${largePadding}<script>window.__ok = true;</script></body></html>`,
    );
    fs.writeFileSync(htmFile, "<h1>Legacy HTM</h1>");
    fs.writeFileSync(cssFile, "h1 { color: #4f46e5; }");
    fs.writeFileSync(largeTxtFile, "A".repeat(600 * 1024));
    fs.writeFileSync(outsideSecret, "/* secret */");
    fs.symlinkSync(outsideSecret, escapeLink);

    const srv = new RemoteBridgeServer(
      createMockController({
        projects: [
          {
            id: "p-html",
            name: "reports",
            path: tmpDir,
            colorHex: "#6366F1",
            gitBranch: "main",
            addedAt: "2026-12-03T00:00:00Z",
          },
        ],
      }),
      {
        host: "127.0.0.1",
        port: 0,
        token: "html-preview-token-123456",
        detectNetwork: () => ({ tailscaleIp: null, magicDnsName: null, lanIp: "127.0.0.1" }),
      },
    );
    activeServers.push(srv);
    await srv.start();
    const baseUrl = `http://127.0.0.1:${srv.getPort()}`;
    const authHeaders = { Authorization: "Bearer html-preview-token-123456" };

    // 1. HTML > 512 KB is served in full (not truncated) with mimeType text/html
    const htmlRes = await fetch(
      `${baseUrl}/api/media/file?path=${encodeURIComponent(`file://${htmlFile}`)}`,
      { headers: authHeaders },
    );
    expect(htmlRes.status).toBe(200);
    const htmlJson = (await htmlRes.json()) as Record<string, unknown>;
    expect(htmlJson.ok).toBe(true);
    expect(htmlJson.kind).toBe("code");
    expect(htmlJson.language).toBe("HTML");
    expect(htmlJson.mimeType).toBe("text/html; charset=utf-8");
    expect(htmlJson.truncated).toBe(false);
    expect(String(htmlJson.content)).toContain("window.__ok = true;");

    // Non-HTML > 512 KB remains truncated at 512 KB
    const txtRes = await fetch(
      `${baseUrl}/api/media/file?path=${encodeURIComponent(largeTxtFile)}`,
      { headers: authHeaders },
    );
    expect(txtRes.status).toBe(200);
    const txtJson = (await txtRes.json()) as Record<string, unknown>;
    expect(txtJson.truncated).toBe(true);

    // 2. /api/media/raw enforces strict Bearer auth and serves relative subresources with sandbox CSP
    const sessionRes = await fetch(`${baseUrl}/api/media/session`, { method: "POST", headers: authHeaders });
    const cookiePair = (sessionRes.headers.get("set-cookie") ?? "").split(";")[0]!;
    const { mediaSig } = (await sessionRes.json()) as { mediaSig: string };

    const rawUrl = `${baseUrl}/api/media/raw?path=${encodeURIComponent("assets/styles.css")}&base=${encodeURIComponent(htmlFile)}`;
    expect((await fetch(rawUrl)).status).toBe(401);
    expect((await fetch(`${rawUrl}&token=html-preview-token-123456`)).status).toBe(401);
    expect((await fetch(rawUrl, { headers: { Cookie: cookiePair } })).status).toBe(401);
    expect((await fetch(`${rawUrl}&sig=${encodeURIComponent(mediaSig)}`)).status).toBe(401);

    const rawOk = await fetch(rawUrl, { headers: authHeaders });
    expect(rawOk.status).toBe(200);
    expect(rawOk.headers.get("content-type")).toBe("text/css; charset=utf-8");
    expect(rawOk.headers.get("x-content-type-options")).toBe("nosniff");
    expect(rawOk.headers.get("content-security-policy")).toContain("sandbox");
    expect(await rawOk.text()).toBe("h1 { color: #4f46e5; }");

    // Traversal, absolute path, symlink escape, and missing base must all be rejected
    expect(
      (
        await fetch(
          `${baseUrl}/api/media/raw?path=${encodeURIComponent("../outside/secret.css")}&base=${encodeURIComponent(htmlFile)}`,
          { headers: authHeaders },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(
          `${baseUrl}/api/media/raw?path=${encodeURIComponent(outsideSecret)}&base=${encodeURIComponent(htmlFile)}`,
          { headers: authHeaders },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(
          `${baseUrl}/api/media/raw?path=${encodeURIComponent("escape.css")}&base=${encodeURIComponent(htmlFile)}`,
          { headers: authHeaders },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/media/raw?path=${encodeURIComponent("assets/styles.css")}`, {
          headers: authHeaders,
        })
      ).status,
    ).toBe(400);

    // 3. Mobile Web UI supports sandboxed HTML preview (without allow-same-origin) & all file:// formats
    const mobileHtml = await (await fetch(`${baseUrl}/`)).text();
    const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(mobileHtml);
    expect(scriptMatch).not.toBeNull();
    const scriptBody = scriptMatch![1]!;
    expect(() => new Function(scriptBody)).not.toThrow();

    const bootIdx = scriptBody.indexOf("// Auto-extract token");
    const trimmedScript = scriptBody
      .slice(0, bootIdx)
      .replace(/document\.addEventListener\([\s\S]*?\}\);/g, "")
      .replace(/\(function initMobileTerminalListeners[\s\S]*?\}\)\(\);/g, "");
    const loadHelpers = new Function(
      "localStorage",
      `${trimmedScript}\nreturn { renderMarkdown, renderInlineMd, isHtmlFileDoc, prepareHtmlForMobilePreview, buildChatMessageHtml };`,
    ) as (ls: { getItem: (k: string) => string | null }) => {
      renderMarkdown: (md: string, base: string) => string;
      renderInlineMd: (raw: string, base: string) => string;
      isHtmlFileDoc: (doc: Record<string, unknown>) => boolean;
      prepareHtmlForMobilePreview: (raw: string) => string;
      buildChatMessageHtml: (m: Record<string, unknown>, tasksById: Map<string, unknown>) => string;
    };
    const helpers = loadHelpers({ getItem: () => null });

    expect(helpers.isHtmlFileDoc({ kind: "code", fileName: "report.html", language: "HTML" })).toBe(true);
    expect(helpers.isHtmlFileDoc({ kind: "code", fileName: "legacy.HTM", language: "Plain Text" })).toBe(true);
    expect(helpers.isHtmlFileDoc({ kind: "code", fileName: "App.tsx", language: "TSX" })).toBe(false);

    const prepared = helpers.prepareHtmlForMobilePreview("<html><head><title>T</title></head><body>Hi</body></html>");
    expect(prepared).toContain('name="viewport"');
    const alreadyViewport = '<html><head><meta name="viewport" content="width=640"></head><body>Hi</body></html>';
    expect(helpers.prepareHtmlForMobilePreview(alreadyViewport)).toBe(alreadyViewport);

    // HTML preview iframe sandbox must allow scripts/forms/popups but NEVER allow-same-origin
    const fvIframeMatch = /<iframe\b[^>]*id="fvHtmlPreviewFrame"[^>]*>/.exec(mobileHtml);
    expect(fvIframeMatch).not.toBeNull();
    expect(fvIframeMatch![0]).toContain('sandbox="allow-scripts allow-forms allow-popups"');
    expect(fvIframeMatch![0]).not.toContain("allow-same-origin");

    // Angle-bracket spaced file://, CJK-punctuated bare file://, inline-code file://, and user message file://
    const mdHtml = helpers.renderMarkdown(
      [
        "角度括弧: <file:///Users/dev/my folder/report.html>",
        "日本語括弧（file:///Users/dev/legacy.htm。）",
        "インラインコード: `file:///Users/dev/inline-report.html`",
      ].join("\n\n"),
      "/Users/dev",
    );
    expect(mdHtml).toContain('data-file-target="file:///Users/dev/my folder/report.html"');
    expect(mdHtml).toContain('data-file-target="file:///Users/dev/legacy.htm"');
    expect(mdHtml).toContain('data-file-target="file:///Users/dev/inline-report.html"');

    const userMsgHtml = helpers.buildChatMessageHtml(
      { id: "u-file-1", role: "user", text: "確認して: file:///Users/dev/report.html" },
      new Map(),
    );
    expect(userMsgHtml).toContain('class="file-link"');
    expect(userMsgHtml).toContain('data-file-target="file:///Users/dev/report.html"');
  });

  it("streams 8.5 MB standalone HTML reports and >10 MB assets without file size limits via /api/media/file, /api/media/file-raw, and /api/media/raw", async () => {
    const tmpDir = makeTempDir("conductor-large-html-8mb-");
    const reportsDir = path.join(tmpDir, "reports");
    const assetsDir = path.join(reportsDir, "assets");
    fs.mkdirSync(assetsDir, { recursive: true });

    const targetBytes = 8_500_000; // > 8.3 MB
    const htmlHeader = '<!DOCTYPE html><html><head><title>8.5MB Report</title></head><body><h1>Large Report</h1><!-- ';
    const htmlFooter = ' --><script>window.__largeReportOk = true;</script></body></html>';
    const padding = "R".repeat(targetBytes - htmlHeader.length - htmlFooter.length);
    const largeHtml = htmlHeader + padding + htmlFooter;
    const htmlFile = path.join(reportsDir, "mizuho-kyushu-imbalance-risk.html");
    fs.writeFileSync(htmlFile, largeHtml, "utf8");

    const largeAssetFile = path.join(assetsDir, "data.json");
    const assetPayload = '{"blob":"' + "Z".repeat(11 * 1024 * 1024) + '"}'; // 11 MB > old 10 MB limit
    fs.writeFileSync(largeAssetFile, assetPayload, "utf8");

    const srv = new RemoteBridgeServer(
      createMockController({
        projects: [
          {
            id: "p-imbalance",
            name: "imbalance-forecast",
            path: tmpDir,
            colorHex: "#0EA5E9",
            gitBranch: "main",
            addedAt: "2026-12-03T00:00:00Z",
          },
        ],
      }),
      {
        host: "127.0.0.1",
        port: 0,
        token: "large-html-token-123456",
        detectNetwork: () => ({ tailscaleIp: null, magicDnsName: null, lanIp: "127.0.0.1" }),
      },
    );
    activeServers.push(srv);
    await srv.start();
    const baseUrl = `http://127.0.0.1:${srv.getPort()}`;
    const authHeaders = { Authorization: "Bearer large-html-token-123456" };

    // 1. /api/media/file?content=preview returns fast metadata + 512KB snippet + rawUrl (no 413!)
    const previewRes = await fetch(
      `${baseUrl}/api/media/file?path=${encodeURIComponent(`file://${htmlFile}`)}&content=preview`,
      { headers: authHeaders },
    );
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as Record<string, unknown>;
    expect(previewJson.ok).toBe(true);
    expect(previewJson.sizeBytes).toBe(Buffer.byteLength(largeHtml, "utf8"));
    expect(previewJson.truncated).toBe(true);
    expect(String(previewJson.rawUrl)).toContain("/api/media/file-raw?");

    // 2. /api/media/file (default full mode) also serves the entire 8.5MB HTML without 413
    const fullRes = await fetch(
      `${baseUrl}/api/media/file?path=${encodeURIComponent(`file://${htmlFile}`)}`,
      { headers: authHeaders },
    );
    expect(fullRes.status).toBe(200);
    const fullJson = (await fullRes.json()) as Record<string, unknown>;
    expect(fullJson.ok).toBe(true);
    expect(fullJson.truncated).toBe(false);
    expect(String(fullJson.content).length).toBe(largeHtml.length);
    expect(String(fullJson.content)).toContain("window.__largeReportOk = true;");

    // 3. /api/media/file-raw enforces strict Bearer auth and streams full 8.5MB HTML directly
    const sessionRes = await fetch(`${baseUrl}/api/media/session`, { method: "POST", headers: authHeaders });
    const cookiePair = (sessionRes.headers.get("set-cookie") ?? "").split(";")[0]!;
    const { mediaSig } = (await sessionRes.json()) as { mediaSig: string };

    const rawFileUrl = `${baseUrl}/api/media/file-raw?path=${encodeURIComponent(`file://${htmlFile}`)}`;
    expect((await fetch(rawFileUrl)).status).toBe(401);
    expect((await fetch(`${rawFileUrl}&token=large-html-token-123456`)).status).toBe(401);
    expect((await fetch(rawFileUrl, { headers: { Cookie: cookiePair } })).status).toBe(401);
    expect((await fetch(`${rawFileUrl}&sig=${encodeURIComponent(mediaSig)}`)).status).toBe(401);

    const rawOk = await fetch(rawFileUrl, { headers: authHeaders });
    expect(rawOk.status).toBe(200);
    expect(rawOk.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(rawOk.headers.get("content-security-policy")).toContain("sandbox");
    const streamedBody = await rawOk.text();
    expect(streamedBody.length).toBe(largeHtml.length);
    expect(streamedBody.endsWith(htmlFooter)).toBe(true);

    // 4. /api/media/raw serves >10 MB relative subresources without 413
    const rawAssetRes = await fetch(
      `${baseUrl}/api/media/raw?path=${encodeURIComponent("assets/data.json")}&base=${encodeURIComponent(htmlFile)}`,
      { headers: authHeaders },
    );
    expect(rawAssetRes.status).toBe(200);
    expect(Number(rawAssetRes.headers.get("content-length"))).toBe(Buffer.byteLength(assetPayload, "utf8"));
    const streamedAsset = await rawAssetRes.text();
    expect(streamedAsset.length).toBe(assetPayload.length);

    // 5. Mobile Web UI Browser helpers support file:// URLs via /api/media/file-raw
    const mobileHtml = await (await fetch(`${baseUrl}/`)).text();
    const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(mobileHtml);
    expect(scriptMatch).not.toBeNull();
    const scriptBody = scriptMatch![1]!;
    expect(() => new Function(scriptBody)).not.toThrow();

    const bootIdx = scriptBody.indexOf("// Auto-extract token");
    const trimmedScript = scriptBody
      .slice(0, bootIdx)
      .replace(/document\.addEventListener\([\s\S]*?\}\);/g, "")
      .replace(/\(function initMobileTerminalListeners[\s\S]*?\}\)\(\);/g, "");
    const loadHelpers = new Function(
      "localStorage",
      `${trimmedScript}\nreturn { buildProxyFrameSrc, formatBrowserTabDisplayLabel, normalizeBrowserInputUrl };`,
    ) as (ls: { getItem: (k: string) => string | null }) => {
      buildProxyFrameSrc: (raw: string) => Record<string, unknown> | null;
      formatBrowserTabDisplayLabel: (tab: Record<string, unknown>) => string;
      normalizeBrowserInputUrl: (raw: string) => string;
    };
    const helpers = loadHelpers({ getItem: () => null });

    const fileTarget = helpers.buildProxyFrameSrc(`file://${htmlFile}`);
    expect(fileTarget).not.toBeNull();
    expect(fileTarget?.isLocalFile).toBe(true);
    expect(fileTarget?.isProxied).toBe(true);
    expect(String(fileTarget?.frameSrc)).toContain("/api/media/file-raw?path=");
    expect(
      helpers.formatBrowserTabDisplayLabel({
        title: "New Tab",
        url: `file://${htmlFile}`,
      }),
    ).toBe("mizuho-kyushu-imbalance-risk.html");
  });
});
