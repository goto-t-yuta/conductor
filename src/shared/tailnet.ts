/**
 * Shared Tailnet (Tailscale) multi-node types, endpoint parsing, host boundary classification,
 * and token masking helpers used across main process, preload, and renderer.
 */

import { parseConductorConnectUri } from "./remote-access.js";

export const LOCAL_TAILNET_NODE_ID = "local";
export const DEFAULT_TAILNET_PORT = 4789;
export const MAX_TAILNET_NODES = 64;

export type TailnetEndpointScheme = "http" | "https";

export type TailnetHostKind =
  | "tailscale-ip"
  | "tailscale-ipv6"
  | "magicdns"
  | "lan"
  | "loopback"
  | "external";

export type TailnetNodeHealthState =
  | "unknown"
  | "checking"
  | "online"
  | "auth_error"
  | "offline";

export type TailnetConnectionState =
  | "local"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "auth_error"
  | "error";

export interface TailnetNodeCapabilities {
  terminalWs?: boolean;
  browserProxy?: boolean;
}

/**
 * Persisted Tailnet remote Conductor node entry (stored in state.json with 0600 permissions).
 * Never send raw `token` to the renderer or remote snapshots; project via `toTailnetNodeView`.
 */
export interface TailnetNodeConfig {
  id: string;
  label: string;
  host: string;
  port: number;
  scheme: TailnetEndpointScheme;
  token: string;
  /** Explicit opt-in for non-Tailnet/external hosts (defaults to false to enforce Tailnet boundary). */
  allowNonTailnet?: boolean;
  tailscaleIp?: string | null;
  magicDnsName?: string | null;
  hostname?: string | null;
  os?: string | null;
  addedAt: string;
  updatedAt: string;
  lastConnectedAt?: string | null;
}

export interface TailnetNodeRuntimeHealth {
  state: TailnetNodeHealthState;
  checkedAt: string | null;
  latencyMs: number | null;
  service: string | null;
  version: string | null;
  hostname: string | null;
  tailscaleIp: string | null;
  magicDnsName: string | null;
  capabilities: TailnetNodeCapabilities | null;
  authenticated: boolean | null;
  error: string | null;
}

/**
 * Safe renderer-facing projection of a Tailnet node (never exposes raw Bearer token).
 */
export interface TailnetNodeView {
  id: string;
  label: string;
  host: string;
  port: number;
  scheme: TailnetEndpointScheme;
  baseUrl: string;
  hostKind: TailnetHostKind;
  isTailnetBoundary: boolean;
  allowNonTailnet: boolean;
  hasToken: boolean;
  tokenMasked: string;
  tailscaleIp: string | null;
  magicDnsName: string | null;
  hostname: string | null;
  os: string | null;
  addedAt: string;
  updatedAt: string;
  lastConnectedAt: string | null;
  health: TailnetNodeRuntimeHealth;
}

export interface TailnetDiscoveredPeer {
  id: string;
  hostName: string;
  dnsName: string | null;
  tailscaleIp: string | null;
  tailscaleIpv6: string | null;
  os: string | null;
  online: boolean;
  active: boolean;
  relay: string | null;
  alreadyRegistered: boolean;
  registeredNodeId: string | null;
}

export interface TailnetStateSnapshot {
  activeNodeId: string;
  activeNodeLabel: string;
  activeNodeUrl: string | null;
  isRemote: boolean;
  connectionState: TailnetConnectionState;
  connectionError: string | null;
  localHostname: string;
  localTailscaleIp: string | null;
  localMagicDnsName: string | null;
  nodes: TailnetNodeView[];
  discoveredPeers: TailnetDiscoveredPeer[];
  lastDiscoveryAt: string | null;
}

export interface TailnetNodeUpsertInput {
  id?: string;
  label?: string;
  host?: string;
  port?: number;
  scheme?: TailnetEndpointScheme;
  token?: string;
  /** Optional `conductor://connect?...`, `conductor://link?...`, or JSON payload to import. */
  connectUri?: string;
  allowNonTailnet?: boolean;
  tailscaleIp?: string | null;
  magicDnsName?: string | null;
  hostname?: string | null;
  os?: string | null;
}

export interface TailnetNodeMutationResult {
  ok: boolean;
  node?: TailnetNodeView;
  state: TailnetStateSnapshot;
  error?: string;
}

export interface TailnetHealthCheckResult {
  ok: boolean;
  nodeId: string;
  health: TailnetNodeRuntimeHealth;
  state: TailnetStateSnapshot;
  error?: string;
}

export interface TailnetSwitchResult {
  ok: boolean;
  activeNodeId: string;
  state: TailnetStateSnapshot;
  error?: string;
}

const SINGLE_LABEL_HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const VALID_HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;

