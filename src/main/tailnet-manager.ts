/**
 * TailnetConnectionManager — manages multiple remote Conductor nodes across a Tailscale Tailnet:
 * - Persisted node registry (CRUD, URI import, Tailnet boundary enforcement, token masking)
 * - Tailnet peer discovery via `tailscale status --json`
 * - Health & auth probing (`GET /api/health` + authenticated `GET /api/snapshot`)
 * - Active target switching between `"local"` and any registered Tailnet node
 * - Real-time SSE (`GET /api/events`) synchronization with exponential backoff reconnect
 * - Authenticated action forwarding (chat, tasks, subagent inspection, remote media/files)
 */

import crypto from "node:crypto";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import zlib from "node:zlib";
import { readLocalImageFile } from "./image-viewer.js";
import { normalizeClientMessageId } from "../shared/remote-access.js";
import {
  LOCAL_TAILNET_NODE_ID,
  MAX_TAILNET_NODES,
  buildTailnetBaseUrl,
  classifyTailnetHost,
  createInitialTailnetHealth,
  isWithinTailnetBoundary,
  normalizePersistedTailnetNodes,
  parseTailnetEndpointInput,
  toTailnetNodeView,
  type TailnetConnectionState,
  type TailnetDiscoveredPeer,
  type TailnetHealthCheckResult,
  type TailnetNodeConfig,
  type TailnetNodeMutationResult,
  type TailnetNodeRuntimeHealth,
  type TailnetNodeUpsertInput,
  type TailnetStateSnapshot,
  type TailnetSwitchResult,
} from "../shared/tailnet.js";
import type {
  AgentProvider,
  AgentTask,
  AgentTaskStatus,
  AppSnapshot,
  BrowserTab,
  ChatAttachment,
  ChatMessage,
  ChatSessionSummary,
  ImageReadResult,
  LandTaskResult,
  MarkdownReadResult,
  Project,
  ProviderStatus,
  SendMessagePayload,
  SyncTaskLandStatusOptions,
  SyncTaskLandStatusResult,
  TaskStatusUpdateOptions,
  TaskStatusUpdateResult,
  TaskSubagentDetail,
  TaskWorktreeStatus,
} from "../shared/types.js";
import {
  discoverTailnetPeersFromCli,
  discoverTailnetPeersFromCliAsync,
  type DiscoveredTailnetPeerRaw,
  type TailscaleNetworkInfo,
} from "./remote-server.js";

const HEALTH_CHECK_TIMEOUT_MS = 4_000;
const API_REQUEST_TIMEOUT_MS = 15_000;
const SSE_CONNECT_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BODY_BYTES = 16 * 1024 * 1024; // 16 MiB
const RECONNECT_INITIAL_DELAY_MS = 1_500;
const RECONNECT_MAX_DELAY_MS = 15_000;
const HEALTH_CHECK_CONCURRENCY = 4;

interface HttpRawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

export interface TailnetConnectionManagerOptions {
  initialNodes?: TailnetNodeConfig[];
  localHostname?: string;
  getLocalNetworkInfo?: () => TailscaleNetworkInfo;
  discoverPeers?: () => DiscoveredTailnetPeerRaw[];
  onNodesChanged?: (nodes: TailnetNodeConfig[]) => void;
  onStateChanged?: () => void;
  healthCheckTimeoutMs?: number;
  apiTimeoutMs?: number;
  reconnectInitialDelayMs?: number;
}

function redactSecrets(message: string, tokens: readonly string[]): string {
  let result = message;
  for (const token of tokens) {
    if (token && token.length >= 6) {
      result = result.split(token).join("[REDACTED]");
    }
  }
  return result;
}

function defaultProvidersFallback(localProviders?: Record<AgentProvider, ProviderStatus>): Record<AgentProvider, ProviderStatus> {
  if (localProviders) return localProviders;
  return {
    codex: { id: "codex", label: "Codex", available: false, detail: "", models: [] },
    agy: { id: "agy", label: "AGY", available: false, detail: "", models: [] },
    claude: { id: "claude", label: "Claude", available: false, detail: "", models: [] },
  };
}

function coerceRemoteProvider(value: unknown, fallback: AgentProvider): AgentProvider {
  if (value === "codex" || value === "agy" || value === "claude") {
    return value;
  }
  return fallback;
}

function decodeResponseBody(raw: Buffer, contentEncoding: string | string[] | undefined): Buffer {
  const enc = Array.isArray(contentEncoding)
    ? contentEncoding.join(",").toLowerCase()
    : (contentEncoding ?? "").toLowerCase();
  if (enc.includes("gzip")) {
    return zlib.gunzipSync(raw);
  }
  if (enc.includes("deflate")) {
    return zlib.inflateSync(raw);
  }
  if (enc.includes("br")) {
    return zlib.brotliDecompressSync(raw);
  }
  return raw;
}

export class TailnetConnectionManager {
  private nodes: TailnetNodeConfig[] = [];
  private readonly healthById = new Map<string, TailnetNodeRuntimeHealth>();
  private discoveredPeersRaw: DiscoveredTailnetPeerRaw[] = [];
  private lastDiscoveryAt: string | null = null;

  private activeNodeId: string = LOCAL_TAILNET_NODE_ID;
  private connectionState: TailnetConnectionState = "local";
  private connectionError: string | null = null;
  private remoteSnapshotRaw: Record<string, unknown> | null = null;
  private remoteSnapshotVersion = 0;

  private connectionGeneration = 0;
  private activeSseRequest: http.ClientRequest | null = null;
  private activeSseResponse: http.IncomingMessage | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempt = 0;
  private disposed = false;
  private readonly inFlightTaskDetails = new Map<
    string,
    Promise<{
      task?: AgentTask;
      worktreeStatus: TaskWorktreeStatus | null;
      gitStatus: string | null;
    }>
  >();
  private readonly cachedTaskDetails = new Map<
    string,
    {
      expiresAt: number;
      value: {
        task?: AgentTask;
        worktreeStatus: TaskWorktreeStatus | null;
        gitStatus: string | null;
      };
    }
  >();
  private static readonly TASK_DETAIL_CACHE_TTL_MS = 1_500;

  private readonly localHostname: string;
  private readonly getLocalNetworkInfo: () => TailscaleNetworkInfo;
  private readonly hasCustomDiscoverPeers: boolean;
  private readonly discoverPeersFn: () => DiscoveredTailnetPeerRaw[];
  private readonly onNodesChanged?: (nodes: TailnetNodeConfig[]) => void;
  private readonly onStateChanged?: () => void;
  private readonly healthCheckTimeoutMs: number;
  private readonly apiTimeoutMs: number;
  private readonly reconnectInitialDelayMs: number;

