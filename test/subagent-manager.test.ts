import { describe, expect, it, vi } from "vitest";
import { PathLeaseRegistry } from "../src/main/subagents/path-lease-registry.js";
import { SubagentManager } from "../src/main/subagents/subagent-manager.js";
import {
  DEFAULT_SUBAGENT_GUARDRAIL_CONFIG,
  normalizeSubagentGuardrailConfig,
  type SubagentExecutionCallbacks,
  type SubagentExecutionOutcome,
  type SubagentExecutionRequest,
} from "../src/main/subagents/subagent-types.js";

interface DeferredExecution {
  request: SubagentExecutionRequest;
  callbacks: SubagentExecutionCallbacks;
  cancelled: boolean;
  complete: (outcome: SubagentExecutionOutcome) => void;
}

function createHarness(options?: {
  initialConfig?: Parameters<typeof SubagentManager.prototype.updateConfig>[0];
  diffMap?: Map<string, string[]>;
  caseInsensitivePaths?: boolean;
}) {
  const executions = new Map<string, DeferredExecution>();
  const startedOrder: string[] = [];
  const taskSnapshots = new Map<string, unknown[]>();
  const recordedUsage: Array<{
    parentTaskId: string;
    subagentId: string;
    costUsd?: number;
    tokens: number;
  }> = [];
  let simulatedTaskCostUsd = 0;
  let simulatedTaskTokens = 0;

  const manager = new SubagentManager(
    {
      executeSubagent: (request, callbacks) => {
        startedOrder.push(request.subagentId);
        const deferred: DeferredExecution = {
          request,
          callbacks,
          cancelled: false,
          complete: (outcome) => callbacks.onComplete(outcome),
        };
        executions.set(request.subagentId, deferred);
        return {
          cancel: () => {
            deferred.cancelled = true;
          },
        };
      },
      snapshotWorkspace: async () => ({ entries: new Map() }),
      diffWorkspace: async (_cwd, _before) => {
        // Return configured changed files if present for the most recently settled subagent
        if (options?.diffMap) {
          const nextEntry = options.diffMap.entries().next();
          if (!nextEntry.done) {
            const [key, files] = nextEntry.value;
            options.diffMap.delete(key);
            return files;
          }
        }
        return [];
      },
      getTaskUsage: () => ({
        totalCostUsd: simulatedTaskCostUsd,
        totalTokens: simulatedTaskTokens,
      }),
      onTaskSubagentsChanged: ({ taskId, subagents }) => {
        taskSnapshots.set(taskId, subagents);
      },
      onSubagentUsage: (usage) => {
        const totalTok =
          usage.tokens.inputTokens +
          usage.tokens.cachedInputTokens +
          (usage.tokens.cacheCreationInputTokens ?? 0) +
          usage.tokens.outputTokens;
        simulatedTaskTokens += totalTok;
        simulatedTaskCostUsd += usage.exactCostUsd ?? 0;
        recordedUsage.push({
          parentTaskId: usage.parentTaskId,
          subagentId: usage.subagentId,
          costUsd: usage.exactCostUsd ?? undefined,
          tokens: totalTok,
        });
      },
      caseInsensitivePaths: options?.caseInsensitivePaths ?? true,
    },
    options?.initialConfig,
  );

  const issueAuth = (taskId = "task-1", generation = 1) =>
    manager.issueWorkerToken({
      taskId,
      generation,
      cwd: "/tmp/fake-worktree",
      projectName: "demo",
      provider: "agy",
      model: "gemini-4-neon-high",
      effort: null,
    });

  return {
    manager,
    executions,
    startedOrder,
    taskSnapshots,
    recordedUsage,
    issueAuth,
    setSimulatedUsage: (costUsd: number, tokens: number) => {
      simulatedTaskCostUsd = costUsd;
      simulatedTaskTokens = tokens;
    },
  };
}

