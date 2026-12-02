import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  FileText,
  Folder,
  GitBranch,
  GitMerge,
  GitPullRequest,
  Globe,
  Hand,
  Info,
  ListChecks,
  Loader2,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type {
  AgentTask,
  AgentTaskStatus,
  DefaultBranchSyncReason,
  DefaultBranchSyncResult,
  IntegrationMode,
  LandTaskResult,
  Project,
  SyncTaskLandStatusResult,
  TaskLandStatus,
  TaskStatusUpdateResult,
  TaskSubagentDetail,
  TaskWorktreeStatus,
  WorkerActivityEntry,
} from "../../shared/types.js";
import {
  formatTaskStatusLabel,
  formatTaskUserActionKindLabel,
  t,
  type UiLocale,
} from "../../shared/i18n.js";
import { BranchTooltip } from "./BranchTooltip.js";
import { ProjectBranchBadge } from "./ProjectBranchBadge.js";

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
import { formatTaskCode } from "../../shared/mentions.js";
import {
  canRecheckAndMarkDoneFromUi,
  getLocalizedMarkTaskDoneBlockedReason,
  requiresLandBeforeDone,
  validateManualTaskStatusTransition,
} from "../../shared/task-status.js";
import {
  getTaskProgressMessages,
  resolveTaskFinalReport,
  resolveTaskLiveProgressText,
} from "../../shared/worker-output.js";
import {
  filterTaskActivitiesBySource,
  formatToolLogSummary,
  partitionTaskActivities,
  type ActivitySourceFilter,
} from "../lib/activity-log.js";
import { ParallelSubagentsPanel } from "./ParallelSubagentsPanel.js";
import {
  getEffectiveProjectMode,
  getIntegrationModeOption,
} from "../lib/integration-mode.js";
import type { MarkdownImageCache } from "../lib/markdown-image-cache.js";
import type { MarkdownVideoCache } from "../lib/markdown-video-cache.js";
import { buildTaskMarkdownBasePath } from "../lib/task-event.js";
import { getQuickStatusTransition } from "../lib/task-sidebar.js";
import { handleExternalLinkContextMenu, useLinkContextMenu } from "./LinkContextMenu.js";
import { MarkdownView, type MarkdownOpenedImage } from "./MarkdownView.js";

export type TaskInspectorStatusUpdateResult =
  | TaskStatusUpdateResult
  | void
  | Promise<TaskStatusUpdateResult | void>;

export async function executeTaskInspectorStatusUpdate(options: {
  nextStatus: AgentTaskStatus;
  onUpdateStatus: (status: AgentTaskStatus) => TaskInspectorStatusUpdateResult;
  onClose: () => void;
  fallbackErrorMessage: string;
}): Promise<{ ok: boolean; error: string | null; closed: boolean }> {
  try {
    const result = await Promise.resolve(options.onUpdateStatus(options.nextStatus));
    if (result && result.ok === false) {
      return {
        ok: false,
        error: result.error?.trim() || options.fallbackErrorMessage,
        closed: false,
      };
    }
    const shouldClose = options.nextStatus === "done";
    if (shouldClose) {
      options.onClose();
    }
    return {
      ok: true,
      error: null,
      closed: shouldClose,
    };
  } catch (err) {
    const message =
      err instanceof Error && err.message.trim()
        ? err.message.trim()
        : options.fallbackErrorMessage;
    return {
      ok: false,
      error: message,
      closed: false,
    };
  }
}

export interface TaskInspectorQuickStatusButtonProps {
  task: Pick<AgentTask, "title" | "status" | "worktreePath" | "worktreeBranch" | "landStatus">;
  locale?: UiLocale;
  disabled?: boolean;
  onUpdateStatus: (status: AgentTaskStatus) => void;
}

