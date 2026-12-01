import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ModelOption } from "../../shared/types.js";
import { estimateUsageCostUsd } from "../../shared/usage.js";
import { fastestAgyModel, strongestAgyModel } from "../cli-agent-runner.js";
import { parsePorcelainStatusZ } from "../git-worktree.js";
import { PathLeaseRegistry } from "./path-lease-registry.js";
import {
  computeTaskSubagentSummary,
  DEFAULT_SUBAGENT_GUARDRAIL_CONFIG,
  isSubagentTerminalStatus,
  MAX_SUBAGENT_FULL_ACTIVITIES,
  MAX_SUBAGENT_FULL_OUTPUT_CHARS,
  MAX_SUBAGENT_OUTPUT_PREVIEW_CHARS,
  MAX_SUBAGENT_RECENT_ACTIVITIES,
  normalizeSubagentGuardrailConfig,
  type AgentProvider,
  type SpawnedSubagentEntry,
  type SpawnSubagentSpec,
  type SpawnSubagentsResult,
  type SubagentExecutionHandle,
  type SubagentExecutionOutcome,
  type SubagentExecutor,
  type SubagentGuardrailConfig,
  type SubagentModelTier,
  type SubagentRealtimeEvent,
  type SubagentWorkspaceMode,
  type TaskRemainingBudgetInfo,
  type TaskSubagentDetail,
  type TaskSubagentRun,
  type TaskSubagentStatus,
  type TaskSubagentSummaryCounts,
  type TaskSubagentUsageSummary,
  type TokenUsage,
  type WaitSubagentResultItem,
  type WaitSubagentsResult,
  type WorkerActivityEntry,
  type WorkerSessionTokenInfo,
  type WorkspaceDiffComputer,
  type WorkspaceFileSnapshot,
  type WorkspaceSnapshotter,
} from "./subagent-types.js";

const SUBAGENT_OUTPUT_DELTA_BATCH_MS = 50;
const SUBAGENT_OUTPUT_DELTA_MAX_CHARS = 8_192;

interface InternalSubagentState {
  run: TaskSubagentRun;
  prompt: string;
  fullOutput: string;
  activities: WorkerActivityEntry[];
  cwd: string;
  projectName: string;
  effort: string | null;
  timeoutMs: number;
  beforeSnapshot: WorkspaceFileSnapshot | null;
  handle: SubagentExecutionHandle | null;
  overallTimer: ReturnType<typeof setTimeout> | null;
  inactivityTimer: ReturnType<typeof setTimeout> | null;
  outputDeltaBuffer: string;
  outputDeltaTimer: ReturnType<typeof setTimeout> | null;
  settled: boolean;
}

interface PendingWaiter {
  taskId: string;
  targetIds: Set<string>;
  mode: "all" | "any";
  resolve: (timedOutWaiting: boolean) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface SubagentManagerHost {
  executeSubagent: SubagentExecutor;
  getAvailableModels?: (provider: AgentProvider) => ModelOption[];
  getTaskUsage?: (taskId: string) => { totalCostUsd: number; totalTokens: number };
  onTaskSubagentsChanged?: (payload: {
    taskId: string;
    subagents: TaskSubagentRun[];
    summary: TaskSubagentSummaryCounts;
    persist: boolean;
    highSignalActivity?: WorkerActivityEntry;
  }) => void;
  onSubagentEvent?: (event: SubagentRealtimeEvent) => void;
  onSubagentUsage?: (input: {
    parentTaskId: string;
    subagentId: string;
    provider: AgentProvider;
    model: string | null;
    projectName: string;
    tokens: TokenUsage;
    exactCostUsd?: number | null;
  }) => void;
  snapshotWorkspace?: WorkspaceSnapshotter;
  diffWorkspace?: WorkspaceDiffComputer;
  now?: () => number;
  caseInsensitivePaths?: boolean;
}

function runGitStatusPorcelainAsync(cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["status", "--porcelain=v1", "-uall", "-z"],
      { cwd, encoding: "utf8", timeout: 5_000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err) {
          resolve(null);
          return;
        }
        resolve(stdout);
      },
    );
  });
}

function statFingerprint(cwd: string, relPath: string): string {
  try {
    const stat = fs.statSync(path.join(cwd, relPath));
    return `${Math.round(stat.mtimeMs)}:${stat.size}`;
  } catch {
    return "missing";
  }
}

export async function defaultCaptureWorkspaceSnapshot(
  cwd: string,
): Promise<WorkspaceFileSnapshot | null> {
  if (!cwd || !fs.existsSync(cwd)) return null;
  const raw = await runGitStatusPorcelainAsync(cwd);
  if (raw === null) return null;
  const entries = new Map<string, string>();
  for (const item of parsePorcelainStatusZ(raw)) {
    entries.set(item.path, `${item.statusCode}|${statFingerprint(cwd, item.path)}`);
  }
  return { entries };
}

export async function defaultComputeWorkspaceDiff(
  cwd: string,
  before: WorkspaceFileSnapshot | null,
): Promise<string[]> {
  if (!cwd || !fs.existsSync(cwd)) return [];
  const after = await defaultCaptureWorkspaceSnapshot(cwd);
  if (!after) return [];
  if (!before) {
    return [...after.entries.keys()].sort();
  }
  const changed: string[] = [];
  for (const [filePath, fingerprint] of after.entries.entries()) {
    const prev = before.entries.get(filePath);
    if (prev !== fingerprint) {
      changed.push(filePath);
    }
  }
  return changed.sort();
}

