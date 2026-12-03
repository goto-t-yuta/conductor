import React from "react";
import { Check, Loader2, RotateCcw } from "lucide-react";
import type {
  AgentTask,
  AgentTaskStatus,
  TaskLandStatus,
  TaskStatusUpdateResult,
} from "../../../shared/types.js";
import { formatTaskStatusLabel, t, type UiLocale } from "../../../shared/i18n.js";
import {
  canRecheckAndMarkDoneFromUi,
  getLocalizedMarkTaskDoneBlockedReason,
  validateManualTaskStatusTransition,
} from "../../../shared/task-status.js";
import { getQuickStatusTransition } from "../../lib/task-sidebar.js";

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
