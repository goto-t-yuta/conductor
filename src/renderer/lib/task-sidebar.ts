import type { AgentTask, AgentTaskStatus, Project } from "../../shared/types.js";
import { t, type UiLocale } from "../../shared/i18n.js";
import {
  compareTasksByCreationOrder,
  parseTaskCreatedAtMs,
  sortTasksByCreationOrder,
} from "../../shared/task-order.js";

export { compareTasksByCreationOrder, sortTasksByCreationOrder };

export const REOPEN_TARGET_STATUS: AgentTaskStatus = "needs_review";

export interface QuickStatusTransition {
  action: "done" | "reopen";
  label: "Done" | "Reopen";
  nextStatus: AgentTaskStatus;
  title: string;
}

export function getQuickStatusTransition(
  status: AgentTaskStatus,
  locale: UiLocale = "ja",
): QuickStatusTransition | null {
  if (status === "running" || status === "needs_input") {
    return null;
  }
  if (status === "done") {
    return {
      action: "reopen",
      label: "Reopen",
      nextStatus: REOPEN_TARGET_STATUS,
      title: t(locale, "task.reopenTitle"),
    };
  }
  return {
    action: "done",
    label: "Done",
    nextStatus: "done",
    title: t(locale, "task.markDoneTitle"),
  };
}

export interface PartitionedSidebarTasks {
  filteredTasks: AgentTask[];
  activeTasks: AgentTask[];
  completedTasks: AgentTask[];
}

/**
 * Filters tasks by selected project (when set), enforces creation-order sorting
 * (newest created first, independent of status/updatedAt), and splits them into:
 * - activeTasks: all non-done tasks (running, queued, needs_input, needs_review, failed)
 * - completedTasks: only completed ("done") tasks
 */
export function partitionSidebarTasks(
  tasks: readonly AgentTask[],
  selectedProjectId: string | null,
): PartitionedSidebarTasks {
  const scopedTasks = selectedProjectId
    ? tasks.filter((t) => t.projectId === selectedProjectId)
    : tasks;
  const filteredTasks = sortTasksByCreationOrder(scopedTasks);

  const activeTasks: AgentTask[] = [];
  const completedTasks: AgentTask[] = [];

  for (const task of filteredTasks) {
    if (task.status === "done") {
      completedTasks.push(task);
    } else {
      activeTasks.push(task);
    }
  }

  return { filteredTasks, activeTasks, completedTasks };
}

/**
 * Matches a completed task against a user search query using title, projectName, and summary.
 * Whitespace-separated tokens are matched with AND semantics (case-insensitive).
 */
export function matchesCompletedTaskQuery(task: AgentTask, query: string): boolean {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;

  const haystack = [task.title, task.projectName, task.summary]
    .filter((value): value is string => Boolean(value))
    .join("\n")
    .toLowerCase();

  return tokens.every((token) => haystack.includes(token));
}

export function filterCompletedTasks(
  completedTasks: readonly AgentTask[],
  query: string,
): AgentTask[] {
  if (!query.trim()) return [...completedTasks];
  return completedTasks.filter((task) => matchesCompletedTaskQuery(task, query));
}

export const INITIAL_VISIBLE_COMPLETED_TASKS = 30;
export const COMPLETED_TASKS_PAGE_SIZE = 30;

export function paginateCompletedTasks(
  filteredCompletedTasks: readonly AgentTask[],
  visibleLimit: number,
  hasQuery: boolean,
): { items: AgentTask[]; remainingCount: number } {
  if (hasQuery) {
    return {
      items: filteredCompletedTasks as AgentTask[],
      remainingCount: 0,
    };
  }
  const safeLimit = Math.max(1, visibleLimit);
  if (filteredCompletedTasks.length <= safeLimit) {
    return {
      items: filteredCompletedTasks as AgentTask[],
      remainingCount: 0,
    };
  }
  return {
    items: filteredCompletedTasks.slice(0, safeLimit),
    remainingCount: filteredCompletedTasks.length - safeLimit,
  };
}

export function formatCompletedCountBadge(
  filteredCount: number,
  totalCount: number,
  hasQuery: boolean,
): string {
  return hasQuery ? `${filteredCount}/${totalCount}` : `${totalCount}`;
}

