import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserManager } from "../src/main/browser-manager.js";
import type { CliTurnCallbacks, RunningCliTurn } from "../src/main/cli-agent-runner.js";
import { CodexAppServerClient, type CodexNotification } from "../src/main/codex-client.js";
import {
  ConductorController,
  buildOrchestratorDeveloperInstructions,
  buildWorkerDeveloperInstructions,
} from "../src/main/conductor-controller.js";
import {
  LocalMCPServer,
  conductorMCPTools,
  workerMCPTools,
} from "../src/main/local-mcp-server.js";
import { selectCompactTasksForPrompt } from "../src/main/orchestrator-lanes.js";
import { StateStore } from "../src/main/state-store.js";
import { SubagentManager } from "../src/main/subagents/subagent-manager.js";
import {
  markTasksForAutoResumeOnShutdown,
  prepareTasksForStartupAutoResume,
} from "../src/main/task-auto-resume.js";
import { TaskInspectorModal, TaskStatusSelect } from "../src/renderer/components/TaskInspectorModal.js";
import { TaskCard, TaskSidebar } from "../src/renderer/components/TaskSidebar.js";
import { TaskEventCard } from "../src/renderer/components/UnifiedChat.js";
import { areAgentTasksEqual, areChatMessagesEqual } from "../src/renderer/lib/snapshot-reconcile.js";
import {
  getQuickStatusTransition,
  getTaskCardSubtitle,
  groupTasksByProject,
} from "../src/renderer/lib/task-sidebar.js";
import { formatTaskStatusLabel, getFriendlyToolLabel } from "../src/shared/i18n.js";
import { detectActiveMention, getMentionSuggestions } from "../src/shared/mentions.js";
import { validateManualTaskStatusTransition } from "../src/shared/task-status.js";
import type { AgentTask, ChatMessage, Project } from "../src/shared/types.js";
import { formatTaskEventForSpeech } from "../src/shared/voice.js";

const tempDirs: string[] = [];
const activeControllers: ConductorController[] = [];

function trackController(controller: ConductorController): ConductorController {
  activeControllers.push(controller);
  return controller;
}

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeControllers.length > 0) {
    await activeControllers.pop()!.dispose();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

function createFakeBrowserManager(): BrowserManager {
  return {
    getTabs: () => [],
    getActiveTabId: () => null,
    getActiveTab: () => null,
    isPickingElement: () => false,
    restore: () => {},
  } as unknown as BrowserManager;
}

function createFakeWorkerClient() {
  let seq = 0;
  let notificationListener: ((n: CodexNotification) => void) | null = null;
  const calls = {
    startThread: [] as Array<Record<string, unknown>>,
    startTurn: [] as Array<Record<string, unknown>>,
    steerTurn: [] as Array<Record<string, unknown>>,
    interruptTurn: [] as Array<{ threadId: string; turnId: string }>,
  };

  const client = {
    label: "fake-worker",
    isConnected: () => true,
    onNotification: (listener: (n: CodexNotification) => void) => {
      notificationListener = listener;
      return () => {
        if (notificationListener === listener) notificationListener = null;
      };
    },
    onDisconnect: () => () => {},
    stop: () => {},
    startThread: async (opts: Record<string, unknown>) => {
      calls.startThread.push(opts);
      seq += 1;
      return `thr-${seq}`;
    },
    startTurn: async (opts: Record<string, unknown>) => {
      calls.startTurn.push(opts);
      seq += 1;
      return `turn-${seq}`;
    },
    steerTurn: async (opts: Record<string, unknown>) => {
      calls.steerTurn.push(opts);
      return String(opts.expectedTurnId ?? "turn-steer");
    },
    interruptTurn: async (threadId: string, turnId: string) => {
      calls.interruptTurn.push({ threadId, turnId });
    },
  };

  return {
    client: client as unknown as CodexAppServerClient,
    calls,
    emitNotification: (n: CodexNotification) => notificationListener?.(n),
  };
}

function initGitRepo(dir: string): void {
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir, stdio: "ignore" });
  fs.writeFileSync(path.join(dir, "README.md"), "# Demo\n", "utf8");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial"], { cwd: dir, stdio: "ignore" });
}

