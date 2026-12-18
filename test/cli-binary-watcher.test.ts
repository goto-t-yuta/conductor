import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgyAcpClient } from "../src/main/agy-acp-client.js";
import type { BrowserManager } from "../src/main/browser-manager.js";
import type { CliTurnCallbacks, RunningCliTurn } from "../src/main/cli-agent-runner.js";
import {
  CliBinaryLifecycleCoordinator,
  CliBinaryTracker,
  captureBinaryFingerprint,
  compareBinaryFingerprints,
  resolveFreshVerifiedExecutable,
} from "../src/main/cli-binary-watcher.js";
import { CodexAppServerClient } from "../src/main/codex-client.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import type { MCPToolResult } from "../src/main/local-mcp-server.js";
import { StateStore } from "../src/main/state-store.js";
import type { AppSnapshot, Project } from "../src/shared/types.js";

const tempDirs: string[] = [];
const activeControllers: ConductorController[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createExecutableFile(filePath: string, content: string): string {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, { encoding: "utf8", mode: 0o755 });
  return filePath;
}

/**
 * Simulates an atomic self-updater like `agy`: renames old binary to `.old`,
 * writes new binary at a distinct inode, renames it into place, and unlinks `.old`.
 */
function atomicReplaceBinary(binPath: string, nextContent: string): void {
  const oldPath = `${binPath}.${Date.now()}.old`;
  const tmpNewPath = `${binPath}.${Date.now()}.new`;
  fs.writeFileSync(tmpNewPath, nextContent, { encoding: "utf8", mode: 0o755 });
  fs.renameSync(binPath, oldPath);
  fs.renameSync(tmpNewPath, binPath);
  fs.unlinkSync(oldPath);
}

function createFakeBrowserManager(): BrowserManager {
  return {
    getTabs: () => [],
    getActiveTabId: () => null,
    getActiveTab: () => null,
    isPickingElement: () => false,
    restore: () => {},
  } as unknown as BrowserManager;
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("Timed out waiting for condition");
}

interface FakeRpcMessage {
  jsonrpc?: string;
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: unknown;
}

class FakeJsonRpcChildProcess extends EventEmitter {
  public readonly stdin = new PassThrough();
  public readonly stdout = new PassThrough();
  public readonly stderr = new PassThrough();
  public killed = false;
  public readonly received: FakeRpcMessage[] = [];
  private stdinBuf = "";
  private readonly onMessage: (msg: FakeRpcMessage, proc: FakeJsonRpcChildProcess) => void;

  constructor(onMessage: (msg: FakeRpcMessage, proc: FakeJsonRpcChildProcess) => void) {
    super();
    this.onMessage = onMessage;
    this.stdin.setEncoding("utf8");
    this.stdin.on("data", (chunk: string) => {
      this.stdinBuf += chunk;
      let idx = this.stdinBuf.indexOf("\n");
      while (idx !== -1) {
        const line = this.stdinBuf.slice(0, idx).trim();
        this.stdinBuf = this.stdinBuf.slice(idx + 1);
        if (line) {
          const parsed = JSON.parse(line) as FakeRpcMessage;
          this.received.push(parsed);
          this.onMessage(parsed, this);
        }
        idx = this.stdinBuf.indexOf("\n");
      }
    });
  }

  public sendToClient(payload: Record<string, unknown>): void {
    this.stdout.write(`${JSON.stringify(payload)}\n`);
  }

  public kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    if (this.killed) return true;
    this.killed = true;
    queueMicrotask(() => {
      this.emit("exit", null, signal);
    });
    return true;
  }
}

