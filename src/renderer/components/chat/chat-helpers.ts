import type {
  AgentProvider,
  AgentTask,
  ChatAttachment,
  ChatMessage,
  ExplicitMentionTarget,
  InboxItem,
  Project,
  ScheduledJob,
  ToolActivityChip,
  UsageRecord,
} from "../../../shared/types.js";
import type { ResolvedMessageMentionBadge } from "../../../shared/mentions.js";

export const EMPTY_PROJECTS: Project[] = [];
export const EMPTY_TASKS: AgentTask[] = [];
export const EMPTY_MENTIONS: ExplicitMentionTarget[] = [];
export const EMPTY_USAGE_RECORDS: UsageRecord[] = [];
export const EMPTY_ATTACHMENTS: ChatAttachment[] = [];
export const EMPTY_TOOL_CHIPS: ToolActivityChip[] = [];
export const EMPTY_MENTION_BADGES: ResolvedMessageMentionBadge[] = [];
export const ALL_PROVIDERS: AgentProvider[] = ["codex", "agy", "claude"];

const LEGACY_TASK_CODE_BRACKET_RE = /\[T(\d+)(?:\s*[·•|/:-]\s*([^\]]+?))?\]/gi;

interface ParsedLegacyTaskRef {
  taskNumber: number;
  projectHint: string | null;
}

function parseLegacyTaskEventHeader(text: string): ParsedLegacyTaskRef | null {
  const firstLine = text
    .split(/\r?\n/, 1)[0]
    ?.trim();
  if (!firstLine) return null;

  const byNumber = new Map<number, string | null>();
  LEGACY_TASK_CODE_BRACKET_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = LEGACY_TASK_CODE_BRACKET_RE.exec(firstLine)) !== null) {
    const taskNumber = Number.parseInt(match[1] ?? "", 10);
    if (!Number.isInteger(taskNumber) || taskNumber <= 0) continue;

    const rawRest = match[2]?.trim() ?? "";
    const firstSegment = rawRest
      ? rawRest.split(/\s*[·•|/]\s*/, 1)[0]?.trim() || null
      : null;

    if (!byNumber.has(taskNumber)) {
      byNumber.set(taskNumber, firstSegment);
    }
  }

  if (byNumber.size !== 1) {
    return null;
  }

  const [[taskNumber, projectHint]] = Array.from(byNumber.entries());
  return { taskNumber, projectHint };
}

export interface TaskLookupIndex {
  byId: Map<string, AgentTask>;
  byNumber: Map<number, AgentTask[]>;
}

/**
 * Builds O(1) lookup maps (`byId` and `byNumber`) for resolving task events
 * across a chat message list without O(M x T) linear scans.
 */
export function buildTaskLookupIndex(tasks: readonly AgentTask[]): TaskLookupIndex {
  const byId = new Map<string, AgentTask>();
  const byNumber = new Map<number, AgentTask[]>();
  for (const task of tasks) {
    if (!byId.has(task.id)) {
      byId.set(task.id, task);
    }
    const bucket = byNumber.get(task.taskNumber);
    if (bucket) {
      bucket.push(task);
    } else {
      byNumber.set(task.taskNumber, [task]);
    }
  }
  return { byId, byNumber };
}

/**
 * O(1) indexed equivalent of `resolveTaskForTaskEvent` for use inside `ChatMessageList`.
 */
export function resolveTaskForTaskEventIndexed(
  message: Pick<ChatMessage, "relatedTaskId" | "text">,
  index: TaskLookupIndex,
): AgentTask | undefined {
  const explicitId = message.relatedTaskId?.trim();
  if (explicitId) {
    return index.byId.get(explicitId);
  }

  const legacyRef = parseLegacyTaskEventHeader(message.text);
  if (!legacyRef) return undefined;

  const candidates = index.byNumber.get(legacyRef.taskNumber);
  if (!candidates || candidates.length === 0) return undefined;
  if (candidates.length === 1) {
    return candidates[0];
  }

  if (candidates.length > 1 && legacyRef.projectHint) {
    const targetProject = legacyRef.projectHint.toLowerCase();
    const narrowed = candidates.filter(
      (task) => task.projectName.toLowerCase() === targetProject,
    );
    if (narrowed.length === 1) {
      return narrowed[0];
    }
  }

  return undefined;
}