export function getTaskCardSubtitle(task: AgentTask): string | null {
  if (task.status === "needs_input") {
    return task.pendingUserAction?.summary || task.currentStep || task.summary || null;
  }
  if (task.status === "done") {
    return task.summary || task.currentStep || null;
  }
  return task.currentStep || task.summary || null;
}

export const QUESTIONS_SECTION_HEIGHT_STORAGE_KEY = "conductor:questionsSectionHeight";
export const QUESTIONS_SECTION_MIN_HEIGHT = 100;
export const QUESTIONS_SECTION_MAX_HEIGHT_RATIO = 0.65;

export const TASK_GROUP_BY_PROJECT_STORAGE_KEY = "conductor:taskSidebarGroupByProject";
export const DEFAULT_TASK_GROUP_BY_PROJECT = true;
export const COLLAPSED_PROJECT_GROUPS_STORAGE_KEY = "conductor:taskSidebarCollapsedProjectGroups";
export const UNASSIGNED_PROJECT_GROUP_KEY = "__unassigned__";

export const MAX_QUICK_FILTER_PROJECTS = 3;
export const MAX_QUICK_FILTER_PROJECTS_WITHOUT_OVERFLOW = 4;
export const MAX_QUICK_FILTER_PROJECTS_WITH_NEEDS_INPUT = 2;
export const MAX_QUICK_FILTER_PROJECTS_WITH_NEEDS_INPUT_WITHOUT_OVERFLOW = 3;

export type TaskSidebarSection = "active" | "completed";

export interface ProjectFilterEntry {
  project: Project;
  activeCount: number;
  needsInputCount: number;
  runningCount: number;
  needsReviewCount: number;
  doneCount: number;
  totalCount: number;
  latestTaskCreatedAtMs: number;
  latestTaskNumber: number;
  latestTaskUpdatedAtMs: number;
  lastActiveAtMs: number;
}

export interface ProjectFilterCatalog {
  withTasks: ProjectFilterEntry[];
  withoutTasks: ProjectFilterEntry[];
}

export interface QuickFilterPartition {
  visible: ProjectFilterEntry[];
  overflow: ProjectFilterEntry[];
  overflowCount: number;
  selectedEntry: ProjectFilterEntry | null;
}

export interface TaskProjectGroup {
  groupKey: string;
  projectName: string;
  projectId: string | null;
  colorHex: string;
  gitBranch?: string | null;
  tasks: AgentTask[];
  needsInputCount: number;
  runningCount: number;
  needsReviewCount: number;
  queuedCount: number;
  failedCount: number;
  doneCount: number;
  latestCreatedAtMs: number;
  latestTaskNumber?: number;
  latestUpdatedAtMs: number;
}

export interface QuestionsHeightStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export type SidebarStorageLike = QuestionsHeightStorageLike;

function getBrowserStorage(): QuestionsHeightStorageLike | null {
  try {
    const g = globalThis as unknown as { localStorage?: QuestionsHeightStorageLike };
    return g.localStorage ?? null;
  } catch {
    return null;
  }
}

interface ProjectLookupIndex {
  byId: Map<string, Project>;
  byLowerName: Map<string, Project>;
}

function buildProjectLookupIndex(projects: readonly Project[]): ProjectLookupIndex {
  const byId = new Map<string, Project>();
  const byLowerName = new Map<string, Project>();
  for (const project of projects) {
    byId.set(project.id, project);
    const lowerName = project.name.trim().toLowerCase();
    if (lowerName && !byLowerName.has(lowerName)) {
      byLowerName.set(lowerName, project);
    }
  }
  return { byId, byLowerName };
}

function findMatchingProjectForTask(
  index: ProjectLookupIndex,
  task: AgentTask,
): Project | undefined {
  if (task.projectId) {
    const byId = index.byId.get(task.projectId);
    if (byId) return byId;
  }
  const normalizedName = task.projectName.trim().toLowerCase();
  if (!normalizedName) return undefined;
  return index.byLowerName.get(normalizedName);
}

export function normalizeProjectGroupKey(projectName: string | null | undefined): string {
  const trimmed = (projectName ?? "").trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : UNASSIGNED_PROJECT_GROUP_KEY;
}