export function resolveSubagentModelAndEffort(options: {
  provider: AgentProvider;
  tier: SubagentModelTier;
  parentModel: string | null;
  parentEffort: string | null;
  availableModels?: ModelOption[];
}): { model: string | null; effort: string | null } {
  const { provider, tier, parentModel, parentEffort, availableModels = [] } = options;
  if (tier === "inherit") {
    return { model: parentModel, effort: parentEffort };
  }

  if (provider === "claude") {
    if (tier === "fast") return { model: "haiku", effort: "low" };
    if (tier === "strong") return { model: "opus", effort: "high" };
    return { model: "sonnet", effort: "medium" };
  }

  if (provider === "codex") {
    const effort = tier === "fast" ? "low" : tier === "strong" ? "high" : "medium";
    return { model: parentModel, effort };
  }

  // AGY
  if (tier === "fast") {
    return {
      model: fastestAgyModel(availableModels) ?? parentModel,
      effort: null,
    };
  }
  if (tier === "strong") {
    return {
      model: strongestAgyModel(availableModels) ?? parentModel,
      effort: null,
    };
  }
  // balanced: prefer parent model if present, otherwise strongest/first available
  return {
    model: parentModel ?? strongestAgyModel(availableModels) ?? availableModels[0]?.model ?? null,
    effort: null,
  };
}

export function buildSubagentSystemInstructions(options: {
  role: string;
  title: string;
  projectName: string;
  cwd: string;
  readOnly: boolean;
  ownedPaths: readonly string[];
}): string {
  const lines = [
    `You are an execution-only subagent (depth=1) inside Conductor for project "${options.projectName}" at ${options.cwd}.`,
    `Assigned Role: ${options.role}`,
    `Assigned Subtask: ${options.title}`,
    "",
    "Strict Rules:",
    "1. You are a leaf subagent (depth=1). NEVER attempt to spawn or invoke further subagents or workflows.",
    options.readOnly
      ? "2. READ-ONLY MODE: Do NOT create, modify, or delete any files in the workspace. Only inspect/analyze and report your findings concisely."
      : `2. PATH OWNERSHIP: Only create or modify files within your assigned owned paths: ${options.ownedPaths.join(", ")}. Do NOT edit shared configuration files, index files, or files outside your owned paths—the parent worker will handle integration and wiring.`,
    "3. Keep your final response concise and structured: list changed files (or findings if read-only), key design notes, any targeted checks run, and any remaining integration hooks for the parent worker.",
  ];
  return lines.join("\n");
}

function buildOutputPreview(fullOutput: string): string {
  if (!fullOutput) return "";
  if (fullOutput.length <= MAX_SUBAGENT_OUTPUT_PREVIEW_CHARS) return fullOutput;
  return fullOutput.slice(-MAX_SUBAGENT_OUTPUT_PREVIEW_CHARS);
}

function cloneSubagentRun(run: TaskSubagentRun): TaskSubagentRun {
  return {
    ...run,
    ownedPaths: [...run.ownedPaths],
    changedFiles: [...run.changedFiles],
    ...(run.violationPaths ? { violationPaths: [...run.violationPaths] } : {}),
    recentActivities: run.recentActivities.map((a) => ({ ...a })),
    ...(run.usage ? { usage: { ...run.usage } } : {}),
  };
}

export class SubagentManager {
  private config: SubagentGuardrailConfig;
  private readonly host: SubagentManagerHost;
  private readonly leaseRegistry: PathLeaseRegistry;
  private readonly now: () => number;
  private readonly snapshotWorkspace: WorkspaceSnapshotter;
  private readonly diffWorkspace: WorkspaceDiffComputer;

  private readonly tokens = new Map<string, WorkerSessionTokenInfo>();
  private readonly runsByTask = new Map<string, InternalSubagentState[]>();
  private readonly runsById = new Map<string, InternalSubagentState>();
  private readonly pendingQueue: string[] = [];
  private readonly waiters = new Set<PendingWaiter>();
  private readonly taskSubagentUsage = new Map<string, { costUsd: number; tokens: number }>();

  constructor(
    host: SubagentManagerHost,
    initialConfig?: Partial<SubagentGuardrailConfig>,
  ) {
    this.host = host;
    this.config = normalizeSubagentGuardrailConfig(
      initialConfig,
      DEFAULT_SUBAGENT_GUARDRAIL_CONFIG,
    );
    this.leaseRegistry = new PathLeaseRegistry({
      caseInsensitive: host.caseInsensitivePaths,
    });
    this.now = host.now ?? (() => Date.now());
    this.snapshotWorkspace = host.snapshotWorkspace ?? defaultCaptureWorkspaceSnapshot;
    this.diffWorkspace = host.diffWorkspace ?? defaultComputeWorkspaceDiff;
  }

  public getConfig(): SubagentGuardrailConfig {
    return { ...this.config };
  }

  public updateConfig(patch: Partial<SubagentGuardrailConfig>): SubagentGuardrailConfig {
    this.config = normalizeSubagentGuardrailConfig(patch, this.config);
    // If limits were raised or removed (set to null), immediately promote any queued subagents
    this.drainQueue();
    return this.getConfig();
  }

  public getPathLeaseRegistry(): PathLeaseRegistry {
    return this.leaseRegistry;
  }

  // MARK: - Worker Auth Tokens (Depth 0 Enforcement)

  public issueWorkerToken(input: {
    taskId: string;
    generation: number;
    cwd: string;
    projectName: string;
    provider: AgentProvider;
    model: string | null;
    effort: string | null;
  }): WorkerSessionTokenInfo {
    this.revokeWorkerTokensForTask(input.taskId);
    const token = crypto.randomBytes(24).toString("hex");
    const info: WorkerSessionTokenInfo = {
      token,
      taskId: input.taskId,
      generation: input.generation,
      depth: 0,
      cwd: input.cwd,
      projectName: input.projectName,
      provider: input.provider,
      model: input.model,
      effort: input.effort,
      issuedAt: this.now(),
    };
    this.tokens.set(token, info);
    return info;
  }

  public validateWorkerToken(
    token: string | null | undefined,
    expected?: { taskId?: string; generation?: number; depth?: number },
  ): WorkerSessionTokenInfo | null {
    if (!token || typeof token !== "string") return null;
    if (expected?.depth !== undefined && expected.depth !== 0) return null;
    const info = this.tokens.get(token.trim());
    if (!info) return null;
    if (info.depth !== 0) return null;
    if (expected?.taskId && info.taskId !== expected.taskId) return null;
    if (expected?.generation !== undefined && info.generation !== expected.generation) return null;
    return info;
  }

