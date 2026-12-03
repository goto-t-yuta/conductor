import { useMemo, useRef } from "react";
import type { UiLocale } from "../../shared/i18n.js";
import type { AgentTask, ChatMessage, Project } from "../../shared/types.js";
import {
  deriveQuestionItems,
  type QuestionItem,
  type QuestionRelatedProject,
  type QuestionRelatedTask,
} from "../lib/questions.js";
import { filterRecentFilesForProject, type ProjectScopeKey } from "../lib/right-pane-tabs.js";

const EMPTY_QUESTION_ITEMS: QuestionItem[] = [];
const EMPTY_RECENT_MD_FILES: string[] = [];
const EMPTY_WORKTREE_TASKS: readonly AgentTask[] = [];

function areRelatedProjectsEqual(
  a: readonly QuestionRelatedProject[] | undefined,
  b: readonly QuestionRelatedProject[] | undefined,
): boolean {
  if (a === b) return true;
  const lenA = a?.length ?? 0;
  const lenB = b?.length ?? 0;
  if (lenA !== lenB) return false;
  if (!a || !b) return true;
  for (let i = 0; i < lenA; i += 1) {
    const itemA = a[i];
    const itemB = b[i];
    if (itemA === itemB) continue;
    if (
      itemA.projectId !== itemB.projectId ||
      itemA.projectName !== itemB.projectName ||
      itemA.projectColorHex !== itemB.projectColorHex
    ) {
      return false;
    }
  }
  return true;
}

function areRelatedTasksEqual(
  a: readonly QuestionRelatedTask[] | undefined,
  b: readonly QuestionRelatedTask[] | undefined,
): boolean {
  if (a === b) return true;
  const lenA = a?.length ?? 0;
  const lenB = b?.length ?? 0;
  if (lenA !== lenB) return false;
  if (!a || !b) return true;
  for (let i = 0; i < lenA; i += 1) {
    const itemA = a[i];
    const itemB = b[i];
    if (itemA === itemB) continue;
    if (
      itemA.taskId !== itemB.taskId ||
      itemA.taskNumber !== itemB.taskNumber ||
      itemA.taskCode !== itemB.taskCode ||
      itemA.taskTitle !== itemB.taskTitle ||
      itemA.projectId !== itemB.projectId ||
      itemA.projectName !== itemB.projectName ||
      itemA.projectColorHex !== itemB.projectColorHex
    ) {
      return false;
    }
  }
  return true;
}

export function areQuestionItemsEqual(a: QuestionItem, b: QuestionItem): boolean {
  if (a === b) return true;
  return (
    a.id === b.id &&
    a.userMessageId === b.userMessageId &&
    a.replyMessageId === b.replyMessageId &&
    a.targetMessageId === b.targetMessageId &&
    a.questionSnippet === b.questionSnippet &&
    a.questionText === b.questionText &&
    a.status === b.status &&
    a.isUnread === b.isUnread &&
    a.provider === b.provider &&
    a.latestToolLabel === b.latestToolLabel &&
    a.hasRunningTool === b.hasRunningTool &&
    a.replyPreview === b.replyPreview &&
    a.detailLine === b.detailLine &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt &&
    a.sequenceNumber === b.sequenceNumber &&
    areRelatedProjectsEqual(a.relatedProjects, b.relatedProjects) &&
    areRelatedTasksEqual(a.relatedTasks, b.relatedTasks)
  );
}

/**
 * Structurally shares QuestionItem references and the outer array reference
 * whenever derived display fields have not changed.
 */
export function reconcileQuestionItems(
  prev: readonly QuestionItem[],
  next: readonly QuestionItem[],
): QuestionItem[] {
  if (prev === next) return prev as QuestionItem[];
  if (next.length === 0) {
    return prev.length === 0 ? (prev as QuestionItem[]) : EMPTY_QUESTION_ITEMS;
  }

  const prevById = new Map<string, QuestionItem>();
  for (const item of prev) {
    prevById.set(item.id, item);
  }

  let sameAsPrev = prev.length === next.length;
  const reconciled: QuestionItem[] = new Array(next.length);

  for (let i = 0; i < next.length; i += 1) {
    const candidate = next[i];
    const existing = prevById.get(candidate.id);
    const chosen = existing && areQuestionItemsEqual(existing, candidate) ? existing : candidate;
    reconciled[i] = chosen;
    if (sameAsPrev && prev[i] !== chosen) {
      sameAsPrev = false;
    }
  }

  return sameAsPrev ? (prev as QuestionItem[]) : reconciled;
}

