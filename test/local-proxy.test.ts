import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildLocalProxyPathForUrl,
  isStrictLoopbackHost,
  parseProxyTargetFromPath,
  rewriteProxiedHtml,
  rewriteProxyRedirectLocation,
} from "../src/main/local-proxy.js";
import {
  RemoteBridgeServer,
  renderMobileFallbackHtml,
  type RemoteBridgeController,
} from "../src/main/remote-server.js";
import { RemoteWebSocketConnection } from "../src/main/remote-websocket.js";
import type { AppSnapshot, BrowserTab } from "../src/shared/types.js";

const activeBridgeServers: RemoteBridgeServer[] = [];
const activeHttpServers: http.Server[] = [];

afterEach(async () => {
  while (activeBridgeServers.length > 0) {
    await activeBridgeServers.pop()!.stop();
  }
  while (activeHttpServers.length > 0) {
    const srv = activeHttpServers.pop()!;
    await new Promise<void>((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(t);
        resolve();
      };
      const t = setTimeout(finish, 1_000);
      t.unref?.();
      srv.close(() => finish());
      srv.closeIdleConnections?.();
      srv.closeAllConnections?.();
    });
  }
});

function makeSnapshot(browserTabs: BrowserTab[], activeBrowserTabId: string | null): AppSnapshot {
  return {
    projects: [],
    scanRoots: [],
    tasks: [],
    messages: [],
    activeChatSessionId: "sess-1",
    chatSessions: [],
    browserTabs,
    activeBrowserTabId,
    isPickingElement: false,
    showTaskSidebar: true,
    showBrowserPane: true,
    isConnected: true,
    connectionStatus: "OK",
    activeResponderCount: 0,
    providers: {
      codex: { id: "codex", label: "Codex", available: true, detail: "ok", models: [] },
      agy: { id: "agy", label: "AGY", available: false, detail: "off", models: [] },
      claude: { id: "claude", label: "Claude", available: false, detail: "off", models: [] },
    },
    chatProvider: "codex",
    workerProvider: "codex",
    models: [],
    chatModel: null,
    chatEffort: null,
    workerModel: null,
    workerEffort: null,
    defaultIntegrationMode: "feature-branch",
    autoLandOnComplete: true,
    preferredLanguage: "ja",
    lastErrorBanner: null,
  };
}

function makeController(getSnap: () => AppSnapshot): RemoteBridgeController {
  return {
    getSnapshot: getSnap,
    sendMessage: async () => {},
    stopMessage: async () => {},
    stopAllResponders: async () => {},
    startFreshChat: async () => {},
    updateTaskStatus: () => ({ ok: true }),
    stopTaskWorker: async () => {},
    landTask: async () => ({
      ok: true,
      mode: "feature-branch",
      action: "landed",
      message: "ok",
    }),
    getTaskGitStatus: () => null,
    getTaskWorktreeStatus: () => null,
  };
}

function extractCookiesForHeader(res: Response): string {
  const rawList: string[] =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : (res.headers.get("set-cookie") ?? "").split(/,(?=\s*[A-Za-z0-9_-]+=)/);
  return rawList
    .map((entry) => entry.split(";")[0]?.trim())
    .filter((pair): pair is string => Boolean(pair && pair.includes("=")))
    .join("; ");
}

