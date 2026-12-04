import type { AgentProvider, AgentTask, ChatAttachment, Project } from "./types.js";

export type InboxItemPriority = "high" | "medium" | "low";
export type InboxItemStatus = "open" | "done" | "dismissed" | "converted";

export interface InboxItem {
  id: string;
  /** Stable deduplication key used for idempotent upserts across repeated job runs. */
  sourceKey: string;
  /** Free-form source label (e.g. "Slack", "Teams", "Outlook", "GitHub", "Manual"). */
  source: string;
  title: string;
  summary: string;
  priority: InboxItemPriority;
  status: InboxItemStatus;
  sender?: string | null;
  channel?: string | null;
  dueAt?: string | null;
  sourceUrl?: string | null;
  suggestedPrompt?: string | null;
  suggestedProjectId?: string | null;
  suggestedProjectName?: string | null;
  tags?: string[];
  relatedTaskId?: string | null;
  scheduledJobId?: string | null;
  createdAt: string;
  updatedAt: string;
  lastSeenAt: string;
}

export interface UpsertInboxItemInput {
  sourceKey: string;
  source: string;
  title: string;
  summary?: string;
  priority?: InboxItemPriority;
  status?: InboxItemStatus;
  /** When true, reopens an already done/dismissed/converted item back to `open`. */
  reopen?: boolean;
  sender?: string | null;
  channel?: string | null;
  dueAt?: string | null;
  sourceUrl?: string | null;
  suggestedPrompt?: string | null;
  suggestedProjectId?: string | null;
  suggestedProjectName?: string | null;
  tags?: string[];
  relatedTaskId?: string | null;
  scheduledJobId?: string | null;
}

export interface UpdateInboxItemPatch {
  title?: string;
  summary?: string;
  source?: string;
  priority?: InboxItemPriority;
  status?: InboxItemStatus;
  sender?: string | null;
  channel?: string | null;
  dueAt?: string | null;
  sourceUrl?: string | null;
  suggestedPrompt?: string | null;
  suggestedProjectId?: string | null;
  suggestedProjectName?: string | null;
  tags?: string[];
  relatedTaskId?: string | null;
}

export interface UpsertInboxItemResult {
  ok: boolean;
  created: boolean;
  updated: boolean;
  item?: InboxItem;
  error?: string;
}

export interface ConvertInboxItemToTaskOptions {
  projectId?: string | null;
  prompt?: string;
  provider?: AgentProvider | null;
  model?: string | null;
  /** When false, creates a queued task card without launching a worker immediately (default: true). */
  startWorker?: boolean;
}

export interface ConvertInboxItemToTaskResult {
  ok: boolean;
  taskId?: string;
  taskNumber?: number;
  item?: InboxItem;
  error?: string;
}

export type ScheduledJobScheduleKind = "interval" | "cron";
export type ScheduledJobRunStatus = "idle" | "running" | "success" | "error";

export interface ScheduledJob {
  id: string;
  name: string;
  description?: string | null;
  enabled: boolean;
  scheduleKind: ScheduledJobScheduleKind;
  intervalMinutes: number;
  cronExpression: string;
  prompt: string;
  projectId?: string | null;
  provider?: AgentProvider | null;
  model?: string | null;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastStatus: ScheduledJobRunStatus;
  lastError: string | null;
  lastOutputSummary: string | null;
  lastItemsUpserted: number;
  runCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledJobUpsertInput {
  id?: string;
  name: string;
  description?: string | null;
  enabled?: boolean;
  scheduleKind?: ScheduledJobScheduleKind;
  intervalMinutes?: number;
  cronExpression?: string;
  prompt: string;
  projectId?: string | null;
  provider?: AgentProvider | null;
  model?: string | null;
}

export interface ScheduledJobMutationResult {
  ok: boolean;
  job?: ScheduledJob;
  error?: string;
}

export interface ScheduledJobRunResult {
  ok: boolean;
  started?: boolean;
  job?: ScheduledJob;
  error?: string;
}

export interface ScheduledJobTemplate {
  id: string;
  nameJa: string;
  nameEn: string;
  descriptionJa: string;
  descriptionEn: string;
  scheduleKind: ScheduledJobScheduleKind;
  intervalMinutes: number;
  cronExpression: string;
  promptJa: string;
  promptEn: string;
}

export const MAX_INBOX_ITEMS = 500;
export const MAX_SCHEDULED_JOBS = 100;
export const DEFAULT_JOB_INTERVAL_MINUTES = 30;
export const MIN_JOB_INTERVAL_MINUTES = 1;
export const MAX_JOB_INTERVAL_MINUTES = 10_080; // 7 days
export const DEFAULT_JOB_CRON_EXPRESSION = "*/30 9-19 * * 1-5";

export const INBOX_PRIORITY_RANK: Record<InboxItemPriority, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

export const INBOX_STATUS_RANK: Record<InboxItemStatus, number> = {
  open: 0,
  converted: 1,
  done: 2,
  dismissed: 3,
};

const ALLOWED_EXTERNAL_URL_PROTOCOLS = new Set([
  "http:",
  "https:",
  "mailto:",
  "slack:",
  "msteams:",
]);

/**
 * Validates that a URL uses an explicitly permitted external/deep-link protocol.
 * Blocks `javascript:`, `data:`, `file:`, `vbscript:`, etc.
 */
export function isSafeInboxExternalUrl(raw: string | null | undefined): boolean {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return ALLOWED_EXTERNAL_URL_PROTOCOLS.has(parsed.protocol.toLowerCase());
  } catch {
    return false;
  }
}

