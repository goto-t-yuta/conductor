import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  MAX_CHAT_SESSIONS,
  MAX_MESSAGES_PER_SESSION,
  capChatSessionsPreservingActive,
  deriveChatSessionPreview,
  deriveChatSessionTitle,
  extractBackendSessionIdsFromMessages,
  normalizeChatSessions,
  sanitizeChatMessages,
  stripInlineImageDataUrlsFromAttachments,
} from "../shared/chat-sessions.js";
import {
  mergeInboxItems,
  mergeScheduledJobs,
  normalizePersistedInboxItems,
  normalizePersistedScheduledJobs,
} from "../shared/inbox.js";
import { DEFAULT_PREFERRED_LANGUAGE, isValidPreferredLanguage } from "../shared/language.js";
import { normalizeTaskNumbers } from "../shared/mentions.js";
import { sortTasksByCreationOrder } from "../shared/task-order.js";
import { normalizePersistedTailnetNodes } from "../shared/tailnet.js";
import type {
  AgentTask,
  ChatMessage,
  ChatSession,
  ChatSessionBackendIds,
  PersistedState,
  Project,
  TaskArchivedDetails,
  UsageRecord,
} from "../shared/types.js";
import {
  DEFAULT_QUOTA_DISPLAY_MODE,
  DEFAULT_USAGE_BUDGETS,
  normalizeQuotaDisplayMode,
  normalizeUsageBudgetSettings,
  normalizeUsageRecords,
  summarizeChatSessionUsage,
  toCompactChatSessionUsage,
} from "../shared/usage.js";
import { sanitizeProgressMessages } from "../shared/worker-output.js";
import { DEFAULT_VOICE_AUTO_SEND, DEFAULT_VOICE_READBACK_ENABLED } from "../shared/voice.js";
import { defaultIsProcessAlive } from "./instance-lock.js";
import { normalizePathForCompare } from "./platform.js";
import {
  DEFAULT_CODE_REVIEW_CONFIG,
  normalizeCodeReviewConfig,
} from "../shared/review.js";
import {
  DEFAULT_SUBAGENT_GUARDRAIL_CONFIG,
  MAX_SUBAGENT_OUTPUT_PREVIEW_CHARS,
  MAX_SUBAGENT_RECENT_ACTIVITIES,
  normalizeSubagentGuardrailConfig,
} from "./subagents/subagent-types.js";

const DEFAULT_REMOTE_ACCESS_PORT = 4789;
const STATE_LOCK_MAX_WAIT_MS = 800;
const STATE_LOCK_POLL_MS = 10;
const STATE_LOCK_STALE_MS = 10_000;
const ARCHIVED_SUBAGENT_PREVIEW_MAX_CHARS = 200;
const ARCHIVED_TASK_PROMPT_INLINE_MAX_CHARS = 512;
const ARCHIVED_TASK_OUTPUT_INLINE_MAX_CHARS = 512;

function isCompletedTaskStatus(status: AgentTask["status"]): boolean {
  return status === "done";
}

function sanitizeTaskArchiveFileName(taskId: string): string {
  const safe = taskId.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
  return `${safe || "task"}.json`;
}

function hasHeavyCompletedTaskDetails(task: AgentTask): boolean {
  if (!isCompletedTaskStatus(task.status)) return false;
  if (Array.isArray(task.activities) && task.activities.length > 0) return true;
  if (Array.isArray(task.progressMessages) && task.progressMessages.length > 0) return true;
  if (
    typeof task.workerPrompt === "string" &&
    task.workerPrompt.length > ARCHIVED_TASK_PROMPT_INLINE_MAX_CHARS
  ) {
    return true;
  }
  if (
    typeof task.lastWorkerPrompt === "string" &&
    task.lastWorkerPrompt.length > ARCHIVED_TASK_PROMPT_INLINE_MAX_CHARS
  ) {
    return true;
  }
  if (
    typeof task.latestOutput === "string" &&
    task.latestOutput.length > ARCHIVED_TASK_OUTPUT_INLINE_MAX_CHARS
  ) {
    return true;
  }
  if (
    typeof task.finalReport === "string" &&
    task.finalReport.length > ARCHIVED_TASK_OUTPUT_INLINE_MAX_CHARS
  ) {
    return true;
  }
  if (
    typeof task.lastSucceededFinalReport === "string" &&
    task.lastSucceededFinalReport.length > ARCHIVED_TASK_OUTPUT_INLINE_MAX_CHARS
  ) {
    return true;
  }
  if (
    Array.isArray(task.subagents) &&
    task.subagents.some(
      (sub) =>
        (Array.isArray(sub.recentActivities) && sub.recentActivities.length > 0) ||
        (typeof sub.outputPreview === "string" &&
          sub.outputPreview.length > ARCHIVED_SUBAGENT_PREVIEW_MAX_CHARS),
    )
  ) {
    return true;
  }
  if (Array.isArray(task.reviewRounds) && task.reviewRounds.length > 0) {
    return true;
  }
  return false;
}

/**
 * Produces a lightweight representation of a completed (`done` / `cancelled`) task for
 * `state.json` and IPC snapshots. Verbose logs are stored in `task-archives/<taskId>.json`
 * and hydrated on demand via `getTaskDetail()`.
 */
export function compactCompletedTaskForSnapshot(task: AgentTask): AgentTask {
  if (!isCompletedTaskStatus(task.status)) return task;
  const heavy = hasHeavyCompletedTaskDetails(task);
  if (!heavy && !task.hasArchivedDetails) return task;

  const archivedActivityCount =
    Array.isArray(task.activities) && task.activities.length > 0
      ? task.activities.length
      : task.archivedActivityCount;

  const compactSubagents =
    Array.isArray(task.subagents) && task.subagents.length > 0
      ? task.subagents.map((sub) => ({
          ...sub,
          outputPreview:
            typeof sub.outputPreview === "string" &&
            sub.outputPreview.length > ARCHIVED_SUBAGENT_PREVIEW_MAX_CHARS
              ? sub.outputPreview.slice(-ARCHIVED_SUBAGENT_PREVIEW_MAX_CHARS)
              : sub.outputPreview ?? "",
          recentActivities: [],
        }))
      : task.subagents;

  const compacted: AgentTask = {
    ...task,
    activities: [],
    hasArchivedDetails: true,
    ...(archivedActivityCount !== undefined ? { archivedActivityCount } : {}),
    ...(compactSubagents !== undefined ? { subagents: compactSubagents } : {}),
  };
  if (
    typeof compacted.latestOutput === "string" &&
    compacted.latestOutput.length > ARCHIVED_TASK_OUTPUT_INLINE_MAX_CHARS
  ) {
    compacted.latestOutput = "";
  }
  if (
    typeof compacted.finalReport === "string" &&
    compacted.finalReport.length > ARCHIVED_TASK_OUTPUT_INLINE_MAX_CHARS
  ) {
    delete compacted.finalReport;
  }
  if (
    typeof compacted.lastSucceededFinalReport === "string" &&
    compacted.lastSucceededFinalReport.length > ARCHIVED_TASK_OUTPUT_INLINE_MAX_CHARS
  ) {
    delete compacted.lastSucceededFinalReport;
  }
  delete compacted.progressMessages;
  delete compacted.workerPrompt;
  delete compacted.lastWorkerPrompt;
  delete compacted.reviewRounds;
  return compacted;
}

function stripInlineImageDataFromMessages(messages: readonly ChatMessage[]): ChatMessage[] {
  let changed = false;
  const next = messages.map((m) => {
    const cleaned = stripInlineImageDataUrlsFromAttachments(m.attachments);
    if (cleaned === m.attachments) return m;
    changed = true;
    return { ...m, attachments: cleaned };
  });
  return changed ? next : (messages as ChatMessage[]);
}

function restoreHydratedTaskDefaults(task: AgentTask): AgentTask {
  let next = task;
  if (
    typeof task.finalReport === "string" &&
    task.finalReport.length > 0 &&
    (!task.latestOutput || task.latestOutput.length === 0)
  ) {
    next = { ...next, latestOutput: task.finalReport };
  }
  if (!Array.isArray(next.activities)) {
    next = { ...next, activities: [] };
  }
  return next;
}

function generateRemoteAccessToken(): string {
  return crypto.randomBytes(24).toString("hex");
}

function normalizeRemoteAccessPort(value: unknown): number {
  const num = typeof value === "number" ? value : Number(value);
  if (Number.isInteger(num) && num >= 1 && num <= 65535) {
    return num;
  }
  return DEFAULT_REMOTE_ACCESS_PORT;
}

