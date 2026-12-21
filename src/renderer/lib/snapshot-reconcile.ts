import type {
  AgentProvider,
  AgentTask,
  AppSnapshot,
  AppSnapshotDelta,
  BrowserTab,
  ChatAttachment,
  ChatMessage,
  ChatMessageMentionRef,
  ChatMessageUsage,
  ChatSessionSummary,
  ChatSessionUsageCompact,
  ChatSessionUsageSummary,
  ChatTurnUsageEntry,
  InboxItem,
  ModelOption,
  Project,
  ProviderQuotaSnapshot,
  ProviderQuotasMap,
  ProviderStatus,
  RemoteAccessStatus,
  ScheduledJob,
  SubagentGuardrailConfig,
  TailnetDiscoveredPeer,
  TailnetNodeView,
  TailnetStateSnapshot,
  TaskPendingUserAction,
  TaskSubagentRun,
  TaskSubagentSummaryCounts,
  ToolActivityChip,
  UsageBudgetSettings,
  UsageRecord,
  WorkerActivityEntry,
  WorkerProgressEntry,
} from "../../shared/types.js";

function areStringArraysEqual(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function areAttachmentsEqual(
  a: readonly ChatAttachment[] | undefined,
  b: readonly ChatAttachment[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return (a?.length ?? 0) === (b?.length ?? 0);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.kind !== y.kind ||
      x.label !== y.label ||
      x.imagePath !== y.imagePath ||
      x.imageDataUrl !== y.imageDataUrl ||
      x.url !== y.url ||
      x.metadataText !== y.metadataText ||
      x.inboxItemId !== y.inboxItemId ||
      x.inboxSource !== y.inboxSource ||
      x.inboxPriority !== y.inboxPriority
    ) {
      return false;
    }
  }
  return true;
}

function areToolChipsEqual(
  a: readonly ToolActivityChip[] | undefined,
  b: readonly ToolActivityChip[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return (a?.length ?? 0) === (b?.length ?? 0);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.toolName !== y.toolName ||
      x.label !== y.label ||
      x.detail !== y.detail ||
      x.isCompleted !== y.isCompleted ||
      x.isError !== y.isError
    ) {
      return false;
    }
  }
  return true;
}

function areMentionRefsEqual(
  a: readonly ChatMessageMentionRef[] | undefined,
  b: readonly ChatMessageMentionRef[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (
      x.kind !== y.kind ||
      x.projectId !== y.projectId ||
      x.projectName !== y.projectName ||
      x.projectPath !== y.projectPath ||
      x.projectColorHex !== y.projectColorHex
    ) {
      return false;
    }
    if (x.kind === "task" && y.kind === "task") {
      if (
        x.taskId !== y.taskId ||
        x.taskNumber !== y.taskNumber ||
        x.taskTitle !== y.taskTitle ||
        x.taskStatus !== y.taskStatus
      ) {
        return false;
      }
    }
  }
  return true;
}

function areChatMessageUsageEqual(
  a: ChatMessageUsage | undefined,
  b: ChatMessageUsage | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.model === b.model &&
    a.inputTokens === b.inputTokens &&
    a.cachedInputTokens === b.cachedInputTokens &&
    a.cacheCreationInputTokens === b.cacheCreationInputTokens &&
    a.outputTokens === b.outputTokens &&
    a.reasoningTokens === b.reasoningTokens &&
    a.totalInputTokens === b.totalInputTokens &&
    a.totalTokens === b.totalTokens &&
    a.cacheHitRate === b.cacheHitRate &&
    a.costUsd === b.costUsd &&
    a.isEstimated === b.isEstimated &&
    a.isLive === b.isLive
  );
}

function areChatSessionUsageCompactEqual(
  a: ChatSessionUsageCompact | undefined,
  b: ChatSessionUsageCompact | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.measuredTurnCount === b.measuredTurnCount &&
    a.totalAssistantTurnCount === b.totalAssistantTurnCount &&
    a.totalInputTokens === b.totalInputTokens &&
    a.cachedInputTokens === b.cachedInputTokens &&
    a.outputTokens === b.outputTokens &&
    a.totalTokens === b.totalTokens &&
    a.cacheHitRate === b.cacheHitRate &&
    a.hasLiveUsage === b.hasLiveUsage
  );
}

function areChatTurnUsageEntriesEqual(
  a: readonly ChatTurnUsageEntry[],
  b: readonly ChatTurnUsageEntry[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (
      x.messageId !== y.messageId ||
      x.turnIndex !== y.turnIndex ||
      x.createdAt !== y.createdAt ||
      x.provider !== y.provider ||
      x.model !== y.model ||
      x.inputTokens !== y.inputTokens ||
      x.cachedInputTokens !== y.cachedInputTokens ||
      x.cacheCreationInputTokens !== y.cacheCreationInputTokens ||
      x.uncachedInputTokens !== y.uncachedInputTokens ||
      x.totalInputTokens !== y.totalInputTokens ||
      x.outputTokens !== y.outputTokens ||
      x.reasoningTokens !== y.reasoningTokens ||
      x.totalTokens !== y.totalTokens ||
      x.cacheHitRate !== y.cacheHitRate ||
      x.costUsd !== y.costUsd ||
      x.isEstimated !== y.isEstimated ||
      x.isLive !== y.isLive
    ) {
      return false;
    }
  }
  return true;
}

