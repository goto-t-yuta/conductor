import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extractAgyPromptUsage,
  type AgyAcpClient,
  type AgyAcpSessionUpdate,
} from "../src/main/agy-acp-client.js";
import type { BrowserManager } from "../src/main/browser-manager.js";
import type { CliTurnCallbacks, RunningCliTurn } from "../src/main/cli-agent-runner.js";
import type { CodexAppServerClient, CodexNotification } from "../src/main/codex-client.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import { mergePersistedStates, StateStore } from "../src/main/state-store.js";
import { ChatSessionControls } from "../src/renderer/components/ChatHistoryMenu.js";
import { ChatUsageIndicator } from "../src/renderer/components/ChatUsageIndicator.js";
import { UnifiedChat } from "../src/renderer/components/UnifiedChat.js";
import { reconcileAppSnapshot } from "../src/renderer/lib/snapshot-reconcile.js";
import { sanitizeChatMessages } from "../src/shared/chat-sessions.js";
import type { AppSnapshot, ChatMessage, PersistedState } from "../src/shared/types.js";
import {
  buildChatMessageUsage,
  calculateCacheHitRate,
  formatCacheHitRate,
  formatExactTokenCount,
  normalizeChatMessageUsage,
  normalizeRawTokenUsage,
  summarizeChatSessionUsage,
  toCompactChatSessionUsage,
} from "../src/shared/usage.js";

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