describe("local-proxy unit helpers", () => {
  it("accepts only strict loopback hosts and rejects LAN/Tailscale/public/metadata hosts", () => {
    expect(isStrictLoopbackHost("127.0.0.1")).toBe(true);
    expect(isStrictLoopbackHost("127.0.0.2")).toBe(true);
    expect(isStrictLoopbackHost("localhost")).toBe(true);
    expect(isStrictLoopbackHost("LOCALHOST.")).toBe(true);
    expect(isStrictLoopbackHost("::1")).toBe(true);
    expect(isStrictLoopbackHost("[::1]")).toBe(true);

    expect(isStrictLoopbackHost("0.0.0.0")).toBe(false);
    expect(isStrictLoopbackHost("192.168.1.1")).toBe(false);
    expect(isStrictLoopbackHost("10.0.0.1")).toBe(false);
    expect(isStrictLoopbackHost("100.64.0.1")).toBe(false);
    expect(isStrictLoopbackHost("169.254.169.254")).toBe(false);
    expect(isStrictLoopbackHost("example.com")).toBe(false);
    expect(isStrictLoopbackHost("127.0.0.1.nip.io")).toBe(false);
    expect(isStrictLoopbackHost("localhost.evil.com")).toBe(false);
    expect(isStrictLoopbackHost("127.01.0.1")).toBe(false);
    expect(isStrictLoopbackHost("::")).toBe(false);
    expect(isStrictLoopbackHost("fe80::1")).toBe(false);
    expect(isStrictLoopbackHost("")).toBe(false);
  });

  it("builds and parses proxy paths cleanly and blocks selfPort", () => {
    expect(buildLocalProxyPathForUrl("http://127.0.0.1:8789/dashboard?a=1#top")).toBe(
      "/proxy/http/127.0.0.1/8789/dashboard?a=1#top",
    );
    expect(buildLocalProxyPathForUrl("http://localhost:3000")).toBe(
      "/proxy/http/localhost/3000/",
    );
    expect(buildLocalProxyPathForUrl("http://[::1]:5173/app")).toBe(
      "/proxy/http/::1/5173/app",
    );
    expect(buildLocalProxyPathForUrl("https://example.com/foo")).toBeNull();

    const parsed = parseProxyTargetFromPath("/proxy/http/127.0.0.1/8789/api/status", "?live=1", {
      selfPort: 4789,
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.target.upstreamOrigin).toBe("http://127.0.0.1:8789");
      expect(parsed.target.upstreamPath).toBe("/api/status?live=1");
      expect(parsed.target.proxyPrefix).toBe("/proxy/http/127.0.0.1/8789");
    }

    const blockedHost = parseProxyTargetFromPath("/proxy/http/192.168.1.5/8080/", "", {
      selfPort: 4789,
    });
    expect(blockedHost.ok).toBe(false);
    if (!blockedHost.ok) {
      expect(blockedHost.status).toBe(403);
    }

    const blockedSelf = parseProxyTargetFromPath("/proxy/http/127.0.0.1/4789/api/snapshot", "", {
      selfPort: 4789,
    });
    expect(blockedSelf.ok).toBe(false);
    if (!blockedSelf.ok) {
      expect(blockedSelf.status).toBe(403);
    }
  });

  it("rewrites HTML root-relative/loopback attributes and Location redirects", () => {
    const parsed = parseProxyTargetFromPath("/proxy/http/127.0.0.1/8789/", "");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const html = [
      "<!doctype html><html><head>",
      '<link rel="stylesheet" href="/assets/app.css">',
      '<script src="/assets/app.js"></script>',
      "</head><body>",
      '<a href="/settings">Settings</a>',
      '<a href="http://127.0.0.1:8789/logs">Logs</a>',
      '<a href="https://example.com/docs">Docs</a>',
      '<img src="//cdn.example.com/logo.png">',
      "</body></html>",
    ].join("");

    const rewritten = rewriteProxiedHtml(html, parsed.target);
    expect(rewritten).toContain('data-conductor-proxy-shim="1"');
    expect(rewritten).toContain('href="/proxy/http/127.0.0.1/8789/assets/app.css"');
    expect(rewritten).toContain('src="/proxy/http/127.0.0.1/8789/assets/app.js"');
    expect(rewritten).toContain('href="/proxy/http/127.0.0.1/8789/settings"');
    expect(rewritten).toContain('href="/proxy/http/127.0.0.1/8789/logs"');
    expect(rewritten).toContain('href="https://example.com/docs"');
    expect(rewritten).toContain('src="//cdn.example.com/logo.png"');

    expect(rewriteProxyRedirectLocation("/login?next=/", parsed.target)).toBe(
      "/proxy/http/127.0.0.1/8789/login?next=/",
    );
    expect(rewriteProxyRedirectLocation("http://127.0.0.1:8789/done", parsed.target)).toBe(
      "/proxy/http/127.0.0.1/8789/done",
    );
    expect(rewriteProxyRedirectLocation("https://example.com/oauth", parsed.target)).toBe(
      "https://example.com/oauth",
    );
  });
});