function areChatSessionUsageSummariesEqual(
  a: ChatSessionUsageSummary | undefined,
  b: ChatSessionUsageSummary | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.measuredTurnCount === b.measuredTurnCount &&
    a.totalAssistantTurnCount === b.totalAssistantTurnCount &&
    a.unmeasuredTurnCount === b.unmeasuredTurnCount &&
    a.inputTokens === b.inputTokens &&
    a.cachedInputTokens === b.cachedInputTokens &&
    a.cacheCreationInputTokens === b.cacheCreationInputTokens &&
    a.uncachedInputTokens === b.uncachedInputTokens &&
    a.totalInputTokens === b.totalInputTokens &&
    a.outputTokens === b.outputTokens &&
    a.reasoningTokens === b.reasoningTokens &&
    a.totalTokens === b.totalTokens &&
    a.cacheHitRate === b.cacheHitRate &&
    a.costUsd === b.costUsd &&
    a.hasEstimatedCost === b.hasEstimatedCost &&
    a.hasExactCost === b.hasExactCost &&
    a.hasLiveUsage === b.hasLiveUsage &&
    areChatTurnUsageEntriesEqual(a.recentTurns, b.recentTurns)
  );
}

export function areChatMessagesEqual(a: ChatMessage, b: ChatMessage): boolean {
  if (a === b) return true;
  return (
    a.id === b.id &&
    a.clientMessageId === b.clientMessageId &&
    a.role === b.role &&
    a.provider === b.provider &&
    a.text === b.text &&
    a.reasoningSummary === b.reasoningSummary &&
    a.relatedTaskId === b.relatedTaskId &&
    a.taskEventKind === b.taskEventKind &&
    a.replyToMessageId === b.replyToMessageId &&
    a.replyToSnippet === b.replyToSnippet &&
    a.responderThreadId === b.responderThreadId &&
    a.responderTurnId === b.responderTurnId &&
    a.isStreaming === b.isStreaming &&
    a.createdAt === b.createdAt &&
    areChatMessageUsageEqual(a.usage, b.usage) &&
    areToolChipsEqual(a.toolChips, b.toolChips) &&
    areAttachmentsEqual(a.attachments, b.attachments) &&
    areMentionRefsEqual(a.mentions, b.mentions) &&
    areMentionRefsEqual(a.inferredMentions, b.inferredMentions)
  );
}

function areActivitiesEqual(
  a: readonly WorkerActivityEntry[],
  b: readonly WorkerActivityEntry[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.kind !== y.kind ||
      x.title !== y.title ||
      x.detail !== y.detail ||
      x.timestamp !== y.timestamp ||
      x.subagentId !== y.subagentId ||
      x.subagentLabel !== y.subagentLabel
    ) {
      return false;
    }
  }
  return true;
}

function areSubagentSummaryEqual(
  a: TaskSubagentSummaryCounts | undefined,
  b: TaskSubagentSummaryCounts | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.total === b.total &&
    a.queued === b.queued &&
    a.running === b.running &&
    a.completed === b.completed &&
    a.failed === b.failed &&
    a.totalCostUsd === b.totalCostUsd &&
    a.totalTokens === b.totalTokens
  );
}

function areSubagentsEqual(
  a: readonly TaskSubagentRun[] | undefined,
  b: readonly TaskSubagentRun[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return (a?.length ?? 0) === (b?.length ?? 0);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (
      x.id !== y.id ||
      x.parentTaskId !== y.parentTaskId ||
      x.depth !== y.depth ||
      x.role !== y.role ||
      x.title !== y.title ||
      x.status !== y.status ||
      x.provider !== y.provider ||
      x.model !== y.model ||
      x.modelTier !== y.modelTier ||
      x.workspaceMode !== y.workspaceMode ||
      x.readOnly !== y.readOnly ||
      x.worktreePath !== y.worktreePath ||
      x.worktreeBranch !== y.worktreeBranch ||
      x.merged !== y.merged ||
      x.currentStep !== y.currentStep ||
      x.outputPreview !== y.outputPreview ||
      x.activityCount !== y.activityCount ||
      x.errorMessage !== y.errorMessage ||
      x.createdAt !== y.createdAt ||
      x.startedAt !== y.startedAt ||
      x.finishedAt !== y.finishedAt ||
      x.updatedAt !== y.updatedAt ||
      !areStringArraysEqual(x.ownedPaths, y.ownedPaths) ||
      !areStringArraysEqual(x.changedFiles, y.changedFiles) ||
      !areStringArraysEqual(x.violationPaths, y.violationPaths) ||
      !areActivitiesEqual(x.recentActivities, y.recentActivities)
    ) {
      return false;
    }
    if (x.usage !== y.usage) {
      if (!x.usage || !y.usage) return false;
      if (
        x.usage.inputTokens !== y.usage.inputTokens ||
        x.usage.cachedInputTokens !== y.usage.cachedInputTokens ||
        x.usage.outputTokens !== y.usage.outputTokens ||
        x.usage.costUsd !== y.usage.costUsd ||
        x.usage.isEstimated !== y.usage.isEstimated
      ) {
        return false;
      }
    }
  }
  return true;
}

