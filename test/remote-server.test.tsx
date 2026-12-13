import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserManager } from "../src/main/browser-manager.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import {
  DEFAULT_REMOTE_ACCESS_PORT,
  RemoteBridgeServer,
  buildConductorConnectUri,
  buildConductorLinkUri,
  buildRemoteSnapshot,
  detectTailscaleIpv4FromInterfaces,
  detectTailscaleNetwork,
  isTailscaleIpv4,
  parseConductorConnectUri,
  renderMobileFallbackHtml,
  type RemoteBridgeController,
} from "../src/main/remote-server.js";
import { StateStore } from "../src/main/state-store.js";
import { buildQrSvgData } from "../src/renderer/components/QrCodeSvg.js";
import {
  RemoteAccessSettingsSection,
  SettingsModal,
} from "../src/renderer/components/SettingsModal.js";
import {
  ANDROID_APK_DOWNLOAD_URL,
  ANDROID_APK_FILENAME,
  ANDROID_RELEASES_PAGE_URL,
  resolvePairingEndpoints,
  resolvePairingTarget,
} from "../src/shared/remote-access.js";
import { validateManualTaskStatusTransition } from "../src/shared/task-status.js";
import type {
  AgentTask,
  AgentTaskStatus,
  AppSnapshot,
  LandTaskResult,
  SendMessagePayload,
  TaskWorktreeStatus,
} from "../src/shared/types.js";

const activeServers: RemoteBridgeServer[] = [];
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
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

function createFakeBrowserManager(): BrowserManager {
  return {
    getTabs: () => [],
    getActiveTabId: () => null,
    getActiveTab: () => null,
    isPickingElement: () => false,
    restore: () => {},
  } as unknown as BrowserManager;
}

