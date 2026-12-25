import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { WorkerSessionTokenInfo } from "./subagents/subagent-types.js";

export interface MCPToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface MCPToolResult {
  text: string;
  isError?: boolean;
}

export interface MCPToolCallContext {
  caller?: "orchestrator" | "external";
  laneId?: string;
  assistantMessageId?: string;
  userMessageId?: string;
  jobId?: string;
  workerTaskId?: string;
}

export type MCPToolHandler = (
  name: string,
  args: Record<string, unknown>,
  context?: MCPToolCallContext,
) => Promise<MCPToolResult>;

export type WorkerMCPToolHandler = (
  name: string,
  args: Record<string, unknown>,
  auth: WorkerSessionTokenInfo,
) => Promise<MCPToolResult>;

export interface WorkerMCPEndpointConfig {
  tools: MCPToolDefinition[];
  handler: WorkerMCPToolHandler;
  validateToken: (
    token: string | null | undefined,
    expected?: { taskId?: string; generation?: number; depth?: number },
  ) => WorkerSessionTokenInfo | null;
}

export interface ReviewerSessionTokenInfo {
  token: string;
  taskId: string;
  round: number;
  issuedAt: number;
}

export type ReviewerMCPToolHandler = (
  name: string,
  args: Record<string, unknown>,
  auth: ReviewerSessionTokenInfo,
) => Promise<MCPToolResult>;

export interface ReviewerMCPEndpointConfig {
  tools: MCPToolDefinition[];
  handler: ReviewerMCPToolHandler;
  validateToken: (
    token: string | null | undefined,
    expected?: { taskId?: string; round?: number },
  ) => ReviewerSessionTokenInfo | null;
}

export function isLocalhostReviewBrowserUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

const EXTERNAL_MCP_CLIENT_INSTRUCTIONS =
  "For external assistants (such as Yui / Voice Gateway): ALWAYS route general user work requests, task delegations, follow-ups, and context-dependent instructions through `send_to_main_chat` instead of calling `start_worker` or `send_to_worker` directly. `send_to_main_chat` preserves Main Chat history and lets Conductor's orchestrator use full project/task/chat context to pick the right repository and worker. Use read-only tools (`list_tasks`, `get_task_detail`, `list_projects`, `search_chat_history`, `list_inbox_items`) freely for quick status checks; only call `start_worker`, `send_to_worker`, or `stop_worker` directly when you explicitly have a verified target project or `task_id` and intentionally want to bypass Main Chat routing.";

function formatToolsForExternalMcpClient(tools: readonly MCPToolDefinition[]): MCPToolDefinition[] {
  const mainChatTools: MCPToolDefinition[] = [];
  const otherTools: MCPToolDefinition[] = [];

  for (const tool of tools) {
    if (tool.name === "send_to_main_chat") {
      mainChatTools.push(tool);
      continue;
    }
    if (tool.name === "start_worker") {
      otherTools.push({
        ...tool,
        description: `[External assistants: prefer \`send_to_main_chat\` so Conductor Main Chat routes with full context unless you explicitly target a verified project] ${tool.description}`,
      });
      continue;
    }
    if (tool.name === "send_to_worker") {
      otherTools.push({
        ...tool,
        description: `[External assistants: prefer \`send_to_main_chat\` unless you explicitly target a verified \`task_id\`] ${tool.description}`,
      });
      continue;
    }
    otherTools.push(tool);
  }

  return [...mainChatTools, ...otherTools];
}

/**
 * Embedded loopback-only Streamable HTTP MCP server.
 * - `/mcp`: Orchestrator tools (projects, tasks, workers, Chromium CDP browser, settings, Desktop Pet, Tailnet, Inbox, Scheduled Jobs)
 * - `/mcp/worker`: Parent Worker (depth=0) scoped endpoint exposing worker-specific tools (chat/user-action + subagents) AND all Conductor tools
 */
export class LocalMCPServer {
  public readonly bearerToken: string;
  private readonly tools: MCPToolDefinition[];
  private readonly handler: MCPToolHandler;
  private readonly workerEndpoint: WorkerMCPEndpointConfig | null;
  private readonly reviewerEndpoint: ReviewerMCPEndpointConfig | null;
  private server: http.Server | null = null;
  private url: string | null = null;
  private workerBaseUrl: string | null = null;
  private reviewerBaseUrl: string | null = null;

  constructor(
    tools: MCPToolDefinition[],
    handler: MCPToolHandler,
    options?: {
      workerEndpoint?: WorkerMCPEndpointConfig;
      reviewerEndpoint?: ReviewerMCPEndpointConfig;
    },
  ) {
    this.tools = tools;
    this.handler = handler;
    this.workerEndpoint = options?.workerEndpoint ?? null;
    this.reviewerEndpoint = options?.reviewerEndpoint ?? null;
    this.bearerToken = crypto.randomBytes(24).toString("hex");
  }

  public getUrl(): string | null {
    return this.url;
  }

  public getWorkerUrl(params?: {
    taskId?: string;
    generation?: number;
    token?: string;
  }): string | null {
    if (!this.workerBaseUrl) return null;
    if (!params) return this.workerBaseUrl;
    const u = new URL(this.workerBaseUrl);
    if (params.taskId) u.searchParams.set("taskId", params.taskId);
    if (typeof params.generation === "number") {
      u.searchParams.set("gen", String(params.generation));
    }
    if (params.token) u.searchParams.set("token", params.token);
    return u.toString();
  }

  public getReviewerUrl(params?: {
    taskId?: string;
    round?: number;
    token?: string;
  }): string | null {
    if (!this.reviewerBaseUrl || !this.reviewerEndpoint) return null;
    if (!params) return this.reviewerBaseUrl;
    const u = new URL(this.reviewerBaseUrl);
    if (params.taskId) u.searchParams.set("taskId", params.taskId);
    if (typeof params.round === "number") {
      u.searchParams.set("round", String(params.round));
    }
    if (params.token) u.searchParams.set("token", params.token);
    return u.toString();
  }