function parseIpv4Octets(raw: string): [number, number, number, number] | null {
  const parts = raw.trim().split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

export function isTailscaleCgnatIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (!octets) return false;
  return octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127;
}

export function isPrivateLanIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (!octets) return false;
  if (octets[0] === 10) return true;
  if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) return true;
  if (octets[0] === 192 && octets[1] === 168) return true;
  return false;
}

export function isLoopbackIpv4(ip: string): boolean {
  const octets = parseIpv4Octets(ip);
  if (!octets) return false;
  return octets[0] === 127;
}

function stripIpv6Brackets(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function isTailscaleIpv6(raw: string): boolean {
  const stripped = stripIpv6Brackets(raw).toLowerCase();
  if (!stripped.includes(":")) return false;
  // Tailscale IPv6 ULA prefix: fd7a:115c:a1e0::/48
  return /^fd7a:115c:a1e0:/i.test(stripped);
}

function isPlausibleIpv6Literal(raw: string): boolean {
  const stripped = stripIpv6Brackets(raw);
  if (!stripped.includes(":")) return false;
  return /^[0-9a-f:.]+$/i.test(stripped);
}

/**
 * Classifies a normalized host into its network boundary kind.
 */
export function classifyTailnetHost(rawHost: string): TailnetHostKind {
  const cleaned = stripIpv6Brackets(rawHost).trim().replace(/\.+$/, "").toLowerCase();
  if (!cleaned) return "external";

  if (cleaned === "localhost" || cleaned === "::1" || isLoopbackIpv4(cleaned)) {
    return "loopback";
  }

  if (parseIpv4Octets(cleaned)) {
    if (isTailscaleCgnatIpv4(cleaned)) return "tailscale-ip";
    if (isPrivateLanIpv4(cleaned)) return "lan";
    return "external";
  }

  if (isPlausibleIpv6Literal(cleaned)) {
    if (isTailscaleIpv6(cleaned)) return "tailscale-ipv6";
    if (cleaned.startsWith("fe80:") || cleaned.startsWith("fc") || cleaned.startsWith("fd")) {
      return "lan";
    }
    return "external";
  }

  if (cleaned.endsWith(".ts.net") && cleaned.length > ".ts.net".length) {
    return "magicdns";
  }
  if (cleaned.endsWith(".local") && cleaned.length > ".local".length) {
    return "lan";
  }
  // Single-label hostnames (no dots) are used as MagicDNS short names inside a tailnet
  if (SINGLE_LABEL_HOST_RE.test(cleaned)) {
    return "magicdns";
  }

  return "external";
}

export function isWithinTailnetBoundary(kind: TailnetHostKind): boolean {
  return kind !== "external";
}

export function normalizeTailnetPort(value: unknown, fallback = DEFAULT_TAILNET_PORT): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
    return parsed;
  }
  return fallback;
}

export function normalizeTailnetScheme(
  value: unknown,
  fallback: TailnetEndpointScheme = "http",
): TailnetEndpointScheme {
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase().replace(/:$/, "");
    if (lower === "https") return "https";
    if (lower === "http") return "http";
  }
  return fallback;
}

