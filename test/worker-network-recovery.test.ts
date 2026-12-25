import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AgyAcpClient, AgyAcpSessionUpdate } from "../src/main/agy-acp-client.js";
import type { BrowserManager } from "../src/main/browser-manager.js";
import type { CliTurnCallbacks, RunningCliTurn } from "../src/main/cli-agent-runner.js";
import type { CodexAppServerClient, CodexNotification } from "../src/main/codex-client.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import { StateStore } from "../src/main/state-store.js";
import {
  buildNetworkRecoveryFallbackPrompt,
  buildNetworkRecoverySessionResumePrompt,
  computeNetworkBackoffMs,
  detectTransientNetworkError,
  isExcludedNonTransientError,
  isSessionNotFoundOrUnsupportedResumeError,
  probeNetworkConnectivity,
} from "../src/main/worker-network-recovery.js";
import type { AgentTask, Project } from "../src/shared/types.js";

function createFakeBrowserManager(): BrowserManager {
  return {
    getTabs: () => [],
    getActiveTabId: () => null,
    getActiveTab: () => null,
    isPickingElement: () => false,
    restore: () => {},
  } as unknown as BrowserManager;
}

function setControllerProviders(
  ctrl: ConductorController,
  avail: { codex?: boolean; agy?: boolean; claude?: boolean },
): void {
  (ctrl as unknown as Record<string, unknown>).isConnected = Boolean(
    avail.codex || avail.agy || avail.claude,
  );
  (ctrl as unknown as Record<string, unknown>).providers = {
    codex: {
      id: "codex",
      label: "Codex",
      available: Boolean(avail.codex),
      detail: avail.codex ? "接続済み" : "未検出",
      models: avail.codex
        ? [
            {
              id: "gpt-5.4",
              model: "gpt-5.4",
              displayName: "GPT-5.4",
              description: "",
              supportedEfforts: ["low", "medium", "high"],
              defaultEffort: "medium",
              isDefault: true,
            },
          ]
        : [],
    },
    agy: {
      id: "agy",
      label: "AGY",
      available: Boolean(avail.agy),
      detail: avail.agy ? "利用可能" : "未検出",
      models: avail.agy
        ? [
            {
              id: "gemini-4-neon-high",
              model: "gemini-4-neon-high",
              displayName: "Gemini 4 Neon (High)",
              description: "",
              supportedEfforts: [],
              defaultEffort: "",
              isDefault: true,
            },
          ]
        : [],
    },
    claude: {
      id: "claude",
      label: "Claude",
      available: Boolean(avail.claude),
      detail: avail.claude ? "利用可能" : "未検出",
      models: avail.claude
        ? [
            {
              id: "claude-sonnet",
              model: "sonnet",
              displayName: "Claude Sonnet",
              description: "",
              supportedEfforts: ["low", "medium", "high"],
              defaultEffort: "medium",
              isDefault: true,
            },
          ]
        : [],
    },
  };
}

function createFakeCodexWorkerClient() {
  let seq = 0;
  const notificationListeners = new Set<(n: CodexNotification) => void>();
  const disconnectListeners = new Set<(reason: string) => void>();
  const calls = {
    startThread: [] as Array<Record<string, unknown>>,
    resumeThread: [] as Array<Record<string, unknown>>,
    startTurn: [] as Array<Record<string, unknown>>,
    interruptTurn: [] as Array<{ threadId: string; turnId: string }>,
  };

  const client = {
    label: "fake-codex-worker",
    isConnected: () => true,
    connect: async () => {},
    onNotification: (cb: (n: CodexNotification) => void) => {
      notificationListeners.add(cb);
      return () => notificationListeners.delete(cb);
    },
    onDisconnect: (cb: (reason: string) => void) => {
      disconnectListeners.add(cb);
      return () => disconnectListeners.delete(cb);
    },
    stop: () => {},
    startThread: async (opts: Record<string, unknown>) => {
      calls.startThread.push(opts);
      seq += 1;
      return `codex-thr-${seq}`;
    },
    resumeThread: async (opts: Record<string, unknown>) => {
      calls.resumeThread.push(opts);
      return String(opts.threadId);
    },
    startTurn: async (opts: Record<string, unknown>) => {
      calls.startTurn.push(opts);
      seq += 1;
      return `codex-turn-${seq}`;
    },
    interruptTurn: async (threadId: string, turnId: string) => {
      calls.interruptTurn.push({ threadId, turnId });
    },
  };

  const emitNotification = (n: CodexNotification) => {
    for (const cb of notificationListeners) cb(n);
  };

  const emitDisconnect = (reason: string) => {
    for (const cb of disconnectListeners) cb(reason);
  };

  return {
    client: client as unknown as CodexAppServerClient,
    calls,
    emitNotification,
    emitDisconnect,
  };
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 3_000,
  intervalMs = 10,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

describe("detectTransientNetworkError", () => {
  it("detects AGY provider network warning banner even when turn returns ok=true", () => {
    const standalone = detectTransientNetworkError({
      ok: true,
      finalText: "⚠ There was a network issue connecting to the server, please try again.",
      provider: "agy",
    });
    expect(standalone.isTransient).toBe(true);
    expect(standalone.category).toBe("provider_network_banner");

    const trailing = detectTransientNetworkError({
      ok: true,
      finalText:
        "ファイルを調査しています...\n\n⚠ There was a network issue connecting to the server, please try again.",
      provider: "agy",
    });
    expect(trailing.isTransient).toBe(true);
    expect(trailing.category).toBe("provider_network_banner");

    const plainStandalone = detectTransientNetworkError({
      ok: true,
      finalText: "There was a network issue connecting to the server, please try again.",
      provider: "agy",
    });
    expect(plainStandalone.isTransient).toBe(true);
  });

  it("does NOT false-positive on normal completion reports that discuss network errors", () => {
    const reportMentioningTerms = [
      "## 変更概要",
      "- `There was a network issue connecting to the server` や `ECONNRESET`, `ETIMEDOUT`, `fetch failed` を検知して自動再開する機能を追加しました。",
      "```",
      "⚠ There was a network issue connecting to the server, please try again.",
      "```",
      "テストもすべて通過しました。",
    ].join("\n");

    expect(
      detectTransientNetworkError({
        ok: true,
        finalText: reportMentioningTerms,
        provider: "agy",
      }).isTransient,
    ).toBe(false);

    const proseEndingWithoutWarningSymbol =
      "調査が完了しました。\nThere was a network issue connecting to the server, please try again.";
    expect(
      detectTransientNetworkError({
        ok: true,
        finalText: proseEndingWithoutWarningSymbol,
        provider: "agy",
      }).isTransient,
    ).toBe(false);

    // F-r1-06: Normal short report starting with network-issue phrasing must NEVER trigger retry
    expect(
      detectTransientNetworkError({
        ok: true,
        provider: "codex",
        finalText:
          "There was a network issue connecting to the server yesterday. The fix is deployed and all tests pass.",
      }).isTransient,
    ).toBe(false);

    expect(
      detectTransientNetworkError({
        ok: true,
        provider: "agy",
        finalText:
          "There was a network issue connecting to the server earlier, which is now resolved and verified.",
      }).isTransient,
    ).toBe(false);

    // Non-AGY provider plain text without warning symbol must NOT match AGY banner
    expect(
      detectTransientNetworkError({
        ok: true,
        provider: "codex",
        finalText: "There was a network issue connecting to the server, please try again.",
      }).isTransient,
    ).toBe(false);
  });

  it("detects common transient network failures across providers when ok=false", () => {
    const cases: Array<[string, string]> = [
      ["read ECONNRESET", "network_error_code"],
      ["connect ETIMEDOUT 142.250.196.10:443", "network_error_code"],
      ["getaddrinfo ENOTFOUND api.anthropic.com", "dns_failure"],
      ["getaddrinfo EAI_AGAIN generativelanguage.googleapis.com", "dns_failure"],
      ["TypeError: fetch failed", "connection_failure"],
      ["Error: socket hang up", "connection_failure"],
      ["Network error while streaming response", "connection_failure"],
      ["APIConnectionTimeoutError: Request timed out", "timeout"],
      ["Client network socket disconnected before secure TLS connection was established", "tls_disconnect"],
      ["HTTP 503 Service Unavailable", "upstream_gateway"],
      ["⚠ There was a network issue connecting to the server, please try again.", "provider_network_banner"],
    ];

    for (const [errorMessage, expectedCategory] of cases) {
      const res = detectTransientNetworkError({ ok: false, errorMessage });
      expect(res.isTransient, `Expected transient match for: ${errorMessage}`).toBe(true);
      expect(res.category).toBe(expectedCategory);
    }

    // Generic exit wrapper with short network error in finalText
    const wrapperRes = detectTransientNetworkError({
      ok: false,
      errorMessage: "agy exited with code 1",
      finalText: "TypeError: fetch failed (ECONNRESET)",
      provider: "agy",
    });
    expect(wrapperRes.isTransient).toBe(true);
  });

  it("excludes auth, billing/quota, rate-limit, invalid model, user stop, and code errors", () => {
    const nonTransientCases = [
      "401 Unauthorized: Invalid API key",
      "403 Forbidden: Access denied",
      "Authentication failed: please run agy login",
      "Token expired: please re-authenticate",
      "429 Too Many Requests: rate limit exceeded",
      "You exceeded your current quota (insufficient_quota)",
      "402 Payment Required: credit balance is too low",
      "401 Unauthorized: fetch failed",
      "429 rate_limit_error: network error",
      "rate_limit_error: network error",
      "authentication_error: fetch failed",
      "insufficient_quota_error: ECONNRESET",
      "Unknown model ID: gemini-3.8-flash-low",
      "context_length_exceeded: maximum context length reached",
      "Cancelled by user",
      "ユーザーにより停止",
      "SyntaxError: Unexpected token }",
      "ReferenceError: foo is not defined",
      "TS2345: Argument of type 'string' is not assignable",
      "ENOENT: no such file or directory, open '/tmp/missing'",
      "Cannot find module './missing.js'",
      "connect ECONNREFUSED 127.0.0.1:5432",
      "connect ECONNREFUSED localhost:3000",
    ];

    for (const errorMessage of nonTransientCases) {
      const res = detectTransientNetworkError({ ok: false, errorMessage });
      expect(res.isTransient, `Expected non-transient for: ${errorMessage}`).toBe(false);
    }

    // F-r1-07: Generic wrapper exit with local test/loopback failure in finalText must NOT retry
    expect(
      detectTransientNetworkError({
        ok: false,
        errorMessage: "agy exited with code 1",
        finalText: "Unit test failed: connect ECONNREFUSED 127.0.0.1:5432",
        provider: "agy",
      }).isTransient,
    ).toBe(false);

    expect(isExcludedNonTransientError("rate_limit_error: network error")).toBe(true);
    expect(isSessionNotFoundOrUnsupportedResumeError("Conversation not found")).toBe(true);
    expect(isSessionNotFoundOrUnsupportedResumeError("session not found")).toBe(true);
    expect(isSessionNotFoundOrUnsupportedResumeError("Thread expired")).toBe(true);
    expect(isSessionNotFoundOrUnsupportedResumeError("401 Unauthorized")).toBe(false);
    expect(isSessionNotFoundOrUnsupportedResumeError("429 Too Many Requests")).toBe(false);
    expect(isSessionNotFoundOrUnsupportedResumeError("Codex RPC timeout: turn/start")).toBe(false);
    expect(isSessionNotFoundOrUnsupportedResumeError("read ECONNRESET")).toBe(false);

    // Plain interruption with no network error signal
    expect(
      detectTransientNetworkError({
        ok: false,
        interrupted: true,
        errorMessage: undefined,
        finalText: "",
      }).isTransient,
    ).toBe(false);
  });
});

describe("computeNetworkBackoffMs, probeNetworkConnectivity, and prompts", () => {
  it("computes capped exponential backoff delays", () => {
    expect(computeNetworkBackoffMs(1, { baseBackoffMs: 5_000, maxBackoffMs: 60_000 })).toBe(5_000);
    expect(computeNetworkBackoffMs(2, { baseBackoffMs: 5_000, maxBackoffMs: 60_000 })).toBe(10_000);
    expect(computeNetworkBackoffMs(3, { baseBackoffMs: 5_000, maxBackoffMs: 60_000 })).toBe(20_000);
    expect(computeNetworkBackoffMs(4, { baseBackoffMs: 5_000, maxBackoffMs: 60_000 })).toBe(40_000);
    expect(computeNetworkBackoffMs(5, { baseBackoffMs: 5_000, maxBackoffMs: 60_000 })).toBe(60_000);
    expect(computeNetworkBackoffMs(9, { baseBackoffMs: 5_000, maxBackoffMs: 60_000 })).toBe(60_000);
  });

  it("probeNetworkConnectivity treats any HTTP response as online and rejects/aborts as offline", async () => {
    const okFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 404 }));
    expect(await probeNetworkConnectivity("agy", { fetchImpl: okFetch, timeoutMs: 500 })).toBe(true);

    const failFetch = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("fetch failed"));
    expect(await probeNetworkConnectivity("codex", { fetchImpl: failFetch, timeoutMs: 500 })).toBe(false);

    const abortedController = new AbortController();
    abortedController.abort();
    expect(
      await probeNetworkConnectivity("claude", {
        fetchImpl: okFetch,
        signal: abortedController.signal,
      }),
    ).toBe(false);
  });

  it("builds concise session-resume and fallback prompts in Japanese and English", () => {
    const task: Pick<
      AgentTask,
      "title" | "summary" | "workerPrompt" | "lastWorkerPrompt" | "activities" | "worktreeBranch"
    > = {
      title: "Fix sync",
      summary: "",
      workerPrompt: "Implement network recovery.",
      lastWorkerPrompt: "Add unit tests too.",
      activities: [],
      worktreeBranch: "conductor/task-123",
    };

    const jaResume = buildNetworkRecoverySessionResumePrompt(task, {
      attempt: 1,
      maxAttempts: 5,
      preferredLanguage: "ja",
    });
    expect(jaResume).toContain("直前のネットワークエラーで中断した箇所から作業を再開してください");
    expect(jaResume).toContain("1/5");
    expect(jaResume).toContain("conductor/task-123");

    const enResume = buildNetworkRecoverySessionResumePrompt(task, {
      attempt: 2,
      maxAttempts: 5,
      preferredLanguage: "en",
    });
    expect(enResume).toContain("transient network error");
    expect(enResume).toContain("2/5");

    const jaFallback = buildNetworkRecoveryFallbackPrompt(task, {
      attempt: 1,
      maxAttempts: 5,
      preferredLanguage: "ja",
    });
    expect(jaFallback).toContain("Implement network recovery.");
    expect(jaFallback).toContain("Add unit tests too.");
  });
});