function areSubagentGuardrailsEqual(
  a: SubagentGuardrailConfig | undefined,
  b: SubagentGuardrailConfig | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.enabled === b.enabled &&
    a.maxConcurrentPerTask === b.maxConcurrentPerTask &&
    a.maxConcurrentGlobal === b.maxConcurrentGlobal &&
    a.maxTotalSpawnsPerTask === b.maxTotalSpawnsPerTask &&
    a.maxNestingDepth === b.maxNestingDepth &&
    a.inactivityTimeoutMs === b.inactivityTimeoutMs &&
    a.taskBudgetSoftWarnUsd === b.taskBudgetSoftWarnUsd &&
    a.taskBudgetHardCapUsd === b.taskBudgetHardCapUsd &&
    a.taskTokenHardCap === b.taskTokenHardCap &&
    a.defaultModelTier === b.defaultModelTier
  );
}

function arePendingUserActionsEqual(
  a: TaskPendingUserAction | null | undefined,
  b: TaskPendingUserAction | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.summary === b.summary &&
    a.details === b.details &&
    a.kind === b.kind &&
    a.resumeHint === b.resumeHint &&
    a.requestedAt === b.requestedAt
  );
}

function areProgressMessagesEqual(
  a: readonly WorkerProgressEntry[] | undefined,
  b: readonly WorkerProgressEntry[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return (a?.length ?? 0) === (b?.length ?? 0);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x.id !== y.id || x.text !== y.text || x.timestamp !== y.timestamp) {
      return false;
    }
  }
  return true;
}

function areDefaultBranchSyncEqual(
  a: AgentTask["defaultBranchSync"],
  b: AgentTask["defaultBranchSync"],
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.status === b.status &&
    a.reason === b.reason &&
    a.branch === b.branch &&
    a.remote === b.remote &&
    a.remoteRef === b.remoteRef &&
    a.beforeCommit === b.beforeCommit &&
    a.afterCommit === b.afterCommit &&
    a.detail === b.detail &&
    a.syncedAt === b.syncedAt
  );
}

export function areAgentTasksEqual(a: AgentTask, b: AgentTask): boolean {
  if (a === b) return true;
  return (
    a.id === b.id &&
    a.taskNumber === b.taskNumber &&
    a.title === b.title &&
    a.summary === b.summary &&
    a.projectId === b.projectId &&
    a.projectName === b.projectName &&
    a.projectPath === b.projectPath &&
    a.status === b.status &&
    a.provider === b.provider &&
    a.autoResumeOnStartup === b.autoResumeOnStartup &&
    a.workerPrompt === b.workerPrompt &&
    a.lastWorkerPrompt === b.lastWorkerPrompt &&
    a.workerModel === b.workerModel &&
    a.workerEffort === b.workerEffort &&
    a.currentStep === b.currentStep &&
    a.workerThreadId === b.workerThreadId &&
    a.activeTurnId === b.activeTurnId &&
    a.previewURL === b.previewURL &&
    a.latestOutput === b.latestOutput &&
    a.finalReport === b.finalReport &&
    a.worktreePath === b.worktreePath &&
    a.worktreeBranch === b.worktreeBranch &&
    a.baseBranch === b.baseBranch &&
    a.baseCommit === b.baseCommit &&
    a.landBranch === b.landBranch &&
    a.landWorktreePath === b.landWorktreePath &&
    areDefaultBranchSyncEqual(a.defaultBranchSync, b.defaultBranchSync) &&
    a.landStatus === b.landStatus &&
    a.landedBranch === b.landedBranch &&
    a.landedCommit === b.landedCommit &&
    a.prUrl === b.prUrl &&
    a.landError === b.landError &&
    a.conflictParentHead === b.conflictParentHead &&
    a.conflictTargetBranch === b.conflictTargetBranch &&
    a.autoResolveConflictAttempts === b.autoResolveConflictAttempts &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt &&
    a.hasArchivedDetails === b.hasArchivedDetails &&
    a.archivedActivityCount === b.archivedActivityCount &&
    areStringArraysEqual(a.conflictFiles, b.conflictFiles) &&
    areProgressMessagesEqual(a.progressMessages, b.progressMessages) &&
    areActivitiesEqual(a.activities, b.activities) &&
    areSubagentsEqual(a.subagents, b.subagents) &&
    areSubagentSummaryEqual(a.subagentSummary, b.subagentSummary) &&
    arePendingUserActionsEqual(a.pendingUserAction, b.pendingUserAction) &&
    (a.reviewSummary === b.reviewSummary ||
      JSON.stringify(a.reviewSummary) === JSON.stringify(b.reviewSummary)) &&
    (a.reviewRounds === b.reviewRounds ||
      JSON.stringify(a.reviewRounds) === JSON.stringify(b.reviewRounds))
  );
}

export function areProjectsEqual(a: Project, b: Project): boolean {
  if (a === b) return true;
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.path === b.path &&
    a.colorHex === b.colorHex &&
    a.gitBranch === b.gitBranch &&
    a.integrationMode === b.integrationMode &&
    (a.reviewConfig === b.reviewConfig ||
      JSON.stringify(a.reviewConfig) === JSON.stringify(b.reviewConfig)) &&
    a.addedAt === b.addedAt &&
    a.lastActiveAt === b.lastActiveAt &&
    a.source === b.source
  );
}

