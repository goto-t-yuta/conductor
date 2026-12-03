import http from "node:http";
import https from "node:https";
import net from "node:net";
import type { Duplex } from "node:stream";
import tls from "node:tls";
import { promisify } from "node:util";
import zlib from "node:zlib";

const gunzipAsync = promisify(zlib.gunzip);
const inflateAsync = promisify(zlib.inflate);
const brotliDecompressAsync = promisify(zlib.brotliDecompress);

export const PROXY_ROUTE_PREFIX = "/proxy";
export const PROXY_AUTH_COOKIE_NAME = "conductor_proxy_auth";
export const PROXY_TARGET_COOKIE_NAME = "conductor_proxy_target";
export const MEDIA_COOKIE_NAME = "conductor_remote_media";

const INTERNAL_COOKIE_NAMES: ReadonlySet<string> = new Set([
  PROXY_AUTH_COOKIE_NAME,
  PROXY_TARGET_COOKIE_NAME,
  MEDIA_COOKIE_NAME,
]);

const HOP_BY_HOP_HEADERS: ReadonlySet<string> = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

export const MAX_REWRITABLE_HTML_BYTES = 8 * 1024 * 1024; // 8 MiB (above this, streams unmodified pass-through)
const MAX_DECOMPRESSED_HTML_BYTES = MAX_REWRITABLE_HTML_BYTES * 2; // 16 MiB cap against decompression bombs
const UPSTREAM_CONNECT_TIMEOUT_MS = 10_000;
const UPSTREAM_REQUEST_TIMEOUT_MS = 60_000;

export type ProxyScheme = "http" | "https";

export interface LoopbackProxyTarget {
  scheme: ProxyScheme;
  host: string;
  port: number;
  /** Upstream path + query string starting with "/" */
  upstreamPath: string;
  /** Canonical proxy prefix, e.g. "/proxy/http/127.0.0.1/8789" */
  proxyPrefix: string;
  /** Canonical upstream origin, e.g. "http://127.0.0.1:8789" */
  upstreamOrigin: string;
}

export type ParseProxyTargetResult =
  | { ok: true; target: LoopbackProxyTarget }
  | { ok: false; status: number; error: string };

/**
 * Strictly checks whether a hostname refers to the local machine's loopback interface.
 * Rejects 0.0.0.0, LAN/Tailscale IPs, public IPs, external domains, and link-local/metadata IPs.
 */
