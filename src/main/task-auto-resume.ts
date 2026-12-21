import crypto from "node:crypto";
import type { AgentTask, TaskSubagentRun } from "../shared/types.js";
import { computeTaskSubagentSummary } from "./subagents/subagent-types.js";

export const SHUTDOWN_INTERRUPTED_STEP = "終了により中断（次回起動時に自動再開）";
export const STARTUP_AUTO_RESUME_PENDING_STEP = "再起動後の自動再開を待機中...";

function markActiveSubagentsInterrupted(
  subagents: readonly TaskSubagentRun[] | undefined,
  nowIso: string,
): { subagents: TaskSubagentRun[] | undefined; changed: boolean } {
  if (!Array.isArray(subagents) || subagents.length === 0) {
    return { subagents: subagents ? [...subagents] : undefined, changed: false };
  }
  let changed = false;
  const next = subagents.map((sub) => {
    if (sub.status === "running" || sub.status === "queued") {
      changed = true;
      return {
        ...sub,
        status: "interrupted" as const,
        currentStep: "終了により中断",
        finishedAt: sub.finishedAt ?? nowIso,
        updatedAt: nowIso,
      };
    }
    return sub;
  });
  return { subagents: changed ? next : [...subagents], changed };
}

function formatPreviousSubagentProgressSection(
  subagents: readonly TaskSubagentRun[] | undefined,
): string | null {
  if (!Array.isArray(subagents) || subagents.length === 0) return null;
  const lines = [
    "[Previous Subagent Progress Before Restart]",
    "Do NOT repeat already-completed subagent work unless verification reveals an issue:",
  ];
  for (const sub of subagents.slice(-20)) {
    const files =
      sub.changedFiles && sub.changedFiles.length > 0
        ? ` | changed: ${sub.changedFiles.join(", ")}`
        : "";
    lines.push(`- ${sub.role} (${sub.id}): ${sub.status} — ${sub.title}${files}`);
  }
  return lines.join("\n");
}

function markActiveReviewInterrupted(
  task: AgentTask,
  nowIso: string,
): {
  reviewSummary: AgentTask["reviewSummary"];
  reviewRounds: AgentTask["reviewRounds"];
  changed: boolean;
} {
  let changed = false;
  let nextRounds = task.reviewRounds;
  if (Array.isArray(task.reviewRounds) && task.reviewRounds.some((r) => r.status === "running")) {
    changed = true;
    nextRounds = task.reviewRounds.map((r) =>
      r.status === "running"
        ? {
            ...r,
            status: "cancelled" as const,
            errorMessage: r.errorMessage ?? "Conductor の終了によりレビューが中断されました。",
            finishedAt: r.finishedAt ?? nowIso,
          }
        : r,
    );
  }
  let nextSummary = task.reviewSummary;
  if (
    task.reviewSummary &&
    (task.reviewSummary.status === "running" || task.reviewSummary.status === "fixing")
  ) {
    changed = true;
    nextSummary = {
      ...task.reviewSummary,
      status: task.reviewSummary.activeBlockerCount > 0 ? "changes_requested" : "idle",
      updatedAt: nowIso,
    };
  }
  return { reviewSummary: nextSummary, reviewRounds: nextRounds, changed };
}

export function markTasksForAutoResumeOnShutdown(
  tasks: readonly AgentTask[],
  pendingResumeTaskIds: readonly string[] = [],
  nowIso: string = new Date().toISOString(),
): { tasks: AgentTask[]; markedTaskIds: string[] } {
  const pendingSet = new Set(pendingResumeTaskIds);
  const markedTaskIds: string[] = [];

  const nextTasks = tasks.map((task) => {
    const wasRunning = task.status === "running";
    const wasPendingResume =
      pendingSet.has(task.id) &&
      task.status !== "done" &&
      task.status !== "failed" &&
      task.status !== "needs_input";
    if (!wasRunning && !wasPendingResume) {
      return task;
    }

    markedTaskIds.push(task.id);
    const activities = wasRunning
      ? [
          ...task.activities,
          {
            id: crypto.randomUUID(),
            kind: "system" as const,
            title: SHUTDOWN_INTERRUPTED_STEP,
            detail: null,
            timestamp: nowIso,
          },
        ]
      : [...task.activities];

    const subMarked = markActiveSubagentsInterrupted(task.subagents, nowIso);
    const nextSubagents = subMarked.subagents;
    const nextSubagentSummary =
      nextSubagents && nextSubagents.length > 0
        ? computeTaskSubagentSummary(nextSubagents)
        : task.subagentSummary;
    const revMarked = markActiveReviewInterrupted(task, nowIso);

    return {
      ...task,
      status: "queued" as const,
      autoResumeOnStartup: true,
      activeTurnId: null,
      currentStep: SHUTDOWN_INTERRUPTED_STEP,
      activities,
      ...(nextSubagents ? { subagents: nextSubagents, subagentSummary: nextSubagentSummary } : {}),
      ...(revMarked.changed
        ? {
            reviewSummary: revMarked.reviewSummary,
            ...(revMarked.reviewRounds ? { reviewRounds: revMarked.reviewRounds } : {}),
          }
        : {}),
      updatedAt: nowIso,
    };
  });

  return { tasks: nextTasks, markedTaskIds };
}