function makeTask(overrides: Partial<AgentTask> = {}): AgentTask {
  const now = new Date().toISOString();
  return {
    id: "task-1",
    taskNumber: 1,
    title: "Test Task",
    summary: "Summary text",
    projectId: "proj-1",
    projectName: "conductor",
    projectPath: "/tmp/conductor",
    status: "needs_review",
    currentStep: "レビュー待ち",
    workerThreadId: null,
    activeTurnId: null,
    previewURL: null,
    latestOutput: "All tests passed.",
    activities: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeSnapshot(tasks: AgentTask[]): AppSnapshot {
  return {
    projects: [
      {
        id: "proj-1",
        name: "conductor",
        path: "/tmp/conductor",
        colorHex: "#3B82F6",
        gitBranch: "main",
        addedAt: new Date().toISOString(),
      },
    ],
    scanRoots: [],
    tasks,
    messages: [],
    activeChatSessionId: "session-1",
    chatSessions: [],
    browserTabs: [],
    activeBrowserTabId: null,
    isPickingElement: false,
    showTaskSidebar: true,
    showBrowserPane: true,
    isConnected: true,
    connectionStatus: "Codex 利用可能",
    activeResponderCount: 0,
    providers: {
      codex: { id: "codex", label: "Codex", available: true, detail: "ok", models: [] },
      agy: { id: "agy", label: "AGY", available: false, detail: "off", models: [] },
      claude: { id: "claude", label: "Claude", available: false, detail: "off", models: [] },
    },
    chatProvider: "codex",
    workerProvider: "codex",
    models: [],
    chatModel: "gpt-5.4",
    chatEffort: "low",
    workerModel: "gpt-5.4",
    workerEffort: "medium",
    defaultIntegrationMode: "feature-branch",
    autoLandOnComplete: true,
    preferredLanguage: "ja",
    lastErrorBanner: null,
  };
}

function createMockBridgeController(initialTasks: AgentTask[] = []) {
  let tasks = [...initialTasks];
  const calls = {
    sendMessage: [] as SendMessagePayload[],
    stopMessage: [] as string[],
    stopAllResponders: 0,
    startFreshChat: 0,
    stopTaskWorker: [] as string[],
    landTask: [] as Array<{ taskId: string; createPr?: boolean }>,
  };

  let nextLandResult: LandTaskResult = {
    ok: true,
    mode: "feature-branch",
    action: "landed",
    targetBranch: "main",
    message: "Landed cleanly",
  };

  const controller: RemoteBridgeController = {
    getSnapshot: () => makeSnapshot(tasks),
    sendMessage: async (payload) => {
      calls.sendMessage.push(payload);
    },
    stopMessage: async (messageId) => {
      calls.stopMessage.push(messageId);
    },
    stopAllResponders: async () => {
      calls.stopAllResponders += 1;
    },
    startFreshChat: async () => {
      calls.startFreshChat += 1;
    },
    updateTaskStatus: (taskId: string, status: AgentTaskStatus, options?: { force?: boolean }) => {
      const task = tasks.find((t) => t.id === taskId);
      if (!task) return { ok: false, error: "Task not found" };
      const check = validateManualTaskStatusTransition({
        currentStatus: task.status,
        nextStatus: status,
        hasActiveWorker: task.status === "running",
        worktreePath: task.worktreePath,
        worktreeBranch: task.worktreeBranch,
        landStatus: task.landStatus,
        force: options?.force,
      });
      if (!check.ok) {
        return { ok: false, error: check.error };
      }
      tasks = tasks.map((t) => (t.id === taskId ? { ...t, status } : t));
      return { ok: true };
    },
    stopTaskWorker: async (taskId: string) => {
      calls.stopTaskWorker.push(taskId);
      tasks = tasks.map((t) => (t.id === taskId ? { ...t, status: "needs_review" } : t));
    },
    landTask: async (taskId: string, options?: { createPr?: boolean }) => {
      calls.landTask.push({ taskId, createPr: options?.createPr });
      if (nextLandResult.ok) {
        tasks = tasks.map((t) =>
          t.id === taskId ? { ...t, landStatus: "landed", worktreePath: null, worktreeBranch: null } : t,
        );
      }
      return nextLandResult;
    },
    syncTaskLandStatus: (taskId: string) => {
      const task = tasks.find((t) => t.id === taskId);
      if (!task) {
        return { ok: false, updated: false, reason: "error", message: "Task not found" };
      }
      tasks = tasks.map((t) =>
        t.id === taskId ? { ...t, landStatus: "landed", worktreePath: null, worktreeBranch: null } : t,
      );
      return {
        ok: true,
        updated: true,
        landStatus: "landed",
        reason: "merged_into_parent",
        message: "既にマージ済みのため Land 済みに更新しました。",
      };
    },
    getTaskGitStatus: (taskId: string) => (tasks.some((t) => t.id === taskId) ? "M src/app.ts" : null),
    getTaskWorktreeStatus: (taskId: string): TaskWorktreeStatus | null =>
      tasks.some((t) => t.id === taskId)
        ? {
            hasWorktree: true,
            worktreeExists: true,
            worktreePath: "/tmp/wt",
            worktreeBranch: "conductor/t1",
            parentBranch: "main",
            parentDirty: false,
            worktreeDirty: false,
            changedFilesCount: 1,
            aheadCommits: 1,
            diffSummary: "1 file changed",
            effectiveMode: "feature-branch",
            suggestedTargetBranch: "main",
            ghAvailable: true,
          }
        : null,
  };

  return {
    controller,
    calls,
    setLandResult: (res: LandTaskResult) => {
      nextLandResult = res;
    },
  };
}

describe("Tailscale IP detection & connect URI helpers", () => {
  it("recognizes RFC 6598 Tailscale CGNAT IPv4 addresses (100.64.0.0/10)", () => {
    expect(isTailscaleIpv4("100.64.0.1")).toBe(true);
    expect(isTailscaleIpv4("100.100.100.100")).toBe(true);
    expect(isTailscaleIpv4("100.121.247.7")).toBe(true);
    expect(isTailscaleIpv4("100.127.255.254")).toBe(true);

    expect(isTailscaleIpv4("100.63.255.255")).toBe(false);
    expect(isTailscaleIpv4("100.128.0.1")).toBe(false);
    expect(isTailscaleIpv4("192.168.1.10")).toBe(false);
    expect(isTailscaleIpv4("10.0.0.1")).toBe(false);
    expect(isTailscaleIpv4("127.0.0.1")).toBe(false);
    expect(isTailscaleIpv4("not-an-ip")).toBe(false);
    expect(isTailscaleIpv4("100.64.0.999")).toBe(false);
  });

  it("extracts Tailscale IPv4 from network interfaces and falls back to tailscale CLI + MagicDNS", () => {
    const fakeInterfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = {
      lo0: [
        {
          address: "127.0.0.1",
          netmask: "255.0.0.0",
          family: "IPv4",
          mac: "00:00:00:00:00:00",
          internal: true,
          cidr: "127.0.0.1/8",
        },
      ],
      en0: [
        {
          address: "192.168.1.42",
          netmask: "255.255.255.0",
          family: "IPv4",
          mac: "aa:bb:cc:dd:ee:ff",
          internal: false,
          cidr: "192.168.1.42/24",
        },
      ],
      utun4: [
        {
          address: "100.121.247.7",
          netmask: "255.192.0.0",
          family: "IPv4",
          mac: "00:00:00:00:00:00",
          internal: false,
          cidr: "100.121.247.7/10",
        },
      ],
    };

    expect(detectTailscaleIpv4FromInterfaces(fakeInterfaces)).toBe("100.121.247.7");

    const net = detectTailscaleNetwork({
      interfaces: fakeInterfaces,
      runTailscale: (args) => {
        if (args[0] === "status") {
          return JSON.stringify({
            Self: { DNSName: "macbook-pro.tail1234.ts.net." },
          });
        }
        return null;
      },
    });
    expect(net).toEqual({
      tailscaleIp: "100.121.247.7",
      magicDnsName: "macbook-pro.tail1234.ts.net",
      lanIp: "192.168.1.42",
    });

    // CLI fallback when interfaces do not expose utun yet
    const cliFallback = detectTailscaleNetwork({
      interfaces: { en0: fakeInterfaces.en0 },
      runTailscale: (args) => {
        if (args[0] === "ip") return "100.99.88.77\n";
        if (args[0] === "status") return JSON.stringify({ Self: { DNSName: "studio.ts.net." } });
        return null;
      },
    });
    expect(cliFallback.tailscaleIp).toBe("100.99.88.77");
    expect(cliFallback.magicDnsName).toBe("studio.ts.net");
    expect(cliFallback.lanIp).toBe("192.168.1.42");

    // When Tailscale daemon reports BackendState !== "Running", ignore stale cached DNS/IP safely
    const stoppedDaemon = detectTailscaleNetwork({
      interfaces: fakeInterfaces,
      runTailscale: (args) => {
        if (args[0] === "status") {
          return JSON.stringify({
            BackendState: "Stopped",
            Self: {
              DNSName: "macbook-pro.tail1234.ts.net.",
              TailscaleIPs: ["100.121.247.7"],
            },
          });
        }
        return "100.121.247.7\n";
      },
    });
    expect(stoppedDaemon).toEqual({
      tailscaleIp: null,
      magicDnsName: null,
      lanIp: "192.168.1.42",
    });

    // When tailscale CLI throws or is missing, safely fall back to LAN without throwing
    const missingCli = detectTailscaleNetwork({
      interfaces: { en0: fakeInterfaces.en0 },
      runTailscale: () => {
        throw new Error("ENOENT: tailscale not found");
      },
    });
    expect(missingCli).toEqual({
      tailscaleIp: null,
      magicDnsName: null,
      lanIp: "192.168.1.42",
    });
  });

  it("resolves Tailscale IP, MagicDNS, and LAN pairing endpoints and builds conductor://link URIs", () => {
    const token = "secret-token-123";
    const linkUri = buildConductorLinkUri("http://100.121.247.7:4789", token);
    expect(linkUri).toBe(
      "conductor://link?url=http%3A%2F%2F100.121.247.7%3A4789&token=secret-token-123",
    );
    expect(parseConductorConnectUri(linkUri)).toEqual({
      url: "http://100.121.247.7:4789",
      token,
    });

    // Both Tailscale IP and MagicDNS + LAN available -> defaults to Tailscale IP
    const fullStatus = {
      port: 4789,
      token,
      tailscaleIp: "100.121.247.7",
      magicDnsName: "macbook-pro.taile00453.ts.net",
      lanIp: "192.168.1.42",
    };
    const fullEndpoints = resolvePairingEndpoints(fullStatus);
    expect(fullEndpoints).toEqual({
      tailscaleIpUrl: "http://100.121.247.7:4789",
      magicDnsUrl: "http://macbook-pro.taile00453.ts.net:4789",
      lanUrl: "http://192.168.1.42:4789",
      hasTailscale: true,
      hasBothTailscaleEndpoints: true,
      defaultTransport: "tailscale",
      defaultTailscaleAddressKind: "ip",
    });

    const defaultTarget = resolvePairingTarget(fullStatus);
    expect(defaultTarget.transport).toBe("tailscale");
    expect(defaultTarget.endpointKind).toBe("tailscale-ip");
    expect(defaultTarget.url).toBe("http://100.121.247.7:4789");
    expect(defaultTarget.linkUri).toBe(linkUri);

    const magicDnsTarget = resolvePairingTarget(fullStatus, {
      transport: "tailscale",
      tailscaleAddressKind: "magicdns",
    });
    expect(magicDnsTarget.endpointKind).toBe("tailscale-magicdns");
    expect(magicDnsTarget.url).toBe("http://macbook-pro.taile00453.ts.net:4789");
    expect(magicDnsTarget.linkUri).toBe(
      buildConductorLinkUri("http://macbook-pro.taile00453.ts.net:4789", token),
    );

    const lanTarget = resolvePairingTarget(fullStatus, { transport: "lan" });
    expect(lanTarget.endpointKind).toBe("lan");
    expect(lanTarget.url).toBe("http://192.168.1.42:4789");
    expect(lanTarget.linkUri).toBe(buildConductorLinkUri("http://192.168.1.42:4789", token));

    // Only MagicDNS available -> defaults to Tailscale MagicDNS
    const magicDnsOnly = resolvePairingTarget({
      port: 4789,
      token,
      tailscaleIp: null,
      magicDnsName: "macbook-pro.taile00453.ts.net",
      lanIp: "192.168.1.42",
    });
    expect(magicDnsOnly.transport).toBe("tailscale");
    expect(magicDnsOnly.endpointKind).toBe("tailscale-magicdns");
    expect(magicDnsOnly.url).toBe("http://macbook-pro.taile00453.ts.net:4789");

    // Tailscale unavailable -> defaults to LAN, while selecting Tailscale yields null linkUri
    const lanOnlyStatus = {
      port: 4789,
      token,
      tailscaleIp: null,
      magicDnsName: null,
      lanIp: "192.168.1.42",
    };
    const lanFallback = resolvePairingTarget(lanOnlyStatus);
    expect(lanFallback.transport).toBe("lan");
    expect(lanFallback.url).toBe("http://192.168.1.42:4789");
    expect(lanFallback.linkUri).toBe(buildConductorLinkUri("http://192.168.1.42:4789", token));

    const tailscaleUnavailable = resolvePairingTarget(lanOnlyStatus, { transport: "tailscale" });
    expect(tailscaleUnavailable.transport).toBe("tailscale");
    expect(tailscaleUnavailable.url).toBeNull();
    expect(tailscaleUnavailable.linkUri).toBeNull();
  });

  it("round-trips conductor://connect, conductor://link, and JSON pairing payloads cleanly", () => {
    const uri = buildConductorConnectUri("http://100.121.247.7:4789", "secret-token-123");
    expect(uri.startsWith("conductor://connect?")).toBe(true);
    expect(parseConductorConnectUri(uri)).toEqual({
      url: "http://100.121.247.7:4789",
      token: "secret-token-123",
    });
    expect(
      parseConductorConnectUri(
        "conductor://link?url=http%3A%2F%2F100.121.247.7%3A4789%2F&token=link-token-999",
      ),
    ).toEqual({
      url: "http://100.121.247.7:4789",
      token: "link-token-999",
    });
    expect(
      parseConductorConnectUri(
        JSON.stringify({ url: "http://100.64.0.9:4789/", token: "json-tok" }),
      ),
    ).toEqual({
      url: "http://100.64.0.9:4789",
      token: "json-tok",
    });
    expect(parseConductorConnectUri("https://example.com")).toBeNull();
    expect(parseConductorConnectUri("conductor://other?url=http://100.64.0.1:4789&token=abc")).toBeNull();
    expect(parseConductorConnectUri("conductor://connect?url=http://100.64.0.1:4789")).toBeNull();
    expect(parseConductorConnectUri("{invalid-json}")).toBeNull();
  });

  it("uses the direct latest Android APK download URL matching release.yml", () => {
    expect(ANDROID_APK_FILENAME).toBe("conductor-android.apk");
    expect(ANDROID_APK_DOWNLOAD_URL).toBe(
      "https://github.com/goto-t-yuta/conductor/releases/latest/download/conductor-android.apk",
    );
    expect(ANDROID_RELEASES_PAGE_URL).toBe(
      "https://github.com/goto-t-yuta/conductor/releases/latest",
    );

    const releaseWorkflow = fs.readFileSync(
      path.resolve(process.cwd(), ".github/workflows/release.yml"),
      "utf8",
    );
    expect(releaseWorkflow).toContain(`release/${ANDROID_APK_FILENAME}`);
  });

  it("generates deterministic offline SVG QR data for APK download and pairing URIs", () => {
    const downloadQr = buildQrSvgData(ANDROID_APK_DOWNLOAD_URL);
    expect(downloadQr).not.toBeNull();
    expect(downloadQr!.moduleCount).toBeGreaterThanOrEqual(21);
    expect(downloadQr!.viewBoxSize).toBe(downloadQr!.moduleCount + 4);
    expect(downloadQr!.pathD.length).toBeGreaterThan(20);

    const pairUri = buildConductorConnectUri("http://100.121.247.7:4789", "abcdef0123456789");
    const pairQr = buildQrSvgData(pairUri);
    expect(pairQr).not.toBeNull();
    expect(pairQr!.pathD).not.toBe(downloadQr!.pathD);

    expect(buildQrSvgData("   ")).toBeNull();
  });
});

describe("RemoteBridgeServer HTTP & SSE API", () => {
  async function startTestServer(tasks: AgentTask[] = []) {
    const mock = createMockBridgeController(tasks);
    const server = new RemoteBridgeServer(mock.controller, {
      host: "127.0.0.1",
      port: 0,
      token: "test-bearer-token-0123456789abcdef",
      detectNetwork: () => ({
        tailscaleIp: "100.121.247.7",
        magicDnsName: "macbook.taile00453.ts.net",
        lanIp: "192.168.1.50",
      }),
    });
    activeServers.push(server);
    const status = await server.start();
    expect(status.running).toBe(true);
    const baseUrl = `http://127.0.0.1:${server.getPort()}`;
    return { server, mock, baseUrl, token: server.getToken() };
  }

  it("serves mobile Web UI fallback at GET / and unauthenticated GET /api/health", async () => {
    const { baseUrl } = await startTestServer();

    const uiRes = await fetch(`${baseUrl}/`);
    expect(uiRes.status).toBe(200);
    expect(uiRes.headers.get("content-type")).toContain("text/html");
    const html = await uiRes.text();
    expect(html).toContain("Conductor Remote");

    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as Record<string, unknown>;
    expect(health.ok).toBe(true);
    expect(health.service).toBe("conductor-remote-bridge");
    expect(health.tailscaleIp).toBe("100.121.247.7");
    expect(health.magicDnsName).toBe("macbook.taile00453.ts.net");
  });

  it("enforces Bearer token auth on /api/* endpoints and rejects query tokens on REST routes", async () => {
    const { server, baseUrl, token } = await startTestServer([makeTask()]);

    // Missing Authorization -> 401
    const noAuth = await fetch(`${baseUrl}/api/snapshot`);
    expect(noAuth.status).toBe(401);

    // Wrong token -> 401
    const badAuth = await fetch(`${baseUrl}/api/snapshot`, {
      headers: { Authorization: "Bearer wrong-token" },
    });
    expect(badAuth.status).toBe(401);

    // Query token is NOT accepted for /api/snapshot (only /api/events SSE)
    const queryOnRest = await fetch(`${baseUrl}/api/snapshot?token=${token}`);
    expect(queryOnRest.status).toBe(401);

    // Valid Bearer token -> 200
    const okRes = await fetch(`${baseUrl}/api/snapshot`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(okRes.status).toBe(200);
    const snap = (await okRes.json()) as AppSnapshot;
    expect(snap.tasks).toHaveLength(1);
    expect(snap.tasks[0].id).toBe("task-1");

    // Token rotation immediately invalidates old token
    server.setToken("rotated-token-abcdef0123456789");
    const oldTokenRes = await fetch(`${baseUrl}/api/snapshot`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(oldTokenRes.status).toBe(401);

    const newTokenRes = await fetch(`${baseUrl}/api/snapshot`, {
      headers: { Authorization: "Bearer rotated-token-abcdef0123456789" },
    });
    expect(newTokenRes.status).toBe(200);
  });

  it("streams initial and live AppSnapshot updates via SSE at GET /api/events", async () => {
    const { server, baseUrl, token } = await startTestServer([makeTask()]);

    // Reject invalid SSE token
    const badSse = await fetch(`${baseUrl}/api/events?token=invalid`);
    expect(badSse.status).toBe(401);

    // Connect with ?token= and receive initial + pushed snapshots
    const receivedFrames = await new Promise<string[]>((resolve, reject) => {
      const frames: string[] = [];
      let buffer = "";
      const req = http.get(`${baseUrl}/api/events?token=${encodeURIComponent(token)}`, (res) => {
        if (res.statusCode !== 200) {
          reject(new Error(`Unexpected SSE status ${res.statusCode}`));
          return;
        }
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          buffer += chunk;
          const parts = buffer.split("\n\n");
          buffer = parts.pop() ?? "";
          for (const part of parts) {
            if (part.includes("event: snapshot")) {
              frames.push(part);
              if (frames.length === 1) {
                // Push a live update
                server.publishSnapshot(
                  makeSnapshot([makeTask({ title: "Updated Live Task" })]),
                );
              } else if (frames.length >= 2) {
                req.destroy();
                resolve(frames);
              }
            }
          }
        });
      });
      req.on("error", (err) => {
        if (frames.length < 2) reject(err);
      });
      setTimeout(() => {
        req.destroy();
        reject(new Error(`Timed out waiting for SSE frames (got ${frames.length})`));
      }, 3000);
    });

    expect(receivedFrames).toHaveLength(2);
    expect(receivedFrames[0]).toContain("Test Task");
    expect(receivedFrames[1]).toContain("Updated Live Task");
  });

  it("handles POST /api/chat/send, /api/chat/stop, and /api/chat/new", async () => {
    const { mock, baseUrl, token } = await startTestServer();
    const authHeaders = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    // Empty message rejected with 400
    const emptyRes = await fetch(`${baseUrl}/api/chat/send`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ text: "   ", attachments: [] }),
    });
    expect(emptyRes.status).toBe(400);

    // Send with text + explicitMentions + attachments
    const sendRes = await fetch(`${baseUrl}/api/chat/send`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        text: "テストを実行して",
        explicitMentions: [{ kind: "project", projectId: "proj-1", projectName: "conductor" }],
        attachments: [{ id: "att-1", kind: "browserURL", label: "Preview", url: "http://localhost:3000" }],
      }),
    });
    expect(sendRes.status).toBe(200);
    expect(mock.calls.sendMessage).toHaveLength(1);
    expect(mock.calls.sendMessage[0].text).toBe("テストを実行して");
    expect(mock.calls.sendMessage[0].mentions).toEqual([
      { kind: "project", projectId: "proj-1", projectName: "conductor" },
    ]);
    expect(mock.calls.sendMessage[0].attachments).toHaveLength(1);

    // Stop specific message
    const stopOne = await fetch(`${baseUrl}/api/chat/stop`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ messageId: "msg-42" }),
    });
    expect(stopOne.status).toBe(200);
    expect(mock.calls.stopMessage).toEqual(["msg-42"]);

    // Stop all responders
    const stopAll = await fetch(`${baseUrl}/api/chat/stop`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    expect(stopAll.status).toBe(200);
    expect(mock.calls.stopAllResponders).toBe(1);

    // New chat
    const newChat = await fetch(`${baseUrl}/api/chat/new`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    expect(newChat.status).toBe(200);
    expect(mock.calls.startFreshChat).toBe(1);
  });

  it("handles task inspection, guarded status transitions, stop, and land endpoints", async () => {
    const runningTask = makeTask({ id: "t-run", taskNumber: 1, status: "running" });
    const unlandedTask = makeTask({
      id: "t-wt",
      taskNumber: 2,
      status: "needs_review",
      worktreePath: "/tmp/wt-2",
      worktreeBranch: "conductor/t2",
      landStatus: "unlanded",
    });
    const { mock, baseUrl, token } = await startTestServer([runningTask, unlandedTask]);
    const authHeaders = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    // GET /api/tasks/:id works by UUID and by T# code
    const detailRes = await fetch(`${baseUrl}/api/tasks/T2`, { headers: authHeaders });
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      ok: boolean;
      task: AgentTask;
      gitStatus: string;
      worktreeStatus: TaskWorktreeStatus;
    };
    expect(detail.task.id).toBe("t-wt");
    expect(detail.gitStatus).toBe("M src/app.ts");
    expect(detail.worktreeStatus.hasWorktree).toBe(true);

    // Guard: running task cannot be marked done (409)
    const runningDone = await fetch(`${baseUrl}/api/tasks/t-run/status`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ status: "done" }),
    });
    expect(runningDone.status).toBe(409);

    // Stop running worker -> transitions to needs_review -> then Done succeeds
    const stopRes = await fetch(`${baseUrl}/api/tasks/t-run/stop`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    expect(stopRes.status).toBe(200);
    expect(mock.calls.stopTaskWorker).toEqual(["t-run"]);

    const doneAfterStop = await fetch(`${baseUrl}/api/tasks/t-run/status`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ status: "done" }),
    });
    expect(doneAfterStop.status).toBe(200);

    // Reopen done -> needs_review
    const reopenRes = await fetch(`${baseUrl}/api/tasks/t-run/status`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ status: "needs_review" }),
    });
    expect(reopenRes.status).toBe(200);

    // Guard: unlanded worktree task cannot be marked done before Land (409)
    const unlandedDone = await fetch(`${baseUrl}/api/tasks/t-wt/status`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ status: "done" }),
    });
    expect(unlandedDone.status).toBe(409);

    // Force Done bypasses unlanded worktree guard (200), then reopen for sync-land & land tests
    const forcedDone = await fetch(`${baseUrl}/api/tasks/t-wt/status`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ status: "done", force: true }),
    });
    expect(forcedDone.status).toBe(200);
    await fetch(`${baseUrl}/api/tasks/t-wt/status`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ status: "needs_review" }),
    });

    // POST /api/tasks/:id/sync-land reconciles landStatus and returns updated task
    const syncRes = await fetch(`${baseUrl}/api/tasks/t-wt/sync-land`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    expect(syncRes.status).toBe(200);
    const syncBody = (await syncRes.json()) as {
      ok: boolean;
      updated: boolean;
      task: AgentTask;
    };
    expect(syncBody.ok).toBe(true);
    expect(syncBody.updated).toBe(true);
    expect(syncBody.task.landStatus).toBe("landed");

    // Land task -> 200 -> then Done succeeds
    const landRes = await fetch(`${baseUrl}/api/tasks/t-wt/land`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ createPr: false }),
    });
    expect(landRes.status).toBe(200);
    expect(mock.calls.landTask).toEqual([{ taskId: "t-wt", createPr: false }]);

    const doneAfterLand = await fetch(`${baseUrl}/api/tasks/t-wt/status`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ status: "done" }),
    });
    expect(doneAfterLand.status).toBe(200);

    // Unknown task -> 404
    const missing = await fetch(`${baseUrl}/api/tasks/does-not-exist`, { headers: authHeaders });
    expect(missing.status).toBe(404);
  });

  it("projects lightweight remote snapshots, supports gzip, and returns snapshot on chat actions", async () => {
    const bigBase64 = `data:image/png;base64,${"A".repeat(200_000)}`;
    const hugeOutput = "x".repeat(8_000) + "FINAL_MARKER";
    const heavyTask = makeTask({
      id: "t-heavy",
      latestOutput: hugeOutput,
      workerPrompt: "P".repeat(50_000),
      activities: Array.from({ length: 40 }, (_, i) => ({
        id: `act-${i}`,
        kind: "command",
        title: `step ${i}`,
        detail: "D".repeat(2_000),
        timestamp: new Date().toISOString(),
      })),
    });

    let currentSnapshot: AppSnapshot = {
      ...makeSnapshot([heavyTask]),
      messages: [
        {
          id: "m-1",
          role: "user",
          text: "スクショを見て",
          attachments: [
            {
              id: "att-img",
              kind: "image",
              label: "capture.png",
              imagePath: "/tmp/capture.png",
              imageDataUrl: bigBase64,
              metadataText: "M".repeat(50_000),
            },
          ],
          toolChips: [],
          isStreaming: false,
          createdAt: new Date().toISOString(),
        },
      ],
      browserTabs: [
        {
          id: "tab-1",
          title: "Preview",
          url: "http://localhost:3000",
          isLoading: false,
          canGoBack: false,
          canGoForward: false,
          consoleErrorCount: 0,
          networkErrorCount: 0,
        },
      ],
      remoteAccessToken: "secret-should-not-be-in-snapshot",
    };

    const projected = buildRemoteSnapshot(currentSnapshot);
    const projectedJson = JSON.stringify(projected);
    expect(projectedJson.length).toBeLessThan(10_000);
    expect(projectedJson).not.toContain("AAAA");
    expect(projectedJson).not.toContain("secret-should-not-be-in-snapshot");
    expect(projectedJson).not.toContain("consoleErrorCount");
    expect(projectedJson).toContain("FINAL_MARKER");
    const projTabs = projected.browserTabs as Array<{ id: string; title: string; url: string }>;
    expect(projTabs).toHaveLength(1);
    expect(projTabs[0]).toMatchObject({
      id: "tab-1",
      title: "Preview",
      url: "http://localhost:3000",
    });
    const projTasks = projected.tasks as Array<{ activities: unknown[]; latestOutput: string }>;
    expect(projTasks[0].activities).toEqual([]);
    expect(projTasks[0].latestOutput.length).toBeLessThanOrEqual(3_000);

    const mock = createMockBridgeController([heavyTask]);
    const customController: RemoteBridgeController = {
      ...mock.controller,
      getSnapshot: () => currentSnapshot,
      sendMessage: async (payload) => {
        await mock.controller.sendMessage(payload);
        currentSnapshot = {
          ...currentSnapshot,
          activeResponderCount: 1,
          messages: [
            ...currentSnapshot.messages,
            {
              id: "m-user-2",
              role: "user",
              text: payload.text,
              attachments: payload.attachments,
              toolChips: [],
              isStreaming: false,
              createdAt: new Date().toISOString(),
            },
            {
              id: "m-asst-2",
              role: "assistant",
              provider: "codex",
              text: "",
              attachments: [],
              toolChips: [],
              isStreaming: true,
              createdAt: new Date().toISOString(),
            },
          ],
        };
      },
    };

    const server = new RemoteBridgeServer(customController, {
      host: "127.0.0.1",
      port: 0,
      token: "remote-opt-token-1234567890abcdef",
      sseThrottleMs: 120,
      detectNetwork: () => ({ tailscaleIp: null, magicDnsName: null, lanIp: "127.0.0.1" }),
    });
    activeServers.push(server);
    await server.start();
    const baseUrl = `http://127.0.0.1:${server.getPort()}`;
    const authHeaders = {
      Authorization: `Bearer ${server.getToken()}`,
      "Content-Type": "application/json",
    };

    // GET /api/snapshot returns gzip-compressed lightweight snapshot when accepted
    const snapRes = await fetch(`${baseUrl}/api/snapshot`, {
      headers: { Authorization: `Bearer ${server.getToken()}`, "Accept-Encoding": "gzip" },
    });
    expect(snapRes.status).toBe(200);
    expect(snapRes.headers.get("content-encoding")).toBe("gzip");
    const snapBody = (await snapRes.json()) as AppSnapshot & { remoteAccessToken?: string };
    expect(snapBody.remoteAccessToken).toBeUndefined();
    expect(snapBody.messages[0].attachments[0].imageDataUrl).toBeUndefined();

    // POST /api/chat/send immediately includes the updated lightweight snapshot
    const sendRes = await fetch(`${baseUrl}/api/chat/send`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ text: "こんにちは" }),
    });
    expect(sendRes.status).toBe(200);
    const sendJson = (await sendRes.json()) as { ok: boolean; snapshot?: AppSnapshot };
    expect(sendJson.ok).toBe(true);
    expect(sendJson.snapshot?.activeResponderCount).toBe(1);
    expect(sendJson.snapshot?.messages.map((m) => m.id)).toContain("m-asst-2");
  });

  it("deduplicates desktop-only updates and throttles rapid SSE streaming deltas while flushing completion immediately", async () => {
    const baseSnap = makeSnapshot([makeTask()]);
    let snap: AppSnapshot = {
      ...baseSnap,
      activeResponderCount: 1,
      messages: [
        {
          id: "m-stream",
          role: "assistant",
          provider: "codex",
          text: "",
          attachments: [],
          toolChips: [],
          isStreaming: true,
          createdAt: new Date().toISOString(),
        },
      ],
    };

    const mock = createMockBridgeController([makeTask()]);
    const server = new RemoteBridgeServer(
      { ...mock.controller, getSnapshot: () => snap },
      {
        host: "127.0.0.1",
        port: 0,
        token: "sse-throttle-token-1234567890abcd",
        sseThrottleMs: 120,
        detectNetwork: () => ({ tailscaleIp: null, magicDnsName: null, lanIp: "127.0.0.1" }),
      },
    );
    activeServers.push(server);
    await server.start();
    const baseUrl = `http://127.0.0.1:${server.getPort()}`;

    const parsedSnapshots = await new Promise<AppSnapshot[]>((resolve, reject) => {
      const received: AppSnapshot[] = [];
      let buffer = "";
      let pushedBursts = false;
      const req = http.get(
        `${baseUrl}/api/events?token=${encodeURIComponent(server.getToken())}`,
        (res) => {
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => {
            buffer += chunk;
            const parts = buffer.split("\n\n");
            buffer = parts.pop() ?? "";
            for (const part of parts) {
              const dataLine = part
                .split("\n")
                .find((line) => line.startsWith("data: "));
              if (!dataLine) continue;
              const parsed = JSON.parse(dataLine.slice("data: ".length)) as AppSnapshot;
              received.push(parsed);

              if (!pushedBursts) {
                pushedBursts = true;
                // 1. Desktop-only change (isPickingElement / showTaskSidebar) should be deduplicated and NOT sent
                server.publishSnapshot({
                  ...snap,
                  isPickingElement: true,
                  showTaskSidebar: false,
                });

                // 2. Rapid streaming text burst (10 deltas within same tick) should coalesce
                for (let i = 1; i <= 10; i++) {
                  snap = {
                    ...snap,
                    messages: [
                      {
                        ...snap.messages[0],
                        text: `chunk-${i}`,
                      },
                    ],
                  };
                  server.publishSnapshot(snap);
                }

                // 3. After throttle window delivers coalesced delta, send final completion
                setTimeout(() => {
                  snap = {
                    ...snap,
                    activeResponderCount: 0,
                    messages: [
                      {
                        ...snap.messages[0],
                        text: "final-answer",
                        isStreaming: false,
                      },
                    ],
                  };
                  server.publishSnapshot(snap);
                }, 180);
              } else if (parsed.activeResponderCount === 0 && parsed.messages[0]?.text === "final-answer") {
                req.destroy();
                resolve(received);
              }
            }
          });
        },
      );
      req.on("error", (err) => {
        if (received.every((s) => s.activeResponderCount !== 0)) reject(err);
      });
      setTimeout(() => {
        req.destroy();
        reject(new Error(`Timed out waiting for throttled SSE snapshots (got ${received.length})`));
      }, 3000);
    });

    // Initial + coalesced burst (1-2 frames, far fewer than 11) + final completion
    expect(parsedSnapshots.length).toBeLessThanOrEqual(4);
    expect(parsedSnapshots.length).toBeGreaterThanOrEqual(3);
    const last = parsedSnapshots[parsedSnapshots.length - 1];
    expect(last.activeResponderCount).toBe(0);
    expect(last.messages[0].text).toBe("final-answer");
    expect(last.messages[0].isStreaming).toBe(false);
  });
});