export function areBrowserTabsEqual(a: BrowserTab, b: BrowserTab): boolean {
  if (a === b) return true;
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.url === b.url &&
    a.projectId === b.projectId &&
    a.isLoading === b.isLoading &&
    a.canGoBack === b.canGoBack &&
    a.canGoForward === b.canGoForward &&
    a.consoleErrorCount === b.consoleErrorCount &&
    a.networkErrorCount === b.networkErrorCount
  );
}

function areChatSessionSummariesEqual(a: ChatSessionSummary, b: ChatSessionSummary): boolean {
  if (a === b) return true;
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.preview === b.preview &&
    a.messageCount === b.messageCount &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt &&
    a.provider === b.provider &&
    areChatSessionUsageCompactEqual(a.usageSummary, b.usageSummary)
  );
}

function areModelOptionsEqual(a: ModelOption, b: ModelOption): boolean {
  if (a === b) return true;
  return (
    a.id === b.id &&
    a.model === b.model &&
    a.displayName === b.displayName &&
    a.description === b.description &&
    a.defaultEffort === b.defaultEffort &&
    a.isDefault === b.isDefault &&
    areStringArraysEqual(a.supportedEfforts, b.supportedEfforts)
  );
}

function areUsageRecordsEqual(a: UsageRecord, b: UsageRecord): boolean {
  if (a === b) return true;
  return (
    a.id === b.id &&
    a.timestamp === b.timestamp &&
    a.provider === b.provider &&
    a.model === b.model &&
    a.source === b.source &&
    a.projectName === b.projectName &&
    a.taskId === b.taskId &&
    a.subagentId === b.subagentId &&
    a.chatSessionId === b.chatSessionId &&
    a.messageId === b.messageId &&
    a.inputTokens === b.inputTokens &&
    a.cachedInputTokens === b.cachedInputTokens &&
    a.cacheCreationInputTokens === b.cacheCreationInputTokens &&
    a.outputTokens === b.outputTokens &&
    a.reasoningTokens === b.reasoningTokens &&
    a.costUsd === b.costUsd &&
    a.isEstimated === b.isEstimated &&
    a.turnCount === b.turnCount
  );
}

function areUsageBudgetsEqual(
  a: UsageBudgetSettings | undefined,
  b: UsageBudgetSettings | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.weekly.unit === b.weekly.unit &&
    a.weekly.limit === b.weekly.limit &&
    a.monthly.unit === b.monthly.unit &&
    a.monthly.limit === b.monthly.limit
  );
}

function areProviderQuotaSnapshotsEqual(
  a: ProviderQuotaSnapshot | undefined,
  b: ProviderQuotaSnapshot | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.provider !== b.provider ||
    a.status !== b.status ||
    a.planType !== b.planType ||
    a.limitName !== b.limitName ||
    a.updatedAt !== b.updatedAt ||
    a.note !== b.note ||
    a.windows.length !== b.windows.length
  ) {
    return false;
  }
  if (a.credits !== b.credits) {
    if (!a.credits || !b.credits) return false;
    if (
      a.credits.hasCredits !== b.credits.hasCredits ||
      a.credits.unlimited !== b.credits.unlimited ||
      a.credits.balance !== b.credits.balance
    ) {
      return false;
    }
  }
  for (let i = 0; i < a.windows.length; i += 1) {
    const wa = a.windows[i];
    const wb = b.windows[i];
    if (
      wa.id !== wb.id ||
      wa.windowDurationMins !== wb.windowDurationMins ||
      wa.usedPercent !== wb.usedPercent ||
      wa.remainingPercent !== wb.remainingPercent ||
      wa.groupName !== wb.groupName ||
      wa.resetsAt !== wb.resetsAt
    ) {
      return false;
    }
  }
  return true;
}

function areProviderQuotasMapEqual(
  a: ProviderQuotasMap | undefined,
  b: ProviderQuotasMap | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    areProviderQuotaSnapshotsEqual(a.codex, b.codex) &&
    areProviderQuotaSnapshotsEqual(a.agy, b.agy) &&
    areProviderQuotaSnapshotsEqual(a.claude, b.claude)
  );
}

function areRemoteAccessEqual(
  a: RemoteAccessStatus | undefined,
  b: RemoteAccessStatus | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.enabled === b.enabled &&
    a.running === b.running &&
    a.port === b.port &&
    a.token === b.token &&
    a.bindHost === b.bindHost &&
    a.tailscaleIp === b.tailscaleIp &&
    a.magicDnsName === b.magicDnsName &&
    a.lanIp === b.lanIp &&
    a.url === b.url &&
    a.tailscaleUrl === b.tailscaleUrl &&
    a.magicDnsUrl === b.magicDnsUrl &&
    a.lanUrl === b.lanUrl &&
    a.connectUri === b.connectUri &&
    a.linkUri === b.linkUri &&
    a.connectedClients === b.connectedClients &&
    a.error === b.error
  );
}