export function isStrictLoopbackHost(rawHost: string): boolean {
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed) return false;
  // Reject whitespace, credentials, path separators, or control characters
  if (/[\s@/\\?#]/.test(trimmed)) return false;

  const unbracketed =
    trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  if (!unbracketed) return false;

  // Reject trailing dots on non-localhost or weird inputs; allow "localhost" or "localhost."
  const normalizedName = unbracketed.replace(/\.+$/, "");
  if (normalizedName === "localhost") return true;
  if (unbracketed === "::1" || unbracketed === "0:0:0:0:0:0:0:1") return true;

  // IPv4 loopback 127.0.0.0/8 (strict dotted decimal, no octal/hex/leading-zero ambiguity)
  const parts = unbracketed.split(".");
  if (parts.length === 4) {
    const nums: number[] = [];
    for (const part of parts) {
      if (!/^(0|[1-9]\d{0,2})$/.test(part)) return false;
      const num = Number(part);
      if (num < 0 || num > 255) return false;
      nums.push(num);
    }
    return nums[0] === 127;
  }

  return false;
}

export function normalizeLoopbackHost(rawHost: string): string | null {
  if (!isStrictLoopbackHost(rawHost)) return null;
  const trimmed = rawHost.trim().toLowerCase();
  const unbracketed =
    trimmed.startsWith("[") && trimmed.endsWith("]") ? trimmed.slice(1, -1) : trimmed;
  if (unbracketed === "::1" || unbracketed === "0:0:0:0:0:0:0:1") {
    return "::1";
  }
  const normalizedName = unbracketed.replace(/\.+$/, "");
  if (normalizedName === "localhost") {
    return "localhost";
  }
  return unbracketed;
}

export function formatHostForAuthority(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

export function buildLocalProxyPrefix(scheme: ProxyScheme, host: string, port: number): string {
  const normalizedHost = normalizeLoopbackHost(host);
  if (!normalizedHost) {
    throw new Error(`Non-loopback host is not allowed: ${host}`);
  }
  return `${PROXY_ROUTE_PREFIX}/${scheme}/${normalizedHost}/${port}`;
}

/**
 * Converts a Mac loopback URL (e.g. "http://127.0.0.1:8789/dashboard?a=1#x")
 * into a Conductor proxy path (e.g. "/proxy/http/127.0.0.1/8789/dashboard?a=1#x").
 * Returns null for non-loopback or invalid URLs.
 */
export function buildLocalProxyPathForUrl(rawUrl: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  const schemeRaw = parsed.protocol.replace(/:$/, "").toLowerCase();
  if (schemeRaw !== "http" && schemeRaw !== "https") return null;
  const normalizedHost = normalizeLoopbackHost(parsed.hostname);
  if (!normalizedHost) return null;
  const port = parsed.port ? Number(parsed.port) : schemeRaw === "https" ? 443 : 80;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;

  const prefix = buildLocalProxyPrefix(schemeRaw, normalizedHost, port);
  const pathname = parsed.pathname && parsed.pathname.startsWith("/") ? parsed.pathname : "/";
  return `${prefix}${pathname}${parsed.search}${parsed.hash}`;
}

export function parseProxyTargetFromPath(
  pathname: string,
  search: string,
  options?: { selfPort?: number | null },
): ParseProxyTargetResult {
  if (pathname !== PROXY_ROUTE_PREFIX && !pathname.startsWith(`${PROXY_ROUTE_PREFIX}/`)) {
    return { ok: false, status: 404, error: "Not a proxy path" };
  }

  const rest = pathname.slice(PROXY_ROUTE_PREFIX.length);
  // Expect /<scheme>/<host>/<port>(/<upstream-path>)?
  const match = /^\/([^/]+)\/([^/]+)\/([^/]+)(\/.*)?$/.exec(rest);
  if (!match) {
    return {
      ok: false,
      status: 400,
      error: "Invalid proxy URL format. Expected /proxy/<scheme>/<host>/<port>/<path>",
    };
  }

  const rawScheme = match[1].toLowerCase();
  let rawHost: string;
  try {
    rawHost = decodeURIComponent(match[2]);
  } catch {
    return { ok: false, status: 400, error: "Invalid proxy host encoding" };
  }
  const rawPort = match[3];
  const rawUpstreamPath = match[4] && match[4].length > 0 ? match[4] : "/";

  if (rawScheme !== "http" && rawScheme !== "https") {
    return { ok: false, status: 400, error: "Only http and https schemes are supported" };
  }

  const host = normalizeLoopbackHost(rawHost);
  if (!host) {
    return {
      ok: false,
      status: 403,
      error: "Only loopback addresses (127.0.0.1, localhost, ::1) are allowed",
    };
  }

  if (!/^\d{1,5}$/.test(rawPort)) {
    return { ok: false, status: 400, error: "Invalid proxy port" };
  }
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, status: 400, error: "Proxy port out of range (1-65535)" };
  }

  if (options?.selfPort && port === options.selfPort) {
    return {
      ok: false,
      status: 403,
      error: "Proxying to Conductor's own remote server port is not allowed",
    };
  }

  const proxyPrefix = buildLocalProxyPrefix(rawScheme, host, port);
  const authority = `${formatHostForAuthority(host)}:${port}`;
  const upstreamOrigin = `${rawScheme}://${authority}`;
  const upstreamPath = `${rawUpstreamPath}${search}`;

  return {
    ok: true,
    target: {
      scheme: rawScheme,
      host,
      port,
      upstreamPath,
      proxyPrefix,
      upstreamOrigin,
    },
  };
}

export function serializeProxyTargetCookieValue(target: Pick<LoopbackProxyTarget, "scheme" | "host" | "port">): string {
  return `${target.scheme}/${target.host}/${target.port}`;
}

export function parseProxyTargetCookieValue(
  rawValue: string | null | undefined,
  pathname: string,
  search: string,
  options?: { selfPort?: number | null },
): LoopbackProxyTarget | null {
  if (!rawValue || !rawValue.trim()) return null;
  const cleanPath = pathname.startsWith("/") ? pathname : `/${pathname}`;
  const synthetic = `${PROXY_ROUTE_PREFIX}/${rawValue.trim()}${cleanPath}`;
  const parsed = parseProxyTargetFromPath(synthetic, search, options);
  return parsed.ok ? parsed.target : null;
}

export function parseCookieHeader(cookieHeader: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (typeof cookieHeader !== "string" || !cookieHeader.trim()) return map;
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = part.slice(0, eqIdx).trim();
    const value = part.slice(eqIdx + 1).trim();
    if (name) {
      map.set(name, value);
    }
  }
  return map;
}

/**
 * Strips Conductor's internal auth/routing cookies so they are never leaked to local upstream servers.
 */