/**
 * Compares only task path/project mapping fields used by `inferProjectFromFilePath`
 * so high-frequency worker progress updates (`activities`, `latestOutput`, `currentStep`,
 * `updatedAt`, `status`) never invalidate right-pane recent-file filtering.
 */
export function areTaskWorktreeMappingsEqual(
  prev: readonly AgentTask[],
  next: readonly AgentTask[],
): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];
    if (a === b) continue;
    if (
      a.id !== b.id ||
      a.worktreePath !== b.worktreePath ||
      a.projectId !== b.projectId ||
      a.projectPath !== b.projectPath ||
      a.projectName !== b.projectName
    ) {
      return false;
    }
  }
  return true;
}

export function stabilizeTaskWorktreeMappings(
  prev: readonly AgentTask[],
  next: readonly AgentTask[],
): readonly AgentTask[] {
  return areTaskWorktreeMappingsEqual(prev, next) ? prev : next;
}

export function areStringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function stabilizeStringArray(prev: string[], next: string[]): string[] {
  if (next.length === 0) {
    return prev.length === 0 ? prev : EMPTY_RECENT_MD_FILES;
  }
  return areStringArraysEqual(prev, next) ? prev : next;
}

export interface UseStableQuestionsParams {
  messages: readonly ChatMessage[];
  unreadReplyIds: ReadonlySet<string>;
  locale: UiLocale;
  projects: readonly Project[];
  tasks: readonly AgentTask[];
}

export function useStableQuestions({
  messages,
  unreadReplyIds,
  locale,
  projects,
  tasks,
}: UseStableQuestionsParams): QuestionItem[] {
  const prevQuestionsRef = useRef<QuestionItem[]>(EMPTY_QUESTION_ITEMS);

  return useMemo(() => {
    const derived = deriveQuestionItems(messages, unreadReplyIds, locale, {
      projects,
      tasks,
    });
    const stabilized = reconcileQuestionItems(prevQuestionsRef.current, derived);
    prevQuestionsRef.current = stabilized;
    return stabilized;
  }, [messages, unreadReplyIds, locale, projects, tasks]);
}

export interface UseStableProjectRecentMdFilesParams {
  recentMdFiles: readonly string[];
  activeProjectScope: ProjectScopeKey;
  projects: readonly Project[];
  tasks: readonly AgentTask[];
}

export function useStableProjectRecentMdFiles({
  recentMdFiles,
  activeProjectScope,
  projects,
  tasks,
}: UseStableProjectRecentMdFilesParams): string[] {
  const stableWorktreeTasksRef = useRef<readonly AgentTask[]>(EMPTY_WORKTREE_TASKS);
  const stableWorktreeTasks = stabilizeTaskWorktreeMappings(stableWorktreeTasksRef.current, tasks);
  stableWorktreeTasksRef.current = stableWorktreeTasks;

  const prevFilesRef = useRef<string[]>(EMPTY_RECENT_MD_FILES);

  return useMemo(() => {
    if (recentMdFiles.length === 0) {
      const stabilized = stabilizeStringArray(prevFilesRef.current, EMPTY_RECENT_MD_FILES);
      prevFilesRef.current = stabilized;
      return stabilized;
    }
    const filtered = filterRecentFilesForProject(
      recentMdFiles,
      activeProjectScope,
      projects,
      stableWorktreeTasks,
    );
    const stabilized = stabilizeStringArray(prevFilesRef.current, filtered);
    prevFilesRef.current = stabilized;
    return stabilized;
  }, [recentMdFiles, activeProjectScope, projects, stableWorktreeTasks]);
}