describe("SubagentGuardrailConfig defaults (unlimited by default)", () => {
  it("defaults all concurrency, total spawn, and budget/token caps to null (unlimited)", () => {
    expect(DEFAULT_SUBAGENT_GUARDRAIL_CONFIG.enabled).toBe(true);
    expect(DEFAULT_SUBAGENT_GUARDRAIL_CONFIG.maxConcurrentPerTask).toBeNull();
    expect(DEFAULT_SUBAGENT_GUARDRAIL_CONFIG.maxConcurrentGlobal).toBeNull();
    expect(DEFAULT_SUBAGENT_GUARDRAIL_CONFIG.maxTotalSpawnsPerTask).toBeNull();
    expect(DEFAULT_SUBAGENT_GUARDRAIL_CONFIG.maxNestingDepth).toBe(1);
    expect(DEFAULT_SUBAGENT_GUARDRAIL_CONFIG.taskBudgetSoftWarnUsd).toBeNull();
    expect(DEFAULT_SUBAGENT_GUARDRAIL_CONFIG.taskBudgetHardCapUsd).toBeNull();
    expect(DEFAULT_SUBAGENT_GUARDRAIL_CONFIG.taskTokenHardCap).toBeNull();
  });

  it("normalizes empty/zero/negative inputs to null, enforces maxNestingDepth = 1, and ignores legacy overall timeout fields", () => {
    const normalized = normalizeSubagentGuardrailConfig({
      maxConcurrentPerTask: 0,
      maxConcurrentGlobal: -3,
      maxTotalSpawnsPerTask: "",
      maxNestingDepth: 5,
      defaultTimeoutMs: 600_000,
      maxTimeoutMs: 1_200_000,
      inactivityTimeoutMs: 120_000,
      taskBudgetSoftWarnUsd: null,
      taskBudgetHardCapUsd: 0,
      taskTokenHardCap: -100,
    });
    expect(normalized.maxConcurrentPerTask).toBeNull();
    expect(normalized.maxConcurrentGlobal).toBeNull();
    expect(normalized.maxTotalSpawnsPerTask).toBeNull();
    expect(normalized.maxNestingDepth).toBe(1);
    expect(normalized.inactivityTimeoutMs).toBe(120_000);
    expect("defaultTimeoutMs" in normalized).toBe(false);
    expect("maxTimeoutMs" in normalized).toBe(false);
    expect(normalized.taskBudgetSoftWarnUsd).toBeNull();
    expect(normalized.taskBudgetHardCapUsd).toBeNull();
    expect(normalized.taskTokenHardCap).toBeNull();
  });
});

describe("PathLeaseRegistry", () => {
  it("rejects overlapping files, nested directories, and case-insensitive collisions", () => {
    const reg = new PathLeaseRegistry({ caseInsensitive: true });

    const r1 = reg.acquire("task-1", "sub-1", ["src/scene/objects/Tree.tsx", "src/utils"], {
      label: "Tree",
    });
    expect(r1.ok).toBe(true);
    expect(r1.leasedPaths).toEqual(["src/scene/objects/Tree.tsx", "src/utils"]);

    // Exact match conflict
    const r2 = reg.acquire("task-1", "sub-2", ["src/scene/objects/Tree.tsx"], { label: "Dup" });
    expect(r2.ok).toBe(false);
    expect(r2.conflicts.length).toBe(1);

    // Case-insensitive match conflict
    const r3 = reg.acquire("task-1", "sub-3", ["src/scene/objects/tree.tsx"], { label: "Case" });
    expect(r3.ok).toBe(false);
    expect(r3.conflicts.length).toBe(1);

    // Child nested inside leased parent directory
    const r4 = reg.acquire("task-1", "sub-4", ["src/utils/math.ts"], { label: "Child" });
    expect(r4.ok).toBe(false);

    // Parent enclosing leased child file
    const r5 = reg.acquire("task-1", "sub-5", ["src/scene/objects"], { label: "Parent" });
    expect(r5.ok).toBe(false);

    // Disjoint path succeeds
    const r6 = reg.acquire("task-1", "sub-6", ["src/scene/objects/Car.tsx"], { label: "Car" });
    expect(r6.ok).toBe(true);

    // Read-only subagent does not require leases and never conflicts
    const ro = reg.acquire("task-1", "sub-ro", [], { readOnly: true, label: "Research" });
    expect(ro.ok).toBe(true);
    expect(ro.leasedPaths).toEqual([]);

    // Releasing sub-1 frees its leases
    reg.release("task-1", "sub-1");
    const r7 = reg.acquire("task-1", "sub-7", ["src/utils/math.ts"], { label: "Retry" });
    expect(r7.ok).toBe(true);
  });

  it("rejects traversal paths and detects out-of-scope file modifications", () => {
    const reg = new PathLeaseRegistry({ caseInsensitive: true });
    expect(reg.acquire("task-1", "sub-1", ["../outside.ts"]).ok).toBe(false);
    expect(reg.acquire("task-1", "sub-1", ["/etc/passwd"]).ok).toBe(false);
    expect(reg.acquire("task-1", "sub-1", []).ok).toBe(false);

    const violations = reg.findViolations(
      ["src/objects/Tree.tsx", "src/features"],
      ["src/objects/Tree.tsx", "src/features/a/b.ts", "package.json", "src"],
    );
    expect(violations).toEqual(["package.json", "src"]);

    const roViolations = reg.findViolations([], ["src/README.md"], { readOnly: true });
    expect(roViolations).toEqual(["src/README.md"]);
  });
});

