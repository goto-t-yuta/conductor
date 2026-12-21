import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Folder, Globe, MessageSquare, Square, X } from "lucide-react";
import type {
  AgentTask,
  AgentTaskStatus,
  ApplyReviewFixesOptions,
  IntegrationMode,
  LandTaskResult,
  Project,
  RunTaskReviewOptions,
  SyncTaskLandStatusResult,
  TaskSubagentDetail,
} from "../../shared/types.js";
import { isNonDefaultWorkingBranch } from "../../shared/git-branch.js";
import { t, type UiLocale } from "../../shared/i18n.js";
import { formatTaskCode } from "../../shared/mentions.js";
import { canRecheckAndMarkDoneFromUi, requiresLandBeforeDone } from "../../shared/task-status.js";
import {
  getTaskProgressMessages,
  resolveTaskFinalReport,
  resolveTaskLiveProgressText,
} from "../../shared/worker-output.js";
import { getEffectiveProjectMode } from "../lib/integration-mode.js";
import type { MarkdownImageCache } from "../lib/markdown-image-cache.js";
import type { MarkdownVideoCache } from "../lib/markdown-video-cache.js";
import { buildTaskMarkdownBasePath } from "../lib/task-event.js";
import {
  handleLinkContextMenu,
  useLinkContextMenu,
  type OpenLinkContextMenuRequest,
} from "./LinkContextMenu.js";
import type { MarkdownOpenedImage } from "./MarkdownView.js";
import { ParallelSubagentsPanel } from "./ParallelSubagentsPanel.js";
import { ProjectBranchBadge } from "./ProjectBranchBadge.js";
import { InspectorActivitySection } from "./inspector/InspectorActivitySection.js";
import { InspectorOutputSection } from "./inspector/InspectorOutputSection.js";
import { InspectorReviewSection } from "./inspector/InspectorReviewSection.js";
import { InspectorUserActionBanner } from "./inspector/InspectorUserActionBanner.js";
import { InspectorWorktreeSection } from "./inspector/InspectorWorktreeSection.js";
import { TaskInspectorFrame } from "./inspector/TaskInspectorFrame.js";
import {
  executeTaskInspectorStatusUpdate,
  TaskInspectorQuickStatusButton,
  TaskStatusSelect,
  type TaskInspectorQuickStatusButtonProps,
  type TaskInspectorStatusUpdateResult,
  type TaskStatusSelectProps,
} from "./inspector/TaskStatusControls.js";
import { useTaskGitInspector } from "./inspector/useTaskGitInspector.js";

export {
  executeTaskInspectorStatusUpdate,
  TaskInspectorQuickStatusButton,
  TaskStatusSelect,
  type TaskInspectorQuickStatusButtonProps,
  type TaskInspectorStatusUpdateResult,
  type TaskStatusSelectProps,
};

const MAX_HYDRATED_TASK_DETAIL_CACHE_ENTRIES = 24;
const hydratedTaskDetailCache = new Map<string, AgentTask>();

function buildHydratedTaskCacheKey(taskId: string, updatedAt: string): string {
  return `${taskId}::${updatedAt}`;
}

function getCachedHydratedTaskDetail(taskId: string, updatedAt: string): AgentTask | null {
  const key = buildHydratedTaskCacheKey(taskId, updatedAt);
  const cached = hydratedTaskDetailCache.get(key);
  if (!cached) return null;
  hydratedTaskDetailCache.delete(key);
  hydratedTaskDetailCache.set(key, cached);
  return cached;
}

function setCachedHydratedTaskDetail(taskId: string, updatedAt: string, detail: AgentTask): void {
  const key = buildHydratedTaskCacheKey(taskId, updatedAt);
  if (hydratedTaskDetailCache.has(key)) {
    hydratedTaskDetailCache.delete(key);
  }
  hydratedTaskDetailCache.set(key, detail);
  if (hydratedTaskDetailCache.size > MAX_HYDRATED_TASK_DETAIL_CACHE_ENTRIES) {
    const oldestKey = hydratedTaskDetailCache.keys().next().value;
    if (oldestKey !== undefined) {
      hydratedTaskDetailCache.delete(oldestKey);
    }
  }
}