describe("StateStore, ConductorController & SettingsModal Remote Access integration", () => {
  it("persists remote access settings and toggles live server cleanly", async () => {
    const dataDir = makeTempDir("conductor-remote-ctrl-");
    const store = new StateStore(dataDir);
    const initialState = store.load();
    expect(initialState.remoteAccessEnabled).toBe(false);
    expect(initialState.remoteAccessPort).toBe(DEFAULT_REMOTE_ACCESS_PORT);
    expect((initialState.remoteAccessToken ?? "").length).toBeGreaterThanOrEqual(32);

    const controller = new ConductorController({
      store,
      browser: createFakeBrowserManager(),
      onSnapshot: () => {},
      detectRemoteNetwork: () => ({
        tailscaleIp: "100.121.247.7",
        magicDnsName: "mac.tail.ts.net",
        lanIp: "192.168.0.10",
      }),
    });

    try {
      const snapBefore = controller.getSnapshot();
      expect(snapBefore.remoteAccessEnabled).toBe(false);
      expect(snapBefore.remoteAccess?.running).toBe(false);

      // Use high ephemeral-ish port for test stability
      const portStatus = await controller.setRemoteAccessPort(14789);
      expect(portStatus.port).toBe(14789);
      expect(portStatus.running).toBe(false);

      const started = await controller.setRemoteAccessEnabled(true);
      expect(started.enabled).toBe(true);
      expect(started.running).toBe(true);
      expect(started.url).toBe("http://100.121.247.7:14789");
      expect(started.tailscaleUrl).toBe("http://100.121.247.7:14789");
      expect(started.magicDnsUrl).toBe("http://mac.tail.ts.net:14789");
      expect(started.lanUrl).toBe("http://192.168.0.10:14789");
      expect(started.connectUri).toContain("conductor://connect?");
      expect(started.linkUri).toContain("conductor://link?");

      const prevToken = started.token;
      const rotated = controller.regenerateRemoteAccessToken();
      expect(rotated.token).not.toBe(prevToken);

      // Verify persisted on disk
      const persisted = store.load();
      expect(persisted.remoteAccessEnabled).toBe(true);
      expect(persisted.remoteAccessPort).toBe(14789);
      expect(persisted.remoteAccessToken).toBe(rotated.token);

      const stopped = await controller.setRemoteAccessEnabled(false);
      expect(stopped.enabled).toBe(false);
      expect(stopped.running).toBe(false);
    } finally {
      await controller.shutdown();
    }
  });

  it("renders Remote Access controls in SettingsModal", () => {
    const html = renderToStaticMarkup(
      <SettingsModal
        defaultIntegrationMode="feature-branch"
        preferredLanguage="ja"
        remoteAccess={{
          enabled: true,
          running: true,
          port: 4789,
          token: "abcdef0123456789abcdef0123456789",
          bindHost: "0.0.0.0",
          tailscaleIp: "100.121.247.7",
          magicDnsName: "macbook-pro.taile00453.ts.net",
          lanIp: "192.168.1.5",
          url: "http://100.121.247.7:4789",
          magicDnsUrl: "http://macbook-pro.taile00453.ts.net:4789",
          connectUri:
            "conductor://connect?url=http%3A%2F%2F100.121.247.7%3A4789&token=abcdef0123456789abcdef0123456789",
          connectedClients: 2,
          error: null,
        }}
        projects={[]}
        onClose={vi.fn()}
        onSetDefaultIntegrationMode={vi.fn()}
        onSetProjectIntegrationMode={vi.fn()}
      />,
    );

    expect(html).toContain('data-testid="remote-access-section"');
    expect(html).toContain('data-testid="remote-access-qr-panel"');
    expect(html).toContain('data-testid="remote-access-qr-download"');
    expect(html).toContain('data-testid="remote-access-qr-pair"');
    expect(html).toContain(
      `href="${ANDROID_APK_DOWNLOAD_URL}"`,
    );
    expect(html).toContain(ANDROID_APK_DOWNLOAD_URL);
    expect(html).toContain('data-testid="remote-access-releases-link"');
    expect(html).toContain(`href="${ANDROID_RELEASES_PAGE_URL}"`);
    expect(html).toContain("GitHub Releases ページを開く");
    expect(html).toContain("100.121.247.7");
    expect(html).toContain("macbook-pro.taile00453.ts.net");
    expect(html).toContain("http://100.121.247.7:4789");
    expect(html).toContain("稼働中 · SSE 2台");
    expect(html).toContain("conductor://connect?");
    expect(html).toContain('data-testid="remote-access-regenerate-token"');
    expect(html).not.toContain('data-testid="remote-access-qr-enable-btn"');
    expect(html).not.toContain('data-testid="remote-access-qr-tailscale-warning"');
  });

  it("shows one-click enable CTA when Remote Bridge is stopped and Tailscale warning when IP is missing", () => {
    const disabledHtml = renderToStaticMarkup(
      <SettingsModal
        defaultIntegrationMode="feature-branch"
        preferredLanguage="ja"
        remoteAccess={{
          enabled: false,
          running: false,
          port: 4789,
          token: "abcdef0123456789abcdef0123456789",
          bindHost: null,
          tailscaleIp: null,
          magicDnsName: null,
          lanIp: "192.168.1.5",
          url: "http://192.168.1.5:4789",
          magicDnsUrl: null,
          connectUri:
            "conductor://connect?url=http%3A%2F%2F192.168.1.5%3A4789&token=abcdef0123456789abcdef0123456789",
          connectedClients: 0,
          error: null,
        }}
        projects={[]}
        onClose={vi.fn()}
        onSetDefaultIntegrationMode={vi.fn()}
        onSetProjectIntegrationMode={vi.fn()}
      />,
    );

    // Step 1 download QR is always available
    expect(disabledHtml).toContain('data-testid="remote-access-qr-download"');
    // Step 2 shows one-click enable CTA instead of pairing QR
    expect(disabledHtml).toContain('data-testid="remote-access-qr-enable-btn"');
    expect(disabledHtml).not.toContain('data-testid="remote-access-qr-pair"');

    // English locale + running without Tailscale IP shows English UI and warning
    const enNoTailscaleHtml = renderToStaticMarkup(
      <SettingsModal
        defaultIntegrationMode="feature-branch"
        preferredLanguage="en"
        remoteAccess={{
          enabled: true,
          running: true,
          port: 4789,
          token: "abcdef0123456789abcdef0123456789",
          bindHost: "0.0.0.0",
          tailscaleIp: null,
          magicDnsName: null,
          lanIp: "192.168.1.5",
          url: "http://192.168.1.5:4789",
          magicDnsUrl: null,
          connectUri:
            "conductor://connect?url=http%3A%2F%2F192.168.1.5%3A4789&token=abcdef0123456789abcdef0123456789",
          connectedClients: 0,
          error: null,
        }}
        projects={[]}
        onClose={vi.fn()}
        onSetDefaultIntegrationMode={vi.fn()}
        onSetProjectIntegrationMode={vi.fn()}
      />,
    );

    expect(enNoTailscaleHtml).toContain("Android Quick Setup (QR Code)");
    expect(enNoTailscaleHtml).toContain("Download Android App");
    expect(enNoTailscaleHtml).toContain("Open GitHub Releases page");
    expect(enNoTailscaleHtml).toContain(`href="${ANDROID_APK_DOWNLOAD_URL}"`);
    expect(enNoTailscaleHtml).toContain("Link with Desktop (Pairing)");
    expect(enNoTailscaleHtml).toContain('data-testid="remote-access-qr-pair"');
    expect(enNoTailscaleHtml).toContain('data-testid="remote-access-qr-tailscale-warning"');
    expect(enNoTailscaleHtml).toContain('data-testid="remote-access-qr-endpoint-selector"');
    expect(enNoTailscaleHtml).toContain('data-testid="remote-access-qr-endpoint-url"');
    expect(enNoTailscaleHtml).toContain("http://192.168.1.5:4789");
  });

  it("renders Tailscale IP, MagicDNS, LAN, and Tailscale-unavailable states in Step 2 QR pairing", () => {
    const token = "abcdef0123456789abcdef0123456789";
    const fullRemoteAccess = {
      enabled: true,
      running: true,
      port: 4789,
      token,
      bindHost: "0.0.0.0",
      tailscaleIp: "100.121.247.7",
      magicDnsName: "macbook-pro.taile00453.ts.net",
      lanIp: "192.168.1.5",
      url: "http://100.121.247.7:4789",
      tailscaleUrl: "http://100.121.247.7:4789",
      magicDnsUrl: "http://macbook-pro.taile00453.ts.net:4789",
      lanUrl: "http://192.168.1.5:4789",
      connectUri: buildConductorConnectUri("http://100.121.247.7:4789", token),
      linkUri: buildConductorLinkUri("http://100.121.247.7:4789", token),
      connectedClients: 1,
      error: null,
    };

    // 1. Default selects Tailscale IP and encodes conductor://link?... QR
    const tsIpHtml = renderToStaticMarkup(
      <RemoteAccessSettingsSection remoteAccess={fullRemoteAccess} locale="ja" />,
    );
    const tsIpQr = buildQrSvgData(buildConductorLinkUri("http://100.121.247.7:4789", token))!;
    expect(tsIpHtml).toContain('data-testid="remote-access-qr-endpoint-selector"');
    expect(tsIpHtml).toContain('data-testid="remote-access-qr-tailscale-variant"');
    expect(tsIpHtml).toContain('data-testid="remote-access-qr-endpoint-url"');
    expect(tsIpHtml).toContain("http://100.121.247.7:4789");
    expect(tsIpHtml).toContain(`d="${tsIpQr.pathD}"`);

    // 2. MagicDNS selection encodes MagicDNS URL in conductor://link?... QR
    const magicDnsHtml = renderToStaticMarkup(
      <RemoteAccessSettingsSection
        remoteAccess={fullRemoteAccess}
        locale="ja"
        initialPairingTransport="tailscale"
        initialTailscaleAddressKind="magicdns"
      />,
    );
    const magicDnsQr = buildQrSvgData(
      buildConductorLinkUri("http://macbook-pro.taile00453.ts.net:4789", token),
    )!;
    expect(magicDnsHtml).toContain("http://macbook-pro.taile00453.ts.net:4789");
    expect(magicDnsHtml).toContain(`d="${magicDnsQr.pathD}"`);
    expect(magicDnsHtml).not.toContain(`d="${tsIpQr.pathD}"`);

    // 3. LAN selection encodes LAN IP URL in conductor://link?... QR
    const lanHtml = renderToStaticMarkup(
      <RemoteAccessSettingsSection
        remoteAccess={fullRemoteAccess}
        locale="ja"
        initialPairingTransport="lan"
      />,
    );
    const lanQr = buildQrSvgData(buildConductorLinkUri("http://192.168.1.5:4789", token))!;
    expect(lanHtml).toContain("http://192.168.1.5:4789");
    expect(lanHtml).toContain(`d="${lanQr.pathD}"`);

    // 4. Tailscale tab selected when Tailscale is disconnected shows start hint & LAN switch button
    const disconnectedTsHtml = renderToStaticMarkup(
      <RemoteAccessSettingsSection
        remoteAccess={{
          ...fullRemoteAccess,
          tailscaleIp: null,
          magicDnsName: null,
          tailscaleUrl: null,
          magicDnsUrl: null,
          url: "http://192.168.1.5:4789",
        }}
        locale="ja"
        initialPairingTransport="tailscale"
      />,
    );
    expect(disconnectedTsHtml).toContain('data-testid="remote-access-qr-tailscale-unavailable"');
    expect(disconnectedTsHtml).toContain("Tailscale が未接続です");
    expect(disconnectedTsHtml).toContain("Tailscale を起動してログインしたあと");
    expect(disconnectedTsHtml).toContain('data-testid="remote-access-qr-switch-lan"');
    expect(disconnectedTsHtml).not.toContain('data-testid="remote-access-qr-pair"');
  });

  it("accepts multi-image attachments on POST /api/chat/send, persists them via StateStore, ignores client imagePath, and serves GET /api/attachments/:id", async () => {
    const tmpDir = makeTempDir("conductor-remote-images-");
    const store = new StateStore(tmpDir);
    const pngBytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
      "base64",
    );
    const jpgBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
    const pngDataUrl = `data:image/png;base64,${pngBytes.toString("base64")}`;
    const jpgDataUrl = `data:image/jpeg;base64,${jpgBytes.toString("base64")}`;

    const mock = createMockBridgeController();
    let currentSnapshot = makeSnapshot([]);
    const controller: RemoteBridgeController = {
      ...mock.controller,
      getSnapshot: () => currentSnapshot,
      saveRemoteImageAttachment: ({ buffer, mimeType }) =>
        store.saveImageBuffer(buffer, mimeType, "mobile"),
      sendMessage: async (payload) => {
        await mock.controller.sendMessage(payload);
        currentSnapshot = {
          ...currentSnapshot,
          messages: [
            ...currentSnapshot.messages,
            {
              id: `u-${currentSnapshot.messages.length + 1}`,
              role: "user",
              text: payload.text || "(添付を参照してください)",
              attachments: payload.attachments,
              toolChips: [],
              isStreaming: false,
              createdAt: new Date().toISOString(),
            },
          ],
        };
      },
    };

    const server = new RemoteBridgeServer(controller, {
      host: "127.0.0.1",
      port: 0,
      token: "img-test-token-1234567890abcdef",
      detectNetwork: () => ({ tailscaleIp: null, magicDnsName: null, lanIp: "127.0.0.1" }),
    });
    activeServers.push(server);
    await server.start();
    const baseUrl = `http://127.0.0.1:${server.getPort()}`;
    const authHeaders = {
      Authorization: `Bearer ${server.getToken()}`,
      "Content-Type": "application/json",
    };

    // Image-only send with 2 images (PNG + JPEG) and spoofed client imagePath
    const sendRes = await fetch(`${baseUrl}/api/chat/send`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        text: "",
        attachments: [
          {
            id: "att-png-1",
            kind: "image",
            label: "screen.png",
            imagePath: "/etc/passwd",
            imageDataUrl: pngDataUrl,
          },
          {
            id: "att-jpg-2",
            kind: "image",
            label: "photo.jpg",
            imageDataUrl: jpgDataUrl,
          },
        ],
      }),
    });
    expect(sendRes.status).toBe(200);
    const sendJson = (await sendRes.json()) as { ok: boolean; snapshot?: AppSnapshot };
    expect(sendJson.ok).toBe(true);
    expect(mock.calls.sendMessage).toHaveLength(1);
    const sentAtts = mock.calls.sendMessage[0].attachments;
    expect(sentAtts).toHaveLength(2);

    // Server persisted both files into attachmentsDir with proper extensions & ignored spoofed imagePath
    expect(sentAtts[0].id).toBe("att-png-1");
    expect(sentAtts[0].imagePath).toBeTruthy();
    expect(sentAtts[0].imagePath).not.toBe("/etc/passwd");
    expect(sentAtts[0].imagePath!.startsWith(store.attachmentsDir)).toBe(true);
    expect(sentAtts[0].imagePath!.endsWith(".png")).toBe(true);
    expect(fs.readFileSync(sentAtts[0].imagePath!)).toEqual(pngBytes);

    expect(sentAtts[1].id).toBe("att-jpg-2");
    expect(sentAtts[1].imagePath!.endsWith(".jpg")).toBe(true);
    expect(fs.readFileSync(sentAtts[1].imagePath!)).toEqual(jpgBytes);

    // Remote snapshot remains lightweight (no imageDataUrl in snapshot)
    expect(sendJson.snapshot?.messages[0].attachments).toHaveLength(2);
    expect(sendJson.snapshot?.messages[0].attachments[0].imageDataUrl).toBeUndefined();

    // Unauthenticated GET /api/attachments/:id is rejected with 401
    const unauthImg = await fetch(`${baseUrl}/api/attachments/att-png-1`);
    expect(unauthImg.status).toBe(401);

    // Authenticated GET /api/attachments/:id serves the exact binary image + content-type
    const fetchedPng = await fetch(`${baseUrl}/api/attachments/att-png-1`, {
      headers: { Authorization: `Bearer ${server.getToken()}` },
    });
    expect(fetchedPng.status).toBe(200);
    expect(fetchedPng.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await fetchedPng.arrayBuffer())).toEqual(pngBytes);

    const fetchedJpg = await fetch(`${baseUrl}/api/attachments/att-jpg-2`, {
      headers: { Authorization: `Bearer ${server.getToken()}` },
    });
    expect(fetchedJpg.status).toBe(200);
    expect(fetchedJpg.headers.get("content-type")).toBe("image/jpeg");
    expect(Buffer.from(await fetchedJpg.arrayBuffer())).toEqual(jpgBytes);

    // Unknown attachment -> 404
    const missingImg = await fetch(`${baseUrl}/api/attachments/no-such-id`, {
      headers: { Authorization: `Bearer ${server.getToken()}` },
    });
    expect(missingImg.status).toBe(404);

    // Invalid imageDataUrl -> 400
    const badImg = await fetch(`${baseUrl}/api/chat/send`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        text: "bad image",
        attachments: [{ id: "bad-1", kind: "image", label: "bad.png", imageDataUrl: "not-a-data-url" }],
      }),
    });
    expect(badImg.status).toBe(400);
  });

  it("materializes mobile image attachments inside ConductorController and serves them via getAttachmentImage", async () => {
    const tmpDir = makeTempDir("conductor-ctrl-images-");
    const store = new StateStore(tmpDir);
    const controller = new ConductorController({
      store,
      browser: createFakeBrowserManager(),
      onSnapshot: () => {},
      detectRemoteNetwork: () => ({ tailscaleIp: null, magicDnsName: null, lanIp: "127.0.0.1" }),
    });
    try {
      const pngBytes = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
        "base64",
      );
      const saved = controller.saveRemoteImageAttachment({
        buffer: pngBytes,
        mimeType: "image/png",
        label: "mobile-shot.png",
      });
      expect(saved.imagePath.startsWith(store.attachmentsDir)).toBe(true);
      expect(fs.existsSync(saved.imagePath)).toBe(true);

      // Also test getAttachmentImage after saving a message with an imageDataUrl-only attachment
      await controller.sendMessage({
        text: "",
        attachments: [
          {
            id: "ctrl-att-1",
            kind: "image",
            label: "from-android.png",
            imageDataUrl: saved.imageDataUrl,
          },
        ],
      });
      const userMsg = controller.getSnapshot().messages.find((m) => m.role === "user");
      expect(userMsg?.attachments[0]?.imagePath).toBeTruthy();
      expect(fs.existsSync(userMsg!.attachments[0]!.imagePath!)).toBe(true);

      const served = controller.getAttachmentImage("ctrl-att-1");
      expect(served).not.toBeNull();
      expect(served!.mimeType).toBe("image/png");
      expect(served!.buffer).toEqual(pngBytes);
    } finally {
      await controller.shutdown();
    }
  });
});

