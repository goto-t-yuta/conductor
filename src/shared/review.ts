import type { AgentProvider, TaskSubagentUsageSummary } from "./types.js";

export type TaskReviewStatus =
  | "idle"
  | "running"
  | "fixing"
  | "approved"
  | "changes_requested"
  | "escalated"
  | "error"
  | "skipped";

export type ReviewExecutionMode = "auto" | "verify_only" | "read_only";
export type ResolvedReviewExecutionMode = "verify_only" | "read_only";

export type ReviewVerificationMethod =
  | "static_analysis"
  | "repro_execution"
  | "targeted_test"
  | "browser_runtime";

export type ReviewModelStrategy =
  | "fixed"
  | "cross_provider_auto"
  | "same_provider_fresh";

export type ReviewLandGatePolicy = "off" | "warn" | "block_on_blocker";
export type ReviewErrorPolicy = "block_autoland" | "warn_and_continue";

export interface DeterministicCheckResult {
  command: string;
  exitCode: number;
  durationMs: number;
  passed: boolean;
  outputTail: string;
}

export type TestTamperingSignalKind =
  | "test_deleted"
  | "test_skipped"
  | "assertions_reduced"
  | "assertion_weakened"
  | "mock_inflated";

export interface TestTamperingSignal {
  kind: TestTamperingSignalKind;
  file: string;
  detail: string;
}

export interface VerificationReceipt {
  treeHash: string;
  headCommit: string | null;
  source: "conductor_harness" | "ci_check";
  cacheHit: boolean;
  passed: boolean;
  checks: DeterministicCheckResult[];
  tamperingSignals: TestTamperingSignal[];
  executedAt: string;
}

export type ReviewFindingSeverity = "blocker" | "warning" | "nit";
export type ReviewFindingConfidence = "high" | "medium" | "low";

export type ReviewFindingCategory =
  | "bug"
  | "security"
  | "spec_gap"
  | "edge_case"
  | "concurrency"
  | "performance"
  | "test_gap"
  | "test_tampering"
  | "ui_regression"
  | "maintainability";

export interface ReviewFinding {
  id: string;
  severity: ReviewFindingSeverity;
  downgradedFromBlocker?: boolean;
  category: ReviewFindingCategory;
  confidence: ReviewFindingConfidence;
  file: string;
  startLine: number | null;
  endLine: number | null;
  title: string;
  description: string;
  evidence: string;
  verificationMethod: ReviewVerificationMethod;
  verifiedByExecution: boolean;
  reproCommand?: string | null;
  artifactPaths?: string[];
  suggestedFix?: string | null;
  ruleRef?: string | null;
  dismissed?: boolean;
  dismissReason?: string | null;
  dismissedAt?: string | null;
  resolvedInRound?: number | null;
}

export type TaskReviewTrigger =
  | "auto_post_worker"
  | "auto_post_fix"
  | "auto_post_conflict"
  | "manual_ui"
  | "manual_mcp";

export type TaskReviewRoundStatus =
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "timed_out";

export type TaskReviewEscalationReason =
  | "max_iterations"
  | "stalled" // legacy: retained for backward compatibility with persisted tasks
  | "error"
  | "auto_fix_disabled"
  | "gate_failed";

export interface TaskReviewRoundCounts {
  blocker: number;
  warning: number;
  nit: number;
  dismissedBlocker: number;
  verifiedByExecution: number;
}

export interface TaskReviewRound {
  round: number;
  trigger: TaskReviewTrigger;
  status: TaskReviewRoundStatus;
  executionMode: ResolvedReviewExecutionMode;
  browserVerificationUsed: boolean;
  ephemeralWorktreeUsed: boolean;
  verificationReceipt?: VerificationReceipt | null;
  verdict: "approve" | "request_changes" | null;
  provider: AgentProvider;
  model: string | null;
  effort: string | null;
  crossModel: boolean;
  fallbackReason?: string | null;
  baseCommit: string | null;
  reviewedCommit: string | null;
  summary: string;
  checkedCriteria: string[];
  findings: ReviewFinding[];
  counts: TaskReviewRoundCounts;
  violationPaths?: string[];
  usage?: TaskSubagentUsageSummary;
  errorMessage?: string | null;
  startedAt: string;
  finishedAt?: string | null;
}

