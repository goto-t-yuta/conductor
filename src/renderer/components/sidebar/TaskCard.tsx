import React from "react";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  GitBranch,
  GitMerge,
  GitPullRequest,
  Globe,
  Hand,
  Loader2,
  MessageSquare,
  RotateCcw,
  Search,
  Square,
  Trash2,
  Wrench,
  XCircle,
  Zap,
} from "lucide-react";
import type { AgentTask, AgentTaskStatus, IntegrationMode } from "../../../shared/types.js";
import { formatTaskUserActionKindLabel, t, type UiLocale } from "../../../shared/i18n.js";
import { formatTaskCode } from "../../../shared/mentions.js";
import { formatAgentProviderLabel } from "../../../shared/provider-labels.js";
import {
  canRecheckAndMarkDoneFromUi,
  getLocalizedMarkTaskDoneBlockedReason,
  requiresLandBeforeDone,
  validateManualTaskStatusTransition,
} from "../../../shared/task-status.js";
import { getQuickStatusTransition, getTaskCardSubtitle } from "../../lib/task-sidebar.js";
import { BranchTooltip } from "../BranchTooltip.js";
import { getGlobalLinkContextMenu, handleLinkContextMenu } from "../LinkContextMenu.js";
import { ProjectBranchBadge } from "../ProjectBranchBadge.js";

function TaskStatusIcon({
  status,
  reviewStatus,
}: {
  status: AgentTask["status"];
  reviewStatus?: AgentTask["reviewSummary"] extends infer R
    ? R extends { status: infer S }
      ? S | undefined
      : undefined
    : undefined;
}) {
  if (status === "running" && reviewStatus === "running") {
    return <Search className="w-3.5 h-3.5 text-violet-500 animate-pulse shrink-0" />;
  }
  switch (status) {
    case "running":
      return <Loader2 className="w-3.5 h-3.5 text-indigo-500 animate-spin shrink-0" />;
    case "queued":
      return <Clock className="w-3.5 h-3.5 text-zinc-400 shrink-0" />;
    case "needs_input":
      return <Hand className="w-3.5 h-3.5 text-orange-500 shrink-0" />;
    case "needs_review":
      return <AlertCircle className="w-3.5 h-3.5 text-amber-500 shrink-0" />;
    case "done":
      return <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />;
    case "failed":
      return <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />;
  }
}

export interface TaskCardProps {
  task: AgentTask;
  colorHex: string;
  effectiveMode?: IntegrationMode;
  parentBranch?: string | null;
  locale?: UiLocale;
  hideProjectBadge?: boolean;
  isSelected: boolean;
  onSelect: () => void;
  onOpenPreview: (url: string) => void;
  onMention: () => void;
  onUpdateStatus: (status: AgentTaskStatus) => void;
  onStop: () => void;
  onDelete: () => void;
  onLand?: (options?: { createPr?: boolean }) => void;
}

