import React from "react";
import {
  Bell,
  Check,
  CheckCircle2,
  GitMerge,
  GitPullRequest,
  Hand,
  Loader2,
  MessageSquare,
  RotateCcw,
} from "lucide-react";
import type {
  AgentTask,
  AgentTaskStatus,
  ChatMessage,
  IntegrationMode,
  Project,
} from "../../../shared/types.js";
import { findProjectForTask, formatTaskCode } from "../../../shared/mentions.js";
import {
  canRecheckAndMarkDoneFromUi,
  getLocalizedMarkTaskDoneBlockedReason,
  requiresLandBeforeDone,
  validateManualTaskStatusTransition,
} from "../../../shared/task-status.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import { getEffectiveProjectMode } from "../../lib/integration-mode.js";
import type { MarkdownImageCache } from "../../lib/markdown-image-cache.js";
import type { MarkdownVideoCache } from "../../lib/markdown-video-cache.js";
import { buildTaskMarkdownBasePath, resolveTaskForTaskEvent } from "../../lib/task-event.js";
import { getQuickStatusTransition } from "../../lib/task-sidebar.js";
import { MarkdownView, type MarkdownOpenedImage } from "../MarkdownView.js";
import { MessageRenderErrorBoundary } from "./MessageRenderErrorBoundary.js";
import { areTaskEventRenderFieldsEqual, EMPTY_PROJECTS } from "./chat-helpers.js";

export interface TaskEventCardProps {
  message: ChatMessage;
  tasks: AgentTask[];
  projects?: Project[];
  resolvedTask?: AgentTask | null;
  resolvedProject?: Project | null;
  defaultIntegrationMode?: IntegrationMode;
  locale?: UiLocale;
  onOpenUrl: (url: string) => void;
  onOpenUrlNewTab?: (url: string) => void;
  onOpenMarkdownFile: (target: string, baseFilePath?: string) => void;
  onOpenImage?: (image: MarkdownOpenedImage) => void;
  onOpenTask: (taskId: string) => void;
  onMentionTask?: (task: AgentTask) => void;
  onUpdateTaskStatus?: (taskId: string, status: AgentTaskStatus) => void;
  onLandTask?: (taskId: string, options?: { createPr?: boolean }) => void;
  imageCache?: MarkdownImageCache;
  videoCache?: MarkdownVideoCache;
}