function makeTask(
  overrides: Partial<AgentTask> & { id: string; taskNumber: number; title: string },
): AgentTask {
  return {
    summary: "",
    projectId: "proj-1",
    projectName: "demo-app",
    projectPath: "/tmp/demo-app",
    status: "needs_input",
    provider: "codex",
    currentStep: "要対応: AWS SSO ログインが必要です",
    pendingUserAction: {
      summary: "AWS SSO ログインが必要です",
      details: "セッションが期限切れのため `aws sso login` を実行してください。",
      kind: "login",
      resumeHint: "ログイン完了後、チャットで「再開して」と送ってください。",
      requestedAt: "2026-12-01T05:00:00.000Z",
    },
    workerThreadId: "thr-1",
    activeTurnId: null,
    previewURL: null,
    latestOutput: "",
    activities: [],
    createdAt: "2026-12-01T04:50:00.000Z",
    updatedAt: "2026-12-01T05:00:00.000Z",
    ...overrides,
  };
}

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

describe("Worker MCP user-action & chat tools on /mcp/worker", () => {
  it("exposes request_user_action and send_message_to_chat on /mcp/worker only and enforces worker auth", async () => {
    const manager = new SubagentManager({
      executeSubagent: () => ({ cancel: () => {} }),
      snapshotWorkspace: async () => ({ entries: new Map() }),
      diffWorkspace: async () => [],
    });
    const receivedCalls: Array<{ name: string; args: Record<string, unknown>; taskId: string }> = [];

    const server = new LocalMCPServer(
      conductorMCPTools(),
      async () => ({ text: JSON.stringify({ ok: true }) }),
      {
        workerEndpoint: {
          tools: workerMCPTools(),
          validateToken: (token, expected) => manager.validateWorkerToken(token, expected),
          handler: async (name, args, auth) => {
            receivedCalls.push({ name, args, taskId: auth.taskId });
            return { text: JSON.stringify({ ok: true, tool: name, task_id: auth.taskId }) };
          },
        },
      },
    );

    try {
      const orchUrl = await server.start();
      const auth = manager.issueWorkerToken({
        taskId: "task-blocked-1",
        generation: 1,
        cwd: "/tmp/wt",
        projectName: "demo",
        provider: "codex",
        model: "gpt-5",
        effort: "medium",
      });
      const workerUrl = server.getWorkerUrl({
        taskId: "task-blocked-1",
        generation: 1,
        token: auth.token,
      })!;

      // Orchestrator /mcp does not expose worker chat tools
      const orchList = await postJsonRpc(
        orchUrl,
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        { Authorization: `Bearer ${server.bearerToken}` },
      );
      const orchNames = (
        (orchList.body.result as { tools: Array<{ name: string }> }).tools
      ).map((t) => t.name);
      expect(orchNames).not.toContain("request_user_action");
      expect(orchNames).not.toContain("send_message_to_chat");

      // /mcp/worker exposes both chat tools and subagent tools
      const workerList = await postJsonRpc(workerUrl, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
      });
      const workerNames = (
        (workerList.body.result as { tools: Array<{ name: string }> }).tools
      ).map((t) => t.name);
      expect(workerNames).toContain("request_user_action");
      expect(workerNames).toContain("send_message_to_chat");
      expect(workerNames).toContain("spawn_subagents");

      // Valid worker call succeeds (URL token)
      const reqRes = await postJsonRpc(workerUrl, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "request_user_action",
          arguments: {
            summary: "MFA 承認が必要です",
            message: "Authenticator アプリで承認コードを入力してください。",
            kind: "mfa",
            resume_hint: "完了後「再開して」と送ってください",
          },
        },
      });
      expect((reqRes.body.result as { isError: boolean }).isError).toBe(false);

      // Valid Codex-style call succeeds (global bearer + args.worker_token)
      const msgRes = await postJsonRpc(
        server.getWorkerUrl()!,
        {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "send_message_to_chat",
            arguments: {
              worker_token: auth.token,
              title: "進捗共有",
              message: "API 実装が完了しました。これから UI テストを実行します。",
            },
          },
        },
        { Authorization: `Bearer ${server.bearerToken}` },
      );
      expect((msgRes.body.result as { isError: boolean }).isError).toBe(false);

      expect(receivedCalls.map((c) => c.name)).toEqual([
        "request_user_action",
        "send_message_to_chat",
      ]);
      expect(receivedCalls[0]!.taskId).toBe("task-blocked-1");
    } finally {
      await server.stop();
    }
  });
});