export function isValidInboxPriority(value: unknown): value is InboxItemPriority {
  return value === "high" || value === "medium" || value === "low";
}

export function isValidInboxStatus(value: unknown): value is InboxItemStatus {
  return (
    value === "open" ||
    value === "done" ||
    value === "dismissed" ||
    value === "converted"
  );
}

export function isValidScheduleKind(value: unknown): value is ScheduledJobScheduleKind {
  return value === "interval" || value === "cron";
}

export function isValidScheduledJobRunStatus(value: unknown): value is ScheduledJobRunStatus {
  return value === "idle" || value === "running" || value === "success" || value === "error";
}

function parseIsoMs(iso: string | null | undefined): number {
  if (!iso || typeof iso !== "string") return 0;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

export function normalizeDueAt(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const ms = Date.parse(trimmed);
  if (!Number.isNaN(ms)) {
    return new Date(ms).toISOString();
  }
  return trimmed.slice(0, 64);
}

export function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed.slice(0, 40));
    if (out.length >= 12) break;
  }
  return out;
}

export function clampJobIntervalMinutes(raw: unknown): number {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_JOB_INTERVAL_MINUTES;
  const rounded = Math.round(num);
  return Math.max(MIN_JOB_INTERVAL_MINUTES, Math.min(MAX_JOB_INTERVAL_MINUTES, rounded));
}

export function normalizeSourceKey(raw: string): string {
  return raw.trim();
}

export function normalizeInboxItem(raw: unknown): InboxItem | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : "";
  const sourceKey =
    typeof rec.sourceKey === "string" && rec.sourceKey.trim()
      ? normalizeSourceKey(rec.sourceKey)
      : id;
  const title = typeof rec.title === "string" ? rec.title.trim() : "";
  if (!id || !sourceKey || !title) return null;

  const source =
    typeof rec.source === "string" && rec.source.trim() ? rec.source.trim().slice(0, 60) : "Other";
  const nowIso = new Date().toISOString();
  const createdAt =
    typeof rec.createdAt === "string" && parseIsoMs(rec.createdAt) > 0 ? rec.createdAt : nowIso;
  const updatedAt =
    typeof rec.updatedAt === "string" && parseIsoMs(rec.updatedAt) > 0
      ? rec.updatedAt
      : createdAt;
  const lastSeenAt =
    typeof rec.lastSeenAt === "string" && parseIsoMs(rec.lastSeenAt) > 0
      ? rec.lastSeenAt
      : updatedAt;

  const rawUrl = typeof rec.sourceUrl === "string" ? rec.sourceUrl.trim() : "";
  const sourceUrl = rawUrl && isSafeInboxExternalUrl(rawUrl) ? rawUrl : null;

  return {
    id,
    sourceKey: sourceKey.slice(0, 300),
    source,
    title: title.slice(0, 240),
    summary: typeof rec.summary === "string" ? rec.summary.trim().slice(0, 4000) : "",
    priority: isValidInboxPriority(rec.priority) ? rec.priority : "medium",
    status: isValidInboxStatus(rec.status) ? rec.status : "open",
    sender: typeof rec.sender === "string" && rec.sender.trim() ? rec.sender.trim().slice(0, 120) : null,
    channel:
      typeof rec.channel === "string" && rec.channel.trim() ? rec.channel.trim().slice(0, 120) : null,
    dueAt: normalizeDueAt(rec.dueAt),
    sourceUrl,
    suggestedPrompt:
      typeof rec.suggestedPrompt === "string" && rec.suggestedPrompt.trim()
        ? rec.suggestedPrompt.trim().slice(0, 6000)
        : null,
    suggestedProjectId:
      typeof rec.suggestedProjectId === "string" && rec.suggestedProjectId.trim()
        ? rec.suggestedProjectId.trim()
        : null,
    suggestedProjectName:
      typeof rec.suggestedProjectName === "string" && rec.suggestedProjectName.trim()
        ? rec.suggestedProjectName.trim().slice(0, 120)
        : null,
    tags: normalizeTags(rec.tags),
    relatedTaskId:
      typeof rec.relatedTaskId === "string" && rec.relatedTaskId.trim()
        ? rec.relatedTaskId.trim()
        : null,
    scheduledJobId:
      typeof rec.scheduledJobId === "string" && rec.scheduledJobId.trim()
        ? rec.scheduledJobId.trim()
        : null,
    createdAt,
    updatedAt,
    lastSeenAt,
  };
}

export function sortInboxItems(items: readonly InboxItem[]): InboxItem[] {
  return [...items].sort((a, b) => {
    const statusDiff = INBOX_STATUS_RANK[a.status] - INBOX_STATUS_RANK[b.status];
    if (statusDiff !== 0) return statusDiff;

    const prioDiff = INBOX_PRIORITY_RANK[a.priority] - INBOX_PRIORITY_RANK[b.priority];
    if (prioDiff !== 0) return prioDiff;

    const aDue = parseIsoMs(a.dueAt);
    const bDue = parseIsoMs(b.dueAt);
    if (aDue > 0 && bDue > 0 && aDue !== bDue) {
      return aDue - bDue;
    }
    if (aDue > 0 && bDue === 0) return -1;
    if (aDue === 0 && bDue > 0) return 1;

    const updatedDiff = parseIsoMs(b.updatedAt) - parseIsoMs(a.updatedAt);
    if (updatedDiff !== 0) return updatedDiff;

    return parseIsoMs(b.lastSeenAt) - parseIsoMs(a.lastSeenAt);
  });
}