export function stripConductorInternalCookies(cookieHeader: string | undefined): string | undefined {
  if (typeof cookieHeader !== "string" || !cookieHeader.trim()) return undefined;
  const kept: string[] = [];
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf("=");
    const name = eqIdx > 0 ? trimmed.slice(0, eqIdx).trim() : trimmed;
    if (INTERNAL_COOKIE_NAMES.has(name)) continue;
    kept.push(trimmed);
  }
  return kept.length > 0 ? kept.join("; ") : undefined;
}

/**
 * Extracts a loopback proxy target from a request's Referer header when the Referer
 * points to a `/proxy/<scheme>/<host>/<port>/...` URL on the same host.
 */
export function extractProxyTargetFromReferer(
  req: http.IncomingMessage,
  pathname: string,
  search: string,
  options?: { selfPort?: number | null },
): LoopbackProxyTarget | null {
  const referer = typeof req.headers.referer === "string" ? req.headers.referer.trim() : "";
  if (!referer) return null;
  let parsedRef: URL;
  try {
    parsedRef = new URL(referer);
  } catch {
    return null;
  }
  const reqHost = typeof req.headers.host === "string" ? req.headers.host.trim().toLowerCase() : "";
  if (reqHost && parsedRef.host.toLowerCase() !== reqHost) {
    return null;
  }
  if (!parsedRef.pathname.startsWith(`${PROXY_ROUTE_PREFIX}/`)) {
    return null;
  }
  const refParsed = parseProxyTargetFromPath(parsedRef.pathname, "", options);
  if (!refParsed.ok) return null;
  const cleanPath = pathname.startsWith("/") ? pathname : `/${pathname}`;
  return {
    ...refParsed.target,
    upstreamPath: `${cleanPath}${search}`,
  };
}

/**
 * Rewrites an upstream HTTP Location redirect header so relative, root-relative,
 * and loopback absolute redirects stay routed through Conductor's proxy.
 */
export function rewriteProxyRedirectLocation(
  rawLocation: string,
  target: LoopbackProxyTarget,
  options?: { selfPort?: number | null },
): string {
  const trimmed = rawLocation.trim();
  if (!trimmed) return rawLocation;

  // Already routed through /proxy/
  if (trimmed.startsWith(`${PROXY_ROUTE_PREFIX}/`)) {
    return trimmed;
  }

  // Root-relative redirect (e.g. "/login?next=/") — avoid protocol-relative "//..."
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    return `${target.proxyPrefix}${trimmed}`;
  }

  // Absolute HTTP(S) redirect to a loopback server
  if (/^https?:\/\//i.test(trimmed)) {
    const proxied = buildLocalProxyPathForUrl(trimmed);
    if (proxied) {
      // Do not rewrite redirects pointing to Conductor's own port into a proxy loop
      const check = parseProxyTargetFromPath(proxied.split("?")[0].split("#")[0], "", options);
      if (check.ok) {
        return proxied;
      }
    }
    return trimmed;
  }

  // Relative path (e.g. "dashboard" or "../login") resolves naturally under current /proxy/... path
  return trimmed;
}

/**
 * Sanitizes upstream Set-Cookie headers so cookies work on Conductor's host over HTTP/Tailscale.
 */
export function rewriteUpstreamSetCookies(
  rawSetCookie: string | string[] | undefined,
  isClientHttps: boolean,
): string[] {
  if (!rawSetCookie) return [];
  const list = Array.isArray(rawSetCookie) ? rawSetCookie : [rawSetCookie];
  return list
    .filter((item) => typeof item === "string" && item.trim().length > 0)
    .map((cookie) => {
      const segments = cookie.split(";").map((s) => s.trim()).filter(Boolean);
      if (segments.length === 0) return "";
      const [nameVal, ...attrs] = segments;
      const filteredAttrs: string[] = [];
      for (const attr of attrs) {
        const lower = attr.toLowerCase();
        if (lower.startsWith("domain=")) {
          // Strip upstream Domain (e.g., localhost / 127.0.0.1) so cookie scopes to proxy host
          continue;
        }
        if (!isClientHttps && lower === "secure") {
          continue;
        }
        filteredAttrs.push(attr);
      }
      return [nameVal, ...filteredAttrs].join("; ");
    })
    .filter(Boolean);
}

/**
 * Builds the small inline script injected at the start of proxied HTML documents
 * so client-side fetch / XHR / EventSource / WebSocket calls using root-relative paths
 * or explicit loopback URLs transparently route through Conductor's authenticated proxy.
 */