  public async start(): Promise<string> {
    if (this.url) return this.url;

    const server = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });
    this.server = server;

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });

    const address = server.address() as AddressInfo;
    this.url = `http://127.0.0.1:${address.port}/mcp`;
    this.workerBaseUrl = `http://127.0.0.1:${address.port}/mcp/worker`;
    this.reviewerBaseUrl = `http://127.0.0.1:${address.port}/mcp/reviewer`;
    return this.url;
  }

  public async stop(): Promise<void> {
    if (!this.server) return;
    const srv = this.server;
    this.server = null;
    this.url = null;
    this.workerBaseUrl = null;
    this.reviewerBaseUrl = null;
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
      srv.closeAllConnections?.();
    });
  }

  private extractBearerToken(req: http.IncomingMessage): string | null {
    const auth = req.headers.authorization;
    if (typeof auth === "string" && auth.startsWith("Bearer ")) {
      const tok = auth.slice("Bearer ".length).trim();
      return tok || null;
    }
    return null;
  }

  private async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const parsedUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const isWorkerPath = parsedUrl.pathname === "/mcp/worker";
    const isReviewerPath = parsedUrl.pathname === "/mcp/reviewer";
    const isOrchestratorPath = parsedUrl.pathname === "/mcp";

    if (!isOrchestratorPath && !isWorkerPath && !isReviewerPath) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not Found" }));
      return;
    }

    if (isWorkerPath && !this.workerEndpoint) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Worker MCP endpoint is not enabled" }));
      return;
    }

    if (isReviewerPath && !this.reviewerEndpoint) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Reviewer MCP endpoint is not enabled" }));
      return;
    }

    const bearer = this.extractBearerToken(req);
    const queryToken = parsedUrl.searchParams.get("token")?.trim() || null;
    const hasGlobalBearer =
      bearer === this.bearerToken || queryToken === this.bearerToken;

    let httpWorkerAuth: WorkerSessionTokenInfo | null = null;
    let httpReviewerAuth: ReviewerSessionTokenInfo | null = null;
    if (isOrchestratorPath) {
      if (!hasGlobalBearer) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
    } else if (isReviewerPath && this.reviewerEndpoint) {
      const expectedTaskId = parsedUrl.searchParams.get("taskId")?.trim() || undefined;
      const rawRound = parsedUrl.searchParams.get("round");
      const expectedRound =
        rawRound !== null && rawRound !== "" && Number.isFinite(Number(rawRound))
          ? Number(rawRound)
          : undefined;
      const candidateToken = queryToken ?? bearer;
      if (!candidateToken) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
      httpReviewerAuth = this.reviewerEndpoint.validateToken(candidateToken, {
        ...(expectedTaskId ? { taskId: expectedTaskId } : {}),
        ...(expectedRound !== undefined ? { round: expectedRound } : {}),
      });
      if (!httpReviewerAuth) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Forbidden: invalid or expired reviewer token" }));
        return;
      }
    } else if (isWorkerPath && this.workerEndpoint) {
      const readHeader = (headerName: string): string | undefined => {
        const val = req.headers[headerName];
        if (typeof val === "string" && val.trim()) return val.trim();
        if (Array.isArray(val) && val[0]?.trim()) return val[0].trim();
        return undefined;
      };
      const expectedTaskId =
        parsedUrl.searchParams.get("taskId")?.trim() || readHeader("x-conductor-task-id");
      const rawGen = parsedUrl.searchParams.get("gen") ?? readHeader("x-conductor-generation");
      const expectedGeneration =
        rawGen !== undefined && rawGen !== null && rawGen !== "" && Number.isFinite(Number(rawGen))
          ? Number(rawGen)
          : undefined;
      const rawDepth = parsedUrl.searchParams.get("depth") ?? readHeader("x-conductor-depth");
      const expectedDepth =
        rawDepth !== undefined && rawDepth !== null && rawDepth !== "" && Number.isFinite(Number(rawDepth))
          ? Number(rawDepth)
          : undefined;

      const candidateToken =
        (queryToken && queryToken !== this.bearerToken ? queryToken : null) ??
        (bearer && bearer !== this.bearerToken ? bearer : null);

      if (candidateToken) {
        httpWorkerAuth = this.workerEndpoint.validateToken(candidateToken, {
          ...(expectedTaskId ? { taskId: expectedTaskId } : {}),
          ...(expectedGeneration !== undefined ? { generation: expectedGeneration } : {}),
          ...(expectedDepth !== undefined ? { depth: expectedDepth } : {}),
        });
        if (!httpWorkerAuth) {
          res.writeHead(403, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Forbidden: invalid or expired worker token" }));
          return;
        }
      } else if (!hasGlobalBearer) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Unauthorized" }));
        return;
      }
    }

    const method = (req.method ?? "GET").toUpperCase();
    if (method === "GET") {
      res.writeHead(405);
      res.end();
      return;
    }
    if (method === "DELETE") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (method !== "POST") {
      res.writeHead(405);
      res.end();
      return;
    }

    const bodyText = await new Promise<string>((resolve) => {
      let data = "";
      req.setEncoding("utf8");
      req.on("data", (chunk: string) => {
        data += chunk;
      });
      req.on("end", () => resolve(data));
    });

    let rpc: Record<string, unknown>;
    try {
      rpc = JSON.parse(bodyText) as Record<string, unknown>;
    } catch {
      this.sendJsonRpc(res, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }

    const id = rpc.id;
    const rpcMethod = typeof rpc.method === "string" ? rpc.method : "";

    // Notification (no id)
    if (id === undefined) {
      res.writeHead(202);
      res.end();
      return;
    }

    const readHeader = (headerName: string): string | undefined => {
      const val = req.headers[headerName];
      if (typeof val === "string" && val.trim()) return val.trim();
      if (Array.isArray(val) && val[0]?.trim()) return val[0].trim();
      return undefined;
    };
    const callerParam = (
      parsedUrl.searchParams.get("caller") ??
      readHeader("x-conductor-caller") ??
      ""
    )
      .trim()
      .toLowerCase();
    const laneId = parsedUrl.searchParams.get("lane") ?? readHeader("x-conductor-lane");
    const assistantMessageId =
      parsedUrl.searchParams.get("assistantMessageId") ??
      readHeader("x-conductor-assistant-message-id");
    const userMessageId =
      parsedUrl.searchParams.get("userMessageId") ??
      readHeader("x-conductor-user-message-id");
    const jobId =
      parsedUrl.searchParams.get("jobId") ??
      readHeader("x-conductor-job-id");
    const isInternalOrchestrator =
      !isWorkerPath &&
      !isReviewerPath &&
      (callerParam === "orchestrator" || Boolean(laneId) || Boolean(assistantMessageId));
    const isExternalClient = !isWorkerPath && !isReviewerPath && !isInternalOrchestrator && !jobId;

    switch (rpcMethod) {
      case "initialize":
        this.sendJsonRpc(res, {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2025-03-26",
            capabilities: { tools: { listChanged: false } },
            serverInfo: {
              name: isReviewerPath
                ? "conductor_reviewer"
                : isWorkerPath
                  ? "conductor_worker"
                  : "conductor",
              version: "0.1.0",
            },
            ...(isExternalClient ? { instructions: EXTERNAL_MCP_CLIENT_INSTRUCTIONS } : {}),
          },
        });
        return;

      case "ping":
        this.sendJsonRpc(res, { jsonrpc: "2.0", id, result: {} });
        return;

      case "tools/list": {
        const listedTools =
          isReviewerPath && this.reviewerEndpoint
            ? this.reviewerEndpoint.tools
            : isWorkerPath && this.workerEndpoint
              ? this.workerEndpoint.tools
              : isInternalOrchestrator
                ? this.tools.filter((tool) => tool.name !== "send_to_main_chat")
                : isExternalClient
                  ? formatToolsForExternalMcpClient(this.tools)
                  : this.tools;
        this.sendJsonRpc(res, {
          jsonrpc: "2.0",
          id,
          result: {
            tools: listedTools,
          },
        });
        return;
      }

      case "tools/call": {
        const params = (rpc.params ?? {}) as Record<string, unknown>;
        const toolName = typeof params.name === "string" ? params.name : "";
        const args =
          typeof params.arguments === "object" && params.arguments !== null
            ? (params.arguments as Record<string, unknown>)
            : {};
        if (!toolName) {
          this.sendJsonRpc(res, {
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: "Missing tool name" },
          });
          return;
        }

        if (isReviewerPath && this.reviewerEndpoint) {
          if (!httpReviewerAuth) {
            this.sendJsonRpc(res, {
              jsonrpc: "2.0",
              id,
              result: {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      ok: false,
                      code: "unauthorized",
                      error: "Invalid or expired reviewer session token.",
                    }),
                  },
                ],
                isError: true,
              },
            });
            return;
          }
          const allowedTool = this.reviewerEndpoint.tools.some((t) => t.name === toolName);
          if (!allowedTool) {
            this.sendJsonRpc(res, {
              jsonrpc: "2.0",
              id,
              result: {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      ok: false,
                      code: "forbidden_tool",
                      error: `Tool '${toolName}' is not permitted on /mcp/reviewer.`,
                    }),
                  },
                ],
                isError: true,
              },
            });
            return;
          }
          if (toolName === "browser_open") {
            const targetUrl = typeof args.url === "string" ? args.url : "";
            if (!isLocalhostReviewBrowserUrl(targetUrl)) {
              this.sendJsonRpc(res, {
                jsonrpc: "2.0",
                id,
                result: {
                  content: [
                    {
                      type: "text",
                      text: JSON.stringify({
                        ok: false,
                        code: "forbidden_url",
                        error:
                          "Reviewer browser_open is restricted strictly to http(s)://localhost or http(s)://127.0.0.1 URLs.",
                      }),
                    },
                  ],
                  isError: true,
                },
              });
              return;
            }
          }
          if (toolName === "browser_type") {
            const textArg = typeof args.text === "string" ? args.text.trim() : "";
            if (/^secret:\/\//i.test(textArg)) {
              this.sendJsonRpc(res, {
                jsonrpc: "2.0",
                id,
                result: {
                  content: [
                    {
                      type: "text",
                      text: JSON.stringify({
                        ok: false,
                        code: "forbidden_secret_ref",
                        error: "Masked credential injection (secret://) is disabled for reviewer sessions.",
                      }),
                    },
                  ],
                  isError: true,
                },
              });
              return;
            }
          }
          try {
            const outcome = await this.reviewerEndpoint.handler(toolName, args, httpReviewerAuth);
            this.sendJsonRpc(res, {
              jsonrpc: "2.0",
              id,
              result: {
                content: [{ type: "text", text: outcome.text }],
                isError: Boolean(outcome.isError),
              },
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.sendJsonRpc(res, {
              jsonrpc: "2.0",
              id,
              result: {
                content: [{ type: "text", text: msg }],
                isError: true,
              },
            });
          }
          return;
        }

        if (isWorkerPath && this.workerEndpoint) {
          const argToken =
            typeof args.worker_token === "string" && args.worker_token.trim()
              ? args.worker_token.trim()
              : null;
          const argDepth =
            typeof args.depth === "number" && Number.isFinite(args.depth)
              ? args.depth
              : undefined;
          const resolvedAuth =
            httpWorkerAuth ??
            (argToken
              ? this.workerEndpoint.validateToken(argToken, {
                  ...(argDepth !== undefined ? { depth: argDepth } : {}),
                })
              : null);

          if (!resolvedAuth || (argDepth !== undefined && argDepth !== 0)) {
            this.sendJsonRpc(res, {
              jsonrpc: "2.0",
              id,
              result: {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      ok: false,
                      code: "unauthorized",
                      error:
                        "Invalid, missing, or expired worker_token (or forbidden nesting depth). Only active depth=0 parent workers may call Worker MCP tools.",
                    }),
                  },
                ],
                isError: true,
              },
            });
            return;
          }

          try {
            const outcome = await this.workerEndpoint.handler(toolName, args, resolvedAuth);
            this.sendJsonRpc(res, {
              jsonrpc: "2.0",
              id,
              result: {
                content: [{ type: "text", text: outcome.text }],
                isError: Boolean(outcome.isError),
              },
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.sendJsonRpc(res, {
              jsonrpc: "2.0",
              id,
              result: {
                content: [{ type: "text", text: msg }],
                isError: true,
              },
            });
          }
          return;
        }

        const resolvedCaller: MCPToolCallContext["caller"] = isInternalOrchestrator
          ? "orchestrator"
          : callerParam === "external"
            ? "external"
            : undefined;
        const callContext: MCPToolCallContext | undefined =
          resolvedCaller || laneId || assistantMessageId || userMessageId || jobId
            ? {
                ...(resolvedCaller ? { caller: resolvedCaller } : {}),
                ...(laneId ? { laneId } : {}),
                ...(assistantMessageId ? { assistantMessageId } : {}),
                ...(userMessageId ? { userMessageId } : {}),
                ...(jobId ? { jobId } : {}),
              }
            : undefined;
        try {
          const outcome = await this.handler(toolName, args, callContext);
          this.sendJsonRpc(res, {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: outcome.text }],
              isError: Boolean(outcome.isError),
            },
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.sendJsonRpc(res, {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: msg }],
              isError: true,
            },
          });
        }
        return;
      }

      default:
        this.sendJsonRpc(res, {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${rpcMethod}` },
        });
    }
  }

  private sendJsonRpc(res: http.ServerResponse, payload: Record<string, unknown>): void {
    const body = JSON.stringify(payload);
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(body, "utf8"),
    });
    res.end(body);
  }
}

export function conductorMCPTools(): MCPToolDefinition[] {
  const s = (description: string) => ({ type: "string", description });
  const b = (description: string) => ({ type: "boolean", description });
  const n = (description: string) => ({ type: "number", description });
  const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
    type: "object",
    properties,
    required,
  });

  return [
    {
      name: "list_projects",
      description:
        "List discovered and registered local projects (sorted by recent activity from Codex history and ~/Documents).",
      inputSchema: schema({ limit: n("Max projects to return (default 40)") }),
    },
    {
      name: "search_projects",
      description:
        "Search all auto-discovered and registered local projects by name or path substring.",
      inputSchema: schema({ query: s("Substring to match against project name or path") }, ["query"]),
    },
    {
      name: "register_project",
      description:
        "Register an existing local directory as a managed project in Conductor's persistent project list (use this whenever you discover a project path during chat).",
      inputSchema: schema({ path: s("Absolute path to local folder"), name: s("Optional display name") }, ["path"]),
    },
    {
      name: "scan_directory_projects",
      description:
        "Scan a parent directory (1 level deep) for Git repositories or project folders and add all discovered projects to Conductor's persistent project list.",
      inputSchema: schema({ directory: s("Absolute path to the parent directory to scan") }, ["directory"]),
    },
    {
      name: "remove_project",
      description:
        "Unregister a project from Conductor's managed project list by `project` (project ID, display name, or directory path) without deleting any files on disk.",
      inputSchema: schema(
        { project: s("Project ID, exact project name, or local directory path to unregister") },
        ["project"],
      ),
    },
    {
      name: "rescan_projects",
      description:
        "Rescan local workspace roots and Codex history for newly created repositories and reconcile unlanded task worktrees.",
      inputSchema: schema({}),
    },
    {
      name: "list_tasks",
      description: "List all tasks currently shown in the left Agent Tasks sidebar.",
      inputSchema: schema({}),
    },
    {
      name: "create_task",
      description:
        "ONLY create a passive `queued` task card in the left sidebar WITHOUT starting a worker. Must ONLY be used when the user explicitly asks to register, memo, or queue a task without executing it yet (e.g. 'キューに入れといて', 'まだ動かさないで', 'タスクだけ登録して'). For any request to add, implement, fix, investigate, or work on something, use `start_worker` instead.",
      inputSchema: schema(
        {
          title: s("Short task title (written in Conductor's configured output language)"),
          project_name: s("Project name or General"),
          summary: s("Brief task summary (written in Conductor's configured output language)"),
          status: s("queued | running | needs_input | needs_review | done | failed (default: queued)"),
          current_step: s("Current progress label (written in Conductor's configured output language)"),
          preview_url: s("Optional preview URL"),
        },
        ["title", "project_name"],
      ),
    },
    {
      name: "update_task",
      description:
        "Update an existing task's status, title, summary, current step, or preview URL. When transitioning a non-running task to `done`, Conductor automatically re-evaluates its worktree/parent Git state (reconciling already-merged/squash-merged/empty worktrees and retrying local Land for `land_status: error` tasks if the parent repo is now clean). For explicit Land retries or project-wide worktree synchronization, prefer `sync_task_land_status` or `land_task` before using `force: true`.",
      inputSchema: schema(
        {
          task_id: s("Task ID (UUID or T# code)"),
          title: s("Updated title (written in Conductor's configured output language)"),
          summary: s("Updated summary (written in Conductor's configured output language)"),
          status: s("queued | running | needs_input | needs_review | done | failed"),
          force: {
            type: "boolean",
            description: "Optional: bypass unlanded worktree guard when marking done (running tasks remain blocked)",
          },
          current_step: s("Updated progress label (written in Conductor's configured output language)"),
          preview_url: s("Preview URL"),
        },
        ["task_id"],
      ),
    },
    {
      name: "sync_task_land_status",
      description:
        "Safely re-evaluate and synchronize Git worktree / Land status for a specific task (`task_id`) or across all eligible non-running unlanded/errored tasks (optionally filtered by `project_name` or `project_path`). Detects already-merged (including fast-forward, merge commit, rebase, cherry-pick, and squash-merge), no-diff, or already-removed worktrees, cleans them up, and sets `land_status: landed`. When `retry_land` is enabled (default: true for `land_status: error` tasks), also safely retries local Land (`feature-branch` / `direct` mode only; never pushes in `per-task-pr` mode) once the parent repo is clean. Never touches running tasks.",
      inputSchema: schema({
        task_id: s(
          "Optional Task ID (UUID or T# code). Omit to re-evaluate all non-running unlanded/errored tasks (optionally scoped by project_name/project_path).",
        ),
        project_name: s("Optional registered project name filter when `task_id` is omitted"),
        project_path: s("Optional local project path filter when `task_id` is omitted"),
        retry_land: b(
          "Optional: retry local Land when parent repo is clean in feature-branch/direct mode (default: true for `land_status: error` tasks, false for `unlanded` tasks unless explicitly set to true)",
        ),
      }),
    },
    {
      name: "land_task",
      description:
        "Explicitly Land (or retry Land for) a non-running task's isolated Git worktree into the parent repository (`feature-branch` / `direct` mode) or push / open a PR (`per-task-pr` mode). Automatically reconciles already-merged, squash-merged, no-diff, or removed worktrees, cleans up the worktree, and then re-evaluates sibling unlanded/errored tasks in the same project. Blocked while the task's worker is running.",
      inputSchema: schema(
        {
          task_id: s("Task ID (UUID or T# code)"),
          create_pr: b("Optional (per-task-pr mode only): also create a GitHub PR via gh CLI after pushing (default false)"),
          override_review_blocker: b(
            "Optional: explicitly override unresolved AI review blockers when landGatePolicy is block_on_blocker (default false)",
          ),
        },
        ["task_id"],
      ),
    },
    {
      name: "review_task",
      description:
        "Launch an independent fresh-context AI code review (with Conductor harness deterministic verification gate & treeHash caching) on a task asynchronously without blocking Main Chat.",
      inputSchema: schema(
        {
          task_id: s("Task ID (UUID or T# code)"),
          provider: s("Optional reviewer provider override: codex | agy | claude"),
          model: s("Optional reviewer model override"),
          effort: s("Optional reviewer effort override (e.g. medium | high)"),
          mode: s("Optional execution mode override: auto | verify_only | read_only"),
          verify_ui: b("Optional: enable/disable localhost browser UI verification for this run"),
          focus: s("Optional review focus area (e.g. 'security', 'edge cases', 'UI layout')"),
          auto_fix: b("Optional: automatically send blockers back to the worker if detected"),
        },
        ["task_id"],
      ),
    },
    {
      name: "get_task_review",
      description:
        "Read the latest (or specified round) independent AI code review result, verification receipt, test-tampering audit signals, and structured findings for a task.",
      inputSchema: schema(
        {
          task_id: s("Task ID (UUID or T# code)"),
          round: n("Optional 1-indexed review round number (defaults to latest round)"),
        },
        ["task_id"],
      ),
    },
    {
      name: "apply_review_fixes",
      description:
        "Send structured blocker findings (or specific `finding_ids`) from the latest independent review round to the task's implementation worker via `send_to_worker`.",
      inputSchema: schema(
        {
          task_id: s("Task ID (UUID or T# code)"),
          finding_ids: {
            type: "array",
            items: { type: "string" },
            description: "Optional list of finding IDs (e.g. ['F-r1-01']). Defaults to all active non-dismissed blockers.",
          },
          extra_instruction: s("Optional additional guidance appended to the fix prompt"),
        },
        ["task_id"],
      ),
    },
    {
      name: "dismiss_review_finding",
      description:
        "Dismiss a specific review finding (e.g. false positive or accepted tradeoff) and recompute active blocker counts for Land gating.",
      inputSchema: schema(
        {
          task_id: s("Task ID (UUID or T# code)"),
          finding_id: s("Finding ID to dismiss (e.g. 'F-r1-01')"),
          reason: s("Optional reason for dismissal"),
        },
        ["task_id", "finding_id"],
      ),
    },
    {
      name: "start_worker",
      description:
        "DEFAULT tool for creating and immediately executing tasks: creates a task card in the left sidebar (or starts an existing `queued` task when `task_id` is passed) and immediately dispatches an asynchronous background coding worker in the project's directory. Use this instead of `create_task` for all implementation, fix, investigation, fact-checking/validation (including immediate background verification after giving an unverified provisional view), and work requests.",
      inputSchema: schema(
        {
          project_name: s("Registered project name"),
          project_path: s("Optional directory path if registering on the fly"),
          task_id: s("Optional existing task ID (UUID or T# code) to start an existing queued task"),
          title: s("Short task title (written in Conductor's configured output language)"),
          summary: s("Short summary (written in Conductor's configured output language)"),
          prompt: s(
            "Detailed coding/investigation instructions for the worker (for frontend/UI/style changes, the worker is automatically required to attach a screenshot or video via Markdown `![description](/abs/path/to/media.png)` in its completion report; do not narrow or override the target repository's AGENTS.md/CLAUDE.md/GEMINI.md verification or deployment policy unless the user explicitly asks to exclude specific steps)",
          ),
          provider: s("Optional agent provider override: codex | agy | claude"),
          model: s("Optional model override"),
        },
        ["prompt"],
      ),
    },
    {
      name: "send_to_worker",
      description:
        "Steer a currently running background worker with a course-correction, or send a follow-up instruction to an idle/paused task worker to continue, fix, or resume work. Use ONLY when the user explicitly wants to give additional instructions, change direction, fix something, or resume work—NEVER use this for read-only questions, status checks, or progress/error investigations (use `get_task_detail` instead).",
      inputSchema: schema(
        {
          task_id: s("Task ID (UUID or T# code)"),
          prompt: s("Steering or follow-up instruction for the worker"),
        },
        ["task_id", "prompt"],
      ),
    },
    {
      name: "stop_worker",
      description: "Interrupt a running background project worker.",
      inputSchema: schema({ task_id: s("Task ID (UUID or T# code)") }, ["task_id"]),
    },
    {
      name: "get_task_detail",
      description:
        "Strictly read-only, non-blocking inspection of a task: returns live active worker status (`is_worker_active`), task prompts, resolved worktree path, latest worker output, recent activities (with details), Git status & diff stat, and recent AGY transcript excerpts. ALWAYS use this (never `send_to_worker`) to answer questions about a task's progress, status, design, modified files, or errors immediately without waiting for task completion.",
      inputSchema: schema({ task_id: s("Task ID (UUID or T# code)") }, ["task_id"]),
    },
    {
      name: "send_to_main_chat",
      description:
        "PRIMARY RECOMMENDED entry point for external assistants (e.g. Yui / Voice Gateway) to send user requests, work delegations, follow-ups, or questions into Conductor's Main Chat. Records the message in Main Chat history and triggers Conductor's orchestrator to use full project/task/chat context to delegate asynchronous background work to the right project or worker. Prefer this over calling `start_worker` or `send_to_worker` directly.",
      inputSchema: schema(
        {
          message: s(
            "The user's request, instruction, follow-up, or question to post into Conductor's Main Chat (preserve the user's intent and details)",
          ),
          source: s(
            "Optional caller/assistant label displayed in Main Chat history (e.g. 'ユイ', 'yui', 'voice-gateway')",
          ),
          context: s(
            "Optional brief background context from the external conversation to help Conductor route accurately",
          ),
          project_name: s(
            "Optional project name or path hint if already known (attaches an explicit @project mention when matched, without failing if unrecognized)",
          ),
          task_id: s(
            "Optional existing task ID (UUID or T# code) hint if referring to a specific task (attaches an explicit @T# mention when matched, without failing if unrecognized)",
          ),
          client_message_id: s(
            "Optional idempotency key (e.g. voice turn ID) so retries never post duplicate messages to Main Chat",
          ),
          wait_for_reply: b(
            "Set true to wait for Conductor Main Chat's reply before returning (default: false — returns immediately after dispatching so voice assistants stay fast and non-blocking)",
          ),
          timeout_sec: n(
            "Max seconds to wait when `wait_for_reply` is true (default: 30, range: 1-120)",
          ),
        },
        ["message"],
      ),
    },
    {
      name: "search_chat_history",
      description:
        "Strictly read-only search over the active Unified Chat history. Use this whenever you need earlier conversation details, prior decisions, file paths, or task events beyond the recent context window, or pass `message_id` (e.g. `assistant_message_id` returned by `send_to_main_chat`) to inspect a specific message's current text, streaming state, and tool chips. Supports keyword filtering, role filtering, ISO timestamp range (`since`/`until`), and pagination (`limit`/`offset`).",
      inputSchema: schema({
        message_id: s(
          "Optional exact chat message ID (e.g. `assistant_message_id` returned by `send_to_main_chat`) to inspect its current text, streaming status, and tool chips directly",
        ),
        query: s("Optional case-insensitive keyword/substring to match against message text, mentions, or attachments"),
        role: s("Optional role filter: all (default) | user | assistant | taskEvent | system"),
        since: s("Optional inclusive ISO-8601 lower bound on message timestamp (e.g. 2026-11-27T00:00:00Z)"),
        until: s("Optional inclusive ISO-8601 upper bound on message timestamp"),
        limit: n("Max messages to return (default 20, max 50)"),
        offset: n("Number of matched messages to skip for pagination (default 0)"),
        order: s("Sort order: desc (newest first, default) | asc (oldest first)"),
        max_chars_per_message: n("Max characters per returned message excerpt (default 800, max 4000)"),
      }),
    },
    // --- Real Chromium CDP Browser Automation Tools ---
    {
      name: "browser_open",
      description: "Open a URL in the right-side In-App Chromium Browser (localhost dev servers, PRs, docs).",
      inputSchema: schema(
        {
          url: s("URL to open"),
          new_tab: b("Open in a new tab (default false)"),
          task_id: s("Optional task ID to link as preview URL"),
        },
        ["url"],
      ),
    },
    {
      name: "browser_snapshot",
      description:
        "Inspect the active In-App Chromium page: returns URL, title, interactive elements with ref IDs (e1, e2, ...) for browser_click/browser_type, visible text excerpt, and console/network error counts.",
      inputSchema: schema({}),
    },
    {
      name: "browser_click",
      description:
        "Click an element in the active In-App Chromium Browser using either a ref ID from browser_snapshot (e.g. 'e3') or a CSS selector.",
      inputSchema: schema({ target: s("Ref ID (e.g. 'e3') or CSS selector") }, ["target"]),
    },
    {
      name: "browser_type",
      description:
        "Focus an input/textarea in the active In-App Chromium Browser and type text via real CDP input events. Supports masked credential references (`secret://<key>`): Conductor validates the active page's hostname against the credential's `allowedDomains` and decrypts from macOS Keychain / Electron safeStorage immediately before typing, never exposing raw secrets to the agent, logs, or chat history. Call `list_credentials` to discover available `secret://<key>` references.",
      inputSchema: schema(
        {
          target: s("Ref ID (e.g. 'e1') or CSS selector"),
          text: s("Text to type, or a masked credential reference (`secret://<key>`)"),
          clear: b("Clear existing value before typing (default true)"),
          submit: b("Press Enter after typing (default false)"),
        },
        ["target", "text"],
      ),
    },
    {
      name: "list_credentials",
      description:
        "Strictly read-only lookup of Conductor's stored masked credentials and WebAuthn passkeys. Returns ONLY metadata (`credentials`: `key`, `ref` as `secret://<key>`, `label`, `allowed_domains`, `memo`, `has_secret`, timestamps; `passkeys`: `id`, `rp_id`, `user_name`, `user_display_name`, `credential_id_preview`, `is_resident`, `sign_count`, `origin`, timestamps; plus `passkey_auto_respond_enabled` and encryption backend status) — NEVER returns raw secrets or passkey private keys. Pass `secret://<key>` to `browser_type` to inject into matching allowed domains; saved passkeys are automatically loaded into the In-App Browser's CDP WebAuthn virtual authenticator on matching RP ID domains when auto-respond is enabled.",
      inputSchema: schema({
        query: s(
          "Optional case-insensitive filter matching credential key, label, allowed domain, memo, or passkey RP ID / username",
        ),
        domain: s(
          "Optional hostname or full URL to return only credentials and passkeys permitted on that domain",
        ),
      }),
    },
    {
      name: "browser_press_key",
      description: "Press a keyboard key in the active In-App Chromium Browser (e.g. Enter, Escape, Tab, ArrowDown).",
      inputSchema: schema({ key: s("Key name") }, ["key"]),
    },
    {
      name: "browser_scroll",
      description: "Scroll the active In-App Chromium Browser vertically by deltaY pixels (positive = down, negative = up).",
      inputSchema: schema({ delta_y: n("Pixels to scroll vertically (default 500)") }),
    },
    {
      name: "browser_screenshot",
      description: "Capture a PNG screenshot of the active In-App Chromium Browser viewport and return its saved file path.",
      inputSchema: schema({}),
    },
    {
      name: "browser_console_errors",
      description: "Return recent console errors/warnings and failed network requests (4xx/5xx) captured via CDP on the active tab.",
      inputSchema: schema({}),
    },
    ...settingsMCPTools(),
    ...desktopPetMCPTools(),
    ...tailnetMCPTools(),
    ...inboxMCPTools(),
    ...scheduledJobMCPTools(),
  ];
}

