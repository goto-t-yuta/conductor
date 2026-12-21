import React, { useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  GitMerge,
  GitPullRequest,
  Info,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import type {
  AgentTask,
  DefaultBranchSyncReason,
  DefaultBranchSyncResult,
  IntegrationMode,
  LandTaskResult,
  TaskWorktreeStatus,
} from "../../../shared/types.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import { getIntegrationModeOption } from "../../lib/integration-mode.js";
import { BranchTooltip } from "../BranchTooltip.js";

const SYNC_REASON_I18N_KEY: Record<
  Exclude<DefaultBranchSyncReason, "fast_forwarded" | "already_up_to_date">,
  Parameters<typeof t>[1]
> = {
  no_remote: "inspector.syncReason.no_remote",
  detached_head: "inspector.syncReason.detached_head",
  not_default_branch: "inspector.syncReason.not_default_branch",
  operation_in_progress: "inspector.syncReason.operation_in_progress",
  dirty_working_tree: "inspector.syncReason.dirty_working_tree",
  fetch_timeout: "inspector.syncReason.fetch_timeout",
  fetch_failed: "inspector.syncReason.fetch_failed",
  remote_ref_missing: "inspector.syncReason.remote_ref_missing",
  local_ahead: "inspector.syncReason.local_ahead",
  diverged: "inspector.syncReason.diverged",
  ff_merge_failed: "inspector.syncReason.ff_merge_failed",
  land_has_unmerged_changes: "inspector.syncReason.land_has_unmerged_changes",
  active_tasks_running: "inspector.syncReason.active_tasks_running",
  land_dirty: "inspector.syncReason.land_dirty",
  land_operation_in_progress: "inspector.syncReason.land_operation_in_progress",
};

function formatDefaultBranchSyncSummary(
  sync: DefaultBranchSyncResult,
  locale: UiLocale,
): string {
  const branch = sync.branch ?? "HEAD";
  if (sync.status === "updated") {
    return t(locale, "inspector.syncUpdated", {
      branch,
      before: sync.beforeCommit ? sync.beforeCommit.slice(0, 7) : "?",
      after: sync.afterCommit ? sync.afterCommit.slice(0, 7) : "?",
    });
  }
  if (sync.status === "up_to_date") {
    return t(locale, "inspector.syncUpToDate", { branch });
  }
  const reasonKey =
    sync.reason === "fast_forwarded" || sync.reason === "already_up_to_date"
      ? null
      : SYNC_REASON_I18N_KEY[sync.reason];
  return t(locale, "inspector.syncSkipped", {
    reason: reasonKey ? t(locale, reasonKey) : sync.reason,
  });
}

export interface InspectorWorktreeSectionProps {
  task: AgentTask;
  locale: UiLocale;
  effectiveMode: IntegrationMode;
  worktreeStatus: TaskWorktreeStatus | null;
  currentProjectBranch: string | null;
  targetBranchDisplay: string | null;
  needsLand: boolean;
  hasActiveWorktree: boolean;
  isLanding: boolean;
  isRefreshingGit: boolean;
  isSyncingLand: boolean;
  isUpdatingStatus: boolean;
  syncLandFeedback: string | null;
  canLand: boolean;
  canRecheckLand: boolean;
  canForceDone: boolean;
  canResolveConflictWithAI: boolean;
  onRefreshGitInfo: () => void;
  onOpenPrUrl: (url: string) => void;
  onPrUrlContextMenu: (e: React.MouseEvent<HTMLElement>, url: string) => void;
  onLandTask?: (options?: { createPr?: boolean }) => Promise<LandTaskResult | void> | void;
  onRecheckLand: () => void;
  onForceMarkDone: () => void;
  onResolveConflictWithAI?: () => Promise<{ ok: boolean; error?: string } | void> | void;
  onCleanupWorktree?: () => Promise<void> | void;
}

export const InspectorWorktreeSection: React.FC<InspectorWorktreeSectionProps> = React.memo(
  function InspectorWorktreeSection({
    task,
    locale,
    effectiveMode,
    worktreeStatus,
    currentProjectBranch,
    targetBranchDisplay,
    needsLand,
    hasActiveWorktree,
    isLanding,
    isRefreshingGit,
    isSyncingLand,
    isUpdatingStatus,
    syncLandFeedback,
    canLand,
    canRecheckLand,
    canForceDone,
    canResolveConflictWithAI,
    onRefreshGitInfo,
    onOpenPrUrl,
    onPrUrlContextMenu,
    onLandTask,
    onRecheckLand,
    onForceMarkDone,
    onResolveConflictWithAI,
    onCleanupWorktree,
  }) {
    const [isStartingConflictResolve, setIsStartingConflictResolve] = useState(false);
    const modeOption = getIntegrationModeOption(effectiveMode, locale);

    return (
      <div
        data-testid="worktree-panel"
        className="rounded-xl p-3.5 bg-zinc-50 dark:bg-zinc-900/70 border border-zinc-200/80 dark:border-zinc-800 space-y-2.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            <GitBranch className="w-3.5 h-3.5 text-indigo-500" />
            <span>Git Worktree & Integration</span>
            {needsLand && task.status !== "running" && (
              <span
                data-testid="inspector-unlanded-badge"
                className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold normal-case tracking-normal bg-amber-500/15 text-amber-700 dark:text-amber-300"
              >
                {t(locale, "task.unlandedBadge")}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <span className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-indigo-500/12 text-indigo-600 dark:text-indigo-300">
              {modeOption.shortLabel}
            </span>
            <button
              type="button"
              onClick={onRefreshGitInfo}
              disabled={isRefreshingGit}
              title={t(locale, "inspector.refreshGitTitle")}
              className="p-1 rounded hover:bg-zinc-200/70 dark:hover:bg-zinc-800 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${isRefreshingGit ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
          {task.worktreeBranch && (
            <BranchTooltip
              roleLabel={t(locale, "branch.tooltip.worktreeRole")}
              branchName={task.worktreeBranch}
              statusTag={
                task.landStatus === "conflict"
                  ? t(locale, "branch.tooltip.worktreeConflictTag")
                  : task.landStatus === "error"
                    ? t(locale, "branch.tooltip.worktreeErrorTag")
                    : null
              }
              detail={
                currentProjectBranch
                  ? effectiveMode === "per-task-pr"
                    ? t(locale, "branch.tooltip.worktreeBaseDetail", {
                        branch: currentProjectBranch,
                      })
                    : t(locale, "branch.tooltip.worktreeLandTargetDetail", {
                        branch: currentProjectBranch,
                      })
                  : null
              }
              tone={
                task.landStatus === "conflict" || task.landStatus === "error"
                  ? "rose"
                  : "indigo"
              }
              focusable
              testId="inspector-worktree-badge"
              tooltipTestId="inspector-worktree-badge-tooltip"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-mono bg-zinc-200/70 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200"
            >
              <GitBranch className="w-3 h-3 text-zinc-400 shrink-0" />
              <span>{task.worktreeBranch}</span>
            </BranchTooltip>
          )}

          {task.landStatus === "landed" && task.landedBranch ? (
            <BranchTooltip
              roleLabel={t(locale, "branch.tooltip.landedRole")}
              branchName={task.landedBranch}
              detail={
                task.worktreeBranch &&
                task.worktreeBranch.trim() !== task.landedBranch.trim()
                  ? t(locale, "branch.tooltip.landedSourceDetail", {
                      branch: task.worktreeBranch.trim(),
                    })
                  : null
              }
              tone="emerald"
              focusable
              testId="inspector-landed-badge"
              tooltipTestId="inspector-landed-badge-tooltip"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-mono font-medium bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
            >
              <CheckCircle2 className="w-3 h-3 shrink-0" />
              <span>Landed → {task.landedBranch}</span>
              {task.landedCommit && (
                <span className="opacity-70">({task.landedCommit.slice(0, 7)})</span>
              )}
            </BranchTooltip>
          ) : (
            targetBranchDisplay && (
              <BranchTooltip
                roleLabel={
                  effectiveMode === "per-task-pr"
                    ? t(locale, "branch.tooltip.prTargetRole")
                    : t(locale, "branch.tooltip.targetRole")
                }
                branchName={targetBranchDisplay}
                tone="indigo"
                focusable
                testId="inspector-target-badge"
                tooltipTestId="inspector-target-badge-tooltip"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-mono bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/20"
              >
                <GitMerge className="w-3 h-3 shrink-0" />
                <span>
                  {effectiveMode === "per-task-pr"
                    ? `Branch: ${targetBranchDisplay}`
                    : `Target: ${targetBranchDisplay}`}
                </span>
              </BranchTooltip>
            )
          )}

          {worktreeStatus?.worktreeExists && (
            <>
              <span className="px-2 py-0.5 rounded-md text-[11px] bg-zinc-200/60 dark:bg-zinc-800/80 text-zinc-600 dark:text-zinc-300 tabular-nums">
                +{worktreeStatus.aheadCommits} commits
              </span>
              <span className="px-2 py-0.5 rounded-md text-[11px] bg-zinc-200/60 dark:bg-zinc-800/80 text-zinc-600 dark:text-zinc-300 tabular-nums">
                {worktreeStatus.changedFilesCount} uncommitted
              </span>
            </>
          )}

          {worktreeStatus?.parentDirty && effectiveMode !== "per-task-pr" && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300">
              <AlertTriangle className="w-3 h-3 shrink-0" />
              <span>
                {effectiveMode === "feature-branch"
                  ? t(locale, "inspector.landDirty")
                  : t(locale, "inspector.parentDirty")}
              </span>
            </span>
          )}
        </div>

        {task.defaultBranchSync && (
          <div
            data-testid="inspector-default-branch-sync"
            data-sync-status={task.defaultBranchSync.status}
            data-sync-reason={task.defaultBranchSync.reason}
            title={task.defaultBranchSync.detail ?? undefined}
            className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-mono max-w-full truncate ${
              task.defaultBranchSync.status === "updated"
                ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20"
                : "bg-zinc-200/60 dark:bg-zinc-800/80 text-zinc-500 dark:text-zinc-400"
            }`}
          >
            <RefreshCw className="w-3 h-3 shrink-0" />
            <span className="truncate">
              {formatDefaultBranchSyncSummary(task.defaultBranchSync, locale)}
            </span>
          </div>
        )}

        {task.worktreePath && (
          <div className="text-[11px] font-mono text-zinc-400 truncate" title={task.worktreePath}>
            Worktree: {task.worktreePath}
          </div>
        )}

        {(worktreeStatus?.landWorktreePath ?? task.landWorktreePath) &&
          effectiveMode === "feature-branch" && (
            <div
              data-testid="inspector-land-worktree-path"
              className="text-[11px] font-mono text-zinc-400 truncate"
              title={(worktreeStatus?.landWorktreePath ?? task.landWorktreePath) ?? undefined}
            >
              Land Worktree: {worktreeStatus?.landWorktreePath ?? task.landWorktreePath}
            </div>
          )}

        {task.prUrl && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="inspector-pr-url-btn"
              onClick={() => onOpenPrUrl(task.prUrl!)}
              onContextMenu={(e) => onPrUrlContextMenu(e, task.prUrl!)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-medium bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 hover:bg-indigo-500/25 transition-colors cursor-pointer"
            >
              <ExternalLink className="w-3 h-3" />
              <span className="truncate max-w-[420px]">{task.prUrl}</span>
            </button>
          </div>
        )}

        {task.landError && (task.landStatus === "conflict" || task.landStatus === "error") && (
          <div
            data-testid="inspector-land-error"
            className="rounded-lg p-2.5 bg-rose-500/10 border border-rose-500/25 text-[12px] text-rose-700 dark:text-rose-300 space-y-1"
          >
            <div className="flex items-start gap-1.5 font-medium">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>{task.landError}</span>
            </div>
            {task.conflictFiles && task.conflictFiles.length > 0 && (
              <div className="pl-5 text-[11px] font-mono text-rose-600 dark:text-rose-400">
                {t(locale, "inspector.conflictFiles", {
                  files: task.conflictFiles.join(", "),
                })}
              </div>
            )}
          </div>
        )}

        {syncLandFeedback && (
          <div
            data-testid="inspector-sync-land-feedback"
            className="rounded-lg px-2.5 py-2 bg-indigo-500/10 border border-indigo-500/20 text-[11.5px] text-indigo-700 dark:text-indigo-300 flex items-start gap-1.5"
          >
            <Info className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{syncLandFeedback}</span>
          </div>
        )}

        {worktreeStatus?.diffSummary && (
          <pre className="p-2.5 rounded-lg bg-zinc-100 dark:bg-zinc-950/70 text-[11px] font-mono text-zinc-600 dark:text-zinc-300 overflow-x-auto max-h-36">
            {worktreeStatus.diffSummary}
          </pre>
        )}

        {/* Action Buttons */}
        {(canLand ||
          canRecheckLand ||
          canForceDone ||
          canResolveConflictWithAI ||
          (hasActiveWorktree && onCleanupWorktree && task.status !== "running")) && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {canResolveConflictWithAI && (
              <button
                type="button"
                disabled={isLanding || isStartingConflictResolve}
                data-testid="inspector-ai-resolve-conflict-btn"
                onClick={() => {
                  setIsStartingConflictResolve(true);
                  void Promise.resolve(onResolveConflictWithAI?.()).finally(() => {
                    setIsStartingConflictResolve(false);
                  });
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-60 transition-colors cursor-pointer"
              >
                {isStartingConflictResolve ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                <span>
                  {isStartingConflictResolve
                    ? t(locale, "inspector.aiResolveStarting")
                    : t(locale, "inspector.aiResolveBtn")}
                </span>
              </button>
            )}

            {canLand && effectiveMode !== "per-task-pr" && (
              <button
                type="button"
                disabled={isLanding}
                data-testid="inspector-land-btn"
                onClick={() => void onLandTask?.()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-60 transition-colors cursor-pointer"
              >
                {isLanding ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <GitMerge className="w-3.5 h-3.5" />
                )}
                <span>
                  {isLanding
                    ? t(locale, "inspector.landing")
                    : targetBranchDisplay
                      ? `Land → ${targetBranchDisplay}`
                      : "Land Changes"}
                </span>
              </button>
            )}

            {canLand && effectiveMode === "per-task-pr" && (
              <>
                <button
                  type="button"
                  disabled={isLanding}
                  data-testid="inspector-push-btn"
                  onClick={() => void onLandTask?.({ createPr: false })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-sky-600 text-white hover:bg-sky-700 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  {isLanding ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Upload className="w-3.5 h-3.5" />
                  )}
                  <span>Push Branch</span>
                </button>
                <button
                  type="button"
                  disabled={isLanding}
                  data-testid="inspector-pr-btn"
                  onClick={() => void onLandTask?.({ createPr: true })}
                  title={
                    worktreeStatus?.ghAvailable
                      ? t(locale, "inspector.pushPrGhTitle")
                      : t(locale, "inspector.pushPrNoGhTitle")
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-60 transition-colors cursor-pointer"
                >
                  {isLanding ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <GitPullRequest className="w-3.5 h-3.5" />
                  )}
                  <span>Push & Create PR</span>
                </button>
              </>
            )}

            {canRecheckLand && (
              <button
                type="button"
                disabled={isLanding || isSyncingLand}
                data-testid="inspector-recheck-land-btn"
                onClick={onRecheckLand}
                title={t(locale, "inspector.recheckLandTitle")}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 border border-indigo-500/25 hover:bg-indigo-500/20 disabled:opacity-60 transition-colors cursor-pointer"
              >
                <RefreshCw className={`w-3 h-3 ${isSyncingLand ? "animate-spin" : ""}`} />
                <span>
                  {isSyncingLand
                    ? t(locale, "inspector.recheckingLand")
                    : t(locale, "inspector.recheckLandBtn")}
                </span>
              </button>
            )}

            {canForceDone && (
              <button
                type="button"
                disabled={isLanding || isUpdatingStatus}
                data-testid="inspector-force-done-btn"
                onClick={onForceMarkDone}
                title={t(locale, "inspector.forceDoneTitle")}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium bg-amber-500/12 text-amber-800 dark:text-amber-300 border border-amber-500/30 hover:bg-amber-500/22 disabled:opacity-60 transition-colors cursor-pointer"
              >
                <Check className="w-3 h-3" />
                <span>{t(locale, "inspector.forceDoneBtn")}</span>
              </button>
            )}

            {hasActiveWorktree && onCleanupWorktree && task.status !== "running" && (
              <button
                type="button"
                disabled={isLanding}
                data-testid="inspector-cleanup-wt-btn"
                onClick={() => void onCleanupWorktree()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium text-zinc-600 dark:text-zinc-300 bg-zinc-200/70 dark:bg-zinc-800 hover:bg-zinc-300/70 dark:hover:bg-zinc-700 transition-colors cursor-pointer ml-auto"
              >
                <Trash2 className="w-3 h-3" />
                <span>{t(locale, "inspector.deleteWorktree")}</span>
              </button>
            )}
          </div>
        )}
      </div>
    );
  },
);