function areTailnetNodeViewsEqual(a: TailnetNodeView, b: TailnetNodeView): boolean {
  if (a === b) return true;
  return (
    a.id === b.id &&
    a.label === b.label &&
    a.host === b.host &&
    a.port === b.port &&
    a.scheme === b.scheme &&
    a.baseUrl === b.baseUrl &&
    a.hostKind === b.hostKind &&
    a.isTailnetBoundary === b.isTailnetBoundary &&
    a.allowNonTailnet === b.allowNonTailnet &&
    a.hasToken === b.hasToken &&
    a.tokenMasked === b.tokenMasked &&
    a.tailscaleIp === b.tailscaleIp &&
    a.magicDnsName === b.magicDnsName &&
    a.hostname === b.hostname &&
    a.os === b.os &&
    a.addedAt === b.addedAt &&
    a.updatedAt === b.updatedAt &&
    a.lastConnectedAt === b.lastConnectedAt &&
    a.health.state === b.health.state &&
    a.health.checkedAt === b.health.checkedAt &&
    a.health.latencyMs === b.health.latencyMs &&
    a.health.service === b.health.service &&
    a.health.version === b.health.version &&
    a.health.hostname === b.health.hostname &&
    a.health.tailscaleIp === b.health.tailscaleIp &&
    a.health.magicDnsName === b.health.magicDnsName &&
    a.health.authenticated === b.health.authenticated &&
    a.health.error === b.health.error &&
    a.health.capabilities?.terminalWs === b.health.capabilities?.terminalWs &&
    a.health.capabilities?.browserProxy === b.health.capabilities?.browserProxy
  );
}

function areTailnetPeersEqual(a: TailnetDiscoveredPeer, b: TailnetDiscoveredPeer): boolean {
  if (a === b) return true;
  return (
    a.id === b.id &&
    a.hostName === b.hostName &&
    a.dnsName === b.dnsName &&
    a.tailscaleIp === b.tailscaleIp &&
    a.tailscaleIpv6 === b.tailscaleIpv6 &&
    a.os === b.os &&
    a.online === b.online &&
    a.active === b.active &&
    a.relay === b.relay &&
    a.alreadyRegistered === b.alreadyRegistered &&
    a.registeredNodeId === b.registeredNodeId
  );
}

function areTailnetStateEqual(
  a: TailnetStateSnapshot | undefined,
  b: TailnetStateSnapshot | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.activeNodeId !== b.activeNodeId ||
    a.activeNodeLabel !== b.activeNodeLabel ||
    a.activeNodeUrl !== b.activeNodeUrl ||
    a.isRemote !== b.isRemote ||
    a.connectionState !== b.connectionState ||
    a.connectionError !== b.connectionError ||
    a.localHostname !== b.localHostname ||
    a.localTailscaleIp !== b.localTailscaleIp ||
    a.localMagicDnsName !== b.localMagicDnsName ||
    a.lastDiscoveryAt !== b.lastDiscoveryAt ||
    a.nodes.length !== b.nodes.length ||
    a.discoveredPeers.length !== b.discoveredPeers.length
  ) {
    return false;
  }
  for (let i = 0; i < a.nodes.length; i += 1) {
    if (!areTailnetNodeViewsEqual(a.nodes[i], b.nodes[i])) return false;
  }
  for (let i = 0; i < a.discoveredPeers.length; i += 1) {
    if (!areTailnetPeersEqual(a.discoveredPeers[i], b.discoveredPeers[i])) return false;
  }
  return true;
}

function reconcileKeyedArray<T extends { id: string }>(
  prev: T[],
  next: T[],
  isEqual: (a: T, b: T) => boolean,
): T[] {
  if (prev === next) return prev;
  if (prev.length === 0 && next.length === 0) return prev;

  // Fast path: when prev and next have the exact same length and IDs in identical order,
  // avoid allocating Maps or result arrays unless at least one item actually changed.
  // Because `prev` is already deduplicated, exact index-by-index ID equality guarantees
  // `next` has no duplicate IDs either.
  if (prev.length === next.length) {
    let sameOrder = true;
    let result: T[] | null = null;
    for (let i = 0; i < next.length; i += 1) {
      const prevItem = prev[i];
      const nextItem = next[i];
      if (prevItem.id !== nextItem.id) {
        sameOrder = false;
        break;
      }
      if (prevItem === nextItem || isEqual(prevItem, nextItem)) {
        if (result !== null) {
          result[i] = prevItem;
        }
      } else {
        if (result === null) {
          result = prev.slice();
        }
        result[i] = nextItem;
      }
    }
    if (sameOrder) {
      return result ?? prev;
    }
  }

  // Defensively deduplicate incoming items with identical IDs (keeping the latest entry)
  // so React keys never collide or glitch in chat/task lists.
  let dedupedNext = next;
  const seenIndex = new Map<string, number>();
  let hasDuplicates = false;
  for (let i = 0; i < next.length; i += 1) {
    const id = next[i].id;
    if (seenIndex.has(id)) {
      hasDuplicates = true;
      break;
    }
    seenIndex.set(id, i);
  }
  if (hasDuplicates) {
    const lastIndexById = new Map<string, number>();
    for (let i = 0; i < next.length; i += 1) {
      lastIndexById.set(next[i].id, i);
    }
    dedupedNext = next.filter((item, idx) => lastIndexById.get(item.id) === idx);
  }

  const prevById = new Map<string, T>();
  for (const item of prev) {
    prevById.set(item.id, item);
  }

  let allSame = prev.length === dedupedNext.length;
  const result = new Array<T>(dedupedNext.length);

  for (let i = 0; i < dedupedNext.length; i += 1) {
    const nextItem = dedupedNext[i];
    const prevItem = prevById.get(nextItem.id);
    if (prevItem && isEqual(prevItem, nextItem)) {
      result[i] = prevItem;
      if (allSame && prev[i] !== prevItem) {
        allSame = false;
      }
    } else {
      result[i] = nextItem;
      allSame = false;
    }
  }

  return allSame ? prev : result;
}