  constructor(options: TailnetConnectionManagerOptions = {}) {
    this.nodes = normalizePersistedTailnetNodes(options.initialNodes ?? []);
    this.localHostname = options.localHostname?.trim() || os.hostname();
    this.getLocalNetworkInfo =
      options.getLocalNetworkInfo ??
      (() => ({ tailscaleIp: null, magicDnsName: null, lanIp: null }));
    this.hasCustomDiscoverPeers = typeof options.discoverPeers === "function";
    this.discoverPeersFn = options.discoverPeers ?? (() => discoverTailnetPeersFromCli());
    this.onNodesChanged = options.onNodesChanged;
    this.onStateChanged = options.onStateChanged;
    this.healthCheckTimeoutMs = options.healthCheckTimeoutMs ?? HEALTH_CHECK_TIMEOUT_MS;
    this.apiTimeoutMs = options.apiTimeoutMs ?? API_REQUEST_TIMEOUT_MS;
    this.reconnectInitialDelayMs = options.reconnectInitialDelayMs ?? RECONNECT_INITIAL_DELAY_MS;
  }

  public getNodes(): TailnetNodeConfig[] {
    return this.nodes.map((n) => ({ ...n }));
  }

  public setNodes(rawNodes: TailnetNodeConfig[]): void {
    const normalized = normalizePersistedTailnetNodes(rawNodes);
    this.nodes = normalized;
    const validIds = new Set(normalized.map((n) => n.id));
    for (const id of [...this.healthById.keys()]) {
      if (!validIds.has(id)) {
        this.healthById.delete(id);
      }
    }
    if (this.activeNodeId !== LOCAL_TAILNET_NODE_ID && !validIds.has(this.activeNodeId)) {
      this.teardownRemoteStream();
      this.activeNodeId = LOCAL_TAILNET_NODE_ID;
      this.connectionState = "local";
      this.connectionError = null;
      this.remoteSnapshotRaw = null;
    }
  }

  public getActiveNodeId(): string {
    return this.activeNodeId;
  }

  public isRemoteActive(): boolean {
    return this.activeNodeId !== LOCAL_TAILNET_NODE_ID;
  }

  public getActiveRemoteNode(): TailnetNodeConfig | null {
    if (this.activeNodeId === LOCAL_TAILNET_NODE_ID) return null;
    return this.nodes.find((n) => n.id === this.activeNodeId) ?? null;
  }

  private getNodeById(nodeId: string): TailnetNodeConfig | null {
    return this.nodes.find((n) => n.id === nodeId) ?? null;
  }

  private getHealthForNode(nodeId: string): TailnetNodeRuntimeHealth {
    return this.healthById.get(nodeId) ?? createInitialTailnetHealth();
  }

  private mapDiscoveredPeers(): TailnetDiscoveredPeer[] {
    return this.discoveredPeersRaw.map((peer) => {
      const matched = this.nodes.find((n) => {
        const hostLower = n.host.toLowerCase();
        if (peer.tailscaleIp && (hostLower === peer.tailscaleIp.toLowerCase() || n.tailscaleIp === peer.tailscaleIp)) {
          return true;
        }
        if (peer.dnsName && (hostLower === peer.dnsName.toLowerCase() || n.magicDnsName?.toLowerCase() === peer.dnsName.toLowerCase())) {
          return true;
        }
        return false;
      });
      return {
        ...peer,
        alreadyRegistered: Boolean(matched),
        registeredNodeId: matched?.id ?? null,
      };
    });
  }

  public getStateSnapshot(): TailnetStateSnapshot {
    const net = this.safeGetLocalNetworkInfo();
    const activeNode = this.getActiveRemoteNode();
    const isRemote = Boolean(activeNode);

    return {
      activeNodeId: activeNode ? activeNode.id : LOCAL_TAILNET_NODE_ID,
      activeNodeLabel: activeNode ? activeNode.label : this.localHostname,
      activeNodeUrl: activeNode
        ? buildTailnetBaseUrl(activeNode.scheme, activeNode.host, activeNode.port)
        : null,
      isRemote,
      connectionState: isRemote ? this.connectionState : "local",
      connectionError: isRemote ? this.connectionError : null,
      localHostname: this.localHostname,
      localTailscaleIp: net.tailscaleIp,
      localMagicDnsName: net.magicDnsName,
      nodes: this.nodes.map((n) => toTailnetNodeView(n, this.getHealthForNode(n.id))),
      discoveredPeers: this.mapDiscoveredPeers(),
      lastDiscoveryAt: this.lastDiscoveryAt,
    };
  }

  private safeGetLocalNetworkInfo(): TailscaleNetworkInfo {
    try {
      return this.getLocalNetworkInfo();
    } catch {
      return { tailscaleIp: null, magicDnsName: null, lanIp: null };
    }
  }

  private emitStateChanged(): void {
    if (!this.disposed) {
      this.onStateChanged?.();
    }
  }

  private persistAndNotify(): void {
    this.onNodesChanged?.(this.getNodes());
    this.emitStateChanged();
  }

  public upsertNode(input: TailnetNodeUpsertInput): TailnetNodeMutationResult {
    const existing = input.id ? this.getNodeById(input.id.trim()) : null;
    if (input.id && !existing) {
      return {
        ok: false,
        state: this.getStateSnapshot(),
        error: "Tailnet node not found",
      };
    }

    if (!existing && this.nodes.length >= MAX_TAILNET_NODES) {
      return {
        ok: false,
        state: this.getStateSnapshot(),
        error: `Maximum of ${MAX_TAILNET_NODES} Tailnet nodes reached`,
      };
    }

    const parsed = parseTailnetEndpointInput(input, {
      existingToken: existing?.token ?? null,
    });
    if (!parsed.ok) {
      return {
        ok: false,
        state: this.getStateSnapshot(),
        error: parsed.error,
      };
    }

    const now = new Date().toISOString();
    const { value } = parsed;
    const nodeId = existing?.id ?? `tn-${crypto.randomUUID().slice(0, 8)}`;

    const endpointChanged =
      !existing ||
      existing.host !== value.host ||
      existing.port !== value.port ||
      existing.scheme !== value.scheme ||
      existing.token !== value.token;

    const updatedNode: TailnetNodeConfig = {
      id: nodeId,
      label: value.label,
      host: value.host,
      port: value.port,
      scheme: value.scheme,
      token: value.token,
      ...(value.allowNonTailnet ? { allowNonTailnet: true } : {}),
      tailscaleIp:
        input.tailscaleIp !== undefined
          ? input.tailscaleIp
          : value.tailscaleIp ?? existing?.tailscaleIp ?? null,
      magicDnsName:
        input.magicDnsName !== undefined
          ? input.magicDnsName
          : value.magicDnsName ?? existing?.magicDnsName ?? null,
      hostname:
        input.hostname !== undefined ? input.hostname : existing?.hostname ?? null,
      os: input.os !== undefined ? input.os : existing?.os ?? null,
      addedAt: existing?.addedAt ?? now,
      updatedAt: now,
      lastConnectedAt: existing?.lastConnectedAt ?? null,
    };

    if (existing) {
      this.nodes = this.nodes.map((n) => (n.id === nodeId ? updatedNode : n));
    } else {
      this.nodes = [...this.nodes, updatedNode];
    }

    if (endpointChanged) {
      this.healthById.set(nodeId, createInitialTailnetHealth());
    }

    this.persistAndNotify();

    // If the currently active remote node's endpoint or token changed, refresh the live connection
    if (existing && this.activeNodeId === nodeId && endpointChanged) {
      void this.selectNode(nodeId);
    }

    const state = this.getStateSnapshot();
    const view = state.nodes.find((n) => n.id === nodeId);
    return {
      ok: true,
      node: view,
      state,
    };
  }