export interface TaskReviewSummary {
  status: TaskReviewStatus;
  latestRound: number;
  latestExecutionMode?: ResolvedReviewExecutionMode | null;
  lastReceiptPassed?: boolean | null;
  lastReceiptCacheHit?: boolean | null;
  tamperingSignalCount?: number;
  fixIterationsUsed: number;
  maxFixIterations: number;
  activeBlockerCount: number;
  warningCount: number;
  nitCount: number;
  lastVerdict: "approve" | "request_changes" | null;
  lastReviewerProvider?: AgentProvider | null;
  lastReviewerModel?: string | null;
  lastReviewedCommit?: string | null;
  escalationReason?: TaskReviewEscalationReason | null;
  updatedAt: string;
}

export interface CodeReviewConfig {
  enabled: boolean;
  autoReviewOnComplete: boolean;
  executionMode: ReviewExecutionMode;
  enableBrowserVerification: boolean;
  useEphemeralVerifyWorktree: boolean;
  verifyCommands: string[];
  reviewAfterConflictResolve: boolean;
  skipDocsOnly: boolean;
  modelStrategy: ReviewModelStrategy;
  crossProviderPriority: AgentProvider[];
  reviewerProvider: AgentProvider | null;
  reviewerModel: string | null;
  reviewerEffort: string | null;
  autoFixBlockers: boolean;
  maxFixIterations: number;
  landGatePolicy: ReviewLandGatePolicy;
  onReviewError: ReviewErrorPolicy;
  inactivityTimeoutMs: number;
  customInstructions?: string | null;
}

export interface RunTaskReviewOptions {
  provider?: AgentProvider;
  model?: string | null;
  effort?: string | null;
  mode?: ReviewExecutionMode;
  verifyUi?: boolean;
  focus?: string | null;
  autoFix?: boolean;
  trigger?: TaskReviewTrigger;
}

export interface ApplyReviewFixesOptions {
  findingIds?: string[];
  extraInstruction?: string | null;
}

export const DEFAULT_CODE_REVIEW_CONFIG: CodeReviewConfig = {
  enabled: false,
  autoReviewOnComplete: false,
  executionMode: "auto",
  enableBrowserVerification: true,
  useEphemeralVerifyWorktree: false,
  verifyCommands: [],
  reviewAfterConflictResolve: true,
  skipDocsOnly: false,
  modelStrategy: "cross_provider_auto",
  crossProviderPriority: ["claude", "codex", "agy"],
  reviewerProvider: null,
  reviewerModel: null,
  reviewerEffort: "high",
  autoFixBlockers: true,
  maxFixIterations: 2,
  landGatePolicy: "warn",
  onReviewError: "warn_and_continue",
  inactivityTimeoutMs: 600_000,
  customInstructions: null,
};

const VALID_PROVIDERS: ReadonlySet<AgentProvider> = new Set(["codex", "agy", "claude"]);
const VALID_EXECUTION_MODES: ReadonlySet<ReviewExecutionMode> = new Set([
  "auto",
  "verify_only",
  "read_only",
]);
const VALID_MODEL_STRATEGIES: ReadonlySet<ReviewModelStrategy> = new Set([
  "fixed",
  "cross_provider_auto",
  "same_provider_fresh",
]);
const VALID_LAND_GATE_POLICIES: ReadonlySet<ReviewLandGatePolicy> = new Set([
  "off",
  "warn",
  "block_on_blocker",
]);
const VALID_ERROR_POLICIES: ReadonlySet<ReviewErrorPolicy> = new Set([
  "block_autoland",
  "warn_and_continue",
]);

function normalizeProviderList(value: unknown, fallback: readonly AgentProvider[]): AgentProvider[] {
  if (!Array.isArray(value)) return [...fallback];
  const seen = new Set<AgentProvider>();
  const out: AgentProvider[] = [];
  for (const item of value) {
    if (typeof item === "string" && VALID_PROVIDERS.has(item as AgentProvider)) {
      const p = item as AgentProvider;
      if (!seen.has(p)) {
        seen.add(p);
        out.push(p);
      }
    }
  }
  for (const p of fallback) {
    if (!seen.has(p)) out.push(p);
  }
  return out;
}