describe("ConductorController needs_input lifecycle & proactive worker messaging", () => {
  it("transitions Codex worker to needs_input without auto-land or completed banner, and resumes cleanly via send_to_worker", async () => {
    const dataDir = makeTempDir("conductor-needs-input-data-");
    const repoDir = makeTempDir("conductor-needs-input-repo-");
    initGitRepo(repoDir);

    const store = new StateStore(dataDir);
    const fakeWorker = createFakeWorkerClient();
    const ctrl = trackController(
      new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: fakeWorker.client,
      }),
    );
    ctrl.registerProject(repoDir, "demo-repo");

    // Start a real worktree-backed Codex worker via MCP handler
    const internal = ctrl as unknown as {
      handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
      handleWorkerMCPToolCall: (
        name: string,
        args: Record<string, unknown>,
        auth: {
          token: string;
          taskId: string;
          generation: number;
          depth: 0;
          cwd: string;
          projectName: string;
          provider: "codex";
          model: string | null;
          effort: string | null;
          issuedAt: number;
        },
      ) => Promise<{ text: string; isError?: boolean }>;
      mcpServer: LocalMCPServer | null;
    };

    // Start embedded MCP server so worker token is issued
    const mcpServer = new LocalMCPServer(
      conductorMCPTools(),
      async () => ({ text: "{}" }),
      {
        workerEndpoint: {
          tools: workerMCPTools(),
          validateToken: () => null,
          handler: async () => ({ text: "{}" }),
        },
      },
    );
    await mcpServer.start();
    internal.mcpServer = mcpServer;

    try {
      const startRes = await internal.handleMCPToolCall("start_worker", {
        project_name: "demo-repo",
        title: "本番APIキー同期",
        prompt: "設定を更新してデプロイ確認してください",
        provider: "codex",
      });
      expect(startRes.isError).toBeFalsy();
      const started = JSON.parse(startRes.text) as { task: { id: string } };
      const taskId = started.task.id;

      // Worker makes a change in its worktree so auto-land WOULD run if treated as completed
      const startedTask = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(startedTask.worktreePath).toBeTruthy();
      fs.writeFileSync(path.join(startedTask.worktreePath!, "partial.txt"), "wip\n", "utf8");

      // Worker proactively sends a progress message while running
      const auth = {
        token: "tok",
        taskId,
        generation: 1,
        depth: 0 as const,
        cwd: startedTask.worktreePath!,
        projectName: "demo-repo",
        provider: "codex" as const,
        model: null,
        effort: null,
        issuedAt: Date.now(),
      };
      const chatRes = await internal.handleWorkerMCPToolCall(
        "send_message_to_chat",
        {
          title: "途中経過",
          message: "ローカル検証サーバーを起動しました: http://localhost:3123",
        },
        auth,
      );
      expect(chatRes.isError).toBeFalsy();
      let snap = ctrl.getSnapshot();
      let liveTask = snap.tasks.find((t) => t.id === taskId)!;
      expect(liveTask.status).toBe("running");
      expect(liveTask.previewURL).toBe("http://localhost:3123");
      const workerMsg = snap.messages.find((m) => m.taskEventKind === "worker_message");
      expect(workerMsg).toBeTruthy();
      expect(workerMsg!.text).toContain("途中経過");

      // Worker hits expired login and calls request_user_action
      const actionRes = await internal.handleWorkerMCPToolCall(
        "request_user_action",
        {
          summary: "AWS SSO ログインが必要です",
          message: "セッション切れのため `aws sso login --profile prod` を実行してください。",
          kind: "login",
          resume_hint: "ログイン完了後「再開して」と送ってください",
        },
        auth,
      );
      expect(actionRes.isError).toBeFalsy();
      const actionPayload = JSON.parse(actionRes.text) as { ok: boolean; status: string };
      expect(actionPayload.ok).toBe(true);
      expect(actionPayload.status).toBe("needs_input");

      // Late text delta from the worker before turn ends must NOT clobber currentStep
      fakeWorker.emitNotification({
        method: "item/agentMessage/delta",
        threadId: liveTask.workerThreadId!,
        turnId: liveTask.activeTurnId!,
        itemId: null,
        params: { delta: "ユーザー操作をお待ちしています。" },
      });

      // Turn completes right after request_user_action
      fakeWorker.emitNotification({
        method: "turn/completed",
        threadId: liveTask.workerThreadId!,
        turnId: liveTask.activeTurnId!,
        itemId: null,
        params: { turn: { status: "completed" } },
      });

      // Verify: stays needs_input, NO auto-land, NO "完了（確認待ち）" message
      snap = ctrl.getSnapshot();
      liveTask = snap.tasks.find((t) => t.id === taskId)!;
      expect(liveTask.status).toBe("needs_input");
      expect(liveTask.activeTurnId).toBeNull();
      expect(liveTask.pendingUserAction?.summary).toBe("AWS SSO ログインが必要です");
      expect(liveTask.pendingUserAction?.kind).toBe("login");
      expect(liveTask.currentStep).toContain("要対応");
      expect(liveTask.currentStep).not.toContain("完了・確認待ち");
      expect(liveTask.landStatus).toBe("unlanded");
      expect(fs.existsSync(path.join(repoDir, "partial.txt"))).toBe(false);

      const needsInputMsg = snap.messages.find((m) => m.taskEventKind === "needs_input");
      expect(needsInputMsg).toBeTruthy();
      expect(needsInputMsg!.text).toContain("要対応（ユーザー操作待ち）");
      expect(needsInputMsg!.text).toContain("AWS SSO ログインが必要です");
      const completedMsgsBeforeResume = snap.messages.filter(
        (m) => m.taskEventKind === "completed" || m.text.includes("完了（確認待ち）"),
      );
      expect(completedMsgsBeforeResume).toHaveLength(0);

      // get_task_detail exposes pending_user_action
      const detailRes = await internal.handleMCPToolCall("get_task_detail", { task_id: taskId });
      const detailJson = JSON.parse(detailRes.text) as {
        task: { status: string; pending_user_action: { summary: string } | null };
      };
      expect(detailJson.task.status).toBe("needs_input");
      expect(detailJson.task.pending_user_action?.summary).toBe("AWS SSO ログインが必要です");

      // User completes login and resumes via send_to_worker
      const resumeRes = await internal.handleMCPToolCall("send_to_worker", {
        task_id: taskId,
        prompt: "ログイン完了しました。そのまま再開してください。",
      });
      expect(resumeRes.isError).toBeFalsy();
      snap = ctrl.getSnapshot();
      liveTask = snap.tasks.find((t) => t.id === taskId)!;
      expect(liveTask.status).toBe("running");
      expect(liveTask.pendingUserAction).toBeNull();
      // Fresh worker token is provided in follow-up Codex turn
      const lastTurnCall = fakeWorker.calls.startTurn[fakeWorker.calls.startTurn.length - 1]!;
      expect(String(lastTurnCall.text)).toContain("[Worker MCP Session Token]:");

      // Now turn finishes normally -> auto-lands & transitions to needs_review!
      fakeWorker.emitNotification({
        method: "turn/completed",
        threadId: liveTask.workerThreadId!,
        turnId: liveTask.activeTurnId!,
        itemId: null,
        params: { turn: { status: "completed" } },
      });

      // Wait briefly for async auto-land to settle
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const cur = ctrl.getSnapshot().tasks.find((t) => t.id === taskId);
        if (cur?.status === "needs_review") break;
        await new Promise((r) => setTimeout(r, 25));
      }

      snap = ctrl.getSnapshot();
      liveTask = snap.tasks.find((t) => t.id === taskId)!;
      expect(liveTask.status).toBe("needs_review");
      expect(liveTask.landStatus).toBe("landed");
      expect(liveTask.landedBranch).toBe("conductor/land");
      expect(liveTask.landWorktreePath).toBeTruthy();
      expect(fs.existsSync(path.join(liveTask.landWorktreePath!, "partial.txt"))).toBe(true);
      expect(fs.existsSync(path.join(repoDir, "partial.txt"))).toBe(false);
      expect(snap.messages.some((m) => m.taskEventKind === "completed")).toBe(true);
    } finally {
      await mcpServer.stop();
    }
  });

  it("keeps CLI (Claude/AGY) worker in needs_input without auto-land when request_user_action is called mid-turn", async () => {
    const dataDir = makeTempDir("conductor-cli-needs-input-data-");
    const repoDir = makeTempDir("conductor-cli-needs-input-repo-");
    initGitRepo(repoDir);

    const pendingCallbacks: CliTurnCallbacks[] = [];
    const store = new StateStore(dataDir);
    const ctrl = trackController(
      new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: createFakeWorkerClient().client,
        cliWorkerRunner: {
          runAgyTurn: (_opts, cb): RunningCliTurn => {
            pendingCallbacks.push(cb);
            return { cancel: () => {}, waitForExit: async () => {} };
          },
          runClaudeTurn: (_opts, cb): RunningCliTurn => {
            pendingCallbacks.push(cb);
            return { cancel: () => {}, waitForExit: async () => {} };
          },
        },
      }),
    );
    ctrl.registerProject(repoDir, "cli-repo");

    const internal = ctrl as unknown as {
      handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<{ text: string; isError?: boolean }>;
    };

    const startRes = await internal.handleMCPToolCall("start_worker", {
      project_name: "cli-repo",
      title: "外部決済画面の操作",
      prompt: "カード明細を確認してください",
      provider: "claude",
    });
    const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
    const task = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
    fs.writeFileSync(path.join(task.worktreePath!, "draft.txt"), "partial\n", "utf8");

    // Worker calls request_user_action mid-turn, then exits cleanly
    ctrl.requestTaskUserAction(taskId, {
      summary: "2段階認証コードを入力してください",
      message: "ブラウザに表示されたワンタイムコードを入力してください。",
      kind: "mfa",
      resumeHint: "認証完了後「再開して」と送ってください",
    });
    pendingCallbacks[0]!.onTextDelta?.("認証待ちのためここで一時停止します。");
    pendingCallbacks[0]!.onComplete?.({ ok: true, finalText: "認証待ちのためここで一時停止します。" });

    let live = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(live.status).toBe("needs_input");
    expect(live.landStatus).toBe("unlanded");
    expect(live.currentStep).toContain("要対応");
    expect(fs.existsSync(path.join(repoDir, "draft.txt"))).toBe(false);

    // Resume via send_to_worker -> running, then complete normally -> needs_review
    await internal.handleMCPToolCall("send_to_worker", {
      task_id: taskId,
      prompt: "認証完了しました。続行してください。",
    });
    live = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(live.status).toBe("running");
    expect(live.pendingUserAction).toBeNull();

    pendingCallbacks[1]!.onComplete?.({ ok: true, finalText: "処理が完了しました。" });
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const cur = ctrl.getSnapshot().tasks.find((t) => t.id === taskId);
      if (cur?.status === "needs_review") break;
      await new Promise((r) => setTimeout(r, 25));
    }
    live = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(live.status).toBe("needs_review");
    expect(live.landStatus).toBe("landed");
  });

  it("embeds request_user_action and send_message_to_chat instructions and worker_token even when subagents are disabled", () => {
    const workerPrompt = buildWorkerDeveloperInstructions({
      projectName: "demo",
      cwd: "/tmp/demo",
      workerChatProtocol: {
        enabled: true,
        workerToken: "tok-abc-123",
        provider: "codex",
      },
      subagentProtocol: {
        enabled: false,
      },
    });
    expect(workerPrompt).toContain("request_user_action");
    expect(workerPrompt).toContain("send_message_to_chat");
    expect(workerPrompt).toContain("tok-abc-123");
    expect(workerPrompt).not.toContain("spawn_subagents");

    const orchPrompt = buildOrchestratorDeveloperInstructions("ja");
    expect(orchPrompt).toContain("needs_input");
    expect(orchPrompt).toContain("send_to_worker");
  });

  it("preserves needs_input tasks across persistence and shutdown/startup without auto-resuming them", () => {
    const dataDir = makeTempDir("conductor-persist-needs-input-");
    const store = new StateStore(dataDir);
    const blockedTask = makeTask({
      id: "task-blocked",
      taskNumber: 7,
      title: "ログイン待ちタスク",
      status: "needs_input",
    });
    const runningTask = makeTask({
      id: "task-running",
      taskNumber: 8,
      title: "実行中タスク",
      status: "running",
      pendingUserAction: null,
      currentStep: "作業中...",
    });

    const shutdown = markTasksForAutoResumeOnShutdown([blockedTask, runningTask]);
    expect(shutdown.markedTaskIds).toEqual(["task-running"]);
    expect(shutdown.tasks.find((t) => t.id === "task-blocked")?.status).toBe("needs_input");

    const startup = prepareTasksForStartupAutoResume(shutdown.tasks);
    expect(startup.resumeTaskIds).toEqual(["task-running"]);
    expect(startup.tasks.find((t) => t.id === "task-blocked")?.status).toBe("needs_input");

    store.save({
      ...store.load(),
      tasks: [blockedTask],
    });
    const reloaded = store.load();
    expect(reloaded.tasks[0]?.status).toBe("needs_input");
    expect(reloaded.tasks[0]?.pendingUserAction?.summary).toBe("AWS SSO ログインが必要です");
  });
});