describe("RemoteBridgeServer authenticated local image media endpoint (/api/media/image)", () => {
  // Minimal valid 1x1 PNG bytes
  const TINY_PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );

  it("serves local images with Bearer auth, supports spaces, file:// URLs, relative base dir, HEAD, and ETag 304", async () => {
    const tmpDir = makeTempDir("conductor-remote-img-");
    const spacedDir = path.join(tmpDir, "Application Support", "shots");
    fs.mkdirSync(spacedDir, { recursive: true });
    const imgPath = path.join(spacedDir, "after view.png");
    fs.writeFileSync(imgPath, TINY_PNG);

    const { controller } = createMockBridgeController([]);
    const srv = new RemoteBridgeServer(controller, {
      host: "127.0.0.1",
      port: 0,
      token: "media-test-token-123456",
      detectNetwork: () => ({ tailscaleIp: null, magicDnsName: null, lanIp: "127.0.0.1" }),
    });
    activeServers.push(srv);
    await srv.start();
    const baseUrl = `http://127.0.0.1:${srv.getPort()}`;

    // 1. Unauthenticated request is rejected with 401
    const unauth = await fetch(
      `${baseUrl}/api/media/image?path=${encodeURIComponent(imgPath)}`,
    );
    expect(unauth.status).toBe(401);

    // 2. Query-param token is NOT accepted on /api/media/image (Bearer header required)
    const queryTokenRes = await fetch(
      `${baseUrl}/api/media/image?path=${encodeURIComponent(imgPath)}&token=media-test-token-123456`,
    );
    expect(queryTokenRes.status).toBe(401);

    // 3. Authenticated GET with absolute path containing spaces succeeds
    const okRes = await fetch(
      `${baseUrl}/api/media/image?path=${encodeURIComponent(imgPath)}`,
      { headers: { Authorization: "Bearer media-test-token-123456" } },
    );
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("content-type")).toBe("image/png");
    expect(okRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(okRes.headers.get("content-security-policy")).toContain("sandbox");
    const etag = okRes.headers.get("etag");
    expect(etag).toBeTruthy();
    const bodyBuf = Buffer.from(await okRes.arrayBuffer());
    expect(bodyBuf.equals(TINY_PNG)).toBe(true);

    // 4. Conditional GET with matching ETag returns 304
    const notModRes = await fetch(
      `${baseUrl}/api/media/image?path=${encodeURIComponent(imgPath)}`,
      {
        headers: {
          Authorization: "Bearer media-test-token-123456",
          "If-None-Match": etag!,
        },
      },
    );
    expect(notModRes.status).toBe(304);

    // 5. HEAD request returns headers with empty body
    const headRes = await fetch(
      `${baseUrl}/api/media/image?path=${encodeURIComponent(imgPath)}`,
      {
        method: "HEAD",
        headers: { Authorization: "Bearer media-test-token-123456" },
      },
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("content-type")).toBe("image/png");
    expect(Number(headRes.headers.get("content-length"))).toBe(TINY_PNG.length);
    expect((await headRes.arrayBuffer()).byteLength).toBe(0);

    // 6. file:// URL works
    const fileUrl = `file://${imgPath.split(path.sep).map(encodeURIComponent).join("/")}`;
    const fileUrlRes = await fetch(
      `${baseUrl}/api/media/image?path=${encodeURIComponent(fileUrl)}`,
      { headers: { Authorization: "Bearer media-test-token-123456" } },
    );
    expect(fileUrlRes.status).toBe(200);
    expect(Buffer.from(await fileUrlRes.arrayBuffer()).equals(TINY_PNG)).toBe(true);

    // 7. Relative path resolved against `base` directory works
    const relRes = await fetch(
      `${baseUrl}/api/media/image?path=${encodeURIComponent("shots/after view.png")}&base=${encodeURIComponent(path.join(tmpDir, "Application Support"))}`,
      { headers: { Authorization: "Bearer media-test-token-123456" } },
    );
    expect(relRes.status).toBe(200);
    expect(Buffer.from(await relRes.arrayBuffer()).equals(TINY_PNG)).toBe(true);
  });

  it("blocks non-image files, symlinks to non-image files, missing path, and returns 404 for nonexistent images", async () => {
    const tmpDir = makeTempDir("conductor-remote-img-sec-");
    const secretFile = path.join(tmpDir, "secret.env");
    fs.writeFileSync(secretFile, "API_KEY=top-secret");
    const evilSymlink = path.join(tmpDir, "disguised.png");
    fs.symlinkSync(secretFile, evilSymlink);

    const { controller } = createMockBridgeController([]);
    const srv = new RemoteBridgeServer(controller, {
      host: "127.0.0.1",
      port: 0,
      token: "media-sec-token-123456",
      detectNetwork: () => ({ tailscaleIp: null, magicDnsName: null, lanIp: "127.0.0.1" }),
    });
    activeServers.push(srv);
    await srv.start();
    const baseUrl = `http://127.0.0.1:${srv.getPort()}`;
    const headers = { Authorization: "Bearer media-sec-token-123456" };

    // Missing path param -> 400
    const missingParam = await fetch(`${baseUrl}/api/media/image`, { headers });
    expect(missingParam.status).toBe(400);

    // Non-image extension -> 400
    const nonImage = await fetch(
      `${baseUrl}/api/media/image?path=${encodeURIComponent(secretFile)}`,
      { headers },
    );
    expect(nonImage.status).toBe(400);

    // Symlink with .png extension pointing to non-image file -> 403
    const symlinkRes = await fetch(
      `${baseUrl}/api/media/image?path=${encodeURIComponent(evilSymlink)}`,
      { headers },
    );
    expect(symlinkRes.status).toBe(403);

    // Nonexistent .png -> 404
    const notFound = await fetch(
      `${baseUrl}/api/media/image?path=${encodeURIComponent(path.join(tmpDir, "missing.png"))}`,
      { headers },
    );
    expect(notFound.status).toBe(404);
  });

  it("preserves attachment imagePath while omitting base64 imageDataUrl in buildRemoteSnapshot", () => {
    const snap = makeSnapshot([]);
    snap.messages = [
      {
        id: "m-att",
        role: "user",
        text: "Check this screenshot",
        attachments: [
          {
            id: "att-1",
            kind: "image",
            label: "ui.png",
            imagePath: "/tmp/ui.png",
            imageDataUrl: "data:image/png;base64,AAAA",
          },
        ],
        toolChips: [],
        isStreaming: false,
        createdAt: new Date().toISOString(),
      },
    ];
    const remote = buildRemoteSnapshot(snap) as {
      messages: Array<{ attachments: Array<Record<string, unknown>> }>;
    };
    expect(remote.messages[0]?.attachments[0]).toEqual({
      id: "att-1",
      kind: "image",
      label: "ui.png",
      imagePath: "/tmp/ui.png",
    });
  });

  it("includes compact activityCount/latestActivity/outputLength in remote snapshots, supports skipGit=1 on /api/tasks/:id, and serves authenticated /api/media/video", async () => {
    const tmpDir = makeTempDir("conductor-remote-task-progress-");
    const sampleMp4Path = path.join(tmpDir, "walkthrough.mp4");
    const mp4Bytes = Buffer.from("00000018667479706d70343200000000", "hex");
    fs.writeFileSync(sampleMp4Path, mp4Bytes);

    const longOutput = "A".repeat(4_500) + "\n## 完了サマリー\nすべて成功しました。";
    const task = makeTask({
      id: "t-live",
      taskNumber: 7,
      status: "running",
      currentStep: "テスト実行中: pnpm test",
      latestOutput: longOutput,
      activities: [
        {
          id: "a1",
          kind: "system",
          title: "Codex ワーカー開始",
          detail: null,
          timestamp: "2026-11-28T01:00:00.000Z",
        },
        {
          id: "a2",
          kind: "command",
          title: "$ pnpm test",
          detail: "PASS test/remote-server.test.tsx",
          timestamp: "2026-11-28T01:01:00.000Z",
        },
      ],
    });

    let gitStatusCalls = 0;
    let worktreeStatusCalls = 0;
    const mock = createMockBridgeController([task]);
    const controller: RemoteBridgeController = {
      ...mock.controller,
      getTaskGitStatus: (id) => {
        gitStatusCalls += 1;
        return mock.controller.getTaskGitStatus(id);
      },
      getTaskWorktreeStatus: (id) => {
        worktreeStatusCalls += 1;
        return mock.controller.getTaskWorktreeStatus(id);
      },
    };

    const srv = new RemoteBridgeServer(controller, {
      host: "127.0.0.1",
      port: 0,
      token: "progress-test-token-123456",
      detectNetwork: () => ({ tailscaleIp: null, magicDnsName: null, lanIp: "127.0.0.1" }),
    });
    activeServers.push(srv);
    await srv.start();
    const baseUrl = `http://127.0.0.1:${srv.getPort()}`;
    const headers = { Authorization: "Bearer progress-test-token-123456" };

    // 1. Remote snapshot includes activityCount, latestActivity, and full outputLength while keeping activities empty
    const snapRes = await fetch(`${baseUrl}/api/snapshot`, { headers });
    expect(snapRes.status).toBe(200);
    const snapJson = (await snapRes.json()) as {
      tasks: Array<{
        activities: unknown[];
        activityCount: number;
        latestActivity?: { id: string; kind: string; title: string };
        outputLength: number;
        latestOutput: string;
      }>;
    };
    expect(snapJson.tasks[0].activities).toEqual([]);
    expect(snapJson.tasks[0].activityCount).toBe(2);
    expect(snapJson.tasks[0].latestActivity?.id).toBe("a2");
    expect(snapJson.tasks[0].latestActivity?.title).toBe("$ pnpm test");
    expect(snapJson.tasks[0].outputLength).toBe(longOutput.length);
    expect(snapJson.tasks[0].latestOutput.length).toBeLessThanOrEqual(3_000);

    // 2. GET /api/tasks/:id?skipGit=1 returns full activities & output without running git subprocesses
    const fastDetailRes = await fetch(`${baseUrl}/api/tasks/t-live?skipGit=1`, { headers });
    expect(fastDetailRes.status).toBe(200);
    const fastDetail = (await fastDetailRes.json()) as {
      ok: boolean;
      task: AgentTask;
      worktreeStatus: TaskWorktreeStatus | null;
      gitStatus: string | null;
    };
    expect(fastDetail.ok).toBe(true);
    expect(fastDetail.task.activities).toHaveLength(2);
    expect(fastDetail.task.latestOutput).toBe(longOutput);
    expect(fastDetail.worktreeStatus).toBeNull();
    expect(fastDetail.gitStatus).toBeNull();
    expect(gitStatusCalls).toBe(0);
    expect(worktreeStatusCalls).toBe(0);

    // 3. Regular GET /api/tasks/:id includes worktreeStatus and gitStatus
    const fullDetailRes = await fetch(`${baseUrl}/api/tasks/t-live`, { headers });
    expect(fullDetailRes.status).toBe(200);
    const fullDetail = (await fullDetailRes.json()) as {
      worktreeStatus: TaskWorktreeStatus | null;
      gitStatus: string | null;
    };
    expect(fullDetail.worktreeStatus?.hasWorktree).toBe(true);
    expect(fullDetail.gitStatus).toBe("M src/app.ts");
    expect(gitStatusCalls).toBe(1);
    expect(worktreeStatusCalls).toBe(1);

    // 4. GET /api/media/video enforces auth and supports Range 206
    const unauthVideo = await fetch(`${baseUrl}/api/media/video?path=${encodeURIComponent(sampleMp4Path)}`);
    expect(unauthVideo.status).toBe(401);

    const okVideo = await fetch(`${baseUrl}/api/media/video?path=${encodeURIComponent(sampleMp4Path)}`, { headers });
    expect(okVideo.status).toBe(200);
    expect(okVideo.headers.get("content-type")).toBe("video/mp4");
    expect(Buffer.from(await okVideo.arrayBuffer()).equals(mp4Bytes)).toBe(true);

    const rangeVideo = await fetch(`${baseUrl}/api/media/video?path=${encodeURIComponent(sampleMp4Path)}`, {
      headers: { ...headers, Range: "bytes=0-3" },
    });
    expect(rangeVideo.status).toBe(206);
    expect(rangeVideo.headers.get("content-range")).toBe(`bytes 0-3/${mp4Bytes.length}`);
    expect(Buffer.from(await rangeVideo.arrayBuffer()).equals(mp4Bytes.subarray(0, 4))).toBe(true);

    // 5. Mobile Web UI HTML exposes live activity log, Markdown, media hydration, and skipGit refresh
    const uiHtml = await (await fetch(`${baseUrl}/`)).text();
    expect(uiHtml).toContain("partitionTaskActivities");
    expect(uiHtml).toContain("mergeTaskForDisplay");
    expect(uiHtml).toContain("hydrateProtectedMedia");
    expect(uiHtml).toContain("?skipGit=1");
  });
});

