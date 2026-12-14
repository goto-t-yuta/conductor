import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserManager } from "../src/main/browser-manager.js";
import type { CodexAppServerClient } from "../src/main/codex-client.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import { buildWorkerDeveloperInstructions } from "../src/main/controller/prompt-helpers.js";
import {
  LocalMCPServer,
  conductorMCPTools,
  workerChatMCPTools,
  workerMCPTools,
  workerSubagentMCPTools,
} from "../src/main/local-mcp-server.js";
import { StateStore } from "../src/main/state-store.js";
import { SubagentManager } from "../src/main/subagents/subagent-manager.js";
import type { WorkerSessionTokenInfo } from "../src/main/subagents/subagent-types.js";

async function postJsonRpc(
  url: string,
  payload: Record<string, unknown>,
  headers?: Record<string, string>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(headers ?? {}),
    },
    body: JSON.stringify(payload),
  });
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body };
}

describe("LocalMCPServer /mcp vs /mcp/worker isolation and Worker MCP E2E", () => {
  let server: LocalMCPServer | null = null;

  afterEach(async () => {
    if (server) {
      await server.stop();
      server = null;
    }
  });

  it("isolates Orchestrator tools (/mcp) from Parent Worker subagent tools (/mcp/worker)", async () => {
    const completions = new Map<string, (text: string) => void>();
    const manager = new SubagentManager({
      executeSubagent: (req, cb) => {
        completions.set(req.subagentId, (text) =>
          cb.onComplete({ ok: true, finalText: text }),
        );
        return { cancel: () => {} };
      },
      snapshotWorkspace: async () => ({ entries: new Map() }),
      diffWorkspace: async () => [],
    });

    server = new LocalMCPServer(
      conductorMCPTools(),
      async () => ({ text: JSON.stringify({ ok: true }) }),
      {
        workerEndpoint: {
          tools: workerSubagentMCPTools(),
          validateToken: (token, expected) => manager.validateWorkerToken(token, expected),
          handler: async (name, args, auth) => {
            if (name === "spawn_subagents") {
              const res = manager.spawnSubagents(
                auth,
                (args.subagents as Array<{ role: string; title: string; prompt: string; owned_paths?: string[]; read_only?: boolean }>) ?? [],
              );
              return { text: JSON.stringify(res), isError: !res.ok };
            }
            if (name === "get_subagent_status") {
              const runs = manager.getSubagentStatus(
                auth.taskId,
                typeof args.subagent_id === "string" ? args.subagent_id : undefined,
              );
              return { text: JSON.stringify({ ok: true, subagents: runs }) };
            }
            if (name === "wait_subagents") {
              const res = await manager.waitSubagents(auth.taskId, {
                subagentIds: Array.isArray(args.subagent_ids)
                  ? (args.subagent_ids as string[])
                  : undefined,
                mode: args.mode === "any" ? "any" : "all",
              });
              return { text: JSON.stringify(res), isError: !res.ok };
            }
            if (name === "cancel_subagent") {
              const res = await manager.cancelSubagent(
                auth.taskId,
                String(args.subagent_id ?? ""),
                typeof args.reason === "string" ? args.reason : undefined,
              );
              return { text: JSON.stringify(res), isError: !res.ok };
            }
            return { text: "unknown", isError: true };
          },
        },
      },
    );

    const orchUrl = await server.start();
    const auth = manager.issueWorkerToken({
      taskId: "task-e2e",
      generation: 1,
      cwd: "/tmp/worktree",
      projectName: "demo",
      provider: "claude",
      model: "sonnet",
      effort: "medium",
    });
    const workerUrlWithToken = server.getWorkerUrl({
      taskId: "task-e2e",
      generation: 1,
      token: auth.token,
    })!;
    const workerBaseUrl = server.getWorkerUrl()!;

    // 1. /mcp exposes Orchestrator tools (e.g. start_worker), NOT spawn_subagents
    const orchList = await postJsonRpc(
      orchUrl,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      { Authorization: `Bearer ${server.bearerToken}` },
    );
    expect(orchList.status).toBe(200);
    const orchToolNames = ((orchList.body.result as { tools: Array<{ name: string }> }).tools).map(
      (t) => t.name,
    );
    expect(orchToolNames).toContain("start_worker");
    expect(orchToolNames).not.toContain("spawn_subagents");

    // 2. /mcp/worker exposes ONLY worker subagent tools, NOT start_worker or browser_*
    const workerList = await postJsonRpc(
      workerUrlWithToken,
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
    );
    expect(workerList.status).toBe(200);
    const workerTools = (
      workerList.body.result as {
        tools: Array<{
          name: string;
          inputSchema: {
            properties?: Record<string, { items?: { properties?: Record<string, unknown> } }>;
          };
        }>;
      }
    ).tools;
    const workerToolNames = workerTools.map((t) => t.name);
    expect(workerToolNames.sort()).toEqual([
      "cancel_subagent",
      "get_subagent_status",
      "spawn_subagents",
      "wait_subagents",
    ]);
    const spawnTool = workerTools.find((t) => t.name === "spawn_subagents")!;
    const spawnItemProps = spawnTool.inputSchema.properties?.subagents?.items?.properties ?? {};
    expect("timeout_sec" in spawnItemProps).toBe(false);
    const waitTool = workerTools.find((t) => t.name === "wait_subagents")!;
    expect("timeout_sec" in (waitTool.inputSchema.properties ?? {})).toBe(true);

    // 3. Invalid or wrong-generation worker token on /mcp/worker returns HTTP 403
    const badGenUrl = server.getWorkerUrl({
      taskId: "task-e2e",
      generation: 99,
      token: auth.token,
    })!;
    const badGenRes = await postJsonRpc(badGenUrl, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/list",
    });
    expect(badGenRes.status).toBe(403);

    // 4. Codex-style global bearer + args.worker_token flow works end-to-end
    const spawnCall = await postJsonRpc(
      workerBaseUrl,
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "spawn_subagents",
          arguments: {
            worker_token: auth.token,
            subagents: [
              {
                role: "Tree",
                title: "Build Tree.tsx",
                prompt: "Create Tree.tsx",
                owned_paths: ["src/Tree.tsx"],
              },
              {
                role: "Car",
                title: "Build Car.tsx",
                prompt: "Create Car.tsx",
                owned_paths: ["src/Car.tsx"],
              },
            ],
          },
        },
      },
      { Authorization: `Bearer ${server.bearerToken}` },
    );
    expect(spawnCall.status).toBe(200);
    const spawnResult = spawnCall.body.result as {
      isError: boolean;
      content: Array<{ text: string }>;
    };
    expect(spawnResult.isError).toBe(false);
    const spawnedJson = JSON.parse(spawnResult.content[0]!.text) as {
      ok: boolean;
      subagents: Array<{ subagent_id: string; status: string }>;
    };
    expect(spawnedJson.ok).toBe(true);
    expect(spawnedJson.subagents).toHaveLength(2);
    const [treeId, carId] = spawnedJson.subagents.map((s) => s.subagent_id);

    // Non-blocking get_subagent_status via URL token (AGY/Claude style)
    const statusCall = await postJsonRpc(workerUrlWithToken, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "get_subagent_status", arguments: {} },
    });
    const statusPayload = JSON.parse(
      (statusCall.body.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as { ok: boolean; subagents: Array<{ id: string }> };
    expect(statusPayload.subagents.map((s) => s.id)).toEqual([treeId, carId]);

    // Cancel Car, complete Tree, and wait_subagents
    await Promise.resolve();
    await Promise.resolve();
    const cancelCall = await postJsonRpc(workerUrlWithToken, {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: {
        name: "cancel_subagent",
        arguments: { subagent_id: carId, reason: "No longer needed" },
      },
    });
    expect((cancelCall.body.result as { isError: boolean }).isError).toBe(false);

    completions.get(treeId!)?.("Tree built!");
    const waitCall = await postJsonRpc(workerUrlWithToken, {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "wait_subagents", arguments: { mode: "all" } },
    });
    const waitPayload = JSON.parse(
      (waitCall.body.result as { content: Array<{ text: string }> }).content[0]!.text,
    ) as { ok: boolean; subagents: Array<{ subagent_id: string; status: string }> };
    expect(waitPayload.ok).toBe(true);
    expect(waitPayload.subagents.find((s) => s.subagent_id === treeId)?.status).toBe("completed");
    expect(waitPayload.subagents.find((s) => s.subagent_id === carId)?.status).toBe("cancelled");

    // 5. Attempting tools/call with depth=1 is rejected
    const nestedCall = await postJsonRpc(
      workerBaseUrl,
      {
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: {
          name: "spawn_subagents",
          arguments: {
            worker_token: auth.token,
            depth: 1,
            subagents: [{ role: "Nested", title: "Nested", prompt: "no", read_only: true }],
          },
        },
      },
      { Authorization: `Bearer ${server.bearerToken}` },
    );
    expect((nestedCall.body.result as { isError: boolean }).isError).toBe(true);
  });
});