/**
 * Inspects persisted tasks on startup, identifies any tasks that should auto-resume
 * (either explicitly flagged via `autoResumeOnStartup: true` during clean shutdown, or
 * still left in `running` state from an unexpected crash/unclean exit), and immediately
 * clears `autoResumeOnStartup` so a crash during startup can never cause an infinite loop.
 */
export function prepareTasksForStartupAutoResume(
  tasks: readonly AgentTask[],
): { tasks: AgentTask[]; resumeTaskIds: string[]; changed: boolean } {
  const resumeTaskIds: string[] = [];
  let changed = false;

  const nextTasks = tasks.map((task) => {
    let next = task;

    if (next.landStatus === "landing") {
      next = { ...next, landStatus: "unlanded" };
      changed = true;
    }

    const nowIso = new Date().toISOString();
    const subMarked = markActiveSubagentsInterrupted(next.subagents, nowIso);
    if (subMarked.changed && subMarked.subagents) {
      next = {
        ...next,
        subagents: subMarked.subagents,
        subagentSummary: computeTaskSubagentSummary(subMarked.subagents),
      };
      changed = true;
    }

    const revMarked = markActiveReviewInterrupted(next, nowIso);
    if (revMarked.changed) {
      next = {
        ...next,
        reviewSummary: revMarked.reviewSummary,
        ...(revMarked.reviewRounds ? { reviewRounds: revMarked.reviewRounds } : {}),
      };
      changed = true;
    }

    const shouldResume = next.autoResumeOnStartup === true || next.status === "running";
    if (shouldResume) {
      resumeTaskIds.push(next.id);
      next = {
        ...next,
        status: "queued",
        autoResumeOnStartup: false,
        activeTurnId: null,
        currentStep: STARTUP_AUTO_RESUME_PENDING_STEP,
      };
      changed = true;
    } else if (next.autoResumeOnStartup === false) {
      // keep as-is
    }

    return next;
  });

  return { tasks: nextTasks, resumeTaskIds, changed };
}

export function extractTaskPromptForRerun(
  task: Pick<AgentTask, "title" | "summary" | "workerPrompt" | "lastWorkerPrompt" | "activities">,
): string {
  const primary = task.workerPrompt?.trim();
  if (primary) return primary;

  const last = task.lastWorkerPrompt?.trim();
  if (last) return last;

  for (const act of task.activities) {
    if (act.kind === "system" && act.detail?.trim()) {
      return act.detail.trim();
    }
  }

  const summary = task.summary?.trim();
  if (summary) return `${task.title}\n\n${summary}`;

  return task.title;
}

export function buildSessionResumePrompt(
  task: Pick<AgentTask, "title" | "taskNumber" | "projectName" | "worktreeBranch" | "subagents">,
): string {
  const lines = [
    "Conductor was restarted while this task was running, so your previous turn was interrupted.",
    "Please check the current workspace and git state (`git status`, `git diff`, and existing modified files) to see what work is already in place, avoid overwriting or repeating completed changes, and continue from where you left off until the task is finished and verified.",
  ];
  if (task.worktreeBranch) {
    lines.push(`Continue working in the isolated git worktree branch "${task.worktreeBranch}".`);
  }
  const subSection = formatPreviousSubagentProgressSection(task.subagents);
  if (subSection) {
    lines.push("", subSection);
  }
  return lines.join("\n");
}

export function buildFallbackRerunPrompt(
  task: Pick<
    AgentTask,
    "title" | "summary" | "workerPrompt" | "lastWorkerPrompt" | "activities" | "worktreeBranch" | "subagents"
  >,
): string {
  const originalPrompt = extractTaskPromptForRerun(task);
  const headerLines = [
    "[Auto-Resumed After Conductor Restart]",
    "Conductor restarted while this task was running and the previous worker session could not be resumed.",
    "IMPORTANT: Before editing files, inspect the current workspace and git state (`git status` / `git diff`) to see what progress is already present so you do not overwrite already-completed work. Continue from the current state until the task is complete and verified.",
  ];
  if (task.worktreeBranch) {
    headerLines.push(`Working in isolated git worktree branch "${task.worktreeBranch}".`);
  }

  const sections: string[] = [
    headerLines.join("\n"),
    `[Original Task Instructions]\n${originalPrompt}`,
  ];

  const subSection = formatPreviousSubagentProgressSection(task.subagents);
  if (subSection) {
    sections.push(subSection);
  }

  const followUp = task.lastWorkerPrompt?.trim();
  if (followUp && followUp !== originalPrompt.trim()) {
    sections.push(`[Latest Follow-up Instructions]\n${followUp}`);
  }

  return sections.join("\n\n");
}