function parseIsoMs(iso: string | undefined | null): number {
  if (!iso || typeof iso !== "string") return 0;
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function sha256(content: string | Buffer): string {
  return typeof content === "string"
    ? crypto.createHash("sha256").update(content, "utf8").digest("hex")
    : crypto.createHash("sha256").update(content).digest("hex");
}

function formatStatSig(stat: fs.Stats): string {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

function readFileStatSig(filePath: string): string | null {
  try {
    return formatStatSig(fs.statSync(filePath));
  } catch {
    return null;
  }
}

function sleepSync(ms: number): void {
  if (ms <= 0) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // fallback busy wait
    }
  }
}

const DEFAULT_STATE: PersistedState = {
  stateRevision: 0,
  projects: [],
  scanRoots: [],
  tasks: [],
  nextTaskNumber: 1,
  messages: [],
  chatSessions: [],
  activeChatSessionId: null,
  browserTabs: [],
  activeBrowserTabId: null,
  showTaskSidebar: true,
  showBrowserPane: true,
  chatModel: null,
  chatEffort: null,
  workerModel: null,
  workerEffort: null,
  defaultIntegrationMode: "feature-branch",
  autoLandOnComplete: true,
  preferredLanguage: DEFAULT_PREFERRED_LANGUAGE,
  voiceReadbackEnabled: DEFAULT_VOICE_READBACK_ENABLED,
  voiceAutoSend: DEFAULT_VOICE_AUTO_SEND,
  remoteAccessEnabled: false,
  remoteAccessPort: DEFAULT_REMOTE_ACCESS_PORT,
  remoteAccessToken: "",
  tailnetNodes: [],
  usageRecords: [],
  usageBudgets: DEFAULT_USAGE_BUDGETS,
  quotaDisplayMode: DEFAULT_QUOTA_DISPLAY_MODE,
  subagentGuardrails: DEFAULT_SUBAGENT_GUARDRAIL_CONFIG,
  codeReviewConfig: DEFAULT_CODE_REVIEW_CONFIG,
  inboxItems: [],
  scheduledJobs: [],
};

export interface SaveStateResult {
  ok: boolean;
  state: PersistedState;
  revision: number;
  mergedExternalChanges: boolean;
  error?: string;
}

function sanitizeTaskSubagentsForPersistence(task: AgentTask): AgentTask {
  let next: AgentTask = task;
  if (Array.isArray(task.progressMessages)) {
    const cleaned = sanitizeProgressMessages(task.progressMessages);
    next = { ...next, progressMessages: cleaned };
  }
  if (!Array.isArray(next.subagents) || next.subagents.length === 0) {
    return next;
  }
  const trimmed = next.subagents.map((sub) => ({
    ...sub,
    outputPreview:
      typeof sub.outputPreview === "string" &&
      sub.outputPreview.length > MAX_SUBAGENT_OUTPUT_PREVIEW_CHARS
        ? sub.outputPreview.slice(-MAX_SUBAGENT_OUTPUT_PREVIEW_CHARS)
        : sub.outputPreview ?? "",
    recentActivities: Array.isArray(sub.recentActivities)
      ? sub.recentActivities.slice(-MAX_SUBAGENT_RECENT_ACTIVITIES)
      : [],
  }));
  return { ...next, subagents: trimmed };
}

function pickPreferredTask(
  diskTask: AgentTask,
  incomingTask: AgentTask,
  preferDiskOnTie: boolean,
): AgentTask {
  const diskMs = parseIsoMs(diskTask.updatedAt) || parseIsoMs(diskTask.createdAt);
  const incomingMs = parseIsoMs(incomingTask.updatedAt) || parseIsoMs(incomingTask.createdAt);
  if (diskMs !== incomingMs) {
    return sanitizeTaskSubagentsForPersistence(diskMs > incomingMs ? diskTask : incomingTask);
  }
  const diskSubs = Array.isArray(diskTask.subagents) ? diskTask.subagents.length : 0;
  const incomingSubs = Array.isArray(incomingTask.subagents) ? incomingTask.subagents.length : 0;
  if (diskSubs !== incomingSubs) {
    return sanitizeTaskSubagentsForPersistence(diskSubs > incomingSubs ? diskTask : incomingTask);
  }
  const diskActivities = Math.max(
    Array.isArray(diskTask.activities) ? diskTask.activities.length : 0,
    diskTask.archivedActivityCount ?? 0,
  );
  const incomingActivities = Math.max(
    Array.isArray(incomingTask.activities) ? incomingTask.activities.length : 0,
    incomingTask.archivedActivityCount ?? 0,
  );
  if (diskActivities !== incomingActivities) {
    return sanitizeTaskSubagentsForPersistence(
      diskActivities > incomingActivities ? diskTask : incomingTask,
    );
  }
  const diskProgress = Array.isArray(diskTask.progressMessages) ? diskTask.progressMessages.length : 0;
  const incomingProgress = Array.isArray(incomingTask.progressMessages)
    ? incomingTask.progressMessages.length
    : 0;
  if (diskProgress !== incomingProgress) {
    return sanitizeTaskSubagentsForPersistence(
      diskProgress > incomingProgress ? diskTask : incomingTask,
    );
  }
  const diskOutputLen =
    (typeof diskTask.finalReport === "string" ? diskTask.finalReport.length : 0) ||
    (typeof diskTask.latestOutput === "string" ? diskTask.latestOutput.length : 0);
  const incomingOutputLen =
    (typeof incomingTask.finalReport === "string" ? incomingTask.finalReport.length : 0) ||
    (typeof incomingTask.latestOutput === "string" ? incomingTask.latestOutput.length : 0);
  if (diskOutputLen !== incomingOutputLen) {
    return sanitizeTaskSubagentsForPersistence(
      diskOutputLen > incomingOutputLen ? diskTask : incomingTask,
    );
  }
  return sanitizeTaskSubagentsForPersistence(preferDiskOnTie ? diskTask : incomingTask);
}

function mergeTasks(
  diskTasks: readonly AgentTask[],
  incomingTasks: readonly AgentTask[],
  diskNextTaskNumber: number | undefined,
  incomingNextTaskNumber: number | undefined,
  preferDiskOnTie: boolean,
): { tasks: AgentTask[]; nextTaskNumber: number } {
  const mergedById = new Map<string, AgentTask>();
  const orderedIds: string[] = [];

  for (const task of diskTasks) {
    if (!task?.id) continue;
    mergedById.set(task.id, task);
    orderedIds.push(task.id);
  }

  for (const task of incomingTasks) {
    if (!task?.id) continue;
    const existing = mergedById.get(task.id);
    if (!existing) {
      mergedById.set(task.id, task);
      orderedIds.unshift(task.id);
    } else {
      mergedById.set(task.id, pickPreferredTask(existing, task, preferDiskOnTie));
    }
  }

  // Keep tasks ordered newest-first strictly by creation order (matching controller prepend order)
  const mergedList = sortTasksByCreationOrder(orderedIds.map((id) => mergedById.get(id)!));

  const maxCounter = Math.max(
    typeof diskNextTaskNumber === "number" ? diskNextTaskNumber : 1,
    typeof incomingNextTaskNumber === "number" ? incomingNextTaskNumber : 1,
  );
  const normalized = normalizeTaskNumbers(mergedList, maxCounter);
  return {
    tasks: normalized.tasks,
    nextTaskNumber: normalized.nextTaskNumber,
  };
}

function mergeProjects(
  diskProjects: readonly Project[],
  incomingProjects: readonly Project[],
  preferDiskOnTie: boolean,
): Project[] {
  const byId = new Map<string, Project>();
  const idByNormalizedPath = new Map<string, string>();

  const upsert = (proj: Project, isIncoming: boolean) => {
    if (!proj?.id) return;
    const normPath = proj.path ? normalizePathForCompare(path.resolve(proj.path)) : "";
    const mappedId = (normPath && idByNormalizedPath.get(normPath)) || proj.id;
    const existing = byId.get(mappedId) ?? byId.get(proj.id);
    if (!existing) {
      byId.set(proj.id, proj);
      if (normPath) idByNormalizedPath.set(normPath, proj.id);
      return;
    }
    const existingMs = parseIsoMs(existing.lastActiveAt) || parseIsoMs(existing.addedAt);
    const candidateMs = parseIsoMs(proj.lastActiveAt) || parseIsoMs(proj.addedAt);
    const winner =
      candidateMs > existingMs
        ? proj
        : candidateMs < existingMs
          ? existing
          : isIncoming && !preferDiskOnTie
            ? proj
            : existing;
    byId.set(existing.id, { ...existing, ...winner, id: existing.id });
    if (normPath) idByNormalizedPath.set(normPath, existing.id);
  };

  for (const p of diskProjects) upsert(p, false);
  for (const p of incomingProjects) upsert(p, true);
  return [...byId.values()];
}