export function capInboxItems(
  items: readonly InboxItem[],
  maxItems = MAX_INBOX_ITEMS,
): InboxItem[] {
  const sorted = sortInboxItems(items);
  if (sorted.length <= maxItems) return sorted;
  return sorted.slice(0, maxItems);
}

export function normalizePersistedInboxItems(raw: unknown): InboxItem[] {
  if (!Array.isArray(raw)) return [];
  const bySourceKey = new Map<string, InboxItem>();
  for (const entry of raw) {
    const norm = normalizeInboxItem(entry);
    if (!norm) continue;
    const existing = bySourceKey.get(norm.sourceKey);
    if (!existing) {
      bySourceKey.set(norm.sourceKey, norm);
    } else {
      const existingMs = parseIsoMs(existing.updatedAt);
      const nextMs = parseIsoMs(norm.updatedAt);
      if (nextMs >= existingMs) {
        bySourceKey.set(norm.sourceKey, { ...existing, ...norm, id: existing.id });
      }
    }
  }
  return capInboxItems([...bySourceKey.values()]);
}

export function mergeInboxItems(
  diskItems: readonly InboxItem[],
  incomingItems: readonly InboxItem[],
  preferDiskOnTie: boolean,
): InboxItem[] {
  const bySourceKey = new Map<string, InboxItem>();
  for (const item of diskItems) {
    if (!item?.sourceKey) continue;
    bySourceKey.set(item.sourceKey, item);
  }
  for (const item of incomingItems) {
    if (!item?.sourceKey) continue;
    const existing = bySourceKey.get(item.sourceKey);
    if (!existing) {
      bySourceKey.set(item.sourceKey, item);
      continue;
    }
    const existingMs = parseIsoMs(existing.updatedAt) || parseIsoMs(existing.lastSeenAt);
    const incomingMs = parseIsoMs(item.updatedAt) || parseIsoMs(item.lastSeenAt);
    if (incomingMs > existingMs) {
      bySourceKey.set(item.sourceKey, { ...existing, ...item, id: existing.id });
    } else if (incomingMs === existingMs && !preferDiskOnTie) {
      bySourceKey.set(item.sourceKey, { ...existing, ...item, id: existing.id });
    }
  }
  return capInboxItems([...bySourceKey.values()]);
}

/**
 * Pure, deterministic idempotent upsert by `sourceKey`.
 * Preserves `done` / `dismissed` / `converted` status during routine re-polling unless
 * `input.reopen === true` or `input.status` is explicitly supplied.
 */
