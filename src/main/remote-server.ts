import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import zlib from "node:zlib";
import {
  getMimeTypeForImagePath,
  inspectLocalImageFile,
  MAX_IMAGE_FILE_BYTES,
  type LocalImageErrorCode,
} from "./image-viewer.js";
import { sanitizeProgressMessages } from "../shared/worker-output.js";
import {
  ensureCompatMp4ForVideo,
  inspectLocalVideoFile,
  parseHttpByteRange,
  shouldAutoTranscodeVideoForUserAgent,
  type LocalVideoErrorCode,
} from "./media-viewer.js";
import {
  inspectAndReadRemoteFile,
  inspectRemoteRawAsset,
  inspectRemoteRawFile,
  type RemoteFileContentMode,
  type RemoteFileErrorCode,
} from "./remote-file-viewer.js";
import {
  MEDIA_COOKIE_NAME,
  PROXY_AUTH_COOKIE_NAME,
  PROXY_ROUTE_PREFIX,
  PROXY_TARGET_COOKIE_NAME,
  buildLocalProxyPathForUrl,
  extractProxyTargetFromReferer,
  isStrictLoopbackHost,
  parseCookieHeader,
  parseProxyTargetCookieValue,
  parseProxyTargetFromPath,
  proxyHttpToLoopback,
  proxyWebSocketToLoopback,
  rewriteProxiedHtml,
  rewriteProxyRedirectLocation,
  serializeProxyTargetCookieValue,
  type LoopbackProxyTarget,
} from "./local-proxy.js";
import {
  RemoteTerminalService,
  type RemoteTerminalServiceOptions,
} from "./remote-terminal.js";
import { RemoteWebSocketConnection, writeHttpUpgradeError } from "./remote-websocket.js";
import {
  buildConductorConnectUri,
  buildConductorLinkUri,
  normalizeClientMessageId,
  parseConductorConnectUri,
} from "../shared/remote-access.js";
import { formatAgentProviderLabel } from "../shared/provider-labels.js";
import { parseAndValidateModelSettingsUpdate } from "./controller/settings-ops.js";
import {
  getMobileFallbackHtmlBuffer,
  renderMobileFallbackHtml,
} from "./remote/mobile-web-ui.js";
import {
  buildRemoteAccessUrls,
  detectLanIpv4FromInterfaces,
  detectTailscaleIpv4FromInterfaces,
  detectTailscaleNetwork,
  detectTailscaleNetworkAsync,
  discoverTailnetPeersFromCli,
  discoverTailnetPeersFromCliAsync,
  isTailscaleIpv4,
  type DiscoveredTailnetPeerRaw,
  type RemoteAccessUrls,
  type TailscaleNetworkInfo,
} from "./remote/network-discovery.js";
import type {
  AgentProvider,
  AgentTask,
  AgentTaskStatus,
  AppSnapshot,
  ChatAttachment,
  ConvertInboxItemToTaskOptions,
  ConvertInboxItemToTaskResult,
  ExplicitMentionTarget,
  InboxFilterCriteria,
  InboxItem,
  LandTaskResult,
  ModelOption,
  ProviderStatus,
  RemoteAccessStatus,
  ScheduledJob,
  ScheduledJobMutationResult,
  ScheduledJobRunResult,
  ScheduledJobUpsertInput,
  SendMessagePayload,
  SyncTaskLandStatusOptions,
  SyncTaskLandStatusResult,
  TaskStatusUpdateOptions,
  TaskStatusUpdateResult,
  TaskWorktreeStatus,
  UpdateInboxItemPatch,
  UpsertInboxItemInput,
  UpsertInboxItemResult,
} from "../shared/types.js";

export {
  buildConductorConnectUri,
  buildConductorLinkUri,
  buildLocalProxyPathForUrl,
  buildRemoteAccessUrls,
  detectLanIpv4FromInterfaces,
  detectTailscaleIpv4FromInterfaces,
  detectTailscaleNetwork,
  detectTailscaleNetworkAsync,
  discoverTailnetPeersFromCli,
  discoverTailnetPeersFromCliAsync,
  getMobileFallbackHtmlBuffer,
  isStrictLoopbackHost,
  isTailscaleIpv4,
  parseConductorConnectUri,
  parseProxyTargetFromPath,
  renderMobileFallbackHtml,
  rewriteProxiedHtml,
  rewriteProxyRedirectLocation,
  type DiscoveredTailnetPeerRaw,
  type RemoteAccessUrls,
  type TailscaleNetworkInfo,
};

export const DEFAULT_REMOTE_ACCESS_PORT = 4789;
const MAX_JSON_BODY_BYTES = 25 * 1024 * 1024; // 25 MiB (supports multi-image base64 uploads)
const MAX_REMOTE_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MiB decoded per image
const MAX_REMOTE_ATTACHMENTS = 10;
const MAX_COMPLETED_CLIENT_MESSAGE_IDS = 1_000;
const SSE_HEARTBEAT_INTERVAL_MS = 15_000;
const DEFAULT_SSE_THROTTLE_MS = 200;
const SSE_MAX_BACKPRESSURE_BYTES = 512 * 1024; // 512 KiB
const REMOTE_TASK_OUTPUT_MAX_CHARS = 3_000;
const REMOTE_TASK_ACTIVITY_TITLE_MAX_CHARS = 140;
const REMOTE_TASK_ACTIVITY_DETAIL_MAX_CHARS = 200;
const REMOTE_TOOL_DETAIL_MAX_CHARS = 300;
const REMOTE_REASONING_MAX_CHARS = 4_000;
const REMOTE_MODEL_DESCRIPTION_MAX_CHARS = 160;
const GZIP_MIN_BYTES = 1_024;
const SERVER_KEEP_ALIVE_TIMEOUT_MS = 65_000;
const SERVER_HEADERS_TIMEOUT_MS = 70_000;

const REMOTE_PROVIDER_IDS: readonly AgentProvider[] = ["codex", "agy", "claude"];

const VALID_TASK_STATUSES: ReadonlySet<AgentTaskStatus> = new Set([
  "queued",
  "running",
  "needs_input",
  "needs_review",
  "done",
  "failed",
]);

export interface RemoteBridgeController {
  getSnapshot(): AppSnapshot;
  syncExternalState?(): boolean;
  findMessageByClientId?(clientMessageId: string): { chatSessionId: string; userMessageId: string } | null;
  sendMessage(payload: SendMessagePayload): Promise<void>;
  stopMessage(messageId: string): Promise<void>;
  stopAllResponders(): Promise<void>;
  startFreshChat(): Promise<void>;
  selectChatSession?(sessionId: string): Promise<boolean | void>;
  deleteChatSession?(sessionId: string): void;
  setChatProvider?(provider: AgentProvider): void;
  setWorkerProvider?(provider: AgentProvider): void;
  setChatModel?(model: string, effort?: string): void;
  setWorkerModel?(model: string, effort?: string): void;
  saveRemoteImageAttachment?(args: {
    buffer: Buffer;
    mimeType: string;
    label?: string;
  }): { imagePath: string; imageDataUrl: string };
  getAttachmentImage?(attachmentId: string): { buffer: Buffer; mimeType: string } | null;
  updateTaskStatus(
    taskId: string,
    status: AgentTaskStatus,
    options?: TaskStatusUpdateOptions,
  ): TaskStatusUpdateResult;
  stopTaskWorker(taskId: string): Promise<void>;
  deleteTask?(taskId: string): void;
  getTaskDetail?(taskId: string): AgentTask | null;
  getTaskDetailAsync?(taskId: string): Promise<AgentTask | null>;
  landTask(taskId: string, options?: { createPr?: boolean }): Promise<LandTaskResult>;
  syncTaskLandStatus?(taskId: string, options?: SyncTaskLandStatusOptions): SyncTaskLandStatusResult;
  getTaskGitStatus(taskId: string): string | null;
  getTaskGitStatusAsync?(taskId: string): Promise<string | null>;
  getTaskWorktreeStatus(taskId: string): TaskWorktreeStatus | null;
  getTaskWorktreeStatusAsync?(taskId: string): Promise<TaskWorktreeStatus | null>;
  resolveDeletedWorktreePathOrUrl?(pathOrUrl: string): string;
  getSubagentDetail?(taskId: string, subagentId: string): unknown | null;
  listInboxItems?(filter?: InboxFilterCriteria): InboxItem[];
  upsertInboxItem?(input: UpsertInboxItemInput): UpsertInboxItemResult;
  updateInboxItem?(itemId: string, patch: UpdateInboxItemPatch): UpsertInboxItemResult;
  deleteInboxItem?(itemId: string): { ok: boolean; error?: string };
  convertInboxItemToTask?(
    itemId: string,
    options?: ConvertInboxItemToTaskOptions,
  ): Promise<ConvertInboxItemToTaskResult>;
  listScheduledJobs?(): ScheduledJob[];
  upsertScheduledJob?(input: ScheduledJobUpsertInput): ScheduledJobMutationResult;
  deleteScheduledJob?(jobId: string): { ok: boolean; error?: string };
  toggleScheduledJob?(jobId: string, enabled: boolean): ScheduledJobMutationResult;
  runScheduledJobNow?(jobId: string): ScheduledJobRunResult;
  cancelScheduledJob?(jobId: string): { ok: boolean; error?: string };
}

export interface RemoteBridgeServerOptions {
  port?: number;
  host?: string;
  token?: string;
  detectNetwork?: () => TailscaleNetworkInfo;
  onClientsChanged?: (count: number) => void;
  sseThrottleMs?: number;
  sseHeartbeatIntervalMs?: number;
  terminal?: RemoteTerminalServiceOptions;
}

export function generateRemoteAccessToken(): string {
  return crypto.randomBytes(24).toString("hex");
}

export function normalizeRemoteAccessPort(
  value: unknown,
  fallback = DEFAULT_REMOTE_ACCESS_PORT,
): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
    return parsed;
  }
  return fallback;
}

function timingSafeTokenEquals(expected: string, actual: string | null | undefined): boolean {
  if (!expected || !actual) return false;
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(actual, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function resolveTaskByIdOrCode(tasks: AgentTask[], idOrCode: string): AgentTask | undefined {
  const exact = tasks.find((t) => t.id === idOrCode);
  if (exact) return exact;
  const match = /^t(\d+)$/i.exec(idOrCode.trim());
  if (match) {
    const num = Number(match[1]);
    return tasks.find((t) => t.taskNumber === num);
  }
  return undefined;
}

function sanitizeMentions(raw: unknown): ExplicitMentionTarget[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ExplicitMentionTarget[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (rec.kind === "project") {
      out.push({
        kind: "project",
        projectId: typeof rec.projectId === "string" ? rec.projectId : null,
        ...(typeof rec.projectName === "string" ? { projectName: rec.projectName } : {}),
        ...(typeof rec.projectPath === "string" || rec.projectPath === null
          ? { projectPath: rec.projectPath as string | null }
          : {}),
        ...(typeof rec.projectColorHex === "string"
          ? { projectColorHex: rec.projectColorHex }
          : {}),
      });
    } else if (rec.kind === "task" && typeof rec.taskId === "string" && rec.taskId.trim()) {
      out.push({
        kind: "task",
        taskId: rec.taskId.trim(),
        ...(typeof rec.taskNumber === "number" ? { taskNumber: rec.taskNumber } : {}),
        ...(typeof rec.taskTitle === "string" ? { taskTitle: rec.taskTitle } : {}),
        ...(typeof rec.taskStatus === "string" &&
        VALID_TASK_STATUSES.has(rec.taskStatus as AgentTaskStatus)
          ? { taskStatus: rec.taskStatus as AgentTaskStatus }
          : {}),
        ...(typeof rec.projectId === "string" || rec.projectId === null
          ? { projectId: rec.projectId as string | null }
          : {}),
        ...(typeof rec.projectName === "string" ? { projectName: rec.projectName } : {}),
        ...(typeof rec.projectPath === "string" || rec.projectPath === null
          ? { projectPath: rec.projectPath as string | null }
          : {}),
        ...(typeof rec.projectColorHex === "string"
          ? { projectColorHex: rec.projectColorHex }
          : {}),
      });
    }
  }
  return out;
}

const IMAGE_DATA_URL_RE = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i;

export function parseImageDataUrl(
  dataUrl: string,
  maxBytes = MAX_REMOTE_IMAGE_BYTES,
): { ok: true; mimeType: string; buffer: Buffer } | { ok: false; error: string } {
  const trimmed = dataUrl.trim();
  const match = IMAGE_DATA_URL_RE.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      error: "Invalid imageDataUrl format (expected base64 png/jpeg/webp/gif data URL)",
    };
  }
  const rawMime = match[1].toLowerCase();
  const mimeType = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
  const cleanedBase64 = match[2].replace(/\s+/g, "");
  if (!cleanedBase64) {
    return { ok: false, error: "Empty image payload" };
  }
  const buffer = Buffer.from(cleanedBase64, "base64");
  if (buffer.length === 0) {
    return { ok: false, error: "Empty image payload" };
  }
  if (buffer.length > maxBytes) {
    return {
      ok: false,
      error: `Image attachment exceeds size limit (${Math.round(maxBytes / (1024 * 1024))}MB)`,
    };
  }
  return { ok: true, mimeType, buffer };
}

function readAttachmentImageFromSnapshot(
  snapshot: AppSnapshot,
  attachmentId: string,
): { buffer: Buffer; mimeType: string } | null {
  for (let i = snapshot.messages.length - 1; i >= 0; i -= 1) {
    const msg = snapshot.messages[i];
    const att = (msg.attachments ?? []).find((a) => a.id === attachmentId && a.kind === "image");
    if (!att) continue;
    if (att.imagePath) {
      const mimeType = getMimeTypeForImagePath(att.imagePath);
      if (mimeType) {
        try {
          const stat = fs.statSync(att.imagePath);
          if (stat.isFile() && stat.size <= MAX_IMAGE_FILE_BYTES) {
            return { buffer: fs.readFileSync(att.imagePath), mimeType };
          }
        } catch {
          // fall back to imageDataUrl if present
        }
      }
    }
    if (att.imageDataUrl) {
      const parsed = parseImageDataUrl(att.imageDataUrl, MAX_IMAGE_FILE_BYTES);
      if (parsed.ok) {
        return { buffer: parsed.buffer, mimeType: parsed.mimeType };
      }
    }
    return null;
  }
  return null;
}