export const TaskInspectorQuickStatusButton: React.FC<TaskInspectorQuickStatusButtonProps> = ({
  task,
  locale = "ja",
  disabled = false,
  onUpdateStatus,
}) => {
  const quickTransition = getQuickStatusTransition(task.status, locale);
  if (!quickTransition) {
    return null;
  }

  const isDone = task.status === "done";
  const doneBlockedReason =
    quickTransition.action === "done"
      ? getLocalizedMarkTaskDoneBlockedReason(task, locale)
      : null;
  const canAutoRecheckOnDone =
    quickTransition.action === "done" && canRecheckAndMarkDoneFromUi(task);
  const isBlocked = Boolean(doneBlockedReason) && !canAutoRecheckOnDone;
  const isDisabled = isBlocked || disabled;

  return (
    <button
      type="button"
      disabled={isDisabled}
      aria-disabled={isDisabled || undefined}
      data-testid={`inspector-quick-${quickTransition.action}`}
      onClick={(e) => {
        e.stopPropagation();
        if (disabled) {
          return;
        }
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
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[12px] font-medium border transition-colors shrink-0 ${
        isDisabled
          ? "bg-zinc-100 dark:bg-zinc-800/60 border-zinc-200/80 dark:border-zinc-700/70 text-zinc-400 dark:text-zinc-500 opacity-60 cursor-not-allowed"
          : isDone
            ? "bg-zinc-100 dark:bg-zinc-800/80 border-zinc-200/90 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-indigo-500/12 hover:border-indigo-500/35 hover:text-indigo-600 dark:hover:text-indigo-300 cursor-pointer"
            : "bg-emerald-500/15 border-emerald-500/35 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/25 hover:border-emerald-500/50 font-semibold cursor-pointer"
      }`}
    >
      {disabled ? (
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
      ) : isDone ? (
        <RotateCcw className="w-3.5 h-3.5" />
      ) : (
        <Check className="w-3.5 h-3.5" />
      )}
      <span>{quickTransition.label}</span>
    </button>
  );
};

export interface TaskStatusSelectProps {
  status: AgentTaskStatus;
  worktreePath?: string | null;
  worktreeBranch?: string | null;
  landStatus?: TaskLandStatus;
  locale?: UiLocale;
  disabled?: boolean;
  onUpdateStatus: (status: AgentTaskStatus) => void;
}

export const TaskStatusSelect: React.FC<TaskStatusSelectProps> = ({
  status,
  worktreePath,
  worktreeBranch,
  landStatus,
  locale = "ja",
  disabled = false,
  onUpdateStatus,
}) => {
  const doneBlockedReason = getLocalizedMarkTaskDoneBlockedReason(
    {
      status,
      worktreePath,
      worktreeBranch,
      landStatus,
    },
    locale,
  );
  const canAutoRecheckOnDone = canRecheckAndMarkDoneFromUi({
    status,
    worktreePath,
    worktreeBranch,
    landStatus,
  });
  const allowMarkDone = !doneBlockedReason || canAutoRecheckOnDone;
  return (
    <select
      data-testid="inspector-status-select"
      value={status}
      disabled={disabled}
      aria-label={t(locale, "inspector.statusAria")}
      title={
        canAutoRecheckOnDone
          ? t(locale, "task.doneRecheckErrorTitle")
          : allowMarkDone
            ? t(locale, "inspector.statusTitle")
            : doneBlockedReason!
      }
      onChange={(e) => {
        if (disabled) {
          return;
        }
        const nextStatus = e.target.value as AgentTaskStatus;
        if (
          !(nextStatus === "done" && canAutoRecheckOnDone) &&
          !validateManualTaskStatusTransition({
            currentStatus: status,
            nextStatus,
            worktreePath,
            worktreeBranch,
            landStatus,
          }).ok
        ) {
          return;
        }
        onUpdateStatus(nextStatus);
      }}
      className="text-[12px] rounded-lg px-2.5 py-1 bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 outline-none disabled:opacity-60 disabled:cursor-not-allowed"
    >
      <option value="queued">{formatTaskStatusLabel("queued", locale)}</option>
      <option value="running">{formatTaskStatusLabel("running", locale)}</option>
      <option value="needs_input">{formatTaskStatusLabel("needs_input", locale)}</option>
      <option value="needs_review">{formatTaskStatusLabel("needs_review", locale)}</option>
      <option
        value="done"
        data-testid="inspector-status-option-done"
        disabled={!allowMarkDone}
        title={allowMarkDone ? undefined : doneBlockedReason!}
      >
        {formatTaskStatusLabel("done", locale)}
      </option>
      <option value="failed">{formatTaskStatusLabel("failed", locale)}</option>
    </select>
  );
};

export interface TaskInspectorModalProps {
  task: AgentTask;
  project?: Project | null;
  projectColorHex: string;
  defaultIntegrationMode?: IntegrationMode;
  locale?: UiLocale;
  defaultToolLogExpanded?: boolean;
  defaultProgressLogExpanded?: boolean;
  onClose: () => void;
  onUpdateStatus: (status: AgentTaskStatus) => TaskInspectorStatusUpdateResult;
  onOpenPreviewUrl: (url: string) => void;
  onOpenPreviewUrlNewTab?: (url: string) => void;
  onOpenMarkdownFile?: (target: string, baseFilePath?: string) => void;
  onOpenImage?: (image: MarkdownOpenedImage) => void;
  onMentionInChat: () => void;
  onStopWorker: () => void;
  onLandTask?: (options?: { createPr?: boolean }) => Promise<LandTaskResult | void> | void;
  onSyncLandStatus?: () => Promise<SyncTaskLandStatusResult | void> | void;
  onForceMarkDone?: () => TaskInspectorStatusUpdateResult;
  onResolveConflictWithAI?: () => Promise<{ ok: boolean; error?: string } | void> | void;
  onCleanupWorktree?: () => Promise<void> | void;
  onGetSubagentDetail?: (subagentId: string) => Promise<TaskSubagentDetail | null>;
  onCancelSubagent?: (subagentId: string) => Promise<{ ok: boolean; error?: string } | void> | void;
  imageCache?: MarkdownImageCache;
  videoCache?: MarkdownVideoCache;
}

export const TaskInspectorModal: React.FC<TaskInspectorModalProps> = React.memo(({
  task,
  project = null,
  projectColorHex,
  defaultIntegrationMode = "feature-branch",
  locale = "ja",
  defaultToolLogExpanded,
  defaultProgressLogExpanded,
  onClose,
  onUpdateStatus,
  onOpenPreviewUrl,
  onOpenPreviewUrlNewTab,
  onOpenMarkdownFile,
  onOpenImage,
  onMentionInChat,
  onStopWorker,
  onLandTask,
  onSyncLandStatus,
  onForceMarkDone,
  onResolveConflictWithAI,
  onCleanupWorktree,
  onGetSubagentDetail,
  onCancelSubagent,
  imageCache,
  videoCache,
}) => {
  const [gitStatus, setGitStatus] = useState<string | null>(null);
  const [worktreeStatus, setWorktreeStatus] = useState<TaskWorktreeStatus | null>(null);
  const [isRefreshingGit, setIsRefreshingGit] = useState(false);
  const [isSyncingLand, setIsSyncingLand] = useState(false);
  const [syncLandFeedback, setSyncLandFeedback] = useState<string | null>(null);
  const [isStartingConflictResolve, setIsStartingConflictResolve] = useState(false);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const [statusUpdateError, setStatusUpdateError] = useState<string | null>(null);
  const isUpdatingStatusRef = useRef(false);
  const autoSyncedErrorTaskIdRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setStatusUpdateError(null);
    setSyncLandFeedback(null);
  }, [task.id, task.status, task.landStatus]);

  const handleStatusUpdate = useCallback(
    async (nextStatus: AgentTaskStatus) => {
      if (isUpdatingStatusRef.current) return;
      isUpdatingStatusRef.current = true;
      setIsUpdatingStatus(true);
      setStatusUpdateError(null);
      try {
        const outcome = await executeTaskInspectorStatusUpdate({
          nextStatus,
          onUpdateStatus,
          onClose: () => {
            if (mountedRef.current) {
              onClose();
            }
          },
          fallbackErrorMessage: t(locale, "inspector.statusUpdateError"),
        });
        if (mountedRef.current && !outcome.ok) {
          setStatusUpdateError(outcome.error);
        }
      } finally {
        isUpdatingStatusRef.current = false;
        if (mountedRef.current) {
          setIsUpdatingStatus(false);
        }
      }
    },
    [locale, onClose, onUpdateStatus],
  );

  const handleForceMarkDone = useCallback(async () => {
    if (!onForceMarkDone || isUpdatingStatusRef.current) return;
    isUpdatingStatusRef.current = true;
    setIsUpdatingStatus(true);
    setStatusUpdateError(null);
    try {
      const outcome = await executeTaskInspectorStatusUpdate({
        nextStatus: "done",
        onUpdateStatus: () => onForceMarkDone(),
        onClose: () => {
          if (mountedRef.current) {
            onClose();
          }
        },
        fallbackErrorMessage: t(locale, "inspector.statusUpdateError"),
      });
      if (mountedRef.current && !outcome.ok) {
        setStatusUpdateError(outcome.error);
      }
    } finally {
      isUpdatingStatusRef.current = false;
      if (mountedRef.current) {
        setIsUpdatingStatus(false);
      }
    }
  }, [locale, onClose, onForceMarkDone]);

  const subagents = task.subagents ?? [];
  const [activitySourceFilter, setActivitySourceFilter] = useState<ActivitySourceFilter>("all");

  useEffect(() => {
    setActivitySourceFilter("all");
  }, [task.id]);

  const filteredActivities = useMemo(
    () => filterTaskActivitiesBySource(task.activities, activitySourceFilter),
    [task.activities, activitySourceFilter],
  );

  const partitionedActivities = useMemo(
    () => partitionTaskActivities(filteredActivities),
    [filteredActivities],
  );
  const [isToolLogExpanded, setIsToolLogExpanded] = useState(
    defaultToolLogExpanded ?? !partitionedActivities.defaultToolLogCollapsed,
  );

  useEffect(() => {
    setIsToolLogExpanded(
      defaultToolLogExpanded ?? !partitionedActivities.defaultToolLogCollapsed,
    );
  }, [task.id, defaultToolLogExpanded, partitionedActivities.defaultToolLogCollapsed]);

  const isRunning = task.status === "running";
  const finalReportText = useMemo(() => resolveTaskFinalReport(task), [task]);
  const liveProgressText = useMemo(() => resolveTaskLiveProgressText(task), [task]);
  const progressMessages = useMemo(
    () => getTaskProgressMessages(task),
    [task.progressMessages],
  );
  const hasFinalReport = finalReportText.trim().length > 0;
  const hasLiveProgressText = liveProgressText.trim().length > 0;
  const computedDefaultProgressExpanded =
    defaultProgressLogExpanded ?? (!hasFinalReport && progressMessages.length > 0);
  const [isProgressLogExpanded, setIsProgressLogExpanded] = useState(
    computedDefaultProgressExpanded,
  );

  useEffect(() => {
    setIsProgressLogExpanded(computedDefaultProgressExpanded);
  }, [task.id, computedDefaultProgressExpanded]);

  const effectiveMode =
    worktreeStatus?.effectiveMode ?? getEffectiveProjectMode(project, defaultIntegrationMode);
  const modeOption = getIntegrationModeOption(effectiveMode, locale);
  const isLanding = task.landStatus === "landing";
  const needsLand = requiresLandBeforeDone(task);
  const hasWorktreeInfo = Boolean(
    task.worktreeBranch || task.worktreePath || task.landedBranch || task.prUrl || needsLand,
  );
  const hasActiveWorktree = Boolean(task.worktreePath?.trim() || task.worktreeBranch?.trim());
  const canLand =
    Boolean(onLandTask) &&
    (hasActiveWorktree || needsLand) &&
    task.status !== "running" &&
    task.landStatus !== "landed";
  const canRecheckLand = Boolean(onSyncLandStatus) && needsLand && task.status !== "running";
  const canForceDone =
    Boolean(onForceMarkDone) && needsLand && task.status !== "running" && task.status !== "done";
  const canResolveConflictWithAI =
    Boolean(onResolveConflictWithAI) &&
    task.landStatus === "conflict" &&
    Boolean(task.worktreePath) &&
    task.status !== "running";

  const refreshGitInfo = useCallback(async () => {
    if (typeof window === "undefined" || !window.conductor) return;
    setIsRefreshingGit(true);
    try {
      const [status, wt] = await Promise.all([
        window.conductor.getTaskGitStatus(task.id),
        window.conductor.getTaskWorktreeStatus(task.id),
      ]);
      setGitStatus(status);
      setWorktreeStatus(wt);
    } finally {
      setIsRefreshingGit(false);
    }
  }, [task.id]);

  const handleRecheckLand = useCallback(async () => {
    if (!onSyncLandStatus || isSyncingLand) return;
    setIsSyncingLand(true);
    setSyncLandFeedback(null);
    try {
      const res = await onSyncLandStatus();
      if (mountedRef.current && res && typeof res === "object" && "message" in res && res.message) {
        setSyncLandFeedback(res.message);
      }
      await refreshGitInfo();
    } finally {
      if (mountedRef.current) {
        setIsSyncingLand(false);
      }
    }
  }, [isSyncingLand, onSyncLandStatus, refreshGitInfo]);

  useEffect(() => {
    void refreshGitInfo();
  }, [
    refreshGitInfo,
    task.updatedAt,
    task.landStatus,
    project?.gitBranch,
    project?.integrationMode,
    defaultIntegrationMode,
  ]);

  useEffect(() => {
    if (!onSyncLandStatus || !canRecheckAndMarkDoneFromUi(task)) {
      return;
    }
    if (autoSyncedErrorTaskIdRef.current === task.id) {
      return;
    }
    autoSyncedErrorTaskIdRef.current = task.id;
    void Promise.resolve(onSyncLandStatus())
      .then((res) => {
        if (
          mountedRef.current &&
          res &&
          typeof res === "object" &&
          "updated" in res &&
          res.updated &&
          "message" in res &&
          res.message
        ) {
          setSyncLandFeedback(res.message);
        }
      })
      .catch(() => {
        // Non-fatal; user can still manually click Re-check Land or Land
      });
  }, [onSyncLandStatus, task]);

  const currentProjectBranch = worktreeStatus?.parentBranch ?? project?.gitBranch ?? null;

  const targetBranchDisplay =
    worktreeStatus?.suggestedTargetBranch ??
    (effectiveMode === "per-task-pr"
      ? task.worktreeBranch ?? null
      : project?.gitBranch ?? task.baseBranch ?? null);

  const taskMarkdownBasePath = useMemo(
    () => buildTaskMarkdownBasePath(task),
    [task.worktreePath, task.projectPath],
  );

  const linkMenuCtx = useLinkContextMenu();

  const handleOpenLatestOutputUrl = useCallback(
    (url: string) => {
      onOpenPreviewUrl(url);
      onClose();
    },
    [onOpenPreviewUrl, onClose],
  );

  const handleOpenLatestOutputUrlNewTab = useCallback(
    (url: string) => {
      (onOpenPreviewUrlNewTab ?? onOpenPreviewUrl)(url);
      onClose();
    },
    [onOpenPreviewUrlNewTab, onOpenPreviewUrl, onClose],
  );

  const handleInspectorUrlButtonContextMenu = useCallback(
    (e: React.MouseEvent<HTMLElement>, url: string) => {
      if (!linkMenuCtx) return;
      handleExternalLinkContextMenu(e, {
        href: url,
        onLinkContextMenu: linkMenuCtx.openLinkContextMenu,
        onOpenInAppBrowser: handleOpenLatestOutputUrl,
        onOpenInAppBrowserNewTab: handleOpenLatestOutputUrlNewTab,
      });
    },
    [linkMenuCtx, handleOpenLatestOutputUrl, handleOpenLatestOutputUrlNewTab],
  );

  const handleOpenLatestOutputMarkdownFile = useMemo(
    () =>
      onOpenMarkdownFile
        ? (target: string, base?: string) => {
            onOpenMarkdownFile(target, base);
            onClose();
          }
        : undefined,
    [onOpenMarkdownFile, onClose],
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-6"
      onClick={onClose}
    >
      <div
        className={`w-full ${subagents.length > 0 ? "max-w-3xl" : "max-w-2xl"} max-h-[86vh] flex flex-col rounded-2xl bg-white dark:bg-[#161a22] border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center gap-2.5 px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
          <span
            className="px-2 py-0.5 rounded-md font-mono text-[11px] font-semibold bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border border-indigo-500/25 shrink-0"
            title={`@${formatTaskCode(task.taskNumber)} / @${task.projectName}/${formatTaskCode(task.taskNumber)}`}
          >
            {formatTaskCode(task.taskNumber)}
          </span>
          <span
            className="px-2 py-0.5 rounded-full text-[11px] font-semibold shrink-0"
            style={{ backgroundColor: `${projectColorHex}22`, color: projectColorHex }}
          >
            {task.projectName}
          </span>
          <h2 className="text-[15px] font-semibold truncate flex-1 min-w-0">{task.title}</h2>
          <TaskInspectorQuickStatusButton
            task={task}
            locale={locale}
            disabled={isUpdatingStatus}
            onUpdateStatus={(nextStatus) => void handleStatusUpdate(nextStatus)}
          />
          <TaskStatusSelect
            status={task.status}
            worktreePath={task.worktreePath}
            worktreeBranch={task.worktreeBranch}
            landStatus={task.landStatus}
            locale={locale}
            disabled={isUpdatingStatus}
            onUpdateStatus={(nextStatus) => void handleStatusUpdate(nextStatus)}
          />
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {statusUpdateError && (
          <div
            role="alert"
            data-testid="inspector-status-error"
            className="mx-5 mt-3 rounded-lg px-3 py-2 bg-rose-500/10 border border-rose-500/25 text-[12px] text-rose-700 dark:text-rose-300 flex items-start gap-2 shrink-0"
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-rose-500" />
            <span className="flex-1 min-w-0">{statusUpdateError}</span>
            <button
              type="button"
              onClick={() => setStatusUpdateError(null)}
              aria-label={t(locale, "common.close")}
              className="p-0.5 rounded hover:bg-rose-500/15 text-rose-500 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 select-text">
          {task.status === "needs_input" && (
            <div
              data-testid="inspector-user-action-banner"
              className="rounded-xl p-4 bg-orange-50/90 dark:bg-orange-500/[0.10] border border-orange-400/60 dark:border-orange-500/45 space-y-2.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-7 h-7 rounded-lg bg-orange-500/18 text-orange-600 dark:text-orange-300 flex items-center justify-center shrink-0">
                    <Hand className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[12.5px] font-bold text-orange-800 dark:text-orange-200">
                        {t(locale, "inspector.userActionHeading")}
                      </span>
                      {task.pendingUserAction?.kind && task.pendingUserAction.kind !== "other" && (
                        <span className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-orange-500/20 text-orange-800 dark:text-orange-200 border border-orange-500/35">
                          {formatTaskUserActionKindLabel(task.pendingUserAction.kind, locale)}
                        </span>
                      )}
                    </div>
                    <div className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100 mt-0.5">
                      {task.pendingUserAction?.summary || t(locale, "inspector.userActionDefaultSummary")}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="inspector-reply-resume-btn"
                  onClick={() => {
                    onMentionInChat();
                    onClose();
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-semibold bg-orange-500 hover:bg-orange-600 text-white transition-colors shrink-0 cursor-pointer"
                >
                  <MessageSquare className="w-3.5 h-3.5 shrink-0" />
                  <span>{t(locale, "inspector.replyInChat")}</span>
                </button>
              </div>
              {task.pendingUserAction?.details &&
                task.pendingUserAction.details !== task.pendingUserAction.summary && (
                  <div className="rounded-lg p-3 bg-white/80 dark:bg-zinc-950/50 border border-orange-500/20 text-[12.5px]">
                    <MarkdownView
                      content={task.pendingUserAction.details}
                      locale={locale}
                      baseFilePath={taskMarkdownBasePath}
                      onOpenUrl={onOpenPreviewUrl}
                      onOpenUrlNewTab={handleOpenLatestOutputUrlNewTab}
                      onLinkContextMenu={
                        linkMenuCtx
                          ? (req) =>
                              linkMenuCtx.openLinkContextMenu({
                                ...req,
                                onOpenInAppBrowser: handleOpenLatestOutputUrl,
                                onOpenInAppBrowserNewTab: handleOpenLatestOutputUrlNewTab,
                              })
                          : undefined
                      }
                      onOpenMarkdownFile={onOpenMarkdownFile}
                      onOpenImage={onOpenImage}
                      imageCache={imageCache}
                      videoCache={videoCache}
                    />
                  </div>
                )}
              {task.pendingUserAction?.resumeHint && (
                <div className="text-[11.5px] text-orange-800 dark:text-orange-200 bg-orange-500/10 rounded-lg px-3 py-1.5 border border-orange-500/20">
                  <span className="font-semibold">{t(locale, "inspector.userActionResumeHint")}: </span>
                  <span>{task.pendingUserAction.resumeHint}</span>
                </div>
              )}
            </div>
          )}

          {(task.projectPath || currentProjectBranch) && (
            <div className="flex items-center justify-between gap-2 text-[11.5px] font-mono text-zinc-500 min-w-0">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                {task.projectPath && (
                  <>
                    <Folder className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{task.projectPath}</span>
                  </>
                )}
              </div>
              {currentProjectBranch && (
                <ProjectBranchBadge
                  branch={currentProjectBranch}
                  locale={locale}
                  size="sm"
                  maxWidthClass="max-w-[200px]"
                  testId="inspector-current-project-branch"
                  focusable
                />
              )}
            </div>
          )}

          {/* Git Worktree & Integration Panel */}
          {hasWorktreeInfo && (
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
                    onClick={() => void refreshGitInfo()}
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
                    <span>{t(locale, "inspector.parentDirty")}</span>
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

              {task.prUrl && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    data-testid="inspector-pr-url-btn"
                    onClick={() => {
                      onOpenPreviewUrl(task.prUrl!);
                      onClose();
                    }}
                    onContextMenu={(e) => handleInspectorUrlButtonContextMenu(e, task.prUrl!)}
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
                      onClick={() => void handleRecheckLand()}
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
                      onClick={() => void handleForceMarkDone()}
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
          )}

          {/* Parallel Subagents Panel */}
          {subagents.length > 0 && (
            <ParallelSubagentsPanel
              taskId={task.id}
              subagents={subagents}
              summary={task.subagentSummary}
              locale={locale}
              onGetDetail={onGetSubagentDetail}
              onCancelSubagent={onCancelSubagent}
            />
          )}

          {task.summary && (
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 mb-1">
                {t(locale, "inspector.summary")}
              </div>
              <p className="text-[13px] text-zinc-700 dark:text-zinc-300">{task.summary}</p>
            </div>
          )}

          {gitStatus && !worktreeStatus?.diffSummary && (
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 mb-1">
                Git Status
              </div>
              <pre className="p-2.5 rounded-lg bg-zinc-100 dark:bg-zinc-900 text-[11.5px] font-mono text-zinc-600 dark:text-zinc-300 overflow-x-auto max-h-32">
                {gitStatus}
              </pre>
            </div>
          )}

          {isRunning && (progressMessages.length > 0 || hasLiveProgressText || task.currentStep) && (
            <div data-testid="inspector-live-progress" className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-indigo-500 dark:text-indigo-400">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>{t(locale, "inspector.liveProgress")}</span>
                </div>
                {task.currentStep && (
                  <span
                    data-testid="inspector-live-current-step"
                    className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border border-indigo-500/20 truncate max-w-[65%]"
                    title={task.currentStep}
                  >
                    {task.currentStep}
                  </span>
                )}
              </div>

              {progressMessages.length > 0 && (
                <div
                  data-testid="inspector-live-progress-history"
                  className="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 divide-y divide-zinc-200/60 dark:divide-zinc-800/70 max-h-60 overflow-y-auto"
                >
                  {progressMessages.map((entry, index) => (
                    <div
                      key={entry.id}
                      data-testid="inspector-progress-log-item"
                      className="px-3.5 py-2.5 text-[12.5px] text-zinc-700 dark:text-zinc-300 space-y-1"
                    >
                      <div className="flex items-center gap-2 text-[10.5px] font-mono text-zinc-400 tabular-nums">
                        <span>#{index + 1}</span>
                        {entry.timestamp && <span>{formatProgressTime(entry.timestamp)}</span>}
                      </div>
                      <MarkdownView
                        content={entry.text}
                        locale={locale}
                        baseFilePath={taskMarkdownBasePath}
                        imageCache={imageCache}
                        videoCache={videoCache}
                        onOpenUrl={handleOpenLatestOutputUrl}
                        onOpenUrlNewTab={handleOpenLatestOutputUrlNewTab}
                        onOpenMarkdownFile={handleOpenLatestOutputMarkdownFile}
                        onOpenImage={onOpenImage}
                      />
                    </div>
                  ))}
                </div>
              )}

              {hasLiveProgressText && (
                <div
                  data-testid="inspector-live-output"
                  className="p-3.5 rounded-xl bg-indigo-500/[0.04] dark:bg-indigo-500/[0.07] border border-indigo-500/25 space-y-1.5"
                >
                  <div className="flex items-center gap-1.5 text-[10.5px] font-semibold text-indigo-600 dark:text-indigo-300">
                    <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 animate-pulse" />
                    <span>{t(locale, "inspector.streamingNow")}</span>
                  </div>
                  <MarkdownView
                    content={liveProgressText}
                    locale={locale}
                    baseFilePath={taskMarkdownBasePath}
                    imageCache={imageCache}
                    videoCache={videoCache}
                    onOpenUrl={handleOpenLatestOutputUrl}
                    onOpenUrlNewTab={handleOpenLatestOutputUrlNewTab}
                    onOpenMarkdownFile={handleOpenLatestOutputMarkdownFile}
                    onOpenImage={onOpenImage}
                  />
                </div>
              )}
            </div>
          )}

          {!isRunning && hasFinalReport && (
            <div data-testid="inspector-latest-output">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 mb-1.5">
                {t(locale, "inspector.finalReport")}
              </div>
              <div className="p-3.5 rounded-xl bg-zinc-50 dark:bg-zinc-900/80 border border-zinc-200/80 dark:border-zinc-800">
                <MarkdownView
                  content={finalReportText}
                  locale={locale}
                  baseFilePath={taskMarkdownBasePath}
                  imageCache={imageCache}
                  videoCache={videoCache}
                  onOpenUrl={handleOpenLatestOutputUrl}
                  onOpenUrlNewTab={handleOpenLatestOutputUrlNewTab}
                  onOpenMarkdownFile={handleOpenLatestOutputMarkdownFile}
                  onOpenImage={onOpenImage}
                />
              </div>
            </div>
          )}

          {!isRunning && progressMessages.length > 0 && (
            <div
              data-testid="inspector-progress-log-section"
              className="rounded-xl border border-zinc-200/70 dark:border-zinc-800/80 bg-zinc-50/70 dark:bg-zinc-900/50 overflow-hidden"
            >
              <button
                type="button"
                data-testid="inspector-progress-log-toggle"
                aria-expanded={isProgressLogExpanded}
                aria-label={
                  isProgressLogExpanded
                    ? t(locale, "inspector.progressLogCollapseAria")
                    : t(locale, "inspector.progressLogExpandAria")
                }
                onClick={() => setIsProgressLogExpanded((prev) => !prev)}
                className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-[12px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100/90 dark:hover:bg-zinc-800/60 transition-colors cursor-pointer"
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <ListChecks className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                  <span className="truncate">
                    {t(locale, "inspector.progressLogSummary", {
                      count: progressMessages.length,
                    })}
                  </span>
                </span>
                <ChevronRight
                  className={`w-3.5 h-3.5 text-zinc-400 shrink-0 transition-transform duration-150 ${
                    isProgressLogExpanded ? "rotate-90" : ""
                  }`}
                />
              </button>

              {isProgressLogExpanded && (
                <div
                  data-testid="inspector-progress-log-list"
                  className="border-t border-zinc-200/70 dark:border-zinc-800/80 max-h-72 overflow-y-auto divide-y divide-zinc-200/60 dark:divide-zinc-800/70"
                >
                  {progressMessages.map((entry, index) => (
                    <div
                      key={entry.id}
                      data-testid="inspector-progress-log-item"
                      className="px-3.5 py-2.5 bg-white/60 dark:bg-zinc-950/30 space-y-1 text-[12.5px]"
                    >
                      <div className="flex items-center gap-2 text-[10.5px] font-mono text-zinc-400 tabular-nums">
                        <span>#{index + 1}</span>
                        {entry.timestamp && <span>{formatProgressTime(entry.timestamp)}</span>}
                      </div>
                      <MarkdownView
                        content={entry.text}
                        locale={locale}
                        baseFilePath={taskMarkdownBasePath}
                        imageCache={imageCache}
                        videoCache={videoCache}
                        onOpenUrl={handleOpenLatestOutputUrl}
                        onOpenUrlNewTab={handleOpenLatestOutputUrlNewTab}
                        onOpenMarkdownFile={handleOpenLatestOutputMarkdownFile}
                        onOpenImage={onOpenImage}
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {task.activities.length > 0 && (
            <div data-testid="inspector-activity-section" className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                  {t(locale, "inspector.activityLog", { count: filteredActivities.length })}
                </div>
                {subagents.length > 0 && (
                  <div
                    data-testid="inspector-activity-filters"
                    className="flex flex-wrap items-center gap-1"
                  >
                    <button
                      type="button"
                      data-testid="inspector-activity-filter-all"
                      onClick={() => setActivitySourceFilter("all")}
                      className={`px-2 py-0.5 rounded-md text-[10.5px] font-medium transition-colors cursor-pointer ${
                        activitySourceFilter === "all"
                          ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30"
                          : "bg-zinc-100 dark:bg-zinc-800/80 text-zinc-500 dark:text-zinc-400 border border-transparent hover:text-zinc-800 dark:hover:text-zinc-200"
                      }`}
                    >
                      {t(locale, "inspector.activityFilterAll")}
                    </button>
                    <button
                      type="button"
                      data-testid="inspector-activity-filter-parent"
                      onClick={() => setActivitySourceFilter("parent")}
                      className={`px-2 py-0.5 rounded-md text-[10.5px] font-medium transition-colors cursor-pointer ${
                        activitySourceFilter === "parent"
                          ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30"
                          : "bg-zinc-100 dark:bg-zinc-800/80 text-zinc-500 dark:text-zinc-400 border border-transparent hover:text-zinc-800 dark:hover:text-zinc-200"
                      }`}
                    >
                      {t(locale, "inspector.activityFilterParent")}
                    </button>
                    {subagents.map((sub) => {
                      const filterKey: ActivitySourceFilter = `subagent:${sub.id}`;
                      const active = activitySourceFilter === filterKey;
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          data-testid={`inspector-activity-filter-subagent-${sub.id}`}
                          onClick={() => setActivitySourceFilter(filterKey)}
                          className={`px-2 py-0.5 rounded-md text-[10.5px] font-medium transition-colors cursor-pointer max-w-[140px] truncate ${
                            active
                              ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30"
                              : "bg-zinc-100 dark:bg-zinc-800/80 text-zinc-500 dark:text-zinc-400 border border-transparent hover:text-zinc-800 dark:hover:text-zinc-200"
                          }`}
                          title={`${sub.role} (${sub.id})`}
                        >
                          {sub.role}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {partitionedActivities.highSignal.length > 0 && (
                <div data-testid="inspector-high-signal-activities" className="space-y-1.5">
                  {partitionedActivities.highSignal.map((act) => (
                    <HighSignalActivityItem key={act.id} activity={act} />
                  ))}
                </div>
              )}

              {partitionedActivities.toolActivities.length > 0 && (
                <div
                  data-testid="inspector-tool-log-section"
                  className="rounded-xl border border-zinc-200/70 dark:border-zinc-800/80 bg-zinc-50/70 dark:bg-zinc-900/50 overflow-hidden"
                >
                  <button
                    type="button"
                    data-testid="inspector-tool-log-toggle"
                    aria-expanded={isToolLogExpanded}
                    aria-label={
                      isToolLogExpanded
                        ? t(locale, "inspector.toolLogCollapseAria")
                        : t(locale, "inspector.toolLogExpandAria")
                    }
                    onClick={() => setIsToolLogExpanded((prev) => !prev)}
                    className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-[12px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100/90 dark:hover:bg-zinc-800/60 transition-colors cursor-pointer"
                  >
                    <span className="flex items-center gap-1.5 min-w-0">
                      <Terminal className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                      <span className="truncate">
                        {formatToolLogSummary(
                          partitionedActivities.toolActivities.length,
                          partitionedActivities.toolCounts,
                          locale,
                        )}
                      </span>
                    </span>
                    <ChevronRight
                      className={`w-3.5 h-3.5 text-zinc-400 shrink-0 transition-transform duration-150 ${
                        isToolLogExpanded ? "rotate-90" : ""
                      }`}
                    />
                  </button>

                  {isToolLogExpanded && (
                    <div
                      data-testid="inspector-tool-log-list"
                      className="border-t border-zinc-200/70 dark:border-zinc-800/80 max-h-72 overflow-y-auto divide-y divide-zinc-200/60 dark:divide-zinc-800/70"
                    >
                      {partitionedActivities.toolActivities.map((act, index) => (
                        <div
                          key={act.id}
                          data-testid="inspector-tool-log-item"
                          className="px-3 py-2 bg-white/60 dark:bg-zinc-950/30"
                        >
                          <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-zinc-700 dark:text-zinc-300">
                            <span className="text-[10px] font-mono text-zinc-400 tabular-nums shrink-0">
                              #{index + 1}
                            </span>
                            <Terminal className="w-3 h-3 text-zinc-400 shrink-0" />
                            <span className="font-mono truncate">{act.title}</span>
                          </div>
                          {act.detail && (
                            <pre className="mt-1 pl-5 text-[11px] font-mono text-zinc-500 dark:text-zinc-400 whitespace-pre-wrap line-clamp-6">
                              {act.detail}
                            </pre>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div
          data-testid="inspector-footer"
          className="flex items-center gap-2 px-5 py-3 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/40"
        >
          {task.previewURL && (
            <button
              type="button"
              data-testid="inspector-preview-url-btn"
              onClick={() => {
                onOpenPreviewUrl(task.previewURL!);
                onClose();
              }}
              onContextMenu={(e) => handleInspectorUrlButtonContextMenu(e, task.previewURL!)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-indigo-500 text-white hover:bg-indigo-600 transition-colors cursor-pointer"
            >
              <Globe className="w-3.5 h-3.5" />
              {t(locale, "inspector.openInBrowser")}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              onMentionInChat();
              onClose();
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-zinc-200/80 dark:bg-zinc-800 hover:bg-zinc-300/70 dark:hover:bg-zinc-700 transition-colors cursor-pointer"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            {t(locale, "sidebar.mentionInChat")}
          </button>
          <div className="flex-1" />
          {task.status === "running" && (
            <button
              type="button"
              onClick={onStopWorker}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-rose-500/15 text-rose-600 dark:text-rose-400 hover:bg-rose-500/25 transition-colors cursor-pointer"
            >
              <Square className="w-3 h-3 fill-current" />
              {t(locale, "sidebar.stopWorker")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
});

const HighSignalActivityItem: React.FC<{ activity: WorkerActivityEntry }> = ({ activity }) => {
  const isError = activity.kind === "error";
  const isMessage = activity.kind === "message";
  const isSystem = activity.kind === "system";

  const containerClass = isError
    ? "bg-rose-500/10 border-rose-500/25 text-rose-700 dark:text-rose-300"
    : isMessage
      ? "bg-indigo-500/[0.06] border-indigo-500/20 text-zinc-800 dark:text-zinc-200"
      : "bg-zinc-100/80 dark:bg-zinc-900/70 border-zinc-200/60 dark:border-zinc-800/80 text-zinc-800 dark:text-zinc-200";

  return (
    <div
      data-testid={`inspector-activity-${activity.kind}`}
      className={`p-2.5 rounded-lg border ${containerClass}`}
    >
      <div className="flex items-center gap-1.5 text-[12px] font-medium">
        {isError ? (
          <AlertTriangle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
        ) : isMessage ? (
          <MessageSquare className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
        ) : isSystem ? (
          <Info className="w-3.5 h-3.5 text-sky-500 shrink-0" />
        ) : (
          <FileText className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
        )}
        {activity.subagentLabel && (
          <span className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 shrink-0">
            {activity.subagentLabel}
          </span>
        )}
        <span>{activity.title}</span>
      </div>
      {activity.detail && (
        <pre className="mt-1 text-[11px] font-mono text-zinc-500 dark:text-zinc-400 whitespace-pre-wrap line-clamp-6">
          {activity.detail}
        </pre>
      )}
    </div>
  );
};

function formatProgressTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}