export function normalizeTailnetHost(rawHost: string): string | null {
  const trimmed = rawHost.trim();
  if (!trimmed) return null;
  if (/[\s/\\?#@]/.test(trimmed)) return null;

  const unbracketed = stripIpv6Brackets(trimmed).replace(/\.+$/, "");
  if (!unbracketed) return null;

  if (isPlausibleIpv6Literal(unbracketed)) {
    return unbracketed.toLowerCase();
  }
  if (parseIpv4Octets(unbracketed)) {
    return unbracketed;
  }
  if (VALID_HOSTNAME_RE.test(unbracketed)) {
    return unbracketed.toLowerCase();
  }
  return null;
}

export function buildTailnetBaseUrl(
  scheme: TailnetEndpointScheme,
  host: string,
  port: number,
): string {
  const hostForUrl = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  const isDefaultPort =
    (scheme === "http" && port === 80) || (scheme === "https" && port === 443);
  return isDefaultPort
    ? `${scheme}://${hostForUrl}`
    : `${scheme}://${hostForUrl}:${port}`;
}

export function maskTailnetToken(token: string | null | undefined): string {
  const trimmed = typeof token === "string" ? token.trim() : "";
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "••••••••";
  return `${trimmed.slice(0, 4)}••••••••${trimmed.slice(-4)}`;
}

export function createInitialTailnetHealth(): TailnetNodeRuntimeHealth {
  return {
    state: "unknown",
    checkedAt: null,
    latencyMs: null,
    service: null,
    version: null,
    hostname: null,
    tailscaleIp: null,
    magicDnsName: null,
    capabilities: null,
    authenticated: null,
    error: null,
  };
}

export function toTailnetNodeView(
  node: TailnetNodeConfig,
  health?: TailnetNodeRuntimeHealth | null,
): TailnetNodeView {
  const hostKind = classifyTailnetHost(node.host);
  const resolvedHealth = health ?? createInitialTailnetHealth();
  return {
    id: node.id,
    label: node.label,
    host: node.host,
    port: node.port,
    scheme: node.scheme,
    baseUrl: buildTailnetBaseUrl(node.scheme, node.host, node.port),
    hostKind,
    isTailnetBoundary: isWithinTailnetBoundary(hostKind),
    allowNonTailnet: Boolean(node.allowNonTailnet),
    hasToken: Boolean(node.token && node.token.trim().length > 0),
    tokenMasked: maskTailnetToken(node.token),
    tailscaleIp: node.tailscaleIp ?? resolvedHealth.tailscaleIp ?? null,
    magicDnsName: node.magicDnsName ?? resolvedHealth.magicDnsName ?? null,
    hostname: node.hostname ?? resolvedHealth.hostname ?? null,
    os: node.os ?? null,
    addedAt: node.addedAt,
    updatedAt: node.updatedAt,
    lastConnectedAt: node.lastConnectedAt ?? null,
    health: resolvedHealth,
  };
}

export interface ParsedTailnetEndpoint {
  scheme: TailnetEndpointScheme;
  host: string;
  port: number;
  token: string;
  label: string;
  hostKind: TailnetHostKind;
  isTailnetBoundary: boolean;
  allowNonTailnet: boolean;
  tailscaleIp: string | null;
  magicDnsName: string | null;
}

export type ParseTailnetEndpointResult =
  | { ok: true; value: ParsedTailnetEndpoint }
  | { ok: false; error: string; code: "invalid_uri" | "invalid_scheme" | "invalid_host" | "invalid_port" | "missing_token" | "outside_tailnet" };

function parseRawHttpUrl(raw: string):
  | { ok: true; scheme: TailnetEndpointScheme; host: string; port: number }
  | { ok: false; code: "invalid_uri" | "invalid_scheme" | "invalid_host" | "invalid_port"; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return { ok: false, code: "invalid_uri", error: "Invalid endpoint URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      code: "invalid_scheme",
      error: "Only http:// and https:// endpoints are supported",
    };
  }
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      code: "invalid_uri",
      error: "Credentials must not be embedded in the endpoint URL",
    };
  }
  const scheme: TailnetEndpointScheme = parsed.protocol === "https:" ? "https" : "http";
  const host = normalizeTailnetHost(parsed.hostname);
  if (!host) {
    return { ok: false, code: "invalid_host", error: "Invalid host name or IP address" };
  }
  const defaultPort = scheme === "https" ? 443 : DEFAULT_TAILNET_PORT;
  const port = parsed.port ? Number(parsed.port) : defaultPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, code: "invalid_port", error: "Port must be an integer between 1 and 65535" };
  }
  return { ok: true, scheme, host, port };
}

/**
 * Validates and normalizes user input (either a `conductor://` URI or individual host/port/token fields)
 * while enforcing the Tailnet security boundary unless explicitly overridden.
 */