export function buildProxyClientShimScript(target: LoopbackProxyTarget): string {
  const prefixJson = JSON.stringify(target.proxyPrefix);
  const portJson = JSON.stringify(String(target.port));
  const schemeJson = JSON.stringify(target.scheme);
  return (
    `<script data-conductor-proxy-shim="1">(function(){` +
    `if(window.__conductorProxyShim)return;window.__conductorProxyShim=true;` +
    `var P=${prefixJson},PORT=${portJson},SCH=${schemeJson};` +
    `function isLoop(h){if(!h)return false;h=String(h).toLowerCase().replace(/^\\[|\\]$/g,"").replace(/\\.+$/,"");` +
    `return h==="localhost"||h==="::1"||h==="127.0.0.1"||/^127\\.\\d+\\.\\d+\\.\\d+$/.test(h);}` +
    `function rw(raw,isWs){` +
    `if(raw==null)return raw;` +
    `var s=typeof raw==="string"?raw:(raw&&typeof raw.href==="string"?raw.href:String(raw));` +
    `if(!s)return s;` +
    `if(s.indexOf(P+"/")===0||s===P||s.indexOf("/proxy/")===0)return s;` +
    `if(s[0]==="/"&&s[1]!=="/"){return P+s;}` +
    `try{` +
    `var base=isWs?(location.protocol==="https:"?"wss:":"ws:")+"//"+location.host+location.pathname:location.href;` +
    `var u=new URL(s,base);` +
    `var pr=u.protocol.toLowerCase();` +
    `var isHttp=pr==="http:"||pr==="https:";` +
    `var isWsProto=pr==="ws:"||pr==="wss:";` +
    `if(!isHttp&&!isWsProto)return s;` +
    `if(u.host===location.host){` +
    `if(u.pathname.indexOf("/proxy/")===0)return s;` +
    `if(isWsProto||isWs){return (location.protocol==="https:"?"wss:":"ws:")+"//"+location.host+P+u.pathname+u.search+u.hash;}` +
    `return location.origin+P+u.pathname+u.search+u.hash;` +
    `}` +
    `if(isLoop(u.hostname)){` +
    `var upSch=(pr==="https:"||pr==="wss:")?"https":"http";` +
    `var upPort=u.port||(upSch==="https"?"443":"80");` +
    `var hostSeg=u.hostname.replace(/^\\[|\\]$/g,"");` +
    `var upPrefix="/proxy/"+upSch+"/"+hostSeg+"/"+upPort;` +
    `if(isWsProto||isWs){return (location.protocol==="https:"?"wss:":"ws:")+"//"+location.host+upPrefix+u.pathname+u.search+u.hash;}` +
    `return location.origin+upPrefix+u.pathname+u.search+u.hash;` +
    `}` +
    `}catch(e){}` +
    `return s;}` +
    `if(typeof window.fetch==="function"){` +
    `var _f=window.fetch.bind(window);` +
    `window.fetch=function(input,init){` +
    `try{` +
    `if(typeof input==="string"||input instanceof URL){return _f(rw(input,false),init);}` +
    `if(input&&typeof Request!=="undefined"&&input instanceof Request){` +
    `var nu=rw(input.url,false);` +
    `if(nu!==input.url){return _f(new Request(nu,input),init);}` +
    `}` +
    `}catch(e){}` +
    `return _f(input,init);};}` +
    `if(typeof XMLHttpRequest!=="undefined"){` +
    `var _o=XMLHttpRequest.prototype.open;` +
    `XMLHttpRequest.prototype.open=function(m,u){` +
    `var args=Array.prototype.slice.call(arguments);` +
    `if(args.length>=2&&args[1]!=null){args[1]=rw(args[1],false);}` +
    `return _o.apply(this,args);};}` +
    `if(typeof window.EventSource==="function"){` +
    `var _ES=window.EventSource;` +
    `window.EventSource=function(u,cfg){return cfg!==undefined?new _ES(rw(u,false),cfg):new _ES(rw(u,false));};` +
    `window.EventSource.prototype=_ES.prototype;}` +
    `if(typeof window.WebSocket==="function"){` +
    `var _WS=window.WebSocket;` +
    `window.WebSocket=function(u,p){var nu=rw(u,true);return p!==undefined?new _WS(nu,p):new _WS(nu);};` +
    `window.WebSocket.prototype=_WS.prototype;` +
    `window.WebSocket.CONNECTING=_WS.CONNECTING;window.WebSocket.OPEN=_WS.OPEN;` +
    `window.WebSocket.CLOSING=_WS.CLOSING;window.WebSocket.CLOSED=_WS.CLOSED;}` +
    `void PORT;void SCH;` +
    `})();</script>`
  );
}

/**
 * Rewrites root-relative and loopback HTML attributes and injects the client proxy shim.
 */