function sanitizeAttachments(
  raw: unknown,
  saveImage?: RemoteBridgeController["saveRemoteImageAttachment"],
): { ok: true; attachments: ChatAttachment[] } | { ok: false; status: number; error: string } {
  if (!Array.isArray(raw)) return { ok: true, attachments: [] };
  if (raw.length > MAX_REMOTE_ATTACHMENTS) {
    return {
      ok: false,
      status: 400,
      error: `Too many attachments (max ${MAX_REMOTE_ATTACHMENTS})`,
    };
  }
  const validKinds = new Set([
    "image",
    "browserElement",
    "browserURL",
    "taskRef",
    "consoleErrors",
    "inboxItem",
  ]);
  const out: ChatAttachment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const kind = typeof rec.kind === "string" && validKinds.has(rec.kind) ? rec.kind : null;
    if (!kind) continue;
    const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : crypto.randomUUID();
    const label =
      typeof rec.label === "string" && rec.label.trim() ? rec.label.trim() : kind;

    if (kind === "image") {
      if (typeof rec.imageDataUrl !== "string" || !rec.imageDataUrl.trim()) {
        return {
          ok: false,
          status: 400,
          error: "Image attachment requires imageDataUrl",
        };
      }
      const parsed = parseImageDataUrl(rec.imageDataUrl);
      if (!parsed.ok) {
        return {
          ok: false,
          status: parsed.error.includes("exceeds size limit") ? 413 : 400,
          error: parsed.error,
        };
      }
      const saved = saveImage?.({
        buffer: parsed.buffer,
        mimeType: parsed.mimeType,
        label,
      });
      const normalizedDataUrl =
        saved?.imageDataUrl ??
        `data:${parsed.mimeType};base64,${parsed.buffer.toString("base64")}`;
      out.push({
        id,
        kind: "image",
        label,
        ...(saved?.imagePath ? { imagePath: saved.imagePath } : {}),
        imageDataUrl: normalizedDataUrl,
        ...(typeof rec.metadataText === "string" ? { metadataText: rec.metadataText } : {}),
      });
      continue;
    }

    out.push({
      id,
      kind: kind as ChatAttachment["kind"],
      label,
      ...(typeof rec.url === "string" ? { url: rec.url } : {}),
      ...(typeof rec.metadataText === "string" ? { metadataText: rec.metadataText } : {}),
      ...(typeof rec.inboxItemId === "string" && rec.inboxItemId.trim()
        ? { inboxItemId: rec.inboxItemId.trim() }
        : {}),
      ...(typeof rec.inboxSource === "string" && rec.inboxSource.trim()
        ? { inboxSource: rec.inboxSource.trim() }
        : {}),
      ...(rec.inboxPriority === "high" ||
      rec.inboxPriority === "medium" ||
      rec.inboxPriority === "low"
        ? { inboxPriority: rec.inboxPriority }
        : {}),
    });
  }
  return { ok: true, attachments: out };
}

export function buildRemoteProviders(
  providers?: Partial<Record<AgentProvider, ProviderStatus>> | null,
): Record<AgentProvider, ProviderStatus> {
  const out = {} as Record<AgentProvider, ProviderStatus>;
  for (const pid of REMOTE_PROVIDER_IDS) {
    const raw = providers?.[pid];
    const rawModels = Array.isArray(raw?.models) ? raw.models : [];
    const models: ModelOption[] = rawModels.map((m) => {
      const desc = typeof m.description === "string" ? m.description.trim() : "";
      const safeDesc =
        desc.length > REMOTE_MODEL_DESCRIPTION_MAX_CHARS
          ? `${desc.slice(0, REMOTE_MODEL_DESCRIPTION_MAX_CHARS)}…`
          : desc;
      const efforts = Array.isArray(m.supportedEfforts)
        ? m.supportedEfforts.filter((e): e is string => typeof e === "string" && e.trim().length > 0)
        : [];
      return {
        id: typeof m.id === "string" && m.id ? m.id : m.model,
        model: m.model,
        displayName:
          typeof m.displayName === "string" && m.displayName.trim() ? m.displayName : m.model,
        description: safeDesc,
        supportedEfforts: efforts,
        defaultEffort: typeof m.defaultEffort === "string" ? m.defaultEffort : "",
        isDefault: Boolean(m.isDefault),
      };
    });
    out[pid] = {
      id: pid,
      label:
        typeof raw?.label === "string" && raw.label.trim()
          ? raw.label
          : formatAgentProviderLabel(pid),
      available: Boolean(raw?.available),
      detail: typeof raw?.detail === "string" ? raw.detail : "",
      models,
    };
  }
  return out;
}

export function buildRemoteModelSettings(snapshot: AppSnapshot): {
  chatProvider: AgentProvider;
  chatModel: string | null;
  chatEffort: string | null;
  workerProvider: AgentProvider;
  workerModel: string | null;
  workerEffort: string | null;
  providers: Record<AgentProvider, ProviderStatus>;
} {
  return {
    chatProvider: snapshot.chatProvider,
    chatModel: snapshot.chatModel ?? null,
    chatEffort: snapshot.chatEffort ?? null,
    workerProvider: snapshot.workerProvider,
    workerModel: snapshot.workerModel ?? null,
    workerEffort: snapshot.workerEffort ?? null,
    providers: buildRemoteProviders(snapshot.providers),
  };
}

/**
 * Projects a desktop AppSnapshot into a compact, mobile-safe payload.
 * Strips multi-MB base64 screenshot data URLs, desktop-only usage/tailnet/secret data,
 * and verbose worker histories (full task details remain available via GET /api/tasks/:id),
 * while preserving compact provider/model catalogs and right-pane browser tab metadata.
 */
export function buildRemoteSnapshot(snapshot: AppSnapshot): Record<string, unknown> {
  const tasks = (snapshot.tasks ?? []).map((t) => {
    const rawActivities = Array.isArray(t.activities) ? t.activities : [];
    const lastAct = rawActivities.length > 0 ? rawActivities[rawActivities.length - 1] : null;
    const latestActivity = lastAct
      ? {
          id: lastAct.id,
          kind: lastAct.kind,
          title:
            typeof lastAct.title === "string" &&
            lastAct.title.length > REMOTE_TASK_ACTIVITY_TITLE_MAX_CHARS
              ? `${lastAct.title.slice(0, REMOTE_TASK_ACTIVITY_TITLE_MAX_CHARS)}…`
              : lastAct.title ?? "",
          detail:
            typeof lastAct.detail === "string" && lastAct.detail.length > 0
              ? lastAct.detail.length > REMOTE_TASK_ACTIVITY_DETAIL_MAX_CHARS
                ? `${lastAct.detail.slice(0, REMOTE_TASK_ACTIVITY_DETAIL_MAX_CHARS)}…`
                : lastAct.detail
              : null,
          timestamp: lastAct.timestamp,
        }
      : null;
    const rawOutput = typeof t.latestOutput === "string" ? t.latestOutput : "";
    const rawFinalReport = typeof t.finalReport === "string" ? t.finalReport : t.finalReport;
    const rawProgress = Array.isArray(t.progressMessages) ? t.progressMessages : [];
    const projectedProgress =
      rawProgress.length > 0 ? sanitizeProgressMessages(rawProgress, 10, 600) ?? [] : [];
    return {
      id: t.id,
      taskNumber: t.taskNumber,
      title: t.title,
      summary: t.summary,
      projectId: t.projectId,
      projectName: t.projectName,
      projectPath: t.projectPath,
      status: t.status,
      ...(t.provider ? { provider: t.provider } : {}),
      currentStep: t.currentStep,
      previewURL: t.previewURL,
      latestOutput:
        rawOutput.length > REMOTE_TASK_OUTPUT_MAX_CHARS
          ? rawOutput.slice(-REMOTE_TASK_OUTPUT_MAX_CHARS)
          : rawOutput,
      ...(rawFinalReport !== undefined
        ? {
            finalReport:
              typeof rawFinalReport === "string" && rawFinalReport.length > REMOTE_TASK_OUTPUT_MAX_CHARS
                ? rawFinalReport.slice(-REMOTE_TASK_OUTPUT_MAX_CHARS)
                : rawFinalReport,
          }
        : {}),
      ...(projectedProgress.length > 0
        ? {
            progressMessages: projectedProgress,
            progressCount: rawProgress.length,
          }
        : {}),
      outputLength: rawOutput.length,
      activities: [],
      activityCount: rawActivities.length,
      ...(latestActivity ? { latestActivity } : {}),
      ...(Array.isArray(t.subagents) && t.subagents.length > 0
        ? {
            subagents: t.subagents.map((sub) => ({
              id: sub.id,
              role: sub.role,
              title: sub.title,
              status: sub.status,
              currentStep: sub.currentStep,
              provider: sub.provider,
              model: sub.model,
              startedAt: sub.startedAt ?? null,
              finishedAt: sub.finishedAt ?? null,
              activityCount: sub.activityCount,
            })),
            ...(t.subagentSummary ? { subagentSummary: t.subagentSummary } : {}),
          }
        : {}),
      ...(t.worktreePath !== undefined ? { worktreePath: t.worktreePath } : {}),
      ...(t.worktreeBranch !== undefined ? { worktreeBranch: t.worktreeBranch } : {}),
      ...(t.baseBranch !== undefined ? { baseBranch: t.baseBranch } : {}),
      ...(t.landStatus !== undefined ? { landStatus: t.landStatus } : {}),
      ...(t.landedBranch !== undefined ? { landedBranch: t.landedBranch } : {}),
      ...(t.landedCommit !== undefined ? { landedCommit: t.landedCommit } : {}),
      ...(t.prUrl !== undefined ? { prUrl: t.prUrl } : {}),
      ...(t.landError !== undefined ? { landError: t.landError } : {}),
      ...(t.conflictFiles && t.conflictFiles.length > 0 ? { conflictFiles: t.conflictFiles } : {}),
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    };
  });

  const messages = (snapshot.messages ?? []).map((m) => ({
    id: m.id,
    ...(m.clientMessageId
      ? { clientMessageId: m.clientMessageId, client_message_id: m.clientMessageId }
      : {}),
    role: m.role,
    ...(m.provider ? { provider: m.provider } : {}),
    text: m.text,
    ...(m.reasoningSummary
      ? {
          reasoningSummary:
            m.reasoningSummary.length > REMOTE_REASONING_MAX_CHARS
              ? m.reasoningSummary.slice(-REMOTE_REASONING_MAX_CHARS)
              : m.reasoningSummary,
        }
      : {}),
    attachments: (m.attachments ?? []).map((att) => ({
      id: att.id,
      kind: att.kind,
      label: att.label,
      ...(att.imagePath ? { imagePath: att.imagePath } : {}),
      ...(att.url ? { url: att.url } : {}),
    })),
    ...(m.mentions && m.mentions.length > 0 ? { mentions: m.mentions } : {}),
    ...(m.inferredMentions && m.inferredMentions.length > 0
      ? { inferredMentions: m.inferredMentions }
      : {}),
    toolChips: (m.toolChips ?? []).slice(-12).map((chip) => ({
      id: chip.id,
      ...(chip.toolName ? { toolName: chip.toolName } : {}),
      label: chip.label,
      detail:
        chip.detail && chip.detail.length > REMOTE_TOOL_DETAIL_MAX_CHARS
          ? `${chip.detail.slice(0, REMOTE_TOOL_DETAIL_MAX_CHARS)}…`
          : chip.detail,
      isCompleted: chip.isCompleted,
      isError: chip.isError,
    })),
    ...(m.relatedTaskId ? { relatedTaskId: m.relatedTaskId } : {}),
    ...(m.replyToMessageId ? { replyToMessageId: m.replyToMessageId } : {}),
    ...(m.replyToSnippet ? { replyToSnippet: m.replyToSnippet } : {}),
    ...(m.usage ? { usage: m.usage } : {}),
    isStreaming: m.isStreaming,
    createdAt: m.createdAt,
  }));

  const browserTabs = (snapshot.browserTabs ?? []).map((tab) => ({
    id: tab.id,
    title: tab.title ?? "",
    url: tab.url ?? "",
    ...(tab.projectId !== undefined ? { projectId: tab.projectId } : {}),
    isLoading: Boolean(tab.isLoading),
  }));

  return {
    ...(snapshot.snapshotEpoch ? { snapshotEpoch: snapshot.snapshotEpoch } : {}),
    ...(typeof snapshot.snapshotVersion === "number"
      ? { snapshotVersion: snapshot.snapshotVersion }
      : {}),
    projects: snapshot.projects ?? [],
    tasks,
    messages,
    activeChatSessionId: snapshot.activeChatSessionId,
    ...(snapshot.activeChatUsage ? { activeChatUsage: snapshot.activeChatUsage } : {}),
    chatSessions: snapshot.chatSessions ?? [],
    browserTabs,
    activeBrowserTabId: snapshot.activeBrowserTabId ?? null,
    isConnected: snapshot.isConnected,
    connectionStatus: snapshot.connectionStatus,
    activeResponderCount: snapshot.activeResponderCount,
    providers: buildRemoteProviders(snapshot.providers),
    chatProvider: snapshot.chatProvider,
    workerProvider: snapshot.workerProvider,
    chatModel: snapshot.chatModel,
    chatEffort: snapshot.chatEffort,
    workerModel: snapshot.workerModel,
    workerEffort: snapshot.workerEffort,
    defaultIntegrationMode: snapshot.defaultIntegrationMode,
    autoLandOnComplete: snapshot.autoLandOnComplete,
    preferredLanguage: snapshot.preferredLanguage,
    lastErrorBanner: snapshot.lastErrorBanner,
  };
}

function computeSnapshotPriorityKey(snapshot: AppSnapshot): string {
  const msgs = snapshot.messages ?? [];
  const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null;
  const taskSig = (snapshot.tasks ?? [])
    .map((t) => {
      const subSig = Array.isArray(t.subagents)
        ? t.subagents.map((s) => `${s.id}:${s.status}:${s.activityCount}`).join(",")
        : "";
      return `${t.id}:${t.status}:${t.landStatus ?? ""}:${t.title}:${Array.isArray(t.activities) ? t.activities.length : 0}:${subSig}`;
    })
    .join("|");
  const sessionSig = (snapshot.chatSessions ?? [])
    .map((s) => `${s.id}:${s.messageCount}`)
    .join("|");
  const browserSig = (snapshot.browserTabs ?? [])
    .map((tab) => `${tab.id}:${tab.title ?? ""}:${tab.url ?? ""}`)
    .join("|");
  const activeUsageSig = snapshot.activeChatUsage
    ? `${snapshot.activeChatUsage.measuredTurnCount}:${snapshot.activeChatUsage.totalTokens}:${snapshot.activeChatUsage.cachedInputTokens}:${snapshot.activeChatUsage.hasLiveUsage ? "1" : "0"}`
    : "";
  const providersSig = REMOTE_PROVIDER_IDS.map((pid) => {
    const p = snapshot.providers?.[pid];
    const modelIds = Array.isArray(p?.models) ? p.models.map((m) => m.model).join(",") : "";
    return `${pid}:${p?.available ? "1" : "0"}:${modelIds}`;
  }).join("|");
  return [
    snapshot.activeChatSessionId ?? "",
    activeUsageSig,
    String(msgs.length),
    lastMsg ? `${lastMsg.id}:${lastMsg.isStreaming ? "1" : "0"}` : "",
    String(snapshot.activeResponderCount ?? 0),
    snapshot.isConnected ? "1" : "0",
    snapshot.chatProvider ?? "",
    snapshot.chatModel ?? "",
    snapshot.chatEffort ?? "",
    snapshot.workerProvider ?? "",
    snapshot.workerModel ?? "",
    snapshot.workerEffort ?? "",
    providersSig,
    snapshot.lastErrorBanner ?? "",
    taskSig,
    sessionSig,
    snapshot.activeBrowserTabId ?? "",
    browserSig,
  ].join("\0");
}