/**
 * Orchestrator MCP tools for reading and updating all Conductor UI settings
 * (providers/models, language, voice/notifications, worktree integration & auto-land,
 * subagent guardrails, usage budgets & quota display, layout, remote access, and app updates)
 * with strict validation, secret masking, and immediate UI synchronization.
 */
export function settingsMCPTools(): MCPToolDefinition[] {
  const s = (description: string) => ({ type: "string", description });
  const b = (description: string) => ({ type: "boolean", description });
  const n = (description: string) => ({ type: "number", description });
  const nullableString = (description: string) => ({
    type: ["string", "null"],
    description,
  });
  const nullableNumber = (description: string) => ({
    type: ["number", "null"],
    description,
  });
  const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
    type: "object",
    properties,
    required,
  });

  return [
    {
      name: "get_settings",
      description:
        "Read Conductor's current settings, available providers & model catalogs, language, voice/TTS notification settings, global & per-project Git worktree integration modes, auto-land toggle, parallel subagent guardrails, independent code review config, usage budgets & quota display mode, layout visibility, Remote Access status, Tailnet multi-node state, and App Update status. Secret tokens are always masked.",
      inputSchema: schema({
        section: s(
          "Optional section filter: all (default) | models | language | voice | integration | subagents | code_review | usage | layout | remote_access | tailnet | app_update | desktop_pet",
        ),
        include_model_catalog: b(
          "Include full per-provider model lists and supported efforts when reading models (default: true)",
        ),
      }),
    },
    {
      name: "update_settings",
      description:
        "Atomically validate, persist, and immediately sync partial updates to Conductor's settings (UI updates live). Supports changing chat/worker providers, models & efforts, UI/output language, voice readback & auto-send, global & per-project worktree integration modes, auto-land, subagent guardrails, independent code review config, usage budgets & quota display mode, sidebar/right-pane visibility, Remote Access server (enable/port/token regeneration), and App Update preferences.",
      inputSchema: schema({
        chat_provider: s("Front-Desk Main Chat provider: codex | agy | claude"),
        chat_model: s("Front-Desk Main Chat model ID or display name"),
        chat_effort: nullableString(
          "Front-Desk reasoning effort (e.g. minimal | low | medium | high), or null to use model default",
        ),
        worker_provider: s("Background Project Worker provider: codex | agy | claude"),
        worker_model: s("Background Project Worker model ID or display name"),
        worker_effort: nullableString(
          "Background Worker reasoning effort, or null to use model default",
        ),
        preferred_language: s("UI & agent output language preference: ja | en | auto"),
        voice_readback_enabled: b(
          "Enable/disable OS TTS automatic voice readback of completed replies and task notifications",
        ),
        voice_auto_send: b("Enable/disable auto-sending voice input when speech recognition ends"),
        default_integration_mode: s(
          "Global default Git worktree integration mode: feature-branch | per-task-pr | direct",
        ),
        auto_land_on_complete: b(
          "Automatically Land completed worker worktrees (or push branch in per-task-pr mode)",
        ),
        project_integration_modes: {
          type: "array",
          description:
            "Per-project worktree integration mode overrides (pass integration_mode: null or 'default' to clear override)",
          items: {
            type: "object",
            properties: {
              project: s("Target project ID, name, or path"),
              integration_mode: nullableString(
                "feature-branch | per-task-pr | direct | default (or null to inherit global default)",
              ),
            },
            required: ["project", "integration_mode"],
          },
        },
        subagent_guardrails: {
          type: "object",
          description: "Partial update for autonomous in-task parallel subagent guardrails",
          properties: {
            enabled: b("Enable/disable depth=1 parallel subagent spawning for workers"),
            max_concurrent_per_task: nullableNumber(
              "Max concurrent subagents per task (integer >= 1, or null for unlimited)",
            ),
            max_concurrent_global: nullableNumber(
              "Max concurrent subagents across Conductor (integer >= 1, or null for unlimited)",
            ),
            max_total_spawns_per_task: nullableNumber(
              "Max cumulative subagent spawns per task (integer >= 1, or null for unlimited)",
            ),
            inactivity_timeout_ms: n("Inactivity watchdog timeout in milliseconds (>= 1000)"),
            task_budget_soft_warn_usd: nullableNumber(
              "Soft USD budget warning threshold per task (> 0, or null for unlimited)",
            ),
            task_budget_hard_cap_usd: nullableNumber(
              "Hard USD budget cap per task (> 0, or null for unlimited)",
            ),
            task_token_hard_cap: nullableNumber(
              "Hard token cap per task (integer >= 1, or null for unlimited)",
            ),
            default_model_tier: s(
              "Default subagent model tier: inherit | strong | balanced | fast",
            ),
            reset_limits_to_unlimited: b(
              "Set true to reset all subagent concurrency, USD budget, and token caps back to unlimited (null)",
            ),
          },
        },
        code_review: {
          type: "object",
          description: "Partial update for independent code review settings",
          properties: {
            enabled: b("Enable or disable independent code review"),
            auto_review_on_complete: b(
              "Automatically run code review when a worker task completes",
            ),
            execution_mode: s("Review sandbox execution mode: auto | verify_only | read_only"),
            enable_browser_verification: b(
              "Allow localhost browser verification during UI reviews",
            ),
            use_ephemeral_verify_worktree: b(
              "Use an ephemeral copy worktree when running verify_only checks",
            ),
            verify_commands: {
              type: "array",
              description: "Deterministic verification commands executed before AI review",
              items: { type: "string" },
            },
            review_after_conflict_resolve: b(
              "Run code review again after automated merge conflict resolution",
            ),
            skip_docs_only: b("Skip code review when only documentation files changed"),
            model_strategy: s(
              "Reviewer model selection strategy: fixed | cross_provider_auto | same_provider_fresh",
            ),
            cross_provider_priority: {
              type: "array",
              description:
                "Ordered provider preference for cross_provider_auto (codex | agy | claude)",
              items: { type: "string" },
            },
            reviewer_provider: nullableString(
              "Fixed reviewer provider (codex | agy | claude), or null",
            ),
            reviewer_model: nullableString("Fixed reviewer model ID, or null"),
            reviewer_effort: nullableString("Reviewer reasoning effort, or null"),
            auto_fix_blockers: b("Automatically trigger worker fix rounds for blocker findings"),
            max_fix_iterations: n("Maximum automatic review-fix iterations (integer >= 0)"),
            land_gate_policy: s("Land gate policy: off | warn | block_on_blocker"),
            on_review_error: s("Review error policy: block_autoland | warn_and_continue"),
            inactivity_timeout_ms: n(
              "Reviewer inactivity watchdog timeout in milliseconds (clamped to 30000-1800000, default 600000)",
            ),
            custom_instructions: nullableString(
              "Optional custom review instructions appended to reviewer prompt, or null",
            ),
          },
        },
        usage_budgets: {
          type: "object",
          description: "Partial update for weekly and monthly usage consumption budget gauges",
          properties: {
            weekly: {
              type: "object",
              properties: {
                unit: s("Budget unit: usd | tokens"),
                limit: n("Positive numeric budget limit"),
              },
            },
            monthly: {
              type: "object",
              properties: {
                unit: s("Budget unit: usd | tokens"),
                limit: n("Positive numeric budget limit"),
              },
            },
            reset_to_defaults: b("Set true to reset weekly ($25) and monthly ($100) budgets to defaults"),
          },
        },
        quota_display_mode: s("Provider quota bar display mode: remaining | used"),
        clear_usage_records: b("Set true to clear local token/cost usage history records"),
        refresh_provider_quotas: b("Set true to immediately refresh live provider rate-limit quotas"),
        show_task_sidebar: b("Show or hide the left Agent Tasks sidebar"),
        show_browser_pane: b("Show or hide the right Unified Browser/Markdown/Code/Terminal pane"),
        remote_access_enabled: b("Enable or disable the Tailscale/Mobile Remote Bridge server"),
        remote_access_port: n("Remote Bridge listening TCP port (1-65535)"),
        regenerate_remote_access_token: b(
          "Set true to rotate/regenerate the Remote Bridge Bearer token (invalidates existing sessions; returned token is masked)",
        ),
        refresh_remote_access_status: b(
          "Set true to refresh Tailscale MagicDNS / Tailscale IP / LAN IP detection",
        ),
        apply_update_on_quit: b(
          "Enable or disable automatic installation of a staged app update on quit",
        ),
        check_for_updates: b("Set true to trigger an immediate GitHub Releases app update check"),
        desktop_pet_enabled: b(
          "macOS Desktop Pet: enable (auto-start with Conductor & launch now) or disable (stop now)",
        ),
        desktop_pet_stop_on_quit: b(
          "macOS Desktop Pet: automatically quit ConductorPet.app when Conductor quits",
        ),
        desktop_pet_display_mode: s(
          "macOS Desktop Pet display mode: full_wallpaper_room | gadget_room | floating",
        ),
        desktop_pet_scale: n("macOS Desktop Pet pixel scale multiplier: 2 | 3 | 4 | 5"),
        desktop_pet_show_room: b("macOS Desktop Pet: show or hide pixel-art room background"),
        desktop_pet_walk_enabled: b("macOS Desktop Pet: enable or disable autonomous room strolling"),
        desktop_pet_auto_evacuate: b(
          "macOS Desktop Pet: automatically evacuate to macOS menu bar when desktop is occluded",
        ),
        desktop_pet_join_all_spaces: b("macOS Desktop Pet: appear across all macOS Spaces"),
      }),
    },
  ];
}