describe("RemoteBridgeServer authenticated local video streaming (/api/media/video) & mobile web media", () => {
  it("streams local mp4/webm/mov with Range 206 Partial Content, HEAD, If-Range, 416, ETag 304, spaces, and relative base dir", async () => {
    const tmpDir = makeTempDir("conductor-remote-vid-");
    const spacedDir = path.join(tmpDir, "Application Support", "recordings");
    fs.mkdirSync(spacedDir, { recursive: true });
    const mp4Path = path.join(spacedDir, "ui demo.mp4");
    const movPath = path.join(spacedDir, "screen cap.mov");
    const webmPath = path.join(spacedDir, "clip.webm");
    const mp4Bytes = Buffer.from("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    const movBytes = Buffer.from("MOV-DEMO-BYTES-12345");
    const webmBytes = Buffer.from("WEBM-DEMO-BYTES");
    fs.writeFileSync(mp4Path, mp4Bytes);
    fs.writeFileSync(movPath, movBytes);
    fs.writeFileSync(webmPath, webmBytes);

    const { controller } = createMockBridgeController([]);
    const srv = new RemoteBridgeServer(controller, {
      host: "127.0.0.1",
      port: 0,
      token: "video-test-token-123456",
      detectNetwork: () => ({ tailscaleIp: null, magicDnsName: null, lanIp: "127.0.0.1" }),
    });
    activeServers.push(srv);
    await srv.start();
    const baseUrl = `http://127.0.0.1:${srv.getPort()}`;
    const authHeaders = { Authorization: "Bearer video-test-token-123456" };

    // 1. Unauthenticated and query-token requests rejected with 401
    expect(
      (await fetch(`${baseUrl}/api/media/video?path=${encodeURIComponent(mp4Path)}`)).status,
    ).toBe(401);
    expect(
      (
        await fetch(
          `${baseUrl}/api/media/video?path=${encodeURIComponent(mp4Path)}&token=video-test-token-123456`,
        )
      ).status,
    ).toBe(401);

    // 2. Full GET returns 200 OK + Accept-Ranges: bytes + ETag
    const fullRes = await fetch(
      `${baseUrl}/api/media/video?path=${encodeURIComponent(mp4Path)}`,
      { headers: authHeaders },
    );
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get("content-type")).toBe("video/mp4");
    expect(fullRes.headers.get("accept-ranges")).toBe("bytes");
    expect(Number(fullRes.headers.get("content-length"))).toBe(mp4Bytes.length);
    const etag = fullRes.headers.get("etag");
    expect(etag).toBeTruthy();
    expect(Buffer.from(await fullRes.arrayBuffer()).equals(mp4Bytes)).toBe(true);

    // 3. Conditional GET with If-None-Match (no Range) -> 304
    const notModRes = await fetch(
      `${baseUrl}/api/media/video?path=${encodeURIComponent(mp4Path)}`,
      { headers: { ...authHeaders, "If-None-Match": etag! } },
    );
    expect(notModRes.status).toBe(304);

    // 4. Byte range request -> 206 Partial Content
    const rangeRes = await fetch(
      `${baseUrl}/api/media/video?path=${encodeURIComponent(mp4Path)}`,
      { headers: { ...authHeaders, Range: "bytes=4-11" } },
    );
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-type")).toBe("video/mp4");
    expect(rangeRes.headers.get("accept-ranges")).toBe("bytes");
    expect(rangeRes.headers.get("content-range")).toBe(`bytes 4-11/${mp4Bytes.length}`);
    expect(rangeRes.headers.get("content-length")).toBe("8");
    expect(await rangeRes.text()).toBe("456789AB");

    // 5. Open-ended & suffix Range requests
    const openEndRes = await fetch(
      `${baseUrl}/api/media/video?path=${encodeURIComponent(mp4Path)}`,
      { headers: { ...authHeaders, Range: "bytes=30-" } },
    );
    expect(openEndRes.status).toBe(206);
    expect(openEndRes.headers.get("content-range")).toBe(`bytes 30-35/${mp4Bytes.length}`);
    expect(await openEndRes.text()).toBe("UVWXYZ");

    const suffixRes = await fetch(
      `${baseUrl}/api/media/video?path=${encodeURIComponent(mp4Path)}`,
      { headers: { ...authHeaders, Range: "bytes=-4" } },
    );
    expect(suffixRes.status).toBe(206);
    expect(suffixRes.headers.get("content-range")).toBe(`bytes 32-35/${mp4Bytes.length}`);
    expect(await suffixRes.text()).toBe("WXYZ");

    // 6. HEAD with Range returns 206 + exact Content-Length and empty body
    const headRange = await fetch(
      `${baseUrl}/api/media/video?path=${encodeURIComponent(mp4Path)}`,
      { method: "HEAD", headers: { ...authHeaders, Range: "bytes=0-9" } },
    );
    expect(headRange.status).toBe(206);
    expect(headRange.headers.get("content-range")).toBe(`bytes 0-9/${mp4Bytes.length}`);
    expect(headRange.headers.get("content-length")).toBe("10");
    expect((await headRange.arrayBuffer()).byteLength).toBe(0);

    // 7. If-Range matching ETag -> 206; mismatched If-Range -> 200 full body
    const ifRangeMatch = await fetch(
      `${baseUrl}/api/media/video?path=${encodeURIComponent(mp4Path)}`,
      { headers: { ...authHeaders, Range: "bytes=0-3", "If-Range": etag! } },
    );
    expect(ifRangeMatch.status).toBe(206);
    expect(await ifRangeMatch.text()).toBe("0123");

    const ifRangeMismatch = await fetch(
      `${baseUrl}/api/media/video?path=${encodeURIComponent(mp4Path)}`,
      { headers: { ...authHeaders, Range: "bytes=0-3", "If-Range": '"stale-etag"' } },
    );
    expect(ifRangeMismatch.status).toBe(200);
    expect(Buffer.from(await ifRangeMismatch.arrayBuffer()).equals(mp4Bytes)).toBe(true);

    // 8. Unsatisfiable Range -> 416 Range Not Satisfiable
    const badRange = await fetch(
      `${baseUrl}/api/media/video?path=${encodeURIComponent(mp4Path)}`,
      { headers: { ...authHeaders, Range: "bytes=999-1050" } },
    );
    expect(badRange.status).toBe(416);
    expect(badRange.headers.get("content-range")).toBe(`bytes */${mp4Bytes.length}`);

    // 9. .mov serves video/mp4 playback Content-Type; .webm serves video/webm; relative base dir works
    const movRes = await fetch(
      `${baseUrl}/api/media/video?path=${encodeURIComponent("recordings/screen cap.mov")}&base=${encodeURIComponent(path.join(tmpDir, "Application Support"))}`,
      { headers: authHeaders },
    );
    expect(movRes.status).toBe(200);
    expect(movRes.headers.get("content-type")).toBe("video/mp4");
    expect(Buffer.from(await movRes.arrayBuffer()).equals(movBytes)).toBe(true);

    const webmRes = await fetch(
      `${baseUrl}/api/media/video?path=${encodeURIComponent(`file://${webmPath.split(path.sep).map(encodeURIComponent).join("/")}`)}`,
      { headers: authHeaders },
    );
    expect(webmRes.status).toBe(200);
    expect(webmRes.headers.get("content-type")).toBe("video/webm");
    expect(Buffer.from(await webmRes.arrayBuffer()).equals(webmBytes)).toBe(true);
  });

  it("blocks non-video files, symlinks to non-video files, and authenticates mobile web media cookie with rotation invalidation", async () => {
    const tmpDir = makeTempDir("conductor-remote-vid-sec-");
    const mp4Path = path.join(tmpDir, "clip.mp4");
    fs.writeFileSync(mp4Path, Buffer.from("0123456789"));
    const secretFile = path.join(tmpDir, "secret.env");
    fs.writeFileSync(secretFile, "SECRET=1");
    const evilLink = path.join(tmpDir, "fake.mp4");
    fs.symlinkSync(secretFile, evilLink);

    const { controller } = createMockBridgeController([]);
    const srv = new RemoteBridgeServer(controller, {
      host: "127.0.0.1",
      port: 0,
      token: "cookie-test-token-123456",
      detectNetwork: () => ({ tailscaleIp: null, magicDnsName: null, lanIp: "127.0.0.1" }),
    });
    activeServers.push(srv);
    await srv.start();
    const baseUrl = `http://127.0.0.1:${srv.getPort()}`;
    const authHeaders = { Authorization: "Bearer cookie-test-token-123456" };

    // Security guards
    expect((await fetch(`${baseUrl}/api/media/video`, { headers: authHeaders })).status).toBe(400);
    expect(
      (await fetch(`${baseUrl}/api/media/video?path=${encodeURIComponent(secretFile)}`, { headers: authHeaders }))
        .status,
    ).toBe(400);
    expect(
      (await fetch(`${baseUrl}/api/media/video?path=${encodeURIComponent(evilLink)}`, { headers: authHeaders }))
        .status,
    ).toBe(403);
    expect(
      (
        await fetch(
          `${baseUrl}/api/media/video?path=${encodeURIComponent(path.join(tmpDir, "missing.mp4"))}`,
          { headers: authHeaders },
        )
      ).status,
    ).toBe(404);

    // Media session cookie flow (used by mobile Web UI <video>/<img> tags)
    const unauthSession = await fetch(`${baseUrl}/api/media/session`, { method: "POST" });
    expect(unauthSession.status).toBe(401);

    const sessionRes = await fetch(`${baseUrl}/api/media/session`, {
      method: "POST",
      headers: authHeaders,
    });
    expect(sessionRes.status).toBe(200);
    const setCookie = sessionRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("conductor_remote_media=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    const cookiePair = setCookie.split(";")[0]!;

    // Cookie authorizes /api/media/video Range requests
    const cookieVideo = await fetch(
      `${baseUrl}/api/media/video?path=${encodeURIComponent(mp4Path)}`,
      { headers: { Cookie: cookiePair, Range: "bytes=2-5" } },
    );
    expect(cookieVideo.status).toBe(206);
    expect(await cookieVideo.text()).toBe("2345");

    // Cookie does NOT authorize general REST APIs like /api/snapshot
    const cookieSnapshot = await fetch(`${baseUrl}/api/snapshot`, {
      headers: { Cookie: cookiePair },
    });
    expect(cookieSnapshot.status).toBe(401);

    // Rotating the token immediately invalidates the old media cookie
    srv.setToken("rotated-video-token-999999");
    const staleCookieVideo = await fetch(
      `${baseUrl}/api/media/video?path=${encodeURIComponent(mp4Path)}`,
      { headers: { Cookie: cookiePair } },
    );
    expect(staleCookieVideo.status).toBe(401);

    // DELETE /api/media/session clears the cookie
    const clearRes = await fetch(`${baseUrl}/api/media/session`, { method: "DELETE" });
    expect(clearRes.status).toBe(200);
    expect(clearRes.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("renders valid mobile Web UI JavaScript that turns Markdown/HTML videos and images into inline players and lightbox cards", async () => {
    const { controller } = createMockBridgeController([]);
    const srv = new RemoteBridgeServer(controller, {
      host: "127.0.0.1",
      port: 0,
      token: "web-ui-test-token-123456",
      detectNetwork: () => ({ tailscaleIp: null, magicDnsName: null, lanIp: "127.0.0.1" }),
    });
    activeServers.push(srv);
    await srv.start();
    const baseUrl = `http://127.0.0.1:${srv.getPort()}`;

    const html = await (await fetch(`${baseUrl}/`)).text();
    const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
    expect(scriptMatch).not.toBeNull();
    const scriptBody = scriptMatch![1]!;

    // Syntax-check the entire inline script body
    expect(() => new Function(scriptBody)).not.toThrow();

    // Strip the auto-boot IIFE and DOM listeners so we can invoke the pure Markdown helpers in Node
    const helpersOnly = scriptBody.slice(0, scriptBody.indexOf("document.addEventListener("));
    const loadHelpers = new Function(
      "localStorage",
      `${helpersOnly}\nreturn { isVideoSrc, resolveMediaUrl, renderMarkdownRichHtml };`,
    ) as (ls: { getItem: (k: string) => string | null }) => {
      isVideoSrc: (s: string) => boolean;
      resolveMediaUrl: (src: string, base: string, isVideo: boolean) => { ok: boolean; url?: string; error?: string };
      renderMarkdownRichHtml: (md: string, base: string) => string;
    };
    const helpers = loadHelpers({ getItem: () => null });

    expect(helpers.isVideoSrc("/tmp/demo.mp4")).toBe(true);
    expect(helpers.isVideoSrc("/tmp/walkthrough.webm?v=1")).toBe(true);
    expect(helpers.isVideoSrc("/tmp/screen.MOV")).toBe(true);
    expect(helpers.isVideoSrc("/tmp/shot.png")).toBe(false);

    const rendered = helpers.renderMarkdownRichHtml(
      [
        "完了レポート:",
        "![UIデモ](</Users/dev/Application Support/demo clip.mp4>)",
        "![変更後スクショ](/Users/dev/shot.png)",
        '<video controls><source src="./clip.mov" type="video/quicktime" /></video>',
        "コード例: `![Ignored](/tmp/code.mp4)`",
        "```md",
        "![Fenced](/tmp/fenced.webm)",
        "```",
      ].join("\n"),
      "/repo/worktree",
    );

    expect(rendered).toContain('<video class="media-video" controls playsinline preload="metadata"');
    expect(rendered).toContain("/api/media/video?path=%2FUsers%2Fdev%2FApplication+Support%2Fdemo+clip.mp4");
    expect(rendered).toContain("/api/media/video?path=.%2Fclip.mov&amp;base=%2Frepo%2Fworktree");
    expect(rendered).toContain("/api/media/image?path=%2FUsers%2Fdev%2Fshot.png");
    expect(rendered).toContain("openVideoLightboxFromBtn(this)");
    expect(rendered).toContain("openImageLightboxFromCard(this)");
    expect(rendered).not.toContain("/api/media/video?path=%2Ftmp%2Fcode.mp4");
    expect(rendered).not.toContain("/api/media/video?path=%2Ftmp%2Ffenced.webm");
  });

  it("enables text selection and renders message, code block, and task output copy controls in mobile Web UI", async () => {
    const task = makeTask({
      id: "task-copy-1",
      taskNumber: 42,
      title: "Copyable Task",
      summary: "Summary with `inline` code",
      latestOutput: "完了しました。\n\n```ts\nconst ok = true;\n```",
    });
    const { controller } = createMockBridgeController([task]);
    const srv = new RemoteBridgeServer(controller, {
      host: "127.0.0.1",
      port: 0,
      token: "web-ui-copy-token-123456",
      detectNetwork: () => ({ tailscaleIp: null, magicDnsName: null, lanIp: "127.0.0.1" }),
    });
    activeServers.push(srv);
    await srv.start();
    const baseUrl = `http://127.0.0.1:${srv.getPort()}`;

    const html = await (await fetch(`${baseUrl}/`)).text();
    expect(html).toContain("user-select: text");
    expect(html).toContain("-webkit-user-select: text");
    expect(html).toContain('document.execCommand("copy")');
    expect(html).toContain("hasActiveSelectionWithin");
    expect(html).toContain('data-testid="mobile-task-output-copy-btn"');
    expect(html).toContain('data-testid="mobile-task-summary-copy-btn"');

    const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
    expect(scriptMatch).not.toBeNull();
    const scriptBody = scriptMatch![1]!;
    expect(() => new Function(scriptBody)).not.toThrow();

    const helpersOnly = scriptBody.slice(0, scriptBody.indexOf("function renderChat("));
    const loadHelpers = new Function(
      "localStorage",
      "document",
      `${helpersOnly}\nreturn { renderMarkdown, renderCodeBlockHtml, buildChatMessageHtml };`,
    ) as (
      ls: { getItem: (k: string) => string | null },
      doc: { addEventListener: () => void },
    ) => {
      renderMarkdown: (md: string, base: string) => string;
      renderCodeBlockHtml: (lang: string, code: string) => string;
      buildChatMessageHtml: (m: Record<string, unknown>, tasksById: Map<string, AgentTask>) => string;
    };
    const helpers = loadHelpers({ getItem: () => null }, { addEventListener: () => {} });

    const renderedMd = helpers.renderMarkdown(
      "確認コマンド:\n\n```bash\npnpm check\n```",
      "",
    );
    expect(renderedMd).toContain('class="code-block-wrap"');
    expect(renderedMd).toContain('class="code-block-lang">bash</span>');
    expect(renderedMd).toContain('data-testid="mobile-code-copy-btn"');
    expect(renderedMd).toContain("copyCodeBlock(this, event)");
    expect(renderedMd).toContain("<pre><code>pnpm check</code></pre>");

    const tasksById = new Map<string, AgentTask>([[task.id, task]]);
    const assistantHtml = helpers.buildChatMessageHtml(
      {
        id: "msg-a1",
        role: "assistant",
        provider: "codex",
        text: "応答テキスト\n```ts\nconsole.log(1);\n```",
        isStreaming: false,
      },
      tasksById,
    );
    expect(assistantHtml).toContain('data-testid="mobile-msg-copy-btn"');
    expect(assistantHtml).toContain("copyChatMessage(this, 'msg-a1', event)");
    expect(assistantHtml).toContain('data-testid="mobile-code-copy-btn"');

    const userHtml = helpers.buildChatMessageHtml(
      {
        id: "msg-u1",
        role: "user",
        text: "ユーザーの指示",
      },
      tasksById,
    );
    expect(userHtml).toContain('class="msg-body user-text">ユーザーの指示</div>');
    expect(userHtml).toContain('data-testid="mobile-msg-copy-btn"');

    const taskEventHtml = helpers.buildChatMessageHtml(
      {
        id: "msg-te1",
        role: "taskEvent",
        relatedTaskId: task.id,
        text: "T42 の出力結果",
      },
      tasksById,
    );
    expect(taskEventHtml).toContain('data-testid="mobile-open-task-btn"');
    expect(taskEventHtml).toContain('data-testid="mobile-msg-copy-btn"');
    expect(scriptBody).not.toContain("node.onclick = isClickableTask");
  });

  it("enforces POST /api/chat/send idempotency for client_message_id across retries, concurrent requests, and failed validations", async () => {
    const token = "idempotent-secret-token-1234567890";
    let sendCount = 0;
    let saveImageCount = 0;
    let shouldFailNext = false;
    let releaseFirstSend: (() => void) | null = null;
    const firstSendGate = new Promise<void>((resolve) => {
      releaseFirstSend = resolve;
    });
    const receivedClientIds: Array<string | undefined> = [];
    const messages: AppSnapshot["messages"] = [];
    let activeSessionId = "session-1";

    const controller: RemoteBridgeController = {
      getSnapshot: () => ({
        ...makeSnapshot([]),
        activeChatSessionId: activeSessionId,
        chatSessions: [
          {
            id: "session-1",
            title: "Session 1",
            preview: "",
            messageCount: messages.length,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
          {
            id: "session-2",
            title: "Session 2",
            preview: "",
            messageCount: 0,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ],
        messages: [...messages],
      }),
      saveRemoteImageAttachment: ({ buffer, mimeType }) => {
        saveImageCount += 1;
        return {
          imagePath: `/tmp/remote-img-${saveImageCount}.png`,
          imageDataUrl: `data:${mimeType};base64,${buffer.toString("base64")}`,
        };
      },
      sendMessage: async (payload) => {
        sendCount += 1;
        receivedClientIds.push(payload.clientMessageId);
        if (shouldFailNext) {
          shouldFailNext = false;
          throw new Error("Transient upstream failure");
        }
        if (payload.clientMessageId === "cid-concurrent-1") {
          await firstSendGate;
        }
        messages.push({
          id: `user-msg-${sendCount}`,
          clientMessageId: payload.clientMessageId,
          role: "user",
          text: payload.text,
          attachments: payload.attachments,
          toolChips: [],
          isStreaming: false,
          createdAt: new Date().toISOString(),
        });
      },
      stopMessage: async () => {},
      stopAllResponders: async () => {},
      startFreshChat: async () => {},
      updateTaskStatus: () => ({ ok: true }),
      stopTaskWorker: async () => {},
      landTask: async () => ({
        ok: true,
        mode: "feature-branch",
        action: "landed",
        message: "ok",
      }),
      getTaskGitStatus: () => null,
      getTaskWorktreeStatus: () => null,
    };

    const srv = new RemoteBridgeServer(controller, { port: 0, token });
    activeServers.push(srv);
    await srv.start();
    const baseUrl = `http://127.0.0.1:${srv.getPort()}`;
    const authHeaders = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    // 1. Concurrent double-send with identical client_message_id invokes controller.sendMessage only once
    const p1 = fetch(`${baseUrl}/api/chat/send`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        text: "回線不安定時のメッセージ",
        client_message_id: "cid-concurrent-1",
        chatSessionId: "session-1",
        attachments: [
          {
            id: "img-1",
            kind: "image",
            label: "shot.png",
            imageDataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
          },
        ],
      }),
    });
    // Allow p1 to enter controller.sendMessage before firing duplicate p2
    await new Promise((resolve) => setTimeout(resolve, 25));
    const p2 = fetch(`${baseUrl}/api/chat/send`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        text: "回線不安定時のメッセージ",
        client_message_id: "cid-concurrent-1",
        chatSessionId: "session-1",
        attachments: [
          {
            id: "img-1",
            kind: "image",
            label: "shot.png",
            imageDataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
          },
        ],
      }),
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    releaseFirstSend!();

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const b1 = (await r1.json()) as {
      ok: boolean;
      deduplicated: boolean;
      client_message_id: string;
      userMessageId: string;
      snapshot: { messages: Array<{ id: string; client_message_id?: string; clientMessageId?: string }> };
    };
    const b2 = (await r2.json()) as {
      ok: boolean;
      deduplicated: boolean;
      client_message_id: string;
      userMessageId: string;
    };
    expect(b1.ok).toBe(true);
    expect(b1.deduplicated).toBe(false);
    expect(b1.client_message_id).toBe("cid-concurrent-1");
    expect(b1.userMessageId).toBe("user-msg-1");
    expect(b1.snapshot.messages[0]?.client_message_id).toBe("cid-concurrent-1");
    expect(b1.snapshot.messages[0]?.clientMessageId).toBe("cid-concurrent-1");

    expect(b2.ok).toBe(true);
    expect(b2.deduplicated).toBe(true);
    expect(b2.client_message_id).toBe("cid-concurrent-1");
    expect(b2.userMessageId).toBe("user-msg-1");
    expect(sendCount).toBe(1);
    expect(saveImageCount).toBe(1);
    expect(receivedClientIds).toEqual(["cid-concurrent-1"]);

    // 2. Sequential retry after completion also deduplicates without touching controller or image store
    const r3 = await fetch(`${baseUrl}/api/chat/send`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        text: "回線不安定時のメッセージ",
        client_message_id: "cid-concurrent-1",
        chatSessionId: "session-1",
        attachments: [],
      }),
    });
    expect(r3.status).toBe(200);
    const b3 = (await r3.json()) as { ok: boolean; deduplicated: boolean; userMessageId: string };
    expect(b3.ok).toBe(true);
    expect(b3.deduplicated).toBe(true);
    expect(b3.userMessageId).toBe("user-msg-1");
    expect(sendCount).toBe(1);
    expect(saveImageCount).toBe(1);

    // 3. Failed 409 session_mismatch does NOT lock client_message_id, so retrying on the synced session succeeds
    const conflictRes = await fetch(`${baseUrl}/api/chat/send`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        text: "セッション競合後の再試行",
        client_message_id: "cid-retry-after-409",
        chatSessionId: "session-2",
        attachments: [],
      }),
    });
    expect(conflictRes.status).toBe(409);
    const retryAfterConflict = await fetch(`${baseUrl}/api/chat/send`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        text: "セッション競合後の再試行",
        client_message_id: "cid-retry-after-409",
        chatSessionId: "session-1",
        attachments: [],
      }),
    });
    expect(retryAfterConflict.status).toBe(200);
    const retryConflictBody = (await retryAfterConflict.json()) as {
      ok: boolean;
      deduplicated: boolean;
    };
    expect(retryConflictBody.ok).toBe(true);
    expect(retryConflictBody.deduplicated).toBe(false);
    expect(sendCount).toBe(2);

    // 4. Transient 500 error does NOT lock client_message_id, so retrying succeeds
    shouldFailNext = true;
    const failRes = await fetch(`${baseUrl}/api/chat/send`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        text: "一時エラー後の再試行",
        client_message_id: "cid-retry-after-500",
        chatSessionId: "session-1",
        attachments: [],
      }),
    });
    expect(failRes.status).toBe(500);
    expect(sendCount).toBe(3);

    const recoverRes = await fetch(`${baseUrl}/api/chat/send`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        text: "一時エラー後の再試行",
        client_message_id: "cid-retry-after-500",
        chatSessionId: "session-1",
        attachments: [],
      }),
    });
    expect(recoverRes.status).toBe(200);
    const recoverBody = (await recoverRes.json()) as { ok: boolean; deduplicated: boolean };
    expect(recoverBody.ok).toBe(true);
    expect(recoverBody.deduplicated).toBe(false);
    expect(sendCount).toBe(4);
  });

  it("persists clientMessageId in ConductorController/StateStore and prevents duplicate messages even across restart", async () => {
    const dataDir = makeTempDir("conductor-idempotent-restart-");
    const token = "restart-idempotent-token-1234567890";

    const createWiredController = () => {
      const store = new StateStore(dataDir);
      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
      });
      // Stub responder dispatch so we can count how many responder turns are launched without spawning real CLIs
      const dispatchSpy = vi
        .spyOn(
          ctrl as unknown as { dispatchParallelResponderTurn: (args: unknown) => Promise<void> },
          "dispatchParallelResponderTurn",
        )
        .mockResolvedValue(undefined);
      return { ctrl, dispatchSpy };
    };

    const { ctrl: ctrl1, dispatchSpy: dispatch1 } = createWiredController();
    const srv1 = new RemoteBridgeServer(ctrl1, { port: 0, token });
    activeServers.push(srv1);
    await srv1.start();
    const baseUrl1 = `http://127.0.0.1:${srv1.getPort()}`;
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    // First send via HTTP
    const first = await fetch(`${baseUrl1}/api/chat/send`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        text: "永続冪等テスト",
        client_message_id: "cid-persist-001",
        attachments: [],
      }),
    });
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { ok: boolean; deduplicated: boolean; userMessageId: string };
    expect(firstBody.ok).toBe(true);
    expect(firstBody.deduplicated).toBe(false);
    expect(firstBody.userMessageId).toBeTruthy();
    expect(dispatch1).toHaveBeenCalledTimes(1);

    // Direct controller duplicate call with same clientMessageId is also ignored
    await ctrl1.sendMessage({
      text: "永続冪等テスト",
      attachments: [],
      clientMessageId: "cid-persist-001",
    });
    expect(dispatch1).toHaveBeenCalledTimes(1);
    expect(ctrl1.getSnapshot().messages.filter((m) => m.role === "user")).toHaveLength(1);
    expect(ctrl1.getSnapshot().messages.filter((m) => m.role === "assistant")).toHaveLength(1);

    await srv1.stop();
    await ctrl1.shutdown();

    // Simulate desktop restart: brand-new ConductorController + RemoteBridgeServer loaded from StateStore
    const { ctrl: ctrl2, dispatchSpy: dispatch2 } = createWiredController();
    const srv2 = new RemoteBridgeServer(ctrl2, { port: 0, token });
    activeServers.push(srv2);
    await srv2.start();
    const baseUrl2 = `http://127.0.0.1:${srv2.getPort()}`;

    const retryAfterRestart = await fetch(`${baseUrl2}/api/chat/send`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        text: "永続冪等テスト",
        client_message_id: "cid-persist-001",
        attachments: [],
      }),
    });
    expect(retryAfterRestart.status).toBe(200);
    const retryBody = (await retryAfterRestart.json()) as {
      ok: boolean;
      deduplicated: boolean;
      userMessageId: string;
    };
    expect(retryBody.ok).toBe(true);
    expect(retryBody.deduplicated).toBe(true);
    expect(retryBody.userMessageId).toBe(firstBody.userMessageId);
    expect(dispatch2).toHaveBeenCalledTimes(0);
    expect(ctrl2.getSnapshot().messages.filter((m) => m.role === "user")).toHaveLength(1);
    expect(ctrl2.getSnapshot().messages.filter((m) => m.role === "assistant")).toHaveLength(1);

    await ctrl2.shutdown();
  });

  it("mobile Web UI immediately clears input, renders optimistic sending/failed states, and retries with the same client_message_id", async () => {
    const html = renderMobileFallbackHtml();
    expect(html).toContain('data-testid="mobile-composer-input"');
    expect(html).toContain('data-testid="mobile-send-btn"');
    expect(html).toContain("client_message_id");
    expect(html).toContain("generateClientMessageId");
    expect(html).toContain("retryPendingMessage");
    expect(html).toContain("discardPendingMessage");

    const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
    expect(scriptMatch).not.toBeNull();
    const scriptBody = scriptMatch![1]!;
    expect(() => new Function(scriptBody)).not.toThrow();

    const helpersOnly = scriptBody.slice(0, scriptBody.indexOf("function renderChat("));
    const loadHelpers = new Function(
      "localStorage",
      "document",
      "crypto",
      `${helpersOnly}\nreturn { generateClientMessageId, buildChatMessageHtml, reconcilePendingMessagesWithSnapshot, getVisiblePendingMessages, pendingChatMessages, formatChatSendError };`,
    ) as (
      ls: { getItem: (k: string) => string | null },
      doc: { addEventListener: () => void },
      cryptoObj: unknown,
    ) => {
      generateClientMessageId: () => string;
      buildChatMessageHtml: (m: Record<string, unknown>, tasksById: Map<string, AgentTask>) => string;
      reconcilePendingMessagesWithSnapshot: (snap: Record<string, unknown>) => void;
      getVisiblePendingMessages: (serverMsgs: Array<Record<string, unknown>>) => Array<Record<string, unknown>>;
      pendingChatMessages: Array<Record<string, unknown>>;
      formatChatSendError: (err: unknown) => string;
    };

    // Simulate non-HTTPS Tailscale origin where crypto.randomUUID is unavailable
    const helpers = loadHelpers(
      { getItem: () => null },
      { addEventListener: () => {} },
      {
        getRandomValues: (arr: Uint8Array) => {
          for (let i = 0; i < arr.length; i += 1) arr[i] = (i * 37 + 13) & 0xff;
          return arr;
        },
      },
    );

    const cid = helpers.generateClientMessageId();
    expect(cid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    const sendingHtml = helpers.buildChatMessageHtml(
      {
        id: `pending:${cid}`,
        clientMessageId: cid,
        role: "user",
        text: "テスト送信中",
        _sendStatus: "sending",
        _errorMessage: "",
      },
      new Map(),
    );
    expect(sendingHtml).toContain('data-testid="mobile-user-bubble"');
    expect(sendingHtml).toContain('data-testid="mobile-user-outside"');
    expect(sendingHtml).toContain('data-testid="mobile-msg-status-sending"');
    expect(sendingHtml).toContain("送信中...");
    expect(sendingHtml).not.toContain('data-testid="mobile-msg-retry-btn"');

    // Sending status and action buttons must sit OUTSIDE the bubble wrapper so bubble dimensions never shift
    const extractBubbleAndOutside = (markup: string) => {
      const bubbleMatch =
        /<div class="msg-user-bubble" data-testid="mobile-user-bubble">([\s\S]*?)<\/div><div class="msg-user-outside" data-testid="mobile-user-outside">([\s\S]*)$/.exec(
          markup,
        );
      expect(bubbleMatch).not.toBeNull();
      return { bubbleInner: bubbleMatch![1]!, outsideHtml: bubbleMatch![2]! };
    };

    const sendingParts = extractBubbleAndOutside(sendingHtml);
    expect(sendingParts.bubbleInner).toBe('<div class="msg-body user-text">テスト送信中</div>');
    expect(sendingParts.bubbleInner).not.toContain("送信中...");
    expect(sendingParts.bubbleInner).not.toContain('data-testid="mobile-msg-status-sending"');
    expect(sendingParts.bubbleInner).not.toContain('data-testid="mobile-msg-copy-btn"');
    expect(sendingParts.outsideHtml).toContain('data-testid="mobile-msg-status-sending"');
    expect(sendingParts.outsideHtml).toContain('data-testid="mobile-msg-copy-btn"');

    const sentHtml = helpers.buildChatMessageHtml(
      {
        id: "srv-user-1",
        clientMessageId: cid,
        role: "user",
        text: "テスト送信中",
      },
      new Map(),
    );
    const sentParts = extractBubbleAndOutside(sentHtml);
    // Bubble inner markup is identical between sending and confirmed states
    expect(sentParts.bubbleInner).toBe(sendingParts.bubbleInner);
    expect(sentParts.outsideHtml).not.toContain('data-testid="mobile-msg-status-sending"');
    expect(sentParts.outsideHtml).toContain('data-testid="mobile-msg-copy-btn"');
    // CSS keeps a constant 1px border on .msg-user-bubble so sending/sent border-color changes never shift width/height
    expect(html).toContain(".msg-user-bubble {");
    expect(html).toContain("border: 1px solid transparent;");
    expect(html).toContain(".msg.user.sending .msg-user-bubble { opacity: 0.84; border-color:");

    const failedHtml = helpers.buildChatMessageHtml(
      {
        id: `pending:${cid}`,
        clientMessageId: cid,
        role: "user",
        text: "テスト送信失敗",
        _sendStatus: "failed",
        _errorMessage: "ネットワークエラー",
      },
      new Map(),
    );
    const failedParts = extractBubbleAndOutside(failedHtml);
    expect(failedParts.bubbleInner).toBe('<div class="msg-body user-text">テスト送信失敗</div>');
    expect(failedParts.bubbleInner).not.toContain('data-testid="mobile-msg-status-failed"');
    expect(failedParts.bubbleInner).not.toContain("ネットワークエラー");
    expect(failedParts.bubbleInner).not.toContain('data-testid="mobile-msg-retry-btn"');
    expect(failedParts.outsideHtml).toContain('data-testid="mobile-msg-status-failed"');
    expect(failedParts.outsideHtml).toContain("送信失敗");
    expect(failedParts.outsideHtml).toContain("ネットワークエラー");
    expect(failedParts.outsideHtml).toContain('data-testid="mobile-msg-retry-btn"');
    expect(failedParts.outsideHtml).toContain(`retryPendingMessage('${cid}')`);
    expect(failedParts.outsideHtml).toContain('data-testid="mobile-msg-discard-btn"');
    expect(failedParts.outsideHtml).toContain('data-testid="mobile-msg-copy-btn"');

    // Reconcile drops pending entry once server snapshot echoes matching client_message_id
    helpers.pendingChatMessages.push({
      clientMessageId: cid,
      chatSessionId: "sess-1",
      text: "テスト送信失敗",
      status: "failed",
      errorMessage: "ネットワークエラー",
      createdAt: new Date().toISOString(),
    });
    expect(helpers.getVisiblePendingMessages([])).toHaveLength(1);
    helpers.reconcilePendingMessagesWithSnapshot({
      activeChatSessionId: "sess-1",
      messages: [{ id: "srv-1", role: "user", text: "テスト送信失敗", client_message_id: cid }],
    });
    expect(helpers.pendingChatMessages).toHaveLength(0);
    expect(helpers.formatChatSendError({ isTimeout: true })).toBe("通信がタイムアウトしました");
  });
});

