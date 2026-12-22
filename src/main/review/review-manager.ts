import type {
  AgentProvider,
  AgentTask,
  CodeReviewConfig,
  ModelOption,
  PreferredLanguage,
  ProviderQuotasMap,
  ProviderStatus,
  ResolvedReviewExecutionMode,
  RunTaskReviewOptions,
  TaskReviewRound,
  TaskReviewTrigger,
  TaskSubagentUsageSummary,
  TokenUsage,
  VerificationReceipt,
} from "../../shared/types.js";
import { recomputeReviewRoundCounts } from "../../shared/review.js";
import { estimateUsageCostUsd } from "../../shared/usage.js";
import { strongestAgyModel } from "../cli-agent-runner.js";
import {
  defaultCaptureWorkspaceSnapshot,
  defaultComputeWorkspaceDiff,
} from "../subagents/subagent-manager.js";
import type { WorkspaceFileSnapshot } from "../subagents/subagent-types.js";
import {
  collectReviewDiff,
  type CollectedReviewDiff,
} from "./review-diff-collector.js";
import {
  buildJsonRepairPrompt,
  buildReviewerPrompt,
  buildReviewerSystemInstructions,
} from "./review-prompt-builder.js";
import {
  isFixLoopStalled,
  normalizeAndFilterFindings,
  parseAndValidateReviewOutput,
} from "./review-schema.js";
import {
  createReviewerSandboxEnvironment,
  resolveEffectiveExecutionMode,
  type ReviewerSandboxEnvironment,
} from "./reviewer-sandbox.js";
import { VerificationGate } from "./verification-gate.js";

const MAX_CONCURRENT_VERIFY_ONLY = 2;

export interface ReviewerExecutionRequest {
  taskId: string;
  round: number;
  provider: AgentProvider;
  model: string | null;
  effort: string | null;
  systemInstructions: string;
  prompt: string;
  sandbox: ReviewerSandboxEnvironment;
  browserVerificationEnabled: boolean;
}

export interface ReviewerExecutionOutcome {
  ok: boolean;
  finalText: string;
  errorMessage?: string | null;
  interrupted?: boolean;
  usage?: {
    tokens: TokenUsage;
    exactCostUsd?: number | null;
    model?: string | null;
  };
}

export interface ReviewerExecutionHandle {
  cancel: () => void | Promise<void>;
}

export type ReviewerExecutor = (
  request: ReviewerExecutionRequest,
  callbacks: {
    onProgress?: (step: string) => void;
    onComplete: (outcome: ReviewerExecutionOutcome) => void;
  },
) => Promise<ReviewerExecutionHandle>;

export interface EphemeralWorktreeHandle {
  worktreePath: string;
  cleanup: () => void;
}

export interface TaskReviewManagerDeps {
  verificationGate: VerificationGate;
  executeReviewer: ReviewerExecutor;
  getProviders: () => Record<AgentProvider, ProviderStatus>;
  getProviderQuotas?: () => ProviderQuotasMap;
  getPreferredLanguage: () => PreferredLanguage;
  createEphemeralWorktree?: (options: {
    sourceWorktreePath: string;
    parentRepoPath: string | null;
    baseCommit: string | null;
  }) => Promise<EphemeralWorktreeHandle | null>;
  captureWorkspaceSnapshot?: (cwd: string) => Promise<WorkspaceFileSnapshot | null>;
  computeWorkspaceDiff?: (cwd: string, before: WorkspaceFileSnapshot | null) => Promise<string[]>;
  collectDiff?: typeof collectReviewDiff;
  onRecordUsage?: (entry: {
    taskId: string;
    projectName: string;
    provider: AgentProvider;
    model: string | null;
    tokens: TokenUsage;
    exactCostUsd?: number | null;
  }) => void;
  onProgressStep?: (taskId: string, step: string) => void;
}

export interface ResolvedReviewerModel {
  provider: AgentProvider;
  model: string | null;
  effort: string | null;
  crossModel: boolean;
  fallbackReason: string | null;
}