/**
 * Orchestrator MCP tools for controlling and hot-reloading Conductor's built-in macOS Desktop Pet
 * (`conductor-data/desktop-pet/`).
 */
export function desktopPetMCPTools(): MCPToolDefinition[] {
  const s = (description: string) => ({ type: "string", description });
  const b = (description: string) => ({ type: "boolean", description });
  const n = (description: string) => ({ type: "number", description });
  const nullableString = (description: string) => ({
    type: ["string", "null"],
    description,
  });
  const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
    type: "object",
    properties,
    required,
  });

  return [
    {
      name: "get_desktop_pet_status",
      description:
        "Inspect Conductor's built-in macOS Desktop Pet (`conductor-data/desktop-pet/`): running status, PID, window preferences (display mode, scale, walk, menu-bar auto-evacuation), current `room_config.json`, `character_config.json`, custom sprites in `custom_sprites/`, and hot-reload counters.",
      inputSchema: schema({}),
    },
    {
      name: "control_desktop_pet",
      description:
        "Control Conductor's built-in macOS Desktop Pet lifecycle and runtime actions: start, stop, restart, reload configs, speak a speech-bubble message (`say`), update window preferences (`full_wallpaper_room` | `gadget_room` | `floating`, scale 2-5, walk, auto-evacuation), open summary popover / room customizer, or capture a live PNG snapshot (`capture_snapshot`).",
      inputSchema: schema({
        action: s(
          "Action: start | stop | restart | reload | say | update_preferences | open_popover | open_room_customizer | capture_snapshot",
        ),
        enabled: b("Optional: update persistent auto-start enabled setting"),
        stop_on_quit: b("Optional: update stop-on-Conductor-quit setting"),
        text: s("Speech-bubble text when action is 'say'"),
        duration_seconds: n("Speech-bubble display duration in seconds (default 5)"),
        display_mode: s(
          "Display mode when action is 'update_preferences': full_wallpaper_room | gadget_room | floating",
        ),
        scale: n("Pixel scale multiplier (2, 3, 4, or 5) when action is 'update_preferences'"),
        visible: b("Show or hide desktop pet window"),
        show_room: b("Show or hide pixel-art room background"),
        walk_enabled: b("Enable or disable autonomous strolling"),
        auto_evacuate: b("Automatically move to macOS menu bar when desktop is covered"),
        join_all_spaces: b("Join all macOS Spaces"),
        output_path: s("Destination PNG path when action is 'capture_snapshot'"),
      }),
    },
    {
      name: "customize_desktop_pet",
      description:
        "Hot-reload Conductor's macOS Desktop Pet motion, room, and character appearance immediately (~50-100ms via FSEvents, zero restart). Supports Japanese/English `motion_prompt` for walking, idle and working behavior, natural-language `room_prompt`, structured `room` config (theme, time, weather, lighting, furniture, custom colors, custom background PNG), structured `character` config (name, hairStyle, hairColor, eyeColor, outfitStyle, outfitColor, ribbonColor, accessories, customDialogues), and installing/clearing custom 48x48 pixel-art PNGs in `custom_sprites/`.",
      inputSchema: schema({
        motion_prompt: s(
          "Japanese or English motion request (e.g. ゆっくり歩いて, 待機中にたまにジャンプ, 作業中はじっとして, or walk slowly). If any motion is unsupported, the whole customization is rejected. See motion_interpretation.patch and .unsupported in the response.",
        ),
        room_prompt: s(
          "Natural-language room makeover prompt in Japanese or English (e.g. '夜のサイバーパンクな書斎、デュアルモニターと猫を追加')",
        ),
        reset_room: b("Reset room_config.json to default cozy_wood room"),
        room: {
          type: "object",
          description: "Structured partial patch merged into room_config.json",
          properties: {
            theme: s(
              "cozy_wood | cafe | cyberpunk | botanical | pastel | washitsu | minimal",
            ),
            time_of_day: s("auto | morning | day | sunset | night"),
            weather: s("clear | rain | snow"),
            lighting: s("natural | warm | neon | dim"),
            furniture: {
              type: "object",
              properties: {
                has_window: b("Show window"),
                has_desk: b("Show PC desk"),
                dual_monitor: b("Dual-monitor PC setup"),
                has_bookshelf: b("Show bookshelf"),
                plant_level: n("Houseplant level 0..3"),
                has_rug: b("Show rug"),
                lounge_type: s("sofa | bed | kotatsu | none"),
                has_cat: b("Add pixel cat"),
                has_coffee_corner: b("Show coffee corner"),
                has_floor_lamp: b("Show floor lamp"),
                has_wall_art: b("Show wall art"),
                has_wall_clock: b("Show wall clock"),
                has_aquarium: b("Show aquarium"),
              },
            },
            custom_colors: {
              type: ["object", "null"],
              properties: {
                wall_hex: nullableString("#RRGGBB wall tint"),
                floor_hex: nullableString("#RRGGBB floor tint"),
                rug_hex: nullableString("#RRGGBB rug tint"),
                accent_hex: nullableString("#RRGGBB accent tint"),
              },
            },
            custom_background_image_path: nullableString(
              "Custom background PNG path (absolute, ~/..., relative to desktop-pet/, or null to clear)",
            ),
          },
        },
        reset_character: b("Reset character_config.json to default Conductor-chan"),
        character: {
          type: "object",
          description: "Structured partial patch merged into character_config.json",
          properties: {
            name: s("Character display name"),
            hair_style: s("twintails | short_bob | long_straight | ponytail | twin_buns"),
            hair_color: s("#RRGGBB or color preset (sakura, blonde, silver, black, mint, lavender, etc.)"),
            eye_color: s("#RRGGBB or color preset (sapphire, emerald, ruby, amber, lavender, etc.)"),
            skin_tone: nullableString("#RRGGBB, preset (fair, peach, warm, tan), or null for default"),
            outfit_style: s("conductor_uniform | hoodie | maid | cardigan | sailor"),
            outfit_color: s("#RRGGBB or color preset"),
            ribbon_color: s("#RRGGBB or color preset"),
            collar_bow_color: nullableString("#RRGGBB, preset, or null for default"),
            shoe_color: nullableString("#RRGGBB, preset, or null for default"),
            accessories: {
              type: "array",
              items: { type: "string" },
              description:
                "Overlay accessories: cat_ears | headphones | glasses | beret | crown | halo | flower_clip | scarf",
            },
            use_custom_sprites: b("Prefer custom PNGs in custom_sprites/ when true"),
            custom_dialogues: {
              type: ["object", "null"],
              properties: {
                greeting: nullableString("Reaction line shown right after hot-reload"),
                idle: { type: "array", items: { type: "string" } },
                working: { type: "array", items: { type: "string" } },
                needs_input: { type: "array", items: { type: "string" } },
                needs_review: { type: "array", items: { type: "string" } },
                failed: { type: "array", items: { type: "string" } },
                sleep: { type: "array", items: { type: "string" } },
                picked_up: { type: "array", items: { type: "string" } },
                landing: { type: "array", items: { type: "string" } },
              },
            },
          },
        },
        install_sprites: {
          type: "array",
          description:
            "Copy custom pixel-art PNG files into custom_sprites/ (e.g. target_name: 'idle_0.png', 'idle.png', 'spritesheet.png', 'menubar_icon.png')",
          items: {
            type: "object",
            properties: {
              target_name: s("Target filename inside custom_sprites/"),
              source_path: s("Local path to source PNG file"),
            },
            required: ["target_name", "source_path"],
          },
        },
        clear_custom_sprites: b("Remove all custom PNGs from custom_sprites/"),
      }),
    },
  ];
}