export function applyUpsertInboxItem(
  items: readonly InboxItem[],
  input: UpsertInboxItemInput,
  options?: { nowIso?: string; generateId?: () => string },
): { items: InboxItem[]; item: InboxItem; created: boolean; updated: boolean } {
  const sourceKey = normalizeSourceKey(input.sourceKey);
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const generateId = options?.generateId ?? (() => `inbox-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

  const safeUrl =
    input.sourceUrl !== undefined
      ? input.sourceUrl && isSafeInboxExternalUrl(input.sourceUrl)
        ? input.sourceUrl.trim()
        : null
      : undefined;

  const existingIdx = items.findIndex((it) => it.sourceKey === sourceKey);
  if (existingIdx >= 0) {
    const existing = items[existingIdx]!;
    let nextStatus = existing.status;
    if (input.reopen === true) {
      nextStatus = "open";
    } else if (input.status && isValidInboxStatus(input.status)) {
      nextStatus = input.status;
    }

    const updatedItem: InboxItem = {
      ...existing,
      source: input.source.trim().slice(0, 60) || existing.source,
      title: input.title.trim().slice(0, 240) || existing.title,
      summary:
        input.summary !== undefined ? input.summary.trim().slice(0, 4000) : existing.summary,
      priority:
        input.priority && isValidInboxPriority(input.priority)
          ? input.priority
          : existing.priority,
      status: nextStatus,
      sender:
        input.sender !== undefined
          ? input.sender?.trim().slice(0, 120) || null
          : existing.sender ?? null,
      channel:
        input.channel !== undefined
          ? input.channel?.trim().slice(0, 120) || null
          : existing.channel ?? null,
      dueAt: input.dueAt !== undefined ? normalizeDueAt(input.dueAt) : existing.dueAt ?? null,
      sourceUrl: safeUrl !== undefined ? safeUrl : existing.sourceUrl ?? null,
      suggestedPrompt:
        input.suggestedPrompt !== undefined
          ? input.suggestedPrompt?.trim().slice(0, 6000) || null
          : existing.suggestedPrompt ?? null,
      suggestedProjectId:
        input.suggestedProjectId !== undefined
          ? input.suggestedProjectId?.trim() || null
          : existing.suggestedProjectId ?? null,
      suggestedProjectName:
        input.suggestedProjectName !== undefined
          ? input.suggestedProjectName?.trim().slice(0, 120) || null
          : existing.suggestedProjectName ?? null,
      tags: input.tags !== undefined ? normalizeTags(input.tags) : existing.tags ?? [],
      relatedTaskId:
        input.relatedTaskId !== undefined
          ? input.relatedTaskId?.trim() || null
          : existing.relatedTaskId ?? null,
      scheduledJobId:
        input.scheduledJobId !== undefined
          ? input.scheduledJobId?.trim() || null
          : existing.scheduledJobId ?? null,
      updatedAt: nowIso,
      lastSeenAt: nowIso,
    };

    const next = [...items];
    next[existingIdx] = updatedItem;
    return {
      items: capInboxItems(next),
      item: updatedItem,
      created: false,
      updated: true,
    };
  }

  const createdItem: InboxItem = {
    id: generateId(),
    sourceKey: sourceKey.slice(0, 300),
    source: input.source.trim().slice(0, 60) || "Other",
    title: input.title.trim().slice(0, 240),
    summary: input.summary ? input.summary.trim().slice(0, 4000) : "",
    priority: input.priority && isValidInboxPriority(input.priority) ? input.priority : "medium",
    status: input.status && isValidInboxStatus(input.status) ? input.status : "open",
    sender: input.sender?.trim().slice(0, 120) || null,
    channel: input.channel?.trim().slice(0, 120) || null,
    dueAt: normalizeDueAt(input.dueAt),
    sourceUrl: safeUrl ?? null,
    suggestedPrompt: input.suggestedPrompt?.trim().slice(0, 6000) || null,
    suggestedProjectId: input.suggestedProjectId?.trim() || null,
    suggestedProjectName: input.suggestedProjectName?.trim().slice(0, 120) || null,
    tags: normalizeTags(input.tags),
    relatedTaskId: input.relatedTaskId?.trim() || null,
    scheduledJobId: input.scheduledJobId?.trim() || null,
    createdAt: nowIso,
    updatedAt: nowIso,
    lastSeenAt: nowIso,
  };

  return {
    items: capInboxItems([createdItem, ...items]),
    item: createdItem,
    created: true,
    updated: false,
  };
}

export interface InboxFilterCriteria {
  status?: InboxItemStatus | "all";
  priority?: InboxItemPriority | "all";
  source?: string | "all";
  query?: string;
}

export function filterInboxItems(
  items: readonly InboxItem[],
  criteria: InboxFilterCriteria,
): InboxItem[] {
  const status = criteria.status ?? "all";
  const priority = criteria.priority ?? "all";
  const source = criteria.source?.trim() ?? "all";
  const q = criteria.query?.trim().toLowerCase() ?? "";

  const filtered = items.filter((item) => {
    if (status !== "all" && item.status !== status) return false;
    if (priority !== "all" && item.priority !== priority) return false;
    if (source !== "all" && source !== "" && item.source.toLowerCase() !== source.toLowerCase()) {
      return false;
    }
    if (q) {
      const hay = [
        item.title,
        item.summary,
        item.source,
        item.sender ?? "",
        item.channel ?? "",
        item.sourceKey,
        ...(item.tags ?? []),
      ]
        .join("\n")
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  return sortInboxItems(filtered);
}

export function listUniqueInboxSources(items: readonly InboxItem[]): string[] {
  const seen = new Map<string, string>();
  for (const item of items) {
    const trimmed = item.source.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.set(key, trimmed);
    }
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

export interface InboxSummaryCounts {
  total: number;
  open: number;
  highOpen: number;
  converted: number;
  done: number;
  dismissed: number;
}

export function summarizeInboxItems(items: readonly InboxItem[]): InboxSummaryCounts {
  let open = 0;
  let highOpen = 0;
  let converted = 0;
  let done = 0;
  let dismissed = 0;
  for (const item of items) {
    switch (item.status) {
      case "open":
        open += 1;
        if (item.priority === "high") highOpen += 1;
        break;
      case "converted":
        converted += 1;
        break;
      case "done":
        done += 1;
        break;
      case "dismissed":
        dismissed += 1;
        break;
    }
  }
  return { total: items.length, open, highOpen, converted, done, dismissed };
}

/**
 * Builds a structured worker prompt when converting an Inbox item into an Agent Task.
 */
export function buildInboxTaskWorkerPrompt(
  item: InboxItem,
  overridePrompt?: string | null,
): string {
  const custom = overridePrompt?.trim();
  const lines: string[] = [
    `# Inbox Task: ${item.title}`,
    `- Source: ${item.source}${item.channel ? ` (${item.channel})` : ""}`,
  ];
  if (item.sender) lines.push(`- From: ${item.sender}`);
  lines.push(`- Priority: ${item.priority}`);
  if (item.dueAt) lines.push(`- Due: ${item.dueAt}`);
  if (item.sourceUrl) lines.push(`- Original URL: ${item.sourceUrl}`);
  if (item.tags && item.tags.length > 0) lines.push(`- Tags: ${item.tags.join(", ")}`);
  if (item.summary) {
    lines.push("", "## Context / Summary", item.summary);
  }
  lines.push("", "## Instructions");
  if (custom) {
    lines.push(custom);
  } else if (item.suggestedPrompt) {
    lines.push(item.suggestedPrompt);
  } else {
    lines.push(
      "Investigate and handle this inbox item thoroughly. Summarize findings, concrete actions taken or drafted, and any follow-up needed from the user.",
    );
  }
  return lines.join("\n");
}

export interface BuildInboxChatQuoteOptions {
  selectedProject?: Pick<Project, "id" | "name" | "path" | "gitBranch"> | null;
  linkedTask?: Pick<AgentTask, "id" | "taskNumber" | "title" | "status" | "projectName"> | null;
  attachmentId?: string;
}

/**
 * Builds a structured reference context block for quoting an Inbox item in Unified Chat.
 * Unlike `buildInboxTaskWorkerPrompt`, this frames the item strictly as reference context
 * so the user can ask questions, discuss, or decide next steps before converting to a task.
 */