function isProviderQuotaExhausted(
  provider: AgentProvider,
  quotas?: ProviderQuotasMap,
): boolean {
  const snap = quotas?.[provider];
  if (!snap || snap.status !== "live") return false;
  return snap.windows.some(
    (w) => typeof w.usedPercent === "number" && Number.isFinite(w.usedPercent) && w.usedPercent >= 95,
  );
}

function resolveEffortForModelOption(
  provider: AgentProvider,
  modelOption: ModelOption | null | undefined,
  preferredEffort: string | null | undefined,
): string | null {
  if (provider === "agy") return null;
  const trimmed = preferredEffort?.trim() || null;
  if (modelOption) {
    if (modelOption.supportedEfforts.length === 0) {
      return null;
    }
    if (trimmed && modelOption.supportedEfforts.includes(trimmed)) {
      return trimmed;
    }
    if (
      modelOption.defaultEffort &&
      modelOption.supportedEfforts.includes(modelOption.defaultEffort)
    ) {
      return modelOption.defaultEffort;
    }
    return modelOption.supportedEfforts[0] ?? null;
  }
  return trimmed ?? "high";
}

function pickStrongModelForProvider(
  provider: AgentProvider,
  models: readonly ModelOption[],
  preferredEffort: string | null,
): { model: string | null; effort: string | null } {
  if (provider === "claude") {
    const opus = models.find((m) => /opus/i.test(m.model) || /opus/i.test(m.id));
    const sonnet = models.find((m) => /sonnet/i.test(m.model) || /sonnet/i.test(m.id));
    const chosen = opus ?? sonnet ?? models.find((m) => m.isDefault) ?? models[0] ?? null;
    return {
      model: chosen?.model ?? "sonnet",
      effort: resolveEffortForModelOption(provider, chosen, preferredEffort),
    };
  }
  if (provider === "agy") {
    return {
      model: strongestAgyModel(models) ?? models[0]?.model ?? null,
      effort: null,
    };
  }
  const def = models.find((m) => m.isDefault) ?? models[0] ?? null;
  return {
    model: def?.model ?? null,
    effort: resolveEffortForModelOption(provider, def, preferredEffort),
  };
}