export const TaskEventCard: React.FC<TaskEventCardProps> = ({
  message,
  tasks,
  projects = EMPTY_PROJECTS,
  resolvedTask: preResolvedTask,
  resolvedProject: preResolvedProject,
  defaultIntegrationMode = "feature-branch",
  locale = "ja",
  onOpenUrl,
  onOpenUrlNewTab,
  onOpenMarkdownFile,
  onOpenImage,
  onOpenTask,
  onMentionTask,
  onUpdateTaskStatus,
  onLandTask,
  imageCache,
  videoCache,
}) => {
  const resolvedTask =
    preResolvedTask !== undefined
      ? (preResolvedTask ?? undefined)
      : resolveTaskForTaskEvent(message, tasks);
  const taskBaseFilePath = buildTaskMarkdownBasePath(resolvedTask);
  const targetTaskId = resolvedTask?.id ?? message.relatedTaskId;
  const quickTransition = resolvedTask ? getQuickStatusTransition(resolvedTask.status, locale) : null;
  const isDone = resolvedTask?.status === "done";
  const isRunning = resolvedTask?.status === "running";
  const isNeedsInputTask = resolvedTask?.status === "needs_input";
  const isNeedsInputEvent = message.taskEventKind === "needs_input";
  const isWorkerMessageEvent = message.taskEventKind === "worker_message";
  const isNeedsInputHighlight = isNeedsInputTask || (isNeedsInputEvent && !isDone && !isRunning);
  const isWorkerMessageHighlight = isWorkerMessageEvent && !isNeedsInputHighlight && !isDone;
  const needsLand = resolvedTask ? requiresLandBeforeDone(resolvedTask) : false;
  const doneBlockedReason =
    resolvedTask && quickTransition?.action === "done"
      ? getLocalizedMarkTaskDoneBlockedReason(resolvedTask, locale)
      : null;
  const canAutoRecheckOnDone = Boolean(
    resolvedTask && quickTransition?.action === "done" && canRecheckAndMarkDoneFromUi(resolvedTask),
  );
  const isQuickDoneBlocked = Boolean(doneBlockedReason) && !canAutoRecheckOnDone;
  const hasActiveWorktree = Boolean(
    resolvedTask?.worktreePath?.trim() || resolvedTask?.worktreeBranch?.trim(),
  );
  const isLanding = resolvedTask?.landStatus === "landing";
  const canQuickLand = Boolean(
    resolvedTask &&
      onLandTask &&
      (hasActiveWorktree || needsLand) &&
      !isRunning &&
      !isNeedsInputTask &&
      resolvedTask.landStatus !== "landed",
  );
  const resolvedProject =
    preResolvedProject !== undefined
      ? (preResolvedProject ?? undefined)
      : resolvedTask
        ? findProjectForTask(projects, resolvedTask)
        : undefined;
  const effectiveMode = getEffectiveProjectMode(resolvedProject, defaultIntegrationMode);
  const isPrMode = effectiveMode === "per-task-pr";

  return (
    <div
      data-testid="task-event-card"
      data-task-event-kind={message.taskEventKind ?? undefined}
      className={`rounded-xl p-3.5 border transition-colors ${
        isNeedsInputHighlight
          ? "border-orange-500/45 bg-orange-500/[0.08]"
          : isWorkerMessageHighlight
            ? "border-sky-500/35 bg-sky-500/[0.06]"
            : isDone
              ? "border-emerald-500/25 bg-emerald-500/[0.04]"
              : "border-indigo-500/25 bg-indigo-500/[0.06]"
      }`}
    >
      {resolvedTask ? (
        <div className="space-y-2">
          <div
            data-testid="task-event-header"
            className={`flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 pb-2 border-b ${
              isNeedsInputHighlight
                ? "border-orange-500/25 dark:border-orange-400/25"
                : isWorkerMessageHighlight
                  ? "border-sky-500/20 dark:border-sky-400/20"
                  : isDone
                    ? "border-emerald-500/15 dark:border-emerald-400/15"
                    : "border-indigo-500/15 dark:border-indigo-400/15"
            }`}
          >
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              {isNeedsInputHighlight ? (
                <Hand className="w-3.5 h-3.5 shrink-0 text-orange-500" />
              ) : isWorkerMessageHighlight ? (
                <MessageSquare className="w-3.5 h-3.5 shrink-0 text-sky-500" />
              ) : (
                <Bell
                  className={`w-3.5 h-3.5 shrink-0 ${
                    isDone ? "text-emerald-500" : "text-indigo-500"
                  }`}
                />
              )}
              <span className="px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold bg-indigo-500/12 text-indigo-600 dark:text-indigo-300 border border-indigo-500/20 shrink-0 whitespace-nowrap">
                {formatTaskCode(resolvedTask.taskNumber)}
              </span>
              <span className="text-[11.5px] font-medium text-zinc-700 dark:text-zinc-200 truncate">
                {resolvedTask.title}
              </span>
              {isNeedsInputHighlight && (
                <span
                  data-testid="task-event-needs-input-badge"
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-orange-500/18 text-orange-700 dark:text-orange-200 border border-orange-500/35 shrink-0 whitespace-nowrap"
                >
                  <Hand className="w-2.5 h-2.5 shrink-0" />
                  <span>{t(locale, "task.needsInputBadge")}</span>
                </span>
              )}
              {isWorkerMessageHighlight && (
                <span
                  data-testid="task-event-worker-message-badge"
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/30 shrink-0 whitespace-nowrap"
                >
                  <span>{t(locale, "task.workerMessageBadge")}</span>
                </span>
              )}
              {isDone && (
                <span
                  data-testid="task-event-done-badge"
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0 whitespace-nowrap"
                >
                  <CheckCircle2 className="w-3 h-3 shrink-0" />
                  <span>{t(locale, "task.doneBadge")}</span>
                </span>
              )}
              {isRunning && (
                <span
                  data-testid="task-event-running-badge"
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 shrink-0 whitespace-nowrap"
                >
                  <Loader2 className="w-2.5 h-2.5 animate-spin shrink-0" />
                  <span>{t(locale, "task.runningBadge")}</span>
                </span>
              )}
              {needsLand && !isRunning && !isNeedsInputTask && (
                <span
                  data-testid="task-event-unlanded-badge"
                  title={doneBlockedReason ?? undefined}
                  className="inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 shrink-0 whitespace-nowrap"
                >
                  {t(locale, "task.unlandedBadge")}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0 ml-auto">
              {isNeedsInputTask && onMentionTask && (
                <button
                  type="button"
                  data-testid="task-event-quick-reply"
                  onClick={(e) => {
                    e.stopPropagation();
                    onMentionTask(resolvedTask);
                  }}
                  title={t(locale, "task.replyToResumeTitle")}
                  aria-label={`${resolvedTask.title}: ${t(locale, "task.replyToResume")}`}
                  className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md text-[11px] font-semibold border bg-orange-500 hover:bg-orange-600 border-orange-500 text-white transition-colors shrink-0 whitespace-nowrap cursor-pointer"
                >
                  <MessageSquare className="w-3 h-3 shrink-0" />
                  <span>{t(locale, "task.replyToResume")}</span>
                </button>
              )}
              {canQuickLand && (
                <button
                  type="button"
                  disabled={isLanding}
                  data-testid="task-event-quick-land"
                  onClick={(e) => {
                    e.stopPropagation();
                    onLandTask?.(resolvedTask.id, isPrMode ? { createPr: true } : undefined);
                  }}
                  title={
                    isPrMode
                      ? t(locale, "sidebar.pushPrTitle", {
                          branch: resolvedTask.worktreeBranch ?? "",
                        })
                      : t(locale, "sidebar.landChangesTitle", { mode: effectiveMode })
                  }
                  aria-label={`${resolvedTask.title}: ${isPrMode ? "Push / PR" : "Land"}`}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium border transition-colors shrink-0 whitespace-nowrap ${
                    isLanding
                      ? "bg-indigo-500/10 border-indigo-500/25 text-indigo-500 opacity-70 cursor-wait"
                      : resolvedTask.landStatus === "conflict" || resolvedTask.landStatus === "error"
                        ? "bg-amber-500/12 border-amber-500/35 text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 cursor-pointer"
                        : "bg-indigo-500/12 border-indigo-500/30 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/22 hover:border-indigo-500/45 cursor-pointer"
                  }`}
                >
                  {isLanding ? (
                    <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                  ) : isPrMode ? (
                    <GitPullRequest className="w-3 h-3 shrink-0" />
                  ) : (
                    <GitMerge className="w-3 h-3 shrink-0" />
                  )}
                  <span>{isLanding ? "..." : isPrMode ? "Push/PR" : "Land"}</span>
                </button>
              )}

              {quickTransition && onUpdateTaskStatus && (
                <button
                  type="button"
                  disabled={isQuickDoneBlocked}
                  aria-disabled={isQuickDoneBlocked || undefined}
                  data-testid={`task-event-quick-${quickTransition.action}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (
                      !canAutoRecheckOnDone &&
                      !validateManualTaskStatusTransition({
                        currentStatus: resolvedTask.status,
                        nextStatus: quickTransition.nextStatus,
                        worktreePath: resolvedTask.worktreePath,
                        worktreeBranch: resolvedTask.worktreeBranch,
                        landStatus: resolvedTask.landStatus,
                      }).ok
                    ) {
                      return;
                    }
                    onUpdateTaskStatus(resolvedTask.id, quickTransition.nextStatus);
                  }}
                  title={
                    canAutoRecheckOnDone
                      ? t(locale, "task.doneRecheckErrorTitle")
                      : (doneBlockedReason ?? quickTransition.title)
                  }
                  aria-label={`${resolvedTask.title}: ${quickTransition.label}`}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium border transition-colors shrink-0 whitespace-nowrap ${
                    isQuickDoneBlocked
                      ? "bg-zinc-100 dark:bg-zinc-800/60 border-zinc-200/80 dark:border-zinc-700/70 text-zinc-400 dark:text-zinc-500 opacity-60 cursor-not-allowed"
                      : isDone
                        ? "bg-zinc-100 dark:bg-zinc-800/80 border-zinc-200/90 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:bg-indigo-500/12 hover:border-indigo-500/35 hover:text-indigo-600 dark:hover:text-indigo-300 cursor-pointer"
                        : "bg-emerald-500/12 border-emerald-500/30 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/22 hover:border-emerald-500/45 cursor-pointer"
                  }`}
                >
                  {isDone ? (
                    <RotateCcw className="w-3 h-3 shrink-0" />
                  ) : (
                    <Check className="w-3 h-3 shrink-0" />
                  )}
                  <span>{quickTransition.label}</span>
                </button>
              )}
            </div>
          </div>

          <MessageRenderErrorBoundary
            resetKey={`${message.id}:${message.text.length}`}
            fallbackText={message.text}
          >
            <MarkdownView
              content={message.text}
              locale={locale}
              baseFilePath={taskBaseFilePath}
              onOpenUrl={onOpenUrl}
              onOpenUrlNewTab={onOpenUrlNewTab}
              onOpenMarkdownFile={onOpenMarkdownFile}
              onOpenImage={onOpenImage}
              imageCache={imageCache}
              videoCache={videoCache}
            />
          </MessageRenderErrorBoundary>

          <button
            type="button"
            data-testid="task-event-open-detail"
            onClick={() => onOpenTask(resolvedTask.id)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-medium bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 hover:border-indigo-500/50 transition-colors cursor-pointer"
          >
            <span className="font-mono text-[10.5px] font-semibold text-indigo-600 dark:text-indigo-300">
              {formatTaskCode(resolvedTask.taskNumber)}
            </span>
            <span>{t(locale, "chat.openTaskDetail")}</span>
          </button>
        </div>
      ) : (
        <div className="flex items-start gap-3">
          <Bell className="w-4 h-4 text-indigo-500 mt-0.5 shrink-0" />
          <div className="flex-1 min-w-0 space-y-2">
            <MessageRenderErrorBoundary
              resetKey={`${message.id}:${message.text.length}`}
              fallbackText={message.text}
            >
              <MarkdownView
                content={message.text}
                locale={locale}
                baseFilePath={taskBaseFilePath}
                onOpenUrl={onOpenUrl}
                onOpenUrlNewTab={onOpenUrlNewTab}
                onOpenMarkdownFile={onOpenMarkdownFile}
                onOpenImage={onOpenImage}
                imageCache={imageCache}
                videoCache={videoCache}
              />
            </MessageRenderErrorBoundary>
            {targetTaskId && (
              <button
                type="button"
                data-testid="task-event-open-detail"
                onClick={() => onOpenTask(targetTaskId)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-medium bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 hover:border-indigo-500/50 transition-colors cursor-pointer"
              >
                <span>{t(locale, "chat.openTaskDetail")}</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export function areTaskEventCardPropsEqual(
  prev: TaskEventCardProps,
  next: TaskEventCardProps,
): boolean {
  return (
    prev.message === next.message &&
    prev.tasks === next.tasks &&
    prev.projects === next.projects &&
    areTaskEventRenderFieldsEqual(prev.resolvedTask, next.resolvedTask) &&
    prev.resolvedProject === next.resolvedProject &&
    prev.defaultIntegrationMode === next.defaultIntegrationMode &&
    prev.locale === next.locale &&
    prev.onOpenUrl === next.onOpenUrl &&
    prev.onOpenUrlNewTab === next.onOpenUrlNewTab &&
    prev.onOpenMarkdownFile === next.onOpenMarkdownFile &&
    prev.onOpenImage === next.onOpenImage &&
    prev.onOpenTask === next.onOpenTask &&
    prev.onMentionTask === next.onMentionTask &&
    prev.onUpdateTaskStatus === next.onUpdateTaskStatus &&
    prev.onLandTask === next.onLandTask &&
    prev.imageCache === next.imageCache &&
    prev.videoCache === next.videoCache
  );
}

export const MemoTaskEventCard = React.memo(TaskEventCard, areTaskEventCardPropsEqual);