  public revokeWorkerTokensForTask(taskId: string): void {
    for (const [tok, info] of this.tokens.entries()) {
      if (info.taskId === taskId) {
        this.tokens.delete(tok);
      }
    }
  }

  // MARK: - Hydration from Persisted Tasks

  public hydrateFromTasks(
    tasks: ReadonlyArray<{ id: string; subagents?: TaskSubagentRun[] }>,
  ): void {
    for (const task of tasks) {
      if (!Array.isArray(task.subagents) || task.subagents.length === 0) continue;
      if (this.runsByTask.has(task.id)) continue;
      const list: InternalSubagentState[] = [];
      for (const persisted of task.subagents) {
        const cloned = cloneSubagentRun(persisted);
        const state: InternalSubagentState = {
          run: cloned,
          prompt: "",
          fullOutput: cloned.outputPreview ?? "",
          activities: cloned.recentActivities.map((a) => ({ ...a })),
          cwd: "",
          projectName: "",
          effort: null,
          timeoutMs: this.config.defaultTimeoutMs,
          beforeSnapshot: null,
          handle: null,
          overallTimer: null,
          inactivityTimer: null,
          outputDeltaBuffer: "",
          outputDeltaTimer: null,
          settled: isSubagentTerminalStatus(cloned.status),
        };
        list.push(state);
        this.runsById.set(cloned.id, state);
      }
      this.runsByTask.set(task.id, list);
    }
  }

  // MARK: - Budget Accounting

  public getTaskBudgetInfo(taskId: string): TaskRemainingBudgetInfo {
    const hostUsage = this.host.getTaskUsage?.(taskId);
    const localUsage = this.taskSubagentUsage.get(taskId) ?? { costUsd: 0, tokens: 0 };
    const spentUsd = hostUsage ? hostUsage.totalCostUsd : localUsage.costUsd;
    const spentTokens = hostUsage ? hostUsage.totalTokens : localUsage.tokens;

    const remainingUsd =
      this.config.taskBudgetHardCapUsd !== null
        ? Math.max(0, Math.round((this.config.taskBudgetHardCapUsd - spentUsd) * 1_000_000) / 1_000_000)
        : null;
    const remainingTokens =
      this.config.taskTokenHardCap !== null
        ? Math.max(0, this.config.taskTokenHardCap - spentTokens)
        : null;

    return {
      spent_usd: Math.round(spentUsd * 1_000_000) / 1_000_000,
      spent_tokens: spentTokens,
      soft_warn_usd: this.config.taskBudgetSoftWarnUsd,
      hard_cap_usd: this.config.taskBudgetHardCapUsd,
      token_hard_cap: this.config.taskTokenHardCap,
      remaining_usd: remainingUsd,
      remaining_tokens: remainingTokens,
    };
  }

  private evaluateBudgetStatus(taskId: string): {
    budget: TaskRemainingBudgetInfo;
    hardCapExceeded: boolean;
    hardCapReason: string | null;
    softWarning: string | null;
  } {
    const budget = this.getTaskBudgetInfo(taskId);
    let hardCapExceeded = false;
    let hardCapReason: string | null = null;
    let softWarning: string | null = null;

    if (
      this.config.taskBudgetHardCapUsd !== null &&
      budget.spent_usd >= this.config.taskBudgetHardCapUsd
    ) {
      hardCapExceeded = true;
      hardCapReason = `Task USD budget hard cap reached ($${budget.spent_usd.toFixed(4)} / $${this.config.taskBudgetHardCapUsd.toFixed(2)}). Integrate and verify existing work yourself.`;
    } else if (
      this.config.taskTokenHardCap !== null &&
      budget.spent_tokens >= this.config.taskTokenHardCap
    ) {
      hardCapExceeded = true;
      hardCapReason = `Task token hard cap reached (${budget.spent_tokens} / ${this.config.taskTokenHardCap} tokens). Integrate and verify existing work yourself.`;
    }

    if (
      !hardCapExceeded &&
      this.config.taskBudgetSoftWarnUsd !== null &&
      budget.spent_usd >= this.config.taskBudgetSoftWarnUsd
    ) {
      softWarning = `Task budget soft warning: spent $${budget.spent_usd.toFixed(4)} (soft threshold $${this.config.taskBudgetSoftWarnUsd.toFixed(2)}).`;
    }

    return { budget, hardCapExceeded, hardCapReason, softWarning };
  }

  // MARK: - Spawning

