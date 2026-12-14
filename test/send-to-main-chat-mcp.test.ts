import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserManager } from "../src/main/browser-manager.js";
import { writeAgyOrchestratorMcpPlugin } from "../src/main/cli-agent-runner.js";
import type { CodexAppServerClient, CodexNotification } from "../src/main/codex-client.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import {
  appendUrlQueryParam,
  buildOrchestratorDeveloperInstructions,
} from "../src/main/controller/prompt-helpers.js";
import {
  LocalMCPServer,
  conductorMCPTools,
  workerMCPTools,
  type MCPToolCallContext,
} from "../src/main/local-mcp-server.js";
import { StateStore } from "../src/main/state-store.js";
import type { SubagentManager } from "../src/main/subagents/subagent-manager.js";
import type { WorkerSessionTokenInfo } from "../src/main/subagents/subagent-types.js";
import { getFriendlyToolLabel } from "../src/shared/i18n.js";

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

function makeStubBrowser(): BrowserManager {
  return {
    getTabs: () => [],
    getActiveTab: () => null,
    getActiveTabId: () => null,
    isPickingElement: () => false,
    restore: () => {},
    getDiagnostics: () => ({ consoleErrors: [], networkErrors: [] }),
  } as unknown as BrowserManager;
}

interface FakeCodexOrchestratorHarness {
  client: CodexAppServerClient;
  startedTurns: Array<{ threadId: string; turnId: string; text: string }>;
  emit: (notification: CodexNotification) => void;
}