export function buildInboxItemQuoteMetadata(
  item: InboxItem,
  options?: BuildInboxChatQuoteOptions,
): string {
  const lines: string[] = [
    "[Quoted Inbox Item]",
    `- Inbox Item ID: ${item.id}`,
    `- Title: ${item.title}`,
    `- Source: ${item.source}${item.channel ? ` (${item.channel})` : ""}`,
  ];
  if (item.sender) lines.push(`- From: ${item.sender}`);
  lines.push(`- Priority: ${item.priority}`);
  lines.push(`- Status: ${item.status}`);
  if (item.dueAt) lines.push(`- Due: ${item.dueAt}`);
  if (item.sourceUrl) lines.push(`- Original URL: ${item.sourceUrl}`);
  if (item.tags && item.tags.length > 0) lines.push(`- Tags: ${item.tags.join(", ")}`);

  const selectedProject = options?.selectedProject ?? null;
  if (selectedProject) {
    lines.push(
      `- Selected Project: ${selectedProject.name} (path="${selectedProject.path}"${
        selectedProject.gitBranch ? `, branch="${selectedProject.gitBranch}"` : ""
      })`,
    );
  } else if (item.suggestedProjectName) {
    lines.push(`- Suggested Project: ${item.suggestedProjectName}`);
  }

  const linkedTask = options?.linkedTask ?? null;
  if (linkedTask) {
    lines.push(
      `- Linked Task: T${linkedTask.taskNumber} (id=${linkedTask.id}, status=${linkedTask.status}, title="${linkedTask.title}")`,
    );
  }

  if (item.summary) {
    lines.push("", "Summary:", item.summary);
  }
  if (item.suggestedPrompt) {
    lines.push("", "Suggested Action / Prompt (reference only):", item.suggestedPrompt);
  }
  return lines.join("\n");
}

/**
 * Creates a `ChatAttachment` representing a quoted Inbox item for Unified Chat.
 */
export function buildInboxItemChatAttachment(
  item: InboxItem,
  options?: BuildInboxChatQuoteOptions,
): ChatAttachment {
  const source = item.source.trim();
  const title = item.title.trim();
  const label = source ? `[${source}] ${title}` : title;
  const safeUrl =
    item.sourceUrl && isSafeInboxExternalUrl(item.sourceUrl) ? item.sourceUrl.trim() : undefined;
  const id = options?.attachmentId?.trim() || `inbox-quote:${item.id}`;
  return {
    id,
    kind: "inboxItem",
    label,
    ...(safeUrl ? { url: safeUrl } : {}),
    metadataText: buildInboxItemQuoteMetadata(item, options),
    inboxItemId: item.id,
    ...(source ? { inboxSource: source } : {}),
    inboxPriority: item.priority,
  };
}

/**
 * Inserts or updates a quoted Inbox item attachment in place, preventing duplicates
 * when the user clicks "Quote in chat" multiple times for the same Inbox item.
 */
export function upsertInboxItemAttachment(
  attachments: readonly ChatAttachment[],
  nextAttachment: ChatAttachment,
): ChatAttachment[] {
  const existingIdx = attachments.findIndex(
    (att) =>
      att.kind === "inboxItem" &&
      ((nextAttachment.inboxItemId && att.inboxItemId === nextAttachment.inboxItemId) ||
        att.id === nextAttachment.id),
  );
  if (existingIdx === -1) {
    return [...attachments, nextAttachment];
  }
  const next = [...attachments];
  next[existingIdx] = nextAttachment;
  return next;
}

// MARK: - Cron Expression Evaluator (5-field standard cron: min hour dom month dow)

interface ParsedCronSchedule {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domWildcard: boolean;
  dowWildcard: boolean;
}

function parseCronField(
  raw: string,
  min: number,
  max: number,
  normalizeSevenToZero = false,
): { values: Set<number>; isWildcard: boolean } | { error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { error: "Empty cron field" };
  const values = new Set<number>();
  const isWildcard = trimmed === "*";

  const segments = trimmed.split(",");
  for (const segment of segments) {
    const part = segment.trim();
    if (!part) return { error: `Invalid empty segment in "${raw}"` };

    const slashParts = part.split("/");
    if (slashParts.length > 2) {
      return { error: `Too many "/" in "${part}"` };
    }

    const base = slashParts[0]!;
    let step = 1;
    if (slashParts.length === 2) {
      const rawStep = slashParts[1]!;
      if (!/^\d+$/.test(rawStep)) {
        return { error: `Invalid step "${rawStep}" in "${part}"` };
      }
      step = Number(rawStep);
      if (step < 1) {
        return { error: `Step must be >= 1 in "${part}"` };
      }
    }

    let rangeStart = min;
    let rangeEnd = max;

    if (base === "*") {
      rangeStart = min;
      rangeEnd = max;
    } else if (base.includes("-")) {
      const bounds = base.split("-");
      if (bounds.length !== 2 || !/^\d+$/.test(bounds[0]!) || !/^\d+$/.test(bounds[1]!)) {
        return { error: `Invalid range "${base}"` };
      }
      rangeStart = Number(bounds[0]!);
      rangeEnd = Number(bounds[1]!);
      if (rangeStart > rangeEnd) {
        return { error: `Range start exceeds end in "${base}"` };
      }
    } else {
      if (!/^\d+$/.test(base)) {
        return { error: `Invalid value "${base}"` };
      }
      rangeStart = Number(base);
      rangeEnd = slashParts.length === 2 ? max : rangeStart;
    }

    const effectiveMax = normalizeSevenToZero ? Math.max(max, 7) : max;
    if (rangeStart < min || rangeEnd > effectiveMax) {
      return { error: `Value out of bounds (${min}-${max}) in "${part}"` };
    }

    for (let v = rangeStart; v <= rangeEnd; v += step) {
      values.add(normalizeSevenToZero && v === 7 ? 0 : v);
    }
  }

  if (values.size === 0) {
    return { error: `No valid values matched in "${raw}"` };
  }
  return { values, isWildcard };
}