function reconcileProviderStatus(prev: ProviderStatus, next: ProviderStatus): ProviderStatus {
  const models = reconcileKeyedArray(prev.models, next.models, areModelOptionsEqual);
  if (
    prev.id === next.id &&
    prev.label === next.label &&
    prev.available === next.available &&
    prev.detail === next.detail &&
    models === prev.models
  ) {
    return prev;
  }
  return models === next.models ? next : { ...next, models };
}

function reconcileProviders(
  prev: Record<AgentProvider, ProviderStatus>,
  next: Record<AgentProvider, ProviderStatus>,
): Record<AgentProvider, ProviderStatus> {
  if (prev === next) return prev;
  const codex = reconcileProviderStatus(prev.codex, next.codex);
  const agy = reconcileProviderStatus(prev.agy, next.agy);
  const claude = reconcileProviderStatus(prev.claude, next.claude);
  if (codex === prev.codex && agy === prev.agy && claude === prev.claude) {
    return prev;
  }
  return { codex, agy, claude };
}

/**
 * Reconciles an incoming IPC-deserialized `AppSnapshot` with the previous snapshot
 * via structural sharing so unchanged messages, tasks, projects, browser tabs, and
 * top-level arrays preserve referential identity (preventing unnecessary React
 * re-renders and Markdown/Mermaid re-parsing across untouched history items).
 */
function areInboxItemsEqual(a: InboxItem, b: InboxItem): boolean {
  if (a === b) return true;
  return (
    a.id === b.id &&
    a.sourceKey === b.sourceKey &&
    a.source === b.source &&
    a.title === b.title &&
    a.summary === b.summary &&
    a.priority === b.priority &&
    a.status === b.status &&
    a.sender === b.sender &&
    a.channel === b.channel &&
    a.dueAt === b.dueAt &&
    a.sourceUrl === b.sourceUrl &&
    a.suggestedPrompt === b.suggestedPrompt &&
    a.suggestedProjectId === b.suggestedProjectId &&
    a.suggestedProjectName === b.suggestedProjectName &&
    a.relatedTaskId === b.relatedTaskId &&
    a.scheduledJobId === b.scheduledJobId &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt &&
    a.lastSeenAt === b.lastSeenAt &&
    areStringArraysEqual(a.tags, b.tags)
  );
}

function areScheduledJobsEqual(a: ScheduledJob, b: ScheduledJob): boolean {
  if (a === b) return true;
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.description === b.description &&
    a.enabled === b.enabled &&
    a.scheduleKind === b.scheduleKind &&
    a.intervalMinutes === b.intervalMinutes &&
    a.cronExpression === b.cronExpression &&
    a.prompt === b.prompt &&
    a.projectId === b.projectId &&
    a.provider === b.provider &&
    a.model === b.model &&
    a.lastRunAt === b.lastRunAt &&
    a.nextRunAt === b.nextRunAt &&
    a.lastStatus === b.lastStatus &&
    a.lastError === b.lastError &&
    a.lastOutputSummary === b.lastOutputSummary &&
    a.lastItemsUpserted === b.lastItemsUpserted &&
    a.runCount === b.runCount &&
    a.createdAt === b.createdAt &&
    a.updatedAt === b.updatedAt
  );
}