interface SseClientState {
  res: http.ServerResponse;
  waitingDrain: boolean;
  pendingFrame: Buffer | string | null;
  pendingJson: string | null;
  lastSentJson: string | null;
  cleanup: () => void;
}

interface TerminalWsClientState {
  ws: RemoteWebSocketConnection;
  sessionId: string | null;
  projectPath: string | null;
  unsubscribe: () => void;
  cleanup: () => void;
}

interface CompletedRemoteChatSend {
  userMessageId?: string;
  chatSessionId?: string;
  completedAt: number;
}

interface RemoteChatSendOutcome {
  ok: boolean;
  status: number;
  userMessageId?: string;
  chatSessionId?: string;
  errorBody?: Record<string, unknown>;
}

/**
 * Tailscale-ready HTTP + SSE + WebSocket Remote Bridge server for Conductor.
 * Exposes authenticated JSON/SSE endpoints wired directly to ConductorController,
 * real-time PTY terminal WebSocket/HTTP APIs, plus a mobile-friendly Web UI fallback at `GET /`.
 */
export class RemoteBridgeServer {
  private readonly controller: RemoteBridgeController;
  private readonly hasCustomDetectNetwork: boolean;
  private readonly detectNetworkFn: () => TailscaleNetworkInfo;
  private readonly onClientsChanged?: (count: number) => void;
  private readonly sseThrottleMs: number;
  private readonly sseHeartbeatIntervalMs: number;
  private readonly remoteTerminal: RemoteTerminalService;

  private server: http.Server | null = null;
  private host: string;
  private configuredPort: number;
  private actualPort: number | null = null;
  private token: string;
  private lastError: string | null = null;
  private networkInfo: TailscaleNetworkInfo;
  private readonly sseClients = new Set<SseClientState>();
  private readonly terminalWsClients = new Set<TerminalWsClientState>();
  private readonly proxyWsCleanups = new Set<() => void>();
  private readonly inFlightChatSends = new Map<string, Promise<RemoteChatSendOutcome>>();
  private readonly completedChatSends = new Map<string, CompletedRemoteChatSend>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private sseThrottleTimer: NodeJS.Timeout | null = null;
  private pendingSnapshot: AppSnapshot | null = null;
  private lastPublishedAt = 0;
  private lastPublishedPriorityKey = "";

  constructor(controller: RemoteBridgeController, options: RemoteBridgeServerOptions = {}) {
    this.controller = controller;
    this.host = options.host ?? "0.0.0.0";
    this.configuredPort =
      options.port === 0 ? 0 : normalizeRemoteAccessPort(options.port, DEFAULT_REMOTE_ACCESS_PORT);
    this.token =
      options.token && options.token.trim().length > 0
        ? options.token.trim()
        : generateRemoteAccessToken();
    this.hasCustomDetectNetwork = typeof options.detectNetwork === "function";
    this.detectNetworkFn = options.detectNetwork ?? (() => detectTailscaleNetwork());
    this.onClientsChanged = options.onClientsChanged;
    this.sseThrottleMs = Math.max(0, options.sseThrottleMs ?? DEFAULT_SSE_THROTTLE_MS);
    this.sseHeartbeatIntervalMs = Math.max(
      1_000,
      options.sseHeartbeatIntervalMs ?? SSE_HEARTBEAT_INTERVAL_MS,
    );
    this.remoteTerminal = new RemoteTerminalService(options.terminal);
    this.networkInfo = options.detectNetwork
      ? this.safeDetectNetwork()
      : {
          tailscaleIp: detectTailscaleIpv4FromInterfaces(),
          magicDnsName: null,
          lanIp: detectLanIpv4FromInterfaces(),
        };
  }

  public isRunning(): boolean {
    return this.server !== null && this.actualPort !== null;
  }

  public getPort(): number {
    return this.actualPort ?? this.configuredPort;
  }

  public getToken(): string {
    return this.token;
  }

  public setToken(token: string): void {
    const trimmed = token.trim();
    if (!trimmed) return;
    this.token = trimmed;
    // Disconnect existing SSE and terminal WebSocket clients authenticated with the old token
    if (this.sseClients.size > 0) {
      for (const client of [...this.sseClients]) {
        try {
          client.res.end();
        } catch {
          // ignore
        }
        client.cleanup();
      }
      this.sseClients.clear();
      this.onClientsChanged?.(0);
    }
    this.closeAllTerminalWsClients(4001, "Token regenerated");
    this.closeAllProxyWsClients();
  }

  public refreshNetwork(): TailscaleNetworkInfo {
    this.networkInfo = this.safeDetectNetwork();
    return this.networkInfo;
  }

  public async refreshNetworkAsync(): Promise<TailscaleNetworkInfo> {
    if (this.hasCustomDetectNetwork) {
      this.networkInfo = this.safeDetectNetwork();
      return this.networkInfo;
    }
    try {
      this.networkInfo = await detectTailscaleNetworkAsync();
    } catch {
      this.networkInfo = { tailscaleIp: null, magicDnsName: null, lanIp: null };
    }
    return this.networkInfo;
  }

  public getStatus(enabled?: boolean): RemoteAccessStatus {
    const running = this.isRunning();
    const port = this.actualPort ?? this.configuredPort;
    const { tailscaleIp, magicDnsName, lanIp } = this.networkInfo;
    const { url, tailscaleUrl, magicDnsUrl, lanUrl } = buildRemoteAccessUrls(this.networkInfo, port);
    const connectUri = url && this.token ? buildConductorConnectUri(url, this.token) : null;
    const linkUri = url && this.token ? buildConductorLinkUri(url, this.token) : null;

    return {
      enabled: enabled ?? running,
      running,
      port,
      token: this.token,
      bindHost: running ? this.host : null,
      tailscaleIp,
      magicDnsName,
      lanIp,
      url,
      tailscaleUrl,
      magicDnsUrl,
      lanUrl,
      connectUri,
      linkUri,
      connectedClients: this.sseClients.size,
      error: this.lastError,
    };
  }