function makeAssistantMessage(
  id: string,
  overrides: Partial<ChatMessage> = {},
): ChatMessage {
  return {
    id,
    role: "assistant",
    provider: "codex",
    text: "Reply",
    attachments: [],
    toolChips: [],
    isStreaming: false,
    createdAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

function makeMinimalSnapshot(overrides: Partial<AppSnapshot> = {}): AppSnapshot {
  return {
    projects: [],
    scanRoots: [],
    tasks: [],
    messages: [],
    activeChatSessionId: "sess-1",
    chatSessions: [
      {
        id: "sess-1",
        title: "Session 1",
        preview: "Hello",
        messageCount: 2,
        createdAt: "2026-12-01T09:00:00.000Z",
        updatedAt: "2026-12-01T10:00:00.000Z",
        provider: "codex",
      },
    ],
    browserTabs: [],
    activeBrowserTabId: null,
    isPickingElement: false,
    showTaskSidebar: true,
    showBrowserPane: false,
    isConnected: true,
    connectionStatus: "Codex 利用可能",
    activeResponderCount: 0,
    providers: {
      codex: { id: "codex", label: "Codex", available: true, detail: "ok", models: [] },
      agy: { id: "agy", label: "AGY", available: true, detail: "ok", models: [] },
      claude: { id: "claude", label: "Claude", available: true, detail: "ok", models: [] },
    },
    chatProvider: "codex",
    workerProvider: "codex",
    models: [],
    chatModel: "gpt-5.4",
    chatEffort: "high",
    workerModel: "gpt-5.4",
    workerEffort: "medium",
    defaultIntegrationMode: "feature-branch",
    autoLandOnComplete: true,
    preferredLanguage: "ja",
    lastErrorBanner: null,
    ...overrides,
  };
}

describe("Per-chat token usage & cache hit rate math (src/shared/usage.ts)", () => {
  it("calculates and formats cache hit rate with zero-denominator and bounds guards", () => {
    expect(calculateCacheHitRate(820, 1000)).toBeCloseTo(82, 5);
    expect(calculateCacheHitRate(0, 1000)).toBe(0);
    expect(calculateCacheHitRate(1000, 1000)).toBe(100);
    // Zero or negative denominator returns null (never NaN / Infinity)
    expect(calculateCacheHitRate(0, 0)).toBeNull();
    expect(calculateCacheHitRate(500, 0)).toBeNull();
    expect(calculateCacheHitRate(500, -100)).toBeNull();
    expect(calculateCacheHitRate(500, Number.NaN)).toBeNull();
    expect(calculateCacheHitRate(500, Number.POSITIVE_INFINITY)).toBeNull();
    // Out-of-range numerator safely clamped
    expect(calculateCacheHitRate(-50, 1000)).toBe(0);
    expect(calculateCacheHitRate(1500, 1000)).toBe(100);
    expect(calculateCacheHitRate(Number.NaN, 1000)).toBe(0);

    expect(formatCacheHitRate(null)).toBe("—");
    expect(formatCacheHitRate(undefined)).toBe("—");
    expect(formatCacheHitRate(Number.NaN)).toBe("—");
    expect(formatCacheHitRate(0)).toBe("0%");
    expect(formatCacheHitRate(0.4)).toBe("0.4%");
    expect(formatCacheHitRate(82.44)).toBe("82.4%");
    expect(formatCacheHitRate(82.44, { compact: true })).toBe("82%");
    expect(formatCacheHitRate(82.6, { compact: true })).toBe("83%");
    expect(formatCacheHitRate(100)).toBe("100%");
    expect(formatExactTokenCount(124520)).toBe("124,520");
    expect(formatExactTokenCount(-10)).toBe("0");
  });

  it("normalizes additional cacheReadTokens / cacheCreationTokens aliases and AGY _meta.usageMetadata", () => {
    expect(
      normalizeRawTokenUsage(
        {
          inputTokens: 5000,
          cacheReadTokens: 4000,
          cacheCreationTokens: 200,
          outputTokens: 300,
          totalTokens: 5500,
        },
        "agy",
      ),
    ).toEqual({
      inputTokens: 1000,
      cachedInputTokens: 4000,
      cacheCreationInputTokens: 200,
      outputTokens: 300,
      reasoningTokens: 0,
    });

    expect(
      extractAgyPromptUsage({
        stopReason: "end_turn",
        _meta: {
          usageMetadata: {
            promptTokenCount: 10000,
            cachedContentTokenCount: 7500,
            candidatesTokenCount: 400,
            thoughtsTokenCount: 150,
          },
        },
      }),
    ).toEqual({
      inputTokens: 2500,
      cachedInputTokens: 7500,
      cacheCreationInputTokens: 0,
      outputTokens: 550,
      reasoningTokens: 150,
    });
  });

  it("summarizes multi-provider chat sessions, Anthropic cache creation, legacy unmeasured turns, and recent turns cap", () => {
    const messages: ChatMessage[] = [
      {
        id: "u1",
        role: "user",
        text: "First question",
        attachments: [],
        toolChips: [],
        isStreaming: false,
        createdAt: "2026-12-01T10:00:00.000Z",
      },
      // Turn 1: Legacy message with no usage telemetry
      makeAssistantMessage("a1", {
        provider: "codex",
        createdAt: "2026-12-01T10:00:05.000Z",
      }),
      // Turn 2: Codex turn (fresh 1000, cached 4000, output 500 => totalInput 5000, cache 80%)
      makeAssistantMessage("a2", {
        provider: "codex",
        createdAt: "2026-12-01T10:01:00.000Z",
        usage: buildChatMessageUsage({
          provider: "codex",
          model: "gpt-5.4",
          tokens: {
            inputTokens: 1000,
            cachedInputTokens: 4000,
            outputTokens: 500,
            reasoningTokens: 120,
          },
        })!,
      }),
      // Turn 3: Claude turn with cache creation (fresh 200, cached 8000, cacheCreate 1800, output 600 => totalInput 10000, cache 80%)
      makeAssistantMessage("a3", {
        provider: "claude",
        createdAt: "2026-12-01T10:02:00.000Z",
        usage: buildChatMessageUsage({
          provider: "claude",
          model: "claude-sonnet-4-5",
          tokens: {
            inputTokens: 200,
            cachedInputTokens: 8000,
            cacheCreationInputTokens: 1800,
            outputTokens: 600,
          },
          exactCostUsd: 0.025,
        })!,
      }),
      // Turn 4: Live streaming AGY turn
      makeAssistantMessage("a4", {
        provider: "agy",
        isStreaming: true,
        createdAt: "2026-12-01T10:03:00.000Z",
        usage: buildChatMessageUsage({
          provider: "agy",
          model: "gemini-4-neon-high",
          tokens: {
            inputTokens: 500,
            cachedInputTokens: 4500,
            outputTokens: 300,
          },
          isLive: true,
        })!,
      }),
    ];

    const summary = summarizeChatSessionUsage(messages, { maxRecentTurns: 2 });
    expect(summary.totalAssistantTurnCount).toBe(4);
    expect(summary.measuredTurnCount).toBe(3);
    expect(summary.unmeasuredTurnCount).toBe(1);
    expect(summary.inputTokens).toBe(1700); // 1000 + 200 + 500
    expect(summary.cachedInputTokens).toBe(16500); // 4000 + 8000 + 4500
    expect(summary.cacheCreationInputTokens).toBe(1800);
    expect(summary.uncachedInputTokens).toBe(3500); // 1700 + 1800
    expect(summary.totalInputTokens).toBe(20000); // 1700 + 16500 + 1800
    expect(summary.outputTokens).toBe(1400); // 500 + 600 + 300
    expect(summary.reasoningTokens).toBe(120);
    expect(summary.totalTokens).toBe(21400);
    expect(summary.cacheHitRate).toBeCloseTo(82.5, 4); // 16500 / 20000 * 100
    expect(summary.hasExactCost).toBe(true);
    expect(summary.hasEstimatedCost).toBe(true);
    expect(summary.hasLiveUsage).toBe(true);

    // Recent turns capped at 2, ordered newest-first with 1-based assistant turn indices
    expect(summary.recentTurns).toHaveLength(2);
    expect(summary.recentTurns[0]?.messageId).toBe("a4");
    expect(summary.recentTurns[0]?.turnIndex).toBe(4);
    expect(summary.recentTurns[0]?.isLive).toBe(true);
    expect(summary.recentTurns[1]?.messageId).toBe("a3");
    expect(summary.recentTurns[1]?.turnIndex).toBe(3);
    expect(summary.recentTurns[1]?.cacheHitRate).toBeCloseTo(80, 4);

    // Compact summary matches
    const compact = toCompactChatSessionUsage(summary);
    expect(compact.totalTokens).toBe(21400);
    expect(compact.cacheHitRate).toBeCloseTo(82.5, 4);
    expect(compact.hasLiveUsage).toBe(true);

    // Sanitizing messages for persistence strips stale isLive while preserving token counts
    const sanitized = sanitizeChatMessages(messages);
    expect(sanitized[4]?.usage?.isLive).toBeUndefined();
    expect(sanitized[4]?.usage?.totalTokens).toBe(5300);
  });

  it("handles empty chats, output-only turns, and malformed persisted usage safely", () => {
    const emptySummary = summarizeChatSessionUsage([]);
    expect(emptySummary.measuredTurnCount).toBe(0);
    expect(emptySummary.totalAssistantTurnCount).toBe(0);
    expect(emptySummary.totalTokens).toBe(0);
    expect(emptySummary.cacheHitRate).toBeNull();
    expect(emptySummary.recentTurns).toEqual([]);

    // Output-only turn (0 input tokens) -> cacheHitRate must be null (no divide-by-zero)
    const outputOnly = buildChatMessageUsage({
      provider: "codex",
      tokens: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 250 },
    });
    expect(outputOnly).not.toBeNull();
    expect(outputOnly!.totalInputTokens).toBe(0);
    expect(outputOnly!.totalTokens).toBe(250);
    expect(outputOnly!.cacheHitRate).toBeNull();

    // Malformed / zero persisted usage normalizes safely to undefined
    expect(normalizeChatMessageUsage(null)).toBeUndefined();
    expect(normalizeChatMessageUsage({ inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 })).toBeUndefined();
    expect(normalizeChatMessageUsage("bad")).toBeUndefined();
  });
});

describe("Backend per-chat usage streaming, session isolation, persistence & reconciliation", () => {
  it("tracks live + finalized per-chat usage across Codex, AGY, and Claude, isolates per chat session, and persists across reload", async () => {
    const dataDir = makeTempDir("conductor-chat-usage-");
    const store = new StateStore(dataDir);

    let agySessionUpdateHandler: ((ev: AgyAcpSessionUpdate) => void) | null = null;
    const fakeAgyClient = {
      isAvailable: () => true,
      isConnected: () => true,
      start: async () => {},
      onSessionUpdate: (fn: (ev: AgyAcpSessionUpdate) => void) => {
        agySessionUpdateHandler = fn;
        return () => {};
      },
      onDisconnect: () => () => {},
      stop: () => {},
      cancelSession: vi.fn(),
      closeSession: async () => {},
      newSession: async () => ({
        sessionId: "agy-sess-1",
        availableModels: [],
        currentModelId: "gemini-4-neon-high",
        currentThoughtLevel: null,
      }),
      prompt: async () => ({
        stopReason: "end_turn",
        normalizedUsage: {
          inputTokens: 1000,
          cachedInputTokens: 9000,
          cacheCreationInputTokens: 0,
          outputTokens: 600,
          reasoningTokens: 100,
          model: "gemini-4-neon-high",
        },
      }),
    } as unknown as AgyAcpClient;

    let claudeLiveCb: CliTurnCallbacks | null = null;
    const controller = trackController(
      new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        agyOrchestratorClient: fakeAgyClient,
        claudeOrchestratorRunner: (_opts, callbacks: CliTurnCallbacks): RunningCliTurn => {
          claudeLiveCb = callbacks;
          return { cancel: vi.fn(), waitForExit: async () => {} };
        },
      }),
    );

    const internals = controller as unknown as {
      isConnected: boolean;
      chatModel: string | null;
      providers: AppSnapshot["providers"];
      messages: ChatMessage[];
      responderLanes: Array<{
        threadId: string;
        activeTurnId: string | null;
        activeAssistantMessageId: string | null;
        activeModel?: string | null;
      }>;
      agyResponderLanes: Array<{
        sessionId: string;
        activeAssistantMessageId: string | null;
        currentModel: string | null;
        currentEffort: string | null;
        cancelled: boolean;
        hasStreamedText: boolean;
        syncPromise: Promise<void> | null;
        pendingTools: Map<string, string>;
      }>;
      handleOrchestratorNotification: (n: CodexNotification) => void;
      dispatchClaudeOrchestratorTurn: (args: {
        chatSessionId: string;
        assistantMessageId: string;
        buildPrompt: () => {
          prompt: string;
          projectsHash: string;
          projectsInjected: boolean;
          injectedTranscriptCount: number;
          tasksInjectedCount: number;
        };
        imagePaths: string[];
        hadOtherActive: boolean;
        sentAtMs: number;
      }) => void;
      syncActiveChatSession: (touch?: boolean) => void;
      persist: () => void;
    };

    internals.isConnected = true;
    internals.chatModel = "gpt-5.4";
    internals.providers = {
      codex: { id: "codex", label: "Codex", available: true, detail: "ok", models: [] },
      agy: { id: "agy", label: "AGY", available: true, detail: "ok", models: [] },
      claude: { id: "claude", label: "Claude", available: true, detail: "ok", models: [] },
    };

    const session1Id = controller.getSnapshot().activeChatSessionId;

    // Seed an active streaming assistant message for Codex in session 1
    internals.messages = [
      {
        id: "u-1",
        role: "user",
        text: "Hello Codex",
        attachments: [],
        toolChips: [],
        isStreaming: false,
        createdAt: "2026-12-01T10:00:00.000Z",
      },
      makeAssistantMessage("a-codex-1", {
        provider: "codex",
        isStreaming: true,
        text: "",
        createdAt: "2026-12-01T10:00:01.000Z",
      }),
    ];
    internals.syncActiveChatSession(true);
    internals.responderLanes = [
      {
        threadId: "thr-chat-1",
        activeTurnId: "turn-1",
        activeAssistantMessageId: "a-codex-1",
        activeModel: "gpt-5.4",
      },
    ];

    // 1. Mid-turn Codex live token usage update
    internals.handleOrchestratorNotification({
      method: "thread/tokenUsage/updated",
      threadId: "thr-chat-1",
      turnId: "turn-1",
      itemId: null,
      params: {
        threadId: "thr-chat-1",
        tokenUsage: {
          total: { inputTokens: 10000, cachedInputTokens: 8000, outputTokens: 500 },
          last: { inputTokens: 10000, cachedInputTokens: 8000, outputTokens: 500 },
        },
      },
    });

    const liveSnap = controller.getSnapshot();
    expect(liveSnap.activeChatUsage?.hasLiveUsage).toBe(true);
    expect(liveSnap.activeChatUsage?.totalTokens).toBe(10500);
    expect(liveSnap.activeChatUsage?.cacheHitRate).toBeCloseTo(80, 4);

    // 2. Final Codex turn/completed with additional tokens
    internals.handleOrchestratorNotification({
      method: "turn/completed",
      threadId: "thr-chat-1",
      turnId: "turn-1",
      itemId: null,
      params: {
        threadId: "thr-chat-1",
        tokenUsage: {
          total: { inputTokens: 12000, cachedInputTokens: 9600, outputTokens: 800 },
        },
        turn: { id: "turn-1", status: "completed" },
      },
    });

    const afterCodexSnap = controller.getSnapshot();
    expect(afterCodexSnap.activeChatUsage?.hasLiveUsage).toBe(false);
    expect(afterCodexSnap.activeChatUsage?.measuredTurnCount).toBe(1);
    expect(afterCodexSnap.activeChatUsage?.totalInputTokens).toBe(12000);
    expect(afterCodexSnap.activeChatUsage?.cachedInputTokens).toBe(9600);
    expect(afterCodexSnap.activeChatUsage?.outputTokens).toBe(800);
    expect(afterCodexSnap.activeChatUsage?.totalTokens).toBe(12800);
    expect(afterCodexSnap.activeChatUsage?.cacheHitRate).toBeCloseTo(80, 4);
    expect(afterCodexSnap.usageRecords?.[0]?.chatSessionId).toBe(session1Id);
    expect(afterCodexSnap.usageRecords?.[0]?.messageId).toBe("a-codex-1");

    // 3. AGY live session usage_update in the same chat session
    internals.messages = [
      ...internals.messages,
      makeAssistantMessage("a-agy-1", {
        provider: "agy",
        isStreaming: true,
        text: "AGY reply",
        createdAt: "2026-12-01T10:01:00.000Z",
      }),
    ];
    internals.syncActiveChatSession(true);
    internals.agyResponderLanes = [
      {
        sessionId: "agy-sess-live",
        activeAssistantMessageId: "a-agy-1",
        currentModel: "gemini-4-neon-high",
        currentEffort: null,
        cancelled: false,
        hasStreamedText: true,
        syncPromise: null,
        pendingTools: new Map(),
      },
    ];
    expect(agySessionUpdateHandler).not.toBeNull();
    agySessionUpdateHandler!({
      sessionId: "agy-sess-live",
      updateType: "usage_update",
      raw: {
        sessionUpdate: "usage_update",
        usage: {
          inputTokens: 4000,
          cachedReadTokens: 3600,
          outputTokens: 200,
          totalTokens: 4200,
        },
      },
    });
    const afterAgyLiveSnap = controller.getSnapshot();
    expect(afterAgyLiveSnap.activeChatUsage?.measuredTurnCount).toBe(2);
    expect(afterAgyLiveSnap.activeChatUsage?.hasLiveUsage).toBe(true);
    expect(afterAgyLiveSnap.activeChatUsage?.totalTokens).toBe(12800 + 4200);

    // 4. Claude live + finalized turn in same chat session
    internals.messages = [
      ...internals.messages,
      makeAssistantMessage("a-claude-1", {
        provider: "claude",
        isStreaming: true,
        text: "",
        createdAt: "2026-12-01T10:02:00.000Z",
      }),
    ];
    internals.syncActiveChatSession(true);
    internals.dispatchClaudeOrchestratorTurn({
      chatSessionId: session1Id,
      assistantMessageId: "a-claude-1",
      buildPrompt: () => ({
        prompt: "hi",
        projectsHash: "h",
        projectsInjected: false,
        injectedTranscriptCount: 0,
        tasksInjectedCount: 0,
      }),
      imagePaths: [],
      hadOtherActive: false,
      sentAtMs: Date.now(),
    });
    expect(claudeLiveCb).not.toBeNull();
    claudeLiveCb!.onUsageUpdate?.({
      inputTokens: 100,
      cachedInputTokens: 900,
      cacheCreationInputTokens: 0,
      outputTokens: 50,
      reasoningTokens: 0,
      model: "claude-sonnet-4-5",
    });
    expect(controller.getSnapshot().messages.find((m) => m.id === "a-claude-1")?.usage?.isLive).toBe(
      true,
    );
    claudeLiveCb!.onComplete?.({
      ok: true,
      finalText: "Claude done",
      usage: {
        inputTokens: 200,
        cachedInputTokens: 3800,
        cacheCreationInputTokens: 0,
        outputTokens: 200,
        reasoningTokens: 0,
        costUsd: 0.015,
        model: "claude-sonnet-4-5",
      },
    });
    const afterClaudeSnap = controller.getSnapshot();
    expect(afterClaudeSnap.messages.find((m) => m.id === "a-claude-1")?.usage?.isLive).toBeUndefined();
    expect(afterClaudeSnap.activeChatUsage?.measuredTurnCount).toBe(3);

    // 5. Starting a fresh chat session isolates activeChatUsage to 0, while keeping session 1's summary
    await controller.startFreshChat();
    const freshSnap = controller.getSnapshot();
    expect(freshSnap.activeChatSessionId).not.toBe(session1Id);
    expect(freshSnap.activeChatUsage?.measuredTurnCount).toBe(0);
    expect(freshSnap.activeChatUsage?.totalTokens).toBe(0);
    expect(freshSnap.activeChatUsage?.cacheHitRate).toBeNull();
    const session1Summary = freshSnap.chatSessions.find((s) => s.id === session1Id);
    expect(session1Summary?.usageSummary?.measuredTurnCount).toBe(3);
    expect(session1Summary?.usageSummary?.totalTokens).toBeGreaterThan(20000);

    // 6. Reloading from disk preserves session 1's per-chat usage
    const reloaded = trackController(
      new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
      }),
    );
    await reloaded.selectChatSession(session1Id);
    const reloadedSnap = reloaded.getSnapshot();
    expect(reloadedSnap.activeChatUsage?.measuredTurnCount).toBe(3);
    expect(reloadedSnap.activeChatUsage?.hasLiveUsage).toBe(false);
    expect(reloadedSnap.activeChatUsage?.totalInputTokens).toBe(20000); // 12000 + 4000 + 4000
    expect(reloadedSnap.activeChatUsage?.cachedInputTokens).toBe(17000); // 9600 + 3600 + 3800
    expect(reloadedSnap.activeChatUsage?.cacheHitRate).toBeCloseTo(85, 4);
  });

  it("preserves message usage in mergePersistedStates and reconciles activeChatUsage in reconcileAppSnapshot", () => {
    const baseMsg = makeAssistantMessage("m-1", { text: "Same text" });
    const withUsage = makeAssistantMessage("m-1", {
      text: "Same text",
      usage: buildChatMessageUsage({
        provider: "codex",
        model: "gpt-5.4",
        tokens: { inputTokens: 1000, cachedInputTokens: 3000, outputTokens: 200 },
      })!,
    });

    const diskState: PersistedState = {
      projects: [],
      scanRoots: [],
      tasks: [],
      messages: [baseMsg],
      chatSessions: [
        {
          id: "s-1",
          title: "Chat",
          preview: "Same text",
          messages: [baseMsg],
          createdAt: "2026-12-01T10:00:00.000Z",
          updatedAt: "2026-12-01T10:00:00.000Z",
        },
      ],
      activeChatSessionId: "s-1",
      browserTabs: [],
      activeBrowserTabId: null,
      showTaskSidebar: true,
      showBrowserPane: false,
      chatModel: null,
      chatEffort: null,
      workerModel: null,
      workerEffort: null,
    };
    const incomingState: PersistedState = {
      ...diskState,
      messages: [withUsage],
      chatSessions: [
        {
          ...diskState.chatSessions![0]!,
          messages: [withUsage],
        },
      ],
    };

    const merged = mergePersistedStates(diskState, incomingState, { preferDiskScalars: true });
    expect(merged.chatSessions?.[0]?.messages[0]?.usage?.totalTokens).toBe(4200);
    expect(merged.chatSessions?.[0]?.usageSummary?.cacheHitRate).toBeCloseTo(75, 4);

    // reconcileAppSnapshot preserves reference when unchanged and updates when activeChatUsage changes
    const snap1 = makeMinimalSnapshot({
      messages: [withUsage],
      activeChatUsage: summarizeChatSessionUsage([withUsage]),
    });
    const snap1Clone = structuredClone(snap1);
    expect(reconcileAppSnapshot(snap1, snap1Clone)).toBe(snap1);

    const updatedUsageMsg = makeAssistantMessage("m-1", {
      text: "Same text",
      usage: buildChatMessageUsage({
        provider: "codex",
        model: "gpt-5.4",
        tokens: { inputTokens: 1000, cachedInputTokens: 7000, outputTokens: 400 },
      })!,
    });
    const snap2 = makeMinimalSnapshot({
      messages: [updatedUsageMsg],
      activeChatUsage: summarizeChatSessionUsage([updatedUsageMsg]),
    });
    const reconciled = reconcileAppSnapshot(snap1, snap2);
    expect(reconciled).not.toBe(snap1);
    expect(reconciled.activeChatUsage?.totalTokens).toBe(8400);
    expect(reconciled.activeChatUsage?.cacheHitRate).toBeCloseTo(87.5, 4);
  });
});