  public spawnSubagents(
    auth: WorkerSessionTokenInfo,
    specs: readonly SpawnSubagentSpec[],
  ): SpawnSubagentsResult {
    if (!this.config.enabled) {
      return {
        ok: false,
        code: "disabled",
        error: "Subagents are disabled in Conductor settings. Complete the task directly.",
      };
    }

    if (auth.depth !== 0) {
      return {
        ok: false,
        code: "nesting_forbidden",
        error: "Recursive subagent spawning is forbidden (maxNestingDepth = 1).",
      };
    }

    if (!Array.isArray(specs) || specs.length === 0) {
      return {
        ok: false,
        code: "invalid_input",
        error: "subagents must be a non-empty array.",
      };
    }

    const existingForTask = this.runsByTask.get(auth.taskId) ?? [];

    // Check maxTotalSpawnsPerTask only when explicitly configured (null = unlimited)
    if (
      this.config.maxTotalSpawnsPerTask !== null &&
      existingForTask.length + specs.length > this.config.maxTotalSpawnsPerTask
    ) {
      return {
        ok: false,
        code: "spawn_limit_exceeded",
        error: `Task spawn limit exceeded: already spawned ${existingForTask.length}, requested ${specs.length}, limit is ${this.config.maxTotalSpawnsPerTask}. Finish the remaining work directly in the parent worker.`,
        budget: this.getTaskBudgetInfo(auth.taskId),
      };
    }

    // Check budget hard cap only when explicitly configured (null = unlimited)
    const budgetEval = this.evaluateBudgetStatus(auth.taskId);
    if (budgetEval.hardCapExceeded) {
      return {
        ok: false,
        code: "budget_hard_cap",
        error: budgetEval.hardCapReason ?? "Task budget hard cap exceeded.",
        budget: budgetEval.budget,
      };
    }

    // Validate all specs & acquire path leases atomically across the entire batch
    const prepared: Array<{
      id: string;
      role: string;
      title: string;
      prompt: string;
      workspaceMode: SubagentWorkspaceMode;
      readOnly: boolean;
      ownedPaths: string[];
      modelTier: SubagentModelTier;
      model: string | null;
      effort: string | null;
      timeoutMs: number;
    }> = [];

    const acquiredIds: string[] = [];
    const rollbackLeases = () => {
      for (const id of acquiredIds) {
        this.leaseRegistry.release(auth.taskId, id);
      }
    };

    const availableModels = this.host.getAvailableModels?.(auth.provider) ?? [];

    for (let i = 0; i < specs.length; i += 1) {
      const spec = specs[i];
      const role = typeof spec?.role === "string" ? spec.role.trim() : "";
      const title = typeof spec?.title === "string" ? spec.title.trim() : "";
      const prompt = typeof spec?.prompt === "string" ? spec.prompt.trim() : "";
      if (!role || !title || !prompt) {
        rollbackLeases();
        return {
          ok: false,
          code: "invalid_input",
          error: `Subagent spec at index ${i} must provide non-empty role, title, and prompt.`,
        };
      }

      const workspaceMode: SubagentWorkspaceMode =
        spec.workspace_mode === "isolated" ? "isolated" : "shared";
      const readOnly = Boolean(spec.read_only);
      const rawPaths = Array.isArray(spec.owned_paths)
        ? spec.owned_paths.filter((p: unknown): p is string => typeof p === "string")
        : [];
      const subagentId = `sub-${crypto.randomUUID().slice(0, 8)}`;

      // Acquire path lease for shared writable subagents (and validate paths)
      let leasedPaths: string[] = [];
      if (workspaceMode === "shared") {
        const leaseResult = this.leaseRegistry.acquire(auth.taskId, subagentId, rawPaths, {
          readOnly,
          label: role,
        });
        if (!leaseResult.ok) {
          rollbackLeases();
          return {
            ok: false,
            code: leaseResult.conflicts.length > 0 ? "path_conflict" : "invalid_input",
            error: leaseResult.error ?? "Failed to acquire path lease.",
            ...(leaseResult.conflicts.length > 0 ? { conflicts: leaseResult.conflicts } : {}),
          };
        }
        leasedPaths = leaseResult.leasedPaths;
        acquiredIds.push(subagentId);
      } else {
        leasedPaths = rawPaths;
      }

      const modelTier: SubagentModelTier =
        spec.model_tier === "inherit" ||
        spec.model_tier === "strong" ||
        spec.model_tier === "balanced" ||
        spec.model_tier === "fast"
          ? spec.model_tier
          : this.config.defaultModelTier;

      const resolvedModel = resolveSubagentModelAndEffort({
        provider: auth.provider,
        tier: modelTier,
        parentModel: auth.model,
        parentEffort: auth.effort,
        availableModels,
      });

      const requestedTimeoutMs =
        typeof spec.timeout_sec === "number" &&
        Number.isFinite(spec.timeout_sec) &&
        spec.timeout_sec > 0
          ? Math.floor(spec.timeout_sec * 1_000)
          : this.config.defaultTimeoutMs;
      const timeoutMs = Math.max(1_000, Math.min(requestedTimeoutMs, this.config.maxTimeoutMs));

      prepared.push({
        id: subagentId,
        role,
        title,
        prompt,
        workspaceMode,
        readOnly,
        ownedPaths: leasedPaths,
        modelTier,
        model: resolvedModel.model,
        effort: resolvedModel.effort,
        timeoutMs,
      });
    }

    const nowIso = new Date(this.now()).toISOString();
    let taskList = this.runsByTask.get(auth.taskId);
    if (!taskList) {
      taskList = [];
      this.runsByTask.set(auth.taskId, taskList);
    }

    const createdStates: InternalSubagentState[] = [];
    for (const item of prepared) {
      const run: TaskSubagentRun = {
        id: item.id,
        parentTaskId: auth.taskId,
        depth: 1,
        role: item.role,
        title: item.title,
        status: "queued",
        provider: auth.provider,
        model: item.model,
        modelTier: item.modelTier,
        workspaceMode: item.workspaceMode,
        readOnly: item.readOnly,
        ownedPaths: item.ownedPaths,
        currentStep: "待機中...",
        outputPreview: "",
        changedFiles: [],
        recentActivities: [],
        activityCount: 0,
        errorMessage: null,
        createdAt: nowIso,
        startedAt: null,
        finishedAt: null,
        updatedAt: nowIso,
      };
      const state: InternalSubagentState = {
        run,
        prompt: item.prompt,
        fullOutput: "",
        activities: [],
        cwd: auth.cwd,
        projectName: auth.projectName,
        effort: item.effort,
        timeoutMs: item.timeoutMs,
        beforeSnapshot: null,
        handle: null,
        overallTimer: null,
        inactivityTimer: null,
        outputDeltaBuffer: "",
        outputDeltaTimer: null,
        settled: false,
      };
      taskList.push(state);
      this.runsById.set(item.id, state);
      this.pendingQueue.push(item.id);
      createdStates.push(state);
    }

    // Immediately start as many as allowed (ALL of them when limits are null / unlimited!)
    this.drainQueue();

    const spawnedEntries: SpawnedSubagentEntry[] = createdStates.map((st) => ({
      subagent_id: st.run.id,
      role: st.run.role,
      title: st.run.title,
      status: st.run.status === "running" ? "running" : "queued",
      provider: st.run.provider,
      model: st.run.model,
      model_tier: st.run.modelTier,
      workspace_mode: st.run.workspaceMode,
      read_only: st.run.readOnly,
      owned_paths: [...st.run.ownedPaths],
    }));

    const modeSet = new Set(prepared.map((p) => p.workspaceMode));
    const spawnActivity: WorkerActivityEntry = {
      id: crypto.randomUUID(),
      kind: "system",
      title: `サブエージェント ${prepared.length} 体を起動 (${[...modeSet].join("/")})`,
      detail: prepared.map((p) => `• ${p.role} (${p.id}): ${p.title}`).join("\n"),
      timestamp: nowIso,
    };

    this.notifyTaskSubagentsChanged(auth.taskId, {
      persist: true,
      highSignalActivity: spawnActivity,
    });

    return {
      ok: true,
      subagents: spawnedEntries,
      budget: budgetEval.budget,
      ...(budgetEval.softWarning ? { budget_warning: budgetEval.softWarning } : {}),
    };
  }