function mergeUniqueStrings(a: readonly string[], b: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of [...a, ...b]) {
    if (typeof item !== "string" || !item.trim()) continue;
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
  }
  return out;
}

function pickPreferredChatMessage(
  diskMsg: ChatMessage,
  incomingMsg: ChatMessage,
  preferDiskOnTie: boolean,
): ChatMessage {
  if (diskMsg.isStreaming !== incomingMsg.isStreaming) {
    // Non-streaming finalized message always supersedes a streaming partial one
    return diskMsg.isStreaming ? incomingMsg : diskMsg;
  }
  const diskTextLen = typeof diskMsg.text === "string" ? diskMsg.text.length : 0;
  const incomingTextLen = typeof incomingMsg.text === "string" ? incomingMsg.text.length : 0;
  if (diskTextLen !== incomingTextLen) {
    return diskTextLen > incomingTextLen ? diskMsg : incomingMsg;
  }
  const diskExtras = (diskMsg.toolChips?.length ?? 0) + (diskMsg.attachments?.length ?? 0);
  const incomingExtras =
    (incomingMsg.toolChips?.length ?? 0) + (incomingMsg.attachments?.length ?? 0);
  if (diskExtras !== incomingExtras) {
    return diskExtras > incomingExtras ? diskMsg : incomingMsg;
  }
  const diskUsageTokens = diskMsg.usage?.totalTokens ?? 0;
  const incomingUsageTokens = incomingMsg.usage?.totalTokens ?? 0;
  if (diskUsageTokens !== incomingUsageTokens) {
    return diskUsageTokens > incomingUsageTokens ? diskMsg : incomingMsg;
  }
  return preferDiskOnTie ? diskMsg : incomingMsg;
}

function mergeChatMessageLists(
  diskMessages: readonly ChatMessage[],
  incomingMessages: readonly ChatMessage[],
  preferDiskOnTie: boolean,
): ChatMessage[] {
  const byId = new Map<string, { msg: ChatMessage; firstSeenOrder: number }>();
  let seq = 0;

  for (const msg of diskMessages) {
    if (!msg?.id) continue;
    byId.set(msg.id, { msg, firstSeenOrder: seq++ });
  }
  for (const msg of incomingMessages) {
    if (!msg?.id) continue;
    const existing = byId.get(msg.id);
    if (!existing) {
      byId.set(msg.id, { msg, firstSeenOrder: seq++ });
    } else {
      existing.msg = pickPreferredChatMessage(existing.msg, msg, preferDiskOnTie);
    }
  }

  const combined = [...byId.values()]
    .sort((a, b) => {
      const timeDiff = parseIsoMs(a.msg.createdAt) - parseIsoMs(b.msg.createdAt);
      if (timeDiff !== 0) return timeDiff;
      return a.firstSeenOrder - b.firstSeenOrder;
    })
    .map((entry) => entry.msg);

  return sanitizeChatMessages(combined).slice(-MAX_MESSAGES_PER_SESSION);
}

function mergeBackendSessionIds(
  diskIds: ChatSessionBackendIds | undefined,
  incomingIds: ChatSessionBackendIds | undefined,
  preferDisk: boolean,
): ChatSessionBackendIds {
  const primary = preferDisk ? diskIds : incomingIds;
  const secondary = preferDisk ? incomingIds : diskIds;
  const merged: ChatSessionBackendIds = {};
  for (const key of ["codex", "agy", "claude"] as const) {
    const val = primary?.[key] ?? secondary?.[key];
    if (val) {
      merged[key] = val;
    }
  }
  return merged;
}

function mergeChatSessionPair(
  diskSession: ChatSession,
  incomingSession: ChatSession,
  preferDiskOnTie: boolean,
): ChatSession {
  const diskUpdatedMs = parseIsoMs(diskSession.updatedAt) || parseIsoMs(diskSession.createdAt);
  const incomingUpdatedMs =
    parseIsoMs(incomingSession.updatedAt) || parseIsoMs(incomingSession.createdAt);
  const preferDisk =
    diskUpdatedMs > incomingUpdatedMs ||
    (diskUpdatedMs === incomingUpdatedMs && preferDiskOnTie);

  const mergedMessages = mergeChatMessageLists(
    diskSession.messages ?? [],
    incomingSession.messages ?? [],
    preferDisk,
  );
  const diskCreatedMs = parseIsoMs(diskSession.createdAt);
  const incomingCreatedMs = parseIsoMs(incomingSession.createdAt);
  const createdAt =
    diskCreatedMs && incomingCreatedMs
      ? diskCreatedMs <= incomingCreatedMs
        ? diskSession.createdAt
        : incomingSession.createdAt
      : diskSession.createdAt || incomingSession.createdAt;
  const updatedAt =
    diskUpdatedMs >= incomingUpdatedMs ? diskSession.updatedAt : incomingSession.updatedAt;

  const mergedBackend = extractBackendSessionIdsFromMessages(
    mergedMessages,
    mergeBackendSessionIds(
      diskSession.backendSessionIds,
      incomingSession.backendSessionIds,
      preferDisk,
    ),
  );

  const compactUsage = toCompactChatSessionUsage(
    summarizeChatSessionUsage(mergedMessages, { maxRecentTurns: 0 }),
  );

  return {
    id: diskSession.id,
    title: deriveChatSessionTitle(mergedMessages),
    preview: deriveChatSessionPreview(mergedMessages),
    messages: mergedMessages,
    createdAt,
    updatedAt,
    provider: preferDisk
      ? diskSession.provider ?? incomingSession.provider
      : incomingSession.provider ?? diskSession.provider,
    backendSessionIds: mergedBackend,
    ...(compactUsage.measuredTurnCount > 0 ? { usageSummary: compactUsage } : {}),
  };
}

function mergeUsageRecords(
  diskRecords: readonly UsageRecord[],
  incomingRecords: readonly UsageRecord[],
): UsageRecord[] {
  const byId = new Map<string, UsageRecord>();
  for (const r of diskRecords) {
    if (r?.id) byId.set(r.id, r);
  }
  for (const r of incomingRecords) {
    if (r?.id && !byId.has(r.id)) {
      byId.set(r.id, r);
    }
  }
  return normalizeUsageRecords([...byId.values()]);
}

/**
 * Non-destructively merges a newer/external on-disk `PersistedState` with an in-memory
 * `incoming` state so an older process can never roll back tasks, projects, chat sessions,
 * or messages created by another process.
 */