/**
 * Orchestrator MCP tools for Tailnet (Tailscale) multi-node remote Conductor management.
 * All saved Bearer tokens are masked in responses.
 */
export function tailnetMCPTools(): MCPToolDefinition[] {
  const s = (description: string) => ({ type: "string", description });
  const b = (description: string) => ({ type: "boolean", description });
  const n = (description: string) => ({ type: "number", description });
  const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
    type: "object",
    properties,
    required,
  });

  return [
    {
      name: "list_tailnet_nodes",
      description:
        "Inspect Tailnet multi-node state: active target node ('local' or remote), registered remote Conductor nodes (with masked tokens and health status), and optionally discovered Tailscale peers.",
      inputSchema: schema({
        discover_peers: b("Set true to scan Tailscale CLI for peers on your tailnet before returning"),
        check_health: b("Set true to probe live health/latency of registered remote nodes"),
        node_id: s("Optional specific node ID, label, or host to health-check when check_health is true"),
      }),
    },
    {
      name: "upsert_tailnet_node",
      description:
        "Register a new remote Tailnet Conductor node or update an existing one (either via a `conductor://connect?...` pairing URI in `connect_uri` or explicit `host`/`port`/`scheme`/`token`/`label`). Enforces Tailscale/Tailnet host boundary unless `allow_non_tailnet: true`. Never echoes raw Bearer tokens.",
      inputSchema: schema({
        node_id: s("Optional existing node ID (or label/host) when updating an existing node"),
        label: s("Optional human-readable device label"),
        connect_uri: s("Optional one-paste `conductor://connect?...` or JSON pairing payload"),
        scheme: s("Endpoint protocol: http (default) | https"),
        host: s("Tailscale IP (100.x.y.z / fd7a:...), MagicDNS hostname (*.ts.net), or LAN host"),
        port: n("Remote Bridge TCP port (default: 4789)"),
        token: s("Remote Bridge Bearer token (omit while editing an existing node to keep saved token)"),
        allow_non_tailnet: b("Explicit opt-in to allow hosts outside Tailscale/Tailnet/LAN boundaries"),
        check_health: b("Set true to immediately run a health check after saving"),
      }),
    },
    {
      name: "remove_tailnet_node",
      description:
        "Remove a registered remote Tailnet Conductor node by `node_id` (ID, label, or host). Automatically switches back to 'local' if the removed node was active.",
      inputSchema: schema(
        { node_id: s("Registered Tailnet node ID, label, or host to remove") },
        ["node_id"],
      ),
    },
    {
      name: "select_tailnet_node",
      description:
        "Switch Conductor's active target workspace between 'local' (this machine) and any registered remote Tailnet node (`node_id`, label, or host).",
      inputSchema: schema(
        { node_id: s("'local' to switch back to this machine, or a registered remote node ID/label/host") },
        ["node_id"],
      ),
    },
  ];
}