describe("SubagentManager", () => {
  it("scales concurrently without any limit by default (spawns 12 simultaneously)", async () => {
    const { manager, executions, issueAuth } = createHarness();
    const auth = issueAuth("task-unlimited");

    const specs = Array.from({ length: 12 }, (_, idx) => ({
      role: `Worker-${idx + 1}`,
      title: `Build module ${idx + 1}`,
      prompt: `Create src/mod${idx + 1}.ts`,
      owned_paths: [`src/mod${idx + 1}.ts`],
    }));

    const res = manager.spawnSubagents(auth, specs);
    expect(res.ok).toBe(true);
    expect(res.subagents).toHaveLength(12);
    expect(res.subagents!.every((s) => s.status === "running")).toBe(true);
    expect(manager.getRunningCountForTask("task-unlimited")).toBe(12);
    expect(manager.getRunningCountGlobal()).toBe(12);

    // Wait a microtask for async snapshot + executeSubagent calls
    await Promise.resolve();
    await Promise.resolve();
    expect(executions.size).toBe(12);

    // Complete all 12
    const waitPromise = manager.waitSubagents("task-unlimited");
    for (const exec of executions.values()) {
      exec.complete({ ok: true, finalText: `done ${exec.request.role}` });
    }
    const waited = await waitPromise;
    expect(waited.ok).toBe(true);
    expect(waited.subagents).toHaveLength(12);
    expect(waited.subagents.every((s) => s.status === "completed")).toBe(true);
    expect(manager.getRunningCountGlobal()).toBe(0);
    expect(manager.getPathLeaseRegistry().getActiveLeases("task-unlimited")).toHaveLength(0);
  });

  it("enforces optional per-task and global concurrency limits with FIFO promotion and dynamic unlimiting", async () => {
    const { manager, executions, issueAuth } = createHarness({
      initialConfig: {
        maxConcurrentPerTask: 2,
        maxConcurrentGlobal: 3,
      },
    });
    const authA = issueAuth("task-A");
    const authB = issueAuth("task-B");

    const resA = manager.spawnSubagents(authA, [
      { role: "A1", title: "A1", prompt: "do A1", owned_paths: ["src/a1.ts"] },
      { role: "A2", title: "A2", prompt: "do A2", owned_paths: ["src/a2.ts"] },
      { role: "A3", title: "A3", prompt: "do A3", owned_paths: ["src/a3.ts"] },
    ]);
    expect(resA.ok).toBe(true);
    expect(resA.subagents!.map((s) => s.status)).toEqual(["running", "running", "queued"]);

    // Task B can only run 1 because global cap is 3 (2 from A + 1 from B)
    const resB = manager.spawnSubagents(authB, [
      { role: "B1", title: "B1", prompt: "do B1", owned_paths: ["src/b1.ts"] },
      { role: "B2", title: "B2", prompt: "do B2", owned_paths: ["src/b2.ts"] },
    ]);
    expect(resB.ok).toBe(true);
    expect(resB.subagents!.map((s) => s.status)).toEqual(["running", "queued"]);

    await Promise.resolve();
    await Promise.resolve();

    // Finish A1 -> A3 should be promoted in FIFO order
    const a1Id = resA.subagents![0]!.subagent_id;
    const a3Id = resA.subagents![2]!.subagent_id;
    executions.get(a1Id)!.complete({ ok: true, finalText: "A1 done" });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    const a3Status = manager.getSubagentStatus("task-A", a3Id)[0]!;
    expect(a3Status.status).toBe("running");

    // Removing limits dynamically (setting back to null) immediately promotes B2!
    const b2Id = resB.subagents![1]!.subagent_id;
    expect(manager.getSubagentStatus("task-B", b2Id)[0]!.status).toBe("queued");
    manager.updateConfig({ maxConcurrentPerTask: null, maxConcurrentGlobal: null });
    expect(manager.getSubagentStatus("task-B", b2Id)[0]!.status).toBe("running");

    await manager.cancelAll("test cleanup");
  });

  it("enforces optional maxTotalSpawnsPerTask when explicitly configured", () => {
    const { manager, issueAuth } = createHarness({
      initialConfig: { maxTotalSpawnsPerTask: 2 },
    });
    const auth = issueAuth("task-cap");

    const okRes = manager.spawnSubagents(auth, [
      { role: "One", title: "One", prompt: "1", read_only: true },
      { role: "Two", title: "Two", prompt: "2", read_only: true },
    ]);
    expect(okRes.ok).toBe(true);

    const blocked = manager.spawnSubagents(auth, [
      { role: "Three", title: "Three", prompt: "3", read_only: true },
    ]);
    expect(blocked.ok).toBe(false);
    expect(blocked.code).toBe("spawn_limit_exceeded");
  });

  it("rolls back all path leases atomically if a batch has an intra-batch conflict", () => {
    const { manager, issueAuth } = createHarness();
    const auth = issueAuth("task-batch-conflict");

    const res = manager.spawnSubagents(auth, [
      { role: "Good", title: "Good", prompt: "ok", owned_paths: ["src/a.ts"] },
      { role: "Conflict", title: "Conflict", prompt: "bad", owned_paths: ["src/a.ts"] },
    ]);
    expect(res.ok).toBe(false);
    expect(res.code).toBe("path_conflict");
    expect(res.conflicts?.length).toBe(1);
    // Lease from first item must have been rolled back!
    expect(manager.getPathLeaseRegistry().getActiveLeases("task-batch-conflict")).toHaveLength(0);
  });

  it("validates worker tokens strictly (depth=0, matching taskId and generation, revoked rejected)", () => {
    const { manager, issueAuth } = createHarness();
    const auth = issueAuth("task-sec", 3);

    expect(manager.validateWorkerToken(auth.token, { taskId: "task-sec", generation: 3, depth: 0 })).toBeTruthy();
    expect(manager.validateWorkerToken(auth.token, { depth: 1 })).toBeNull();
    expect(manager.validateWorkerToken(auth.token, { taskId: "other-task" })).toBeNull();
    expect(manager.validateWorkerToken(auth.token, { generation: 2 })).toBeNull();
    expect(manager.validateWorkerToken("bogus-token")).toBeNull();

    manager.revokeWorkerTokensForTask("task-sec");
    expect(manager.validateWorkerToken(auth.token)).toBeNull();
  });

  it("enforces only the inactivity watchdog and lets active subagents run past legacy overall limits", async () => {
    vi.useFakeTimers();
    try {
      const { manager, executions, issueAuth } = createHarness({
        initialConfig: {
          inactivityTimeoutMs: 2_000,
        },
      });
      const auth = issueAuth("task-timeout");

      const res = manager.spawnSubagents(auth, [
        { role: "Staller", title: "Stalls", prompt: "hang", owned_paths: ["src/stall.ts"] },
        {
          role: "LongRunner",
          title: "Keeps making progress",
          prompt: "long work",
          owned_paths: ["src/long.ts"],
          // Deprecated no-op field must be ignored rather than imposing a hard cap
          timeout_sec: 4,
        },
      ]);
      expect(res.ok).toBe(true);
      const stallId = res.subagents![0]!.subagent_id;
      const longId = res.subagents![1]!.subagent_id;

      await vi.advanceTimersByTimeAsync(10);
      expect(executions.has(stallId)).toBe(true);
      expect(executions.has(longId)).toBe(true);

      // Keep LongRunner alive past Staller's inactivity timeout via onTextDelta
      await vi.advanceTimersByTimeAsync(1_500);
      executions.get(longId)!.callbacks.onTextDelta?.("working...");

      // Advance another 1_000ms (total ~2.5s): Staller exceeds 2s inactivity watchdog, LongRunner keeps running
      await vi.advanceTimersByTimeAsync(1_000);
      expect(executions.get(stallId)!.cancelled).toBe(true);
      const stalledRun = manager.getSubagentStatus("task-timeout", stallId)[0]!;
      expect(stalledRun.status).toBe("timed_out");
      expect(stalledRun.errorMessage).toContain("stalled with no activity");
      expect(manager.getSubagentStatus("task-timeout", longId)[0]!.status).toBe("running");

      // Continue sending progress events (onStep, onActivity, onTextDelta) every 1.5s well beyond the legacy 600s cap
      for (let i = 0; i < 500; i += 1) {
        if (i % 3 === 0) {
          executions.get(longId)!.callbacks.onStep?.(`step-${i}`);
        } else if (i % 3 === 1) {
          executions.get(longId)!.callbacks.onActivity?.({
            kind: "command",
            title: `cmd-${i}`,
          });
        } else {
          executions.get(longId)!.callbacks.onTextDelta?.(`chunk-${i}`);
        }
        await vi.advanceTimersByTimeAsync(1_500);
      }

      // After >750s of active work, LongRunner is still running and not cancelled
      expect(executions.get(longId)!.cancelled).toBe(false);
      expect(manager.getSubagentStatus("task-timeout", longId)[0]!.status).toBe("running");

      // Completing normally succeeds and releases all remaining path leases
      executions.get(longId)!.complete({ ok: true, finalText: "completed after long run" });
      await vi.advanceTimersByTimeAsync(10);
      expect(manager.getSubagentStatus("task-timeout", longId)[0]!.status).toBe("completed");
      expect(manager.getPathLeaseRegistry().getActiveLeases("task-timeout")).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("times out an active subagent if it later stalls without progress events, and wait timeout does not cancel it", async () => {
    vi.useFakeTimers();
    try {
      const { manager, executions, issueAuth } = createHarness({
        initialConfig: {
          inactivityTimeoutMs: 5_000,
        },
      });
      const auth = issueAuth("task-late-stall");

      const res = manager.spawnSubagents(auth, [
        { role: "LaterStall", title: "Progresses then hangs", prompt: "work", owned_paths: ["src/late.ts"] },
      ]);
      expect(res.ok).toBe(true);
      const subId = res.subagents![0]!.subagent_id;

      await vi.advanceTimersByTimeAsync(10);

      // waitSubagents with a short wait timeout returns timed_out_waiting without cancelling the subagent
      const waitPromise = manager.waitSubagents("task-late-stall", { timeoutSec: 2 });
      await vi.advanceTimersByTimeAsync(2_100);
      const waitRes = await waitPromise;
      expect(waitRes.ok).toBe(true);
      expect(waitRes.timed_out_waiting).toBe(true);
      expect(executions.get(subId)!.cancelled).toBe(false);
      expect(manager.getSubagentStatus("task-late-stall", subId)[0]!.status).toBe("running");

      // Send a step update to reset the 5s inactivity timer
      executions.get(subId)!.callbacks.onStep?.("still alive");
      await vi.advanceTimersByTimeAsync(4_000);
      expect(executions.get(subId)!.cancelled).toBe(false);
      expect(manager.getSubagentStatus("task-late-stall", subId)[0]!.status).toBe("running");

      // Stop sending events -> after 1.5s more (5.5s since last event), inactivity watchdog fires
      await vi.advanceTimersByTimeAsync(1_500);
      expect(executions.get(subId)!.cancelled).toBe(true);
      expect(manager.getSubagentStatus("task-late-stall", subId)[0]!.status).toBe("timed_out");
      expect(manager.getPathLeaseRegistry().getActiveLeases("task-late-stall")).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("enforces optional USD soft warning, USD hard cap, and token hard cap", async () => {
    const { manager, executions, issueAuth, setSimulatedUsage } = createHarness({
      initialConfig: {
        maxConcurrentPerTask: 1,
        taskBudgetSoftWarnUsd: 1.0,
        taskBudgetHardCapUsd: 2.0,
        taskTokenHardCap: 100_000,
      },
    });
    const auth = issueAuth("task-budget");

    setSimulatedUsage(1.25, 10_000);
    const softRes = manager.spawnSubagents(auth, [
      { role: "W1", title: "W1", prompt: "work 1", read_only: true },
      { role: "W2", title: "W2", prompt: "work 2", read_only: true },
    ]);
    expect(softRes.ok).toBe(true);
    expect(softRes.budget_warning).toContain("soft warning");
    expect(softRes.subagents!.map((s) => s.status)).toEqual(["running", "queued"]);

    await Promise.resolve();
    await Promise.resolve();

    // W1 finishes and pushes task spend above $2.00 hard cap -> queued W2 must be auto-cancelled
    const w1Id = softRes.subagents![0]!.subagent_id;
    const w2Id = softRes.subagents![1]!.subagent_id;
    executions.get(w1Id)!.complete({
      ok: true,
      finalText: "done",
      usage: {
        tokens: { inputTokens: 1000, cachedInputTokens: 0, outputTokens: 500 },
        exactCostUsd: 1.0,
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(manager.getSubagentStatus("task-budget", w2Id)[0]!.status).toBe("cancelled");

    // Further spawns rejected with budget_hard_cap
    const rejected = manager.spawnSubagents(auth, [
      { role: "W3", title: "W3", prompt: "work 3", read_only: true },
    ]);
    expect(rejected.ok).toBe(false);
    expect(rejected.code).toBe("budget_hard_cap");
  });

  it("does not fail-fast siblings in waitSubagents(mode='all') and supports cascading cancelAllForTask", async () => {
    const diffMap = new Map<string, string[]>([
      ["first", ["src/a.ts"]],
      ["second", ["src/b.ts", "package.json"]],
    ]);
    const { manager, executions, issueAuth } = createHarness({ diffMap });
    const auth = issueAuth("task-wait");

    const spawned = manager.spawnSubagents(auth, [
      { role: "A", title: "A", prompt: "do A", owned_paths: ["src/a.ts"] },
      { role: "B", title: "B", prompt: "do B", owned_paths: ["src/b.ts"] },
    ]);
    const aId = spawned.subagents![0]!.subagent_id;
    const bId = spawned.subagents![1]!.subagent_id;

    await Promise.resolve();
    await Promise.resolve();

    const waitAll = manager.waitSubagents("task-wait", { mode: "all" });

    // A fails, B must keep running and finish cleanly
    executions.get(aId)!.complete({ ok: false, finalText: "", errorMessage: "boom" });
    await Promise.resolve();
    await Promise.resolve();
    expect(executions.get(bId)!.cancelled).toBe(false);

    executions.get(bId)!.complete({ ok: true, finalText: "B succeeded" });
    const waited = await waitAll;
    expect(waited.ok).toBe(true);
    const itemA = waited.subagents.find((s) => s.subagent_id === aId)!;
    const itemB = waited.subagents.find((s) => s.subagent_id === bId)!;
    expect(itemA.status).toBe("failed");
    expect(itemB.status).toBe("completed");
    expect(itemB.violation_paths).toEqual(["package.json"]);

    // Cascading cancelAllForTask stops all active subagents and revokes token
    const spawned2 = manager.spawnSubagents(auth, [
      { role: "C", title: "C", prompt: "do C", owned_paths: ["src/c.ts"] },
      { role: "D", title: "D", prompt: "do D", owned_paths: ["src/d.ts"] },
    ]);
    const cId = spawned2.subagents![0]!.subagent_id;
    const dId = spawned2.subagents![1]!.subagent_id;
    await Promise.resolve();
    await Promise.resolve();

    await manager.cancelAllForTask("task-wait", "Parent stopped");
    expect(executions.get(cId)!.cancelled).toBe(true);
    expect(executions.get(dId)!.cancelled).toBe(true);
    expect(manager.validateWorkerToken(auth.token)).toBeNull();
    expect(manager.getPathLeaseRegistry().getActiveLeases("task-wait")).toHaveLength(0);
  });
});