export function clearTaskDetailHydrationCache(): void {
  hydratedTaskDetailCache.clear();
}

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
  onOpenCodeFile?: (filePath: string, line?: number | null, endLine?: number | null) => void;
  onOpenImage?: (image: MarkdownOpenedImage) => void;
  onMentionInChat: () => void;
  onStopWorker: () => void;
  onLandTask?: (options?: {
    createPr?: boolean;
    overrideReviewBlocker?: boolean;
  }) => Promise<LandTaskResult | void> | void;
  onRunTaskReview?: (
    options?: RunTaskReviewOptions,
  ) => Promise<{ ok: boolean; error?: string } | void> | void;
  onCancelTaskReview?: () => Promise<{ ok: boolean; error?: string } | void> | void;
  onApplyReviewFixes?: (
    options?: ApplyReviewFixesOptions,
  ) => Promise<{ ok: boolean; error?: string } | void> | void;
  onDismissReviewFinding?: (
    findingId: string,
    reason?: string,
  ) => Promise<{ ok: boolean; error?: string } | void> | void;
  onSyncLandStatus?: () => Promise<SyncTaskLandStatusResult | void> | void;
  onForceMarkDone?: () => TaskInspectorStatusUpdateResult;
  onResolveConflictWithAI?: () => Promise<{ ok: boolean; error?: string } | void> | void;
  onCleanupWorktree?: () => Promise<void> | void;
  onGetSubagentDetail?: (subagentId: string) => Promise<TaskSubagentDetail | null>;
  onCancelSubagent?: (subagentId: string) => Promise<{ ok: boolean; error?: string } | void> | void;
  imageCache?: MarkdownImageCache;
  videoCache?: MarkdownVideoCache;
}