export function rewriteProxiedHtml(
  html: string,
  target: LoopbackProxyTarget,
  options?: { selfPort?: number | null },
): string {
  const rewriteAttrValue = (raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed) return raw;
    if (trimmed.startsWith(`${PROXY_ROUTE_PREFIX}/`)) return raw;
    if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
      return `${target.proxyPrefix}${trimmed}`;
    }
    if (/^https?:\/\//i.test(trimmed)) {
      const proxied = buildLocalProxyPathForUrl(trimmed);
      if (proxied) {
        const check = parseProxyTargetFromPath(proxied.split("?")[0].split("#")[0], "", options);
        if (check.ok) return proxied;
      }
    }
    return raw;
  };

  // Rewrite href, src, action, poster attributes with single or double quotes
  let rewritten = html.replace(
    /(\b(?:href|src|action|poster)\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi,
    (full, prefix: string, dbl?: string, sgl?: string) => {
      if (dbl !== undefined) {
        const next = rewriteAttrValue(dbl);
        return next === dbl ? full : `${prefix}"${next}"`;
      }
      if (sgl !== undefined) {
        const next = rewriteAttrValue(sgl);
        return next === sgl ? full : `${prefix}'${next}'`;
      }
      return full;
    },
  );

  // Inject client-side proxy shim right after <head ...> if present, otherwise after <!doctype>/<html> or at start
  const shim = buildProxyClientShimScript(target);
  if (/<head(?:\s[^>]*)?>/i.test(rewritten)) {
    rewritten = rewritten.replace(/<head(?:\s[^>]*)?>/i, (m) => `${m}${shim}`);
  } else if (/<html(?:\s[^>]*)?>/i.test(rewritten)) {
    rewritten = rewritten.replace(/<html(?:\s[^>]*)?>/i, (m) => `${m}<head>${shim}</head>`);
  } else {
    rewritten = `${shim}${rewritten}`;
  }

  return rewritten;
}

function getConnectHostCandidates(host: string): string[] {
  if (host === "localhost") {
    return ["127.0.0.1", "::1"];
  }
  return [host];
}

function buildUpstreamRequestHeaders(
  req: http.IncomingMessage,
  target: LoopbackProxyTarget,
  conductorToken: string,
): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {};
  const authority = `${formatHostForAuthority(target.host)}:${target.port}`;
  const reqHostHeader = typeof req.headers.host === "string" ? req.headers.host : "";

  for (const [rawKey, rawVal] of Object.entries(req.headers)) {
    if (rawVal === undefined) continue;
    const key = rawKey.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(key)) continue;
    if (key === "host") continue;
    if (key === "accept-encoding") {
      // Request uncompressed responses from localhost so HTML rewriting works reliably
      continue;
    }
    if (key === "cookie") {
      const cleaned = stripConductorInternalCookies(
        Array.isArray(rawVal) ? rawVal.join("; ") : rawVal,
      );
      if (cleaned) out.cookie = cleaned;
      continue;
    }
    if (key === "authorization") {
      const authVal = Array.isArray(rawVal) ? rawVal[0] : rawVal;
      const match = typeof authVal === "string" ? /^Bearer\s+(.+)$/i.exec(authVal.trim()) : null;
      if (match && match[1].trim() === conductorToken) {
        // Never leak Conductor's Bearer token to the local upstream server
        continue;
      }
      if (typeof authVal === "string") {
        out.authorization = authVal;
      }
      continue;
    }
    if (key === "origin") {
      out.origin = target.upstreamOrigin;
      continue;
    }
    if (key === "referer") {
      const refStr = Array.isArray(rawVal) ? rawVal[0] : rawVal;
      if (typeof refStr === "string") {
        try {
          const parsedRef = new URL(refStr);
          if (parsedRef.pathname.startsWith(`${target.proxyPrefix}/`)) {
            const subPath = parsedRef.pathname.slice(target.proxyPrefix.length);
            out.referer = `${target.upstreamOrigin}${subPath}${parsedRef.search}`;
          } else if (parsedRef.pathname === target.proxyPrefix) {
            out.referer = `${target.upstreamOrigin}/${parsedRef.search}`;
          } else {
            out.referer = `${target.upstreamOrigin}${parsedRef.pathname}${parsedRef.search}`;
          }
        } catch {
          // omit malformed referer
        }
      }
      continue;
    }
    out[key] = rawVal;
  }

  out.host = authority;
  out["accept-encoding"] = "identity";
  if (reqHostHeader) {
    out["x-forwarded-host"] = reqHostHeader;
  }
  out["x-forwarded-proto"] = "http";
  if (req.socket?.remoteAddress) {
    out["x-forwarded-for"] = req.socket.remoteAddress;
  }
  return out;
}

