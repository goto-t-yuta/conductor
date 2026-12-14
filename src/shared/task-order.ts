import type { AgentTask } from "./types.js";

export type TaskCreationOrderLike = Pick<AgentTask, "id" | "createdAt" | "taskNumber">;

export function parseTaskCreatedAtMs(task: Pick<AgentTask, "createdAt">): number {
  if (!task.createdAt) return 0;
  const ms = Date.parse(task.createdAt);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Compares two tasks newest-first strictly by creation order:
 * 1. `createdAt` descending (newly added tasks appear first)
 * 2. `taskNumber` descending (deterministic tie-breaker when timestamps match)
 * 3. `id` descending (final deterministic tie-breaker)
 *
 * Intentionally ignores `status` and `updatedAt` so status transitions, Done/Reopen
 * actions, and progress updates never reorder existing tasks.
 */
export function compareTasksByCreationOrder(
  a: TaskCreationOrderLike,
  b: TaskCreationOrderLike,
): number {
  const createdDiff = parseTaskCreatedAtMs(b) - parseTaskCreatedAtMs(a);
  if (createdDiff !== 0) return createdDiff;

  const numberDiff = (b.taskNumber ?? 0) - (a.taskNumber ?? 0);
  if (numberDiff !== 0) return numberDiff;

  return b.id.localeCompare(a.id);
}

/**
 * Returns a new array of tasks sorted newest-first by creation order.
 */
export function sortTasksByCreationOrder<T extends TaskCreationOrderLike>(
  tasks: readonly T[],
): T[] {
  if (tasks.length <= 1) return [...tasks];
  return [...tasks].sort(compareTasksByCreationOrder);
}