/**
 * Compares only the `AgentTask` fields rendered or referenced by `TaskEventCard`
 * and its quick actions. High-frequency background worker fields (`activities`,
 * `currentStep`, `latestOutput`, `updatedAt`, `progressMessages`, `subagents`, etc.)
 * are intentionally ignored so worker ticks never re-render chat task cards.
 */
export function areTaskEventRenderFieldsEqual(
  a: AgentTask | null | undefined,
  b: AgentTask | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    a.taskNumber === b.taskNumber &&
    a.title === b.title &&
    a.status === b.status &&
    a.projectId === b.projectId &&
    a.projectName === b.projectName &&
    a.projectPath === b.projectPath &&
    a.worktreePath === b.worktreePath &&
    a.worktreeBranch === b.worktreeBranch &&
    a.landStatus === b.landStatus
  );
}

/**
 * Stabilizes both array identity and per-task object references for `TaskEventCard`
 * rendering. Background worker ticks that only mutate `activities`, `currentStep`,
 * `latestOutput`, or `updatedAt` preserve the exact previous array/task references
 * so `ChatMessageList`, `ChatMessageItem`, and `TaskEventCard` skip re-rendering.
 */
export function stabilizeTaskEventTasks(
  prev: AgentTask[],
  next: AgentTask[],
): AgentTask[] {
  if (prev === next) return prev;
  if (prev.length === 0 && next.length === 0) return prev;

  if (prev.length === next.length) {
    let sameOrder = true;
    let result: AgentTask[] | null = null;
    for (let i = 0; i < next.length; i += 1) {
      const prevTask = prev[i];
      const nextTask = next[i];
      if (prevTask.id !== nextTask.id) {
        sameOrder = false;
        break;
      }
      if (areTaskEventRenderFieldsEqual(prevTask, nextTask)) {
        if (result !== null) {
          result[i] = prevTask;
        }
      } else {
        if (result === null) {
          result = prev.slice();
        }
        result[i] = nextTask;
      }
    }
    if (sameOrder) {
      return result ?? prev;
    }
  }

  const prevById = new Map<string, AgentTask>();
  for (const task of prev) {
    if (!prevById.has(task.id)) {
      prevById.set(task.id, task);
    }
  }

  const result = new Array<AgentTask>(next.length);
  for (let i = 0; i < next.length; i += 1) {
    const nextTask = next[i];
    const prevTask = prevById.get(nextTask.id);
    result[i] =
      prevTask && areTaskEventRenderFieldsEqual(prevTask, nextTask)
        ? prevTask
        : nextTask;
  }
  return result;
}

export interface InboxBadgeCounts {
  openCount: number;
  highOpenCount: number;
}

export function countInboxHeaderBadges(
  inboxItems: readonly InboxItem[] | undefined,
): InboxBadgeCounts {
  if (!inboxItems || inboxItems.length === 0) {
    return { openCount: 0, highOpenCount: 0 };
  }
  let openCount = 0;
  let highOpenCount = 0;
  for (const item of inboxItems) {
    if (item.status === "open") {
      openCount += 1;
      if (item.priority === "high") {
        highOpenCount += 1;
      }
    }
  }
  return { openCount, highOpenCount };
}

export const INITIAL_VISIBLE_CHAT_MESSAGES = 60;
export const CHAT_HISTORY_PAGE_SIZE = 60;

export function computeVisibleChatMessagesWindow<T>(
  messages: readonly T[],
  visibleCount: number,
): { visibleMessages: readonly T[]; hiddenCount: number } {
  const safeLimit = Math.max(1, visibleCount);
  if (messages.length <= safeLimit) {
    return {
      visibleMessages: messages,
      hiddenCount: 0,
    };
  }
  const hiddenCount = messages.length - safeLimit;
  return {
    visibleMessages: messages.slice(hiddenCount),
    hiddenCount,
  };
}

export function countRunningScheduledJobs(
  scheduledJobs: readonly ScheduledJob[] | undefined,
): number {
  if (!scheduledJobs || scheduledJobs.length === 0) {
    return 0;
  }
  let count = 0;
  for (const job of scheduledJobs) {
    if (job.lastStatus === "running") {
      count += 1;
    }
  }
  return count;
}