describe("Per-chat usage UI (ChatUsageIndicator, UnifiedChat, ChatHistoryMenu)", () => {
  const richMessages: ChatMessage[] = [
    makeAssistantMessage("legacy-1", {
      provider: "codex",
      createdAt: "2026-12-01T09:50:00.000Z",
    }),
    makeAssistantMessage("turn-2", {
      provider: "codex",
      createdAt: "2026-12-01T10:00:00.000Z",
      usage: buildChatMessageUsage({
        provider: "codex",
        model: "gpt-5.4",
        tokens: {
          inputTokens: 12000,
          cachedInputTokens: 68000,
          outputTokens: 4500,
          reasoningTokens: 1200,
        },
      })!,
    }),
    makeAssistantMessage("turn-3", {
      provider: "claude",
      createdAt: "2026-12-01T10:05:00.000Z",
      usage: buildChatMessageUsage({
        provider: "claude",
        model: "claude-sonnet-4-5",
        tokens: {
          inputTokens: 4000,
          cachedInputTokens: 32000,
          cacheCreationInputTokens: 2000,
          outputTokens: 2000,
        },
        exactCostUsd: 0.084,
      })!,
    }),
  ];

  it("renders compact indicator and detailed popover with cumulative breakdown and recent turns (JA & EN)", () => {
    const summary = summarizeChatSessionUsage(richMessages);
    // Total input = 12000+68000 + 4000+32000+2000 = 118,000; cached = 100,000 => 84.7%; output = 6,500; total = 124,500
    expect(summary.totalTokens).toBe(124500);
    expect(summary.cacheHitRate).toBeCloseTo(84.745, 2);

    const htmlJa = renderToStaticMarkup(
      <ChatUsageIndicator usage={summary} locale="ja" defaultOpen={true} onOpenUsage={vi.fn()} />,
    );
    expect(htmlJa).toContain('data-testid="chat-usage-indicator-btn"');
    expect(htmlJa).toContain("whitespace-nowrap");
    expect(htmlJa).toContain("shrink-0");
    expect(htmlJa).toContain("125K tok");
    expect(htmlJa).toContain("Cache 85%");
    expect(htmlJa).toContain('data-testid="chat-usage-popover"');
    expect(htmlJa).toContain("84.7%");
    expect(htmlJa).toContain("2 ターン");
    expect(htmlJa).toContain("未計測 1");
    expect(htmlJa).toContain("124,500");
    expect(htmlJa).toContain('data-testid="chat-usage-detail-cached"');
    expect(htmlJa).toContain('data-testid="chat-usage-detail-uncached"');
    expect(htmlJa).toContain('data-testid="chat-usage-detail-cache-write"');
    expect(htmlJa).toContain('data-testid="chat-usage-detail-reasoning"');
    expect(htmlJa).toContain('data-testid="chat-usage-turn-3"');
    expect(htmlJa).toContain('data-testid="chat-usage-turn-2"');
    expect(htmlJa).toContain("全体の使用量を開く");

    const htmlEn = renderToStaticMarkup(
      <ChatUsageIndicator usage={summary} locale="en" defaultOpen={true} onOpenUsage={vi.fn()} />,
    );
    expect(htmlEn).toContain("Chat Usage");
    expect(htmlEn).toContain("Cache Hit Rate");
    expect(htmlEn).toContain("2 turns");
    expect(htmlEn).toContain("1 unmeasured");
    expect(htmlEn).toContain("Recent Turns");
    expect(htmlEn).toContain("Open Full Usage");
  });

  it("renders safe fallback (—) for empty chats and legacy unmeasured chats", () => {
    const emptyUsage = summarizeChatSessionUsage([]);
    const emptyHtml = renderToStaticMarkup(
      <ChatUsageIndicator usage={emptyUsage} locale="ja" defaultOpen={true} />,
    );
    expect(emptyHtml).toContain("— tok");
    expect(emptyHtml).toContain("Cache —");
    expect(emptyHtml).toContain('data-testid="chat-usage-empty-state"');
    expect(emptyHtml).toContain("まだ応答がありません");

    const legacyUsage = summarizeChatSessionUsage([
      makeAssistantMessage("old-1"),
      makeAssistantMessage("old-2"),
    ]);
    const legacyHtml = renderToStaticMarkup(
      <ChatUsageIndicator usage={legacyUsage} locale="ja" defaultOpen={true} />,
    );
    expect(legacyHtml).toContain("— tok");
    expect(legacyHtml).toContain("Cache —");
    expect(legacyHtml).toContain("使用量未対応の応答のみ (2 ターン)");
  });

  it("wires activeChatUsage into UnifiedChat composer and per-session compact usage into ChatHistoryMenu", () => {
    const summary = summarizeChatSessionUsage(richMessages);
    const compact = toCompactChatSessionUsage(summary);
    const snapshot = makeMinimalSnapshot({
      messages: richMessages,
      activeChatUsage: summary,
      chatSessions: [
        {
          id: "sess-1",
          title: "Token Analysis Chat",
          preview: "Reply",
          messageCount: richMessages.length,
          createdAt: "2026-12-01T09:50:00.000Z",
          updatedAt: "2026-12-01T10:05:00.000Z",
          provider: "claude",
          usageSummary: compact,
        },
      ],
    });

    const chatHtml = renderToStaticMarkup(
      <UnifiedChat
        snapshot={snapshot}
        composerText=""
        attachments={[]}
        onRemoveAttachment={vi.fn()}
        onAddAttachment={vi.fn()}
        onSend={vi.fn()}
        onStopMessage={vi.fn()}
        onStopAll={vi.fn()}
        onNewChat={vi.fn()}
        onSelectChatSession={vi.fn()}
        onDeleteChatSession={vi.fn()}
        onToggleSidebar={vi.fn()}
        onToggleBrowser={vi.fn()}
        onAddProject={vi.fn()}
        onOpenUrl={vi.fn()}
        onOpenMarkdownFile={vi.fn()}
        onOpenTask={vi.fn()}
        onPickLocalImages={vi.fn()}
        onPasteImage={vi.fn()}
        onReconnect={vi.fn()}
        onDismissError={vi.fn()}
        onSetChatProvider={vi.fn()}
        onSetWorkerProvider={vi.fn()}
        onSetChatModel={vi.fn()}
        onSetWorkerModel={vi.fn()}
        onOpenUsage={vi.fn()}
      />,
    );
    expect(chatHtml).toContain('data-testid="chat-usage-indicator-btn"');
    expect(chatHtml).toContain("125K tok");
    expect(chatHtml).toContain("Cache 85%");

    const historyHtml = renderToStaticMarkup(
      <ChatSessionControls
        sessions={snapshot.chatSessions}
        activeSessionId="sess-1"
        activeMessageCount={richMessages.length}
        activeResponderCount={0}
        locale="ja"
        defaultHistoryOpen={true}
        onSelectSession={vi.fn()}
        onNewChat={vi.fn()}
        onDeleteSession={vi.fn()}
      />,
    );
    expect(historyHtml).toContain('data-testid="chat-history-usage-sess-1"');
    expect(historyHtml).toContain("125K tok");
    expect(historyHtml).toContain("85%");
  });
});