/**
 * Generic, service-agnostic Inbox MCP tools exposed on both `/mcp` (Orchestrator & Scheduled Jobs)
 * and `/mcp/worker` (depth=0 parent workers).
 */
export function inboxMCPTools(options?: { includeWorkerToken?: boolean }): MCPToolDefinition[] {
  const s = (description: string) => ({ type: "string", description });
  const b = (description: string) => ({ type: "boolean", description });
  const n = (description: string) => ({ type: "number", description });
  const workerTokenProp = options?.includeWorkerToken
    ? {
        worker_token: s(
          "Per-task worker session token provided in your instructions (required for Codex workers; auto-attached via URL/header for AGY and Claude)",
        ),
      }
    : {};
  const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
    type: "object",
    properties: {
      ...properties,
      ...workerTokenProp,
    },
    required,
  });

  return [
    {
      name: "upsert_inbox_item",
      description:
        "Idempotently register or update an actionable item in Conductor's generic Inbox using a stable deduplication key (`source_key`). Preserves `done`/`dismissed`/`converted` status on routine re-polling unless `reopen: true` or an explicit `status` is passed.",
      inputSchema: schema(
        {
          source_key: s(
            "Required stable unique deduplication key (e.g. message ID, permalink, or repo#number) so repeated runs update instead of duplicating",
          ),
          source: s("Required free-form source label (e.g. Slack, Teams, Outlook, GitHub, Email)"),
          title: s("Required short actionable title"),
          summary: s("Concise summary of background context and required action"),
          priority: s("Priority level: high | medium | low (default: medium)"),
          status: s("Optional explicit status: open | done | dismissed | converted"),
          reopen: b("Set true to reopen an already done/dismissed/converted item back to open"),
          sender: s("Optional sender/author display name"),
          channel: s("Optional channel, folder, thread, or repository label"),
          due_at: s("Optional deadline as ISO-8601 timestamp (e.g. 2026-12-05T18:00:00+09:00) or date string"),
          source_url: s("Optional deep link or web URL to the original message/item (http/https/mailto/slack/msteams)"),
          suggested_prompt: s("Optional concrete worker prompt used when the user clicks 'Start Agent Task'"),
          suggested_project: s("Optional registered project name or ID hint for task conversion"),
          tags: {
            type: "array",
            items: { type: "string" },
            description: "Optional short tags (up to 12)",
          },
          related_task_id: s("Optional linked Conductor AgentTask ID"),
          scheduled_job_id: s("Optional ScheduledJob ID (auto-populated when called by a scheduled job)"),
        },
        ["source_key", "source", "title"],
      ),
    },
    {
      name: "list_inbox_items",
      description:
        "List Conductor Inbox items sorted by priority (high -> medium -> low), due date, and recency, with optional status/priority/source/query filters.",
      inputSchema: schema({
        status: s("Status filter: all | open (default) | converted | done | dismissed"),
        priority: s("Priority filter: all (default) | high | medium | low"),
        source: s("Optional source label filter (case-insensitive exact match)"),
        query: s("Optional case-insensitive search substring"),
        limit: n("Max items to return (default 50, max 200)"),
      }),
    },
    {
      name: "update_inbox_item",
      description:
        "Update an existing Conductor Inbox item by `item_id` (UUID or `source_key`), e.g. changing status (`open` | `done` | `dismissed` | `converted`), priority, summary, due date, or related task ID.",
      inputSchema: schema(
        {
          item_id: s("Inbox item ID (UUID) or `source_key`"),
          status: s("New status: open | done | dismissed | converted"),
          priority: s("New priority: high | medium | low"),
          title: s("Updated title"),
          summary: s("Updated summary"),
          source: s("Updated source label"),
          sender: s("Updated sender"),
          channel: s("Updated channel/location"),
          due_at: s("Updated deadline ISO string (empty string clears)"),
          source_url: s("Updated source URL (empty string clears)"),
          suggested_prompt: s("Updated suggested worker prompt"),
          suggested_project: s("Updated suggested project name or ID"),
          related_task_id: s("Updated linked AgentTask ID"),
          tags: {
            type: "array",
            items: { type: "string" },
            description: "Updated tags array",
          },
        },
        ["item_id"],
      ),
    },
    {
      name: "delete_inbox_item",
      description: "Permanently delete a Conductor Inbox item by `item_id` (UUID or `source_key`).",
      inputSchema: schema({ item_id: s("Inbox item ID (UUID) or `source_key`") }, ["item_id"]),
    },
  ];
}