export function mergePersistedStates(
  disk: PersistedState,
  incoming: PersistedState,
  options?: { preferDiskScalars?: boolean },
): PersistedState {
  const preferDisk = options?.preferDiskScalars ?? true;

  const mergedTasks = mergeTasks(
    Array.isArray(disk.tasks) ? disk.tasks : [],
    Array.isArray(incoming.tasks) ? incoming.tasks : [],
    disk.nextTaskNumber,
    incoming.nextTaskNumber,
    preferDisk,
  );

  const mergedProjects = mergeProjects(
    Array.isArray(disk.projects) ? disk.projects : [],
    Array.isArray(incoming.projects) ? incoming.projects : [],
    preferDisk,
  );

  const mergedScanRoots = mergeUniqueStrings(
    Array.isArray(disk.scanRoots) ? disk.scanRoots : [],
    Array.isArray(incoming.scanRoots) ? incoming.scanRoots : [],
  );

  const diskChatsNorm = normalizeChatSessions({
    chatSessions: disk.chatSessions,
    activeChatSessionId: disk.activeChatSessionId,
    legacyMessages: disk.messages,
    chatProvider: disk.chatProvider,
  });
  const incomingChatsNorm = normalizeChatSessions({
    chatSessions: incoming.chatSessions,
    activeChatSessionId: incoming.activeChatSessionId,
    legacyMessages: incoming.messages,
    chatProvider: incoming.chatProvider,
  });

  const sessionsById = new Map<string, ChatSession>();
  for (const session of diskChatsNorm.chatSessions) {
    sessionsById.set(session.id, session);
  }
  for (const session of incomingChatsNorm.chatSessions) {
    const existing = sessionsById.get(session.id);
    if (!existing) {
      // Avoid keeping redundant empty draft sessions from a stale writer when disk already has sessions
      if (session.messages.length === 0 && sessionsById.size > 0 && preferDisk) {
        continue;
      }
      sessionsById.set(session.id, session);
    } else {
      sessionsById.set(session.id, mergeChatSessionPair(existing, session, preferDisk));
    }
  }

  const diskActive = sessionsById.get(diskChatsNorm.activeChatSessionId);
  const incomingActive = sessionsById.get(incomingChatsNorm.activeChatSessionId);

  let resolvedActiveId = diskChatsNorm.activeChatSessionId;
  if (incomingActive && diskActive) {
    const diskActiveMs = parseIsoMs(diskActive.updatedAt) || parseIsoMs(diskActive.createdAt);
    const incomingActiveMs =
      parseIsoMs(incomingActive.updatedAt) || parseIsoMs(incomingActive.createdAt);
    if (incomingActiveMs > diskActiveMs) {
      resolvedActiveId = incomingActive.id;
    } else if (diskActiveMs > incomingActiveMs) {
      resolvedActiveId = diskActive.id;
    } else {
      resolvedActiveId = preferDisk ? diskActive.id : incomingActive.id;
    }
  } else if (incomingActive && !diskActive) {
    resolvedActiveId = incomingActive.id;
  } else if (diskActive) {
    resolvedActiveId = diskActive.id;
  }

  const mergedChatSessions = capChatSessionsPreservingActive(
    [...sessionsById.values()],
    resolvedActiveId,
    MAX_CHAT_SESSIONS,
  );
  const activeSession =
    mergedChatSessions.find((s) => s.id === resolvedActiveId) ?? mergedChatSessions[0]!;

  const mergedUsage = mergeUsageRecords(
    Array.isArray(disk.usageRecords) ? disk.usageRecords : [],
    Array.isArray(incoming.usageRecords) ? incoming.usageRecords : [],
  );

  const scalarSource = preferDisk ? disk : incoming;
  const scalarFallback = preferDisk ? incoming : disk;

  const browserTabs =
    Array.isArray(scalarSource.browserTabs) && scalarSource.browserTabs.length > 0
      ? scalarSource.browserTabs
      : Array.isArray(scalarFallback.browserTabs)
        ? scalarFallback.browserTabs
        : [];
  const activeBrowserTabId =
    scalarSource.activeBrowserTabId ?? scalarFallback.activeBrowserTabId ?? null;

  return {
    ...DEFAULT_STATE,
    ...scalarFallback,
    ...scalarSource,
    projects: mergedProjects,
    scanRoots: mergedScanRoots,
    tasks: mergedTasks.tasks,
    nextTaskNumber: mergedTasks.nextTaskNumber,
    chatSessions: mergedChatSessions,
    activeChatSessionId: activeSession.id,
    messages: activeSession.messages,
    browserTabs,
    activeBrowserTabId,
    tailnetNodes: normalizePersistedTailnetNodes(
      Array.isArray(scalarSource.tailnetNodes)
        ? scalarSource.tailnetNodes
        : scalarFallback.tailnetNodes,
    ),
    usageRecords: mergedUsage,
    usageBudgets: normalizeUsageBudgetSettings(
      scalarSource.usageBudgets ?? scalarFallback.usageBudgets,
    ),
    quotaDisplayMode: normalizeQuotaDisplayMode(
      scalarSource.quotaDisplayMode ?? scalarFallback.quotaDisplayMode,
    ),
    subagentGuardrails: normalizeSubagentGuardrailConfig(
      scalarSource.subagentGuardrails ?? scalarFallback.subagentGuardrails,
    ),
    codeReviewConfig: normalizeCodeReviewConfig(
      scalarSource.codeReviewConfig ?? scalarFallback.codeReviewConfig,
    ),
    inboxItems: mergeInboxItems(
      normalizePersistedInboxItems(disk.inboxItems),
      normalizePersistedInboxItems(incoming.inboxItems),
      preferDisk,
    ),
    scheduledJobs: mergeScheduledJobs(
      normalizePersistedScheduledJobs(disk.scheduledJobs),
      normalizePersistedScheduledJobs(incoming.scheduledJobs),
      preferDisk,
    ),
    stateRevision: Math.max(
      typeof disk.stateRevision === "number" ? disk.stateRevision : 0,
      typeof incoming.stateRevision === "number" ? incoming.stateRevision : 0,
    ),
  };
}

export class StateStore {
  public readonly baseDir: string;
  public readonly stateFile: string;
  public readonly backupStateFile: string;
  public readonly lockFile: string;
  public readonly attachmentsDir: string;
  public readonly worktreesDir: string;
  public readonly taskArchivesDir: string;
  public readonly writerId: string;

  private lastKnownRevision = 0;
  private lastKnownStatSig: string | null = null;
  private lastKnownContentHash: string | null = null;
  private hasSyncedWithDisk = false;
  private writeGeneration = 0;
  private asyncSaveQueue: Promise<unknown> = Promise.resolve();
  private pendingAsyncSaves = 0;
  private readonly archivedTaskVersions = new Map<string, string>();
  private readonly taskArchiveCache = new Map<
    string,
    { mtimeMs: number; size: number; archive: TaskArchivedDetails }
  >();
  private static readonly MAX_TASK_ARCHIVE_CACHE_ENTRIES = 24;