  public removeNode(nodeId: string): TailnetNodeMutationResult {
    const trimmed = nodeId.trim();
    const existing = this.getNodeById(trimmed);
    if (!existing) {
      return {
        ok: false,
        state: this.getStateSnapshot(),
        error: "Tailnet node not found",
      };
    }

    this.nodes = this.nodes.filter((n) => n.id !== trimmed);
    this.healthById.delete(trimmed);

    if (this.activeNodeId === trimmed) {
      this.teardownRemoteStream();
      this.activeNodeId = LOCAL_TAILNET_NODE_ID;
      this.connectionState = "local";
      this.connectionError = null;
      this.remoteSnapshotRaw = null;
    }

    this.persistAndNotify();
    return {
      ok: true,
      state: this.getStateSnapshot(),
    };
  }

  public discoverPeers(): TailnetStateSnapshot {
    try {
      this.discoveredPeersRaw = this.discoverPeersFn();
    } catch {
      this.discoveredPeersRaw = [];
    }
    this.lastDiscoveryAt = new Date().toISOString();
    this.emitStateChanged();
    return this.getStateSnapshot();
  }

  public async discoverPeersAsync(): Promise<TailnetStateSnapshot> {
    try {
      this.discoveredPeersRaw = this.hasCustomDiscoverPeers
        ? this.discoverPeersFn()
        : await discoverTailnetPeersFromCliAsync();
    } catch {
      this.discoveredPeersRaw = [];
    }
    this.lastDiscoveryAt = new Date().toISOString();
    this.emitStateChanged();
    return this.getStateSnapshot();
  }

  private assertNodeBoundaryAllowed(node: TailnetNodeConfig): void {
    const kind = classifyTailnetHost(node.host);
    if (!isWithinTailnetBoundary(kind) && !node.allowNonTailnet) {
      throw new Error(
        `Blocked request to non-Tailnet host "${node.host}" (explicit allowNonTailnet required)`,
      );
    }
  }

  private async requestNode(
    node: TailnetNodeConfig,
    options: {
      method: "GET" | "POST" | "DELETE";
      path: string;
      body?: unknown;
      authenticated?: boolean;
      timeoutMs?: number;
      maxResponseBytes?: number | null;
    },
  ): Promise<HttpRawResponse> {
    this.assertNodeBoundaryAllowed(node);

    const baseUrl = buildTailnetBaseUrl(node.scheme, node.host, node.port);
    const fullUrl = new URL(options.path, `${baseUrl}/`);
    const transport = fullUrl.protocol === "https:" ? https : http;
    const payloadStr = options.body !== undefined ? JSON.stringify(options.body) : null;
    const headers: Record<string, string> = {
      Accept: "application/json, */*",
      "Accept-Encoding": "gzip, deflate",
    };
    if (options.authenticated !== false && node.token) {
      headers.Authorization = `Bearer ${node.token}`;
    }
    if (payloadStr !== null) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = String(Buffer.byteLength(payloadStr, "utf8"));
    }

    const timeoutMs = options.timeoutMs ?? this.apiTimeoutMs;