export function makeProjectGroupCollapseKey(
  section: TaskSidebarSection,
  groupKey: string,
): string {
  return `${section}:${groupKey}`;
}

function parseIsoTimestampMs(raw: string | null | undefined): number {
  if (!raw) return 0;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
}

function parseTaskTimestampMs(task: AgentTask): number {
  const updatedMs = Date.parse(task.updatedAt);
  if (Number.isFinite(updatedMs)) return updatedMs;
  return parseTaskCreatedAtMs(task);
}

/**
 * Orders project groups strictly by latest task creation order (latestCreatedAtMs desc,
 * then latestTaskNumber desc) so status transitions, Done/Reopen actions, and updatedAt
 * refreshes never reorder project groups. Only adding a new task changes group order.
 */
export function compareTaskProjectGroups(a: TaskProjectGroup, b: TaskProjectGroup): number {
  const createdDiff = b.latestCreatedAtMs - a.latestCreatedAtMs;
  if (createdDiff !== 0) return createdDiff;

  const taskNumberDiff = (b.latestTaskNumber ?? 0) - (a.latestTaskNumber ?? 0);
  if (taskNumberDiff !== 0) return taskNumberDiff;

  if (a.groupKey === UNASSIGNED_PROJECT_GROUP_KEY && b.groupKey !== UNASSIGNED_PROJECT_GROUP_KEY) {
    return 1;
  }
  if (b.groupKey === UNASSIGNED_PROJECT_GROUP_KEY && a.groupKey !== UNASSIGNED_PROJECT_GROUP_KEY) {
    return -1;
  }

  return a.projectName.localeCompare(b.projectName, undefined, { sensitivity: "base" });
}

/**
 * Groups tasks by projectName (case-insensitive) and sorts both groups and tasks
 * strictly by creation order (createdAt desc, then taskNumber desc).
 *
 * When `referenceTasks` is provided (e.g. all tasks across active + completed sections),
 * each project group's `latestCreatedAtMs` and `latestTaskNumber` reflect the newest task
 * created in that project overall so marking a task `done` or reopening it never reshuffles
 * the remaining project groups.
 */