describe("Worker MCP full Conductor tool exposure, E2E execution, and safety guards", () => {
  const tempDirs: string[] = [];
  const activeServers: LocalMCPServer[] = [];
  const activeControllers: ConductorController[] = [];

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  function makeStubBrowser(): BrowserManager {
    return {
      getTabs: () => [],
      getActiveTabId: () => null,
      isPickingElement: () => false,
      restore: () => {},
      getDiagnostics: () => ({ consoleErrors: [], networkErrors: [] }),
    } as unknown as BrowserManager;
  }

  function makeFakeWorkerClient(): CodexAppServerClient {
    let seq = 0;
    return {
      isConnected: () => true,
      onNotification: () => () => {},
      onDisconnect: () => () => {},
      connect: async () => {},
      stop: () => {},
      startThread: async () => `thread-${++seq}`,
      resumeThread: async ({ threadId }: { threadId: string }) => threadId,
      startTurn: async () => `turn-${++seq}`,
      steerTurn: async () => `steer-${++seq}`,
      interruptTurn: async () => {},
    } as unknown as CodexAppServerClient;
  }

  async function callWorkerRpc(
    url: string,
    name: string,
    args: Record<string, unknown> = {},
    headers?: Record<string, string>,
  ): Promise<{ isError: boolean; payload: Record<string, unknown>; rawText: string }> {
    const res = await postJsonRpc(
      url,
      {
        jsonrpc: "2.0",
        id: Math.floor(Math.random() * 100_000) + 1,
        method: "tools/call",
        params: { name, arguments: args },
      },
      headers,
    );
    expect(res.status).toBe(200);
    const rpcResult = res.body.result as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    const rawText = rpcResult.content[0]?.text ?? "{}";
    let payload: Record<string, unknown> = {};
    try {
      payload = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      payload = { raw: rawText };
    }
    return {
      isError: Boolean(rpcResult.isError),
      payload,
      rawText,
    };
  }

  afterEach(async () => {
    while (activeServers.length > 0) {
      await activeServers.pop()!.stop();
    }
    while (activeControllers.length > 0) {
      await activeControllers.pop()!.shutdown();
    }
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("exposes every Conductor MCP tool plus worker-specific tools with optional worker_token and zero duplicates", () => {
    const conductorTools = conductorMCPTools();
    const workerTools = workerMCPTools();
    const workerSpecificNames = [
      ...workerChatMCPTools().map((t) => t.name),
      ...workerSubagentMCPTools().map((t) => t.name),
    ];

    const workerNames = workerTools.map((t) => t.name);
    // No duplicate tool names
    expect(new Set(workerNames).size).toBe(workerNames.length);

    // Every single Conductor tool is exposed on workerMCPTools()
    for (const tool of conductorTools) {
      expect(workerNames).toContain(tool.name);
    }

    // Worker-specific tools are preserved
    for (const name of workerSpecificNames) {
      expect(workerNames).toContain(name);
    }

    // Explicit check of key categories requested
    for (const expectedName of [
      "list_scheduled_jobs",
      "create_scheduled_job",
      "update_scheduled_job",
      "delete_scheduled_job",
      "run_scheduled_job",
      "cancel_scheduled_job",
      "upsert_inbox_item",
      "list_inbox_items",
      "update_inbox_item",
      "delete_inbox_item",
      "get_settings",
      "update_settings",
      "browser_open",
      "browser_snapshot",
      "browser_screenshot",
      "list_credentials",
      "list_projects",
      "register_project",
      "list_tasks",
      "create_task",
      "update_task",
      "start_worker",
      "send_to_worker",
      "stop_worker",
      "get_task_detail",
      "search_chat_history",
      "list_tailnet_nodes",
      "upsert_tailnet_node",
      "get_desktop_pet_status",
      "control_desktop_pet",
      "customize_desktop_pet",
      "request_user_action",
      "send_message_to_chat",
      "spawn_subagents",
      "wait_subagents",
      "get_subagent_status",
      "cancel_subagent",
    ]) {
      expect(workerNames).toContain(expectedName);
    }

    // Every tool on /mcp/worker declares optional `worker_token` for Codex auth,
    // while /mcp (conductorMCPTools) stays clean without `worker_token`.
    for (const tool of workerTools) {
      const schema = tool.inputSchema as {
        properties?: Record<string, unknown>;
        required?: string[];
      };
      expect(schema.properties && "worker_token" in schema.properties).toBe(true);
      expect(schema.required ?? []).not.toContain("worker_token");
    }
    for (const tool of conductorTools) {
      const schema = tool.inputSchema as { properties?: Record<string, unknown> };
      expect(schema.properties && "worker_token" in schema.properties).toBe(false);
    }

    // Worker developer instructions reference Conductor MCP tools without leaking spawn_subagents when disabled
    const workerPrompt = buildWorkerDeveloperInstructions({
      projectName: "demo",
      cwd: "/tmp/demo",
      workerChatProtocol: { enabled: true, workerToken: "tok-xyz", provider: "codex" },
      subagentProtocol: { enabled: false },
    });
    expect(workerPrompt).toContain("create_scheduled_job");
    expect(workerPrompt).toContain("run_scheduled_job");
    expect(workerPrompt).toContain("tok-xyz");
    expect(workerPrompt).not.toContain("spawn_subagents");
  });

  it("executes Conductor MCP tools (scheduled jobs, settings with worker_token, inbox, projects, browser, credentials, tailnet, desktop pet) over /mcp/worker", async () => {
    const dataDir = makeTempDir("conductor-worker-full-mcp-data-");
    const repoDir = makeTempDir("conductor-worker-full-mcp-repo-");
    const cancelSpy = vi.fn();
    let resolveRunningJob: (() => void) | null = null;

    const controller = new ConductorController({
      store: new StateStore(dataDir),
      browser: makeStubBrowser(),
      onSnapshot: () => {},
      workerClient: makeFakeWorkerClient(),
      scheduledJobExecutor: () => ({
        cancel: () => {
          cancelSpy();
          resolveRunningJob?.();
        },
        promise: new Promise<{ ok: boolean; cancelled?: boolean }>((resolve) => {
          resolveRunningJob = () => resolve({ ok: false, cancelled: true });
        }),
      }),
    });
    activeControllers.push(controller);
    controller.registerProject(repoDir, "WorkerTestRepo");

    const internal = controller as unknown as {
      mcpServer: LocalMCPServer | null;
      subagentManager: SubagentManager;
      handleMCPToolCall: (
        name: string,
        args: Record<string, unknown>,
      ) => Promise<{ text: string; isError?: boolean }>;
      handleWorkerMCPToolCall: (
        name: string,
        args: Record<string, unknown>,
        auth: WorkerSessionTokenInfo,
      ) => Promise<{ text: string; isError?: boolean }>;
    };

    const mcpServer = new LocalMCPServer(
      conductorMCPTools(),
      (name, args) => internal.handleMCPToolCall(name, args),
      {
        workerEndpoint: {
          tools: workerMCPTools(),
          validateToken: (token, expected) =>
            internal.subagentManager.validateWorkerToken(token, expected),
          handler: (name, args, auth) => internal.handleWorkerMCPToolCall(name, args, auth),
        },
      },
    );
    activeServers.push(mcpServer);
    await mcpServer.start();
    internal.mcpServer = mcpServer;

    // Seed an active worker task and issue its depth=0 Worker MCP token
    const createRes = await internal.handleMCPToolCall("create_task", {
      title: "Parent Worker Task",
      project_name: "WorkerTestRepo",
      status: "running",
    });
    const parentTask = JSON.parse(createRes.text) as { id: string };
    const auth = internal.subagentManager.issueWorkerToken({
      taskId: parentTask.id,
      generation: 1,
      cwd: repoDir,
      projectName: "WorkerTestRepo",
      provider: "codex",
      model: "gpt-5.4",
      effort: "medium",
    });

    const workerUrlWithToken = mcpServer.getWorkerUrl({
      taskId: parentTask.id,
      generation: 1,
      token: auth.token,
    })!;
    const workerBaseUrl = mcpServer.getWorkerUrl()!;
    const codexHeaders = { Authorization: `Bearer ${mcpServer.bearerToken}` };

    // 1. tools/list on /mcp/worker includes create_scheduled_job, run_scheduled_job, request_user_action, spawn_subagents
    const listRes = await postJsonRpc(workerUrlWithToken, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    });
    expect(listRes.status).toBe(200);
    const listedNames = (
      listRes.body.result as { tools: Array<{ name: string }> }
    ).tools.map((t) => t.name);
    expect(listedNames).toContain("create_scheduled_job");
    expect(listedNames).toContain("run_scheduled_job");
    expect(listedNames).toContain("update_settings");
    expect(listedNames).toContain("request_user_action");
    expect(listedNames).toContain("spawn_subagents");

    // 2. Scheduled Jobs full CRUD + run + cancel via /mcp/worker (Codex-style worker_token in args)
    const createdJob = await callWorkerRpc(
      workerBaseUrl,
      "create_scheduled_job",
      {
        worker_token: auth.token,
        name: "Worker Created Patrol",
        prompt: "Inspect repo status",
        schedule_kind: "interval",
        interval_minutes: 30,
        project: "WorkerTestRepo",
      },
      codexHeaders,
    );
    expect(createdJob.isError).toBe(false);
    const jobId = (createdJob.payload.job as { id: string }).id;
    expect(jobId).toBeTruthy();

    const listedJobs = await callWorkerRpc(workerUrlWithToken, "list_scheduled_jobs", {
      include_prompts: true,
    });
    expect(listedJobs.isError).toBe(false);
    expect(listedJobs.payload.total).toBe(1);

    const updatedJob = await callWorkerRpc(workerUrlWithToken, "update_scheduled_job", {
      job_id: jobId,
      description: "Updated from background worker",
    });
    expect(updatedJob.isError).toBe(false);
    expect((updatedJob.payload.job as { description: string }).description).toBe(
      "Updated from background worker",
    );

    const runJob = await callWorkerRpc(
      workerBaseUrl,
      "run_scheduled_job",
      { worker_token: auth.token, job_id: jobId },
      codexHeaders,
    );
    expect(runJob.isError).toBe(false);
    expect(controller.listScheduledJobs().find((j) => j.id === jobId)?.lastStatus).toBe("running");

    const cancelJob = await callWorkerRpc(workerUrlWithToken, "cancel_scheduled_job", {
      job_id: jobId,
    });
    expect(cancelJob.isError).toBe(false);
    expect(cancelSpy).toHaveBeenCalledTimes(1);

    const deleteJob = await callWorkerRpc(workerUrlWithToken, "delete_scheduled_job", {
      job_id: jobId,
    });
    expect(deleteJob.isError).toBe(false);
    expect(controller.listScheduledJobs()).toHaveLength(0);

    // 3. Strict-schema tool (`update_settings`) succeeds when Codex sends `worker_token` in args
    const updateSettingsRes = await callWorkerRpc(
      workerBaseUrl,
      "update_settings",
      {
        worker_token: auth.token,
        preferred_language: "en",
      },
      codexHeaders,
    );
    expect(updateSettingsRes.isError).toBe(false);
    expect(controller.getSnapshot().preferredLanguage).toBe("en");

    const getSettingsRes = await callWorkerRpc(workerUrlWithToken, "get_settings", {
      section: "language",
    });
    expect(getSettingsRes.isError).toBe(false);
    expect(
      (getSettingsRes.payload.settings as { language: { preferred_language: string } }).language
        .preferred_language,
    ).toBe("en");

    // 4. Other Conductor categories work cleanly through /mcp/worker
    const upsertInbox = await callWorkerRpc(workerUrlWithToken, "upsert_inbox_item", {
      source_key: "worker:check-1",
      source: "Worker",
      title: "Follow up on CI",
    });
    expect(upsertInbox.isError).toBe(false);

    const projectsRes = await callWorkerRpc(workerUrlWithToken, "list_projects", {});
    expect(projectsRes.isError).toBe(false);
    expect(projectsRes.payload.total).toBeGreaterThanOrEqual(1);

    const credsRes = await callWorkerRpc(workerUrlWithToken, "list_credentials", {});
    expect(credsRes.isError).toBe(false);

    const browserDiagRes = await callWorkerRpc(workerUrlWithToken, "browser_console_errors", {});
    expect(browserDiagRes.isError).toBe(false);

    const tailnetRes = await callWorkerRpc(workerUrlWithToken, "list_tailnet_nodes", {});
    expect(tailnetRes.isError).toBe(false);

    const petRes = await callWorkerRpc(workerUrlWithToken, "get_desktop_pet_status", {});
    expect(petRes.isError).toBe(false);

    // 5. Worker-specific tools remain intact
    const chatRes = await callWorkerRpc(
      workerBaseUrl,
      "send_message_to_chat",
      { worker_token: auth.token, title: "Milestone", message: "Worker MCP works!" },
      codexHeaders,
    );
    expect(chatRes.isError).toBe(false);

    // 6. Unknown tool returns error
    const unknownRes = await callWorkerRpc(workerUrlWithToken, "non_existent_tool", {});
    expect(unknownRes.isError).toBe(true);
    expect(String(unknownRes.payload.error)).toContain("Unknown worker MCP tool");
  });

  it("blocks self-recursion, ancestor cycles, runaway start_worker loops, and isolates Main Chat attribution", async () => {
    const dataDir = makeTempDir("conductor-worker-guards-data-");
    const repoDir = makeTempDir("conductor-worker-guards-repo-");
    const extraRepoDir = makeTempDir("conductor-worker-guards-extra-");

    const controller = new ConductorController({
      store: new StateStore(dataDir),
      browser: makeStubBrowser(),
      onSnapshot: () => {},
      workerClient: makeFakeWorkerClient(),
    });
    activeControllers.push(controller);
    controller.registerProject(repoDir, "GuardRepo");

    const internal = controller as unknown as {
      mcpServer: LocalMCPServer | null;
      subagentManager: SubagentManager;
      handleMCPToolCall: (
        name: string,
        args: Record<string, unknown>,
      ) => Promise<{ text: string; isError?: boolean }>;
      handleWorkerMCPToolCall: (
        name: string,
        args: Record<string, unknown>,
        auth: WorkerSessionTokenInfo,
      ) => Promise<{ text: string; isError?: boolean }>;
      messages: Array<{
        id: string;
        role: string;
        text: string;
        attachments: unknown[];
        toolChips: unknown[];
        mentions?: unknown[];
        inferredMentions?: unknown[];
        replyToMessageId?: string | null;
        isStreaming: boolean;
        createdAt: string;
      }>;
      responderLanes: Array<{ activeAssistantMessageId: string | null }>;
      activeTurnMetrics: Map<string, { usedSearchChatHistory: boolean }>;
    };

    const mcpServer = new LocalMCPServer(
      conductorMCPTools(),
      (name, args) => internal.handleMCPToolCall(name, args),
      {
        workerEndpoint: {
          tools: workerMCPTools(),
          validateToken: (token, expected) =>
            internal.subagentManager.validateWorkerToken(token, expected),
          handler: (name, args, auth) => internal.handleWorkerMCPToolCall(name, args, auth),
        },
      },
    );
    activeServers.push(mcpServer);
    await mcpServer.start();
    internal.mcpServer = mcpServer;

    // Start root worker task A (depth 0)
    const startA = await internal.handleMCPToolCall("start_worker", {
      project_name: "GuardRepo",
      title: "Root Worker A",
      prompt: "Do root work",
      provider: "codex",
    });
    expect(startA.isError).toBeFalsy();
    const taskA = (
      JSON.parse(startA.text) as { task: { id: string; task_number: number; task_code: string } }
    ).task;
    const taskACode = taskA.task_code;
    expect(taskACode).toMatch(/^T\d+$/);

    const authA = internal.subagentManager.issueWorkerToken({
      taskId: taskA.id,
      generation: 1,
      cwd: repoDir,
      projectName: "GuardRepo",
      provider: "codex",
      model: "gpt-5.4",
      effort: "medium",
    });
    const urlA = mcpServer.getWorkerUrl({
      taskId: taskA.id,
      generation: 1,
      token: authA.token,
    })!;

    // 1. Direct self-targeting blocked for send_to_worker, stop_worker, land_task, sync_task_land_status, start_worker
    for (const toolName of [
      "send_to_worker",
      "stop_worker",
      "land_task",
      "sync_task_land_status",
      "start_worker",
    ]) {
      const resByUuid = await callWorkerRpc(urlA, toolName, {
        task_id: taskA.id,
        ...(toolName === "send_to_worker" || toolName === "start_worker"
          ? { prompt: "recurse" }
          : {}),
      });
      expect(resByUuid.isError).toBe(true);
      expect(resByUuid.payload.code).toBe("self_recursion_blocked");

      const resByCode = await callWorkerRpc(urlA, toolName, {
        task_id: taskACode,
        ...(toolName === "send_to_worker" || toolName === "start_worker"
          ? { prompt: "recurse" }
          : {}),
      });
      expect(resByCode.isError).toBe(true);
      expect(resByCode.payload.code).toBe("self_recursion_blocked");
    }

    // 2. Self status mutation blocked via update_task, while non-status metadata update succeeds
    const selfDone = await callWorkerRpc(urlA, "update_task", {
      task_id: taskA.id,
      status: "done",
    });
    expect(selfDone.isError).toBe(true);
    expect(selfDone.payload.code).toBe("self_lifecycle_blocked");

    const selfSummary = await callWorkerRpc(urlA, "update_task", {
      task_id: taskA.id,
      summary: "Progress summary from worker",
    });
    expect(selfSummary.isError).toBe(false);

    // 3. Worker A (depth 0) CAN spawn child Worker B (depth 1),
    //    but child Worker B CANNOT recursively call start_worker or control ancestor Worker A
    const spawnB = await callWorkerRpc(urlA, "start_worker", {
      project_name: "GuardRepo",
      title: "Child Worker B",
      prompt: "Follow-up task",
      provider: "codex",
    });
    expect(spawnB.isError).toBe(false);
    const taskB = (spawnB.payload.task as { id: string });
    expect(taskB.id).not.toBe(taskA.id);

    const authB = internal.subagentManager.issueWorkerToken({
      taskId: taskB.id,
      generation: 1,
      cwd: repoDir,
      projectName: "GuardRepo",
      provider: "codex",
      model: "gpt-5.4",
      effort: "medium",
    });
    const urlB = mcpServer.getWorkerUrl({
      taskId: taskB.id,
      generation: 1,
      token: authB.token,
    })!;

    // Depth-1 worker cannot recursively spawn depth-2 worker
    const spawnC = await callWorkerRpc(urlB, "start_worker", {
      project_name: "GuardRepo",
      title: "Grandchild Worker C",
      prompt: "Should be blocked",
      provider: "codex",
    });
    expect(spawnC.isError).toBe(true);
    expect(spawnC.payload.code).toBe("recursion_depth_exceeded");

    // Child Worker B cannot steer/stop its parent Worker A (prevents A -> B -> A cycle)
    const steerParent = await callWorkerRpc(urlB, "send_to_worker", {
      task_id: taskA.id,
      prompt: "Loop back to parent",
    });
    expect(steerParent.isError).toBe(true);
    expect(steerParent.payload.code).toBe("self_recursion_blocked");

    const stopParent = await callWorkerRpc(urlB, "stop_worker", {
      task_id: taskACode,
    });
    expect(stopParent.isError).toBe(true);
    expect(stopParent.payload.code).toBe("self_recursion_blocked");

    // Child Worker B still has full access to non-recursive Conductor tools
    const childJobs = await callWorkerRpc(urlB, "list_scheduled_jobs", {});
    expect(childJobs.isError).toBe(false);

    // 4. Failed start_worker does not consume a spawn slot, and exceeding per-worker cap (5) is blocked
    const failedSpawn = await callWorkerRpc(urlA, "start_worker", {
      project_name: "NoSuchProjectDoesNotExist",
      prompt: "Should fail validation",
    });
    expect(failedSpawn.isError).toBe(true);

    // Spawn 4 more valid children (total 5 including Worker B)
    for (let i = 2; i <= 5; i += 1) {
      const okSpawn = await callWorkerRpc(urlA, "start_worker", {
        project_name: "GuardRepo",
        title: `Child Worker #${i}`,
        prompt: `Child task ${i}`,
        provider: "codex",
      });
      expect(okSpawn.isError).toBe(false);
    }

    // 6th spawn from Worker A must be blocked
    const sixthSpawn = await callWorkerRpc(urlA, "start_worker", {
      project_name: "GuardRepo",
      title: "Runaway Worker #6",
      prompt: "Should hit spawn limit",
      provider: "codex",
    });
    expect(sixthSpawn.isError).toBe(true);
    expect(sixthSpawn.payload.code).toBe("worker_spawn_limit_exceeded");

    // 5. Worker MCP tool calls must NOT pollute an active Main Chat responder turn's mentions or search flags
    const userMsgId = "user-msg-live";
    const assistantMsgId = "assistant-msg-live";
    internal.messages.push(
      {
        id: userMsgId,
        role: "user",
        text: "Unrelated live chat message",
        attachments: [],
        toolChips: [],
        mentions: [],
        isStreaming: false,
        createdAt: new Date().toISOString(),
      },
      {
        id: assistantMsgId,
        role: "assistant",
        text: "",
        attachments: [],
        toolChips: [],
        replyToMessageId: userMsgId,
        isStreaming: true,
        createdAt: new Date().toISOString(),
      },
    );
    internal.responderLanes.push({ activeAssistantMessageId: assistantMsgId } as never);
    internal.activeTurnMetrics.set(assistantMsgId, { usedSearchChatHistory: false } as never);

    const detailRes = await callWorkerRpc(urlA, "get_task_detail", { task_id: taskB.id });
    expect(detailRes.isError).toBe(false);

    const regProjRes = await callWorkerRpc(urlA, "register_project", {
      path: extraRepoDir,
      name: "ExtraWorkerRepo",
    });
    expect(regProjRes.isError).toBe(false);

    const histRes = await callWorkerRpc(urlA, "search_chat_history", { query: "Unrelated" });
    expect(histRes.isError).toBe(false);

    const liveUserMsg = internal.messages.find((m) => m.id === userMsgId)!;
    expect(liveUserMsg.inferredMentions ?? []).toHaveLength(0);
    expect(internal.activeTurnMetrics.get(assistantMsgId)?.usedSearchChatHistory).toBe(false);

    // Control check: an Orchestrator call (no workerTaskId) WOULD attach inferred mentions & mark search
    await internal.handleMCPToolCall("get_task_detail", { task_id: taskB.id });
    await internal.handleMCPToolCall("search_chat_history", { query: "Unrelated" });
    const afterOrchUserMsg = internal.messages.find((m) => m.id === userMsgId)!;
    expect((afterOrchUserMsg.inferredMentions ?? []).length).toBeGreaterThan(0);
    expect(internal.activeTurnMetrics.get(assistantMsgId)?.usedSearchChatHistory).toBe(true);
  });
});