function parseCronExpression(
  expression: string,
): { ok: true; parsed: ParsedCronSchedule } | { ok: false; error: string } {
  const trimmed = expression.trim();
  if (!trimmed) {
    return { ok: false, error: "Cron expression is required" };
  }
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) {
    return {
      ok: false,
      error: "Cron expression must have 5 fields (minute hour day-of-month month day-of-week)",
    };
  }

  const minRes = parseCronField(fields[0]!, 0, 59);
  if ("error" in minRes) return { ok: false, error: `Minute: ${minRes.error}` };

  const hourRes = parseCronField(fields[1]!, 0, 23);
  if ("error" in hourRes) return { ok: false, error: `Hour: ${hourRes.error}` };

  const domRes = parseCronField(fields[2]!, 1, 31);
  if ("error" in domRes) return { ok: false, error: `Day-of-month: ${domRes.error}` };

  const monthRes = parseCronField(fields[3]!, 1, 12);
  if ("error" in monthRes) return { ok: false, error: `Month: ${monthRes.error}` };

  const dowRes = parseCronField(fields[4]!, 0, 6, true);
  if ("error" in dowRes) return { ok: false, error: `Day-of-week: ${dowRes.error}` };

  return {
    ok: true,
    parsed: {
      minutes: minRes.values,
      hours: hourRes.values,
      daysOfMonth: domRes.values,
      months: monthRes.values,
      daysOfWeek: dowRes.values,
      domWildcard: domRes.isWildcard,
      dowWildcard: dowRes.isWildcard,
    },
  };
}

export function validateCronExpression(expression: string): { ok: boolean; error?: string } {
  const res = parseCronExpression(expression);
  return res.ok ? { ok: true } : { ok: false, error: res.error };
}

/**
 * Computes the next local-time execution Date strictly after `fromDate` for a 5-field cron expression.
 * Uses fast day/hour skipping so even sparse expressions (e.g. Feb 29 or yearly dates) resolve in < 1ms.
 */
export function computeNextCronRun(expression: string, fromDate: Date = new Date()): Date | null {
  const res = parseCronExpression(expression);
  if (!res.ok) return null;
  const { minutes, hours, daysOfMonth, months, daysOfWeek, domWildcard, dowWildcard } = res.parsed;

  const cursor = new Date(fromDate.getTime());
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);

  const maxLimitMs = fromDate.getTime() + 366 * 24 * 60 * 60 * 1000 * 4; // up to 4 years (leap year safe)
  let guard = 0;

  while (cursor.getTime() <= maxLimitMs && guard < 100_000) {
    guard += 1;
    const month = cursor.getMonth() + 1;
    if (!months.has(month)) {
      cursor.setMonth(cursor.getMonth() + 1, 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }

    const dom = cursor.getDate();
    const dow = cursor.getDay();
    const domMatch = daysOfMonth.has(dom);
    const dowMatch = daysOfWeek.has(dow);
    const dayMatches =
      domWildcard && dowWildcard
        ? true
        : domWildcard
          ? dowMatch
          : dowWildcard
            ? domMatch
            : domMatch || dowMatch; // standard Vixie cron OR semantics when both specified

    if (!dayMatches) {
      cursor.setDate(cursor.getDate() + 1);
      cursor.setHours(0, 0, 0, 0);
      continue;
    }

    const hour = cursor.getHours();
    if (!hours.has(hour)) {
      cursor.setHours(hour + 1, 0, 0, 0);
      continue;
    }

    const minute = cursor.getMinutes();
    if (!minutes.has(minute)) {
      cursor.setMinutes(minute + 1, 0, 0);
      continue;
    }

    return cursor;
  }

  return null;
}

export function computeNextJobRunAt(
  job: Pick<
    ScheduledJob,
    "enabled" | "scheduleKind" | "intervalMinutes" | "cronExpression" | "lastRunAt"
  >,
  nowDate: Date = new Date(),
): string | null {
  if (!job.enabled) return null;
  if (job.scheduleKind === "cron") {
    const next = computeNextCronRun(job.cronExpression, nowDate);
    return next ? next.toISOString() : null;
  }
  const intervalMs = clampJobIntervalMinutes(job.intervalMinutes) * 60_000;
  const baseMs = nowDate.getTime();
  return new Date(baseMs + intervalMs).toISOString();
}

