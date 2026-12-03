import { execFileSync } from "node:child_process";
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
  parseConductorConnectUri,
} from "../shared/remote-access.js";
import type {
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
  isStrictLoopbackHost,
  parseConductorConnectUri,
  parseProxyTargetFromPath,
  rewriteProxiedHtml,
  rewriteProxyRedirectLocation,
};

export const DEFAULT_REMOTE_ACCESS_PORT = 4789;
const MAX_JSON_BODY_BYTES = 25 * 1024 * 1024; // 25 MiB (supports multi-image base64 uploads)
const MAX_REMOTE_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MiB decoded per image
const MAX_REMOTE_ATTACHMENTS = 10;
const SSE_HEARTBEAT_INTERVAL_MS = 15_000;
const DEFAULT_SSE_THROTTLE_MS = 200;
const SSE_MAX_BACKPRESSURE_BYTES = 512 * 1024; // 512 KiB
const REMOTE_TASK_OUTPUT_MAX_CHARS = 3_000;
const REMOTE_TASK_ACTIVITY_TITLE_MAX_CHARS = 140;
const REMOTE_TASK_ACTIVITY_DETAIL_MAX_CHARS = 200;
const REMOTE_TOOL_DETAIL_MAX_CHARS = 300;
const REMOTE_REASONING_MAX_CHARS = 4_000;
const GZIP_MIN_BYTES = 1_024;
const SERVER_KEEP_ALIVE_TIMEOUT_MS = 65_000;
const SERVER_HEADERS_TIMEOUT_MS = 70_000;

const VALID_TASK_STATUSES: ReadonlySet<AgentTaskStatus> = new Set([
  "queued",
  "running",
  "needs_input",
  "needs_review",
  "done",
  "failed",
]);

export interface TailscaleNetworkInfo {
  tailscaleIp: string | null;
  magicDnsName: string | null;
  lanIp: string | null;
}

export interface DiscoveredTailnetPeerRaw {
  id: string;
  hostName: string;
  dnsName: string | null;
  tailscaleIp: string | null;
  tailscaleIpv6: string | null;
  os: string | null;
  online: boolean;
  active: boolean;
  relay: string | null;
}

export interface RemoteBridgeController {
  getSnapshot(): AppSnapshot;
  syncExternalState?(): boolean;
  sendMessage(payload: SendMessagePayload): Promise<void>;
  stopMessage(messageId: string): Promise<void>;
  stopAllResponders(): Promise<void>;
  startFreshChat(): Promise<void>;
  selectChatSession?(sessionId: string): Promise<boolean | void>;
  deleteChatSession?(sessionId: string): void;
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
  landTask(taskId: string, options?: { createPr?: boolean }): Promise<LandTaskResult>;
  syncTaskLandStatus?(taskId: string, options?: SyncTaskLandStatusOptions): SyncTaskLandStatusResult;
  getTaskGitStatus(taskId: string): string | null;
  getTaskWorktreeStatus(taskId: string): TaskWorktreeStatus | null;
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

/**
 * Checks whether an IPv4 address lies within Tailscale's CGNAT range (100.64.0.0/10),
 * i.e. 100.64.0.0 through 100.127.255.255.
 */
export function isTailscaleIpv4(ip: string): boolean {
  const trimmed = ip.trim();
  const parts = trimmed.split(".");
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return false;
  return nums[0] === 100 && nums[1] >= 64 && nums[1] <= 127;
}

function isIpv4Family(family: string | number): boolean {
  return family === "IPv4" || family === 4;
}

export function detectTailscaleIpv4FromInterfaces(
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): string | null {
  const candidates: Array<{ name: string; address: string; priority: number }> = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    const lowerName = name.toLowerCase();
    const priority =
      lowerName.includes("tailscale") ? 0 : lowerName.startsWith("utun") ? 1 : 2;
    for (const info of entries) {
      if (info.internal || !isIpv4Family(info.family)) continue;
      if (isTailscaleIpv4(info.address)) {
        candidates.push({ name, address: info.address, priority });
      }
    }
  }
  candidates.sort((a, b) => a.priority - b.priority);
  return candidates[0]?.address ?? null;
}

export function detectLanIpv4FromInterfaces(
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]> = os.networkInterfaces(),
): string | null {
  const candidates: Array<{ address: string; priority: number }> = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries) continue;
    const lowerName = name.toLowerCase();
    // Prioritize primary Wi-Fi / Ethernet adapters across macOS (en0/en*), Windows (Wi-Fi/Ethernet), and Linux (eth*/wlan*/enp*/wlp*)
    const isVirtual =
      lowerName.includes("vethernet") ||
      lowerName.includes("docker") ||
      lowerName.includes("wsl") ||
      lowerName.includes("hyper-v") ||
      lowerName.includes("virtualbox") ||
      lowerName.includes("vmware") ||
      lowerName.startsWith("br-");
    const priority = isVirtual
      ? 4
      : lowerName === "en0" ||
          lowerName === "wi-fi" ||
          lowerName === "wifi" ||
          lowerName === "ethernet"
        ? 0
        : lowerName.startsWith("en") ||
            lowerName.startsWith("eth") ||
            lowerName.startsWith("wlan") ||
            lowerName.startsWith("wl") ||
            lowerName.includes("wi-fi") ||
            lowerName.includes("ethernet")
          ? 1
          : 2;
    for (const info of entries) {
      if (info.internal || !isIpv4Family(info.family)) continue;
      if (!isTailscaleIpv4(info.address)) {
        candidates.push({ address: info.address, priority });
      }
    }
  }
  candidates.sort((a, b) => a.priority - b.priority);
  return candidates[0]?.address ?? null;
}