  // MARK: - Concurrency Scheduling (Unlimited when limits are null)

  public getRunningCountGlobal(): number {
    let count = 0;
    for (const st of this.runsById.values()) {
      if (st.run.status === "running") count += 1;
    }
    return count;
  }

  public getRunningCountForTask(taskId: string): number {
    const list = this.runsByTask.get(taskId);
    if (!list) return 0;
    let count = 0;
    for (const st of list) {
      if (st.run.status === "running") count += 1;
    }
    return count;
  }

  private canStartSubagent(taskId: string): boolean {
    if (this.config.maxConcurrentGlobal !== null) {
      if (this.getRunningCountGlobal() >= this.config.maxConcurrentGlobal) {
        return false;
      }
    }
    if (this.config.maxConcurrentPerTask !== null) {
      if (this.getRunningCountForTask(taskId) >= this.config.maxConcurrentPerTask) {
        return false;
      }
    }
    return true;
  }

  private drainQueue(): void {
    let idx = 0;
    while (idx < this.pendingQueue.length) {
      const subId = this.pendingQueue[idx]!;
      const state = this.runsById.get(subId);
      if (!state || state.settled || state.run.status !== "queued") {
        this.pendingQueue.splice(idx, 1);
        continue;
      }
      if (!this.canStartSubagent(state.run.parentTaskId)) {
        idx += 1;
        continue;
      }
      this.pendingQueue.splice(idx, 1);
      this.startSubagentExecution(state);
    }
  }

  private startSubagentExecution(state: InternalSubagentState): void {
    if (state.settled) return;

    const startedAt = new Date(this.now()).toISOString();
    state.run.status = "running";
    state.run.startedAt = startedAt;
    state.run.updatedAt = startedAt;
    state.run.currentStep = `${state.run.role}: 実行開始...`;

    this.emitRealtimeEvent(state, "status");
    this.notifyTaskSubagentsChanged(state.run.parentTaskId, { persist: false });

    // Start overall & inactivity timers immediately
    this.armTimers(state);

    const systemInstructions = buildSubagentSystemInstructions({
      role: state.run.role,
      title: state.run.title,
      projectName: state.projectName,
      cwd: state.cwd,
      readOnly: state.run.readOnly,
      ownedPaths: state.run.ownedPaths,
    });

    void (async () => {
      try {
        state.beforeSnapshot = await this.snapshotWorkspace(state.cwd);
      } catch {
        state.beforeSnapshot = null;
      }

      if (state.settled) return;

      try {
        const handle = await this.host.executeSubagent(
          {
            subagentId: state.run.id,
            parentTaskId: state.run.parentTaskId,
            role: state.run.role,
            title: state.run.title,
            cwd: state.cwd,
            projectName: state.projectName,
            provider: state.run.provider,
            model: state.run.model,
            effort: state.effort,
            prompt: state.prompt,
            systemInstructions,
            readOnly: state.run.readOnly,
            ownedPaths: [...state.run.ownedPaths],
          },
          {
            onTextDelta: (delta) => this.handleTextDelta(state, delta),
            onStep: (step) => this.handleStepUpdate(state, step),
            onActivity: (act) => this.handleActivity(state, act),
            onComplete: (outcome) => {
              void this.finalizeSubagent(state, outcome);
            },
          },
        );
        if (state.settled) {
          void Promise.resolve(handle.cancel()).catch(() => {});
          return;
        }
        state.handle = handle;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        await this.finalizeSubagent(state, {
          ok: false,
          finalText: state.fullOutput,
          errorMessage: msg,
        });
      }
    })();
  }

  private armTimers(state: InternalSubagentState): void {
    this.clearTimers(state);
    state.overallTimer = setTimeout(() => {
      void this.handleTimeout(
        state,
        `Subagent exceeded execution timeout (${Math.round(state.timeoutMs / 1000)}s).`,
      );
    }, state.timeoutMs);

    this.resetInactivityTimer(state);
  }

  private resetInactivityTimer(state: InternalSubagentState): void {
    if (state.settled) return;
    if (state.inactivityTimer) {
      clearTimeout(state.inactivityTimer);
      state.inactivityTimer = null;
    }
    state.inactivityTimer = setTimeout(() => {
      void this.handleTimeout(
        state,
        `Subagent stalled with no activity for ${Math.round(this.config.inactivityTimeoutMs / 1000)}s.`,
      );
    }, this.config.inactivityTimeoutMs);
  }

  private clearTimers(state: InternalSubagentState): void {
    if (state.overallTimer) {
      clearTimeout(state.overallTimer);
      state.overallTimer = null;
    }
    if (state.inactivityTimer) {
      clearTimeout(state.inactivityTimer);
      state.inactivityTimer = null;
    }
    if (state.outputDeltaTimer) {
      clearTimeout(state.outputDeltaTimer);
      state.outputDeltaTimer = null;
    }
  }

  private flushPendingOutputDelta(
    state: InternalSubagentState,
    options?: { notifyTaskChanged?: boolean },
  ): void {
    if (state.outputDeltaTimer) {
      clearTimeout(state.outputDeltaTimer);
      state.outputDeltaTimer = null;
    }
    if (!state.outputDeltaBuffer) return;
    const outputDelta = state.outputDeltaBuffer;
    state.outputDeltaBuffer = "";
    this.emitRealtimeEvent(state, "output_delta", { outputDelta });
    if (options?.notifyTaskChanged) {
      this.notifyTaskSubagentsChanged(state.run.parentTaskId, { persist: false });
    }
  }