describe("ConductorController network recovery auto-resume", () => {
  function setupTempDirs() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-net-rec-"));
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-net-proj-"));
    const project: Project = {
      id: "proj-1",
      name: "demo-app",
      path: projectDir,
      colorHex: "#3B82F6",
      gitBranch: null,
      addedAt: "2026-12-24T00:00:00.000Z",
    };
    return {
      tmpDir,
      projectDir,
      project,
      cleanup: () => {
        fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
        fs.rmSync(projectDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      },
    };
  }

  it("auto-resumes AGY worker after network recovery when AGY ends with the network warning banner", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      let probeCalls = 0;
      let isOnline = false;
      const agyCalls: Array<{ conversationId?: string | null; prompt: string }> = [];
      const agyCallbacks: CliTurnCallbacks[] = [];

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: createFakeCodexWorkerClient().client,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 10,
          maxBackoffMs: 40,
          offlinePollIntervalMs: 15,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => {
            probeCalls += 1;
            return isOnline;
          },
        },
        cliWorkerRunner: {
          runAgyTurn: (opts, cb): RunningCliTurn => {
            agyCalls.push({ conversationId: opts.conversationId, prompt: opts.prompt });
            agyCallbacks.push(cb);
            if (agyCalls.length === 1) {
              cb.onSessionId?.("agy-sess-947");
            }
            return { cancel: () => {} };
          },
        },
      });
      setControllerProviders(ctrl, { agy: true, codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      const startRes = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Long running AGY task",
        prompt: "Refactor billing pipeline",
        provider: "agy",
      });
      expect(startRes.isError).toBeFalsy();
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

      // Simulate AGY returning ok=true with the exact warning banner from T947/T948
      agyCallbacks[0]!.onTextDelta?.(
        "⚠ There was a network issue connecting to the server, please try again.",
      );
      agyCallbacks[0]!.onComplete?.({
        ok: true,
        finalText: "⚠ There was a network issue connecting to the server, please try again.",
      });

      // Task MUST stay running in network-recovery waiting state, NOT stop in needs_review!
      const waitingTask = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(waitingTask.status).toBe("running");
      expect(waitingTask.currentStep).toContain("ネットワーク復旧待ち（再試行 1/3）");
      expect(waitingTask.progressMessages?.some((p) => p.text.includes("ネットワーク復旧待ち"))).toBe(
        true,
      );

      // While offline, connectivity probe polls without launching a new turn
      await waitForCondition(() => probeCalls >= 2);
      expect(agyCalls).toHaveLength(1);

      // Network recovers -> worker automatically resumes the SAME AGY session!
      isOnline = true;
      await waitForCondition(() => agyCalls.length === 2);

      expect(agyCalls[1]!.conversationId).toBe("agy-sess-947");
      expect(agyCalls[1]!.prompt).toContain("直前のネットワークエラーで中断した箇所から作業を再開してください");

      const resumedSnap = ctrl.getSnapshot();
      const resumedTask = resumedSnap.tasks.find((t) => t.id === taskId)!;
      expect(resumedTask.status).toBe("running");
      expect(resumedTask.currentStep).toContain("自動再開中（再試行 1/3）");
      expect(
        resumedSnap.messages.some(
          (m) =>
            m.role === "taskEvent" &&
            m.relatedTaskId === taskId &&
            m.text.includes("ネットワーク復旧により自動再開しました（再試行 1/3）"),
        ),
      ).toBe(true);

      // Resumed turn completes normally -> transitions to needs_review cleanly
      agyCallbacks[1]!.onTextDelta?.("完了しました。全テスト通過。");
      agyCallbacks[1]!.onComplete?.({
        ok: true,
        finalText: "完了しました。全テスト通過。",
      });

      const completedTask = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(completedTask.status).toBe("needs_review");
      expect(completedTask.finalReport).toBe("完了しました。全テスト通過。");

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("auto-resumes AGY ACP parent worker when prompt resolves with network banner or rejects with ECONNRESET", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      const updateListeners = new Set<(u: AgyAcpSessionUpdate) => void>();
      let promptCalls = 0;
      let resumeCalls = 0;
      let createCalls = 0;

      const fakeAgyAcpClient = {
        label: "fake-agy-worker",
        isAvailable: () => true,
        isConnected: () => true,
        getCachedModels: () => [],
        connect: async () => {},
        stop: () => {},
        onSessionUpdate: (cb: (u: AgyAcpSessionUpdate) => void) => {
          updateListeners.add(cb);
          return () => updateListeners.delete(cb);
        },
        onDisconnect: () => () => {},
        createSession: async () => {
          createCalls += 1;
          return {
            sessionId: "acp-sess-1",
            availableModels: [],
            currentModelId: "gemini-4-neon-high",
            currentThoughtLevel: null,
          };
        },
        resumeSession: async (opts: { sessionId: string }) => {
          resumeCalls += 1;
          return {
            sessionId: opts.sessionId,
            availableModels: [],
            currentModelId: "gemini-4-neon-high",
            currentThoughtLevel: null,
          };
        },
        setModel: async () => {},
        prompt: async (opts: { sessionId: string; text: string }) => {
          promptCalls += 1;
          if (promptCalls === 1) {
            // 1st attempt: AGY ACP emits warning banner and returns end_turn
            for (const cb of updateListeners) {
              cb({
                sessionId: opts.sessionId,
                updateType: "agent_message_chunk",
                raw: {
                  sessionUpdate: "agent_message_chunk",
                  content: {
                    type: "text",
                    text: "⚠ There was a network issue connecting to the server, please try again.",
                  },
                },
              });
            }
            return { stopReason: "end_turn" };
          }
          if (promptCalls === 2) {
            // 2nd attempt: RPC fails with ECONNRESET (must NOT fall back to runAgyTurn)
            throw new Error("AGY ACP RPC error (session/prompt): read ECONNRESET");
          }
          // 3rd attempt: succeeds
          for (const cb of updateListeners) {
            cb({
              sessionId: opts.sessionId,
              updateType: "agent_message_chunk",
              raw: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "ACP task completed cleanly." },
              },
            });
          }
          return { stopReason: "end_turn" };
        },
        cancelSession: () => {},
        closeSession: async () => {},
      } as unknown as AgyAcpClient;

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: createFakeCodexWorkerClient().client,
        agyWorkerClient: fakeAgyAcpClient,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 10,
          maxBackoffMs: 30,
          offlinePollIntervalMs: 10,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => true,
        },
      });
      setControllerProviders(ctrl, { agy: true, codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];
      // Stub mcpServer.getWorkerUrl so launchCliProjectWorker picks the AGY ACP parent worker path
      (ctrl as unknown as { mcpServer: { getWorkerUrl: () => string; stop: () => Promise<void> } }).mcpServer = {
        getWorkerUrl: () => "http://127.0.0.1:43210/worker-mcp",
        stop: async () => {},
      };

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      const startRes = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "ACP worker recovery test",
        prompt: "Build widget",
        provider: "agy",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

      await waitForCondition(
        () => ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.status === "needs_review",
      );

      expect(createCalls).toBe(1);
      expect(resumeCalls).toBe(2);
      expect(promptCalls).toBe(3);
      const doneTask = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(doneTask.finalReport).toBe("ACP task completed cleanly.");

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("auto-resumes Claude CLI worker while preserving sessionId and auto-resumes Codex worker on turn failure", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      const fakeCodex = createFakeCodexWorkerClient();
      const claudeCalls: Array<{ sessionId?: string | null; prompt: string }> = [];
      const claudeCallbacks: CliTurnCallbacks[] = [];

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: fakeCodex.client,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 10,
          maxBackoffMs: 30,
          offlinePollIntervalMs: 10,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => true,
        },
        cliWorkerRunner: {
          runClaudeTurn: (opts, cb): RunningCliTurn => {
            claudeCalls.push({ sessionId: opts.sessionId, prompt: opts.prompt });
            claudeCallbacks.push(cb);
            if (claudeCalls.length === 1) {
              cb.onSessionId?.("claude-sess-42");
            }
            return { cancel: () => {} };
          },
        },
      });
      setControllerProviders(ctrl, { claude: true, codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      // 1. Claude worker fails with fetch failed (even before output) -> keeps sessionId & auto-resumes
      const claudeStart = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Claude recovery",
        prompt: "Audit routes",
        provider: "claude",
      });
      const claudeTaskId = (JSON.parse(claudeStart.text) as { task: { id: string } }).task.id;
      claudeCallbacks[0]!.onComplete?.({
        ok: false,
        finalText: "",
        errorMessage: "TypeError: fetch failed",
      });

      await waitForCondition(() => claudeCalls.length === 2);
      expect(claudeCalls[1]!.sessionId).toBe("claude-sess-42");
      claudeCallbacks[1]!.onComplete?.({ ok: true, finalText: "Claude done" });
      expect(ctrl.getSnapshot().tasks.find((t) => t.id === claudeTaskId)?.status).toBe(
        "needs_review",
      );

      // 2. Codex worker receives network error notification + failed turn/completed -> resumes same thread
      const codexStart = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Codex recovery",
        prompt: "Fix parser",
        provider: "codex",
      });
      const codexTaskId = (JSON.parse(codexStart.text) as { task: { id: string } }).task.id;
      const codexTaskBefore = ctrl.getSnapshot().tasks.find((t) => t.id === codexTaskId)!;
      const threadId = codexTaskBefore.workerThreadId!;
      const turnId = codexTaskBefore.activeTurnId!;

      fakeCodex.emitNotification({
        method: "error",
        params: { error: { message: "read ECONNRESET" } },
        threadId,
        turnId,
        itemId: null,
      });
      fakeCodex.emitNotification({
        method: "turn/completed",
        params: { turn: { id: turnId, status: "failed" } },
        threadId,
        turnId,
        itemId: null,
      });

      await waitForCondition(() => fakeCodex.calls.resumeThread.length === 1);
      expect(fakeCodex.calls.resumeThread[0]!.threadId).toBe(threadId);
      expect(fakeCodex.calls.startTurn).toHaveLength(2);
      expect(String(fakeCodex.calls.startTurn[1]!.text)).toContain(
        "直前のネットワークエラーで中断した箇所から作業を再開してください",
      );

      const resumedCodexTask = ctrl.getSnapshot().tasks.find((t) => t.id === codexTaskId)!;
      fakeCodex.emitNotification({
        method: "item/agentMessage/delta",
        params: { delta: "Codex done" },
        threadId,
        turnId: resumedCodexTask.activeTurnId,
        itemId: "msg-1",
      });
      fakeCodex.emitNotification({
        method: "turn/completed",
        params: { turn: { id: resumedCodexTask.activeTurnId, status: "completed" } },
        threadId,
        turnId: resumedCodexTask.activeTurnId,
        itemId: null,
      });

      expect(ctrl.getSnapshot().tasks.find((t) => t.id === codexTaskId)?.status).toBe(
        "needs_review",
      );

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("does NOT auto-resume on non-transient errors (auth/quota/code) and enforces max retry cap", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      let probeCalls = 0;
      const agyCallbacksByTask = new Map<string, CliTurnCallbacks[]>();
      const agyRunCounts = new Map<string, number>();

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: createFakeCodexWorkerClient().client,
        networkRecovery: {
          maxResumeAttempts: 2,
          baseBackoffMs: 10,
          maxBackoffMs: 20,
          offlinePollIntervalMs: 10,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => {
            probeCalls += 1;
            return true;
          },
        },
        cliWorkerRunner: {
          runAgyTurn: (opts, cb): RunningCliTurn => {
            const key = opts.prompt.includes("Auth fail task") ? "auth" : "cap";
            agyRunCounts.set(key, (agyRunCounts.get(key) ?? 0) + 1);
            const list = agyCallbacksByTask.get(key) ?? [];
            list.push(cb);
            agyCallbacksByTask.set(key, list);
            cb.onSessionId?.(`sess-${key}`);
            return { cancel: () => {} };
          },
        },
      });
      setControllerProviders(ctrl, { agy: true, codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      // 1. Auth error must fail immediately without touching connectivity probe
      const authStart = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Auth fail task",
        prompt: "Auth fail task prompt",
        provider: "agy",
      });
      const authTaskId = (JSON.parse(authStart.text) as { task: { id: string } }).task.id;
      agyCallbacksByTask.get("auth")![0]!.onComplete?.({
        ok: false,
        finalText: "",
        errorMessage: "401 Unauthorized: invalid API key",
      });
      expect(ctrl.getSnapshot().tasks.find((t) => t.id === authTaskId)?.status).toBe("failed");
      expect(probeCalls).toBe(0);
      expect(agyRunCounts.get("auth")).toBe(1);

      // 2. Repeated transient network errors stop after maxResumeAttempts=2 (total 3 runs: initial + 2 retries)
      const capStart = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Retry cap task",
        prompt: "Retry cap prompt",
        provider: "agy",
      });
      const capTaskId = (JSON.parse(capStart.text) as { task: { id: string } }).task.id;

      // Initial failure -> schedules retry 1/2
      agyCallbacksByTask.get("cap")![0]!.onComplete?.({
        ok: false,
        finalText: "",
        errorMessage: "connect ETIMEDOUT",
      });
      await waitForCondition(() => (agyCallbacksByTask.get("cap")?.length ?? 0) === 2);

      // Retry 1/2 fails -> schedules retry 2/2
      agyCallbacksByTask.get("cap")![1]!.onComplete?.({
        ok: false,
        finalText: "",
        errorMessage: "connect ETIMEDOUT",
      });
      await waitForCondition(() => (agyCallbacksByTask.get("cap")?.length ?? 0) === 3);

      // Retry 2/2 fails -> retry cap reached -> fails cleanly without scheduling retry 3
      agyCallbacksByTask.get("cap")![2]!.onComplete?.({
        ok: false,
        finalText: "",
        errorMessage: "connect ETIMEDOUT",
      });

      const failedCap = ctrl.getSnapshot().tasks.find((t) => t.id === capTaskId)!;
      expect(failedCap.status).toBe("failed");
      expect(
        ctrl
          .getSnapshot()
          .messages.some(
            (m) =>
              m.role === "taskEvent" &&
              m.relatedTaskId === capTaskId &&
              m.text.includes("再試行上限（2/2）"),
          ),
      ).toBe(true);

      await new Promise((r) => setTimeout(r, 50));
      expect(agyRunCounts.get("cap")).toBe(3);

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("cancels pending network recovery on stopTaskWorker, deleteTask, sendToTaskWorker, and preserves startup auto-resume on shutdown", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      let isOnline = false;
      const runCounts = new Map<string, number>();
      const callbacksByTitle = new Map<string, CliTurnCallbacks[]>();

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: createFakeCodexWorkerClient().client,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 15,
          maxBackoffMs: 30,
          offlinePollIntervalMs: 15,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => isOnline,
        },
        cliWorkerRunner: {
          runAgyTurn: (opts, cb): RunningCliTurn => {
            const key =
              opts.prompt.includes("STOP_CASE")
                ? "stop"
                : opts.prompt.includes("DELETE_CASE")
                  ? "delete"
                  : opts.prompt.includes("MANUAL_CASE")
                    ? "manual"
                    : "shutdown";
            runCounts.set(key, (runCounts.get(key) ?? 0) + 1);
            const list = callbacksByTitle.get(key) ?? [];
            list.push(cb);
            callbacksByTitle.set(key, list);
            cb.onSessionId?.(`sess-${key}`);
            return { cancel: () => {} };
          },
        },
      });
      setControllerProviders(ctrl, { agy: true, codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      const start = async (tag: string) => {
        const res = await handleMCP("start_worker", {
          project_name: "demo-app",
          title: tag,
          prompt: `Do ${tag}`,
          provider: "agy",
        });
        return (JSON.parse(res.text) as { task: { id: string } }).task.id;
      };

      const stopTaskId = await start("STOP_CASE");
      const deleteTaskId = await start("DELETE_CASE");
      const manualTaskId = await start("MANUAL_CASE");
      const shutdownTaskId = await start("SHUTDOWN_CASE");

      // Trigger transient network error on all 4 tasks while offline
      for (const key of ["stop", "delete", "manual", "shutdown"]) {
        callbacksByTitle.get(key)![0]!.onComplete?.({
          ok: true,
          finalText: "⚠ There was a network issue connecting to the server, please try again.",
        });
      }

      // 1. User stops stopTaskId
      await ctrl.stopTaskWorker(stopTaskId);
      const stoppedTask = ctrl.getSnapshot().tasks.find((t) => t.id === stopTaskId)!;
      expect(stoppedTask.status).toBe("needs_review");
      expect(stoppedTask.currentStep).toBe("ユーザーにより停止");

      // 2. User deletes deleteTaskId
      await ctrl.deleteTask(deleteTaskId);
      expect(ctrl.getSnapshot().tasks.find((t) => t.id === deleteTaskId)).toBeUndefined();

      // 3. User manually intervenes on manualTaskId via sendToTaskWorker
      const sendRes = await ctrl.sendToTaskWorker(manualTaskId, "MANUAL_CASE follow-up");
      expect(sendRes.ok).toBe(true);
      expect(runCounts.get("manual")).toBe(2);

      // 4. Shutdown while shutdownTaskId is STILL waiting for network recovery -> marks autoResumeOnStartup
      await ctrl.shutdown();
      const persisted = new StateStore(env.tmpDir).load();
      const savedShutdownTask = persisted.tasks.find((t) => t.id === shutdownTaskId)!;
      expect(savedShutdownTask.autoResumeOnStartup).toBe(true);
      expect(savedShutdownTask.status).toBe("queued");

      // Bring network online after stop/delete/shutdown -> NONE of the cancelled timers should fire
      isOnline = true;
      await new Promise((r) => setTimeout(r, 60));
      expect(runCounts.get("stop")).toBe(1);
      expect(runCounts.get("delete")).toBe(1);
      expect(runCounts.get("manual")).toBe(2);
      expect(runCounts.get("shutdown")).toBe(1);
    } finally {
      env.cleanup();
    }
  });

  it("stops waiting cleanly with failed status when offline wait times out", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      let agyCalls = 0;
      let capturedCb: CliTurnCallbacks | null = null;

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: createFakeCodexWorkerClient().client,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 5,
          maxBackoffMs: 10,
          offlinePollIntervalMs: 10,
          maxOfflineWaitMs: 35,
          probeConnectivity: async () => false,
        },
        cliWorkerRunner: {
          runAgyTurn: (_opts, cb): RunningCliTurn => {
            agyCalls += 1;
            capturedCb = cb;
            cb.onSessionId?.("agy-offline-timeout");
            return { cancel: () => {} };
          },
        },
      });
      setControllerProviders(ctrl, { agy: true, codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      const startRes = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Offline timeout task",
        prompt: "Test timeout",
        provider: "agy",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

      capturedCb!.onComplete?.({
        ok: false,
        finalText: "",
        errorMessage: "getaddrinfo ENOTFOUND generativelanguage.googleapis.com",
      });

      await waitForCondition(
        () => ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.status === "failed",
      );

      expect(agyCalls).toBe(1);
      expect(
        ctrl
          .getSnapshot()
          .messages.some(
            (m) =>
              m.role === "taskEvent" &&
              m.relatedTaskId === taskId &&
              m.text.includes("タイムアウト"),
          ),
      ).toBe(true);

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("F-r1-01: cancels Codex recovery cleanly when stopTaskWorker runs during in-flight resumeThread or startTurn", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      const fakeCodex = createFakeCodexWorkerClient();

      let resolveResume!: (threadId: string) => void;
      let resumeCalled = false;
      (fakeCodex.client as unknown as { resumeThread: (opts: Record<string, unknown>) => Promise<string> }).resumeThread =
        async (opts) => {
          fakeCodex.calls.resumeThread.push(opts);
          resumeCalled = true;
          return new Promise<string>((resolve) => {
            resolveResume = resolve;
          });
        };

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: fakeCodex.client,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 10,
          maxBackoffMs: 20,
          offlinePollIntervalMs: 10,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => true,
        },
      });
      setControllerProviders(ctrl, { codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      const startRes = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Codex mid-resume stop",
        prompt: "Do work",
        provider: "codex",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
      const initial = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;

      fakeCodex.emitNotification({
        method: "error",
        params: { error: { message: "read ECONNRESET" } },
        threadId: initial.workerThreadId!,
        turnId: initial.activeTurnId!,
        itemId: null,
      });
      fakeCodex.emitNotification({
        method: "turn/completed",
        params: { turn: { id: initial.activeTurnId!, status: "failed" } },
        threadId: initial.workerThreadId!,
        turnId: initial.activeTurnId!,
        itemId: null,
      });

      // Wait until resumeThread is in-flight
      await waitForCondition(() => resumeCalled);

      // User stops the task while resumeThread is awaiting
      await ctrl.stopTaskWorker(taskId);
      expect(ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.status).toBe("needs_review");

      // Now let resumeThread resolve — startTurn MUST NOT be called and task MUST stay needs_review
      resolveResume(initial.workerThreadId!);
      await new Promise((r) => setTimeout(r, 40));

      expect(fakeCodex.calls.startTurn).toHaveLength(1);
      expect(ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.status).toBe("needs_review");

      // Second check: stopTaskWorker while startTurn itself is in-flight -> must interruptTurn & stay needs_review
      const startRes2 = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Codex mid-startTurn stop",
        prompt: "Do work 2",
        provider: "codex",
      });
      const taskId2 = (JSON.parse(startRes2.text) as { task: { id: string } }).task.id;
      const initial2 = ctrl.getSnapshot().tasks.find((t) => t.id === taskId2)!;

      let resolveStartTurn!: (turnId: string) => void;
      let secondStartTurnCalled = false;
      (fakeCodex.client as unknown as { resumeThread: (opts: Record<string, unknown>) => Promise<string> }).resumeThread =
        async (opts) => {
          fakeCodex.calls.resumeThread.push(opts);
          return String(opts.threadId);
        };
      const origStartTurn = fakeCodex.client.startTurn.bind(fakeCodex.client);
      (fakeCodex.client as unknown as { startTurn: (opts: Record<string, unknown>) => Promise<string> }).startTurn =
        async (opts) => {
          if (opts.threadId === initial2.workerThreadId) {
            fakeCodex.calls.startTurn.push(opts);
            secondStartTurnCalled = true;
            return new Promise<string>((resolve) => {
              resolveStartTurn = resolve;
            });
          }
          return origStartTurn(opts as Parameters<typeof origStartTurn>[0]);
        };

      fakeCodex.emitNotification({
        method: "turn/completed",
        params: { turn: { id: initial2.activeTurnId!, status: "failed", error: { message: "read ECONNRESET" } } },
        threadId: initial2.workerThreadId!,
        turnId: initial2.activeTurnId!,
        itemId: null,
      });

      await waitForCondition(() => secondStartTurnCalled);
      await ctrl.stopTaskWorker(taskId2);
      resolveStartTurn("late-orphan-turn");
      await waitForCondition(() =>
        fakeCodex.calls.interruptTurn.some((c) => c.turnId === "late-orphan-turn"),
      );
      expect(ctrl.getSnapshot().tasks.find((t) => t.id === taskId2)?.status).toBe("needs_review");

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("F-r1-02 & F-r1-03: preserves needs_input after requestTaskUserAction even on failed network turn, and cancels recovery on MCP update_task", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      const fakeCodex = createFakeCodexWorkerClient();

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: fakeCodex.client,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 25,
          maxBackoffMs: 30,
          offlinePollIntervalMs: 15,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => true,
        },
      });
      setControllerProviders(ctrl, { codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      // F-r1-02: requestTaskUserAction(approval) followed by failed ECONNRESET turn -> MUST stay needs_input, never auto-resume
      const startApproval = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Approval task",
        prompt: "Deploy after approval",
        provider: "codex",
      });
      const approvalTaskId = (JSON.parse(startApproval.text) as { task: { id: string } }).task.id;
      const approvalTask = ctrl.getSnapshot().tasks.find((t) => t.id === approvalTaskId)!;

      const reqRes = ctrl.requestTaskUserAction(approvalTaskId, {
        summary: "Approve production deploy",
        message: "Please confirm deploy.",
        kind: "approval",
      });
      expect(reqRes.ok).toBe(true);

      fakeCodex.emitNotification({
        method: "turn/completed",
        params: {
          turn: {
            id: approvalTask.activeTurnId!,
            status: "failed",
            error: { message: "read ECONNRESET" },
          },
        },
        threadId: approvalTask.workerThreadId!,
        turnId: approvalTask.activeTurnId!,
        itemId: null,
      });

      await new Promise((r) => setTimeout(r, 60));
      const afterApprovalFail = ctrl.getSnapshot().tasks.find((t) => t.id === approvalTaskId)!;
      expect(afterApprovalFail.status).toBe("needs_input");
      expect(afterApprovalFail.pendingUserAction?.kind).toBe("approval");
      expect(fakeCodex.calls.resumeThread).toHaveLength(0);
      expect(fakeCodex.calls.startTurn).toHaveLength(1);

      // F-r1-03: MCP update_task changing status while waiting for network recovery cancels recovery
      const startUpdate = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "MCP update_task cancel",
        prompt: "Long work",
        provider: "codex",
      });
      const updateTaskId = (JSON.parse(startUpdate.text) as { task: { id: string } }).task.id;
      const updateTask = ctrl.getSnapshot().tasks.find((t) => t.id === updateTaskId)!;

      fakeCodex.emitNotification({
        method: "turn/completed",
        params: {
          turn: {
            id: updateTask.activeTurnId!,
            status: "failed",
            error: { message: "read ECONNRESET" },
          },
        },
        threadId: updateTask.workerThreadId!,
        turnId: updateTask.activeTurnId!,
        itemId: null,
      });

      expect(ctrl.getSnapshot().tasks.find((t) => t.id === updateTaskId)?.currentStep).toContain(
        "ネットワーク復旧待ち",
      );

      const mcpUpdate = await handleMCP("update_task", {
        task_id: updateTaskId,
        status: "needs_input",
      });
      expect(mcpUpdate.isError).toBeFalsy();
      expect(ctrl.getSnapshot().tasks.find((t) => t.id === updateTaskId)?.status).toBe(
        "needs_input",
      );

      await new Promise((r) => setTimeout(r, 70));
      expect(ctrl.getSnapshot().tasks.find((t) => t.id === updateTaskId)?.status).toBe(
        "needs_input",
      );
      expect(fakeCodex.calls.resumeThread).toHaveLength(0);
      expect(fakeCodex.calls.startTurn).toHaveLength(2);

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("F-r1-04: preserves unsent follow-up prompt when AGY ACP resumeSession fails with ECONNRESET before prompt dispatch", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      const updateListeners = new Set<(u: AgyAcpSessionUpdate) => void>();
      const promptTexts: string[] = [];
      let resumeAttempts = 0;

      const fakeAgyAcpClient = {
        label: "fake-agy-worker",
        isAvailable: () => true,
        isConnected: () => true,
        getCachedModels: () => [],
        connect: async () => {},
        stop: () => {},
        onSessionUpdate: (cb: (u: AgyAcpSessionUpdate) => void) => {
          updateListeners.add(cb);
          return () => updateListeners.delete(cb);
        },
        onDisconnect: () => () => {},
        createSession: async () => ({
          sessionId: "acp-follow-1",
          availableModels: [],
          currentModelId: "gemini-4-neon-high",
          currentThoughtLevel: null,
        }),
        resumeSession: async (opts: { sessionId: string }) => {
          resumeAttempts += 1;
          if (resumeAttempts === 1) {
            throw new Error("AGY ACP RPC error (session/resume): read ECONNRESET");
          }
          return {
            sessionId: opts.sessionId,
            availableModels: [],
            currentModelId: "gemini-4-neon-high",
            currentThoughtLevel: null,
          };
        },
        setModel: async () => {},
        prompt: async (opts: { sessionId: string; text: string }) => {
          promptTexts.push(opts.text);
          for (const cb of updateListeners) {
            cb({
              sessionId: opts.sessionId,
              updateType: "agent_message_chunk",
              raw: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: `Handled: ${opts.text}` },
              },
            });
          }
          return { stopReason: "end_turn" };
        },
        cancelSession: () => {},
        closeSession: async () => {},
      } as unknown as AgyAcpClient;

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: createFakeCodexWorkerClient().client,
        agyWorkerClient: fakeAgyAcpClient,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 10,
          maxBackoffMs: 20,
          offlinePollIntervalMs: 10,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => true,
        },
      });
      setControllerProviders(ctrl, { agy: true, codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];
      (
        ctrl as unknown as {
          mcpServer: { getWorkerUrl: () => string; stop: () => Promise<void> };
        }
      ).mcpServer = {
        getWorkerUrl: () => "http://127.0.0.1:43211/worker-mcp",
        stop: async () => {},
      };

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      const startRes = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Follow-up preservation",
        prompt: "First job",
        provider: "agy",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
      await waitForCondition(
        () => ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.status === "needs_review",
      );

      // Send a follow-up whose first resumeSession fails with ECONNRESET BEFORE prompt() is called
      const sendRes = await ctrl.sendToTaskWorker(taskId, "Now fix parser ABC-123");
      expect(sendRes.ok).toBe(true);

      await waitForCondition(() => promptTexts.length === 2);
      expect(resumeAttempts).toBe(2);
      expect(promptTexts[0]).toBe("First job");
      expect(promptTexts[1]).toBe("Now fix parser ABC-123");

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("F-r1-05: never falls back to a fresh session on auth/quota errors or indeterminate startTurn RPC timeout", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);

      // Case A: Codex resumeThread returns 401 Unauthorized -> must NOT create a new thread
      const codexAuth = createFakeCodexWorkerClient();
      (codexAuth.client as unknown as { resumeThread: () => Promise<string> }).resumeThread =
        async () => {
          throw new Error("401 Unauthorized: invalid API key");
        };

      const ctrlAuth = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: codexAuth.client,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 10,
          maxBackoffMs: 20,
          offlinePollIntervalMs: 10,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => true,
        },
      });
      setControllerProviders(ctrlAuth, { codex: true });
      (ctrlAuth as unknown as { projects: Project[] }).projects = [env.project];
      const mcpAuth = (
        ctrlAuth as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrlAuth);

      const authStart = await mcpAuth("start_worker", {
        project_name: "demo-app",
        title: "Codex auth fail on resume",
        prompt: "Work A",
        provider: "codex",
      });
      const authTaskId = (JSON.parse(authStart.text) as { task: { id: string } }).task.id;
      const authTask = ctrlAuth.getSnapshot().tasks.find((t) => t.id === authTaskId)!;
      codexAuth.emitNotification({
        method: "turn/completed",
        params: {
          turn: { id: authTask.activeTurnId!, status: "failed", error: { message: "read ECONNRESET" } },
        },
        threadId: authTask.workerThreadId!,
        turnId: authTask.activeTurnId!,
        itemId: null,
      });
      await waitForCondition(
        () => ctrlAuth.getSnapshot().tasks.find((t) => t.id === authTaskId)?.status === "failed",
      );
      expect(codexAuth.calls.startThread).toHaveLength(1);
      expect(codexAuth.calls.startTurn).toHaveLength(1);
      await ctrlAuth.shutdown();

      // Case B: Codex startTurn throws "Codex RPC timeout: turn/start" -> must NOT start a fresh thread
      const codexTimeout = createFakeCodexWorkerClient();
      const origStartTurn = codexTimeout.client.startTurn.bind(codexTimeout.client);
      let startTurnCalls = 0;
      (codexTimeout.client as unknown as { startTurn: (opts: Record<string, unknown>) => Promise<string> }).startTurn =
        async (opts) => {
          startTurnCalls += 1;
          if (startTurnCalls === 2) {
            throw new Error("Codex RPC timeout: turn/start");
          }
          return origStartTurn(opts as Parameters<typeof origStartTurn>[0]);
        };

      const storeB = new StateStore(fs.mkdtempSync(path.join(os.tmpdir(), "conductor-f5b-")));
      try {
        const ctrlTimeout = new ConductorController({
          store: storeB,
          browser: createFakeBrowserManager(),
          onSnapshot: () => {},
          workerClient: codexTimeout.client,
          networkRecovery: {
            maxResumeAttempts: 3,
            baseBackoffMs: 10,
            maxBackoffMs: 20,
            offlinePollIntervalMs: 10,
            maxOfflineWaitMs: 5_000,
            probeConnectivity: async () => true,
          },
        });
        setControllerProviders(ctrlTimeout, { codex: true });
        (ctrlTimeout as unknown as { projects: Project[] }).projects = [env.project];
        const mcpTimeout = (
          ctrlTimeout as unknown as {
            handleMCPToolCall: (
              name: string,
              args: Record<string, unknown>,
            ) => Promise<{ text: string; isError?: boolean }>;
          }
        ).handleMCPToolCall.bind(ctrlTimeout);

        const tStart = await mcpTimeout("start_worker", {
          project_name: "demo-app",
          title: "Codex startTurn timeout",
          prompt: "Work B",
          provider: "codex",
        });
        const tTaskId = (JSON.parse(tStart.text) as { task: { id: string } }).task.id;
        const tTask = ctrlTimeout.getSnapshot().tasks.find((t) => t.id === tTaskId)!;
        codexTimeout.emitNotification({
          method: "turn/completed",
          params: {
            turn: { id: tTask.activeTurnId!, status: "failed", error: { message: "read ECONNRESET" } },
          },
          threadId: tTask.workerThreadId!,
          turnId: tTask.activeTurnId!,
          itemId: null,
        });
        await waitForCondition(
          () => ctrlTimeout.getSnapshot().tasks.find((t) => t.id === tTaskId)?.status === "failed",
        );
        expect(codexTimeout.calls.startThread).toHaveLength(1);
        expect(startTurnCalls).toBe(2);
        await ctrlTimeout.shutdown();
      } finally {
        fs.rmSync(storeB.baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      }

      // Case C: Claude session resume returns 429 rate_limit_error -> must NOT wipe sessionId or launch a 3rd fresh session
      const claudeSessionIds: Array<string | null | undefined> = [];
      const claudeCbs: CliTurnCallbacks[] = [];
      const storeC = new StateStore(fs.mkdtempSync(path.join(os.tmpdir(), "conductor-f5c-")));
      try {
        const ctrlClaude = new ConductorController({
          store: storeC,
          browser: createFakeBrowserManager(),
          onSnapshot: () => {},
          workerClient: createFakeCodexWorkerClient().client,
          cliWorkerRunner: {
            runClaudeTurn: (opts, cb): RunningCliTurn => {
              claudeSessionIds.push(opts.sessionId);
              claudeCbs.push(cb);
              if (claudeSessionIds.length === 1) {
                cb.onSessionId?.("my-session");
              }
              return { cancel: () => {} };
            },
          },
        });
        setControllerProviders(ctrlClaude, { claude: true, codex: true });
        (ctrlClaude as unknown as { projects: Project[] }).projects = [env.project];
        const mcpClaude = (
          ctrlClaude as unknown as {
            handleMCPToolCall: (
              name: string,
              args: Record<string, unknown>,
            ) => Promise<{ text: string; isError?: boolean }>;
          }
        ).handleMCPToolCall.bind(ctrlClaude);

        const cStart = await mcpClaude("start_worker", {
          project_name: "demo-app",
          title: "Claude 429 on resume",
          prompt: "Work C",
          provider: "claude",
        });
        const cTaskId = (JSON.parse(cStart.text) as { task: { id: string } }).task.id;
        claudeCbs[0]!.onComplete?.({ ok: true, finalText: "Step 1 done" });

        await ctrlClaude.sendToTaskWorker(cTaskId, "Step 2");
        claudeCbs[1]!.onComplete?.({
          ok: false,
          finalText: "",
          errorMessage: "429 rate_limit_error: too many requests",
        });

        expect(claudeSessionIds).toEqual([null, "my-session"]);
        const failedClaude = ctrlClaude.getSnapshot().tasks.find((t) => t.id === cTaskId)!;
        expect(failedClaude.status).toBe("failed");
        expect(failedClaude.workerThreadId).toBe("my-session");
        await ctrlClaude.shutdown();
      } finally {
        fs.rmSync(storeC.baseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      }
    } finally {
      env.cleanup();
    }
  });

  it("F-r2-01: ignores late turn/started and failed turn/completed from a stopped Codex recovery turn regardless of RPC/notification order", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      const fakeCodex = createFakeCodexWorkerClient();
      const origStartTurn = fakeCodex.client.startTurn.bind(fakeCodex.client);

      let resolveRecoveryStartTurn!: (turnId: string) => void;
      let recoveryStartTurnCalls = 0;

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: fakeCodex.client,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 10,
          maxBackoffMs: 20,
          offlinePollIntervalMs: 10,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => true,
        },
      });
      setControllerProviders(ctrl, { codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      // Order 1: startTurn resolves BEFORE late turn/started + failed turn/completed arrive
      const start1 = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Codex late notif after resolve",
        prompt: "Task 1",
        provider: "codex",
      });
      const taskId1 = (JSON.parse(start1.text) as { task: { id: string } }).task.id;
      const task1 = ctrl.getSnapshot().tasks.find((t) => t.id === taskId1)!;

      (fakeCodex.client as unknown as { startTurn: (opts: Record<string, unknown>) => Promise<string> }).startTurn =
        async (opts) => {
          if (opts.threadId === task1.workerThreadId) {
            fakeCodex.calls.startTurn.push(opts);
            recoveryStartTurnCalls += 1;
            return new Promise<string>((resolve) => {
              resolveRecoveryStartTurn = resolve;
            });
          }
          return origStartTurn(opts as Parameters<typeof origStartTurn>[0]);
        };

      fakeCodex.emitNotification({
        method: "turn/completed",
        params: {
          turn: { id: task1.activeTurnId!, status: "failed", error: { message: "read ECONNRESET" } },
        },
        threadId: task1.workerThreadId!,
        turnId: task1.activeTurnId!,
        itemId: null,
      });

      await waitForCondition(() => recoveryStartTurnCalls === 1);
      await ctrl.stopTaskWorker(taskId1);
      expect(ctrl.getSnapshot().tasks.find((t) => t.id === taskId1)?.status).toBe("needs_review");

      resolveRecoveryStartTurn("late-codex-turn-1");
      await waitForCondition(() =>
        fakeCodex.calls.interruptTurn.some((c) => c.turnId === "late-codex-turn-1"),
      );

      // Now deliver late turn/started + late failed turn/completed for the stopped turn
      fakeCodex.emitNotification({
        method: "turn/started",
        params: { turn: { id: "late-codex-turn-1" } },
        threadId: task1.workerThreadId!,
        turnId: "late-codex-turn-1",
        itemId: null,
      });
      fakeCodex.emitNotification({
        method: "turn/completed",
        params: {
          turn: { id: "late-codex-turn-1", status: "failed", error: { message: "read ECONNRESET" } },
        },
        threadId: task1.workerThreadId!,
        turnId: "late-codex-turn-1",
        itemId: null,
      });

      await new Promise((r) => setTimeout(r, 50));
      expect(ctrl.getSnapshot().tasks.find((t) => t.id === taskId1)?.status).toBe("needs_review");
      expect(recoveryStartTurnCalls).toBe(1);

      // Order 2: late turn/started arrives BEFORE startTurn resolves
      const start2 = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Codex late notif before resolve",
        prompt: "Task 2",
        provider: "codex",
      });
      const taskId2 = (JSON.parse(start2.text) as { task: { id: string } }).task.id;
      const task2 = ctrl.getSnapshot().tasks.find((t) => t.id === taskId2)!;

      let resolveRecoveryStartTurn2!: (turnId: string) => void;
      let recovery2Called = false;
      (fakeCodex.client as unknown as { startTurn: (opts: Record<string, unknown>) => Promise<string> }).startTurn =
        async (opts) => {
          if (opts.threadId === task2.workerThreadId) {
            fakeCodex.calls.startTurn.push(opts);
            recovery2Called = true;
            return new Promise<string>((resolve) => {
              resolveRecoveryStartTurn2 = resolve;
            });
          }
          return origStartTurn(opts as Parameters<typeof origStartTurn>[0]);
        };

      fakeCodex.emitNotification({
        method: "turn/completed",
        params: {
          turn: { id: task2.activeTurnId!, status: "failed", error: { message: "read ECONNRESET" } },
        },
        threadId: task2.workerThreadId!,
        turnId: task2.activeTurnId!,
        itemId: null,
      });

      await waitForCondition(() => recovery2Called);
      await ctrl.stopTaskWorker(taskId2);

      // Emit turn/started BEFORE startTurn promise resolves
      fakeCodex.emitNotification({
        method: "turn/started",
        params: { turn: { id: "late-codex-turn-2" } },
        threadId: task2.workerThreadId!,
        turnId: "late-codex-turn-2",
        itemId: null,
      });
      expect(ctrl.getSnapshot().tasks.find((t) => t.id === taskId2)?.status).toBe("needs_review");

      fakeCodex.emitNotification({
        method: "turn/completed",
        params: {
          turn: { id: "late-codex-turn-2", status: "failed", error: { message: "read ECONNRESET" } },
        },
        threadId: task2.workerThreadId!,
        turnId: "late-codex-turn-2",
        itemId: null,
      });
      resolveRecoveryStartTurn2("late-codex-turn-2");
      await new Promise((r) => setTimeout(r, 50));

      expect(ctrl.getSnapshot().tasks.find((t) => t.id === taskId2)?.status).toBe("needs_review");
      expect(fakeCodex.calls.interruptTurn.some((c) => c.turnId === "late-codex-turn-2")).toBe(true);

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("F-r2-02: stops cleanly without registering session or calling prompt when cancelled during AGY ACP setModel", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      const events: string[] = [];
      let resolveSetModel!: () => void;
      let setModelWaiting = false;
      let promptCount = 0;

      const fakeAgyAcpClient = {
        label: "fake-agy-worker",
        isAvailable: () => true,
        isConnected: () => true,
        getCachedModels: () => [],
        connect: async () => {},
        stop: () => {},
        onSessionUpdate: () => () => {},
        onDisconnect: () => () => {},
        createSession: async () => ({
          sessionId: "acp-setmodel-1",
          availableModels: [],
          currentModelId: "gemini-4-neon-high",
          currentThoughtLevel: null,
        }),
        resumeSession: async (opts: { sessionId: string }) => ({
          sessionId: opts.sessionId,
          availableModels: [],
          // Return a different currentModelId so launchAgyAcpParentWorker awaits setModel()
          currentModelId: "gemini-4-neon-low",
          currentThoughtLevel: null,
        }),
        setModel: async () => {
          events.push("setModel");
          setModelWaiting = true;
          await new Promise<void>((resolve) => {
            resolveSetModel = resolve;
          });
        },
        prompt: async (opts: { text: string }) => {
          promptCount += 1;
          events.push(`prompt:${opts.text.slice(0, 20)}`);
          if (promptCount === 1) {
            throw new Error("AGY ACP RPC error (session/prompt): read ECONNRESET");
          }
          return { stopReason: "end_turn" };
        },
        cancelSession: () => {
          events.push("cancelSession");
        },
        closeSession: async () => {
          events.push("closeSession");
        },
      } as unknown as AgyAcpClient;

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: createFakeCodexWorkerClient().client,
        agyWorkerClient: fakeAgyAcpClient,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 10,
          maxBackoffMs: 20,
          offlinePollIntervalMs: 10,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => true,
        },
      });
      setControllerProviders(ctrl, { agy: true, codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];
      (
        ctrl as unknown as {
          mcpServer: { getWorkerUrl: () => string; stop: () => Promise<void> };
        }
      ).mcpServer = {
        getWorkerUrl: () => "http://127.0.0.1:43212/worker-mcp",
        stop: async () => {},
      };

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      const startRes = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "AGY setModel stop test",
        prompt: "Do work",
        provider: "agy",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

      // First prompt fails with ECONNRESET -> recovery runs resumeSession -> blocks in setModel
      await waitForCondition(() => setModelWaiting);

      // Stop task while setModel is in-flight
      await ctrl.stopTaskWorker(taskId);
      expect(ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.status).toBe("needs_review");

      // Resolve setModel — MUST NOT register session in activeAgyWorkerSessions or call prompt()!
      resolveSetModel();
      await new Promise((r) => setTimeout(r, 40));

      expect(promptCount).toBe(1);
      expect(
        (ctrl as unknown as { activeAgyWorkerSessions: Map<string, unknown> })
          .activeAgyWorkerSessions.size,
      ).toBe(0);
      expect(ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.status).toBe("needs_review");

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("F-r2-03: ignores willRetry=true errors and interrupted old turns during manual Codex steer fallback", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      const fakeCodex = createFakeCodexWorkerClient();

      // Make steerTurn reject so sendToTaskWorker falls back to interruptTurn + startTurn
      (fakeCodex.client as unknown as { steerTurn: () => Promise<string> }).steerTurn = async () => {
        throw new Error("steer unsupported");
      };
      const origInterrupt = fakeCodex.client.interruptTurn.bind(fakeCodex.client);
      (fakeCodex.client as unknown as { interruptTurn: (tid: string, turnId: string) => Promise<void> }).interruptTurn =
        async (tid, turnId) => {
          await origInterrupt(tid, turnId);
          // Immediately emit interrupted turn/completed for the old turn while manual send is in-flight
          fakeCodex.emitNotification({
            method: "turn/completed",
            params: { turn: { id: turnId, status: "interrupted" } },
            threadId: tid,
            turnId,
            itemId: null,
          });
        };

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: fakeCodex.client,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 15,
          maxBackoffMs: 20,
          offlinePollIntervalMs: 10,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => true,
        },
      });
      setControllerProviders(ctrl, { codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      const startRes = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Codex steer + willRetry",
        prompt: "Original prompt",
        provider: "codex",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
      const task = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;

      // Codex emits a transient internal retry notice (willRetry: true)
      fakeCodex.emitNotification({
        method: "error",
        params: { willRetry: true, error: { message: "read ECONNRESET" } },
        threadId: task.workerThreadId!,
        turnId: task.activeTurnId!,
        itemId: null,
      });

      // User manually sends follow-up (steer fails -> interrupts old turn -> starts new manual turn)
      const sendRes = await ctrl.sendToTaskWorker(taskId, "Manual follow-up instruction");
      expect(sendRes.ok).toBe(true);

      // Wait longer than recovery backoff — no bogus auto-resume turn should EVER fire!
      await new Promise((r) => setTimeout(r, 60));

      expect(fakeCodex.calls.startTurn).toHaveLength(2);
      expect(String(fakeCodex.calls.startTurn[1]!.text)).toContain("Manual follow-up instruction");
      expect(
        (ctrl as unknown as { pendingNetworkRecoveryTasks: Map<string, unknown> })
          .pendingNetworkRecoveryTasks.size,
      ).toBe(0);

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("F-r2-04: transitions stranded Codex task out of running/waiting to failed when manual sendToTaskWorker fails during network recovery wait", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      const fakeCodex = createFakeCodexWorkerClient();
      let isOnline = false;

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: fakeCodex.client,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 25,
          maxBackoffMs: 30,
          offlinePollIntervalMs: 15,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => isOnline,
        },
      });
      setControllerProviders(ctrl, { codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      const startRes = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Manual send fail while waiting",
        prompt: "Initial work",
        provider: "codex",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
      const initial = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;

      // Enter network recovery wait
      fakeCodex.emitNotification({
        method: "turn/completed",
        params: {
          turn: { id: initial.activeTurnId!, status: "failed", error: { message: "read ECONNRESET" } },
        },
        threadId: initial.workerThreadId!,
        turnId: initial.activeTurnId!,
        itemId: null,
      });
      expect(ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.currentStep).toContain(
        "ネットワーク復旧待ち",
      );

      // Network is still down when user manually calls sendToTaskWorker -> startTurn & resumeThread fail
      (fakeCodex.client as unknown as { startTurn: () => Promise<string> }).startTurn = async () => {
        throw new Error("read ECONNRESET");
      };
      (fakeCodex.client as unknown as { resumeThread: () => Promise<string> }).resumeThread =
        async () => {
          throw new Error("read ECONNRESET");
        };

      const sendRes = await ctrl.sendToTaskWorker(taskId, "Manual override while offline");
      expect(sendRes.ok).toBe(false);
      expect(sendRes.error).toContain("ECONNRESET");

      // Task MUST NOT remain stranded in running + "ネットワーク復旧待ち"
      const afterFail = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(afterFail.status).toBe("failed");
      expect(afterFail.activeTurnId).toBeNull();
      expect(afterFail.currentStep).not.toContain("ネットワーク復旧待ち");
      expect(
        (ctrl as unknown as { pendingNetworkRecoveryTasks: Map<string, unknown> })
          .pendingNetworkRecoveryTasks.size,
      ).toBe(0);

      // Even if network comes back later, cancelled recovery never revives
      isOnline = true;
      await new Promise((r) => setTimeout(r, 50));
      expect(ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.status).toBe("failed");

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("F-r2-05: persists unsent AGY follow-up prompt across app restart during network recovery wait and dispatches it once on startup resume", async () => {
    const env = setupTempDirs();
    try {
      const store1 = new StateStore(env.tmpDir);
      const updateListeners1 = new Set<(u: AgyAcpSessionUpdate) => void>();
      const promptsRun1: string[] = [];

      const fakeAgy1 = {
        label: "fake-agy-worker-1",
        isAvailable: () => true,
        isConnected: () => true,
        getCachedModels: () => [],
        connect: async () => {},
        stop: () => {},
        onSessionUpdate: (cb: (u: AgyAcpSessionUpdate) => void) => {
          updateListeners1.add(cb);
          return () => updateListeners1.delete(cb);
        },
        onDisconnect: () => () => {},
        createSession: async () => ({
          sessionId: "acp-restart-sess-1",
          availableModels: [],
          currentModelId: "gemini-4-neon-high",
          currentThoughtLevel: null,
        }),
        resumeSession: async () => {
          // Fails BEFORE prompt() is dispatched
          throw new Error("AGY ACP RPC error (session/resume): read ECONNRESET");
        },
        setModel: async () => {},
        prompt: async (opts: { sessionId: string; text: string }) => {
          promptsRun1.push(opts.text);
          for (const cb of updateListeners1) {
            cb({
              sessionId: opts.sessionId,
              updateType: "agent_message_chunk",
              raw: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "First done" },
              },
            });
          }
          return { stopReason: "end_turn" };
        },
        cancelSession: () => {},
        closeSession: async () => {},
      } as unknown as AgyAcpClient;

      const ctrl1 = new ConductorController({
        store: store1,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: createFakeCodexWorkerClient().client,
        agyWorkerClient: fakeAgy1,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 5_000, // stay in waiting state until shutdown
          maxBackoffMs: 10_000,
          offlinePollIntervalMs: 5_000,
          maxOfflineWaitMs: 60_000,
          probeConnectivity: async () => false,
        },
      });
      setControllerProviders(ctrl1, { agy: true, codex: true });
      (ctrl1 as unknown as { projects: Project[] }).projects = [env.project];
      (
        ctrl1 as unknown as {
          mcpServer: { getWorkerUrl: () => string; stop: () => Promise<void> };
        }
      ).mcpServer = {
        getWorkerUrl: () => "http://127.0.0.1:43213/worker-mcp",
        stop: async () => {},
      };

      const mcp1 = (
        ctrl1 as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl1);

      const startRes = await mcp1("start_worker", {
        project_name: "demo-app",
        title: "AGY restart unsent follow-up",
        prompt: "Do work",
        provider: "agy",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
      await waitForCondition(
        () => ctrl1.getSnapshot().tasks.find((t) => t.id === taskId)?.status === "needs_review",
      );

      // Follow-up fails in resumeSession BEFORE prompt() -> enters recovery wait with persisted pendingUnsentPrompt
      await ctrl1.sendToTaskWorker(taskId, "fix parser ABC-123");
      await waitForCondition(() =>
        Boolean(ctrl1.getSnapshot().tasks.find((t) => t.id === taskId)?.currentStep?.includes("ネットワーク復旧待ち")),
      );
      expect(promptsRun1).toEqual(["Do work"]);

      // App shuts down while waiting for network recovery
      await ctrl1.shutdown();

      const persisted = new StateStore(env.tmpDir).load();
      const savedTask = persisted.tasks.find((t) => t.id === taskId)!;
      expect(savedTask.autoResumeOnStartup).toBe(true);
      expect(savedTask.pendingUnsentPrompt).toBe("fix parser ABC-123");

      // Restart Conductor -> startup auto-resume MUST send "fix parser ABC-123" and clear pendingUnsentPrompt
      const updateListeners2 = new Set<(u: AgyAcpSessionUpdate) => void>();
      const promptsRun2: string[] = [];
      const fakeAgy2 = {
        label: "fake-agy-worker-2",
        isAvailable: () => true,
        isConnected: () => true,
        getCachedModels: () => [],
        connect: async () => {},
        stop: () => {},
        onSessionUpdate: (cb: (u: AgyAcpSessionUpdate) => void) => {
          updateListeners2.add(cb);
          return () => updateListeners2.delete(cb);
        },
        onDisconnect: () => () => {},
        createSession: async () => ({
          sessionId: "acp-restart-fresh",
          availableModels: [],
          currentModelId: "gemini-4-neon-high",
          currentThoughtLevel: null,
        }),
        resumeSession: async (opts: { sessionId: string }) => ({
          sessionId: opts.sessionId,
          availableModels: [],
          currentModelId: "gemini-4-neon-high",
          currentThoughtLevel: null,
        }),
        setModel: async () => {},
        prompt: async (opts: { sessionId: string; text: string }) => {
          promptsRun2.push(opts.text);
          for (const cb of updateListeners2) {
            cb({
              sessionId: opts.sessionId,
              updateType: "agent_message_chunk",
              raw: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "Parser ABC-123 fixed." },
              },
            });
          }
          return { stopReason: "end_turn" };
        },
        cancelSession: () => {},
        closeSession: async () => {},
      } as unknown as AgyAcpClient;

      const ctrl2 = new ConductorController({
        store: new StateStore(env.tmpDir),
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: createFakeCodexWorkerClient().client,
        agyWorkerClient: fakeAgy2,
      });
      setControllerProviders(ctrl2, { agy: true, codex: true });
      (
        ctrl2 as unknown as {
          mcpServer: { getWorkerUrl: () => string; stop: () => Promise<void> };
        }
      ).mcpServer = {
        getWorkerUrl: () => "http://127.0.0.1:43214/worker-mcp",
        stop: async () => {},
      };

      await ctrl2.resumePendingInterruptedTasks();
      await waitForCondition(
        () => ctrl2.getSnapshot().tasks.find((t) => t.id === taskId)?.status === "needs_review",
      );

      expect(promptsRun2).toEqual(["fix parser ABC-123"]);
      const afterRestart = ctrl2.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(afterRestart.pendingUnsentPrompt).toBeNull();
      expect(afterRestart.finalReport).toBe("Parser ABC-123 fixed.");

      await ctrl2.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("F-r3-01: does not interrupt or wipe output when Codex turn/started arrives before startTurn await continuation resolves", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      const fakeCodex = createFakeCodexWorkerClient();
      const origStartTurn = fakeCodex.client.startTurn.bind(fakeCodex.client);

      let recoveryTurnFired = false;
      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: fakeCodex.client,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 10,
          maxBackoffMs: 20,
          offlinePollIntervalMs: 10,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => true,
        },
      });
      setControllerProviders(ctrl, { codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      const startRes = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Codex early turn/started recovery",
        prompt: "Do work",
        provider: "codex",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
      const initial = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;

      // Simulate same-chunk stdout handling: turn/started and initial delta arrive synchronously
      // right as startTurn resolves, BEFORE the caller's `await startTurn(...)` continuation executes.
      (fakeCodex.client as unknown as { startTurn: (opts: Record<string, unknown>) => Promise<string> }).startTurn =
        (opts) => {
          if (opts.threadId === initial.workerThreadId) {
            fakeCodex.calls.startTurn.push(opts);
            recoveryTurnFired = true;
            const turnId = "early-started-turn";
            const promise = Promise.resolve(turnId);
            fakeCodex.emitNotification({
              method: "turn/started",
              params: { turn: { id: turnId } },
              threadId: initial.workerThreadId!,
              turnId,
              itemId: null,
            });
            fakeCodex.emitNotification({
              method: "item/agentMessage/delta",
              params: { delta: "Recovered output chunk." },
              threadId: initial.workerThreadId!,
              turnId,
              itemId: "msg-early",
            });
            return promise;
          }
          return origStartTurn(opts as Parameters<typeof origStartTurn>[0]);
        };

      fakeCodex.emitNotification({
        method: "turn/completed",
        params: {
          turn: { id: initial.activeTurnId!, status: "failed", error: { message: "read ECONNRESET" } },
        },
        threadId: initial.workerThreadId!,
        turnId: initial.activeTurnId!,
        itemId: null,
      });

      await waitForCondition(() => recoveryTurnFired);
      await new Promise((r) => setTimeout(r, 30));

      // Must NOT interrupt the valid recovery turn, and must preserve streamed output
      expect(fakeCodex.calls.interruptTurn).toHaveLength(0);
      const runningAfterResume = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(runningAfterResume.status).toBe("running");
      expect(runningAfterResume.activeTurnId).toBe("early-started-turn");
      expect(runningAfterResume.latestOutput).toContain("Recovered output chunk.");

      // Turn completes cleanly with preserved output
      fakeCodex.emitNotification({
        method: "turn/completed",
        params: { turn: { id: "early-started-turn", status: "completed" } },
        threadId: initial.workerThreadId!,
        turnId: "early-started-turn",
        itemId: null,
      });

      const finished = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(finished.status).toBe("needs_review");
      expect(finished.finalReport).toBe("Recovered output chunk.");

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("F-r3-02: does not interrupt startup-resumed Codex turn when turn/started arrives while task is still queued", async () => {
    const env = setupTempDirs();
    try {
      const store1 = new StateStore(env.tmpDir);
      const fakeCodex1 = createFakeCodexWorkerClient();

      const ctrl1 = new ConductorController({
        store: store1,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: fakeCodex1.client,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 5_000,
          maxBackoffMs: 10_000,
          offlinePollIntervalMs: 5_000,
          maxOfflineWaitMs: 60_000,
          probeConnectivity: async () => false,
        },
      });
      setControllerProviders(ctrl1, { codex: true });
      (ctrl1 as unknown as { projects: Project[] }).projects = [env.project];
      const mcp1 = (
        ctrl1 as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl1);

      const startRes = await mcp1("start_worker", {
        project_name: "demo-app",
        title: "Codex restart early turn/started",
        prompt: "Do work",
        provider: "codex",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
      const initial = ctrl1.getSnapshot().tasks.find((t) => t.id === taskId)!;

      // Enter network recovery wait and shut down
      fakeCodex1.emitNotification({
        method: "turn/completed",
        params: {
          turn: { id: initial.activeTurnId!, status: "failed", error: { message: "read ECONNRESET" } },
        },
        threadId: initial.workerThreadId!,
        turnId: initial.activeTurnId!,
        itemId: null,
      });
      await ctrl1.shutdown();

      // Restart into ctrl2 where startTurn emits turn/started BEFORE promise continuation runs
      const fakeCodex2 = createFakeCodexWorkerClient();
      (fakeCodex2.client as unknown as { startTurn: (opts: Record<string, unknown>) => Promise<string> }).startTurn =
        (opts) => {
          fakeCodex2.calls.startTurn.push(opts);
          const turnId = "startup-early-turn";
          const promise = Promise.resolve(turnId);
          fakeCodex2.emitNotification({
            method: "turn/started",
            params: { turn: { id: turnId } },
            threadId: String(opts.threadId),
            turnId,
            itemId: null,
          });
          return promise;
        };

      const ctrl2 = new ConductorController({
        store: new StateStore(env.tmpDir),
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: fakeCodex2.client,
      });
      setControllerProviders(ctrl2, { codex: true });
      expect(ctrl2.getSnapshot().tasks.find((t) => t.id === taskId)?.status).toBe("queued");

      await ctrl2.resumePendingInterruptedTasks();

      expect(fakeCodex2.calls.interruptTurn).toHaveLength(0);
      const resumed = ctrl2.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(resumed.status).toBe("running");
      expect(resumed.activeTurnId).toBe("startup-early-turn");

      fakeCodex2.emitNotification({
        method: "item/agentMessage/delta",
        params: { delta: "Startup resume succeeded." },
        threadId: initial.workerThreadId!,
        turnId: "startup-early-turn",
        itemId: "msg-startup",
      });
      fakeCodex2.emitNotification({
        method: "turn/completed",
        params: { turn: { id: "startup-early-turn", status: "completed" } },
        threadId: initial.workerThreadId!,
        turnId: "startup-early-turn",
        itemId: null,
      });

      const done = ctrl2.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(done.status).toBe("needs_review");
      expect(done.finalReport).toBe("Startup resume succeeded.");

      await ctrl2.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("F-r3-03: stopped AGY worker resolving late setModel never deletes a newer manual worker's session registration", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      const updateListeners = new Set<(u: AgyAcpSessionUpdate) => void>();
      let resolveOldSetModel!: () => void;
      let setModelCallCount = 0;
      let promptCalls = 0;
      let resolveManualPrompt!: () => void;
      let manualPromptInFlight = false;

      const fakeAgyAcpClient = {
        label: "fake-agy-worker",
        isAvailable: () => true,
        isConnected: () => true,
        getCachedModels: () => [],
        connect: async () => {},
        stop: () => {},
        onSessionUpdate: (cb: (u: AgyAcpSessionUpdate) => void) => {
          updateListeners.add(cb);
          return () => updateListeners.delete(cb);
        },
        onDisconnect: () => () => {},
        createSession: async () => ({
          sessionId: "acp-shared-sess",
          availableModels: [],
          currentModelId: "gemini-4-neon-high",
          currentThoughtLevel: null,
        }),
        resumeSession: async (opts: { sessionId: string }) => ({
          sessionId: opts.sessionId,
          availableModels: [],
          // 1st resume (recovery) triggers slow setModel; 2nd resume (manual follow-up) skips setModel
          currentModelId: setModelCallCount === 0 ? "gemini-4-neon-low" : "gemini-4-neon-high",
          currentThoughtLevel: null,
        }),
        setModel: async () => {
          setModelCallCount += 1;
          await new Promise<void>((resolve) => {
            resolveOldSetModel = resolve;
          });
        },
        prompt: async (opts: { sessionId: string; text: string }) => {
          promptCalls += 1;
          if (promptCalls === 1) {
            throw new Error("AGY ACP RPC error (session/prompt): read ECONNRESET");
          }
          manualPromptInFlight = true;
          await new Promise<void>((resolve) => {
            resolveManualPrompt = resolve;
          });
          for (const cb of updateListeners) {
            cb({
              sessionId: opts.sessionId,
              updateType: "agent_message_chunk",
              raw: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "Manual report" },
              },
            });
          }
          return { stopReason: "end_turn" };
        },
        cancelSession: () => {},
        closeSession: async () => {},
      } as unknown as AgyAcpClient;

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: createFakeCodexWorkerClient().client,
        agyWorkerClient: fakeAgyAcpClient,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 10,
          maxBackoffMs: 20,
          offlinePollIntervalMs: 10,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => true,
        },
      });
      setControllerProviders(ctrl, { agy: true, codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];
      (
        ctrl as unknown as {
          mcpServer: { getWorkerUrl: () => string; stop: () => Promise<void> };
        }
      ).mcpServer = {
        getWorkerUrl: () => "http://127.0.0.1:43215/worker-mcp",
        stop: async () => {},
      };

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      const startRes = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "AGY shared session stop+manual",
        prompt: "Initial work",
        provider: "agy",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

      // Wait until recovery attempt blocks inside setModel
      await waitForCondition(() => setModelCallCount === 1);

      // Stop task and immediately send a manual follow-up on the SAME sessionId
      await ctrl.stopTaskWorker(taskId);
      const sendRes = await ctrl.sendToTaskWorker(taskId, "Manual follow-up");
      expect(sendRes.ok).toBe(true);
      await waitForCondition(() => manualPromptInFlight);

      // Resolve the OLD stopped worker's setModel — MUST NOT delete the new worker's session entry!
      resolveOldSetModel();
      await new Promise((r) => setTimeout(r, 30));

      expect(
        (ctrl as unknown as { activeAgyWorkerSessions: Map<string, unknown> })
          .activeAgyWorkerSessions.size,
      ).toBe(1);

      // Now finish the manual prompt and verify its output is received intact
      resolveManualPrompt();
      await waitForCondition(
        () => ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.status === "needs_review",
      );

      const finalTask = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(finalTask.finalReport).toBe("Manual report");
      expect(finalTask.latestOutput).toBe("Manual report");

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("F-r3-04: clears interrupted activeTurnId and transitions to failed when Codex steer fallback and replacement startTurn both fail", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      const fakeCodex = createFakeCodexWorkerClient();

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: fakeCodex.client,
      });
      setControllerProviders(ctrl, { codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      const startRes = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Codex steer + replacement fail",
        prompt: "Initial work",
        provider: "codex",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
      const initial = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;

      // Steer fails -> interrupts original turn (which emits interrupted notification) -> replacement startTurn & resumeThread fail
      (fakeCodex.client as unknown as { steerTurn: () => Promise<string> }).steerTurn = async () => {
        throw new Error("steer failed");
      };
      const origInterrupt = fakeCodex.client.interruptTurn.bind(fakeCodex.client);
      (fakeCodex.client as unknown as { interruptTurn: (tid: string, turnId: string) => Promise<void> }).interruptTurn =
        async (tid, turnId) => {
          await origInterrupt(tid, turnId);
          fakeCodex.emitNotification({
            method: "turn/completed",
            params: { turn: { id: turnId, status: "interrupted" } },
            threadId: tid,
            turnId,
            itemId: null,
          });
        };
      (fakeCodex.client as unknown as { startTurn: () => Promise<string> }).startTurn = async () => {
        throw new Error("read ECONNRESET");
      };
      (fakeCodex.client as unknown as { resumeThread: () => Promise<string> }).resumeThread =
        async () => {
          throw new Error("read ECONNRESET");
        };

      const sendRes = await ctrl.sendToTaskWorker(taskId, "Replacement prompt");
      expect(sendRes.ok).toBe(false);
      expect(sendRes.error).toContain("ECONNRESET");

      const after = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(after.status).toBe("failed");
      expect(after.activeTurnId).toBeNull();
      expect(fakeCodex.calls.interruptTurn.some((c) => c.turnId === initial.activeTurnId)).toBe(
        true,
      );

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("F-r3-05: cancels active subagents and revokes worker token on Codex disconnect before recovery resume or failure", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      const fakeCodex = createFakeCodexWorkerClient();
      let subagentStarted = false;
      let subagentCancellations = 0;

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: fakeCodex.client,
        subagentExecutor: (_req, cb) => {
          subagentStarted = true;
          return {
            cancel: () => {
              subagentCancellations += 1;
              cb.onComplete({
                ok: false,
                finalText: "",
                interrupted: true,
                errorMessage: "Cancelled by parent disconnect",
              });
            },
          };
        },
        networkRecovery: {
          maxResumeAttempts: 2,
          baseBackoffMs: 5,
          maxBackoffMs: 10,
          offlinePollIntervalMs: 10,
          maxOfflineWaitMs: 35,
          probeConnectivity: async () => false,
        },
      });
      setControllerProviders(ctrl, { codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];
      (
        ctrl as unknown as {
          mcpServer: { getWorkerUrl: () => string; stop: () => Promise<void> };
        }
      ).mcpServer = {
        getWorkerUrl: () => "http://127.0.0.1:43216/worker-mcp",
        stop: async () => {},
      };

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      const startRes = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Codex disconnect subagent cleanup",
        prompt: "Coordinate subagents",
        provider: "codex",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

      // Issue a real worker token and spawn a writable subagent on this parent task
      const subagentMgr = (
        ctrl as unknown as {
          subagentManager: {
            issueWorkerToken: (input: Record<string, unknown>) => {
              token: string;
              taskId: string;
              depth: number;
            };
            validateWorkerToken: (token: string) => unknown;
            spawnSubagents: (
              auth: { token: string; taskId: string; depth: number },
              specs: Array<Record<string, unknown>>,
            ) => { ok: boolean; subagents?: Array<{ id: string }> };
          };
        }
      ).subagentManager;

      const issued = subagentMgr.issueWorkerToken({
        taskId,
        generation: 99,
        cwd: env.projectDir,
        projectName: "demo-app",
        provider: "codex",
        model: "gpt-5.4",
        effort: "medium",
      });
      expect(subagentMgr.validateWorkerToken(issued.token)).not.toBeNull();

      const spawnRes = subagentMgr.spawnSubagents(issued, [
        {
          role: "Writer",
          title: "Edit files",
          prompt: "Modify src/a.ts",
          workspace_mode: "shared",
          read_only: false,
          owned_paths: ["src/a.ts"],
        },
      ]);
      expect(spawnRes.ok).toBe(true);
      await waitForCondition(() => subagentStarted);
      expect(
        ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.subagents?.[0]?.status,
      ).toBe("running");

      // Emit transient Codex disconnect while subagent is running
      fakeCodex.emitDisconnect("Codex app-server (worker) exited: read ECONNRESET");

      // Worker token MUST be immediately revoked and subagent MUST be cancelled
      expect(subagentMgr.validateWorkerToken(issued.token)).toBeNull();
      await waitForCondition(() => subagentCancellations >= 1);

      // Wait for offline timeout -> parent fails cleanly and child is NOT running
      await waitForCondition(
        () => ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.status === "failed",
      );

      expect(subagentCancellations).toBeGreaterThanOrEqual(1);
      expect(
        ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.subagents?.[0]?.status,
      ).not.toBe("running");
      expect(subagentMgr.validateWorkerToken(issued.token)).toBeNull();

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("F-r5-01: preserves manual needs_input set via update_task even when late turn/started and interrupted arrive from in-flight Codex recovery startTurn", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      const fakeCodex = createFakeCodexWorkerClient();
      const origStartTurn = fakeCodex.client.startTurn.bind(fakeCodex.client);

      let resolveRecoveryStartTurn!: (turnId: string) => void;
      let recoveryStartTurnPending = false;

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: fakeCodex.client,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 10,
          maxBackoffMs: 20,
          offlinePollIntervalMs: 10,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => true,
        },
      });
      setControllerProviders(ctrl, { codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      const startRes = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Codex manual needs_input during recovery startTurn",
        prompt: "Initial work",
        provider: "codex",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
      const initial = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;

      (fakeCodex.client as unknown as { startTurn: (opts: Record<string, unknown>) => Promise<string> }).startTurn =
        async (opts) => {
          if (opts.threadId === initial.workerThreadId) {
            fakeCodex.calls.startTurn.push(opts);
            recoveryStartTurnPending = true;
            return new Promise<string>((resolve) => {
              resolveRecoveryStartTurn = resolve;
            });
          }
          return origStartTurn(opts as Parameters<typeof origStartTurn>[0]);
        };

      fakeCodex.emitNotification({
        method: "turn/completed",
        params: {
          turn: { id: initial.activeTurnId!, status: "failed", error: { message: "read ECONNRESET" } },
        },
        threadId: initial.workerThreadId!,
        turnId: initial.activeTurnId!,
        itemId: null,
      });

      await waitForCondition(() => recoveryStartTurnPending);

      // User manually sets status to needs_input via MCP update_task while recovery startTurn is pending
      const updRes = await handleMCP("update_task", {
        task_id: taskId,
        status: "needs_input",
      });
      expect(updRes.isError).toBeFalsy();
      expect(ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.status).toBe("needs_input");

      // Late turn/started arrives BEFORE startTurn resolves -> MUST be rejected & interrupted, keeping needs_input!
      fakeCodex.emitNotification({
        method: "turn/started",
        params: { turn: { id: "late-turn-after-needs-input" } },
        threadId: initial.workerThreadId!,
        turnId: "late-turn-after-needs-input",
        itemId: null,
      });
      expect(ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.status).toBe("needs_input");
      expect(
        fakeCodex.calls.interruptTurn.some((c) => c.turnId === "late-turn-after-needs-input"),
      ).toBe(true);

      // Now resolve startTurn and emit interrupted completion
      resolveRecoveryStartTurn("late-turn-after-needs-input");
      fakeCodex.emitNotification({
        method: "turn/completed",
        params: { turn: { id: "late-turn-after-needs-input", status: "interrupted" } },
        threadId: initial.workerThreadId!,
        turnId: "late-turn-after-needs-input",
        itemId: null,
      });
      await new Promise((r) => setTimeout(r, 40));

      const finalTask = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(finalTask.status).toBe("needs_input");
      expect(finalTask.activeTurnId).toBeNull();

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("F-r5-02: stopped AGY recovery resolving late resumeSession never closes a newer manual worker's shared session", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      const updateListeners = new Set<(u: AgyAcpSessionUpdate) => void>();
      let resolveOldResume!: (session: Record<string, unknown>) => void;
      let resumeCallCount = 0;
      let promptCallCount = 0;
      let manualPromptInFlight = false;
      let resolveManualPrompt!: () => void;
      const closeSessionCalls: string[] = [];

      const fakeAgyAcpClient = {
        label: "fake-agy-worker",
        isAvailable: () => true,
        isConnected: () => true,
        getCachedModels: () => [],
        connect: async () => {},
        stop: () => {},
        onSessionUpdate: (cb: (u: AgyAcpSessionUpdate) => void) => {
          updateListeners.add(cb);
          return () => updateListeners.delete(cb);
        },
        onDisconnect: () => () => {},
        createSession: async () => ({
          sessionId: "shared-acp-sess",
          availableModels: [],
          currentModelId: "gemini-4-neon-high",
          currentThoughtLevel: null,
        }),
        resumeSession: async (opts: { sessionId: string }) => {
          resumeCallCount += 1;
          if (resumeCallCount === 1) {
            // Hold the recovery resumeSession response until after stop + manual restart
            return new Promise((resolve) => {
              resolveOldResume = resolve;
            });
          }
          return {
            sessionId: opts.sessionId,
            availableModels: [],
            currentModelId: "gemini-4-neon-high",
            currentThoughtLevel: null,
          };
        },
        setModel: async () => {},
        prompt: async (opts: { sessionId: string; text: string }) => {
          promptCallCount += 1;
          if (promptCallCount === 1) {
            throw new Error("AGY ACP RPC error (session/prompt): read ECONNRESET");
          }
          manualPromptInFlight = true;
          await new Promise<void>((resolve) => {
            resolveManualPrompt = resolve;
          });
          for (const cb of updateListeners) {
            cb({
              sessionId: opts.sessionId,
              updateType: "agent_message_chunk",
              raw: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: "Manual follow-up succeeded" },
              },
            });
          }
          return { stopReason: "end_turn" };
        },
        cancelSession: () => {},
        closeSession: async (sid: string) => {
          closeSessionCalls.push(sid);
        },
      } as unknown as AgyAcpClient;

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: createFakeCodexWorkerClient().client,
        agyWorkerClient: fakeAgyAcpClient,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 10,
          maxBackoffMs: 20,
          offlinePollIntervalMs: 10,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => true,
        },
      });
      setControllerProviders(ctrl, { agy: true, codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];
      (
        ctrl as unknown as {
          mcpServer: { getWorkerUrl: () => string; stop: () => Promise<void> };
        }
      ).mcpServer = {
        getWorkerUrl: () => "http://127.0.0.1:43217/worker-mcp",
        stop: async () => {},
      };

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      const startRes = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "AGY late resumeSession close guard",
        prompt: "Initial work",
        provider: "agy",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

      // Wait until recovery's resumeSession is pending
      await waitForCondition(() => resumeCallCount === 1);
      const closesBeforeStop = closeSessionCalls.length;

      // Stop task while resumeSession is pending, then start manual follow-up on the SAME sessionId
      await ctrl.stopTaskWorker(taskId);
      const sendRes = await ctrl.sendToTaskWorker(taskId, "Manual follow-up");
      expect(sendRes.ok).toBe(true);
      await waitForCondition(() => manualPromptInFlight);

      // Now resolve the OLD cancelled recovery's resumeSession -> MUST NOT call closeSession on the active manual session!
      resolveOldResume({
        sessionId: "shared-acp-sess",
        availableModels: [],
        currentModelId: "gemini-4-neon-high",
        currentThoughtLevel: null,
      });
      await new Promise((r) => setTimeout(r, 40));

      expect(closeSessionCalls.length).toBe(closesBeforeStop);
      expect(
        (ctrl as unknown as { activeAgyWorkerSessions: Map<string, unknown> })
          .activeAgyWorkerSessions.size,
      ).toBe(1);

      // Finish manual prompt cleanly
      resolveManualPrompt();
      await waitForCondition(
        () => ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.status === "needs_review",
      );
      expect(ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.finalReport).toBe(
        "Manual follow-up succeeded",
      );

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("F-r5-03: preserves new network recovery scheduled by an early-failing Codex manual follow-up turn", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      const fakeCodex = createFakeCodexWorkerClient();
      const origStartTurn = fakeCodex.client.startTurn.bind(fakeCodex.client);

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: fakeCodex.client,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 15,
          maxBackoffMs: 25,
          offlinePollIntervalMs: 10,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => true,
        },
      });
      setControllerProviders(ctrl, { codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      const startRes = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Manual follow-up early ECONNRESET",
        prompt: "Initial work",
        provider: "codex",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
      const initial = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;

      // Put task into recovery wait first
      fakeCodex.emitNotification({
        method: "turn/completed",
        params: {
          turn: { id: initial.activeTurnId!, status: "failed", error: { message: "read ECONNRESET" } },
        },
        threadId: initial.workerThreadId!,
        turnId: initial.activeTurnId!,
        itemId: null,
      });

      // Next startTurn (manual send) delivers turn/started + failed turn/completed (ECONNRESET) BEFORE await continuation runs
      let manualTurnSent = false;
      (fakeCodex.client as unknown as { startTurn: (opts: Record<string, unknown>) => Promise<string> }).startTurn =
        (opts) => {
          if (!manualTurnSent) {
            manualTurnSent = true;
            fakeCodex.calls.startTurn.push(opts);
            const turnId = "manual-early-fail-turn";
            const promise = Promise.resolve(turnId);
            fakeCodex.emitNotification({
              method: "turn/started",
              params: { turn: { id: turnId } },
              threadId: String(opts.threadId),
              turnId,
              itemId: null,
            });
            fakeCodex.emitNotification({
              method: "turn/completed",
              params: { turn: { id: turnId, status: "failed", error: { message: "read ECONNRESET" } } },
              threadId: String(opts.threadId),
              turnId,
              itemId: null,
            });
            return promise;
          }
          return origStartTurn(opts as Parameters<typeof origStartTurn>[0]);
        };

      const sendRes = await ctrl.sendToTaskWorker(taskId, "Manual follow-up");
      expect(sendRes.ok).toBe(true);

      // sendToTaskWorker MUST NOT have cancelled the brand-new recovery wait or resurrected activeTurnId!
      const immediatelyAfter = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(immediatelyAfter.activeTurnId).toBeNull();
      expect(immediatelyAfter.currentStep).toContain("ネットワーク復旧待ち");

      // And the recovery timer MUST actually fire and resume the session!
      await waitForCondition(() => fakeCodex.calls.resumeThread.length >= 1);
      expect(fakeCodex.calls.startTurn.length).toBeGreaterThanOrEqual(3);

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("F-r5-04: routes early turn/started and failed turn/completed on fresh fallback Codex thread so retry proceeds", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      const fakeCodex = createFakeCodexWorkerClient();
      const origStartTurn = fakeCodex.client.startTurn.bind(fakeCodex.client);

      let resumeCalls = 0;
      (fakeCodex.client as unknown as { resumeThread: (opts: Record<string, unknown>) => Promise<string> }).resumeThread =
        async (opts) => {
          fakeCodex.calls.resumeThread.push(opts);
          resumeCalls += 1;
          if (resumeCalls === 1) {
            // Force fresh fallback thread on 1st recovery
            throw new Error("thread not found");
          }
          return String(opts.threadId);
        };

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: fakeCodex.client,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 10,
          maxBackoffMs: 20,
          offlinePollIntervalMs: 10,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => true,
        },
      });
      setControllerProviders(ctrl, { codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      const startRes = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Codex fresh thread early fail",
        prompt: "Initial work",
        provider: "codex",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
      const initial = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;

      // On the fresh fallback thread's first startTurn, emit turn/started + failed ECONNRESET BEFORE await resolves
      let freshEarlyFailInjected = false;
      (fakeCodex.client as unknown as { startTurn: (opts: Record<string, unknown>) => Promise<string> }).startTurn =
        (opts) => {
          if (!freshEarlyFailInjected && String(opts.threadId) !== initial.workerThreadId) {
            freshEarlyFailInjected = true;
            fakeCodex.calls.startTurn.push(opts);
            const turnId = "fresh-early-failed-turn";
            const promise = Promise.resolve(turnId);
            fakeCodex.emitNotification({
              method: "turn/started",
              params: { turn: { id: turnId } },
              threadId: String(opts.threadId),
              turnId,
              itemId: null,
            });
            fakeCodex.emitNotification({
              method: "turn/completed",
              params: { turn: { id: turnId, status: "failed", error: { message: "read ECONNRESET" } } },
              threadId: String(opts.threadId),
              turnId,
              itemId: null,
            });
            return promise;
          }
          return origStartTurn(opts as Parameters<typeof origStartTurn>[0]);
        };

      // Trigger 1st failure on original thread
      fakeCodex.emitNotification({
        method: "turn/completed",
        params: {
          turn: { id: initial.activeTurnId!, status: "failed", error: { message: "read ECONNRESET" } },
        },
        threadId: initial.workerThreadId!,
        turnId: initial.activeTurnId!,
        itemId: null,
      });

      // Wait until retry 2 runs on the newly created fresh thread!
      await waitForCondition(() => resumeCalls >= 2 && fakeCodex.calls.startTurn.length >= 3);
      const taskOnRetry2 = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(taskOnRetry2.workerThreadId).not.toBe(initial.workerThreadId);
      expect(taskOnRetry2.activeTurnId).not.toBe("fresh-early-failed-turn");

      // Complete retry 2 cleanly
      fakeCodex.emitNotification({
        method: "item/agentMessage/delta",
        params: { delta: "Completed on retry 2" },
        threadId: taskOnRetry2.workerThreadId!,
        turnId: taskOnRetry2.activeTurnId,
        itemId: "msg-r2",
      });
      fakeCodex.emitNotification({
        method: "turn/completed",
        params: { turn: { id: taskOnRetry2.activeTurnId, status: "completed" } },
        threadId: taskOnRetry2.workerThreadId!,
        turnId: taskOnRetry2.activeTurnId,
        itemId: null,
      });

      const done = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(done.status).toBe("needs_review");
      expect(done.finalReport).toBe("Completed on retry 2");

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("F-r6-01: cancels AGY ACP recovery and preserves needs_input when update_task runs during resumeSession or setModel", async () => {
    for (const phase of ["resumeSession", "setModel"] as const) {
      const env = setupTempDirs();
      try {
        const store = new StateStore(env.tmpDir);
        const promptsSent: string[] = [];
        let inPhase = false;
        let resolveBlockedPhase!: () => void;

        const fakeAgyAcpClient = {
          label: "fake-agy-worker",
          isAvailable: () => true,
          isConnected: () => true,
          getCachedModels: () => [],
          connect: async () => {},
          stop: () => {},
          onSessionUpdate: () => () => {},
          onDisconnect: () => () => {},
          createSession: async () => ({
            sessionId: `acp-f601-${phase}`,
            availableModels: [],
            currentModelId: "gemini-4-neon-high",
            currentThoughtLevel: null,
          }),
          resumeSession: async (opts: { sessionId: string }) => {
            if (phase === "resumeSession") {
              inPhase = true;
              await new Promise<void>((resolve) => {
                resolveBlockedPhase = resolve;
              });
            }
            return {
              sessionId: opts.sessionId,
              availableModels: [],
              currentModelId:
                phase === "setModel" ? "gemini-4-neon-low" : "gemini-4-neon-high",
              currentThoughtLevel: null,
            };
          },
          setModel: async () => {
            if (phase === "setModel") {
              inPhase = true;
              await new Promise<void>((resolve) => {
                resolveBlockedPhase = resolve;
              });
            }
          },
          prompt: async (opts: { sessionId: string; text: string }) => {
            promptsSent.push(opts.text);
            if (promptsSent.length === 1) {
              throw new Error("AGY ACP RPC error (session/prompt): read ECONNRESET");
            }
            return { stopReason: "end_turn" };
          },
          cancelSession: () => {},
          closeSession: async () => {},
        } as unknown as AgyAcpClient;

        const ctrl = new ConductorController({
          store,
          browser: createFakeBrowserManager(),
          onSnapshot: () => {},
          workerClient: createFakeCodexWorkerClient().client,
          agyWorkerClient: fakeAgyAcpClient,
          networkRecovery: {
            maxResumeAttempts: 3,
            baseBackoffMs: 10,
            maxBackoffMs: 20,
            offlinePollIntervalMs: 10,
            maxOfflineWaitMs: 5_000,
            probeConnectivity: async () => true,
          },
        });
        setControllerProviders(ctrl, { agy: true, codex: true });
        (ctrl as unknown as { projects: Project[] }).projects = [env.project];
        (
          ctrl as unknown as {
            mcpServer: { getWorkerUrl: () => string; stop: () => Promise<void> };
          }
        ).mcpServer = {
          getWorkerUrl: () => "http://127.0.0.1:43222/worker-mcp",
          stop: async () => {},
        };

        const handleMCP = (
          ctrl as unknown as {
            handleMCPToolCall: (
              name: string,
              args: Record<string, unknown>,
            ) => Promise<{ text: string; isError?: boolean }>;
          }
        ).handleMCPToolCall.bind(ctrl);

        const startRes = await handleMCP("start_worker", {
          project_name: "demo-app",
          title: `AGY update_task during ${phase}`,
          prompt: "Do initial AGY work",
          provider: "agy",
          model: "gemini-4-neon-high",
        });
        const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

        await waitForCondition(() => inPhase);

        const updateRes = await handleMCP("update_task", {
          task_id: taskId,
          status: "needs_input",
          current_step: "手動で確認待ちに変更",
        });
        expect(updateRes.isError).toBeFalsy();
        expect(ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.status).toBe("needs_input");

        // Now resolve the blocked resumeSession / setModel call
        resolveBlockedPhase();
        await new Promise((r) => setTimeout(r, 50));

        // Must NOT dispatch a second prompt and must keep needs_input intact
        expect(promptsSent).toHaveLength(1);
        const finalTask = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
        expect(finalTask.status).toBe("needs_input");
        expect(
          (ctrl as unknown as { activeAgyWorkerSessions: Map<string, unknown> })
            .activeAgyWorkerSessions.size,
        ).toBe(0);

        await ctrl.shutdown();
      } finally {
        env.cleanup();
      }
    }
  });

  it("F-r6-02: does not interrupt an early-started Codex recovery turn after manual steering takes ownership", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      const fakeCodex = createFakeCodexWorkerClient();
      const origStartTurn = fakeCodex.client.startTurn.bind(fakeCodex.client);

      let recoveryStartTurnPending = false;
      let resolveRecoveryStartTurn!: (turnId: string) => void;
      let steeredCalled = false;

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: fakeCodex.client,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 10,
          maxBackoffMs: 20,
          offlinePollIntervalMs: 10,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => true,
        },
      });
      setControllerProviders(ctrl, { codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      const startRes = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Codex manual steer on early recovery turn",
        prompt: "Initial task",
        provider: "codex",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
      const initial = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;

      // Hold recovery startTurn pending while emitting early turn/started ("early")
      (fakeCodex.client as unknown as { startTurn: (opts: Record<string, unknown>) => Promise<string> }).startTurn =
        (opts) => {
          if (opts.threadId === initial.workerThreadId && !recoveryStartTurnPending) {
            fakeCodex.calls.startTurn.push(opts);
            recoveryStartTurnPending = true;
            return new Promise<string>((resolve) => {
              resolveRecoveryStartTurn = resolve;
              fakeCodex.emitNotification({
                method: "turn/started",
                params: { turn: { id: "early" } },
                threadId: initial.workerThreadId!,
                turnId: "early",
                itemId: null,
              });
            });
          }
          return origStartTurn(opts as Parameters<typeof origStartTurn>[0]);
        };

      (
        fakeCodex.client as unknown as {
          steerTurn: (opts: { expectedTurnId: string }) => Promise<string>;
        }
      ).steerTurn = async (opts) => {
        steeredCalled = true;
        return opts.expectedTurnId;
      };

      fakeCodex.emitNotification({
        method: "turn/completed",
        params: {
          turn: { id: initial.activeTurnId!, status: "failed", error: { message: "read ECONNRESET" } },
        },
        threadId: initial.workerThreadId!,
        turnId: initial.activeTurnId!,
        itemId: null,
      });

      await waitForCondition(
        () =>
          recoveryStartTurnPending &&
          ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.activeTurnId === "early",
      );

      // Manual steer succeeds on "early" while recovery's startTurn RPC response is still pending
      const steerRes = await ctrl.sendToTaskWorker(taskId, "Also update docs");
      expect(steerRes.ok).toBe(true);
      expect(steerRes.status).toBe("steered");
      expect(steeredCalled).toBe(true);

      // Now the delayed recovery startTurn response resolves with "early"
      resolveRecoveryStartTurn("early");
      await new Promise((r) => setTimeout(r, 40));

      // Must NOT interrupt the steered turn!
      expect(fakeCodex.calls.interruptTurn).toHaveLength(0);
      const running = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(running.status).toBe("running");
      expect(running.activeTurnId).toBe("early");

      // Steered turn completes cleanly
      fakeCodex.emitNotification({
        method: "item/agentMessage/delta",
        params: { delta: "Steered work done." },
        threadId: initial.workerThreadId!,
        turnId: "early",
        itemId: "msg-steer",
      });
      fakeCodex.emitNotification({
        method: "turn/completed",
        params: { turn: { id: "early", status: "completed" } },
        threadId: initial.workerThreadId!,
        turnId: "early",
        itemId: null,
      });

      const done = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(done.status).toBe("needs_review");
      expect(done.activeTurnId).toBeNull();
      expect(done.finalReport).toBe("Steered work done.");

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("F-r6-03: clears activeTurnId when Codex recovery is cancelled after early turn/started so manual done succeeds", async () => {
    for (const useFreshThread of [false, true]) {
      const env = setupTempDirs();
      try {
        const store = new StateStore(env.tmpDir);
        const fakeCodex = createFakeCodexWorkerClient();
        const origStartTurn = fakeCodex.client.startTurn.bind(fakeCodex.client);

        if (useFreshThread) {
          (
            fakeCodex.client as unknown as {
              resumeThread: () => Promise<string>;
            }
          ).resumeThread = async () => {
            throw new Error("thread not found");
          };
        }

        let recoveryTurnBlocked = false;
        let resolveRecoveryStartTurn!: (turnId: string) => void;

        const ctrl = new ConductorController({
          store,
          browser: createFakeBrowserManager(),
          onSnapshot: () => {},
          workerClient: fakeCodex.client,
          networkRecovery: {
            maxResumeAttempts: 3,
            baseBackoffMs: 10,
            maxBackoffMs: 20,
            offlinePollIntervalMs: 10,
            maxOfflineWaitMs: 5_000,
            probeConnectivity: async () => true,
          },
        });
        setControllerProviders(ctrl, { codex: true });
        (ctrl as unknown as { projects: Project[] }).projects = [env.project];

        const handleMCP = (
          ctrl as unknown as {
            handleMCPToolCall: (
              name: string,
              args: Record<string, unknown>,
            ) => Promise<{ text: string; isError?: boolean }>;
          }
        ).handleMCPToolCall.bind(ctrl);

        const startRes = await handleMCP("start_worker", {
          project_name: "demo-app",
          title: `Codex cancel after turn/started (${useFreshThread ? "fresh" : "resumed"})`,
          prompt: "Initial work",
          provider: "codex",
        });
        const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
        const initial = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;

        // Block recovery startTurn after emitting early turn/started ("late")
        (fakeCodex.client as unknown as { startTurn: (opts: Record<string, unknown>) => Promise<string> }).startTurn =
          (opts) => {
            if (!recoveryTurnBlocked) {
              fakeCodex.calls.startTurn.push(opts);
              recoveryTurnBlocked = true;
              const targetThreadId = String(opts.threadId);
              return new Promise<string>((resolve) => {
                resolveRecoveryStartTurn = resolve;
                fakeCodex.emitNotification({
                  method: "turn/started",
                  params: { turn: { id: "late" } },
                  threadId: targetThreadId,
                  turnId: "late",
                  itemId: null,
                });
              });
            }
            return origStartTurn(opts as Parameters<typeof origStartTurn>[0]);
          };

        fakeCodex.emitNotification({
          method: "turn/completed",
          params: {
            turn: { id: initial.activeTurnId!, status: "failed", error: { message: "read ECONNRESET" } },
          },
          threadId: initial.workerThreadId!,
          turnId: initial.activeTurnId!,
          itemId: null,
        });

        await waitForCondition(
          () =>
            recoveryTurnBlocked &&
            ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.activeTurnId === "late",
        );

        // Manually move task to needs_input AFTER turn/started already set activeTurnId = "late"
        const updateRes = await handleMCP("update_task", {
          task_id: taskId,
          status: "needs_input",
        });
        expect(updateRes.isError).toBeFalsy();

        // Now resolve startTurn("late")
        resolveRecoveryStartTurn("late");
        await new Promise((r) => setTimeout(r, 40));

        const afterCancel = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
        expect(afterCancel.status).toBe("needs_input");
        expect(afterCancel.activeTurnId).toBeNull();
        expect(fakeCodex.calls.interruptTurn).toHaveLength(1);
        expect(fakeCodex.calls.interruptTurn[0]?.turnId).toBe("late");

        // Must be allowed to transition manually to done (not blocked by a stale activeTurnId)
        const doneRes = ctrl.updateTaskStatus(taskId, "done", { force: true });
        expect(doneRes.ok).toBe(true);
        expect(ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.status).toBe("done");

        await ctrl.shutdown();
      } finally {
        env.cleanup();
      }
    }
  });

  it("F-r6-04: auto-recovers when initial Codex start_worker or Inbox launch emits turn/started + ECONNRESET turn/completed before startTurn resolves", async () => {
    for (const launchMode of ["start_worker", "inbox"] as const) {
      const env = setupTempDirs();
      try {
        const store = new StateStore(env.tmpDir);
        const fakeCodex = createFakeCodexWorkerClient();
        const origStartTurn = fakeCodex.client.startTurn.bind(fakeCodex.client);

        let initialEarlyFailInjected = false;
        let resumeCalls = 0;
        const origResumeThread = fakeCodex.client.resumeThread.bind(fakeCodex.client);
        (
          fakeCodex.client as unknown as {
            resumeThread: typeof origResumeThread;
          }
        ).resumeThread = async (opts) => {
          resumeCalls += 1;
          return origResumeThread(opts);
        };

        (fakeCodex.client as unknown as { startTurn: (opts: Record<string, unknown>) => Promise<string> }).startTurn =
          (opts) => {
            if (!initialEarlyFailInjected) {
              initialEarlyFailInjected = true;
              fakeCodex.calls.startTurn.push(opts);
              const turnId = `initial-early-fail-${launchMode}`;
              const threadId = String(opts.threadId);
              const promise = Promise.resolve(turnId);
              fakeCodex.emitNotification({
                method: "turn/started",
                params: { turn: { id: turnId } },
                threadId,
                turnId,
                itemId: null,
              });
              fakeCodex.emitNotification({
                method: "turn/completed",
                params: {
                  turn: { id: turnId, status: "failed", error: { message: "read ECONNRESET" } },
                },
                threadId,
                turnId,
                itemId: null,
              });
              return promise;
            }
            return origStartTurn(opts as Parameters<typeof origStartTurn>[0]);
          };

        const ctrl = new ConductorController({
          store,
          browser: createFakeBrowserManager(),
          onSnapshot: () => {},
          workerClient: fakeCodex.client,
          networkRecovery: {
            maxResumeAttempts: 3,
            baseBackoffMs: 10,
            maxBackoffMs: 20,
            offlinePollIntervalMs: 10,
            maxOfflineWaitMs: 5_000,
            probeConnectivity: async () => true,
          },
        });
        setControllerProviders(ctrl, { codex: true });
        (ctrl as unknown as { projects: Project[] }).projects = [env.project];

        let taskId: string;
        if (launchMode === "start_worker") {
          const handleMCP = (
            ctrl as unknown as {
              handleMCPToolCall: (
                name: string,
                args: Record<string, unknown>,
              ) => Promise<{ text: string; isError?: boolean }>;
            }
          ).handleMCPToolCall.bind(ctrl);

          const startRes = await handleMCP("start_worker", {
            project_name: "demo-app",
            title: "Initial start_worker early failure",
            prompt: "Do initial Codex work",
            provider: "codex",
          });
          taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
        } else {
          const upserted = ctrl.upsertInboxItem({
            sourceKey: "manual:f-r6-04-test",
            source: "manual",
            title: "Initial inbox early failure",
            summary: "Do inbox Codex work",
            suggestedPrompt: "Do inbox Codex work",
            suggestedProjectId: env.project.id,
            suggestedProjectName: env.project.name,
          });
          expect(upserted.ok).toBe(true);
          const conv = await ctrl.convertInboxItemToTask(upserted.item!.id, {
            provider: "codex",
            projectId: env.project.id,
          });
          expect(conv.ok).toBe(true);
          taskId = conv.taskId!;
        }

        // Wait for automatic network recovery to resume on the bound thread
        await waitForCondition(() => resumeCalls >= 1 && fakeCodex.calls.startTurn.length >= 2);

        const resumed = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
        expect(resumed.status).toBe("running");
        expect(resumed.activeTurnId).not.toBe(`initial-early-fail-${launchMode}`);
        expect(resumed.workerThreadId).toBeTruthy();

        // Complete resumed turn cleanly
        fakeCodex.emitNotification({
          method: "item/agentMessage/delta",
          params: { delta: `Recovered ${launchMode} work.` },
          threadId: resumed.workerThreadId!,
          turnId: resumed.activeTurnId,
          itemId: "msg-init-recover",
        });
        fakeCodex.emitNotification({
          method: "turn/completed",
          params: { turn: { id: resumed.activeTurnId, status: "completed" } },
          threadId: resumed.workerThreadId!,
          turnId: resumed.activeTurnId,
          itemId: null,
        });

        const done = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
        expect(done.status).toBe("needs_review");
        expect(done.finalReport).toBe(`Recovered ${launchMode} work.`);

        await ctrl.shutdown();
      } finally {
        env.cleanup();
      }
    }
  });

  it("F-r7-01: does not launch a replacement Codex turn when stopTaskWorker runs while steerTurn is pending and then fails", async () => {
    const env = setupTempDirs();
    try {
      const store = new StateStore(env.tmpDir);
      const fakeCodex = createFakeCodexWorkerClient();
      const origStartTurn = fakeCodex.client.startTurn.bind(fakeCodex.client);

      let recoveryStartTurnPending = false;
      let resolveRecoveryStartTurn!: (turnId: string) => void;
      let steerPending = false;
      let rejectSteer!: (err: Error) => void;

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        workerClient: fakeCodex.client,
        networkRecovery: {
          maxResumeAttempts: 3,
          baseBackoffMs: 10,
          maxBackoffMs: 20,
          offlinePollIntervalMs: 10,
          maxOfflineWaitMs: 5_000,
          probeConnectivity: async () => true,
        },
      });
      setControllerProviders(ctrl, { codex: true });
      (ctrl as unknown as { projects: Project[] }).projects = [env.project];

      const handleMCP = (
        ctrl as unknown as {
          handleMCPToolCall: (
            name: string,
            args: Record<string, unknown>,
          ) => Promise<{ text: string; isError?: boolean }>;
        }
      ).handleMCPToolCall.bind(ctrl);

      const startRes = await handleMCP("start_worker", {
        project_name: "demo-app",
        title: "Stop during pending steer",
        prompt: "Initial work",
        provider: "codex",
      });
      const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
      const initial = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;

      // Hold recovery startTurn pending after emitting early turn/started ("early-steer-turn")
      (fakeCodex.client as unknown as { startTurn: (opts: Record<string, unknown>) => Promise<string> }).startTurn =
        (opts) => {
          if (!recoveryStartTurnPending && opts.threadId === initial.workerThreadId) {
            fakeCodex.calls.startTurn.push(opts);
            recoveryStartTurnPending = true;
            return new Promise<string>((resolve) => {
              resolveRecoveryStartTurn = resolve;
              fakeCodex.emitNotification({
                method: "turn/started",
                params: { turn: { id: "early-steer-turn" } },
                threadId: initial.workerThreadId!,
                turnId: "early-steer-turn",
                itemId: null,
              });
            });
          }
          return origStartTurn(opts as Parameters<typeof origStartTurn>[0]);
        };

      (
        fakeCodex.client as unknown as {
          steerTurn: () => Promise<string>;
        }
      ).steerTurn = () =>
        new Promise<string>((_resolve, reject) => {
          steerPending = true;
          rejectSteer = reject;
        });

      fakeCodex.emitNotification({
        method: "turn/completed",
        params: {
          turn: { id: initial.activeTurnId!, status: "failed", error: { message: "read ECONNRESET" } },
        },
        threadId: initial.workerThreadId!,
        turnId: initial.activeTurnId!,
        itemId: null,
      });

      await waitForCondition(
        () =>
          recoveryStartTurnPending &&
          ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.activeTurnId === "early-steer-turn",
      );

      // Start manual steer (stays pending)
      const steerPromise = ctrl.sendToTaskWorker(taskId, "Steer while stopping");
      await waitForCondition(() => steerPending);

      // User stops the task while steerTurn is still pending
      await ctrl.stopTaskWorker(taskId);
      expect(ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.status).toBe("needs_review");
      expect(fakeCodex.calls.startTurn).toHaveLength(2);

      // Now steerTurn rejects and the delayed recovery startTurn resolves
      rejectSteer(new Error("turn already interrupted"));
      resolveRecoveryStartTurn("early-steer-turn");
      const steerRes = await steerPromise;
      await new Promise((r) => setTimeout(r, 40));

      expect(steerRes.ok).toBe(false);
      // Must NOT launch a 3rd Codex turn after user stop!
      expect(fakeCodex.calls.startTurn).toHaveLength(2);
      const after = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
      expect(after.status).toBe("needs_review");
      expect(after.activeTurnId).toBeNull();

      await ctrl.shutdown();
    } finally {
      env.cleanup();
    }
  });

  it("F-r7-02: preserves manual needs_review set during a running Codex turn when delayed ECONNRESET turn/completed arrives", async () => {
    for (const viaMcp of [true, false]) {
      const env = setupTempDirs();
      try {
        const store = new StateStore(env.tmpDir);
        const fakeCodex = createFakeCodexWorkerClient();

        const ctrl = new ConductorController({
          store,
          browser: createFakeBrowserManager(),
          onSnapshot: () => {},
          workerClient: fakeCodex.client,
          networkRecovery: {
            maxResumeAttempts: 3,
            baseBackoffMs: 10,
            maxBackoffMs: 20,
            offlinePollIntervalMs: 10,
            maxOfflineWaitMs: 5_000,
            probeConnectivity: async () => true,
          },
        });
        setControllerProviders(ctrl, { codex: true });
        (ctrl as unknown as { projects: Project[] }).projects = [env.project];

        const handleMCP = (
          ctrl as unknown as {
            handleMCPToolCall: (
              name: string,
              args: Record<string, unknown>,
            ) => Promise<{ text: string; isError?: boolean }>;
          }
        ).handleMCPToolCall.bind(ctrl);

        const startRes = await handleMCP("start_worker", {
          project_name: "demo-app",
          title: `Manual needs_review override (${viaMcp ? "mcp" : "ui"})`,
          prompt: "Do work",
          provider: "codex",
        });
        const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
        const initial = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;

        if (viaMcp) {
          const updateRes = await handleMCP("update_task", {
            task_id: taskId,
            status: "needs_review",
          });
          expect(updateRes.isError).toBeFalsy();
        } else {
          const statusRes = ctrl.updateTaskStatus(taskId, "needs_review");
          expect(statusRes.ok).toBe(true);
        }
        expect(ctrl.getSnapshot().tasks.find((t) => t.id === taskId)?.status).toBe("needs_review");

        // Delayed ECONNRESET failure arrives for the same turn
        fakeCodex.emitNotification({
          method: "turn/completed",
          params: {
            turn: {
              id: initial.activeTurnId!,
              status: "failed",
              error: { message: "read ECONNRESET" },
            },
          },
          threadId: initial.workerThreadId!,
          turnId: initial.activeTurnId!,
          itemId: null,
        });

        await new Promise((r) => setTimeout(r, 60));

        // Must NOT auto-resume and must preserve needs_review
        expect(fakeCodex.calls.startTurn).toHaveLength(1);
        expect(
          (ctrl as unknown as { pendingNetworkRecoveryTasks: Map<string, unknown> })
            .pendingNetworkRecoveryTasks.size,
        ).toBe(0);
        const after = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
        expect(after.status).toBe("needs_review");
        expect(after.activeTurnId).toBeNull();

        await ctrl.shutdown();
      } finally {
        env.cleanup();
      }
    }
  });

  it("F-r7-03: waits for writable subagent cancellation to finish before resuming parent on normal Codex turn/completed and CLI onComplete network errors", async () => {
    for (const provider of ["codex", "claude"] as const) {
      const env = setupTempDirs();
      try {
        const store = new StateStore(env.tmpDir);
        const fakeCodex = createFakeCodexWorkerClient();
        const claudeTurns: Array<{
          opts: Record<string, unknown>;
          callbacks: CliTurnCallbacks;
        }> = [];
        let cancelInvoked = false;
        let resolveCancelDone!: () => void;
        let subagentStarted = false;

        const ctrl = new ConductorController({
          store,
          browser: createFakeBrowserManager(),
          onSnapshot: () => {},
          workerClient: fakeCodex.client,
          subagentExecutor: (_req, cb) => {
            subagentStarted = true;
            return {
              cancel: async () => {
                cancelInvoked = true;
                await new Promise<void>((r) => {
                  resolveCancelDone = r;
                });
                cb.onComplete({
                  ok: false,
                  finalText: "",
                  interrupted: true,
                  errorMessage: "cancelled",
                });
              },
            };
          },
          ...(provider === "claude"
            ? {
                cliWorkerRunner: {
                  runClaudeTurn: (opts, callbacks): RunningCliTurn => {
                    claudeTurns.push({
                      opts: opts as unknown as Record<string, unknown>,
                      callbacks,
                    });
                    if (claudeTurns.length === 1) {
                      callbacks.onSessionId?.("claude-sess-f703");
                    }
                    return { cancel: () => {} };
                  },
                },
              }
            : {}),
          networkRecovery: {
            maxResumeAttempts: 3,
            baseBackoffMs: 10,
            maxBackoffMs: 20,
            offlinePollIntervalMs: 10,
            maxOfflineWaitMs: 5_000,
            probeConnectivity: async () => true,
          },
        });
        setControllerProviders(ctrl, { codex: true, claude: true });
        (ctrl as unknown as { projects: Project[] }).projects = [env.project];

        const handleMCP = (
          ctrl as unknown as {
            handleMCPToolCall: (
              name: string,
              args: Record<string, unknown>,
            ) => Promise<{ text: string; isError?: boolean }>;
          }
        ).handleMCPToolCall.bind(ctrl);

        const startRes = await handleMCP("start_worker", {
          project_name: "demo-app",
          title: `Subagent cleanup wait (${provider})`,
          prompt: "Parent work",
          provider,
        });
        const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
        const initial = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;

        // Spawn a writable subagent whose cancel() stays pending until explicitly resolved
        const subagentMgr = (
          ctrl as unknown as {
            subagentManager: {
              issueWorkerToken: (input: Record<string, unknown>) => {
                token: string;
                taskId: string;
                depth: number;
              };
              spawnSubagents: (
                auth: { token: string; taskId: string; depth: number },
                specs: Array<Record<string, unknown>>,
              ) => { ok: boolean };
            };
          }
        ).subagentManager;

        const tokenInfo = subagentMgr.issueWorkerToken({
          taskId,
          generation: 99,
          cwd: env.projectDir,
          projectName: env.project.name,
          provider,
          model: null,
          effort: null,
        });
        const spawnRes = subagentMgr.spawnSubagents(tokenInfo, [
          {
            role: "writer",
            title: "Edit src/a.ts",
            prompt: "Edit src/a.ts",
            workspace_mode: "shared",
            read_only: false,
            owned_paths: ["src/a.ts"],
          },
        ]);
        expect(spawnRes.ok).toBe(true);
        await waitForCondition(() => subagentStarted);

        // Trigger normal turn-level network error (turn/completed for Codex, onComplete for Claude)
        if (provider === "codex") {
          fakeCodex.emitNotification({
            method: "turn/completed",
            params: {
              turn: {
                id: initial.activeTurnId!,
                status: "failed",
                error: { message: "read ECONNRESET" },
              },
            },
            threadId: initial.workerThreadId!,
            turnId: initial.activeTurnId!,
            itemId: null,
          });
        } else {
          claudeTurns[0]!.callbacks.onComplete?.({
            ok: false,
            finalText: "",
            errorMessage: "read ECONNRESET",
          });
        }

        // Wait past backoff + probe: subagent cancel must have been triggered,
        // and parent MUST NOT resume while subagent cancellation is still pending!
        await waitForCondition(() => cancelInvoked);
        await new Promise((r) => setTimeout(r, 60));

        if (provider === "codex") {
          expect(fakeCodex.calls.startTurn).toHaveLength(1);
        } else {
          expect(claudeTurns).toHaveLength(1);
        }

        // Release subagent cancellation -> parent may now resume!
        resolveCancelDone();
        await waitForCondition(() =>
          provider === "codex"
            ? fakeCodex.calls.startTurn.length >= 2
            : claudeTurns.length >= 2,
        );

        await ctrl.shutdown();
      } finally {
        env.cleanup();
      }
    }
  });

  it("F-r7-04: recovers on initial Codex thread/start ECONNRESET and settles cleanly to failed on non-transient or indeterminate turn/start errors across start_worker and Inbox", async () => {
    // 1. Transient thread/start ECONNRESET recovers with original prompt (both start_worker & Inbox)
    for (const launchMode of ["start_worker", "inbox"] as const) {
      const env = setupTempDirs();
      try {
        const store = new StateStore(env.tmpDir);
        const fakeCodex = createFakeCodexWorkerClient();
        const origStartThread = fakeCodex.client.startThread.bind(fakeCodex.client);
        let threadStartCalls = 0;
        (
          fakeCodex.client as unknown as {
            startThread: typeof origStartThread;
          }
        ).startThread = async (opts) => {
          threadStartCalls += 1;
          if (threadStartCalls === 1) {
            throw new Error("Codex RPC error (thread/start): read ECONNRESET");
          }
          return origStartThread(opts);
        };

        const ctrl = new ConductorController({
          store,
          browser: createFakeBrowserManager(),
          onSnapshot: () => {},
          workerClient: fakeCodex.client,
          networkRecovery: {
            maxResumeAttempts: 3,
            baseBackoffMs: 10,
            maxBackoffMs: 20,
            offlinePollIntervalMs: 10,
            maxOfflineWaitMs: 5_000,
            probeConnectivity: async () => true,
          },
        });
        setControllerProviders(ctrl, { codex: true });
        (ctrl as unknown as { projects: Project[] }).projects = [env.project];

        let taskId: string;
        if (launchMode === "start_worker") {
          const handleMCP = (
            ctrl as unknown as {
              handleMCPToolCall: (
                name: string,
                args: Record<string, unknown>,
              ) => Promise<{ text: string; isError?: boolean }>;
            }
          ).handleMCPToolCall.bind(ctrl);
          const startRes = await handleMCP("start_worker", {
            project_name: "demo-app",
            title: "Initial thread/start ECONNRESET",
            prompt: "Build parser XYZ-704",
            provider: "codex",
          });
          expect(startRes.isError).toBeFalsy();
          taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
        } else {
          const upserted = ctrl.upsertInboxItem({
            sourceKey: "manual:f-r7-04-inbox",
            source: "manual",
            title: "Inbox thread/start ECONNRESET",
            summary: "Build inbox XYZ-704",
            suggestedPrompt: "Build inbox XYZ-704",
            suggestedProjectId: env.project.id,
            suggestedProjectName: env.project.name,
          });
          const conv = await ctrl.convertInboxItemToTask(upserted.item!.id, {
            provider: "codex",
            projectId: env.project.id,
          });
          expect(conv.ok).toBe(true);
          taskId = conv.taskId!;
        }

        // Wait for recovery to retry thread/start and dispatch the original prompt!
        await waitForCondition(() => threadStartCalls >= 2 && fakeCodex.calls.startTurn.length >= 1);
        expect(String(fakeCodex.calls.startTurn[0]!.text)).toContain(
          launchMode === "start_worker" ? "Build parser XYZ-704" : "Build inbox XYZ-704",
        );

        const resumed = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
        expect(resumed.status).toBe("running");
        expect(resumed.workerThreadId).toBeTruthy();
        expect(resumed.activeTurnId).toBeTruthy();

        await ctrl.shutdown();
      } finally {
        env.cleanup();
      }
    }

    // 2. Non-transient thread/start (401) and indeterminate turn/start timeout settle to failed without stranding or duplicating
    for (const failCase of ["auth_thread_start", "indeterminate_turn_start"] as const) {
      const env = setupTempDirs();
      try {
        const store = new StateStore(env.tmpDir);
        const fakeCodex = createFakeCodexWorkerClient();
        if (failCase === "auth_thread_start") {
          (
            fakeCodex.client as unknown as {
              startThread: () => Promise<string>;
            }
          ).startThread = async () => {
            throw new Error("Codex RPC error (thread/start): 401 Unauthorized");
          };
        } else {
          (
            fakeCodex.client as unknown as {
              startTurn: (opts: Record<string, unknown>) => Promise<string>;
            }
          ).startTurn = async (opts) => {
            fakeCodex.calls.startTurn.push(opts);
            throw new Error("Codex RPC timeout: turn/start");
          };
        }

        const ctrl = new ConductorController({
          store,
          browser: createFakeBrowserManager(),
          onSnapshot: () => {},
          workerClient: fakeCodex.client,
          networkRecovery: {
            maxResumeAttempts: 3,
            baseBackoffMs: 10,
            maxBackoffMs: 20,
            offlinePollIntervalMs: 10,
            maxOfflineWaitMs: 5_000,
            probeConnectivity: async () => true,
          },
        });
        setControllerProviders(ctrl, { codex: true });
        (ctrl as unknown as { projects: Project[] }).projects = [env.project];

        const handleMCP = (
          ctrl as unknown as {
            handleMCPToolCall: (
              name: string,
              args: Record<string, unknown>,
            ) => Promise<{ text: string; isError?: boolean }>;
          }
        ).handleMCPToolCall.bind(ctrl);

        const startRes = await handleMCP("start_worker", {
          project_name: "demo-app",
          title: `Non-recoverable start (${failCase})`,
          prompt: "Should not strand",
          provider: "codex",
        });
        expect(startRes.isError).toBe(true);
        const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

        await new Promise((r) => setTimeout(r, 50));

        const failedTask = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
        expect(failedTask.status).toBe("failed");
        expect(failedTask.activeTurnId).toBeNull();
        expect(
          (ctrl as unknown as { pendingNetworkRecoveryTasks: Map<string, unknown> })
            .pendingNetworkRecoveryTasks.size,
        ).toBe(0);
        if (failCase === "indeterminate_turn_start") {
          // Must NOT duplicate turn/start
          expect(fakeCodex.calls.startTurn).toHaveLength(1);
          expect(failedTask.workerThreadId).toBeTruthy();
        }

        await ctrl.shutdown();
      } finally {
        env.cleanup();
      }
    }
  });

  it("F-r7-05: preserves pending network recovery timer when update_task or updateTaskStatus re-specifies running", async () => {
    for (const viaMcp of [true, false]) {
      const env = setupTempDirs();
      try {
        const store = new StateStore(env.tmpDir);
        const fakeCodex = createFakeCodexWorkerClient();
        let isOnline = false;

        const ctrl = new ConductorController({
          store,
          browser: createFakeBrowserManager(),
          onSnapshot: () => {},
          workerClient: fakeCodex.client,
          networkRecovery: {
            maxResumeAttempts: 3,
            baseBackoffMs: 20,
            maxBackoffMs: 30,
            offlinePollIntervalMs: 15,
            maxOfflineWaitMs: 5_000,
            probeConnectivity: async () => isOnline,
          },
        });
        setControllerProviders(ctrl, { codex: true });
        (ctrl as unknown as { projects: Project[] }).projects = [env.project];

        const handleMCP = (
          ctrl as unknown as {
            handleMCPToolCall: (
              name: string,
              args: Record<string, unknown>,
            ) => Promise<{ text: string; isError?: boolean }>;
          }
        ).handleMCPToolCall.bind(ctrl);

        const startRes = await handleMCP("start_worker", {
          project_name: "demo-app",
          title: `Re-specify running during recovery (${viaMcp ? "mcp" : "ui"})`,
          prompt: "Keep recovering",
          provider: "codex",
        });
        const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
        const initial = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;

        // Trigger network failure -> enters recovery wait
        fakeCodex.emitNotification({
          method: "turn/completed",
          params: {
            turn: {
              id: initial.activeTurnId!,
              status: "failed",
              error: { message: "read ECONNRESET" },
            },
          },
          threadId: initial.workerThreadId!,
          turnId: initial.activeTurnId!,
          itemId: null,
        });

        await waitForCondition(
          () =>
            (ctrl as unknown as { pendingNetworkRecoveryTasks: Map<string, unknown> })
              .pendingNetworkRecoveryTasks.has(taskId),
        );

        // Re-specify status="running" while already waiting for network recovery
        if (viaMcp) {
          const updateRes = await handleMCP("update_task", {
            task_id: taskId,
            status: "running",
          });
          expect(updateRes.isError).toBeFalsy();
        } else {
          const statusRes = ctrl.updateTaskStatus(taskId, "running");
          expect(statusRes.ok).toBe(true);
        }

        // Recovery entry MUST still be active
        expect(
          (ctrl as unknown as { pendingNetworkRecoveryTasks: Map<string, unknown> })
            .pendingNetworkRecoveryTasks.has(taskId),
        ).toBe(true);

        // Now bring network back online -> must auto-resume cleanly!
        isOnline = true;
        await waitForCondition(() => fakeCodex.calls.startTurn.length >= 2);

        const resumed = ctrl.getSnapshot().tasks.find((t) => t.id === taskId)!;
        expect(resumed.status).toBe("running");
        expect(resumed.activeTurnId).toBeTruthy();

        await ctrl.shutdown();
      } finally {
        env.cleanup();
      }
    }
  });
});
