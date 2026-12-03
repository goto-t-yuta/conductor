import type {
  AgentProvider,
  ChatMessage,
  ChatSession,
  ProviderQuotaSnapshot,
  ProviderQuotasMap,
  ProviderQuotaWindow,
  TokenUsage,
  UsageRecord,
  UsageSource,
} from "../../shared/types.js";
import {
  appendUsageRecord,
  createUsageRecord,
  mergeProviderQuotaSnapshot,
  summarizeChatSessionUsage,
  type ChatSessionUsageSummary,
  type NormalizedRawUsage,
} from "../../shared/usage.js";
import type { CodexExtractedTokenUsage } from "../codex-client.js";

export const MAX_CODEX_THREAD_USAGE_CACHE_SIZE = 200;

export interface RecordTurnUsageInput {
  source: UsageSource;
  provider: AgentProvider;
  model?: string | null;
  projectName?: string | null;
  taskId?: string | null;
  subagentId?: string | null;
  chatSessionId?: string | null;
  messageId?: string | null;
  tokens: TokenUsage;
  exactCostUsd?: number | null;
}

export class ActiveChatUsageMemo {
  private cachedMessages: readonly ChatMessage[] | null = null;
  private cachedSummary: ChatSessionUsageSummary | null = null;

  public get(messages: readonly ChatMessage[]): ChatSessionUsageSummary {
    if (this.cachedSummary && this.cachedMessages === messages) {
      return this.cachedSummary;
    }
    const summary = summarizeChatSessionUsage(messages);
    this.cachedMessages = messages;
    this.cachedSummary = summary;
    return summary;
  }

  public clear(): void {
    this.cachedMessages = null;
    this.cachedSummary = null;
  }
}

export function findChatSessionIdForMessageOp(
  messageId: string | null,
  activeChatSessionId: string,
  messages: readonly ChatMessage[],
  chatSessions: readonly ChatSession[],
): string | null {
  if (!messageId) return activeChatSessionId || null;
  if (messages.some((m) => m.id === messageId)) {
    return activeChatSessionId || null;
  }
  for (const session of chatSessions) {
    if (session.messages.some((m) => m.id === messageId)) {
      return session.id;
    }
  }
  return activeChatSessionId || null;
}

export function inferChatProjectNameOp(
  assistantMessageId: string | null,
  messages: readonly ChatMessage[],
): string | null {
  if (!assistantMessageId) return null;
  const msg = messages.find((m) => m.id === assistantMessageId);
  if (!msg) return null;
  const names = new Set<string>();
  for (const ref of msg.inferredMentions ?? []) {
    if (ref.projectName) names.add(ref.projectName);
  }
  if (names.size === 0 && msg.replyToMessageId) {
    const userMsg = messages.find((m) => m.id === msg.replyToMessageId);
    for (const ref of userMsg?.mentions ?? []) {
      if (ref.projectName) names.add(ref.projectName);
    }
  }
  if (names.size === 1) {
    return [...names][0]!;
  }
  return null;
}

export function recordTurnUsageOp(
  usageRecords: readonly UsageRecord[],
  input: RecordTurnUsageInput,
): { nextUsageRecords: UsageRecord[]; recorded: boolean } {
  const rec = createUsageRecord(input);
  if (!rec) {
    return { nextUsageRecords: usageRecords as UsageRecord[], recorded: false };
  }
  return {
    nextUsageRecords: appendUsageRecord(usageRecords, rec),
    recorded: true,
  };
}

export function accumulateCodexUsageOp(
  codexThreadLastTotalUsage: Map<string, NormalizedRawUsage>,
  threadId: string,
  currentPending: TokenUsage | null | undefined,
  extracted: CodexExtractedTokenUsage,
): TokenUsage | null {
  let delta: TokenUsage | null = null;

  if (extracted.total) {
    const prevTotal = codexThreadLastTotalUsage.get(threadId);
    if (prevTotal) {
      delta = {
        inputTokens: Math.max(0, extracted.total.inputTokens - prevTotal.inputTokens),
        cachedInputTokens: Math.max(
          0,
          extracted.total.cachedInputTokens - prevTotal.cachedInputTokens,
        ),
        cacheCreationInputTokens: Math.max(
          0,
          extracted.total.cacheCreationInputTokens - prevTotal.cacheCreationInputTokens,
        ),
        outputTokens: Math.max(0, extracted.total.outputTokens - prevTotal.outputTokens),
        reasoningTokens: Math.max(0, extracted.total.reasoningTokens - prevTotal.reasoningTokens),
      };
    } else {
      delta = extracted.last ?? extracted.total;
    }
    codexThreadLastTotalUsage.set(threadId, extracted.total);
    if (codexThreadLastTotalUsage.size > MAX_CODEX_THREAD_USAGE_CACHE_SIZE) {
      const oldestKey = codexThreadLastTotalUsage.keys().next().value;
      if (oldestKey) codexThreadLastTotalUsage.delete(oldestKey);
    }
  } else if (extracted.last) {
    delta = extracted.last;
  } else if (extracted.direct && !currentPending) {
    delta = extracted.direct;
  }

  if (!delta) return currentPending ?? null;

  const deltaTotal =
    delta.inputTokens +
    delta.cachedInputTokens +
    (delta.cacheCreationInputTokens ?? 0) +
    delta.outputTokens;
  if (deltaTotal === 0) return currentPending ?? null;

  if (!currentPending) {
    return {
      inputTokens: delta.inputTokens,
      cachedInputTokens: delta.cachedInputTokens,
      ...(delta.cacheCreationInputTokens
        ? { cacheCreationInputTokens: delta.cacheCreationInputTokens }
        : {}),
      outputTokens: delta.outputTokens,
      ...(delta.reasoningTokens ? { reasoningTokens: delta.reasoningTokens } : {}),
    };
  }

  const cacheCreate =
    (currentPending.cacheCreationInputTokens ?? 0) + (delta.cacheCreationInputTokens ?? 0);
  const reasoning = (currentPending.reasoningTokens ?? 0) + (delta.reasoningTokens ?? 0);
  return {
    inputTokens: currentPending.inputTokens + delta.inputTokens,
    cachedInputTokens: currentPending.cachedInputTokens + delta.cachedInputTokens,
    ...(cacheCreate > 0 ? { cacheCreationInputTokens: cacheCreate } : {}),
    outputTokens: currentPending.outputTokens + delta.outputTokens,
    ...(reasoning > 0 ? { reasoningTokens: reasoning } : {}),
  };
}

export function mergeProviderQuotasOp(
  providerQuotas: ProviderQuotasMap,
  snapshot: ProviderQuotaSnapshot,
): ProviderQuotasMap {
  const prev = providerQuotas[snapshot.provider];
  const merged = mergeProviderQuotaSnapshot(prev, snapshot);
  return {
    ...providerQuotas,
    [snapshot.provider]: merged,
  };
}

export function createClaudeRateLimitQuotaSnapshot(
  window: ProviderQuotaWindow,
  nowIso: string,
): ProviderQuotaSnapshot {
  return {
    provider: "claude",
    status: "live",
    windows: [window],
    updatedAt: nowIso,
  };
}