export function resolveReviewerModelSelection(options: {
  taskProvider: AgentProvider;
  taskModel: string | null;
  config: CodeReviewConfig;
  providers: Record<AgentProvider, ProviderStatus>;
  providerQuotas?: ProviderQuotasMap;
  runtimeOverride?: Pick<RunTaskReviewOptions, "provider" | "model" | "effort">;
}): ResolvedReviewerModel {
  const { taskProvider, taskModel, config, providers, providerQuotas, runtimeOverride } = options;

  // 1. Explicit runtime override (manual UI dialog / MCP argument)
  if (runtimeOverride?.provider) {
    const prov = runtimeOverride.provider;
    const models = providers[prov]?.models ?? [];
    const picked = pickStrongModelForProvider(
      prov,
      models,
      runtimeOverride.effort ?? config.reviewerEffort,
    );
    const model = runtimeOverride.model ?? picked.model;
    const matched = model ? models.find((m) => m.model === model) ?? null : null;
    const effort = resolveEffortForModelOption(
      prov,
      matched,
      runtimeOverride.effort ?? picked.effort,
    );
    return {
      provider: prov,
      model,
      effort,
      crossModel: prov !== taskProvider || (Boolean(model) && model !== taskModel),
      fallbackReason: null,
    };
  }

  // 2. Fixed strategy
  if (config.modelStrategy === "fixed" && config.reviewerProvider) {
    const prov = config.reviewerProvider;
    if (providers[prov]?.available) {
      const models = providers[prov].models ?? [];
      const picked = pickStrongModelForProvider(prov, models, config.reviewerEffort);
      const model = config.reviewerModel ?? picked.model;
      const matched = model ? models.find((m) => m.model === model) ?? null : null;
      const effort = resolveEffortForModelOption(
        prov,
        matched,
        config.reviewerEffort ?? picked.effort,
      );
      return {
        provider: prov,
        model,
        effort,
        crossModel: prov !== taskProvider || (Boolean(model) && model !== taskModel),
        fallbackReason: null,
      };
    }
    // Fall back to taskProvider if fixed provider is unavailable
    const taskModels = providers[taskProvider]?.models ?? [];
    const picked = pickStrongModelForProvider(
      taskProvider,
      taskModels,
      config.reviewerEffort,
    );
    const fallbackModel = taskModel ?? picked.model;
    const matchedFallback = fallbackModel
      ? taskModels.find((m) => m.model === fallbackModel) ?? null
      : null;
    return {
      provider: taskProvider,
      model: fallbackModel,
      effort: resolveEffortForModelOption(
        taskProvider,
        matchedFallback,
        config.reviewerEffort ?? picked.effort,
      ),
      crossModel: false,
      fallbackReason: `fixed_provider_unavailable:${prov}`,
    };
  }

  // 3. Cross-provider auto strategy
  if (config.modelStrategy === "cross_provider_auto") {
    const candidates = config.crossProviderPriority.filter((p) => p !== taskProvider);
    for (const candidate of candidates) {
      const status = providers[candidate];
      if (!status?.available) continue;
      if (isProviderQuotaExhausted(candidate, providerQuotas)) continue;
      const picked = pickStrongModelForProvider(
        candidate,
        status.models ?? [],
        config.reviewerEffort,
      );
      return {
        provider: candidate,
        model: picked.model,
        effort: candidate === "agy" ? null : picked.effort,
        crossModel: true,
        fallbackReason: null,
      };
    }

    // Graceful fallback: same provider, fresh context
    const taskModels = providers[taskProvider]?.models ?? [];
    const picked = pickStrongModelForProvider(
      taskProvider,
      taskModels,
      config.reviewerEffort,
    );
    const fallbackModel = taskModel ?? picked.model;
    const matchedFallback = fallbackModel
      ? taskModels.find((m) => m.model === fallbackModel) ?? null
      : null;
    return {
      provider: taskProvider,
      model: fallbackModel,
      effort: resolveEffortForModelOption(
        taskProvider,
        matchedFallback,
        config.reviewerEffort ?? picked.effort,
      ),
      crossModel: false,
      fallbackReason: "no_alternate_provider",
    };
  }

  // 4. Same-provider fresh context
  const taskModels = providers[taskProvider]?.models ?? [];
  const picked = pickStrongModelForProvider(
    taskProvider,
    taskModels,
    config.reviewerEffort,
  );
  const sameModel = taskModel ?? picked.model;
  const matchedSame = sameModel ? taskModels.find((m) => m.model === sameModel) ?? null : null;
  return {
    provider: taskProvider,
    model: sameModel,
    effort: resolveEffortForModelOption(
      taskProvider,
      matchedSame,
      config.reviewerEffort ?? picked.effort,
    ),
    crossModel: false,
    fallbackReason: null,
  };
}

export interface RunSingleReviewRoundResult {
  outcome:
    | "approved"
    | "changes_requested"
    | "gate_failed"
    | "skipped"
    | "cancelled"
    | "error";
  round?: TaskReviewRound;
  receipt?: VerificationReceipt;
  stalled?: boolean;
  skipReason?: "no_changes" | "docs_only";
  errorMessage?: string;
}

interface ActiveTaskReviewRun {
  generation: number;
  abortController: AbortController;
  cancelActiveExecutor?: () => void | Promise<void>;
}

/**
 * Independent Code Reviewer execution manager.
 * Handles per-task generation locking, verify-only concurrency semaphore,
 * deterministic verification gate pre-check, fresh-context provider execution,
 * JSON schema repair, deterministic finding filtering, write-violation auditing,
 * and non-convergence (stall) detection.
 */