function makeFakeOrchestratorClient(): FakeCodexOrchestratorHarness {
  let threadSeq = 0;
  let turnSeq = 0;
  const listeners = new Set<(n: CodexNotification) => void>();
  const startedTurns: Array<{ threadId: string; turnId: string; text: string }> = [];

  const client = {
    isConnected: () => true,
    onNotification: (listener: (n: CodexNotification) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onDisconnect: () => () => {},
    connect: async () => {},
    listModels: async () => [{ model: "gpt-5.4", displayName: "GPT-5.4", defaultEffort: "medium", supportedEfforts: ["low", "medium", "high"] }],
    stop: () => {},
    startThread: async () => `orch-thread-${++threadSeq}`,
    resumeThread: async ({ threadId }: { threadId: string }) => threadId,
    startTurn: async ({ threadId, text }: { threadId: string; text: string }) => {
      const turnId = `orch-turn-${++turnSeq}`;
      startedTurns.push({ threadId, turnId, text });
      return turnId;
    },
    steerTurn: async () => `orch-steer-${++turnSeq}`,
    interruptTurn: async () => {},
  } as unknown as CodexAppServerClient;

  return {
    client,
    startedTurns,
    emit: (notification) => {
      for (const listener of listeners) {
        listener(notification);
      }
    },
  };
}

function makeFakeWorkerClient(): CodexAppServerClient {
  let seq = 0;
  return {
    isConnected: () => true,
    onNotification: () => () => {},
    onDisconnect: () => () => {},
    connect: async () => {},
    stop: () => {},
    startThread: async () => `worker-thread-${++seq}`,
    resumeThread: async ({ threadId }: { threadId: string }) => threadId,
    startTurn: async () => `worker-turn-${++seq}`,
    steerTurn: async () => `worker-steer-${++seq}`,
    interruptTurn: async () => {},
  } as unknown as CodexAppServerClient;
}

describe("send_to_main_chat MCP tool & external assistant Main Chat routing", () => {
  const tempDirs: string[] = [];
  const activeServers: LocalMCPServer[] = [];
  const activeControllers: ConductorController[] = [];

  function makeTempDir(prefix: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  async function callMcpTool(
    url: string,
    bearerToken: string,
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ isError: boolean; payload: Record<string, unknown>; rawText: string }> {
    const res = await postJsonRpc(
      url,
      {
        jsonrpc: "2.0",
        id: Math.floor(Math.random() * 100_000) + 1,
        method: "tools/call",
        params: { name, arguments: args },
      },
      { Authorization: `Bearer ${bearerToken}` },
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
    return { isError: Boolean(rpcResult.isError), payload, rawText };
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

  it("scopes initialize instructions and tools/list between external clients (Yui) and internal Main Chat orchestrator", async () => {
    const server = new LocalMCPServer(conductorMCPTools(), async () => ({ text: "{}" }));
    activeServers.push(server);
    const baseUrl = await server.start();
    const authHeaders = { Authorization: `Bearer ${server.bearerToken}` };

    // 1. External client (bare /mcp — how yui-room connects via claude-mcp.json)
    const extInit = await postJsonRpc(
      baseUrl,
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      authHeaders,
    );
    const extInitResult = extInit.body.result as { instructions?: string };
    expect(extInitResult.instructions).toContain("send_to_main_chat");
    expect(extInitResult.instructions).toContain("start_worker");

    const extList = await postJsonRpc(
      baseUrl,
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      authHeaders,
    );
    const extTools = (
      extList.body.result as { tools: Array<{ name: string; description: string }> }
    ).tools;
    expect(extTools[0]?.name).toBe("send_to_main_chat");
    // Description matches yui-room's async delegation detection (`delegate` / `asynchronous background`)
    expect(extTools[0]?.description).toMatch(/delegate|asynchronous background/i);
    const extStartWorker = extTools.find((t) => t.name === "start_worker")!;
    const extSendToWorker = extTools.find((t) => t.name === "send_to_worker")!;
    expect(extStartWorker.description).toContain("prefer `send_to_main_chat`");
    expect(extSendToWorker.description).toContain("prefer `send_to_main_chat`");

    // 2. Internal Main Chat Orchestrator (?caller=orchestrator, ?lane=..., or ?assistantMessageId=...)
    for (const internalUrl of [
      appendUrlQueryParam(baseUrl, "caller", "orchestrator"),
      appendUrlQueryParam(baseUrl, "lane", "lane-1"),
      appendUrlQueryParam(baseUrl, "assistantMessageId", "asst-1"),
    ]) {
      const intInit = await postJsonRpc(
        internalUrl,
        { jsonrpc: "2.0", id: 3, method: "initialize", params: {} },
        authHeaders,
      );
      expect((intInit.body.result as { instructions?: string }).instructions).toBeUndefined();

      const intList = await postJsonRpc(
        internalUrl,
        { jsonrpc: "2.0", id: 4, method: "tools/list" },
        authHeaders,
      );
      const intTools = (
        intList.body.result as { tools: Array<{ name: string; description: string }> }
      ).tools;
      expect(intTools.some((t) => t.name === "send_to_main_chat")).toBe(false);
      const intStartWorker = intTools.find((t) => t.name === "start_worker")!;
      expect(intStartWorker.description).not.toContain("External assistants:");
    }

    // 3. AGY orchestrator plugin config composes `?caller=orchestrator&token=...` as a valid URL
    const pluginDir = makeTempDir("conductor-agy-plugin-");
    writeAgyOrchestratorMcpPlugin(
      pluginDir,
      appendUrlQueryParam(baseUrl, "caller", "orchestrator"),
      server.bearerToken,
    );
    const pluginCfg = JSON.parse(
      fs.readFileSync(
        path.join(pluginDir, ".agents", "plugins", "conductor", "mcp_config.json"),
        "utf8",
      ),
    ) as { mcpServers: { conductor: { url: string } } };
    const parsedPluginUrl = new URL(pluginCfg.mcpServers.conductor.url);
    expect(parsedPluginUrl.searchParams.get("caller")).toBe("orchestrator");
    expect(parsedPluginUrl.searchParams.get("token")).toBe(server.bearerToken);

    // 4. i18n labels and orchestrator developer instructions
    expect(getFriendlyToolLabel("send_to_main_chat", "ja")).toBe("メインチャットへ送信");
    expect(getFriendlyToolLabel("send_to_main_chat", "en")).toBe("Send to Main Chat");
    expect(buildOrchestratorDeveloperInstructions("ja")).toContain("send_to_main_chat");
  });

  it("dispatches external requests through Main Chat with history, mentions, idempotency, wait_for_reply, search_chat_history lookup, and recursion guards", async () => {
    const dataDir = makeTempDir("conductor-main-chat-data-");
    const repoDir = makeTempDir("conductor-main-chat-repo-");
    const orchestratorHarness = makeFakeOrchestratorClient();

    const controller = new ConductorController({
      store: new StateStore(dataDir),
      browser: makeStubBrowser(),
      onSnapshot: () => {},
      orchestratorClient: orchestratorHarness.client,
      workerClient: makeFakeWorkerClient(),
    });
    activeControllers.push(controller);

    const project = controller.registerProject(repoDir, "yui-room")!;
    expect(project.name).toBe("yui-room");

    const internal = controller as unknown as {
      isConnected: boolean;
      chatProvider: "codex" | "agy" | "claude";
      providers: Record<
        "codex" | "agy" | "claude",
        { id: string; label: string; available: boolean; detail: string; models: unknown[] }
      >;
      mcpServer: LocalMCPServer | null;
      subagentManager: SubagentManager;
      handleMCPToolCall: (
        name: string,
        args: Record<string, unknown>,
        ctx?: MCPToolCallContext,
      ) => Promise<{ text: string; isError?: boolean }>;
      handleWorkerMCPToolCall: (
        name: string,
        args: Record<string, unknown>,
        auth: WorkerSessionTokenInfo,
      ) => Promise<{ text: string; isError?: boolean }>;
    };
    internal.isConnected = true;
    internal.chatProvider = "codex";
    internal.providers.codex.available = true;

    const mcpServer = new LocalMCPServer(
      conductorMCPTools(),
      (name, args, ctx) => internal.handleMCPToolCall(name, args, ctx),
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
    const mcpUrl = await mcpServer.start();
    internal.mcpServer = mcpServer;

    // Seed an existing task so task_id hint resolution can be tested
    const createTaskRes = await callMcpTool(mcpUrl, mcpServer.bearerToken, "create_task", {
      title: "Fix voice routing",
      project_name: "yui-room",
      status: "queued",
    });
    expect(createTaskRes.isError).toBe(false);
    const seededTaskId = String(createTaskRes.payload.id);
    const seededTaskCode = String(createTaskRes.payload.task_code);

    // 1. Non-blocking send_to_main_chat (default wait_for_reply: false) with source, context, and hints
    const dispatchRes = await callMcpTool(mcpUrl, mcpServer.bearerToken, "send_to_main_chat", {
      message: "さっきの音声ルーティングの続きを進めて",
      source: "ユイ",
      context: "ユーザーは XREAL 越しに話しかけています",
      project_name: "yui-room",
      task_id: seededTaskCode,
      client_message_id: "yui-turn-001",
    });
    expect(dispatchRes.isError).toBe(false);
    expect(dispatchRes.payload.ok).toBe(true);
    expect(dispatchRes.payload.status).toBe("dispatched");
    expect(dispatchRes.payload.deduplicated).toBe(false);
    const userMsgId = String(dispatchRes.payload.user_message_id);
    const assistantMsgId = String(dispatchRes.payload.assistant_message_id);
    expect(userMsgId).toBeTruthy();
    expect(assistantMsgId).toBeTruthy();
    expect(dispatchRes.payload.resolved_mentions).toEqual(
      expect.arrayContaining(["@yui-room", `@${seededTaskCode}(yui-room)`]),
    );

    // Wait a tick for async dispatchParallelResponderTurn -> startTurn
    await new Promise((r) => setTimeout(r, 30));
    expect(orchestratorHarness.startedTurns).toHaveLength(1);
    const firstTurn = orchestratorHarness.startedTurns[0]!;
    expect(firstTurn.text).toContain("[ユイ] さっきの音声ルーティングの続きを進めて");
    expect(firstTurn.text).toContain("補足コンテキスト: ユーザーは XREAL 越しに話しかけています");
    expect(firstTurn.text).toContain("[Explicitly Mentioned Context]");
    expect(firstTurn.text).toContain("yui-room");
    expect(firstTurn.text).toContain(seededTaskCode);

    // Verify message is persisted in Main Chat history
    const snapAfterDispatch = controller.getSnapshot();
    const postedUser = snapAfterDispatch.messages.find((m) => m.id === userMsgId);
    expect(postedUser?.role).toBe("user");
    expect(postedUser?.text).toContain("[ユイ] さっきの音声ルーティングの続きを進めて");
    expect(postedUser?.mentions?.some((m) => m.kind === "project" && m.projectName === "yui-room")).toBe(true);
    expect(postedUser?.mentions?.some((m) => m.kind === "task" && m.taskId === seededTaskId)).toBe(true);

    // 2. Idempotent retry with same client_message_id does not duplicate
    const retryRes = await callMcpTool(mcpUrl, mcpServer.bearerToken, "send_to_main_chat", {
      message: "さっきの音声ルーティングの続きを進めて",
      source: "ユイ",
      client_message_id: "yui-turn-001",
    });
    expect(retryRes.isError).toBe(false);
    expect(retryRes.payload.deduplicated).toBe(true);
    expect(retryRes.payload.user_message_id).toBe(userMsgId);
    expect(retryRes.payload.assistant_message_id).toBe(assistantMsgId);
    expect(orchestratorHarness.startedTurns).toHaveLength(1);

    // 3. search_chat_history(message_id=...) inspects the streaming assistant message, then completed message
    const streamingLookup = await callMcpTool(mcpUrl, mcpServer.bearerToken, "search_chat_history", {
      message_id: assistantMsgId,
    });
    expect(streamingLookup.isError).toBe(false);
    const streamingItems = streamingLookup.payload.messages as Array<{
      id: string;
      is_streaming?: boolean;
      reply_to_message_id?: string;
    }>;
    expect(streamingItems).toHaveLength(1);
    expect(streamingItems[0]?.id).toBe(assistantMsgId);
    expect(streamingItems[0]?.is_streaming).toBe(true);
    expect(streamingItems[0]?.reply_to_message_id).toBe(userMsgId);

    // Complete first turn via simulated Codex orchestrator notifications
    orchestratorHarness.emit({
      method: "item/agentMessage/delta",
      threadId: firstTurn.threadId,
      turnId: firstTurn.turnId,
      itemId: "item-1",
      params: { delta: "yui-room のワーカーを起動して進めました。" },
    });
    orchestratorHarness.emit({
      method: "turn/completed",
      threadId: firstTurn.threadId,
      turnId: firstTurn.turnId,
      itemId: null,
      params: { turn: { id: firstTurn.turnId, status: "completed" } },
    });

    const completedLookup = await callMcpTool(mcpUrl, mcpServer.bearerToken, "search_chat_history", {
      message_id: assistantMsgId,
    });
    const completedItems = completedLookup.payload.messages as Array<{
      id: string;
      text: string;
      is_streaming?: boolean;
    }>;
    expect(completedItems[0]?.is_streaming).toBe(false);
    expect(completedItems[0]?.text).toContain("yui-room のワーカーを起動して進めました。");

    // 4. wait_for_reply: true resolves as soon as Main Chat finishes (and tolerates unrecognized hints gracefully)
    const waitCallPromise = callMcpTool(mcpUrl, mcpServer.bearerToken, "send_to_main_chat", {
      message: "未登録プロジェクトのテスト依頼",
      source: "yui",
      project_name: "nonexistent-stt-typo",
      task_id: "T99999",
      wait_for_reply: true,
      timeout_sec: 10,
    });

    // Wait until second turn is started, then finish it
    const deadline = Date.now() + 2000;
    while (orchestratorHarness.startedTurns.length < 2 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(orchestratorHarness.startedTurns).toHaveLength(2);
    const secondTurn = orchestratorHarness.startedTurns[1]!;
    expect(secondTurn.text).toContain("Hint: project hint: nonexistent-stt-typo, task hint: T99999");

    orchestratorHarness.emit({
      method: "item/agentMessage/delta",
      threadId: secondTurn.threadId,
      turnId: secondTurn.turnId,
      itemId: "item-2",
      params: { delta: "プロジェクトを確認して適切なワーカーへ振り分けました。" },
    });
    orchestratorHarness.emit({
      method: "turn/completed",
      threadId: secondTurn.threadId,
      turnId: secondTurn.turnId,
      itemId: null,
      params: { turn: { id: secondTurn.turnId, status: "completed" } },
    });

    const waitRes = await waitCallPromise;
    expect(waitRes.isError).toBe(false);
    expect(waitRes.payload.status).toBe("completed");
    expect(waitRes.payload.timed_out).toBe(false);
    expect(waitRes.payload.reply).toBe("プロジェクトを確認して適切なワーカーへ振り分けました。");

    // 5. wait_for_reply: true timeout returns in_progress without cancelling the turn
    const timeoutRes = await callMcpTool(mcpUrl, mcpServer.bearerToken, "send_to_main_chat", {
      message: "時間のかかる質問",
      source: "yui",
      wait_for_reply: true,
      timeout_sec: 1,
    });
    expect(timeoutRes.isError).toBe(false);
    expect(timeoutRes.payload.status).toBe("in_progress");
    expect(timeoutRes.payload.timed_out).toBe(true);
    const slowAssistantId = String(timeoutRes.payload.assistant_message_id);
    const slowMsg = controller.getSnapshot().messages.find((m) => m.id === slowAssistantId);
    expect(slowMsg?.isStreaming).toBe(true);

    // 6. Recursion guards: internal Orchestrator and background Workers are blocked
    const orchBlocked = await callMcpTool(
      appendUrlQueryParam(mcpUrl, "caller", "orchestrator"),
      mcpServer.bearerToken,
      "send_to_main_chat",
      { message: "loop" },
    );
    expect(orchBlocked.isError).toBe(true);
    expect(orchBlocked.payload.code).toBe("orchestrator_self_recursion_blocked");

    const laneBlocked = await callMcpTool(
      appendUrlQueryParam(mcpUrl, "lane", "lane-123"),
      mcpServer.bearerToken,
      "send_to_main_chat",
      { message: "loop" },
    );
    expect(laneBlocked.isError).toBe(true);
    expect(laneBlocked.payload.code).toBe("orchestrator_self_recursion_blocked");

    const workerAuth = internal.subagentManager.issueWorkerToken({
      taskId: seededTaskId,
      generation: 1,
      cwd: repoDir,
      projectName: "yui-room",
      provider: "codex",
      model: "gpt-5.4",
      effort: "medium",
    });
    const workerUrl = mcpServer.getWorkerUrl({
      taskId: seededTaskId,
      generation: 1,
      token: workerAuth.token,
    })!;
    const workerBlocked = await callMcpTool(workerUrl, mcpServer.bearerToken, "send_to_main_chat", {
      message: "worker trying to trigger main chat",
    });
    expect(workerBlocked.isError).toBe(true);
    expect(workerBlocked.payload.code).toBe("worker_main_chat_dispatch_blocked");

    // 7. Validation: empty message rejected cleanly
    const emptyRes = await callMcpTool(mcpUrl, mcpServer.bearerToken, "send_to_main_chat", {
      message: "   ",
    });
    expect(emptyRes.isError).toBe(true);
    expect(emptyRes.payload.code).toBe("missing_message");
  });
});