  private async handleTimeout(state: InternalSubagentState, reason: string): Promise<void> {
    if (state.settled) return;
    const handle = state.handle;
    state.handle = null;
    if (handle) {
      try {
        await Promise.resolve(handle.cancel());
      } catch {
        // ignore cancel errors on timeout
      }
    }
    await this.finalizeSubagent(
      state,
      {
        ok: false,
        finalText: state.fullOutput,
        errorMessage: reason,
      },
      "timed_out",
    );
  }

  private handleTextDelta(state: InternalSubagentState, delta: string): void {
    if (state.settled || !delta) return;
    this.resetInactivityTimer(state);
    state.fullOutput = (state.fullOutput + delta).slice(-MAX_SUBAGENT_FULL_OUTPUT_CHARS);
    state.run.outputPreview = buildOutputPreview(state.fullOutput);
    state.run.updatedAt = new Date(this.now()).toISOString();
    state.outputDeltaBuffer += delta;
    if (state.outputDeltaBuffer.length >= SUBAGENT_OUTPUT_DELTA_MAX_CHARS) {
      this.flushPendingOutputDelta(state, { notifyTaskChanged: true });
      return;
    }
    if (!state.outputDeltaTimer) {
      state.outputDeltaTimer = setTimeout(() => {
        state.outputDeltaTimer = null;
        if (state.settled) {
          state.outputDeltaBuffer = "";
          return;
        }
        this.flushPendingOutputDelta(state, { notifyTaskChanged: true });
      }, SUBAGENT_OUTPUT_DELTA_BATCH_MS);
      state.outputDeltaTimer.unref?.();
    }
  }

  private handleStepUpdate(state: InternalSubagentState, step: string): void {
    if (state.settled) return;
    this.resetInactivityTimer(state);
    this.flushPendingOutputDelta(state);
    state.run.currentStep = step;
    state.run.updatedAt = new Date(this.now()).toISOString();
    this.emitRealtimeEvent(state, "status");
    this.notifyTaskSubagentsChanged(state.run.parentTaskId, { persist: false });
  }

  private handleActivity(
    state: InternalSubagentState,
    input: { kind: WorkerActivityEntry["kind"]; title: string; detail?: string | null },
  ): void {
    if (state.settled) return;
    this.resetInactivityTimer(state);
    this.flushPendingOutputDelta(state);
    const nowIso = new Date(this.now()).toISOString();
    const entry: WorkerActivityEntry = {
      id: crypto.randomUUID(),
      kind: input.kind,
      title: input.title,
      detail: input.detail ?? null,
      timestamp: nowIso,
      subagentId: state.run.id,
      subagentLabel: state.run.role,
    };
    state.activities.push(entry);
    if (state.activities.length > MAX_SUBAGENT_FULL_ACTIVITIES) {
      state.activities = state.activities.slice(-MAX_SUBAGENT_FULL_ACTIVITIES);
    }
    state.run.activityCount += 1;
    state.run.recentActivities = state.activities.slice(-MAX_SUBAGENT_RECENT_ACTIVITIES);
    state.run.currentStep = input.title;
    state.run.updatedAt = nowIso;

    this.emitRealtimeEvent(state, "activity", { activity: entry });
    this.notifyTaskSubagentsChanged(state.run.parentTaskId, { persist: false });
  }

  private async finalizeSubagent(
    state: InternalSubagentState,
    outcome: SubagentExecutionOutcome,
    forcedStatus?: TaskSubagentStatus,
  ): Promise<void> {
    if (state.settled) return;
    state.settled = true;
    this.flushPendingOutputDelta(state);
    this.clearTimers(state);
    state.handle = null;

    // Release path leases immediately so subsequent subagents can use them
    this.leaseRegistry.release(state.run.parentTaskId, state.run.id);

    const finishedAt = new Date(this.now()).toISOString();
    if (outcome.finalText && outcome.finalText.length >= state.fullOutput.length) {
      state.fullOutput = outcome.finalText.slice(-MAX_SUBAGENT_FULL_OUTPUT_CHARS);
      state.run.outputPreview = buildOutputPreview(state.fullOutput);
    }

    let status: TaskSubagentStatus;
    if (forcedStatus) {
      status = forcedStatus;
    } else if (outcome.interrupted) {
      status = "cancelled";
    } else if (outcome.ok) {
      status = "completed";
    } else {
      status = "failed";
    }

    // Compute changed files and path ownership violations
    let changedFiles: string[] = [];
    try {
      changedFiles = await this.diffWorkspace(state.cwd, state.beforeSnapshot);
    } catch {
      changedFiles = [];
    }
    const violationPaths =
      state.run.workspaceMode === "shared"
        ? this.leaseRegistry.findViolations(state.run.ownedPaths, changedFiles, {
            readOnly: state.run.readOnly,
          })
        : [];

    // Compute and record usage
    if (outcome.usage) {
      const tokens = outcome.usage.tokens;
      const model = outcome.usage.model ?? state.run.model ?? state.run.provider;
      const hasExactCost =
        typeof outcome.usage.exactCostUsd === "number" &&
        Number.isFinite(outcome.usage.exactCostUsd) &&
        outcome.usage.exactCostUsd > 0;
      const costUsd = hasExactCost
        ? outcome.usage.exactCostUsd!
        : estimateUsageCostUsd(state.run.provider, model, tokens);
      const totalTokens =
        (tokens.inputTokens || 0) +
        (tokens.cachedInputTokens || 0) +
        (tokens.cacheCreationInputTokens || 0) +
        (tokens.outputTokens || 0);

      state.run.usage = {
        inputTokens: tokens.inputTokens || 0,
        cachedInputTokens: tokens.cachedInputTokens || 0,
        outputTokens: tokens.outputTokens || 0,
        costUsd,
        isEstimated: !hasExactCost,
      };

      const prevLocal = this.taskSubagentUsage.get(state.run.parentTaskId) ?? {
        costUsd: 0,
        tokens: 0,
      };
      this.taskSubagentUsage.set(state.run.parentTaskId, {
        costUsd: prevLocal.costUsd + costUsd,
        tokens: prevLocal.tokens + totalTokens,
      });

      this.host.onSubagentUsage?.({
        parentTaskId: state.run.parentTaskId,
        subagentId: state.run.id,
        provider: state.run.provider,
        model,
        projectName: state.projectName,
        tokens,
        exactCostUsd: outcome.usage.exactCostUsd,
      });
    }

    state.run.status = status;
    state.run.changedFiles = changedFiles;
    if (violationPaths.length > 0) {
      state.run.violationPaths = violationPaths;
    }
    state.run.errorMessage = status === "completed" ? null : outcome.errorMessage ?? null;
    state.run.finishedAt = finishedAt;
    state.run.updatedAt = finishedAt;
    state.run.currentStep =
      status === "completed"
        ? `完了 (${changedFiles.length} files)`
        : status === "timed_out"
          ? "タイムアウト"
          : status === "cancelled"
            ? "キャンセル"
            : "エラー終了";

    const durationSec =
      state.run.startedAt && state.run.finishedAt
        ? Math.max(
            0,
            Math.round((Date.parse(state.run.finishedAt) - Date.parse(state.run.startedAt)) / 1000),
          )
        : null;

    const detailLines: string[] = [];
    if (durationSec !== null) detailLines.push(`duration: ${durationSec}s`);
    if (changedFiles.length > 0) detailLines.push(`changed: ${changedFiles.join(", ")}`);
    if (violationPaths.length > 0) {
      detailLines.push(`WARNING outside owned_paths: ${violationPaths.join(", ")}`);
    }
    if (state.run.errorMessage) detailLines.push(`error: ${state.run.errorMessage}`);

    const highSignalActivity: WorkerActivityEntry = {
      id: crypto.randomUUID(),
      kind: status === "failed" || status === "timed_out" ? "error" : "system",
      title:
        status === "completed"
          ? `[Subagent: ${state.run.role}] 完了 (${changedFiles.length} files)`
          : `[Subagent: ${state.run.role}] ${status === "timed_out" ? "タイムアウト" : status === "cancelled" ? "停止" : "失敗"}`,
      detail: detailLines.length > 0 ? detailLines.join("\n") : null,
      timestamp: finishedAt,
      subagentId: state.run.id,
      subagentLabel: state.run.role,
    };

    // If task budget hard cap has now been exceeded, cancel remaining QUEUED subagents for this task
    const budgetEval = this.evaluateBudgetStatus(state.run.parentTaskId);
    if (budgetEval.hardCapExceeded) {
      this.cancelQueuedForTask(
        state.run.parentTaskId,
        budgetEval.hardCapReason ?? "Task budget hard cap exceeded",
      );
    }

    this.emitRealtimeEvent(state, "completed");
    this.notifyTaskSubagentsChanged(state.run.parentTaskId, {
      persist: true,
      highSignalActivity,
    });

    // Promote next queued subagents & wake waiters
    this.drainQueue();
    this.checkWaiters(state.run.parentTaskId);
  }