export class TaskReviewManager {
  private readonly deps: TaskReviewManagerDeps;
  private readonly generations = new Map<string, number>();
  private readonly activeRuns = new Map<string, ActiveTaskReviewRun>();
  private verifyOnlyActiveCount = 0;
  private readonly verifyOnlyWaiters: Array<() => void> = [];

  constructor(deps: TaskReviewManagerDeps) {
    this.deps = deps;
  }

  public isReviewRunning(taskId: string): boolean {
    return this.activeRuns.has(taskId);
  }

  public getCurrentGeneration(taskId: string): number {
    return this.generations.get(taskId) ?? 0;
  }

  public bumpGeneration(taskId: string): number {
    const next = (this.generations.get(taskId) ?? 0) + 1;
    this.generations.set(taskId, next);
    return next;
  }

  public async cancelReview(taskId: string): Promise<boolean> {
    this.bumpGeneration(taskId);
    const active = this.activeRuns.get(taskId);
    if (!active) return false;
    this.activeRuns.delete(taskId);
    active.abortController.abort();
    if (active.cancelActiveExecutor) {
      await Promise.resolve(active.cancelActiveExecutor()).catch(() => {});
    }
    return true;
  }

  public async cancelAll(): Promise<void> {
    const ids = [...this.activeRuns.keys()];
    await Promise.all(ids.map((id) => this.cancelReview(id)));
  }

  private async acquireVerifyOnlySlot(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false;
    if (this.verifyOnlyActiveCount < MAX_CONCURRENT_VERIFY_ONLY) {
      this.verifyOnlyActiveCount += 1;
      return true;
    }
    return new Promise<boolean>((resolve) => {
      const onAbort = () => {
        const idx = this.verifyOnlyWaiters.indexOf(grant);
        if (idx !== -1) this.verifyOnlyWaiters.splice(idx, 1);
        resolve(false);
      };
      const grant = () => {
        signal.removeEventListener("abort", onAbort);
        if (signal.aborted) {
          this.releaseVerifyOnlySlot();
          resolve(false);
          return;
        }
        resolve(true);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.verifyOnlyWaiters.push(grant);
    });
  }

  private releaseVerifyOnlySlot(): void {
    const next = this.verifyOnlyWaiters.shift();
    if (next) {
      next();
    } else {
      this.verifyOnlyActiveCount = Math.max(0, this.verifyOnlyActiveCount - 1);
    }
  }

  private runSingleExecutorTurn(
    request: ReviewerExecutionRequest,
    inactivityTimeoutMs: number,
    activeRun: ActiveTaskReviewRun,
  ): Promise<ReviewerExecutionOutcome & { timedOut?: boolean }> {
    return new Promise((resolve) => {
      let settled = false;
      let timedOut = false;
      let handle: ReviewerExecutionHandle | null = null;
      let timer: ReturnType<typeof setTimeout> | null = null;

      const finish = (outcome: ReviewerExecutionOutcome & { timedOut?: boolean }) => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        activeRun.abortController.signal.removeEventListener("abort", onAbort);
        activeRun.cancelActiveExecutor = undefined;
        resolve(outcome);
      };

      const resetTimer = () => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timedOut = true;
          void Promise.resolve(handle?.cancel()).catch(() => {});
          finish({
            ok: false,
            finalText: "",
            timedOut: true,
            errorMessage: `レビュワーが ${Math.round(inactivityTimeoutMs / 1000)} 秒間無応答のためタイムアウトしました。`,
          });
        }, inactivityTimeoutMs);
      };

      const onAbort = () => {
        void Promise.resolve(handle?.cancel()).catch(() => {});
        finish({
          ok: false,
          finalText: "",
          interrupted: true,
          errorMessage: "レビューがキャンセルされました。",
        });
      };

      if (activeRun.abortController.signal.aborted) {
        onAbort();
        return;
      }

      activeRun.abortController.signal.addEventListener("abort", onAbort, { once: true });
      resetTimer();