export function normalizeScheduledJob(raw: unknown): ScheduledJob | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : "";
  const name = typeof rec.name === "string" ? rec.name.trim() : "";
  const prompt = typeof rec.prompt === "string" ? rec.prompt.trim() : "";
  if (!id || !name || !prompt) return null;

  const nowIso = new Date().toISOString();
  const createdAt =
    typeof rec.createdAt === "string" && parseIsoMs(rec.createdAt) > 0 ? rec.createdAt : nowIso;
  const updatedAt =
    typeof rec.updatedAt === "string" && parseIsoMs(rec.updatedAt) > 0
      ? rec.updatedAt
      : createdAt;
  const scheduleKind: ScheduledJobScheduleKind = isValidScheduleKind(rec.scheduleKind)
    ? rec.scheduleKind
    : "interval";
  const intervalMinutes = clampJobIntervalMinutes(rec.intervalMinutes);
  const rawCron =
    typeof rec.cronExpression === "string" && rec.cronExpression.trim()
      ? rec.cronExpression.trim()
      : DEFAULT_JOB_CRON_EXPRESSION;
  const cronExpression = validateCronExpression(rawCron).ok
    ? rawCron
    : DEFAULT_JOB_CRON_EXPRESSION;
  const enabled = typeof rec.enabled === "boolean" ? rec.enabled : true;

  const rawProvider = rec.provider;
  const provider: AgentProvider | null =
    rawProvider === "codex" || rawProvider === "agy" || rawProvider === "claude"
      ? rawProvider
      : null;

  const lastRunAt =
    typeof rec.lastRunAt === "string" && parseIsoMs(rec.lastRunAt) > 0 ? rec.lastRunAt : null;
  const rawNextRunAt =
    typeof rec.nextRunAt === "string" && parseIsoMs(rec.nextRunAt) > 0 ? rec.nextRunAt : null;
  const nextRunAt = enabled
    ? rawNextRunAt ??
      computeNextJobRunAt(
        { enabled, scheduleKind, intervalMinutes, cronExpression, lastRunAt },
        new Date(),
      )
    : null;

  // Never restore stale "running" status across app restarts; normalize to idle if persisted
  const rawStatus = isValidScheduledJobRunStatus(rec.lastStatus) ? rec.lastStatus : "idle";

  return {
    id,
    name: name.slice(0, 120),
    description:
      typeof rec.description === "string" && rec.description.trim()
        ? rec.description.trim().slice(0, 300)
        : null,
    enabled,
    scheduleKind,
    intervalMinutes,
    cronExpression,
    prompt: prompt.slice(0, 12_000),
    projectId:
      typeof rec.projectId === "string" && rec.projectId.trim() ? rec.projectId.trim() : null,
    provider,
    model: typeof rec.model === "string" && rec.model.trim() ? rec.model.trim().slice(0, 120) : null,
    lastRunAt,
    nextRunAt,
    lastStatus: rawStatus,
    lastError:
      typeof rec.lastError === "string" && rec.lastError.trim()
        ? rec.lastError.trim().slice(0, 2000)
        : null,
    lastOutputSummary:
      typeof rec.lastOutputSummary === "string" && rec.lastOutputSummary.trim()
        ? rec.lastOutputSummary.trim().slice(0, 2000)
        : null,
    lastItemsUpserted:
      typeof rec.lastItemsUpserted === "number" && Number.isFinite(rec.lastItemsUpserted)
        ? Math.max(0, Math.floor(rec.lastItemsUpserted))
        : 0,
    runCount:
      typeof rec.runCount === "number" && Number.isFinite(rec.runCount)
        ? Math.max(0, Math.floor(rec.runCount))
        : 0,
    createdAt,
    updatedAt,
  };
}

export function normalizePersistedScheduledJobs(
  raw: unknown,
  options?: { resetRunningToIdle?: boolean },
): ScheduledJob[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, ScheduledJob>();
  for (const entry of raw) {
    const norm = normalizeScheduledJob(entry);
    if (!norm) continue;
    const adjusted =
      options?.resetRunningToIdle && norm.lastStatus === "running"
        ? { ...norm, lastStatus: "idle" as const }
        : norm;
    byId.set(adjusted.id, adjusted);
    if (byId.size >= MAX_SCHEDULED_JOBS) break;
  }
  return [...byId.values()].sort((a, b) => parseIsoMs(b.createdAt) - parseIsoMs(a.createdAt));
}

export function mergeScheduledJobs(
  diskJobs: readonly ScheduledJob[],
  incomingJobs: readonly ScheduledJob[],
  preferDiskOnTie: boolean,
): ScheduledJob[] {
  const byId = new Map<string, ScheduledJob>();
  for (const job of diskJobs) {
    if (!job?.id) continue;
    byId.set(job.id, job);
  }
  for (const job of incomingJobs) {
    if (!job?.id) continue;
    const existing = byId.get(job.id);
    if (!existing) {
      byId.set(job.id, job);
      continue;
    }
    const diskMs = parseIsoMs(existing.updatedAt);
    const incomingMs = parseIsoMs(job.updatedAt);
    if (incomingMs > diskMs) {
      byId.set(job.id, job);
    } else if (incomingMs === diskMs && !preferDiskOnTie) {
      byId.set(job.id, job);
    }
  }
  return [...byId.values()]
    .sort((a, b) => parseIsoMs(b.createdAt) - parseIsoMs(a.createdAt))
    .slice(0, MAX_SCHEDULED_JOBS);
}

/**
 * Generic, service-agnostic starter templates that users can customize to invoke
 * their own local CLIs, skills, or MCP tools and push actionable items into Conductor Inbox.
 */
