import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgyAcpClient } from "../src/main/agy-acp-client.js";
import type { BrowserManager } from "../src/main/browser-manager.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import {
  buildConductorImageUrl,
  resolveLocalImageMediaUrl,
} from "../src/main/image-viewer.js";
import {
  MAX_REWRITABLE_HTML_BYTES,
  parseProxyTargetFromPath,
  proxyHttpToLoopback,
} from "../src/main/local-proxy.js";
import { handleConductorMediaRequest } from "../src/main/media-viewer.js";
import { StateStore, compactCompletedTaskForSnapshot } from "../src/main/state-store.js";
import { SubagentManager } from "../src/main/subagents/subagent-manager.js";
import { MarkdownView } from "../src/renderer/components/MarkdownView.js";
import { TaskSidebar } from "../src/renderer/components/TaskSidebar.js";
import { UnifiedChat } from "../src/renderer/components/UnifiedChat.js";
import {
  computeVisibleChatMessagesWindow,
  INITIAL_VISIBLE_CHAT_MESSAGES,
} from "../src/renderer/components/chat/chat-helpers.js";
import { resolveAttachmentThumbnailSrc } from "../src/renderer/lib/image-viewer.js";
import { MarkdownImageCache } from "../src/renderer/lib/markdown-image-cache.js";
import { applyAppSnapshotDelta } from "../src/renderer/lib/snapshot-reconcile.js";
import {
  INITIAL_VISIBLE_COMPLETED_TASKS,
  paginateCompletedTasks,
} from "../src/renderer/lib/task-sidebar.js";
import type {
  AgentTask,
  AppSnapshot,
  AppSnapshotDelta,
  ChatMessage,
  Project,
} from "../src/shared/types.js";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64",
);

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFakeBrowser(): BrowserManager {
  return {
    getTabs: () => [],
    getActiveTabId: () => null,
    getActiveTab: () => null,
    isPickingElement: () => false,
    restore: () => {},
  } as unknown as BrowserManager;
}

function makeTask(id: string, num: number, overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id,
    taskNumber: num,
    title: `Task ${num}`,
    summary: `Summary for task ${num}`,
    projectId: "p-1",
    projectName: "conductor",
    projectPath: "/tmp/conductor",
    status: "done",
    currentStep: "完了",
    workerThreadId: null,
    activeTurnId: null,
    previewURL: null,
    latestOutput: `Final report for task ${num}`,
    finalReport: `Final report for task ${num}`,
    activities: [],
    createdAt: "2026-12-03T00:00:00.000Z",
    updatedAt: "2026-12-03T01:00:00.000Z",
    ...overrides,
  };
}

function makeMessage(id: string, idx: number, overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id,
    role: idx % 2 === 0 ? "user" : "assistant",
    text: `Message content #${idx}`,
    attachments: [],
    toolChips: [],
    isStreaming: false,
    createdAt: new Date(Date.parse("2026-12-03T00:00:00.000Z") + idx * 1000).toISOString(),
    ...overrides,
  };
}