export function parseTailnetEndpointInput(
  input: TailnetNodeUpsertInput,
  options?: { existingToken?: string | null },
): ParseTailnetEndpointResult {
  let scheme: TailnetEndpointScheme = normalizeTailnetScheme(input.scheme, "http");
  let rawHost = typeof input.host === "string" ? input.host.trim() : "";
  let port: number | undefined =
    input.port !== undefined && input.port !== null && String(input.port).trim() !== ""
      ? Number(input.port)
      : undefined;
  let token = typeof input.token === "string" ? input.token.trim() : "";

  const connectUri = typeof input.connectUri === "string" ? input.connectUri.trim() : "";
  if (connectUri) {
    const parsedConnect = parseConductorConnectUri(connectUri);
    if (!parsedConnect) {
      return {
        ok: false,
        code: "invalid_uri",
        error: "Invalid conductor://connect URI or JSON pairing payload",
      };
    }
    const urlResult = parseRawHttpUrl(parsedConnect.url);
    if (!urlResult.ok) return urlResult;
    scheme = urlResult.scheme;
    rawHost = urlResult.host;
    port = urlResult.port;
    if (!token) {
      token = parsedConnect.token;
    }
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rawHost)) {
    const urlResult = parseRawHttpUrl(rawHost);
    if (!urlResult.ok) return urlResult;
    scheme = urlResult.scheme;
    rawHost = urlResult.host;
    if (port === undefined) {
      port = urlResult.port;
    }
  } else if (rawHost.includes(":") && !rawHost.startsWith("[") && rawHost.split(":").length === 2) {
    // Support convenient `host:port` entry (e.g., `100.64.0.10:4789` or `mac-studio.ts.net:4789`)
    const [h, p] = rawHost.split(":");
    if (h && /^\d+$/.test(p ?? "")) {
      rawHost = h.trim();
      if (port === undefined) {
        port = Number(p);
      }
    }
  }

  const normalizedHost = normalizeTailnetHost(rawHost);
  if (!normalizedHost) {
    return {
      ok: false,
      code: "invalid_host",
      error: "Please enter a valid MagicDNS hostname or Tailscale IP address",
    };
  }

  const resolvedPort = port !== undefined ? port : DEFAULT_TAILNET_PORT;
  if (!Number.isInteger(resolvedPort) || resolvedPort < 1 || resolvedPort > 65535) {
    return {
      ok: false,
      code: "invalid_port",
      error: "Port must be an integer between 1 and 65535",
    };
  }

  const resolvedToken = token || (options?.existingToken?.trim() ?? "");
  if (!resolvedToken) {
    return {
      ok: false,
      code: "missing_token",
      error: "Bearer token is required to authenticate with the remote Conductor node",
    };
  }

  const hostKind = classifyTailnetHost(normalizedHost);
  const withinBoundary = isWithinTailnetBoundary(hostKind);
  const allowNonTailnet = Boolean(input.allowNonTailnet);
  if (!withinBoundary && !allowNonTailnet) {
    return {
      ok: false,
      code: "outside_tailnet",
      error:
        "Host appears outside Tailscale/Tailnet (use a 100.64.0.0/10 IP, fd7a:115c:a1e0::/48 IPv6, *.ts.net MagicDNS, or explicitly allow non-Tailnet hosts)",
    };
  }

  const rawLabel = typeof input.label === "string" ? input.label.trim() : "";
  const defaultLabel = normalizedHost.endsWith(".ts.net")
    ? normalizedHost.split(".")[0] || normalizedHost
    : normalizedHost;
  const label = rawLabel || defaultLabel;

  const tailscaleIp =
    input.tailscaleIp !== undefined
      ? input.tailscaleIp
      : hostKind === "tailscale-ip"
        ? normalizedHost
        : null;
  const magicDnsName =
    input.magicDnsName !== undefined
      ? input.magicDnsName
      : hostKind === "magicdns"
        ? normalizedHost
        : null;

  return {
    ok: true,
    value: {
      scheme,
      host: normalizedHost,
      port: resolvedPort,
      token: resolvedToken,
      label,
      hostKind,
      isTailnetBoundary: withinBoundary,
      allowNonTailnet,
      tailscaleIp,
      magicDnsName,
    },
  };
}

/**
 * Sanitizes persisted Tailnet node entries loaded from state.json.
 */
export function normalizePersistedTailnetNodes(raw: unknown): TailnetNodeConfig[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: TailnetNodeConfig[] = [];
  const fallbackNow = new Date().toISOString();

  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    if (!id || id === LOCAL_TAILNET_NODE_ID || seen.has(id)) continue;

    const host = typeof rec.host === "string" ? normalizeTailnetHost(rec.host) : null;
    if (!host) continue;

    const scheme = normalizeTailnetScheme(rec.scheme, "http");
    const port = normalizeTailnetPort(rec.port, DEFAULT_TAILNET_PORT);
    const token = typeof rec.token === "string" ? rec.token.trim() : "";
    if (!token) continue;

    const rawLabel = typeof rec.label === "string" ? rec.label.trim() : "";
    const label = rawLabel || host;
    const addedAt =
      typeof rec.addedAt === "string" && rec.addedAt.trim() ? rec.addedAt.trim() : fallbackNow;
    const updatedAt =
      typeof rec.updatedAt === "string" && rec.updatedAt.trim() ? rec.updatedAt.trim() : addedAt;

    seen.add(id);
    out.push({
      id,
      label,
      host,
      port,
      scheme,
      token,
      ...(rec.allowNonTailnet === true ? { allowNonTailnet: true } : {}),
      ...(typeof rec.tailscaleIp === "string" && rec.tailscaleIp.trim()
        ? { tailscaleIp: rec.tailscaleIp.trim() }
        : {}),
      ...(typeof rec.magicDnsName === "string" && rec.magicDnsName.trim()
        ? { magicDnsName: rec.magicDnsName.trim() }
        : {}),
      ...(typeof rec.hostname === "string" && rec.hostname.trim()
        ? { hostname: rec.hostname.trim() }
        : {}),
      ...(typeof rec.os === "string" && rec.os.trim() ? { os: rec.os.trim() } : {}),
      addedAt,
      updatedAt,
      ...(typeof rec.lastConnectedAt === "string" && rec.lastConnectedAt.trim()
        ? { lastConnectedAt: rec.lastConnectedAt.trim() }
        : {}),
    });

    if (out.length >= MAX_TAILNET_NODES) break;
  }

  return out;
}