afterEach(async () => {
  vi.useRealTimers();
  for (const ctrl of activeControllers.splice(0)) {
    await ctrl.dispose();
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe("CliBinaryTracker & binary fingerprinting (shared across agy / codex / claude)", () => {
  it("detects atomic inode replacement, symlink retargeting + unlink, in-place mtime/size updates, and unlink", () => {
    const dir = makeTempDir("conductor-bin-watch-");

    // 1. Atomic replace (agy self-updater pattern)
    const agyBin = createExecutableFile(path.join(dir, "agy"), "#!/bin/sh\necho v1\n");
    const agyTracker = new CliBinaryTracker({
      label: "agy:test",
      provider: "agy",
      resolveExecutable: () => agyBin,
      enableFsWatch: false,
    });
    const fp1 = agyTracker.recordSpawnedBinary(agyBin);
    expect(fp1).not.toBeNull();
    expect(fp1!.realPath).toBe(fs.realpathSync(agyBin));
    expect(agyTracker.checkForChange().changed).toBe(false);

    atomicReplaceBinary(agyBin, "#!/bin/sh\necho v2-updated-binary\n");
    const agyCheck = agyTracker.checkForChange();
    expect(agyCheck.changed).toBe(true);
    expect(agyCheck.reason).toBe("inode_changed");
    expect(agyCheck.previousUnlinked).toBe(true);
    expect(agyCheck.current?.ino).not.toBe(fp1!.ino);
    agyTracker.dispose();

    // 2. Symlink retargeting + old version unlink (Homebrew codex / native claude updater pattern)
    const v1Target = createExecutableFile(path.join(dir, "versions", "1.0.0", "codex"), "v1");
    const v2Target = createExecutableFile(path.join(dir, "versions", "1.1.0", "codex"), "v2-binary");
    const symlinkPath = path.join(dir, "codex");
    fs.symlinkSync(v1Target, symlinkPath);

    const codexTracker = new CliBinaryTracker({
      label: "codex:test",
      provider: "codex",
      resolveExecutable: () => symlinkPath,
      enableFsWatch: false,
    });
    const codexFp1 = codexTracker.recordSpawnedBinary(symlinkPath);
    expect(codexFp1?.realPath).toBe(fs.realpathSync(v1Target));
    expect(codexTracker.checkForChange().changed).toBe(false);

    fs.unlinkSync(symlinkPath);
    fs.symlinkSync(v2Target, symlinkPath);
    fs.unlinkSync(v1Target);

    const codexCheck = codexTracker.checkForChange();
    expect(codexCheck.changed).toBe(true);
    expect(codexCheck.reason).toBe("path_changed");
    expect(codexCheck.previousUnlinked).toBe(true);
    expect(codexCheck.current?.realPath).toBe(fs.realpathSync(v2Target));
    codexTracker.dispose();

    // 3. In-place overwrite (same inode, changed mtimeMs / size)
    const claudeBin = createExecutableFile(path.join(dir, "claude"), "v1");
    const claudeTracker = new CliBinaryTracker({
      label: "claude:test",
      provider: "claude",
      resolveExecutable: () => claudeBin,
      enableFsWatch: false,
    });
    const claudeFp1 = claudeTracker.recordSpawnedBinary(claudeBin);
    expect(claudeFp1).not.toBeNull();
    fs.writeFileSync(claudeBin, "v2-much-longer-binary-content", "utf8");
    const bumpedTime = new Date(Date.now() + 5_000);
    fs.utimesSync(claudeBin, bumpedTime, bumpedTime);
    const overwriteCheck = claudeTracker.checkForChange();
    expect(overwriteCheck.changed).toBe(true);
    expect(["mtime_changed", "inode_changed"]).toContain(overwriteCheck.reason);

    // 4. Unlink without replacement
    fs.unlinkSync(claudeBin);
    const unlinkCheck = claudeTracker.checkForChange();
    expect(unlinkCheck.changed).toBe(true);
    expect(unlinkCheck.reason).toBe("unlinked");
    expect(unlinkCheck.current).toBeNull();
    expect(unlinkCheck.previousUnlinked).toBe(true);
    claudeTracker.dispose();
  });

  it("ignores untracked virtual mock paths and refreshes stale cached paths via resolveFreshVerifiedExecutable", () => {
    const mockTracker = new CliBinaryTracker({
      label: "mock:test",
      provider: "agy",
      resolveExecutable: () => "/nonexistent/virtual/agy",
      enableFsWatch: false,
    });
    expect(mockTracker.recordSpawnedBinary("/nonexistent/virtual/agy")).toBeNull();
    expect(mockTracker.checkForChange()).toMatchObject({
      changed: false,
      reason: "untracked",
    });
    mockTracker.dispose();

    const dir = makeTempDir("conductor-fresh-resolve-");
    const stalePath = path.join(dir, "v1", "claude");
    const freshPath = createExecutableFile(path.join(dir, "v2", "claude"), "v2");

    const resolved = resolveFreshVerifiedExecutable({
      resolveCached: () => stalePath,
      resolveFresh: () => freshPath,
    });
    expect(resolved.refreshed).toBe(true);
    expect(resolved.executablePath).toBe(freshPath);
    expect(resolved.fingerprint?.realPath).toBe(fs.realpathSync(freshPath));

    // When cached resolver returns null (not installed), does not call resolveFresh redundantly
    const freshSpy = vi.fn(() => freshPath);
    const missing = resolveFreshVerifiedExecutable({
      resolveCached: () => null,
      resolveFresh: freshSpy,
    });
    expect(missing.executablePath).toBeNull();
    expect(freshSpy).not.toHaveBeenCalled();

    // Direct compare helper covers dev/ino/mtime/size equality
    const fp = captureBinaryFingerprint(freshPath)!;
    expect(compareBinaryFingerprints(fp, { ...fp }).changed).toBe(false);
    expect(compareBinaryFingerprints(fp, { ...fp, dev: fp.dev + 1 }).reason).toBe("inode_changed");
    expect(compareBinaryFingerprints(fp, { ...fp, mtimeMs: fp.mtimeMs + 1000 }).reason).toBe(
      "mtime_changed",
    );
  });

  it("defers restart while target is busy and triggers immediately via notifyIdle once active work ends", async () => {
    let busy = true;
    let changed = true;
    const restartCalls: string[] = [];

    const coordinator = new CliBinaryLifecycleCoordinator({ checkIntervalMs: 0 });
    coordinator.register({
      id: "codex-worker",
      provider: "codex",
      isConnected: () => true,
      isIdle: () => !busy,
      checkBinaryChanged: () => ({
        changed,
        reason: changed ? "inode_changed" : "unchanged",
        previous: null,
        current: changed
          ? {
              executablePath: "/bin/codex",
              realPath: "/bin/codex",
              dev: 1,
              ino: 2,
              mtimeMs: 200,
              size: 10,
              capturedAtMs: 200,
            }
          : null,
        previousUnlinked: changed,
      }),
      onBinaryReplacedWhenIdle: async (_res, trigger) => {
        restartCalls.push(trigger);
        changed = false;
      },
    });

    // While busy: checkAll records pending restart and does NOT restart
    const restartedWhileBusy = await coordinator.checkAll("periodic");
    expect(restartedWhileBusy).toEqual([]);
    expect(restartCalls).toEqual([]);
    expect(coordinator.hasPendingRestart("codex-worker")).toBe(true);

    // Once idle: notifyIdle immediately triggers the deferred restart
    busy = false;
    const didRestart = await coordinator.notifyIdle("codex-worker");
    expect(didRestart).toBe(true);
    expect(restartCalls).toEqual(["on_idle"]);
    expect(coordinator.hasPendingRestart("codex-worker")).toBe(false);

    coordinator.dispose();
  });

  it("emits debounced fs.watch change notifications when a watched binary is atomically replaced", async () => {
    const dir = makeTempDir("conductor-fswatch-");
    const binPath = createExecutableFile(path.join(dir, "agy"), "#!/bin/sh\necho v1\n");
    const events: string[] = [];

    const tracker = new CliBinaryTracker({
      label: "agy:fswatch",
      provider: "agy",
      resolveExecutable: () => binPath,
      enableFsWatch: true,
      watchDebounceMs: 40,
    });
    try {
      tracker.onBinaryChanged((res) => events.push(res.reason));
      expect(tracker.recordSpawnedBinary(binPath)).not.toBeNull();
      atomicReplaceBinary(binPath, "#!/bin/sh\necho v2-watched\n");
      await waitFor(() => events.length > 0, 2000);
      expect(events).toEqual(["inode_changed"]);
    } finally {
      tracker.dispose();
    }
  });
});

describe("ConductorController graceful binary-replacement restart across AGY, Codex, and Claude", () => {
  it("gracefully restarts resident AGY Orchestrator on binary update without interrupting active turns and preserves session resume", async () => {
    const tmpDir = makeTempDir("conductor-agy-bin-orch-");
    const binDir = makeTempDir("conductor-agy-bin-");
    const agyBin = createExecutableFile(path.join(binDir, "agy"), "#!/bin/sh\necho agy-v1\n");

    let spawnCount = 0;
    const spawnedProcs: FakeJsonRpcChildProcess[] = [];
    const resumedSessionIds: string[] = [];
    let releaseHeldTurn: (() => void) | null = null;
    let turnCounter = 0;

    const agyClient = new AgyAcpClient("orchestrator-test", {
      resolveExecutable: () => agyBin,
      enableBinaryFsWatch: false,
      spawnProcess: () => {
        spawnCount += 1;
        const currentSpawn = spawnCount;
        const proc = new FakeJsonRpcChildProcess((msg, p) => {
          if (msg.method === "initialize") {
            p.sendToClient({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocolVersion: 1,
                agentCapabilities: { sessionCapabilities: { resume: {} } },
              },
            });
            return;
          }
          if (msg.method === "session/new") {
            p.sendToClient({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                sessionId: "agy-sess-main",
                models: {
                  currentModelId: "gemini-4-neon-low",
                  availableModels: [{ modelId: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" }],
                },
              },
            });
            return;
          }
          if (msg.method === "session/resume") {
            const sid = String(msg.params?.sessionId ?? "");
            resumedSessionIds.push(sid);
            p.sendToClient({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                sessionId: sid,
                models: {
                  currentModelId: "gemini-4-neon-low",
                  availableModels: [{ modelId: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" }],
                },
              },
            });
            return;
          }
          if (msg.method === "session/set_model" || msg.method === "session/close") {
            p.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
            return;
          }
          if (msg.method === "session/prompt") {
            turnCounter += 1;
            const thisTurn = turnCounter;
            const sid = String(msg.params?.sessionId ?? "");
            const finishPrompt = () => {
              p.sendToClient({
                jsonrpc: "2.0",
                method: "session/update",
                params: {
                  sessionId: sid,
                  update: {
                    sessionUpdate: "agent_message_chunk",
                    content: { type: "text", text: `reply-spawn-${currentSpawn}-turn-${thisTurn}` },
                  },
                },
              });
              p.sendToClient({
                jsonrpc: "2.0",
                id: msg.id,
                result: { stopReason: "end_turn" },
              });
            };
            if (thisTurn === 1) {
              releaseHeldTurn = finishPrompt;
            } else {
              queueMicrotask(finishPrompt);
            }
          }
        });
        spawnedProcs.push(proc);
        return proc as unknown as ChildProcessWithoutNullStreams;
      },
    });

    const store = new StateStore(tmpDir);
    const initial = store.load();
    store.save({ ...initial, chatProvider: "agy", chatModel: "gemini-4-neon-low" });

    const snapshots: AppSnapshot[] = [];
    const controller = new ConductorController({
      store,
      browser: createFakeBrowserManager(),
      onSnapshot: (s) => snapshots.push(s),
      agyOrchestratorClient: agyClient,
      cliBinaryCheckIntervalMs: 0,
      enableCliBinaryFsWatch: false,
    });
    activeControllers.push(controller);

    const internals = controller as unknown as {
      isConnected: boolean;
      providers: AppSnapshot["providers"];
    };
    internals.isConnected = true;
    internals.providers.agy = {
      id: "agy",
      label: "AGY",
      available: true,
      detail: "利用可能",
      models: [
        {
          id: "gemini-4-neon-low",
          model: "gemini-4-neon-low",
          displayName: "Gemini 4 Neon (Low)",
          description: "",
          supportedEfforts: [],
          defaultEffort: "",
          isDefault: true,
        },
      ],
    };

    // Start Turn 1 on binary v1 (held mid-flight)
    const turn1Promise = controller.sendMessage({ text: "Hello turn 1", attachments: [] });
    await waitFor(() => releaseHeldTurn !== null);
    expect(spawnCount).toBe(1);
    const fpBefore = agyClient.getBinaryFingerprint();
    expect(fpBefore).not.toBeNull();

    // Replace binary atomically WHILE Turn 1 is actively running
    atomicReplaceBinary(agyBin, "#!/bin/sh\necho agy-v2-updated\n");

    // Periodic/focus check while busy must NOT kill or interrupt Turn 1
    const restartedWhileBusy = await controller.checkCliBinariesForUpdates("focus");
    expect(restartedWhileBusy).toEqual([]);
    expect(spawnCount).toBe(1);
    expect(spawnedProcs[0].killed).toBe(false);

    // Finish Turn 1 -> idle transition triggers graceful restart onto v2 and prewarms with session/resume!
    releaseHeldTurn!();
    await turn1Promise;

    await waitFor(() => spawnCount === 2 && agyClient.isConnected());
    expect(spawnedProcs[0].killed).toBe(true);
    expect(agyClient.getBinaryFingerprint()?.ino).not.toBe(fpBefore!.ino);
    expect(controller.getSnapshot().lastErrorBanner).toBeNull();

    // Send Turn 2 -> runs on new binary v2 and preserved session `agy-sess-main`
    await controller.sendMessage({ text: "Follow-up turn 2", attachments: [] });
    await waitFor(() =>
      controller.getSnapshot().messages.some((m) => m.text.includes("reply-spawn-2-turn-2")),
    );
    expect(resumedSessionIds).toContain("agy-sess-main");
    expect(controller.getSnapshot().lastErrorBanner).toBeNull();
  });

  it("gracefully restarts resident AGY Worker on binary replacement between tasks and resumes worker session", async () => {
    const tmpDir = makeTempDir("conductor-agy-bin-worker-");
    const binDir = makeTempDir("conductor-agy-wbin-");
    const projDir = makeTempDir("conductor-agy-wproj-");
    const agyBin = createExecutableFile(path.join(binDir, "agy"), "#!/bin/sh\necho agy-worker-v1\n");

    let spawnCount = 0;
    const resumedIds: string[] = [];

    const agyWorkerClient = new AgyAcpClient("worker-test", {
      resolveExecutable: () => agyBin,
      enableBinaryFsWatch: false,
      spawnProcess: () => {
        spawnCount += 1;
        const currentSpawn = spawnCount;
        const proc = new FakeJsonRpcChildProcess((msg, p) => {
          if (msg.method === "initialize") {
            p.sendToClient({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                protocolVersion: 1,
                agentCapabilities: { sessionCapabilities: { resume: {} } },
              },
            });
            return;
          }
          if (msg.method === "session/new") {
            p.sendToClient({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                sessionId: "agy-worker-sess-1",
                models: {
                  currentModelId: "gemini-4-neon-high",
                  availableModels: [
                    { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
                  ],
                },
              },
            });
            return;
          }
          if (msg.method === "session/resume") {
            const sid = String(msg.params?.sessionId ?? "");
            resumedIds.push(sid);
            p.sendToClient({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                sessionId: sid,
                models: {
                  currentModelId: "gemini-4-neon-high",
                  availableModels: [
                    { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
                  ],
                },
              },
            });
            return;
          }
          if (msg.method === "session/set_model" || msg.method === "session/close") {
            p.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
            return;
          }
          if (msg.method === "session/prompt") {
            const sid = String(msg.params?.sessionId ?? "");
            queueMicrotask(() => {
              p.sendToClient({
                jsonrpc: "2.0",
                method: "session/update",
                params: {
                  sessionId: sid,
                  update: {
                    sessionUpdate: "agent_message_chunk",
                    content: { type: "text", text: `worker-done-spawn-${currentSpawn}` },
                  },
                },
              });
              p.sendToClient({
                jsonrpc: "2.0",
                id: msg.id,
                result: { stopReason: "end_turn" },
              });
            });
          }
        });
        return proc as unknown as ChildProcessWithoutNullStreams;
      },
    });

    const store = new StateStore(tmpDir);
    const project: Project = {
      id: "proj-agy-w",
      name: "demo-plain",
      path: projDir,
      colorHex: "#3B82F6",
      gitBranch: null,
      addedAt: new Date().toISOString(),
    };
    const initial = store.load();
    store.save({
      ...initial,
      projects: [project],
      workerProvider: "agy",
      workerModel: "gemini-4-neon-high",
    });

    const controller = new ConductorController({
      store,
      browser: createFakeBrowserManager(),
      onSnapshot: () => {},
      agyWorkerClient,
      cliBinaryCheckIntervalMs: 0,
      enableCliBinaryFsWatch: false,
    });
    activeControllers.push(controller);

    const internals = controller as unknown as {
      isConnected: boolean;
      providers: AppSnapshot["providers"];
      mcpServer: { getWorkerUrl: (opts?: Record<string, unknown>) => string; stop: () => Promise<void> };
      handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<MCPToolResult>;
    };
    internals.isConnected = true;
    internals.mcpServer = {
      getWorkerUrl: () => "http://127.0.0.1:41999/worker-mcp",
      stop: async () => {},
    };
    internals.providers.agy = {
      id: "agy",
      label: "AGY",
      available: true,
      detail: "利用可能",
      models: [
        {
          id: "gemini-4-neon-high",
          model: "gemini-4-neon-high",
          displayName: "Gemini 4 Neon (High)",
          description: "",
          supportedEfforts: [],
          defaultEffort: "",
          isDefault: true,
        },
      ],
    };

    // Task turn 1 on binary v1
    const startRes = await internals.handleMCPToolCall("start_worker", {
      project_name: "demo-plain",
      title: "Worker binary test",
      prompt: "Run step 1",
      provider: "agy",
    });
    expect(startRes.isError).toBeFalsy();
    const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

    await waitFor(
      () => controller.getSnapshot().tasks.find((t) => t.id === taskId)?.status === "needs_review",
    );
    expect(spawnCount).toBe(1);
    expect(agyWorkerClient.isConnected()).toBe(true);

    // Replace AGY binary while worker client stays warm in idle window
    atomicReplaceBinary(agyBin, "#!/bin/sh\necho agy-worker-v2-updated\n");

    // Follow-up turn -> detects binary update before turn, restarts agyWorkerClient onto v2, resumes session!
    const followRes = await controller.sendToTaskWorker(taskId, "Run step 2");
    expect(followRes.ok).toBe(true);

    await waitFor(
      () =>
        controller
          .getSnapshot()
          .tasks.find((t) => t.id === taskId)
          ?.latestOutput.includes("worker-done-spawn-2") ?? false,
    );
    expect(spawnCount).toBe(2);
    expect(resumedIds).toContain("agy-worker-sess-1");
  });

  it("gracefully restarts Codex Orchestrator, Worker, and Subagent clients on symlink upgrade without interrupting running turns and resumes threads", async () => {
    const tmpDir = makeTempDir("conductor-codex-bin-");
    const binDir = makeTempDir("conductor-codex-bins-");
    const projDir = makeTempDir("conductor-codex-proj-");

    const v1Bin = createExecutableFile(path.join(binDir, "v1", "codex"), "#!/bin/sh\necho v1\n");
    const v2Bin = createExecutableFile(path.join(binDir, "v2", "codex"), "#!/bin/sh\necho v2-new\n");
    const codexLink = path.join(binDir, "codex");
    fs.symlinkSync(v1Bin, codexLink);

    const makeCodexSpawner = (prefix: string) => {
      let spawns = 0;
      let threadSeq = 0;
      let turnSeq = 0;
      const resumedThreads: string[] = [];
      const startedTurns: Array<{ spawn: number; threadId: string; text: string }> = [];
      const procs: FakeJsonRpcChildProcess[] = [];
      let heldTurnFinish: (() => void) | null = null;
      let holdFirstTurn = false;

      const client = new CodexAppServerClient(prefix, {
        resolveExecutable: () => codexLink,
        enableBinaryFsWatch: false,
        spawnProcess: () => {
          spawns += 1;
          const currentSpawn = spawns;
          const proc = new FakeJsonRpcChildProcess((msg, p) => {
            if (msg.method === "initialize") {
              p.sendToClient({ id: msg.id, result: { ok: true } });
              return;
            }
            if (msg.method === "thread/start") {
              threadSeq += 1;
              p.sendToClient({ id: msg.id, result: { thread: { id: `${prefix}-thr-${threadSeq}` } } });
              return;
            }
            if (msg.method === "thread/resume") {
              const tid = String(msg.params?.threadId ?? "");
              resumedThreads.push(tid);
              p.sendToClient({ id: msg.id, result: { thread: { id: tid } } });
              return;
            }
            if (msg.method === "turn/start") {
              turnSeq += 1;
              const tid = String(msg.params?.threadId ?? "");
              const turnId = `${prefix}-turn-${turnSeq}`;
              const input = (msg.params?.input as Array<{ text?: string }>) ?? [];
              const text = input[0]?.text ?? "";
              startedTurns.push({ spawn: currentSpawn, threadId: tid, text });
              p.sendToClient({ id: msg.id, result: { turn: { id: turnId } } });

              const emitComplete = () => {
                p.sendToClient({
                  method: "item/agentMessage/delta",
                  params: {
                    threadId: tid,
                    turnId,
                    itemId: `item-${turnSeq}`,
                    delta: `${prefix}-reply-spawn-${currentSpawn}`,
                  },
                });
                p.sendToClient({
                  method: "turn/completed",
                  params: { threadId: tid, turnId, turn: { id: turnId, status: "completed" } },
                });
              };

              if (holdFirstTurn && turnSeq === 1) {
                heldTurnFinish = emitComplete;
              } else {
                setTimeout(emitComplete, 5);
              }
            }
          });
          procs.push(proc);
          return proc as unknown as ChildProcessWithoutNullStreams;
        },
      });

      return {
        client,
        getSpawnCount: () => spawns,
        resumedThreads,
        startedTurns,
        procs,
        setHoldFirstTurn: (val: boolean) => {
          holdFirstTurn = val;
        },
        finishHeldTurn: () => {
          heldTurnFinish?.();
          heldTurnFinish = null;
        },
        hasHeldTurn: () => heldTurnFinish !== null,
      };
    };

    const orch = makeCodexSpawner("orch");
    const worker = makeCodexSpawner("worker");
    worker.setHoldFirstTurn(true);
    const subagent = makeCodexSpawner("sub");

    const store = new StateStore(tmpDir);
    const project: Project = {
      id: "proj-codex",
      name: "codex-plain",
      path: projDir,
      colorHex: "#10B981",
      gitBranch: null,
      addedAt: new Date().toISOString(),
    };
    const initial = store.load();
    store.save({
      ...initial,
      projects: [project],
      chatProvider: "codex",
      workerProvider: "codex",
    });

    const controller = new ConductorController({
      store,
      browser: createFakeBrowserManager(),
      onSnapshot: () => {},
      orchestratorClient: orch.client,
      workerClient: worker.client,
      subagentCodexClient: subagent.client,
      cliBinaryCheckIntervalMs: 0,
      enableCliBinaryFsWatch: false,
    });
    activeControllers.push(controller);

    await orch.client.connect();
    await worker.client.connect();

    const internals = controller as unknown as {
      isConnected: boolean;
      providers: AppSnapshot["providers"];
      codexOrchestratorMcpConfig: { serverName: string; url: string; bearerTokenEnvVar: string; bearerToken: string };
      codexWorkerMcpConfig: { serverName: string; url: string; bearerTokenEnvVar: string; bearerToken: string };
      handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<MCPToolResult>;
      executeSubagentInternal: (
        req: {
          subagentId: string;
          parentTaskId: string;
          role: string;
          title: string;
          prompt: string;
          systemInstructions: string;
          cwd: string;
          projectName: string;
          provider: "codex";
          model: string | null;
          effort: string | null;
          readOnly: boolean;
          ownedPaths: string[];
        },
        cb: { onComplete: (outcome: { ok: boolean; finalText: string }) => void },
      ) => Promise<{ cancel: () => void }>;
    };
    internals.isConnected = true;
    internals.codexOrchestratorMcpConfig = {
      serverName: "conductor",
      url: "http://127.0.0.1:41998/mcp",
      bearerTokenEnvVar: "CONDUCTOR_MCP_TOKEN",
      bearerToken: "tok",
    };
    internals.codexWorkerMcpConfig = {
      serverName: "conductor_worker",
      url: "http://127.0.0.1:41998/worker-mcp",
      bearerTokenEnvVar: "CONDUCTOR_WORKER_MCP_TOKEN",
      bearerToken: "tok",
    };
    internals.providers.codex = {
      id: "codex",
      label: "Codex",
      available: true,
      detail: "接続済み",
      models: [],
    };

    // 1. Run Codex Orchestrator Turn 1 on v1
    await controller.sendMessage({ text: "Codex orch turn 1", attachments: [] });
    await waitFor(() =>
      controller.getSnapshot().messages.some((m) => m.text.includes("orch-reply-spawn-1")),
    );
    expect(orch.getSpawnCount()).toBe(1);

    // 2. Start Codex Worker Turn 1 on v1 (held active!)
    const startRes = await internals.handleMCPToolCall("start_worker", {
      project_name: "codex-plain",
      title: "Codex worker task",
      prompt: "Work step 1",
      provider: "codex",
    });
    expect(startRes.isError).toBeFalsy();
    const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
    await waitFor(() => worker.hasHeldTurn());
    expect(worker.getSpawnCount()).toBe(1);

    // 3. Run Codex Subagent #1 on v1
    let sub1Done = false;
    await internals.executeSubagentInternal(
      {
        subagentId: "s1",
        parentTaskId: taskId,
        role: "researcher",
        title: "Sub 1",
        prompt: "Inspect",
        systemInstructions: "Read only",
        cwd: projDir,
        projectName: "codex-plain",
        provider: "codex",
        model: null,
        effort: null,
        readOnly: true,
        ownedPaths: [],
      },
      {
        onComplete: () => {
          sub1Done = true;
        },
      },
    );
    await waitFor(() => sub1Done);
    expect(subagent.getSpawnCount()).toBe(1);

    // 4. Upgrade codex symlink v1 -> v2 and unlink v1 WHILE Codex Worker is STILL RUNNING!
    fs.unlinkSync(codexLink);
    fs.symlinkSync(v2Bin, codexLink);
    fs.unlinkSync(v1Bin);

    // Focus/periodic check:
    // - codex-orchestrator is idle -> restarts immediately onto v2!
    // - codex-subagent is idle -> stops immediately so next subagent uses v2!
    // - codex-worker is BUSY -> MUST NOT restart yet!
    const restarted = await controller.checkCliBinariesForUpdates("focus");
    expect(restarted).toContain("codex-orchestrator");
    expect(restarted).toContain("codex-subagent");
    expect(restarted).not.toContain("codex-worker");
    expect(orch.getSpawnCount()).toBe(2);
    expect(worker.getSpawnCount()).toBe(1);
    expect(worker.procs[0].killed).toBe(false);
    expect(subagent.client.isConnected()).toBe(false);
    expect(controller.getSnapshot().lastErrorBanner).toBeNull();

    // 5. Codex Orchestrator Turn 2 runs on v2 AND resumes `orch-thr-1`!
    await controller.sendMessage({ text: "Codex orch turn 2", attachments: [] });
    await waitFor(() =>
      controller.getSnapshot().messages.some((m) => m.text.includes("orch-reply-spawn-2")),
    );
    expect(orch.resumedThreads).toContain("orch-thr-1");

    // 6. Codex Subagent #2 lazily connects on v2!
    let sub2Text = "";
    await internals.executeSubagentInternal(
      {
        subagentId: "s2",
        parentTaskId: taskId,
        role: "researcher",
        title: "Sub 2",
        prompt: "Inspect again",
        systemInstructions: "Read only",
        cwd: projDir,
        projectName: "codex-plain",
        provider: "codex",
        model: null,
        effort: null,
        readOnly: true,
        ownedPaths: [],
      },
      {
        onComplete: (outcome) => {
          sub2Text = outcome.finalText;
        },
      },
    );
    await waitFor(() => sub2Text === "sub-reply-spawn-2");
    expect(subagent.getSpawnCount()).toBe(2);

    // 7. Complete Codex Worker Turn 1 -> idle drain IMMEDIATELY restarts workerClient onto v2!
    worker.finishHeldTurn();
    await waitFor(() => worker.getSpawnCount() === 2 && worker.client.isConnected());
    expect(worker.procs[0].killed).toBe(true);
    expect(controller.getSnapshot().lastErrorBanner).toBeNull();

    // 8. Follow-up via sendToTaskWorker -> seamlessly calls thread/resume on v2 before turn/start!
    const followUp = await controller.sendToTaskWorker(taskId, "Work step 2");
    expect(followUp.ok).toBe(true);
    await waitFor(
      () =>
        controller
          .getSnapshot()
          .tasks.find((t) => t.id === taskId)
          ?.latestOutput.includes("worker-reply-spawn-2") ?? false,
    );
    expect(worker.resumedThreads).toContain("worker-thr-1");
    expect(controller.getSnapshot().lastErrorBanner).toBeNull();
  });

  it("tracks Claude CLI binary replacement, refreshes fingerprint on upgrade, and preserves Claude session continuity", async () => {
    const tmpDir = makeTempDir("conductor-claude-bin-");
    const binDir = makeTempDir("conductor-claude-bins-");
    const v1Bin = createExecutableFile(path.join(binDir, "v1", "claude"), "#!/bin/sh\necho v1\n");
    const v2Bin = createExecutableFile(path.join(binDir, "v2", "claude"), "#!/bin/sh\necho v2-new\n");
    const claudeLink = path.join(binDir, "claude");
    fs.symlinkSync(v1Bin, claudeLink);

    const observedSessionIds: Array<string | null | undefined> = [];
    const fakeClaudeRunner = (
      opts: { sessionId?: string | null },
      callbacks: CliTurnCallbacks,
    ): RunningCliTurn => {
      observedSessionIds.push(opts.sessionId);
      const sid = opts.sessionId ?? "claude-sess-42";
      setTimeout(() => {
        callbacks.onSessionId?.(sid);
        callbacks.onTextDelta?.(`claude-turn-${observedSessionIds.length}`);
        callbacks.onComplete?.({ ok: true, finalText: `claude-turn-${observedSessionIds.length}` });
      }, 5);
      return { cancel: () => {} };
    };

    const store = new StateStore(tmpDir);
    const initial = store.load();
    store.save({ ...initial, chatProvider: "claude", chatModel: "sonnet" });

    const controller = new ConductorController({
      store,
      browser: createFakeBrowserManager(),
      onSnapshot: () => {},
      resolveClaudeExecutable: () => claudeLink,
      claudeOrchestratorRunner: fakeClaudeRunner as unknown as typeof import("../src/main/cli-agent-runner.js").runClaudeTurn,
      cliBinaryCheckIntervalMs: 0,
      enableCliBinaryFsWatch: false,
    });
    activeControllers.push(controller);

    const internals = controller as unknown as {
      isConnected: boolean;
      providers: AppSnapshot["providers"];
      claudeBinaryTracker: CliBinaryTracker;
    };
    internals.isConnected = true;
    internals.providers.claude = {
      id: "claude",
      label: "Claude",
      available: true,
      detail: "利用可能",
      models: [],
    };

    // Turn 1 records v1 binary fingerprint and establishes session `claude-sess-42`
    await controller.sendMessage({ text: "Claude turn 1", attachments: [] });
    await waitFor(() =>
      controller.getSnapshot().messages.some((m) => m.text.includes("claude-turn-1")),
    );
    expect(internals.claudeBinaryTracker.getRecordedFingerprint()?.realPath).toBe(
      fs.realpathSync(v1Bin),
    );

    // Upgrade Claude symlink v1 -> v2 and unlink v1
    fs.unlinkSync(claudeLink);
    fs.symlinkSync(v2Bin, claudeLink);
    fs.unlinkSync(v1Bin);

    const refreshed = await controller.checkCliBinariesForUpdates("focus");
    expect(refreshed).toContain("claude");
    expect(internals.claudeBinaryTracker.getRecordedFingerprint()?.realPath).toBe(
      fs.realpathSync(v2Bin),
    );

    // Turn 2 continues the exact Claude session seamlessly
    await controller.sendMessage({ text: "Claude turn 2", attachments: [] });
    await waitFor(() =>
      controller.getSnapshot().messages.some((m) => m.text.includes("claude-turn-2")),
    );
    expect(observedSessionIds).toEqual([null, "claude-sess-42"]);
  });
});