describe("Shared helpers, voice, mentions, and reconciler for needs_input", () => {
  it("supports i18n labels, mention priority, compact prompt selection, voice speech, and reconciler equality", () => {
    expect(formatTaskStatusLabel("needs_input", "ja")).toBe("要対応");
    expect(formatTaskStatusLabel("needs_input", "en")).toBe("Action Needed");
    expect(getFriendlyToolLabel("request_user_action", "ja")).toBe("ユーザー対応を依頼");
    expect(getFriendlyToolLabel("send_message_to_chat", "en")).toBe("Send message to chat");

    expect(getQuickStatusTransition("needs_input", "ja")).toBeNull();
    expect(
      validateManualTaskStatusTransition({
        currentStatus: "needs_input",
        nextStatus: "done",
      }).ok,
    ).toBe(true);

    const blocked = makeTask({
      id: "t-blocked",
      taskNumber: 12,
      title: "AWS SSO ログイン対応",
      projectName: "infra",
      status: "needs_input",
    });
    const running = makeTask({
      id: "t-running",
      taskNumber: 13,
      title: "テスト実行",
      projectName: "web",
      status: "running",
      pendingUserAction: null,
      currentStep: "作業中...",
    });
    const review = makeTask({
      id: "t-review",
      taskNumber: 14,
      title: "完了確認待ち",
      projectName: "api",
      status: "needs_review",
      pendingUserAction: null,
      currentStep: "完了・確認待ち",
    });

    // Orchestrator live context includes needs_input
    const compact = selectCompactTasksForPrompt([blocked, running, review], 0);
    expect(compact.map((t) => t.id)).toContain("t-blocked");

    // Mention popover ranks needs_input above running & needs_review
    const mentionQuery = detectActiveMention("@", 1)!;
    const { suggestions } = getMentionSuggestions(mentionQuery, [], [review, running, blocked]);
    expect(suggestions[0]?.kind).toBe("task");
    if (suggestions[0]?.kind === "task") {
      expect(suggestions[0].task.id).toBe("t-blocked");
    }

    // Sidebar project grouping keeps creation order (taskNumber desc on equal createdAt) while preserving needsInputCount
    const groups = groupTasksByProject([review, running, blocked], [], "ja");
    expect(groups.map((g) => g.projectName)).toEqual(["api", "web", "infra"]);
    const infraGroup = groups.find((g) => g.projectName === "infra");
    expect(infraGroup?.needsInputCount).toBe(1);
    expect(getTaskCardSubtitle(blocked)).toBe("AWS SSO ログインが必要です");

    // Voice readback announces user action needed (never "完了しました") and ignores worker_message
    const speechJa = formatTaskEventForSpeech(
      {
        text: "**[T12 · infra] AWS SSO ログイン対応** — 要対応（ユーザー操作待ち）\nログインしてください",
        relatedTaskId: "t-blocked",
        taskEventKind: "needs_input",
      },
      [blocked],
      "ja",
    );
    expect(speechJa).toContain("T12 でユーザー対応が必要です");
    expect(speechJa).not.toContain("完了");

    const speechEn = formatTaskEventForSpeech(
      {
        text: "**[T12 · infra] AWS Login** — Action Needed (Waiting for User)\nPlease login",
        relatedTaskId: "t-blocked",
        taskEventKind: "needs_input",
      },
      [{ ...blocked, title: "AWS Login" }],
      "en",
    );
    expect(speechEn).toContain("T12 needs your action.");
    expect(speechEn).not.toContain("completed");

    const speechWorkerMsg = formatTaskEventForSpeech(
      {
        text: "**[T13 · web] テスト実行** — ワーカーからの連絡\n進捗報告です",
        relatedTaskId: "t-running",
        taskEventKind: "worker_message",
      },
      [running],
      "ja",
    );
    expect(speechWorkerMsg).toBeNull();

    // Reconciler detects pendingUserAction & taskEventKind mutations
    expect(
      areAgentTasksEqual(blocked, {
        ...blocked,
        pendingUserAction: { ...blocked.pendingUserAction!, summary: "別の操作が必要です" },
      }),
    ).toBe(false);

    const msgA: ChatMessage = {
      id: "m1",
      role: "taskEvent",
      text: "hello",
      attachments: [],
      toolChips: [],
      taskEventKind: "worker_message",
      isStreaming: false,
      createdAt: "2026-12-01T05:00:00.000Z",
    };
    expect(areChatMessagesEqual(msgA, { ...msgA, taskEventKind: "needs_input" })).toBe(false);
  });
});