export const TaskCard: React.FC<TaskCardProps> = ({
  task,
  colorHex,
  effectiveMode = "feature-branch",
  parentBranch = null,
  locale = "ja",
  hideProjectBadge = false,
  isSelected,
  onSelect,
  onOpenPreview,
  onMention,
  onUpdateStatus,
  onStop,
  onDelete,
  onLand,
}) => {
  const quickTransition = getQuickStatusTransition(task.status, locale);
  const subagents = task.subagents ?? [];
  const subagentStats = (() => {
    if (subagents.length === 0) return null;
    if (task.subagentSummary && task.subagentSummary.total === subagents.length) {
      return task.subagentSummary;
    }
    let queued = 0;
    let running = 0;
    let completed = 0;
    let failed = 0;
    for (const s of subagents) {
      if (s.status === "queued") queued += 1;
      else if (s.status === "running") running += 1;
      else if (s.status === "completed") completed += 1;
      else failed += 1;
    }
    return {
      total: subagents.length,
      queued,
      running,
      completed,
      failed,
      totalCostUsd: 0,
      totalTokens: 0,
    };
  })();
  const runningSubagentRoles =
    subagents.length > 0
      ? subagents
          .filter((s) => s.status === "running")
          .slice(0, 3)
          .map((s) => s.role)
      : [];
  const rawSubtitle = getTaskCardSubtitle(task);
  const subtitle =
    subagentStats && subagentStats.running > 0 && runningSubagentRoles.length > 0
      ? t(locale, "sidebar.subagentsDynamicStep", {
          running: subagentStats.running,
          total: subagentStats.total,
          labels: runningSubagentRoles.join(" / "),
        })
      : rawSubtitle;
  const isDone = task.status === "done";
  const isNeedsInput = task.status === "needs_input";
  const hasActiveWorktree = Boolean(task.worktreePath?.trim() || task.worktreeBranch?.trim());
  const isLanding = task.landStatus === "landing";
  const needsLand = requiresLandBeforeDone(task);
  const doneBlockedReason =
    quickTransition?.action === "done"
      ? getLocalizedMarkTaskDoneBlockedReason(task, locale)
      : null;
  const canAutoRecheckOnDone =
    quickTransition?.action === "done" && canRecheckAndMarkDoneFromUi(task);
  const isQuickDoneBlocked = Boolean(doneBlockedReason) && !canAutoRecheckOnDone;
  const canQuickLand =
    Boolean(onLand) &&
    (hasActiveWorktree || needsLand) &&
    task.status !== "running" &&
    !isNeedsInput &&
    task.landStatus !== "landed";
  const isPrMode = effectiveMode === "per-task-pr";
  const currentBranch = parentBranch?.trim() || null;
  const hasTaskGitBadge = Boolean(
    (task.landStatus === "landed" && task.landedBranch) ||
      task.landStatus === "pr_created" ||
      task.landStatus === "pushed" ||
      task.worktreeBranch,
  );
  const showWorktreeBranchBadge = Boolean(
    task.worktreeBranch &&
      task.landStatus !== "landed" &&
      task.landStatus !== "pr_created" &&
      task.landStatus !== "pushed" &&
      (task.landStatus === "conflict" ||
        task.landStatus === "error" ||
        task.worktreeBranch.trim() !== currentBranch),
  );

  return (
    <div
      onClick={onSelect}
      data-task-status={task.status}
      className={`group rounded-xl p-2.5 border transition-colors cursor-pointer ${
        isSelected
          ? isNeedsInput
            ? "bg-orange-500/12 border-orange-500/70"
            : "bg-indigo-500/10 border-indigo-500/50"
          : isNeedsInput
            ? "bg-orange-50/85 dark:bg-orange-500/[0.09] border-orange-400/60 dark:border-orange-500/45 hover:border-orange-500/80"
            : isDone
              ? "bg-white/80 dark:bg-[#161a22] border-zinc-200/70 dark:border-zinc-800/80 hover:border-zinc-300 dark:hover:border-zinc-700"
              : "bg-white dark:bg-[#191d26] border-zinc-200/80 dark:border-zinc-800/90 hover:border-zinc-300 dark:hover:border-zinc-700"
      }`}
    >
      <div className="flex items-center gap-1.5 mb-1.5">
        <TaskStatusIcon status={task.status} reviewStatus={task.reviewSummary?.status} />
        <span
          className="px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold bg-indigo-500/12 text-indigo-600 dark:text-indigo-300 border border-indigo-500/20 shrink-0"
          title={`@${formatTaskCode(task.taskNumber)} / @${task.projectName}/${formatTaskCode(task.taskNumber)}`}
        >
          {formatTaskCode(task.taskNumber)}
        </span>
        {isNeedsInput && (
          <span
            data-testid="task-needs-input-badge"
            className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[9.5px] font-semibold bg-orange-500/18 text-orange-700 dark:text-orange-300 border border-orange-500/35 shrink-0 whitespace-nowrap"
          >
            {t(locale, "task.needsInputBadge")}
          </span>
        )}
        {!hideProjectBadge && (
          <span
            className="px-1.5 py-0.5 rounded text-[10px] font-semibold truncate max-w-[96px]"
            style={{ backgroundColor: `${colorHex}22`, color: colorHex }}
          >
            {task.projectName}
          </span>
        )}
        {task.provider && (
          <span className="px-1.5 py-0.5 rounded text-[9.5px] font-medium bg-zinc-200/70 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400">
            {formatAgentProviderLabel(task.provider)}
          </span>
        )}
        <div className="flex-1" />
        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
          {task.previewURL && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenPreview(task.previewURL!);
              }}
              onContextMenu={(e) => {
                const linkMenuCtx = getGlobalLinkContextMenu();
                if (!linkMenuCtx) return;
                handleLinkContextMenu(e, {
                  href: task.previewURL!,
                  onLinkContextMenu: linkMenuCtx.openLinkContextMenu,
                  onOpenInAppBrowser: (url) => onOpenPreview(url),
                });
              }}
              title={t(locale, "sidebar.openInBrowserTitle")}
              className="p-1 rounded hover:bg-zinc-200/70 dark:hover:bg-zinc-700 text-zinc-500 cursor-pointer"
            >
              <Globe className="w-3 h-3" />
            </button>
          )}
          {task.status === "running" ? (
            <button
              type="button"
              data-testid="task-stop-worker"
              onClick={(e) => {
                e.stopPropagation();
                onStop();
              }}
              title={t(locale, "sidebar.stopWorker")}
              aria-label={`${task.title}: ${t(locale, "sidebar.stopWorker")}`}
              className="p-1 rounded hover:bg-rose-500/15 text-rose-500 cursor-pointer"
            >
              <Square className="w-3 h-3 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onMention();
              }}
              title={t(locale, "sidebar.mentionInChat")}
              className="p-1 rounded hover:bg-zinc-200/70 dark:hover:bg-zinc-700 text-zinc-500 cursor-pointer"
            >
              <MessageSquare className="w-3 h-3" />
            </button>
          )}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
            title={t(locale, "common.delete")}
            className="p-1 rounded hover:bg-rose-500/15 text-zinc-400 hover:text-rose-500 cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      </div>

      <div
        className={`text-[12.5px] font-semibold leading-snug line-clamp-2 ${
          isDone ? "text-zinc-600 dark:text-zinc-300" : "text-zinc-900 dark:text-zinc-100"
        }`}
      >
        {task.title}
      </div>

      {isNeedsInput && task.pendingUserAction?.summary && (
        <div
          data-testid="task-user-action-callout"
          className="mt-1.5 px-2 py-1 rounded-lg bg-orange-500/12 dark:bg-orange-500/15 border border-orange-500/30 text-[10.5px] leading-snug text-orange-800 dark:text-orange-200 flex items-start gap-1.5"
          title={task.pendingUserAction.summary}
        >
          <Hand className="w-3 h-3 text-orange-600 dark:text-orange-300 shrink-0 mt-0.5" />
          <span className="line-clamp-2 min-w-0">
            {task.pendingUserAction.kind && task.pendingUserAction.kind !== "other" && (
              <span className="font-semibold mr-1">
                [{formatTaskUserActionKindLabel(task.pendingUserAction.kind, locale)}]
              </span>
            )}
            {task.pendingUserAction.summary}
          </span>
        </div>
      )}

      {/* Current Project Branch & Git Worktree / Land Status Badges */}
      {(currentBranch || hasTaskGitBadge) && (
        <div
          data-testid="task-card-git-row"
          className="mt-1 flex flex-wrap items-center gap-1 min-w-0"
        >
          {currentBranch && (
            <ProjectBranchBadge
              branch={currentBranch}
              locale={locale}
              size="xs"
              maxWidthClass="max-w-full"
              testId="task-card-current-branch"
              focusable
            />
          )}
          {task.landStatus === "landed" && task.landedBranch ? (
            <BranchTooltip
              roleLabel={t(locale, "branch.tooltip.landedRole")}
              branchName={task.landedBranch}
              detail={
                task.worktreeBranch && task.worktreeBranch.trim() !== task.landedBranch.trim()
                  ? t(locale, "branch.tooltip.landedSourceDetail", {
                      branch: task.worktreeBranch.trim(),
                    })
                  : null
              }
              tone="emerald"
              focusable
              testId="task-landed-badge"
              tooltipTestId="task-landed-badge-tooltip"
              className="inline-flex items-center gap-1 px-1.5 py-0.25 rounded text-[9.5px] font-mono font-medium leading-tight bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 max-w-full truncate"
            >
              <GitMerge className="w-2.5 h-2.5 shrink-0" />
              <span className="truncate">Landed → {task.landedBranch}</span>
            </BranchTooltip>
          ) : task.landStatus === "pr_created" ? (
            <BranchTooltip
              roleLabel={t(locale, "branch.tooltip.prRole")}
              branchName={task.worktreeBranch ?? "PR Created"}
              detail={
                task.prUrl ??
                (parentBranch
                  ? t(locale, "branch.tooltip.worktreeBaseDetail", { branch: parentBranch })
                  : null)
              }
              tone="indigo"
              focusable
              testId="task-pr-badge"
              tooltipTestId="task-pr-badge-tooltip"
              className="inline-flex items-center gap-1 px-1.5 py-0.25 rounded text-[9.5px] font-mono font-medium leading-tight bg-indigo-500/12 text-indigo-600 dark:text-indigo-300 max-w-full truncate"
            >
              <GitPullRequest className="w-2.5 h-2.5 shrink-0" />
              <span className="truncate">PR · {task.worktreeBranch}</span>
            </BranchTooltip>
          ) : task.landStatus === "pushed" ? (
            <BranchTooltip
              roleLabel={t(locale, "branch.tooltip.pushedRole")}
              branchName={task.worktreeBranch ?? ""}
              detail={
                parentBranch
                  ? t(locale, "branch.tooltip.worktreeBaseDetail", { branch: parentBranch })
                  : null
              }
              tone="sky"
              focusable
              testId="task-pushed-badge"
              tooltipTestId="task-pushed-badge-tooltip"
              className="inline-flex items-center gap-1 px-1.5 py-0.25 rounded text-[9.5px] font-mono font-medium leading-tight bg-sky-500/12 text-sky-700 dark:text-sky-300 max-w-full truncate"
            >
              <GitPullRequest className="w-2.5 h-2.5 shrink-0" />
              <span className="truncate">Pushed · {task.worktreeBranch}</span>
            </BranchTooltip>
          ) : (
            task.worktreeBranch && (
              <>
                {showWorktreeBranchBadge && (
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
                      parentBranch
                        ? isPrMode
                          ? t(locale, "branch.tooltip.worktreeBaseDetail", { branch: parentBranch })
                          : t(locale, "branch.tooltip.worktreeLandTargetDetail", {
                              branch: parentBranch,
                            })
                        : null
                    }
                    tone={
                      task.landStatus === "conflict" || task.landStatus === "error"
                        ? "rose"
                        : "indigo"
                    }
                    focusable
                    testId="task-worktree-badge"
                    tooltipTestId="task-worktree-badge-tooltip"
                    className={`inline-flex items-center gap-1 px-1.5 py-0.25 rounded text-[9.5px] font-mono leading-tight max-w-full truncate ${
                      task.landStatus === "conflict" || task.landStatus === "error"
                        ? "bg-rose-500/12 text-rose-600 dark:text-rose-400 border border-rose-500/25"
                        : "bg-zinc-100/80 dark:bg-zinc-800/50 text-zinc-500 dark:text-zinc-400 border border-dashed border-zinc-300/80 dark:border-zinc-700/80"
                    }`}
                  >
                    <GitBranch className="w-2.5 h-2.5 shrink-0" />
                    <span className="truncate">{task.worktreeBranch}</span>
                  </BranchTooltip>
                )}
                {needsLand && task.status !== "running" && !isNeedsInput && (
                  <span
                    data-testid="task-unlanded-badge"
                    className="inline-flex items-center px-1.5 py-0.25 rounded text-[9.5px] font-semibold leading-tight bg-amber-500/15 text-amber-700 dark:text-amber-300 shrink-0"
                    title={doneBlockedReason ?? undefined}
                  >
                    {t(locale, "task.unlandedBadge")}
                  </span>
                )}
              </>
            )
          )}
        </div>
      )}

      {subagentStats && subagentStats.total > 0 && (
        <div className="mt-1 flex items-center min-w-0">
          {subagentStats.running > 0 ? (
            <span
              data-testid="task-subagents-pill"
              className="inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 border border-indigo-500/20 max-w-full truncate"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 animate-pulse shrink-0" />
              <Zap className="w-2.5 h-2.5 shrink-0" />
              <span className="truncate tabular-nums">
                {t(locale, "sidebar.subagentsRunning", {
                  running: subagentStats.running,
                  completed: subagentStats.completed,
                  total: subagentStats.total,
                })}
              </span>
            </span>
          ) : subagentStats.queued > 0 ? (
            <span
              data-testid="task-subagents-pill"
              className="inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-amber-500/12 text-amber-700 dark:text-amber-300 border border-amber-500/20 max-w-full truncate"
            >
              <Clock className="w-2.5 h-2.5 shrink-0" />
              <span className="truncate tabular-nums">
                {t(locale, "sidebar.subagentsQueuedOnly", {
                  queued: subagentStats.queued,
                  completed: subagentStats.completed,
                  total: subagentStats.total,
                })}
              </span>
            </span>
          ) : subagentStats.failed > 0 ? (
            <span
              data-testid="task-subagents-pill"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-amber-500/12 text-amber-700 dark:text-amber-300 border border-amber-500/25 max-w-full truncate"
            >
              <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
              <span className="truncate tabular-nums">
                {t(locale, "sidebar.subagentsWithFailures", {
                  completed: subagentStats.completed,
                  failed: subagentStats.failed,
                  total: subagentStats.total,
                })}
              </span>
            </span>
          ) : (
            <span
              data-testid="task-subagents-pill"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 max-w-full truncate"
            >
              <CheckCircle2 className="w-2.5 h-2.5 shrink-0" />
              <span className="truncate tabular-nums">
                {t(locale, "sidebar.subagentsDone", {
                  completed: subagentStats.completed,
                  total: subagentStats.total,
                })}
              </span>
            </span>
          )}
        </div>
      )}

      {task.reviewSummary &&
        task.reviewSummary.status !== "idle" &&
        task.reviewSummary.status !== "skipped" && (
          <div className="mt-1 flex items-center min-w-0">
            {task.reviewSummary.status === "running" ? (
              <span
                data-testid="task-review-pill"
                className="inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-violet-500/12 text-violet-700 dark:text-violet-300 border border-violet-500/25 max-w-full truncate"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-violet-500 animate-pulse shrink-0" />
                <Search className="w-2.5 h-2.5 shrink-0" />
                <span className="truncate">
                  {t(locale, "review.badgeRunning", {
                    round: Math.max(1, task.reviewSummary.latestRound),
                  })}
                </span>
              </span>
            ) : task.reviewSummary.status === "fixing" ? (
              <span
                data-testid="task-review-pill"
                className="inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-amber-500/12 text-amber-700 dark:text-amber-300 border border-amber-500/25 max-w-full truncate"
              >
                <Wrench className="w-2.5 h-2.5 shrink-0" />
                <span className="truncate tabular-nums">
                  {t(locale, "review.badgeFixing", {
                    used: Math.max(1, task.reviewSummary.fixIterationsUsed),
                    max: Math.max(1, task.reviewSummary.maxFixIterations),
                  })}
                </span>
              </span>
            ) : task.reviewSummary.status === "approved" ? (
              <span
                data-testid="task-review-pill"
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20 max-w-full truncate"
              >
                <CheckCircle2 className="w-2.5 h-2.5 shrink-0" />
                <span className="truncate">{t(locale, "review.badgeApproved")}</span>
              </span>
            ) : task.reviewSummary.status === "escalated" ||
              task.reviewSummary.status === "changes_requested" ? (
              <span
                data-testid="task-review-pill"
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/25 max-w-full truncate"
              >
                <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                <span className="truncate tabular-nums">
                  {t(
                    locale,
                    task.landStatus === "landed" ||
                      task.landStatus === "pushed" ||
                      task.landStatus === "pr_created"
                      ? "review.badgeChangesRequested"
                      : "review.badgeBlockers",
                    {
                      count: task.reviewSummary.activeBlockerCount,
                    },
                  )}
                </span>
              </span>
            ) : (
              <span
                data-testid="task-review-pill"
                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/25 max-w-full truncate"
              >
                <XCircle className="w-2.5 h-2.5 shrink-0" />
                <span className="truncate">{t(locale, "review.badgeError")}</span>
              </span>
            )}
          </div>
        )}

      {task.landError && (task.landStatus === "conflict" || task.landStatus === "error") && (
        <div
          data-testid="task-land-error"
          className="mt-1 flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] bg-rose-500/10 text-rose-600 dark:text-rose-400 truncate"
          title={task.landError}
        >
          <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
          <span className="truncate">{task.landError}</span>
        </div>
      )}

      <div className="mt-1.5 flex items-center justify-between gap-1.5 min-w-0">
        {subtitle && !(isNeedsInput && task.pendingUserAction?.summary) ? (
          <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate flex-1 min-w-0">
            {subtitle}
          </div>
        ) : (
          <div className="flex-1" />
        )}
        <div className="flex items-center gap-1 shrink-0">
          {isNeedsInput && (
            <button
              type="button"
              data-testid="task-quick-reply"
              onClick={(e) => {
                e.stopPropagation();
                onMention();
              }}
              title={t(locale, "task.replyToResumeTitle")}
              aria-label={`${task.title}: ${t(locale, "task.replyToResume")}`}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-semibold border bg-orange-500/15 border-orange-500/40 text-orange-700 dark:text-orange-200 hover:bg-orange-500/25 hover:border-orange-500/60 transition-colors shrink-0 cursor-pointer"
            >
              <MessageSquare className="w-2.5 h-2.5 shrink-0" />
              <span>{t(locale, "task.replyShort")}</span>
            </button>
          )}
          {canQuickLand && (
            <button
              type="button"
              disabled={isLanding}
              data-testid="task-quick-land"
              onClick={(e) => {
                e.stopPropagation();
                onLand?.(isPrMode ? { createPr: true } : undefined);
              }}
              title={
                isPrMode
                  ? t(locale, "sidebar.pushPrTitle", { branch: task.worktreeBranch ?? "" })
                  : parentBranch
                    ? t(locale, "sidebar.landToBranchTitle", {
                        branch: parentBranch,
                        mode: effectiveMode,
                      })
                    : t(locale, "sidebar.landChangesTitle", { mode: effectiveMode })
              }
              aria-label={`${task.title}: ${isPrMode ? "Push / PR" : "Land"}`}
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-medium border transition-colors shrink-0 ${
                isLanding
                  ? "bg-indigo-500/10 border-indigo-500/25 text-indigo-500 opacity-70 cursor-wait"
                  : task.landStatus === "conflict" || task.landStatus === "error"
                    ? "bg-amber-500/12 border-amber-500/35 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 cursor-pointer"
                    : "bg-indigo-500/10 border-indigo-500/25 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/20 hover:border-indigo-500/45 cursor-pointer"
              }`}
            >
              {isLanding ? (
                <Loader2 className="w-2.5 h-2.5 animate-spin" />
              ) : isPrMode ? (
                <GitPullRequest className="w-2.5 h-2.5" />
              ) : (
                <GitMerge className="w-2.5 h-2.5" />
              )}
              <span>{isLanding ? "..." : isPrMode ? "Push/PR" : "Land"}</span>
            </button>
          )}
          {quickTransition && (
            <button
              type="button"
              disabled={isQuickDoneBlocked}
              aria-disabled={isQuickDoneBlocked || undefined}
              data-testid={`task-quick-${quickTransition.action}`}
              onClick={(e) => {
                e.stopPropagation();
                if (
                  !canAutoRecheckOnDone &&
                  !validateManualTaskStatusTransition({
                    currentStatus: task.status,
                    nextStatus: quickTransition.nextStatus,
                    worktreePath: task.worktreePath,
                    worktreeBranch: task.worktreeBranch,
                    landStatus: task.landStatus,
                  }).ok
                ) {
                  return;
                }
                onUpdateStatus(quickTransition.nextStatus);
              }}
              title={
                canAutoRecheckOnDone
                  ? t(locale, "task.doneRecheckErrorTitle")
                  : (doneBlockedReason ?? quickTransition.title)
              }
              aria-label={`${task.title}: ${quickTransition.label}`}
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-medium border transition-colors shrink-0 ${
                isQuickDoneBlocked
                  ? "bg-zinc-100 dark:bg-zinc-800/60 border-zinc-200/80 dark:border-zinc-700/70 text-zinc-400 dark:text-zinc-500 opacity-60 cursor-not-allowed"
                  : isDone
                    ? "bg-zinc-100 dark:bg-zinc-800/80 border-zinc-200/90 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:bg-indigo-500/12 hover:border-indigo-500/35 hover:text-indigo-600 dark:hover:text-indigo-300 cursor-pointer"
                    : "bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 hover:border-emerald-500/40 cursor-pointer"
              }`}
            >
              {isDone ? <RotateCcw className="w-2.5 h-2.5" /> : <Check className="w-2.5 h-2.5" />}
              <span>{quickTransition.label}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export interface SidebarTaskCardProps {
  task: AgentTask;
  colorHex: string;
  effectiveMode?: IntegrationMode;
  parentBranch?: string | null;
  locale?: UiLocale;
  hideProjectBadge?: boolean;
  isSelected: boolean;
  onSelectTask: (id: string) => void;
  onOpenPreviewUrl: (url: string, task?: AgentTask) => void;
  onMentionTask: (task: AgentTask) => void;
  onUpdateTaskStatus: (taskId: string, status: AgentTaskStatus) => void;
  onStopWorker: (taskId: string) => void;
  onDeleteTask: (taskId: string) => void;
  onLandTask?: (taskId: string, options?: { createPr?: boolean }) => void;
}

/**
 * Memoized TaskCard variant that accepts stable task-level callbacks so list
 * renders avoid creating per-item closures and unchanged cards skip re-render.
 */
export const SidebarTaskCard: React.FC<SidebarTaskCardProps> = React.memo(function SidebarTaskCard({
  task,
  colorHex,
  effectiveMode = "feature-branch",
  parentBranch = null,
  locale = "ja",
  hideProjectBadge = false,
  isSelected,
  onSelectTask,
  onOpenPreviewUrl,
  onMentionTask,
  onUpdateTaskStatus,
  onStopWorker,
  onDeleteTask,
  onLandTask,
}) {
  return TaskCard({
    task,
    colorHex,
    effectiveMode,
    parentBranch,
    locale,
    hideProjectBadge,
    isSelected,
    onSelect: () => onSelectTask(task.id),
    onOpenPreview: (url) => onOpenPreviewUrl(url, task),
    onMention: () => onMentionTask(task),
    onUpdateStatus: (status) => onUpdateTaskStatus(task.id, status),
    onStop: () => onStopWorker(task.id),
    onDelete: () => onDeleteTask(task.id),
    onLand: onLandTask ? (opts) => onLandTask(task.id, opts) : undefined,
  });
});