export interface ProxyHttpOptions {
  target: LoopbackProxyTarget;
  conductorToken: string;
  selfPort?: number | null;
  extraSetCookies?: string[];
}

function sendProxyErrorJson(
  res: http.ServerResponse,
  statusCode: number,
  message: string,
  extraSetCookies?: string[],
): void {
  if (res.headersSent) {
    try {
      res.destroy();
    } catch {
      // ignore
    }
    return;
  }
  const body = JSON.stringify({ ok: false, error: message });
  const headers: http.OutgoingHttpHeaders = {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body, "utf8"),
    "Cache-Control": "no-store",
  };
  if (extraSetCookies && extraSetCookies.length > 0) {
    headers["Set-Cookie"] = extraSetCookies;
  }
  res.writeHead(statusCode, headers);
  res.end(body);
}

/**
 * Proxies an authenticated HTTP request to a validated Mac loopback target.
 */
export async function proxyHttpToLoopback(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  options: ProxyHttpOptions,
): Promise<void> {
  const { target, conductorToken, selfPort, extraSetCookies = [] } = options;
  const method = (req.method ?? "GET").toUpperCase();
  const headers = buildUpstreamRequestHeaders(req, target, conductorToken);
  const candidates = getConnectHostCandidates(target.host);

  // Buffer small request bodies only when localhost has multiple address candidates (IPv4 -> IPv6 fallback)
  // and the method can have a body; for GET/HEAD/DELETE there's no body to replay.
  const canRetryOnRefused = candidates.length > 1 && (method === "GET" || method === "HEAD" || method === "OPTIONS");

  const attempt = (candidateIdx: number): Promise<void> =>
    new Promise((resolve) => {
      const connectHost = candidates[candidateIdx];
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      const requestFn = target.scheme === "https" ? https.request : http.request;
      const upstreamReq = requestFn(
        {
          hostname: connectHost,
          port: target.port,
          path: target.upstreamPath,
          method,
          headers,
          timeout: UPSTREAM_REQUEST_TIMEOUT_MS,
          ...(target.scheme === "https" ? { rejectUnauthorized: false } : {}),
        },
        (upstreamRes) => {
          const statusCode = upstreamRes.statusCode ?? 502;
          const contentType = String(upstreamRes.headers["content-type"] ?? "").toLowerCase();
          const isHtml = contentType.includes("text/html");
          const rawEncoding = String(upstreamRes.headers["content-encoding"] ?? "").toLowerCase().trim();

          const outHeaders: http.OutgoingHttpHeaders = {};
          for (const [rawKey, rawVal] of Object.entries(upstreamRes.headers)) {
            if (rawVal === undefined) continue;
            const key = rawKey.toLowerCase();
            if (HOP_BY_HOP_HEADERS.has(key)) continue;
            if (
              key === "x-frame-options" ||
              key === "content-security-policy" ||
              key === "content-security-policy-report-only"
            ) {
              continue;
            }
            if (key === "set-cookie") continue;
            if (key === "location") {
              const loc = Array.isArray(rawVal) ? rawVal[0] : rawVal;
              if (typeof loc === "string") {
                outHeaders.location = rewriteProxyRedirectLocation(loc, target, { selfPort });
              }
              continue;
            }
            outHeaders[key] = rawVal;
          }

          const upstreamCookies = rewriteUpstreamSetCookies(upstreamRes.headers["set-cookie"], false);
          const mergedCookies = [...upstreamCookies, ...extraSetCookies];
          if (mergedCookies.length > 0) {
            outHeaders["set-cookie"] = mergedCookies;
          }

          if (method === "HEAD" || !isHtml) {
            res.writeHead(statusCode, outHeaders);
            if (method === "HEAD") {
              upstreamRes.resume();
              res.end();
              done();
              return;
            }
            upstreamRes.pipe(res);
            upstreamRes.on("end", done);
            upstreamRes.on("error", () => {
              if (!res.writableEnded) {
                try {
                  res.destroy();
                } catch {
                  // ignore
                }
              }
              done();
            });
            res.on("close", () => {
              if (!upstreamRes.destroyed) {
                upstreamRes.destroy();
              }
              done();
            });
            return;
          }

          // HTML response: collect up to MAX_REWRITABLE_HTML_BYTES and rewrite paths + inject shim
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          let exceeded = false;

          upstreamRes.on("data", (chunk: Buffer) => {
            if (exceeded) {
              res.write(chunk);
              return;
            }
            totalBytes += chunk.length;
            if (totalBytes > MAX_REWRITABLE_HTML_BYTES) {
              exceeded = true;
              res.writeHead(statusCode, outHeaders);
              for (const c of chunks) res.write(c);
              chunks.length = 0;
              res.write(chunk);
              return;
            }
            chunks.push(chunk);
          });

          upstreamRes.on("end", () => {
            if (exceeded) {
              res.end();
              done();
              return;
            }
            const origBuf = Buffer.concat(chunks);
            chunks.length = 0;
            void (async () => {
              try {
                let rawBuf = origBuf;
                if (rawEncoding === "gzip" || rawEncoding === "x-gzip") {
                  rawBuf = await gunzipAsync(rawBuf, {
                    maxOutputLength: MAX_DECOMPRESSED_HTML_BYTES,
                  });
                  delete outHeaders["content-encoding"];
                } else if (rawEncoding === "deflate") {
                  rawBuf = await inflateAsync(rawBuf, {
                    maxOutputLength: MAX_DECOMPRESSED_HTML_BYTES,
                  });
                  delete outHeaders["content-encoding"];
                } else if (rawEncoding === "br") {
                  rawBuf = await brotliDecompressAsync(rawBuf, {
                    maxOutputLength: MAX_DECOMPRESSED_HTML_BYTES,
                  });
                  delete outHeaders["content-encoding"];
                }
                const html = rawBuf.toString("utf8");
                const rewritten = rewriteProxiedHtml(html, target, { selfPort });
                const outBuf = Buffer.from(rewritten, "utf8");
                delete outHeaders["transfer-encoding"];
                outHeaders["content-length"] = outBuf.length;
                if (!res.writableEnded && !res.destroyed) {
                  res.writeHead(statusCode, outHeaders);
                  res.end(outBuf);
                }
              } catch {
                // Fallback: send original payload unmodified
                if (!res.writableEnded && !res.destroyed) {
                  outHeaders["content-length"] = origBuf.length;
                  res.writeHead(statusCode, outHeaders);
                  res.end(origBuf);
                }
              } finally {
                done();
              }
            })();
          });

          upstreamRes.on("error", () => {
            sendProxyErrorJson(res, 502, `Upstream response error from ${target.upstreamOrigin}`);
            done();
          });
        },
      );

      upstreamReq.on("timeout", () => {
        upstreamReq.destroy(new Error("Upstream request timed out"));
      });

      upstreamReq.on("error", (err: NodeJS.ErrnoException) => {
        if (
          canRetryOnRefused &&
          candidateIdx + 1 < candidates.length &&
          (err.code === "ECONNREFUSED" || err.code === "EHOSTUNREACH" || err.code === "ENETUNREACH")
        ) {
          void attempt(candidateIdx + 1).then(done);
          return;
        }
        const status = err.message.includes("timed out") ? 504 : 502;
        sendProxyErrorJson(
          res,
          status,
          `Mac ローカルサーバー (${target.upstreamOrigin}) に接続できませんでした: ${err.code || err.message}`,
          extraSetCookies,
        );
        done();
      });

      res.on("close", () => {
        if (!res.writableEnded && !upstreamReq.destroyed) {
          upstreamReq.destroy();
        }
      });

      if (method === "GET" || method === "HEAD") {
        upstreamReq.end();
      } else {
        req.pipe(upstreamReq);
        req.on("error", () => {
          upstreamReq.destroy();
        });
      }
    });

  await attempt(0);
}