export function groupTasksByProject(
  tasks: readonly AgentTask[],
  projects: readonly Project[] = [],
  locale: UiLocale = "ja",
  referenceTasks?: readonly AgentTask[],
): TaskProjectGroup[] {
  if (tasks.length === 0) return [];
  const projectIndex = buildProjectLookupIndex(projects);
  const referenceOrderByGroupKey = new Map<
    string,
    { latestCreatedAtMs: number; latestTaskNumber: number }
  >();

  if (referenceTasks && referenceTasks.length > 0) {
    for (const task of referenceTasks) {
      const matchedProject = findMatchingProjectForTask(projectIndex, task);
      const rawName = task.projectName.trim() || matchedProject?.name.trim() || "";
      const groupKey = normalizeProjectGroupKey(rawName);
      const taskCreatedMs = parseTaskCreatedAtMs(task);
      const taskNumber = task.taskNumber ?? 0;
      const existing = referenceOrderByGroupKey.get(groupKey);
      if (!existing) {
        referenceOrderByGroupKey.set(groupKey, {
          latestCreatedAtMs: taskCreatedMs,
          latestTaskNumber: taskNumber,
        });
      } else if (
        taskCreatedMs > existing.latestCreatedAtMs ||
        (taskCreatedMs === existing.latestCreatedAtMs && taskNumber > existing.latestTaskNumber)
      ) {
        existing.latestCreatedAtMs = taskCreatedMs;
        existing.latestTaskNumber = taskNumber;
      }
    }
  }

  const orderedTasks = sortTasksByCreationOrder(tasks);
  const groups = new Map<string, TaskProjectGroup>();

  for (const task of orderedTasks) {
    const matchedProject = findMatchingProjectForTask(projectIndex, task);
    const canonicalProjectName = matchedProject?.name.trim() || "";
    const rawName = task.projectName.trim() || canonicalProjectName;
    const groupKey = normalizeProjectGroupKey(rawName);
    const displayName = canonicalProjectName || rawName || t(locale, "sidebar.unassignedProject");
    const colorHex = matchedProject?.colorHex ?? "#6366F1";
    const taskCreatedMs = parseTaskCreatedAtMs(task);
    const taskNumber = task.taskNumber ?? 0;
    const taskUpdatedMs = parseTaskTimestampMs(task);

    let group = groups.get(groupKey);
    if (!group) {
      const refOrder = referenceOrderByGroupKey.get(groupKey);
      const useRef =
        refOrder !== undefined &&
        (refOrder.latestCreatedAtMs > taskCreatedMs ||
          (refOrder.latestCreatedAtMs === taskCreatedMs &&
            refOrder.latestTaskNumber > taskNumber));
      group = {
        groupKey,
        projectName: displayName,
        projectId: matchedProject?.id ?? task.projectId ?? null,
        colorHex,
        gitBranch: matchedProject?.gitBranch ?? null,
        tasks: [],
        needsInputCount: 0,
        runningCount: 0,
        needsReviewCount: 0,
        queuedCount: 0,
        failedCount: 0,
        doneCount: 0,
        latestCreatedAtMs: useRef ? refOrder.latestCreatedAtMs : taskCreatedMs,
        latestTaskNumber: useRef ? refOrder.latestTaskNumber : taskNumber,
        latestUpdatedAtMs: taskUpdatedMs,
      };
      groups.set(groupKey, group);
    } else {
      if (canonicalProjectName && group.projectName !== canonicalProjectName) {
        group.projectName = canonicalProjectName;
      }
      if (!group.projectId && (matchedProject?.id ?? task.projectId)) {
        group.projectId = matchedProject?.id ?? task.projectId ?? null;
      }
      if (!group.gitBranch && matchedProject?.gitBranch) {
        group.gitBranch = matchedProject.gitBranch;
      }
      if (group.colorHex === "#6366F1" && matchedProject?.colorHex) {
        group.colorHex = matchedProject.colorHex;
      }
      if (
        taskCreatedMs > group.latestCreatedAtMs ||
        (taskCreatedMs === group.latestCreatedAtMs &&
          taskNumber > (group.latestTaskNumber ?? 0))
      ) {
        group.latestCreatedAtMs = taskCreatedMs;
        group.latestTaskNumber = taskNumber;
      }
      if (taskUpdatedMs > group.latestUpdatedAtMs) {
        group.latestUpdatedAtMs = taskUpdatedMs;
      }
    }

    group.tasks.push(task);
    switch (task.status) {
      case "needs_input":
        group.needsInputCount += 1;
        break;
      case "running":
        group.runningCount += 1;
        break;
      case "needs_review":
        group.needsReviewCount += 1;
        break;
      case "queued":
        group.queuedCount += 1;
        break;
      case "failed":
        group.failedCount += 1;
        break;
      case "done":
        group.doneCount += 1;
        break;
    }
  }

  return Array.from(groups.values()).sort(compareTaskProjectGroups);
}

/**
 * Counts tasks per normalized project group key (useful for showing filtered/total counts while searching).
 */