export function reconcileAppSnapshot(
  prev: AppSnapshot | null,
  next: AppSnapshot,
): AppSnapshot {
  if (!next) return prev as AppSnapshot;
  if (!prev || prev === next) return next;

  // Reject stale out-of-order snapshots from the same controller instance
  // (e.g., an initial getSnapshot() promise resolving after a newer onSnapshot push).
  if (
    prev.snapshotEpoch &&
    next.snapshotEpoch &&
    prev.snapshotEpoch === next.snapshotEpoch &&
    typeof prev.snapshotVersion === "number" &&
    typeof next.snapshotVersion === "number" &&
    next.snapshotVersion < prev.snapshotVersion
  ) {
    return prev;
  }

  const projects = reconcileKeyedArray(prev.projects, next.projects, areProjectsEqual);
  const scanRoots = areStringArraysEqual(prev.scanRoots, next.scanRoots)
    ? prev.scanRoots
    : next.scanRoots;
  const tasks = reconcileKeyedArray(prev.tasks, next.tasks, areAgentTasksEqual);
  const messages = reconcileKeyedArray(prev.messages, next.messages, areChatMessagesEqual);
  const activeChatUsage = areChatSessionUsageSummariesEqual(
    prev.activeChatUsage,
    next.activeChatUsage,
  )
    ? prev.activeChatUsage
    : next.activeChatUsage;
  const chatSessions = reconcileKeyedArray(
    prev.chatSessions,
    next.chatSessions,
    areChatSessionSummariesEqual,
  );
  const browserTabs = reconcileKeyedArray(
    prev.browserTabs,
    next.browserTabs,
    areBrowserTabsEqual,
  );
  const providers = reconcileProviders(prev.providers, next.providers);
  const models = reconcileKeyedArray(prev.models, next.models, areModelOptionsEqual);
  const remoteAccess = areRemoteAccessEqual(prev.remoteAccess, next.remoteAccess)
    ? prev.remoteAccess
    : next.remoteAccess;
  const tailnet = areTailnetStateEqual(prev.tailnet, next.tailnet)
    ? prev.tailnet
    : next.tailnet;
  // IPC はペット設定も複製する。内容が同じなら参照を保ち、ペットだけの変更も画面に反映する。
  const desktopPet = prev.desktopPet === next.desktopPet ||
    JSON.stringify(prev.desktopPet) === JSON.stringify(next.desktopPet)
    ? prev.desktopPet
    : next.desktopPet;
  // クレデンシャル変更（追加・更新・削除・CSVインポート）を即座に反映し、未変更時は参照を保つ。
  const credentials =
    prev.credentials === next.credentials ||
    JSON.stringify(prev.credentials) === JSON.stringify(next.credentials)
      ? prev.credentials
      : next.credentials;
  // パスキー（WebAuthn）変更（登録・認証・削除・自動応答切替）を即座に反映し、未変更時は参照を保つ。
  const passkeys =
    prev.passkeys === next.passkeys ||
    JSON.stringify(prev.passkeys) === JSON.stringify(next.passkeys)
      ? prev.passkeys
      : next.passkeys;
  const usageRecords =
    prev.usageRecords && next.usageRecords
      ? reconcileKeyedArray(prev.usageRecords, next.usageRecords, areUsageRecordsEqual)
      : prev.usageRecords === next.usageRecords
        ? prev.usageRecords
        : next.usageRecords;
  const usageBudgets = areUsageBudgetsEqual(prev.usageBudgets, next.usageBudgets)
    ? prev.usageBudgets
    : next.usageBudgets;
  const providerQuotas = areProviderQuotasMapEqual(prev.providerQuotas, next.providerQuotas)
    ? prev.providerQuotas
    : next.providerQuotas;
  const subagentGuardrails = areSubagentGuardrailsEqual(
    prev.subagentGuardrails,
    next.subagentGuardrails,
  )
    ? prev.subagentGuardrails
    : next.subagentGuardrails;
  const codeReviewConfig =
    prev.codeReviewConfig === next.codeReviewConfig ||
    JSON.stringify(prev.codeReviewConfig) === JSON.stringify(next.codeReviewConfig)
      ? prev.codeReviewConfig
      : next.codeReviewConfig;
  const inboxItems =
    prev.inboxItems && next.inboxItems
      ? reconcileKeyedArray(prev.inboxItems, next.inboxItems, areInboxItemsEqual)
      : prev.inboxItems === next.inboxItems
        ? prev.inboxItems
        : next.inboxItems;
  const scheduledJobs =
    prev.scheduledJobs && next.scheduledJobs
      ? reconcileKeyedArray(prev.scheduledJobs, next.scheduledJobs, areScheduledJobsEqual)
      : prev.scheduledJobs === next.scheduledJobs
        ? prev.scheduledJobs
        : next.scheduledJobs;

  const unchanged =
    prev.snapshotEpoch === next.snapshotEpoch &&
    projects === prev.projects &&
    scanRoots === prev.scanRoots &&
    tasks === prev.tasks &&
    messages === prev.messages &&
    prev.activeChatSessionId === next.activeChatSessionId &&
    activeChatUsage === prev.activeChatUsage &&
    chatSessions === prev.chatSessions &&
    browserTabs === prev.browserTabs &&
    prev.activeBrowserTabId === next.activeBrowserTabId &&
    prev.isPickingElement === next.isPickingElement &&
    prev.showTaskSidebar === next.showTaskSidebar &&
    prev.showBrowserPane === next.showBrowserPane &&
    prev.isConnected === next.isConnected &&
    prev.connectionStatus === next.connectionStatus &&
    prev.activeResponderCount === next.activeResponderCount &&
    providers === prev.providers &&
    prev.chatProvider === next.chatProvider &&
    prev.workerProvider === next.workerProvider &&
    models === prev.models &&
    prev.chatModel === next.chatModel &&
    prev.chatEffort === next.chatEffort &&
    prev.workerModel === next.workerModel &&
    prev.workerEffort === next.workerEffort &&
    prev.defaultIntegrationMode === next.defaultIntegrationMode &&
    prev.autoLandOnComplete === next.autoLandOnComplete &&
    prev.preferredLanguage === next.preferredLanguage &&
    prev.voiceReadbackEnabled === next.voiceReadbackEnabled &&
    prev.voiceAutoSend === next.voiceAutoSend &&
    prev.remoteAccessEnabled === next.remoteAccessEnabled &&
    prev.remoteAccessPort === next.remoteAccessPort &&
    prev.remoteAccessToken === next.remoteAccessToken &&
    remoteAccess === prev.remoteAccess &&
    tailnet === prev.tailnet &&
    desktopPet === prev.desktopPet &&
    credentials === prev.credentials &&
    passkeys === prev.passkeys &&
    usageRecords === prev.usageRecords &&
    usageBudgets === prev.usageBudgets &&
    prev.quotaDisplayMode === next.quotaDisplayMode &&
    providerQuotas === prev.providerQuotas &&
    subagentGuardrails === prev.subagentGuardrails &&
    codeReviewConfig === prev.codeReviewConfig &&
    inboxItems === prev.inboxItems &&
    scheduledJobs === prev.scheduledJobs &&
    prev.lastErrorBanner === next.lastErrorBanner;

  if (unchanged) {
    return prev;
  }

  return {
    ...next,
    projects,
    scanRoots,
    tasks,
    messages,
    activeChatUsage,
    chatSessions,
    browserTabs,
    providers,
    models,
    remoteAccess,
    tailnet,
    desktopPet,
    credentials,
    passkeys,
    usageRecords,
    usageBudgets,
    providerQuotas,
    subagentGuardrails,
    codeReviewConfig,
    inboxItems,
    scheduledJobs,
  };
}

