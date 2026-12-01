import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentTask,
  AppSnapshot,
  BrowserTab,
  SubagentRealtimeEvent,
  TaskWorktreeStatus,
} from "../src/shared/types.js";
import type { BrowserManager } from "../src/main/browser-manager.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import {
  createTaskWorktreeAsync,
  evaluateWorktreeLandStateAsync,
  inspectTaskWorktreeAsync,
  landTaskWorktreeAsync,
  removeTaskWorktreeAsync,
} from "../src/main/git-worktree.js";
import { readLocalImageFileAsync } from "../src/main/image-viewer.js";
import {
  readLocalMarkdownFileAsync,
  writeLocalMarkdownFileAsync,
} from "../src/main/markdown-viewer.js";
import {
  mergeDiscoveredProjectsAsync,
  scanLocalProjectSeedsAsync,
} from "../src/main/project-discovery.js";
import {
  listProjectDirectoryAsync,
  readLocalTextFileAsync,
} from "../src/main/project-files.js";
import { detectTailscaleNetworkAsync } from "../src/main/remote-server.js";
import {
  clearEnrichedEnvironmentCacheForTests,
  enrichedEnvironment,
  getGitBranchAsync,
  getGitStatusSummaryAsync,
} from "../src/main/shell-env.js";
import { StateStore } from "../src/main/state-store.js";
import { SubagentManager } from "../src/main/subagents/subagent-manager.js";
import { getGitDiffStatAsync } from "../src/main/task-inspection.js";
import { TerminalManager } from "../src/main/terminal-manager.js";
import { useThrottledStreamingText } from "../src/renderer/components/UnifiedChat.js";
import { areMentionTaskMetadataEqual } from "../src/renderer/lib/composer-perf.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initTempGitRepo(): string {
  const repo = makeTempDir("conductor-freeze-git-");
  const git = (args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], {
      encoding: "utf8",
      windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  git(["init", "-b", "main"]);
  git(["config", "user.name", "Conductor Test"]);
  git(["config", "user.email", "test@conductor.local"]);
  git(["config", "core.autocrlf", "false"]);
  fs.writeFileSync(path.join(repo, "README.md"), "# Freeze Test\n", "utf8");
  git(["add", "."]);
  git(["commit", "-m", "initial commit"]);
  return repo;
}

function makeFakeBrowser(): BrowserManager {
  const tabs: BrowserTab[] = [
    {
      id: "tab-1",
      title: "App",
      url: "http://localhost:3000",
      projectId: null,
      isLoading: false,
      canGoBack: false,
      canGoForward: false,
      consoleErrorCount: 0,
      networkErrorCount: 0,
    },
  ];
  return {
    restore: vi.fn(),
    getTabs: () => tabs,
    getActiveTabId: () => "tab-1",
    isPickingElement: () => false,
  } as unknown as BrowserManager;
}

afterEach(() => {
  vi.useRealTimers();
  clearEnrichedEnvironmentCacheForTests();
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore Windows temp cleanup races
    }
  }
});

describe("StateStore.saveAsync non-blocking atomic persistence", () => {
  it("persists state atomically, creates backup, and serializes concurrent saveAsync calls", async () => {
    const dir = makeTempDir("conductor-store-async-");
    const store = new StateStore(dir);
    const base = store.load();

    const [r1, r2, r3] = await Promise.all([
      store.saveAsync({ ...base, showTaskSidebar: false }),
      store.saveAsync({ ...base, showTaskSidebar: true, showBrowserPane: false }),
      store.saveAsync({ ...base, showTaskSidebar: true, showBrowserPane: true }),
    ]);

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r3.ok).toBe(true);
    expect(r3.revision).toBeGreaterThan(r1.revision);

    const reloaded = new StateStore(dir).load();
    expect(reloaded.showTaskSidebar).toBe(true);
    expect(reloaded.showBrowserPane).toBe(true);
    expect(fs.existsSync(path.join(dir, "state.json.bak"))).toBe(true);
  });

  it("merges external disk updates cleanly during saveAsync", async () => {
    const dir = makeTempDir("conductor-store-merge-async-");
    const storeA = new StateStore(dir);
    const storeB = new StateStore(dir);
    const initial = storeA.load();
    await storeA.saveAsync(initial);
    storeB.load();

    // Writer B writes a project externally
    const extProject = {
      id: "proj-ext",
      name: "external-repo",
      path: path.join(dir, "ext"),
      colorHex: "#3B82F6",
      gitBranch: "main",
      addedAt: new Date().toISOString(),
    };
    const saveB = await storeB.saveAsync({ ...initial, projects: [extProject] });
    expect(saveB.ok).toBe(true);

    // Writer A saves an unrelated toggle without seeing B yet
    const saveA = await storeA.saveAsync({ ...initial, showTaskSidebar: false });
    expect(saveA.ok).toBe(true);
    expect(saveA.mergedExternalChanges).toBe(true);
    expect(saveA.state.projects.some((p) => p.id === "proj-ext")).toBe(true);
  });
});

