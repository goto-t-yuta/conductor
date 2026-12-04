import type {
  AgentProvider,
  AgentTask,
  ChatMessage,
  Project,
  ToolActivityChip,
} from "../../shared/types.js";
import { t, type UiLocale } from "../../shared/i18n.js";
import {
  findProjectForTask,
  formatTaskCode,
  parseAndResolveMentions,
  resolveMessageMentionBadges,
} from "../../shared/mentions.js";

export type QuestionStatus = "streaming" | "completed" | "error" | "pending";

export interface QuestionRelatedProject {
  projectId: string | null;
  projectName: string;
  projectColorHex?: string;
}

export interface QuestionRelatedTask {
  taskId: string;
  taskNumber: number;
  taskCode: string;
  taskTitle: string;
  projectId: string | null;
  projectName: string;
  projectColorHex?: string;
}

export interface DeriveQuestionItemsOptions {
  projects?: readonly Project[];
  tasks?: readonly AgentTask[];
}

export interface QuestionSearchContext {
  projects?: readonly Project[];
  tasks?: readonly AgentTask[];
}

export interface QuestionItem {
  /** Stable identifier (userMessageId when present, otherwise replyMessageId) */
  id: string;
  userMessageId: string | null;
  replyMessageId: string | null;
  /** Message ID to scroll to when clicked (replyMessageId, falling back to userMessageId) */
  targetMessageId: string;
  questionSnippet: string;
  /** Full un-truncated question text (and attachment labels) used for search matching */
  questionText?: string;
  /** Related projects referenced explicitly, inline, via inferred mentions, or via related tasks */
  relatedProjects?: QuestionRelatedProject[];
  /** Related tasks referenced explicitly, inline, via inferred mentions, or via relatedTaskId */
  relatedTasks?: QuestionRelatedTask[];
  status: QuestionStatus;
  isUnread: boolean;
  provider?: AgentProvider;
  latestToolLabel: string | null;
  hasRunningTool: boolean;
  replyPreview: string | null;
  /** Compact progress/preview line shown below the question snippet */
  detailLine: string;
  createdAt: string;
  updatedAt: string;
  /** 1-based chronological sequence number */
  sequenceNumber: number;
}

export interface QuestionSummary {
  totalCount: number;
  activeCount: number;
  unreadCount: number;
}

export interface UnreadUpdateResult {
  nextStreamingIds: Set<string>;
  nextUnreadIds: Set<string>;
  newlyCompletedIds: string[];
}

export function truncateSnippet(text: string, maxLength = 120): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