  private cancelQueuedForTask(taskId: string, reason: string): void {
    const list = this.runsByTask.get(taskId);
    if (!list) return;
    const nowIso = new Date(this.now()).toISOString();
    for (const st of list) {
      if (st.settled || st.run.status !== "queued") continue;
      st.settled = true;
      this.removeFromPendingQueue(st.run.id);
      this.leaseRegistry.release(taskId, st.run.id);
      st.run.status = "cancelled";
      st.run.errorMessage = reason;
      st.run.currentStep = "キャンセル";
      st.run.finishedAt = nowIso;
      st.run.updatedAt = nowIso;
      this.emitRealtimeEvent(st, "completed");
    }
  }

  private removeFromPendingQueue(subagentId: string): void {
    const idx = this.pendingQueue.indexOf(subagentId);
    if (idx !== -1) {
      this.pendingQueue.splice(idx, 1);
    }
  }

  // MARK: - Wait / Inspect / Cancel

  public async waitSubagents(
    taskId: string,
    options?: {
      subagentIds?: string[];
      mode?: "all" | "any";
      timeoutSec?: number;
    },
  ): Promise<WaitSubagentsResult> {
    const taskRuns = this.runsByTask.get(taskId) ?? [];
    const targetStates =
      options?.subagentIds && options.subagentIds.length > 0
        ? options.subagentIds
            .map((id) => this.runsById.get(id))
            .filter(
              (st): st is InternalSubagentState =>
                Boolean(st) && st!.run.parentTaskId === taskId,
            )
        : taskRuns;

    if (targetStates.length === 0) {
      return {
        ok: true,
        subagents: [],
        budget: this.getTaskBudgetInfo(taskId),
      };
    }

    const mode: "all" | "any" = options?.mode === "any" ? "any" : "all";
    const targetIds = new Set(targetStates.map((st) => st.run.id));

    const isSatisfied = (): boolean => {
      if (mode === "any") {
        return targetStates.some((st) => isSubagentTerminalStatus(st.run.status));
      }
      return targetStates.every((st) => isSubagentTerminalStatus(st.run.status));
    };

    let timedOutWaiting = false;
    if (!isSatisfied()) {
      const waitMs =
        typeof options?.timeoutSec === "number" &&
        Number.isFinite(options.timeoutSec) &&
        options.timeoutSec > 0
          ? Math.max(50, Math.floor(options.timeoutSec * 1_000))
          : this.config.defaultTimeoutMs;

      timedOutWaiting = await new Promise<boolean>((resolve) => {
        const waiter: PendingWaiter = {
          taskId,
          targetIds,
          mode,
          resolve: (didTimeout) => {
            if (waiter.timer) {
              clearTimeout(waiter.timer);
              waiter.timer = null;
            }
            this.waiters.delete(waiter);
            resolve(didTimeout);
          },
          timer: null,
        };
        waiter.timer = setTimeout(() => {
          waiter.resolve(true);
        }, waitMs);
        this.waiters.add(waiter);
      });
    }

    const items: WaitSubagentResultItem[] = targetStates.map((st) => {
      const durationMs =
        st.run.startedAt && st.run.finishedAt
          ? Math.max(0, Date.parse(st.run.finishedAt) - Date.parse(st.run.startedAt))
          : null;
      return {
        subagent_id: st.run.id,
        role: st.run.role,
        title: st.run.title,
        status: st.run.status,
        duration_ms: durationMs,
        changed_files: [...st.run.changedFiles],
        violation_paths: [...(st.run.violationPaths ?? [])],
        summary: st.fullOutput.slice(-4_000),
        error_message: st.run.errorMessage ?? null,
        usage: st.run.usage ? { ...st.run.usage } : null,
      };
    });

    const budgetEval = this.evaluateBudgetStatus(taskId);
    return {
      ok: true,
      ...(timedOutWaiting ? { timed_out_waiting: true } : {}),
      subagents: items,
      budget: budgetEval.budget,
      ...(budgetEval.softWarning ? { budget_warning: budgetEval.softWarning } : {}),
      ...(budgetEval.hardCapExceeded ? { budget_hard_cap_reached: true } : {}),
    };
  }