describe("ConductorController debounced asyncPersist", () => {
  it("coalesces rapid persist bursts into a single saveAsync call and flushes sync on shutdown", async () => {
    const dir = makeTempDir("conductor-ctrl-async-persist-");
    const store = new StateStore(dir);
    const syncSpy = vi.spyOn(store, "save");
    const asyncSpy = vi.spyOn(store, "saveAsync");

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      asyncPersist: true,
      persistDebounceMs: 40,
    });

    syncSpy.mockClear();
    asyncSpy.mockClear();

    // Burst of UI layout & preference changes should NOT call sync store.save()
    controller.setLayout({ showTaskSidebar: false });
    controller.setLayout({ showBrowserPane: false });
    controller.setAutoLandOnComplete(false);
    controller.setPreferredLanguage("en");

    expect(syncSpy).not.toHaveBeenCalled();

    // Flush async coalesced write
    await new Promise((r) => setTimeout(r, 90));
    await controller.flushPersistAsync();
    expect(syncSpy).not.toHaveBeenCalled();
    expect(asyncSpy).toHaveBeenCalledTimes(1);

    const afterAsync = new StateStore(dir).load();
    expect(afterAsync.showTaskSidebar).toBe(false);
    expect(afterAsync.showBrowserPane).toBe(false);
    expect(afterAsync.autoLandOnComplete).toBe(false);
    expect(afterAsync.preferredLanguage).toBe("en");

    // Mutate and immediately call flushPersistSync() (simulating quit before debounce expires)
    controller.setLayout({ showTaskSidebar: true });
    expect(syncSpy).not.toHaveBeenCalled();
    controller.flushPersistSync();
    expect(syncSpy).toHaveBeenCalledTimes(1);

    const afterSyncFlush = new StateStore(dir).load();
    expect(afterSyncFlush.showTaskSidebar).toBe(true);
  });
});