export function countTasksByProjectGroup(
  tasks: readonly AgentTask[],
  projects: readonly Project[] = [],
): Map<string, number> {
  const counts = new Map<string, number>();
  if (tasks.length === 0) return counts;
  const projectIndex = buildProjectLookupIndex(projects);
  for (const task of tasks) {
    const matchedProject = findMatchingProjectForTask(projectIndex, task);
    const rawName = task.projectName.trim() || matchedProject?.name.trim() || "";
    const key = normalizeProjectGroupKey(rawName);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * Orders project filter entries strictly by latest task creation order
 * (latestTaskCreatedAtMs desc, then latestTaskNumber desc) so status changes,
 * Done/Reopen actions, and updatedAt refreshes never reorder sidebar filter pills.
 */
export function compareProjectFilterEntries(a: ProjectFilterEntry, b: ProjectFilterEntry): number {
  const createdDiff = b.latestTaskCreatedAtMs - a.latestTaskCreatedAtMs;
  if (createdDiff !== 0) return createdDiff;

  const taskNumberDiff = b.latestTaskNumber - a.latestTaskNumber;
  if (taskNumberDiff !== 0) return taskNumberDiff;

  const totalDiff = b.totalCount - a.totalCount;
  if (totalDiff !== 0) return totalDiff;

  const lastActiveDiff = b.lastActiveAtMs - a.lastActiveAtMs;
  if (lastActiveDiff !== 0) return lastActiveDiff;

  return a.project.name.localeCompare(b.project.name, undefined, { sensitivity: "base" });
}

/**
 * Aggregates task counts and creation recency per project and splits projects into:
 * - withTasks: projects that currently have >=1 task (or match selectedProjectId),
 *   ranked strictly by latest task creation order (matching sidebar project groups)
 * - withoutTasks: remaining projects ranked by recent activity then name
 */
export function buildProjectFilterEntries(
  projects: readonly Project[],
  tasks: readonly AgentTask[],
  selectedProjectId: string | null = null,
): ProjectFilterCatalog {
  const statsByProjectId = new Map<
    string,
    {
      activeCount: number;
      needsInputCount: number;
      runningCount: number;
      needsReviewCount: number;
      doneCount: number;
      totalCount: number;
      latestTaskCreatedAtMs: number;
      latestTaskNumber: number;
      latestTaskUpdatedAtMs: number;
    }
  >();

  for (const task of tasks) {
    if (!task.projectId) continue;
    let stat = statsByProjectId.get(task.projectId);
    if (!stat) {
      stat = {
        activeCount: 0,
        needsInputCount: 0,
        runningCount: 0,
        needsReviewCount: 0,
        doneCount: 0,
        totalCount: 0,
        latestTaskCreatedAtMs: 0,
        latestTaskNumber: 0,
        latestTaskUpdatedAtMs: 0,
      };
      statsByProjectId.set(task.projectId, stat);
    }

    stat.totalCount += 1;
    if (task.status === "done") {
      stat.doneCount += 1;
    } else {
      stat.activeCount += 1;
      if (task.status === "needs_input") stat.needsInputCount += 1;
      else if (task.status === "running") stat.runningCount += 1;
      else if (task.status === "needs_review") stat.needsReviewCount += 1;
    }

    const createdMs = parseTaskCreatedAtMs(task);
    const taskNumber = task.taskNumber ?? 0;
    if (
      createdMs > stat.latestTaskCreatedAtMs ||
      (createdMs === stat.latestTaskCreatedAtMs && taskNumber > stat.latestTaskNumber)
    ) {
      stat.latestTaskCreatedAtMs = createdMs;
      stat.latestTaskNumber = taskNumber;
    }

    const updatedMs = parseTaskTimestampMs(task);
    if (updatedMs > stat.latestTaskUpdatedAtMs) {
      stat.latestTaskUpdatedAtMs = updatedMs;
    }
  }

  const withTasks: ProjectFilterEntry[] = [];
  const withoutTasks: ProjectFilterEntry[] = [];

  for (const project of projects) {
    const stat = statsByProjectId.get(project.id);
    const entry: ProjectFilterEntry = {
      project,
      activeCount: stat?.activeCount ?? 0,
      needsInputCount: stat?.needsInputCount ?? 0,
      runningCount: stat?.runningCount ?? 0,
      needsReviewCount: stat?.needsReviewCount ?? 0,
      doneCount: stat?.doneCount ?? 0,
      totalCount: stat?.totalCount ?? 0,
      latestTaskCreatedAtMs: stat?.latestTaskCreatedAtMs ?? 0,
      latestTaskNumber: stat?.latestTaskNumber ?? 0,
      latestTaskUpdatedAtMs: stat?.latestTaskUpdatedAtMs ?? 0,
      lastActiveAtMs:
        parseIsoTimestampMs(project.lastActiveAt) || parseIsoTimestampMs(project.addedAt),
    };

    if (entry.totalCount > 0 || (selectedProjectId !== null && project.id === selectedProjectId)) {
      withTasks.push(entry);
    } else {
      withoutTasks.push(entry);
    }
  }

  withTasks.sort(compareProjectFilterEntries);
  withoutTasks.sort(compareProjectFilterEntries);

  return { withTasks, withoutTasks };
}

/**
 * Caps visible quick-filter project pills so the sidebar filter bar stays within
 * 1-2 compact rows even when 70+ projects have tasks, while always pinning the
 * active selectedProjectId into the visible strip.
 */
export function partitionQuickFilterProjects(
  entriesWithTasks: readonly ProjectFilterEntry[],
  selectedProjectId: string | null,
  options?: {
    hasNeedsInputPill?: boolean;
    maxVisible?: number;
  },
): QuickFilterPartition {
  if (entriesWithTasks.length === 0) {
    return { visible: [], overflow: [], overflowCount: 0, selectedEntry: null };
  }

  const hasNeedsInput = Boolean(options?.hasNeedsInputPill);
  const noOverflowLimit = hasNeedsInput
    ? MAX_QUICK_FILTER_PROJECTS_WITH_NEEDS_INPUT_WITHOUT_OVERFLOW
    : MAX_QUICK_FILTER_PROJECTS_WITHOUT_OVERFLOW;
  const withOverflowLimit = hasNeedsInput
    ? MAX_QUICK_FILTER_PROJECTS_WITH_NEEDS_INPUT
    : MAX_QUICK_FILTER_PROJECTS;

  const visibleCap =
    options?.maxVisible !== undefined
      ? Math.max(1, Math.floor(options.maxVisible))
      : entriesWithTasks.length <= noOverflowLimit
        ? entriesWithTasks.length
        : withOverflowLimit;

  const selectedEntry = selectedProjectId
    ? (entriesWithTasks.find((entry) => entry.project.id === selectedProjectId) ?? null)
    : null;

  let visible: ProjectFilterEntry[];
  let overflow: ProjectFilterEntry[];

  if (selectedEntry) {
    const others = entriesWithTasks.filter((entry) => entry.project.id !== selectedEntry.project.id);
    visible = [selectedEntry, ...others.slice(0, Math.max(0, visibleCap - 1))];
    overflow = others.slice(Math.max(0, visibleCap - 1));
  } else {
    visible = entriesWithTasks.slice(0, visibleCap);
    overflow = entriesWithTasks.slice(visibleCap);
  }

  return {
    visible,
    overflow,
    overflowCount: overflow.length,
    selectedEntry,
  };
}

/**
 * Filters project filter entries by whitespace-separated AND tokens across name and path.
 */
export function filterProjectFilterEntries(
  withTasks: readonly ProjectFilterEntry[],
  withoutTasks: readonly ProjectFilterEntry[],
  query: string,
): ProjectFilterCatalog {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return {
      withTasks: [...withTasks],
      withoutTasks: [...withoutTasks],
    };
  }

  const matches = (entry: ProjectFilterEntry) => {
    const haystack = `${entry.project.name}\n${entry.project.path}\n${entry.project.gitBranch ?? ""}`.toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  };

  return {
    withTasks: withTasks.filter(matches),
    withoutTasks: withoutTasks.filter(matches),
  };
}

export function parseTaskGroupByProject(raw: string | null | undefined): boolean {
  if (raw == null) return DEFAULT_TASK_GROUP_BY_PROJECT;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "false" || normalized === "0") return false;
  if (normalized === "true" || normalized === "1") return true;
  return DEFAULT_TASK_GROUP_BY_PROJECT;
}