describe("UI rendering for needs_input and proactive worker messages", () => {
  const project: Project = {
    id: "proj-1",
    name: "demo-app",
    path: "/tmp/demo-app",
    colorHex: "#3B82F6",
    gitBranch: "main",
    addedAt: "2026-12-01T00:00:00.000Z",
  };

  it("renders TaskCard & TaskSidebar distinctly for needs_input (orange badge, callout, reply CTA, filter pill, no Done/Land)", () => {
    const blocked = makeTask({
      id: "task-blocked",
      taskNumber: 15,
      title: "クラウド認証の更新",
      worktreePath: "/tmp/wt/t15",
      worktreeBranch: "conductor/t15",
      landStatus: "unlanded",
    });
    const review = makeTask({
      id: "task-review",
      taskNumber: 16,
      title: "完了済みレビュー待ち",
      status: "needs_review",
      pendingUserAction: null,
      currentStep: "完了・確認待ち",
    });

    const cardHtml = renderToStaticMarkup(
      React.createElement(TaskCard, {
        task: blocked,
        colorHex: "#3B82F6",
        locale: "ja",
        isSelected: false,
        onSelect: () => {},
        onOpenPreview: () => {},
        onMention: () => {},
        onUpdateStatus: () => {},
        onStop: () => {},
        onDelete: () => {},
        onLand: () => {},
      }),
    );

    expect(cardHtml).toContain('data-task-status="needs_input"');
    expect(cardHtml).toContain('data-testid="task-needs-input-badge"');
    expect(cardHtml).toContain('data-testid="task-user-action-callout"');
    expect(cardHtml).toContain('data-testid="task-quick-reply"');
    expect(cardHtml).toContain("AWS SSO ログインが必要です");
    expect(cardHtml).not.toContain('data-testid="task-quick-done"');
    expect(cardHtml).not.toContain('data-testid="task-quick-land"');

    const sidebarHtml = renderToStaticMarkup(
      React.createElement(TaskSidebar, {
        projects: [project],
        tasks: [blocked, review],
        locale: "ja",
        selectedProjectId: null,
        selectedTaskId: null,
        defaultNeedsInputOnly: true,
        onSelectProjectFilter: () => {},
        onAddProject: () => {},
        onScanDirectory: () => {},
        onRescanProjects: () => {},
        onRemoveProject: () => {},
        onMentionProject: () => {},
        onSelectTask: () => {},
        onOpenPreviewUrl: () => {},
        onMentionTask: () => {},
        onUpdateTaskStatus: () => {},
        onStopWorker: () => {},
        onDeleteTask: () => {},
      }),
    );
    expect(sidebarHtml).toContain('data-testid="sidebar-needs-input-badge"');
    expect(sidebarHtml).toContain('data-testid="filter-needs-input-pill"');
    expect(sidebarHtml).toContain('data-testid="project-group-needs-input-badge"');
    expect(sidebarHtml).toContain("クラウド認証の更新");
    // When defaultNeedsInputOnly is active, needs_review task is filtered out
    expect(sidebarHtml).not.toContain("完了済みレビュー待ち");
  });

  it("renders TaskEventCard distinctly for needs_input and worker_message, and TaskInspectorModal with action banner & status option", () => {
    const blocked = makeTask({
      id: "task-blocked",
      taskNumber: 21,
      title: "本番環境ログイン確認",
    });

    const needsInputEventHtml = renderToStaticMarkup(
      React.createElement(TaskEventCard, {
        message: {
          id: "msg-needs-input",
          role: "taskEvent",
          taskEventKind: "needs_input",
          relatedTaskId: blocked.id,
          text: "**[T21 · demo-app] 本番環境ログイン確認** — 要対応（ユーザー操作待ち）\nログインをお願いします。",
          attachments: [],
          toolChips: [],
          isStreaming: false,
          createdAt: "2026-12-01T05:00:00.000Z",
        },
        tasks: [blocked],
        projects: [project],
        locale: "ja",
        onOpenUrl: () => {},
        onOpenMarkdownFile: () => {},
        onOpenTask: () => {},
        onMentionTask: () => {},
        onUpdateTaskStatus: () => {},
        onLandTask: () => {},
      }),
    );

    expect(needsInputEventHtml).toContain('data-testid="task-event-needs-input-badge"');
    expect(needsInputEventHtml).toContain('data-testid="task-event-quick-reply"');
    expect(needsInputEventHtml).toContain("返信して再開");
    expect(needsInputEventHtml).not.toContain('data-testid="task-event-quick-done"');
    expect(needsInputEventHtml).not.toContain('data-testid="task-event-quick-land"');

    const workerMsgHtml = renderToStaticMarkup(
      React.createElement(TaskEventCard, {
        message: {
          id: "msg-worker-update",
          role: "taskEvent",
          taskEventKind: "worker_message",
          relatedTaskId: "task-run-22",
          text: "**[T22 · demo-app] ビルド最適化** — ワーカーからの連絡 · 進捗共有\nビルド時間を40%短縮しました。",
          attachments: [],
          toolChips: [],
          isStreaming: false,
          createdAt: "2026-12-01T05:01:00.000Z",
        },
        tasks: [
          makeTask({
            id: "task-run-22",
            taskNumber: 22,
            title: "ビルド最適化",
            status: "running",
            pendingUserAction: null,
            currentStep: "ベンチマーク中...",
          }),
        ],
        projects: [project],
        locale: "ja",
        onOpenUrl: () => {},
        onOpenMarkdownFile: () => {},
        onOpenTask: () => {},
        onMentionTask: () => {},
      }),
    );
    expect(workerMsgHtml).toContain('data-testid="task-event-worker-message-badge"');
    expect(workerMsgHtml).toContain("ワーカー連絡");

    const selectHtml = renderToStaticMarkup(
      React.createElement(TaskStatusSelect, {
        status: "needs_input",
        locale: "ja",
        onUpdateStatus: () => {},
      }),
    );
    expect(selectHtml).toContain('value="needs_input"');
    expect(selectHtml).toContain("要対応");

    const inspectorHtml = renderToStaticMarkup(
      React.createElement(TaskInspectorModal, {
        task: blocked,
        project,
        projectColorHex: "#3B82F6",
        locale: "ja",
        onClose: () => {},
        onUpdateStatus: () => ({ ok: true }),
        onOpenPreviewUrl: () => {},
        onMentionInChat: () => {},
        onStopWorker: () => {},
      }),
    );
    expect(inspectorHtml).toContain('data-testid="inspector-user-action-banner"');
    expect(inspectorHtml).toContain('data-testid="inspector-reply-resume-btn"');
    expect(inspectorHtml).toContain("ユーザー対応が必要です");
    expect(inspectorHtml).toContain("ログイン必要");
    expect(inspectorHtml).toContain("AWS SSO ログインが必要です");
    expect(inspectorHtml).toContain("チャットで返信・再開");
  });
});
