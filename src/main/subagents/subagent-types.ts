import type {
  AgentProvider,
  SubagentGuardrailConfig,
  SubagentModelTier,
  SubagentRealtimeEvent,
  SubagentWorkspaceMode,
  TaskSubagentDetail,
  TaskSubagentRun,
  TaskSubagentStatus,
  TaskSubagentSummaryCounts,
  TaskSubagentUsageSummary,
  TokenUsage,
  WorkerActivityEntry,
} from "../../shared/types.js";

export type {
  AgentProvider,
  SubagentGuardrailConfig,
  SubagentModelTier,
  SubagentRealtimeEvent,
  SubagentWorkspaceMode,
  TaskSubagentDetail,
  TaskSubagentRun,
  TaskSubagentStatus,
  TaskSubagentSummaryCounts,
  TaskSubagentUsageSummary,
  TokenUsage,
  WorkerActivityEntry,
};

/**
 * Default subagent guardrail configuration.
 * Concurrency limits and budget/token caps are ALL `null` (unlimited) by default
 * so parent workers can utilize full hardware and model capacity unless the user
 * explicitly configures limits in Settings.
 */
export const DEFAULT_SUBAGENT_GUARDRAIL_CONFIG: SubagentGuardrailConfig = {
  enabled: true,
  maxConcurrentPerTask: null,
  maxConcurrentGlobal: null,
  maxTotalSpawnsPerTask: null,
  maxNestingDepth: 1,
  inactivityTimeoutMs: 300_000,
  taskBudgetSoftWarnUsd: null,
  taskBudgetHardCapUsd: null,
  taskTokenHardCap: null,
  defaultModelTier: "balanced",
};

/** Default timeout for a single `wait_subagents` call when `timeout_sec` is omitted (does not cancel subagents). */
export const DEFAULT_SUBAGENT_WAIT_TIMEOUT_MS = 600_000;

export const MAX_SUBAGENT_OUTPUT_PREVIEW_CHARS = 1_000;
export const MAX_SUBAGENT_RECENT_ACTIVITIES = 10;
export const MAX_SUBAGENT_FULL_ACTIVITIES = 500;
export const MAX_SUBAGENT_FULL_OUTPUT_CHARS = 200_000;

const TERMINAL_STATUSES: ReadonlySet<TaskSubagentStatus> = new Set([
  "completed",
  "failed",
  "cancelled",
  "timed_out",
  "interrupted",
]);

export function isSubagentTerminalStatus(status: TaskSubagentStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

function normalizeOptionalPositiveInt(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.floor(num);
}

function normalizeOptionalPositiveFloat(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.round(num * 10_000) / 10_000;
}

function normalizePositiveMs(value: unknown, fallback: number, minMs = 1_000): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < minMs) {
    return fallback;
  }
  return Math.floor(value);
}

function normalizeModelTier(value: unknown, fallback: SubagentModelTier): SubagentModelTier {
  if (value === "inherit" || value === "strong" || value === "balanced" || value === "fast") {
    return value;
  }
  return fallback;
}

export function normalizeSubagentGuardrailConfig(
  raw: unknown,
  base: SubagentGuardrailConfig = DEFAULT_SUBAGENT_GUARDRAIL_CONFIG,
): SubagentGuardrailConfig {
  const rec =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};

  const inactivityTimeoutMs = normalizePositiveMs(
    rec.inactivityTimeoutMs,
    base.inactivityTimeoutMs,
    1_000,
  );

  return {
    enabled: typeof rec.enabled === "boolean" ? rec.enabled : base.enabled,
    maxConcurrentPerTask:
      "maxConcurrentPerTask" in rec
        ? normalizeOptionalPositiveInt(rec.maxConcurrentPerTask)
        : base.maxConcurrentPerTask,
    maxConcurrentGlobal:
      "maxConcurrentGlobal" in rec
        ? normalizeOptionalPositiveInt(rec.maxConcurrentGlobal)
        : base.maxConcurrentGlobal,
    maxTotalSpawnsPerTask:
      "maxTotalSpawnsPerTask" in rec
        ? normalizeOptionalPositiveInt(rec.maxTotalSpawnsPerTask)
        : base.maxTotalSpawnsPerTask,
    maxNestingDepth: 1,
    inactivityTimeoutMs,
    taskBudgetSoftWarnUsd:
      "taskBudgetSoftWarnUsd" in rec
        ? normalizeOptionalPositiveFloat(rec.taskBudgetSoftWarnUsd)
        : base.taskBudgetSoftWarnUsd,
    taskBudgetHardCapUsd:
      "taskBudgetHardCapUsd" in rec
        ? normalizeOptionalPositiveFloat(rec.taskBudgetHardCapUsd)
        : base.taskBudgetHardCapUsd,
    taskTokenHardCap:
      "taskTokenHardCap" in rec
        ? normalizeOptionalPositiveInt(rec.taskTokenHardCap)
        : base.taskTokenHardCap,
    defaultModelTier: normalizeModelTier(rec.defaultModelTier, base.defaultModelTier),
  };
}