function normalizeVerifyCommands(value: unknown, fallback: readonly string[]): string[] {
  if (!Array.isArray(value)) return [...fallback];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed && !out.includes(trimmed)) {
      out.push(trimmed.slice(0, 400));
    }
    if (out.length >= 12) break;
  }
  return out;
}

export function normalizeCodeReviewConfig(
  raw: unknown,
  base: CodeReviewConfig = DEFAULT_CODE_REVIEW_CONFIG,
): CodeReviewConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ...base,
      verifyCommands: [...base.verifyCommands],
      crossProviderPriority: [...base.crossProviderPriority],
    };
  }
  const obj = raw as Record<string, unknown>;

  const baseMaxFix =
    typeof base.maxFixIterations === "number" && Number.isFinite(base.maxFixIterations)
      ? Math.max(0, Math.round(base.maxFixIterations))
      : DEFAULT_CODE_REVIEW_CONFIG.maxFixIterations;
  const maxFixRaw =
    typeof obj.maxFixIterations === "number" && Number.isFinite(obj.maxFixIterations)
      ? Math.round(obj.maxFixIterations)
      : baseMaxFix;
  const maxFixIterations = Math.max(0, maxFixRaw);

  const baseTimeout =
    typeof base.inactivityTimeoutMs === "number" && Number.isFinite(base.inactivityTimeoutMs)
      ? Math.round(base.inactivityTimeoutMs)
      : DEFAULT_CODE_REVIEW_CONFIG.inactivityTimeoutMs;
  const timeoutRaw =
    typeof obj.inactivityTimeoutMs === "number" && Number.isFinite(obj.inactivityTimeoutMs)
      ? Math.round(obj.inactivityTimeoutMs)
      : baseTimeout;
  const inactivityTimeoutMs = Math.max(30_000, Math.min(1_800_000, timeoutRaw));

  const reviewerProvider =
    obj.reviewerProvider === null
      ? null
      : typeof obj.reviewerProvider === "string" &&
          VALID_PROVIDERS.has(obj.reviewerProvider as AgentProvider)
        ? (obj.reviewerProvider as AgentProvider)
        : base.reviewerProvider;

  const reviewerModel =
    obj.reviewerModel === null
      ? null
      : typeof obj.reviewerModel === "string"
        ? obj.reviewerModel.trim() || null
        : base.reviewerModel;

  const reviewerEffort =
    obj.reviewerEffort === null
      ? null
      : typeof obj.reviewerEffort === "string"
        ? obj.reviewerEffort.trim() || null
        : base.reviewerEffort;

  const customInstructions =
    obj.customInstructions === null
      ? null
      : typeof obj.customInstructions === "string"
        ? obj.customInstructions.trim().slice(0, 2_000) || null
        : base.customInstructions ?? null;

  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : base.enabled,
    autoReviewOnComplete:
      typeof obj.autoReviewOnComplete === "boolean"
        ? obj.autoReviewOnComplete
        : base.autoReviewOnComplete,
    executionMode:
      typeof obj.executionMode === "string" &&
      VALID_EXECUTION_MODES.has(obj.executionMode as ReviewExecutionMode)
        ? (obj.executionMode as ReviewExecutionMode)
        : base.executionMode,
    enableBrowserVerification:
      typeof obj.enableBrowserVerification === "boolean"
        ? obj.enableBrowserVerification
        : base.enableBrowserVerification,
    useEphemeralVerifyWorktree:
      typeof obj.useEphemeralVerifyWorktree === "boolean"
        ? obj.useEphemeralVerifyWorktree
        : base.useEphemeralVerifyWorktree,
    verifyCommands:
      "verifyCommands" in obj
        ? normalizeVerifyCommands(obj.verifyCommands, base.verifyCommands)
        : [...base.verifyCommands],
    reviewAfterConflictResolve:
      typeof obj.reviewAfterConflictResolve === "boolean"
        ? obj.reviewAfterConflictResolve
        : base.reviewAfterConflictResolve,
    skipDocsOnly:
      typeof obj.skipDocsOnly === "boolean" ? obj.skipDocsOnly : base.skipDocsOnly,
    modelStrategy:
      typeof obj.modelStrategy === "string" &&
      VALID_MODEL_STRATEGIES.has(obj.modelStrategy as ReviewModelStrategy)
        ? (obj.modelStrategy as ReviewModelStrategy)
        : base.modelStrategy,
    crossProviderPriority:
      "crossProviderPriority" in obj
        ? normalizeProviderList(obj.crossProviderPriority, base.crossProviderPriority)
        : [...base.crossProviderPriority],
    reviewerProvider,
    reviewerModel,
    reviewerEffort,
    autoFixBlockers:
      typeof obj.autoFixBlockers === "boolean" ? obj.autoFixBlockers : base.autoFixBlockers,
    maxFixIterations,
    landGatePolicy:
      typeof obj.landGatePolicy === "string" &&
      VALID_LAND_GATE_POLICIES.has(obj.landGatePolicy as ReviewLandGatePolicy)
        ? (obj.landGatePolicy as ReviewLandGatePolicy)
        : base.landGatePolicy,
    onReviewError:
      typeof obj.onReviewError === "string" &&
      VALID_ERROR_POLICIES.has(obj.onReviewError as ReviewErrorPolicy)
        ? (obj.onReviewError as ReviewErrorPolicy)
        : base.onReviewError,
    inactivityTimeoutMs,
    customInstructions,
  };
}