/**
 * Orchestrator MCP tools for full CRUD and execution control of generic Scheduled Agent Jobs.
 */
export function scheduledJobMCPTools(): MCPToolDefinition[] {
  const s = (description: string) => ({ type: "string", description });
  const b = (description: string) => ({ type: "boolean", description });
  const n = (description: string) => ({ type: "number", description });
  const nullableString = (description: string) => ({
    type: ["string", "null"],
    description,
  });
  const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
    type: "object",
    properties,
    required,
  });

  return [
    {
      name: "list_scheduled_jobs",
      description:
        "List configured generic Scheduled Agent Jobs, their schedule, enabled state, target project/provider/model, last run status, next run time, and last error. Optionally include full execution prompts or starter templates.",
      inputSchema: schema({
        include_prompts: b("Set true to include each job's full execution `prompt`"),
        include_templates: b("Set true to also return built-in starter `templates`"),
      }),
    },
    {
      name: "create_scheduled_job",
      description:
        "Create a new Scheduled Agent Job (from scratch, from a built-in `template_id` such as 'external-messages-triage' | 'repo-pr-ci-watch' | 'daily-priority-digest', or duplicated from `copy_from_job_id`) with interval or 5-field cron scheduling.",
      inputSchema: schema({
        name: s("Job display name (required unless `template_id` or `copy_from_job_id` provides a default)"),
        prompt: s("Execution prompt for the scheduled agent run (required unless `template_id` or `copy_from_job_id` provides a default)"),
        template_id: s(
          "Optional starter template ID: external-messages-triage | repo-pr-ci-watch | daily-priority-digest",
        ),
        copy_from_job_id: s("Optional existing job ID or exact job name to duplicate from"),
        description: nullableString("Optional short job description"),
        enabled: b("Whether automatic scheduled execution is enabled (default: true)"),
        schedule_kind: s("Schedule type: interval (default) | cron"),
        interval_minutes: n("Interval in minutes (1-10080) when schedule_kind is 'interval'"),
        cron_expression: s("5-field local-time cron expression (e.g. '*/30 9-19 * * 1-5') when schedule_kind is 'cron'"),
        project: nullableString("Optional target project ID, name, or path (or 'General'/null for General workspace)"),
        provider: nullableString("Optional provider override: codex | agy | claude | default (null)"),
        model: nullableString("Optional model override (or null for provider default)"),
      }),
    },
    {
      name: "update_scheduled_job",
      description:
        "Partially update an existing Scheduled Agent Job by `job_id` (UUID or exact `name`) — including toggling `enabled`, editing `schedule_kind`/`interval_minutes`/`cron_expression`, changing `project`/`provider`/`model`, or updating `name`/`description`/`prompt`.",
      inputSchema: schema(
        {
          job_id: s("Target scheduled job ID or exact job name"),
          name: s("Updated job name"),
          description: nullableString("Updated description (null or empty string clears)"),
          enabled: b("Enable or disable scheduled runs"),
          schedule_kind: s("Updated schedule type: interval | cron"),
          interval_minutes: n("Updated interval in minutes (1-10080)"),
          cron_expression: s("Updated 5-field cron expression"),
          prompt: s("Updated execution prompt"),
          project: nullableString("Updated target project ID, name, or path (null or 'General' clears)"),
          provider: nullableString("Updated provider override: codex | agy | claude | default (null)"),
          model: nullableString("Updated model override (null or 'default' clears)"),
        },
        ["job_id"],
      ),
    },
    {
      name: "delete_scheduled_job",
      description:
        "Delete a Scheduled Agent Job by `job_id` (UUID or exact `name`). Automatically cancels any in-flight run first.",
      inputSchema: schema({ job_id: s("Scheduled job ID or exact job name to delete") }, ["job_id"]),
    },
    {
      name: "run_scheduled_job",
      description: "Trigger an immediate manual run of a configured Scheduled Agent Job by `job_id` or exact `name`.",
      inputSchema: schema({ job_id: s("Scheduled job ID or exact job name") }, ["job_id"]),
    },
    {
      name: "cancel_scheduled_job",
      description: "Stop/cancel an in-flight execution of a currently running Scheduled Agent Job by `job_id` or exact `name`.",
      inputSchema: schema({ job_id: s("Scheduled job ID or exact job name") }, ["job_id"]),
    },
  ];
}

/**
 * Worker-to-Main-Chat communication tools exposed on `/mcp/worker` to depth=0 parent workers.
 * Enables workers to proactively notify Main Chat or pause cleanly in `needs_input` when user action is required.
 */
