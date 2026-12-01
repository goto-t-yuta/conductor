import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserManager } from "../src/main/browser-manager.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import {
  RemoteBridgeServer,
  buildRemoteSnapshot,
  discoverTailnetPeersFromCli,
  type RemoteBridgeController,
} from "../src/main/remote-server.js";
import { StateStore } from "../src/main/state-store.js";
import { TailnetConnectionManager } from "../src/main/tailnet-manager.js";
import { SettingsModal } from "../src/renderer/components/SettingsModal.js";
import { TailnetPanel } from "../src/renderer/components/TailnetPanel.js";
import { UnifiedChat } from "../src/renderer/components/UnifiedChat.js";
import { reconcileAppSnapshot } from "../src/renderer/lib/snapshot-reconcile.js";
import {
  LOCAL_TAILNET_NODE_ID,
  classifyTailnetHost,
  createInitialTailnetHealth,
  maskTailnetToken,
  parseTailnetEndpointInput,
  toTailnetNodeView,
  type TailnetNodeConfig,
  type TailnetStateSnapshot,
} from "../src/shared/tailnet.js";
import type {
  AgentTask,
  AppSnapshot,
  ChatMessage,
  Project,
} from "../src/shared/types.js";

const JAPANESE_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;

const activeServers: RemoteBridgeServer[] = [];
const activeManagers: TailnetConnectionManager[] = [];
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeManagers.length > 0) {
    activeManagers.pop()!.dispose();
  }
  while (activeServers.length > 0) {
    await activeServers.pop()!.stop();
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeProject(id: string, name: string): Project {
  return {
    id,
    name,
    path: `/workspace/${name}`,
    colorHex: "#3B82F6",
    gitBranch: "main",
    addedAt: "2026-12-01T00:00:00.000Z",
  };
}

function makeTask(id: string, taskNumber: number, title: string, projectName: string): AgentTask {
  return {
    id,
    taskNumber,
    title,
    summary: `Summary for ${title}`,
    projectId: `proj-${projectName}`,
    projectName,
    projectPath: `/workspace/${projectName}`,
    status: "running",
    provider: "codex",
    currentStep: "Working...",
    workerThreadId: null,
    activeTurnId: null,
    previewURL: null,
    latestOutput: `Output from ${title}`,
    activities: [],
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

function makeSnapshot(overrides: Partial<AppSnapshot> = {}): AppSnapshot {
  return {
    snapshotEpoch: "local-epoch",
    snapshotVersion: 1,
    projects: [makeProject("proj-local", "local-repo")],
    scanRoots: [],
    tasks: [makeTask("t-local", 1, "Local task", "local-repo")],
    messages: [],
    activeChatSessionId: "sess-1",
    chatSessions: [
      {
        id: "sess-1",
        title: "Main Chat",
        preview: "",
        messageCount: 0,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ],
    browserTabs: [],
    activeBrowserTabId: null,
    isPickingElement: false,
    showTaskSidebar: true,
    showBrowserPane: true,
    isConnected: true,
    connectionStatus: "Codex ready",
    activeResponderCount: 0,
    providers: {
      codex: { id: "codex", label: "Codex", available: true, detail: "ok", models: [] },
      agy: { id: "agy", label: "AGY", available: false, detail: "", models: [] },
      claude: { id: "claude", label: "Claude", available: false, detail: "", models: [] },
    },
    chatProvider: "codex",
    workerProvider: "codex",
    models: [],
    chatModel: "gpt-5.4",
    chatEffort: "high",
    workerModel: "gpt-5.4",
    workerEffort: "medium",
    defaultIntegrationMode: "feature-branch",
    autoLandOnComplete: true,
    preferredLanguage: "ja",
    lastErrorBanner: null,
    ...overrides,
  };
}

function createFakeBrowserManager(): BrowserManager {
  return {
    getTabs: () => [],
    getActiveTabId: () => null,
    isPickingElement: () => false,
    restore: () => {},
    destroyAll: () => {},
  } as unknown as BrowserManager;
}

function createLiveRemoteBridge(config: {
  name: string;
  token: string;
  project: Project;
  task: AgentTask;
}): {
  server: RemoteBridgeServer;
  receivedMessages: string[];
  getSnapshot: () => AppSnapshot;
  pushMessage: (text: string) => void;
} {
  const receivedMessages: string[] = [];
  let snap = makeSnapshot({
    snapshotEpoch: `epoch-${config.name}`,
    projects: [config.project],
    tasks: [config.task],
    messages: [
      {
        id: `msg-init-${config.name}`,
        role: "assistant",
        provider: "codex",
        text: `Hello from ${config.name}`,
        attachments: [],
        toolChips: [],
        isStreaming: false,
        createdAt: "2026-12-01T00:00:00.000Z",
      },
    ],
  });

  const bridgeController: RemoteBridgeController = {
    getSnapshot: () => snap,
    sendMessage: async (payload) => {
      receivedMessages.push(payload.text);
      const userMsg: ChatMessage = {
        id: `u-${receivedMessages.length}`,
        role: "user",
        text: payload.text,
        attachments: payload.attachments ?? [],
        toolChips: [],
        isStreaming: false,
        createdAt: new Date().toISOString(),
      };
      const replyMsg: ChatMessage = {
        id: `a-${receivedMessages.length}`,
        role: "assistant",
        provider: "codex",
        text: `[${config.name}] Ack: ${payload.text}`,
        attachments: [],
        toolChips: [],
        isStreaming: false,
        createdAt: new Date().toISOString(),
      };
      snap = {
        ...snap,
        snapshotVersion: (snap.snapshotVersion ?? 0) + 1,
        messages: [...snap.messages, userMsg, replyMsg],
      };
      server.publishSnapshot(snap);
    },
    stopMessage: async () => {},
    stopAllResponders: async () => {},
    startFreshChat: async () => {
      snap = { ...snap, messages: [] };
      server.publishSnapshot(snap);
    },
    selectChatSession: async () => true,
    updateTaskStatus: (taskId, status) => {
      snap = {
        ...snap,
        tasks: snap.tasks.map((t) => (t.id === taskId ? { ...t, status } : t)),
      };
      server.publishSnapshot(snap);
      return { ok: true };
    },
    stopTaskWorker: async () => {},
    deleteTask: (taskId) => {
      snap = {
        ...snap,
        tasks: snap.tasks.filter((t) => t.id !== taskId),
      };
      server.publishSnapshot(snap);
    },
    landTask: async () => ({
      ok: true,
      mode: "feature-branch",
      action: "landed",
      message: "Landed",
    }),
    syncTaskLandStatus: () => ({
      ok: true,
      updated: false,
      reason: "unlanded",
      message: "Unlanded",
    }),
    getTaskGitStatus: () => "M src/index.ts",
    getTaskWorktreeStatus: () => null,
  };

  const server = new RemoteBridgeServer(bridgeController, {
    host: "127.0.0.1",
    port: 0,
    token: config.token,
    sseThrottleMs: 0,
    detectNetwork: () => ({
      tailscaleIp: config.name === "mac-studio" ? "100.64.10.1" : "100.64.10.2",
      magicDnsName: `${config.name}.tail1234.ts.net`,
      lanIp: "192.168.1.20",
    }),
  });
  activeServers.push(server);

  return {
    server,
    receivedMessages,
    getSnapshot: () => snap,
    pushMessage: (text: string) => {
      snap = {
        ...snap,
        snapshotVersion: (snap.snapshotVersion ?? 0) + 1,
        messages: [
          ...snap.messages,
          {
            id: `push-${Date.now()}-${Math.random()}`,
            role: "assistant",
            provider: "codex",
            text,
            attachments: [],
            toolChips: [],
            isStreaming: false,
            createdAt: new Date().toISOString(),
          },
        ],
      };
      server.publishSnapshot(snap);
    },
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe("Tailnet host classification, boundary enforcement & endpoint parsing", () => {
  it("classifies Tailscale IPv4, IPv6, MagicDNS, LAN, loopback, and external hosts accurately", () => {
    expect(classifyTailnetHost("100.64.0.1")).toBe("tailscale-ip");
    expect(classifyTailnetHost("100.127.255.254")).toBe("tailscale-ip");
    expect(classifyTailnetHost("100.63.0.1")).toBe("external");
    expect(classifyTailnetHost("fd7a:115c:a1e0::1234")).toBe("tailscale-ipv6");
    expect(classifyTailnetHost("[fd7a:115c:a1e0::1234]")).toBe("tailscale-ipv6");
    expect(classifyTailnetHost("mac-studio.tail1234.ts.net")).toBe("magicdns");
    expect(classifyTailnetHost("mac-studio")).toBe("magicdns");
    expect(classifyTailnetHost("192.168.1.50")).toBe("lan");
    expect(classifyTailnetHost("10.0.0.8")).toBe("lan");
    expect(classifyTailnetHost("office-mac.local")).toBe("lan");
    expect(classifyTailnetHost("127.0.0.1")).toBe("loopback");
    expect(classifyTailnetHost("localhost")).toBe("loopback");
    expect(classifyTailnetHost("8.8.8.8")).toBe("external");
    expect(classifyTailnetHost("api.example.com")).toBe("external");
  });

  it("enforces Tailnet security boundary by default and supports explicit opt-in & URI import", () => {
    const blocked = parseTailnetEndpointInput({
      label: "External",
      host: "evil.example.com",
      port: 4789,
      token: "secret-token-123456",
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.code).toBe("outside_tailnet");
    }

    const explicitlyAllowed = parseTailnetEndpointInput({
      label: "External Opt-In",
      host: "remote.example.com",
      port: 4789,
      scheme: "https",
      token: "secret-token-123456",
      allowNonTailnet: true,
    });
    expect(explicitlyAllowed.ok).toBe(true);
    if (explicitlyAllowed.ok) {
      expect(explicitlyAllowed.value.scheme).toBe("https");
      expect(explicitlyAllowed.value.isTailnetBoundary).toBe(false);
      expect(explicitlyAllowed.value.allowNonTailnet).toBe(true);
    }

    // Reject non-http(s) schemes and embedded credentials
    const badScheme = parseTailnetEndpointInput({
      host: "file:///etc/passwd",
      token: "secret-token-123456",
    });
    expect(badScheme.ok).toBe(false);

    const embeddedCreds = parseTailnetEndpointInput({
      host: "http://admin:pass@100.64.0.5:4789",
      token: "secret-token-123456",
    });
    expect(embeddedCreds.ok).toBe(false);

    // Import from conductor://connect URI
    const fromUri = parseTailnetEndpointInput({
      connectUri:
        "conductor://connect?url=http%3A%2F%2Fmac-studio.tail1234.ts.net%3A4790&token=my-super-secret-token-9999",
    });
    expect(fromUri.ok).toBe(true);
    if (fromUri.ok) {
      expect(fromUri.value.host).toBe("mac-studio.tail1234.ts.net");
      expect(fromUri.value.port).toBe(4790);
      expect(fromUri.value.token).toBe("my-super-secret-token-9999");
      expect(fromUri.value.label).toBe("mac-studio");
      expect(fromUri.value.hostKind).toBe("magicdns");
    }
  });

  it("masks tokens in TailnetNodeView and never exposes raw Bearer tokens", () => {
    const rawToken = "abcdef1234567890secret9876";
    const config: TailnetNodeConfig = {
      id: "tn-1",
      label: "Mac Studio",
      host: "mac-studio.tail1234.ts.net",
      port: 4789,
      scheme: "http",
      token: rawToken,
      addedAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    const view = toTailnetNodeView(config, createInitialTailnetHealth());
    expect(view.hasToken).toBe(true);
    expect(view.tokenMasked).toBe(maskTailnetToken(rawToken));
    expect(JSON.stringify(view)).not.toContain(rawToken);
  });
});

describe("Tailnet peer discovery via tailscale status --json", () => {
  it("parses online/offline peers, excludes Self, and sorts online peers first", () => {
    const fakeCli = () =>
      JSON.stringify({
        BackendState: "Running",
        Self: {
          ID: "self-node",
          TailscaleIPs: ["100.64.0.1"],
        },
        Peer: {
          "key-offline": {
            ID: "peer-win",
            HostName: "win-desktop",
            DNSName: "win-desktop.tail1234.ts.net.",
            TailscaleIPs: ["100.64.0.30"],
            OS: "windows",
            Online: false,
            Active: false,
          },
          "key-online": {
            ID: "peer-mac",
            HostName: "mac-studio",
            DNSName: "mac-studio.tail1234.ts.net.",
            TailscaleIPs: ["100.64.0.12", "fd7a:115c:a1e0::12"],
            OS: "macOS",
            Online: true,
            Active: true,
            Relay: "nrt",
          },
          "key-self-dup": {
            ID: "self-node",
            HostName: "self-host",
            TailscaleIPs: ["100.64.0.1"],
            Online: true,
          },
        },
      });

    const peers = discoverTailnetPeersFromCli({ runTailscale: fakeCli });
    expect(peers).toHaveLength(2);
    expect(peers[0]).toMatchObject({
      id: "peer-mac",
      hostName: "mac-studio",
      dnsName: "mac-studio.tail1234.ts.net",
      tailscaleIp: "100.64.0.12",
      tailscaleIpv6: "fd7a:115c:a1e0::12",
      os: "macOS",
      online: true,
      active: true,
      relay: "nrt",
    });
    expect(peers[1]).toMatchObject({
      id: "peer-win",
      hostName: "win-desktop",
      online: false,
    });

    // Returns empty when Tailscale is stopped
    const stoppedPeers = discoverTailnetPeersFromCli({
      runTailscale: () => JSON.stringify({ BackendState: "Stopped", Peer: { a: { ID: "x" } } }),
    });
    expect(stoppedPeers).toEqual([]);
  });
});

describe("TailnetConnectionManager multi-node live HTTP/SSE switching & operations", () => {
  it("health-checks, switches across two live Conductor nodes, streams SSE updates, forwards actions, and returns safely to local", async () => {
    const tokenA = "token-node-a-1234567890abcdef";
    const tokenB = "token-node-b-fedcba0987654321";

    const nodeA = createLiveRemoteBridge({
      name: "mac-studio",
      token: tokenA,
      project: makeProject("proj-a", "studio-app"),
      task: makeTask("task-a1", 1, "Build Mac Studio pipeline", "studio-app"),
    });
    const nodeB = createLiveRemoteBridge({
      name: "linux-gpu",
      token: tokenB,
      project: makeProject("proj-b", "gpu-trainer"),
      task: makeTask("task-b1", 1, "Train model on Linux GPU", "gpu-trainer"),
    });

    await nodeA.server.start();
    await nodeB.server.start();

    let stateChangeCount = 0;
    const persistedSnapshots: TailnetNodeConfig[][] = [];
    const manager = new TailnetConnectionManager({
      localHostname: "my-macbook",
      getLocalNetworkInfo: () => ({
        tailscaleIp: "100.64.0.1",
        magicDnsName: "my-macbook.tail1234.ts.net",
        lanIp: "192.168.1.5",
      }),
      discoverPeers: () => [
        {
          id: "p-a",
          hostName: "mac-studio",
          dnsName: "mac-studio.tail1234.ts.net",
          tailscaleIp: "100.64.10.1",
          tailscaleIpv6: null,
          os: "macOS",
          online: true,
          active: true,
          relay: null,
        },
        {
          id: "p-b",
          hostName: "linux-gpu",
          dnsName: "linux-gpu.tail1234.ts.net",
          tailscaleIp: "100.64.10.2",
          tailscaleIpv6: null,
          os: "linux",
          online: true,
          active: false,
          relay: null,
        },
      ],
      onNodesChanged: (nodes) => persistedSnapshots.push(nodes),
      onStateChanged: () => {
        stateChangeCount += 1;
      },
    });
    activeManagers.push(manager);

    // Register Node A, Node B, and a bad-token Node C
    const addA = manager.upsertNode({
      label: "Mac Studio",
      host: "127.0.0.1",
      port: nodeA.server.getPort(),
      token: tokenA,
    });
    const addB = manager.upsertNode({
      label: "Linux GPU",
      host: "127.0.0.1",
      port: nodeB.server.getPort(),
      token: tokenB,
    });
    const addBad = manager.upsertNode({
      label: "Bad Auth Node",
      host: "127.0.0.1",
      port: nodeA.server.getPort(),
      token: "wrong-token-value-9999999",
    });

    expect(addA.ok).toBe(true);
    expect(addB.ok).toBe(true);
    expect(addBad.ok).toBe(true);
    expect(persistedSnapshots.length).toBeGreaterThanOrEqual(3);

    const idA = addA.node!.id;
    const idB = addB.node!.id;
    const idBad = addBad.node!.id;

    // Parallel health checks across all 3 entries
    const allChecked = await manager.checkAllNodesHealth();
    const viewA = allChecked.nodes.find((n) => n.id === idA)!;
    const viewB = allChecked.nodes.find((n) => n.id === idB)!;
    const viewBad = allChecked.nodes.find((n) => n.id === idBad)!;

    expect(viewA.health.state).toBe("online");
    expect(viewA.health.authenticated).toBe(true);
    expect(viewA.health.tailscaleIp).toBe("100.64.10.1");
    expect(viewA.health.magicDnsName).toBe("mac-studio.tail1234.ts.net");
    expect(viewB.health.state).toBe("online");
    expect(viewB.health.authenticated).toBe(true);
    expect(viewBad.health.state).toBe("auth_error");
    expect(viewBad.health.authenticated).toBe(false);
    expect(viewBad.health.error).not.toContain("wrong-token-value-9999999");

    // Discover peers and verify alreadyRegistered matching via enriched metadata
    const discovered = manager.discoverPeers();
    expect(discovered.discoveredPeers).toHaveLength(2);
    expect(discovered.discoveredPeers.every((p) => p.alreadyRegistered)).toBe(true);

    // Switch active target to Node A
    const localSnap = makeSnapshot();
    const switchA = await manager.selectNode(idA);
    expect(switchA.ok).toBe(true);
    expect(manager.isRemoteActive()).toBe(true);

    const composedA = manager.composeSnapshot(localSnap);
    expect(composedA.snapshotEpoch).toBe(`remote:${idA}`);
    expect(composedA.projects[0]?.name).toBe("studio-app");
    expect(composedA.tasks[0]?.title).toBe("Build Mac Studio pipeline");
    expect(composedA.tailnet?.isRemote).toBe(true);
    expect(composedA.tailnet?.activeNodeLabel).toBe("Mac Studio");

    // Forward chat message & task status update to Node A
    await manager.sendMessage({ text: "Run tests on Mac Studio", attachments: [] });
    expect(nodeA.receivedMessages).toEqual(["Run tests on Mac Studio"]);
    expect(nodeB.receivedMessages).toEqual([]);

    const composedAAfterSend = manager.composeSnapshot(localSnap);
    expect(composedAAfterSend.messages.some((m) => m.text.includes("[mac-studio] Ack"))).toBe(true);

    // Verify live SSE push from Node A reaches the desktop manager without polling
    nodeA.pushMessage("Live SSE update from Mac Studio");
    await waitFor(() =>
      manager
        .composeSnapshot(localSnap)
        .messages.some((m) => m.text === "Live SSE update from Mac Studio"),
    );

    const statusRes = await manager.updateTaskStatus("task-a1", "needs_review");
    expect(statusRes.ok).toBe(true);
    expect(nodeA.getSnapshot().tasks[0]?.status).toBe("needs_review");

    const taskDetail = await manager.getTaskDetail("task-a1");
    expect(taskDetail.gitStatus).toBe("M src/index.ts");

    // Switch active target from Node A -> Node B
    const switchB = await manager.selectNode(idB);
    expect(switchB.ok).toBe(true);
    const composedB = manager.composeSnapshot(localSnap);
    expect(composedB.snapshotEpoch).toBe(`remote:${idB}`);
    expect(composedB.projects[0]?.name).toBe("gpu-trainer");
    expect(composedB.tasks[0]?.title).toBe("Train model on Linux GPU");

    await manager.sendMessage({ text: "Start GPU job", attachments: [] });
    expect(nodeB.receivedMessages).toEqual(["Start GPU job"]);
    expect(nodeA.receivedMessages).toEqual(["Run tests on Mac Studio"]);

    // Removing the currently active node falls back safely to local
    const removeB = manager.removeNode(idB);
    expect(removeB.ok).toBe(true);
    expect(manager.getActiveNodeId()).toBe(LOCAL_TAILNET_NODE_ID);
    expect(manager.isRemoteActive()).toBe(false);
    expect(manager.composeSnapshot(localSnap).projects[0]?.name).toBe("local-repo");
    expect(stateChangeCount).toBeGreaterThan(0);

    // Zero-leakage check: buildRemoteSnapshot MUST NEVER include tailnet node info or tokens
    const ownSnapshotWithTailnet = manager.composeSnapshot(localSnap);
    expect(ownSnapshotWithTailnet.tailnet?.nodes.length).toBeGreaterThan(0);
    const exportedRemote = buildRemoteSnapshot(ownSnapshotWithTailnet);
    const exportedJson = JSON.stringify(exportedRemote);
    expect(exportedRemote.tailnet).toBeUndefined();
    expect(exportedJson).not.toContain(tokenA);
    expect(exportedJson).not.toContain("Mac Studio");
  });
});

describe("StateStore & ConductorController Tailnet persistence & isolation", () => {
  it("persists Tailnet nodes across restarts and keeps local RemoteBridge snapshot isolated while desktop views a remote node", async () => {
    const dir = makeTempDir("conductor-tailnet-store-");
    const remoteToken = "remote-bridge-secret-token-12345";
    const remoteNode = createLiveRemoteBridge({
      name: "mac-studio",
      token: remoteToken,
      project: makeProject("proj-remote", "remote-only-project"),
      task: makeTask("task-r1", 1, "Remote work", "remote-only-project"),
    });
    await remoteNode.server.start();

    const store1 = new StateStore(dir);
    const ctrl1 = new ConductorController({
      store: store1,
      browser: createFakeBrowserManager(),
      onSnapshot: () => {},
      detectRemoteNetwork: () => ({
        tailscaleIp: "100.64.0.9",
        magicDnsName: "local-laptop.tail1234.ts.net",
        lanIp: "192.168.1.10",
      }),
    });

    const added = ctrl1.upsertTailnetNode({
      label: "Studio Box",
      host: "127.0.0.1",
      port: remoteNode.server.getPort(),
      token: remoteToken,
    });
    expect(added.ok).toBe(true);
    const nodeId = added.node!.id;

    // Switch desktop view to remote node
    const switched = await ctrl1.selectTailnetNode(nodeId);
    expect(switched.ok).toBe(true);
    expect(ctrl1.isRemoteTailnetActive()).toBe(true);

    // Desktop snapshot shows remote node; local getSnapshot() remains isolated for this machine's own RemoteBridgeServer
    const desktopSnap = ctrl1.getActiveDesktopSnapshot();
    const localOwnSnap = ctrl1.getSnapshot();
    expect(desktopSnap.projects.some((p) => p.name === "remote-only-project")).toBe(true);
    expect(localOwnSnap.projects.some((p) => p.name === "remote-only-project")).toBe(false);

    await ctrl1.shutdown();

    // Reload from disk in a fresh StateStore + ConductorController
    const store2 = new StateStore(dir);
    const ctrl2 = new ConductorController({
      store: store2,
      browser: createFakeBrowserManager(),
      onSnapshot: () => {},
    });
    const reloadedTailnet = ctrl2.getTailnetState();
    expect(reloadedTailnet.nodes).toHaveLength(1);
    expect(reloadedTailnet.nodes[0]).toMatchObject({
      id: nodeId,
      label: "Studio Box",
      host: "127.0.0.1",
      port: remoteNode.server.getPort(),
      hasToken: true,
    });
    // Safe startup default: starts on local target
    expect(reloadedTailnet.activeNodeId).toBe(LOCAL_TAILNET_NODE_ID);
    await ctrl2.shutdown();
  });
});

describe("Tailnet UI components, snapshot reconciliation & localization", () => {
  const sampleTailnetState: TailnetStateSnapshot = {
    activeNodeId: "tn-studio",
    activeNodeLabel: "Mac Studio",
    activeNodeUrl: "http://mac-studio.tail1234.ts.net:4789",
    isRemote: true,
    connectionState: "connected",
    connectionError: null,
    localHostname: "macbook-pro",
    localTailscaleIp: "100.64.0.5",
    localMagicDnsName: "macbook-pro.tail1234.ts.net",
    nodes: [
      toTailnetNodeView(
        {
          id: "tn-studio",
          label: "Mac Studio",
          host: "mac-studio.tail1234.ts.net",
          port: 4789,
          scheme: "http",
          token: "super-secret-studio-token-123456",
          tailscaleIp: "100.64.0.12",
          magicDnsName: "mac-studio.tail1234.ts.net",
          hostname: "mac-studio",
          addedAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
          lastConnectedAt: "2026-12-02T01:00:00.000Z",
        },
        {
          ...createInitialTailnetHealth(),
          state: "online",
          checkedAt: "2026-12-02T01:00:00.000Z",
          latencyMs: 14,
          authenticated: true,
        },
      ),
      toTailnetNodeView(
        {
          id: "tn-linux",
          label: "Linux Server",
          host: "100.64.0.44",
          port: 4789,
          scheme: "http",
          token: "another-secret-linux-token-98765",
          addedAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
        {
          ...createInitialTailnetHealth(),
          state: "auth_error",
          checkedAt: "2026-12-02T01:00:00.000Z",
          authenticated: false,
          error: "Authentication failed (HTTP 401)",
        },
      ),
    ],
    discoveredPeers: [
      {
        id: "peer-win",
        hostName: "win-workstation",
        dnsName: "win-workstation.tail1234.ts.net",
        tailscaleIp: "100.64.0.77",
        tailscaleIpv6: null,
        os: "windows",
        online: true,
        active: false,
        relay: null,
        alreadyRegistered: false,
        registeredNodeId: null,
      },
    ],
    lastDiscoveryAt: "2026-12-02T01:00:00.000Z",
  };

  it("renders TailnetPanel & SettingsModal tailnet tab without leaking raw tokens, and keeps EN locale Japanese-free", () => {
    const htmlJa = renderToStaticMarkup(
      <SettingsModal
        defaultIntegrationMode="feature-branch"
        projects={[]}
        initialTab="tailnet"
        tailnet={sampleTailnetState}
        locale="ja"
        onClose={vi.fn()}
        onSetDefaultIntegrationMode={vi.fn()}
        onSetProjectIntegrationMode={vi.fn()}
      />,
    );

    expect(htmlJa).toContain("data-testid=\"settings-tab-tailnet\"");
    expect(htmlJa).toContain("data-testid=\"tailnet-panel\"");
    expect(htmlJa).toContain("Mac Studio");
    expect(htmlJa).toContain("Linux Server");
    expect(htmlJa).toContain("win-workstation");
    expect(htmlJa).toContain("14ms");
    expect(htmlJa).toContain("data-testid=\"tailnet-back-to-local-btn\"");
    expect(htmlJa).not.toContain("super-secret-studio-token-123456");
    expect(htmlJa).not.toContain("another-secret-linux-token-98765");

    const htmlEn = renderToStaticMarkup(
      <TailnetPanel tailnet={sampleTailnetState} locale="en" />,
    );
    expect(htmlEn).toContain("Tailnet Multi-Node Connection");
    expect(htmlEn).toContain("Mac Studio");
    expect(htmlEn).toContain("Back to Local");
    expect(JAPANESE_CHAR_RE.test(htmlEn)).toBe(false);
  });

  it("renders header Tailnet node switcher and remote target banner in UnifiedChat", () => {
    const snap = makeSnapshot({
      preferredLanguage: "en",
      tailnet: sampleTailnetState,
    });
    const html = renderToStaticMarkup(
      <UnifiedChat
        snapshot={snap}
        locale="en"
        composerText=""
        attachments={[]}
        onRemoveAttachment={vi.fn()}
        onAddAttachment={vi.fn()}
        onSend={vi.fn()}
        onStopMessage={vi.fn()}
        onStopAll={vi.fn()}
        onNewChat={vi.fn()}
        onSelectChatSession={vi.fn()}
        onDeleteChatSession={vi.fn()}
        onToggleSidebar={vi.fn()}
        onToggleBrowser={vi.fn()}
        onToggleMarkdownViewer={vi.fn()}
        onAddProject={vi.fn()}
        onOpenUrl={vi.fn()}
        onOpenMarkdownFile={vi.fn()}
        onOpenTask={vi.fn()}
        onToggleElementPicker={vi.fn()}
        onCaptureScreenshot={vi.fn()}
        onAttachCurrentUrl={vi.fn()}
        onAttachConsoleErrors={vi.fn()}
        onPickLocalImages={vi.fn()}
        onPasteImage={vi.fn()}
        onReconnect={vi.fn()}
        onDismissError={vi.fn()}
        onSetChatProvider={vi.fn()}
        onSetWorkerProvider={vi.fn()}
        onSetChatModel={vi.fn()}
        onSetWorkerModel={vi.fn()}
        onOpenTailnetSettings={vi.fn()}
        onSelectTailnetNode={vi.fn()}
      />,
    );

    expect(html).toContain("data-testid=\"tailnet-node-switcher-btn\"");
    expect(html).toContain("data-testid=\"tailnet-remote-banner\"");
    expect(html).toContain("Connected to remote device: Mac Studio");
    expect(html).toContain("Back to Local");
    expect(JAPANESE_CHAR_RE.test(html)).toBe(false);
  });

  it("reconciles tailnet snapshot state with structural sharing", () => {
    const prev = makeSnapshot({ snapshotVersion: 1, tailnet: sampleTailnetState });
    const cloneSame: AppSnapshot = {
      ...prev,
      snapshotVersion: 2,
      tailnet: JSON.parse(JSON.stringify(sampleTailnetState)) as TailnetStateSnapshot,
    };
    const reconciledSame = reconcileAppSnapshot(prev, cloneSame);
    expect(reconciledSame).toBe(prev);

    const updated: AppSnapshot = {
      ...prev,
      snapshotVersion: 3,
      tailnet: {
        ...sampleTailnetState,
        activeNodeId: LOCAL_TAILNET_NODE_ID,
        isRemote: false,
        connectionState: "local",
      },
    };
    const reconciledDiff = reconcileAppSnapshot(prev, updated);
    expect(reconciledDiff).not.toBe(prev);
    expect(reconciledDiff.tailnet?.activeNodeId).toBe(LOCAL_TAILNET_NODE_ID);
  });
});