export const TaskInspectorModal: React.FC<TaskInspectorModalProps> = React.memo(
  function TaskInspectorModal({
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
    onOpenCodeFile,
    onOpenImage,
    onMentionInChat,
    onStopWorker,
    onLandTask,
    onRunTaskReview,
    onCancelTaskReview,
    onApplyReviewFixes,
    onDismissReviewFinding,
    onSyncLandStatus,
    onForceMarkDone,
    onResolveConflictWithAI,
    onCleanupWorktree,
    onGetSubagentDetail,
    onCancelSubagent,
    imageCache,
    videoCache,
  }) {
    const [isSyncingLand, setIsSyncingLand] = useState(false);
    const [syncLandFeedback, setSyncLandFeedback] = useState<string | null>(null);
    const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
    const [statusUpdateError, setStatusUpdateError] = useState<string | null>(null);
    const [hydratedDetail, setHydratedDetail] = useState<AgentTask | null>(() =>
      getCachedHydratedTaskDetail(task.id, task.updatedAt),
    );
    const [isHydratingDetails, setIsHydratingDetails] = useState(false);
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
      const needsHydration =
        Boolean(task.hasArchivedDetails) &&
        (task.activities.length === 0 || (!task.finalReport && !task.latestOutput));
      if (!needsHydration) {
        setHydratedDetail(null);
        setIsHydratingDetails(false);
        return;
      }

      const cached = getCachedHydratedTaskDetail(task.id, task.updatedAt);
      if (cached) {
        setHydratedDetail(cached);
        setIsHydratingDetails(false);
        return;
      }

      setHydratedDetail(null);
      if (typeof window === "undefined" || !window.conductor?.getTaskDetail) {
        setIsHydratingDetails(false);
        return;
      }
      let cancelled = false;
      setIsHydratingDetails(true);
      void window.conductor
        .getTaskDetail(task.id)
        .then((detail) => {
          if (!cancelled && mountedRef.current && detail && detail.id === task.id) {
            setCachedHydratedTaskDetail(task.id, task.updatedAt, detail);
            setHydratedDetail(detail);
          }
        })
        .catch(() => {
          // non-fatal; compacted task summary remains visible
        })
        .finally(() => {
          if (!cancelled && mountedRef.current) {
            setIsHydratingDetails(false);
          }
        });
      return () => {
        cancelled = true;
      };
    }, [
      task.id,
      task.updatedAt,
      task.hasArchivedDetails,
      task.activities.length,
      task.finalReport,
      task.latestOutput,
    ]);

    useEffect(() => {
      setStatusUpdateError(null);
      setSyncLandFeedback(null);
    }, [task.id, task.status, task.landStatus]);

    const hasActiveWorktree = Boolean(task.worktreePath?.trim() || task.worktreeBranch?.trim());

    const { gitStatus, worktreeStatus, isRefreshingGit, refreshGitInfo } = useTaskGitInspector({
      taskId: task.id,
      taskUpdatedAt: task.updatedAt,
      taskLandStatus: task.landStatus,
      projectGitBranch: project?.gitBranch,
      projectIntegrationMode: project?.integrationMode,
      defaultIntegrationMode,
      hasActiveWorktree,
    });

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

    const handleStatusUpdateVoid = useCallback(
      (nextStatus: AgentTaskStatus) => {
        void handleStatusUpdate(nextStatus);
      },
      [handleStatusUpdate],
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

    const handleForceMarkDoneVoid = useCallback(() => {
      void handleForceMarkDone();
    }, [handleForceMarkDone]);

    const handleRecheckLand = useCallback(async () => {
      if (!onSyncLandStatus || isSyncingLand) return;
      setIsSyncingLand(true);
      setSyncLandFeedback(null);
      try {
        const res = await onSyncLandStatus();
        if (
          mountedRef.current &&
          res &&
          typeof res === "object" &&
          "message" in res &&
          res.message
        ) {
          setSyncLandFeedback(res.message);
        }
        await refreshGitInfo();
      } finally {
        if (mountedRef.current) {
          setIsSyncingLand(false);
        }
      }
    }, [isSyncingLand, onSyncLandStatus, refreshGitInfo]);

    const handleRecheckLandVoid = useCallback(() => {
      void handleRecheckLand();
    }, [handleRecheckLand]);

    const handleRefreshGitInfoVoid = useCallback(() => {
      void refreshGitInfo();
    }, [refreshGitInfo]);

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

    const effectiveTask = useMemo(() => {
      if (!hydratedDetail || hydratedDetail.id !== task.id) return task;
      return {
        ...task,
        activities: task.activities.length > 0 ? task.activities : hydratedDetail.activities,
        latestOutput: task.latestOutput.length > 0 ? task.latestOutput : hydratedDetail.latestOutput,
        ...(task.finalReport !== undefined
          ? { finalReport: task.finalReport }
          : hydratedDetail.finalReport !== undefined
            ? { finalReport: hydratedDetail.finalReport }
            : {}),
        ...(task.workerPrompt !== undefined
          ? { workerPrompt: task.workerPrompt }
          : hydratedDetail.workerPrompt !== undefined
            ? { workerPrompt: hydratedDetail.workerPrompt }
            : {}),
        ...(task.lastWorkerPrompt !== undefined
          ? { lastWorkerPrompt: task.lastWorkerPrompt }
          : hydratedDetail.lastWorkerPrompt !== undefined
            ? { lastWorkerPrompt: hydratedDetail.lastWorkerPrompt }
            : {}),
        progressMessages:
          task.progressMessages && task.progressMessages.length > 0
            ? task.progressMessages
            : hydratedDetail.progressMessages,
        subagents:
          hydratedDetail.subagents && hydratedDetail.subagents.length > 0
            ? hydratedDetail.subagents
            : task.subagents,
      };
    }, [task, hydratedDetail]);

    const subagents = effectiveTask.subagents ?? [];
    const isRunning = effectiveTask.status === "running";
    const finalReportText = useMemo(() => resolveTaskFinalReport(effectiveTask), [effectiveTask]);
    const liveProgressText = useMemo(() => resolveTaskLiveProgressText(effectiveTask), [effectiveTask]);
    const progressMessages = useMemo(
      () => getTaskProgressMessages(effectiveTask),
      [effectiveTask.progressMessages],
    );

    const effectiveMode =
      worktreeStatus?.effectiveMode ?? getEffectiveProjectMode(project, defaultIntegrationMode);
    const isLanding = task.landStatus === "landing";
    const needsLand = requiresLandBeforeDone(task);
    const hasWorktreeInfo = Boolean(
      task.worktreeBranch || task.worktreePath || task.landedBranch || task.prUrl || needsLand,
    );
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

    const currentProjectBranch = worktreeStatus?.parentBranch ?? project?.gitBranch ?? null;

    const targetBranchDisplay =
      worktreeStatus?.suggestedTargetBranch ??
      (effectiveMode === "per-task-pr"
        ? task.worktreeBranch ?? null
        : task.landBranch ??
          (effectiveMode === "feature-branch"
            ? isNonDefaultWorkingBranch(project?.gitBranch)
              ? project?.gitBranch ?? null
              : "conductor/land"
            : project?.gitBranch ?? task.baseBranch ?? null));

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

    const handleOpenLatestOutputCodeFile = useMemo(
      () =>
        onOpenCodeFile
          ? (filePath: string, line?: number | null, endLine?: number | null) => {
              onOpenCodeFile(filePath, line, endLine);
              onClose();
            }
          : undefined,
      [onOpenCodeFile, onClose],
    );

    const handleInspectorUrlButtonContextMenu = useCallback(
      (e: React.MouseEvent<HTMLElement>, url: string) => {
        if (!linkMenuCtx) return;
        handleLinkContextMenu(e, {
          href: url,
          onLinkContextMenu: linkMenuCtx.openLinkContextMenu,
          onOpenInAppBrowser: handleOpenLatestOutputUrl,
          onOpenInAppBrowserNewTab: handleOpenLatestOutputUrlNewTab,
          onOpenMarkdownFile: handleOpenLatestOutputMarkdownFile,
          onOpenCodeFile: handleOpenLatestOutputCodeFile,
        });
      },
      [
        linkMenuCtx,
        handleOpenLatestOutputUrl,
        handleOpenLatestOutputUrlNewTab,
        handleOpenLatestOutputMarkdownFile,
        handleOpenLatestOutputCodeFile,
      ],
    );

    const handleInspectorMarkdownLinkContextMenu = useMemo(
      () =>
        linkMenuCtx
          ? (req: OpenLinkContextMenuRequest) =>
              linkMenuCtx.openLinkContextMenu({
                ...req,
                onOpenInAppBrowser: handleOpenLatestOutputUrl,
                onOpenInAppBrowserNewTab: handleOpenLatestOutputUrlNewTab,
                onOpenMarkdownFile: handleOpenLatestOutputMarkdownFile,
                onOpenCodeFile: handleOpenLatestOutputCodeFile,
              })
          : undefined,
      [
        linkMenuCtx,
        handleOpenLatestOutputUrl,
        handleOpenLatestOutputUrlNewTab,
        handleOpenLatestOutputMarkdownFile,
        handleOpenLatestOutputCodeFile,
      ],
    );

    const handleMentionAndClose = useCallback(() => {
      onMentionInChat();
      onClose();
    }, [onMentionInChat, onClose]);

    return (
      <TaskInspectorFrame title={task.title} wide={subagents.length > 0} onClose={onClose}>
        <div className="flex min-h-0 flex-auto flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-2xl [contain:layout_paint] dark:border-zinc-800 dark:bg-[#161a22]">
          {/* Header */}
          <div className="flex shrink-0 items-center gap-2.5 px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
            <span
              className="px-2 py-0.5 rounded-md font-mono text-[11px] font-semibold bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border border-indigo-500/25 shrink-0"
              title={`@${formatTaskCode(task.taskNumber)} / @${task.projectName}/${formatTaskCode(task.taskNumber)}`}
            >
              {formatTaskCode(task.taskNumber)}
            </span>
            <span
              className="max-w-[30%] truncate px-2 py-0.5 rounded-full text-[11px] font-semibold shrink-0"
              style={{ backgroundColor: `${projectColorHex}22`, color: projectColorHex }}
            >
              {task.projectName}
            </span>
            <h2 className="text-[15px] font-semibold truncate flex-1 min-w-0">{task.title}</h2>
            <TaskInspectorQuickStatusButton
              task={task}
              locale={locale}
              disabled={isUpdatingStatus}
              onUpdateStatus={handleStatusUpdateVoid}
            />
            <TaskStatusSelect
              status={task.status}
              worktreePath={task.worktreePath}
              worktreeBranch={task.worktreeBranch}
              landStatus={task.landStatus}
              locale={locale}
              disabled={isUpdatingStatus}
              onUpdateStatus={handleStatusUpdateVoid}
            />
            <button
              type="button"
              onClick={onClose}
              aria-label={t(locale, "common.close")}
              className="shrink-0 p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500 cursor-pointer"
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
          <div className="min-h-0 flex-1 overflow-y-auto p-5 space-y-4 select-text">
            {task.status === "needs_input" && (
              <InspectorUserActionBanner
                pendingUserAction={task.pendingUserAction}
                locale={locale}
                baseFilePath={taskMarkdownBasePath}
                onReplyInChat={handleMentionAndClose}
                onOpenPreviewUrl={handleOpenLatestOutputUrl}
                onOpenUrlNewTab={handleOpenLatestOutputUrlNewTab}
                onLinkContextMenu={handleInspectorMarkdownLinkContextMenu}
                onOpenMarkdownFile={handleOpenLatestOutputMarkdownFile}
                onOpenCodeFile={handleOpenLatestOutputCodeFile}
                onOpenImage={onOpenImage}
                imageCache={imageCache}
                videoCache={videoCache}
              />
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
              <InspectorWorktreeSection
                task={task}
                locale={locale}
                effectiveMode={effectiveMode}
                worktreeStatus={worktreeStatus}
                currentProjectBranch={currentProjectBranch}
                targetBranchDisplay={targetBranchDisplay}
                needsLand={needsLand}
                hasActiveWorktree={hasActiveWorktree}
                isLanding={isLanding}
                isRefreshingGit={isRefreshingGit}
                isSyncingLand={isSyncingLand}
                isUpdatingStatus={isUpdatingStatus}
                syncLandFeedback={syncLandFeedback}
                canLand={canLand}
                canRecheckLand={canRecheckLand}
                canForceDone={canForceDone}
                canResolveConflictWithAI={canResolveConflictWithAI}
                onRefreshGitInfo={handleRefreshGitInfoVoid}
                onOpenPrUrl={handleOpenLatestOutputUrl}
                onPrUrlContextMenu={handleInspectorUrlButtonContextMenu}
                onLandTask={onLandTask}
                onRecheckLand={handleRecheckLandVoid}
                onForceMarkDone={handleForceMarkDoneVoid}
                onResolveConflictWithAI={onResolveConflictWithAI}
                onCleanupWorktree={onCleanupWorktree}
              />
            )}

            {/* Independent AI Code Review Section */}
            {(effectiveTask.reviewSummary ||
              (effectiveTask.reviewRounds && effectiveTask.reviewRounds.length > 0) ||
              onRunTaskReview) && (
              <InspectorReviewSection
                task={effectiveTask}
                locale={locale}
                canRunReview={
                  task.status !== "running" &&
                  Boolean(task.worktreePath || task.projectPath)
                }
                onRunReview={onRunTaskReview}
                onCancelReview={onCancelTaskReview}
                onApplyReviewFixes={onApplyReviewFixes}
                onDismissFinding={onDismissReviewFinding}
                onOpenCodeFile={handleOpenLatestOutputCodeFile}
                showOverrideLand={
                  Boolean(onLandTask) &&
                  canLand &&
                  (effectiveTask.reviewSummary?.activeBlockerCount ?? 0) > 0
                }
                onOverrideLand={
                  onLandTask
                    ? () => {
                        void onLandTask({ overrideReviewBlocker: true });
                      }
                    : undefined
                }
              />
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

            <InspectorOutputSection
              taskId={task.id}
              isRunning={isRunning}
              currentStep={task.currentStep}
              finalReportText={finalReportText}
              liveProgressText={liveProgressText}
              progressMessages={progressMessages}
              isHydratingDetails={isHydratingDetails}
              defaultProgressLogExpanded={defaultProgressLogExpanded}
              locale={locale}
              baseFilePath={taskMarkdownBasePath}
              imageCache={imageCache}
              videoCache={videoCache}
              onOpenUrl={handleOpenLatestOutputUrl}
              onOpenUrlNewTab={handleOpenLatestOutputUrlNewTab}
              onLinkContextMenu={handleInspectorMarkdownLinkContextMenu}
              onOpenMarkdownFile={handleOpenLatestOutputMarkdownFile}
              onOpenCodeFile={handleOpenLatestOutputCodeFile}
              onOpenImage={onOpenImage}
            />

            <InspectorActivitySection
              taskId={effectiveTask.id}
              activities={effectiveTask.activities}
              subagents={subagents}
              locale={locale}
              defaultToolLogExpanded={defaultToolLogExpanded}
            />
          </div>

          {/* Footer */}
          <div
            data-testid="inspector-footer"
            className="flex shrink-0 items-center gap-2 px-5 py-3 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/40"
          >
            {task.previewURL && (
              <button
                type="button"
                data-testid="inspector-preview-url-btn"
                onClick={() => handleOpenLatestOutputUrl(task.previewURL!)}
                onContextMenu={(e) => handleInspectorUrlButtonContextMenu(e, task.previewURL!)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-indigo-500 text-white hover:bg-indigo-600 transition-colors cursor-pointer"
              >
                <Globe className="w-3.5 h-3.5" />
                {t(locale, "inspector.openInBrowser")}
              </button>
            )}
            <button
              type="button"
              onClick={handleMentionAndClose}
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
      </TaskInspectorFrame>
    );
  },
);