function defaultRunTailscaleCli(args: string[]): string | null {
  const candidates: string[] = [];
  if (process.platform === "win32") {
    const programFiles = process.env.ProgramFiles?.trim() || "C:\\Program Files";
    const programFilesX86 = process.env["ProgramFiles(x86)"]?.trim() || "C:\\Program Files (x86)";
    const localAppData =
      process.env.LOCALAPPDATA?.trim() ||
      path.win32.join(process.env.USERPROFILE?.trim() || os.homedir(), "AppData", "Local");
    candidates.push(
      "tailscale.exe",
      "tailscale",
      path.win32.join(programFiles, "Tailscale", "tailscale.exe"),
      path.win32.join(programFilesX86, "Tailscale", "tailscale.exe"),
      path.win32.join(localAppData, "Tailscale", "tailscale.exe"),
    );
  } else {
    candidates.push(
      "tailscale",
      "/usr/local/bin/tailscale",
      "/opt/homebrew/bin/tailscale",
      "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    );
  }
  for (const bin of candidates) {
    try {
      const out = execFileSync(bin, args, {
        encoding: "utf8",
        timeout: 1500,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      if (typeof out === "string" && out.trim()) {
        return out.trim();
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

export function detectTailscaleNetwork(options?: {
  interfaces?: NodeJS.Dict<os.NetworkInterfaceInfo[]>;
  runTailscale?: (args: string[]) => string | null;
}): TailscaleNetworkInfo {
  const interfaces = options?.interfaces ?? os.networkInterfaces();
  const rawRunTailscale = options?.runTailscale ?? defaultRunTailscaleCli;
  const safeRunTailscale = (args: string[]): string | null => {
    try {
      const out = rawRunTailscale(args);
      return typeof out === "string" && out.trim() ? out.trim() : null;
    } catch {
      return null;
    }
  };

  let tailscaleIp = detectTailscaleIpv4FromInterfaces(interfaces);
  let magicDnsName: string | null = null;
  const lanIp = detectLanIpv4FromInterfaces(interfaces);
  let tailscaleExplicitlyDisconnected = false;

  const statusRaw = safeRunTailscale(["status", "--json"]);
  if (statusRaw) {
    try {
      const parsed = JSON.parse(statusRaw) as {
        BackendState?: unknown;
        TailscaleIPs?: unknown;
        Self?: { DNSName?: unknown; TailscaleIPs?: unknown };
      };
      const backendState =
        typeof parsed.BackendState === "string" ? parsed.BackendState.trim() : "";
      if (backendState && backendState.toLowerCase() !== "running") {
        // Tailscale daemon is installed but stopped / logged out — avoid returning stale data
        tailscaleExplicitlyDisconnected = true;
        tailscaleIp = null;
        magicDnsName = null;
      } else {
        const dnsRaw = typeof parsed.Self?.DNSName === "string" ? parsed.Self.DNSName.trim() : "";
        const cleanedDns = dnsRaw.replace(/\.+$/, "");
        if (cleanedDns && cleanedDns.includes(".")) {
          magicDnsName = cleanedDns;
        }
        if (!tailscaleIp) {
          const ipList = [
            ...(Array.isArray(parsed.Self?.TailscaleIPs) ? parsed.Self.TailscaleIPs : []),
            ...(Array.isArray(parsed.TailscaleIPs) ? parsed.TailscaleIPs : []),
          ];
          for (const candidate of ipList) {
            if (typeof candidate === "string" && isTailscaleIpv4(candidate)) {
              tailscaleIp = candidate.trim();
              break;
            }
          }
        }
      }
    } catch {
      // ignore malformed CLI output
    }
  }

  if (!tailscaleIp && !tailscaleExplicitlyDisconnected) {
    const ipOut = safeRunTailscale(["ip", "-4"]);
    if (ipOut) {
      for (const line of ipOut.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (isTailscaleIpv4(trimmed)) {
          tailscaleIp = trimmed;
          break;
        }
      }
    }
  }

  return { tailscaleIp, magicDnsName, lanIp };
}

/**
 * Discovers peer devices on the same Tailnet using `tailscale status --json`.
 * Returns an empty list if Tailscale is unavailable, stopped, or has no peers.
 */
export function discoverTailnetPeersFromCli(options?: {
  runTailscale?: (args: string[]) => string | null;
}): DiscoveredTailnetPeerRaw[] {
  const rawRun = options?.runTailscale ?? defaultRunTailscaleCli;
  let statusRaw: string | null = null;
  try {
    const out = rawRun(["status", "--json"]);
    statusRaw = typeof out === "string" && out.trim() ? out.trim() : null;
  } catch {
    return [];
  }
  if (!statusRaw) return [];

  try {
    const parsed = JSON.parse(statusRaw) as {
      BackendState?: unknown;
      Self?: { ID?: unknown; PublicKey?: unknown; TailscaleIPs?: unknown };
      Peer?: Record<string, Record<string, unknown>>;
    };
    const backendState =
      typeof parsed.BackendState === "string" ? parsed.BackendState.trim() : "";
    if (backendState && backendState.toLowerCase() !== "running") {
      return [];
    }
    const peerMap = parsed.Peer;
    if (!peerMap || typeof peerMap !== "object" || Array.isArray(peerMap)) {
      return [];
    }

    const selfId = typeof parsed.Self?.ID === "string" ? parsed.Self.ID.trim() : "";
    const selfIps = new Set(
      (Array.isArray(parsed.Self?.TailscaleIPs) ? parsed.Self.TailscaleIPs : [])
        .filter((v): v is string => typeof v === "string")
        .map((v) => v.trim()),
    );

    const peers: DiscoveredTailnetPeerRaw[] = [];
    for (const [peerKey, rec] of Object.entries(peerMap)) {
      if (!rec || typeof rec !== "object") continue;
      const peerId =
        typeof rec.ID === "string" && rec.ID.trim() ? rec.ID.trim() : peerKey.trim();
      if (!peerId || (selfId && peerId === selfId)) continue;

      const ips = Array.isArray(rec.TailscaleIPs)
        ? rec.TailscaleIPs.filter((v): v is string => typeof v === "string").map((v) => v.trim())
        : [];
      let tailscaleIp: string | null = null;
      let tailscaleIpv6: string | null = null;
      for (const ip of ips) {
        if (!tailscaleIp && isTailscaleIpv4(ip)) {
          tailscaleIp = ip;
        } else if (!tailscaleIpv6 && ip.includes(":")) {
          tailscaleIpv6 = ip;
        }
      }
      if (tailscaleIp && selfIps.has(tailscaleIp)) continue;

      const rawDns = typeof rec.DNSName === "string" ? rec.DNSName.trim().replace(/\.+$/, "") : "";
      const dnsName = rawDns && rawDns.includes(".") ? rawDns : null;
      const rawHostName = typeof rec.HostName === "string" ? rec.HostName.trim() : "";
      const hostName =
        rawHostName || (dnsName ? dnsName.split(".")[0] || dnsName : tailscaleIp || peerId);
      if (!tailscaleIp && !dnsName && !tailscaleIpv6) continue;

      peers.push({
        id: peerId,
        hostName,
        dnsName,
        tailscaleIp,
        tailscaleIpv6,
        os: typeof rec.OS === "string" && rec.OS.trim() ? rec.OS.trim() : null,
        online: rec.Online === true,
        active: rec.Active === true,
        relay: typeof rec.Relay === "string" && rec.Relay.trim() ? rec.Relay.trim() : null,
      });
    }

    peers.sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      if (a.active !== b.active) return a.active ? -1 : 1;
      return a.hostName.localeCompare(b.hostName);
    });
    return peers;
  } catch {
    return [];
  }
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
    });
  }
  return { ok: true, attachments: out };
}

/**
 * Projects a desktop AppSnapshot into a compact, mobile-safe payload.
 * Strips multi-MB base64 screenshot data URLs, desktop-only usage/model catalogs,
 * and verbose worker histories (full task details remain available via GET /api/tasks/:id),
 * while preserving compact right-pane browser tab metadata for mobile WebView preview sync.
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
  return [
    snapshot.activeChatSessionId ?? "",
    activeUsageSig,
    String(msgs.length),
    lastMsg ? `${lastMsg.id}:${lastMsg.isStreaming ? "1" : "0"}` : "",
    String(snapshot.activeResponderCount ?? 0),
    snapshot.isConnected ? "1" : "0",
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
  pendingFrame: string | null;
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

/**
 * Tailscale-ready HTTP + SSE + WebSocket Remote Bridge server for Conductor.
 * Exposes authenticated JSON/SSE endpoints wired directly to ConductorController,
 * real-time PTY terminal WebSocket/HTTP APIs, plus a mobile-friendly Web UI fallback at `GET /`.
 */
export class RemoteBridgeServer {
  private readonly controller: RemoteBridgeController;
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

  public getStatus(enabled?: boolean): RemoteAccessStatus {
    const running = this.isRunning();
    const port = this.actualPort ?? this.configuredPort;
    const { tailscaleIp, magicDnsName, lanIp } = this.networkInfo;
    const tailscaleUrl = tailscaleIp && port > 0 ? `http://${tailscaleIp}:${port}` : null;
    const magicDnsUrl = magicDnsName && port > 0 ? `http://${magicDnsName}:${port}` : null;
    const lanUrl = lanIp && port > 0 ? `http://${lanIp}:${port}` : null;
    const preferredHost = tailscaleIp ?? magicDnsName ?? lanIp ?? "127.0.0.1";
    const url = port > 0 ? `http://${preferredHost}:${port}` : null;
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
      this.refreshNetwork();
      return this.getStatus(true);
    }

    if (this.server) {
      await this.stop();
    }

    this.configuredPort = nextPort;
    this.host = nextHost;
    this.lastError = null;
    this.refreshNetwork();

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

    const frame = `event: snapshot\ndata: ${json}\n\n`;
    for (const client of [...this.sseClients]) {
      if (client.lastSentJson === json) {
        continue;
      }
      this.writeSseFrame(client, frame, json);
    }
  }

  private writeSseFrame(client: SseClientState, frame: string, jsonPayload: string | null): void {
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
        client.pendingFrame = frame;
        client.lastSentJson = jsonPayload;
      }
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
      }
      this.onClientsChanged?.(this.sseClients.size);
    }
  }

  private applyCorsHeaders(res: http.ServerResponse): void {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Range, If-None-Match, If-Range");
    res.setHeader(
      "Access-Control-Expose-Headers",
      "Content-Range, Accept-Ranges, Content-Length, Content-Type, ETag",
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
      const html = renderMobileFallbackHtml();
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": Buffer.byteLength(html, "utf8"),
        "Cache-Control": "no-store",
      });
      res.end(html);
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
      const text = typeof parsed.data.text === "string" ? parsed.data.text : "";
      const sanitizedAttachments = sanitizeAttachments(
        parsed.data.attachments,
        this.controller.saveRemoteImageAttachment
          ? (args) => this.controller.saveRemoteImageAttachment!(args)
          : undefined,
      );
      if (!sanitizedAttachments.ok) {
        this.sendJson(
          res,
          sanitizedAttachments.status,
          { ok: false, error: sanitizedAttachments.error },
          req,
        );
        return;
      }
      const attachments = sanitizedAttachments.attachments;
      const explicitMentions = sanitizeMentions(
        parsed.data.explicitMentions ?? parsed.data.mentions,
      );
      if (!text.trim() && attachments.length === 0) {
        this.sendJson(res, 400, { ok: false, error: "text or attachments is required" }, req);
        return;
      }

      const requestedSessionId =
        typeof parsed.data.chatSessionId === "string"
          ? parsed.data.chatSessionId.trim()
          : typeof parsed.data.sessionId === "string"
            ? parsed.data.sessionId.trim()
            : "";
      if (requestedSessionId) {
        const currentSnap = this.controller.getSnapshot();
        const serverActiveId = currentSnap.activeChatSessionId?.trim() ?? "";
        if (serverActiveId && requestedSessionId !== serverActiveId) {
          const existsOnServer = (currentSnap.chatSessions ?? []).some(
            (s) => s.id === requestedSessionId,
          );
          this.sendJson(
            res,
            409,
            {
              ok: false,
              reason: existsOnServer ? "session_mismatch" : "session_not_found",
              error: existsOnServer
                ? "アクティブなチャットセッションが切り替わっています。最新セッションに同期してから再送信してください。"
                : "指定されたチャットセッションは存在しません。最新のセッション一覧に同期しました。",
              activeChatSessionId: serverActiveId,
              snapshot: buildRemoteSnapshot(currentSnap),
            },
            req,
          );
          return;
        }
      }

      await this.controller.sendMessage({
        text,
        attachments,
        ...(explicitMentions && explicitMentions.length > 0 ? { mentions: explicitMentions } : {}),
      });
      this.sendJson(
        res,
        200,
        { ok: true, snapshot: buildRemoteSnapshot(this.controller.getSnapshot()) },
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
        const worktreeStatus = skipGit ? null : this.controller.getTaskWorktreeStatus(task.id);
        const gitStatus = skipGit ? null : this.controller.getTaskGitStatus(task.id);
        this.sendJson(
          res,
          200,
          {
            ok: true,
            task,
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
      client.pendingFrame = null;
      if (nextFrame !== null && !cleaned) {
        this.writeSseFrame(client, nextFrame, client.lastSentJson);
      }
    };

    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      client.pendingFrame = null;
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
      const frame = `event: snapshot\ndata: ${json}\n\n`;
      this.writeSseFrame(client, frame, json);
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

export function renderMobileFallbackHtml(): string {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover" />
  <title>Conductor Remote</title>
  <style>
    :root {
      --bg: #0f1115;
      --surface: #161a22;
      --surface2: #1f2430;
      --surface3: #12151c;
      --border: #2a3040;
      --border-soft: rgba(148, 163, 184, 0.16);
      --text: #f4f4f6;
      --text-secondary: #d4d8e2;
      --muted: #9ca3af;
      --accent: #6366f1;
      --accent-soft: rgba(99, 102, 241, 0.16);
      --accent-border: rgba(99, 102, 241, 0.36);
      --ok: #10b981;
      --ok-soft: rgba(16, 185, 129, 0.15);
      --ok-border: rgba(16, 185, 129, 0.35);
      --warn: #f59e0b;
      --warn-soft: rgba(245, 158, 11, 0.16);
      --warn-border: rgba(245, 158, 11, 0.36);
      --err: #ef4444;
      --err-soft: rgba(239, 68, 68, 0.15);
      --err-border: rgba(239, 68, 68, 0.36);
      --sky: #38bdf8;
      --sky-soft: rgba(56, 189, 248, 0.15);
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0; padding: 0; height: 100%; width: 100%;
      background: var(--bg); color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Hiragino Sans", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    body { display: flex; flex-direction: column; overflow: hidden; }
    header {
      display: flex; align-items: center; justify-content: space-between;
      padding: 10px 14px; background: var(--surface);
      border-bottom: 1px solid var(--border); gap: 8px; flex-shrink: 0;
    }
    .brand { display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 15px; min-width: 0; }
    .dot { width: 9px; height: 9px; border-radius: 99px; background: var(--muted); display: inline-block; flex-shrink: 0; }
    .dot.live { background: var(--ok); box-shadow: 0 0 8px var(--ok); }
    .dot.warn { background: var(--warn); }
    .dot.err { background: var(--err); }
    .spinner {
      width: 13px; height: 13px; border-radius: 99px;
      border: 2px solid rgba(165, 180, 252, 0.25);
      border-top-color: #818cf8;
      animation: spin 0.8s linear infinite;
      display: inline-block; flex-shrink: 0;
    }
    .live-pulse {
      width: 7px; height: 7px; border-radius: 99px; background: #818cf8;
      display: inline-block; flex-shrink: 0;
      animation: pulse 1.3s ease-in-out infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
    @keyframes pulse { 0%, 100% { opacity: 1; transform: scale(1); } 50% { opacity: 0.4; transform: scale(0.85); } }
    .btn {
      border: 1px solid var(--border); background: var(--surface2); color: var(--text);
      border-radius: 10px; padding: 7px 11px; font-size: 12.5px; font-weight: 600;
      cursor: pointer; display: inline-flex; align-items: center; gap: 5px;
      white-space: nowrap;
    }
    .btn.sm { padding: 5px 9px; font-size: 11.5px; border-radius: 8px; }
    .btn.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
    .btn.danger { background: var(--err-soft); border-color: var(--err-border); color: #fca5a5; }
    .btn.ok { background: var(--ok-soft); border-color: var(--ok-border); color: #6ee7b7; }
    .btn.warn { background: var(--warn-soft); border-color: var(--warn-border); color: #fcd34d; }
    .btn:disabled { opacity: .45; cursor: not-allowed; }
    .tabs {
      display: flex; background: var(--surface); border-top: 1px solid var(--border);
      padding-bottom: env(safe-area-inset-bottom, 0px); flex-shrink: 0;
    }
    .tab {
      flex: 1; padding: 11px 3px; text-align: center; font-size: 11.5px; font-weight: 600;
      color: var(--muted); background: none; border: none; cursor: pointer;
      display: inline-flex; align-items: center; justify-content: center; gap: 3px;
      white-space: nowrap; min-width: 0;
    }
    .tab.active { color: #a5b4fc; border-top: 2px solid var(--accent); }
    .tab-badge {
      background: var(--accent); color: #fff; font-size: 10px; font-weight: 700;
      padding: 1px 6px; border-radius: 99px; line-height: 1.4;
    }
    main { flex: 1; min-height: 0; overflow: hidden; display: flex; flex-direction: column; position: relative; }
    .view { display: none; flex: 1; min-height: 0; overflow: hidden; flex-direction: column; }
    .view.active { display: flex; }
    .scroll {
      flex: 1; min-height: 0; overflow-y: auto; -webkit-overflow-scrolling: touch;
      padding: 12px 14px; display: flex; flex-direction: column; gap: 10px;
    }
    .scroll > *, .sheet-body > * { flex-shrink: 0; }
    .msg {
      max-width: 92%; padding: 10px 12px; border-radius: 14px;
      font-size: 13.5px; line-height: 1.55; word-break: break-word;
      user-select: text; -webkit-user-select: text; -webkit-touch-callout: default;
    }
    .msg.user { align-self: flex-end; background: var(--accent); color: #fff; border-bottom-right-radius: 4px; }
    .msg-body.user-text { white-space: pre-wrap; word-break: break-word; user-select: text; -webkit-user-select: text; }
    .msg.assistant { align-self: flex-start; background: var(--surface2); border: 1px solid var(--border); border-bottom-left-radius: 4px; width: 100%; max-width: 96%; }
    .msg.system, .msg.taskEvent {
      align-self: stretch; max-width: 100%; background: var(--surface);
      border: 1px solid var(--border); font-size: 12.5px; color: var(--text-secondary);
    }
    .msg.taskEvent.has-task { border-color: var(--accent-border); }
    .meta {
      font-size: 11px; color: var(--muted); margin-bottom: 5px; display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
      user-select: none; -webkit-user-select: none;
    }
    .msg-actions {
      display: flex; align-items: center; justify-content: flex-start; gap: 6px; margin-top: 8px; flex-wrap: wrap;
      user-select: none; -webkit-user-select: none;
    }
    .msg.user .msg-actions { justify-content: flex-end; margin-top: 6px; }
    .msg.taskEvent .msg-actions { justify-content: space-between; }
    .copy-btn {
      border: 1px solid var(--border); background: rgba(255,255,255,0.04); color: var(--muted);
      border-radius: 7px; padding: 3px 8px; font-size: 11px; font-weight: 600;
      cursor: pointer; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap;
      user-select: none; -webkit-user-select: none; transition: background 0.15s, border-color 0.15s, color 0.15s;
    }
    .copy-btn:active { opacity: 0.8; }
    .copy-btn.copied { background: var(--ok-soft); border-color: var(--ok-border); color: #6ee7b7; }
    .msg.user .copy-btn {
      background: rgba(255,255,255,0.14); border-color: rgba(255,255,255,0.28); color: rgba(255,255,255,0.92);
    }
    .msg.user .copy-btn.copied {
      background: rgba(16,185,129,0.28); border-color: rgba(110,231,183,0.65); color: #ecfdf5;
    }
    button, .btn, .tab, .filter-pill, .chip, .tool-log-toggle {
      user-select: none; -webkit-user-select: none;
    }
    .chip {
      display: inline-flex; align-items: center; gap: 4px; font-size: 11px; font-weight: 600;
      padding: 2px 8px; border-radius: 99px; background: var(--accent-soft); color: #c7d2fe;
      max-width: 100%;
    }
    .chip.code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; border-radius: 6px; border: 1px solid var(--accent-border); }
    .chip.neutral { background: rgba(148,163,184,0.14); color: var(--text-secondary); }
    .chip.running { background: var(--accent-soft); color: #a5b4fc; border: 1px solid var(--accent-border); }
    .chip.needs_input { background: rgba(249,115,22,0.18); color: #fdba74; border: 1px solid rgba(249,115,22,0.45); }
    .chip.needs_review { background: var(--warn-soft); color: #fcd34d; border: 1px solid var(--warn-border); }
    .card.task-card.needs_input { border-color: rgba(249,115,22,0.5); background: rgba(249,115,22,0.08); }
    .chip.done { background: var(--ok-soft); color: #6ee7b7; border: 1px solid var(--ok-border); }
    .chip.failed { background: var(--err-soft); color: #fca5a5; border: 1px solid var(--err-border); }
    .chip.queued { background: rgba(148,163,184,0.15); color: var(--muted); }
    .chip.warn { background: var(--warn-soft); color: #fcd34d; border: 1px solid var(--warn-border); }
    .chip.ok { background: var(--ok-soft); color: #6ee7b7; border: 1px solid var(--ok-border); }
    .chip.err { background: var(--err-soft); color: #fca5a5; border: 1px solid var(--err-border); }
    .composer-wrap {
      border-top: 1px solid var(--border); background: var(--surface); padding: 8px 10px;
      display: flex; flex-direction: column; gap: 6px; flex-shrink: 0;
    }
    .mentions-bar { display: flex; flex-wrap: wrap; gap: 6px; }
    .composer { display: flex; gap: 6px; align-items: flex-end; }
    textarea, input {
      width: 100%; background: var(--bg); color: var(--text);
      border: 1px solid var(--border); border-radius: 10px;
      padding: 9px 11px; font-size: 14px; font-family: inherit; outline: none;
    }
    textarea:focus, input:focus { border-color: var(--accent); }
    .tasks-toolbar {
      padding: 10px 14px; background: var(--surface); border-bottom: 1px solid var(--border);
      display: flex; flex-direction: column; gap: 8px; flex-shrink: 0;
    }
    .pill-row { display: flex; gap: 6px; overflow-x: auto; padding-bottom: 2px; }
    .pill-row::-webkit-scrollbar { display: none; }
    .filter-pill {
      border: 1px solid var(--border); background: var(--surface2); color: var(--muted);
      border-radius: 99px; padding: 4px 10px; font-size: 11.5px; font-weight: 600;
      cursor: pointer; white-space: nowrap; display: inline-flex; align-items: center; gap: 5px;
    }
    .filter-pill.active { background: var(--accent-soft); border-color: var(--accent-border); color: #e0e7ff; }
    .card {
      background: var(--surface); border: 1px solid var(--border); border-radius: 14px;
      padding: 12px; display: flex; flex-direction: column; gap: 7px;
    }
    .card.task-card { cursor: pointer; transition: border-color 0.15s ease; }
    .card.task-card:active { border-color: var(--accent); }
    .card.task-card.running { border-color: var(--accent-border); }
    .task-title { font-size: 14px; font-weight: 650; line-height: 1.4; color: var(--text); word-break: break-word; }
    .task-step-line {
      font-size: 12px; color: var(--text-secondary); display: flex; align-items: center; gap: 6px;
      line-height: 1.4; word-break: break-word;
    }
    .task-preview-line {
      font-size: 11.5px; color: var(--muted); line-height: 1.45;
      display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
      word-break: break-word;
    }
    .group-title {
      font-size: 11.5px; font-weight: 700; color: var(--muted);
      letter-spacing: .04em; margin-top: 4px; display: flex; align-items: center; gap: 6px;
    }
    .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .row-left { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
    .toast {
      position: fixed; top: 58px; left: 14px; right: 14px; z-index: 80;
      background: #1e293b; border: 1px solid var(--border); color: var(--text);
      padding: 10px 12px; border-radius: 10px; font-size: 12.5px; display: none;
      box-shadow: 0 10px 25px rgba(0,0,0,0.4);
    }
    .modal-bg {
      position: fixed; inset: 0; background: rgba(0,0,0,.7); z-index: 50;
      display: none; align-items: flex-end; justify-content: center;
    }
    .modal-bg.open { display: flex; }
    .sheet {
      width: 100%; max-width: 680px; max-height: 92vh; height: 88vh;
      background: var(--surface); border-top-left-radius: 18px; border-top-right-radius: 18px;
      border-top: 1px solid var(--border); display: flex; flex-direction: column; overflow: hidden;
    }
    .sheet.compact { height: auto; max-height: 75vh; }
    .sheet-header {
      padding: 12px 14px; border-bottom: 1px solid var(--border);
      background: var(--surface); display: flex; flex-direction: column; gap: 8px; flex-shrink: 0;
    }
    .sheet-body {
      flex: 1; min-height: 0; overflow-y: auto; -webkit-overflow-scrolling: touch;
      padding: 14px; display: flex; flex-direction: column; gap: 12px;
      padding-bottom: calc(20px + env(safe-area-inset-bottom, 0px));
    }
    .section-label {
      font-size: 11px; font-weight: 700; color: var(--muted); text-transform: uppercase;
      letter-spacing: 0.05em; display: flex; align-items: center; justify-content: space-between; gap: 8px;
    }
    .step-banner {
      background: var(--accent-soft); border: 1px solid var(--accent-border);
      border-radius: 12px; padding: 10px 12px; display: flex; flex-direction: column; gap: 5px;
    }
    .step-banner.error { background: var(--err-soft); border-color: var(--err-border); }
    .step-banner.done { background: var(--ok-soft); border-color: var(--ok-border); }
    .step-banner-main { display: flex; align-items: center; gap: 8px; font-size: 12.5px; font-weight: 600; color: #e0e7ff; }
    .step-banner.error .step-banner-main { color: #fecaca; }
    .step-banner.done .step-banner-main { color: #a7f3d0; }
    .step-banner-sub { font-size: 11px; color: var(--muted); display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .panel-box {
      background: var(--surface3); border: 1px solid var(--border); border-radius: 12px;
      padding: 12px; display: flex; flex-direction: column; gap: 8px;
      user-select: text; -webkit-user-select: text; -webkit-touch-callout: default;
    }
    .task-detail-title {
      font-size: 15px; font-weight: 700; line-height: 1.35; word-break: break-word;
      user-select: text; -webkit-user-select: text; -webkit-touch-callout: default;
    }
    .activity-item {
      border-radius: 10px; border: 1px solid var(--border); padding: 9px 11px;
      background: var(--surface2); display: flex; flex-direction: column; gap: 5px;
      user-select: text; -webkit-user-select: text; -webkit-touch-callout: default;
    }
    .activity-item.error { background: var(--err-soft); border-color: var(--err-border); }
    .activity-item.message { background: rgba(99, 102, 241, 0.09); border-color: var(--accent-border); }
    .activity-item.system { background: rgba(56, 189, 248, 0.08); border-color: rgba(56, 189, 248, 0.25); }
    .activity-item.file { background: rgba(16, 185, 129, 0.08); border-color: rgba(16, 185, 129, 0.25); }
    .activity-head {
      display: flex; align-items: flex-start; justify-content: space-between; gap: 8px;
      font-size: 12px; font-weight: 600; color: var(--text); word-break: break-word;
    }
    .activity-time { font-size: 10.5px; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; flex-shrink: 0; }
    .tool-log-box {
      border: 1px solid var(--border); border-radius: 12px; background: var(--surface3); overflow: hidden;
    }
    .tool-log-toggle {
      width: 100%; background: none; border: none; color: var(--text-secondary);
      padding: 10px 12px; display: flex; align-items: center; justify-content: space-between; gap: 8px;
      font-size: 12px; font-weight: 600; cursor: pointer; text-align: left;
    }
    .tool-log-toggle:hover { background: rgba(255,255,255,0.03); }
    .tool-log-list {
      border-top: 1px solid var(--border); max-height: 360px; overflow-y: auto; -webkit-overflow-scrolling: touch;
    }
    .tool-log-item {
      padding: 9px 11px; border-bottom: 1px solid var(--border-soft);
      display: flex; flex-direction: column; gap: 4px;
      user-select: text; -webkit-user-select: text; -webkit-touch-callout: default;
    }
    .tool-log-item:last-child { border-bottom: none; }
    .tool-log-title {
      display: flex; align-items: flex-start; gap: 6px; font-size: 11.5px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--text);
      word-break: break-word;
    }
    .tool-log-idx { color: var(--muted); font-size: 10.5px; flex-shrink: 0; }
    pre {
      margin: 0; background: var(--bg); border: 1px solid var(--border); border-radius: 9px;
      padding: 9px 10px; font-size: 11.5px; line-height: 1.5;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      overflow-x: auto; white-space: pre-wrap; word-break: break-word; color: var(--text-secondary);
      user-select: text; -webkit-user-select: text; -webkit-touch-callout: default;
    }
    .code-block-wrap {
      margin: 8px 0; border: 1px solid var(--border); border-radius: 10px; overflow: hidden;
      background: var(--bg);
    }
    .code-block-header {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 5px 10px; background: var(--surface); border-bottom: 1px solid var(--border-soft);
      user-select: none; -webkit-user-select: none;
    }
    .code-block-lang {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px;
      font-weight: 600; color: var(--muted); text-transform: lowercase;
    }
    .code-block-wrap pre {
      margin: 0; border: none; border-radius: 0; padding: 10px 11px;
      white-space: pre; word-break: normal; overflow-x: auto;
    }
    .code-block-wrap pre code {
      background: none; padding: 0; font-size: 12px; color: var(--text);
      user-select: text; -webkit-user-select: text; -webkit-touch-callout: default;
    }
    .md-body { display: flex; flex-direction: column; gap: 8px; white-space: normal; user-select: text; -webkit-user-select: text; }
    .md-text { white-space: pre-wrap; word-break: break-word; user-select: text; -webkit-user-select: text; }
    .md-code {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px; background: rgba(0,0,0,.28); padding: 1px 5px; border-radius: 5px;
    }
    .media-card {
      background: var(--bg); border: 1px solid var(--border); border-radius: 12px;
      overflow: hidden; margin-top: 4px; margin-bottom: 4px; max-width: 100%;
    }
    .media-img-wrap { position: relative; background: #090b10; display: flex; justify-content: center; cursor: zoom-in; }
    .media-img {
      display: block; max-width: 100%; max-height: 300px; width: auto; height: auto; object-fit: contain;
    }
    .media-video {
      display: block; width: 100%; max-height: 280px; background: #000;
    }
    .media-footer {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 7px 10px; background: var(--surface); border-top: 1px solid var(--border);
      font-size: 11.5px; color: var(--muted);
    }
    .media-caption { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; }
    .media-caption-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text); font-weight: 500; }
    .media-badge {
      font-size: 10px; font-weight: 700; padding: 2px 6px; border-radius: 6px;
      background: var(--accent-soft); color: #c7d2fe; flex-shrink: 0;
    }
    .media-btn {
      border: 1px solid var(--border); background: var(--surface2); color: var(--text);
      border-radius: 7px; padding: 4px 8px; font-size: 11px; font-weight: 600;
      cursor: pointer; flex-shrink: 0;
    }
    .media-error {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 9px 10px; border-radius: 10px;
      background: rgba(239,68,68,.12); border: 1px solid rgba(239,68,68,.35);
      color: #fca5a5; font-size: 12px;
    }
    .att-grid { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 6px; }
    .att-thumb {
      width: 112px; height: 84px; object-fit: cover; border-radius: 9px;
      border: 1px solid var(--border); background: #090b10; cursor: zoom-in;
    }
    .lightbox-bg {
      position: fixed; inset: 0; z-index: 90; background: rgba(6,8,12,.94);
      display: none; flex-direction: column;
    }
    .lightbox-bg.open { display: flex; }
    .lightbox-head {
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      padding: 12px 14px; background: rgba(15,17,21,.9); border-bottom: 1px solid var(--border);
    }
    .lightbox-title {
      font-size: 13.5px; font-weight: 600; color: var(--text);
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1;
    }
    .lightbox-stage {
      flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center;
      padding: 12px; overflow: hidden;
    }
    .lightbox-stage img {
      max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 8px;
    }
    .lightbox-stage video {
      max-width: 100%; max-height: 100%; width: 100%; background: #000; border-radius: 8px;
    }
    .detail-pre { max-height: 180px; overflow-y: auto; font-size: 11px; }
    .md { font-size: 13.5px; line-height: 1.6; color: var(--text); word-break: break-word; user-select: text; -webkit-user-select: text; -webkit-touch-callout: default; }
    .md > *:first-child { margin-top: 0; }
    .md > *:last-child { margin-bottom: 0; }
    .md h1, .md h2, .md h3, .md h4 { margin: 12px 0 6px; line-height: 1.35; color: var(--text); }
    .md h1 { font-size: 17px; border-bottom: 1px solid var(--border); padding-bottom: 4px; }
    .md h2 { font-size: 15.5px; border-bottom: 1px solid var(--border-soft); padding-bottom: 3px; }
    .md h3 { font-size: 14px; }
    .md p { margin: 6px 0; }
    .md ul, .md ol { margin: 6px 0; padding-left: 20px; }
    .md li { margin: 3px 0; }
    .md blockquote {
      margin: 8px 0; padding: 6px 10px; border-left: 3px solid var(--accent);
      background: rgba(99, 102, 241, 0.08); border-radius: 0 8px 8px 0; color: var(--text-secondary);
    }
    .md code {
      background: rgba(148,163,184,0.16); padding: 1px 5px; border-radius: 5px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px;
    }
    .md pre { margin: 8px 0; }
    .md pre code { background: none; padding: 0; font-size: 11.5px; }
    .md a { color: #93c5fd; text-decoration: underline; word-break: break-all; }
    .md hr { border: none; border-top: 1px solid var(--border); margin: 10px 0; }
    .md-table-wrap { overflow-x: auto; margin: 8px 0; border: 1px solid var(--border); border-radius: 8px; }
    .md table { width: 100%; border-collapse: collapse; font-size: 12px; }
    .md th, .md td { padding: 6px 8px; border-bottom: 1px solid var(--border-soft); text-align: left; }
    .md th { background: var(--surface2); font-weight: 600; }
    .md-media-card {
      margin: 8px 0; border: 1px solid var(--border); border-radius: 10px;
      overflow: hidden; background: var(--bg);
    }
    .md-media-card img {
      display: block; width: 100%; max-height: 320px; object-fit: contain;
      background: #090b10; cursor: zoom-in;
    }
    .md-media-card video {
      display: block; width: 100%; max-height: 340px; background: #000;
    }
    .md-media-caption {
      padding: 6px 10px; font-size: 11px; color: var(--muted);
      border-top: 1px solid var(--border-soft); word-break: break-all;
    }
    .md-media-loading {
      padding: 12px; font-size: 12px; color: var(--muted); display: flex; align-items: center; gap: 8px;
    }
    .tool-chips-row { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 6px; }
    .tool-chip {
      font-size: 11px; padding: 2px 7px; border-radius: 99px;
      background: rgba(148,163,184,0.12); border: 1px solid var(--border);
      color: var(--text-secondary); display: inline-flex; align-items: center; gap: 4px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .tool-chip.err { background: var(--err-soft); border-color: var(--err-border); color: #fca5a5; }
    .term-topbar {
      display: flex; align-items: center; gap: 6px; padding: 8px 10px;
      background: #141821; border-bottom: 1px solid #272d3d; flex-shrink: 0;
    }
    .term-select {
      flex: 1; min-width: 0; background: #1d2230; color: var(--text);
      border: 1px solid #272d3d; border-radius: 9px; padding: 6px 8px;
      font-size: 12px; font-weight: 600; outline: none;
    }
    .term-status-pill {
      display: inline-flex; align-items: center; gap: 5px;
      padding: 4px 8px; border-radius: 99px; font-size: 11px; font-weight: 600;
      border: 1px solid #272d3d; background: rgba(148,163,184,0.12); color: var(--muted);
      white-space: nowrap; flex-shrink: 0; cursor: pointer;
    }
    .term-status-pill.connected { background: var(--ok-soft); border-color: var(--ok-border); color: #6ee7b7; cursor: default; }
    .term-status-pill.connecting, .term-status-pill.reconnecting { background: var(--warn-soft); border-color: var(--warn-border); color: #fcd34d; }
    .term-status-pill.error { background: var(--err-soft); border-color: var(--err-border); color: #fca5a5; }
    .term-status-pill.exited { background: var(--warn-soft); border-color: var(--warn-border); color: #fcd34d; }
    .term-cwd-bar {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 4px 10px; background: #12151c; border-bottom: 1px solid #202636;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10.5px; color: var(--muted);
      flex-shrink: 0;
    }
    .term-viewport-wrap {
      flex: 1; min-height: 0; position: relative; background: #0f1115; display: flex; flex-direction: column;
    }
    .term-output {
      flex: 1; min-height: 0; overflow-y: auto; -webkit-overflow-scrolling: touch;
      padding: 10px 12px; margin: 0; border: none; border-radius: 0; background: #0f1115;
      color: #e4e4e7; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 12.5px; line-height: 1.45; white-space: pre-wrap; word-break: break-all;
    }
    .term-overlay {
      position: absolute; inset: 0; display: none; flex-direction: column;
      align-items: center; justify-content: center; gap: 10px; padding: 24px;
      text-align: center; background: rgba(15, 17, 21, 0.94); z-index: 4;
    }
    .term-overlay.open { display: flex; }
    .term-overlay-card {
      max-width: 360px; width: 100%; background: #161a22; border: 1px solid #272d3d;
      border-radius: 14px; padding: 16px; display: flex; flex-direction: column;
      align-items: center; gap: 10px;
    }
    .term-overlay-card.error { border-color: var(--err-border); }
    .term-overlay-title { font-size: 14px; font-weight: 700; color: var(--text); }
    .term-overlay-detail { font-size: 12px; color: var(--text-secondary); line-height: 1.5; word-break: break-word; }
    .term-overlay-hint { font-size: 11px; color: var(--muted); line-height: 1.45; }
    .term-banner {
      display: none; align-items: center; justify-content: space-between; gap: 8px;
      padding: 8px 12px; font-size: 12px; border-top: 1px solid #272d3d; flex-shrink: 0;
    }
    .term-banner.open { display: flex; }
    .term-banner.error { background: var(--err-soft); color: #fecaca; border-top-color: var(--err-border); }
    .term-banner.warn { background: var(--warn-soft); color: #fde68a; border-top-color: var(--warn-border); }
    .term-aux-bar {
      display: flex; gap: 6px; overflow-x: auto; padding: 6px 10px;
      background: #141821; border-top: 1px solid #272d3d; flex-shrink: 0;
    }
    .term-aux-bar::-webkit-scrollbar { display: none; }
    .term-key {
      border: 1px solid #272d3d; background: #1d2230; color: #e4e4e7;
      border-radius: 7px; padding: 5px 9px; font-size: 11.5px; font-weight: 600;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace; cursor: pointer; white-space: nowrap;
    }
    .term-key.danger { background: var(--err-soft); border-color: var(--err-border); color: #fca5a5; }
    .term-key:disabled { opacity: 0.45; cursor: not-allowed; }
    .term-input-bar {
      display: flex; gap: 6px; align-items: center; padding: 8px 10px;
      background: #141821; border-top: 1px solid #202636; flex-shrink: 0;
    }
    .term-input-bar input {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px;
      padding: 8px 10px;
    }
    .term-jump-btn {
      position: absolute; right: 12px; bottom: 12px; z-index: 3;
      display: none; align-items: center; gap: 5px;
      background: rgba(20, 24, 33, 0.95); color: #e4e4e7;
      border: 1px solid rgba(99, 102, 241, 0.6); border-radius: 99px;
      padding: 6px 11px; font-size: 11.5px; font-weight: 600; cursor: pointer;
    }
    .term-jump-btn.visible { display: inline-flex; }
    .browser-tabs-strip {
      display: flex; align-items: center; gap: 6px; overflow-x: auto;
      padding: 8px 10px; background: var(--surface); border-bottom: 1px solid var(--border);
      flex-shrink: 0;
    }
    .browser-tabs-strip::-webkit-scrollbar { display: none; }
    .browser-tab-pill {
      display: inline-flex; align-items: center; gap: 6px; max-width: 210px;
      padding: 5px 10px; border-radius: 99px; font-size: 11.5px; font-weight: 600;
      border: 1px solid var(--border); background: var(--surface2); color: var(--text-secondary);
      cursor: pointer; white-space: nowrap; flex-shrink: 0;
    }
    .browser-tab-pill.active {
      background: var(--accent-soft); border-color: var(--accent-border); color: #e0e7ff;
    }
    .browser-tab-title {
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 140px;
    }
    .browser-tab-mac-dot {
      width: 6px; height: 6px; border-radius: 99px; background: var(--ok); flex-shrink: 0;
    }
    .browser-toolbar {
      display: flex; align-items: center; gap: 5px; padding: 7px 10px;
      background: #141821; border-bottom: 1px solid var(--border); flex-shrink: 0;
    }
    .browser-url-form {
      flex: 1; min-width: 0; display: flex; align-items: center; gap: 5px;
      background: var(--bg); border: 1px solid var(--border); border-radius: 9px;
      padding: 2px 6px;
    }
    .browser-url-form:focus-within { border-color: var(--accent); }
    .browser-mode-badge {
      font-size: 10px; font-weight: 700; padding: 2px 6px; border-radius: 6px;
      background: var(--accent-soft); color: #c7d2fe; flex-shrink: 0;
    }
    .browser-mode-badge.direct { background: var(--sky-soft); color: #7dd3fc; }
    .browser-url-input {
      border: none; background: transparent; padding: 5px 4px; font-size: 12px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace; color: var(--text);
      min-width: 0; flex: 1;
    }
    .browser-url-input:focus { border: none; }
    .browser-stage {
      flex: 1; min-height: 0; position: relative; background: #0f1115;
      display: flex; flex-direction: column;
    }
    .browser-frame {
      flex: 1; width: 100%; height: 100%; border: none; background: #fff; display: none;
    }
    .browser-frame.visible { display: block; }
    .browser-empty {
      flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center;
      padding: 24px; text-align: center; gap: 10px; color: var(--muted);
    }
    .file-link {
      color: #a5b4fc !important; text-decoration: underline; text-decoration-color: rgba(165,180,252,.5);
      text-underline-offset: 2px; cursor: pointer;
    }
    .file-link code {
      color: #c7d2fe; background: rgba(99,102,241,.18);
    }
    .file-viewer-bg { z-index: 85; }
    .file-viewer-sheet {
      max-height: 92dvh; height: 90dvh; display: flex; flex-direction: column;
    }
    .fv-path-bar {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 6px 14px; background: #10131a; border-bottom: 1px solid var(--border);
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; color: var(--muted);
      flex-shrink: 0;
    }
    .fv-path-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; min-width: 0; }
    .fv-tabs { display: flex; align-items: center; gap: 6px; padding: 8px 14px 0; flex-shrink: 0; }
    .fv-tab {
      border: 1px solid var(--border); background: var(--surface2); color: var(--text-secondary);
      border-radius: 8px; padding: 4px 10px; font-size: 11.5px; font-weight: 600; cursor: pointer;
    }
    .fv-tab.active {
      background: var(--accent-soft); border-color: var(--accent-border); color: #e0e7ff;
    }
    .fv-body {
      flex: 1; min-height: 0; overflow-y: auto; -webkit-overflow-scrolling: touch;
      padding: 12px 14px; display: flex; flex-direction: column; gap: 10px;
    }
    .fv-body.fv-html-mode {
      padding: 0; overflow: hidden; gap: 0;
    }
    .fv-html-frame {
      width: 100%; height: 100%; flex: 1; min-height: 0; border: 0; background: #ffffff;
      display: block;
    }
    .msg.user .md { font-size: 14px; }
    .msg.user .md a.file-link { color: #c7d2fe; }
    .fv-code-wrap {
      background: #0c0e14; border: 1px solid var(--border); border-radius: 10px;
      overflow: auto; -webkit-overflow-scrolling: touch; font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px; line-height: 1.55;
    }
    .fv-code-table { width: 100%; border-collapse: collapse; }
    .fv-code-wrap.nowrap .fv-code-cell { white-space: pre; word-break: normal; }
    .fv-code-wrap.wrap .fv-code-cell { white-space: pre-wrap; word-break: break-word; }
    .fv-line.hl { background: rgba(99, 102, 241, 0.22); }
    .fv-ln {
      user-select: none; text-align: right; color: #64748b; padding: 0 10px 0 8px;
      border-right: 1px solid rgba(148,163,184,.12); vertical-align: top; width: 1%; white-space: nowrap;
      font-size: 11px;
    }
    .fv-code-cell { padding: 0 12px; color: #e2e8f0; vertical-align: top; }
    .tok-kw { color: #c084fc; font-weight: 600; }
    .tok-str { color: #86efac; }
    .tok-num { color: #fdba74; }
    .tok-cmt { color: #64748b; font-style: italic; }
    .tok-type { color: #7dd3fc; }
  </style>
</head>
<body>
  <header>
    <div class="brand">
      <span id="connDot" class="dot"></span>
      <span>Conductor Remote</span>
    </div>
    <div style="display:flex;gap:6px;">
      <button id="stopAllBtn" class="btn sm danger" style="display:none;" onclick="stopAll()">停止</button>
      <button id="newChatBtn" class="btn sm" style="display:none;" onclick="newChat()">新規</button>
    </div>
  </header>

  <div id="toast" class="toast"></div>

  <main>
    <!-- Auth / Connect View -->
    <section id="view-auth" class="view active">
      <div class="scroll">
        <div class="card">
          <div style="font-size:15px;font-weight:700;">Conductor に接続</div>
          <div style="font-size:12.5px;color:var(--muted);">
            デスクトップの Conductor 設定 → Remote Access に表示されている Bearer Token または <code>conductor://connect?...</code> URI を貼り付けてください。
          </div>
          <label style="font-size:12px;color:var(--muted);">接続 URI (任意・一括貼り付け)</label>
          <input id="uriInput" placeholder="conductor://connect?url=...&token=..." oninput="handleUriPaste(this.value)" />
          <label style="font-size:12px;color:var(--muted);">Bearer Token</label>
          <input id="tokenInput" type="password" placeholder="トークンを入力" />
          <button class="btn primary" style="justify-content:center;padding:11px;" onclick="connectWithToken()">接続する</button>
        </div>
      </div>
    </section>

    <!-- Chat View -->
    <section id="view-chat" class="view">
      <div id="chatScroll" class="scroll"></div>
      <div class="composer-wrap">
        <div id="selectedMentions" class="mentions-bar"></div>
        <div class="composer">
          <button class="btn" onclick="openMentionSheet()">@</button>
          <textarea id="composerInput" rows="1" placeholder="メッセージを入力..."></textarea>
          <button class="btn primary" onclick="sendChat()">送信</button>
        </div>
      </div>
    </section>

    <!-- Tasks View -->
    <section id="view-tasks" class="view">
      <div class="tasks-toolbar">
        <input id="taskSearchInput" placeholder="タスク名・T#・プロジェクトを検索..." oninput="setTaskSearch(this.value)" style="padding:7px 10px;font-size:13px;" />
        <div id="taskProjectPills" class="pill-row"></div>
      </div>
      <div id="tasksScroll" class="scroll"></div>
    </section>

    <!-- Browser / Preview View -->
    <section id="view-browser" class="view" data-testid="mobile-browser-view">
      <div id="browserTabsStrip" class="browser-tabs-strip" data-testid="mobile-browser-tabs"></div>
      <div class="browser-toolbar">
        <button id="browserBackBtn" type="button" class="btn sm" onclick="browserGoBack()" title="戻る" aria-label="戻る">←</button>
        <button id="browserForwardBtn" type="button" class="btn sm" onclick="browserGoForward()" title="進む" aria-label="進む">→</button>
        <button id="browserReloadBtn" type="button" class="btn sm" onclick="browserReload()" title="再読み込み" aria-label="再読み込み">↻</button>
        <form class="browser-url-form" onsubmit="event.preventDefault(); submitBrowserUrl();">
          <span id="browserModeBadge" class="browser-mode-badge" style="display:none;">Mac</span>
          <input id="browserUrlInput" class="browser-url-input" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="http://127.0.0.1:8789/" data-testid="mobile-browser-url-input" />
        </form>
        <button id="browserExternalBtn" type="button" class="btn sm" onclick="browserOpenExternal()" title="別タブで開く" style="display:none;">↗</button>
      </div>
      <div class="browser-stage">
        <iframe id="browserFrame" class="browser-frame" data-testid="mobile-browser-iframe" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"></iframe>
        <div id="browserEmpty" class="browser-empty" data-testid="mobile-browser-empty">
          <div style="font-size:14.5px;font-weight:700;color:var(--text);">Mac プレビューブラウザ</div>
          <div style="font-size:12.5px;max-width:320px;line-height:1.55;">
            Mac 版 Conductor の右ペインで開いているページやタスクのプレビュー URL を、Mac 経由プロキシでそのまま閲覧・操作できます。
          </div>
          <div style="font-size:11.5px;color:var(--muted);">
            上のアドレスバーに <code>127.0.0.1:8789</code> 等を入力して開くこともできます。
          </div>
        </div>
      </div>
    </section>

    <!-- Terminal View -->
    <section id="view-terminal" class="view" data-testid="mobile-terminal-view">
      <div class="term-topbar">
        <select id="termProjectSelect" class="term-select" onchange="onTerminalProjectChange(this.value)" aria-label="作業ディレクトリを選択">
          <option value="">Home (~)</option>
        </select>
        <button id="termStatusPill" type="button" class="term-status-pill" onclick="onTerminalStatusClick()" title="タップして再接続">
          <span id="termStatusDot" class="dot"></span>
          <span id="termStatusLabel">未接続</span>
        </button>
        <button type="button" class="btn sm" onclick="clearMobileTerminal()" title="出力をクリア">クリア</button>
        <button type="button" class="btn sm" onclick="restartMobileTerminal()" title="シェルを再起動">再起動</button>
      </div>
      <div class="term-cwd-bar">
        <span id="termCwdText" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">~</span>
        <span id="termShellMeta" style="flex-shrink:0;">shell</span>
      </div>
      <div id="termViewportWrap" class="term-viewport-wrap">
        <pre id="termOutput" class="term-output" data-testid="mobile-terminal-output"></pre>
        <div id="termOverlay" class="term-overlay" data-testid="mobile-terminal-overlay">
          <div id="termOverlayCard" class="term-overlay-card">
            <div id="termOverlaySpinner" class="spinner" style="width:22px;height:22px;border-width:2.5px;display:none;"></div>
            <div id="termOverlayTitle" class="term-overlay-title">シェルに接続中...</div>
            <div id="termOverlayDetail" class="term-overlay-detail"></div>
            <div id="termOverlayHint" class="term-overlay-hint"></div>
            <div id="termOverlayActions" style="display:flex;gap:8px;flex-wrap:wrap;justify-content:center;">
              <button id="termOverlayReconnectBtn" type="button" class="btn primary" onclick="reconnectMobileTerminal()" data-testid="mobile-terminal-reconnect-btn">再接続</button>
              <button id="termOverlayRestartBtn" type="button" class="btn" onclick="restartMobileTerminal()" style="display:none;">シェルを再起動</button>
            </div>
          </div>
        </div>
        <button id="termJumpBottomBtn" type="button" class="term-jump-btn" onclick="jumpTerminalToBottom()">↓ 最新出力へ</button>
      </div>
      <div id="termBanner" class="term-banner" data-testid="mobile-terminal-banner">
        <span id="termBannerText" style="flex:1;word-break:break-word;"></span>
        <button id="termBannerActionBtn" type="button" class="btn sm primary" onclick="onTerminalBannerAction()">再接続</button>
      </div>
      <div class="term-aux-bar">
        <button type="button" class="term-key danger" data-term-ctrl="1" onclick="sendTerminalControl('\\x03')">Ctrl+C</button>
        <button type="button" class="term-key" data-term-ctrl="1" onclick="sendTerminalTab()">Tab</button>
        <button type="button" class="term-key" data-term-ctrl="1" onclick="sendTerminalControl('\\x1b[A')">↑</button>
        <button type="button" class="term-key" data-term-ctrl="1" onclick="sendTerminalControl('\\x1b[B')">↓</button>
        <button type="button" class="term-key" data-term-ctrl="1" onclick="sendTerminalControl('\\x1b')">Esc</button>
        <button type="button" class="term-key" onclick="insertTerminalText('/')">/</button>
        <button type="button" class="term-key" onclick="insertTerminalText('-')">-</button>
        <button type="button" class="term-key" onclick="insertTerminalText('|')">|</button>
        <button type="button" class="term-key" onclick="insertTerminalText('~')">~</button>
        <button type="button" class="term-key" data-term-ctrl="1" onclick="sendTerminalControl('\\x0c')">Ctrl+L</button>
      </div>
      <form class="term-input-bar" onsubmit="event.preventDefault(); submitMobileTerminalCommand();">
        <input id="termCommandInput" type="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="コマンドを入力 (Enter で実行)..." data-testid="mobile-terminal-input" />
        <button id="termSendBtn" type="submit" class="btn primary" data-testid="mobile-terminal-send-btn">実行</button>
      </form>
    </section>

    <!-- Settings View -->
    <section id="view-settings" class="view">
      <div class="scroll">
        <div class="card">
          <div style="font-size:14px;font-weight:700;">接続ステータス</div>
          <div id="settingsStatus" style="font-size:12.5px;color:var(--muted);">未接続</div>
          <div class="row" style="margin-top:6px;">
            <button class="btn" onclick="reconnect()">再接続</button>
            <button class="btn danger" onclick="disconnect()">切断 / トークン変更</button>
          </div>
        </div>
      </div>
    </section>
  </main>

  <nav id="bottomNav" class="tabs" style="display:none;">
    <button class="tab active" data-tab="chat" onclick="switchTab('chat')">チャット</button>
    <button class="tab" data-tab="tasks" onclick="switchTab('tasks')">タスク <span id="tasksTabBadge" class="tab-badge" style="display:none;"></span></button>
    <button class="tab" data-tab="browser" onclick="switchTab('browser')" data-testid="mobile-tab-browser">ブラウザ <span id="browserTabBadge" class="tab-badge" style="display:none;"></span></button>
    <button class="tab" data-tab="terminal" onclick="switchTab('terminal')" data-testid="mobile-tab-terminal">ターミナル</button>
    <button class="tab" data-tab="settings" onclick="switchTab('settings')">設定</button>
  </nav>

  <!-- Mention Picker Modal -->
  <div id="mentionModal" class="modal-bg" onclick="closeMentionSheet()">
    <div class="sheet compact" onclick="event.stopPropagation()">
      <div class="sheet-header">
        <div class="row">
          <strong>@ メンションを追加</strong>
          <button class="btn sm" onclick="closeMentionSheet()">閉じる</button>
        </div>
      </div>
      <div class="sheet-body">
        <div id="mentionList" style="display:flex;flex-direction:column;gap:6px;"></div>
      </div>
    </div>
  </div>

  <!-- Task Detail Modal -->
  <div id="taskModal" class="modal-bg" onclick="closeTaskSheet()">
    <div id="taskSheetShell" class="sheet" onclick="event.stopPropagation()"></div>
  </div>

  <!-- In-App File Viewer Modal -->
  <div id="fileViewerModal" class="modal-bg file-viewer-bg" data-testid="mobile-file-viewer-modal" onclick="closeFileViewer()">
    <div id="fileViewerSheet" class="sheet file-viewer-sheet" onclick="event.stopPropagation()"></div>
  </div>

  <!-- Media Lightbox Modal (Image & Video) -->
  <div id="mediaLightbox" class="lightbox-bg" onclick="closeMediaLightbox()">
    <div class="lightbox-head" onclick="event.stopPropagation()">
      <div id="mediaLightboxTitle" class="lightbox-title">メディア</div>
      <button class="btn sm" onclick="closeMediaLightbox()">閉じる</button>
    </div>
    <div id="mediaLightboxStage" class="lightbox-stage" onclick="event.stopPropagation()"></div>
  </div>

  <script>
    const TOKEN_KEY = "conductor_remote_token";
    let token = localStorage.getItem(TOKEN_KEY) || "";
    let mediaSig = "";
    let snapshot = null;
    let eventSource = null;
    let pollTimer = null;
    let openTaskPollTimer = null;
    let taskDetailThrottleTimer = null;
    let currentTab = "chat";
    let selectedMentions = [];
    let openTaskId = null;
    let activeLightboxSourceVideo = null;
    let taskSearchQuery = "";
    let selectedProjectFilter = null;
    const taskDetailCache = new Map();
    const taskUiPrefs = new Map();
    const mediaBlobCache = new Map();
    const mediaInFlight = new Map();

    function esc(s) {
      return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    }

    function escAttr(s) {
      return esc(s);
    }

    function hasActiveSelectionWithin(root) {
      if (!root || typeof window.getSelection !== "function") return false;
      try {
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || !String(sel.toString() || "").trim()) return false;
        return (sel.anchorNode && root.contains(sel.anchorNode)) ||
          (sel.focusNode && root.contains(sel.focusNode));
      } catch {
        return false;
      }
    }

    function fallbackExecCommandCopy(value) {
      try {
        const ta = document.createElement("textarea");
        ta.value = value;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.top = "0";
        ta.style.left = "-9999px";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        ta.setSelectionRange(0, value.length);
        const ok = document.execCommand("copy");
        document.body.removeChild(ta);
        return Boolean(ok);
      } catch {
        return false;
      }
    }

    async function copyTextToClipboard(text) {
      const value = String(text ?? "");
      if (!value) return false;
      // On non-HTTPS origins (e.g. Tailscale http://100.x.x.x:4789), run execCommand synchronously
      // before any await so mobile browsers preserve the user-gesture activation token.
      if (!window.isSecureContext) {
        if (fallbackExecCommandCopy(value)) return true;
      }
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        try {
          await navigator.clipboard.writeText(value);
          return true;
        } catch {}
      }
      return fallbackExecCommandCopy(value);
    }

    function flashCopyButton(btn, ok, toastMessage) {
      if (!btn) return;
      if (!ok) {
        showToast("コピーに失敗しました");
        return;
      }
      if (!btn.dataset.idleLabel) {
        btn.dataset.idleLabel = btn.textContent || "コピー";
      }
      btn.classList.add("copied");
      btn.textContent = "✓ コピー済み";
      clearTimeout(btn._copyTimer);
      btn._copyTimer = setTimeout(() => {
        btn.classList.remove("copied");
        btn.textContent = btn.dataset.idleLabel || "コピー";
      }, 1600);
      if (toastMessage) showToast(toastMessage);
    }

    async function copyCodeBlock(btn, ev) {
      if (ev) ev.stopPropagation();
      const wrap = btn && btn.closest(".code-block-wrap");
      const codeEl = wrap && wrap.querySelector("pre code");
      const text = codeEl ? (codeEl.textContent || "") : "";
      const ok = await copyTextToClipboard(text);
      flashCopyButton(btn, ok, "コードをコピーしました");
    }

    async function copyChatMessage(btn, msgId, ev) {
      if (ev) ev.stopPropagation();
      const msgs = (snapshot && snapshot.messages) || [];
      const found = msgs.find((x) => x.id === msgId);
      const text = found ? (found.text || "") : "";
      const ok = await copyTextToClipboard(text);
      flashCopyButton(btn, ok, "メッセージをコピーしました");
    }

    async function copyTaskField(btn, taskId, field, ev) {
      if (ev) ev.stopPropagation();
      const snapTask = ((snapshot && snapshot.tasks) || []).find((x) => x.id === taskId);
      const cached = taskDetailCache.get(taskId);
      const t = mergeTaskForDisplay(snapTask, cached && cached.task);
      const wt = cached && cached.worktreeStatus;
      let text = "";
      let label = "コピーしました";
      if (field === "latestOutput") {
        text = (t && t.status !== "running" && typeof t.finalReport === "string"
          ? t.finalReport
          : (t && t.latestOutput)) || "";
        label = "タスク出力をコピーしました";
      } else if (field === "summary") {
        text = (t && t.summary) || "";
        label = "タスク概要をコピーしました";
      } else if (field === "worktree") {
        text = (wt && wt.diffSummary) || (t && t.landError) || (t && t.worktreeBranch) || "";
        label = "Worktree 情報をコピーしました";
      } else if (field === "gitStatus") {
        text = (cached && cached.gitStatus) || "";
        label = "Git Status をコピーしました";
      }
      const ok = await copyTextToClipboard(text);
      flashCopyButton(btn, ok, label);
    }

    async function copyActivityItem(btn, ev) {
      if (ev) ev.stopPropagation();
      const card = btn && btn.closest(".activity-item");
      if (!card) return;
      const titleEl = card.querySelector("[data-activity-title]");
      const detailEl = card.querySelector("pre");
      const parts = [];
      if (titleEl && titleEl.textContent) parts.push(titleEl.textContent.trim());
      if (detailEl && detailEl.textContent) parts.push(detailEl.textContent);
      const ok = await copyTextToClipboard(parts.join("\\n"));
      flashCopyButton(btn, ok, "アクティビティをコピーしました");
    }

    function renderCodeBlockHtml(lang, codeText) {
      const label = String(lang || "").trim() || "code";
      return '<div class="code-block-wrap">' +
        '<div class="code-block-header">' +
          '<span class="code-block-lang">' + esc(label) + "</span>" +
          '<button type="button" class="copy-btn" data-testid="mobile-code-copy-btn" onclick="copyCodeBlock(this, event)">コピー</button>' +
        "</div>" +
        "<pre><code>" + esc(codeText) + "</code></pre>" +
      "</div>";
    }

    function isVideoSrc(raw) {
      const t = String(raw || "").trim();
      if (!t) return false;
      if (/^data:video\\//i.test(t)) return true;
      const cleaned = t.split("#")[0].split("?")[0];
      return /\\.(?:mp4|webm|mov)$/i.test(cleaned);
    }

    function extractMediaFileName(raw) {
      const cleaned = String(raw || "").trim().split("#")[0].split("?")[0];
      const parts = cleaned.split(/[/\\\\]/);
      return parts[parts.length - 1] || cleaned || "media";
    }

    function extractVideoFormatBadge(raw) {
      const cleaned = String(raw || "").trim().split("#")[0].split("?")[0].toLowerCase();
      if (cleaned.endsWith(".mp4")) return "MP4";
      if (cleaned.endsWith(".webm")) return "WEBM";
      if (cleaned.endsWith(".mov")) return "MOV";
      return "VIDEO";
    }

    let _cachedWebmNeedsMp4 = null;
    function shouldRequestCompatMp4ForWebm() {
      if (_cachedWebmNeedsMp4 !== null) return _cachedWebmNeedsMp4;
      if (typeof navigator === "undefined" || typeof document === "undefined") {
        return false;
      }
      const ua = navigator.userAgent || "";
      const isIosOrSafari =
        /\\b(?:iPhone|iPad|iPod)\\b/i.test(ua) ||
        (/\\bSafari\\//i.test(ua) && !/\\b(?:Chrome|Chromium|Edg|OPR|Android|Firefox)\\b/i.test(ua));
      if (isIosOrSafari) {
        _cachedWebmNeedsMp4 = true;
        return true;
      }
      try {
        const probe = document.createElement("video");
        const canVp9 = probe && typeof probe.canPlayType === "function"
          ? probe.canPlayType('video/webm; codecs="vp9"')
          : "";
        _cachedWebmNeedsMp4 = !canVp9;
        return _cachedWebmNeedsMp4;
      } catch {
        _cachedWebmNeedsMp4 = false;
        return false;
      }
    }

    function isWebmPath(raw) {
      const cleaned = String(raw || "").trim().split("#")[0].split("?")[0].toLowerCase();
      return cleaned.endsWith(".webm");
    }

    function resolveMediaUrl(rawSrc, basePath, isVideo, opts) {
      const trimmed = String(rawSrc || "").trim();
      if (!trimmed) return { ok: false, error: "メディアパスが空です" };
      if (/^https?:\\/\\//i.test(trimmed)) return { ok: true, url: trimmed };
      const isLeadingSlashWinDrive = /^[\\\\/]+[a-zA-Z]:[\\\\/]/.test(trimmed);
      if (/^\\/\\/[^/]/.test(trimmed) && !isLeadingSlashWinDrive) return { ok: true, url: "https:" + trimmed };
      if (isVideo ? /^data:video\\/[a-z0-9.+-]+/i.test(trimmed) : /^data:image\\/[a-z0-9.+-]+/i.test(trimmed)) {
        return { ok: true, url: trimmed };
      }
      const isWinDrive = /^[\\\\/]*[a-zA-Z]:[\\\\/]/.test(trimmed);
      if (!isWinDrive && !/^file:\\/\\//i.test(trimmed) && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
        return { ok: false, error: "未対応の URL スキームです" };
      }
      const normalizedTarget = isLeadingSlashWinDrive ? trimmed.replace(/^[\\\\/]+/, "") : trimmed;
      const isLocalAbs = /^file:\\/\\//i.test(trimmed) || trimmed.startsWith("/") || trimmed.startsWith("~/") || trimmed.startsWith("~\\\\") || isWinDrive;
      const cleanBase = typeof basePath === "string" && basePath.trim() ? basePath.trim() : "";
      if (!isLocalAbs && !cleanBase) {
        return { ok: false, error: "相対パスのメディアを解決できません" };
      }
      const endpoint = isVideo ? "/api/media/video" : "/api/media/image";
      const params = new URLSearchParams({ path: normalizedTarget });
      if (cleanBase) params.set("base", cleanBase);
      if (isVideo && isWebmPath(trimmed) && ((opts && opts.forceMp4) || shouldRequestCompatMp4ForWebm())) {
        params.set("format", "mp4");
      }
      if (mediaSig) {
        params.set("sig", mediaSig);
      }
      return { ok: true, url: endpoint + "?" + params.toString() };
    }

    function parseHtmlAttrs(attrBody) {
      const attrs = {};
      const re = /([a-zA-Z_:][\\w:.-]*)\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\\\`]+))/g;
      let m;
      while ((m = re.exec(attrBody)) !== null) {
        attrs[m[1].toLowerCase()] = (m[2] ?? m[3] ?? m[4] ?? "").trim();
      }
      return attrs;
    }

    function findDestEnd(text, openParenIdx) {
      let i = openParenIdx + 1;
      const n = text.length;
      while (i < n && /\\s/.test(text[i])) i++;
      if (i >= n) return -1;
      if (text[i] === "<") {
        const closeAngle = text.indexOf(">", i + 1);
        if (closeAngle < 0) return -1;
        let j = closeAngle + 1;
        while (j < n && text[j] !== ")" && text[j] !== "\\n") j++;
        return j < n && text[j] === ")" ? j : -1;
      }
      let depth = 0;
      let quote = null;
      while (i < n) {
        const ch = text[i];
        if (ch === "\\n") return -1;
        if (quote) {
          if (ch === "\\\\" && i + 1 < n) { i += 2; continue; }
          if (ch === quote) quote = null;
        } else if (ch === "\\\\" && i + 1 < n) {
          i += 2; continue;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === "(") {
          depth++;
        } else if (ch === ")") {
          if (depth === 0) return i;
          depth--;
        }
        i++;
      }
      return -1;
    }

    function splitDestAndTitle(rawInner) {
      const trimmed = rawInner.trim();
      if (trimmed.startsWith("<")) {
        const closeAngle = trimmed.indexOf(">");
        if (closeAngle > 1) {
          return trimmed.slice(1, closeAngle).trim();
        }
      }
      const m = /^(.*?\\S)\\s+(?:"[^"\\r\\n]*"|'[^'\\r\\n]*')$/.exec(trimmed);
      return (m ? m[1] : trimmed).trim();
    }

    function renderVideoCardHtml(alt, rawSrc, basePath, poster) {
      const label = (alt || "").trim() || extractMediaFileName(rawSrc);
      const badge = extractVideoFormatBadge(rawSrc);
      const resolved = resolveMediaUrl(rawSrc, basePath, true);
      if (!resolved.ok) {
        return '<div class="media-error" data-testid="mobile-video-error" onclick="event.stopPropagation()"><span>' +
          esc(label) + ": " + esc(resolved.error) + "</span></div>";
      }
      const posterAttr = poster ? ' poster="' + escAttr(poster) + '"' : "";
      return '<div class="media-card video-card" data-media-type="video" onclick="event.stopPropagation()">' +
        '<video class="media-video" controls playsinline preload="metadata" src="' + escAttr(resolved.url) + '"' +
        posterAttr + ' data-caption="' + escAttr(label) + '" data-badge="' + escAttr(badge) + '" data-raw-src="' + escAttr(rawSrc) + '" data-base-path="' + escAttr(basePath || "") + '"' +
        ' onerror="handleMediaError(this, \\'video\\')"></video>' +
        '<div class="media-footer">' +
          '<div class="media-caption">' +
            '<span class="media-badge">' + esc(badge) + "</span>" +
            '<span class="media-caption-text" title="' + escAttr(label) + '">' + esc(label) + "</span>" +
          "</div>" +
          '<button type="button" class="media-btn" onclick="openVideoLightboxFromBtn(this)">全画面</button>' +
        "</div>" +
      "</div>";
    }

    function renderImageCardHtml(alt, rawSrc, basePath) {
      const label = (alt || "").trim() || extractMediaFileName(rawSrc);
      const resolved = resolveMediaUrl(rawSrc, basePath, false);
      if (!resolved.ok) {
        return '<div class="media-error" data-testid="mobile-image-error" onclick="event.stopPropagation()"><span>' +
          esc(label) + ": " + esc(resolved.error) + "</span></div>";
      }
      return '<div class="media-card image-card" data-media-type="image" onclick="event.stopPropagation()">' +
        '<div class="media-img-wrap" onclick="openImageLightboxFromCard(this)">' +
          '<img class="media-img" loading="lazy" src="' + escAttr(resolved.url) + '" alt="' + escAttr(label) + '"' +
          ' onerror="handleMediaError(this, \\'image\\')" />' +
        "</div>" +
        '<div class="media-footer">' +
          '<div class="media-caption"><span class="media-caption-text">' + esc(label) + "</span></div>" +
          '<button type="button" class="media-btn" onclick="openImageLightboxFromBtn(this)">拡大</button>' +
        "</div>" +
      "</div>";
    }

    function renderInlineChunkWithMedia(chunk, basePath) {
      const out = [];
      let textBuf = "";
      let i = 0;
      const n = chunk.length;

      function flushText() {
        if (!textBuf) return;
        const trimmed = textBuf;
        if (trimmed.trim()) {
          out.push('<div class="md-text">' + renderInlineTextFormatting(trimmed) + "</div>");
        }
        textBuf = "";
      }

      while (i < n) {
        if (chunk[i] === "\`") {
          const end = chunk.indexOf("\`", i + 1);
          if (end > i + 1) {
            textBuf += chunk.slice(i, end + 1);
            i = end + 1;
            continue;
          }
        }

        if (chunk[i] === "!" && i + 1 < n && chunk[i + 1] === "[") {
          const closeBracket = chunk.indexOf("]", i + 2);
          if (closeBracket > i + 1 && closeBracket + 1 < n && chunk[closeBracket + 1] === "(") {
            const closeParen = findDestEnd(chunk, closeBracket + 1);
            if (closeParen > closeBracket + 2) {
              const alt = chunk.slice(i + 2, closeBracket);
              const rawDest = splitDestAndTitle(chunk.slice(closeBracket + 2, closeParen));
              if (rawDest) {
                flushText();
                out.push(
                  isVideoSrc(rawDest)
                    ? renderVideoCardHtml(alt, rawDest, basePath, null)
                    : renderImageCardHtml(alt, rawDest, basePath),
                );
                i = closeParen + 1;
                continue;
              }
            }
          }
        }

        if (chunk[i] === "<" && /^<video\\b/i.test(chunk.slice(i))) {
          const slice = chunk.slice(i);
          const videoMatch = /^<video\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/video>)/i.exec(slice);
          if (videoMatch) {
            const attrs = parseHtmlAttrs(videoMatch[1] || "");
            let src = attrs.src || "";
            if (!src && videoMatch[2]) {
              const sourceMatch = /<source\\b([^>]*?)\\/?>/i.exec(videoMatch[2]);
              if (sourceMatch) {
                const sAttrs = parseHtmlAttrs(sourceMatch[1] || "");
                src = sAttrs.src || "";
              }
            }
            if (src) {
              flushText();
              const label = attrs["aria-label"] || attrs.title || attrs.alt || "";
              out.push(renderVideoCardHtml(label, src, basePath, attrs.poster || null));
              i += videoMatch[0].length;
              continue;
            }
          }
        }

        if (chunk[i] === "<" && /^<img\\b/i.test(chunk.slice(i))) {
          const slice = chunk.slice(i);
          const imgMatch = /^<img\\b([^>]*?)\\/?>/i.exec(slice);
          if (imgMatch) {
            const attrs = parseHtmlAttrs(imgMatch[1] || "");
            if (attrs.src) {
              flushText();
              out.push(
                isVideoSrc(attrs.src)
                  ? renderVideoCardHtml(attrs.alt || attrs.title || "", attrs.src, basePath, null)
                  : renderImageCardHtml(attrs.alt || attrs.title || "", attrs.src, basePath),
              );
              i += imgMatch[0].length;
              continue;
            }
          }
        }

        textBuf += chunk[i];
        i++;
      }

      flushText();
      return out.join("");
    }

    function renderInlineTextFormatting(text) {
      const parts = String(text || "").split(/(\`[^\`]+\`)/g);
      return parts.map((part, idx) => {
        if (idx % 2 === 1) {
          return '<code class="md-code">' + esc(part.slice(1, -1)) + "</code>";
        }
        return esc(part);
      }).join("");
    }

    function renderMarkdownRichHtml(markdown, basePath) {
      const raw = String(markdown || "");
      if (!raw) return "";
      const lines = raw.replace(/\\r\\n/g, "\\n").split("\\n");
      const out = [];
      let textLines = [];
      let i = 0;

      function flushProse() {
        if (textLines.length === 0) return;
        const joined = textLines.join("\\n");
        textLines = [];
        const rendered = renderInlineChunkWithMedia(joined, basePath);
        if (rendered) out.push(rendered);
      }

      while (i < lines.length) {
        const fenceMatch = /^\\s*(\`{3,}|~{3,})\\s*([A-Za-z0-9_+#.\\-]*)\\s*$/.exec(lines[i]);
        if (fenceMatch) {
          flushProse();
          const marker = fenceMatch[1];
          const ch = marker[0];
          const len = marker.length;
          const lang = fenceMatch[2] || "";
          i++;
          const codeLines = [];
          while (i < lines.length) {
            const ct = lines[i].trim();
            if (ct.length >= len && ct.split("").every((c) => c === ch)) {
              i++;
              break;
            }
            codeLines.push(lines[i]);
            i++;
          }
          out.push(renderCodeBlockHtml(lang, codeLines.join("\\n")));
          continue;
        }
        textLines.push(lines[i]);
        i++;
      }
      flushProse();
      return '<div class="md-body">' + out.join("") + "</div>";
    }

    function handleMediaError(el, kind) {
      const card = el.closest(".media-card");
      if (!card) return;
      const caption = el.getAttribute("data-caption") || el.getAttribute("alt") || (kind === "video" ? "動画" : "画像");
      const badge = el.getAttribute("data-badge") || "VIDEO";
      const src = el.getAttribute("src") || "";
      const rawSrc = el.getAttribute("data-raw-src") || "";
      const basePath = el.getAttribute("data-base-path") || "";

      // Automatic H.264 MP4 transcoding fallback when native video playback (e.g. .webm on iOS/Android) fails
      if (
        kind === "video" &&
        el.getAttribute("data-mp4-fallback") !== "1" &&
        src.indexOf("/api/media/video") >= 0 &&
        src.indexOf("format=mp4") < 0
      ) {
        const fallbackResolved = rawSrc
          ? resolveMediaUrl(rawSrc, basePath, true, { forceMp4: true })
          : { ok: true, url: src + (src.includes("?") ? "&" : "?") + "format=mp4" };
        if (fallbackResolved.ok && fallbackResolved.url) {
          el.setAttribute("data-mp4-fallback", "1");
          el.setAttribute("src", fallbackResolved.url);
          try { el.load(); } catch {}
          return;
        }
      }

      card.innerHTML = '<div class="media-error" onclick="event.stopPropagation()"><span>' +
        esc(caption) + " の読み込みに失敗しました</span>" +
        '<button type="button" class="media-btn" data-retry-kind="' + escAttr(kind) + '" data-retry-src="' + escAttr(src) + '" data-retry-raw-src="' + escAttr(rawSrc) + '" data-retry-base="' + escAttr(basePath) + '" data-retry-caption="' + escAttr(caption) + '" data-retry-badge="' + escAttr(badge) + '" onclick="retryMediaCard(this)">再試行</button>' +
      "</div>";
    }

    function retryMediaCard(btn) {
      const card = btn.closest(".media-card");
      const kind = btn.getAttribute("data-retry-kind") || "image";
      const src = btn.getAttribute("data-retry-src") || "";
      const rawSrc = btn.getAttribute("data-retry-raw-src") || "";
      const basePath = btn.getAttribute("data-retry-base") || "";
      const caption = btn.getAttribute("data-retry-caption") || "";
      const badge = btn.getAttribute("data-retry-badge") || "VIDEO";
      if (!card || !src) return;
      const nextBase = (kind === "video" && rawSrc && isWebmPath(rawSrc))
        ? (resolveMediaUrl(rawSrc, basePath, true, { forceMp4: true }).url || src)
        : src;
      const sep = nextBase.includes("?") ? "&" : "?";
      const busted = nextBase + sep + "_r=" + Date.now();
      if (kind === "video") {
        card.innerHTML = '<video class="media-video" controls playsinline preload="metadata" src="' + escAttr(busted) + '"' +
          ' data-caption="' + escAttr(caption) + '" data-badge="' + escAttr(badge) + '" data-raw-src="' + escAttr(rawSrc) + '" data-base-path="' + escAttr(basePath) + '" data-mp4-fallback="1" onerror="handleMediaError(this, \\'video\\')"></video>' +
          '<div class="media-footer"><div class="media-caption"><span class="media-badge">' + esc(badge) + '</span>' +
          '<span class="media-caption-text">' + esc(caption) + '</span></div>' +
          '<button type="button" class="media-btn" onclick="openVideoLightboxFromBtn(this)">全画面</button></div>';
      } else {
        card.innerHTML = '<div class="media-img-wrap" onclick="openImageLightboxFromCard(this)">' +
          '<img class="media-img" src="' + escAttr(busted) + '" alt="' + escAttr(caption) + '" onerror="handleMediaError(this, \\'image\\')" />' +
          '</div><div class="media-footer"><div class="media-caption"><span class="media-caption-text">' + esc(caption) + '</span></div>' +
          '<button type="button" class="media-btn" onclick="openImageLightboxFromBtn(this)">拡大</button></div>';
      }
    }

    function openImageLightbox(src, title) {
      if (!src) return;
      activeLightboxSourceVideo = null;
      document.getElementById("mediaLightboxTitle").textContent = title || "画像";
      document.getElementById("mediaLightboxStage").innerHTML =
        '<img src="' + escAttr(src) + '" alt="' + escAttr(title || "画像") + '" />';
      document.getElementById("mediaLightbox").classList.add("open");
    }

    function openImageLightboxFromCard(wrap) {
      const img = wrap && wrap.querySelector("img");
      if (img) openImageLightbox(img.src, img.alt);
    }

    function openImageLightboxFromBtn(btn) {
      const card = btn && btn.closest(".media-card");
      const img = card && card.querySelector("img");
      if (img) openImageLightbox(img.src, img.alt);
    }

    function openVideoLightboxFromBtn(btn) {
      const card = btn && btn.closest(".media-card");
      const srcVideo = card && card.querySelector("video");
      if (!srcVideo) return;
      const startTime = Number.isFinite(srcVideo.currentTime) ? srcVideo.currentTime : 0;
      try { srcVideo.pause(); } catch {}
      activeLightboxSourceVideo = srcVideo;
      const caption = srcVideo.getAttribute("data-caption") || "動画";
      document.getElementById("mediaLightboxTitle").textContent = caption;
      const stage = document.getElementById("mediaLightboxStage");
      stage.innerHTML = '<video id="lightboxVideoEl" controls playsinline autoplay src="' + escAttr(srcVideo.currentSrc || srcVideo.src) + '"></video>';
      const modalVideo = document.getElementById("lightboxVideoEl");
      if (modalVideo && startTime > 0) {
        modalVideo.addEventListener("loadedmetadata", () => {
          try { modalVideo.currentTime = startTime; } catch {}
        }, { once: true });
      }
      document.getElementById("mediaLightbox").classList.add("open");
    }

    function closeMediaLightbox() {
      const modalVideo = document.getElementById("lightboxVideoEl");
      if (modalVideo) {
        const endTime = Number.isFinite(modalVideo.currentTime) ? modalVideo.currentTime : 0;
        try { modalVideo.pause(); } catch {}
        if (activeLightboxSourceVideo && endTime > 0) {
          try { activeLightboxSourceVideo.currentTime = endTime; } catch {}
        }
        modalVideo.removeAttribute("src");
        try { modalVideo.load(); } catch {}
      }
      activeLightboxSourceVideo = null;
      document.getElementById("mediaLightboxStage").innerHTML = "";
      document.getElementById("mediaLightbox").classList.remove("open");
    }

    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        const lb = document.getElementById("mediaLightbox");
        if (lb && lb.classList.contains("open")) {
          closeMediaLightbox();
          return;
        }
        const fv = document.getElementById("fileViewerModal");
        if (fv && fv.classList.contains("open")) {
          closeFileViewer();
          return;
        }
      }
    });

    function statusLabel(status) {
      if (status === "running") return "実行中";
      if (status === "needs_input") return "要対応";
      if (status === "needs_review") return "確認待ち";
      if (status === "done") return "完了";
      if (status === "failed") return "エラー";
      return "待機";
    }

    function formatShortTime(iso) {
      if (!iso) return "";
      try {
        const d = new Date(iso);
        if (isNaN(d.getTime())) return "";
        return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0") + ":" + String(d.getSeconds()).padStart(2, "0");
      } catch {
        return "";
      }
    }
    function showToast(msg) {
      const el = document.getElementById("toast");
      el.textContent = msg;
      el.style.display = "block";
      clearTimeout(el._t);
      el._t = setTimeout(() => { el.style.display = "none"; }, 3500);
    }

    function handleUriPaste(val) {
      const trimmed = val.trim();
      if (!trimmed.toLowerCase().startsWith("conductor://")) return;
      try {
        const u = new URL(trimmed);
        const t = u.searchParams.get("token");
        if (t) {
          document.getElementById("tokenInput").value = t;
          showToast("トークンを読み込みました");
        }
      } catch {}
    }

    async function apiFetch(path, options = {}) {
      const headers = Object.assign({}, options.headers || {}, {
        Authorization: "Bearer " + token,
      });
      if (options.body && !headers["Content-Type"]) {
        headers["Content-Type"] = "application/json";
      }
      const res = await fetch(path, Object.assign({ credentials: "same-origin" }, options, { headers }));
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = new Error(data.error || data.message || ("HTTP " + res.status));
        err.status = res.status;
        err.data = data;
        throw err;
      }
      return data;
    }

    function buildTaskMarkdownBasePath(task) {
      if (!task) return "";
      const dir = (task.worktreePath || task.projectPath || "").trim();
      if (!dir) return "";
      return dir.replace(/[/\\\\]+$/, "") + "/__task_report__.md";
    }

    function isVideoPath(src) {
      return /\\.(?:mp4|webm|mov)(?:[?#].*)?$/i.test(String(src || "").trim());
    }

    function isRemoteHttpUrl(src) {
      const s = String(src || "").trim();
      return /^https?:\\/\\//i.test(s) || (s.startsWith("//") && !s.startsWith("///"));
    }

    function buildProtectedMediaEndpoint(src, basePath, isVideo) {
      const endpoint = isVideo ? "/api/media/video" : "/api/media/image";
      const params = new URLSearchParams();
      params.set("path", src);
      if (basePath) params.set("base", basePath);
      return endpoint + "?" + params.toString();
    }

    function renderMediaEmbed(alt, rawSrc, basePath) {
      const src = String(rawSrc || "").trim().replace(/^<|>$/g, "");
      if (!src) return "";
      return isVideoSrc(src)
        ? renderVideoCardHtml(alt, src, basePath, null)
        : renderImageCardHtml(alt, src, basePath);
    }

    function hydrateProtectedMedia(root) {
      if (!root || !token) return;
      const nodes = root.querySelectorAll("[data-auth-media-wrap]");
      nodes.forEach((wrap) => {
        const authUrl = wrap.getAttribute("data-auth-src");
        const kind = wrap.getAttribute("data-auth-media-wrap");
        const caption = wrap.getAttribute("data-caption") || "";
        const alt = wrap.getAttribute("data-alt") || "";
        if (!authUrl) return;
        const applyLoaded = (blobUrl) => {
          if (!wrap.isConnected) return;
          wrap.removeAttribute("data-auth-media-wrap");
          if (kind === "video") {
            wrap.innerHTML = '<video controls playsinline src="' + esc(blobUrl) + '"></video>' +
              '<div class="md-media-caption">' + esc(caption) + "</div>";
          } else {
            wrap.innerHTML = '<img src="' + esc(blobUrl) + '" alt="' + esc(caption) + '" onclick="openImageLightbox(this.src, this.alt)" />' +
              (alt ? '<div class="md-media-caption">' + esc(alt) + "</div>" : "");
          }
        };
        if (mediaBlobCache.has(authUrl)) {
          applyLoaded(mediaBlobCache.get(authUrl));
          return;
        }
        let promise = mediaInFlight.get(authUrl);
        if (!promise) {
          promise = fetch(authUrl, { headers: { Authorization: "Bearer " + token } })
            .then((res) => {
              if (!res.ok) throw new Error("HTTP " + res.status);
              return res.blob();
            })
            .then((blob) => {
              const objUrl = URL.createObjectURL(blob);
              mediaBlobCache.set(authUrl, objUrl);
              return objUrl;
            })
            .finally(() => { mediaInFlight.delete(authUrl); });
          mediaInFlight.set(authUrl, promise);
        }
        promise.then(applyLoaded).catch(() => {
          if (!wrap.isConnected) return;
          wrap.removeAttribute("data-auth-media-wrap");
          wrap.innerHTML = '<div class="md-media-caption" style="color:#fca5a5;">メディアを読み込めませんでした: ' + esc(caption) + "</div>";
        });
      });
    }

    function openLightbox(src, caption) {
      openImageLightbox(src, caption);
    }

    function closeLightbox() {
      closeMediaLightbox();
    }

    function isLocalFileLinkTarget(rawUrl) {
      const t = String(rawUrl || "").trim();
      if (!t || t.startsWith("#")) return false;
      if (/^file:\\/\\//i.test(t)) return true;
      if (/^(?:https?|mailto|tel|javascript|data|blob):/i.test(t)) return false;
      if (/^[\\\\/]*[a-zA-Z]:[\\\\/]/.test(t)) return true;
      if (/^\\/\\/[^/]/.test(t)) return false;
      if (t.startsWith("/") || t.startsWith("~/") || t.startsWith("~\\\\") || t.startsWith("./") || t.startsWith("../") || t.startsWith(".\\\\") || t.startsWith("..\\\\")) return true;
      // Relative file path (e.g. src/App.tsx, README.md, app/main.kt#L12)
      const cleaned = t.split("#")[0].split("?")[0];
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleaned)) return false;
      return cleaned.includes("/") || /\\.[a-zA-Z0-9_-]{1,12}$/.test(cleaned);
    }

    function renderMarkdownLinkHtml(label, rawDest, basePath) {
      const url = String(rawDest || "").trim().replace(/^<|>$/g, "");
      if (!url) return esc(label);
      if (/^https?:\\/\\//i.test(url)) {
        if (typeof isLoopbackPreviewUrl === "function" && isLoopbackPreviewUrl(url)) {
          return '<a href="' + escAttr(url) + '" onclick="event.preventDefault(); event.stopPropagation(); openPreviewFromTask(this.getAttribute(\\'href\\'));">' + esc(label) + "</a>";
        }
        return '<a href="' + escAttr(url) + '" target="_blank" rel="noopener noreferrer" onclick="event.stopPropagation()">' + esc(label) + "</a>";
      }
      if (/^(?:mailto|tel):/i.test(url)) {
        return '<a href="' + escAttr(url) + '" onclick="event.stopPropagation()">' + esc(label) + "</a>";
      }
      if (isLocalFileLinkTarget(url)) {
        return '<a href="#" class="file-link" data-file-target="' + escAttr(url) + '" data-file-base="' + escAttr(basePath || "") + '" onclick="event.preventDefault(); event.stopPropagation(); openFileLinkFromEl(this);">' + esc(label) + "</a>";
      }
      return esc(label);
    }

    function extractMarkdownLinks(text, basePath, tokens) {
      let out = "";
      let i = 0;
      const n = text.length;
      while (i < n) {
        if (text[i] === "[" && (i === 0 || text[i - 1] !== "!")) {
          // Find matching ]
          let depth = 0;
          let closeBracket = -1;
          for (let k = i; k < n; k += 1) {
            if (text[k] === "\\\\" && k + 1 < n) { k += 1; continue; }
            if (text[k] === "[") depth += 1;
            else if (text[k] === "]") {
              depth -= 1;
              if (depth === 0) { closeBracket = k; break; }
            }
          }
          if (closeBracket > i + 1 && closeBracket + 1 < n && text[closeBracket + 1] === "(") {
            const closeParen = findDestEnd(text, closeBracket + 1);
            if (closeParen > closeBracket + 2) {
              const label = text.slice(i + 1, closeBracket);
              const rawDest = splitDestAndTitle(text.slice(closeBracket + 2, closeParen));
              if (rawDest) {
                const idx = tokens.length;
                tokens.push(renderMarkdownLinkHtml(label, rawDest, basePath));
                out += "\\u0000T" + idx + "\\u0000";
                i = closeParen + 1;
                continue;
              }
            }
          }
        }
        out += text[i];
        i += 1;
      }
      return out;
    }

    function renderInlineMd(raw, basePath) {
      const tokens = [];
      let text = String(raw || "");
      // Extract inline code first (clickable if it is a standalone file:// URL)
      text = text.replace(/\`([^\`]+)\`/g, (_, code) => {
        const idx = tokens.length;
        const trimmedCode = String(code || "").trim();
        if (/^file:\\/\\/\\S+$/i.test(trimmedCode)) {
          const codeIdx = tokens.length;
          tokens.push("<code>" + esc(code) + "</code>");
          const linkIdx = tokens.length;
          tokens.push(renderMarkdownLinkHtml("\\u0000T" + codeIdx + "\\u0000", trimmedCode, basePath));
          return "\\u0000T" + linkIdx + "\\u0000";
        }
        tokens.push("<code>" + esc(code) + "</code>");
        return "\\u0000T" + idx + "\\u0000";
      });
      // Extract HTML <video> tags
      text = text.replace(/<video\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/video>)/gi, (full, attrBody, inner) => {
        const attrs = parseHtmlAttrs(attrBody || "");
        let src = attrs.src || "";
        if (!src && inner) {
          const sourceMatch = /<source\\b([^>]*?)\\/?>/i.exec(inner);
          if (sourceMatch) {
            const sAttrs = parseHtmlAttrs(sourceMatch[1] || "");
            src = sAttrs.src || "";
          }
        }
        if (!src) return full;
        const idx = tokens.length;
        const label = attrs["aria-label"] || attrs.title || attrs.alt || "";
        tokens.push(renderVideoCardHtml(label, src, basePath, attrs.poster || null));
        return "\\u0000T" + idx + "\\u0000";
      });
      // Extract HTML <img> tags
      text = text.replace(/<img\\b([^>]*?)\\/?>/gi, (full, attrBody) => {
        const attrs = parseHtmlAttrs(attrBody || "");
        if (!attrs.src) return full;
        const idx = tokens.length;
        tokens.push(
          isVideoSrc(attrs.src)
            ? renderVideoCardHtml(attrs.alt || attrs.title || "", attrs.src, basePath, null)
            : renderImageCardHtml(attrs.alt || attrs.title || "", attrs.src, basePath),
        );
        return "\\u0000T" + idx + "\\u0000";
      });
      // Extract Markdown images/videos (including angle-bracket paths with spaces)
      text = text.replace(/!\\[([^\\]]*)\\]\\((<[^>]+>|[^)\\s]+)(?:\\s+"[^"]*")?\\)/g, (_, alt, src) => {
        const idx = tokens.length;
        tokens.push(renderMediaEmbed(alt, src, basePath));
        return "\\u0000T" + idx + "\\u0000";
      });
      // Extract Markdown links (https://, http://, file:///, absolute & relative local files)
      text = extractMarkdownLinks(text, basePath, tokens);
      // Extract angle-bracket autolinks: <file:///path with spaces/report.html> or <https://...>
      text = text.replace(/<((?:file|https?):\\/\\/[^<>\\r\\n]+)>/gi, (_, rawUrl) => {
        const url = String(rawUrl || "").trim();
        if (!url) return "";
        const idx = tokens.length;
        const label = /^file:\\/\\//i.test(url) ? extractMediaFileName(url) : url;
        tokens.push(renderMarkdownLinkHtml(label, url, basePath));
        return "\\u0000T" + idx + "\\u0000";
      });
      // Extract bare file:/// autolinks (including after CJK punctuation / full-width brackets)
      text = text.replace(/(^|[\\s(\\[（「『【:：、。])(file:\\/\\/[^\\s<>)"'」』】）]+)/gi, (full, lead, rawFileUrl) => {
        let fileUrl = rawFileUrl;
        let trail = "";
        while (fileUrl.length > 8 && /[.,;:!?。、）」』】'"\\]]$/.test(fileUrl)) {
          trail = fileUrl.slice(-1) + trail;
          fileUrl = fileUrl.slice(0, -1);
        }
        const idx = tokens.length;
        tokens.push(renderMarkdownLinkHtml(extractMediaFileName(fileUrl), fileUrl, basePath));
        return lead + "\\u0000T" + idx + "\\u0000" + trail;
      });
      let html = esc(text);
      html = html.replace(/\\*\\*([^*]+)\\*\\*/g, "<strong>$1</strong>");
      html = html.replace(/~~([^~]+)~~/g, "<del>$1</del>");
      html = html.replace(/(^|[^*])\\*([^*\\n]+)\\*/g, "$1<em>$2</em>");
      // Substitute tokens iteratively (handles inline code nested inside link labels)
      for (let pass = 0; pass < 3; pass += 1) {
        const next = html.replace(/\\u0000T(\\d+)\\u0000/g, (_, idx) => tokens[Number(idx)] || "");
        if (next === html) break;
        html = next;
      }
      return html;
    }

    function renderMarkdown(mdText, basePath) {
      const lines = String(mdText || "").replace(/\\r\\n/g, "\\n").split("\\n");
      const out = [];
      let i = 0;
      while (i < lines.length) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed) { i += 1; continue; }
        // Fenced code block
        if (trimmed.startsWith("\`\`\`")) {
          const lang = trimmed.slice(3).trim();
          const buf = [];
          i += 1;
          while (i < lines.length && !lines[i].trim().startsWith("\`\`\`")) {
            buf.push(lines[i]);
            i += 1;
          }
          if (i < lines.length) i += 1;
          out.push(renderCodeBlockHtml(lang, buf.join("\\n")));
          continue;
        }
        // Standalone single-line or multi-line HTML <video> block
        if (/^<video\\b/i.test(trimmed)) {
          let videoJoined = trimmed;
          let endIdx = i;
          if (!/(?:\\/>|<\\/video>)$/i.test(videoJoined)) {
            let j = i + 1;
            const maxEnd = Math.min(lines.length, i + 20);
            while (j < maxEnd) {
              videoJoined += "\\n" + lines[j].trim();
              if (/<\\/video>$/i.test(lines[j].trim())) {
                endIdx = j;
                break;
              }
              j += 1;
            }
          }
          const vMatch = /^<video\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/video>)$/i.exec(videoJoined);
          if (vMatch) {
            const attrs = parseHtmlAttrs(vMatch[1] || "");
            let src = attrs.src || "";
            if (!src && vMatch[2]) {
              const sMatch = /<source\\b([^>]*?)\\/?>/i.exec(vMatch[2]);
              if (sMatch) src = parseHtmlAttrs(sMatch[1] || "").src || "";
            }
            if (src) {
              out.push(renderVideoCardHtml(attrs["aria-label"] || attrs.title || attrs.alt || "", src, basePath, attrs.poster || null));
              i = endIdx + 1;
              continue;
            }
          }
        }
        // Heading
        const hMatch = /^(#{1,4})\\s+(.+)$/.exec(trimmed);
        if (hMatch) {
          const lvl = hMatch[1].length;
          out.push("<h" + lvl + ">" + renderInlineMd(hMatch[2], basePath) + "</h" + lvl + ">");
          i += 1;
          continue;
        }
        // Horizontal rule
        if (/^([-*_]){3,}$/.test(trimmed)) {
          out.push("<hr />");
          i += 1;
          continue;
        }
        // Standalone image/video line
        const imgLine = /^!\\[([^\\]]*)\\]\\((<[^>]+>|[^)\\s]+)(?:\\s+"[^"]*")?\\)$/.exec(trimmed);
        if (imgLine) {
          out.push(renderMediaEmbed(imgLine[1], imgLine[2], basePath));
          i += 1;
          continue;
        }
        // Table
        if (trimmed.includes("|") && i + 1 < lines.length && /^\\|?\\s*:?-+:?\\s*(\\|\\s*:?-+:?\\s*)+\\|?$/.test(lines[i + 1].trim())) {
          const splitCells = (row) => row.trim().replace(/^\\|/, "").replace(/\\|$/, "").split("|").map((c) => c.trim());
          const headers = splitCells(trimmed);
          i += 2;
          const rows = [];
          while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
            rows.push(splitCells(lines[i]));
            i += 1;
          }
          out.push(
            '<div class="md-table-wrap"><table><thead><tr>' +
            headers.map((h) => "<th>" + renderInlineMd(h, basePath) + "</th>").join("") +
            "</tr></thead><tbody>" +
            rows.map((r) => "<tr>" + headers.map((_, ci) => "<td>" + renderInlineMd(r[ci] || "", basePath) + "</td>").join("") + "</tr>").join("") +
            "</tbody></table></div>"
          );
          continue;
        }
        // Blockquote
        if (trimmed.startsWith(">")) {
          const qLines = [];
          while (i < lines.length && lines[i].trim().startsWith(">")) {
            qLines.push(lines[i].trim().replace(/^>\\s?/, ""));
            i += 1;
          }
          out.push("<blockquote>" + qLines.map((l) => renderInlineMd(l, basePath)).join("<br />") + "</blockquote>");
          continue;
        }
        // Unordered list
        if (/^[-*+]\\s+/.test(trimmed)) {
          const items = [];
          while (i < lines.length && /^\\s*[-*+]\\s+/.test(lines[i])) {
            const itemText = lines[i].replace(/^\\s*[-*+]\\s+/, "");
            const checkMatch = /^\\[([ xX])\\]\\s+(.*)$/.exec(itemText);
            if (checkMatch) {
              const mark = checkMatch[1].toLowerCase() === "x" ? "☑ " : "☐ ";
              items.push("<li>" + mark + renderInlineMd(checkMatch[2], basePath) + "</li>");
            } else {
              items.push("<li>" + renderInlineMd(itemText, basePath) + "</li>");
            }
            i += 1;
          }
          out.push("<ul>" + items.join("") + "</ul>");
          continue;
        }
        // Ordered list
        if (/^\\d+\\.\\s+/.test(trimmed)) {
          const items = [];
          while (i < lines.length && /^\\s*\\d+\\.\\s+/.test(lines[i])) {
            items.push("<li>" + renderInlineMd(lines[i].replace(/^\\s*\\d+\\.\\s+/, ""), basePath) + "</li>");
            i += 1;
          }
          out.push("<ol>" + items.join("") + "</ol>");
          continue;
        }
        // Paragraph
        const pLines = [];
        while (
          i < lines.length &&
          lines[i].trim() &&
          !lines[i].trim().startsWith("\`\`\`") &&
          !/^<video\\b/i.test(lines[i].trim()) &&
          !/^(#{1,4})\\s+/.test(lines[i].trim()) &&
          !lines[i].trim().startsWith(">") &&
          !/^[-*+]\\s+/.test(lines[i].trim()) &&
          !/^\\d+\\.\\s+/.test(lines[i].trim()) &&
          !/^!\\[([^\\]]*)\\]\\((<[^>]+>|[^)\\s]+)(?:\\s+"[^"]*")?\\)$/.test(lines[i].trim())
        ) {
          pLines.push(lines[i]);
          i += 1;
        }
        out.push("<p>" + pLines.map((l) => renderInlineMd(l, basePath)).join("<br />") + "</p>");
      }
      return '<div class="md">' + out.join("") + "</div>";
    }

    // --- In-App File Viewer Modal ---
    const MOBILE_HTML_SOURCE_CHAR_LIMIT = 512 * 1024;
    const fileViewerState = {
      open: false,
      loading: false,
      rawTarget: "",
      basePath: "",
      displayLabel: "",
      doc: null,
      error: null,
      mode: "preview", // "preview" | "source" (for markdown / html)
      wrapLines: false,
      previewNonce: 0,
      blobUrl: null,
      previewFetchId: 0,
    };

    function revokeFileViewerBlobUrl() {
      if (fileViewerState.blobUrl) {
        try { URL.revokeObjectURL(fileViewerState.blobUrl); } catch {}
        fileViewerState.blobUrl = null;
      }
    }

    function buildViewportPatchedHtmlBlob(arrayBuffer, contentType) {
      const mime = (contentType || "text/html; charset=utf-8").split(";")[0].trim() || "text/html";
      const bytes = new Uint8Array(arrayBuffer);
      const headScanLen = Math.min(bytes.length, 8192);
      const decoder = new TextDecoder("utf-8", { fatal: false });
      const headChunk = decoder.decode(bytes.subarray(0, headScanLen));
      if (/<meta\\b[^>]*name\\s*=\\s*["']?viewport["']?/i.test(headChunk)) {
        return new Blob([bytes], { type: mime + "; charset=utf-8" });
      }
      const viewportMeta = '<meta name="viewport" content="width=device-width, initial-scale=1.0" />';
      const headMatch = /<head\\b[^>]*>/i.exec(headChunk);
      if (headMatch) {
        const prefixStr = headChunk.slice(0, headMatch.index + headMatch[0].length);
        const prefixByteLen = new TextEncoder().encode(prefixStr).length;
        return new Blob(
          [prefixStr + "\\n" + viewportMeta, bytes.subarray(prefixByteLen)],
          { type: mime + "; charset=utf-8" },
        );
      }
      const htmlMatch = /<html\\b[^>]*>/i.exec(headChunk);
      if (htmlMatch) {
        const prefixStr = headChunk.slice(0, htmlMatch.index + htmlMatch[0].length);
        const prefixByteLen = new TextEncoder().encode(prefixStr).length;
        return new Blob(
          [prefixStr + "\\n<head>" + viewportMeta + "</head>", bytes.subarray(prefixByteLen)],
          { type: mime + "; charset=utf-8" },
        );
      }
      return new Blob(
        ['<!DOCTYPE html><html><head><meta charset="utf-8" />' + viewportMeta + "</head><body>", bytes, "</body></html>"],
        { type: mime + "; charset=utf-8" },
      );
    }

    async function loadStreamedHtmlPreview(frame, doc) {
      const fetchId = ++fileViewerState.previewFetchId;
      try {
        const headers = token ? { Authorization: "Bearer " + token } : {};
        const res = await fetch(doc.rawUrl, { headers, credentials: "same-origin" });
        if (!fileViewerState.open || fileViewerState.previewFetchId !== fetchId) return;
        if (!res.ok) {
          let errMsg = "HTTP " + res.status;
          try {
            const errData = await res.json();
            if (errData && errData.error) errMsg = errData.error;
          } catch {}
          throw new Error(errMsg);
        }
        const buf = await res.arrayBuffer();
        if (!fileViewerState.open || fileViewerState.previewFetchId !== fetchId) return;
        const ct = res.headers.get("Content-Type") || "text/html; charset=utf-8";
        const blob = buildViewportPatchedHtmlBlob(buf, ct);
        revokeFileViewerBlobUrl();
        const blobUrl = URL.createObjectURL(blob);
        fileViewerState.blobUrl = blobUrl;
        const currentFrame = document.getElementById("fvHtmlPreviewFrame");
        if (currentFrame && currentFrame === frame) {
          currentFrame.src = blobUrl;
        }
      } catch (err) {
        if (!fileViewerState.open || fileViewerState.previewFetchId !== fetchId) return;
        fileViewerState.error = err && err.message ? err.message : "HTML プレビューの読み込みに失敗しました";
        renderFileViewer();
      }
    }

    function isHtmlFilePathOrName(raw) {
      const cleaned = String(raw || "").trim().split("#")[0].split("?")[0].toLowerCase();
      return cleaned.endsWith(".html") || cleaned.endsWith(".htm");
    }

    function isHtmlFileDoc(doc) {
      if (!doc) return false;
      if (doc.kind !== "code" && doc.kind !== "html") return false;
      if (String(doc.language || "").trim().toLowerCase() === "html") return true;
      if (String(doc.mimeType || "").trim().toLowerCase().startsWith("text/html")) return true;
      return isHtmlFilePathOrName(doc.fileName || "") || isHtmlFilePathOrName(doc.filePath || "");
    }

    function prepareHtmlForMobilePreview(rawHtml) {
      const html = String(rawHtml ?? "");
      if (/<meta\\b[^>]*name\\s*=\\s*["']?viewport["']?/i.test(html)) {
        return html;
      }
      const viewportMeta = '<meta name="viewport" content="width=device-width, initial-scale=1.0" />';
      if (/<head\\b[^>]*>/i.test(html)) {
        return html.replace(/<head\\b[^>]*>/i, (m) => m + "\\n" + viewportMeta);
      }
      if (/<html\\b[^>]*>/i.test(html)) {
        return html.replace(/<html\\b[^>]*>/i, (m) => m + "\\n<head>" + viewportMeta + "</head>");
      }
      return "<!DOCTYPE html><html><head><meta charset=\\"utf-8\\" />" + viewportMeta + "</head><body>" + html + "</body></html>";
    }

    function reloadHtmlPreviewFrame() {
      fileViewerState.previewNonce += 1;
      renderFileViewer();
    }

    function formatFileSize(bytes) {
      if (typeof bytes !== "number" || !Number.isFinite(bytes)) return "";
      if (bytes < 1024) return bytes + " B";
      if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
      return (bytes / (1024 * 1024)).toFixed(2) + " MB";
    }

    function highlightCodeLine(rawLine, language) {
      const line = String(rawLine ?? "");
      if (!line) return " ";
      const lang = String(language || "").toLowerCase();
      // Full-line comments
      const trimmed = line.trimStart();
      if (
        trimmed.startsWith("//") ||
        trimmed.startsWith("/*") ||
        trimmed.startsWith("* ") ||
        ((lang === "python" || lang === "shell" || lang === "bash" || lang === "zsh" || lang === "yaml" || lang === "toml" || lang === "env" || lang === "dockerfile") && trimmed.startsWith("#"))
      ) {
        return '<span class="tok-cmt">' + esc(line) + "</span>";
      }
      const tokenRe = /("(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\`(?:\\\\.|[^\`\\\\])*\`|\\/\\/.*$|\\b(?:import|export|from|default|const|let|var|function|return|if|else|for|while|switch|case|break|continue|try|catch|finally|throw|new|class|interface|type|extends|implements|async|await|public|private|protected|readonly|static|fun|val|data|sealed|object|package|when|override|suspend|def|elif|pass|with|as|yield|lambda|struct|enum|impl|fn|pub|mut|match|true|false|null|undefined|None|True|False)\\b|\\b\\d+(?:\\.\\d+)?\\b|\\b[A-Z][A-Za-z0-9_]{2,}\\b)/g;
      let out = "";
      let last = 0;
      let m;
      while ((m = tokenRe.exec(line)) !== null) {
        if (m.index > last) out += esc(line.slice(last, m.index));
        const tok = m[0];
        let cls = "tok-kw";
        if (tok.startsWith("//")) cls = "tok-cmt";
        else if (tok[0] === '"' || tok[0] === "'" || tok[0] === "\`") cls = "tok-str";
        else if (/^\\d/.test(tok)) cls = "tok-num";
        else if (/^[A-Z]/.test(tok) && tok !== "True" && tok !== "False" && tok !== "None") cls = "tok-type";
        out += '<span class="' + cls + '">' + esc(tok) + "</span>";
        last = m.index + tok.length;
      }
      if (last < line.length) out += esc(line.slice(last));
      return out || " ";
    }

    function renderFileCodeHtml(content, language, startLine, endLine, wrapLines) {
      const lines = String(content ?? "").replace(/\\r\\n/g, "\\n").split("\\n");
      const rows = lines.map((line, idx) => {
        const ln = idx + 1;
        const isHl = typeof startLine === "number" && ln >= startLine && ln <= (endLine || startLine);
        return '<tr class="fv-line' + (isHl ? " hl" : "") + '" data-fv-line="' + ln + '">' +
          '<td class="fv-ln">' + ln + "</td>" +
          '<td class="fv-code-cell">' + highlightCodeLine(line, language) + "</td>" +
        "</tr>";
      }).join("");
      return '<div class="fv-code-wrap ' + (wrapLines ? "wrap" : "nowrap") + '" data-testid="mobile-file-viewer-code"><table class="fv-code-table"><tbody>' + rows + "</tbody></table></div>";
    }

    function openFileLinkFromEl(el) {
      if (!el) return;
      const target = el.getAttribute("data-file-target") || "";
      const base = el.getAttribute("data-file-base") || "";
      const label = (el.textContent || "").trim();
      openMobileFileViewer(target, base, label);
    }

    async function openMobileFileViewer(rawTarget, basePath, displayLabel) {
      if (!rawTarget) return;
      fileViewerState.open = true;
      fileViewerState.loading = true;
      fileViewerState.rawTarget = rawTarget;
      fileViewerState.basePath = basePath || "";
      fileViewerState.displayLabel = displayLabel || extractMediaFileName(rawTarget);
      fileViewerState.doc = null;
      fileViewerState.error = null;
      fileViewerState.mode = "preview";
      document.getElementById("fileViewerModal").classList.add("open");
      renderFileViewer();

      try {
        const params = new URLSearchParams({ path: rawTarget, content: "preview" });
        if (basePath) params.set("base", basePath);
        const res = await apiFetch("/api/media/file?" + params.toString());
        if (!fileViewerState.open || fileViewerState.rawTarget !== rawTarget) return;
        fileViewerState.loading = false;
        fileViewerState.doc = res;
        const hasLineRange = typeof res.startLine === "number" && res.startLine > 0;
        fileViewerState.mode = (res.kind === "markdown" || isHtmlFileDoc(res)) && !hasLineRange
          ? "preview"
          : "source";
        fileViewerState.previewNonce += 1;
        renderFileViewer();
        if (typeof res.startLine === "number" && res.startLine > 0) {
          setTimeout(() => {
            const targetRow = document.querySelector('#fileViewerSheet [data-fv-line="' + res.startLine + '"]');
            if (targetRow && typeof targetRow.scrollIntoView === "function") {
              targetRow.scrollIntoView({ block: "center" });
            }
          }, 50);
        }
      } catch (err) {
        if (!fileViewerState.open || fileViewerState.rawTarget !== rawTarget) return;
        fileViewerState.loading = false;
        fileViewerState.error = err && err.message ? err.message : "ファイルの読み込みに失敗しました";
        renderFileViewer();
      }
    }

    function closeFileViewer() {
      fileViewerState.open = false;
      fileViewerState.previewFetchId += 1;
      revokeFileViewerBlobUrl();
      const modal = document.getElementById("fileViewerModal");
      if (modal) modal.classList.remove("open");
      const sheet = document.getElementById("fileViewerSheet");
      if (sheet) {
        const vids = sheet.querySelectorAll("video");
        vids.forEach((v) => { try { v.pause(); v.removeAttribute("src"); v.load(); } catch {} });
        sheet.innerHTML = "";
      }
    }

    function setFileViewerMode(mode) {
      fileViewerState.mode = mode;
      renderFileViewer();
    }

    function toggleFileViewerWrap() {
      fileViewerState.wrapLines = !fileViewerState.wrapLines;
      renderFileViewer();
    }

    async function copyFileViewerText(mode) {
      const doc = fileViewerState.doc;
      let text = mode === "path"
        ? ((doc && doc.filePath) || fileViewerState.rawTarget || "")
        : ((doc && typeof doc.content === "string") ? doc.content : ((doc && doc.filePath) || ""));
      if (mode !== "path" && doc && doc.truncated && doc.rawUrl) {
        try {
          const headers = token ? { Authorization: "Bearer " + token } : {};
          const rawRes = await fetch(doc.rawUrl, { headers, credentials: "same-origin" });
          if (rawRes.ok) {
            text = await rawRes.text();
          }
        } catch {}
      }
      if (!text) return;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.style.position = "fixed";
          ta.style.opacity = "0";
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          ta.remove();
        }
        showToast(mode === "path" ? "パスをコピーしました" : "ファイル内容をコピーしました");
      } catch {
        showToast("コピーに失敗しました");
      }
    }

    function renderFileViewer() {
      const sheet = document.getElementById("fileViewerSheet");
      if (!sheet) return;
      const doc = fileViewerState.doc;
      const title = (doc && doc.fileName) || fileViewerState.displayLabel || "ファイル";
      const filePath = (doc && doc.filePath) || fileViewerState.rawTarget || "";
      const badge = doc
        ? (doc.language || (doc.kind === "image" ? "IMAGE" : doc.kind === "video" ? extractVideoFormatBadge(doc.fileName || filePath) : doc.kind.toUpperCase()))
        : "";
      const lineBadge = doc && typeof doc.startLine === "number"
        ? (doc.endLine && doc.endLine > doc.startLine ? ("L" + doc.startLine + "-L" + doc.endLine) : ("L" + doc.startLine))
        : "";
      const canCopyContent = Boolean(doc && typeof doc.content === "string");

      const isHtmlDoc = isHtmlFileDoc(doc);
      const isHtmlPreviewMode = Boolean(isHtmlDoc && fileViewerState.mode === "preview");
      let tabsHtml = "";
      if (doc && (doc.kind === "markdown" || isHtmlDoc)) {
        tabsHtml =
          '<div class="fv-tabs">' +
            '<button type="button" class="fv-tab' + (fileViewerState.mode === "preview" ? " active" : "") + '" data-testid="mobile-fv-tab-preview" onclick="setFileViewerMode(\\'preview\\')">プレビュー</button>' +
            '<button type="button" class="fv-tab' + (fileViewerState.mode === "source" ? " active" : "") + '" data-testid="mobile-fv-tab-source" onclick="setFileViewerMode(\\'source\\')">ソース</button>' +
            (fileViewerState.mode === "source"
              ? '<button type="button" class="fv-tab' + (fileViewerState.wrapLines ? " active" : "") + '" style="margin-left:auto;" onclick="toggleFileViewerWrap()">折り返し</button>'
              : (isHtmlDoc
                ? '<button type="button" class="fv-tab" style="margin-left:auto;" onclick="reloadHtmlPreviewFrame()">再読み込み</button>'
                : "")) +
          "</div>";
      } else if (doc && doc.kind === "code") {
        tabsHtml =
          '<div class="fv-tabs">' +
            '<span class="chip neutral">' + esc(doc.lineCount || 0) + " 行 · " + esc(formatFileSize(doc.sizeBytes)) + "</span>" +
            '<button type="button" class="fv-tab' + (fileViewerState.wrapLines ? " active" : "") + '" style="margin-left:auto;" onclick="toggleFileViewerWrap()">折り返し</button>' +
          "</div>";
      }

      let bodyHtml = "";
      if (fileViewerState.loading) {
        bodyHtml = '<div style="display:flex;align-items:center;justify-content:center;gap:10px;padding:36px 12px;color:var(--muted);"><span class="spinner"></span><span>ファイルを読み込み中...</span></div>';
      } else if (fileViewerState.error) {
        bodyHtml =
          '<div class="media-error" data-testid="mobile-file-viewer-error" style="flex-direction:column;align-items:flex-start;gap:8px;">' +
            "<div><strong>ファイルを開けませんでした</strong></div>" +
            "<div>" + esc(fileViewerState.error) + "</div>" +
            '<button type="button" class="media-btn" onclick="openMobileFileViewer(fileViewerState.rawTarget, fileViewerState.basePath, fileViewerState.displayLabel)">再試行</button>' +
          "</div>";
      } else if (doc) {
        const truncNotice = doc.truncated
          ? '<div class="step-banner" style="padding:7px 10px;font-size:11.5px;">ファイルサイズが大きいため先頭部分のみ表示しています（全体: ' + esc(formatFileSize(doc.sizeBytes)) + "）</div>"
          : "";
        if (doc.kind === "image") {
          bodyHtml = renderImageCardHtml(doc.fileName, doc.filePath, "");
        } else if (doc.kind === "video") {
          bodyHtml = renderVideoCardHtml(doc.fileName, doc.filePath, "", null);
        } else if (doc.kind === "markdown") {
          bodyHtml = truncNotice + (
            fileViewerState.mode === "source"
              ? renderFileCodeHtml(doc.content || "", "Markdown", doc.startLine, doc.endLine, fileViewerState.wrapLines)
              : '<div class="panel-box" data-testid="mobile-file-viewer-markdown">' + renderMarkdown(doc.content || "", doc.filePath) + "</div>"
          );
        } else if (isHtmlDoc) {
          if (fileViewerState.mode === "preview") {
            bodyHtml =
              '<iframe id="fvHtmlPreviewFrame" class="fv-html-frame" data-testid="mobile-file-viewer-html-preview" data-preview-nonce="' + escAttr(fileViewerState.previewNonce) + '" sandbox="allow-scripts allow-forms allow-popups" referrerpolicy="no-referrer" title="HTML Preview"></iframe>';
          } else {
            const rawSource = String(doc.content || "");
            const sourceTrimmed = Boolean(doc.truncated) || rawSource.length > MOBILE_HTML_SOURCE_CHAR_LIMIT;
            const sourceNotice = sourceTrimmed
              ? '<div class="step-banner" style="padding:7px 10px;font-size:11.5px;">ソース表示は高速化のため先頭 512 KB のみ表示しています（全体: ' + esc(formatFileSize(doc.sizeBytes)) + " / プレビューは全量対応）</div>"
              : "";
            const displaySource = rawSource.length > MOBILE_HTML_SOURCE_CHAR_LIMIT ? rawSource.slice(0, MOBILE_HTML_SOURCE_CHAR_LIMIT) : rawSource;
            bodyHtml = sourceNotice + renderFileCodeHtml(displaySource, doc.language || "HTML", doc.startLine, doc.endLine, fileViewerState.wrapLines);
          }
        } else if (doc.kind === "code") {
          bodyHtml = truncNotice + renderFileCodeHtml(doc.content || "", doc.language, doc.startLine, doc.endLine, fileViewerState.wrapLines);
        } else {
          bodyHtml =
            '<div class="panel-box" style="gap:8px;">' +
              '<div style="font-size:13.5px;font-weight:600;">バイナリファイルのためテキスト表示できません</div>' +
              '<div style="font-size:12px;color:var(--muted);">サイズ: ' + esc(formatFileSize(doc.sizeBytes)) + "</div>" +
              '<button type="button" class="btn sm" onclick="copyFileViewerText(\\'path\\')">パスをコピー</button>' +
            "</div>";
        }
      }

      sheet.innerHTML =
        '<div class="sheet-header">' +
          '<div class="row">' +
            '<div class="row-left" style="min-width:0;flex:1;">' +
              (badge ? '<span class="chip code">' + esc(badge) + "</span>" : "") +
              (lineBadge ? '<span class="chip running">' + esc(lineBadge) + "</span>" : "") +
              '<span style="font-size:14px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(title) + "</span>" +
            "</div>" +
            '<div style="display:flex;gap:6px;flex-shrink:0;">' +
              (canCopyContent ? '<button type="button" class="btn sm" data-testid="mobile-file-viewer-copy" onclick="copyFileViewerText(\\'content\\')">コピー</button>' : "") +
              '<button type="button" class="btn sm" onclick="closeFileViewer()">閉じる</button>' +
            "</div>" +
          "</div>" +
        "</div>" +
        '<div class="fv-path-bar">' +
          '<span class="fv-path-text" title="' + escAttr(filePath) + '">' + esc(filePath) + "</span>" +
          '<button type="button" class="btn sm" style="padding:2px 7px;font-size:10.5px;" onclick="copyFileViewerText(\\'path\\')">パス</button>' +
        "</div>" +
        tabsHtml +
        '<div class="fv-body' + (isHtmlPreviewMode ? " fv-html-mode" : "") + '">' + bodyHtml + "</div>";

      if (isHtmlPreviewMode && doc) {
        const frame = document.getElementById("fvHtmlPreviewFrame");
        if (frame) {
          if (doc.rawUrl) {
            loadStreamedHtmlPreview(frame, doc);
          } else {
            frame.srcdoc = prepareHtmlForMobilePreview(doc.content || "");
          }
        }
      }
    }

    function normalizeActivityToolName(title) {
      const trimmed = String(title || "").trim();
      if (!trimmed) return "tool";
      if (trimmed.startsWith("$ ")) return "run_command";
      const cleaned = trimmed.replace(/^default_api:/, "").replace(/^mcp_+conductor_+/, "");
      if (!cleaned) return "tool";
      return cleaned.length > 32 ? (cleaned.slice(0, 31) + "…") : cleaned;
    }

    function isRoutineToolActivity(act) {
      if (!act) return false;
      if (act.kind === "command" || act.kind === "reasoning") return true;
      if (act.kind === "system" && String(act.title || "").trim().toLowerCase() === "system_message") return true;
      return false;
    }

    function partitionTaskActivities(activities) {
      const highSignal = [];
      const toolActivities = [];
      for (const act of (activities || [])) {
        if (isRoutineToolActivity(act)) toolActivities.push(act);
        else highSignal.push(act);
      }
      const countsMap = new Map();
      toolActivities.forEach((act, idx) => {
        const name = normalizeActivityToolName(act.title);
        const cur = countsMap.get(name);
        if (cur) cur.count += 1;
        else countsMap.set(name, { name, count: 1, firstIdx: idx });
      });
      const toolCounts = Array.from(countsMap.values()).sort((a, b) => (b.count - a.count) || (a.firstIdx - b.firstIdx));
      return {
        highSignal: highSignal.slice().reverse(),
        toolActivities,
        toolCounts,
      };
    }

    function formatToolLogSummary(totalCount, toolCounts) {
      const shown = toolCounts.slice(0, 4).map((c) => c.name + " ×" + c.count);
      const more = toolCounts.length - shown.length;
      if (more > 0) shown.push("ほか " + more + "種");
      if (shown.length === 0) return "ツール実行ログ（全 " + totalCount + "件）";
      return "ツール実行ログ（全 " + totalCount + "件: " + shown.join(", ") + "）";
    }

    function mergeTaskForDisplay(snapTask, detailTask) {
      if (!snapTask && !detailTask) return null;
      if (!detailTask) {
        const fallbackActs = snapTask.latestActivity ? [snapTask.latestActivity] : [];
        return Object.assign({}, snapTask, {
          activities: (snapTask.activities && snapTask.activities.length > 0) ? snapTask.activities : fallbackActs,
        });
      }
      if (!snapTask) return detailTask;
      const snapTime = Date.parse(snapTask.updatedAt || "") || 0;
      const detailTime = Date.parse(detailTask.updatedAt || "") || 0;
      const detailOutput = String(detailTask.latestOutput || "");
      const snapOutput = String(snapTask.latestOutput || "");
      const snapOutputLen = typeof snapTask.outputLength === "number" ? snapTask.outputLength : snapOutput.length;
      const useDetailOutput = detailOutput.length > 0 && (
        detailTime >= snapTime ||
        (detailOutput.length >= snapOutputLen && detailOutput.endsWith(snapOutput))
      );
      const mergedActivities = (detailTask.activities && detailTask.activities.length > 0)
        ? detailTask.activities
        : (snapTask.latestActivity ? [snapTask.latestActivity] : []);
      const detailProgress = Array.isArray(detailTask.progressMessages) ? detailTask.progressMessages : [];
      const snapProgress = Array.isArray(snapTask.progressMessages) ? snapTask.progressMessages : [];
      const mergedProgress = detailProgress.length >= snapProgress.length ? detailProgress : snapProgress;
      const mergedFinalReport =
        detailTime >= snapTime && detailTask.finalReport !== undefined
          ? detailTask.finalReport
          : (snapTask.finalReport !== undefined ? snapTask.finalReport : detailTask.finalReport);
      return Object.assign({}, detailTask, snapTask, {
        latestOutput: useDetailOutput ? detailOutput : (snapOutput || detailOutput),
        ...(mergedFinalReport !== undefined ? { finalReport: mergedFinalReport } : {}),
        progressMessages: mergedProgress,
        activities: mergedActivities,
      });
    }

    async function connectWithToken() {
      const input = document.getElementById("tokenInput").value.trim();
      if (!input) { showToast("トークンを入力してください"); return; }
      token = input;
      try {
        const snap = await apiFetch("/api/snapshot");
        const mediaSession = await apiFetch("/api/media/session", { method: "POST" }).catch(() => null);
        mediaSig = (mediaSession && typeof mediaSession.mediaSig === "string") ? mediaSession.mediaSig : "";
        localStorage.setItem(TOKEN_KEY, token);
        applySnapshot(snap);
        enterApp();
        startStream();
      } catch (err) {
        showToast("接続エラー: " + err.message);
      }
    }

    function enterApp() {
      document.getElementById("view-auth").classList.remove("active");
      document.getElementById("bottomNav").style.display = "flex";
      document.getElementById("newChatBtn").style.display = "inline-flex";
      switchTab(currentTab);
    }

    function disconnect() {
      stopStream();
      disconnectMobileTerminal(true);
      resetMobileBrowser();
      closeMediaLightbox();
      closeFileViewer();
      closeTaskSheet();
      fetch("/api/media/session", { method: "DELETE", credentials: "same-origin" }).catch(() => {});
      localStorage.removeItem(TOKEN_KEY);
      token = "";
      mediaSig = "";
      snapshot = null;
      taskDetailCache.clear();
      document.getElementById("chatScroll").innerHTML = "";
      document.getElementById("bottomNav").style.display = "none";
      document.getElementById("newChatBtn").style.display = "none";
      document.getElementById("stopAllBtn").style.display = "none";
      document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
      document.getElementById("view-auth").classList.add("active");
      setDot("off");
    }

    function setDot(mode) {
      const dot = document.getElementById("connDot");
      dot.className = "dot" + (mode === "live" ? " live" : mode === "warn" ? " warn" : mode === "err" ? " err" : "");
    }

    function stopStream() {
      if (eventSource) { eventSource.close(); eventSource = null; }
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    }

    function startStream() {
      stopStream();
      setDot("warn");
      const url = "/api/events?token=" + encodeURIComponent(token);
      eventSource = new EventSource(url);
      eventSource.addEventListener("snapshot", (ev) => {
        setDot("live");
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
        try { applySnapshot(JSON.parse(ev.data)); } catch {}
      });
      eventSource.onerror = () => {
        setDot("warn");
        if (!pollTimer) {
          pollTimer = setInterval(async () => {
            try { applySnapshot(await apiFetch("/api/snapshot")); } catch {}
          }, 3000);
        }
      };
    }

    function reconnect() {
      if (!token) return;
      startStream();
      if (termState.autoConnect) {
        reconnectMobileTerminal();
      }
      showToast("再接続しました");
    }

    function switchTab(tab) {
      currentTab = tab;
      document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
      document.getElementById("view-" + tab).classList.add("active");
      document.querySelectorAll(".tab").forEach((b) => {
        b.classList.toggle("active", b.dataset.tab === tab);
      });
      if (tab === "terminal") {
        ensureMobileTerminalConnected();
      } else if (tab === "browser") {
        ensureMobileBrowserLoaded();
      }
    }

    function setTaskSearch(val) {
      taskSearchQuery = val || "";
      renderTasks();
    }

    function setProjectFilter(projectId) {
      selectedProjectFilter = selectedProjectFilter === projectId ? null : projectId;
      renderTasks();
    }

    function applySnapshot(next) {
      if (!next || typeof next !== "object") return;
      if (
        snapshot &&
        snapshot.snapshotEpoch &&
        next.snapshotEpoch &&
        snapshot.snapshotEpoch === next.snapshotEpoch &&
        typeof snapshot.snapshotVersion === "number" &&
        typeof next.snapshotVersion === "number" &&
        next.snapshotVersion < snapshot.snapshotVersion
      ) {
        return;
      }
      const prevTasksById = new Map(((snapshot && snapshot.tasks) || []).map((t) => [t.id, t]));
      snapshot = next;
      const streaming = (snapshot.activeResponderCount || 0) > 0;
      document.getElementById("stopAllBtn").style.display = streaming ? "inline-flex" : "none";
      const runningCount = ((snapshot && snapshot.tasks) || []).filter((t) => t.status === "running").length;
      const badge = document.getElementById("tasksTabBadge");
      if (badge) {
        badge.style.display = runningCount > 0 ? "inline-block" : "none";
        badge.textContent = String(runningCount);
      }
      const browserTabsCount = ((snapshot && snapshot.browserTabs) || []).filter((tab) => tab && tab.url).length;
      const browserBadge = document.getElementById("browserTabBadge");
      if (browserBadge) {
        browserBadge.style.display = browserTabsCount > 0 ? "inline-block" : "none";
        browserBadge.textContent = String(browserTabsCount);
      }
      renderChat();
      renderTasks();
      renderMobileBrowserTabs();
      renderTerminalProjects();
      renderSettings();
      if (openTaskId) {
        const prevTask = prevTasksById.get(openTaskId);
        const nextTask = ((snapshot && snapshot.tasks) || []).find((t) => t.id === openTaskId);
        renderTaskSheet(openTaskId);
        if (nextTask) {
          const cached = taskDetailCache.get(openTaskId);
          const statusChanged = Boolean(prevTask && (prevTask.status !== nextTask.status || prevTask.landStatus !== nextTask.landStatus));
          const detailTask = cached && cached.task;
          const cachedActCount = detailTask && Array.isArray(detailTask.activities) ? detailTask.activities.length : -1;
          const nextActCount = typeof nextTask.activityCount === "number" ? nextTask.activityCount : -1;
          const nextOutLen = typeof nextTask.outputLength === "number" ? nextTask.outputLength : (nextTask.latestOutput || "").length;
          const cachedOutLen = detailTask && detailTask.latestOutput ? detailTask.latestOutput.length : 0;
          const needsDetailRefresh =
            !cached ||
            statusChanged ||
            (nextActCount >= 0 && nextActCount !== cachedActCount) ||
            (nextOutLen > cachedOutLen) ||
            (detailTask && nextTask.updatedAt && nextTask.updatedAt !== detailTask.updatedAt);
          if (statusChanged) {
            fetchTaskDetail(openTaskId, { skipGit: false, silent: true });
          } else if (needsDetailRefresh) {
            scheduleTaskDetailRefresh(openTaskId, { skipGit: true });
          }
        }
      }
    }

    function resolveMessageBasePath(m, linkedTask) {
      if (linkedTask) {
        const taskBase = buildTaskMarkdownBasePath(linkedTask);
        if (taskBase) return taskBase;
      }
      const allMentions = [].concat(m.mentions || [], m.inferredMentions || []);
      for (const ref of allMentions) {
        if (ref && typeof ref.projectPath === "string" && ref.projectPath.trim()) {
          return ref.projectPath.trim().replace(/[/\\\\]+$/, "") + "/__chat__.md";
        }
      }
      return "";
    }

    function buildChatMessageHtml(m, tasksById) {
      const mentions = (m.mentions || []).map((ref) =>
        '<span class="chip">@' + esc(ref.kind === "task" ? ("T" + ref.taskNumber) : ref.projectName) + "</span>"
      ).join("");
      const stopBtn = m.isStreaming
        ? ' <button class="btn sm danger" style="padding:2px 7px;font-size:11px;" onclick="stopMsg(\\'' + esc(m.id) + '\\')">停止</button>'
        : "";
      const toolChipsHtml = (m.toolChips && m.toolChips.length > 0)
        ? '<div class="tool-chips-row">' + m.toolChips.map((c) =>
            '<span class="tool-chip' + (c.isError ? " err" : "") + '">' +
            (!c.isCompleted ? '<span class="spinner" style="width:10px;height:10px;border-width:1.5px;"></span>' : (c.isError ? "✕" : "✓")) +
            " " + esc(c.label) + "</span>"
          ).join("") + "</div>"
        : "";
      const linkedTask = m.relatedTaskId ? tasksById.get(m.relatedTaskId) : null;
      const meta = m.role === "assistant"
        ? '<div class="meta"><span>' + esc(m.provider || "conductor") + "</span>" + (m.isStreaming ? '<span style="color:#a5b4fc;">● 応答中...</span>' : "") + stopBtn + "</div>"
        : m.role === "taskEvent"
          ? '<div class="meta">' +
            (linkedTask ? ('<span class="chip code">T' + esc(linkedTask.taskNumber) + '</span><span class="chip ' + esc(linkedTask.status) + '">' + esc(statusLabel(linkedTask.status)) + "</span>") : "") +
            "</div>"
          : (mentions ? '<div class="meta">' + mentions + "</div>" : "");
      const imgAtts = (m.attachments || []).filter((a) => a.kind === "image" && a.id);
      const attHtml = imgAtts.length > 0
        ? '<div class="att-grid">' + imgAtts.map((a) => {
            const url = "/api/attachments/" + encodeURIComponent(a.id) + (mediaSig ? ("?sig=" + encodeURIComponent(mediaSig)) : "");
            const label = a.label || "Image";
            return '<img class="att-thumb" loading="lazy" src="' + escAttr(url) + '" alt="' + escAttr(label) + '" onclick="event.stopPropagation(); openImageLightbox(this.src, this.alt)" />';
          }).join("") + "</div>"
        : "";
      const basePath = resolveMessageBasePath(m, linkedTask);
      const rawText = String(m.text || "");
      const bodyText = rawText || (m.isStreaming ? "..." : "");
      const bodyHtml = m.role === "user"
        ? '<div class="msg-body user-text">' + String(bodyText).replace(/\\r\\n/g, "\\n").split("\\n").map((line) => renderInlineMd(line, basePath)).join("\\n") + "</div>"
        : renderMarkdown(bodyText, basePath);
      const hasCopyableText = rawText.trim().length > 0;
      const copyBtnHtml = hasCopyableText
        ? '<button type="button" class="copy-btn" data-testid="mobile-msg-copy-btn" onclick="copyChatMessage(this, \\'' + escAttr(m.id) + '\\', event)">コピー</button>'
        : "";
      const openTaskBtnHtml = (m.role === "taskEvent" && m.relatedTaskId)
        ? '<button type="button" class="btn sm" data-testid="mobile-open-task-btn" onclick="openTaskFromChat(\\'' + escAttr(m.relatedTaskId) + '\\')">' +
            (linkedTask ? ("T" + esc(linkedTask.taskNumber) + " ") : "") + "タスク詳細を開く →</button>"
        : "";
      const footerHtml = (openTaskBtnHtml || copyBtnHtml)
        ? '<div class="msg-actions">' + openTaskBtnHtml + copyBtnHtml + "</div>"
        : "";
      return meta + attHtml + toolChipsHtml + bodyHtml + footerHtml;
    }

    function renderChat() {
      const el = document.getElementById("chatScroll");
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 90;
      const msgs = (snapshot && snapshot.messages) || [];
      const tasksById = new Map(((snapshot && snapshot.tasks) || []).map((t) => [t.id, t]));
      if (msgs.length === 0) {
        if (!el.querySelector("[data-empty-chat]")) {
          el.innerHTML = '<div data-empty-chat="1" style="text-align:center;color:var(--muted);margin-top:40px;font-size:13px;">メッセージはまだありません</div>';
        }
        return;
      }
      const emptyEl = el.querySelector("[data-empty-chat]");
      if (emptyEl) emptyEl.remove();

      const existingNodes = new Map();
      for (const child of Array.from(el.children)) {
        const id = child.getAttribute("data-msg-id");
        if (id) existingNodes.set(id, child);
      }

      const activeIds = new Set();
      msgs.forEach((m, idx) => {
        activeIds.add(m.id);
        const linkedTask = m.relatedTaskId ? tasksById.get(m.relatedTaskId) : null;
        const basePath = resolveMessageBasePath(m, linkedTask);
        const hasTask = m.role === "taskEvent" && Boolean(m.relatedTaskId);
        const sig = JSON.stringify([
          m.role,
          m.provider || "",
          m.isStreaming ? 1 : 0,
          m.text || "",
          basePath,
          mediaSig,
          linkedTask ? linkedTask.status : "",
          (m.attachments || []).map((a) => a.id),
          (m.mentions || []).length,
          (m.toolChips || []).map((c) => c.id + ":" + (c.isCompleted ? 1 : 0) + ":" + (c.isError ? 1 : 0)),
        ]);
        let node = existingNodes.get(m.id);
        if (!node) {
          node = document.createElement("div");
          node.setAttribute("data-msg-id", m.id);
        }
        node.className = "msg " + m.role + (hasTask ? " has-task" : "");
        node.onclick = null;
        if (node.getAttribute("data-render-sig") !== sig && !hasActiveSelectionWithin(node)) {
          node.setAttribute("data-render-sig", sig);
          node.innerHTML = buildChatMessageHtml(m, tasksById);
          hydrateProtectedMedia(node);
        }
        const currentAtIdx = el.children[idx];
        if (currentAtIdx !== node) {
          el.insertBefore(node, currentAtIdx || null);
        }
      });

      for (const [id, node] of existingNodes.entries()) {
        if (!activeIds.has(id)) node.remove();
      }
      if (nearBottom) el.scrollTop = el.scrollHeight;
    }

    function openTaskFromChat(taskId) {
      switchTab("tasks");
      openTaskSheet(taskId);
    }

    function renderSelectedMentions() {
      const el = document.getElementById("selectedMentions");
      el.innerHTML = selectedMentions.map((m, i) => {
        const label = m.kind === "task" ? ("@T" + (m.taskNumber || "?") + " " + (m.taskTitle || "")) : ("@" + (m.projectName || "Project"));
        return '<span class="chip">' + esc(label) + ' <span style="cursor:pointer;" onclick="removeMention(' + i + ')">×</span></span>';
      }).join("");
    }

    function removeMention(i) {
      selectedMentions.splice(i, 1);
      renderSelectedMentions();
    }

    function openMentionSheet() {
      if (!snapshot) return;
      const list = document.getElementById("mentionList");
      const items = [];
      for (const p of (snapshot.projects || [])) {
        items.push('<button class="btn" style="justify-content:flex-start;" onclick="addProjectMention(\\'' + esc(p.id) + '\\')">' +
          '<span class="dot" style="background:' + esc(p.colorHex || "#6366f1") + '"></span>@' + esc(p.name) + "</button>");
      }
      for (const t of (snapshot.tasks || [])) {
        items.push('<button class="btn" style="justify-content:flex-start;" onclick="addTaskMention(\\'' + esc(t.id) + '\\')">@T' +
          esc(t.taskNumber) + " " + esc(t.title) + "</button>");
      }
      list.innerHTML = items.join("") || '<div style="color:var(--muted);font-size:12.5px;">候補がありません</div>';
      document.getElementById("mentionModal").classList.add("open");
    }

    function closeMentionSheet() {
      document.getElementById("mentionModal").classList.remove("open");
    }

    function addProjectMention(projectId) {
      const p = (snapshot.projects || []).find((x) => x.id === projectId);
      if (p && !selectedMentions.some((m) => m.kind === "project" && m.projectId === p.id)) {
        selectedMentions.push({ kind: "project", projectId: p.id, projectName: p.name, projectPath: p.path, projectColorHex: p.colorHex });
        renderSelectedMentions();
      }
      closeMentionSheet();
    }

    function addTaskMention(taskId) {
      const t = (snapshot.tasks || []).find((x) => x.id === taskId);
      if (t && !selectedMentions.some((m) => m.kind === "task" && m.taskId === t.id)) {
        selectedMentions.push({ kind: "task", taskId: t.id, taskNumber: t.taskNumber, taskTitle: t.title, projectId: t.projectId, projectName: t.projectName });
        renderSelectedMentions();
      }
      closeMentionSheet();
    }

    async function sendChat() {
      const input = document.getElementById("composerInput");
      const text = input.value.trim();
      if (!text) return;
      const mentionsToSend = selectedMentions.slice();
      input.value = "";
      selectedMentions = [];
      renderSelectedMentions();
      try {
        const payload = { text, explicitMentions: mentionsToSend, attachments: [] };
        if (snapshot && snapshot.activeChatSessionId) {
          payload.chatSessionId = snapshot.activeChatSessionId;
        }
        const res = await apiFetch("/api/chat/send", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        if (res && res.snapshot) applySnapshot(res.snapshot);
      } catch (err) {
        input.value = text;
        selectedMentions = mentionsToSend;
        renderSelectedMentions();
        if (err && err.data && err.data.snapshot) {
          applySnapshot(err.data.snapshot);
        }
        showToast("送信エラー: " + err.message);
      }
    }

    async function stopMsg(id) {
      try {
        const res = await apiFetch("/api/chat/stop", { method: "POST", body: JSON.stringify({ messageId: id }) });
        if (res && res.snapshot) applySnapshot(res.snapshot);
      }
      catch (err) { showToast(err.message); }
    }

    async function stopAll() {
      try {
        const res = await apiFetch("/api/chat/stop", { method: "POST", body: JSON.stringify({}) });
        if (res && res.snapshot) applySnapshot(res.snapshot);
      }
      catch (err) { showToast(err.message); }
    }

    async function newChat() {
      try {
        const res = await apiFetch("/api/chat/new", { method: "POST", body: JSON.stringify({}) });
        if (res && res.snapshot) applySnapshot(res.snapshot);
      }
      catch (err) { showToast(err.message); }
    }

    function renderTasks() {
      const el = document.getElementById("tasksScroll");
      const pillsEl = document.getElementById("taskProjectPills");
      const tasks = (snapshot && snapshot.tasks) || [];
      const projects = (snapshot && snapshot.projects) || [];
      const projectById = new Map(projects.map((p) => [p.id, p]));
      const usedProjectIds = new Set(tasks.map((t) => t.projectId).filter(Boolean));
      const quickProjects = projects.filter((p) => usedProjectIds.has(p.id) || p.id === selectedProjectFilter);

      if (pillsEl) {
        if (quickProjects.length === 0) {
          pillsEl.innerHTML = "";
        } else {
          pillsEl.innerHTML =
            '<button class="filter-pill' + (!selectedProjectFilter ? " active" : "") + '" onclick="setProjectFilter(null)">すべて</button>' +
            quickProjects.map((p) =>
              '<button class="filter-pill' + (selectedProjectFilter === p.id ? " active" : "") + '" onclick="setProjectFilter(\\'' + esc(p.id) + '\\')">' +
              '<span class="dot" style="width:7px;height:7px;background:' + esc(p.colorHex || "#6366f1") + '"></span>' + esc(p.name) + "</button>"
            ).join("");
        }
      }

      const q = taskSearchQuery.trim().toLowerCase();
      const filtered = tasks.filter((t) => {
        if (selectedProjectFilter && t.projectId !== selectedProjectFilter) return false;
        if (!q) return true;
        const hay = ("t" + t.taskNumber + " " + (t.title || "") + " " + (t.projectName || "") + " " + (t.currentStep || "") + " " + (t.summary || "")).toLowerCase();
        return hay.includes(q);
      });

      const needsInput = filtered.filter((t) => t.status === "needs_input");
      const running = filtered.filter((t) => t.status === "running");
      const review = filtered.filter((t) => t.status === "needs_review" || t.status === "queued" || t.status === "failed");
      const done = filtered.filter((t) => t.status === "done");

      const renderCard = (t) => {
        const proj = projectById.get(t.projectId);
        const projColor = (proj && proj.colorHex) || "#6366f1";
        const actCount = typeof t.activityCount === "number" ? t.activityCount : ((t.activities || []).length);
        const stepText = (t.status === "needs_input" && t.pendingUserAction && t.pendingUserAction.summary)
          ? t.pendingUserAction.summary
          : (t.currentStep || (t.latestActivity && t.latestActivity.title) || "");
        const progressArr = Array.isArray(t.progressMessages) ? t.progressMessages : [];
        const rawSnippetSource = t.status === "running"
          ? ((t.latestOutput || "").trim() || (progressArr.length > 0 ? String(progressArr[progressArr.length - 1].text || "") : ""))
          : (typeof t.finalReport === "string"
              ? t.finalReport
              : (t.finalReport === null ? "" : (t.latestOutput || "")));
        const outputSnippet = rawSnippetSource.replace(/\\s+/g, " ").trim().slice(0, 140);
        const landBadge = t.landStatus === "landed" && t.landedBranch
          ? '<span class="chip ok">Landed → ' + esc(t.landedBranch) + "</span>"
          : (t.worktreeBranch ? '<span class="chip neutral">' + esc(t.worktreeBranch) + "</span>" : "");
        return '<div class="card task-card ' + esc(t.status) + '" data-task-id="' + esc(t.id) + '" onclick="openTaskSheet(\\'' + esc(t.id) + '\\')">' +
          '<div class="row">' +
            '<div class="row-left">' +
              (t.status === "running" ? '<span class="spinner"></span>' : "") +
              '<span class="chip code">T' + esc(t.taskNumber) + "</span>" +
              '<span class="chip neutral"><span class="dot" style="width:6px;height:6px;background:' + esc(projColor) + '"></span>' + esc(t.projectName || "General") + "</span>" +
              (t.provider ? '<span class="chip neutral">' + esc(t.provider.toUpperCase()) + "</span>" : "") +
            "</div>" +
            '<span class="chip ' + esc(t.status) + '">' + esc(statusLabel(t.status)) + "</span>" +
          "</div>" +
          '<div class="task-title">' + esc(t.title) + "</div>" +
          (landBadge || actCount > 0
            ? '<div class="row-left">' + landBadge + (actCount > 0 ? '<span class="chip neutral">ログ ' + esc(actCount) + "件</span>" : "") + "</div>"
            : "") +
          (stepText
            ? '<div class="task-step-line">' + (t.status === "running" ? '<span class="live-pulse"></span>' : "") + "<span>" + esc(stepText) + "</span></div>"
            : "") +
          (outputSnippet
            ? '<div class="task-preview-line">' + esc(outputSnippet) + "</div>"
            : (t.summary ? '<div class="task-preview-line">' + esc(t.summary) + "</div>" : "")) +
          "</div>";
      };

      const section = (title, arr) => {
        if (arr.length === 0) return "";
        return '<div class="group-title">' + esc(title) + ' <span class="chip neutral" style="padding:1px 6px;font-size:10px;">' + arr.length + "</span></div>" + arr.map(renderCard).join("");
      };
      el.innerHTML = section("要対応（ユーザー操作待ち）", needsInput) + section("実行中", running) + section("確認待ち / その他", review) + section("完了", done) ||
        '<div style="text-align:center;color:var(--muted);margin-top:40px;font-size:13px;">' + (tasks.length === 0 ? "タスクはありません" : "条件に一致するタスクがありません") + "</div>";
    }

    function scheduleTaskDetailRefresh(taskId, opts = {}) {
      if (taskDetailThrottleTimer) return;
      taskDetailThrottleTimer = setTimeout(() => {
        taskDetailThrottleTimer = null;
        if (openTaskId === taskId) {
          fetchTaskDetail(taskId, Object.assign({ silent: true }, opts));
        }
      }, 700);
    }

    function startOpenTaskPolling(taskId) {
      stopOpenTaskPolling();
      openTaskPollTimer = setInterval(() => {
        if (openTaskId !== taskId) { stopOpenTaskPolling(); return; }
        const snapTask = ((snapshot && snapshot.tasks) || []).find((x) => x.id === taskId);
        const cached = taskDetailCache.get(taskId);
        const merged = mergeTaskForDisplay(snapTask, cached && cached.task);
        if (!merged || merged.status !== "running") return;
        const ageMs = cached && cached.fetchedAt ? (Date.now() - cached.fetchedAt) : 999999;
        if (ageMs >= 2200) {
          fetchTaskDetail(taskId, { skipGit: true, silent: true });
        }
      }, 2500);
    }

    function stopOpenTaskPolling() {
      if (openTaskPollTimer) { clearInterval(openTaskPollTimer); openTaskPollTimer = null; }
      if (taskDetailThrottleTimer) { clearTimeout(taskDetailThrottleTimer); taskDetailThrottleTimer = null; }
    }

    async function fetchTaskDetail(taskId, options = {}) {
      const skipGit = Boolean(options.skipGit);
      const silent = Boolean(options.silent);
      const prev = taskDetailCache.get(taskId) || {};
      if (!silent) {
        taskDetailCache.set(taskId, Object.assign({}, prev, { isLoading: true }));
        if (openTaskId === taskId) renderTaskSheet(taskId);
      }
      try {
        const suffix = skipGit ? "?skipGit=1" : "";
        const detail = await apiFetch("/api/tasks/" + encodeURIComponent(taskId) + suffix);
        const latestPrev = taskDetailCache.get(taskId) || {};
        taskDetailCache.set(taskId, {
          task: detail.task || latestPrev.task || null,
          worktreeStatus: skipGit ? (latestPrev.worktreeStatus || null) : (detail.worktreeStatus || null),
          gitStatus: skipGit ? (latestPrev.gitStatus || null) : (detail.gitStatus || null),
          fetchedAt: Date.now(),
          isLoading: false,
        });
        if (openTaskId === taskId) renderTaskSheet(taskId);
      } catch (err) {
        const latestPrev = taskDetailCache.get(taskId) || {};
        taskDetailCache.set(taskId, Object.assign({}, latestPrev, { isLoading: false }));
        if (!silent) showToast("タスク詳細の取得に失敗: " + err.message);
        if (openTaskId === taskId) renderTaskSheet(taskId);
      }
    }

    async function openTaskSheet(taskId) {
      openTaskId = taskId;
      document.getElementById("taskModal").classList.add("open");
      renderTaskSheet(taskId, true);
      startOpenTaskPolling(taskId);
      await fetchTaskDetail(taskId, { skipGit: false, silent: false });
    }

    function closeTaskSheet() {
      openTaskId = null;
      stopOpenTaskPolling();
      const shell = document.getElementById("taskSheetShell");
      if (shell) {
        shell._lastHtml = "";
        shell._renderedTaskId = null;
      }
      document.getElementById("taskModal").classList.remove("open");
    }

    function toggleTaskToolLog(taskId) {
      const prefs = taskUiPrefs.get(taskId) || { toolLogExpanded: null, progressLogExpanded: null };
      const snapTask = ((snapshot && snapshot.tasks) || []).find((x) => x.id === taskId);
      const cached = taskDetailCache.get(taskId);
      const t = mergeTaskForDisplay(snapTask, cached && cached.task);
      const defaultExpanded = Boolean(t && t.status === "running" && !(t.latestOutput || "").trim());
      const current = prefs.toolLogExpanded === null ? defaultExpanded : prefs.toolLogExpanded;
      prefs.toolLogExpanded = !current;
      taskUiPrefs.set(taskId, prefs);
      if (openTaskId === taskId) renderTaskSheet(taskId, true);
    }

    function toggleTaskProgressLog(taskId) {
      const prefs = taskUiPrefs.get(taskId) || { toolLogExpanded: null, progressLogExpanded: null };
      const snapTask = ((snapshot && snapshot.tasks) || []).find((x) => x.id === taskId);
      const cached = taskDetailCache.get(taskId);
      const t = mergeTaskForDisplay(snapTask, cached && cached.task);
      const finalText = t && t.status !== "running"
        ? (typeof t.finalReport === "string" ? t.finalReport : (t.finalReport === null ? "" : (t.latestOutput || "")))
        : "";
      const defaultExpanded = !finalText.trim();
      const current = prefs.progressLogExpanded === null ? defaultExpanded : prefs.progressLogExpanded;
      prefs.progressLogExpanded = !current;
      taskUiPrefs.set(taskId, prefs);
      if (openTaskId === taskId) renderTaskSheet(taskId, true);
    }

    function manualRefreshOpenTask() {
      if (!openTaskId) return;
      fetchTaskDetail(openTaskId, { skipGit: false, silent: false });
    }

    function renderTaskSheet(taskId, forceRender) {
      const snapTask = ((snapshot && snapshot.tasks) || []).find((x) => x.id === taskId);
      const cached = taskDetailCache.get(taskId);
      const t = mergeTaskForDisplay(snapTask, cached && cached.task);
      if (!t) return;

      const shell = document.getElementById("taskSheetShell");
      if (!forceRender && shell._renderedTaskId === taskId && hasActiveSelectionWithin(shell)) {
        return;
      }
      const prevBodyEl = shell.querySelector(".sheet-body");
      const prevScrollTop = prevBodyEl ? prevBodyEl.scrollTop : 0;

      const isRunning = t.status === "running";
      const isNeedsInput = t.status === "needs_input";
      const isDone = t.status === "done";
      const isFailed = t.status === "failed";
      const hasWorktree = Boolean(t.worktreePath || t.worktreeBranch);
      const isUnlanded = !(t.landStatus === "landed" || t.landStatus === "pushed" || t.landStatus === "pr_created") &&
        (hasWorktree || t.landStatus === "unlanded" || t.landStatus === "landing" || t.landStatus === "conflict" || t.landStatus === "error");
      const basePath = buildTaskMarkdownBasePath(t);
      const activities = Array.isArray(t.activities) ? t.activities : [];
      const totalActCount = Math.max(activities.length, typeof t.activityCount === "number" ? t.activityCount : 0);
      const partitioned = partitionTaskActivities(activities);
      const prefs = taskUiPrefs.get(taskId) || { toolLogExpanded: null, progressLogExpanded: null };
      const progressEntries = Array.isArray(t.progressMessages)
        ? t.progressMessages.filter((p) => p && typeof p.text === "string" && p.text.trim())
        : [];
      const finalReportText = !isRunning
        ? (typeof t.finalReport === "string"
            ? t.finalReport
            : (t.finalReport === null ? "" : String(t.latestOutput || "")))
        : "";
      const liveOutputText = isRunning ? String(t.latestOutput || "") : "";
      const hasOutput = isRunning
        ? Boolean(liveOutputText.trim() || progressEntries.length > 0)
        : Boolean(finalReportText.trim());
      const toolLogExpanded = prefs.toolLogExpanded === null
        ? (isRunning && !hasOutput)
        : prefs.toolLogExpanded;
      const progressLogExpanded = prefs.progressLogExpanded === null
        ? (!finalReportText.trim() && progressEntries.length > 0)
        : prefs.progressLogExpanded;

      const wt = cached && cached.worktreeStatus;
      const gitStatus = cached && cached.gitStatus;
      const isLoading = Boolean(cached && cached.isLoading);

      const stepBannerHtml = (t.currentStep || isRunning)
        ? '<div class="step-banner' + (isFailed ? " error" : isDone ? " done" : "") + '">' +
            '<div class="step-banner-main">' +
              (isRunning ? '<span class="spinner"></span>' : "") +
              "<span>" + esc(t.currentStep || (isRunning ? "ワーカー実行中..." : statusLabel(t.status))) + "</span>" +
            "</div>" +
            '<div class="step-banner-sub">' +
              (isRunning ? '<span>● リアルタイム同期中</span>' : "") +
              (totalActCount > 0 ? ("<span>アクティビティ " + esc(totalActCount) + "件</span>") : "") +
              (t.updatedAt ? ("<span>更新 " + esc(formatShortTime(t.updatedAt)) + "</span>") : "") +
            "</div>" +
          "</div>"
        : "";

      const actionsHtml =
        '<div class="row-left">' +
          (isNeedsInput ? '<button class="btn sm warn" onclick="mentionTaskFromSheet(\\'' + esc(t.id) + '\\')">返信して再開</button>' : "") +
          (isRunning ? '<button class="btn sm danger" onclick="taskStop(\\'' + esc(t.id) + '\\')">ワーカー停止</button>' : "") +
          (!isRunning && !isNeedsInput && (hasWorktree || isUnlanded) && t.landStatus !== "landed" ? '<button class="btn sm primary" onclick="taskLand(\\'' + esc(t.id) + '\\')">Land</button>' : "") +
          (!isRunning && !isNeedsInput && isUnlanded ? '<button class="btn sm" onclick="taskSyncLand(\\'' + esc(t.id) + '\\')">状態再確認</button>' : "") +
          (!isDone && !isNeedsInput && !isRunning && isUnlanded && t.landStatus === "error"
            ? '<button class="btn sm ok" onclick="taskStatus(\\'' + esc(t.id) + '\\', \\'done\\', false)">再評価して完了</button>'
            : "") +
          (!isDone && !isNeedsInput ? (!isRunning && isUnlanded
            ? '<button class="btn sm warn" onclick="taskStatus(\\'' + esc(t.id) + '\\', \\'done\\', true)">強制完了</button>'
            : (!isRunning ? '<button class="btn sm ok" onclick="taskStatus(\\'' + esc(t.id) + '\\', \\'done\\', false)">完了にする</button>' : ""))
            : (isDone ? '<button class="btn sm" onclick="taskStatus(\\'' + esc(t.id) + '\\', \\'needs_review\\', false)">再オープン</button>' : "")) +
          (!isNeedsInput ? '<button class="btn sm" onclick="mentionTaskFromSheet(\\'' + esc(t.id) + '\\')">@ チャットで参照</button>' : "") +
        "</div>";

      const progressItemsHtml = progressEntries.map((entry, idx) =>
        '<div class="tool-log-item" data-testid="mobile-progress-log-item">' +
          '<div class="tool-log-title">' +
            '<span class="tool-log-idx">#' + (idx + 1) + "</span>" +
            (entry.timestamp ? '<span class="activity-time">' + esc(formatShortTime(entry.timestamp)) + "</span>" : "") +
          "</div>" +
          '<div style="margin-top:4px;font-size:12.5px;">' + renderMarkdown(entry.text, basePath) + "</div>" +
        "</div>"
      ).join("");

      const outputSectionHtml = isRunning
        ? ((progressEntries.length > 0 || liveOutputText.trim())
            ? '<div class="section-label">' +
                '<span class="row-left"><span>実行中の進捗</span>' +
                  '<span class="row-left" style="font-size:10.5px;color:#a5b4fc;text-transform:none;"><span class="live-pulse"></span>更新中</span>' +
                "</span>" +
              "</div>" +
              (progressEntries.length > 0
                ? '<div class="tool-log-box" data-testid="mobile-live-progress-history"><div class="tool-log-list">' + progressItemsHtml + "</div></div>"
                : "") +
              (liveOutputText.trim()
                ? '<div class="panel-box" data-testid="mobile-task-output">' + renderMarkdown(liveOutputText, basePath) + "</div>"
                : "")
            : '<div class="section-label"><span>実行中の進捗</span><span style="font-size:10.5px;color:#a5b4fc;text-transform:none;">出力待機中</span></div>' +
              '<div class="panel-box" style="color:var(--muted);font-size:12.5px;">' +
                '<div class="row-left"><span class="spinner"></span><span>エージェントが作業を進めています。進捗や出力が届き次第ここに表示されます。</span></div>' +
              "</div>")
        : ((finalReportText.trim()
            ? '<div class="section-label">' +
                '<span>最終レポート</span>' +
                '<button type="button" class="copy-btn" data-testid="mobile-task-output-copy-btn" onclick="copyTaskField(this, \\'' + escAttr(t.id) + '\\', \\'latestOutput\\', event)">コピー</button>' +
              "</div>" +
              '<div class="panel-box" data-testid="mobile-task-output">' + renderMarkdown(finalReportText, basePath) + "</div>"
            : "") +
          (progressEntries.length > 0
            ? '<div class="tool-log-box" data-testid="mobile-progress-log-section" style="margin-top:8px;">' +
                '<button type="button" class="tool-log-toggle" data-testid="mobile-progress-log-toggle" onclick="toggleTaskProgressLog(\\'' + esc(t.id) + '\\')">' +
                  '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">途中の進捗ログ（' + esc(progressEntries.length) + "件）</span>" +
                  '<span style="flex-shrink:0;">' + (progressLogExpanded ? "▾" : "▸") + "</span>" +
                "</button>" +
                (progressLogExpanded
                  ? '<div class="tool-log-list" data-testid="mobile-progress-log-list">' + progressItemsHtml + "</div>"
                  : "") +
              "</div>"
            : ""));

      const highSignalIcon = (kind) => {
        if (kind === "error") return "⚠";
        if (kind === "message") return "💬";
        if (kind === "file") return "📄";
        return "ℹ";
      };

      const activitySectionHtml = (activities.length > 0 || isLoading)
        ? '<div class="section-label"><span>アクティビティログ (' + esc(totalActCount) + "件)</span>" +
            (isLoading ? '<span class="row-left" style="font-size:10.5px;text-transform:none;"><span class="spinner" style="width:10px;height:10px;"></span>同期中</span>' : "") +
          "</div>" +
          (partitioned.highSignal.length > 0
            ? '<div style="display:flex;flex-direction:column;gap:7px;" data-testid="mobile-high-signal-activities">' +
              partitioned.highSignal.map((act) =>
                '<div class="activity-item ' + esc(act.kind || "system") + '">' +
                  '<div class="activity-head"><span data-activity-title="1">' + highSignalIcon(act.kind) + " " + esc(act.title) + "</span>" +
                    '<span class="row-left" style="flex-shrink:0;">' +
                      (act.timestamp ? '<span class="activity-time">' + esc(formatShortTime(act.timestamp)) + "</span>" : "") +
                      '<button type="button" class="copy-btn" onclick="copyActivityItem(this, event)">コピー</button>' +
                    "</span>" +
                  "</div>" +
                  (act.detail ? '<pre class="detail-pre">' + esc(act.detail) + "</pre>" : "") +
                "</div>"
              ).join("") +
              "</div>"
            : "") +
          (partitioned.toolActivities.length > 0
            ? '<div class="tool-log-box" data-testid="mobile-tool-log-section">' +
                '<button type="button" class="tool-log-toggle" onclick="toggleTaskToolLog(\\'' + esc(t.id) + '\\')">' +
                  '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">⌘ ' + esc(formatToolLogSummary(partitioned.toolActivities.length, partitioned.toolCounts)) + "</span>" +
                  '<span style="flex-shrink:0;">' + (toolLogExpanded ? "▾" : "▸") + "</span>" +
                "</button>" +
                (toolLogExpanded
                  ? '<div class="tool-log-list" data-testid="mobile-tool-log-list">' +
                    partitioned.toolActivities.map((act, idx) =>
                      '<div class="tool-log-item">' +
                        '<div class="tool-log-title">' +
                          '<span class="tool-log-idx">#' + (idx + 1) + "</span>" +
                          '<span style="flex:1;">' + esc(act.title) + "</span>" +
                          (act.timestamp ? '<span class="activity-time">' + esc(formatShortTime(act.timestamp)) + "</span>" : "") +
                        "</div>" +
                        (act.detail ? '<pre class="detail-pre">' + esc(act.detail) + "</pre>" : "") +
                      "</div>"
                    ).join("") +
                    "</div>"
                  : "") +
              "</div>"
            : "")
        : "";

      const linksHtml = (t.previewURL || t.prUrl)
        ? '<div class="row-left">' +
            (t.previewURL ? '<button type="button" class="btn sm primary" onclick="openPreviewFromTask(\\'' + escAttr(t.previewURL) + '\\')">アプリ内でプレビュー</button>' : "") +
            (t.previewURL && !isLoopbackPreviewUrl(t.previewURL) ? '<a class="btn sm" style="text-decoration:none;" href="' + esc(t.previewURL) + '" target="_blank" rel="noopener noreferrer">外部で開く ↗</a>' : "") +
            (t.prUrl ? '<a class="btn sm" style="text-decoration:none;" href="' + esc(t.prUrl) + '" target="_blank" rel="noopener noreferrer">PR を開く ↗</a>' : "") +
          "</div>"
        : "";

      const worktreeHtml = (wt && wt.hasWorktree) || t.worktreeBranch || t.landError
        ? '<div class="section-label"><span>Git Worktree</span>' +
            '<button type="button" class="copy-btn" onclick="copyTaskField(this, \\'' + escAttr(t.id) + '\\', \\'worktree\\', event)">コピー</button>' +
          "</div>" +
          '<div class="panel-box">' +
            '<div class="row-left">' +
              (t.worktreeBranch ? '<span class="chip code">' + esc(t.worktreeBranch) + "</span>" : "") +
              (t.landStatus ? '<span class="chip ' + (t.landStatus === "landed" ? "ok" : (t.landStatus === "conflict" || t.landStatus === "error" ? "err" : "warn")) + '">Land: ' + esc(t.landStatus) + "</span>" : "") +
              (wt && wt.worktreeExists ? '<span class="chip neutral">+' + esc(wt.aheadCommits) + " commits · " + esc(wt.changedFilesCount) + " changed</span>" : "") +
            "</div>" +
            (t.landError ? '<div style="font-size:12px;color:#fca5a5;">⚠ ' + esc(t.landError) + "</div>" : "") +
            (wt && wt.diffSummary ? '<pre class="detail-pre">' + esc(wt.diffSummary) + "</pre>" : "") +
          "</div>"
        : "";

      const gitStatusHtml = gitStatus && !(wt && wt.diffSummary)
        ? '<div class="section-label"><span>Git Status</span>' +
            '<button type="button" class="copy-btn" onclick="copyTaskField(this, \\'' + escAttr(t.id) + '\\', \\'gitStatus\\', event)">コピー</button>' +
          '</div><pre class="detail-pre">' + esc(gitStatus) + "</pre>"
        : "";

      const summarySectionHtml = t.summary
        ? '<div class="section-label"><span>概要</span>' +
            '<button type="button" class="copy-btn" data-testid="mobile-task-summary-copy-btn" onclick="copyTaskField(this, \\'' + escAttr(t.id) + '\\', \\'summary\\', event)">コピー</button>' +
          '</div><div class="panel-box">' + renderMarkdown(t.summary, basePath) + "</div>"
        : "";

      const nextHtml =
        '<div class="sheet-header">' +
          '<div class="row">' +
            '<div class="row-left">' +
              '<span class="chip code">T' + esc(t.taskNumber) + "</span>" +
              '<span class="chip neutral">' + esc(t.projectName || "General") + "</span>" +
              (t.provider ? '<span class="chip neutral">' + esc(t.provider.toUpperCase()) + "</span>" : "") +
              '<span class="chip ' + esc(t.status) + '">' + esc(statusLabel(t.status)) + "</span>" +
            "</div>" +
            '<div style="display:flex;gap:6px;flex-shrink:0;">' +
              '<button class="btn sm" onclick="manualRefreshOpenTask()" title="最新情報を再取得">' + (isLoading ? '<span class="spinner" style="width:11px;height:11px;"></span>' : "↻") + "</button>" +
              '<button class="btn sm" onclick="closeTaskSheet()">閉じる</button>' +
            "</div>" +
          "</div>" +
          '<div class="task-detail-title">' + esc(t.title) + "</div>" +
        "</div>" +
        '<div class="sheet-body">' +
          stepBannerHtml +
          summarySectionHtml +
          actionsHtml +
          linksHtml +
          outputSectionHtml +
          activitySectionHtml +
          worktreeHtml +
          gitStatusHtml +
        "</div>";

      if (shell._lastHtml === nextHtml) return;
      shell._renderedTaskId = taskId;
      shell._lastHtml = nextHtml;
      shell.innerHTML = nextHtml;

      const newBodyEl = shell.querySelector(".sheet-body");
      if (newBodyEl && prevScrollTop > 0) {
        newBodyEl.scrollTop = prevScrollTop;
      }
      hydrateProtectedMedia(shell);
    }

    function mentionTaskFromSheet(taskId) {
      addTaskMention(taskId);
      closeTaskSheet();
      switchTab("chat");
    }

    async function taskStatus(id, status, force) {
      try {
        await apiFetch("/api/tasks/" + encodeURIComponent(id) + "/status", { method: "POST", body: JSON.stringify({ status, force: Boolean(force) }) });
        showToast("ステータスを更新しました");
        if (openTaskId === id) {
          if (status === "done") closeTaskSheet();
          else await fetchTaskDetail(id, { skipGit: false, silent: true });
        }
      } catch (err) {
        showToast(err.message);
      }
    }

    async function taskSyncLand(id) {
      try {
        const res = await apiFetch("/api/tasks/" + encodeURIComponent(id) + "/sync-land", { method: "POST", body: JSON.stringify({}) });
        showToast(res.message || "Land 状態を確認しました");
        if (openTaskId === id) {
          await fetchTaskDetail(id, { skipGit: false, silent: false });
        }
      } catch (err) {
        showToast(err.message);
      }
    }

    async function taskStop(id) {
      try {
        await apiFetch("/api/tasks/" + encodeURIComponent(id) + "/stop", { method: "POST", body: JSON.stringify({}) });
        showToast("ワーカーを停止しました");
        if (openTaskId === id) {
          await fetchTaskDetail(id, { skipGit: false, silent: true });
        }
      } catch (err) {
        showToast(err.message);
      }
    }

    async function taskLand(id) {
      try {
        const res = await apiFetch("/api/tasks/" + encodeURIComponent(id) + "/land", { method: "POST", body: JSON.stringify({}) });
        showToast(res.message || "Land 完了");
        if (openTaskId === id) {
          await fetchTaskDetail(id, { skipGit: false, silent: false });
        }
      } catch (err) {
        showToast(err.message);
      }
    }

    function renderSettings() {
      const el = document.getElementById("settingsStatus");
      if (!snapshot) return;
      el.textContent = "接続済み · " + (snapshot.connectionStatus || "") +
        " · Projects: " + (snapshot.projects || []).length +
        " · Tasks: " + (snapshot.tasks || []).length;
    }

    // --- Mobile Web UI Browser / Local Proxy Preview ---
    const BROWSER_DEFAULT_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads";
    const BROWSER_LOCAL_FILE_SANDBOX = "allow-scripts allow-forms allow-popups";
    const browserState = {
      selectedTabId: null,
      customUrl: null,
      loadedFrameSrc: "",
      currentDisplayUrl: "",
      isProxied: false,
      isLocalFile: false,
      userPinned: false,
      localFileBlobUrl: null,
      localFileFetchId: 0,
    };

    function revokeBrowserLocalFileBlobUrl() {
      if (browserState.localFileBlobUrl) {
        try { URL.revokeObjectURL(browserState.localFileBlobUrl); } catch {}
        browserState.localFileBlobUrl = null;
      }
    }

    function isLocalFilePreviewUrl(rawUrl) {
      return /^file:\\/\\//i.test(String(rawUrl || "").trim());
    }

    function formatBrowserTabDisplayLabel(tab) {
      const title = String((tab && tab.title) || "").trim();
      if (title && title.toLowerCase() !== "new tab") return title;
      const url = String((tab && tab.url) || "").trim();
      if (isLocalFilePreviewUrl(url)) {
        const cleaned = url.split("#")[0].split("?")[0];
        const seg = cleaned.split("/").filter(Boolean).pop() || url;
        try { return decodeURIComponent(seg); } catch { return seg; }
      }
      return url || "Tab";
    }

    function isLoopbackHostName(host) {
      const h = String(host || "").trim().toLowerCase().replace(/^\\[|\\]$/g, "").replace(/\\.+$/, "");
      return h === "localhost" || h === "::1" || h === "127.0.0.1" || /^127\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}$/.test(h);
    }

    function isLoopbackPreviewUrl(rawUrl) {
      try {
        const u = new URL(String(rawUrl || "").trim());
        if (u.protocol !== "http:" && u.protocol !== "https:") return false;
        return isLoopbackHostName(u.hostname);
      } catch {
        return false;
      }
    }

    function normalizeBrowserInputUrl(raw) {
      const trimmed = String(raw || "").trim();
      if (!trimmed) return "";
      if (/^file:\\/\\//i.test(trimmed)) return trimmed;
      if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return "file://" + trimmed;
      if (/^https?:\\/\\//i.test(trimmed)) return trimmed;
      const hostCandidate = trimmed.split("/")[0].split("?")[0].split(":")[0];
      const scheme = isLoopbackHostName(hostCandidate) ? "http://" : "https://";
      return scheme + trimmed;
    }

    function buildProxyFrameSrc(rawUrl) {
      const normalized = normalizeBrowserInputUrl(rawUrl);
      if (!normalized) return null;
      if (isLocalFilePreviewUrl(normalized)) {
        return {
          displayUrl: normalized,
          frameSrc: "/api/media/file-raw?path=" + encodeURIComponent(normalized),
          isProxied: true,
          isLocalFile: true,
        };
      }
      try {
        const u = new URL(normalized);
        if (u.protocol !== "http:" && u.protocol !== "https:") return null;
        if (isLoopbackHostName(u.hostname)) {
          const scheme = u.protocol === "https:" ? "https" : "http";
          const port = u.port || (scheme === "https" ? "443" : "80");
          const hostSeg = u.hostname.replace(/^\\[|\\]$/g, "");
          const p = u.pathname && u.pathname.startsWith("/") ? u.pathname : "/";
          return {
            displayUrl: normalized,
            frameSrc: "/proxy/" + scheme + "/" + hostSeg + "/" + port + p + u.search + u.hash,
            isProxied: true,
            isLocalFile: false,
          };
        }
        return { displayUrl: normalized, frameSrc: normalized, isProxied: false, isLocalFile: false };
      } catch {
        return null;
      }
    }

    function resetMobileBrowser() {
      browserState.selectedTabId = null;
      browserState.customUrl = null;
      browserState.loadedFrameSrc = "";
      browserState.currentDisplayUrl = "";
      browserState.isProxied = false;
      browserState.isLocalFile = false;
      browserState.userPinned = false;
      browserState.localFileFetchId += 1;
      revokeBrowserLocalFileBlobUrl();
      const frame = document.getElementById("browserFrame");
      if (frame) {
        frame.setAttribute("sandbox", BROWSER_DEFAULT_SANDBOX);
        frame.removeAttribute("src");
        frame.classList.remove("visible");
      }
      const empty = document.getElementById("browserEmpty");
      if (empty) empty.style.display = "flex";
    }

    function resolveActiveBrowserTargetUrl() {
      if (browserState.customUrl) return browserState.customUrl;
      const tabs = ((snapshot && snapshot.browserTabs) || []).filter((t) => t && t.url);
      if (tabs.length === 0) return "";
      if (browserState.selectedTabId) {
        const found = tabs.find((t) => t.id === browserState.selectedTabId);
        if (found) return found.url;
      }
      const activeId = snapshot && snapshot.activeBrowserTabId;
      const activeTab = activeId ? tabs.find((t) => t.id === activeId) : null;
      const chosen = activeTab || tabs[0];
      browserState.selectedTabId = chosen.id;
      return chosen.url;
    }

    function renderMobileBrowserTabs() {
      const strip = document.getElementById("browserTabsStrip");
      if (!strip) return;
      const tabs = ((snapshot && snapshot.browserTabs) || []).filter((t) => t && t.url);
      const macActiveId = snapshot && snapshot.activeBrowserTabId;

      if (!browserState.userPinned && !browserState.customUrl && macActiveId && tabs.some((t) => t.id === macActiveId)) {
        browserState.selectedTabId = macActiveId;
      } else if (browserState.selectedTabId && !tabs.some((t) => t.id === browserState.selectedTabId)) {
        browserState.selectedTabId = macActiveId && tabs.some((t) => t.id === macActiveId)
          ? macActiveId
          : (tabs[0] ? tabs[0].id : null);
      }

      const parts = [];
      if (browserState.customUrl) {
        parts.push(
          '<button type="button" class="browser-tab-pill active" onclick="clearCustomPreviewUrl()">' +
            '<span class="browser-tab-title">プレビュー: ' + esc(browserState.customUrl.replace(/^https?:\\/\\//i, "")) + '</span>' +
            '<span>×</span>' +
          '</button>'
        );
      }
      for (const tab of tabs) {
        const isSelected = !browserState.customUrl && browserState.selectedTabId === tab.id;
        const isMacActive = macActiveId === tab.id;
        const label = formatBrowserTabDisplayLabel(tab);
        parts.push(
          '<button type="button" class="browser-tab-pill' + (isSelected ? " active" : "") + '" data-browser-tab-id="' + escAttr(tab.id) + '" onclick="selectMobileBrowserTab(\\'' + escAttr(tab.id) + '\\')">' +
            (isMacActive ? '<span class="browser-tab-mac-dot" title="Mac でアクティブ"></span>' : "") +
            '<span class="browser-tab-title">' + esc(label) + '</span>' +
          '</button>'
        );
      }
      strip.innerHTML = parts.length > 0
        ? parts.join("")
        : '<span style="font-size:11.5px;color:var(--muted);">Mac の右ペインブラウザで開いているタブはありません</span>';

      if (currentTab === "browser") {
        ensureMobileBrowserLoaded();
      }
    }

    async function loadBrowserLocalFile(frame, resolved) {
      const fetchId = ++browserState.localFileFetchId;
      try {
        const headers = token ? { Authorization: "Bearer " + token } : {};
        const res = await fetch(resolved.frameSrc, { headers, credentials: "same-origin" });
        if (browserState.localFileFetchId !== fetchId) return;
        if (!res.ok) {
          let errMsg = "HTTP " + res.status;
          try {
            const errData = await res.json();
            if (errData && errData.error) errMsg = errData.error;
          } catch {}
          throw new Error(errMsg);
        }
        const buf = await res.arrayBuffer();
        if (browserState.localFileFetchId !== fetchId) return;
        const ct = res.headers.get("Content-Type") || "application/octet-stream";
        const isHtml = ct.toLowerCase().indexOf("text/html") >= 0 || isHtmlFilePathOrName(resolved.displayUrl);
        const blob = isHtml
          ? buildViewportPatchedHtmlBlob(buf, ct)
          : new Blob([buf], { type: ct });
        revokeBrowserLocalFileBlobUrl();
        const blobUrl = URL.createObjectURL(blob);
        browserState.localFileBlobUrl = blobUrl;
        frame.setAttribute("sandbox", BROWSER_LOCAL_FILE_SANDBOX);
        frame.src = blobUrl;
      } catch (err) {
        if (browserState.localFileFetchId !== fetchId) return;
        showToast("ファイルを表示できませんでした: " + ((err && err.message) || "読み込みエラー"));
      }
    }

    function loadMobileBrowserUrl(rawUrl, forceReload) {
      const frame = document.getElementById("browserFrame");
      const empty = document.getElementById("browserEmpty");
      const urlInput = document.getElementById("browserUrlInput");
      const badge = document.getElementById("browserModeBadge");
      const extBtn = document.getElementById("browserExternalBtn");
      if (!frame || !empty) return;

      const resolved = buildProxyFrameSrc(rawUrl);
      if (!resolved) {
        browserState.loadedFrameSrc = "";
        browserState.currentDisplayUrl = "";
        browserState.isProxied = false;
        browserState.isLocalFile = false;
        browserState.localFileFetchId += 1;
        revokeBrowserLocalFileBlobUrl();
        frame.setAttribute("sandbox", BROWSER_DEFAULT_SANDBOX);
        frame.removeAttribute("src");
        frame.classList.remove("visible");
        empty.style.display = "flex";
        if (badge) badge.style.display = "none";
        if (extBtn) extBtn.style.display = "none";
        return;
      }

      browserState.currentDisplayUrl = resolved.displayUrl;
      browserState.isProxied = resolved.isProxied;
      browserState.isLocalFile = Boolean(resolved.isLocalFile);
      if (urlInput && document.activeElement !== urlInput) {
        urlInput.value = resolved.displayUrl;
      }
      if (badge) {
        badge.style.display = "inline-block";
        badge.textContent = resolved.isLocalFile ? "Mac File" : (resolved.isProxied ? "Mac経由" : "Web");
        badge.className = "browser-mode-badge" + (resolved.isProxied ? "" : " direct");
      }
      if (extBtn) {
        extBtn.style.display = resolved.isLocalFile ? "none" : "inline-flex";
      }
      empty.style.display = "none";
      frame.classList.add("visible");

      if (forceReload || browserState.loadedFrameSrc !== resolved.frameSrc) {
        browserState.loadedFrameSrc = resolved.frameSrc;
        if (resolved.isLocalFile) {
          loadBrowserLocalFile(frame, resolved);
        } else {
          browserState.localFileFetchId += 1;
          revokeBrowserLocalFileBlobUrl();
          frame.setAttribute("sandbox", BROWSER_DEFAULT_SANDBOX);
          frame.src = resolved.frameSrc;
        }
      }
    }

    function ensureMobileBrowserLoaded() {
      const targetUrl = resolveActiveBrowserTargetUrl();
      loadMobileBrowserUrl(targetUrl, false);
    }

    function selectMobileBrowserTab(tabId) {
      browserState.customUrl = null;
      browserState.selectedTabId = tabId;
      browserState.userPinned = true;
      renderMobileBrowserTabs();
      ensureMobileBrowserLoaded();
    }

    function clearCustomPreviewUrl() {
      browserState.customUrl = null;
      browserState.userPinned = false;
      renderMobileBrowserTabs();
      ensureMobileBrowserLoaded();
    }

    function openPreviewFromTask(rawUrl) {
      const normalized = normalizeBrowserInputUrl(rawUrl);
      if (!normalized) return;
      closeTaskSheet();
      browserState.customUrl = normalized;
      browserState.userPinned = true;
      switchTab("browser");
      renderMobileBrowserTabs();
      loadMobileBrowserUrl(normalized, true);
    }

    function submitBrowserUrl() {
      const input = document.getElementById("browserUrlInput");
      if (!input) return;
      const normalized = normalizeBrowserInputUrl(input.value);
      if (!normalized) return;
      browserState.customUrl = normalized;
      browserState.userPinned = true;
      renderMobileBrowserTabs();
      loadMobileBrowserUrl(normalized, true);
    }

    function browserReload() {
      const frame = document.getElementById("browserFrame");
      if (browserState.isLocalFile && browserState.currentDisplayUrl) {
        loadMobileBrowserUrl(browserState.currentDisplayUrl, true);
        return;
      }
      if (frame && browserState.loadedFrameSrc) {
        try {
          frame.contentWindow.location.reload();
          return;
        } catch {}
        frame.src = browserState.loadedFrameSrc;
      }
    }

    function browserGoBack() {
      const frame = document.getElementById("browserFrame");
      if (!frame) return;
      try { frame.contentWindow.history.back(); } catch {}
    }

    function browserGoForward() {
      const frame = document.getElementById("browserFrame");
      if (!frame) return;
      try { frame.contentWindow.history.forward(); } catch {}
    }

    function browserOpenExternal() {
      const url = browserState.isProxied ? browserState.loadedFrameSrc : browserState.currentDisplayUrl;
      if (url) window.open(url, "_blank", "noopener,noreferrer");
    }

    // --- Mobile Web UI Terminal (WebSocket PTY) ---
    const TERM_MAX_AUTO_RETRIES = 5;
    const TERM_CONNECT_TIMEOUT_MS = 10000;
    const TERM_PING_INTERVAL_MS = 20000;
    const TERM_MAX_BUFFER_LINES = 1500;
    const TERM_ANSI_COLORS = [
      "#27272a", "#f87171", "#34d399", "#fbbf24", "#60a5fa", "#c084fc", "#22d3ee", "#e4e4e7",
      "#71717a", "#fca5a5", "#6ee7b7", "#fcd34d", "#93c5fd", "#d8b4fe", "#67e8f9", "#fafafa",
    ];
    const termState = {
      ws: null,
      status: "disconnected", // disconnected | connecting | connected | reconnecting | exited | error
      statusDetail: "未接続",
      lastError: null,
      session: null,
      sessionId: null,
      selectedProjectPath: "",
      lastSeq: -1,
      autoConnect: false,
      retryAttempt: 0,
      retryTimer: null,
      connectTimeoutTimer: null,
      pingTimer: null,
      lastPongAt: 0,
      openedInAttempt: false,
      readyInAttempt: false,
      autoFollow: true,
      cols: 80,
      rows: 24,
      rawBuffer: "",
    };

    function buildMobileTerminalWsUrl() {
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const params = new URLSearchParams();
      if (token) params.set("token", token);
      if (termState.sessionId) params.set("sessionId", termState.sessionId);
      if (termState.selectedProjectPath) params.set("projectPath", termState.selectedProjectPath);
      params.set("cols", String(termState.cols));
      params.set("rows", String(termState.rows));
      if (termState.sessionId && termState.lastSeq >= 0) {
        params.set("afterSeq", String(termState.lastSeq));
      }
      return proto + "//" + location.host + "/api/terminal/ws?" + params.toString();
    }

    function measureTerminalDimensions() {
      const el = document.getElementById("termOutput");
      if (!el) return { cols: 80, rows: 24 };
      const w = Math.max(0, el.clientWidth - 24);
      const h = Math.max(0, el.clientHeight - 20);
      if (w < 60 || h < 60) return { cols: termState.cols, rows: termState.rows };
      const cols = Math.max(32, Math.min(240, Math.floor(w / 7.5)));
      const rows = Math.max(8, Math.min(120, Math.floor(h / 18.2)));
      return { cols, rows };
    }

    function renderTerminalProjects() {
      const select = document.getElementById("termProjectSelect");
      if (!select) return;
      const projects = (snapshot && snapshot.projects) || [];
      const current = termState.selectedProjectPath || "";
      const optionsHtml = ['<option value="">Home (~)</option>'].concat(
        projects.map((p) => {
          const pPath = p.path || "";
          const label = (p.name || pPath) + (p.gitBranch ? " (" + p.gitBranch + ")" : "");
          return '<option value="' + escAttr(pPath) + '">' + esc(label) + "</option>";
        }),
      ).join("");
      if (select._lastHtml !== optionsHtml) {
        select._lastHtml = optionsHtml;
        select.innerHTML = optionsHtml;
      }
      select.value = current;
    }

    function renderAnsiToHtml(raw) {
      const lines = [[]];
      let curCol = 0;
      let style = { fg: null, bg: null, bold: false, dim: false };
      let i = 0;
      const n = raw.length;
      const ensureLine = () => lines[lines.length - 1];

      const writeChar = (ch) => {
        const line = ensureLine();
        while (line.length < curCol) line.push({ ch: " ", fg: null, bg: null, bold: false, dim: false });
        line[curCol] = { ch, fg: style.fg, bg: style.bg, bold: style.bold, dim: style.dim };
        curCol += 1;
      };

      while (i < n) {
        const ch = raw[i];
        if (ch === "\\x1b") {
          const next = raw[i + 1];
          if (next === "[") {
            let j = i + 2;
            while (j < n && (raw.charCodeAt(j) < 0x40 || raw.charCodeAt(j) > 0x7e)) j += 1;
            const paramsRaw = raw.slice(i + 2, j);
            const cmd = j < n ? raw[j] : "";
            i = j + 1;
            if (!paramsRaw.startsWith("?") && !paramsRaw.startsWith(">") && !paramsRaw.startsWith("=")) {
              const parts = paramsRaw ? paramsRaw.split(";").map((x) => parseInt(x, 10) || 0) : [0];
              if (cmd === "m") {
                for (let k = 0; k < parts.length; k += 1) {
                  const c = parts[k];
                  if (c === 0) style = { fg: null, bg: null, bold: false, dim: false };
                  else if (c === 1) style.bold = true;
                  else if (c === 2) style.dim = true;
                  else if (c === 22) { style.bold = false; style.dim = false; }
                  else if (c >= 30 && c <= 37) style.fg = TERM_ANSI_COLORS[c - 30];
                  else if (c === 39) style.fg = null;
                  else if (c >= 40 && c <= 47) style.bg = TERM_ANSI_COLORS[c - 40];
                  else if (c === 49) style.bg = null;
                  else if (c >= 90 && c <= 97) style.fg = TERM_ANSI_COLORS[8 + (c - 90)];
                  else if (c >= 100 && c <= 107) style.bg = TERM_ANSI_COLORS[8 + (c - 100)];
                }
              } else if (cmd === "J" && (parts[0] === 2 || parts[0] === 3)) {
                lines.length = 0;
                lines.push([]);
                curCol = 0;
              } else if (cmd === "K") {
                const line = ensureLine();
                if (parts[0] === 0) line.length = Math.min(line.length, curCol);
                else if (parts[0] === 2) line.length = 0;
              }
            }
            continue;
          }
          if (next === "]") {
            let j = i + 2;
            while (j < n && raw[j] !== "\\x07") {
              if (raw[j] === "\\x1b" && raw[j + 1] === "\\\\") { j += 1; break; }
              j += 1;
            }
            i = j + 1;
            continue;
          }
          if (next === "(" || next === ")" || next === "*" || next === "+") {
            i += 3;
            continue;
          }
          i += 2;
          continue;
        }
        if (ch === "\\r") {
          curCol = 0;
          i += 1;
          continue;
        }
        if (ch === "\\n") {
          lines.push([]);
          if (lines.length > TERM_MAX_BUFFER_LINES) lines.shift();
          curCol = 0;
          i += 1;
          continue;
        }
        if (ch === "\\b") {
          if (curCol > 0) curCol -= 1;
          i += 1;
          continue;
        }
        if (ch === "\\t") {
          const stop = (Math.floor(curCol / 8) + 1) * 8;
          while (curCol < stop) writeChar(" ");
          i += 1;
          continue;
        }
        if (ch.charCodeAt(0) >= 0x20) {
          writeChar(ch);
        }
        i += 1;
      }

      return lines.map((line) => {
        if (line.length === 0) return "";
        let html = "";
        let spanText = "";
        let spanKey = "";
        let spanStyle = "";
        const flush = () => {
          if (!spanText) return;
          if (spanStyle) html += '<span style="' + spanStyle + '">' + esc(spanText) + "</span>";
          else html += esc(spanText);
          spanText = "";
        };
        for (const cell of line) {
          const key = (cell.fg || "") + "|" + (cell.bg || "") + "|" + (cell.bold ? "1" : "0") + "|" + (cell.dim ? "1" : "0");
          if (key !== spanKey) {
            flush();
            spanKey = key;
            const css = [];
            if (cell.fg) css.push("color:" + cell.fg);
            if (cell.bg) css.push("background:" + cell.bg);
            if (cell.bold) css.push("font-weight:700");
            if (cell.dim) css.push("opacity:0.65");
            spanStyle = css.join(";");
          }
          spanText += cell.ch;
        }
        flush();
        return html;
      }).join("\\n");
    }

    function renderMobileTerminal() {
      const outEl = document.getElementById("termOutput");
      const statusPill = document.getElementById("termStatusPill");
      const statusDot = document.getElementById("termStatusDot");
      const statusLabelEl = document.getElementById("termStatusLabel");
      const cwdEl = document.getElementById("termCwdText");
      const metaEl = document.getElementById("termShellMeta");
      const overlay = document.getElementById("termOverlay");
      const overlayCard = document.getElementById("termOverlayCard");
      const overlaySpinner = document.getElementById("termOverlaySpinner");
      const overlayTitle = document.getElementById("termOverlayTitle");
      const overlayDetail = document.getElementById("termOverlayDetail");
      const overlayHint = document.getElementById("termOverlayHint");
      const overlayReconnectBtn = document.getElementById("termOverlayReconnectBtn");
      const overlayRestartBtn = document.getElementById("termOverlayRestartBtn");
      const banner = document.getElementById("termBanner");
      const bannerText = document.getElementById("termBannerText");
      const bannerBtn = document.getElementById("termBannerActionBtn");
      const inputEl = document.getElementById("termCommandInput");
      const sendBtn = document.getElementById("termSendBtn");
      if (!outEl) return;

      const isConnected = termState.status === "connected";
      const labelMap = {
        connected: "接続中",
        connecting: "接続中...",
        reconnecting: "再接続中",
        exited: "終了",
        error: "エラー",
        disconnected: "未接続",
      };
      statusPill.className = "term-status-pill " + termState.status;
      statusDot.className = "dot" + (termState.status === "connected" ? " live" : termState.status === "error" ? " err" : termState.status === "connecting" || termState.status === "reconnecting" || termState.status === "exited" ? " warn" : "");
      statusLabelEl.textContent = labelMap[termState.status] || "未接続";

      const cwdText = (termState.session && termState.session.cwd) || termState.selectedProjectPath || "~";
      cwdEl.textContent = cwdText.replace(/^\\/(Users|home)\\/[^/]+/, "~");
      const shellName = (termState.session && termState.session.shellName) || "shell";
      const backend = termState.session && termState.session.backend ? " · " + termState.session.backend : "";
      metaEl.textContent = shellName + backend;

      const rendered = renderAnsiToHtml(termState.rawBuffer);
      if (outEl._lastHtml !== rendered) {
        outEl._lastHtml = rendered;
        outEl.innerHTML = rendered;
        if (termState.autoFollow) {
          outEl.scrollTop = outEl.scrollHeight;
        }
      }

      const hasOutput = termState.rawBuffer.trim().length > 0;
      const showOverlay = !hasOutput && !isConnected;
      overlay.classList.toggle("open", showOverlay);
      if (showOverlay) {
        const isSpinning = termState.status === "connecting" || termState.status === "reconnecting";
        overlayCard.className = "term-overlay-card" + (termState.status === "error" ? " error" : "");
        overlaySpinner.style.display = isSpinning ? "inline-block" : "none";
        overlayTitle.textContent =
          termState.status === "error" ? "ターミナルに接続できませんでした"
          : termState.status === "reconnecting" ? ("自動再接続中 (" + termState.retryAttempt + "/" + TERM_MAX_AUTO_RETRIES + ")")
          : termState.status === "exited" ? "シェルプロセスが終了しました"
          : termState.status === "connecting" ? "シェルに接続中..."
          : "ターミナル未接続";
        overlayDetail.textContent = termState.lastError || termState.statusDetail || "";
        overlayHint.textContent =
          termState.status === "error" || termState.status === "reconnecting"
            ? "デスクトップ版 Conductor のリモートアクセス状態とネットワーク接続を確認してください。"
            : "";
        overlayReconnectBtn.style.display = termState.status === "connecting" ? "none" : "inline-flex";
        overlayReconnectBtn.textContent = termState.status === "reconnecting" ? "今すぐ再接続" : "再接続";
        overlayRestartBtn.style.display = termState.status === "exited" ? "inline-flex" : "none";
      }

      let showBanner = false;
      let bannerKind = "warn";
      let bText = "";
      let bAction = "再接続";
      if (termState.status === "exited") {
        showBanner = true;
        bannerKind = "warn";
        const codeText = termState.session && typeof termState.session.exitCode === "number" ? " (exit: " + termState.session.exitCode + ")" : "";
        bText = "シェルプロセスが終了しました" + codeText;
        bAction = "再起動";
      } else if (termState.status === "error" && hasOutput) {
        showBanner = true;
        bannerKind = "error";
        bText = termState.lastError || termState.statusDetail || "接続エラーが発生しました";
        bAction = "再接続";
      } else if (termState.status === "reconnecting" && hasOutput) {
        showBanner = true;
        bannerKind = "warn";
        bText = (termState.lastError ? termState.lastError + " · " : "") + "再接続中 (" + termState.retryAttempt + "/" + TERM_MAX_AUTO_RETRIES + ")";
        bAction = "今すぐ再接続";
      } else if (termState.status === "disconnected" && hasOutput) {
        showBanner = true;
        bannerKind = "warn";
        bText = termState.statusDetail || "接続が切断されました";
        bAction = "再接続";
      }
      banner.className = "term-banner " + bannerKind + (showBanner ? " open" : "");
      bannerText.textContent = bText;
      bannerBtn.textContent = bAction;

      inputEl.disabled = !isConnected;
      sendBtn.disabled = !isConnected;
      document.querySelectorAll("[data-term-ctrl]").forEach((btn) => { btn.disabled = !isConnected; });
    }

    function clearTerminalTimers() {
      if (termState.retryTimer) { clearTimeout(termState.retryTimer); termState.retryTimer = null; }
      if (termState.connectTimeoutTimer) { clearTimeout(termState.connectTimeoutTimer); termState.connectTimeoutTimer = null; }
      if (termState.pingTimer) { clearInterval(termState.pingTimer); termState.pingTimer = null; }
    }

    function disconnectMobileTerminal(resetSession) {
      clearTerminalTimers();
      const ws = termState.ws;
      termState.ws = null;
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        try { ws.close(1000, "Client disconnect"); } catch {}
      }
      if (resetSession) {
        termState.autoConnect = false;
        termState.session = null;
        termState.sessionId = null;
        termState.lastSeq = -1;
        termState.retryAttempt = 0;
        termState.rawBuffer = "";
        termState.lastError = null;
        termState.status = "disconnected";
        termState.statusDetail = "未接続";
        renderMobileTerminal();
      }
    }

    function ensureMobileTerminalConnected() {
      termState.autoConnect = true;
      renderTerminalProjects();
      if (!token) return;
      if (termState.ws && (termState.ws.readyState === WebSocket.OPEN || termState.ws.readyState === WebSocket.CONNECTING)) {
        renderMobileTerminal();
        return;
      }
      if (termState.status === "exited") {
        renderMobileTerminal();
        return;
      }
      connectMobileTerminal(false);
    }

    function reconnectMobileTerminal() {
      termState.autoConnect = true;
      termState.retryAttempt = 0;
      termState.lastError = null;
      connectMobileTerminal(false);
    }

    async function diagnoseTerminalHandshakeFailure() {
      try {
        const res = await fetch("/api/terminal/sessions", {
          headers: { Authorization: "Bearer " + token },
          credentials: "same-origin",
        });
        if (res.status === 401 || res.status === 403) {
          return { reason: "認証エラー (HTTP " + res.status + "): Bearer Token を確認してください", nonRetryable: true };
        }
        if (res.status === 404) {
          return { reason: "サーバーがターミナル機能に対応していません (HTTP 404)。デスクトップ版 Conductor を更新してください。", nonRetryable: true };
        }
        if (res.status === 426) {
          return { reason: "WebSocket アップグレードが拒否されました (HTTP 426)。プロキシ設定を確認してください。", nonRetryable: true };
        }
        if (!res.ok) {
          return { reason: "ターミナルサーバーエラー (HTTP " + res.status + ")", nonRetryable: false };
        }
        return { reason: "WebSocket 接続が確立できませんでした（プロキシまたはネットワークにより WS が遮断された可能性があります）", nonRetryable: false };
      } catch {
        return { reason: "サーバーに到達できません。ネットワーク接続と Conductor の起動状態を確認してください。", nonRetryable: false };
      }
    }

    function scheduleTerminalRetry(reason, nonRetryable) {
      if (!termState.autoConnect) return;
      if (nonRetryable || termState.retryAttempt >= TERM_MAX_AUTO_RETRIES) {
        termState.status = "error";
        termState.lastError = reason;
        termState.statusDetail = reason;
        renderMobileTerminal();
        return;
      }
      termState.retryAttempt += 1;
      const delayMs = Math.min(8000, 1000 * Math.pow(2, termState.retryAttempt - 1));
      termState.status = "reconnecting";
      termState.lastError = reason;
      termState.statusDetail = reason + "（" + Math.round(delayMs / 1000) + "秒後に再接続）";
      renderMobileTerminal();
      termState.retryTimer = setTimeout(() => {
        termState.retryTimer = null;
        if (termState.autoConnect) {
          connectMobileTerminal(true);
        }
      }, delayMs);
    }

    function connectMobileTerminal(isRetry) {
      disconnectMobileTerminal(false);
      if (!token) {
        termState.status = "error";
        termState.lastError = "Bearer Token が設定されていません";
        termState.statusDetail = termState.lastError;
        renderMobileTerminal();
        return;
      }

      const dims = measureTerminalDimensions();
      termState.cols = dims.cols;
      termState.rows = dims.rows;
      termState.openedInAttempt = false;
      termState.readyInAttempt = false;
      termState.status = isRetry || termState.sessionId ? "reconnecting" : "connecting";
      termState.statusDetail = isRetry ? "再接続中..." : "シェルに接続中...";
      renderMobileTerminal();

      let ws;
      try {
        ws = new WebSocket(buildMobileTerminalWsUrl());
      } catch (err) {
        scheduleTerminalRetry("WebSocket URL が不正です: " + (err && err.message ? err.message : String(err)), true);
        return;
      }
      termState.ws = ws;

      termState.connectTimeoutTimer = setTimeout(() => {
        if (termState.ws !== ws || termState.readyInAttempt) return;
        const msg = termState.openedInAttempt
          ? "ターミナルセッションの起動がタイムアウトしました（10秒）"
          : "WebSocket 接続がタイムアウトしました（10秒）";
        disconnectMobileTerminal(false);
        scheduleTerminalRetry(msg, false);
      }, TERM_CONNECT_TIMEOUT_MS);

      ws.onopen = () => {
        if (termState.ws !== ws) return;
        termState.openedInAttempt = true;
        termState.lastPongAt = Date.now();
        termState.pingTimer = setInterval(() => {
          if (termState.ws !== ws || ws.readyState !== WebSocket.OPEN) return;
          if (Date.now() - termState.lastPongAt > TERM_PING_INTERVAL_MS * 2.5) {
            disconnectMobileTerminal(false);
            scheduleTerminalRetry("サーバーからの応答が途絶えました（ハートビートタイムアウト）", false);
            return;
          }
          try { ws.send(JSON.stringify({ type: "ping", ts: Date.now() })); } catch {}
        }, TERM_PING_INTERVAL_MS);
      };

      ws.onmessage = (ev) => {
        if (termState.ws !== ws) return;
        termState.lastPongAt = Date.now();
        let msg;
        try {
          msg = JSON.parse(String(ev.data || ""));
        } catch {
          return;
        }
        if (msg.type === "pong") return;
        if (msg.type === "ready" && msg.session) {
          if (termState.connectTimeoutTimer) {
            clearTimeout(termState.connectTimeoutTimer);
            termState.connectTimeoutTimer = null;
          }
          termState.readyInAttempt = true;
          termState.retryAttempt = 0;
          termState.session = msg.session;
          termState.sessionId = msg.session.id || termState.sessionId;
          if (typeof msg.seq === "number") termState.lastSeq = msg.seq;
          if (msg.replayMode === "full" || msg.recreated) {
            termState.rawBuffer = msg.replay || "";
          } else if (msg.replay) {
            termState.rawBuffer += msg.replay;
          }
          if (termState.rawBuffer.length > 160000) {
            termState.rawBuffer = termState.rawBuffer.slice(-160000);
          }
          termState.lastError = null;
          termState.status = msg.session.status === "exited" ? "exited" : "connected";
          termState.statusDetail = msg.session.status === "exited" ? "プロセス終了" : ((msg.session.shellName || "shell") + " 接続中");
          const freshDims = measureTerminalDimensions();
          if (freshDims.cols !== msg.session.cols || freshDims.rows !== msg.session.rows) {
            termState.cols = freshDims.cols;
            termState.rows = freshDims.rows;
            try { ws.send(JSON.stringify({ type: "resize", cols: freshDims.cols, rows: freshDims.rows })); } catch {}
          }
          renderMobileTerminal();
          return;
        }
        if (msg.type === "output") {
          if (typeof msg.seq === "number" && msg.seq > termState.lastSeq) {
            termState.lastSeq = msg.seq;
          }
          if (msg.data) {
            termState.rawBuffer += msg.data;
            if (termState.rawBuffer.length > 160000) {
              termState.rawBuffer = termState.rawBuffer.slice(-160000);
            }
          }
          renderMobileTerminal();
          return;
        }
        if (msg.type === "exit") {
          termState.status = "exited";
          termState.statusDetail = "プロセス終了";
          if (termState.session) {
            termState.session = Object.assign({}, termState.session, {
              status: "exited",
              exitCode: typeof msg.exitCode === "number" ? msg.exitCode : null,
            });
          }
          renderMobileTerminal();
          return;
        }
        if (msg.type === "error") {
          const errText = msg.message || "ターミナルエラーが発生しました";
          termState.lastError = errText;
          if (!termState.readyInAttempt || msg.fatal) {
            clearTerminalTimers();
            termState.status = "error";
            termState.statusDetail = errText;
            renderMobileTerminal();
          } else {
            showToast("ターミナル: " + errText);
            renderMobileTerminal();
          }
        }
      };

      ws.onerror = () => {
        // Detailed error handling is performed in onclose
      };

      ws.onclose = async (ev) => {
        if (termState.ws !== ws) return;
        termState.ws = null;
        clearTerminalTimers();
        if (ev.code === 4001) {
          scheduleTerminalRetry("認証トークンが更新されました。再ログインしてください。", true);
          return;
        }
        if (ev.code === 1000) {
          if (termState.status !== "exited") {
            termState.status = "disconnected";
            termState.statusDetail = ev.reason || "接続を終了しました";
            renderMobileTerminal();
          }
          return;
        }
        if (!termState.openedInAttempt) {
          const diag = await diagnoseTerminalHandshakeFailure();
          scheduleTerminalRetry(diag.reason, diag.nonRetryable);
          return;
        }
        const closeReason = ev.reason || ("WebSocket 接続が切断されました (code " + ev.code + ")");
        scheduleTerminalRetry(closeReason, false);
      };
    }

    function sendTerminalWsMessage(payload) {
      if (!termState.ws || termState.ws.readyState !== WebSocket.OPEN) return false;
      try {
        termState.ws.send(JSON.stringify(payload));
        return true;
      } catch {
        return false;
      }
    }

    function submitMobileTerminalCommand() {
      const input = document.getElementById("termCommandInput");
      if (!input) return;
      const cmd = input.value;
      termState.autoFollow = true;
      if (sendTerminalWsMessage({ type: "input", data: cmd + "\\r" })) {
        input.value = "";
      } else {
        showToast("ターミナルが未接続です。再接続します...");
        reconnectMobileTerminal();
      }
    }

    function sendTerminalControl(seq) {
      termState.autoFollow = true;
      if (!sendTerminalWsMessage({ type: "input", data: seq })) {
        reconnectMobileTerminal();
      }
    }

    function sendTerminalTab() {
      const input = document.getElementById("termCommandInput");
      const typed = input ? input.value : "";
      termState.autoFollow = true;
      if (typed) {
        if (sendTerminalWsMessage({ type: "input", data: typed + "\\t" })) {
          input.value = "";
        }
      } else {
        sendTerminalWsMessage({ type: "input", data: "\\t" });
      }
    }

    function insertTerminalText(ch) {
      const input = document.getElementById("termCommandInput");
      if (!input) return;
      input.value += ch;
      input.focus();
    }

    function clearMobileTerminal() {
      termState.rawBuffer = "";
      termState.autoFollow = true;
      renderMobileTerminal();
    }

    function restartMobileTerminal() {
      termState.rawBuffer = "";
      termState.lastSeq = -1;
      termState.lastError = null;
      termState.autoFollow = true;
      termState.sessionId = null;
      if (termState.ws && termState.ws.readyState === WebSocket.OPEN) {
        termState.status = "connecting";
        termState.statusDetail = "シェルを再起動中...";
        renderMobileTerminal();
        const dims = measureTerminalDimensions();
        if (!sendTerminalWsMessage({ type: "restart", projectPath: termState.selectedProjectPath || "", cols: dims.cols, rows: dims.rows })) {
          reconnectMobileTerminal();
        }
      } else {
        reconnectMobileTerminal();
      }
    }

    function onTerminalProjectChange(nextPath) {
      termState.selectedProjectPath = nextPath || "";
      restartMobileTerminal();
    }

    function onTerminalStatusClick() {
      if (termState.status !== "connected" && termState.status !== "connecting") {
        reconnectMobileTerminal();
      }
    }

    function onTerminalBannerAction() {
      if (termState.status === "exited") restartMobileTerminal();
      else reconnectMobileTerminal();
    }

    function jumpTerminalToBottom() {
      const outEl = document.getElementById("termOutput");
      termState.autoFollow = true;
      if (outEl) outEl.scrollTop = outEl.scrollHeight;
      const btn = document.getElementById("termJumpBottomBtn");
      if (btn) btn.classList.remove("visible");
    }

    (function initMobileTerminalListeners() {
      const outEl = document.getElementById("termOutput");
      if (outEl) {
        outEl.addEventListener("scroll", () => {
          const atBottom = outEl.scrollHeight - outEl.scrollTop - outEl.clientHeight < 28;
          termState.autoFollow = atBottom;
          const btn = document.getElementById("termJumpBottomBtn");
          if (btn) btn.classList.toggle("visible", !atBottom && termState.rawBuffer.length > 0);
        });
      }
      window.addEventListener("resize", () => {
        if (currentTab !== "terminal" || termState.status !== "connected") return;
        const dims = measureTerminalDimensions();
        if (dims.cols !== termState.cols || dims.rows !== termState.rows) {
          termState.cols = dims.cols;
          termState.rows = dims.rows;
          sendTerminalWsMessage({ type: "resize", cols: dims.cols, rows: dims.rows });
        }
      });
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && currentTab === "terminal" && termState.autoConnect) {
          if (!termState.ws || termState.ws.readyState !== WebSocket.OPEN) {
            reconnectMobileTerminal();
          }
        }
      });
    })();

    // Auto-extract token from URL query/hash if present
    (function boot() {
      const params = new URLSearchParams(location.search);
      const urlToken = params.get("token");
      if (urlToken) {
        token = urlToken;
        localStorage.setItem(TOKEN_KEY, token);
        history.replaceState({}, "", "/");
      }
      if (token) {
        document.getElementById("tokenInput").value = token;
        connectWithToken();
      }
    })();
  </script>
</body>
</html>`;
}