describe("Async git, worktree, diff-stat, env cache, and project discovery", () => {
  it("runs git branch, status, diff stat, worktree lifecycle, and project discovery asynchronously", async () => {
    const repo = initTempGitRepo();
    const worktreesDir = makeTempDir("conductor-freeze-wts-");

    // Cache warm & clear check
    const env1 = enrichedEnvironment({ TEST_MARKER: "1" });
    const env2 = enrichedEnvironment({ TEST_MARKER: "2" });
    expect(env1.TEST_MARKER).toBe("1");
    expect(env2.TEST_MARKER).toBe("2");

    expect(await getGitBranchAsync(repo)).toBe("main");
    expect(await getGitStatusSummaryAsync(repo)).toBe("(clean working tree)");
    expect(await getGitDiffStatAsync(repo)).toBe("(no diff)");

    // Project discovery async
    const parentDir = path.dirname(repo);
    const seeds = await scanLocalProjectSeedsAsync({
      roots: [{ dir: parentDir, requireGitOnly: true }],
      excludePaths: [],
    });
    const merged = await mergeDiscoveredProjectsAsync({
      existing: [],
      seeds: seeds.filter((s) => path.resolve(s.path) === path.resolve(repo)),
      excludePaths: [],
      resolveGitBranchForTopN: 10,
    });
    expect(merged.length).toBe(1);
    expect(merged[0].gitBranch).toBe("main");

    // Async worktree create -> edit -> inspect -> evaluate -> land -> remove
    const created = await createTaskWorktreeAsync({
      projectPath: repo,
      projectName: "freeze-test",
      worktreesBaseDir: worktreesDir,
      taskId: "task-async-1",
      taskNumber: 1,
    });
    expect(created.created).toBe(true);
    expect(created.worktreePath).toBeTruthy();
    expect(created.worktreeBranch).toBeTruthy();

    fs.writeFileSync(path.join(created.worktreePath!, "feature.txt"), "hello async\n", "utf8");

    const diffStat = await getGitDiffStatAsync(created.worktreePath!);
    expect(diffStat).toContain("feature.txt");

    const inspected: TaskWorktreeStatus = await inspectTaskWorktreeAsync({
      parentPath: repo,
      worktreePath: created.worktreePath,
      worktreeBranch: created.worktreeBranch,
      baseCommit: created.baseCommit,
      taskTitle: "Async feature",
      taskNumber: 1,
      taskId: "task-async-1",
      effectiveMode: "direct",
    });
    expect(inspected.worktreeExists).toBe(true);
    expect(inspected.worktreeDirty).toBe(true);

    const evalBefore = await evaluateWorktreeLandStateAsync({
      parentPath: repo,
      worktreePath: created.worktreePath,
      worktreeBranch: created.worktreeBranch,
      baseBranch: created.baseBranch,
      baseCommit: created.baseCommit,
    });
    expect(evalBefore.alreadyMerged).toBe(false);
    expect(evalBefore.worktreeDirty).toBe(true);

    const landed = await landTaskWorktreeAsync({
      parentPath: repo,
      worktreePath: created.worktreePath!,
      worktreeBranch: created.worktreeBranch!,
      baseBranch: created.baseBranch,
      baseCommit: created.baseCommit,
      taskTitle: "Async feature",
      taskSummary: "Add feature.txt",
      taskNumber: 1,
      taskId: "task-async-1",
      mode: "direct",
      createPr: false,
    });
    expect(landed.ok).toBe(true);
    expect(landed.action).toBe("landed");
    expect(fs.existsSync(path.join(repo, "feature.txt"))).toBe(true);

    // Cleanup idempotency
    const removed = await removeTaskWorktreeAsync({
      parentPath: repo,
      worktreePath: created.worktreePath,
      worktreeBranch: created.worktreeBranch,
      deleteBranch: true,
    });
    expect(removed.ok).toBe(true);
  }, 30_000);
});