function makeBaseSnapshot(overrides: Partial<AppSnapshot> = {}): AppSnapshot {
  return {
    snapshotEpoch: "epoch-1",
    snapshotVersion: 1,
    projects: [
      {
        id: "p-1",
        name: "conductor",
        path: "/tmp/conductor",
        colorHex: "#6366F1",
        gitBranch: "main",
        addedAt: "2026-12-01T00:00:00.000Z",
        lastActiveAt: "2026-12-03T00:00:00.000Z",
        source: "manual",
      },
    ],
    scanRoots: [],
    tasks: [],
    messages: [],
    activeChatSessionId: "sess-1",
    chatSessions: [
      {
        id: "sess-1",
        title: "Test Chat",
        preview: "",
        messageCount: 0,
        createdAt: "2026-12-03T00:00:00.000Z",
        updatedAt: "2026-12-03T00:00:00.000Z",
      },
    ],
    browserTabs: [],
    activeBrowserTabId: null,
    isPickingElement: false,
    showTaskSidebar: true,
    showBrowserPane: false,
    isConnected: true,
    connectionStatus: "ready",
    activeResponderCount: 0,
    providers: {
      codex: { id: "codex", label: "Codex", available: true, detail: "", models: [] },
      agy: { id: "agy", label: "AGY", available: true, detail: "", models: [] },
      claude: { id: "claude", label: "Claude", available: false, detail: "", models: [] },
    },
    chatProvider: "codex",
    workerProvider: "codex",
    models: [],
    chatModel: "gpt-5",
    chatEffort: "low",
    workerModel: "gpt-5",
    workerEffort: "medium",
    defaultIntegrationMode: "feature-branch",
    autoLandOnComplete: true,
    preferredLanguage: "ja",
    lastErrorBanner: null,
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe("T322 performance & memory optimizations", () => {
  it("P0-2: strips inline imageDataUrl when imagePath exists, omits duplicate top-level messages, and archives done task logs with on-demand hydration", async () => {
    const dir = makeTempDir("conductor-t322-state-");
    const store = new StateStore(dir, { writerId: "t322-writer" });
    const imgPath = path.join(dir, "attachments", "shot.png");
    fs.writeFileSync(imgPath, TINY_PNG);

    const heavyDoneTask = makeTask("done-1", 1, {
      status: "done",
      workerPrompt: "P".repeat(1200),
      lastWorkerPrompt: "L".repeat(1200),
      progressMessages: [
        { id: "pm-1", text: "Intermediate step 1", timestamp: "2026-12-03T00:10:00.000Z" },
      ],
      activities: [
        {
          id: "act-1",
          kind: "command",
          title: "$ pnpm test",
          detail: "Detailed verbose command output",
          timestamp: "2026-12-03T00:20:00.000Z",
        },
      ],
    });

    const msgWithPath = makeMessage("m-1", 0, {
      attachments: [
        {
          id: "att-1",
          kind: "image",
          label: "shot.png",
          imagePath: imgPath,
          imageDataUrl: `data:image/png;base64,${TINY_PNG.toString("base64")}`,
        },
        {
          id: "att-legacy",
          kind: "image",
          label: "legacy-inline.png",
          imageDataUrl: `data:image/png;base64,${TINY_PNG.toString("base64")}`,
        },
      ],
    });

    const initial = store.load();
    const saveRes = await store.saveAsync({
      ...initial,
      tasks: [heavyDoneTask],
      messages: [msgWithPath],
      chatSessions: [
        {
          id: "sess-1",
          title: "Chat",
          preview: "Message content #0",
          messages: [msgWithPath],
          createdAt: "2026-12-03T00:00:00.000Z",
          updatedAt: "2026-12-03T00:00:00.000Z",
        },
      ],
      activeChatSessionId: "sess-1",
    });
    expect(saveRes.ok).toBe(true);

    const rawDisk = JSON.parse(fs.readFileSync(store.stateFile, "utf8")) as Record<string, unknown>;
    // Redundant top-level `messages` omitted when `chatSessions` is populated
    expect(rawDisk.messages).toBeUndefined();
    const diskSessions = rawDisk.chatSessions as Array<{ messages: ChatMessage[] }>;
    // Attachment with imagePath has no persisted base64 imageDataUrl
    expect(diskSessions[0].messages[0].attachments[0].imagePath).toBe(imgPath);
    expect(diskSessions[0].messages[0].attachments[0].imageDataUrl).toBeUndefined();
    // Legacy attachment without imagePath still retains imageDataUrl
    expect(diskSessions[0].messages[0].attachments[1].imageDataUrl).toContain("data:image/png");

    // Done task in state.json is compacted (activities offloaded, latestOutput deduplicated)
    const diskTasks = rawDisk.tasks as AgentTask[];
    expect(diskTasks[0].activities).toEqual([]);
    expect(diskTasks[0].hasArchivedDetails).toBe(true);
    expect(diskTasks[0].archivedActivityCount).toBe(1);
    expect(diskTasks[0].progressMessages).toBeUndefined();
    expect(diskTasks[0].workerPrompt).toBeUndefined();
    expect(diskTasks[0].latestOutput).toBe("");
    expect(diskTasks[0].finalReport).toBe("Final report for task 1");

    // Reload transparently restores top-level `messages` & deduplicated `latestOutput`
    const reloadedStore = new StateStore(dir, { writerId: "t322-reader" });
    const reloaded = reloadedStore.load();
    expect(reloaded.messages).toHaveLength(1);
    expect(reloaded.tasks[0].latestOutput).toBe("Final report for task 1");
    expect(reloaded.tasks[0].hasArchivedDetails).toBe(true);

    // On-demand hydration restores full archived activities & progressMessages
    const hydrated = reloadedStore.hydrateTaskWithArchive(reloaded.tasks[0]);
    expect(hydrated.activities).toHaveLength(1);
    expect(hydrated.activities[0].title).toBe("$ pnpm test");
    expect(hydrated.progressMessages).toHaveLength(1);
    expect(hydrated.workerPrompt).toBe("P".repeat(1200));

    // Snapshot projection helper leaves non-done tasks untouched
    const runningTask = makeTask("run-1", 2, {
      status: "running",
      activities: heavyDoneTask.activities,
    });
    expect(compactCompletedTaskForSnapshot(runningTask)).toBe(runningTask);
  });

  it("P0-3: applies incremental AppSnapshotDelta in O(k) preserving untouched references and triggers resync on mismatch", () => {
    const m0 = makeMessage("m-0", 0);
    const m1 = makeMessage("m-1", 1, { text: "Hello", isStreaming: true });
    const t0 = makeTask("t-0", 1, { status: "running", currentStep: "step 1" });
    const t1 = makeTask("t-1", 2, { status: "done" });
    const prev = makeBaseSnapshot({
      snapshotEpoch: "ep-1",
      snapshotVersion: 5,
      messages: [m0, m1],
      tasks: [t0, t1],
    });

    const delta: AppSnapshotDelta = {
      snapshotEpoch: "ep-1",
      snapshotVersion: 6,
      activeChatSessionId: "sess-1",
      updatedMessages: [{ ...m1, text: "Hello world!" }],
      updatedTasks: [{ ...t0, currentStep: "step 2" }],
      activeResponderCount: 1,
    };

    const applied = applyAppSnapshotDelta(prev, delta);
    expect(applied.needsFullRefresh).toBe(false);
    expect(applied.snapshot?.snapshotVersion).toBe(6);
    expect(applied.snapshot?.messages[0]).toBe(m0);
    expect(applied.snapshot?.messages[1].text).toBe("Hello world!");
    expect(applied.snapshot?.tasks[1]).toBe(t1);
    expect(applied.snapshot?.tasks[0].currentStep).toBe("step 2");
    expect(applied.snapshot?.activeResponderCount).toBe(1);

    // Stale version is ignored without refresh
    const stale = applyAppSnapshotDelta(applied.snapshot, { ...delta, snapshotVersion: 5 });
    expect(stale.needsFullRefresh).toBe(false);
    expect(stale.snapshot).toBe(applied.snapshot);

    // Missing message ID requests full snapshot resync
    const missing = applyAppSnapshotDelta(applied.snapshot, {
      ...delta,
      snapshotVersion: 7,
      updatedMessages: [makeMessage("m-unknown", 99)],
    });
    expect(missing.needsFullRefresh).toBe(true);
  });

  it("P0-4: closes AGY ACP worker sessions immediately upon turn completion to prevent session leaks", async () => {
    const dir = makeTempDir("conductor-t322-agy-close-");
    const store = new StateStore(dir);
    const closedIds: string[] = [];

    const fakeAgyWorker = {
      isAvailable: () => true,
      isConnected: () => true,
      connect: vi.fn().mockResolvedValue(undefined),
      createSession: vi.fn().mockResolvedValue({
        sessionId: "agy-worker-sess-1",
        availableModels: [],
        currentModelId: null,
        currentThoughtLevel: null,
      }),
      resumeSession: vi.fn(),
      setModel: vi.fn().mockResolvedValue(undefined),
      prompt: vi.fn().mockResolvedValue({ stopReason: "end_turn" }),
      cancelSession: vi.fn(),
      closeSession: vi.fn(async (sid: string) => {
        closedIds.push(sid);
      }),
      stop: vi.fn(),
      onSessionUpdate: vi.fn(() => () => {}),
      onDisconnect: vi.fn(() => () => {}),
    } as unknown as AgyAcpClient;

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      agyWorkerClient: fakeAgyWorker,
    });

    const completed = vi.fn();
    const internal = controller as unknown as {
      launchAgyAcpParentWorker: (args: Record<string, unknown>) => {
        cancel: () => void;
        waitForExit?: () => Promise<void>;
      };
    };

    const turn = internal.launchAgyAcpParentWorker({
      taskId: "task-1",
      generation: 1,
      cwd: dir,
      prompt: "Say hello",
      workerInstructions: "",
      workerMcpUrl: "http://127.0.0.1:9999/mcp",
      workerToken: "tok",
      callbacks: {
        onSessionId: vi.fn(),
        onTextDelta: vi.fn(),
        onToolEvent: vi.fn(),
        onComplete: completed,
      },
    });

    await turn.waitForExit?.();
    expect(completed).toHaveBeenCalledTimes(1);
    expect(closedIds).toEqual(["agy-worker-sess-1"]);
    await controller.shutdown();
  });

  it("P0-1: streams local images via conductor-media://local/image without base64 IPC and renders lazy img attributes", async () => {
    const dir = makeTempDir("conductor-t322-img-");
    const pngPath = path.join(dir, "preview.png");
    fs.writeFileSync(pngPath, TINY_PNG);

    const resolved = resolveLocalImageMediaUrl(pngPath);
    expect(resolved.ok).toBe(true);
    expect(resolved.mediaUrl).toContain("conductor-media://local/image?path=");
    expect(resolved.dataUrl).toBe(resolved.mediaUrl);

    // GET request streams exact PNG bytes
    const getResp = await handleConductorMediaRequest(new Request(resolved.mediaUrl!));
    expect(getResp.status).toBe(200);
    expect(getResp.headers.get("content-type")).toBe("image/png");
    const bytes = Buffer.from(await getResp.arrayBuffer());
    expect(bytes.equals(TINY_PNG)).toBe(true);

    // HEAD request returns headers without body
    const headResp = await handleConductorMediaRequest(
      new Request(resolved.mediaUrl!, { method: "HEAD" }),
    );
    expect(headResp.status).toBe(200);
    expect(headResp.headers.get("content-length")).toBe(String(TINY_PNG.length));

    // Non-image symlink is rejected
    const txtPath = path.join(dir, "secret.txt");
    fs.writeFileSync(txtPath, "secret", "utf8");
    const symlinkPath = path.join(dir, "evil.png");
    fs.symlinkSync(txtPath, symlinkPath);
    const blocked = await handleConductorMediaRequest(
      new Request(buildConductorImageUrl(symlinkPath)),
    );
    expect(blocked.status).toBe(403);

    // Attachment thumbnail resolver produces conductor-media:// URL when Electron protocol is enabled
    expect(
      resolveAttachmentThumbnailSrc(
        { kind: "image", imagePath: pngPath },
        { allowConductorMediaProtocol: true },
      ),
    ).toBe(`conductor-media://local/image?path=${encodeURIComponent(pngPath)}`);

    // MarkdownView renders local cached image with loading="lazy" & decoding="async"
    const cache = new MarkdownImageCache();
    cache.set(pngPath, { dataUrl: resolved.mediaUrl!, filePath: pngPath });
    const html = renderToStaticMarkup(
      <MarkdownView
        content={`![Preview](${pngPath})`}
        imageCache={cache}
        onOpenUrl={vi.fn()}
      />,
    );
    expect(html).toContain('loading="lazy"');
    expect(html).toContain('decoding="async"');
    expect(html).toContain("conductor-media://local/image");
  });

  it("P0-1: windows UnifiedChat history to recent messages with load-older button", () => {
    const messages = Array.from({ length: INITIAL_VISIBLE_CHAT_MESSAGES + 25 }, (_, i) =>
      makeMessage(`msg-${i}`, i),
    );
    const windowed = computeVisibleChatMessagesWindow(messages, INITIAL_VISIBLE_CHAT_MESSAGES);
    expect(windowed.hiddenCount).toBe(25);
    expect(windowed.visibleMessages).toHaveLength(INITIAL_VISIBLE_CHAT_MESSAGES);
    expect(windowed.visibleMessages[0].id).toBe("msg-25");

    const html = renderToStaticMarkup(
      <UnifiedChat
        snapshot={makeBaseSnapshot({ messages })}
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
        onAddProject={vi.fn()}
        onOpenUrl={vi.fn()}
        onOpenMarkdownFile={vi.fn()}
        onOpenTask={vi.fn()}
        onPickLocalImages={vi.fn()}
        onPasteImage={vi.fn()}
        onReconnect={vi.fn()}
        onDismissError={vi.fn()}
        onSetChatProvider={vi.fn()}
        onSetWorkerProvider={vi.fn()}
        onSetChatModel={vi.fn()}
        onSetWorkerModel={vi.fn()}
      />,
    );

    expect(html).toContain('data-testid="load-older-messages-btn"');
    expect(html).toContain("残り 25 件");
    expect(html).not.toContain("Message content #0");
    expect(html).toContain(`Message content #${messages.length - 1}`);
  });

  it("P1-4: paginates TaskSidebar completed list to 30 items initially while showing all hits during search", () => {
    const projects: Project[] = [
      {
        id: "p-1",
        name: "conductor",
        path: "/tmp/conductor",
        colorHex: "#6366F1",
        gitBranch: "main",
        addedAt: "2026-12-01T00:00:00.000Z",
        lastActiveAt: "2026-12-03T00:00:00.000Z",
        source: "manual",
      },
    ];
    const completedTasks = Array.from({ length: 45 }, (_, i) =>
      makeTask(`done-${i}`, i + 1, { title: `Completed target item ${i + 1}` }),
    );

    const paged = paginateCompletedTasks(completedTasks, INITIAL_VISIBLE_COMPLETED_TASKS, false);
    expect(paged.items).toHaveLength(30);
    expect(paged.remainingCount).toBe(15);

    const searched = paginateCompletedTasks(completedTasks, INITIAL_VISIBLE_COMPLETED_TASKS, true);
    expect(searched.items).toHaveLength(45);
    expect(searched.remainingCount).toBe(0);

    const baseProps = {
      projects,
      tasks: completedTasks,
      selectedProjectId: null,
      selectedTaskId: null,
      defaultCompletedExpanded: true,
      defaultGroupByProject: false,
      onSelectProjectFilter: vi.fn(),
      onAddProject: vi.fn(),
      onScanDirectory: vi.fn(),
      onRescanProjects: vi.fn(),
      onRemoveProject: vi.fn(),
      onMentionProject: vi.fn(),
      onSelectTask: vi.fn(),
      onOpenPreviewUrl: vi.fn(),
      onMentionTask: vi.fn(),
      onUpdateTaskStatus: vi.fn(),
      onStopWorker: vi.fn(),
      onDeleteTask: vi.fn(),
    };

    const browseHtml = renderToStaticMarkup(<TaskSidebar {...baseProps} />);
    expect(browseHtml).toContain('data-testid="completed-load-more-btn"');
    expect(browseHtml).toContain("残り 15 件");
    // Newest 30 tasks by creation order (T45..T16) are shown first; oldest 15 (T15..T1) are paginated
    expect(browseHtml).toContain("Completed target item 45");
    expect(browseHtml).toContain("Completed target item 16");
    expect(browseHtml).not.toContain("Completed target item 15");
    expect(browseHtml).not.toContain("Completed target item 1<");

    const searchHtml = renderToStaticMarkup(
      <TaskSidebar {...baseProps} defaultCompletedSearch="Completed target item" />,
    );
    expect(searchHtml).not.toContain('data-testid="completed-load-more-btn"');
    expect(searchHtml).toContain("Completed target item 1<");
  });

  it("P1-4: releases subagent beforeSnapshot immediately in finalizeSubagent", async () => {
    const dir = makeTempDir("conductor-t322-subagent-");
    fs.writeFileSync(path.join(dir, "a.txt"), "hello", "utf8");

    const manager = new SubagentManager({
      executeSubagent: (_req, cb) => {
        setTimeout(() => {
          cb.onComplete({ ok: true, finalText: "done" });
        }, 5);
        return { cancel: vi.fn() };
      },
      getAvailableModels: () => [],
      getTaskUsage: () => ({
        totalCostUsd: 0,
        totalTokens: 0,
      }),
      onTaskSubagentsChanged: vi.fn(),
      onSubagentEvent: vi.fn(),
    });

    const spawned = await manager.spawnSubagents(
      {
        token: "tok",
        taskId: "task-sub-1",
        generation: 1,
        depth: 0,
        cwd: dir,
        projectName: "conductor",
        provider: "codex",
        model: "gpt-5",
        effort: null,
        issuedAt: Date.now(),
      },
      [
        {
          role: "Tester",
          title: "Check snapshot release",
          prompt: "Inspect files",
          read_only: true,
        },
      ],
    );
    expect(spawned.ok).toBe(true);
    await manager.waitSubagents("task-sub-1", { timeoutSec: 5 });

    const internalMap = (
      manager as unknown as {
        runsByTask: Map<string, Array<{ beforeSnapshot: unknown }>>;
      }
    ).runsByTask;
    const state = internalMap.get("task-sub-1")?.[0];
    expect(state).toBeDefined();
    expect(state?.beforeSnapshot).toBeNull();
  });

  it("P2-2: caps MAX_REWRITABLE_HTML_BYTES at 8 MiB and asynchronously decompresses gzip HTML responses", async () => {
    expect(MAX_REWRITABLE_HTML_BYTES).toBe(8 * 1024 * 1024);

    const upstreamHtml = `<!doctype html><html><head></head><body><a href="/hello">Hi</a></body></html>`;
    const gzipped = zlib.gzipSync(Buffer.from(upstreamHtml, "utf8"));

    const upstream = http.createServer((_req, res) => {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Encoding": "gzip",
        "Content-Length": gzipped.length,
      });
      res.end(gzipped);
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const upstreamPort = (upstream.address() as { port: number }).port;

    const proxyServer = http.createServer((req, res) => {
      const parsed = parseProxyTargetFromPath(`/proxy/http/127.0.0.1/${upstreamPort}/`, "");
      if (!parsed.ok) {
        res.writeHead(400).end();
        return;
      }
      void proxyHttpToLoopback(req, res, {
        target: parsed.target,
        conductorToken: "test-token",
      });
    });
    await new Promise<void>((resolve) => proxyServer.listen(0, "127.0.0.1", resolve));
    const proxyPort = (proxyServer.address() as { port: number }).port;

    try {
      const resp = await fetch(`http://127.0.0.1:${proxyPort}/`);
      expect(resp.status).toBe(200);
      const body = await resp.text();
      expect(body).toContain(`href="/proxy/http/127.0.0.1/${upstreamPort}/hello"`);
      expect(body).toContain('data-conductor-proxy-shim="1"');
    } finally {
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });
});