export function computeTaskSubagentSummary(
  runs: readonly TaskSubagentRun[],
): TaskSubagentSummaryCounts {
  let queued = 0;
  let running = 0;
  let completed = 0;
  let failed = 0;
  let totalCostUsd = 0;
  let totalTokens = 0;

  for (const run of runs) {
    if (run.status === "queued") queued += 1;
    else if (run.status === "running") running += 1;
    else if (run.status === "completed") completed += 1;
    else failed += 1; // failed | cancelled | timed_out | interrupted

    if (run.usage) {
      totalCostUsd += Number.isFinite(run.usage.costUsd) ? run.usage.costUsd : 0;
      totalTokens +=
        (run.usage.inputTokens || 0) +
        (run.usage.cachedInputTokens || 0) +
        (run.usage.outputTokens || 0);
    }
  }

  return {
    total: runs.length,
    queued,
    running,
    completed,
    failed,
    totalCostUsd: Math.round(totalCostUsd * 1_000_000) / 1_000_000,
    totalTokens,
  };
}

export interface WorkerSessionTokenInfo {
  token: string;
  taskId: string;
  generation: number;
  depth: 0;
  cwd: string;
  projectName: string;
  provider: AgentProvider;
  model: string | null;
  effort: string | null;
  issuedAt: number;
}

export interface SpawnSubagentSpec {
  role: string;
  title: string;
  prompt: string;
  workspace_mode?: SubagentWorkspaceMode;
  owned_paths?: string[];
  read_only?: boolean;
  model_tier?: SubagentModelTier;
  /**
   * @deprecated Ignored (no-op). Retained for backward compatibility; subagents have no fixed
   * overall execution time limit and are monitored solely by `inactivityTimeoutMs`.
   */
  timeout_sec?: number;
}

export interface SpawnedSubagentEntry {
  subagent_id: string;
  role: string;
  title: string;
  status: "running" | "queued";
  provider: AgentProvider;
  model: string | null;
  model_tier: SubagentModelTier;
  workspace_mode: SubagentWorkspaceMode;
  read_only: boolean;
  owned_paths: string[];
}

export interface TaskRemainingBudgetInfo {
  spent_usd: number;
  spent_tokens: number;
  soft_warn_usd: number | null;
  hard_cap_usd: number | null;
  token_hard_cap: number | null;
  remaining_usd: number | null;
  remaining_tokens: number | null;
}

export interface SpawnSubagentsResult {
  ok: boolean;
  error?: string;
  code?:
    | "disabled"
    | "unauthorized"
    | "nesting_forbidden"
    | "invalid_input"
    | "spawn_limit_exceeded"
    | "budget_hard_cap"
    | "path_conflict";
  subagents?: SpawnedSubagentEntry[];
  conflicts?: Array<{
    requestedPath: string;
    existingPath: string;
    ownerSubagentId: string;
    ownerLabel: string;
  }>;
  budget?: TaskRemainingBudgetInfo;
  budget_warning?: string;
}

export interface WaitSubagentResultItem {
  subagent_id: string;
  role: string;
  title: string;
  status: TaskSubagentStatus;
  duration_ms: number | null;
  changed_files: string[];
  violation_paths: string[];
  summary: string;
  error_message: string | null;
  usage: TaskSubagentUsageSummary | null;
}

export interface WaitSubagentsResult {
  ok: boolean;
  error?: string;
  timed_out_waiting?: boolean;
  subagents: WaitSubagentResultItem[];
  budget?: TaskRemainingBudgetInfo;
  budget_warning?: string;
  budget_hard_cap_reached?: boolean;
}

export interface SubagentExecutionRequest {
  subagentId: string;
  parentTaskId: string;
  role: string;
  title: string;
  cwd: string;
  projectName: string;
  provider: AgentProvider;
  model: string | null;
  effort: string | null;
  prompt: string;
  systemInstructions: string;
  readOnly: boolean;
  ownedPaths: string[];
}

export interface SubagentExecutionOutcome {
  ok: boolean;
  finalText: string;
  errorMessage?: string;
  interrupted?: boolean;
  usage?: {
    tokens: TokenUsage;
    exactCostUsd?: number | null;
    model?: string | null;
  };
}

export interface SubagentExecutionCallbacks {
  onTextDelta?: (delta: string) => void;
  onStep?: (step: string) => void;
  onActivity?: (activity: {
    kind: WorkerActivityEntry["kind"];
    title: string;
    detail?: string | null;
  }) => void;
  onComplete: (outcome: SubagentExecutionOutcome) => void;
}

export interface SubagentExecutionHandle {
  cancel(): void | Promise<void>;
}

export type SubagentExecutor = (
  request: SubagentExecutionRequest,
  callbacks: SubagentExecutionCallbacks,
) => SubagentExecutionHandle | Promise<SubagentExecutionHandle>;

export interface WorkspaceFileSnapshot {
  entries: Map<string, string>;
}

export type WorkspaceSnapshotter = (cwd: string) => Promise<WorkspaceFileSnapshot | null>;
export type WorkspaceDiffComputer = (
  cwd: string,
  before: WorkspaceFileSnapshot | null,
) => Promise<string[]>;