/**
 * Proxies an authenticated WebSocket upgrade request to a validated Mac loopback target.
 */
export function proxyWebSocketToLoopback(
  req: http.IncomingMessage,
  clientSocket: Duplex,
  head: Buffer,
  options: {
    target: LoopbackProxyTarget;
    conductorToken: string;
    onErrorWrite?: (status: number, statusText: string, message: string) => void;
    onClosed?: () => void;
  },
): () => void {
  const { target, conductorToken, onErrorWrite, onClosed } = options;
  const candidates = getConnectHostCandidates(target.host);
  const authority = `${formatHostForAuthority(target.host)}:${target.port}`;
  let activeUpstream: net.Socket | tls.TLSSocket | null = null;
  let notifiedClose = false;
  const notifyCloseOnce = () => {
    if (!notifiedClose) {
      notifiedClose = true;
      onClosed?.();
    }
  };
  const forceClose = () => {
    try {
      activeUpstream?.destroy();
    } catch {
      // ignore
    }
    try {
      clientSocket.destroy();
    } catch {
      // ignore
    }
    notifyCloseOnce();
  };

  const fail = (status: number, statusText: string, message: string) => {
    if (onErrorWrite) {
      onErrorWrite(status, statusText, message);
      notifyCloseOnce();
      return;
    }
    const body = JSON.stringify({ ok: false, error: message });
    try {
      clientSocket.end(
        `HTTP/1.1 ${status} ${statusText}\r\n` +
          `Content-Type: application/json; charset=utf-8\r\n` +
          `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n` +
          `Connection: close\r\n\r\n${body}`,
      );
    } catch {
      try {
        clientSocket.destroy();
      } catch {
        // ignore
      }
    }
    notifyCloseOnce();
  };

  const buildUpgradeRequestBuffer = (): Buffer => {
    const lines: string[] = [`GET ${target.upstreamPath} HTTP/1.1`];
    lines.push(`Host: ${authority}`);

    const skipHeaders = new Set(["host", "cookie", "authorization", "origin"]);
    for (const [rawKey, rawVal] of Object.entries(req.headers)) {
      if (rawVal === undefined) continue;
      const key = rawKey.toLowerCase();
      if (skipHeaders.has(key)) continue;
      if (Array.isArray(rawVal)) {
        for (const v of rawVal) lines.push(`${rawKey}: ${v}`);
      } else {
        lines.push(`${rawKey}: ${rawVal}`);
      }
    }

    lines.push(`Origin: ${target.upstreamOrigin}`);

    const cleanedCookie = stripConductorInternalCookies(req.headers.cookie);
    if (cleanedCookie) {
      lines.push(`Cookie: ${cleanedCookie}`);
    }

    if (typeof req.headers.authorization === "string") {
      const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization.trim());
      if (!match || match[1].trim() !== conductorToken) {
        lines.push(`Authorization: ${req.headers.authorization}`);
      }
    }

    lines.push("", "");
    return Buffer.from(lines.join("\r\n"), "utf8");
  };

  const tryConnect = (candidateIdx: number) => {
    const connectHost = candidates[candidateIdx];
    let connected = false;

    const upstreamSocket: net.Socket | tls.TLSSocket =
      target.scheme === "https"
        ? tls.connect({
            host: connectHost,
            port: target.port,
            servername: target.host === "localhost" ? "localhost" : undefined,
            rejectUnauthorized: false,
          })
        : net.connect({
            host: connectHost,
            port: target.port,
          });
    activeUpstream = upstreamSocket;

    const connectTimer = setTimeout(() => {
      if (!connected) {
        upstreamSocket.destroy(new Error("Upstream WebSocket connect timeout"));
      }
    }, UPSTREAM_CONNECT_TIMEOUT_MS);
    connectTimer.unref?.();

    const onConnected = () => {
      connected = true;
      clearTimeout(connectTimer);

      const netClient = clientSocket as Duplex & {
        setNoDelay?: (noDelay?: boolean) => void;
        setKeepAlive?: (enable?: boolean, initialDelay?: number) => void;
        setTimeout?: (timeout: number) => void;
      };
      netClient.setNoDelay?.(true);
      netClient.setKeepAlive?.(true, 20_000);
      netClient.setTimeout?.(0);
      upstreamSocket.setNoDelay(true);
      upstreamSocket.setKeepAlive(true, 20_000);
      upstreamSocket.setTimeout(0);

      upstreamSocket.write(buildUpgradeRequestBuffer());
      if (head && head.length > 0) {
        upstreamSocket.write(head);
      }

      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
    };

    upstreamSocket.once(target.scheme === "https" ? "secureConnect" : "connect", onConnected);

    upstreamSocket.on("error", (err: NodeJS.ErrnoException) => {
      clearTimeout(connectTimer);
      if (
        !connected &&
        candidateIdx + 1 < candidates.length &&
        (err.code === "ECONNREFUSED" || err.code === "EHOSTUNREACH" || err.code === "ENETUNREACH")
      ) {
        upstreamSocket.destroy();
        tryConnect(candidateIdx + 1);
        return;
      }
      if (!connected) {
        fail(502, "Bad Gateway", `Failed to connect to ${target.upstreamOrigin}: ${err.code || err.message}`);
      } else {
        try {
          clientSocket.destroy();
        } catch {
          // ignore
        }
      }
    });

    clientSocket.on("error", () => {
      clearTimeout(connectTimer);
      try {
        upstreamSocket.destroy();
      } catch {
        // ignore
      }
    });

    clientSocket.on("close", () => {
      clearTimeout(connectTimer);
      if (!upstreamSocket.destroyed) {
        upstreamSocket.destroy();
      }
      notifyCloseOnce();
    });

    upstreamSocket.on("close", () => {
      clearTimeout(connectTimer);
      if (!clientSocket.destroyed) {
        clientSocket.destroy();
      }
      notifyCloseOnce();
    });
  };

  tryConnect(0);
  return forceClose;
}