export function normalizeProjectReviewConfigPatch(
  raw: unknown,
): Partial<CodeReviewConfig> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const patch: Partial<CodeReviewConfig> = {};

  if (typeof obj.enabled === "boolean") patch.enabled = obj.enabled;
  if (typeof obj.autoReviewOnComplete === "boolean") {
    patch.autoReviewOnComplete = obj.autoReviewOnComplete;
  }
  if (
    typeof obj.executionMode === "string" &&
    VALID_EXECUTION_MODES.has(obj.executionMode as ReviewExecutionMode)
  ) {
    patch.executionMode = obj.executionMode as ReviewExecutionMode;
  }
  if (typeof obj.enableBrowserVerification === "boolean") {
    patch.enableBrowserVerification = obj.enableBrowserVerification;
  }
  if (typeof obj.useEphemeralVerifyWorktree === "boolean") {
    patch.useEphemeralVerifyWorktree = obj.useEphemeralVerifyWorktree;
  }
  if (Array.isArray(obj.verifyCommands)) {
    patch.verifyCommands = normalizeVerifyCommands(obj.verifyCommands, []);
  }
  if (typeof obj.reviewAfterConflictResolve === "boolean") {
    patch.reviewAfterConflictResolve = obj.reviewAfterConflictResolve;
  }
  if (typeof obj.skipDocsOnly === "boolean") patch.skipDocsOnly = obj.skipDocsOnly;
  if (
    typeof obj.modelStrategy === "string" &&
    VALID_MODEL_STRATEGIES.has(obj.modelStrategy as ReviewModelStrategy)
  ) {
    patch.modelStrategy = obj.modelStrategy as ReviewModelStrategy;
  }
  if (Array.isArray(obj.crossProviderPriority)) {
    patch.crossProviderPriority = normalizeProviderList(
      obj.crossProviderPriority,
      DEFAULT_CODE_REVIEW_CONFIG.crossProviderPriority,
    );
  }
  if (
    obj.reviewerProvider === null ||
    (typeof obj.reviewerProvider === "string" &&
      VALID_PROVIDERS.has(obj.reviewerProvider as AgentProvider))
  ) {
    patch.reviewerProvider = obj.reviewerProvider as AgentProvider | null;
  }
  if (obj.reviewerModel === null || typeof obj.reviewerModel === "string") {
    patch.reviewerModel =
      typeof obj.reviewerModel === "string" ? obj.reviewerModel.trim() || null : null;
  }
  if (obj.reviewerEffort === null || typeof obj.reviewerEffort === "string") {
    patch.reviewerEffort =
      typeof obj.reviewerEffort === "string" ? obj.reviewerEffort.trim() || null : null;
  }
  if (typeof obj.autoFixBlockers === "boolean") patch.autoFixBlockers = obj.autoFixBlockers;
  if (typeof obj.maxFixIterations === "number" && Number.isFinite(obj.maxFixIterations)) {
    patch.maxFixIterations = Math.max(0, Math.round(obj.maxFixIterations));
  }
  if (
    typeof obj.landGatePolicy === "string" &&
    VALID_LAND_GATE_POLICIES.has(obj.landGatePolicy as ReviewLandGatePolicy)
  ) {
    patch.landGatePolicy = obj.landGatePolicy as ReviewLandGatePolicy;
  }
  if (
    typeof obj.onReviewError === "string" &&
    VALID_ERROR_POLICIES.has(obj.onReviewError as ReviewErrorPolicy)
  ) {
    patch.onReviewError = obj.onReviewError as ReviewErrorPolicy;
  }
  if (typeof obj.inactivityTimeoutMs === "number" && Number.isFinite(obj.inactivityTimeoutMs)) {
    patch.inactivityTimeoutMs = Math.max(
      30_000,
      Math.min(1_800_000, Math.round(obj.inactivityTimeoutMs)),
    );
  }
  if (obj.customInstructions === null || typeof obj.customInstructions === "string") {
    patch.customInstructions =
      typeof obj.customInstructions === "string"
        ? obj.customInstructions.trim().slice(0, 2_000) || null
        : null;
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

/**
 * Resolves the effective CodeReviewConfig using the 3-tier hierarchy:
 * runtime override > project UI config > .conductor.json review config > global config.
 */
export function mergeEffectiveCodeReviewConfig(options: {
  globalConfig: CodeReviewConfig;
  fileConfig?: Partial<CodeReviewConfig> | null;
  projectConfig?: Partial<CodeReviewConfig> | null;
  runtimeOverride?: Partial<CodeReviewConfig> | null;
}): CodeReviewConfig {
  let merged = normalizeCodeReviewConfig(options.globalConfig);
  if (options.fileConfig) {
    merged = normalizeCodeReviewConfig(options.fileConfig, merged);
  }
  if (options.projectConfig) {
    merged = normalizeCodeReviewConfig(options.projectConfig, merged);
  }
  if (options.runtimeOverride) {
    merged = normalizeCodeReviewConfig(options.runtimeOverride, merged);
  }
  return merged;
}

export function recomputeReviewRoundCounts(findings: readonly ReviewFinding[]): TaskReviewRoundCounts {
  let blocker = 0;
  let warning = 0;
  let nit = 0;
  let dismissedBlocker = 0;
  let verifiedByExecution = 0;

  for (const f of findings) {
    if (f.verifiedByExecution) {
      verifiedByExecution += 1;
    }
    if (f.severity === "blocker") {
      if (f.dismissed) {
        dismissedBlocker += 1;
      } else {
        blocker += 1;
      }
    } else if (f.severity === "warning") {
      if (!f.dismissed) warning += 1;
    } else if (f.severity === "nit") {
      if (!f.dismissed) nit += 1;
    }
  }

  return { blocker, warning, nit, dismissedBlocker, verifiedByExecution };
}

export function buildReviewSummaryFromRound(options: {
  status: TaskReviewStatus;
  round: TaskReviewRound;
  fixIterationsUsed: number;
  maxFixIterations: number;
  escalationReason?: TaskReviewEscalationReason | null;
  updatedAt?: string;
}): TaskReviewSummary {
  const { round } = options;
  const counts = recomputeReviewRoundCounts(round.findings);
  return {
    status: options.status,
    latestRound: round.round,
    latestExecutionMode: round.executionMode,
    lastReceiptPassed: round.verificationReceipt ? round.verificationReceipt.passed : null,
    lastReceiptCacheHit: round.verificationReceipt ? round.verificationReceipt.cacheHit : null,
    tamperingSignalCount: round.verificationReceipt?.tamperingSignals.length ?? 0,
    fixIterationsUsed: options.fixIterationsUsed,
    maxFixIterations: options.maxFixIterations,
    activeBlockerCount: counts.blocker,
    warningCount: counts.warning,
    nitCount: counts.nit,
    lastVerdict: round.verdict,
    lastReviewerProvider: round.provider,
    lastReviewerModel: round.model,
    lastReviewedCommit: round.reviewedCommit,
    escalationReason: options.escalationReason ?? null,
    updatedAt: options.updatedAt ?? new Date().toISOString(),
  };
}