      void this.deps
        .executeReviewer(request, {
          onProgress: (step) => {
            if (settled) return;
            resetTimer();
            this.deps.onProgressStep?.(request.taskId, step);
          },
          onComplete: (outcome) => {
            finish({ ...outcome, ...(timedOut ? { timedOut: true } : {}) });
          },
        })
        .then((execHandle) => {
          handle = execHandle;
          activeRun.cancelActiveExecutor = () => execHandle.cancel();
          if (settled || activeRun.abortController.signal.aborted) {
            void Promise.resolve(execHandle.cancel()).catch(() => {});
          }
        })
        .catch((err) => {
          finish({
            ok: false,
            finalText: "",
            errorMessage: err instanceof Error ? err.message : String(err),
          });
        });
    });
  }

  public async runReviewRound(options: {
    task: AgentTask;
    config: CodeReviewConfig;
    trigger: TaskReviewTrigger;
    roundNumber: number;
    targetDir: string;
    isPostLand: boolean;
    previousRound?: TaskReviewRound | null;
    runtimeOptions?: RunTaskReviewOptions;
    onRoundStarted?: (round: TaskReviewRound) => void;
  }): Promise<RunSingleReviewRoundResult> {
    const { task, config, trigger, roundNumber, targetDir, isPostLand, previousRound } = options;

    // Supersede any existing run for this task
    await this.cancelReview(task.id);
    const generation = this.bumpGeneration(task.id);
    const abortController = new AbortController();
    const activeRun: ActiveTaskReviewRun = { generation, abortController };
    this.activeRuns.set(task.id, activeRun);

    const isStale = () =>
      abortController.signal.aborted || this.generations.get(task.id) !== generation;

    let acquiredVerifySlot = false;
    let sandbox: ReviewerSandboxEnvironment | null = null;
    const startedAt = new Date().toISOString();

    try {
      // 1. Collect bounded diff
      const collect = this.deps.collectDiff ?? collectReviewDiff;
      const diff: CollectedReviewDiff = await collect({
        cwd: targetDir,
        baseCommit: task.baseCommit,
        landedCommit: task.landedCommit,
        isPostLand,
        previousReviewedCommit: previousRound?.reviewedCommit ?? null,
      });

      if (isStale()) return { outcome: "cancelled" };

      const isAutoTrigger =
        trigger === "auto_post_worker" ||
        trigger === "auto_post_fix" ||
        trigger === "auto_post_conflict";

      if (!diff.hasChanges) {
        return { outcome: "skipped", skipReason: "no_changes" };
      }
      if (isAutoTrigger && config.skipDocsOnly && diff.docsOnly) {
        return { outcome: "skipped", skipReason: "docs_only" };
      }

      // 2. Resolve execution mode & model selection
      const requestedMode = options.runtimeOptions?.mode ?? config.executionMode;
      const executionMode: ResolvedReviewExecutionMode = resolveEffectiveExecutionMode({
        configuredMode: requestedMode,
        docsOnly: diff.docsOnly,
        isPostLand,
      });

      const resolvedModel = resolveReviewerModelSelection({
        taskProvider: task.provider ?? "codex",
        taskModel: task.workerModel ?? null,
        config,
        providers: this.deps.getProviders(),
        providerQuotas: this.deps.getProviderQuotas?.(),
        runtimeOverride: options.runtimeOptions,
      });

      const browserVerificationEnabled =
        executionMode === "verify_only" &&
        !isPostLand &&
        (options.runtimeOptions?.verifyUi ?? config.enableBrowserVerification) &&
        diff.hasUiChanges;

      // 3. Run Conductor Harness Deterministic Verification Gate BEFORE LLM (0 tokens on fail, 0 dup on cache hit)
      this.deps.onProgressStep?.(task.id, `検証ゲート実行中 (R${roundNumber})...`);
      const repoKey = task.projectPath || targetDir;
      const receipt = await this.deps.verificationGate.run({
        repoKey,
        cwd: targetDir,
        verifyCommands: isPostLand ? [] : config.verifyCommands,
        diffText: diff.diffBody,
        deletedFiles: diff.deletedFiles,
        signal: abortController.signal,
        ...(isPostLand && task.landedCommit
          ? { precomputedTreeHash: { treeHash: task.landedCommit, headCommit: task.landedCommit } }
          : {}),
      });

      if (isStale()) return { outcome: "cancelled" };

      // Fast-fail on deterministic gate failure during auto-review without burning LLM tokens!
      if (!receipt.passed && isAutoTrigger) {
        const failedCmds = receipt.checks
          .filter((c) => !c.passed)
          .map((c) => c.command)
          .join(", ");
        const gateRound: TaskReviewRound = {
          round: roundNumber,
          trigger,
          status: "completed",
          executionMode,
          browserVerificationUsed: false,
          ephemeralWorktreeUsed: false,
          verificationReceipt: receipt,
          verdict: "request_changes",
          provider: resolvedModel.provider,
          model: resolvedModel.model,
          effort: resolvedModel.effort,
          crossModel: resolvedModel.crossModel,
          fallbackReason: resolvedModel.fallbackReason,
          baseCommit: diff.baseCommit,
          reviewedCommit: receipt.treeHash,
          summary: `決定論的検証ゲート失敗（LLM レビュワー起動前に即時差し戻し）: ${failedCmds}`,
          checkedCriteria: [],
          findings: [],
          counts: {
            blocker: 0,
            warning: 0,
            nit: 0,
            dismissedBlocker: 0,
            verifiedByExecution: 0,
          },
          startedAt,
          finishedAt: new Date().toISOString(),
        };
        return {
          outcome: "gate_failed",
          round: gateRound,
          receipt,
        };
      }

      // 4. Acquire concurrency slot if verify_only
      if (executionMode === "verify_only") {
        acquiredVerifySlot = await this.acquireVerifyOnlySlot(abortController.signal);
        if (!acquiredVerifySlot || isStale()) {
          return { outcome: "cancelled" };
        }
      }

      // 5. Prepare sandbox (and optional ephemeral verification worktree)
      let ephemeralHandle: EphemeralWorktreeHandle | null = null;
      if (
        executionMode === "verify_only" &&
        !isPostLand &&
        config.useEphemeralVerifyWorktree &&
        this.deps.createEphemeralWorktree
      ) {
        ephemeralHandle = await this.deps
          .createEphemeralWorktree({
            sourceWorktreePath: targetDir,
            parentRepoPath: task.projectPath,
            baseCommit: diff.baseCommit,
          })
          .catch(() => null);
      }

      if (isStale()) {
        ephemeralHandle?.cleanup();
        return { outcome: "cancelled" };
      }

      sandbox = await createReviewerSandboxEnvironment({
        taskId: task.id,
        round: roundNumber,
        mode: executionMode,
        targetRepoDir: targetDir,
        ephemeralWorktreePath: ephemeralHandle?.worktreePath ?? null,
        onCleanupEphemeralWorktree: ephemeralHandle?.cleanup,
      });

      // Notify caller that round is actively running
      const runningRound: TaskReviewRound = {
        round: roundNumber,
        trigger,
        status: "running",
        executionMode,
        browserVerificationUsed: browserVerificationEnabled,
        ephemeralWorktreeUsed: sandbox.ephemeralWorktreeUsed,
        verificationReceipt: receipt,
        verdict: null,
        provider: resolvedModel.provider,
        model: resolvedModel.model,
        effort: resolvedModel.effort,
        crossModel: resolvedModel.crossModel,
        fallbackReason: resolvedModel.fallbackReason,
        baseCommit: diff.baseCommit,
        reviewedCommit: receipt.treeHash,
        summary: "",
        checkedCriteria: [],
        findings: [],
        counts: {
          blocker: 0,
          warning: 0,
          nit: 0,
          dismissedBlocker: 0,
          verifiedByExecution: 0,
        },
        startedAt,
      };
      options.onRoundStarted?.(runningRound);

      // 6. Capture pre-review production worktree snapshot for write-violation audit
      const captureSnap = this.deps.captureWorkspaceSnapshot ?? defaultCaptureWorkspaceSnapshot;
      const computeDiff = this.deps.computeWorkspaceDiff ?? defaultComputeWorkspaceDiff;
      const beforeSnapshot = isPostLand ? null : await captureSnap(targetDir);

      // 7. Build fresh-context prompt & system instructions
      const preferredLanguage = this.deps.getPreferredLanguage();
      const systemInstructions = buildReviewerSystemInstructions({
        executionMode,
        targetRepoDir: sandbox.targetRepoDir,
        scratchDir: sandbox.scratchDir,
        browserVerificationEnabled,
        crossModel: resolvedModel.crossModel,
        preferredLanguage,
      });
      const prompt = buildReviewerPrompt({
        task,
        round: roundNumber,
        executionMode,
        targetRepoDir: sandbox.targetRepoDir,
        scratchDir: sandbox.scratchDir,
        browserVerificationEnabled,
        crossModel: resolvedModel.crossModel,
        preferredLanguage,
        diff,
        receipt,
        customInstructions: config.customInstructions,
        focus: options.runtimeOptions?.focus ?? null,
        previousRound,
      });

      // 8. Execute independent reviewer turn
      this.deps.onProgressStep?.(task.id, `AIレビュー中 (R${roundNumber})...`);
      const primaryOutcome = await this.runSingleExecutorTurn(
        {
          taskId: task.id,
          round: roundNumber,
          provider: resolvedModel.provider,
          model: resolvedModel.model,
          effort: resolvedModel.effort,
          systemInstructions,
          prompt,
          sandbox,
          browserVerificationEnabled,
        },
        config.inactivityTimeoutMs,
        activeRun,
      );

      if (isStale()) return { outcome: "cancelled" };

      // Accumulate usage
      let totalUsageSummary: TaskSubagentUsageSummary | undefined;
      const recordUsage = (outcome: ReviewerExecutionOutcome) => {
        if (!outcome.usage) return;
        const { tokens, exactCostUsd, model: usedModel } = outcome.usage;
        const effectiveModel = usedModel ?? resolvedModel.model;
        const hasExact =
          typeof exactCostUsd === "number" && Number.isFinite(exactCostUsd) && exactCostUsd > 0;
        const costUsd = hasExact
          ? exactCostUsd!
          : estimateUsageCostUsd(resolvedModel.provider, effectiveModel, tokens);
        totalUsageSummary = {
          inputTokens: (totalUsageSummary?.inputTokens ?? 0) + (tokens.inputTokens || 0),
          cachedInputTokens:
            (totalUsageSummary?.cachedInputTokens ?? 0) + (tokens.cachedInputTokens || 0),
          outputTokens: (totalUsageSummary?.outputTokens ?? 0) + (tokens.outputTokens || 0),
          costUsd: (totalUsageSummary?.costUsd ?? 0) + costUsd,
          isEstimated: totalUsageSummary ? totalUsageSummary.isEstimated || !hasExact : !hasExact,
        };
        this.deps.onRecordUsage?.({
          taskId: task.id,
          projectName: task.projectName,
          provider: resolvedModel.provider,
          model: effectiveModel,
          tokens,
          exactCostUsd,
        });
      };
      recordUsage(primaryOutcome);

      // Audit production worktree for forbidden write violations
      const violationPaths = isPostLand ? [] : await computeDiff(targetDir, beforeSnapshot);

      if (!primaryOutcome.ok) {
        const failedRound: TaskReviewRound = {
          ...runningRound,
          status: primaryOutcome.timedOut
            ? "timed_out"
            : primaryOutcome.interrupted
              ? "cancelled"
              : "failed",
          errorMessage: primaryOutcome.errorMessage ?? "レビュワーの実行に失敗しました。",
          ...(violationPaths.length > 0 ? { violationPaths } : {}),
          ...(totalUsageSummary ? { usage: totalUsageSummary } : {}),
          finishedAt: new Date().toISOString(),
        };
        return {
          outcome: primaryOutcome.interrupted ? "cancelled" : "error",
          round: failedRound,
          receipt,
          errorMessage: failedRound.errorMessage ?? undefined,
        };
      }

      // 9. Parse & validate structured JSON output (with 1-shot repair retry on schema error)
      let parsed = parseAndValidateReviewOutput(primaryOutcome.finalText);
      if (!parsed.ok && !isStale()) {
        const repairOutcome = await this.runSingleExecutorTurn(
          {
            taskId: task.id,
            round: roundNumber,
            provider: resolvedModel.provider,
            model: resolvedModel.model,
            effort: resolvedModel.effort,
            systemInstructions:
              "You are a strict JSON formatter. Output ONLY valid JSON conforming to the provided schema.",
            prompt: buildJsonRepairPrompt(primaryOutcome.finalText, parsed.error),
            sandbox,
            browserVerificationEnabled: false,
          },
          Math.min(config.inactivityTimeoutMs, 60_000),
          activeRun,
        );
        if (isStale()) return { outcome: "cancelled" };
        recordUsage(repairOutcome);
        if (repairOutcome.ok) {
          parsed = parseAndValidateReviewOutput(repairOutcome.finalText);
        }
      }

      if (!parsed.ok) {
        const parseFailRound: TaskReviewRound = {
          ...runningRound,
          status: "failed",
          errorMessage: `レビュー出力の JSON パースに失敗しました: ${parsed.error}`,
          ...(violationPaths.length > 0 ? { violationPaths } : {}),
          ...(totalUsageSummary ? { usage: totalUsageSummary } : {}),
          finishedAt: new Date().toISOString(),
        };
        return {
          outcome: "error",
          round: parseFailRound,
          receipt,
          errorMessage: parseFailRound.errorMessage ?? undefined,
        };
      }

      // 10. Host-side deterministic false-positive filter & test-tampering surfacing
      const filtered = normalizeAndFilterFindings({
        rawOutput: parsed.output,
        round: roundNumber,
        cwd: targetDir,
        changedFiles: diff.changedFiles,
        tamperingSignals: receipt.tamperingSignals,
      });
      const counts = recomputeReviewRoundCounts(filtered.findings);

      const completedRound: TaskReviewRound = {
        ...runningRound,
        status: "completed",
        verdict: filtered.verdict,
        summary: parsed.output.summary,
        checkedCriteria: parsed.output.checkedCriteria,
        findings: filtered.findings,
        counts,
        ...(violationPaths.length > 0 ? { violationPaths } : {}),
        ...(totalUsageSummary ? { usage: totalUsageSummary } : {}),
        finishedAt: new Date().toISOString(),
      };

      const prevBlockers = (previousRound?.findings ?? []).filter(
        (f) => f.severity === "blocker" && !f.dismissed,
      );
      const curBlockers = filtered.findings.filter(
        (f) => f.severity === "blocker" && !f.dismissed,
      );
      const stalled =
        roundNumber >= 2 &&
        curBlockers.length > 0 &&
        isFixLoopStalled(prevBlockers, curBlockers);

      return {
        outcome: filtered.verdict === "approve" ? "approved" : "changes_requested",
        round: completedRound,
        receipt,
        stalled,
      };
    } catch (err) {
      if (isStale()) return { outcome: "cancelled" };
      const msg = err instanceof Error ? err.message : String(err);
      return {
        outcome: "error",
        errorMessage: msg,
      };
    } finally {
      if (this.activeRuns.get(task.id) === activeRun) {
        this.activeRuns.delete(task.id);
      }
      if (sandbox) {
        sandbox.cleanup();
      }
      if (acquiredVerifySlot) {
        this.releaseVerifyOnlySlot();
      }
    }
  }
}