  private checkWaiters(taskId: string): void {
    for (const waiter of [...this.waiters]) {
      if (waiter.taskId !== taskId) continue;
      const states: InternalSubagentState[] = [];
      for (const id of waiter.targetIds) {
        const st = this.runsById.get(id);
        if (st) states.push(st);
      }
      const satisfied =
        waiter.mode === "any"
          ? states.some((st) => isSubagentTerminalStatus(st.run.status))
          : states.every((st) => isSubagentTerminalStatus(st.run.status));
      if (satisfied) {
        waiter.resolve(false);
      }
    }
  }

  public getSubagentsForTask(taskId: string): TaskSubagentRun[] {
    const list = this.runsByTask.get(taskId);
    if (!list) return [];
    return list.map((st) => cloneSubagentRun(st.run));
  }

  public getSubagentStatus(taskId: string, subagentId?: string): TaskSubagentRun[] {
    const list = this.runsByTask.get(taskId) ?? [];
    if (subagentId) {
      const match = list.find((st) => st.run.id === subagentId);
      return match ? [cloneSubagentRun(match.run)] : [];
    }
    return list.map((st) => cloneSubagentRun(st.run));
  }

  public getSubagentDetail(taskId: string, subagentId: string): TaskSubagentDetail | null {
    const state = this.runsById.get(subagentId);
    if (!state || state.run.parentTaskId !== taskId) return null;
    return {
      ...cloneSubagentRun(state.run),
      prompt: state.prompt,
      fullOutput: state.fullOutput,
      activities: state.activities.map((a) => ({ ...a })),
    };
  }

  public async cancelSubagent(
    taskId: string,
    subagentId: string,
    reason = "Cancelled",
  ): Promise<{ ok: boolean; error?: string }> {
    const state = this.runsById.get(subagentId);
    if (!state || state.run.parentTaskId !== taskId) {
      return { ok: false, error: `Subagent "${subagentId}" not found for task "${taskId}".` };
    }
    if (state.settled || isSubagentTerminalStatus(state.run.status)) {
      return { ok: true };
    }

    this.removeFromPendingQueue(subagentId);
    const handle = state.handle;
    state.handle = null;
    if (handle) {
      try {
        await Promise.resolve(handle.cancel());
      } catch {
        // ignore cancel errors
      }
    }

    await this.finalizeSubagent(
      state,
      {
        ok: false,
        finalText: state.fullOutput,
        errorMessage: reason,
        interrupted: true,
      },
      "cancelled",
    );
    return { ok: true };
  }

  public async cancelAllForTask(
    taskId: string,
    reason = "Parent task stopped or interrupted",
  ): Promise<void> {
    this.revokeWorkerTokensForTask(taskId);
    const list = this.runsByTask.get(taskId) ?? [];
    const active = list.filter((st) => !st.settled && !isSubagentTerminalStatus(st.run.status));
    await Promise.all(
      active.map((st) => this.cancelSubagent(taskId, st.run.id, reason)),
    );
    this.leaseRegistry.releaseAllForTask(taskId);

    // Wake any remaining waiters for this task so parent never hangs
    for (const waiter of [...this.waiters]) {
      if (waiter.taskId === taskId) {
        waiter.resolve(false);
      }
    }
  }

  public async cancelAll(reason = "Conductor shutting down"): Promise<void> {
    const taskIds = [...this.runsByTask.keys()];
    await Promise.all(taskIds.map((id) => this.cancelAllForTask(id, reason)));
    this.tokens.clear();
  }

  public clearTask(taskId: string): void {
    this.revokeWorkerTokensForTask(taskId);
    this.leaseRegistry.releaseAllForTask(taskId);
    const list = this.runsByTask.get(taskId);
    if (list) {
      for (const st of list) {
        this.clearTimers(st);
        st.outputDeltaBuffer = "";
        this.removeFromPendingQueue(st.run.id);
        this.runsById.delete(st.run.id);
      }
      this.runsByTask.delete(taskId);
    }
    this.taskSubagentUsage.delete(taskId);
  }

  // MARK: - Event Emission

  private emitRealtimeEvent(
    state: InternalSubagentState,
    kind: SubagentRealtimeEvent["kind"],
    extra?: { activity?: WorkerActivityEntry; outputDelta?: string },
  ): void {
    if (kind !== "output_delta" && state.outputDeltaBuffer) {
      this.flushPendingOutputDelta(state);
    }
    this.host.onSubagentEvent?.({
      taskId: state.run.parentTaskId,
      subagentId: state.run.id,
      kind,
      run: cloneSubagentRun(state.run),
      ...(extra?.activity ? { activity: { ...extra.activity } } : {}),
      ...(extra?.outputDelta ? { outputDelta: extra.outputDelta } : {}),
      timestamp: new Date(this.now()).toISOString(),
    });
  }

  private notifyTaskSubagentsChanged(
    taskId: string,
    options: { persist: boolean; highSignalActivity?: WorkerActivityEntry },
  ): void {
    const runs = this.getSubagentsForTask(taskId);
    const summary = computeTaskSubagentSummary(runs);
    this.host.onTaskSubagentsChanged?.({
      taskId,
      subagents: runs,
      summary,
      persist: options.persist,
      ...(options.highSignalActivity ? { highSignalActivity: options.highSignalActivity } : {}),
    });
  }
}