    return new Promise<HttpRawResponse>((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        fn();
      };

      const req = transport.request(
        {
          protocol: fullUrl.protocol,
          hostname: fullUrl.hostname,
          port: fullUrl.port ? Number(fullUrl.port) : fullUrl.protocol === "https:" ? 443 : 80,
          path: `${fullUrl.pathname}${fullUrl.search}`,
          method: options.method,
          headers,
          timeout: timeoutMs,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          // Refuse redirects to prevent token leakage or SSRF to unintended hosts
          if (status >= 300 && status < 400) {
            res.resume();
            finish(() =>
              reject(new Error(`Unexpected HTTP redirect (${status}) from remote node`)),
            );
            return;
          }

          const maxResponseBytes =
            options.maxResponseBytes === undefined
              ? MAX_RESPONSE_BODY_BYTES
              : options.maxResponseBytes;
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          res.on("data", (chunk: Buffer | string) => {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            totalBytes += buf.length;
            if (maxResponseBytes !== null && totalBytes > maxResponseBytes) {
              req.destroy(new Error("Remote response exceeded maximum allowed size"));
              return;
            }
            chunks.push(buf);
          });
          res.on("error", (err) => {
            finish(() => reject(err));
          });
          res.on("end", () => {
            try {
              const rawBuf = Buffer.concat(chunks);
              const decoded = decodeResponseBody(rawBuf, res.headers["content-encoding"]);
              finish(() =>
                resolve({
                  status,
                  headers: res.headers,
                  body: decoded,
                }),
              );
            } catch (err) {
              finish(() => reject(err));
            }
          });
        },
      );

      req.on("timeout", () => {
        req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
      });
      req.on("error", (err) => {
        finish(() => reject(err));
      });

      if (payloadStr !== null) {
        req.write(payloadStr);
      }
      req.end();
    });
  }

  private async requestNodeJson<T = Record<string, unknown>>(
    node: TailnetNodeConfig,
    options: {
      method: "GET" | "POST" | "DELETE";
      path: string;
      body?: unknown;
      authenticated?: boolean;
      timeoutMs?: number;
      maxResponseBytes?: number | null;
    },
  ): Promise<{ status: number; data: T | null; rawText: string }> {
    const res = await this.requestNode(node, options);
    const rawText = res.body.toString("utf8");
    if (!rawText.trim()) {
      return { status: res.status, data: null, rawText };
    }
    try {
      return { status: res.status, data: JSON.parse(rawText) as T, rawText };
    } catch {
      return { status: res.status, data: null, rawText };
    }
  }

  public async checkNodeHealth(nodeId: string): Promise<TailnetHealthCheckResult> {
    const node = this.getNodeById(nodeId.trim());
    if (!node) {
      const empty = createInitialTailnetHealth();
      return {
        ok: false,
        nodeId,
        health: empty,
        state: this.getStateSnapshot(),
        error: "Tailnet node not found",
      };
    }

    const checkingHealth: TailnetNodeRuntimeHealth = {
      ...this.getHealthForNode(node.id),
      state: "checking",
      error: null,
    };
    this.healthById.set(node.id, checkingHealth);
    this.emitStateChanged();

    const startMs = Date.now();
    try {
      const healthRes = await this.requestNodeJson<{
        ok?: boolean;
        service?: string;
        version?: string;
        hostname?: string;
        tailscaleIp?: string | null;
        magicDnsName?: string | null;
        capabilities?: { terminalWs?: boolean; browserProxy?: boolean };
      }>(node, {
        method: "GET",
        path: "/api/health",
        authenticated: false,
        timeoutMs: this.healthCheckTimeoutMs,
      });

      const latencyMs = Math.max(1, Date.now() - startMs);
      const checkedAt = new Date().toISOString();

      if (healthRes.status !== 200 || !healthRes.data || healthRes.data.ok !== true) {
        const errHealth: TailnetNodeRuntimeHealth = {
          state: "offline",
          checkedAt,
          latencyMs,
          service: healthRes.data?.service ?? null,
          version: healthRes.data?.version ?? null,
          hostname: healthRes.data?.hostname ?? null,
          tailscaleIp: healthRes.data?.tailscaleIp ?? null,
          magicDnsName: healthRes.data?.magicDnsName ?? null,
          capabilities: healthRes.data?.capabilities ?? null,
          authenticated: null,
          error: `Unexpected health response (HTTP ${healthRes.status})`,
        };
        this.healthById.set(node.id, errHealth);
        this.emitStateChanged();
        return {
          ok: false,
          nodeId: node.id,
          health: errHealth,
          state: this.getStateSnapshot(),
          error: errHealth.error ?? undefined,
        };
      }

      // Enrich node metadata when discovered via health response
      let metadataChanged = false;
      const latestNode = this.getNodeById(node.id);
      if (latestNode) {
        const nextHostname =
          typeof healthRes.data.hostname === "string" && healthRes.data.hostname.trim()
            ? healthRes.data.hostname.trim()
            : latestNode.hostname ?? null;
        const nextTsIp =
          typeof healthRes.data.tailscaleIp === "string" && healthRes.data.tailscaleIp.trim()
            ? healthRes.data.tailscaleIp.trim()
            : latestNode.tailscaleIp ?? null;
        const nextMagicDns =
          typeof healthRes.data.magicDnsName === "string" && healthRes.data.magicDnsName.trim()
            ? healthRes.data.magicDnsName.trim()
            : latestNode.magicDnsName ?? null;
        if (
          nextHostname !== (latestNode.hostname ?? null) ||
          nextTsIp !== (latestNode.tailscaleIp ?? null) ||
          nextMagicDns !== (latestNode.magicDnsName ?? null)
        ) {
          this.nodes = this.nodes.map((n) =>
            n.id === latestNode.id
              ? {
                  ...n,
                  hostname: nextHostname,
                  tailscaleIp: nextTsIp,
                  magicDnsName: nextMagicDns,
                }
              : n,
          );
          metadataChanged = true;
        }
      }

      // Verify Bearer token against authenticated /api/snapshot
      let authenticated: boolean | null = null;
      let state: TailnetNodeRuntimeHealth["state"] = "online";
      let authError: string | null = null;

      try {
        const snapRes = await this.requestNodeJson(node, {
          method: "GET",
          path: "/api/snapshot",
          authenticated: true,
          timeoutMs: this.healthCheckTimeoutMs,
        });
        if (snapRes.status === 200 && snapRes.data) {
          authenticated = true;
          state = "online";
        } else if (snapRes.status === 401 || snapRes.status === 403) {
          authenticated = false;
          state = "auth_error";
          authError = `Authentication failed (HTTP ${snapRes.status})`;
        } else {
          authenticated = false;
          state = "offline";
          authError = `Snapshot check failed (HTTP ${snapRes.status})`;
        }
      } catch (err) {
        authenticated = false;
        state = "offline";
        authError = redactSecrets(
          err instanceof Error ? err.message : String(err),
          [node.token],
        );
      }

      const finalHealth: TailnetNodeRuntimeHealth = {
        state,
        checkedAt,
        latencyMs,
        service: typeof healthRes.data.service === "string" ? healthRes.data.service : null,
        version: typeof healthRes.data.version === "string" ? healthRes.data.version : null,
        hostname: typeof healthRes.data.hostname === "string" ? healthRes.data.hostname : null,
        tailscaleIp:
          typeof healthRes.data.tailscaleIp === "string" ? healthRes.data.tailscaleIp : null,
        magicDnsName:
          typeof healthRes.data.magicDnsName === "string" ? healthRes.data.magicDnsName : null,
        capabilities: healthRes.data.capabilities ?? null,
        authenticated,
        error: authError,
      };

      this.healthById.set(node.id, finalHealth);
      if (metadataChanged) {
        this.persistAndNotify();
      } else {
        this.emitStateChanged();
      }

      return {
        ok: state === "online",
        nodeId: node.id,
        health: finalHealth,
        state: this.getStateSnapshot(),
        ...(authError ? { error: authError } : {}),
      };
    } catch (err) {
      const checkedAt = new Date().toISOString();
      const errMsg = redactSecrets(
        err instanceof Error ? err.message : String(err),
        [node.token],
      );
      const offlineHealth: TailnetNodeRuntimeHealth = {
        ...this.getHealthForNode(node.id),
        state: "offline",
        checkedAt,
        latencyMs: null,
        authenticated: null,
        error: errMsg,
      };
      this.healthById.set(node.id, offlineHealth);
      this.emitStateChanged();
      return {
        ok: false,
        nodeId: node.id,
        health: offlineHealth,
        state: this.getStateSnapshot(),
        error: errMsg,
      };
    }
  }

  public async checkAllNodesHealth(): Promise<TailnetStateSnapshot> {
    const queue = this.nodes.map((n) => n.id);
    const workers: Promise<void>[] = [];
    const workerCount = Math.min(HEALTH_CHECK_CONCURRENCY, queue.length);

    for (let i = 0; i < workerCount; i += 1) {
      workers.push(
        (async () => {
          while (queue.length > 0 && !this.disposed) {
            const nextId = queue.shift();
            if (!nextId) break;
            await this.checkNodeHealth(nextId);
          }
        })(),
      );
    }

    await Promise.all(workers);
    return this.getStateSnapshot();
  }

  public async selectNode(nodeId: string): Promise<TailnetSwitchResult> {
    const targetId = nodeId.trim() || LOCAL_TAILNET_NODE_ID;
    this.connectionGeneration += 1;
    const generation = this.connectionGeneration;
    this.teardownRemoteStream();

    if (targetId === LOCAL_TAILNET_NODE_ID) {
      this.activeNodeId = LOCAL_TAILNET_NODE_ID;
      this.connectionState = "local";
      this.connectionError = null;
      this.remoteSnapshotRaw = null;
      this.reconnectAttempt = 0;
      this.emitStateChanged();
      return {
        ok: true,
        activeNodeId: LOCAL_TAILNET_NODE_ID,
        state: this.getStateSnapshot(),
      };
    }

    const node = this.getNodeById(targetId);
    if (!node) {
      return {
        ok: false,
        activeNodeId: this.activeNodeId,
        state: this.getStateSnapshot(),
        error: "Tailnet node not found",
      };
    }

    this.activeNodeId = node.id;
    this.connectionState = "connecting";
    this.connectionError = null;
    this.remoteSnapshotRaw = null;
    this.reconnectAttempt = 0;
    this.emitStateChanged();

    const startMs = Date.now();
    try {
      const snapRes = await this.requestNodeJson<Record<string, unknown>>(node, {
        method: "GET",
        path: "/api/snapshot",
        authenticated: true,
        timeoutMs: this.apiTimeoutMs,
      });

      if (this.disposed || this.connectionGeneration !== generation) {
        return {
          ok: false,
          activeNodeId: this.activeNodeId,
          state: this.getStateSnapshot(),
          error: "Connection switch superseded",
        };
      }

      if (snapRes.status === 401 || snapRes.status === 403) {
        const error = `Authentication failed (HTTP ${snapRes.status}). Check the Bearer token.`;
        this.connectionState = "auth_error";
        this.connectionError = error;
        this.healthById.set(node.id, {
          ...this.getHealthForNode(node.id),
          state: "auth_error",
          checkedAt: new Date().toISOString(),
          authenticated: false,
          error,
        });
        this.emitStateChanged();
        return {
          ok: false,
          activeNodeId: node.id,
          state: this.getStateSnapshot(),
          error,
        };
      }

      if (snapRes.status !== 200 || !snapRes.data) {
        const error = `Failed to load snapshot from remote node (HTTP ${snapRes.status})`;
        this.connectionState = "error";
        this.connectionError = error;
        this.healthById.set(node.id, {
          ...this.getHealthForNode(node.id),
          state: "offline",
          checkedAt: new Date().toISOString(),
          authenticated: false,
          error,
        });
        this.emitStateChanged();
        return {
          ok: false,
          activeNodeId: node.id,
          state: this.getStateSnapshot(),
          error,
        };
      }

      const latencyMs = Math.max(1, Date.now() - startMs);
      const now = new Date().toISOString();
      this.remoteSnapshotRaw = snapRes.data;
      this.remoteSnapshotVersion += 1;
      this.connectionState = "connected";
      this.connectionError = null;
      this.reconnectAttempt = 0;

      this.nodes = this.nodes.map((n) =>
        n.id === node.id ? { ...n, lastConnectedAt: now } : n,
      );
      this.healthById.set(node.id, {
        ...this.getHealthForNode(node.id),
        state: "online",
        checkedAt: now,
        latencyMs,
        authenticated: true,
        error: null,
      });

      this.persistAndNotify();
      this.openSseStream(node, generation);

      return {
        ok: true,
        activeNodeId: node.id,
        state: this.getStateSnapshot(),
      };
    } catch (err) {
      if (this.disposed || this.connectionGeneration !== generation) {
        return {
          ok: false,
          activeNodeId: this.activeNodeId,
          state: this.getStateSnapshot(),
          error: "Connection switch superseded",
        };
      }

      const error = redactSecrets(
        err instanceof Error ? err.message : String(err),
        [node.token],
      );
      this.connectionState = "error";
      this.connectionError = error;
      this.healthById.set(node.id, {
        ...this.getHealthForNode(node.id),
        state: "offline",
        checkedAt: new Date().toISOString(),
        latencyMs: null,
        authenticated: null,
        error,
      });
      this.emitStateChanged();
      return {
        ok: false,
        activeNodeId: node.id,
        state: this.getStateSnapshot(),
        error,
      };
    }
  }

  public async reconnectActiveNode(): Promise<TailnetSwitchResult> {
    if (this.activeNodeId === LOCAL_TAILNET_NODE_ID) {
      return {
        ok: true,
        activeNodeId: LOCAL_TAILNET_NODE_ID,
        state: this.getStateSnapshot(),
      };
    }
    return this.selectNode(this.activeNodeId);
  }

  private openSseStream(node: TailnetNodeConfig, generation: number): void {
    if (this.disposed || this.connectionGeneration !== generation) return;
    try {
      this.assertNodeBoundaryAllowed(node);
    } catch (err) {
      this.connectionState = "error";
      this.connectionError = err instanceof Error ? err.message : String(err);
      this.emitStateChanged();
      return;
    }

    const baseUrl = buildTailnetBaseUrl(node.scheme, node.host, node.port);
    const fullUrl = new URL("/api/events", `${baseUrl}/`);
    const transport = fullUrl.protocol === "https:" ? https : http;

    const req = transport.request(
      {
        protocol: fullUrl.protocol,
        hostname: fullUrl.hostname,
        port: fullUrl.port ? Number(fullUrl.port) : fullUrl.protocol === "https:" ? 443 : 80,
        path: `${fullUrl.pathname}${fullUrl.search}`,
        method: "GET",
        headers: {
          Accept: "text/event-stream",
          "Cache-Control": "no-cache",
          Authorization: `Bearer ${node.token}`,
        },
        timeout: SSE_CONNECT_TIMEOUT_MS,
      },
      (res) => {
        if (this.disposed || this.connectionGeneration !== generation) {
          res.destroy();
          return;
        }
        // Clear connect timeout once stream headers arrive
        req.setTimeout(0);
        this.activeSseResponse = res;

        const status = res.statusCode ?? 0;
        if (status === 401 || status === 403) {
          res.resume();
          this.connectionState = "auth_error";
          this.connectionError = `SSE authentication failed (HTTP ${status})`;
          this.healthById.set(node.id, {
            ...this.getHealthForNode(node.id),
            state: "auth_error",
            checkedAt: new Date().toISOString(),
            authenticated: false,
            error: this.connectionError,
          });
          this.emitStateChanged();
          return;
        }

        if (status !== 200) {
          res.resume();
          this.scheduleSseReconnect(
            node,
            generation,
            `SSE stream returned HTTP ${status}`,
          );
          return;
        }

        this.reconnectAttempt = 0;
        if (this.connectionState !== "connected") {
          this.connectionState = "connected";
          this.connectionError = null;
          this.healthById.set(node.id, {
            ...this.getHealthForNode(node.id),
            state: "online",
            checkedAt: new Date().toISOString(),
            authenticated: true,
            error: null,
          });
          this.emitStateChanged();
        }

        let buffer = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          if (this.disposed || this.connectionGeneration !== generation) return;
          buffer += chunk;
          if (buffer.length > MAX_RESPONSE_BODY_BYTES) {
            res.destroy(new Error("SSE buffer overflow"));
            return;
          }
          buffer = this.processSseBuffer(buffer, generation);
        });

        const handleClose = () => {
          if (this.disposed || this.connectionGeneration !== generation) return;
          if (this.activeSseResponse === res) {
            this.activeSseResponse = null;
          }
          this.scheduleSseReconnect(node, generation, "SSE connection closed");
        };

        res.on("end", handleClose);
        res.on("close", handleClose);
        res.on("error", (err) => {
          if (this.disposed || this.connectionGeneration !== generation) return;
          this.scheduleSseReconnect(
            node,
            generation,
            redactSecrets(err.message || String(err), [node.token]),
          );
        });
      },
    );

    this.activeSseRequest = req;

    req.on("timeout", () => {
      req.destroy(new Error("SSE connection timed out"));
    });
    req.on("error", (err) => {
      if (this.disposed || this.connectionGeneration !== generation) return;
      if (this.activeSseRequest === req) {
        this.activeSseRequest = null;
      }
      this.scheduleSseReconnect(
        node,
        generation,
        redactSecrets(err.message || String(err), [node.token]),
      );
    });
    req.end();
  }

  private processSseBuffer(buffer: string, generation: number): string {
    const normalized = buffer.replace(/\r\n/g, "\n");
    let remaining = normalized;

    while (true) {
      const sepIndex = remaining.indexOf("\n\n");
      if (sepIndex === -1) break;
      const frame = remaining.slice(0, sepIndex);
      remaining = remaining.slice(sepIndex + 2);

      if (!frame.trim()) continue;
      let eventName = "message";
      const dataLines: string[] = [];
      for (const line of frame.split("\n")) {
        if (line.startsWith(":")) continue; // heartbeat comment
        if (line.startsWith("event:")) {
          eventName = line.slice("event:".length).trim() || "message";
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice("data:".length).trimStart());
        }
      }

      if (dataLines.length === 0) continue;
      const payloadStr = dataLines.join("\n").trim();
      if (!payloadStr) continue;

      if (eventName === "snapshot" || eventName === "message") {
        try {
          const parsed = JSON.parse(payloadStr) as Record<string, unknown>;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            if (this.connectionGeneration === generation) {
              this.applyRemoteSnapshotPayload(parsed);
            }
          }
        } catch {
          // ignore malformed SSE JSON frame
        }
      }
    }

    return remaining;
  }

  private scheduleSseReconnect(
    node: TailnetNodeConfig,
    generation: number,
    reason: string,
  ): void {
    if (this.disposed || this.connectionGeneration !== generation) return;
    if (this.reconnectTimer) return;

    this.reconnectAttempt += 1;
    const delayMs = Math.min(
      RECONNECT_MAX_DELAY_MS,
      this.reconnectInitialDelayMs * Math.pow(2, Math.min(4, this.reconnectAttempt - 1)),
    );

    this.connectionState = "reconnecting";
    this.connectionError = reason;
    this.emitStateChanged();

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.disposed || this.connectionGeneration !== generation) return;
      const latestNode = this.getNodeById(node.id);
      if (!latestNode || this.activeNodeId !== node.id) return;
      this.openSseStream(latestNode, generation);
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private teardownRemoteStream(): void {
    this.cachedTaskDetails.clear();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.activeSseResponse) {
      try {
        this.activeSseResponse.destroy();
      } catch {
        // ignore
      }
      this.activeSseResponse = null;
    }
    if (this.activeSseRequest) {
      try {
        this.activeSseRequest.destroy();
      } catch {
        // ignore
      }
      this.activeSseRequest = null;
    }
  }

  private applyRemoteSnapshotPayload(raw: Record<string, unknown>): void {
    this.remoteSnapshotRaw = raw;
    this.remoteSnapshotVersion += 1;
    if (this.connectionState !== "connected") {
      this.connectionState = "connected";
      this.connectionError = null;
    }
    this.emitStateChanged();
  }

  /**
   * Produces the desktop AppSnapshot for the active target (`"local"` or the selected remote node).
   * Always attaches `tailnet` state without exposing raw tokens.
   */
  public composeSnapshot(localSnapshot: AppSnapshot): AppSnapshot {
    const tailnet = this.getStateSnapshot();
    const activeNode = this.getActiveRemoteNode();

    if (!activeNode) {
      return {
        ...localSnapshot,
        tailnet,
      };
    }

    const remote = this.remoteSnapshotRaw ?? {};
    const remoteProjects = Array.isArray(remote.projects) ? (remote.projects as Project[]) : [];
    const remoteTasks = Array.isArray(remote.tasks) ? (remote.tasks as AgentTask[]) : [];
    const remoteMessages = Array.isArray(remote.messages)
      ? (remote.messages as ChatMessage[])
      : [];
    const remoteChatSessions = Array.isArray(remote.chatSessions)
      ? (remote.chatSessions as ChatSessionSummary[])
      : [];
    const remoteBrowserTabs = Array.isArray(remote.browserTabs)
      ? (remote.browserTabs as Array<Partial<BrowserTab>>).map((tab, idx) => ({
          id: typeof tab.id === "string" ? tab.id : `remote-tab-${idx}`,
          title: typeof tab.title === "string" ? tab.title : "",
          url: typeof tab.url === "string" ? tab.url : "",
          projectId: tab.projectId ?? null,
          isLoading: Boolean(tab.isLoading),
          canGoBack: Boolean(tab.canGoBack),
          canGoForward: Boolean(tab.canGoForward),
          consoleErrorCount: typeof tab.consoleErrorCount === "number" ? tab.consoleErrorCount : 0,
          networkErrorCount: typeof tab.networkErrorCount === "number" ? tab.networkErrorCount : 0,
        }))
      : [];

    const remoteConnected =
      this.connectionState === "connected" && remote.isConnected !== false;
    const remoteConnStatusRaw =
      typeof remote.connectionStatus === "string" && remote.connectionStatus.trim()
        ? remote.connectionStatus.trim()
        : "";
    const connectionStatus =
      this.connectionState === "connected"
        ? remoteConnStatusRaw
          ? `${activeNode.label} · ${remoteConnStatusRaw}`
          : `${activeNode.label}`
        : this.connectionState === "connecting"
          ? `Connecting to ${activeNode.label}...`
          : this.connectionState === "reconnecting"
            ? `Reconnecting to ${activeNode.label}...`
            : this.connectionError || `Disconnected from ${activeNode.label}`;

    const remoteChatProvider = coerceRemoteProvider(remote.chatProvider, localSnapshot.chatProvider);
    const remoteWorkerProvider = coerceRemoteProvider(
      remote.workerProvider,
      localSnapshot.workerProvider,
    );

    const lastErrorBanner =
      this.connectionError ??
      (typeof remote.lastErrorBanner === "string" ? remote.lastErrorBanner : null);

    return {
      ...localSnapshot,
      snapshotEpoch: `remote:${activeNode.id}`,
      snapshotVersion: this.remoteSnapshotVersion,
      projects: remoteProjects,
      scanRoots: [],
      tasks: remoteTasks,
      messages: remoteMessages,
      activeChatSessionId:
        typeof remote.activeChatSessionId === "string"
          ? remote.activeChatSessionId
          : remoteChatSessions[0]?.id ?? "",
      chatSessions: remoteChatSessions,
      browserTabs: remoteBrowserTabs,
      activeBrowserTabId:
        typeof remote.activeBrowserTabId === "string" ? remote.activeBrowserTabId : null,
      isPickingElement: false,
      isConnected: remoteConnected,
      connectionStatus,
      activeResponderCount:
        typeof remote.activeResponderCount === "number" ? remote.activeResponderCount : 0,
      providers: defaultProvidersFallback(localSnapshot.providers),
      chatProvider: remoteChatProvider,
      workerProvider: remoteWorkerProvider,
      chatModel: typeof remote.chatModel === "string" ? remote.chatModel : null,
      chatEffort: typeof remote.chatEffort === "string" ? remote.chatEffort : null,
      workerModel: typeof remote.workerModel === "string" ? remote.workerModel : null,
      workerEffort: typeof remote.workerEffort === "string" ? remote.workerEffort : null,
      defaultIntegrationMode:
        remote.defaultIntegrationMode === "feature-branch" ||
        remote.defaultIntegrationMode === "per-task-pr" ||
        remote.defaultIntegrationMode === "direct"
          ? remote.defaultIntegrationMode
          : localSnapshot.defaultIntegrationMode,
      autoLandOnComplete:
        typeof remote.autoLandOnComplete === "boolean"
          ? remote.autoLandOnComplete
          : localSnapshot.autoLandOnComplete,
      lastErrorBanner,
      tailnet,
    };
  }

  private requireActiveRemoteNode(): TailnetNodeConfig {
    const node = this.getActiveRemoteNode();
    if (!node) {
      throw new Error("No remote Tailnet node is currently active");
    }
    return node;
  }

  // ---- Remote action forwarding ----

  public async sendMessage(payload: SendMessagePayload): Promise<void> {
    const node = this.requireActiveRemoteNode();
    const activeSessionId =
      typeof this.remoteSnapshotRaw?.activeChatSessionId === "string"
        ? this.remoteSnapshotRaw.activeChatSessionId
        : undefined;
    const attachments: ChatAttachment[] = (payload.attachments ?? []).map((att) => {
      if (att.kind === "image") {
        let imageDataUrl = att.imageDataUrl;
        if (!imageDataUrl && att.imagePath) {
          const loaded = readLocalImageFile(att.imagePath);
          if (loaded.ok && loaded.dataUrl) {
            imageDataUrl = loaded.dataUrl;
          }
        }
        return {
          ...att,
          // Do not forward local-machine filesystem paths to remote nodes; imageDataUrl is transferred instead
          imagePath: undefined,
          ...(imageDataUrl ? { imageDataUrl } : {}),
        };
      }
      return att;
    });

    const clientMessageId =
      normalizeClientMessageId(payload.clientMessageId) ?? crypto.randomUUID();
    const res = await this.requestNodeJson<{
      ok?: boolean;
      error?: string;
      snapshot?: Record<string, unknown>;
    }>(node, {
      method: "POST",
      path: "/api/chat/send",
      body: {
        text: payload.text,
        attachments,
        client_message_id: clientMessageId,
        ...(payload.mentions && payload.mentions.length > 0
          ? { explicitMentions: payload.mentions }
          : {}),
        ...(activeSessionId ? { chatSessionId: activeSessionId } : {}),
      },
    });

    if (res.data?.snapshot) {
      this.applyRemoteSnapshotPayload(res.data.snapshot);
    }
    if (res.status < 200 || res.status >= 300 || res.data?.ok === false) {
      const error = res.data?.error || `Remote sendMessage failed (HTTP ${res.status})`;
      this.connectionError = error;
      this.emitStateChanged();
      throw new Error(error);
    }
  }

  public async stopMessage(messageId: string): Promise<void> {
    const node = this.requireActiveRemoteNode();
    const res = await this.requestNodeJson<{
      ok?: boolean;
      snapshot?: Record<string, unknown>;
    }>(node, {
      method: "POST",
      path: "/api/chat/stop",
      body: { messageId },
    });
    if (res.data?.snapshot) {
      this.applyRemoteSnapshotPayload(res.data.snapshot);
    }
  }

  public async stopAllResponders(): Promise<void> {
    const node = this.requireActiveRemoteNode();
    const res = await this.requestNodeJson<{
      ok?: boolean;
      snapshot?: Record<string, unknown>;
    }>(node, {
      method: "POST",
      path: "/api/chat/stop",
      body: {},
    });
    if (res.data?.snapshot) {
      this.applyRemoteSnapshotPayload(res.data.snapshot);
    }
  }

  public async startFreshChat(): Promise<void> {
    const node = this.requireActiveRemoteNode();
    const res = await this.requestNodeJson<{
      ok?: boolean;
      snapshot?: Record<string, unknown>;
    }>(node, {
      method: "POST",
      path: "/api/chat/new",
      body: {},
    });
    if (res.data?.snapshot) {
      this.applyRemoteSnapshotPayload(res.data.snapshot);
    }
  }

  public async selectChatSession(sessionId: string): Promise<void> {
    const node = this.requireActiveRemoteNode();
    const res = await this.requestNodeJson<{
      ok?: boolean;
      snapshot?: Record<string, unknown>;
    }>(node, {
      method: "POST",
      path: "/api/chat/session",
      body: { sessionId },
    });
    if (res.data?.snapshot) {
      this.applyRemoteSnapshotPayload(res.data.snapshot);
    }
  }

  public async deleteChatSession(sessionId: string): Promise<void> {
    const node = this.requireActiveRemoteNode();
    const res = await this.requestNodeJson<{
      ok?: boolean;
      snapshot?: Record<string, unknown>;
    }>(node, {
      method: "POST",
      path: "/api/chat/session/delete",
      body: { sessionId },
    });
    if (res.data?.snapshot) {
      this.applyRemoteSnapshotPayload(res.data.snapshot);
    }
  }

  public async updateTaskStatus(
    taskId: string,
    status: AgentTaskStatus,
    options?: TaskStatusUpdateOptions,
  ): Promise<TaskStatusUpdateResult> {
    const node = this.requireActiveRemoteNode();
    try {
      const res = await this.requestNodeJson<{ ok?: boolean; error?: string }>(node, {
        method: "POST",
        path: `/api/tasks/${encodeURIComponent(taskId)}/status`,
        body: { status, ...(options?.force ? { force: true } : {}) },
      });
      if (res.status >= 200 && res.status < 300 && res.data?.ok !== false) {
        await this.refreshActiveRemoteSnapshotSilent();
        return { ok: true };
      }
      return {
        ok: false,
        error: res.data?.error || `Remote status update failed (HTTP ${res.status})`,
      };
    } catch (err) {
      return {
        ok: false,
        error: redactSecrets(err instanceof Error ? err.message : String(err), [node.token]),
      };
    }
  }

  public async stopTaskWorker(taskId: string): Promise<void> {
    const node = this.requireActiveRemoteNode();
    await this.requestNodeJson(node, {
      method: "POST",
      path: `/api/tasks/${encodeURIComponent(taskId)}/stop`,
      body: {},
    });
    await this.refreshActiveRemoteSnapshotSilent();
  }

  public async deleteTask(taskId: string): Promise<void> {
    const node = this.requireActiveRemoteNode();
    const res = await this.requestNodeJson<{
      ok?: boolean;
      snapshot?: Record<string, unknown>;
    }>(node, {
      method: "POST",
      path: `/api/tasks/${encodeURIComponent(taskId)}/delete`,
      body: {},
    });
    if (res.data?.snapshot) {
      this.applyRemoteSnapshotPayload(res.data.snapshot);
    } else {
      await this.refreshActiveRemoteSnapshotSilent();
    }
  }

  public async landTask(
    taskId: string,
    options?: { createPr?: boolean },
  ): Promise<LandTaskResult> {
    const node = this.requireActiveRemoteNode();
    try {
      const res = await this.requestNodeJson<LandTaskResult>(node, {
        method: "POST",
        path: `/api/tasks/${encodeURIComponent(taskId)}/land`,
        body: { createPr: Boolean(options?.createPr) },
      });
      await this.refreshActiveRemoteSnapshotSilent();
      if (res.data && typeof res.data.ok === "boolean") {
        return res.data;
      }
      return {
        ok: false,
        mode: "feature-branch",
        action: "error",
        message: `Remote land failed (HTTP ${res.status})`,
      };
    } catch (err) {
      return {
        ok: false,
        mode: "feature-branch",
        action: "error",
        message: redactSecrets(err instanceof Error ? err.message : String(err), [node.token]),
      };
    }
  }

  public async syncTaskLandStatus(
    taskId: string,
    options?: SyncTaskLandStatusOptions,
  ): Promise<SyncTaskLandStatusResult> {
    const node = this.requireActiveRemoteNode();
    try {
      const res = await this.requestNodeJson<SyncTaskLandStatusResult>(node, {
        method: "POST",
        path: `/api/tasks/${encodeURIComponent(taskId)}/sync-land`,
        body: options?.retryLandIfClean !== undefined ? { retryLandIfClean: options.retryLandIfClean } : {},
      });
      await this.refreshActiveRemoteSnapshotSilent();
      if (res.data && typeof res.data.ok === "boolean") {
        return res.data;
      }
      return {
        ok: false,
        updated: false,
        reason: "error",
        message: `Remote sync-land failed (HTTP ${res.status})`,
      };
    } catch (err) {
      return {
        ok: false,
        updated: false,
        reason: "error",
        message: redactSecrets(err instanceof Error ? err.message : String(err), [node.token]),
      };
    }
  }

  public async getTaskDetail(taskId: string): Promise<{
    task?: AgentTask;
    worktreeStatus: TaskWorktreeStatus | null;
    gitStatus: string | null;
  }> {
    const node = this.requireActiveRemoteNode();
    const cacheKey = `${node.id}::${taskId}`;
    const now = Date.now();
    const cached = this.cachedTaskDetails.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }
    const existing = this.inFlightTaskDetails.get(cacheKey);
    if (existing) {
      return existing;
    }
    const requestPromise = (async () => {
      try {
        const res = await this.requestNodeJson<{
          ok?: boolean;
          task?: AgentTask;
          worktreeStatus?: TaskWorktreeStatus | null;
          gitStatus?: string | null;
        }>(node, {
          method: "GET",
          path: `/api/tasks/${encodeURIComponent(taskId)}`,
        });
        const value = {
          task: res.data?.task,
          worktreeStatus: res.data?.worktreeStatus ?? null,
          gitStatus: typeof res.data?.gitStatus === "string" ? res.data.gitStatus : null,
        };
        this.cachedTaskDetails.set(cacheKey, {
          expiresAt: Date.now() + TailnetConnectionManager.TASK_DETAIL_CACHE_TTL_MS,
          value,
        });
        if (this.cachedTaskDetails.size > 32) {
          const oldestKey = this.cachedTaskDetails.keys().next().value;
          if (oldestKey !== undefined) {
            this.cachedTaskDetails.delete(oldestKey);
          }
        }
        return value;
      } catch {
        return { worktreeStatus: null, gitStatus: null };
      } finally {
        this.inFlightTaskDetails.delete(cacheKey);
      }
    })();
    this.inFlightTaskDetails.set(cacheKey, requestPromise);
    return requestPromise;
  }

  public async getSubagentDetail(
    taskId: string,
    subagentId: string,
  ): Promise<TaskSubagentDetail | null> {
    const node = this.requireActiveRemoteNode();
    try {
      const res = await this.requestNodeJson<{
        ok?: boolean;
        subagent?: TaskSubagentDetail;
      }>(node, {
        method: "GET",
        path: `/api/tasks/${encodeURIComponent(taskId)}/subagents/${encodeURIComponent(subagentId)}`,
      });
      return res.data?.subagent ?? null;
    } catch {
      return null;
    }
  }

  public async readRemoteMarkdownFile(
    filePathOrUrl: string,
    baseFilePath?: string,
  ): Promise<MarkdownReadResult> {
    const node = this.requireActiveRemoteNode();
    try {
      const params = new URLSearchParams({ path: filePathOrUrl });
      if (baseFilePath?.trim()) {
        params.set("base", baseFilePath.trim());
      }
      const res = await this.requestNodeJson<{
        ok?: boolean;
        filePath?: string;
        path?: string;
        fileName?: string;
        content?: string;
        sizeBytes?: number;
        mtimeMs?: number;
        error?: string;
      }>(node, {
        method: "GET",
        path: `/api/media/file?${params.toString()}`,
        maxResponseBytes: null,
      });
      if (res.status === 200 && res.data?.ok && typeof res.data.content === "string") {
        const resolvedPath = res.data.filePath || res.data.path || filePathOrUrl;
        return {
          ok: true,
          filePath: resolvedPath,
          document: {
            filePath: resolvedPath,
            fileName: res.data.fileName || resolvedPath.split(/[\\/]/).pop() || resolvedPath,
            content: res.data.content,
            mtimeMs: typeof res.data.mtimeMs === "number" ? res.data.mtimeMs : Date.now(),
            sizeBytes: res.data.sizeBytes ?? Buffer.byteLength(res.data.content, "utf8"),
          },
        };
      }
      return {
        ok: false,
        filePath: filePathOrUrl,
        error: res.data?.error || `Failed to read remote file (HTTP ${res.status})`,
      };
    } catch (err) {
      return {
        ok: false,
        filePath: filePathOrUrl,
        error: redactSecrets(err instanceof Error ? err.message : String(err), [node.token]),
      };
    }
  }

  public async readRemoteImageFile(filePathOrUrl: string): Promise<ImageReadResult> {
    const node = this.requireActiveRemoteNode();
    try {
      const res = await this.requestNode(node, {
        method: "GET",
        path: `/api/media/image?path=${encodeURIComponent(filePathOrUrl)}`,
        maxResponseBytes: null,
      });
      if (res.status === 200 && res.body.length > 0) {
        const rawCt = res.headers["content-type"];
        const mimeType = (Array.isArray(rawCt) ? rawCt[0] : rawCt || "image/png")
          .split(";")[0]!
          .trim();
        return {
          ok: true,
          filePath: filePathOrUrl,
          fileName: filePathOrUrl.split(/[\\/]/).pop() || filePathOrUrl,
          dataUrl: `data:${mimeType};base64,${res.body.toString("base64")}`,
          mimeType,
          sizeBytes: res.body.length,
        };
      }
      return {
        ok: false,
        filePath: filePathOrUrl,
        error: `Failed to read remote image (HTTP ${res.status})`,
      };
    } catch (err) {
      return {
        ok: false,
        filePath: filePathOrUrl,
        error: redactSecrets(err instanceof Error ? err.message : String(err), [node.token]),
      };
    }
  }

  private async refreshActiveRemoteSnapshotSilent(): Promise<void> {
    const node = this.getActiveRemoteNode();
    if (!node) return;
    try {
      const snapRes = await this.requestNodeJson<Record<string, unknown>>(node, {
        method: "GET",
        path: "/api/snapshot",
        authenticated: true,
        timeoutMs: this.healthCheckTimeoutMs,
      });
      if (snapRes.status === 200 && snapRes.data && this.activeNodeId === node.id) {
        this.applyRemoteSnapshotPayload(snapRes.data);
      }
    } catch {
      // SSE or subsequent action will recover
    }
  }

  public dismissConnectionError(): void {
    if (this.connectionError) {
      this.connectionError = null;
      this.emitStateChanged();
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.connectionGeneration += 1;
    this.teardownRemoteStream();
  }
}