describe("RemoteBridgeServer browser tab sync & authenticated loopback reverse proxy", () => {
  it("syncs Mac right-pane browserTabs via /api/snapshot, /api/browser/tabs, and SSE /api/events", async () => {
    const initialTabs: BrowserTab[] = [
      {
        id: "tab-dash",
        title: "Local Dashboard",
        url: "http://127.0.0.1:8789/",
        projectId: "proj-1",
        isLoading: false,
        canGoBack: true,
        canGoForward: false,
        consoleErrorCount: 3,
        networkErrorCount: 1,
      },
    ];
    let currentSnap = makeSnapshot(initialTabs, "tab-dash");

    const srv = new RemoteBridgeServer(makeController(() => currentSnap), {
      host: "127.0.0.1",
      port: 0,
      token: "tabs-sync-token-1234567890",
      sseThrottleMs: 10,
      detectNetwork: () => ({ tailscaleIp: null, magicDnsName: null, lanIp: "127.0.0.1" }),
    });
    activeBridgeServers.push(srv);
    await srv.start();
    const baseUrl = `http://127.0.0.1:${srv.getPort()}`;
    const authHeaders = { Authorization: `Bearer ${srv.getToken()}` };

    // Health reports browserProxy capability
    const health = (await (await fetch(`${baseUrl}/api/health`)).json()) as {
      ok: boolean;
      capabilities?: { browserProxy?: boolean; terminalWs?: boolean };
    };
    expect(health.ok).toBe(true);
    expect(health.capabilities?.browserProxy).toBe(true);

    // /api/browser/tabs requires auth and returns compact tabs
    expect((await fetch(`${baseUrl}/api/browser/tabs`)).status).toBe(401);
    const tabsRes = await fetch(`${baseUrl}/api/browser/tabs`, { headers: authHeaders });
    expect(tabsRes.status).toBe(200);
    const tabsJson = (await tabsRes.json()) as {
      ok: boolean;
      activeTabId: string | null;
      tabs: Array<Record<string, unknown>>;
    };
    expect(tabsJson.ok).toBe(true);
    expect(tabsJson.activeTabId).toBe("tab-dash");
    expect(tabsJson.tabs).toHaveLength(1);
    expect(tabsJson.tabs[0]).toMatchObject({
      id: "tab-dash",
      title: "Local Dashboard",
      url: "http://127.0.0.1:8789/",
      projectId: "proj-1",
    });
    expect(tabsJson.tabs[0]).not.toHaveProperty("consoleErrorCount");

    // SSE pushes updated browserTabs immediately when active tab changes on Mac
    const ssePayloads = await new Promise<Array<{ browserTabs?: BrowserTab[]; activeBrowserTabId?: string | null }>>(
      (resolve, reject) => {
        const received: Array<{ browserTabs?: BrowserTab[]; activeBrowserTabId?: string | null }> = [];
        let buf = "";
        let updated = false;
        const req = http.get(
          `${baseUrl}/api/events?token=${encodeURIComponent(srv.getToken())}`,
          (res) => {
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => {
              buf += chunk;
              const frames = buf.split("\n\n");
              buf = frames.pop() ?? "";
              for (const frame of frames) {
                const line = frame.split("\n").find((l) => l.startsWith("data: "));
                if (!line) continue;
                const parsed = JSON.parse(line.slice("data: ".length)) as {
                  browserTabs?: BrowserTab[];
                  activeBrowserTabId?: string | null;
                };
                received.push(parsed);
                if (!updated) {
                  updated = true;
                  currentSnap = makeSnapshot(
                    [
                      ...initialTabs,
                      {
                        id: "tab-docs",
                        title: "Vite App",
                        url: "http://localhost:5173/home",
                        projectId: null,
                        isLoading: false,
                        canGoBack: false,
                        canGoForward: false,
                        consoleErrorCount: 0,
                        networkErrorCount: 0,
                      },
                    ],
                    "tab-docs",
                  );
                  srv.publishSnapshot(currentSnap);
                } else if (parsed.activeBrowserTabId === "tab-docs") {
                  req.destroy();
                  resolve(received);
                }
              }
            });
          },
        );
        req.on("error", (err) => {
          if (received.length < 2) reject(err);
        });
        setTimeout(() => {
          req.destroy();
          reject(new Error("Timed out waiting for SSE browserTabs update"));
        }, 4_000);
      },
    );

    expect(ssePayloads.length).toBeGreaterThanOrEqual(2);
    expect(ssePayloads[0].activeBrowserTabId).toBe("tab-dash");
    expect(ssePayloads[ssePayloads.length - 1].activeBrowserTabId).toBe("tab-docs");
    expect(ssePayloads[ssePayloads.length - 1].browserTabs).toHaveLength(2);
  });

  it("proxies HTTP, relative/Referer assets, POST bodies, redirects, and WebSockets to 127.0.0.1 while blocking unauth and non-loopback", async () => {
    const seenUpstreamHeaders: Array<{ path: string; headers: http.IncomingHttpHeaders; body: string }> = [];

    // Spin up a realistic local dashboard server on 127.0.0.1:0
    const upstream = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const bodyStr = Buffer.concat(chunks).toString("utf8");
        seenUpstreamHeaders.push({
          path: req.url ?? "/",
          headers: req.headers,
          body: bodyStr,
        });

        if (req.url === "/") {
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "X-Frame-Options": "DENY",
            "Set-Cookie": "app_session=local123; Domain=127.0.0.1; Path=/; HttpOnly",
          });
          res.end(
            '<!doctype html><html><head><link rel="stylesheet" href="/assets/app.css"></head>' +
              '<body><h1>Dashboard</h1><script src="/assets/app.js"></script></body></html>',
          );
          return;
        }
        if (req.url === "/assets/app.css") {
          res.writeHead(200, { "Content-Type": "text/css" });
          res.end("body { color: #111; }");
          return;
        }
        if (req.url === "/api/status") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, source: "local-dashboard", count: 42 }));
          return;
        }
        if (req.url === "/api/health") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, service: "upstream-local-app" }));
          return;
        }
        if (req.url === "/api/action" && req.method === "POST") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, echo: JSON.parse(bodyStr || "{}") }));
          return;
        }
        if (req.url === "/go-login") {
          res.writeHead(302, { Location: "/login?from=dash" });
          res.end();
          return;
        }
        if (req.url === "/go-external") {
          res.writeHead(302, { Location: "https://example.com/external" });
          res.end();
          return;
        }
        res.writeHead(404);
        res.end("not found");
      });
    });

    upstream.on("upgrade", (req, socket, head) => {
      if (req.url !== "/ws") {
        socket.end("HTTP/1.1 404 Not Found\r\n\r\n");
        return;
      }
      const ws = RemoteWebSocketConnection.acceptUpgrade(req, socket, head, {
        onMessage: (text) => {
          ws?.sendText(`echo:${text}`);
        },
      });
    });

    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()));
    activeHttpServers.push(upstream);
    const upstreamPort = (upstream.address() as AddressInfo).port;

    const token = "proxy-secret-token-abcdef123456";
    const srv = new RemoteBridgeServer(makeController(() => makeSnapshot([], null)), {
      host: "127.0.0.1",
      port: 0,
      token,
      detectNetwork: () => ({ tailscaleIp: null, magicDnsName: null, lanIp: "127.0.0.1" }),
    });
    activeBridgeServers.push(srv);
    await srv.start();
    const bridgePort = srv.getPort();
    const baseUrl = `http://127.0.0.1:${bridgePort}`;
    const authHeaders = { Authorization: `Bearer ${token}` };
    const proxyBase = `${baseUrl}/proxy/http/127.0.0.1/${upstreamPort}`;

    // 1. Auth required
    expect((await fetch(`${proxyBase}/`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/api/proxy/session`, { method: "POST" })).status).toBe(401);

    // 2. Non-loopback & self-port rejected with 403
    expect((await fetch(`${baseUrl}/proxy/http/192.168.1.1/80/`, { headers: authHeaders })).status).toBe(403);
    expect((await fetch(`${baseUrl}/proxy/http/example.com/80/`, { headers: authHeaders })).status).toBe(403);
    expect((await fetch(`${baseUrl}/proxy/http/169.254.169.254/80/`, { headers: authHeaders })).status).toBe(403);
    expect((await fetch(`${baseUrl}/proxy/http/127.0.0.1/${bridgePort}/api/health`, { headers: authHeaders })).status).toBe(403);

    // 3. Bare /proxy/http/127.0.0.1/<port> redirects to trailing slash and sets auth cookie
    const bareRes = await fetch(proxyBase, { headers: authHeaders, redirect: "manual" });
    expect(bareRes.status).toBe(302);
    expect(bareRes.headers.get("location")).toBe(`/proxy/http/127.0.0.1/${upstreamPort}/`);
    const cookieHeader = extractCookiesForHeader(bareRes);
    expect(cookieHeader).toContain("conductor_proxy_auth=");
    expect(cookieHeader).toContain("conductor_proxy_target=");

    // 4. Proxied HTML rewrites root-relative assets, strips X-Frame-Options, injects shim, does NOT leak Conductor Bearer token
    const htmlRes = await fetch(`${proxyBase}/`, { headers: authHeaders });
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("x-frame-options")).toBeNull();
    const htmlText = await htmlRes.text();
    expect(htmlText).toContain(`href="/proxy/http/127.0.0.1/${upstreamPort}/assets/app.css"`);
    expect(htmlText).toContain(`src="/proxy/http/127.0.0.1/${upstreamPort}/assets/app.js"`);
    expect(htmlText).toContain('data-conductor-proxy-shim="1"');
    const firstUpstreamReq = seenUpstreamHeaders.find((r) => r.path === "/");
    expect(firstUpstreamReq?.headers.authorization).toBeUndefined();
    expect(firstUpstreamReq?.headers.host).toBe(`127.0.0.1:${upstreamPort}`);

    // 5. Cookie-authenticated asset & Referer-based root-relative /api/status + /api/health
    const cssRes = await fetch(`${proxyBase}/assets/app.css`, {
      headers: { Cookie: cookieHeader },
    });
    expect(cssRes.status).toBe(200);
    expect(await cssRes.text()).toContain("color: #111");

    const statusViaReferer = await fetch(`${baseUrl}/api/status`, {
      headers: {
        Cookie: cookieHeader,
        Referer: `${proxyBase}/`,
      },
    });
    expect(statusViaReferer.status).toBe(200);
    expect(await statusViaReferer.json()).toEqual({
      ok: true,
      source: "local-dashboard",
      count: 42,
    });

    const upstreamHealthViaReferer = await fetch(`${baseUrl}/api/health`, {
      headers: {
        Cookie: cookieHeader,
        Referer: `${proxyBase}/`,
      },
    });
    expect(upstreamHealthViaReferer.status).toBe(200);
    expect(await upstreamHealthViaReferer.json()).toEqual({
      ok: true,
      service: "upstream-local-app",
    });

    // Direct /api/health without /proxy/ Referer still returns Conductor's own health!
    const conductorHealth = (await (
      await fetch(`${baseUrl}/api/health`, { headers: { Cookie: cookieHeader } })
    ).json()) as { service: string };
    expect(conductorHealth.service).toBe("conductor-remote-bridge");

    // Fallback non-Conductor path with proxy auth + target cookies works even without Referer
    const cssViaCookieFallback = await fetch(`${baseUrl}/assets/app.css`, {
      headers: { Cookie: cookieHeader },
    });
    expect(cssViaCookieFallback.status).toBe(200);
    expect(await cssViaCookieFallback.text()).toContain("color: #111");

    // 6. POST body forwarding & internal cookie stripping
    const postRes = await fetch(`${proxyBase}/api/action`, {
      method: "POST",
      headers: {
        Cookie: `${cookieHeader}; app_session=local123`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ action: "refresh", value: 7 }),
    });
    expect(postRes.status).toBe(200);
    expect(await postRes.json()).toEqual({ ok: true, echo: { action: "refresh", value: 7 } });
    const postUpstreamReq = seenUpstreamHeaders.find((r) => r.path === "/api/action");
    expect(postUpstreamReq?.headers.cookie).toBe("app_session=local123");

    // 7. Redirect rewriting (root-relative rewritten, external preserved)
    const loginRedirect = await fetch(`${proxyBase}/go-login`, {
      headers: { Cookie: cookieHeader },
      redirect: "manual",
    });
    expect(loginRedirect.status).toBe(302);
    expect(loginRedirect.headers.get("location")).toBe(
      `/proxy/http/127.0.0.1/${upstreamPort}/login?from=dash`,
    );

    const extRedirect = await fetch(`${proxyBase}/go-external`, {
      headers: { Cookie: cookieHeader },
      redirect: "manual",
    });
    expect(extRedirect.status).toBe(302);
    expect(extRedirect.headers.get("location")).toBe("https://example.com/external");

    // 8. WebSocket reverse proxy (authenticated echo + unauth rejection)
    const unauthWsStatus = await new Promise<string>((resolve, reject) => {
      const sock = net.connect(bridgePort, "127.0.0.1", () => {
        sock.write(
          `GET /proxy/http/127.0.0.1/${upstreamPort}/ws HTTP/1.1\r\n` +
            `Host: 127.0.0.1:${bridgePort}\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n` +
            `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n` +
            `Sec-WebSocket-Version: 13\r\n\r\n`,
        );
      });
      sock.once("data", (buf) => {
        sock.destroy();
        resolve(buf.toString("utf8").split("\r\n")[0] ?? "");
      });
      sock.on("error", reject);
    });
    expect(unauthWsStatus).toContain("401");

    const wsEcho = await new Promise<string>((resolve, reject) => {
      const sock = net.connect(bridgePort, "127.0.0.1", () => {
        sock.write(
          `GET /proxy/http/127.0.0.1/${upstreamPort}/ws HTTP/1.1\r\n` +
            `Host: 127.0.0.1:${bridgePort}\r\n` +
            `Cookie: ${cookieHeader}\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n` +
            `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n` +
            `Sec-WebSocket-Version: 13\r\n\r\n`,
        );
      });
      let upgraded = false;
      let rawBuf = Buffer.alloc(0);
      sock.on("data", (chunk: Buffer) => {
        rawBuf = Buffer.concat([rawBuf, chunk]);
        if (!upgraded) {
          const idx = rawBuf.indexOf("\r\n\r\n");
          if (idx === -1) return;
          const headStr = rawBuf.subarray(0, idx).toString("utf8");
          if (!headStr.includes("101 Switching Protocols")) {
            sock.destroy();
            reject(new Error(`Expected 101, got: ${headStr}`));
            return;
          }
          upgraded = true;
          rawBuf = rawBuf.subarray(idx + 4);
          // Send masked RFC 6455 text frame "ping-proxy"
          const payload = Buffer.from("ping-proxy", "utf8");
          const mask = Buffer.from([0x12, 0x34, 0x56, 0x78]);
          const frame = Buffer.alloc(2 + 4 + payload.length);
          frame[0] = 0x81;
          frame[1] = 0x80 | payload.length;
          mask.copy(frame, 2);
          for (let i = 0; i < payload.length; i += 1) {
            frame[6 + i] = payload[i] ^ mask[i & 3];
          }
          sock.write(frame);
        }
        if (upgraded && rawBuf.length >= 2) {
          const len = rawBuf[1] & 0x7f;
          if (rawBuf.length >= 2 + len) {
            const msg = rawBuf.subarray(2, 2 + len).toString("utf8");
            sock.destroy();
            resolve(msg);
          }
        }
      });
      sock.on("error", reject);
      setTimeout(() => {
        sock.destroy();
        reject(new Error("WebSocket echo timed out"));
      }, 4_000);
    });
    expect(wsEcho).toBe("echo:ping-proxy");

    // 9. Token rotation invalidates old proxy cookie
    srv.setToken("rotated-proxy-token-9876543210");
    expect((await fetch(`${proxyBase}/`, { headers: { Cookie: cookieHeader } })).status).toBe(401);
  });

  it("renders mobile Web UI HTML with valid JavaScript and Browser Preview tab", () => {
    const html = renderMobileFallbackHtml();
    expect(html).toContain('data-testid="mobile-tab-browser"');
    expect(html).toContain('data-testid="mobile-browser-view"');
    expect(html).toContain('data-testid="mobile-browser-iframe"');
    const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
    expect(scriptMatch).not.toBeNull();
    expect(() => new Function(scriptMatch![1])).not.toThrow();
  });
});