export function loadTaskGroupByProject(storage?: SidebarStorageLike | null): boolean {
  try {
    const target = storage === undefined ? getBrowserStorage() : storage;
    if (!target) return DEFAULT_TASK_GROUP_BY_PROJECT;
    return parseTaskGroupByProject(target.getItem(TASK_GROUP_BY_PROJECT_STORAGE_KEY));
  } catch {
    return DEFAULT_TASK_GROUP_BY_PROJECT;
  }
}

export function saveTaskGroupByProject(
  enabled: boolean,
  storage?: SidebarStorageLike | null,
): void {
  try {
    const target = storage === undefined ? getBrowserStorage() : storage;
    if (!target) return;
    target.setItem(TASK_GROUP_BY_PROJECT_STORAGE_KEY, enabled ? "true" : "false");
  } catch {
    // Ignore storage errors (e.g. private browsing / quota limits)
  }
}

export function parseCollapsedProjectGroups(raw: string | null | undefined): Set<string> {
  if (!raw) return new Set();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    const result = new Set<string>();
    for (const item of parsed) {
      if (typeof item === "string") {
        const trimmed = item.trim();
        if (trimmed) result.add(trimmed);
      }
    }
    return result;
  } catch {
    return new Set();
  }
}

export function loadCollapsedProjectGroups(storage?: SidebarStorageLike | null): Set<string> {
  try {
    const target = storage === undefined ? getBrowserStorage() : storage;
    if (!target) return new Set();
    return parseCollapsedProjectGroups(target.getItem(COLLAPSED_PROJECT_GROUPS_STORAGE_KEY));
  } catch {
    return new Set();
  }
}