/**
 * Applies an incremental `AppSnapshotDelta` (streaming chat message chunks or worker task progress)
 * in O(k) without cloning or re-reconciling unchanged messages/tasks/projects/usage arrays.
 */
export function applyAppSnapshotDelta(
  prev: AppSnapshot | null,
  delta: AppSnapshotDelta,
): { snapshot: AppSnapshot | null; needsFullRefresh: boolean } {
  if (!prev) {
    return { snapshot: prev, needsFullRefresh: true };
  }
  if (
    prev.snapshotEpoch !== undefined &&
    prev.snapshotEpoch !== delta.snapshotEpoch
  ) {
    return { snapshot: prev, needsFullRefresh: true };
  }
  if (
    prev.snapshotEpoch === delta.snapshotEpoch &&
    prev.snapshotVersion !== undefined &&
    delta.snapshotVersion <= prev.snapshotVersion
  ) {
    return { snapshot: prev, needsFullRefresh: false };
  }
  if (prev.activeChatSessionId !== delta.activeChatSessionId) {
    return { snapshot: prev, needsFullRefresh: true };
  }

  let nextMessages = prev.messages;
  let messagesChanged = false;
  if (delta.updatedMessages && delta.updatedMessages.length > 0) {
    let working: ChatMessage[] | null = null;
    for (const incoming of delta.updatedMessages) {
      const idx = (working ?? prev.messages).findIndex((m) => m.id === incoming.id);
      if (idx === -1) {
        // Missed a message creation full snapshot; request full resync
        return { snapshot: prev, needsFullRefresh: true };
      }
      const existing = (working ?? prev.messages)[idx];
      if (!areChatMessagesEqual(existing, incoming)) {
        if (!working) {
          working = prev.messages.slice();
        }
        working[idx] = incoming;
        messagesChanged = true;
      }
    }
    if (working) {
      nextMessages = working;
    }
  }

  let nextTasks = prev.tasks;
  let tasksChanged = false;
  if (delta.updatedTasks && delta.updatedTasks.length > 0) {
    let working: AgentTask[] | null = null;
    for (const incoming of delta.updatedTasks) {
      const idx = (working ?? prev.tasks).findIndex((t) => t.id === incoming.id);
      if (idx === -1) {
        return { snapshot: prev, needsFullRefresh: true };
      }
      const existing = (working ?? prev.tasks)[idx];
      if (!areAgentTasksEqual(existing, incoming)) {
        if (!working) {
          working = prev.tasks.slice();
        }
        working[idx] = incoming;
        tasksChanged = true;
      }
    }
    if (working) {
      nextTasks = working;
    }
  }

  const nextActiveResponderCount =
    delta.activeResponderCount !== undefined
      ? delta.activeResponderCount
      : prev.activeResponderCount;
  const nextActiveChatUsage =
    delta.activeChatUsage !== undefined
      ? areChatSessionUsageSummariesEqual(prev.activeChatUsage, delta.activeChatUsage)
        ? prev.activeChatUsage
        : delta.activeChatUsage
      : prev.activeChatUsage;

  if (
    !messagesChanged &&
    !tasksChanged &&
    nextActiveResponderCount === prev.activeResponderCount &&
    nextActiveChatUsage === prev.activeChatUsage
  ) {
    return {
      snapshot: {
        ...prev,
        snapshotVersion: delta.snapshotVersion,
      },
      needsFullRefresh: false,
    };
  }

  return {
    snapshot: {
      ...prev,
      snapshotVersion: delta.snapshotVersion,
      messages: nextMessages,
      tasks: nextTasks,
      activeResponderCount: nextActiveResponderCount,
      activeChatUsage: nextActiveChatUsage,
    },
    needsFullRefresh: false,
  };
}