  constructor(baseDir: string, options?: { writerId?: string }) {
    this.baseDir = baseDir;
    this.stateFile = path.join(baseDir, "state.json");
    this.backupStateFile = path.join(baseDir, "state.json.bak");
    this.lockFile = path.join(baseDir, "state.json.lock");
    this.attachmentsDir = path.join(baseDir, "attachments");
    this.worktreesDir = path.join(baseDir, "worktrees");
    this.taskArchivesDir = path.join(baseDir, "task-archives");
    this.writerId =
      options?.writerId?.trim() || `pid-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
    fs.mkdirSync(this.baseDir, { recursive: true });
    fs.mkdirSync(this.attachmentsDir, { recursive: true });
    fs.mkdirSync(this.worktreesDir, { recursive: true });
    fs.mkdirSync(this.taskArchivesDir, { recursive: true });
  }

  private getTaskArchivePath(taskId: string): string {
    return path.join(this.taskArchivesDir, sanitizeTaskArchiveFileName(taskId));
  }

  private buildTaskArchivePayload(
    task: AgentTask,
    existing: TaskArchivedDetails | null,
  ): TaskArchivedDetails {
    const activities =
      Array.isArray(task.activities) && task.activities.length > 0
        ? task.activities
        : existing?.activities ?? [];
    const progressMessages =
      Array.isArray(task.progressMessages) && task.progressMessages.length > 0
        ? task.progressMessages
        : existing?.progressMessages;
    const workerPrompt =
      task.workerPrompt !== undefined ? task.workerPrompt : existing?.workerPrompt;
    const lastWorkerPrompt =
      task.lastWorkerPrompt !== undefined ? task.lastWorkerPrompt : existing?.lastWorkerPrompt;
    const finalReport =
      typeof task.finalReport === "string" && task.finalReport.length > 0
        ? task.finalReport
        : existing?.finalReport !== undefined
          ? existing.finalReport
          : task.finalReport;
    const lastSucceededFinalReport =
      task.lastSucceededFinalReport !== undefined
        ? task.lastSucceededFinalReport
        : existing?.lastSucceededFinalReport;
    const latestOutput =
      typeof task.latestOutput === "string" && task.latestOutput.length > 0
        ? task.latestOutput
        : existing?.latestOutput;
    const subagents =
      Array.isArray(task.subagents) &&
      task.subagents.some(
        (sub) =>
          (Array.isArray(sub.recentActivities) && sub.recentActivities.length > 0) ||
          (typeof sub.outputPreview === "string" &&
            sub.outputPreview.length > ARCHIVED_SUBAGENT_PREVIEW_MAX_CHARS),
      )
        ? task.subagents
        : existing?.subagents && existing.subagents.length > 0
          ? existing.subagents
          : task.subagents;

    const reviewRounds =
      Array.isArray(task.reviewRounds) && task.reviewRounds.length > 0
        ? task.reviewRounds
        : existing?.reviewRounds && existing.reviewRounds.length > 0
          ? existing.reviewRounds
          : undefined;

    return {
      taskId: task.id,
      updatedAt: task.updatedAt,
      activities,
      ...(progressMessages && progressMessages.length > 0 ? { progressMessages } : {}),
      ...(workerPrompt !== undefined ? { workerPrompt } : {}),
      ...(lastWorkerPrompt !== undefined ? { lastWorkerPrompt } : {}),
      ...(finalReport !== undefined ? { finalReport } : {}),
      ...(lastSucceededFinalReport !== undefined ? { lastSucceededFinalReport } : {}),
      ...(latestOutput ? { latestOutput } : {}),
      ...(subagents && subagents.length > 0 ? { subagents } : {}),
      ...(reviewRounds && reviewRounds.length > 0 ? { reviewRounds } : {}),
    };
  }

  private computeTaskArchiveVersionKey(task: AgentTask): string {
    const succeededKey =
      typeof task.lastSucceededFinalReport === "string"
        ? task.lastSucceededFinalReport.length
        : task.lastSucceededFinalReport === null
          ? -1
          : -2;
    return `${task.updatedAt}:${task.activities.length}:${task.progressMessages?.length ?? 0}:${task.latestOutput?.length ?? 0}:${typeof task.finalReport === "string" ? task.finalReport.length : 0}:${succeededKey}:${task.reviewRounds?.length ?? 0}`;
  }

  public saveTaskArchiveSync(task: AgentTask): boolean {
    if (!task.id || !hasHeavyCompletedTaskDetails(task)) return true;
    const versionKey = this.computeTaskArchiveVersionKey(task);
    if (this.archivedTaskVersions.get(task.id) === versionKey) return true;
    const archivePath = this.getTaskArchivePath(task.id);
    const existing = task.hasArchivedDetails ? this.loadTaskArchive(task.id) : null;
    const payload = this.buildTaskArchivePayload(task, existing);
    const tmp = `${archivePath}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmp, archivePath);
      this.archivedTaskVersions.set(task.id, versionKey);
      this.taskArchiveCache.delete(task.id);
      return true;
    } catch {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        // 次回のアーカイブ保存は別の一時ファイルを使う。
      }
      return false;
    }
  }

  public async saveTaskArchiveAsync(task: AgentTask): Promise<void> {
    if (!task.id || !hasHeavyCompletedTaskDetails(task)) return;
    const versionKey = this.computeTaskArchiveVersionKey(task);
    if (this.archivedTaskVersions.get(task.id) === versionKey) return;
    const archivePath = this.getTaskArchivePath(task.id);
    let existing: TaskArchivedDetails | null = null;
    if (task.hasArchivedDetails) {
      try {
        const raw = await fsp.readFile(archivePath, "utf8");
        const parsed = JSON.parse(raw) as Partial<TaskArchivedDetails>;
        if (parsed && typeof parsed === "object") {
          existing = {
            taskId: typeof parsed.taskId === "string" ? parsed.taskId : task.id,
            updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
            activities: Array.isArray(parsed.activities) ? parsed.activities : [],
            ...(Array.isArray(parsed.progressMessages)
              ? { progressMessages: parsed.progressMessages }
              : {}),
            ...(parsed.workerPrompt !== undefined ? { workerPrompt: parsed.workerPrompt } : {}),
            ...(parsed.lastWorkerPrompt !== undefined
              ? { lastWorkerPrompt: parsed.lastWorkerPrompt }
              : {}),
            ...(parsed.finalReport !== undefined ? { finalReport: parsed.finalReport } : {}),
            ...(parsed.lastSucceededFinalReport !== undefined
              ? { lastSucceededFinalReport: parsed.lastSucceededFinalReport }
              : {}),
            ...(typeof parsed.latestOutput === "string"
              ? { latestOutput: parsed.latestOutput }
              : {}),
            ...(Array.isArray(parsed.subagents) ? { subagents: parsed.subagents } : {}),
            ...(Array.isArray(parsed.reviewRounds) ? { reviewRounds: parsed.reviewRounds } : {}),
          };
        }
      } catch {
        existing = null;
      }
    }
    const payload = this.buildTaskArchivePayload(task, existing);
    const tmp = `${archivePath}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`;
    try {
      await fsp.writeFile(tmp, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
      await fsp.rename(tmp, archivePath);
      this.archivedTaskVersions.set(task.id, versionKey);
      this.taskArchiveCache.delete(task.id);
    } catch {
      await fsp.unlink(tmp).catch(() => {});
    }
  }

  private parseTaskArchivePayload(taskId: string, raw: string): TaskArchivedDetails | null {
    const parsed = JSON.parse(raw) as Partial<TaskArchivedDetails>;
    if (!parsed || typeof parsed !== "object") return null;
    return {
      taskId: typeof parsed.taskId === "string" ? parsed.taskId : taskId,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
      activities: Array.isArray(parsed.activities) ? parsed.activities : [],
      ...(Array.isArray(parsed.progressMessages)
        ? { progressMessages: parsed.progressMessages }
        : {}),
      ...(parsed.workerPrompt !== undefined ? { workerPrompt: parsed.workerPrompt } : {}),
      ...(parsed.lastWorkerPrompt !== undefined
        ? { lastWorkerPrompt: parsed.lastWorkerPrompt }
        : {}),
      ...(parsed.finalReport !== undefined ? { finalReport: parsed.finalReport } : {}),
      ...(parsed.lastSucceededFinalReport !== undefined
        ? { lastSucceededFinalReport: parsed.lastSucceededFinalReport }
        : {}),
      ...(typeof parsed.latestOutput === "string" ? { latestOutput: parsed.latestOutput } : {}),
      ...(Array.isArray(parsed.subagents) ? { subagents: parsed.subagents } : {}),
      ...(Array.isArray(parsed.reviewRounds) ? { reviewRounds: parsed.reviewRounds } : {}),
    };
  }

  private setTaskArchiveCacheEntry(
    taskId: string,
    stat: { mtimeMs: number; size: number },
    archive: TaskArchivedDetails,
  ): void {
    if (this.taskArchiveCache.has(taskId)) {
      this.taskArchiveCache.delete(taskId);
    }
    this.taskArchiveCache.set(taskId, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      archive,
    });
    if (this.taskArchiveCache.size > StateStore.MAX_TASK_ARCHIVE_CACHE_ENTRIES) {
      const oldestKey = this.taskArchiveCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.taskArchiveCache.delete(oldestKey);
      }
    }
  }

  private mergeTaskWithArchive(task: AgentTask, archive: TaskArchivedDetails): AgentTask {
    const restoredFinalReport =
      typeof task.finalReport === "string" && task.finalReport.length > 0
        ? task.finalReport
        : archive.finalReport !== undefined
          ? archive.finalReport
          : task.finalReport;
    const restoredLastSucceededFinalReport =
      task.lastSucceededFinalReport !== undefined
        ? task.lastSucceededFinalReport
        : archive.lastSucceededFinalReport;
    const restoredLatestOutput =
      typeof task.latestOutput === "string" && task.latestOutput.length > 0
        ? task.latestOutput
        : typeof archive.latestOutput === "string" && archive.latestOutput.length > 0
          ? archive.latestOutput
          : typeof restoredFinalReport === "string" && restoredFinalReport.length > 0
            ? restoredFinalReport
            : task.latestOutput;
    return {
      ...task,
      activities: task.activities.length > 0 ? task.activities : archive.activities,
      latestOutput: restoredLatestOutput,
      ...(restoredFinalReport !== undefined ? { finalReport: restoredFinalReport } : {}),
      ...(restoredLastSucceededFinalReport !== undefined
        ? { lastSucceededFinalReport: restoredLastSucceededFinalReport }
        : {}),
      ...(task.progressMessages && task.progressMessages.length > 0
        ? {}
        : archive.progressMessages
          ? { progressMessages: archive.progressMessages }
          : {}),
      ...(task.workerPrompt !== undefined
        ? {}
        : archive.workerPrompt !== undefined
          ? { workerPrompt: archive.workerPrompt }
          : {}),
      ...(task.lastWorkerPrompt !== undefined
        ? {}
        : archive.lastWorkerPrompt !== undefined
          ? { lastWorkerPrompt: archive.lastWorkerPrompt }
          : {}),
      ...(archive.subagents && archive.subagents.length > 0 ? { subagents: archive.subagents } : {}),
      ...(task.reviewRounds && task.reviewRounds.length > 0
        ? {}
        : archive.reviewRounds && archive.reviewRounds.length > 0
          ? { reviewRounds: archive.reviewRounds }
          : {}),
    };
  }

  public loadTaskArchive(taskId: string): TaskArchivedDetails | null {
    if (!taskId) return null;
    try {
      const archivePath = this.getTaskArchivePath(taskId);
      const stat = fs.statSync(archivePath);
      const cached = this.taskArchiveCache.get(taskId);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        // Refresh LRU position
        this.taskArchiveCache.delete(taskId);
        this.taskArchiveCache.set(taskId, cached);
        return cached.archive;
      }
      const raw = fs.readFileSync(archivePath, "utf8");
      const archive = this.parseTaskArchivePayload(taskId, raw);
      if (!archive) return null;
      this.setTaskArchiveCacheEntry(taskId, stat, archive);
      return archive;
    } catch {
      return null;
    }
  }

  public async loadTaskArchiveAsync(taskId: string): Promise<TaskArchivedDetails | null> {
    if (!taskId) return null;
    try {
      const archivePath = this.getTaskArchivePath(taskId);
      const stat = await fsp.stat(archivePath);
      const cached = this.taskArchiveCache.get(taskId);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        this.taskArchiveCache.delete(taskId);
        this.taskArchiveCache.set(taskId, cached);
        return cached.archive;
      }
      const raw = await fsp.readFile(archivePath, "utf8");
      const archive = this.parseTaskArchivePayload(taskId, raw);
      if (!archive) return null;
      this.setTaskArchiveCacheEntry(taskId, stat, archive);
      return archive;
    } catch {
      return null;
    }
  }

  public deleteTaskArchive(taskId: string): void {
    if (!taskId) return;
    this.archivedTaskVersions.delete(taskId);
    this.taskArchiveCache.delete(taskId);
    try {
      fs.unlinkSync(this.getTaskArchivePath(taskId));
    } catch {
      // ignore if archive does not exist
    }
  }

  public hydrateTaskWithArchive(task: AgentTask): AgentTask {
    if (!task.hasArchivedDetails && task.activities.length > 0) {
      return task;
    }
    const archive = this.loadTaskArchive(task.id);
    if (!archive) return task;
    return this.mergeTaskWithArchive(task, archive);
  }

  public async hydrateTaskWithArchiveAsync(task: AgentTask): Promise<AgentTask> {
    if (!task.hasArchivedDetails && task.activities.length > 0) {
      return task;
    }
    const archive = await this.loadTaskArchiveAsync(task.id);
    if (!archive) return task;
    return this.mergeTaskWithArchive(task, archive);
  }

  private buildDiskSerializableState(
    finalState: PersistedState,
    options?: { skipArchiveWrite?: boolean },
  ): Record<string, unknown> {
    const compactedTasks = finalState.tasks.map((task) => {
      if (hasHeavyCompletedTaskDetails(task)) {
        if (!options?.skipArchiveWrite) {
          this.saveTaskArchiveSync(task);
        }
      }
      const compacted = compactCompletedTaskForSnapshot(task);
      // Deduplicate latestOutput on disk when identical to finalReport (restored transparently on load)
      if (
        typeof compacted.finalReport === "string" &&
        compacted.finalReport.length > 0 &&
        compacted.latestOutput === compacted.finalReport
      ) {
        return { ...compacted, latestOutput: "" };
      }
      return compacted;
    });

    const sanitizedSessions = (finalState.chatSessions ?? []).map((session) => {
      const cleanedMessages = stripInlineImageDataFromMessages(session.messages ?? []);
      return cleanedMessages === session.messages
        ? session
        : { ...session, messages: cleanedMessages };
    });

    const { messages: _redundantTopLevelMessages, ...rest } = finalState;
    return {
      ...rest,
      tasks: compactedTasks,
      chatSessions: sanitizedSessions,
      // Omit duplicate top-level `messages` when `chatSessions` holds all sessions (legacy readers fall back cleanly)
      ...(sanitizedSessions.length === 0
        ? { messages: stripInlineImageDataFromMessages(finalState.messages ?? []) }
        : {}),
    };
  }

  public getLastKnownRevision(): number {
    return this.lastKnownRevision;
  }

  private parseRawState(raw: string): {
    state: PersistedState;
    needsSave: boolean;
    contentHash: string;
  } {
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Persisted state root must be a JSON object");
    }
    const rawTasks = Array.isArray(parsed.tasks)
      ? parsed.tasks.map((t) => restoreHydratedTaskDefaults(t))
      : [];
    const normalized = normalizeTaskNumbers(rawTasks, parsed.nextTaskNumber);
    const orderedTasks = sortTasksByCreationOrder(normalized.tasks);
    const normalizedChats = normalizeChatSessions({
      chatSessions: parsed.chatSessions,
      activeChatSessionId: parsed.activeChatSessionId,
      legacyMessages: parsed.messages,
      chatProvider: parsed.chatProvider,
    });
    const activeChat = normalizedChats.chatSessions.find(
      (s) => s.id === normalizedChats.activeChatSessionId,
    );
    const existingToken =
      typeof parsed.remoteAccessToken === "string" ? parsed.remoteAccessToken.trim() : "";
    const hasValidToken = existingToken.length >= 16;
    const remoteAccessToken = hasValidToken ? existingToken : generateRemoteAccessToken();
    const stateRevision =
      typeof parsed.stateRevision === "number" &&
      Number.isInteger(parsed.stateRevision) &&
      parsed.stateRevision >= 0
        ? parsed.stateRevision
        : 0;
    const state: PersistedState = {
      ...DEFAULT_STATE,
      ...parsed,
      stateRevision,
      ...(typeof parsed.stateUpdatedAt === "string" ? { stateUpdatedAt: parsed.stateUpdatedAt } : {}),
      ...(typeof parsed.stateWriterId === "string" ? { stateWriterId: parsed.stateWriterId } : {}),
      projects: Array.isArray(parsed.projects) ? parsed.projects : [],
      scanRoots: Array.isArray(parsed.scanRoots) ? parsed.scanRoots : [],
      tasks: orderedTasks,
      nextTaskNumber: normalized.nextTaskNumber,
      messages: activeChat ? activeChat.messages : [],
      chatSessions: normalizedChats.chatSessions,
      activeChatSessionId: normalizedChats.activeChatSessionId,
      browserTabs: Array.isArray(parsed.browserTabs) ? parsed.browserTabs : [],
      autoLandOnComplete:
        typeof parsed.autoLandOnComplete === "boolean" ? parsed.autoLandOnComplete : true,
      preferredLanguage: isValidPreferredLanguage(parsed.preferredLanguage)
        ? parsed.preferredLanguage
        : DEFAULT_PREFERRED_LANGUAGE,
      voiceReadbackEnabled:
        typeof parsed.voiceReadbackEnabled === "boolean"
          ? parsed.voiceReadbackEnabled
          : DEFAULT_VOICE_READBACK_ENABLED,
      voiceAutoSend:
        typeof parsed.voiceAutoSend === "boolean"
          ? parsed.voiceAutoSend
          : DEFAULT_VOICE_AUTO_SEND,
      remoteAccessEnabled:
        typeof parsed.remoteAccessEnabled === "boolean" ? parsed.remoteAccessEnabled : false,
      remoteAccessPort: normalizeRemoteAccessPort(parsed.remoteAccessPort),
      remoteAccessToken,
      tailnetNodes: normalizePersistedTailnetNodes(parsed.tailnetNodes),
      usageRecords: normalizeUsageRecords(parsed.usageRecords),
      usageBudgets: normalizeUsageBudgetSettings(parsed.usageBudgets),
      quotaDisplayMode: normalizeQuotaDisplayMode(parsed.quotaDisplayMode),
      subagentGuardrails: normalizeSubagentGuardrailConfig(parsed.subagentGuardrails),
      codeReviewConfig: normalizeCodeReviewConfig(parsed.codeReviewConfig),
      inboxItems: normalizePersistedInboxItems(parsed.inboxItems),
      scheduledJobs: normalizePersistedScheduledJobs(parsed.scheduledJobs),
    };
    return {
      state,
      needsSave: normalized.changed || normalizedChats.changed || !hasValidToken,
      contentHash: sha256(raw),
    };
  }

  private parseStateFile(filePath: string): {
    state: PersistedState;
    needsSave: boolean;
    contentHash: string;
    statSig: string | null;
  } {
    const fd = fs.openSync(filePath, "r");
    let raw: string;
    let statSig: string | null = null;
    try {
      statSig = formatStatSig(fs.fstatSync(fd));
      raw = fs.readFileSync(fd, "utf8");
    } finally {
      fs.closeSync(fd);
    }
    const parsed = this.parseRawState(raw);
    return {
      ...parsed,
      statSig,
    };
  }

  private recordKnownDiskState(
    revision: number,
    statSig: string | null,
    contentHash: string | null,
  ): void {
    this.lastKnownRevision = Math.max(0, revision);
    this.lastKnownStatSig = statSig;
    this.lastKnownContentHash = contentHash;
    this.hasSyncedWithDisk = true;
  }

  private withStateFileLock<T>(fn: () => T): T {
    const token = `${this.writerId}:${crypto.randomUUID().slice(0, 8)}`;
    const payload = JSON.stringify({
      pid: process.pid,
      token,
      createdAt: Date.now(),
    });
    const deadline = Date.now() + STATE_LOCK_MAX_WAIT_MS;
    let locked = false;

    while (Date.now() <= deadline) {
      try {
        const fd = fs.openSync(this.lockFile, "wx", 0o600);
        try {
          fs.writeFileSync(fd, payload, "utf8");
        } finally {
          fs.closeSync(fd);
        }
        locked = true;
        break;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (code !== "EEXIST") {
          break;
        }
        // Check whether existing lock is stale (dead PID or expired)
        let shouldRemoveStale = false;
        try {
          const raw = fs.readFileSync(this.lockFile, "utf8");
          const parsed = JSON.parse(raw) as { pid?: number; createdAt?: number };
          const pidDead =
            typeof parsed.pid === "number" &&
            parsed.pid !== process.pid &&
            !defaultIsProcessAlive(parsed.pid);
          const expired =
            typeof parsed.createdAt === "number" &&
            Date.now() - parsed.createdAt > STATE_LOCK_STALE_MS;
          if (pidDead || expired) {
            shouldRemoveStale = true;
          }
        } catch {
          try {
            const stat = fs.statSync(this.lockFile);
            if (Date.now() - stat.mtimeMs > STATE_LOCK_STALE_MS) {
              shouldRemoveStale = true;
            }
          } catch {
            // Lock already disappeared
            continue;
          }
        }

        if (shouldRemoveStale) {
          try {
            fs.unlinkSync(this.lockFile);
          } catch {
            // ignore race
          }
          continue;
        }

        sleepSync(STATE_LOCK_POLL_MS);
      }
    }

    try {
      return fn();
    } finally {
      if (locked) {
        try {
          const raw = fs.readFileSync(this.lockFile, "utf8");
          if (raw.includes(token)) {
            fs.unlinkSync(this.lockFile);
          }
        } catch {
          // ignore cleanup error
        }
      }
    }
  }

  /**
   * Fast O(1) stat check indicating whether `state.json` on disk differs from
   * the version last loaded or written by this `StateStore` instance.
   */
  public hasExternalChange(): boolean {
    const currentSig = readFileStatSig(this.stateFile);
    if (!this.hasSyncedWithDisk) {
      return currentSig !== null;
    }
    return currentSig !== this.lastKnownStatSig;
  }

  /**
   * Reads `state.json` if and only if another writer modified it since our last
   * `load()` or `save()`. Returns `null` on the hot path when unchanged.
   */
  public loadIfExternallyChanged(): PersistedState | null {
    const currentSig = readFileStatSig(this.stateFile);
    if (currentSig === null) {
      return null;
    }
    if (this.hasSyncedWithDisk && currentSig === this.lastKnownStatSig) {
      return null;
    }
    try {
      const { state, contentHash, statSig } = this.parseStateFile(this.stateFile);
      if (this.hasSyncedWithDisk && contentHash === this.lastKnownContentHash) {
        this.lastKnownStatSig = statSig;
        return null;
      }
      this.recordKnownDiskState(state.stateRevision ?? 0, statSig, contentHash);
      return state;
    } catch {
      return null;
    }
  }

  load(): PersistedState {
    try {
      const { state, needsSave, contentHash, statSig } = this.parseStateFile(this.stateFile);
      this.recordKnownDiskState(state.stateRevision ?? 0, statSig, contentHash);
      if (needsSave) {
        return this.save(state).state;
      }
      return state;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code !== "ENOENT") {
        // Preserve the unreadable state file before falling back to backup so user history is never silently lost
        try {
          const corruptPath = `${this.stateFile}.corrupt.${Date.now()}`;
          fs.copyFileSync(this.stateFile, corruptPath);
        } catch {
          // best-effort backup of corrupted file
        }
      }
    }

    try {
      const { state } = this.parseStateFile(this.backupStateFile);
      this.recordKnownDiskState(state.stateRevision ?? 0, null, null);
      return this.save(state).state;
    } catch {
      // fall through to default state
    }

    this.recordKnownDiskState(0, null, null);
    return {
      ...DEFAULT_STATE,
      remoteAccessToken: generateRemoteAccessToken(),
    };
  }

  save(state: PersistedState): SaveStateResult {
    this.writeGeneration += 1;
    return this.withStateFileLock(() => {
      let stateToWrite: PersistedState = state;
      let mergedExternalChanges = false;
      let baseRevision = this.lastKnownRevision;
      let diskHasValidPrimary = false;

      const currentDiskSig = readFileStatSig(this.stateFile);
      if (currentDiskSig !== null) {
        const statDiffers = !this.hasSyncedWithDisk || currentDiskSig !== this.lastKnownStatSig;
        if (statDiffers) {
          try {
            const diskParsed = this.parseStateFile(this.stateFile);
            diskHasValidPrimary = true;
            const diskRev = diskParsed.state.stateRevision ?? 0;
            const diskWriterId = diskParsed.state.stateWriterId;
            const contentChanged = diskParsed.contentHash !== this.lastKnownContentHash;
            const isExternal =
              contentChanged &&
              (!this.hasSyncedWithDisk ||
                diskWriterId !== this.writerId ||
                diskRev > this.lastKnownRevision);

            if (isExternal) {
              const diskUpdatedMs = parseIsoMs(diskParsed.state.stateUpdatedAt);
              const incomingUpdatedMs = parseIsoMs(state.stateUpdatedAt);
              const preferDiskScalars =
                diskRev > this.lastKnownRevision ||
                (diskWriterId !== undefined &&
                  diskWriterId !== this.writerId &&
                  diskUpdatedMs > incomingUpdatedMs);

              stateToWrite = mergePersistedStates(diskParsed.state, state, {
                preferDiskScalars,
              });
              mergedExternalChanges = true;
              baseRevision = Math.max(this.lastKnownRevision, diskRev);
            } else {
              baseRevision = Math.max(this.lastKnownRevision, diskRev);
            }
          } catch {
            // Existing state.json on disk is corrupted; do not overwrite state.json.bak with corrupted data
            diskHasValidPrimary = false;
          }
        } else {
          diskHasValidPrimary = true;
        }
      }

      const nextRevision =
        Math.max(
          baseRevision,
          typeof stateToWrite.stateRevision === "number" ? stateToWrite.stateRevision : 0,
        ) + 1;

      const finalState: PersistedState = {
        ...stateToWrite,
        stateRevision: nextRevision,
        stateUpdatedAt: new Date().toISOString(),
        stateWriterId: this.writerId,
      };

      const tmp = `${this.stateFile}.${process.pid}.${crypto.randomUUID()}.tmp`;
      const diskPayload = this.buildDiskSerializableState(finalState);
      const serializedBuf = Buffer.from(JSON.stringify(diskPayload), "utf8");
      const contentHash = sha256(serializedBuf);

      try {
        const fd = fs.openSync(tmp, "w", 0o600);
        try {
          fs.writeFileSync(fd, serializedBuf);
          try {
            fs.fsyncSync(fd);
          } catch {
            // best-effort fsync
          }
        } finally {
          fs.closeSync(fd);
        }

        if (diskHasValidPrimary) {
          try {
            fs.copyFileSync(this.stateFile, this.backupStateFile);
          } catch {
            // best-effort backup of previous valid state
          }
        }
        let renameErr: unknown = null;
        for (let attempt = 0; attempt < 4; attempt += 1) {
          try {
            fs.renameSync(tmp, this.stateFile);
            renameErr = null;
            break;
          } catch (err) {
            const code = (err as NodeJS.ErrnoException | null)?.code;
            renameErr = err;
            if (
              process.platform === "win32" &&
              (code === "EPERM" || code === "EACCES" || code === "EBUSY") &&
              attempt < 3
            ) {
              sleepSync(20 * (attempt + 1));
              continue;
            }
            break;
          }
        }
        if (renameErr) {
          throw renameErr;
        }

        const nextStatSig = readFileStatSig(this.stateFile);
        this.recordKnownDiskState(nextRevision, nextStatSig, contentHash);
        return {
          ok: true,
          state: finalState,
          revision: nextRevision,
          mergedExternalChanges,
        };
      } catch (err) {
        try {
          fs.unlinkSync(tmp);
        } catch {
          // ignore cleanup errors
        }
        return {
          ok: false,
          state: finalState,
          revision: this.lastKnownRevision,
          mergedExternalChanges,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    });
  }

  private async withStateFileLockAsync<T>(fn: () => Promise<T>): Promise<T> {
    const token = `${this.writerId}:${crypto.randomUUID().slice(0, 8)}`;
    const payload = JSON.stringify({
      pid: process.pid,
      token,
      createdAt: Date.now(),
    });
    const deadline = Date.now() + STATE_LOCK_MAX_WAIT_MS;
    let locked = false;

    while (Date.now() <= deadline) {
      try {
        const fh = await fsp.open(this.lockFile, "wx", 0o600);
        try {
          await fh.writeFile(payload, "utf8");
        } finally {
          await fh.close();
        }
        locked = true;
        break;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (code !== "EEXIST") {
          break;
        }
        let shouldRemoveStale = false;
        try {
          const raw = await fsp.readFile(this.lockFile, "utf8");
          const parsed = JSON.parse(raw) as { pid?: number; createdAt?: number };
          const pidDead =
            typeof parsed.pid === "number" &&
            parsed.pid !== process.pid &&
            !defaultIsProcessAlive(parsed.pid);
          const expired =
            typeof parsed.createdAt === "number" &&
            Date.now() - parsed.createdAt > STATE_LOCK_STALE_MS;
          if (pidDead || expired) {
            shouldRemoveStale = true;
          }
        } catch {
          try {
            const stat = await fsp.stat(this.lockFile);
            if (Date.now() - stat.mtimeMs > STATE_LOCK_STALE_MS) {
              shouldRemoveStale = true;
            }
          } catch {
            continue;
          }
        }

        if (shouldRemoveStale) {
          await fsp.unlink(this.lockFile).catch(() => {});
          continue;
        }

        await new Promise((r) => setTimeout(r, STATE_LOCK_POLL_MS));
      }
    }

    try {
      return await fn();
    } finally {
      if (locked) {
        try {
          const raw = await fsp.readFile(this.lockFile, "utf8");
          if (raw.includes(token)) {
            await fsp.unlink(this.lockFile);
          }
        } catch {
          // ignore cleanup error
        }
      }
    }
  }

  /**
   * Non-blocking asynchronous atomic state persistence using `fs.promises`.
   * Serialized per `StateStore` instance and guarded by `writeGeneration` so a newer
   * synchronous `save()` (e.g. during shutdown) can never be overwritten by an older async write.
   */
  public saveAsync(state: PersistedState): Promise<SaveStateResult> {
    this.pendingAsyncSaves += 1;
    const run = async (): Promise<SaveStateResult> => {
      try {
        const myGen = ++this.writeGeneration;
        return await this.withStateFileLockAsync(async () => {
        if (myGen !== this.writeGeneration) {
          return {
            ok: true,
            state,
            revision: this.lastKnownRevision,
            mergedExternalChanges: false,
          };
        }

        let stateToWrite: PersistedState = state;
        let mergedExternalChanges = false;
        let baseRevision = this.lastKnownRevision;
        let diskHasValidPrimary = false;

        let currentDiskSig: string | null = null;
        try {
          currentDiskSig = formatStatSig(await fsp.stat(this.stateFile));
        } catch {
          currentDiskSig = null;
        }

        if (currentDiskSig !== null) {
          const statDiffers = !this.hasSyncedWithDisk || currentDiskSig !== this.lastKnownStatSig;
          if (statDiffers) {
            try {
              const raw = await fsp.readFile(this.stateFile, "utf8");
              const diskParsed = this.parseRawState(raw);
              diskHasValidPrimary = true;
              const diskRev = diskParsed.state.stateRevision ?? 0;
              const diskWriterId = diskParsed.state.stateWriterId;
              const contentChanged = diskParsed.contentHash !== this.lastKnownContentHash;
              const isExternal =
                contentChanged &&
                (!this.hasSyncedWithDisk ||
                  diskWriterId !== this.writerId ||
                  diskRev > this.lastKnownRevision);

              if (isExternal) {
                const diskUpdatedMs = parseIsoMs(diskParsed.state.stateUpdatedAt);
                const incomingUpdatedMs = parseIsoMs(state.stateUpdatedAt);
                const preferDiskScalars =
                  diskRev > this.lastKnownRevision ||
                  (diskWriterId !== undefined &&
                    diskWriterId !== this.writerId &&
                    diskUpdatedMs > incomingUpdatedMs);

                stateToWrite = mergePersistedStates(diskParsed.state, state, {
                  preferDiskScalars,
                });
                mergedExternalChanges = true;
                baseRevision = Math.max(this.lastKnownRevision, diskRev);
              } else {
                baseRevision = Math.max(this.lastKnownRevision, diskRev);
              }
            } catch {
              diskHasValidPrimary = false;
            }
          } else {
            diskHasValidPrimary = true;
          }
        }

        // Persist any new completed-task archives asynchronously before writing state.json
        for (const task of stateToWrite.tasks) {
          if (hasHeavyCompletedTaskDetails(task)) {
            await this.saveTaskArchiveAsync(task);
          }
        }

        if (myGen !== this.writeGeneration) {
          return {
            ok: true,
            state: stateToWrite,
            revision: this.lastKnownRevision,
            mergedExternalChanges: false,
          };
        }

        const nextRevision =
          Math.max(
            baseRevision,
            typeof stateToWrite.stateRevision === "number" ? stateToWrite.stateRevision : 0,
          ) + 1;

        const finalState: PersistedState = {
          ...stateToWrite,
          stateRevision: nextRevision,
          stateUpdatedAt: new Date().toISOString(),
          stateWriterId: this.writerId,
        };

        const tmp = `${this.stateFile}.${process.pid}.${crypto.randomUUID()}.tmp`;
        const diskPayload = this.buildDiskSerializableState(finalState, { skipArchiveWrite: true });
        const serializedBuf = Buffer.from(JSON.stringify(diskPayload), "utf8");
        const contentHash = sha256(serializedBuf);

        try {
          const fh = await fsp.open(tmp, "w", 0o600);
          try {
            await fh.writeFile(serializedBuf);
            await fh.datasync().catch(() => {});
          } finally {
            await fh.close();
          }

          if (myGen !== this.writeGeneration) {
            await fsp.unlink(tmp).catch(() => {});
            return {
              ok: true,
              state: finalState,
              revision: this.lastKnownRevision,
              mergedExternalChanges: false,
            };
          }

          if (diskHasValidPrimary) {
            await fsp.copyFile(this.stateFile, this.backupStateFile).catch(() => {});
          }

          let renameErr: unknown = null;
          for (let attempt = 0; attempt < 4; attempt += 1) {
            try {
              await fsp.rename(tmp, this.stateFile);
              renameErr = null;
              break;
            } catch (err) {
              const code = (err as NodeJS.ErrnoException | null)?.code;
              renameErr = err;
              if (
                process.platform === "win32" &&
                (code === "EPERM" || code === "EACCES" || code === "EBUSY") &&
                attempt < 3
              ) {
                await new Promise((r) => setTimeout(r, 20 * (attempt + 1)));
                continue;
              }
              break;
            }
          }
          if (renameErr) {
            throw renameErr;
          }

          let nextStatSig: string | null = null;
          try {
            nextStatSig = formatStatSig(await fsp.stat(this.stateFile));
          } catch {
            nextStatSig = null;
          }
          this.recordKnownDiskState(nextRevision, nextStatSig, contentHash);
          return {
            ok: true,
            state: finalState,
            revision: nextRevision,
            mergedExternalChanges,
          };
        } catch (err) {
          await fsp.unlink(tmp).catch(() => {});
          return {
            ok: false,
            state: finalState,
            revision: this.lastKnownRevision,
            mergedExternalChanges,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      });
      } finally {
        this.pendingAsyncSaves = Math.max(0, this.pendingAsyncSaves - 1);
      }
    };

    const queued = this.asyncSaveQueue.then(run, run);
    this.asyncSaveQueue = queued.then(
      () => {},
      () => {},
    );
    return queued;
  }

  public hasPendingAsyncSave(): boolean {
    return this.pendingAsyncSaves > 0;
  }

  public async flushAsyncSaves(): Promise<void> {
    while (this.pendingAsyncSaves > 0) {
      await this.asyncSaveQueue;
    }
    await this.asyncSaveQueue;
  }

  savePngBuffer(buffer: Buffer, prefix = "capture"): { imagePath: string; imageDataUrl: string } {
    return this.saveImageBuffer(buffer, "image/png", prefix);
  }

  saveImageBuffer(
    buffer: Buffer,
    mimeType = "image/png",
    prefix = "capture",
  ): { imagePath: string; imageDataUrl: string } {
    const normalized = mimeType.trim().toLowerCase();
    const { ext, canonicalMime } =
      normalized === "image/jpeg" || normalized === "image/jpg"
        ? { ext: ".jpg", canonicalMime: "image/jpeg" }
        : normalized === "image/webp"
          ? { ext: ".webp", canonicalMime: "image/webp" }
          : normalized === "image/gif"
            ? { ext: ".gif", canonicalMime: "image/gif" }
            : { ext: ".png", canonicalMime: "image/png" };
    const name = `${prefix}-${crypto.randomUUID().slice(0, 8)}${ext}`;
    const imagePath = path.join(this.attachmentsDir, name);
    fs.writeFileSync(imagePath, buffer);
    const imageDataUrl = `data:${canonicalMime};base64,${buffer.toString("base64")}`;
    return { imagePath, imageDataUrl };
  }

  imageFileToDataUrl(filePath: string): string | undefined {
    try {
      const ext = path.extname(filePath).toLowerCase();
      const mime =
        ext === ".jpg" || ext === ".jpeg"
          ? "image/jpeg"
          : ext === ".webp"
            ? "image/webp"
            : ext === ".gif"
              ? "image/gif"
              : "image/png";
      const buf = fs.readFileSync(filePath);
      return `data:${mime};base64,${buf.toString("base64")}`;
    } catch {
      return undefined;
    }
  }
}