export const SCHEDULED_JOB_TEMPLATES: readonly ScheduledJobTemplate[] = [
  {
    id: "external-messages-triage",
    nameJa: "外部メッセージ巡回（汎用テンプレート）",
    nameEn: "External Messages Triage (Generic)",
    descriptionJa:
      "手元のスキル・CLI・MCP を使って外部メッセージ（チャット／メール等）を巡回し、対応が必要な項目を優先度付きで Inbox に登録します。",
    descriptionEn:
      "Polls external messages using your local skills, CLIs, or MCP servers and upserts prioritized action items into Conductor Inbox.",
    scheduleKind: "cron",
    intervalMinutes: 30,
    cronExpression: "*/30 9-19 * * 1-5",
    promptJa: [
      "利用可能なローカル CLI・スキル・MCP ツールを使って、直近の未読メッセージや自分宛てのメンション・依頼事項を確認してください。",
      "（例: 利用しているチャット・メール用スキルや CLI があればそれを使用）",
      "",
      "対応・返信・確認が必要な項目を見つけたら、Conductor の `upsert_inbox_item` ツールで 1 件ずつ登録してください:",
      "- `source_key`: メッセージIDやスレッドURLなど重複しない安定キー",
      "- `source`: 情報源ラベル（例: Chat / Mail / Issue 等）",
      "- `priority`: 緊急度・期限・依頼内容に応じて `high` / `medium` / `low` を判定",
      "- `title`: 何をすべきか一目で分かる短いタイトル",
      "- `summary`: 背景・依頼内容・確認すべきポイントの要約",
      "- `sender` / `channel` / `due_at` / `source_url`: 取得できた場合のみ設定",
      "- `suggested_prompt`: ワンクリックでタスク化した際にワーカーへ渡す具体的な作業指示",
      "",
      "対応不要な通知・雑談・既対応のものは登録しないでください。最後に収集件数と高優先度項目の要約を簡潔に報告してください。",
    ].join("\n"),
    promptEn: [
      "Use your available local skills, CLIs, or MCP tools to inspect recent unread messages, mentions, and incoming requests.",
      "",
      "For each item that requires action, reply, or review, call Conductor's `upsert_inbox_item` MCP tool:",
      "- `source_key`: Stable unique key (e.g. message ID or permalink) for idempotent deduplication",
      "- `source`: Short source label (e.g. Chat, Email, Tracker)",
      "- `priority`: `high`, `medium`, or `low` based on urgency, deadline, and impact",
      "- `title`: Concise actionable title",
      "- `summary`: Key context and what action is needed",
      "- `sender`, `channel`, `due_at`, `source_url`: Populate when available",
      "- `suggested_prompt`: Actionable prompt for a worker if converted to an Agent Task",
      "",
      "Skip noise, FYI-only notices, and already resolved threads. End with a brief summary of upserted items.",
    ].join("\n"),
  },
  {
    id: "repo-pr-ci-watch",
    nameJa: "PR レビュー・CI 失敗チェック",
    nameEn: "PR Review & CI Watch",
    descriptionJa:
      "対象プロジェクトのオープン PR、レビュー依頼、CI 失敗を確認して対応が必要な項目を Inbox に集約します。",
    descriptionEn:
      "Checks open pull requests, review requests, and failing CI runs in the selected project and upserts actionable items to Inbox.",
    scheduleKind: "interval",
    intervalMinutes: 60,
    cronExpression: "0 * * * *",
    promptJa: [
      "対象プロジェクトの Git / GitHub 状態（利用可能な `gh` CLI 等）を確認し、以下の対応待ち項目を抽出してください:",
      "1. 自分にレビュー依頼が来ているオープン PR",
      "2. 自分の PR で CI が失敗している、またはレビューコメントへの対応が必要なもの",
      "3. 緊急度の高い未対応 Issue",
      "",
      "該当項目は `upsert_inbox_item` で登録してください（`source_key` は `repo#number` 形式、`source` は `GitHub`、`source_url` に PR/Issue URL、`suggested_prompt` に具体的な調査・修正指示を設定）。",
    ].join("\n"),
    promptEn: [
      "Inspect the target project's Git/repository status (e.g. via local `gh` CLI if available) and surface actionable items:",
      "1. Open pull requests awaiting your review",
      "2. Your pull requests with failing CI checks or unresolved review feedback",
      "3. High-priority open issues needing attention",
      "",
      "Call `upsert_inbox_item` for each item with a stable `source_key` (e.g. `owner/repo#123`), `source: \"GitHub\"`, `source_url`, and a concrete `suggested_prompt`.",
    ].join("\n"),
  },
  {
    id: "daily-priority-digest",
    nameJa: "毎朝の優先タスク棚卸し",
    nameEn: "Morning Priority Digest",
    descriptionJa:
      "毎朝の決まった時刻に進行中タスクや外部予定・期限を点検し、今日対応すべき事項を Inbox の上位へ整理します。",
    descriptionEn:
      "Runs every weekday morning to review upcoming deadlines and pending items, prioritizing today's top actions in Inbox.",
    scheduleKind: "cron",
    intervalMinutes: 1440,
    cronExpression: "0 9 * * 1-5",
    promptJa: [
      "まず `list_inbox_items` で現在の未対応 Inbox 項目を確認し、さらに利用可能なローカルツール・カレンダー・予定・メモから今日〜今週期限の重要事項を確認してください。",
      "期限が近い項目や見落としやすい重要タスクを `upsert_inbox_item` で登録・優先度更新してください（既に完了済みのものは `update_inbox_item` で `done` に更新可）。",
    ].join("\n"),
    promptEn: [
      "First call `list_inbox_items` to inspect current open items, then check your available local tools/notes/schedules for upcoming deadlines today and this week.",
      "Use `upsert_inbox_item` to add or reprioritize urgent actions (and `update_inbox_item` to mark resolved ones as `done`).",
    ].join("\n"),
  },
];