describe("RemoteBridgeServer model settings API, SSE sync & mobile UI", () => {
  function seedControllerProviders(
    controller: ConductorController,
    options?: { agyAvailable?: boolean },
  ): void {
    const internal = controller as unknown as {
      providers: Record<"codex" | "agy" | "claude", AppSnapshot["providers"]["codex"]>;
      chatProvider: "codex" | "agy" | "claude";
      workerProvider: "codex" | "agy" | "claude";
      chatModel: string | null;
      chatEffort: string | null;
      workerModel: string | null;
      workerEffort: string | null;
    };
    internal.providers = {
      codex: {
        id: "codex",
        label: "Codex",
        available: true,
        detail: "接続済み (2 models)",
        models: [
          {
            id: "gpt-5.4",
            model: "gpt-5.4",
            displayName: "GPT-5.4",
            description: "Flagship Codex model",
            supportedEfforts: ["low", "medium", "high"],
            defaultEffort: "medium",
            isDefault: true,
          },
          {
            id: "gpt-5.4-mini",
            model: "gpt-5.4-mini",
            displayName: "GPT-5.4 Mini",
            description: "Fast Codex model " + "X".repeat(220),
            supportedEfforts: ["minimal", "low", "medium"],
            defaultEffort: "low",
            isDefault: false,
          },
        ],
      },
      claude: {
        id: "claude",
        label: "Claude",
        available: true,
        detail: "利用可能 (Claude Code)",
        models: [
          {
            id: "claude-sonnet-4-6",
            model: "claude-sonnet-4-6",
            displayName: "Claude Sonnet 4.6",
            description: "Balanced Claude model",
            supportedEfforts: ["low", "medium", "high"],
            defaultEffort: "medium",
            isDefault: true,
          },
          {
            id: "claude-opus-4-6",
            model: "claude-opus-4-6",
            displayName: "Claude Opus 4.6",
            description: "Strongest Claude model",
            supportedEfforts: ["medium", "high"],
            defaultEffort: "high",
            isDefault: false,
          },
        ],
      },
      agy: options?.agyAvailable
        ? {
            id: "agy",
            label: "AGY",
            available: true,
            detail: "利用可能 (2 models)",
            models: [
              {
                id: "gemini-2.5-flash",
                model: "gemini-2.5-flash",
                displayName: "Gemini 2.5 Flash",
                description: "Fast AGY model",
                supportedEfforts: [],
                defaultEffort: "",
                isDefault: true,
              },
              {
                id: "gemini-2.5-pro",
                model: "gemini-2.5-pro",
                displayName: "Gemini 2.5 Pro",
                description: "Strong AGY model",
                supportedEfforts: [],
                defaultEffort: "",
                isDefault: false,
              },
            ],
          }
        : {
            id: "agy",
            label: "AGY",
            available: false,
            detail: "agy CLI 未検出",
            models: [],
          },
    };
    internal.chatProvider = "codex";
    internal.chatModel = "gpt-5.4";
    internal.chatEffort = "low";
    internal.workerProvider = "codex";
    internal.workerModel = "gpt-5.4";
    internal.workerEffort = "medium";
  }

  it("exposes provider catalog in /api/snapshot and GET/POST/PATCH /api/settings/models with validation, persistence, and SSE push", async () => {
    const tmpDir = makeTempDir("conductor-remote-models-");
    const store = new StateStore(tmpDir);
    const controller = new ConductorController({
      store,
      browser: createFakeBrowserManager(),
      onSnapshot: () => {},
      detectRemoteNetwork: () => ({ tailscaleIp: null, magicDnsName: null, lanIp: "127.0.0.1" }),
    });
    seedControllerProviders(controller, { agyAvailable: false });

    const token = "models-secret-token-123456";
    const server = new RemoteBridgeServer(controller, {
      port: 0,
      host: "127.0.0.1",
      token,
      sseThrottleMs: 0,
    });
    activeServers.push(server);
    const status = await server.start();
    const baseUrl = `http://127.0.0.1:${status.port}`;
    const authHeaders = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    try {
      // /api/health reports modelSettings capability
      const healthRes = await fetch(`${baseUrl}/api/health`);
      expect(healthRes.status).toBe(200);
      const healthBody = (await healthRes.json()) as {
        capabilities?: { modelSettings?: boolean };
      };
      expect(healthBody.capabilities?.modelSettings).toBe(true);

      // Auth is required for GET and POST /api/settings/models
      expect((await fetch(`${baseUrl}/api/settings/models`)).status).toBe(401);
      expect(
        (
          await fetch(`${baseUrl}/api/settings/models`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ chatModel: "gpt-5.4-mini" }),
          })
        ).status,
      ).toBe(401);

      // Unsupported HTTP method -> 405
      const delRes = await fetch(`${baseUrl}/api/settings/models`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(delRes.status).toBe(405);

      // GET /api/snapshot includes compact providers catalog (with trimmed description)
      const snapRes = await fetch(`${baseUrl}/api/snapshot`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(snapRes.status).toBe(200);
      const snapBody = (await snapRes.json()) as {
        chatProvider: string;
        chatModel: string;
        chatEffort: string | null;
        providers: Record<string, { available: boolean; models: Array<{ model: string; description: string }> }>;
      };
      expect(snapBody.chatProvider).toBe("codex");
      expect(snapBody.chatModel).toBe("gpt-5.4");
      expect(snapBody.providers.codex.available).toBe(true);
      expect(snapBody.providers.codex.models).toHaveLength(2);
      expect(snapBody.providers.codex.models[1]!.description.length).toBeLessThanOrEqual(161);
      expect(snapBody.providers.agy.available).toBe(false);

      // GET /api/settings/models returns full model settings & choices
      const getRes = await fetch(`${baseUrl}/api/settings/models`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(getRes.status).toBe(200);
      const getBody = (await getRes.json()) as {
        ok: boolean;
        canUpdate: boolean;
        chatProvider: string;
        chatModel: string;
        chatEffort: string;
        workerProvider: string;
        workerModel: string;
        workerEffort: string;
        providers: Record<string, { available: boolean; models: Array<{ model: string; supportedEfforts: string[] }> }>;
      };
      expect(getBody.ok).toBe(true);
      expect(getBody.canUpdate).toBe(true);
      expect(getBody.chatProvider).toBe("codex");
      expect(getBody.chatModel).toBe("gpt-5.4");
      expect(getBody.chatEffort).toBe("low");
      expect(getBody.workerProvider).toBe("codex");
      expect(getBody.workerModel).toBe("gpt-5.4");
      expect(getBody.workerEffort).toBe("medium");
      expect(getBody.providers.claude.models.map((m) => m.model)).toEqual([
        "claude-sonnet-4-6",
        "claude-opus-4-6",
      ]);

      // Connect SSE client to verify real-time snapshot delivery on model updates
      const sseSnapshots: Array<Record<string, unknown>> = [];
      const sseReq = http.get(
        `${baseUrl}/api/events?token=${encodeURIComponent(token)}`,
        (res) => {
          let buf = "";
          res.on("data", (chunk: Buffer) => {
            buf += chunk.toString("utf8");
            const frames = buf.split("\n\n");
            buf = frames.pop() ?? "";
            for (const frame of frames) {
              const dataLine = frame
                .split("\n")
                .find((l) => l.startsWith("data: "));
              if (dataLine) {
                try {
                  sseSnapshots.push(JSON.parse(dataLine.slice(6)) as Record<string, unknown>);
                } catch {
                  // ignore
                }
              }
            }
          });
        },
      );

      await vi.waitFor(() => {
        expect(sseSnapshots.length).toBeGreaterThanOrEqual(1);
      });

      // Validation errors are atomic and do not mutate state
      const emptyRes = await fetch(`${baseUrl}/api/settings/models`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({}),
      });
      expect(emptyRes.status).toBe(400);

      const unknownFieldRes = await fetch(`${baseUrl}/api/settings/models`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ chatModel: "gpt-5.4-mini", bogusField: 123 }),
      });
      expect(unknownFieldRes.status).toBe(400);
      const unknownFieldBody = (await unknownFieldRes.json()) as { unknownFields?: string[] };
      expect(unknownFieldBody.unknownFields).toEqual(["bogusField"]);

      const unavailableRes = await fetch(`${baseUrl}/api/settings/models`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ chatProvider: "agy" }),
      });
      expect(unavailableRes.status).toBe(400);

      const badEffortRes = await fetch(`${baseUrl}/api/settings/models`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ chatModel: "gpt-5.4-mini", chatEffort: "high" }),
      });
      expect(badEffortRes.status).toBe(400);
      // Confirm atomic rejection: chatModel is still gpt-5.4
      expect(controller.getSnapshot().chatModel).toBe("gpt-5.4");

      // POST /api/settings/models updates chat model + effort
      const postRes = await fetch(`${baseUrl}/api/settings/models`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ chatModel: "gpt-5.4-mini", chatEffort: "minimal" }),
      });
      expect(postRes.status).toBe(200);
      const postBody = (await postRes.json()) as {
        ok: boolean;
        updatedFields: string[];
        chatModel: string;
        chatEffort: string;
        snapshot: { chatModel: string; chatEffort: string };
      };
      expect(postBody.ok).toBe(true);
      expect(postBody.updatedFields).toEqual(["chatModel", "chatEffort"]);
      expect(postBody.chatModel).toBe("gpt-5.4-mini");
      expect(postBody.chatEffort).toBe("minimal");
      expect(postBody.snapshot.chatModel).toBe("gpt-5.4-mini");
      expect(postBody.snapshot.chatEffort).toBe("minimal");

      // Verify SSE client received the updated chatModel & chatEffort
      await vi.waitFor(() => {
        expect(
          sseSnapshots.some(
            (s) => s.chatModel === "gpt-5.4-mini" && s.chatEffort === "minimal",
          ),
        ).toBe(true);
      });

      // PATCH /api/settings/models accepts snake_case aliases and switches worker provider+model+effort atomically
      const patchRes = await fetch(`${baseUrl}/api/settings/models`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({
          worker_provider: "claude",
          worker_model: "claude-opus-4-6",
          worker_effort: "high",
        }),
      });
      expect(patchRes.status).toBe(200);
      const patchBody = (await patchRes.json()) as {
        ok: boolean;
        updatedFields: string[];
        chatProvider: string;
        chatModel: string;
        workerProvider: string;
        workerModel: string;
        workerEffort: string;
      };
      expect(patchBody.ok).toBe(true);
      expect(patchBody.updatedFields).toEqual(["workerProvider", "workerModel", "workerEffort"]);
      expect(patchBody.chatProvider).toBe("codex");
      expect(patchBody.chatModel).toBe("gpt-5.4-mini");
      expect(patchBody.workerProvider).toBe("claude");
      expect(patchBody.workerModel).toBe("claude-opus-4-6");
      expect(patchBody.workerEffort).toBe("high");

      // Provider-only switch automatically picks provider default model & fastest effort for chat
      const switchChatProviderRes = await fetch(`${baseUrl}/api/settings/models`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ chatProvider: "claude" }),
      });
      expect(switchChatProviderRes.status).toBe(200);
      const switchChatBody = (await switchChatProviderRes.json()) as {
        chatProvider: string;
        chatModel: string;
        chatEffort: string;
      };
      expect(switchChatBody.chatProvider).toBe("claude");
      expect(switchChatBody.chatModel).toBe("claude-sonnet-4-6");
      expect(switchChatBody.chatEffort).toBe("low");

      // Verify SSE received the provider switch and state persisted to disk
      await vi.waitFor(() => {
        expect(
          sseSnapshots.some(
            (s) =>
              s.chatProvider === "claude" &&
              s.chatModel === "claude-sonnet-4-6" &&
              s.workerProvider === "claude" &&
              s.workerModel === "claude-opus-4-6",
          ),
        ).toBe(true);
      });

      const persisted = store.load();
      expect(persisted.chatProvider).toBe("claude");
      expect(persisted.chatModel).toBe("claude-sonnet-4-6");
      expect(persisted.chatEffort).toBe("low");
      expect(persisted.workerProvider).toBe("claude");
      expect(persisted.workerModel).toBe("claude-opus-4-6");
      expect(persisted.workerEffort).toBe("high");

      sseReq.destroy();
    } finally {
      await controller.shutdown();
    }
  });

  it("handles AGY effort constraints and returns 501 when controller lacks model setters", async () => {
    const tmpDir = makeTempDir("conductor-remote-models-agy-");
    const store = new StateStore(tmpDir);
    const controller = new ConductorController({
      store,
      browser: createFakeBrowserManager(),
      onSnapshot: () => {},
      detectRemoteNetwork: () => ({ tailscaleIp: null, magicDnsName: null, lanIp: "127.0.0.1" }),
    });
    seedControllerProviders(controller, { agyAvailable: true });

    const token = "agy-models-token-123456";
    const server = new RemoteBridgeServer(controller, {
      port: 0,
      host: "127.0.0.1",
      token,
    });
    activeServers.push(server);
    const status = await server.start();
    const baseUrl = `http://127.0.0.1:${status.port}`;
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    try {
      // AGY rejects non-empty effort
      const badAgyEffort = await fetch(`${baseUrl}/api/settings/models`, {
        method: "POST",
        headers,
        body: JSON.stringify({ chatProvider: "agy", chatEffort: "high" }),
      });
      expect(badAgyEffort.status).toBe(400);

      // Switching to AGY clears chatEffort to null and selects fastest AGY model
      const okAgy = await fetch(`${baseUrl}/api/settings/models`, {
        method: "POST",
        headers,
        body: JSON.stringify({ chatProvider: "agy", chatModel: "gemini-2.5-pro" }),
      });
      expect(okAgy.status).toBe(200);
      const okAgyBody = (await okAgy.json()) as {
        chatProvider: string;
        chatModel: string;
        chatEffort: string | null;
      };
      expect(okAgyBody.chatProvider).toBe("agy");
      expect(okAgyBody.chatModel).toBe("gemini-2.5-pro");
      expect(okAgyBody.chatEffort).toBeNull();
    } finally {
      await controller.shutdown();
    }

    // Read-only mock controller without model setters returns canUpdate: false and 501 on POST
    const readOnlyMock = createMockBridgeController();
    const roServer = new RemoteBridgeServer(readOnlyMock.controller, {
      port: 0,
      host: "127.0.0.1",
      token,
    });
    activeServers.push(roServer);
    const roStatus = await roServer.start();
    const roUrl = `http://127.0.0.1:${roStatus.port}`;

    const roHealth = (await (await fetch(`${roUrl}/api/health`)).json()) as {
      capabilities?: { modelSettings?: boolean };
    };
    expect(roHealth.capabilities?.modelSettings).toBe(false);

    const roGet = (await (
      await fetch(`${roUrl}/api/settings/models`, {
        headers: { Authorization: `Bearer ${token}` },
      })
    ).json()) as { ok: boolean; canUpdate: boolean };
    expect(roGet.ok).toBe(true);
    expect(roGet.canUpdate).toBe(false);

    const roPost = await fetch(`${roUrl}/api/settings/models`, {
      method: "POST",
      headers,
      body: JSON.stringify({ chatProvider: "codex" }),
    });
    expect(roPost.status).toBe(501);
  });

  it("renders mobile Web UI model pill, sheet, and settings panel accurately for available/unavailable providers and efforts", () => {
    const html = renderMobileFallbackHtml();
    expect(html).toContain('data-testid="mobile-model-pill"');
    expect(html).toContain('data-testid="mobile-model-modal"');
    expect(html).toContain('data-testid="mobile-settings-models-card"');
    expect(html).toContain("/api/settings/models");

    const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
    expect(scriptMatch).not.toBeNull();
    const scriptBody = scriptMatch![1]!;
    expect(() => new Function(scriptBody)).not.toThrow();

    // Evaluate script helpers cleanly without triggering boot()
    const beforeBoot = scriptBody.slice(0, scriptBody.indexOf("// Auto-extract token"));
    const loader = new Function(
      "localStorage",
      "document",
      "window",
      "location",
      "history",
      `${beforeBoot}
      return {
        setSnapshot: (s) => { snapshot = s; },
        setCanUpdate: (v) => { modelSettingsState.canUpdate = v; },
        buildModelSettingsPanelHtml,
        formatRoleModelSummary,
      };`,
    ) as (
      ls: { getItem: () => null },
      doc: { getElementById: () => null; addEventListener: () => void },
      win: { addEventListener: () => void },
      loc: { search: string; protocol: string; host: string },
      hist: { replaceState: () => void },
    ) => {
      setSnapshot: (s: Record<string, unknown>) => void;
      setCanUpdate: (v: boolean) => void;
      buildModelSettingsPanelHtml: (surface: string) => string;
      formatRoleModelSummary: (
        providerId: string,
        modelId: string | null,
        effort: string | null,
        providers: Record<string, unknown>,
      ) => string;
    };

    const ui = loader(
      { getItem: () => null },
      { getElementById: () => null, addEventListener: () => {} },
      { addEventListener: () => {} },
      { search: "", protocol: "http:", host: "127.0.0.1:4789" },
      { replaceState: () => {} },
    );

    const mockProviders = {
      codex: {
        id: "codex",
        label: "Codex",
        available: true,
        detail: "接続済み (2 models)",
        models: [
          {
            id: "gpt-5.4",
            model: "gpt-5.4",
            displayName: "GPT-5.4",
            description: "Flagship",
            supportedEfforts: ["low", "medium", "high"],
            defaultEffort: "medium",
            isDefault: true,
          },
          {
            id: "gpt-5.4-mini",
            model: "gpt-5.4-mini",
            displayName: "GPT-5.4 Mini",
            description: "Fast",
            supportedEfforts: ["minimal", "low"],
            defaultEffort: "low",
            isDefault: false,
          },
        ],
      },
      agy: {
        id: "agy",
        label: "AGY",
        available: true,
        detail: "利用可能 (1 models)",
        models: [
          {
            id: "gemini-2.5-pro",
            model: "gemini-2.5-pro",
            displayName: "Gemini 2.5 Pro",
            description: "No effort model",
            supportedEfforts: [],
            defaultEffort: "",
            isDefault: true,
          },
        ],
      },
      claude: {
        id: "claude",
        label: "Claude",
        available: false,
        detail: "claude CLI 未検出",
        models: [],
      },
    };

    ui.setSnapshot({
      chatProvider: "codex",
      chatModel: "gpt-5.4",
      chatEffort: "low",
      workerProvider: "agy",
      workerModel: "gemini-2.5-pro",
      workerEffort: null,
      providers: mockProviders,
    });

    expect(ui.formatRoleModelSummary("codex", "gpt-5.4", "low", mockProviders)).toBe(
      "Codex · GPT-5.4 · low",
    );
    expect(ui.formatRoleModelSummary("agy", "gemini-2.5-pro", null, mockProviders)).toBe(
      "AGY · Gemini 2.5 Pro",
    );

    const sheetHtml = ui.buildModelSettingsPanelHtml("sheet");
    expect(sheetHtml).toContain('data-testid="mobile-model-section-sheet-chat"');
    expect(sheetHtml).toContain('data-testid="mobile-model-section-sheet-worker"');
    expect(sheetHtml).toContain('data-testid="mobile-provider-btn-sheet-chat-codex"');
    expect(sheetHtml).toContain('data-testid="mobile-model-opt-sheet-chat-gpt-5.4"');
    expect(sheetHtml).toContain('data-testid="mobile-effort-btn-sheet-chat-low"');
    expect(sheetHtml).toContain('data-testid="mobile-effort-btn-sheet-chat-high"');
    // Unavailable Claude provider is marked unavailable & disabled
    expect(sheetHtml).toMatch(
      /data-testid="mobile-provider-btn-sheet-chat-claude"[^>]*disabled/,
    );
    expect(sheetHtml).toContain("未検出");
    // Worker section uses AGY which has no supportedEfforts -> no worker effort buttons
    expect(sheetHtml).not.toContain("mobile-effort-btn-sheet-worker-");

    // Read-only mode shows warning banner and disables controls
    ui.setCanUpdate(false);
    const readonlyHtml = ui.buildModelSettingsPanelHtml("settings");
    expect(readonlyHtml).toContain("このサーバーではリモートからのモデル変更に対応していません");
    expect(readonlyHtml).toMatch(/data-testid="mobile-model-opt-settings-chat-gpt-5\.4"[^>]*disabled/);
  });
});