describe("IPC output coalescing (TerminalManager & SubagentManager)", () => {
  it("batches rapid PTY chunks in TerminalManager and flushes immediately before exit", async () => {
    vi.useFakeTimers();
    const received: Array<{ sessionId: string; data: string }> = [];
    const exited: Array<{ sessionId: string; exitCode: number | null }> = [];
    let emitData: ((chunk: string) => void) | null = null;
    let emitExit: ((exitCode: number | null, signal?: number | null) => void) | null = null;

    const manager = new TerminalManager({
      onData: (ev) => received.push(ev),
      onExit: (ev) => exited.push({ sessionId: ev.sessionId, exitCode: ev.exitCode }),
      outputBatchWindowMs: 16,
      loadNodePty: () => ({
        spawn: () => ({
          pid: 12345,
          write: () => {},
          resize: () => {},
          kill: () => {},
          onData: (cb: (d: string) => void) => {
            emitData = cb;
            return { dispose: () => {} };
          },
          onExit: (cb: (e: { exitCode: number; signal?: number }) => void) => {
            emitExit = (code, sig) => cb({ exitCode: code ?? 0, signal: sig ?? undefined });
            return { dispose: () => {} };
          },
        }),
      }),
    });

    const created = manager.create({ cwd: os.tmpdir(), cols: 80, rows: 24 });
    expect(created.ok).toBe(true);
    expect(emitData).not.toBeNull();

    // Emit 5 rapid chunks inside one 16ms frame -> coalesced into 1 IPC event
    emitData!("a");
    emitData!("b");
    emitData!("c");
    emitData!("d");
    emitData!("e");
    expect(received).toHaveLength(0);

    vi.advanceTimersByTime(16);
    expect(received).toHaveLength(1);
    expect(received[0].data).toBe("abcde");

    // Emit trailing chunk and immediately exit -> data flushed BEFORE exit
    emitData!("tail");
    emitExit!(0, null);
    expect(received).toHaveLength(2);
    expect(received[1].data).toBe("tail");
    expect(exited).toHaveLength(1);
    expect(exited[0].exitCode).toBe(0);
  });

  it("coalesces rapid SubagentManager output_delta events and preserves ordering before activity/completion", async () => {
    const events: SubagentRealtimeEvent[] = [];

    const manager = new SubagentManager({
      executeSubagent: (_req, cb) => {
        cb.onTextDelta?.("hel");
        cb.onTextDelta?.("lo ");
        cb.onTextDelta?.("world");
        // Activity should flush buffered output_delta BEFORE emitting activity
        cb.onActivity?.({ kind: "command", title: "run_tests" });
        cb.onTextDelta?.("done!");
        queueMicrotask(() => {
          cb.onComplete({ ok: true, finalText: "hello worlddone!" });
        });
        return {
          cancel: () => {},
        };
      },
      snapshotWorkspace: async () => ({ entries: new Map() }),
      diffWorkspace: async () => [],
      getAvailableModels: () => [],
      getTaskUsage: () => ({ totalCostUsd: 0, totalTokens: 0 }),
      onTaskSubagentsChanged: () => {},
      onSubagentEvent: (ev) => events.push(ev),
    });

    const auth = manager.issueWorkerToken({
      taskId: "task-sub-1",
      generation: 1,
      cwd: "/tmp/fake-worktree",
      projectName: "conductor",
      provider: "codex",
      model: "gpt-5",
      effort: null,
    });

    const spawnRes = manager.spawnSubagents(auth, [
      {
        role: "Tester",
        title: "Test coalescing",
        prompt: "Test",
        read_only: true,
      },
    ]);
    expect(spawnRes.ok).toBe(true);

    const waited = await manager.waitSubagents(auth.taskId);
    expect(waited.ok).toBe(true);

    const kinds = events.map((e) => e.kind);
    const firstDeltaIdx = kinds.indexOf("output_delta");
    const activityIdx = kinds.indexOf("activity");
    const completedIdx = kinds.indexOf("completed");

    expect(firstDeltaIdx).toBeGreaterThan(-1);
    expect(activityIdx).toBeGreaterThan(firstDeltaIdx);
    expect(completedIdx).toBeGreaterThan(activityIdx);
    // First 3 deltas ("hel", "lo ", "world") were coalesced into a single event
    expect(events[firstDeltaIdx].outputDelta).toBe("hello world");
  });
});