export function stripMarkdownForPreview(text: string): string {
  const cleaned = text
    .replace(/```[^\n]*\n?/g, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned;
}

export function formatQuestionTime(isoTimestamp: string): string {
  const ms = Date.parse(isoTimestamp);
  if (Number.isNaN(ms)) return "";
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

const WORKER_ACTION_TOOL_NAME_PATTERN =
  /^(?:[a-z0-9_.:/-]*[:./_-])?(?:start_worker|send_to_worker|create_task|stop_worker)$/;

const WORKER_ACTION_LABELS = new Set([
  "ワーカーを起動",
  "ワーカーへ追加指示",
  "タスクを作成",
  "ワーカーを停止",
  "start worker",
  "send to worker",
  "create task",
  "stop worker",
]);

function matchesWorkerActionToolName(rawName: string): boolean {
  const normalized = rawName.trim().toLowerCase();
  if (!normalized) return false;
  return WORKER_ACTION_TOOL_NAME_PATTERN.test(normalized);
}

function normalizeChipLabel(label: string): string {
  return label
    .trim()
    .replace(/(?:…|\.\.\.)+$/, "")
    .trim()
    .toLowerCase();
}

export function isWorkerActionToolChip(chip: ToolActivityChip): boolean {
  if (chip.toolName && matchesWorkerActionToolName(chip.toolName)) {
    return true;
  }
  const normalizedLabel = normalizeChipLabel(chip.label);
  if (!normalizedLabel) return false;
  if (WORKER_ACTION_LABELS.has(normalizedLabel)) {
    return true;
  }
  return matchesWorkerActionToolName(normalizedLabel);
}

export function isWorkerDispatchReply(reply: ChatMessage): boolean {
  const workerChips = reply.toolChips.filter(isWorkerActionToolChip);
  if (workerChips.length === 0) return false;
  if (
    !reply.isStreaming &&
    workerChips.every((chip) => chip.isError) &&
    isAssistantReplyError(reply)
  ) {
    return false;
  }
  return true;
}

export function isAssistantReplyError(reply: ChatMessage): boolean {
  if (reply.isStreaming) return false;
  const trimmed = reply.text.trim();
  if (
    trimmed.startsWith("エラーが発生しました") ||
    trimmed.startsWith("エラー:") ||
    trimmed.startsWith("Error:") ||
    trimmed.includes("\n\nエラー:") ||
    trimmed.includes("\n\nError:")
  ) {
    return true;
  }
  if (reply.toolChips.length > 0 && reply.toolChips.every((chip) => chip.isError)) {
    return true;
  }
  if (reply.toolChips.some((chip) => chip.isError) && trimmed.length === 0) {
    return true;
  }
  return false;
}

export function getLatestToolActivity(
  toolChips: readonly ToolActivityChip[],
): { label: string; isRunning: boolean } | null {
  if (toolChips.length === 0) return null;
  for (let i = toolChips.length - 1; i >= 0; i -= 1) {
    const chip = toolChips[i];
    if (!chip.isCompleted) {
      return { label: chip.label, isRunning: true };
    }
  }
  const last = toolChips[toolChips.length - 1];
  return { label: last.label, isRunning: false };
}

function withEllipsis(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return "";
  if (trimmed.endsWith("…") || trimmed.endsWith("...")) return trimmed;
  return `${trimmed}…`;
}

function buildQuestionSnippet(
  userMsg: ChatMessage | null,
  replyMsg: ChatMessage | null,
  locale: UiLocale = "ja",
): string {
  if (userMsg) {
    const textSnippet = truncateSnippet(userMsg.text, 140);
    if (textSnippet) return textSnippet;
    if (userMsg.attachments.length > 0) {
      const labels = userMsg.attachments.map((a) => a.label).join(", ");
      return truncateSnippet(t(locale, "questions.attachmentPrefix", { labels }), 140);
    }
  }
  if (replyMsg?.replyToSnippet) {
    const snippet = truncateSnippet(replyMsg.replyToSnippet, 140);
    if (snippet) return snippet;
  }
  return t(locale, "questions.fallbackSnippet");
}

function buildDetailLine(params: {
  status: QuestionStatus;
  latestTool: { label: string; isRunning: boolean } | null;
  replyPreview: string | null;
  hasReasoning: boolean;
  timeLabel: string;
  locale: UiLocale;
}): string {
  const { status, latestTool, replyPreview, hasReasoning, timeLabel, locale } = params;

  if (status === "streaming") {
    if (latestTool?.isRunning) {
      return withEllipsis(latestTool.label);
    }
    if (replyPreview) {
      return replyPreview;
    }
    if (latestTool) {
      return latestTool.label;
    }
    if (hasReasoning) {
      return t(locale, "questions.thinking");
    }
    return t(locale, "questions.preparing");
  }

  if (status === "pending") {
    return t(locale, "questions.waiting");
  }

  if (replyPreview) {
    return replyPreview;
  }

  if (latestTool) {
    return latestTool.label;
  }

  if (status === "error") {
    return t(locale, "questions.endedWithError");
  }

  return timeLabel || t(locale, "questions.answered");
}

function sortTier(item: QuestionItem): number {
  if (item.status === "streaming") return 0;
  if (item.isUnread) return 1;
  return 2;
}

function parseTimestampMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

function buildFullQuestionText(
  userMsg: ChatMessage | null,
  replyMsg: ChatMessage | null,
): string {
  const parts: string[] = [];
  if (userMsg?.text?.trim()) {
    parts.push(userMsg.text.trim());
  }
  if (userMsg?.attachments?.length) {
    for (const att of userMsg.attachments) {
      if (att.label?.trim()) {
        parts.push(att.label.trim());
      }
    }
  }
  if (parts.length === 0 && replyMsg?.replyToSnippet?.trim()) {
    parts.push(replyMsg.replyToSnippet.trim());
  }
  return parts.join(" ");
}

interface CachedQuestionDerivedFields {
  replyMsg: ChatMessage | null;
  projectsRef: readonly Project[] | undefined;
  tasksRef: readonly AgentTask[] | undefined;
  locale: UiLocale;
  questionSnippet: string;
  questionText: string;
  relatedProjects: QuestionRelatedProject[];
  relatedTasks: QuestionRelatedTask[];
  status: QuestionStatus;
  provider?: AgentProvider;
  latestToolLabel: string | null;
  hasRunningTool: boolean;
  replyPreview: string | null;
  detailLine: string;
  createdAt: string;
  updatedAt: string;
  createdAtMs: number;
}

const completedQuestionCache = new WeakMap<ChatMessage, CachedQuestionDerivedFields>();

function extractQuestionRelations(
  userMsg: ChatMessage | null,
  replyMsg: ChatMessage | null,
  projects: Project[],
  tasks: AgentTask[],
  tasksById?: ReadonlyMap<string, AgentTask>,
  projectsById?: ReadonlyMap<string, Project>,
): {
  relatedProjects: QuestionRelatedProject[];
  relatedTasks: QuestionRelatedTask[];
} {
  const relatedProjects: QuestionRelatedProject[] = [];
  const relatedTasks: QuestionRelatedTask[] = [];
  const seenProjectIds = new Set<string>();
  const seenProjectNames = new Set<string>();
  const seenTaskIds = new Set<string>();
  const seenTaskNumbers = new Set<number>();

  const addProject = (
    projectId: string | null,
    projectName: string,
    projectColorHex?: string,
  ) => {
    const trimmedName = projectName.trim();
    if (!trimmedName) return;
    const lowerName = trimmedName.toLowerCase();
    if ((projectId && seenProjectIds.has(projectId)) || seenProjectNames.has(lowerName)) {
      return;
    }
    if (projectId) seenProjectIds.add(projectId);
    seenProjectNames.add(lowerName);
    relatedProjects.push({
      projectId,
      projectName: trimmedName,
      projectColorHex,
    });
  };

  const addTask = (task: QuestionRelatedTask) => {
    if ((task.taskId && seenTaskIds.has(task.taskId)) || seenTaskNumbers.has(task.taskNumber)) {
      return;
    }
    if (task.taskId) seenTaskIds.add(task.taskId);
    seenTaskNumbers.add(task.taskNumber);
    relatedTasks.push(task);
    if (task.projectName) {
      addProject(task.projectId, task.projectName, task.projectColorHex);
    }
  };

  const absorbBadges = (
    text: string,
    persistedMentions?: ChatMessage["mentions"],
    inferredMentions?: ChatMessage["inferredMentions"],
  ) => {
    const badges = resolveMessageMentionBadges(
      text,
      projects,
      tasks,
      persistedMentions,
      inferredMentions,
    );
    for (const badge of badges) {
      if (badge.kind === "task") {
        addTask({
          taskId: badge.taskId,
          taskNumber: badge.taskNumber,
          taskCode: badge.taskCode,
          taskTitle: badge.taskTitle,
          projectId: badge.projectId,
          projectName: badge.projectName,
          projectColorHex: badge.projectColorHex,
        });
      } else {
        addProject(badge.projectId, badge.projectName, badge.projectColorHex);
      }
    }
  };

  if (userMsg) {
    absorbBadges(userMsg.text, userMsg.mentions, userMsg.inferredMentions);
  } else if (replyMsg?.replyToSnippet) {
    absorbBadges(replyMsg.replyToSnippet);
  }

  if (replyMsg && (replyMsg.mentions?.length || replyMsg.inferredMentions?.length)) {
    absorbBadges("", replyMsg.mentions, replyMsg.inferredMentions);
  }

  const relatedTaskIds = [userMsg?.relatedTaskId, replyMsg?.relatedTaskId].filter(
    (id): id is string => Boolean(id),
  );
  for (const taskId of relatedTaskIds) {
    const liveTask = tasksById ? tasksById.get(taskId) : tasks.find((t) => t.id === taskId);
    if (!liveTask) continue;
    const liveProj =
      (liveTask.projectId && projectsById?.get(liveTask.projectId)) ||
      findProjectForTask(projects, liveTask);
    addTask({
      taskId: liveTask.id,
      taskNumber: liveTask.taskNumber,
      taskCode: formatTaskCode(liveTask.taskNumber),
      taskTitle: liveTask.title,
      projectId: liveProj?.id ?? liveTask.projectId,
      projectName: liveTask.projectName || liveProj?.name || "",
      projectColorHex: liveProj?.colorHex,
    });
  }

  return { relatedProjects, relatedTasks };
}

export function deriveQuestionItems(
  messages: readonly ChatMessage[],
  unreadReplyIds?: ReadonlySet<string>,
  locale: UiLocale = "ja",
  options?: DeriveQuestionItemsOptions,
): QuestionItem[] {
  const projectsRef = options?.projects;
  const tasksRef = options?.tasks;
  const projects = projectsRef ? [...projectsRef] : [];
  const tasks = tasksRef ? [...tasksRef] : [];
  const tasksById = new Map<string, AgentTask>();
  for (const task of tasks) {
    tasksById.set(task.id, task);
  }
  const projectsById = new Map<string, Project>();
  for (const proj of projects) {
    projectsById.set(proj.id, proj);
  }
  const assistantByReplyTo = new Map<string, ChatMessage>();
  for (const msg of messages) {
    if (msg.role === "assistant" && msg.replyToMessageId) {
      assistantByReplyTo.set(msg.replyToMessageId, msg);
    }
  }

  const pairedAssistantIds = new Set<string>();
  const rawItems: Array<{ item: QuestionItem; createdAtMs: number }> = [];
  let seq = 0;

  const pushItem = (userMsg: ChatMessage | null, replyMsg: ChatMessage | null) => {
    if (replyMsg && isWorkerDispatchReply(replyMsg)) return;
    const id = userMsg?.id ?? replyMsg?.id;
    if (!id) return;
    seq += 1;

    const cacheKey = userMsg ?? replyMsg;
    const canUseCache = Boolean(cacheKey && !replyMsg?.isStreaming);
    const cached = canUseCache && cacheKey ? completedQuestionCache.get(cacheKey) : undefined;
    let derived: CachedQuestionDerivedFields;

    if (
      cached &&
      cached.replyMsg === replyMsg &&
      cached.projectsRef === projectsRef &&
      cached.tasksRef === tasksRef &&
      cached.locale === locale
    ) {
      derived = cached;
    } else {
      const status: QuestionStatus = !replyMsg
        ? "pending"
        : replyMsg.isStreaming
          ? "streaming"
          : isAssistantReplyError(replyMsg)
            ? "error"
            : "completed";
      const latestTool = replyMsg ? getLatestToolActivity(replyMsg.toolChips) : null;
      const cleanedReply = replyMsg ? stripMarkdownForPreview(replyMsg.text) : "";
      const replyPreview = cleanedReply ? truncateSnippet(cleanedReply, 110) : null;
      const createdAt = userMsg?.createdAt ?? replyMsg?.createdAt ?? "";
      const updatedAt = replyMsg?.createdAt ?? userMsg?.createdAt ?? "";
      const timeLabel = formatQuestionTime(updatedAt);
      const questionText = buildFullQuestionText(userMsg, replyMsg);
      const { relatedProjects, relatedTasks } = extractQuestionRelations(
        userMsg,
        replyMsg,
        projects,
        tasks,
        tasksById,
        projectsById,
      );
      derived = {
        replyMsg,
        projectsRef,
        tasksRef,
        locale,
        questionSnippet: buildQuestionSnippet(userMsg, replyMsg, locale),
        questionText,
        relatedProjects,
        relatedTasks,
        status,
        provider: replyMsg?.provider,
        latestToolLabel: latestTool?.label ?? null,
        hasRunningTool: Boolean(latestTool?.isRunning),
        replyPreview,
        detailLine: buildDetailLine({
          status,
          latestTool,
          replyPreview,
          hasReasoning: Boolean(replyMsg?.reasoningSummary?.trim()),
          timeLabel,
          locale,
        }),
        createdAt,
        updatedAt,
        createdAtMs: parseTimestampMs(createdAt),
      };
      if (canUseCache && cacheKey) {
        completedQuestionCache.set(cacheKey, derived);
      }
    }

    const isUnread =
      derived.status !== "streaming" &&
      derived.status !== "pending" &&
      replyMsg !== null &&
      Boolean(unreadReplyIds?.has(replyMsg.id));

    rawItems.push({
      createdAtMs: derived.createdAtMs,
      item: {
        id,
        userMessageId: userMsg?.id ?? replyMsg?.replyToMessageId ?? null,
        replyMessageId: replyMsg?.id ?? null,
        targetMessageId: replyMsg?.id ?? userMsg!.id,
        questionSnippet: derived.questionSnippet,
        questionText: derived.questionText,
        relatedProjects: derived.relatedProjects,
        relatedTasks: derived.relatedTasks,
        status: derived.status,
        isUnread,
        provider: derived.provider,
        latestToolLabel: derived.latestToolLabel,
        hasRunningTool: derived.hasRunningTool,
        replyPreview: derived.replyPreview,
        detailLine: derived.detailLine,
        createdAt: derived.createdAt,
        updatedAt: derived.updatedAt,
        sequenceNumber: seq,
      },
    });
  };

  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg.role !== "user") continue;

    let reply: ChatMessage | null = assistantByReplyTo.get(msg.id) ?? null;
    if (!reply) {
      for (let j = i + 1; j < messages.length; j += 1) {
        const candidate = messages[j];
        if (candidate.role === "user") break;
        if (
          candidate.role === "assistant" &&
          !candidate.replyToMessageId &&
          !pairedAssistantIds.has(candidate.id)
        ) {
          reply = candidate;
          break;
        }
      }
    }

    if (reply) {
      pairedAssistantIds.add(reply.id);
    }

    pushItem(msg, reply);
  }

  // Include orphan assistant replies that explicitly carry replyToMessageId or replyToSnippet
  for (const msg of messages) {
    if (msg.role !== "assistant") continue;
    if (pairedAssistantIds.has(msg.id)) continue;
    if (!msg.replyToMessageId && !msg.replyToSnippet) continue;
    pairedAssistantIds.add(msg.id);
    pushItem(null, msg);
  }

  rawItems.sort((a, b) => {
    const tierDiff = sortTier(a.item) - sortTier(b.item);
    if (tierDiff !== 0) return tierDiff;
    const timeDiff = b.createdAtMs - a.createdAtMs;
    if (timeDiff !== 0) return timeDiff;
    return b.item.sequenceNumber - a.item.sequenceNumber;
  });
  return rawItems.map((entry) => entry.item);
}

export const INITIAL_VISIBLE_QUESTIONS = 30;
export const QUESTIONS_PAGE_SIZE = 30;

export function paginateQuestions(
  filteredQuestions: readonly QuestionItem[],
  visibleLimit: number,
  hasQuery: boolean,
): { items: QuestionItem[]; remainingCount: number } {
  if (hasQuery) {
    return {
      items: filteredQuestions as QuestionItem[],
      remainingCount: 0,
    };
  }
  const safeLimit = Math.max(1, visibleLimit);
  if (filteredQuestions.length <= safeLimit) {
    return {
      items: filteredQuestions as QuestionItem[],
      remainingCount: 0,
    };
  }
  return {
    items: filteredQuestions.slice(0, safeLimit),
    remainingCount: filteredQuestions.length - safeLimit,
  };
}

export function summarizeQuestions(items: readonly QuestionItem[]): QuestionSummary {
  let activeCount = 0;
  let unreadCount = 0;
  for (const item of items) {
    if (item.status === "streaming") activeCount += 1;
    if (item.isUnread) unreadCount += 1;
  }
  return {
    totalCount: items.length,
    activeCount,
    unreadCount,
  };
}

/**
 * Matches a question item against a user search query using question text/snippet,
 * related project names, related tasks (T# code, @T#, project/T#, and title),
 * reply preview, detail line, tool label, and provider.
 * Whitespace-separated tokens are matched with AND semantics (case-insensitive).
 */
export function matchesQuestionQuery(
  item: QuestionItem,
  query: string,
  context?: QuestionSearchContext,
): boolean {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;

  const parts: string[] = [];
  if (item.questionSnippet) parts.push(item.questionSnippet);
  if (item.questionText) parts.push(item.questionText);
  if (item.replyPreview) parts.push(item.replyPreview);
  if (item.detailLine) parts.push(item.detailLine);
  if (item.latestToolLabel) parts.push(item.latestToolLabel);
  if (item.provider) parts.push(item.provider);

  const relatedProjects = item.relatedProjects ?? [];
  for (const proj of relatedProjects) {
    if (proj.projectName) {
      parts.push(proj.projectName, `@${proj.projectName}`);
    }
  }

  const relatedTasks = item.relatedTasks ?? [];
  for (const task of relatedTasks) {
    const code = task.taskCode || formatTaskCode(task.taskNumber);
    parts.push(code, `@${code}`);
    if (task.taskTitle) parts.push(task.taskTitle);
    if (task.projectName) {
      parts.push(task.projectName, `${task.projectName}/${code}`, `@${task.projectName}/${code}`);
    }
  }

  // Fallback mention resolution if the item was derived without projects/tasks context
  if (
    relatedProjects.length === 0 &&
    relatedTasks.length === 0 &&
    (context?.projects?.length || context?.tasks?.length)
  ) {
    const sourceText = item.questionText || item.questionSnippet;
    if (sourceText.includes("@")) {
      const parsed = parseAndResolveMentions(
        sourceText,
        context.projects ? [...context.projects] : [],
        context.tasks ? [...context.tasks] : [],
      );
      for (const proj of parsed.projects) {
        parts.push(proj.name, `@${proj.name}`);
      }
      for (const task of parsed.tasks) {
        const code = formatTaskCode(task.taskNumber);
        parts.push(code, `@${code}`, task.title);
        if (task.projectName) {
          parts.push(
            task.projectName,
            `${task.projectName}/${code}`,
            `@${task.projectName}/${code}`,
          );
        }
      }
    }
  }

  const haystack = parts.join("\n").toLowerCase();
  return tokens.every((token) => haystack.includes(token));
}

export function filterQuestions(
  items: readonly QuestionItem[],
  query: string,
  context?: QuestionSearchContext,
): QuestionItem[] {
  if (!query.trim()) return [...items];
  return items.filter((item) => matchesQuestionQuery(item, query, context));
}

export function reconcileUnreadReplies(params: {
  messages: readonly ChatMessage[];
  prevStreamingIds: ReadonlySet<string>;
  prevUnreadIds: ReadonlySet<string>;
  isMessageVisible: (messageId: string) => boolean;
}): UnreadUpdateResult {
  const { messages, prevStreamingIds, prevUnreadIds, isMessageVisible } = params;
  const nextStreamingIds = new Set<string>();
  const nextUnreadIds = new Set<string>();
  const newlyCompletedIds: string[] = [];

  for (const msg of messages) {
    if (msg.role !== "assistant") continue;

    if (msg.isStreaming) {
      nextStreamingIds.add(msg.id);
      continue;
    }

    if (isWorkerDispatchReply(msg)) continue;

    if (prevUnreadIds.has(msg.id)) {
      nextUnreadIds.add(msg.id);
    }

    if (prevStreamingIds.has(msg.id)) {
      newlyCompletedIds.push(msg.id);
      if (!isMessageVisible(msg.id)) {
        nextUnreadIds.add(msg.id);
      }
    }
  }

  return {
    nextStreamingIds,
    nextUnreadIds,
    newlyCompletedIds,
  };
}