export function saveCollapsedProjectGroups(
  collapsedKeys: ReadonlySet<string> | readonly string[],
  storage?: SidebarStorageLike | null,
): void {
  try {
    const target = storage === undefined ? getBrowserStorage() : storage;
    if (!target) return;
    const normalized = Array.from(
      new Set(
        Array.from(collapsedKeys)
          .map((key) => key.trim())
          .filter(Boolean),
      ),
    ).sort();
    if (normalized.length === 0) {
      if (typeof target.removeItem === "function") {
        target.removeItem(COLLAPSED_PROJECT_GROUPS_STORAGE_KEY);
      } else {
        target.setItem(COLLAPSED_PROJECT_GROUPS_STORAGE_KEY, "[]");
      }
      return;
    }
    target.setItem(COLLAPSED_PROJECT_GROUPS_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Ignore storage errors (e.g. private browsing / quota limits)
  }
}

export function toggleCollapsedProjectGroup(
  collapsedKeys: ReadonlySet<string>,
  collapseKey: string,
): Set<string> {
  const next = new Set(collapsedKeys);
  if (next.has(collapseKey)) {
    next.delete(collapseKey);
  } else {
    next.add(collapseKey);
  }
  return next;
}

export function getQuestionsSectionMaxHeight(sidebarHeight: number): number {
  if (!Number.isFinite(sidebarHeight) || sidebarHeight <= 0) {
    return QUESTIONS_SECTION_MIN_HEIGHT;
  }
  return Math.max(
    QUESTIONS_SECTION_MIN_HEIGHT,
    Math.floor(sidebarHeight * QUESTIONS_SECTION_MAX_HEIGHT_RATIO),
  );
}

export function clampQuestionsSectionHeight(
  height: number,
  sidebarHeight?: number | null,
): number {
  if (!Number.isFinite(height)) {
    return QUESTIONS_SECTION_MIN_HEIGHT;
  }
  const rounded = Math.round(height);
  if (typeof sidebarHeight === "number" && Number.isFinite(sidebarHeight) && sidebarHeight > 0) {
    const maxHeight = getQuestionsSectionMaxHeight(sidebarHeight);
    return Math.min(maxHeight, Math.max(QUESTIONS_SECTION_MIN_HEIGHT, rounded));
  }
  return Math.max(QUESTIONS_SECTION_MIN_HEIGHT, rounded);
}

export function parseQuestionsSectionHeight(
  raw: string | null | undefined,
  sidebarHeight?: number | null,
): number | null {
  if (raw == null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return clampQuestionsSectionHeight(parsed, sidebarHeight);
}

export function loadQuestionsSectionHeight(
  storage?: QuestionsHeightStorageLike | null,
  sidebarHeight?: number | null,
): number | null {
  try {
    const target = storage === undefined ? getBrowserStorage() : storage;
    if (!target) return null;
    return parseQuestionsSectionHeight(
      target.getItem(QUESTIONS_SECTION_HEIGHT_STORAGE_KEY),
      sidebarHeight,
    );
  } catch {
    return null;
  }
}

export function saveQuestionsSectionHeight(
  height: number | null,
  storage?: QuestionsHeightStorageLike | null,
  sidebarHeight?: number | null,
): void {
  try {
    const target = storage === undefined ? getBrowserStorage() : storage;
    if (!target) return;
    if (height === null) {
      if (typeof target.removeItem === "function") {
        target.removeItem(QUESTIONS_SECTION_HEIGHT_STORAGE_KEY);
      } else {
        target.setItem(QUESTIONS_SECTION_HEIGHT_STORAGE_KEY, "");
      }
      return;
    }
    if (!Number.isFinite(height)) return;
    const clamped = clampQuestionsSectionHeight(height, sidebarHeight);
    target.setItem(QUESTIONS_SECTION_HEIGHT_STORAGE_KEY, String(clamped));
  } catch {
    // Ignore storage errors (e.g. private browsing / quota limits)
  }
}