export function workerChatMCPTools(): MCPToolDefinition[] {
  const s = (description: string) => ({ type: "string", description });
  const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
    type: "object",
    properties,
    required,
  });

  return [
    {
      name: "request_user_action",
      description:
        "Pause this task in `needs_input` (waiting for user action) and immediately send an attention-grabbing message to Conductor's Main Chat. Use this INSTEAD of finishing with a normal completion report whenever you are blocked on user action or input (e.g., login/session expiry, MFA/2FA/CAPTCHA/anti-bot challenge, missing credentials/permissions, destructive-action approval, or a product/architecture decision). Auto-land will be skipped so unfinished work is never treated as completed. After calling this tool, end your turn promptly and wait for the user to resume you via `send_to_worker`.",
      inputSchema: schema(
        {
          summary: s(
            "Short 1-line summary of what user action is needed (e.g. 'AWS SSO ログインが必要です', 'デプロイ先環境の確認が必要です')",
          ),
          message: s(
            "Clear Markdown message to post to Main Chat explaining what blocked progress, exact steps or choices for the user, and any relevant URLs/paths",
          ),
          kind: s("Optional category: login | mfa | approval | decision | manual_step | other (default: other)"),
          resume_hint: s(
            "Optional guidance on how the user should resume this task after completing the action (e.g. 'ログイン完了後、チャットで「再開して」と送ってください')",
          ),
          worker_token: s(
            "Per-task worker session token provided in your instructions (required for Codex workers; auto-attached via URL/header for AGY and Claude)",
          ),
        },
        ["summary", "message"],
      ),
    },
    {
      name: "send_message_to_chat",
      description:
        "Proactively post a message from this worker to Conductor's Main Chat while continuing execution (e.g., milestone progress, important findings, early warnings, or preview URLs) WITHOUT pausing or completing the task. If you are blocked and require user action/input before continuing, call `request_user_action` instead.",
      inputSchema: schema(
        {
          message: s("Concise Markdown message to post to Main Chat"),
          title: s("Optional short heading/label for the message (e.g. '進捗共有', '確認依頼')"),
          worker_token: s(
            "Per-task worker session token provided in your instructions (required for Codex workers; auto-attached via URL/header for AGY and Claude)",
          ),
        },
        ["message"],
      ),
    },
  ];
}

const WORKER_TOKEN_SCHEMA_PROPERTY = {
  type: "string",
  description:
    "Per-task worker session token provided in your instructions (required for Codex workers; auto-attached via URL/header for AGY and Claude)",
} as const;

function withWorkerTokenProperty(tool: MCPToolDefinition): MCPToolDefinition {
  const rawSchema = tool.inputSchema ?? { type: "object", properties: {}, required: [] };
  const rawProps =
    typeof rawSchema.properties === "object" &&
    rawSchema.properties !== null &&
    !Array.isArray(rawSchema.properties)
      ? (rawSchema.properties as Record<string, unknown>)
      : {};
  if ("worker_token" in rawProps) {
    return tool;
  }
  return {
    ...tool,
    inputSchema: {
      ...rawSchema,
      properties: {
        ...rawProps,
        worker_token: { ...WORKER_TOKEN_SCHEMA_PROPERTY },
      },
    },
  };
}

/**
 * Full set of Worker MCP tools exposed on `/mcp/worker` to depth=0 parent workers:
 * - Worker-specific tools: Main Chat communication / user-action escalation + autonomous in-task subagent orchestration
 * - All Conductor Orchestrator tools (projects, tasks/workers, chat history, Chromium browser,
 *   credentials, settings, Desktop Pet, Tailnet, Inbox, and Scheduled Agent Jobs),
 *   each augmented with optional `worker_token` for Codex worker session authentication.
 */
export function workerMCPTools(): MCPToolDefinition[] {
  const workerSpecific: MCPToolDefinition[] = [
    ...workerChatMCPTools(),
    ...workerSubagentMCPTools(),
  ];
  const seen = new Set(workerSpecific.map((tool) => tool.name));
  const conductorTools = conductorMCPTools()
    .filter((tool) => !seen.has(tool.name))
    .map((tool) => withWorkerTokenProperty(tool));
  return [...workerSpecific, ...conductorTools];
}

/**
 * Worker-scoped MCP tools exposed exclusively on `/mcp/worker` to depth=0 parent workers.
 * Leaf subagents (depth=1) never receive this MCP server.
 */
export function workerSubagentMCPTools(): MCPToolDefinition[] {
  const s = (description: string) => ({ type: "string", description });
  const b = (description: string) => ({ type: "boolean", description });
  const n = (description: string) => ({ type: "number", description });
  const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
    type: "object",
    properties,
    required,
  });

  return [
    {
      name: "spawn_subagents",
      description:
        "Spawn one or more depth=1 parallel subagents inside your current task workspace. Each writable subagent in shared mode MUST declare non-overlapping `owned_paths` (directories or files relative to workspace root) so concurrent edits never collide. Read-only research/review subagents can set `read_only: true` without path leases.",
      inputSchema: schema(
        {
          subagents: {
            type: "array",
            description: "List of independent subagents to launch in parallel",
            items: {
              type: "object",
              properties: {
                role: s("Short role name shown in the UI (e.g. 'Tree Model', 'API Tests')"),
                title: s("Concise subtask title describing the concrete deliverable"),
                prompt: s(
                  "Detailed self-contained instructions, contract/interface references, and acceptance criteria for this subagent",
                ),
                workspace_mode: s("shared (default) | isolated"),
                owned_paths: {
                  type: "array",
                  items: { type: "string" },
                  description:
                    "Relative file or directory paths exclusively owned by this subagent (required when read_only is false in shared mode)",
                },
                read_only: b("Set true for research/inspection subagents that do not write files (default false)"),
                model_tier: s("inherit | strong | balanced | fast (default: configured tier)"),
              },
              required: ["role", "title", "prompt"],
            },
          },
          worker_token: s(
            "Per-task worker session token provided in your system instructions (required for Codex workers; auto-attached via URL/header for AGY and Claude)",
          ),
        },
        ["subagents"],
      ),
    },
    {
      name: "wait_subagents",
      description:
        "Wait for spawned subagents to finish and return their structured outcomes (status, duration, changed_files, violation_paths, final summary, error, and usage). By default waits for all without fail-fast so surviving subagents complete cleanly.",
      inputSchema: schema({
        subagent_ids: {
          type: "array",
          items: { type: "string" },
          description: "Optional list of subagent_ids to wait for (defaults to all subagents in this task)",
        },
        mode: s("all (default) | any"),
        timeout_sec: n(
          "Optional wait timeout in seconds (default 600; returning on wait timeout does not cancel running subagents)",
        ),
        worker_token: s("Per-task worker session token (required for Codex workers)"),
      }),
    },
    {
      name: "get_subagent_status",
      description:
        "Non-blocking check of current status, currentStep, elapsed time, changed files, and output preview for subagents in this task.",
      inputSchema: schema({
        subagent_id: s("Optional subagent_id (omit to list all subagents in this task)"),
        worker_token: s("Per-task worker session token (required for Codex workers)"),
      }),
    },
    {
      name: "cancel_subagent",
      description:
        "Immediately cancel a running or queued subagent and release its path leases.",
      inputSchema: schema(
        {
          subagent_id: s("Subagent ID to cancel"),
          reason: s("Optional cancellation reason"),
          worker_token: s("Per-task worker session token (required for Codex workers)"),
        },
        ["subagent_id"],
      ),
    },
  ];
}

/**
 * Minimal-privilege browser-only MCP tools exposed exclusively on `/mcp/reviewer`
 * during `verify-only` UI reviews. Restricted to localhost/127.0.0.1 URLs with
 * credential injection, task mutation, and settings tools physically absent.
 */
export function reviewerBrowserMCPTools(): MCPToolDefinition[] {
  const s = (description: string) => ({ type: "string", description });
  const b = (description: string) => ({ type: "boolean", description });
  const n = (description: string) => ({ type: "number", description });
  const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
    type: "object",
    properties,
    required,
  });

  return [
    {
      name: "browser_open",
      description:
        "Open a localhost/127.0.0.1 URL in the In-App Chromium Browser for read/verify UI inspection (external hosts are blocked).",
      inputSchema: schema(
        {
          url: s("Localhost URL to open (must be http(s)://localhost:* or http(s)://127.0.0.1:*)"),
          new_tab: b("Open in a new tab (default false)"),
        },
        ["url"],
      ),
    },
    {
      name: "browser_snapshot",
      description:
        "Inspect the active In-App Chromium page: returns URL, title, interactive element refs, visible text excerpt, and console/network error counts.",
      inputSchema: schema({}),
    },
    {
      name: "browser_screenshot",
      description:
        "Capture a PNG screenshot of the active In-App Chromium viewport and return its saved file path.",
      inputSchema: schema({}),
    },
    {
      name: "browser_console_errors",
      description:
        "Return recent console errors/warnings and failed network requests (4xx/5xx) captured via CDP.",
      inputSchema: schema({}),
    },
    {
      name: "browser_click",
      description: "Click an element by ref ID or CSS selector.",
      inputSchema: schema({ target: s("Ref ID or CSS selector") }, ["target"]),
    },
    {
      name: "browser_type",
      description:
        "Type plain test text into an input/textarea (credential secret:// refs are disabled for reviewers).",
      inputSchema: schema(
        {
          target: s("Ref ID or CSS selector"),
          text: s("Plain text to type"),
          clear: b("Clear existing value before typing (default true)"),
          submit: b("Press Enter after typing (default false)"),
        },
        ["target", "text"],
      ),
    },
    {
      name: "browser_press_key",
      description: "Press a keyboard key (e.g. Enter, Escape, Tab).",
      inputSchema: schema({ key: s("Key name") }, ["key"]),
    },
    {
      name: "browser_scroll",
      description: "Scroll the active viewport vertically by delta_y pixels.",
      inputSchema: schema({ delta_y: n("Pixels to scroll vertically (default 500)") }),
    },
  ];
}