  public async start(config?: {
    port?: number;
    host?: string;
    token?: string;
  }): Promise<RemoteAccessStatus> {
    if (config?.token && config.token.trim()) {
      this.token = config.token.trim();
    }
    const nextPort =
      config?.port === 0
        ? 0
        : config?.port !== undefined
          ? normalizeRemoteAccessPort(config.port, DEFAULT_REMOTE_ACCESS_PORT)
          : this.configuredPort;
    const nextHost = config?.host ?? this.host;

    if (this.server && this.configuredPort === nextPort && this.host === nextHost) {
      await this.refreshNetworkAsync();
      return this.getStatus(true);
    }

    if (this.server) {
      await this.stop();
    }

    this.configuredPort = nextPort;
    this.host = nextHost;
    this.lastError = null;
    await this.refreshNetworkAsync();

    const server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    server.on("upgrade", (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });
    server.keepAliveTimeout = SERVER_KEEP_ALIVE_TIMEOUT_MS;
    server.headersTimeout = SERVER_HEADERS_TIMEOUT_MS;
    server.requestTimeout = 0;

    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(this.configuredPort, this.host, () => {
          server.off("error", reject);
          resolve();
        });
      });

      const addr = server.address() as AddressInfo | null;
      this.server = server;
      this.actualPort = addr?.port ?? this.configuredPort;
      this.lastError = null;

      server.on("error", (err: NodeJS.ErrnoException) => {
        this.lastError = this.formatServerError(err);
      });

      this.startHeartbeat();
    } catch (err) {
      try {
        server.close();
      } catch {
        // ignore
      }
      this.server = null;
      this.actualPort = null;
      this.lastError = this.formatServerError(err as NodeJS.ErrnoException);
    }

    return this.getStatus(true);
  }

  public async stop(): Promise<RemoteAccessStatus> {
    this.stopHeartbeat();
    this.clearSseThrottleTimer();
    this.pendingSnapshot = null;
    this.lastPublishedPriorityKey = "";
    this.lastPublishedAt = 0;

    const hadClients = this.sseClients.size > 0;
    for (const client of [...this.sseClients]) {
      try {
        client.res.end();
      } catch {
        // ignore
      }
      client.cleanup();
    }
    if (hadClients) {
      this.sseClients.clear();
      this.onClientsChanged?.(0);
    }
    this.closeAllTerminalWsClients(1001, "Server stopping");
    this.closeAllProxyWsClients();
    this.remoteTerminal.disposeAll();

    const srv = this.server;
    this.server = null;
    this.actualPort = null;
    this.lastError = null;

    if (srv) {
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(finish, 1_500);
        timer.unref?.();
        srv.close(() => finish());
        srv.closeIdleConnections?.();
        srv.closeAllConnections?.();
      });
    }

    return this.getStatus(false);
  }

  public hasActiveSseClients(): boolean {
    return this.sseClients.size > 0;
  }

  public publishSnapshot(snapshot: AppSnapshot): void {
    if (this.sseClients.size === 0) return;
    const priorityKey = computeSnapshotPriorityKey(snapshot);
    const now = Date.now();
    const elapsed = now - this.lastPublishedAt;

    if (
      this.sseThrottleMs === 0 ||
      priorityKey !== this.lastPublishedPriorityKey ||
      elapsed >= this.sseThrottleMs
    ) {
      this.flushSnapshotNow(snapshot, priorityKey);
      return;
    }

    this.pendingSnapshot = snapshot;
    if (!this.sseThrottleTimer) {
      const waitMs = Math.max(10, this.sseThrottleMs - elapsed);
      this.sseThrottleTimer = setTimeout(() => {
        this.sseThrottleTimer = null;
        const queued = this.pendingSnapshot;
        this.pendingSnapshot = null;
        if (queued && this.sseClients.size > 0) {
          this.flushSnapshotNow(queued, computeSnapshotPriorityKey(queued));
        }
      }, waitMs);
      this.sseThrottleTimer.unref?.();
    }
  }

  private clearSseThrottleTimer(): void {
    if (this.sseThrottleTimer) {
      clearTimeout(this.sseThrottleTimer);
      this.sseThrottleTimer = null;
    }
  }

  private flushSnapshotNow(snapshot: AppSnapshot, priorityKey: string): void {
    this.clearSseThrottleTimer();
    this.pendingSnapshot = null;
    if (this.sseClients.size === 0) return;

    const json = JSON.stringify(buildRemoteSnapshot(snapshot));
    this.lastPublishedPriorityKey = priorityKey;
    this.lastPublishedAt = Date.now();

    let frameBuffer: Buffer | null = null;
    for (const client of [...this.sseClients]) {
      if (client.waitingDrain) {
        if (client.lastSentJson === json) {
          // Socket already received this exact snapshot; drop any obsolete queued frame.
          client.pendingFrame = null;
          client.pendingJson = null;
          continue;
        }
        if (client.pendingJson === json) {
          continue;
        }
      } else if (client.lastSentJson === json) {
        continue;
      }
      if (frameBuffer === null) {
        frameBuffer = Buffer.from(`event: snapshot\ndata: ${json}\n\n`, "utf8");
      }
      this.writeSseFrame(client, frameBuffer, json);
    }
  }

  private writeSseFrame(
    client: SseClientState,
    frame: Buffer | string,
    jsonPayload: string | null,
  ): void {
    const res = client.res;
    if (res.writableEnded || res.destroyed) {
      client.cleanup();
      return;
    }
    if (res.writableLength > SSE_MAX_BACKPRESSURE_BYTES) {
      try {
        res.destroy();
      } catch {
        // ignore
      }
      client.cleanup();
      return;
    }
    if (client.waitingDrain) {
      if (jsonPayload !== null) {
        if (client.lastSentJson === jsonPayload) {
          client.pendingFrame = null;
          client.pendingJson = null;
        } else if (client.pendingJson !== jsonPayload) {
          client.pendingFrame = frame;
          client.pendingJson = jsonPayload;
        }
      }
      return;
    }
    if (jsonPayload !== null && client.lastSentJson === jsonPayload) {
      return;
    }
    try {
      const canContinue = res.write(frame);
      if (jsonPayload !== null) {
        client.lastSentJson = jsonPayload;
      }
      if (!canContinue) {
        client.waitingDrain = true;
      }
    } catch {
      client.cleanup();
    }
  }

  private safeDetectNetwork(): TailscaleNetworkInfo {
    try {
      return this.detectNetworkFn();
    } catch {
      return { tailscaleIp: null, magicDnsName: null, lanIp: null };
    }
  }

  private formatServerError(err: NodeJS.ErrnoException | Error): string {
    const code = "code" in err ? err.code : undefined;
    if (code === "EADDRINUSE") {
      return `ポート ${this.configuredPort} は既に使用中です。別のポート番号を設定してください。`;
    }
    if (code === "EACCES") {
      return `ポート ${this.configuredPort} のバインド権限がありません（1024以上のポートを推奨）。`;
    }
    return err.message || String(err);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.sseClients.size > 0) {
        for (const client of [...this.sseClients]) {
          if (client.res.writableEnded || client.res.destroyed) {
            client.cleanup();
            continue;
          }
          if (client.res.writableLength > SSE_MAX_BACKPRESSURE_BYTES) {
            try {
              client.res.destroy();
            } catch {
              // ignore
            }
            client.cleanup();
            continue;
          }
          if (client.waitingDrain) {
            // Data is already draining on the socket; skip redundant ping
            continue;
          }
          this.writeSseFrame(client, ": ping\n\n", null);
        }
      }
      if (this.terminalWsClients.size > 0) {
        for (const wsClient of [...this.terminalWsClients]) {
          if (!wsClient.ws.isOpen()) {
            wsClient.cleanup();
            continue;
          }
          if (wsClient.ws.getPendingPings() >= 3) {
            wsClient.ws.close(1001, "Ping timeout");
            wsClient.cleanup();
            continue;
          }
          wsClient.ws.sendPing();
        }
      }
    }, this.sseHeartbeatIntervalMs);
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private removeSseClient(client: SseClientState): void {
    if (this.sseClients.delete(client)) {
      if (this.sseClients.size === 0) {
        this.clearSseThrottleTimer();
        this.pendingSnapshot = null;
        this.lastPublishedPriorityKey = "";
        this.lastPublishedAt = 0;
      }
      this.onClientsChanged?.(this.sseClients.size);
    }
  }

  private recordCompletedChatSend(clientMessageId: string, record: CompletedRemoteChatSend): void {
    this.completedChatSends.delete(clientMessageId);
    this.completedChatSends.set(clientMessageId, record);
    while (this.completedChatSends.size > MAX_COMPLETED_CLIENT_MESSAGE_IDS) {
      const oldestKey = this.completedChatSends.keys().next().value;
      if (oldestKey === undefined) break;
      this.completedChatSends.delete(oldestKey);
    }
  }

  private findExistingRemoteClientMessage(
    clientMessageId: string,
  ): CompletedRemoteChatSend | null {
    const cached = this.completedChatSends.get(clientMessageId);
    if (cached) {
      this.completedChatSends.delete(clientMessageId);
      this.completedChatSends.set(clientMessageId, cached);
      return cached;
    }
    const fromController = this.controller.findMessageByClientId?.(clientMessageId);
    if (fromController) {
      const record: CompletedRemoteChatSend = {
        userMessageId: fromController.userMessageId,
        chatSessionId: fromController.chatSessionId,
        completedAt: Date.now(),
      };
      this.recordCompletedChatSend(clientMessageId, record);
      return record;
    }
    const snap = this.controller.getSnapshot();
    const fromSnap = (snap.messages ?? []).find(
      (m) => m.role === "user" && m.clientMessageId === clientMessageId,
    );
    if (fromSnap) {
      const record: CompletedRemoteChatSend = {
        userMessageId: fromSnap.id,
        chatSessionId: snap.activeChatSessionId,
        completedAt: Date.now(),
      };
      this.recordCompletedChatSend(clientMessageId, record);
      return record;
    }
    return null;
  }

  private applyCorsHeaders(res: http.ServerResponse): void {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, PATCH, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Range, If-None-Match, If-Range");
    res.setHeader(
      "Access-Control-Expose-Headers",
      "Content-Range, Accept-Ranges, Content-Length, Content-Type, ETag",
    );
  }

  private canUpdateModelSettings(): boolean {
    return Boolean(
      this.controller.setChatProvider ||
        this.controller.setWorkerProvider ||
        this.controller.setChatModel ||
        this.controller.setWorkerModel,
    );
  }

  private sendJson(
    res: http.ServerResponse,
    statusCode: number,
    payload: unknown,
    req?: http.IncomingMessage,
  ): void {
    this.applyCorsHeaders(res);
    const body = JSON.stringify(payload);
    const rawBuf = Buffer.from(body, "utf8");
    const acceptEncoding = typeof req?.headers["accept-encoding"] === "string"
      ? req.headers["accept-encoding"]
      : "";
    if (rawBuf.length >= GZIP_MIN_BYTES && /\bgzip\b/i.test(acceptEncoding)) {
      const compressed = zlib.gzipSync(rawBuf, { level: zlib.constants.Z_BEST_SPEED });
      res.writeHead(statusCode, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Encoding": "gzip",
        Vary: "Accept-Encoding",
        "Content-Length": compressed.length,
        "Cache-Control": "no-store",
      });
      res.end(compressed);
      return;
    }
    res.writeHead(statusCode, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": rawBuf.length,
      "Cache-Control": "no-store",
    });
    res.end(rawBuf);
  }

  private computeMediaCookieValue(): string {
    return crypto
      .createHmac("sha256", this.token)
      .update("conductor-remote-media-cookie-v1")
      .digest("hex");
  }

  private computeMediaSigValue(): string {
    return crypto
      .createHmac("sha256", this.token)
      .update("conductor-remote-media-sig-v1")
      .digest("hex");
  }

  private hasValidMediaSig(parsedUrl: URL): boolean {
    const sig = parsedUrl.searchParams.get("sig");
    return timingSafeTokenEquals(this.computeMediaSigValue(), sig);
  }

  private computeProxyCookieValue(): string {
    return crypto
      .createHmac("sha256", this.token)
      .update("conductor-remote-proxy-cookie-v1")
      .digest("hex");
  }

  private buildProxyAuthSetCookie(): string {
    return `${PROXY_AUTH_COOKIE_NAME}=${this.computeProxyCookieValue()}; HttpOnly; SameSite=Lax; Path=/`;
  }

  private buildProxyTargetSetCookie(target: LoopbackProxyTarget): string {
    return `${PROXY_TARGET_COOKIE_NAME}=${serializeProxyTargetCookieValue(target)}; HttpOnly; SameSite=Lax; Path=/`;
  }

  private buildClearSessionCookies(): string[] {
    return [
      `${MEDIA_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/api; Max-Age=0`,
      `${PROXY_AUTH_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`,
      `${PROXY_TARGET_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`,
    ];
  }

  private hasValidMediaCookie(req: http.IncomingMessage): boolean {
    const cookies = parseCookieHeader(req.headers.cookie);
    const val = cookies.get(MEDIA_COOKIE_NAME);
    return timingSafeTokenEquals(this.computeMediaCookieValue(), val);
  }

  private hasValidProxyCookie(req: http.IncomingMessage): boolean {
    const cookies = parseCookieHeader(req.headers.cookie);
    const val = cookies.get(PROXY_AUTH_COOKIE_NAME);
    return timingSafeTokenEquals(this.computeProxyCookieValue(), val);
  }

  private isProxyAuthorized(req: http.IncomingMessage, parsedUrl: URL): boolean {
    return (
      this.isAuthorized(req, parsedUrl, false) ||
      this.hasValidProxyCookie(req) ||
      this.hasValidMediaCookie(req)
    );
  }

  private async handleLocalProxyRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    parsedUrl: URL,
    target: LoopbackProxyTarget,
    options: { isExplicitProxyPath: boolean; setTargetCookie: boolean },
  ): Promise<void> {
    const method = (req.method ?? "GET").toUpperCase();
    const extraSetCookies: string[] = [];
    if (!this.hasValidProxyCookie(req)) {
      extraSetCookies.push(this.buildProxyAuthSetCookie());
    }
    if (options.setTargetCookie) {
      extraSetCookies.push(this.buildProxyTargetSetCookie(target));
    }

    // Ensure bare /proxy/<scheme>/<host>/<port> redirects to trailing slash so relative assets resolve inside the proxy prefix
    if (
      options.isExplicitProxyPath &&
      parsedUrl.pathname === target.proxyPrefix &&
      (method === "GET" || method === "HEAD")
    ) {
      const headers: http.OutgoingHttpHeaders = {
        Location: `${target.proxyPrefix}/${parsedUrl.search}`,
        "Cache-Control": "no-store",
      };
      if (extraSetCookies.length > 0) {
        headers["Set-Cookie"] = extraSetCookies;
      }
      res.writeHead(302, headers);
      res.end();
      return;
    }

    await proxyHttpToLoopback(req, res, {
      target,
      conductorToken: this.token,
      selfPort: this.actualPort,
      extraSetCookies,
    });
  }

  private isAuthorized(req: http.IncomingMessage, parsedUrl: URL, allowQueryToken: boolean): boolean {
    const authHeader = req.headers.authorization;
    if (typeof authHeader === "string") {
      const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
      if (match && timingSafeTokenEquals(this.token, match[1].trim())) {
        return true;
      }
    }
    if (allowQueryToken) {
      const queryToken = parsedUrl.searchParams.get("token");
      if (timingSafeTokenEquals(this.token, queryToken)) {
        return true;
      }
    }
    return false;
  }

  private async readJsonBody(
    req: http.IncomingMessage,
  ): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: string }> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = [];
      let total = 0;
      let settled = false;

      const finish = (
        result:
          | { ok: true; data: Record<string, unknown> }
          | { ok: false; status: number; error: string },
      ) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      req.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_JSON_BODY_BYTES) {
          finish({ ok: false, status: 413, error: "Request body too large" });
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });

      req.on("error", () => {
        finish({ ok: false, status: 400, error: "Failed to read request body" });
      });

      req.on("aborted", () => {
        finish({ ok: false, status: 499, error: "Request aborted" });
      });

      req.on("close", () => {
        if (!req.complete) {
          finish({ ok: false, status: 499, error: "Request closed prematurely" });
        }
      });

      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        if (!raw) {
          finish({ ok: true, data: {} });
          return;
        }
        try {
          const parsed = JSON.parse(raw) as unknown;
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            finish({ ok: false, status: 400, error: "JSON body must be an object" });
            return;
          }
          finish({ ok: true, data: parsed as Record<string, unknown> });
        } catch {
          finish({ ok: false, status: 400, error: "Invalid JSON body" });
        }
      });
    });
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = (req.method ?? "GET").toUpperCase();
    const parsedUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const pathname = parsedUrl.pathname;

    // Priority 1: Explicit authenticated loopback reverse proxy (/proxy/<scheme>/<host>/<port>/...)
    if (pathname === PROXY_ROUTE_PREFIX || pathname.startsWith(`${PROXY_ROUTE_PREFIX}/`)) {
      if (!this.isProxyAuthorized(req, parsedUrl)) {
        this.sendJson(res, 401, { ok: false, error: "Unauthorized" });
        return;
      }
      const parsedTarget = parseProxyTargetFromPath(pathname, parsedUrl.search, {
        selfPort: this.actualPort,
      });
      if (!parsedTarget.ok) {
        this.sendJson(res, parsedTarget.status, { ok: false, error: parsedTarget.error });
        return;
      }
      await this.handleLocalProxyRequest(req, res, parsedUrl, parsedTarget.target, {
        isExplicitProxyPath: true,
        setTargetCookie: true,
      });
      return;
    }

    // Priority 2: Subresource / root-relative requests initiated from an active proxied page
    // (detected via same-host Referer under /proxy/<scheme>/<host>/<port>/...)
    if (!pathname.startsWith("/api/proxy/")) {
      const refererTarget = extractProxyTargetFromReferer(req, pathname, parsedUrl.search, {
        selfPort: this.actualPort,
      });
      if (refererTarget && this.isProxyAuthorized(req, parsedUrl)) {
        await this.handleLocalProxyRequest(req, res, parsedUrl, refererTarget, {
          isExplicitProxyPath: false,
          setTargetCookie: false,
        });
        return;
      }
    }

    if (method === "OPTIONS") {
      this.applyCorsHeaders(res);
      res.writeHead(204);
      res.end();
      return;
    }

    // Mobile-friendly Web UI fallback
    if (method === "GET" && (pathname === "/" || pathname === "/index.html")) {
      const htmlBuf = getMobileFallbackHtmlBuffer();
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": htmlBuf.length,
        "Cache-Control": "no-store",
      });
      res.end(htmlBuf);
      return;
    }

    // Unauthenticated health check for reachability testing
    if (method === "GET" && pathname === "/api/health") {
      this.sendJson(res, 200, {
        ok: true,
        service: "conductor-remote-bridge",
        version: "0.1.0",
        hostname: os.hostname(),
        tailscaleIp: this.networkInfo.tailscaleIp,
        magicDnsName: this.networkInfo.magicDnsName,
        capabilities: {
          terminalWs: true,
          browserProxy: true,
          modelSettings: this.canUpdateModelSettings(),
        },
        timestamp: new Date().toISOString(),
      });
      return;
    }

    // Clearing the mobile web media/proxy cookies does not require an active token
    if (method === "DELETE" && (pathname === "/api/media/session" || pathname === "/api/proxy/session")) {
      this.applyCorsHeaders(res);
      res.setHeader("Set-Cookie", this.buildClearSessionCookies());
      this.sendJson(res, 200, { ok: true }, req);
      return;
    }

    // All other /api/* endpoints require authentication
    if (pathname.startsWith("/api/")) {
      const allowQueryToken = method === "GET" && pathname === "/api/events";
      const allowMediaCookie =
        (method === "GET" || method === "HEAD") &&
        (pathname === "/api/media/image" ||
          pathname === "/api/media/video" ||
          /^\/api\/attachments\/[^/]+$/.test(pathname));
      if (
        !this.isAuthorized(req, parsedUrl, allowQueryToken) &&
        !(allowMediaCookie && (this.hasValidMediaCookie(req) || this.hasValidMediaSig(parsedUrl)))
      ) {
        this.sendJson(res, 401, { ok: false, error: "Unauthorized" });
        return;
      }

      try {
        await this.handleAuthenticatedApi(method, pathname, parsedUrl, req, res);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (!res.headersSent) {
          this.sendJson(res, 500, { ok: false, error: message });
        }
      }
      return;
    }

    // Priority 4: Fallback for non-Conductor SPA/asset paths when an authenticated proxy session is active
    if (this.hasValidProxyCookie(req)) {
      const cookies = parseCookieHeader(req.headers.cookie);
      const cookieTarget = parseProxyTargetCookieValue(
        cookies.get(PROXY_TARGET_COOKIE_NAME),
        pathname,
        parsedUrl.search,
        { selfPort: this.actualPort },
      );
      if (cookieTarget) {
        await this.handleLocalProxyRequest(req, res, parsedUrl, cookieTarget, {
          isExplicitProxyPath: false,
          setTargetCookie: false,
        });
        return;
      }
    }

    this.sendJson(res, 404, { ok: false, error: "Not Found" });
  }

  private async handleAuthenticatedApi(
    method: string,
    pathname: string,
    parsedUrl: URL,
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    if (method === "GET" && pathname === "/api/snapshot") {
      this.controller.syncExternalState?.();
      this.sendJson(res, 200, buildRemoteSnapshot(this.controller.getSnapshot()), req);
      return;
    }

    if (method === "GET" && pathname === "/api/events") {
      this.handleSseStream(req, res);
      return;
    }

    if (pathname === "/api/settings/models") {
      if (method === "GET") {
        this.controller.syncExternalState?.();
        const snap = this.controller.getSnapshot();
        this.sendJson(
          res,
          200,
          {
            ok: true,
            canUpdate: this.canUpdateModelSettings(),
            ...buildRemoteModelSettings(snap),
          },
          req,
        );
        return;
      }

      if (method === "POST" || method === "PATCH") {
        this.controller.syncExternalState?.();
        const parsed = await this.readJsonBody(req);
        if (!parsed.ok) {
          this.sendJson(res, parsed.status, { ok: false, error: parsed.error }, req);
          return;
        }
        const beforeSnap = this.controller.getSnapshot();
        const validation = parseAndValidateModelSettingsUpdate(parsed.data, {
          providers: buildRemoteProviders(beforeSnap.providers),
          chatProvider: beforeSnap.chatProvider,
          chatModel: beforeSnap.chatModel ?? null,
          chatEffort: beforeSnap.chatEffort ?? null,
          workerProvider: beforeSnap.workerProvider,
          workerModel: beforeSnap.workerModel ?? null,
          workerEffort: beforeSnap.workerEffort ?? null,
        });
        if (!validation.ok) {
          this.sendJson(
            res,
            400,
            {
              ok: false,
              error: validation.error,
              ...(validation.errors ? { errors: validation.errors } : {}),
              ...(validation.unknownFields ? { unknownFields: validation.unknownFields } : {}),
            },
            req,
          );
          return;
        }

        const patch = validation.patch;
        const needsChatProvider = patch.nextChatProvider !== undefined;
        const needsChatModel = patch.nextChatModel !== undefined || patch.hasChatEffortUpdate;
        const needsWorkerProvider = patch.nextWorkerProvider !== undefined;
        const needsWorkerModel =
          patch.nextWorkerModel !== undefined || patch.hasWorkerEffortUpdate;

        if (
          (needsChatProvider && !this.controller.setChatProvider) ||
          (needsChatModel && !this.controller.setChatModel) ||
          (needsWorkerProvider && !this.controller.setWorkerProvider) ||
          (needsWorkerModel && !this.controller.setWorkerModel)
        ) {
          this.sendJson(
            res,
            501,
            { ok: false, error: "Model settings update is not supported" },
            req,
          );
          return;
        }

        const resolvedChatModelForEffort =
          patch.nextChatModel ??
          (needsChatProvider
            ? patch.resolvedChatModelOption?.model ?? ""
            : beforeSnap.chatModel ?? patch.resolvedChatModelOption?.model ?? "");
        if (patch.hasChatEffortUpdate && !resolvedChatModelForEffort) {
          this.sendJson(
            res,
            400,
            {
              ok: false,
              error: "Cannot update chatEffort because no chat model is selected or available.",
            },
            req,
          );
          return;
        }

        const resolvedWorkerModelForEffort =
          patch.nextWorkerModel ??
          (needsWorkerProvider
            ? patch.resolvedWorkerModelOption?.model ?? ""
            : beforeSnap.workerModel ?? patch.resolvedWorkerModelOption?.model ?? "");
        if (patch.hasWorkerEffortUpdate && !resolvedWorkerModelForEffort) {
          this.sendJson(
            res,
            400,
            {
              ok: false,
              error: "Cannot update workerEffort because no worker model is selected or available.",
            },
            req,
          );
          return;
        }

        const updatedFields: string[] = [];
        if (needsChatProvider) {
          this.controller.setChatProvider!(patch.nextChatProvider!);
          updatedFields.push("chatProvider");
        }
        if (needsChatModel) {
          const midSnap = needsChatProvider ? this.controller.getSnapshot() : beforeSnap;
          const modelToApply =
            patch.nextChatModel ??
            midSnap.chatModel ??
            patch.resolvedChatModelOption?.model ??
            "";
          if (modelToApply) {
            this.controller.setChatModel!(
              modelToApply,
              patch.hasChatEffortUpdate ? patch.nextChatEffort : undefined,
            );
            if (patch.nextChatModel !== undefined) updatedFields.push("chatModel");
            if (patch.hasChatEffortUpdate) updatedFields.push("chatEffort");
          }
        }

        if (needsWorkerProvider) {
          this.controller.setWorkerProvider!(patch.nextWorkerProvider!);
          updatedFields.push("workerProvider");
        }
        if (needsWorkerModel) {
          const midSnap = needsWorkerProvider ? this.controller.getSnapshot() : beforeSnap;
          const modelToApply =
            patch.nextWorkerModel ??
            midSnap.workerModel ??
            patch.resolvedWorkerModelOption?.model ??
            "";
          if (modelToApply) {
            this.controller.setWorkerModel!(
              modelToApply,
              patch.hasWorkerEffortUpdate ? patch.nextWorkerEffort : undefined,
            );
            if (patch.nextWorkerModel !== undefined) updatedFields.push("workerModel");
            if (patch.hasWorkerEffortUpdate) updatedFields.push("workerEffort");
          }
        }

        const afterSnap = this.controller.getSnapshot();
        this.publishSnapshot(afterSnap);
        this.sendJson(
          res,
          200,
          {
            ok: true,
            canUpdate: true,
            updatedFields,
            ...buildRemoteModelSettings(afterSnap),
            snapshot: buildRemoteSnapshot(afterSnap),
          },
          req,
        );
        return;
      }

      this.sendJson(res, 405, { ok: false, error: "Method Not Allowed" }, req);
      return;
    }

    const attachmentMatch = /^\/api\/attachments\/([^/]+)$/.exec(pathname);
    if (attachmentMatch && (method === "GET" || method === "HEAD")) {
      let attachmentId = "";
      try {
        attachmentId = decodeURIComponent(attachmentMatch[1]).trim();
      } catch {
        this.sendJson(res, 400, { ok: false, error: "Invalid attachment ID" }, req);
        return;
      }
      if (!attachmentId) {
        this.sendJson(res, 400, { ok: false, error: "Invalid attachment ID" }, req);
        return;
      }
      const resolved =
        this.controller.getAttachmentImage?.(attachmentId) ??
        readAttachmentImageFromSnapshot(this.controller.getSnapshot(), attachmentId);
      if (!resolved) {
        this.sendJson(res, 404, { ok: false, error: "Attachment not found" }, req);
        return;
      }
      this.applyCorsHeaders(res);
      res.writeHead(200, {
        "Content-Type": resolved.mimeType,
        "Content-Length": resolved.buffer.length,
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      });
      if (method === "HEAD") {
        res.end();
      } else {
        res.end(resolved.buffer);
      }
      return;
    }

    if (method === "GET" && pathname === "/api/browser/tabs") {
      this.controller.syncExternalState?.();
      const snap = this.controller.getSnapshot();
      const tabs = (snap.browserTabs ?? []).map((tab) => ({
        id: tab.id,
        title: tab.title ?? "",
        url: tab.url ?? "",
        ...(tab.projectId !== undefined ? { projectId: tab.projectId } : {}),
        isLoading: Boolean(tab.isLoading),
      }));
      this.sendJson(
        res,
        200,
        {
          ok: true,
          tabs,
          activeTabId: snap.activeBrowserTabId ?? null,
        },
        req,
      );
      return;
    }

    if (method === "POST" && pathname === "/api/media/session") {
      this.applyCorsHeaders(res);
      res.setHeader("Set-Cookie", [
        `${MEDIA_COOKIE_NAME}=${this.computeMediaCookieValue()}; HttpOnly; SameSite=Strict; Path=/api`,
        this.buildProxyAuthSetCookie(),
      ]);
      this.sendJson(res, 200, { ok: true, mediaSig: this.computeMediaSigValue() }, req);
      return;
    }

    if (method === "POST" && pathname === "/api/proxy/session") {
      this.applyCorsHeaders(res);
      res.setHeader("Set-Cookie", [this.buildProxyAuthSetCookie()]);
      this.sendJson(res, 200, { ok: true }, req);
      return;
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/api/media/image") {
      this.handleLocalImageMedia(method, parsedUrl, req, res);
      return;
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/api/media/video") {
      await this.handleLocalVideoMedia(method, parsedUrl, req, res);
      return;
    }

    if (method === "GET" && pathname === "/api/media/file") {
      this.handleLocalFileRead(parsedUrl, req, res);
      return;
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/api/media/file-raw") {
      this.handleLocalRawFile(method, parsedUrl, req, res);
      return;
    }

    if ((method === "GET" || method === "HEAD") && pathname === "/api/media/raw") {
      this.handleLocalRawAsset(method, parsedUrl, req, res);
      return;
    }

    if (method === "POST" && pathname === "/api/chat/send") {
      this.controller.syncExternalState?.();
      const parsed = await this.readJsonBody(req);
      if (!parsed.ok) {
        this.sendJson(res, parsed.status, { ok: false, error: parsed.error }, req);
        return;
      }
      const clientMessageId = normalizeClientMessageId(
        parsed.data.client_message_id ?? parsed.data.clientMessageId,
      );

      if (clientMessageId) {
        const existing = this.findExistingRemoteClientMessage(clientMessageId);
        if (existing) {
          this.sendJson(
            res,
            200,
            {
              ok: true,
              deduplicated: true,
              client_message_id: clientMessageId,
              clientMessageId,
              ...(existing.userMessageId ? { userMessageId: existing.userMessageId } : {}),
              snapshot: buildRemoteSnapshot(this.controller.getSnapshot()),
            },
            req,
          );
          return;
        }
        const inFlight = this.inFlightChatSends.get(clientMessageId);
        if (inFlight) {
          const outcome = await inFlight;
          if (outcome.ok) {
            this.sendJson(
              res,
              200,
              {
                ok: true,
                deduplicated: true,
                client_message_id: clientMessageId,
                clientMessageId,
                ...(outcome.userMessageId ? { userMessageId: outcome.userMessageId } : {}),
                snapshot: buildRemoteSnapshot(this.controller.getSnapshot()),
              },
              req,
            );
          } else {
            this.sendJson(
              res,
              outcome.status,
              outcome.errorBody ?? { ok: false, error: "Failed to send message" },
              req,
            );
          }
          return;
        }
      }

      const executeSend = async (): Promise<RemoteChatSendOutcome> => {
        try {
          const text = typeof parsed.data.text === "string" ? parsed.data.text : "";
          const rawAttachments = parsed.data.attachments;
          const requestedSessionId =
            typeof parsed.data.chatSessionId === "string"
              ? parsed.data.chatSessionId.trim()
              : typeof parsed.data.sessionId === "string"
                ? parsed.data.sessionId.trim()
                : "";

          const sanitizedAttachments = sanitizeAttachments(
            rawAttachments,
            this.controller.saveRemoteImageAttachment
              ? (args) => this.controller.saveRemoteImageAttachment!(args)
              : undefined,
          );
          if (!sanitizedAttachments.ok) {
            return {
              ok: false,
              status: sanitizedAttachments.status,
              errorBody: { ok: false, error: sanitizedAttachments.error },
            };
          }
          const attachments = sanitizedAttachments.attachments;
          const explicitMentions = sanitizeMentions(
            parsed.data.explicitMentions ?? parsed.data.mentions,
          );
          if (!text.trim() && attachments.length === 0) {
            return {
              ok: false,
              status: 400,
              errorBody: { ok: false, error: "text or attachments is required" },
            };
          }

          if (requestedSessionId) {
            const currentSnap = this.controller.getSnapshot();
            const serverActiveId = currentSnap.activeChatSessionId?.trim() ?? "";
            if (serverActiveId && requestedSessionId !== serverActiveId) {
              const existsOnServer = (currentSnap.chatSessions ?? []).some(
                (s) => s.id === requestedSessionId,
              );
              return {
                ok: false,
                status: 409,
                errorBody: {
                  ok: false,
                  reason: existsOnServer ? "session_mismatch" : "session_not_found",
                  error: existsOnServer
                    ? "アクティブなチャットセッションが切り替わっています。最新セッションに同期してから再送信してください。"
                    : "指定されたチャットセッションは存在しません。最新のセッション一覧に同期しました。",
                  activeChatSessionId: serverActiveId,
                  snapshot: buildRemoteSnapshot(currentSnap),
                },
              };
            }
          }

          await this.controller.sendMessage({
            text,
            attachments,
            ...(explicitMentions && explicitMentions.length > 0 ? { mentions: explicitMentions } : {}),
            ...(clientMessageId ? { clientMessageId } : {}),
          });

          const afterSnap = this.controller.getSnapshot();
          const userMessageId = clientMessageId
            ? (this.controller.findMessageByClientId?.(clientMessageId)?.userMessageId ??
              afterSnap.messages.find(
                (m) => m.role === "user" && m.clientMessageId === clientMessageId,
              )?.id)
            : undefined;
          if (clientMessageId) {
            this.recordCompletedChatSend(clientMessageId, {
              userMessageId,
              chatSessionId: afterSnap.activeChatSessionId,
              completedAt: Date.now(),
            });
          }
          return {
            ok: true,
            status: 200,
            userMessageId,
            chatSessionId: afterSnap.activeChatSessionId,
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return {
            ok: false,
            status: 500,
            errorBody: { ok: false, error: message },
          };
        }
      };

      let outcome: RemoteChatSendOutcome;
      if (clientMessageId) {
        const inFlightPromise = executeSend();
        this.inFlightChatSends.set(clientMessageId, inFlightPromise);
        try {
          outcome = await inFlightPromise;
        } finally {
          if (this.inFlightChatSends.get(clientMessageId) === inFlightPromise) {
            this.inFlightChatSends.delete(clientMessageId);
          }
        }
      } else {
        outcome = await executeSend();
      }

      if (!outcome.ok) {
        this.sendJson(
          res,
          outcome.status,
          outcome.errorBody ?? { ok: false, error: "Failed to send message" },
          req,
        );
        return;
      }

      this.sendJson(
        res,
        200,
        {
          ok: true,
          deduplicated: false,
          ...(clientMessageId ? { client_message_id: clientMessageId, clientMessageId } : {}),
          ...(outcome.userMessageId ? { userMessageId: outcome.userMessageId } : {}),
          snapshot: buildRemoteSnapshot(this.controller.getSnapshot()),
        },
        req,
      );
      return;
    }

    if (method === "POST" && pathname === "/api/chat/stop") {
      const parsed = await this.readJsonBody(req);
      if (!parsed.ok) {
        this.sendJson(res, parsed.status, { ok: false, error: parsed.error }, req);
        return;
      }
      const messageId =
        typeof parsed.data.messageId === "string" ? parsed.data.messageId.trim() : "";
      if (messageId) {
        await this.controller.stopMessage(messageId);
      } else {
        await this.controller.stopAllResponders();
      }
      this.sendJson(
        res,
        200,
        { ok: true, snapshot: buildRemoteSnapshot(this.controller.getSnapshot()) },
        req,
      );
      return;
    }

    if (method === "POST" && pathname === "/api/chat/new") {
      this.controller.syncExternalState?.();
      await this.controller.startFreshChat();
      this.sendJson(
        res,
        200,
        { ok: true, snapshot: buildRemoteSnapshot(this.controller.getSnapshot()) },
        req,
      );
      return;
    }

    if (method === "POST" && pathname === "/api/chat/session") {
      this.controller.syncExternalState?.();
      const parsed = await this.readJsonBody(req);
      if (!parsed.ok) {
        this.sendJson(res, parsed.status, { ok: false, error: parsed.error }, req);
        return;
      }
      const sessionId =
        typeof parsed.data.sessionId === "string" ? parsed.data.sessionId.trim() : "";
      if (!sessionId) {
        this.sendJson(res, 400, { ok: false, error: "sessionId is required" }, req);
        return;
      }

      const beforeSnap = this.controller.getSnapshot();
      const knownSessions = beforeSnap.chatSessions ?? [];
      if (
        knownSessions.length > 0 &&
        beforeSnap.activeChatSessionId !== sessionId &&
        !knownSessions.some((s) => s.id === sessionId)
      ) {
        this.sendJson(
          res,
          404,
          {
            ok: false,
            reason: "session_not_found",
            error: "指定されたチャットセッションは存在しません。最新のセッション一覧に同期しました。",
            activeChatSessionId: beforeSnap.activeChatSessionId,
            snapshot: buildRemoteSnapshot(beforeSnap),
          },
          req,
        );
        return;
      }

      const selected = this.controller.selectChatSession
        ? await this.controller.selectChatSession(sessionId)
        : true;
      const afterSnap = this.controller.getSnapshot();
      if (selected === false) {
        this.sendJson(
          res,
          404,
          {
            ok: false,
            reason: "session_not_found",
            error: "指定されたチャットセッションは存在しません。最新のセッション一覧に同期しました。",
            activeChatSessionId: afterSnap.activeChatSessionId,
            snapshot: buildRemoteSnapshot(afterSnap),
          },
          req,
        );
        return;
      }

      this.sendJson(
        res,
        200,
        {
          ok: true,
          activeChatSessionId: afterSnap.activeChatSessionId,
          snapshot: buildRemoteSnapshot(afterSnap),
        },
        req,
      );
      return;
    }

    if (method === "POST" && pathname === "/api/chat/session/delete") {
      this.controller.syncExternalState?.();
      const parsed = await this.readJsonBody(req);
      if (!parsed.ok) {
        this.sendJson(res, parsed.status, { ok: false, error: parsed.error }, req);
        return;
      }
      const sessionId =
        typeof parsed.data.sessionId === "string" ? parsed.data.sessionId.trim() : "";
      if (!sessionId) {
        this.sendJson(res, 400, { ok: false, error: "sessionId is required" }, req);
        return;
      }
      this.controller.deleteChatSession?.(sessionId);
      this.sendJson(
        res,
        200,
        { ok: true, snapshot: buildRemoteSnapshot(this.controller.getSnapshot()) },
        req,
      );
      return;
    }

    // GET /api/tasks/:id/subagents/:subId
    const subagentDetailMatch = /^\/api\/tasks\/([^/]+)\/subagents\/([^/]+)$/.exec(pathname);
    if (subagentDetailMatch && method === "GET") {
      this.controller.syncExternalState?.();
      const rawTaskId = decodeURIComponent(subagentDetailMatch[1]);
      const rawSubId = decodeURIComponent(subagentDetailMatch[2]);
      const snapshot = this.controller.getSnapshot();
      const task = resolveTaskByIdOrCode(snapshot.tasks, rawTaskId);
      if (!task) {
        this.sendJson(res, 404, { ok: false, error: "Task not found" });
        return;
      }
      const detail =
        this.controller.getSubagentDetail?.(task.id, rawSubId) ??
        task.subagents?.find((s) => s.id === rawSubId) ??
        null;
      if (!detail) {
        this.sendJson(res, 404, { ok: false, error: "Subagent not found" });
        return;
      }
      this.sendJson(res, 200, { ok: true, subagent: detail }, req);
      return;
    }

    // /api/tasks/:id and /api/tasks/:id/(status|stop|land|sync-land|delete)
    const taskActionMatch =
      /^\/api\/tasks\/([^/]+)(?:\/(status|stop|land|sync-land|delete))?$/.exec(pathname);
    if (taskActionMatch) {
      this.controller.syncExternalState?.();
      const rawTaskId = decodeURIComponent(taskActionMatch[1]);
      const action = taskActionMatch[2] ?? null;
      const snapshot = this.controller.getSnapshot();
      const task = resolveTaskByIdOrCode(snapshot.tasks, rawTaskId);

      if (!task) {
        this.sendJson(res, 404, { ok: false, error: "Task not found" });
        return;
      }

      if (method === "GET" && !action) {
        const skipGitParam = parsedUrl.searchParams.get("skipGit")?.trim().toLowerCase();
        const includeGitParam = parsedUrl.searchParams.get("includeGit")?.trim().toLowerCase();
        const skipGit =
          skipGitParam === "1" ||
          skipGitParam === "true" ||
          includeGitParam === "0" ||
          includeGitParam === "false";
        const [worktreeStatus, gitStatus, detailedTask] = await Promise.all([
          skipGit
            ? Promise.resolve(null)
            : this.controller.getTaskWorktreeStatusAsync
              ? this.controller.getTaskWorktreeStatusAsync(task.id)
              : Promise.resolve(this.controller.getTaskWorktreeStatus(task.id)),
          skipGit
            ? Promise.resolve(null)
            : this.controller.getTaskGitStatusAsync
              ? this.controller.getTaskGitStatusAsync(task.id)
              : Promise.resolve(this.controller.getTaskGitStatus(task.id)),
          this.controller.getTaskDetailAsync
            ? this.controller.getTaskDetailAsync(task.id).then((d) => d ?? task)
            : Promise.resolve(this.controller.getTaskDetail?.(task.id) ?? task),
        ]);
        this.sendJson(
          res,
          200,
          {
            ok: true,
            task: detailedTask,
            worktreeStatus,
            gitStatus,
          },
          req,
        );
        return;
      }

      if (method === "POST" && action === "status") {
        const parsed = await this.readJsonBody(req);
        if (!parsed.ok) {
          this.sendJson(res, parsed.status, { ok: false, error: parsed.error });
          return;
        }
        const status = typeof parsed.data.status === "string" ? parsed.data.status.trim() : "";
        const force = parsed.data.force === true;
        if (!VALID_TASK_STATUSES.has(status as AgentTaskStatus)) {
          this.sendJson(res, 400, {
            ok: false,
            error: "Invalid status. Expected queued | running | needs_input | needs_review | done | failed",
          });
          return;
        }
        const result = this.controller.updateTaskStatus(
          task.id,
          status as AgentTaskStatus,
          force ? { force: true } : undefined,
        );
        if (!result.ok) {
          this.sendJson(res, 409, { ok: false, error: result.error ?? "Status update blocked" });
          return;
        }
        const updatedTask =
          this.controller.getSnapshot().tasks.find((t) => t.id === task.id) ?? task;
        this.sendJson(res, 200, { ok: true, task: updatedTask });
        return;
      }

      if (method === "POST" && action === "stop") {
        await this.controller.stopTaskWorker(task.id);
        const updatedTask =
          this.controller.getSnapshot().tasks.find((t) => t.id === task.id) ?? task;
        this.sendJson(res, 200, { ok: true, task: updatedTask });
        return;
      }

      if (method === "POST" && action === "land") {
        const parsed = await this.readJsonBody(req);
        if (!parsed.ok) {
          this.sendJson(res, parsed.status, { ok: false, error: parsed.error });
          return;
        }
        const createPr = typeof parsed.data.createPr === "boolean" ? parsed.data.createPr : false;
        const result = await this.controller.landTask(task.id, { createPr });
        this.sendJson(res, result.ok ? 200 : 409, result);
        return;
      }

      if (method === "POST" && action === "sync-land") {
        const parsed = await this.readJsonBody(req);
        if (!parsed.ok) {
          this.sendJson(res, parsed.status, { ok: false, error: parsed.error });
          return;
        }
        const retryLandIfClean =
          typeof parsed.data.retryLandIfClean === "boolean"
            ? parsed.data.retryLandIfClean
            : undefined;
        const syncResult = this.controller.syncTaskLandStatus
          ? this.controller.syncTaskLandStatus(
              task.id,
              retryLandIfClean !== undefined ? { retryLandIfClean } : undefined,
            )
          : {
              ok: false,
              updated: false,
              reason: "error" as const,
              message: "Land status sync is not supported",
            };
        const updatedTask =
          this.controller.getSnapshot().tasks.find((t) => t.id === task.id) ?? task;
        this.sendJson(res, syncResult.ok ? 200 : 409, {
          ...syncResult,
          task: updatedTask,
        });
        return;
      }

      if (method === "POST" && action === "delete") {
        this.controller.deleteTask?.(task.id);
        this.sendJson(
          res,
          200,
          { ok: true, snapshot: buildRemoteSnapshot(this.controller.getSnapshot()) },
          req,
        );
        return;
      }

      this.sendJson(res, 405, { ok: false, error: "Method Not Allowed" });
      return;
    }

    // Generic Inbox REST endpoints: GET/POST /api/inbox, PATCH/DELETE /api/inbox/:id, POST /api/inbox/:id/convert
    if (pathname === "/api/inbox") {
      if (method === "GET") {
        const statusParam = parsedUrl.searchParams.get("status") ?? undefined;
        const priorityParam = parsedUrl.searchParams.get("priority") ?? undefined;
        const sourceParam = parsedUrl.searchParams.get("source") ?? undefined;
        const queryParam = parsedUrl.searchParams.get("query") ?? undefined;
        const items =
          this.controller.listInboxItems?.({
            ...(statusParam ? { status: statusParam as InboxFilterCriteria["status"] } : {}),
            ...(priorityParam ? { priority: priorityParam as InboxFilterCriteria["priority"] } : {}),
            ...(sourceParam ? { source: sourceParam } : {}),
            ...(queryParam ? { query: queryParam } : {}),
          }) ??
          this.controller.getSnapshot().inboxItems ??
          [];
        this.sendJson(res, 200, { ok: true, items }, req);
        return;
      }
      if (method === "POST") {
        const parsed = await this.readJsonBody(req);
        if (!parsed.ok) {
          this.sendJson(res, parsed.status, { ok: false, error: parsed.error }, req);
          return;
        }
        const result = this.controller.upsertInboxItem?.(
          parsed.data as unknown as UpsertInboxItemInput,
        ) ?? { ok: false, created: false, updated: false, error: "Inbox not supported" };
        this.sendJson(res, result.ok ? 200 : 400, result, req);
        return;
      }
      this.sendJson(res, 405, { ok: false, error: "Method Not Allowed" }, req);
      return;
    }

    const inboxMatch = pathname.match(/^\/api\/inbox\/([^/]+)(?:\/(convert))?$/);
    if (inboxMatch) {
      const itemId = decodeURIComponent(inboxMatch[1]!);
      const action = inboxMatch[2] ?? null;
      if (action === "convert" && method === "POST") {
        const parsed = await this.readJsonBody(req);
        if (!parsed.ok) {
          this.sendJson(res, parsed.status, { ok: false, error: parsed.error }, req);
          return;
        }
        const result =
          (await this.controller.convertInboxItemToTask?.(
            itemId,
            parsed.data as unknown as ConvertInboxItemToTaskOptions,
          )) ?? { ok: false, error: "Inbox convert not supported" };
        this.sendJson(res, result.ok ? 200 : 400, result, req);
        return;
      }
      if (!action && (method === "PATCH" || method === "POST")) {
        const parsed = await this.readJsonBody(req);
        if (!parsed.ok) {
          this.sendJson(res, parsed.status, { ok: false, error: parsed.error }, req);
          return;
        }
        const result = this.controller.updateInboxItem?.(
          itemId,
          parsed.data as unknown as UpdateInboxItemPatch,
        ) ?? { ok: false, created: false, updated: false, error: "Inbox not supported" };
        this.sendJson(res, result.ok ? 200 : 404, result, req);
        return;
      }
      if (!action && method === "DELETE") {
        const result = this.controller.deleteInboxItem?.(itemId) ?? {
          ok: false,
          error: "Inbox not supported",
        };
        this.sendJson(res, result.ok ? 200 : 404, result, req);
        return;
      }
      this.sendJson(res, 405, { ok: false, error: "Method Not Allowed" }, req);
      return;
    }

    // Generic Scheduled Jobs REST endpoints: GET/POST /api/jobs, DELETE /api/jobs/:id, POST /api/jobs/:id/(run|cancel|toggle)
    if (pathname === "/api/jobs") {
      if (method === "GET") {
        const jobs =
          this.controller.listScheduledJobs?.() ??
          this.controller.getSnapshot().scheduledJobs ??
          [];
        this.sendJson(res, 200, { ok: true, jobs }, req);
        return;
      }
      if (method === "POST") {
        const parsed = await this.readJsonBody(req);
        if (!parsed.ok) {
          this.sendJson(res, parsed.status, { ok: false, error: parsed.error }, req);
          return;
        }
        const result = this.controller.upsertScheduledJob?.(
          parsed.data as unknown as ScheduledJobUpsertInput,
        ) ?? { ok: false, error: "Scheduled jobs not supported" };
        this.sendJson(res, result.ok ? 200 : 400, result, req);
        return;
      }
      this.sendJson(res, 405, { ok: false, error: "Method Not Allowed" }, req);
      return;
    }

    const jobMatch = pathname.match(/^\/api\/jobs\/([^/]+)(?:\/(run|cancel|toggle))?$/);
    if (jobMatch) {
      const jobId = decodeURIComponent(jobMatch[1]!);
      const action = jobMatch[2] ?? null;
      if (action === "run" && method === "POST") {
        const result = this.controller.runScheduledJobNow?.(jobId) ?? {
          ok: false,
          error: "Scheduled jobs not supported",
        };
        this.sendJson(res, result.ok ? 200 : 409, result, req);
        return;
      }
      if (action === "cancel" && method === "POST") {
        const result = this.controller.cancelScheduledJob?.(jobId) ?? {
          ok: false,
          error: "Scheduled jobs not supported",
        };
        this.sendJson(res, result.ok ? 200 : 404, result, req);
        return;
      }
      if (action === "toggle" && method === "POST") {
        const parsed = await this.readJsonBody(req);
        if (!parsed.ok) {
          this.sendJson(res, parsed.status, { ok: false, error: parsed.error }, req);
          return;
        }
        const result = this.controller.toggleScheduledJob?.(
          jobId,
          Boolean(parsed.data.enabled),
        ) ?? { ok: false, error: "Scheduled jobs not supported" };
        this.sendJson(res, result.ok ? 200 : 404, result, req);
        return;
      }
      if (!action && method === "DELETE") {
        const result = this.controller.deleteScheduledJob?.(jobId) ?? {
          ok: false,
          error: "Scheduled jobs not supported",
        };
        this.sendJson(res, result.ok ? 200 : 404, result, req);
        return;
      }
      this.sendJson(res, 405, { ok: false, error: "Method Not Allowed" }, req);
      return;
    }

    if (method === "GET" && pathname.replace(/\/+$/, "") === "/api/terminal/ws") {
      this.applyCorsHeaders(res);
      res.setHeader("Upgrade", "websocket");
      this.sendJson(
        res,
        426,
        {
          ok: false,
          error: "WebSocket upgrade required (Upgrade: websocket header missing)",
        },
        req,
      );
      return;
    }

    if (method === "GET" && pathname === "/api/terminal/sessions") {
      this.sendJson(res, 200, { ok: true, sessions: this.remoteTerminal.listSessions() }, req);
      return;
    }

    if (method === "POST" && pathname === "/api/terminal/sessions") {
      const parsed = await this.readJsonBody(req);
      if (!parsed.ok) {
        this.sendJson(res, parsed.status, { ok: false, error: parsed.error }, req);
        return;
      }
      const projectPath =
        typeof parsed.data.projectPath === "string" ? parsed.data.projectPath : null;
      const cwd = typeof parsed.data.cwd === "string" ? parsed.data.cwd : null;
      const cols = typeof parsed.data.cols === "number" ? parsed.data.cols : undefined;
      const rows = typeof parsed.data.rows === "number" ? parsed.data.rows : undefined;
      const id = typeof parsed.data.id === "string" ? parsed.data.id : undefined;

      const created = this.remoteTerminal.createSession({
        id,
        projectPath,
        cwd,
        cols,
        rows,
      });
      if (!created.ok) {
        this.sendJson(res, 500, { ok: false, error: created.error }, req);
        return;
      }
      this.sendJson(res, 200, { ok: true, session: created.session }, req);
      return;
    }

    const terminalSessionMatch =
      /^\/api\/terminal\/sessions\/([^/]+)(?:\/(input|resize|close))?$/.exec(pathname);
    if (terminalSessionMatch) {
      let sessionId = "";
      try {
        sessionId = decodeURIComponent(terminalSessionMatch[1]).trim();
      } catch {
        this.sendJson(res, 400, { ok: false, error: "Invalid session ID" }, req);
        return;
      }
      const action = terminalSessionMatch[2] ?? null;

      if (!sessionId) {
        this.sendJson(res, 400, { ok: false, error: "Invalid session ID" }, req);
        return;
      }

      if (method === "GET" && !action) {
        const session = this.remoteTerminal.getSession(sessionId);
        if (!session) {
          this.sendJson(res, 404, { ok: false, error: "Terminal session not found" }, req);
          return;
        }
        const afterSeqRaw = parsedUrl.searchParams.get("afterSeq");
        const afterSeq =
          afterSeqRaw !== null && /^\d+$/.test(afterSeqRaw.trim())
            ? Number(afterSeqRaw.trim())
            : undefined;
        const replay = this.remoteTerminal.getReplay(sessionId, afterSeq);
        this.sendJson(
          res,
          200,
          {
            ok: true,
            session,
            buffer: replay?.replay ?? "",
            seq: replay?.seq ?? 0,
            replayMode: replay?.replayMode ?? "full",
          },
          req,
        );
        return;
      }

      if (method === "POST" && action === "input") {
        const parsed = await this.readJsonBody(req);
        if (!parsed.ok) {
          this.sendJson(res, parsed.status, { ok: false, error: parsed.error }, req);
          return;
        }
        const data = typeof parsed.data.data === "string" ? parsed.data.data : "";
        if (!data) {
          this.sendJson(res, 400, { ok: false, error: "data is required" }, req);
          return;
        }
        const result = this.remoteTerminal.write(sessionId, data);
        if (!result.ok) {
          const statusCode = result.error?.includes("not found") ? 404 : 409;
          this.sendJson(res, statusCode, { ok: false, error: result.error }, req);
          return;
        }
        this.sendJson(res, 200, { ok: true }, req);
        return;
      }

      if (method === "POST" && action === "resize") {
        const parsed = await this.readJsonBody(req);
        if (!parsed.ok) {
          this.sendJson(res, parsed.status, { ok: false, error: parsed.error }, req);
          return;
        }
        const cols = typeof parsed.data.cols === "number" ? parsed.data.cols : Number(parsed.data.cols);
        const rows = typeof parsed.data.rows === "number" ? parsed.data.rows : Number(parsed.data.rows);
        if (!Number.isFinite(cols) || !Number.isFinite(rows)) {
          this.sendJson(res, 400, { ok: false, error: "cols and rows must be numbers" }, req);
          return;
        }
        const result = this.remoteTerminal.resize(sessionId, cols, rows);
        if (!result.ok) {
          const statusCode = result.error.includes("not found") ? 404 : 400;
          this.sendJson(res, statusCode, { ok: false, error: result.error }, req);
          return;
        }
        this.sendJson(res, 200, { ok: true, session: result.session }, req);
        return;
      }

      if ((method === "DELETE" && !action) || (method === "POST" && action === "close")) {
        const result = this.remoteTerminal.closeSession(sessionId);
        if (!result.ok) {
          this.sendJson(res, 404, { ok: false, error: "Terminal session not found" }, req);
          return;
        }
        this.sendJson(res, 200, { ok: true }, req);
        return;
      }

      this.sendJson(res, 405, { ok: false, error: "Method Not Allowed" }, req);
      return;
    }

    this.sendJson(res, 404, { ok: false, error: "Not Found" });
  }

  private mapMediaErrorToHttpStatus(
    errorCode: LocalImageErrorCode | LocalVideoErrorCode | RemoteFileErrorCode,
  ): number {
    switch (errorCode) {
      case "invalid":
        return 400;
      case "forbidden":
        return 403;
      case "not_found":
        return 404;
      case "too_large":
        return 413;
      case "io_error":
        return 500;
    }
  }

  private collectAllowedFileRoots(): string[] {
    const snap = this.controller.getSnapshot();
    const roots = new Set<string>();
    for (const p of snap.projects ?? []) {
      if (typeof p.path === "string" && p.path.trim()) {
        roots.add(p.path.trim());
      }
    }
    for (const t of snap.tasks ?? []) {
      if (typeof t.projectPath === "string" && t.projectPath.trim()) {
        roots.add(t.projectPath.trim());
      }
      if (typeof t.worktreePath === "string" && t.worktreePath.trim()) {
        roots.add(t.worktreePath.trim());
      }
    }
    return Array.from(roots);
  }

  private resolveFallbackPathOrUrl(rawPath: string): string {
    return this.controller.resolveDeletedWorktreePathOrUrl?.(rawPath) ?? rawPath;
  }

  private handleLocalFileRead(
    parsedUrl: URL,
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): void {
    const rawPath = parsedUrl.searchParams.get("path")?.trim() ?? "";
    const rawBase = parsedUrl.searchParams.get("base")?.trim() || undefined;
    const rawContentMode = parsedUrl.searchParams.get("content")?.trim().toLowerCase() ?? "";
    const contentMode: RemoteFileContentMode =
      rawContentMode === "preview" || rawContentMode === "none" ? rawContentMode : "full";
    if (!rawPath) {
      this.sendJson(res, 400, { ok: false, error: "path query parameter is required" }, req);
      return;
    }

    const effectivePath = this.resolveFallbackPathOrUrl(rawPath);
    const effectiveBase = rawBase ? this.resolveFallbackPathOrUrl(rawBase) : undefined;
    const result = inspectAndReadRemoteFile(effectivePath, {
      baseFilePath: effectiveBase,
      allowedRoots: this.collectAllowedFileRoots(),
      contentMode,
    });
    if (!result.ok) {
      this.sendJson(
        res,
        this.mapMediaErrorToHttpStatus(result.errorCode),
        { ok: false, error: result.error, filePath: result.filePath },
        req,
      );
      return;
    }

    this.sendJson(res, 200, result, req);
  }

  private handleLocalRawFile(
    method: string,
    parsedUrl: URL,
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): void {
    const rawPath = parsedUrl.searchParams.get("path")?.trim() ?? "";
    const rawBase = parsedUrl.searchParams.get("base")?.trim() || undefined;
    if (!rawPath) {
      this.sendJson(res, 400, { ok: false, error: "path query parameter is required" }, req);
      return;
    }

    const effectivePath = this.resolveFallbackPathOrUrl(rawPath);
    const effectiveBase = rawBase ? this.resolveFallbackPathOrUrl(rawBase) : undefined;
    const inspected = inspectRemoteRawFile(effectivePath, {
      baseFilePath: effectiveBase,
      allowedRoots: this.collectAllowedFileRoots(),
    });
    if (!inspected.ok) {
      this.sendJson(
        res,
        this.mapMediaErrorToHttpStatus(inspected.errorCode),
        { ok: false, error: inspected.error, filePath: inspected.filePath },
        req,
      );
      return;
    }

    this.applyCorsHeaders(res);
    res.writeHead(200, {
      "Content-Type": inspected.mimeType,
      "Content-Length": inspected.sizeBytes,
      "Content-Disposition": "inline",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    });

    if (method === "HEAD") {
      res.end();
      return;
    }

    const stream = fs.createReadStream(inspected.realPath);
    stream.on("error", () => {
      if (!res.headersSent) {
        this.sendJson(res, 500, { ok: false, error: "Failed to stream raw file" }, req);
      } else {
        res.destroy();
      }
    });
    res.on("close", () => {
      if (!stream.destroyed) {
        stream.destroy();
      }
    });
    stream.pipe(res);
  }

  private handleLocalRawAsset(
    method: string,
    parsedUrl: URL,
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): void {
    const rawPath = parsedUrl.searchParams.get("path")?.trim() ?? "";
    const rawBase = parsedUrl.searchParams.get("base")?.trim() ?? "";
    if (!rawPath || !rawBase) {
      this.sendJson(
        res,
        400,
        { ok: false, error: "path and base query parameters are required" },
        req,
      );
      return;
    }

    const effectiveBase = this.resolveFallbackPathOrUrl(rawBase);
    const inspected = inspectRemoteRawAsset(rawPath, {
      baseFilePath: effectiveBase,
      allowedRoots: this.collectAllowedFileRoots(),
    });
    if (!inspected.ok) {
      this.sendJson(
        res,
        this.mapMediaErrorToHttpStatus(inspected.errorCode),
        { ok: false, error: inspected.error, filePath: inspected.filePath },
        req,
      );
      return;
    }

    this.applyCorsHeaders(res);
    res.writeHead(200, {
      "Content-Type": inspected.mimeType,
      "Content-Length": inspected.sizeBytes,
      "Content-Disposition": "inline",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    });

    if (method === "HEAD") {
      res.end();
      return;
    }

    const stream = fs.createReadStream(inspected.realPath);
    stream.on("error", () => {
      if (!res.headersSent) {
        this.sendJson(res, 500, { ok: false, error: "Failed to stream raw asset" }, req);
      } else {
        res.destroy();
      }
    });
    res.on("close", () => {
      if (!stream.destroyed) {
        stream.destroy();
      }
    });
    stream.pipe(res);
  }

  private handleLocalImageMedia(
    method: string,
    parsedUrl: URL,
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): void {
    const rawPath = parsedUrl.searchParams.get("path")?.trim() ?? "";
    const rawBase = parsedUrl.searchParams.get("base")?.trim() || undefined;
    if (!rawPath) {
      this.sendJson(res, 400, { ok: false, error: "path query parameter is required" }, req);
      return;
    }

    const effectivePath = this.resolveFallbackPathOrUrl(rawPath);
    const effectiveBase = rawBase ? this.resolveFallbackPathOrUrl(rawBase) : undefined;
    const inspected = inspectLocalImageFile(effectivePath, effectiveBase);
    if (!inspected.ok) {
      this.sendJson(
        res,
        this.mapMediaErrorToHttpStatus(inspected.errorCode),
        { ok: false, error: inspected.error },
        req,
      );
      return;
    }

    const etag = `"${inspected.sizeBytes}-${Math.trunc(inspected.mtimeMs)}"`;
    this.applyCorsHeaders(res);

    const commonHeaders: http.OutgoingHttpHeaders = {
      "Content-Type": inspected.mimeType,
      "Content-Disposition": "inline",
      "Cache-Control": "private, max-age=300",
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    };

    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, commonHeaders);
      res.end();
      return;
    }

    res.writeHead(200, {
      ...commonHeaders,
      "Content-Length": inspected.sizeBytes,
    });

    if (method === "HEAD") {
      res.end();
      return;
    }

    const stream = fs.createReadStream(inspected.realPath);
    stream.on("error", () => {
      if (!res.headersSent) {
        this.sendJson(res, 500, { ok: false, error: "Failed to stream image file" }, req);
      } else {
        res.destroy();
      }
    });
    res.on("close", () => {
      if (!stream.destroyed) {
        stream.destroy();
      }
    });
    stream.pipe(res);
  }

  private async handleLocalVideoMedia(
    method: string,
    parsedUrl: URL,
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const rawPath = parsedUrl.searchParams.get("path")?.trim() ?? "";
    const rawBase = parsedUrl.searchParams.get("base")?.trim() || undefined;
    const requestedFormat = parsedUrl.searchParams.get("format")?.trim().toLowerCase() ?? "";
    if (!rawPath) {
      this.sendJson(res, 400, { ok: false, error: "path query parameter is required" }, req);
      return;
    }

    const effectivePath = this.resolveFallbackPathOrUrl(rawPath);
    const effectiveBase = rawBase ? this.resolveFallbackPathOrUrl(rawBase) : undefined;
    const inspected = inspectLocalVideoFile(effectivePath, effectiveBase);
    if (!inspected.ok) {
      this.sendJson(
        res,
        this.mapMediaErrorToHttpStatus(inspected.errorCode),
        { ok: false, error: inspected.error },
        req,
      );
      return;
    }

    const userAgent = typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : undefined;
    const wantsCompatMp4 =
      requestedFormat === "mp4" ||
      (requestedFormat !== "raw" && shouldAutoTranscodeVideoForUserAgent(inspected.realPath, userAgent));

    let servePath = inspected.realPath;
    let fileSize = inspected.sizeBytes;
    let mtimeMs = inspected.mtimeMs;
    let contentType = inspected.playbackContentType;
    let transcoded = false;

    if (wantsCompatMp4) {
      const compat = await ensureCompatMp4ForVideo(inspected);
      if (compat.ok) {
        servePath = compat.filePath;
        fileSize = compat.sizeBytes;
        mtimeMs = compat.mtimeMs;
        contentType = compat.mimeType;
        transcoded = compat.filePath !== inspected.realPath;
      }
    }

    if (res.writableEnded || res.destroyed) {
      return;
    }

    const etag = `"${fileSize}-${Math.trunc(mtimeMs)}${transcoded ? "-mp4" : ""}"`;
    this.applyCorsHeaders(res);

    const commonHeaders: http.OutgoingHttpHeaders = {
      "Content-Type": contentType,
      "Accept-Ranges": "bytes",
      "Content-Disposition": "inline",
      "Cache-Control": "private, max-age=300",
      ETag: etag,
      Vary: "Range, User-Agent",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; media-src 'self'",
      ...(transcoded ? { "X-Conductor-Transcoded": "h264-mp4" } : {}),
    };

    const rawRangeHeader = typeof req.headers.range === "string" ? req.headers.range.trim() : "";
    const rawIfRange = typeof req.headers["if-range"] === "string" ? req.headers["if-range"].trim() : "";
    const ifRangeAllowsPartial = !rawIfRange || rawIfRange === etag;

    if (!rawRangeHeader && req.headers["if-none-match"] === etag) {
      res.writeHead(304, commonHeaders);
      res.end();
      return;
    }

    const parsedRange =
      rawRangeHeader && ifRangeAllowsPartial
        ? parseHttpByteRange(rawRangeHeader, fileSize)
        : null;

    if (parsedRange === "invalid") {
      res.writeHead(416, {
        ...commonHeaders,
        "Content-Range": `bytes */${fileSize}`,
        "Content-Length": 0,
      });
      res.end();
      return;
    }

    if (parsedRange) {
      const { start, end } = parsedRange;
      const chunkSize = end - start + 1;
      res.writeHead(206, {
        ...commonHeaders,
        "Content-Range": `bytes ${start}-${end}/${fileSize}`,
        "Content-Length": chunkSize,
      });
      if (method === "HEAD") {
        res.end();
        return;
      }
      const stream = fs.createReadStream(servePath, { start, end });
      stream.on("error", () => {
        if (!res.headersSent) {
          this.sendJson(res, 500, { ok: false, error: "Failed to stream video file" }, req);
        } else {
          res.destroy();
        }
      });
      res.on("close", () => {
        if (!stream.destroyed) {
          stream.destroy();
        }
      });
      stream.pipe(res);
      return;
    }

    res.writeHead(200, {
      ...commonHeaders,
      "Content-Length": fileSize,
    });
    if (method === "HEAD" || fileSize === 0) {
      res.end();
      return;
    }

    const stream = fs.createReadStream(servePath);
    stream.on("error", () => {
      if (!res.headersSent) {
        this.sendJson(res, 500, { ok: false, error: "Failed to stream video file" }, req);
      } else {
        res.destroy();
      }
    });
    res.on("close", () => {
      if (!stream.destroyed) {
        stream.destroy();
      }
    });
    stream.pipe(res);
  }

  private handleSseStream(req: http.IncomingMessage, res: http.ServerResponse): void {
    req.socket?.setNoDelay(true);
    req.socket?.setKeepAlive(true, this.sseHeartbeatIntervalMs);
    res.setTimeout(0);

    this.applyCorsHeaders(res);
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders?.();

    let cleaned = false;
    const onDrain = () => {
      client.waitingDrain = false;
      const nextFrame = client.pendingFrame;
      const nextJson = client.pendingJson;
      client.pendingFrame = null;
      client.pendingJson = null;
      if (nextFrame !== null && !cleaned) {
        if (nextJson !== null && client.lastSentJson === nextJson) {
          return;
        }
        this.writeSseFrame(client, nextFrame, nextJson);
      }
    };

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      client.pendingFrame = null;
      client.pendingJson = null;
      res.off("drain", onDrain);
      res.off("close", cleanup);
      res.off("error", cleanup);
      req.off("error", cleanup);
      this.removeSseClient(client);
    };

    const client: SseClientState = {
      res,
      waitingDrain: false,
      pendingFrame: null,
      pendingJson: null,
      lastSentJson: null,
      cleanup,
    };

    res.on("drain", onDrain);
    res.on("close", cleanup);
    res.on("error", cleanup);
    req.on("error", cleanup);

    this.sseClients.add(client);

    // Send initial snapshot immediately before notifying onClientsChanged,
    // so the subsequent desktop broadcast deduplicates against client.lastSentJson.
    try {
      this.controller.syncExternalState?.();
      const snapshot = this.controller.getSnapshot();
      const json = JSON.stringify(buildRemoteSnapshot(snapshot));
      const frameBuffer = Buffer.from(`event: snapshot\ndata: ${json}\n\n`, "utf8");
      this.writeSseFrame(client, frameBuffer, json);
    } catch {
      cleanup();
      try {
        res.end();
      } catch {
        // ignore
      }
      return;
    }

    if (!cleaned) {
      this.onClientsChanged?.(this.sseClients.size);
    }
  }

  private closeAllTerminalWsClients(code: number, reason: string): void {
    for (const client of [...this.terminalWsClients]) {
      try {
        client.ws.close(code, reason);
      } catch {
        // ignore
      }
      client.cleanup();
    }
    this.terminalWsClients.clear();
  }

  private closeAllProxyWsClients(): void {
    for (const closeFn of [...this.proxyWsCleanups]) {
      try {
        closeFn();
      } catch {
        // ignore
      }
    }
    this.proxyWsCleanups.clear();
  }

  private openProxyWebSocket(
    req: http.IncomingMessage,
    socket: Duplex,
    head: Buffer,
    target: LoopbackProxyTarget,
  ): void {
    let closeHandle: (() => void) | null = null;
    closeHandle = proxyWebSocketToLoopback(req, socket, head, {
      target,
      conductorToken: this.token,
      onErrorWrite: (status, statusText, message) => {
        writeHttpUpgradeError(
          socket,
          status,
          statusText,
          JSON.stringify({ ok: false, error: message }),
        );
      },
      onClosed: () => {
        if (closeHandle) {
          this.proxyWsCleanups.delete(closeHandle);
        }
      },
    });
    this.proxyWsCleanups.add(closeHandle);
  }

  private handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    let parsedUrl: URL;
    try {
      const safeHost =
        typeof req.headers.host === "string" && req.headers.host.trim().length > 0
          ? req.headers.host.trim()
          : "localhost";
      try {
        parsedUrl = new URL(req.url ?? "/", `http://${safeHost}`);
      } catch {
        parsedUrl = new URL(req.url ?? "/", "http://localhost");
      }
    } catch {
      writeHttpUpgradeError(socket, 400, "Bad Request");
      return;
    }

    const normalizedPath = parsedUrl.pathname.replace(/\/+$/, "");
    if (normalizedPath === "/api/terminal/ws") {
      if (!this.isAuthorized(req, parsedUrl, true) && !this.hasValidMediaCookie(req)) {
        writeHttpUpgradeError(
          socket,
          401,
          "Unauthorized",
          JSON.stringify({ ok: false, error: "Unauthorized" }),
        );
        return;
      }

      try {
        this.handleTerminalWebSocket(req, socket, head, parsedUrl);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        writeHttpUpgradeError(
          socket,
          500,
          "Internal Server Error",
          JSON.stringify({ ok: false, error: message || "Failed to establish terminal WebSocket" }),
        );
      }
      return;
    }

    // Authenticated WebSocket reverse proxy for Mac loopback servers
    if (
      parsedUrl.pathname === PROXY_ROUTE_PREFIX ||
      parsedUrl.pathname.startsWith(`${PROXY_ROUTE_PREFIX}/`)
    ) {
      if (!this.isProxyAuthorized(req, parsedUrl)) {
        writeHttpUpgradeError(
          socket,
          401,
          "Unauthorized",
          JSON.stringify({ ok: false, error: "Unauthorized" }),
        );
        return;
      }
      const parsedTarget = parseProxyTargetFromPath(parsedUrl.pathname, parsedUrl.search, {
        selfPort: this.actualPort,
      });
      if (!parsedTarget.ok) {
        writeHttpUpgradeError(
          socket,
          parsedTarget.status,
          parsedTarget.status === 403 ? "Forbidden" : "Bad Request",
          JSON.stringify({ ok: false, error: parsedTarget.error }),
        );
        return;
      }
      this.openProxyWebSocket(req, socket, head, parsedTarget.target);
      return;
    }

    // Fallback WebSocket upgrade from proxied pages (Referer or conductor_proxy_target cookie)
    if (this.isProxyAuthorized(req, parsedUrl)) {
      const refTarget = extractProxyTargetFromReferer(req, parsedUrl.pathname, parsedUrl.search, {
        selfPort: this.actualPort,
      });
      const cookieTarget = !refTarget && !parsedUrl.pathname.startsWith("/api/")
        ? parseProxyTargetCookieValue(
            parseCookieHeader(req.headers.cookie).get(PROXY_TARGET_COOKIE_NAME),
            parsedUrl.pathname,
            parsedUrl.search,
            { selfPort: this.actualPort },
          )
        : null;
      const wsTarget = refTarget ?? cookieTarget;
      if (wsTarget) {
        this.openProxyWebSocket(req, socket, head, wsTarget);
        return;
      }
    }

    writeHttpUpgradeError(socket, 404, "Not Found");
  }

  private handleTerminalWebSocket(
    req: http.IncomingMessage,
    socket: Duplex,
    head: Buffer,
    parsedUrl: URL,
  ): void {
    const parseOptionalInt = (raw: string | null): number | undefined => {
      if (raw === null) return undefined;
      const trimmed = raw.trim();
      if (!/^\d+$/.test(trimmed)) return undefined;
      return Number(trimmed);
    };

    const initialSessionId = parsedUrl.searchParams.get("sessionId")?.trim() || null;
    const initialProjectPath = parsedUrl.searchParams.get("projectPath")?.trim() || null;
    const initialCwd = parsedUrl.searchParams.get("cwd")?.trim() || null;
    const initialCols = parseOptionalInt(parsedUrl.searchParams.get("cols"));
    const initialRows = parseOptionalInt(parsedUrl.searchParams.get("rows"));
    const initialAfterSeq = parseOptionalInt(parsedUrl.searchParams.get("afterSeq"));

    let clientState: TerminalWsClientState | null = null;
    let ws: RemoteWebSocketConnection | null = null;
    let cleaned = false;

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      if (clientState) {
        clientState.unsubscribe();
        clientState.unsubscribe = () => {};
        this.terminalWsClients.delete(clientState);
      }
    };

    const attachSession = (
      conn: RemoteWebSocketConnection,
      options: {
        sessionId?: string | null;
        projectPath?: string | null;
        cwd?: string | null;
        cols?: number;
        rows?: number;
        afterSeq?: number;
        forceCreate?: boolean;
      },
    ) => {
      if (!clientState || !conn.isOpen()) return;
      clientState.unsubscribe();
      clientState.unsubscribe = () => {};

      let resolved:
        | { ok: true; session: ReturnType<RemoteTerminalService["listSessions"]>[number]; recreated: boolean }
        | { ok: false; error: string };
      try {
        resolved = options.forceCreate
          ? (() => {
              const created = this.remoteTerminal.createSession({
                projectPath: options.projectPath,
                cwd: options.cwd,
                cols: options.cols,
                rows: options.rows,
              });
              return created.ok
                ? { ok: true as const, session: created.session, recreated: false }
                : created;
            })()
          : this.remoteTerminal.getOrCreateSession({
              sessionId: options.sessionId,
              projectPath: options.projectPath,
              cwd: options.cwd,
              cols: options.cols,
              rows: options.rows,
            });
      } catch (err) {
        resolved = {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }

      if (!resolved.ok) {
        conn.sendJson({
          type: "error",
          fatal: true,
          code: "pty_spawn_failed",
          message: resolved.error || "Failed to start terminal session",
        });
        return;
      }

      const session = resolved.session;
      clientState.sessionId = session.id;
      clientState.projectPath = session.projectPath;

      const replay = this.remoteTerminal.getReplay(
        session.id,
        resolved.recreated ? undefined : options.afterSeq,
      );

      clientState.unsubscribe = this.remoteTerminal.subscribe(session.id, {
        onData: (ev) => {
          conn.sendJson({
            type: "output",
            sessionId: ev.sessionId,
            data: ev.data,
            seq: ev.seq,
          });
        },
        onExit: (ev) => {
          conn.sendJson({
            type: "exit",
            sessionId: ev.sessionId,
            exitCode: ev.exitCode,
            signal: ev.signal,
          });
        },
      });

      conn.sendJson({
        type: "ready",
        session,
        replay: replay?.replay ?? "",
        seq: replay?.seq ?? 0,
        replayMode: replay?.replayMode ?? "full",
        recreated: resolved.recreated,
      });
    };

    ws = RemoteWebSocketConnection.acceptUpgrade(req, socket, head, {
      onMessage: (text) => {
        if (!clientState || !ws) return;
        let msg: Record<string, unknown>;
        try {
          const parsed = JSON.parse(text) as unknown;
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            ws.sendJson({ type: "error", message: "Message must be a JSON object" });
            return;
          }
          msg = parsed as Record<string, unknown>;
        } catch {
          ws.sendJson({ type: "error", message: "Invalid JSON message" });
          return;
        }

        const type = typeof msg.type === "string" ? msg.type.trim() : "";
        if (type === "ping") {
          ws.sendJson({
            type: "pong",
            ts: typeof msg.ts === "number" ? msg.ts : Date.now(),
          });
          return;
        }

        if (type === "input") {
          const data = typeof msg.data === "string" ? msg.data : "";
          const sid = clientState.sessionId;
          if (!sid) {
            ws.sendJson({ type: "error", message: "No active terminal session" });
            return;
          }
          if (!data) return;
          const res = this.remoteTerminal.write(sid, data);
          if (!res.ok) {
            ws.sendJson({ type: "error", message: res.error ?? "Failed to write to terminal" });
          }
          return;
        }

        if (type === "resize") {
          const sid = clientState.sessionId;
          const cols = typeof msg.cols === "number" ? msg.cols : Number(msg.cols);
          const rows = typeof msg.rows === "number" ? msg.rows : Number(msg.rows);
          if (!sid || !Number.isFinite(cols) || !Number.isFinite(rows)) {
            return;
          }
          const res = this.remoteTerminal.resize(sid, cols, rows);
          if (!res.ok) {
            ws.sendJson({ type: "error", message: res.error });
          }
          return;
        }

        if (type === "restart") {
          const prevSessionId = clientState.sessionId;
          const hasExplicitProjectPath = Object.prototype.hasOwnProperty.call(msg, "projectPath");
          const nextProjectPath = hasExplicitProjectPath
            ? typeof msg.projectPath === "string" && msg.projectPath.trim().length > 0
              ? msg.projectPath.trim()
              : null
            : clientState.projectPath;
          const nextCwd =
            typeof msg.cwd === "string" && msg.cwd.trim().length > 0 ? msg.cwd.trim() : null;
          const cols =
            typeof msg.cols === "number" && Number.isFinite(msg.cols) ? msg.cols : undefined;
          const rows =
            typeof msg.rows === "number" && Number.isFinite(msg.rows) ? msg.rows : undefined;

          clientState.unsubscribe();
          clientState.unsubscribe = () => {};
          if (prevSessionId) {
            this.remoteTerminal.closeSession(prevSessionId);
          }

          attachSession(ws, {
            projectPath: nextProjectPath,
            cwd: nextCwd,
            cols,
            rows,
            forceCreate: true,
          });
          return;
        }

        if (type === "close") {
          const sid = clientState.sessionId;
          clientState.unsubscribe();
          clientState.unsubscribe = () => {};
          clientState.sessionId = null;
          if (sid) {
            this.remoteTerminal.closeSession(sid);
            ws.sendJson({
              type: "exit",
              sessionId: sid,
              exitCode: 0,
              signal: null,
            });
          }
          return;
        }

        ws.sendJson({ type: "error", message: `Unknown message type: ${type || "(empty)"}` });
      },
      onClose: () => {
        cleanup();
      },
    });

    if (!ws || !ws.isOpen()) {
      cleanup();
      return;
    }

    clientState = {
      ws,
      sessionId: null,
      projectPath: initialProjectPath,
      unsubscribe: () => {},
      cleanup,
    };
    this.terminalWsClients.add(clientState);

    attachSession(ws, {
      sessionId: initialSessionId,
      projectPath: initialProjectPath,
      cwd: initialCwd,
      cols: initialCols,
      rows: initialRows,
      afterSeq: initialAfterSeq,
      forceCreate: false,
    });
  }
}