describe("Async Tailscale detection & async local file readers", () => {
  it("detectTailscaleNetworkAsync resolves Tailscale info via async CLI callback", async () => {
    const info = await detectTailscaleNetworkAsync({
      interfaces: {
        utun0: [
          {
            address: "100.64.1.23",
            netmask: "255.192.0.0",
            family: "IPv4",
            mac: "00:00:00:00:00:00",
            internal: false,
            cidr: "100.64.1.23/10",
          },
        ],
      },
      runTailscaleAsync: async (args) => {
        if (args[0] === "status") {
          return JSON.stringify({
            Self: {
              DNSName: "my-pc.tailnet.ts.net.",
              TailscaleIPs: ["100.64.1.23"],
            },
          });
        }
        return null;
      },
    });
    expect(info.tailscaleIp).toBe("100.64.1.23");
    expect(info.magicDnsName).toBe("my-pc.tailnet.ts.net");
  });

  it("reads directories, text files, markdown files, and images via async fs.promises helpers", async () => {
    const dir = makeTempDir("conductor-async-io-");
    const tsFile = path.join(dir, "index.ts");
    const mdFile = path.join(dir, "README.md");
    const pngFile = path.join(dir, "pixel.png");

    fs.writeFileSync(tsFile, "export const ok = true;\n", "utf8");
    fs.writeFileSync(mdFile, "# Hello\n", "utf8");
    // Minimal 1x1 PNG bytes
    fs.writeFileSync(
      pngFile,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    );

    const listed = await listProjectDirectoryAsync(dir, { rootPath: dir });
    expect(listed.ok).toBe(true);
    expect(listed.entries?.map((e) => e.name).sort()).toEqual(["README.md", "index.ts", "pixel.png"]);

    const textRes = await readLocalTextFileAsync(tsFile, { rootPath: dir });
    expect(textRes.ok).toBe(true);
    expect(textRes.document?.content).toContain("export const ok = true;");

    const mdWriteRes = await writeLocalMarkdownFileAsync(mdFile, "# Updated Async\n");
    expect(mdWriteRes.ok).toBe(true);
    const mdReadRes = await readLocalMarkdownFileAsync(mdFile);
    expect(mdReadRes.ok).toBe(true);
    expect(mdReadRes.document?.content).toBe("# Updated Async\n");

    const imgRes = await readLocalImageFileAsync(pngFile);
    expect(imgRes.ok).toBe(true);
    expect(imgRes.dataUrl?.startsWith("data:image/png;base64,")).toBe(true);
  });
});

describe("Renderer freeze prevention helpers", () => {
  it("useThrottledStreamingText returns exact text synchronously when not streaming", () => {
    const Probe: React.FC<{ text: string; isStreaming: boolean }> = ({ text, isStreaming }) => {
      const rendered = useThrottledStreamingText(text, isStreaming, 120);
      return React.createElement("span", null, rendered);
    };

    const html = renderToStaticMarkup(
      React.createElement(Probe, { text: "Final answer!", isStreaming: false }),
    );
    expect(html).toBe("<span>Final answer!</span>");

    const streamingHtml = renderToStaticMarkup(
      React.createElement(Probe, { text: "First chunk", isStreaming: true }),
    );
    expect(streamingHtml).toBe("<span>First chunk</span>");
  });

  it("areMentionTaskMetadataEqual ignores updatedAt/activities ticks but detects worktreePath changes", () => {
    const baseTask: AgentTask = {
      id: "t1",
      taskNumber: 1,
      title: "Fix freeze",
      summary: "Investigate",
      projectId: "p1",
      projectName: "conductor",
      projectPath: "/repo",
      worktreePath: "/wt/t1",
      status: "running",
      currentStep: "Step 1",
      workerThreadId: null,
      activeTurnId: null,
      previewURL: null,
      latestOutput: "line 1",
      activities: [],
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:01.000Z",
    };

    const tickedTask: AgentTask = {
      ...baseTask,
      currentStep: "Step 2",
      latestOutput: "line 1\nline 2",
      updatedAt: "2026-12-01T00:00:02.000Z",
    };
    expect(areMentionTaskMetadataEqual([baseTask], [tickedTask])).toBe(true);

    const cleanedWorktreeTask: AgentTask = {
      ...baseTask,
      worktreePath: null,
    };
    expect(areMentionTaskMetadataEqual([baseTask], [cleanedWorktreeTask])).toBe(false);
  });

  it("TaskInspectorModal does not subscribe refreshGitInfo effect to task.updatedAt", () => {
    const src = fs.readFileSync(
      path.join(process.cwd(), "src/renderer/components/TaskInspectorModal.tsx"),
      "utf8",
    );
    // Ensure the git-info auto-refresh effect no longer triggers on every task.updatedAt tick
    const effectMatch = src.match(/useEffect\(\(\)\s*=>\s*\{[\s\S]*?refreshGitInfo\(\);[\s\S]*?\},\s*\[([\s\S]*?)\]\);/);
    expect(effectMatch).not.toBeNull();
    expect(effectMatch![1]).not.toContain("task.updatedAt");
  });
});
