import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readAgyUsageQuota, unavailableAgyQuota } from "./agy-usage.js";
import type {
  AgentProvider,
  AgentTask,
  AgentTaskStatus,
  ApplyReviewFixesOptions,
  AppSnapshot,
  AppSnapshotDelta,
  ChatAttachment,
  ChatMessage,
  ChatMessageMentionRef,
  ChatSession,
  ChatSessionSummary,
  ChatTaskEventKind,
  ChromeCsvCommitInput,
  ChromeCsvCommitResult,
  ChromeCsvPreviewInput,
  ChromeCsvPreviewResult,
  CodeReviewConfig,
  ConvertInboxItemToTaskOptions,
  ConvertInboxItemToTaskResult,
  CredentialDeleteResult,
  CredentialMutationResult,
  CredentialUpsertInput,
  CredentialVaultSnapshot,
  PasskeyDeleteResult,
  PasskeyToggleResult,
  PasskeyVaultSnapshot,
  ExplicitMentionTarget,
  InboxFilterCriteria,
  InboxItem,
  IntegrationMode,
  LandTaskResult,
  ModelOption,
  PersistedState,
  PreferredLanguage,
  Project,
  ProviderQuotaSnapshot,
  ProviderQuotasMap,
  ProviderQuotaWindow,
  ProviderStatus,
  QuotaDisplayMode,
  RemoteAccessStatus,
  RunTaskReviewOptions,
  ScheduledJob,
  ScheduledJobMutationResult,
  ScheduledJobRunResult,
  ScheduledJobUpsertInput,
  SendMessagePayload,
  SubagentGuardrailConfig,
  SubagentRealtimeEvent,
  SyncTaskLandStatusOptions,
  SyncTaskLandStatusResult,
  TaskPendingUserAction,
  TaskReviewEscalationReason,
  TaskReviewRound,
  TaskReviewStatus,
  TaskReviewTrigger,
  TaskStatusUpdateOptions,
  TaskStatusUpdateResult,
  TaskSubagentDetail,
  TaskSubagentRun,
  TaskUserActionKind,
  TaskWorktreeStatus,
  TokenUsage,
  UpdateInboxItemPatch,
  UpsertInboxItemInput,
  UpsertInboxItemResult,
  UsageBudgetSettings,
  TailnetHealthCheckResult,
  TailnetNodeConfig,
  TailnetNodeMutationResult,
  TailnetNodeUpsertInput,
  TailnetStateSnapshot,
  TailnetSwitchResult,
  UsageRecord,
  UsageSource,
  WorkerActivityEntry,
  DefaultBranchSyncResult,
} from "../shared/types.js";
import {
  DEFAULT_CODE_REVIEW_CONFIG,
  buildReviewSummaryFromRound,
  mergeEffectiveCodeReviewConfig,
  normalizeCodeReviewConfig,
  normalizeProjectReviewConfigPatch,
  recomputeReviewRoundCounts,
} from "../shared/review.js";
import { evaluateCredentialDomainAccess } from "../shared/credentials.js";
import { normalizePersistedTailnetNodes } from "../shared/tailnet.js";
import { normalizeClientMessageId } from "../shared/remote-access.js";
import {
  buildInboxTaskWorkerPrompt,
  normalizePersistedInboxItems,
  normalizePersistedScheduledJobs,
} from "../shared/inbox.js";
import { PROJECT_PALETTE } from "../shared/types.js";
import {
  DEFAULT_QUOTA_DISPLAY_MODE,
  buildChatMessageUsage,
  isValidQuotaDisplayMode,
  normalizeQuotaDisplayMode,
  normalizeRawTokenUsage,
  normalizeUsageBudgetSettings,
  normalizeUsageRecords,
  summarizeChatSessionUsage,
  summarizeTaskUsage,
  toCompactChatSessionUsage,
  type ChatSessionUsageSummary,
  type NormalizedRawUsage,
} from "../shared/usage.js";
import {
  DEFAULT_PREFERRED_LANGUAGE,
  buildWorkerLanguageInstruction,
  isValidPreferredLanguage,
} from "../shared/language.js";
import {
  DEFAULT_VOICE_AUTO_SEND,
  DEFAULT_VOICE_READBACK_ENABLED,
} from "../shared/voice.js";
import {
  formatTaskUserActionKindLabel,
  resolveUiLocale,
  t,
  type UiLocale,
} from "../shared/i18n.js";
import {
  MAX_CHAT_SESSIONS,
  MAX_MESSAGES_PER_SESSION,
  capChatSessionsPreservingActive,
  createEmptyChatSession,
  deriveChatSessionPreview,
  deriveChatSessionTitle,
  normalizeChatSessions,
  stripInlineImageDataUrlFromAttachment,
  toChatSessionSummary,
} from "../shared/chat-sessions.js";
import {
  createProjectMentionRef,
  createTaskMentionRef,
  extractMentionRefsForMessage,
  formatTaskCode,
  mergeChatMessageMentionRefs,
  normalizeTaskNumbers,
} from "../shared/mentions.js";
import {
  RUNNING_TASK_DONE_BLOCKED_REASON,
  requiresLandBeforeDone,
  validateManualTaskStatusTransition,
} from "../shared/task-status.js";
import type { BrowserManager } from "./browser-manager.js";
import {
  WorkerOutputCollector,
  getTaskProgressMessages,
  resolveTaskFinalReport,
} from "../shared/worker-output.js";
import {
  AgyAcpClient,
  parseAgySessionUpdate,
  type AgyAcpMcpServerConfig,
  type AgyAcpSessionUpdate,
} from "./agy-acp-client.js";
import {
  clearAgyModelsMemoryCache,
  defaultClaudeModels,
  fallbackAgyModels,
  fastestAgyModel,
  isAgyUnknownModelError,
  listAgyModelsWithMeta,
  normalizeAgyModelDefaults,
  removeWorkerClaudeMcpConfig,
  resolveValidAgyModel,
  runAgyTurn,
  runClaudeTurn,
  saveCachedAgyModels,
  strongestAgyModel,
  writeAgyOrchestratorMcpPlugin,
  writeClaudeMcpConfig,
  writeWorkerClaudeMcpConfig,
  type CliTurnUsage,
  type ListAgyModelsOptions,
  type ListAgyModelsResult,
  type RunningCliTurn,
} from "./cli-agent-runner.js";
import {
  CliBinaryLifecycleCoordinator,
  CliBinaryTracker,
  type BinaryChangeCheckResult,
  type BinaryChangeTrigger,
  type BinaryWatcherFsAdapter,
} from "./cli-binary-watcher.js";
import {
  CodexAppServerClient,
  extractCodexRateLimitUpdate,
  extractCodexTokenUsage,
  type CodexExtractedTokenUsage,
  type CodexMCPConfig,
  type CodexNotification,
} from "./codex-client.js";
import { ChromeCsvImportManager } from "./chrome-csv-import.js";
import { CredentialStore, type SafeStorageAdapter } from "./credential-store.js";
import { PasskeyStore } from "./passkey-store.js";
import {
  captureParentRepoLandContextAsync,
  createEphemeralVerifyWorktree,
  createTaskWorktree,
  evaluateWorktreeLandState,
  evaluateWorktreeLandStateAsync,
  getGitHeadCommit,
  getGitRepoRoot,
  getGitRepoRootAsync,
  getLandTargetInfo,
  inspectTaskWorktree,
  inspectTaskWorktreeAsync,
  isValidIntegrationMode,
  landTaskWorktree,
  probeDirectoryReadableSync,
  readProjectReviewConfig,
  removeTaskWorktree,
  resolveEffectiveIntegrationMode,
  type CreateWorktreeResult,
  type DirectoryReadProbeResult,
  type ParentRepoLandContext,
  type WorktreeLandEvaluation,
} from "./git-worktree.js";
import {
  resolveDeletedWorktreeFallback,
  rewriteTaskReportPaths,
  rewriteWorktreePathsInText,
  rewriteWorktreePathsOnTask,
} from "./worktree-path-rewrite.js";
import { createWorktreeReportArtifactRewriter } from "./worktree-report-artifacts.js";
import {
  LocalMCPServer,
  conductorMCPTools,
  reviewerBrowserMCPTools,
  workerMCPTools,
  type MCPToolCallContext,
  type MCPToolResult,
  type ReviewerSessionTokenInfo,
} from "./local-mcp-server.js";
import {
  TaskReviewManager,
  type ReviewerExecutionHandle,
  type ReviewerExecutor,
} from "./review/review-manager.js";
import {
  buildDeterministicGateFixPrompt,
  buildReviewFixPrompt,
} from "./review/review-prompt-builder.js";
import {
  buildAgyReviewerOptions,
  buildClaudeReviewerOptions,
} from "./review/reviewer-sandbox.js";
import {
  VerificationGate,
  type VerifyCommandRunner,
} from "./review/verification-gate.js";
import { SubagentManager } from "./subagents/subagent-manager.js";
import {
  DEFAULT_SUBAGENT_GUARDRAIL_CONFIG,
  normalizeSubagentGuardrailConfig,
  type SpawnSubagentSpec,
  type SubagentExecutionHandle,
  type SubagentExecutionOutcome,
  type SubagentExecutor,
  type WorkerSessionTokenInfo,
} from "./subagents/subagent-types.js";
import { getMimeTypeForImagePath, MAX_IMAGE_FILE_BYTES } from "./image-viewer.js";
import { mergeDiscoveredProjects, scanLocalProjectSeeds } from "./project-discovery.js";
import {
  DEFAULT_REMOTE_ACCESS_PORT,
  RemoteBridgeServer,
  generateRemoteAccessToken,
  normalizeRemoteAccessPort,
  parseImageDataUrl,
  type DiscoveredTailnetPeerRaw,
  type TailscaleNetworkInfo,
} from "./remote-server.js";
import { TailnetConnectionManager } from "./tailnet-manager.js";
import {
  canonicalDirectory,
  getGitBranchFast,
  getGitBranchFastAsync,
  getGitStatusSummary,
  getGitStatusSummaryAsync,
  invalidateExecutableCache,
  resolveClaudeExecutable,
  resolveCodexExecutable,
} from "./shell-env.js";
import {
  compactCompletedTaskForSnapshot,
  mergePersistedStates,
  type SaveStateResult,
  type StateStore,
} from "./state-store.js";
import {
  ScheduledJobScheduler,
  buildScheduledJobSystemInstructions,
  type ScheduledJobExecutionHandle,
  type ScheduledJobExecutionOutcome,
  type ScheduledJobExecutor,
} from "./scheduled-job-runner.js";
import {
  buildFallbackRerunPrompt,
  buildSessionResumePrompt,
  markTasksForAutoResumeOnShutdown,
  prepareTasksForStartupAutoResume,
} from "./task-auto-resume.js";
import {
  buildNetworkRecoveryFallbackPrompt,
  buildNetworkRecoverySessionResumePrompt,
  computeNetworkBackoffMs,
  detectTransientNetworkError,
  isExcludedNonTransientError,
  isSessionNotFoundOrUnsupportedResumeError,
  probeNetworkConnectivity,
  resolveNetworkRecoveryConfig,
  type NetworkRecoveryConfig,
} from "./worker-network-recovery.js";
import {
  buildCliFallbackFollowUpPrompt,
  buildCliSteerPrompt,
  getGitDiffStatAsync,
  readRecentAgyTranscriptExcerpt,
  resolveAgyTranscriptPath,
  resolveTaskWorkingDir,
  truncateTaskText,
} from "./task-inspection.js";
import {
  OrchestratorMetricsLogger,
  createInitialLaneState,
  partitionIdleLanesForAcquire,
  resolveLaneRotationPolicy,
  searchChatHistoryMessages,
  trimIdleLanesByMru,
  type LaneMode,
  type LaneRotationPolicy,
  type LaneRotationReason,
  type OrchestratorLaneState,
} from "./orchestrator-lanes.js";
import {
  DEFAULT_TASK_COMPLETION_EXCERPT_CHARS,
  MAX_AUTO_CONFLICT_RESOLVE_ATTEMPTS,
  MAX_TASK_ACTIVITIES,
  WORKER_REPO_INSTRUCTION_FILES,
  appendTaskActivity,
  appendUrlQueryParam,
  asRecord,
  asString,
  buildConflictResolutionPrompt,
  buildMcpArgsCorrelationKey,
  buildOrchestratorDeveloperInstructions,
  buildOrchestratorPromptWithMetaOp,
  buildTaskCompletionExcerpt,
  buildWorkerDeveloperInstructions,
  buildWorkerFactVerificationInstruction,
  buildWorkerRepoGuidelinesInstruction,
  buildWorkerUserActionProtocolInstruction,
  buildWorkerVisualVerificationInstruction,
  extractFirstLocalUrl,
  fastestEffortForModel,
  findWorkerRepoInstructionFile,
  friendlyToolLabel,
  trimTaskActivities,
  type BuiltOrchestratorPrompt,
} from "./controller/prompt-helpers.js";
import {
  buildInboxQueuedTask,
  buildInboxRunningTask,
  deleteInboxItemOp,
  handleInboxMcpToolCallOp,
  listInboxItemsOp,
  resolveInboxItemProject,
  updateInboxItemOp,
  upsertInboxItemOp,
} from "./controller/inbox-ops.js";
import {
  cancelScheduledJobMcpOp,
  createScheduledJobMcpOp,
  deleteScheduledJobMcpOp,
  deleteScheduledJobOp,
  findScheduledJobByRef,
  formatScheduledJobsMcpList,
  listScheduledJobsOp,
  markScheduledJobFinishedOp,
  markScheduledJobStartedOp,
  resolveScheduledJobCwdOp,
  resolveScheduledJobExecutionConfig,
  toggleScheduledJobOp,
  updateScheduledJobMcpOp,
  upsertScheduledJobOp,
  type ScheduledJobMcpContext,
} from "./controller/scheduled-job-ops.js";
import {
  DEFAULT_DESKTOP_PET_ENABLED_MACOS,
  DEFAULT_DESKTOP_PET_STOP_ON_QUIT,
  type DesktopPetControlInput,
  type DesktopPetControlResult,
  type DesktopPetCustomizeInput,
  type DesktopPetCustomizeResult,
  type DesktopPetPreferences,
  type DesktopPetRoomTheme,
  type DesktopPetState,
} from "../shared/desktop-pet.js";
import {
  DesktopPetManager,
  type DesktopPetManagerOptions,
} from "./desktop-pet-manager.js";
import {
  handleControlDesktopPetMcpOp,
  handleCustomizeDesktopPetMcpOp,
  handleGetDesktopPetStatusMcpOp,
  type DesktopPetOpsContext,
} from "./controller/desktop-pet-ops.js";
import {
  applyUpdateSettingsOp,
  handleGetSettingsMcpOp,
  handleTailnetMcpToolCallOp,
  redactSensitiveToolDetail,
  type AppUpdaterSettingsAdapter,
  type SettingsOpsContext,
} from "./controller/settings-ops.js";
import {
  ActiveChatUsageMemo,
  accumulateCodexUsageOp,
  createClaudeRateLimitQuotaSnapshot,
  findChatSessionIdForMessageOp,
  inferChatProjectNameOp,
  mergeProviderQuotasOp,
  recordTurnUsageOp,
  type RecordTurnUsageInput,
} from "./controller/usage-ops.js";

export {
  DEFAULT_TASK_COMPLETION_EXCERPT_CHARS,
  MAX_AUTO_CONFLICT_RESOLVE_ATTEMPTS,
  WORKER_REPO_INSTRUCTION_FILES,
  buildConflictResolutionPrompt,
  buildOrchestratorDeveloperInstructions,
  buildTaskCompletionExcerpt,
  buildWorkerDeveloperInstructions,
  buildWorkerFactVerificationInstruction,
  buildWorkerRepoGuidelinesInstruction,
  buildWorkerUserActionProtocolInstruction,
  buildWorkerVisualVerificationInstruction,
  fastestEffortForModel,
  findWorkerRepoInstructionFile,
};

interface ResponderLane extends OrchestratorLaneState {
  threadId: string;
  activeTurnId: string | null;
  activeAssistantMessageId: string | null;
  activeModel?: string | null;
  pendingUsage?: TokenUsage | null;
  streamedItemIds?: Set<string>;
  lastAgentMessageItemId?: string | null;
  pendingSyncProjectsHash?: string | null;
  pendingPromptChars?: number;
}

interface AgyResponderLane extends OrchestratorLaneState {
  laneId?: string;
  sessionId: string;
  activeAssistantMessageId: string | null;
  currentModel: string | null;
  currentEffort: string | null;
  cancelled: boolean;
  hasStreamedText: boolean;
  syncPromise: Promise<void> | null;
  pendingTools: Map<string, string>;
  pendingUsage?: NormalizedRawUsage | null;
  pendingSyncProjectsHash?: string | null;
  pendingPromptChars?: number;
}

interface ClaudeResponderLane extends OrchestratorLaneState {
  laneId: string;
  sessionId: string | null;
  activeAssistantMessageId: string | null;
  pendingSyncProjectsHash?: string | null;
  pendingPromptChars?: number;
}

interface ActiveTurnMetrics {
  provider: AgentProvider;
  laneId: string;
  laneMode: LaneMode;
  rotationReason: LaneRotationReason | null;
  turnCount: number;
  injectedChars: number;
  injectedTranscriptCount: number;
  projectsInjected: boolean;
  tasksInjectedCount: number;
  sentAtMs: number;
  firstTokenAtMs: number | null;
  usedSearchChatHistory: boolean;
}

interface InFlightMcpToolCall {
  itemId: string;
  assistantMessageId: string;
  toolName: string;
  argsKey: string | null;
  startedAt: number;
}

interface PendingUnattributedMcpRef {
  toolName: string;
  argsKey: string | null;
  ref: ChatMessageMentionRef;
  createdAt: number;
}

const MAX_FAILED_RESUME_IDS = 200;
const MAX_PROCESSED_CLIENT_MESSAGE_IDS = 1_000;
const MAX_WORKER_TASK_SPAWN_DEPTH = 1;
const MAX_WORKER_TASK_SPAWNS_PER_TASK = 5;
const CONDUCTOR_MCP_TOOL_NAMES: ReadonlySet<string> = new Set(
  conductorMCPTools().map((tool) => tool.name),
);

export class ConductorController {
  private readonly store: StateStore;
  private readonly browser: BrowserManager;
  private readonly emitSnapshot: (snapshot: AppSnapshot) => void;

  private projects: Project[] = [];
  private scanRoots: string[] = [];
  private tasks: AgentTask[] = [];
  private nextTaskNumber = 1;
  private chatSessions: ChatSession[] = [];
  private activeChatSessionId = "";
  private messages: ChatMessage[] = [];
  private chatSessionEpoch = 0;
  private chatSessionTransitionQueue: Promise<void> = Promise.resolve();
  private readonly snapshotEpoch = crypto.randomUUID();
  private snapshotVersion = 0;
  private readonly cancelledCodexTurns = new Set<string>();
  private readonly interruptingCodexThreadIds = new Set<string>();
  private codexPrewarmPromise: Promise<void> | null = null;
  private readonly rebindContextNeeded = new Set<string>();
  private readonly failedResumeIds = new Set<string>();
  private readonly processedClientMessageIds = new Map<
    string,
    { chatSessionId: string; userMessageId: string }
  >();
  private readonly messageCompletionWaiters = new Map<string, Set<() => void>>();
  private showTaskSidebar = true;
  private showBrowserPane = true;
  private isConnected = false;
  private connectionStatus = "起動中...";
  private providers: Record<AgentProvider, ProviderStatus> = {
    codex: { id: "codex", label: "Codex", available: false, detail: "確認中...", models: [] },
    agy: { id: "agy", label: "AGY", available: false, detail: "確認中...", models: [] },
    claude: { id: "claude", label: "Claude", available: false, detail: "確認中...", models: [] },
  };
  private chatProvider: AgentProvider = "codex";
  private workerProvider: AgentProvider = "codex";
  private chatModel: string | null = null;
  private chatEffort: string | null = null;
  private workerModel: string | null = null;
  private workerEffort: string | null = null;
  private defaultIntegrationMode: IntegrationMode = "feature-branch";
  private autoLandOnComplete = true;
  private preferredLanguage: PreferredLanguage = DEFAULT_PREFERRED_LANGUAGE;
  private voiceReadbackEnabled: boolean = DEFAULT_VOICE_READBACK_ENABLED;
  private voiceAutoSend: boolean = DEFAULT_VOICE_AUTO_SEND;
  private remoteAccessEnabled = false;
  private remoteAccessPort = DEFAULT_REMOTE_ACCESS_PORT;
  private remoteAccessToken = generateRemoteAccessToken();
  private tailnetNodes: TailnetNodeConfig[] = [];
  private usageRecords: UsageRecord[] = [];
  private usageBudgets: UsageBudgetSettings = normalizeUsageBudgetSettings(undefined);
  private quotaDisplayMode: QuotaDisplayMode = DEFAULT_QUOTA_DISPLAY_MODE;
  private readonly activeChatUsageMemo = new ActiveChatUsageMemo();
  private subagentGuardrails: SubagentGuardrailConfig = { ...DEFAULT_SUBAGENT_GUARDRAIL_CONFIG };
  private codeReviewConfig: CodeReviewConfig = { ...DEFAULT_CODE_REVIEW_CONFIG };
  private readonly verificationGate: VerificationGate;
  private readonly reviewManager: TaskReviewManager;
  private readonly activeReviewFixLoopState = new Map<
    string,
    {
      fixIterationsUsed: number;
      maxFixIterations: number;
      autoFix: boolean;
      autoLandAfterApprove: boolean;
      wasConflictResolveTurn: boolean;
      completionExcerpt: string;
      latestFinalReport: string;
    }
  >();
  private readonly reviewerSessionTokens = new Map<string, ReviewerSessionTokenInfo>();
  private inboxItems: InboxItem[] = [];
  private scheduledJobs: ScheduledJob[] = [];
  private readonly scheduledJobScheduler: ScheduledJobScheduler;
  private readonly jobRunUpsertCounts = new Map<string, number>();
  private readonly activeJobCodexTurns = new Map<
    string,
    {
      jobId: string;
      threadId: string;
      turnId: string;
      finalText: string;
      resolve: (outcome: ScheduledJobExecutionOutcome) => void;
    }
  >();
  private readonly activeJobAgySessions = new Map<
    string,
    {
      jobId: string;
      accumulated: string;
    }
  >();
  private readonly jobClaudeMcpConfigPaths = new Map<string, string>();
  private providerQuotas: ProviderQuotasMap = {};
  private providerQuotaRefreshInFlight: Promise<ProviderQuotasMap> | null = null;
  private readonly agyQuotaReader: typeof readAgyUsageQuota;
  private readonly codexThreadLastTotalUsage = new Map<string, NormalizedRawUsage>();
  private readonly codexWorkerPendingUsage = new Map<string, TokenUsage>();
  private readonly codexWorkerOutputTrackers = new Map<
    string,
    {
      collector: WorkerOutputCollector;
      activeItemId: string | null;
    }
  >();
  private lastErrorBanner: string | null = null;
  private readonly repoLandLocks = new Map<string, Promise<unknown>>();
  private readonly activeProjectReconcileRepos = new Set<string>();
  private lastFocusReconcileAtMs = 0;
  private lastProjectBranchRefreshAtMs = 0;
  private readonly activeConflictResolveTaskIds = new Set<string>();
  private readonly pendingUserActionTaskIds = new Set<string>();
  private readonly workerTaskParentMap = new Map<string, string>();
  private readonly workerTaskSpawnCounts = new Map<string, number>();

  private mcpServer: LocalMCPServer | null = null;
  private remoteServer: RemoteBridgeServer | null = null;
  private readonly tailnetManager: TailnetConnectionManager;
  private readonly detectRemoteNetwork?: () => TailscaleNetworkInfo;
  private claudeMcpConfigPath: string | null = null;
  private agyMcpConfig: AgyAcpMcpServerConfig | null = null;
  private codexOrchestratorMcpConfig: CodexMCPConfig | undefined;
  private codexWorkerMcpConfig: CodexMCPConfig | undefined;
  private codexOrchestratorStoppedForRestart = false;
  private codexWorkerStoppedForRestart = false;
  private codexWorkerHasRestarted = false;
  private readonly loadedCodexWorkerThreadIds = new Set<string>();
  private codexOrchestratorStartingCount = 0;
  private codexWorkerStartingCount = 0;
  private codexSubagentStartingCount = 0;
  private agyOrchestratorJobStartingCount = 0;
  private agyWorkerStartingCount = 0;
  private readonly orchestratorClient: CodexAppServerClient;
  private readonly workerClient: CodexAppServerClient;
  private readonly subagentCodexClient: CodexAppServerClient;
  private readonly agyOrchestratorClient: AgyAcpClient;
  private readonly agyWorkerClient: AgyAcpClient;
  private readonly claudeBinaryTracker: CliBinaryTracker;
  private readonly cliBinaryCoordinator: CliBinaryLifecycleCoordinator;
  private readonly createTaskWorktreeFn: typeof createTaskWorktree;
  private readonly probeProjectDirReadableFn: (dir: string) => DirectoryReadProbeResult;
  private readonly resolveClaudeExecutableFn: () => string | null;
  private readonly agyModelsLoader: (
    options?: ListAgyModelsOptions,
  ) => Promise<ListAgyModelsResult>;
  private agyModelsNeedsRefresh = false;
  private agyModelsRefreshTimer: NodeJS.Timeout | null = null;
  private agyModelsRefreshInFlight: Promise<void> | null = null;
  private readonly runClaudeOrchestratorTurn: typeof runClaudeTurn;
  private readonly cliWorkerRunner: {
    runAgyTurn: typeof runAgyTurn;
    runClaudeTurn: typeof runClaudeTurn;
  };
  private readonly hasCustomAgyWorkerRunner: boolean;
  private readonly subagentManager: SubagentManager;
  private readonly emitSnapshotDelta?: (delta: AppSnapshotDelta) => void;
  private readonly emitSubagentEvent?: (event: SubagentRealtimeEvent) => void;
  private readonly workerClaudeMcpConfigPaths = new Map<string, string>();
  private readonly activeCodexSubagentTurns = new Map<
    string,
    {
      threadId: string;
      turnId: string;
      finalText: string;
      usage: TokenUsage | null;
      onTextDelta?: (delta: string) => void;
      onActivity?: (act: { kind: WorkerActivityEntry["kind"]; title: string; detail?: string | null }) => void;
      onComplete: (outcome: SubagentExecutionOutcome) => void;
    }
  >();
  private readonly activeAgyWorkerSessions = new Map<
    string,
    {
      taskId: string;
      generation: number;
      onTextDelta: (delta: string) => void;
      onToolEvent: (ev: {
        id: string;
        name: string;
        detail?: string;
        completed: boolean;
        isError?: boolean;
      }) => void;
    }
  >();
  private responderLanes: ResponderLane[] = [];
  private agyResponderLanes: AgyResponderLane[] = [];
  private claudeResponderLanes: ClaudeResponderLane[] = [];
  private readonly activeTurnMetrics = new Map<string, ActiveTurnMetrics>();
  private readonly laneRotationPolicy: LaneRotationPolicy;
  private readonly now: () => number;
  private readonly orchestratorMetricsLogger: OrchestratorMetricsLogger;
  private agyPrewarmPromise: Promise<void> | null = null;
  private agyWorkerIdleTimer: NodeJS.Timeout | null = null;
  private isShuttingDown = false;
  private pendingAutoResumeTaskIds: string[] = [];
  private readonly networkRecoveryConfig: NetworkRecoveryConfig;
  private readonly pendingNetworkRecoveryTasks = new Map<
    string,
    {
      attempt: number;
      timer: NodeJS.Timeout | null;
      abortController: AbortController;
      provider: AgentProvider;
      wasConflictResolveTurn: boolean;
      errorReason: string;
      unsentPrompt?: string;
      unsentWorkerInstructions?: string;
      unsentFallbackPrompt?: string;
      unsentFallbackWorkerInstructions?: string;
      pendingCleanupPromise?: Promise<void>;
      codexStartGen?: number;
      cliRecoveryGen?: number;
      cliRunningTurn?: RunningCliTurn;
    }
  >();
  private readonly networkRecoveryAttempts = new Map<string, number>();
  private readonly codexWorkerLastError = new Map<string, string>();
  private readonly userStoppedCodexTaskIds = new Set<string>();
  private readonly cancelledCodexWorkerTurnIds = new Set<string>();
  private readonly completedCodexWorkerTurnIds = new Set<string>();
  private readonly steeredCodexWorkerTurnIds = new Set<string>();
  private readonly manuallyOverriddenCodexTurnIds = new Set<string>();
  private readonly manuallyOverriddenCliGenerations = new Map<string, number>();
  private readonly codexInFlightTurnStartTasks = new Map<string, number>();
  private readonly codexPendingThreadBindings = new Map<
    string,
    { taskId: string; generation: number }
  >();
  private activeCliResponders = new Map<string, RunningCliTurn>();
  private activeCliWorkers = new Map<string, RunningCliTurn>();
  private readonly cliWorkerGenerations = new Map<string, number>();
  private nextCliWorkerGeneration = 1;
  private readonly inFlightMcpToolCalls = new Map<string, InFlightMcpToolCall>();
  private pendingUnattributedMcpRefs: PendingUnattributedMcpRef[] = [];
  private readonly claudeTurnMcpConfigPaths = new Map<string, string>();
  private readonly agyBrainBaseDir: string;
  private readonly maxIdleLanes = 2;
  private snapshotTimer: NodeJS.Timeout | null = null;
  private fullSnapshotPending = false;
  private readonly pendingDeltaMessageIds = new Set<string>();
  private readonly pendingDeltaTaskIds = new Set<string>();
  private persistTimer: NodeJS.Timeout | null = null;
  private persistDirty = false;
  private persistAsyncInFlight = false;
  private persistAsyncPromise: Promise<void> | null = null;
  private lastPersistedBrowserKey: string | null = null;
  private activeChatSessionDirty = false;
  private cachedChatSessionsRef: ChatSession[] | null = null;
  private cachedChatSessionSummaries: ChatSessionSummary[] = [];
  private cachedTasksRef: AgentTask[] | null = null;
  private cachedSnapshotTasks: AgentTask[] = [];
  private focusReconcileTimer: NodeJS.Timeout | null = null;
  private focusReconcileInFlight = false;
  private projectBranchRefreshInFlight: Promise<boolean> | null = null;
  private readonly repoRootCache = new Map<string, { root: string; expiresAt: number }>();
  private readonly getAppUpdaterAdapter: () => AppUpdaterSettingsAdapter | null;
  private readonly onVoiceReadbackDisabled?: () => void;
  private readonly desktopPetManager: DesktopPetManager;
  private readonly credentialStore: CredentialStore;
  private readonly passkeyStore: PasskeyStore;
  private readonly chromeCsvImportManager = new ChromeCsvImportManager();
  private passkeyAutoRespondEnabled = true;
  private desktopPetEnabled: boolean =
    process.platform === "darwin" ? DEFAULT_DESKTOP_PET_ENABLED_MACOS : false;
  private desktopPetStopOnQuit: boolean = DEFAULT_DESKTOP_PET_STOP_ON_QUIT;

  constructor(options: {
    store: StateStore;
    browser: BrowserManager;
    onSnapshot: (snapshot: AppSnapshot) => void;
    onSnapshotDelta?: (delta: AppSnapshotDelta) => void;
    onSubagentEvent?: (event: SubagentRealtimeEvent) => void;
    orchestratorClient?: CodexAppServerClient;
    agyOrchestratorClient?: AgyAcpClient;
    workerClient?: CodexAppServerClient;
    agyQuotaReader?: typeof readAgyUsageQuota;
    agyModelsLoader?: (options?: ListAgyModelsOptions) => Promise<ListAgyModelsResult>;
    subagentCodexClient?: CodexAppServerClient;
    agyWorkerClient?: AgyAcpClient;
    subagentExecutor?: SubagentExecutor;
    reviewerExecutor?: ReviewerExecutor;
    verifyCommandRunner?: VerifyCommandRunner;
    claudeOrchestratorRunner?: typeof runClaudeTurn;
    cliWorkerRunner?: {
      runAgyTurn?: typeof runAgyTurn;
      runClaudeTurn?: typeof runClaudeTurn;
    };
    laneRotationPolicy?: Partial<LaneRotationPolicy>;
    now?: () => number;
    metricsLogMaxBytes?: number;
    agyBrainBaseDir?: string;
    detectRemoteNetwork?: () => TailscaleNetworkInfo;
    discoverTailnetPeers?: () => DiscoveredTailnetPeerRaw[];
    scheduledJobExecutor?: ScheduledJobExecutor;
    scheduledJobTickIntervalMs?: number;
    scheduledJobTimeoutMs?: number;
    appUpdater?: AppUpdaterSettingsAdapter | (() => AppUpdaterSettingsAdapter | null) | null;
    onVoiceReadbackDisabled?: () => void;
    desktopPetOptions?: Partial<DesktopPetManagerOptions>;
    safeStorage?: SafeStorageAdapter | null;
    credentialStore?: CredentialStore;
    passkeyStore?: PasskeyStore;
    createTaskWorktree?: typeof createTaskWorktree;
    probeProjectDirectoryReadable?: (dir: string) => DirectoryReadProbeResult;
    resolveClaudeExecutable?: () => string | null;
    claudeBinaryFs?: BinaryWatcherFsAdapter;
    cliBinaryCheckIntervalMs?: number;
    enableCliBinaryFsWatch?: boolean;
    networkRecovery?: Partial<NetworkRecoveryConfig>;
  }) {
    this.store = options.store;
    this.browser = options.browser;
    this.emitSnapshot = options.onSnapshot;
    this.emitSnapshotDelta = options.onSnapshotDelta;
    this.emitSubagentEvent = options.onSubagentEvent;
    const updaterOpt = options.appUpdater;
    this.getAppUpdaterAdapter =
      typeof updaterOpt === "function" ? updaterOpt : () => updaterOpt ?? null;
    this.onVoiceReadbackDisabled = options.onVoiceReadbackDisabled;
    this.orchestratorClient = options.orchestratorClient ?? new CodexAppServerClient("orchestrator");
    this.agyOrchestratorClient = options.agyOrchestratorClient ?? new AgyAcpClient("orchestrator");
    this.workerClient = options.workerClient ?? new CodexAppServerClient("worker");
    this.agyQuotaReader = options.agyQuotaReader ?? readAgyUsageQuota;
    this.agyModelsLoader = options.agyModelsLoader ?? listAgyModelsWithMeta;
    this.subagentCodexClient = options.subagentCodexClient ?? new CodexAppServerClient("subagent");
    this.agyWorkerClient = options.agyWorkerClient ?? new AgyAcpClient("worker");
    this.createTaskWorktreeFn = options.createTaskWorktree ?? createTaskWorktree;
    this.probeProjectDirReadableFn =
      options.probeProjectDirectoryReadable ?? probeDirectoryReadableSync;
    this.resolveClaudeExecutableFn =
      options.resolveClaudeExecutable ?? (() => resolveClaudeExecutable());
    this.claudeBinaryTracker = new CliBinaryTracker({
      label: "claude:cli",
      provider: "claude",
      resolveExecutable: this.resolveClaudeExecutableFn,
      resolveFreshExecutable:
        options.resolveClaudeExecutable ?? (() => resolveClaudeExecutable({ bypassCache: true })),
      fsAdapter: options.claudeBinaryFs,
      enableFsWatch: options.enableCliBinaryFsWatch,
    });
    this.cliBinaryCoordinator = new CliBinaryLifecycleCoordinator({
      checkIntervalMs: options.cliBinaryCheckIntervalMs,
      onLog: (msg) => console.info(msg),
    });
    this.runClaudeOrchestratorTurn = options.claudeOrchestratorRunner ?? runClaudeTurn;
    this.hasCustomAgyWorkerRunner = Boolean(options.cliWorkerRunner?.runAgyTurn);
    this.cliWorkerRunner = {
      runAgyTurn: options.cliWorkerRunner?.runAgyTurn ?? runAgyTurn,
      runClaudeTurn: options.cliWorkerRunner?.runClaudeTurn ?? runClaudeTurn,
    };
    this.laneRotationPolicy = resolveLaneRotationPolicy(options.laneRotationPolicy);
    this.networkRecoveryConfig = resolveNetworkRecoveryConfig(options.networkRecovery);
    this.now = options.now ?? (() => Date.now());
    this.orchestratorMetricsLogger = new OrchestratorMetricsLogger(
      path.join(this.store.baseDir, "logs", "orchestrator-metrics.jsonl"),
      options.metricsLogMaxBytes !== undefined ? { maxBytes: options.metricsLogMaxBytes } : {},
    );
    this.agyBrainBaseDir =
      options.agyBrainBaseDir ?? path.join(os.homedir(), ".gemini", "antigravity-cli", "brain");
    this.detectRemoteNetwork = options.detectRemoteNetwork;

    this.loadPersisted();

    this.credentialStore =
      options.credentialStore ??
      new CredentialStore({
        baseDir: this.store.baseDir,
        safeStorage: options.safeStorage,
      });
    this.browser.setCredentialStore?.(this.credentialStore, () => {
      if (!this.isShuttingDown) {
        this.broadcastSnapshot();
      }
    });

    this.passkeyStore =
      options.passkeyStore ??
      new PasskeyStore({
        baseDir: this.store.baseDir,
        safeStorage: options.safeStorage,
        autoRespondEnabled: this.passkeyAutoRespondEnabled,
        onAudit: (entry) => this.credentialStore.recordAudit(entry),
      });
    this.browser.setPasskeyStore?.(this.passkeyStore, () => {
      if (!this.isShuttingDown) {
        this.scheduleBroadcast();
      }
    });

    this.desktopPetManager = new DesktopPetManager({
      conductorDataDir: this.store.baseDir,
      enabled: this.desktopPetEnabled,
      stopOnQuit: this.desktopPetStopOnQuit,
      ...options.desktopPetOptions,
      onStateChange: () => {
        if (!this.isShuttingDown) {
          this.scheduleBroadcast();
        }
      },
    });

    this.subagentManager = new SubagentManager(
      {
        executeSubagent:
          options.subagentExecutor ?? ((req, cb) => this.executeSubagentInternal(req, cb)),
        getAvailableModels: (provider) => this.providers[provider]?.models ?? [],
        getTaskUsage: (taskId) => summarizeTaskUsage(this.usageRecords, taskId),
        onTaskSubagentsChanged: ({ taskId, subagents, summary, persist, highSignalActivity }) => {
          this.updateTask(taskId, (tTask) => {
            tTask.subagents = subagents;
            tTask.subagentSummary = summary;
            if (highSignalActivity) {
              appendTaskActivity(tTask.activities, highSignalActivity);
            }
            if (summary.running > 0) {
              const runningRoles = subagents
                .filter((s) => s.status === "running")
                .slice(0, 3)
                .map((s) => s.role)
                .join(" / ");
              tTask.currentStep = `並列実行中 (${summary.running}/${summary.total}): ${runningRoles}`;
            }
            tTask.updatedAt = new Date().toISOString();
          });
          if (persist) {
            this.schedulePersist();
          }
          this.scheduleDeltaBroadcast("task", taskId);
        },
        onSubagentEvent: (event) => {
          this.emitSubagentEvent?.(event);
        },
        onSubagentUsage: (usageInput) => {
          this.recordTurnUsage({
            source: "subagent",
            provider: usageInput.provider,
            model: usageInput.model,
            projectName: usageInput.projectName,
            taskId: usageInput.parentTaskId,
            subagentId: usageInput.subagentId,
            tokens: usageInput.tokens,
            exactCostUsd: usageInput.exactCostUsd,
          });
        },
        now: this.now,
      },
      this.subagentGuardrails,
    );
    this.subagentManager.hydrateFromTasks(this.tasks);

    this.verificationGate = new VerificationGate({
      ...(options.verifyCommandRunner ? { commandRunner: options.verifyCommandRunner } : {}),
    });
    this.reviewManager = new TaskReviewManager({
      verificationGate: this.verificationGate,
      executeReviewer:
        options.reviewerExecutor ?? ((req, cb) => this.executeReviewerInternal(req, cb)),
      getProviders: () => this.providers,
      getProviderQuotas: () => this.providerQuotas,
      getPreferredLanguage: () => this.preferredLanguage,
      createEphemeralWorktree: async ({ sourceWorktreePath, parentRepoPath }) =>
        createEphemeralVerifyWorktree({ sourceWorktreePath, parentRepoPath }),
      onRecordUsage: (entry) => {
        this.recordTurnUsage({
          source: "reviewer",
          provider: entry.provider,
          model: entry.model,
          projectName: entry.projectName,
          taskId: entry.taskId,
          tokens: entry.tokens,
          exactCostUsd: entry.exactCostUsd,
        });
      },
      onProgressStep: (taskId, step) => {
        this.updateTask(taskId, (tTask) => {
          tTask.currentStep = step;
          tTask.updatedAt = new Date().toISOString();
        });
        this.scheduleDeltaBroadcast("task", taskId);
      },
    });

    this.scheduledJobScheduler = new ScheduledJobScheduler({
      getJobs: () => this.scheduledJobs,
      resolveJobCwd: (job) => this.resolveScheduledJobCwd(job),
      buildSystemInstructions: (job) => {
        const project = job.projectId
          ? this.projects.find((p) => p.id === job.projectId) ?? null
          : null;
        return buildScheduledJobSystemInstructions({
          job,
          projectName: project?.name ?? null,
          preferredLanguage: this.preferredLanguage,
        });
      },
      executeJob:
        options.scheduledJobExecutor ??
        ((job, ctx) => this.executeScheduledJobInternal(job, ctx)),
      onJobStarted: (jobId, startedAtIso) => {
        this.jobRunUpsertCounts.set(jobId, 0);
        this.scheduledJobs = markScheduledJobStartedOp(this.scheduledJobs, jobId, startedAtIso);
        this.schedulePersist();
        this.broadcastSnapshot();
      },
      onJobFinished: (jobId, res) => {
        const upsertedCount = this.jobRunUpsertCounts.get(jobId) ?? 0;
        this.jobRunUpsertCounts.delete(jobId);
        this.scheduledJobs = markScheduledJobFinishedOp(
          this.scheduledJobs,
          jobId,
          res,
          upsertedCount,
        );
        this.schedulePersist();
        this.broadcastSnapshot();
      },
      now: this.now,
      ...(options.scheduledJobTickIntervalMs !== undefined
        ? { tickIntervalMs: options.scheduledJobTickIntervalMs }
        : {}),
      ...(options.scheduledJobTimeoutMs !== undefined
        ? { defaultTimeoutMs: options.scheduledJobTimeoutMs }
        : {}),
    });

    this.remoteServer = new RemoteBridgeServer(this, {
      port: this.remoteAccessPort,
      token: this.remoteAccessToken,
      detectNetwork: this.detectRemoteNetwork,
      onClientsChanged: () => this.scheduleBroadcast(),
    });

    this.tailnetManager = new TailnetConnectionManager({
      initialNodes: this.tailnetNodes,
      getLocalNetworkInfo: () => {
        const status = this.getRemoteAccessStatus();
        return {
          tailscaleIp: status.tailscaleIp,
          magicDnsName: status.magicDnsName,
          lanIp: status.lanIp,
        };
      },
      discoverPeers: options.discoverTailnetPeers,
      onNodesChanged: (nodes) => {
        this.tailnetNodes = nodes;
        this.persist();
      },
      onStateChanged: () => {
        this.broadcastSnapshot();
      },
    });

    this.orchestratorClient.onNotification((n) => this.handleOrchestratorNotification(n));
    this.orchestratorClient.onDisconnect((reason) => {
      this.isConnected = false;
      const interruptedMessageIds = this.responderLanes
        .map((l) => l.activeAssistantMessageId)
        .filter((id): id is string => Boolean(id));
      this.responderLanes = [];
      for (const msgId of interruptedMessageIds) {
        this.finishAssistantMessage(msgId, "接続が切断されました。");
      }
      if (interruptedMessageIds.length > 0) {
        this.persist();
      }
      this.connectionStatus = "切断されました";
      this.lastErrorBanner = reason;
      this.broadcastSnapshot();
    });

    this.agyOrchestratorClient.onSessionUpdate((update) => this.handleAgySessionUpdate(update));
    this.agyOrchestratorClient.onDisconnect((reason) => this.handleAgyOrchestratorDisconnect(reason));
    this.agyWorkerClient.onSessionUpdate((update) => this.handleAgyWorkerSessionUpdate(update));

    this.workerClient.onNotification((n) => this.handleWorkerNotification(n));
    this.workerClient.onDisconnect((reason) => {
      if (this.isShuttingDown) return;
      this.lastErrorBanner = `Worker接続エラー: ${reason}`;
      const transient = detectTransientNetworkError({
        ok: false,
        errorMessage: reason,
        provider: "codex",
      });
      if (transient.isTransient) {
        const affectedTasks = this.tasks.filter(
          (t) => t.provider === "codex" && t.status === "running" && Boolean(t.activeTurnId),
        );
        for (const tTask of affectedTasks) {
          if (
            this.pendingUserActionTaskIds.has(tTask.id) ||
            Boolean(tTask.pendingUserAction) ||
            tTask.status === "needs_input" ||
            this.userStoppedCodexTaskIds.has(tTask.id)
          ) {
            continue;
          }
          const wasConflictResolveTurn = this.activeConflictResolveTaskIds.has(tTask.id);
          this.activeConflictResolveTaskIds.delete(tTask.id);
          this.codexWorkerOutputTrackers.delete(tTask.id);
          this.codexWorkerPendingUsage.delete(tTask.id);
          this.codexWorkerLastError.delete(tTask.id);
          this.markCancelledCodexWorkerTurn(tTask.activeTurnId);
          // Immediately revoke worker token and cancel any active subagents before parent recovery resumes
          const subagentCleanupPromise = this.subagentManager.cancelAllForTask(
            tTask.id,
            "親ワーカーの接続切断により中断されました",
          );
          this.handleTransientWorkerNetworkError(tTask.id, {
            provider: "codex",
            reason: transient.reason ?? reason,
            wasConflictResolveTurn,
            pendingCleanupPromise: subagentCleanupPromise,
          });
        }
      }
      this.broadcastSnapshot();
    });

    this.subagentCodexClient.onNotification((n) => this.handleSubagentCodexNotification(n));
    this.registerCliBinaryTargets();
  }

  private registerCliBinaryTargets(): void {
    const safeCheck = (
      client: { checkBinaryChanged?: (opts?: { bypassCache?: boolean }) => BinaryChangeCheckResult },
      opts?: { bypassCache?: boolean },
    ): BinaryChangeCheckResult => {
      if (typeof client.checkBinaryChanged === "function") {
        return client.checkBinaryChanged(opts);
      }
      return {
        changed: false,
        reason: "untracked",
        previous: null,
        current: null,
        previousUnlinked: false,
      };
    };

    this.cliBinaryCoordinator.register({
      id: "agy-orchestrator",
      provider: "agy",
      isConnected: () =>
        typeof this.agyOrchestratorClient.isConnected === "function" &&
        this.agyOrchestratorClient.isConnected(),
      isIdle: () => this.isAgyOrchestratorIdle(),
      checkBinaryChanged: (opts) => safeCheck(this.agyOrchestratorClient, opts),
      onBinaryChanged:
        typeof this.agyOrchestratorClient.onBinaryChanged === "function"
          ? (cb) => this.agyOrchestratorClient.onBinaryChanged(cb)
          : undefined,
      onBinaryReplacedWhenIdle: (result, trigger) =>
        this.restartAgyOrchestratorOnBinaryUpdate(result, trigger),
    });

    this.cliBinaryCoordinator.register({
      id: "agy-worker",
      provider: "agy",
      isConnected: () =>
        typeof this.agyWorkerClient.isConnected === "function" &&
        this.agyWorkerClient.isConnected(),
      isIdle: () => this.isAgyWorkerIdle(),
      checkBinaryChanged: (opts) => safeCheck(this.agyWorkerClient, opts),
      onBinaryChanged:
        typeof this.agyWorkerClient.onBinaryChanged === "function"
          ? (cb) => this.agyWorkerClient.onBinaryChanged(cb)
          : undefined,
      onBinaryReplacedWhenIdle: (result, trigger) =>
        this.restartAgyWorkerOnBinaryUpdate(result, trigger),
    });

    this.cliBinaryCoordinator.register({
      id: "codex-orchestrator",
      provider: "codex",
      isConnected: () =>
        typeof this.orchestratorClient.isConnected === "function" &&
        this.orchestratorClient.isConnected(),
      isIdle: () => this.isCodexOrchestratorIdle(),
      checkBinaryChanged: (opts) => safeCheck(this.orchestratorClient, opts),
      onBinaryChanged:
        typeof this.orchestratorClient.onBinaryChanged === "function"
          ? (cb) => this.orchestratorClient.onBinaryChanged(cb)
          : undefined,
      onBinaryReplacedWhenIdle: (result, trigger) =>
        this.restartCodexOrchestratorOnBinaryUpdate(result, trigger),
    });

    this.cliBinaryCoordinator.register({
      id: "codex-worker",
      provider: "codex",
      isConnected: () =>
        typeof this.workerClient.isConnected === "function" &&
        this.workerClient.isConnected(),
      isIdle: () => this.isCodexWorkerIdle(),
      checkBinaryChanged: (opts) => safeCheck(this.workerClient, opts),
      onBinaryChanged:
        typeof this.workerClient.onBinaryChanged === "function"
          ? (cb) => this.workerClient.onBinaryChanged(cb)
          : undefined,
      onBinaryReplacedWhenIdle: (result, trigger) =>
        this.restartCodexWorkerOnBinaryUpdate(result, trigger),
    });

    this.cliBinaryCoordinator.register({
      id: "codex-subagent",
      provider: "codex",
      isConnected: () =>
        typeof this.subagentCodexClient.isConnected === "function" &&
        this.subagentCodexClient.isConnected(),
      isIdle: () => this.isCodexSubagentIdle(),
      checkBinaryChanged: (opts) => safeCheck(this.subagentCodexClient, opts),
      onBinaryChanged:
        typeof this.subagentCodexClient.onBinaryChanged === "function"
          ? (cb) => this.subagentCodexClient.onBinaryChanged(cb)
          : undefined,
      onBinaryReplacedWhenIdle: (result, trigger) =>
        this.restartCodexSubagentOnBinaryUpdate(result, trigger),
    });

    this.cliBinaryCoordinator.register({
      id: "claude",
      provider: "claude",
      isConnected: () => this.claudeBinaryTracker.getRecordedFingerprint() !== null,
      isIdle: () => this.isClaudeCliIdle(),
      checkBinaryChanged: (opts) =>
        this.claudeBinaryTracker.checkForChange({ notify: false, bypassCache: opts?.bypassCache }),
      onBinaryChanged: (cb) => this.claudeBinaryTracker.onBinaryChanged(cb),
      onBinaryReplacedWhenIdle: (result) => this.refreshClaudeOnBinaryUpdate(result),
    });
  }

  public checkCliBinariesForUpdates(trigger: "periodic" | "focus" = "focus"): Promise<string[]> {
    return this.cliBinaryCoordinator.checkAll(trigger);
  }

  private isAgyOrchestratorIdle(): boolean {
    if (this.agyResponderLanes.some((l) => l.activeAssistantMessageId !== null)) return false;
    if (this.activeJobAgySessions.size > 0 || this.agyOrchestratorJobStartingCount > 0) return false;
    if (typeof this.agyOrchestratorClient.isBusy === "function" && this.agyOrchestratorClient.isBusy()) {
      return false;
    }
    return true;
  }

  private isAgyWorkerIdle(): boolean {
    if (this.activeAgyWorkerSessions.size > 0 || this.agyWorkerStartingCount > 0) return false;
    if (typeof this.agyWorkerClient.isBusy === "function" && this.agyWorkerClient.isBusy()) {
      return false;
    }
    return true;
  }

  private isCodexOrchestratorIdle(): boolean {
    if (this.responderLanes.some((l) => l.activeAssistantMessageId !== null)) return false;
    if (this.activeJobCodexTurns.size > 0 || this.codexOrchestratorStartingCount > 0) return false;
    if (
      typeof this.orchestratorClient.hasPendingRpc === "function" &&
      this.orchestratorClient.hasPendingRpc()
    ) {
      return false;
    }
    return true;
  }

  private isCodexWorkerIdle(): boolean {
    if (this.codexWorkerStartingCount > 0) return false;
    const hasRunningCodexTask = this.tasks.some(
      (t) =>
        (t.provider ?? "codex") === "codex" &&
        (Boolean(t.activeTurnId) || (t.status === "running" && t.landStatus !== "landing")),
    );
    if (hasRunningCodexTask) return false;
    if (
      typeof this.workerClient.hasPendingRpc === "function" &&
      this.workerClient.hasPendingRpc()
    ) {
      return false;
    }
    return true;
  }

  private isCodexSubagentIdle(): boolean {
    if (this.activeCodexSubagentTurns.size > 0 || this.codexSubagentStartingCount > 0) return false;
    if (
      typeof this.subagentCodexClient.hasPendingRpc === "function" &&
      this.subagentCodexClient.hasPendingRpc()
    ) {
      return false;
    }
    return true;
  }

  private isClaudeCliIdle(): boolean {
    if (this.activeCliResponders.size > 0) return false;
    if (this.jobClaudeMcpConfigPaths.size > 0) return false;
    for (const taskId of this.activeCliWorkers.keys()) {
      const task = this.tasks.find((t) => t.id === taskId);
      if (task?.provider === "claude") return false;
    }
    return true;
  }

  private async restartAgyOrchestratorOnBinaryUpdate(
    result: BinaryChangeCheckResult,
    trigger: BinaryChangeTrigger,
  ): Promise<void> {
    const lanesToClose = this.agyResponderLanes;
    this.agyResponderLanes = [];
    this.agyPrewarmPromise = null;
    if (this.agyOrchestratorClient.isConnected()) {
      await Promise.allSettled(
        lanesToClose.map((l) => this.agyOrchestratorClient.closeSession(l.sessionId)),
      );
      this.agyOrchestratorClient.stop();
    }
    invalidateExecutableCache("agy");
    clearAgyModelsMemoryCache();
    if (this.isShuttingDown) return;
    if (!result.current) {
      if (this.providers.agy.available) {
        this.providers = {
          ...this.providers,
          agy: {
            ...this.providers.agy,
            detail: `利用可能 (${this.providers.agy.models.length} models · ACP再接続待機)`,
          },
        };
        this.broadcastSnapshot();
      }
      return;
    }
    if (trigger !== "before_turn" && this.chatProvider === "agy" && this.providers.agy.available) {
      void this.ensureAgyReadyAndPrewarm();
    }
  }

  private async restartAgyWorkerOnBinaryUpdate(
    _result: BinaryChangeCheckResult,
    _trigger: BinaryChangeTrigger,
  ): Promise<void> {
    this.clearAgyWorkerIdleTimer();
    if (this.agyWorkerClient.isConnected()) {
      this.agyWorkerClient.stop();
    }
    invalidateExecutableCache("agy");
    clearAgyModelsMemoryCache();
  }

  private async restartCodexOrchestratorOnBinaryUpdate(
    result: BinaryChangeCheckResult,
    trigger: BinaryChangeTrigger,
  ): Promise<void> {
    this.responderLanes = [];
    this.codexPrewarmPromise = null;
    this.codexOrchestratorStoppedForRestart = true;
    if (
      typeof this.orchestratorClient.isConnected === "function" &&
      this.orchestratorClient.isConnected()
    ) {
      this.orchestratorClient.stop();
    }
    invalidateExecutableCache("codex");
    if (this.isShuttingDown || !result.current || trigger === "before_turn") {
      return;
    }
    if (typeof this.orchestratorClient.connect !== "function") {
      return;
    }
    const mcpConfig =
      this.codexOrchestratorMcpConfig ??
      (typeof this.orchestratorClient.getLastMcpConfig === "function"
        ? this.orchestratorClient.getLastMcpConfig()
        : undefined);
    try {
      await this.orchestratorClient.connect(mcpConfig);
      this.codexOrchestratorStoppedForRestart = false;
      if (!this.isShuttingDown && this.chatProvider === "codex" && this.providers.codex.available) {
        void this.prewarmIdleLane();
      }
    } catch {
      // Remain disconnected; next turn will reconnect via ensureCodexOrchestratorConnected()
    }
  }

  private async restartCodexWorkerOnBinaryUpdate(
    result: BinaryChangeCheckResult,
    trigger: BinaryChangeTrigger,
  ): Promise<void> {
    this.loadedCodexWorkerThreadIds.clear();
    this.codexWorkerHasRestarted = true;
    this.codexWorkerStoppedForRestart = true;
    if (
      typeof this.workerClient.isConnected === "function" &&
      this.workerClient.isConnected()
    ) {
      this.workerClient.stop();
    }
    invalidateExecutableCache("codex");
    if (this.isShuttingDown || !result.current || trigger === "before_turn") {
      return;
    }
    if (typeof this.workerClient.connect !== "function") {
      return;
    }
    const mcpConfig =
      this.codexWorkerMcpConfig ??
      (typeof this.workerClient.getLastMcpConfig === "function"
        ? this.workerClient.getLastMcpConfig()
        : undefined);
    try {
      await this.workerClient.connect(mcpConfig);
      this.codexWorkerStoppedForRestart = false;
    } catch {
      // Remain disconnected; next worker turn will reconnect via ensureCodexWorkerConnected()
    }
  }

  private async restartCodexSubagentOnBinaryUpdate(
    _result: BinaryChangeCheckResult,
    _trigger: BinaryChangeTrigger,
  ): Promise<void> {
    if (
      typeof this.subagentCodexClient.isConnected === "function" &&
      this.subagentCodexClient.isConnected()
    ) {
      this.subagentCodexClient.stop();
    }
    invalidateExecutableCache("codex");
  }

  private async refreshClaudeOnBinaryUpdate(result: BinaryChangeCheckResult): Promise<void> {
    invalidateExecutableCache("claude");
    if (result.current?.executablePath) {
      this.claudeBinaryTracker.recordSpawnedBinary(result.current.executablePath);
      return;
    }
    const freshBin = this.resolveClaudeExecutableFn();
    if (freshBin) {
      this.claudeBinaryTracker.recordSpawnedBinary(freshBin);
    } else {
      this.claudeBinaryTracker.clear();
    }
  }

  private refreshClaudeBinaryBeforeTurn(): void {
    const recorded = this.claudeBinaryTracker.getRecordedFingerprint();
    if (!recorded) {
      const bin = this.resolveClaudeExecutableFn();
      if (bin) {
        this.claudeBinaryTracker.recordSpawnedBinary(bin);
      }
      return;
    }
    const check = this.claudeBinaryTracker.checkForChange({ notify: false, bypassCache: true });
    if (check.changed) {
      invalidateExecutableCache("claude");
      const freshBin = check.current?.executablePath ?? this.resolveClaudeExecutableFn();
      if (freshBin) {
        this.claudeBinaryTracker.recordSpawnedBinary(freshBin);
      } else {
        this.claudeBinaryTracker.clear();
      }
    }
  }

  private async ensureCodexOrchestratorConnected(): Promise<void> {
    await this.cliBinaryCoordinator.prepareForTurn("codex-orchestrator");
    if (typeof this.orchestratorClient.isConnected !== "function") return;
    if (this.orchestratorClient.isConnected()) return;
    if (!this.codexOrchestratorStoppedForRestart && !this.codexOrchestratorMcpConfig) {
      return;
    }
    if (typeof this.orchestratorClient.connect !== "function") return;
    const mcpConfig =
      this.codexOrchestratorMcpConfig ??
      (typeof this.orchestratorClient.getLastMcpConfig === "function"
        ? this.orchestratorClient.getLastMcpConfig()
        : undefined);
    await this.orchestratorClient.connect(mcpConfig);
    this.codexOrchestratorStoppedForRestart = false;
  }

  private async ensureCodexWorkerConnected(): Promise<void> {
    await this.cliBinaryCoordinator.prepareForTurn("codex-worker");
    if (typeof this.workerClient.isConnected !== "function") return;
    if (this.workerClient.isConnected()) return;
    if (!this.codexWorkerStoppedForRestart && !this.codexWorkerMcpConfig) {
      return;
    }
    if (typeof this.workerClient.connect !== "function") return;
    const mcpConfig =
      this.codexWorkerMcpConfig ??
      (typeof this.workerClient.getLastMcpConfig === "function"
        ? this.workerClient.getLastMcpConfig()
        : undefined);
    await this.workerClient.connect(mcpConfig);
    this.codexWorkerStoppedForRestart = false;
  }

  public getRunningTasks(): AgentTask[] {
    return this.tasks.filter((t) => t.status === "running");
  }

  private getSnapshotTasks(): AgentTask[] {
    if (this.cachedTasksRef === this.tasks) {
      return this.cachedSnapshotTasks;
    }
    this.cachedTasksRef = this.tasks;
    this.cachedSnapshotTasks = this.tasks.map((t) => compactCompletedTaskForSnapshot(t));
    return this.cachedSnapshotTasks;
  }

  private getChatSessionSummaries(): ChatSessionSummary[] {
    if (this.cachedChatSessionsRef === this.chatSessions && !this.activeChatSessionDirty) {
      return this.cachedChatSessionSummaries;
    }
    if (this.activeChatSessionDirty) {
      this.syncActiveChatSession(false);
    }
    this.cachedChatSessionsRef = this.chatSessions;
    this.cachedChatSessionSummaries = this.chatSessions.map((s) => toChatSessionSummary(s));
    return this.cachedChatSessionSummaries;
  }

  public getTaskDetail(taskId: string): AgentTask | null {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) return null;
    return this.store.hydrateTaskWithArchive(task);
  }

  public async getTaskDetailAsync(taskId: string): Promise<AgentTask | null> {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) return null;
    return this.store.hydrateTaskWithArchiveAsync(task);
  }

  public getSnapshot(): AppSnapshot {
    const activeCodexLanes = this.responderLanes.filter((l) => l.activeAssistantMessageId !== null).length;
    const activeAgyLanes = this.agyResponderLanes.filter((l) => l.activeAssistantMessageId !== null).length;
    return {
      snapshotEpoch: this.snapshotEpoch,
      snapshotVersion: this.snapshotVersion,
      projects: this.projects,
      scanRoots: this.scanRoots,
      tasks: this.getSnapshotTasks(),
      messages: this.messages,
      activeChatSessionId: this.activeChatSessionId,
      activeChatUsage: this.getActiveChatUsageSummary(),
      chatSessions: this.getChatSessionSummaries(),
      browserTabs: this.browser.getTabs(),
      activeBrowserTabId: this.browser.getActiveTabId(),
      isPickingElement: this.browser.isPickingElement(),
      showTaskSidebar: this.showTaskSidebar,
      showBrowserPane: this.showBrowserPane,
      isConnected: this.isConnected,
      connectionStatus: this.connectionStatus,
      activeResponderCount: activeCodexLanes + activeAgyLanes + this.activeCliResponders.size,
      providers: this.providers,
      chatProvider: this.chatProvider,
      workerProvider: this.workerProvider,
      models: this.providers[this.chatProvider].models,
      chatModel: this.chatModel,
      chatEffort: this.chatEffort,
      workerModel: this.workerModel,
      workerEffort: this.workerEffort,
      defaultIntegrationMode: this.defaultIntegrationMode,
      autoLandOnComplete: this.autoLandOnComplete,
      preferredLanguage: this.preferredLanguage,
      voiceReadbackEnabled: this.voiceReadbackEnabled,
      voiceAutoSend: this.voiceAutoSend,
      remoteAccessEnabled: this.remoteAccessEnabled,
      remoteAccessPort: this.remoteAccessPort,
      remoteAccessToken: this.remoteAccessToken,
      remoteAccess: this.getRemoteAccessStatus(),
      tailnet: this.tailnetManager.getStateSnapshot(),
      usageRecords: this.usageRecords,
      usageBudgets: this.usageBudgets,
      quotaDisplayMode: this.quotaDisplayMode,
      providerQuotas: this.providerQuotas,
      subagentGuardrails: this.subagentGuardrails,
      codeReviewConfig: this.codeReviewConfig,
      inboxItems: this.inboxItems,
      scheduledJobs: this.scheduledJobs,
      desktopPet: this.desktopPetManager.getState(),
      credentials: this.credentialStore.getVaultSnapshot(),
      passkeys: this.passkeyStore.getVaultSnapshot(),
      lastErrorBanner: this.lastErrorBanner,
    };
  }

  public notifyBrowserChanged(options?: { persist?: boolean }): void {
    const shouldPersist = options?.persist !== false;
    if (shouldPersist) {
      const nextBrowserKey = this.computePersistedBrowserKey();
      if (nextBrowserKey !== this.lastPersistedBrowserKey) {
        this.lastPersistedBrowserKey = nextBrowserKey;
        this.schedulePersist();
      }
      this.broadcastSnapshot();
      return;
    }
    // Coalesce transient browser metadata updates (isLoading, console/network errors, picker state)
    // so rapid CDP / navigation events never storm IPC or disk writes.
    this.scheduleBroadcast();
  }

  private computePersistedBrowserKey(): string {
    const activeId = this.browser.getActiveTabId() ?? "";
    const tabs = this.browser
      .getTabs()
      .map((t) => `${t.id}\0${t.title}\0${t.url}\0${t.projectId ?? ""}`)
      .join("\n");
    return `${activeId}\n${tabs}`;
  }

  public async start(): Promise<void> {
    this.isShuttingDown = false;
    this.connectionStatus = "ローカルMCP & エージェント接続中...";
    this.lastErrorBanner = null;
    this.discoverLocalWorkspaceProjects();
    this.broadcastSnapshot();
    if (
      this.tasks.some(
        (t) =>
          t.status !== "running" &&
          t.status !== "queued" &&
          !this.hasActiveWorkerForTask(t) &&
          requiresLandBeforeDone(t),
      )
    ) {
      void this.reconcileAllProjectsUnlandedTasks({ retryErroredAutoLand: true });
    }

    try {
      if (!this.mcpServer) {
        this.mcpServer = new LocalMCPServer(
          conductorMCPTools(),
          (name, args, context) => this.handleMCPToolCall(name, args, context),
          {
            workerEndpoint: {
              tools: workerMCPTools(),
              handler: (name, args, auth) => this.handleWorkerMCPToolCall(name, args, auth),
              validateToken: (token, expected) =>
                this.subagentManager.validateWorkerToken(token, expected),
            },
            reviewerEndpoint: {
              tools: reviewerBrowserMCPTools(),
              handler: (name, args, auth) => this.handleReviewerMCPToolCall(name, args, auth),
              validateToken: (token, expected) => this.validateReviewerSessionToken(token, expected),
            },
          },
        );
        await this.mcpServer.start();
      }
      const mcpUrl = this.mcpServer.getUrl();
      if (!mcpUrl) throw new Error("Failed to start embedded MCP server");

      this.agyMcpConfig = {
        name: "conductor",
        url: mcpUrl,
        bearerToken: this.mcpServer.bearerToken,
      };

      // Prepare isolated MCP configs for AGY and Claude inside Conductor's userData directory.
      // Internal AGY orchestrator gets `caller=orchestrator` so it never sees or recursively invokes `send_to_main_chat`,
      // while `claude-mcp.json` keeps the bare `/mcp` URL for external MCP clients (e.g. yui-room Voice Gateway).
      const orchestratorMcpUrl = appendUrlQueryParam(mcpUrl, "caller", "orchestrator");
      writeAgyOrchestratorMcpPlugin(
        this.store.baseDir,
        orchestratorMcpUrl,
        this.mcpServer.bearerToken,
      );
      this.claudeMcpConfigPath = writeClaudeMcpConfig(
        this.store.baseDir,
        mcpUrl,
        this.mcpServer.bearerToken,
      );

      // Probe & initialize Codex, AGY, and Claude in parallel
      await Promise.all([
        this.initCodexProvider(mcpUrl, this.mcpServer.bearerToken),
        this.initAgyProvider(),
        this.initClaudeProvider(),
      ]);

      // Pick an available default provider if the currently selected one isn't installed
      if (!this.providers[this.chatProvider].available) {
        const fallback = (["codex", "agy", "claude"] as AgentProvider[]).find(
          (p) => this.providers[p].available,
        );
        if (fallback) this.chatProvider = fallback;
      }
      if (!this.providers[this.workerProvider].available) {
        const fallback = (["codex", "agy", "claude"] as AgentProvider[]).find(
          (p) => this.providers[p].available,
        );
        if (fallback) this.workerProvider = fallback;
      }

      this.ensureValidChatModelForProvider();
      this.ensureValidWorkerModelForProvider();

      const readyLabels = (["codex", "agy", "claude"] as AgentProvider[])
        .filter((p) => this.providers[p].available)
        .map((p) => this.providers[p].label);

      this.isConnected = readyLabels.length > 0;
      this.connectionStatus =
        readyLabels.length > 0 ? `${readyLabels.join(" / ")} 利用可能` : "利用可能なCLIなし";
      if (this.remoteAccessEnabled && this.remoteServer && !this.remoteServer.isRunning()) {
        await this.remoteServer.start({
          port: this.remoteAccessPort,
          token: this.remoteAccessToken,
        });
      }
      this.persist();
      this.broadcastSnapshot();
      this.scheduledJobScheduler.start();
      this.cliBinaryCoordinator.start();
      void this.desktopPetManager
        .syncOnConductorStart({
          enabled: this.desktopPetEnabled,
          stopOnQuit: this.desktopPetStopOnQuit,
        })
        .catch(() => {});

      if (this.pendingAutoResumeTaskIds.length > 0 && !this.isShuttingDown) {
        void this.resumePendingInterruptedTasks();
      }

      if (this.providers.codex.available) {
        void this.discoverCodexHistoryProjects();
        void this.prewarmIdleLane();
      }
      if (this.chatProvider === "agy" && this.providers.agy.available) {
        if (this.agyOrchestratorClient.isConnected() && this.agyResponderLanes.length > 0) {
          void this.syncIdleAgyLanesModel();
        } else {
          void this.ensureAgyReadyAndPrewarm();
        }
      }
    } catch (err) {
      this.isConnected = false;
      this.connectionStatus = "接続エラー";
      this.lastErrorBanner = err instanceof Error ? err.message : String(err);
      if (this.pendingAutoResumeTaskIds.length > 0) {
        this.failPendingInterruptedTasks(
          `起動時の初期化エラーのため自動再開できませんでした: ${this.lastErrorBanner}`,
        );
      }
      this.broadcastSnapshot();
    }
  }

  private async initCodexProvider(mcpUrl: string, bearerToken: string): Promise<void> {
    if (!resolveCodexExecutable()) {
      this.providers = {
        ...this.providers,
        codex: { id: "codex", label: "Codex", available: false, detail: "codex CLI 未検出", models: [] },
      };
      return;
    }
    try {
      const workerMcpUrl = this.mcpServer?.getWorkerUrl();
      const orchMcpConfig: CodexMCPConfig = {
        serverName: "conductor",
        url: appendUrlQueryParam(mcpUrl, "caller", "orchestrator"),
        bearerTokenEnvVar: "CONDUCTOR_MCP_TOKEN",
        bearerToken,
      };
      const workerMcpConfig: CodexMCPConfig | undefined = workerMcpUrl
        ? {
            serverName: "conductor_worker",
            url: workerMcpUrl,
            bearerTokenEnvVar: "CONDUCTOR_WORKER_MCP_TOKEN",
            bearerToken,
          }
        : undefined;
      this.codexOrchestratorMcpConfig = orchMcpConfig;
      this.codexWorkerMcpConfig = workerMcpConfig;
      this.codexOrchestratorStoppedForRestart = false;
      this.codexWorkerStoppedForRestart = false;
      await Promise.all([
        this.orchestratorClient.connect(orchMcpConfig),
        this.workerClient.connect(workerMcpConfig),
      ]);
      const models = await this.orchestratorClient.listModels().catch(() => []);
      this.providers = {
        ...this.providers,
        codex: {
          id: "codex",
          label: "Codex",
          available: true,
          detail: `接続済み (${models.length} models)`,
          models,
        },
      };
      void this.refreshProviderQuotas();
    } catch (err) {
      this.providers = {
        ...this.providers,
        codex: {
          id: "codex",
          label: "Codex",
          available: false,
          detail: err instanceof Error ? err.message : "接続失敗",
          models: [],
        },
      };
    }
  }

  private async initAgyProvider(): Promise<void> {
    if (!this.agyOrchestratorClient.isAvailable()) {
      this.providers = {
        ...this.providers,
        agy: { id: "agy", label: "AGY", available: false, detail: "agy CLI 未検出", models: [] },
      };
      return;
    }

    // Eagerly start resident `agy acp` when AGY is the active Orchestrator provider;
    // otherwise stay lazy (zero background process until switched to AGY).
    if (this.chatProvider === "agy") {
      let prewarmedSessionIdToClose: string | null = null;
      try {
        const epoch = this.chatSessionEpoch;
        await this.ensureAgyOrchestratorConnected();
        const preferredSessionId = this.getPreferredResumableAgySessionId();
        const { lane: prewarmed } = await this.createOrResumeAgyLane(
          null,
          this.chatModel,
          this.chatEffort,
          preferredSessionId,
        );
        prewarmedSessionIdToClose = prewarmed.sessionId;
        if (epoch === this.chatSessionEpoch) {
          this.agyResponderLanes.push(prewarmed);
          prewarmedSessionIdToClose = null;
        } else {
          void this.agyOrchestratorClient.closeSession(prewarmed.sessionId);
          prewarmedSessionIdToClose = null;
        }
        const acpModels = this.agyOrchestratorClient.getCachedModels();
        let models: ModelOption[];
        if (acpModels.length > 0) {
          models = acpModels;
          saveCachedAgyModels(this.store.baseDir, acpModels);
          this.agyModelsNeedsRefresh = false;
        } else {
          const probe = await this.agyModelsLoader({ cacheDir: this.store.baseDir });
          models = probe.models;
          this.agyModelsNeedsRefresh =
            probe.source !== "live" && probe.source !== "memory-cache";
        }
        this.providers = {
          ...this.providers,
          agy: {
            id: "agy",
            label: "AGY",
            available: true,
            detail: `ACP 常駐接続済み (${models.length} models)`,
            models,
          },
        };
        if (this.agyModelsNeedsRefresh) {
          this.scheduleAgyModelsBackgroundRefresh();
        }
        return;
      } catch {
        if (prewarmedSessionIdToClose) {
          void this.agyOrchestratorClient.closeSession(prewarmedSessionIdToClose);
        }
        const cachedFromAcp = this.agyOrchestratorClient.getCachedModels();
        if (cachedFromAcp.length > 0) {
          saveCachedAgyModels(this.store.baseDir, cachedFromAcp);
          this.agyModelsNeedsRefresh = false;
          this.providers = {
            ...this.providers,
            agy: {
              id: "agy",
              label: "AGY",
              available: true,
              detail: this.agyOrchestratorClient.isConnected()
                ? `ACP 常駐接続済み (${cachedFromAcp.length} models)`
                : `利用可能 (${cachedFromAcp.length} models · ACP待機)`,
              models: cachedFromAcp,
            },
          };
          return;
        }
        // Fall back to CLI model probe; ACP will reconnect lazily on first message
      }
    }

    const probe = await this.agyModelsLoader({ cacheDir: this.store.baseDir });
    this.agyModelsNeedsRefresh = probe.source !== "live" && probe.source !== "memory-cache";
    this.providers = {
      ...this.providers,
      agy: {
        id: "agy",
        label: "AGY",
        available: true,
        detail: `利用可能 (${probe.models.length} models · ACP待機)`,
        models: probe.models,
      },
    };
    if (this.agyModelsNeedsRefresh) {
      this.scheduleAgyModelsBackgroundRefresh();
    }
  }

  private clearAgyModelsRefreshTimer(): void {
    if (this.agyModelsRefreshTimer) {
      clearTimeout(this.agyModelsRefreshTimer);
      this.agyModelsRefreshTimer = null;
    }
  }

  private scheduleAgyModelsBackgroundRefresh(delayMs = 3_000): void {
    if (
      this.isShuttingDown ||
      this.agyModelsRefreshTimer ||
      this.agyModelsRefreshInFlight ||
      !this.agyOrchestratorClient.isAvailable()
    ) {
      return;
    }
    this.agyModelsRefreshTimer = setTimeout(() => {
      this.agyModelsRefreshTimer = null;
      void this.refreshAgyModelsInBackground();
    }, delayMs);
    this.agyModelsRefreshTimer.unref?.();
  }

  private refreshAgyModelsInBackground(): Promise<void> {
    if (this.isShuttingDown || !this.agyOrchestratorClient.isAvailable()) {
      return Promise.resolve();
    }
    if (this.agyModelsRefreshInFlight) {
      return this.agyModelsRefreshInFlight;
    }
    const run = (async () => {
      try {
        const probe = await this.agyModelsLoader({
          cacheDir: this.store.baseDir,
          forceRefresh: true,
        });
        if (this.isShuttingDown) return;
        if (
          (probe.source === "live" || probe.source === "memory-cache") &&
          probe.models.length > 0
        ) {
          this.applyDiscoveredAgyModels(probe.models);
        }
      } catch {
        // Non-fatal background refresh
      }
    })().finally(() => {
      if (this.agyModelsRefreshInFlight === run) {
        this.agyModelsRefreshInFlight = null;
      }
    });
    this.agyModelsRefreshInFlight = run;
    return run;
  }

  private applyDiscoveredAgyModels(
    rawModels: readonly ModelOption[],
    options?: { persist?: boolean; broadcast?: boolean },
  ): void {
    if (rawModels.length === 0) return;
    const models = normalizeAgyModelDefaults(rawModels);
    saveCachedAgyModels(this.store.baseDir, models);
    this.agyModelsNeedsRefresh = false;
    this.clearAgyModelsRefreshTimer();

    const currentModels = this.providers.agy.models;
    const modelsChanged =
      currentModels.length !== models.length ||
      currentModels.some(
        (m, idx) =>
          m.model !== models[idx]?.model ||
          m.displayName !== models[idx]?.displayName ||
          m.isDefault !== models[idx]?.isDefault,
      );

    const prevChatModel = this.chatModel;
    const prevWorkerModel = this.workerModel;
    const detail = this.agyOrchestratorClient.isConnected()
      ? `ACP 常駐接続済み (${models.length} models)`
      : `利用可能 (${models.length} models · ACP待機)`;

    if (modelsChanged || this.providers.agy.detail !== detail || !this.providers.agy.available) {
      this.providers = {
        ...this.providers,
        agy: {
          ...this.providers.agy,
          available: true,
          detail,
          models,
        },
      };
    }

    this.ensureValidChatModelForProvider();
    this.ensureValidWorkerModelForProvider();

    const selectionChanged =
      this.chatModel !== prevChatModel || this.workerModel !== prevWorkerModel;

    if (selectionChanged && options?.persist !== false) {
      this.schedulePersist();
    }
    if ((modelsChanged || selectionChanged) && options?.broadcast !== false) {
      this.scheduleBroadcast();
    }
  }

  private handleInvalidAgyModelDetected(
    invalidModel: string,
    fallbackSessionModel?: string | null,
  ): void {
    const trimmed = invalidModel.trim();
    if (!trimmed) return;

    const filtered = this.providers.agy.models.filter((m) => m.model !== trimmed);
    const nextModels =
      filtered.length > 0
        ? normalizeAgyModelDefaults(filtered)
        : fallbackAgyModels().filter((m) => m.model !== trimmed);

    if (filtered.length > 0) {
      saveCachedAgyModels(this.store.baseDir, nextModels);
    }

    const detail = this.agyOrchestratorClient.isConnected()
      ? `ACP 常駐接続済み (${nextModels.length} models)`
      : `利用可能 (${nextModels.length} models · ACP待機)`;

    this.providers = {
      ...this.providers,
      agy: {
        ...this.providers.agy,
        detail,
        models: nextModels,
      },
    };

    if (this.chatProvider === "agy" && (!this.chatModel || this.chatModel === trimmed)) {
      const preferredFallback =
        fallbackSessionModel &&
        fallbackSessionModel !== trimmed &&
        (nextModels.length === 0 || nextModels.some((m) => m.model === fallbackSessionModel))
          ? fallbackSessionModel
          : null;
      this.chatModel = fastestAgyModel(nextModels) ?? preferredFallback ?? null;
      this.chatEffort = null;
    }

    if (this.workerProvider === "agy" && (!this.workerModel || this.workerModel === trimmed)) {
      this.workerModel =
        strongestAgyModel(nextModels) ??
        (fallbackSessionModel && fallbackSessionModel !== trimmed ? fallbackSessionModel : null);
      this.workerEffort = null;
    }

    this.agyModelsNeedsRefresh = true;
    this.schedulePersist();
    this.scheduleBroadcast();
    this.scheduleAgyModelsBackgroundRefresh(250);
  }

  private resolveEffectiveAgyWorkerModel(requestedModel: string | null | undefined): string | null {
    const acpModels = this.agyWorkerClient.getCachedModels();
    const authoritative =
      acpModels.length > 0 ? acpModels : this.providers.agy.models;
    return resolveValidAgyModel(requestedModel, authoritative, "strong");
  }

  private async initClaudeProvider(): Promise<void> {
    const claudeBin = this.resolveClaudeExecutableFn();
    if (!claudeBin) {
      this.claudeBinaryTracker.clear();
      this.providers = {
        ...this.providers,
        claude: { id: "claude", label: "Claude", available: false, detail: "claude CLI 未検出", models: [] },
      };
      return;
    }
    this.claudeBinaryTracker.recordSpawnedBinary(claudeBin);
    const models = defaultClaudeModels();
    this.providers = {
      ...this.providers,
      claude: {
        id: "claude",
        label: "Claude",
        available: true,
        detail: "利用可能 (Claude Code)",
        models,
      },
    };
  }

  private ensureValidChatModelForProvider(): void {
    const models = this.providers[this.chatProvider].models;
    if (models.length === 0) return;
    if (!this.chatModel || !models.some((m) => m.model === this.chatModel)) {
      if (this.chatProvider === "agy") {
        this.chatModel = fastestAgyModel(models);
        this.chatEffort = null;
      } else {
        const def = models.find((m) => m.isDefault) ?? models[0];
        this.chatModel = def.model;
        this.chatEffort = fastestEffortForModel(def);
      }
    } else if (this.chatProvider === "agy") {
      this.chatEffort = null;
    } else {
      const found = models.find((m) => m.model === this.chatModel);
      if (found && found.supportedEfforts.length > 0 && (!this.chatEffort || !found.supportedEfforts.includes(this.chatEffort))) {
        this.chatEffort = fastestEffortForModel(found);
      }
    }
  }

  private ensureValidWorkerModelForProvider(): void {
    const models = this.providers[this.workerProvider].models;
    if (models.length === 0) return;
    if (!this.workerModel || !models.some((m) => m.model === this.workerModel)) {
      if (this.workerProvider === "agy") {
        this.workerModel = strongestAgyModel(models);
        this.workerEffort = null;
      } else {
        const def = models.find((m) => m.isDefault) ?? models[0];
        this.workerModel = def.model;
        this.workerEffort = def.defaultEffort;
      }
    } else if (this.workerProvider === "agy") {
      this.workerEffort = null;
    } else {
      const found = models.find((m) => m.model === this.workerModel);
      if (found && found.supportedEfforts.length > 0 && (!this.workerEffort || !found.supportedEfforts.includes(this.workerEffort))) {
        this.workerEffort = found.defaultEffort;
      }
    }
  }

  private discoverLocalWorkspaceProjects(): void {
    const home = os.homedir();
    const defaultDocs = canonicalDirectory(path.join(home, "Documents"));
    const customRoots = this.scanRoots
      .map((dir) => ({ dir, requireGitOnly: false }));
    const roots: Array<{ dir: string; requireGitOnly: boolean }> = [
      ...customRoots,
      ...(defaultDocs && !this.scanRoots.includes(defaultDocs)
        ? [{ dir: defaultDocs, requireGitOnly: false }]
        : []),
      { dir: home, requireGitOnly: true },
    ];
    const seeds = scanLocalProjectSeeds({ roots, excludePaths: [this.store.baseDir] });
    this.projects = mergeDiscoveredProjects({
      existing: this.projects,
      seeds,
      excludePaths: [this.store.baseDir],
      resolveGitBranchForTopN: 25,
    });
    this.schedulePersist();
  }

  public scanDirectoryAndRegisterProjects(dirPath: string): Project[] {
    const canonical = canonicalDirectory(dirPath);
    if (!canonical) return [];
    if (!this.scanRoots.includes(canonical)) {
      this.scanRoots = [...this.scanRoots, canonical];
    }
    const beforePaths = new Set(this.projects.map((p) => p.path));
    const seeds = scanLocalProjectSeeds({
      roots: [{ dir: canonical, requireGitOnly: false }],
      excludePaths: [this.store.baseDir],
    });
    this.projects = mergeDiscoveredProjects({
      existing: this.projects,
      seeds,
      excludePaths: [this.store.baseDir],
      resolveGitBranchForTopN: 30,
    });
    this.persist();
    this.broadcastSnapshot();
    return this.projects.filter((p) => !beforePaths.has(p.path));
  }

  public async rescanAllProjects(): Promise<void> {
    this.discoverLocalWorkspaceProjects();
    this.reconcileAllUnlandedTasks({ allowNoChanges: false });
    await this.reconcileAllProjectsUnlandedTasks({ retryErroredAutoLand: true });
    this.broadcastSnapshot();
    if (this.isConnected) {
      await this.discoverCodexHistoryProjects();
    }
  }

  private async discoverCodexHistoryProjects(): Promise<void> {
    try {
      const cwds = await this.orchestratorClient.listRecentThreadCwds(150);
      if (cwds.length === 0) return;
      const seeds = cwds.map((item) => ({
        path: item.cwd,
        source: "codex_history" as const,
        lastActiveAt: item.updatedAtMs,
      }));
      this.projects = mergeDiscoveredProjects({
        existing: this.projects,
        seeds,
        excludePaths: [this.store.baseDir],
        resolveGitBranchForTopN: 30,
      });
      this.schedulePersist();
      this.broadcastSnapshot();
    } catch {
      // non-fatal if thread/list is unavailable
    }
  }

  public async dispose(): Promise<void> {
    return this.shutdown();
  }

  public async shutdown(): Promise<void> {
    this.isShuttingDown = true;
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    if (this.snapshotTimer) {
      clearTimeout(this.snapshotTimer);
      this.snapshotTimer = null;
    }
    if (this.focusReconcileTimer) {
      clearTimeout(this.focusReconcileTimer);
      this.focusReconcileTimer = null;
    }
    this.clearAgyModelsRefreshTimer();
    this.cliBinaryCoordinator.dispose();
    this.claudeBinaryTracker.dispose();
    this.loadedCodexWorkerThreadIds.clear();
    this.codexOrchestratorStartingCount = 0;
    this.codexWorkerStartingCount = 0;
    this.codexSubagentStartingCount = 0;
    this.agyOrchestratorJobStartingCount = 0;
    this.agyWorkerStartingCount = 0;
    this.focusReconcileInFlight = false;
    this.repoRootCache.clear();
    const pendingNetworkRecoveryIds = this.cancelAllPendingNetworkRecoveries({
      resetAttempts: true,
    });
    const marked = markTasksForAutoResumeOnShutdown(this.tasks, [
      ...this.pendingAutoResumeTaskIds,
      ...pendingNetworkRecoveryIds,
    ]);
    if (marked.markedTaskIds.length > 0) {
      this.tasks = marked.tasks;
    }
    this.pendingAutoResumeTaskIds = [];
    this.codexWorkerLastError.clear();
    this.userStoppedCodexTaskIds.clear();
    this.cancelledCodexWorkerTurnIds.clear();
    this.completedCodexWorkerTurnIds.clear();
    this.steeredCodexWorkerTurnIds.clear();
    this.manuallyOverriddenCodexTurnIds.clear();
    this.manuallyOverriddenCliGenerations.clear();
    this.codexInFlightTurnStartTasks.clear();
    this.codexPendingThreadBindings.clear();
    this.activeConflictResolveTaskIds.clear();
    this.pendingUserActionTaskIds.clear();
    this.chromeCsvImportManager.clearAll();
    // Wait for any in-flight async save to finish releasing its lock before running the final synchronous persist
    if (this.persistAsyncPromise) {
      await this.persistAsyncPromise;
    }
    if (this.store.hasPendingAsyncSave()) {
      await this.store.flushAsyncSaves();
    }
    // Persist auto-resume flags (and flush any pending debounced persist) BEFORE terminating any child worker processes
    this.persist();
    await this.reviewManager.cancelAll();
    this.activeReviewFixLoopState.clear();
    this.reviewerSessionTokens.clear();
    await this.subagentManager.cancelAll("Conductor の終了により中断されました");
    for (const [taskId] of [...this.workerClaudeMcpConfigPaths.entries()]) {
      this.cleanupWorkerClaudeMcpConfig(taskId);
    }
    this.activeCodexSubagentTurns.clear();
    this.activeAgyWorkerSessions.clear();
    for (const r of this.activeCliResponders.values()) r.cancel();
    this.activeCliResponders.clear();
    for (const assistantId of [...this.claudeTurnMcpConfigPaths.keys()]) {
      this.cleanupClaudeTurnMcpConfig(assistantId);
    }
    this.inFlightMcpToolCalls.clear();
    this.pendingUnattributedMcpRefs = [];
    this.clearAllMessageCompletionWaiters();
    for (const [taskId, w] of this.activeCliWorkers.entries()) {
      this.bumpCliWorkerGeneration(taskId);
      w.cancel();
    }
    this.activeCliWorkers.clear();
    this.cliWorkerGenerations.clear();
    this.codexWorkerOutputTrackers.clear();
    this.codexWorkerPendingUsage.clear();
    this.codexThreadLastTotalUsage.clear();
    this.failedResumeIds.clear();
    this.rebindContextNeeded.clear();
    this.cancelledCodexTurns.clear();
    this.interruptingCodexThreadIds.clear();
    this.activeProjectReconcileRepos.clear();
    this.jobRunUpsertCounts.clear();
    this.activeChatUsageMemo.clear();
    this.workerTaskParentMap.clear();
    this.workerTaskSpawnCounts.clear();
    for (const lane of this.agyResponderLanes) {
      if (lane.activeAssistantMessageId) {
        lane.cancelled = true;
        this.agyOrchestratorClient.cancelSession(lane.sessionId);
      }
    }
    this.agyResponderLanes = [];
    this.claudeResponderLanes = [];
    this.activeTurnMetrics.clear();
    this.agyPrewarmPromise = null;
    this.clearAgyWorkerIdleTimer();
    for (const sid of this.activeJobAgySessions.keys()) {
      this.agyOrchestratorClient.cancelSession(sid);
      void this.agyOrchestratorClient.closeSession(sid);
    }
    for (const sid of this.activeAgyWorkerSessions.keys()) {
      this.agyWorkerClient.cancelSession(sid);
      void this.agyWorkerClient.closeSession(sid);
    }
    this.activeAgyWorkerSessions.clear();
    this.agyOrchestratorClient.stop();
    this.agyWorkerClient.stop();
    this.orchestratorClient.stop();
    this.workerClient.stop();
    this.subagentCodexClient.stop();
    this.scheduledJobScheduler.stop();
    for (const [jobId, cfgPath] of this.jobClaudeMcpConfigPaths.entries()) {
      removeWorkerClaudeMcpConfig(cfgPath);
      this.jobClaudeMcpConfigPaths.delete(jobId);
    }
    this.activeJobCodexTurns.clear();
    this.activeJobAgySessions.clear();
    this.tailnetManager.dispose();
    await this.desktopPetManager.syncOnConductorShutdown();
    if (this.remoteServer) {
      await this.remoteServer.stop();
    }
    if (this.mcpServer) {
      await this.mcpServer.stop();
    }
    if (this.persistAsyncPromise) {
      await this.persistAsyncPromise;
    }
    await this.store.flushAsyncSaves();
    this.flushPendingPersist();
    await this.orchestratorMetricsLogger.close();
  }

  // MARK: - Desktop Pet (macOS Companion)

  public getDesktopPetState(): DesktopPetState {
    return this.desktopPetManager.getState();
  }

  public async setDesktopPetEnabled(enabled: boolean): Promise<DesktopPetState> {
    this.desktopPetEnabled = Boolean(enabled);
    this.schedulePersist();
    const state = await this.desktopPetManager.setEnabled(this.desktopPetEnabled);
    this.broadcastSnapshot();
    return state;
  }

  public setDesktopPetStopOnQuit(stopOnQuit: boolean): DesktopPetState {
    this.desktopPetStopOnQuit = Boolean(stopOnQuit);
    this.schedulePersist();
    const state = this.desktopPetManager.setStopOnQuit(this.desktopPetStopOnQuit);
    this.broadcastSnapshot();
    return state;
  }

  public async updateDesktopPetPreferences(
    patch: Partial<Omit<DesktopPetPreferences, "version">>,
  ): Promise<DesktopPetState> {
    const state = await this.desktopPetManager.updatePreferences(patch);
    this.broadcastSnapshot();
    return state;
  }

  public async controlDesktopPet(
    input: DesktopPetControlInput,
  ): Promise<DesktopPetControlResult> {
    if (input.action === "start" && !this.desktopPetEnabled) {
      this.desktopPetEnabled = true;
      this.schedulePersist();
    }
    const res = await this.desktopPetManager.control(input);
    this.broadcastSnapshot();
    return res;
  }

  public async customizeDesktopPet(
    input: DesktopPetCustomizeInput,
  ): Promise<DesktopPetCustomizeResult> {
    const res = await this.desktopPetManager.customize(input);
    this.broadcastSnapshot();
    return res;
  }

  public async applyDesktopPetRoomPreset(
    theme: DesktopPetRoomTheme,
  ): Promise<DesktopPetCustomizeResult> {
    const res = await this.desktopPetManager.applyRoomPreset(theme);
    this.broadcastSnapshot();
    return res;
  }

  public ensureDesktopPetFolderPath(): string {
    return this.desktopPetManager.ensureInitializedSync().dataDir;
  }

  private buildDesktopPetOpsContext(): DesktopPetOpsContext {
    return {
      getDesktopPetState: () => this.getDesktopPetState(),
      setDesktopPetEnabled: (enabled) => this.setDesktopPetEnabled(enabled),
      setDesktopPetStopOnQuit: (stopOnQuit) => this.setDesktopPetStopOnQuit(stopOnQuit),
      controlDesktopPet: (input) => this.controlDesktopPet(input),
      customizeDesktopPet: (input) => this.customizeDesktopPet(input),
    };
  }

  // MARK: - Settings & Layout

  public setLayout(patch: { showTaskSidebar?: boolean; showBrowserPane?: boolean }): void {
    if (typeof patch.showTaskSidebar === "boolean") this.showTaskSidebar = patch.showTaskSidebar;
    if (typeof patch.showBrowserPane === "boolean") this.showBrowserPane = patch.showBrowserPane;
    this.schedulePersist();
    this.broadcastSnapshot();
  }

  public setChatProvider(provider: AgentProvider): void {
    const previousProvider = this.chatProvider;
    this.chatProvider = provider;
    this.chatModel = null;
    this.chatEffort = null;
    this.ensureValidChatModelForProvider();
    this.persist();
    this.broadcastSnapshot();

    if (provider === "agy" && this.providers.agy.available) {
      if (this.agyModelsNeedsRefresh) {
        void this.refreshAgyModelsInBackground();
      }
      void this.ensureAgyReadyAndPrewarm();
    } else if (previousProvider === "agy" && provider !== "agy") {
      void this.shutdownAgyOrchestratorIfIdle();
    }
  }

  public setWorkerProvider(provider: AgentProvider): void {
    this.workerProvider = provider;
    this.workerModel = null;
    this.workerEffort = null;
    this.ensureValidWorkerModelForProvider();
    this.persist();
    this.broadcastSnapshot();
    if (provider === "agy" && this.providers.agy.available && this.agyModelsNeedsRefresh) {
      void this.refreshAgyModelsInBackground();
    }
  }

  public setChatModel(model: string, effort?: string): void {
    this.chatModel = model;
    if (effort !== undefined) {
      this.chatEffort = effort || null;
    } else if (this.chatProvider === "agy") {
      this.chatEffort = null;
    } else {
      const found = this.providers[this.chatProvider].models.find((m) => m.model === model);
      if (found && (!this.chatEffort || !found.supportedEfforts.includes(this.chatEffort))) {
        this.chatEffort = fastestEffortForModel(found);
      }
    }
    this.persist();
    this.broadcastSnapshot();

    if (this.chatProvider === "agy" && this.agyOrchestratorClient.isConnected()) {
      void this.syncIdleAgyLanesModel();
    }
  }

  public setWorkerModel(model: string, effort?: string): void {
    this.workerModel = model;
    if (effort !== undefined) {
      this.workerEffort = effort || null;
    } else if (this.workerProvider === "agy") {
      this.workerEffort = null;
    } else {
      const found = this.providers[this.workerProvider].models.find((m) => m.model === model);
      if (found && (!this.workerEffort || !found.supportedEfforts.includes(this.workerEffort))) {
        this.workerEffort = found.defaultEffort;
      }
    }
    this.persist();
    this.broadcastSnapshot();
  }

  public dismissError(): void {
    this.lastErrorBanner = null;
    this.broadcastSnapshot();
  }

  public setDefaultIntegrationMode(mode: IntegrationMode): void {
    if (!isValidIntegrationMode(mode)) return;
    this.defaultIntegrationMode = mode;
    this.persist();
    this.broadcastSnapshot();
  }

  public setAutoLandOnComplete(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.autoLandOnComplete === next) return;
    this.autoLandOnComplete = next;
    this.persist();
    this.broadcastSnapshot();
  }

  public setPreferredLanguage(language: PreferredLanguage): void {
    if (!isValidPreferredLanguage(language)) return;
    if (this.preferredLanguage === language) return;
    this.preferredLanguage = language;
    this.persist();
    this.broadcastSnapshot();
    this.refreshIdleOrchestratorLanes();
    void this.browser.syncAutofillAllTabs?.();
  }

  public setVoiceReadbackEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    if (!next) {
      this.onVoiceReadbackDisabled?.();
    }
    if (this.voiceReadbackEnabled === next) return;
    this.voiceReadbackEnabled = next;
    this.persist();
    this.broadcastSnapshot();
  }

  public setVoiceAutoSend(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.voiceAutoSend === next) return;
    this.voiceAutoSend = next;
    this.persist();
    this.broadcastSnapshot();
  }

  public clearUsageRecords(): void {
    if (this.usageRecords.length === 0) return;
    this.usageRecords = [];
    this.persist();
    this.broadcastSnapshot();
  }

  public setUsageBudgets(budgets: UsageBudgetSettings): void {
    this.usageBudgets = normalizeUsageBudgetSettings(budgets);
    this.persist();
    this.broadcastSnapshot();
  }

  public setQuotaDisplayMode(mode: QuotaDisplayMode): void {
    if (!isValidQuotaDisplayMode(mode)) return;
    if (this.quotaDisplayMode === mode) return;
    this.quotaDisplayMode = mode;
    this.persist();
    this.broadcastSnapshot();
  }

  public getSubagentGuardrails(): SubagentGuardrailConfig {
    return this.subagentManager.getConfig();
  }

  public setSubagentGuardrails(
    patch: Partial<SubagentGuardrailConfig>,
  ): SubagentGuardrailConfig {
    const updated = this.subagentManager.updateConfig(patch);
    this.subagentGuardrails = updated;
    this.persist();
    this.broadcastSnapshot();
    return updated;
  }

  public getCodeReviewConfig(): CodeReviewConfig {
    return normalizeCodeReviewConfig(this.codeReviewConfig);
  }

  public setCodeReviewConfig(patch: Partial<CodeReviewConfig>): CodeReviewConfig {
    const effectivePatch: Partial<CodeReviewConfig> = { ...patch };
    if (
      "reviewerProvider" in effectivePatch &&
      effectivePatch.reviewerProvider !== this.codeReviewConfig.reviewerProvider &&
      !("reviewerModel" in effectivePatch)
    ) {
      effectivePatch.reviewerModel = null;
    }
    const updated = normalizeCodeReviewConfig(effectivePatch, this.codeReviewConfig);
    this.codeReviewConfig = updated;
    this.persist();
    this.broadcastSnapshot();
    if (
      updated.modelStrategy === "fixed" &&
      updated.reviewerProvider === "agy" &&
      this.providers.agy.available &&
      this.agyModelsNeedsRefresh
    ) {
      void this.refreshAgyModelsInBackground();
    }
    return updated;
  }

  public setProjectReviewConfig(
    projectId: string,
    config: Partial<CodeReviewConfig> | null,
  ): void {
    const normalized = config ? normalizeProjectReviewConfigPatch(config) : null;
    this.projects = this.projects.map((p) =>
      p.id === projectId ? { ...p, reviewConfig: normalized } : p,
    );
    this.persist();
    this.broadcastSnapshot();
  }

  public getEffectiveReviewConfigForTask(
    task: Pick<AgentTask, "projectId" | "projectPath">,
    runtimeOverride?: Partial<CodeReviewConfig> | null,
  ): CodeReviewConfig {
    const project =
      (task.projectId ? this.projects.find((p) => p.id === task.projectId) : null) ??
      (task.projectPath ? this.projects.find((p) => p.path === task.projectPath) : null) ??
      null;
    const fileConfig = readProjectReviewConfig(task.projectPath ?? project?.path ?? null);
    return mergeEffectiveCodeReviewConfig({
      globalConfig: this.codeReviewConfig,
      fileConfig,
      projectConfig: project?.reviewConfig ?? null,
      runtimeOverride,
    });
  }

  public async runTaskReview(
    taskIdOrCode: string,
    options?: RunTaskReviewOptions,
  ): Promise<{ ok: boolean; round?: number; error?: string }> {
    const task = this.resolveTaskByIdOrCode(taskIdOrCode);
    if (!task) {
      return { ok: false, error: "タスクが見つかりませんでした。" };
    }
    if (task.status === "running" && !this.reviewManager.isReviewRunning(task.id)) {
      return {
        ok: false,
        error: "ワーカーが実行中のためレビューを開始できません。完了または停止後に実行してください。",
      };
    }

    const hasLiveWorktree = Boolean(task.worktreePath && fs.existsSync(task.worktreePath));
    const isPostLand = !hasLiveWorktree && Boolean(task.landedCommit && task.projectPath);
    const targetDir = hasLiveWorktree ? task.worktreePath! : task.projectPath;
    if (!targetDir || !fs.existsSync(targetDir)) {
      return { ok: false, error: "レビュー対象の作業ディレクトリが存在しません。" };
    }

    const hydrated = this.store.hydrateTaskWithArchive(task);
    const existingRounds = hydrated.reviewRounds ?? [];
    const nextRound = existingRounds.length + 1;
    const effectiveConfig = this.getEffectiveReviewConfigForTask(task);
    const trigger: TaskReviewTrigger = options?.trigger ?? "manual_ui";
    const autoFix = options?.autoFix === true && !isPostLand;
    const locale = this.getUiLocale();

    const previousFinalReport = this.resolveLatestFinalReportDraft(hydrated);
    this.activeReviewFixLoopState.set(task.id, {
      fixIterationsUsed: 0,
      maxFixIterations: autoFix ? effectiveConfig.maxFixIterations : 0,
      autoFix,
      autoLandAfterApprove: false,
      wasConflictResolveTurn: false,
      completionExcerpt: buildTaskCompletionExcerpt(previousFinalReport),
      latestFinalReport: previousFinalReport,
    });

    this.updateTask(task.id, (tTask) => {
      if (!tTask.workerPrompt && hydrated.workerPrompt) {
        tTask.workerPrompt = hydrated.workerPrompt;
      }
      if (tTask.lastSucceededFinalReport === undefined) {
        tTask.lastSucceededFinalReport = previousFinalReport || null;
      } else if (
        tTask.lastSucceededFinalReport === null &&
        typeof hydrated.lastSucceededFinalReport === "string" &&
        hydrated.lastSucceededFinalReport.trim()
      ) {
        tTask.lastSucceededFinalReport = hydrated.lastSucceededFinalReport.trim();
      }
      tTask.status = "running";
      tTask.currentStep = t(locale, "review.stepGate", { round: nextRound });
      tTask.reviewSummary = {
        status: "running",
        latestRound: nextRound,
        fixIterationsUsed: 0,
        maxFixIterations: effectiveConfig.maxFixIterations,
        activeBlockerCount: tTask.reviewSummary?.activeBlockerCount ?? 0,
        warningCount: tTask.reviewSummary?.warningCount ?? 0,
        nitCount: tTask.reviewSummary?.nitCount ?? 0,
        lastVerdict: tTask.reviewSummary?.lastVerdict ?? null,
        lastReviewerProvider: tTask.reviewSummary?.lastReviewerProvider ?? null,
        lastReviewerModel: tTask.reviewSummary?.lastReviewerModel ?? null,
        lastReviewedCommit: tTask.reviewSummary?.lastReviewedCommit ?? null,
        escalationReason: null,
        updatedAt: new Date().toISOString(),
      };
      tTask.updatedAt = new Date().toISOString();
    });
    this.persist();
    this.broadcastSnapshot();

    void this.executeReviewPipelineForTask({
      taskId: task.id,
      trigger,
      roundNumber: nextRound,
      targetDir,
      isPostLand,
      runtimeOptions: options,
      previousRound: existingRounds[existingRounds.length - 1] ?? null,
      effectiveConfig,
    });

    return { ok: true, round: nextRound };
  }

  public async cancelTaskReview(
    taskIdOrCode: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const task = this.resolveTaskByIdOrCode(taskIdOrCode);
    if (!task) {
      return { ok: false, error: "タスクが見つかりませんでした。" };
    }
    this.activeReviewFixLoopState.delete(task.id);
    await this.reviewManager.cancelReview(task.id);
    const now = new Date().toISOString();
    this.updateTask(task.id, (tTask) => {
      if (tTask.reviewSummary?.status === "running" || tTask.reviewSummary?.status === "fixing") {
        tTask.reviewSummary = {
          ...tTask.reviewSummary,
          status:
            tTask.reviewSummary.activeBlockerCount > 0 ? "changes_requested" : "idle",
          updatedAt: now,
        };
      }
      if (Array.isArray(tTask.reviewRounds)) {
        tTask.reviewRounds = tTask.reviewRounds.map((r) =>
          r.status === "running"
            ? { ...r, status: "cancelled", finishedAt: now }
            : r,
        );
      }
      if (tTask.status === "running" && !this.hasActiveWorkerForTask(tTask)) {
        tTask.status = "needs_review";
        tTask.currentStep = "レビューがキャンセルされました";
      }
      tTask.updatedAt = now;
    });
    this.persist();
    this.broadcastSnapshot();
    return { ok: true };
  }

  public getTaskReviewDetail(taskIdOrCode: string, round?: number): TaskReviewRound | null {
    const task = this.resolveTaskByIdOrCode(taskIdOrCode);
    if (!task) return null;
    const hydrated = this.store.hydrateTaskWithArchive(task);
    const rounds = hydrated.reviewRounds ?? [];
    if (rounds.length === 0) return null;
    if (typeof round === "number" && Number.isInteger(round) && round >= 1) {
      return rounds.find((r) => r.round === round) ?? null;
    }
    return rounds[rounds.length - 1] ?? null;
  }

  public async applyReviewFixes(
    taskIdOrCode: string,
    options?: ApplyReviewFixesOptions,
  ): Promise<{ ok: boolean; error?: string }> {
    const task = this.resolveTaskByIdOrCode(taskIdOrCode);
    if (!task) {
      return { ok: false, error: "タスクが見つかりませんでした。" };
    }
    const hydrated = this.store.hydrateTaskWithArchive(task);
    const rounds = hydrated.reviewRounds ?? [];
    const latestRound = rounds[rounds.length - 1] ?? null;
    if (!latestRound) {
      return { ok: false, error: "レビュー結果がまだありません。" };
    }
    const requestedIds =
      Array.isArray(options?.findingIds) && options.findingIds.length > 0
        ? new Set(options.findingIds)
        : null;
    const targetFindings = latestRound.findings.filter((f) => {
      if (f.dismissed) return false;
      if (requestedIds) return requestedIds.has(f.id);
      return f.severity === "blocker";
    });
    if (targetFindings.length === 0) {
      return { ok: false, error: "修正対象の未却下指摘がありません。" };
    }
    const activeLoop = this.activeReviewFixLoopState.get(task.id);
    const previousFinalReport =
      activeLoop !== undefined
        ? activeLoop.latestFinalReport
        : this.resolveLatestFinalReportDraft(hydrated);
    this.updateTask(task.id, (tTask) => {
      if (!tTask.workerPrompt && hydrated.workerPrompt) {
        tTask.workerPrompt = hydrated.workerPrompt;
      }
      if (tTask.lastSucceededFinalReport === undefined) {
        tTask.lastSucceededFinalReport = previousFinalReport || null;
      } else if (
        tTask.lastSucceededFinalReport === null &&
        typeof hydrated.lastSucceededFinalReport === "string" &&
        hydrated.lastSucceededFinalReport.trim()
      ) {
        tTask.lastSucceededFinalReport = hydrated.lastSucceededFinalReport.trim();
      }
      if (
        (!Array.isArray(tTask.reviewRounds) || tTask.reviewRounds.length === 0) &&
        Array.isArray(hydrated.reviewRounds) &&
        hydrated.reviewRounds.length > 0
      ) {
        tTask.reviewRounds = hydrated.reviewRounds;
      }
    });
    const fixPrompt = buildReviewFixPrompt({
      round: latestRound.round,
      findings: targetFindings,
      extraInstruction: options?.extraInstruction ?? null,
      preferredLanguage: this.preferredLanguage,
      previousFinalReport,
      taskContext: {
        title: hydrated.title,
        summary: hydrated.summary,
        workerPrompt: hydrated.workerPrompt,
      },
    });
    const sendRes = await this.sendToTaskWorker(task.id, fixPrompt, {
      selfContainedTaskContext: true,
    });
    if (!sendRes.ok) {
      return { ok: false, error: sendRes.error ?? "ワーカーへの修正指示に失敗しました。" };
    }
    const now = new Date().toISOString();
    this.updateTask(task.id, (tTask) => {
      if (tTask.reviewSummary) {
        tTask.reviewSummary = {
          ...tTask.reviewSummary,
          status: "fixing",
          updatedAt: now,
        };
      }
      tTask.updatedAt = now;
    });
    this.persist();
    this.broadcastSnapshot();
    return { ok: true };
  }

  public dismissReviewFinding(
    taskIdOrCode: string,
    findingId: string,
    reason?: string,
  ): { ok: boolean; error?: string } {
    const task = this.resolveTaskByIdOrCode(taskIdOrCode);
    if (!task) {
      return { ok: false, error: "タスクが見つかりませんでした。" };
    }
    const hydrated = this.store.hydrateTaskWithArchive(task);
    const rounds = hydrated.reviewRounds ? [...hydrated.reviewRounds] : [];
    if (rounds.length === 0) {
      return { ok: false, error: "レビュー結果がありません。" };
    }
    const now = new Date().toISOString();
    let found = false;
    const updatedRounds = rounds.map((round) => {
      let roundChanged = false;
      const nextFindings = round.findings.map((f) => {
        if (f.id === findingId) {
          found = true;
          roundChanged = true;
          return {
            ...f,
            dismissed: true,
            dismissReason: reason?.trim() || null,
            dismissedAt: now,
          };
        }
        return f;
      });
      if (!roundChanged) return round;
      const counts = recomputeReviewRoundCounts(nextFindings);
      return {
        ...round,
        findings: nextFindings,
        counts,
        verdict: counts.blocker > 0 ? ("request_changes" as const) : ("approve" as const),
      };
    });

    if (!found) {
      return { ok: false, error: `指摘 '${findingId}' が見つかりませんでした。` };
    }

    const latest = updatedRounds[updatedRounds.length - 1];
    this.updateTask(task.id, (tTask) => {
      tTask.reviewRounds = updatedRounds;
      const nextStatus =
        latest.counts.blocker === 0
          ? "approved"
          : (tTask.reviewSummary?.status ?? "changes_requested");
      tTask.reviewSummary = buildReviewSummaryFromRound({
        status: nextStatus,
        round: latest,
        fixIterationsUsed: tTask.reviewSummary?.fixIterationsUsed ?? 0,
        maxFixIterations:
          tTask.reviewSummary?.maxFixIterations ?? this.codeReviewConfig.maxFixIterations,
        escalationReason: latest.counts.blocker === 0 ? null : tTask.reviewSummary?.escalationReason,
        updatedAt: now,
      });
      tTask.updatedAt = now;
    });
    this.persist();
    this.broadcastSnapshot();
    return { ok: true };
  }

  private issueReviewerSessionToken(taskId: string, round: number): ReviewerSessionTokenInfo {
    const token = crypto.randomBytes(24).toString("hex");
    const info: ReviewerSessionTokenInfo = {
      token,
      taskId,
      round,
      issuedAt: Date.now(),
    };
    this.reviewerSessionTokens.set(token, info);
    return info;
  }

  private revokeReviewerSessionToken(token: string): void {
    this.reviewerSessionTokens.delete(token);
  }

  private validateReviewerSessionToken(
    token: string | null | undefined,
    expected?: { taskId?: string; round?: number },
  ): ReviewerSessionTokenInfo | null {
    if (!token) return null;
    const info = this.reviewerSessionTokens.get(token);
    if (!info) return null;
    if (expected?.taskId && info.taskId !== expected.taskId) return null;
    if (expected?.round !== undefined && info.round !== expected.round) return null;
    return info;
  }

  private async handleReviewerMCPToolCall(
    name: string,
    args: Record<string, unknown>,
    _auth: ReviewerSessionTokenInfo,
  ): Promise<MCPToolResult> {
    switch (name) {
      case "browser_open": {
        const url = asString(args.url);
        if (!url) return { text: "Missing url", isError: true };
        this.showBrowserPane = true;
        const opened = await this.browser.navigate(url, args.new_tab === true);
        this.scheduleBroadcast();
        return { text: JSON.stringify({ ok: true, url: opened }) };
      }
      case "browser_snapshot": {
        const snap = await this.browser.agentSnapshot();
        return { text: JSON.stringify(snap, null, 2) };
      }
      case "browser_screenshot": {
        const att = await this.browser.captureViewportAttachment();
        if (!att) return { text: "Failed to capture screenshot", isError: true };
        return {
          text: JSON.stringify({
            ok: true,
            path: att.imagePath,
            image_path: att.imagePath,
            url: att.url,
          }),
        };
      }
      case "browser_console_errors": {
        const diag = this.browser.getDiagnostics();
        return { text: JSON.stringify(diag, null, 2) };
      }
      case "browser_click": {
        const target = asString(args.target);
        if (!target) return { text: "Missing target", isError: true };
        const res = await this.browser.agentClick(target);
        return { text: JSON.stringify(res), isError: !res.ok };
      }
      case "browser_type": {
        const target = asString(args.target);
        const text = typeof args.text === "string" ? args.text : null;
        if (!target || text === null) return { text: "Missing target or text", isError: true };
        const res = await this.browser.agentType(
          target,
          text,
          args.clear !== false,
          args.submit === true,
        );
        return { text: JSON.stringify(res), isError: !res.ok };
      }
      case "browser_press_key": {
        const key = asString(args.key);
        if (!key) return { text: "Missing key", isError: true };
        const res = await this.browser.agentPressKey(key);
        return { text: JSON.stringify(res), isError: !res.ok };
      }
      case "browser_scroll": {
        const deltaY = typeof args.delta_y === "number" ? args.delta_y : 500;
        const res = await this.browser.agentScroll(deltaY);
        return { text: JSON.stringify(res), isError: !res.ok };
      }
      default:
        return {
          text: JSON.stringify({ ok: false, error: `Forbidden reviewer MCP tool: ${name}` }),
          isError: true,
        };
    }
  }

  private async executeReviewerInternal(
    request: Parameters<ReviewerExecutor>[0],
    callbacks: Parameters<ReviewerExecutor>[1],
  ): Promise<ReviewerExecutionHandle> {
    let reviewerToken: ReviewerSessionTokenInfo | null = null;
    let reviewerClaudeMcpPath: string | null = null;

    if (request.browserVerificationEnabled && this.mcpServer?.getReviewerUrl()) {
      reviewerToken = this.issueReviewerSessionToken(request.taskId, request.round);
      const reviewerMcpUrl = this.mcpServer.getReviewerUrl({
        taskId: request.taskId,
        round: request.round,
        token: reviewerToken.token,
      });
      if (reviewerMcpUrl && request.provider === "claude") {
        reviewerClaudeMcpPath = path.join(
          request.sandbox.scratchDir,
          ".conductor-reviewer-mcp.json",
        );
        fs.writeFileSync(
          reviewerClaudeMcpPath,
          JSON.stringify(
            {
              mcpServers: {
                conductor_reviewer: {
                  type: "http",
                  url: reviewerMcpUrl,
                  headers: {
                    Authorization: `Bearer ${reviewerToken.token}`,
                  },
                },
              },
            },
            null,
            2,
          ),
          "utf8",
        );
      }
    }

    const cleanupSessionResources = () => {
      if (reviewerToken) {
        this.revokeReviewerSessionToken(reviewerToken.token);
        reviewerToken = null;
      }
      if (reviewerClaudeMcpPath) {
        try {
          fs.rmSync(reviewerClaudeMcpPath, { force: true });
        } catch {
          // ignore
        }
        reviewerClaudeMcpPath = null;
      }
    };

    if (request.provider === "agy") {
      const agyOpts = buildAgyReviewerOptions(request.sandbox);
      const running = this.cliWorkerRunner.runAgyTurn(
        {
          cwd: request.sandbox.processCwd,
          prompt: `${request.systemInstructions}\n\n${request.prompt}`,
          model: request.model,
          effort: request.effort,
          conversationId: null,
          ...agyOpts,
        },
        {
          onTextDelta: () => callbacks.onProgress?.(`AIレビュー中 (R${request.round})...`),
          onToolEvent: (ev) => {
            callbacks.onProgress?.(
              ev.completed ? `レビュー確認完了: ${ev.name}` : `レビュー確認中: ${ev.name}`,
            );
          },
          onComplete: (outcome) => {
            cleanupSessionResources();
            callbacks.onComplete({
              ok: outcome.ok,
              finalText: outcome.finalText,
              errorMessage: outcome.errorMessage,
              interrupted: outcome.interrupted,
              ...(outcome.usage
                ? {
                    usage: {
                      tokens: outcome.usage,
                      exactCostUsd: outcome.usage.costUsd,
                      model: outcome.usage.model ?? request.model,
                    },
                  }
                : {}),
            });
          },
        },
      );
      return {
        cancel: () => {
          cleanupSessionResources();
          running.cancel();
        },
      };
    }

    if (request.provider === "claude") {
      this.refreshClaudeBinaryBeforeTurn();
      const claudeOpts = buildClaudeReviewerOptions(request.sandbox, {
        mcpConfigPath: reviewerClaudeMcpPath,
      });
      const running = this.cliWorkerRunner.runClaudeTurn(
        {
          cwd: request.sandbox.processCwd,
          prompt: request.prompt,
          systemPrompt: request.systemInstructions,
          model: request.model,
          effort: request.effort,
          sessionId: null,
          ...claudeOpts,
        },
        {
          onTextDelta: () => callbacks.onProgress?.(`AIレビュー中 (R${request.round})...`),
          onToolEvent: (ev) => {
            callbacks.onProgress?.(
              ev.completed ? `レビュー確認完了: ${ev.name}` : `レビュー確認中: ${ev.name}`,
            );
          },
          onComplete: (outcome) => {
            cleanupSessionResources();
            callbacks.onComplete({
              ok: outcome.ok,
              finalText: outcome.finalText,
              errorMessage: outcome.errorMessage,
              interrupted: outcome.interrupted,
              ...(outcome.usage
                ? {
                    usage: {
                      tokens: outcome.usage,
                      exactCostUsd: outcome.usage.costUsd,
                      model: outcome.usage.model ?? request.model,
                    },
                  }
                : {}),
            });
          },
        },
      );
      return {
        cancel: () => {
          cleanupSessionResources();
          running.cancel();
        },
      };
    }

    await this.cliBinaryCoordinator.prepareForTurn("codex-subagent");
    let threadId: string;
    let turnId: string;
    this.codexSubagentStartingCount += 1;
    try {
      if (!this.subagentCodexClient.isConnected()) {
        await this.subagentCodexClient.connect();
      }
      threadId = await this.subagentCodexClient.startThread({
        cwd: request.sandbox.processCwd,
        model: request.model,
        developerInstructions: request.systemInstructions,
        sandbox: request.sandbox.codexThreadSandbox,
      });
      turnId = await this.subagentCodexClient.startTurn({
        threadId,
        text: request.prompt,
        model: request.model,
        effort: request.effort,
        sandboxPolicy: request.sandbox.codexTurnSandboxPolicy,
      });

      this.activeCodexSubagentTurns.set(threadId, {
        threadId,
        turnId,
        finalText: "",
        usage: null,
        onTextDelta: () => callbacks.onProgress?.(`AIレビュー中 (R${request.round})...`),
        onActivity: (act) => callbacks.onProgress?.(`レビュー確認: ${act.title}`),
        onComplete: (outcome) => {
          cleanupSessionResources();
          callbacks.onComplete(outcome);
        },
      });
    } catch (err) {
      cleanupSessionResources();
      throw err;
    } finally {
      this.codexSubagentStartingCount = Math.max(0, this.codexSubagentStartingCount - 1);
    }

    return {
      cancel: async () => {
        cleanupSessionResources();
        const active = this.activeCodexSubagentTurns.get(threadId);
        if (active) {
          this.activeCodexSubagentTurns.delete(threadId);
        }
        await this.subagentCodexClient.interruptTurn(threadId, turnId).catch(() => {});
        void this.cliBinaryCoordinator.notifyIdle("codex-subagent");
      },
    };
  }

  private isNonSucceededTaskReport(
    task: Pick<AgentTask, "status" | "currentStep">,
  ): boolean {
    if (task.status === "failed" || task.status === "needs_input" || task.status === "queued") {
      return true;
    }
    if (
      task.currentStep === t("ja", "taskStep.interrupted") ||
      task.currentStep === t("en", "taskStep.interrupted")
    ) {
      return true;
    }
    return false;
  }

  private preserveLastSucceededFinalReportBeforeTurnMutation(task: AgentTask): void {
    if (task.lastSucceededFinalReport !== undefined) return;
    if (
      !this.isNonSucceededTaskReport(task) &&
      typeof task.finalReport === "string" &&
      task.finalReport.trim()
    ) {
      task.lastSucceededFinalReport = task.finalReport.trim();
    } else if (
      !this.isNonSucceededTaskReport(task) &&
      task.status !== "running" &&
      task.finalReport === undefined &&
      typeof task.latestOutput === "string" &&
      task.latestOutput.trim()
    ) {
      task.lastSucceededFinalReport = task.latestOutput.trim();
    } else {
      task.lastSucceededFinalReport = null;
    }
  }

  private resolveLatestFinalReportDraft(
    task: Pick<
      AgentTask,
      "status" | "currentStep" | "latestOutput" | "finalReport" | "lastSucceededFinalReport"
    >,
    fallbackReport?: string | null,
  ): string {
    const fallback = typeof fallbackReport === "string" ? fallbackReport.trim() : "";

    // Authoritative persisted field (independent of review status transitions & survives restarts):
    // - string: use the most recent succeeded turn's report
    // - null: explicitly known to have no succeeded report yet (never treat partial `finalReport` as material)
    if (typeof task.lastSucceededFinalReport === "string") {
      return task.lastSucceededFinalReport.trim();
    }
    if (task.lastSucceededFinalReport === null) {
      return fallback;
    }

    // Legacy persisted tasks (`lastSucceededFinalReport === undefined`):
    if (this.isNonSucceededTaskReport(task)) {
      return fallback;
    }
    if (typeof task.finalReport === "string" && task.finalReport.trim()) {
      return task.finalReport.trim();
    }
    if (
      task.status !== "running" &&
      task.finalReport === undefined &&
      typeof task.latestOutput === "string" &&
      task.latestOutput.trim()
    ) {
      return task.latestOutput.trim();
    }
    return fallback;
  }

  private finalizeSucceededWorkerTurn(
    taskId: string,
    options: {
      completionExcerpt: string;
      finalReport?: string;
      wasConflictResolveTurn: boolean;
    },
  ): void {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) return;
    this.cancelPendingNetworkRecovery(taskId, { resetAttempts: true });

    const succeededReport = options.finalReport?.trim() || "";
    this.updateTask(taskId, (tTask) => {
      tTask.pendingUnsentPrompt = null;
      if (succeededReport) {
        tTask.lastSucceededFinalReport = succeededReport;
      } else if (tTask.lastSucceededFinalReport === undefined) {
        tTask.lastSucceededFinalReport = null;
      }
    });

    const latestTask = this.tasks.find((t) => t.id === taskId) ?? task;
    const existingLoop = this.activeReviewFixLoopState.get(taskId);
    const effectiveConfig = this.getEffectiveReviewConfigForTask(latestTask);
    const shouldAutoReview = Boolean(
      existingLoop ||
        (effectiveConfig.enabled &&
          effectiveConfig.autoReviewOnComplete &&
          (!options.wasConflictResolveTurn || effectiveConfig.reviewAfterConflictResolve)),
    );

    const hasLiveWorktree = Boolean(latestTask.worktreePath && fs.existsSync(latestTask.worktreePath));
    const targetDir = hasLiveWorktree ? latestTask.worktreePath! : latestTask.projectPath;

    if (shouldAutoReview && targetDir && fs.existsSync(targetDir)) {
      const hydrated = this.store.hydrateTaskWithArchive(latestTask);
      const existingRounds = hydrated.reviewRounds ?? [];
      const nextRound = existingRounds.length + 1;
      const shouldAutoLand =
        (this.autoLandOnComplete || options.wasConflictResolveTurn) &&
        this.isTaskEligibleForAutoLand(latestTask);
      const latestFinalReport =
        succeededReport ||
        (existingLoop !== undefined
          ? existingLoop.latestFinalReport
          : this.resolveLatestFinalReportDraft(hydrated));

      const loopState = existingLoop
        ? {
            ...existingLoop,
            completionExcerpt: options.completionExcerpt || existingLoop.completionExcerpt,
            latestFinalReport,
          }
        : {
            fixIterationsUsed: 0,
            maxFixIterations: effectiveConfig.maxFixIterations,
            autoFix: effectiveConfig.autoFixBlockers,
            autoLandAfterApprove: shouldAutoLand,
            wasConflictResolveTurn: options.wasConflictResolveTurn,
            completionExcerpt: options.completionExcerpt,
            latestFinalReport,
          };
      this.activeReviewFixLoopState.set(taskId, loopState);

      const trigger: TaskReviewTrigger = existingLoop
        ? "auto_post_fix"
        : options.wasConflictResolveTurn
          ? "auto_post_conflict"
          : "auto_post_worker";
      const locale = this.getUiLocale();

      this.updateTask(taskId, (tTask) => {
        tTask.activeTurnId = null;
        tTask.autoResumeOnStartup = false;
        tTask.status = "running";
        tTask.currentStep = t(locale, "review.stepGate", { round: nextRound });
        tTask.reviewSummary = {
          status: "running",
          latestRound: nextRound,
          fixIterationsUsed: loopState.fixIterationsUsed,
          maxFixIterations: loopState.maxFixIterations,
          activeBlockerCount: tTask.reviewSummary?.activeBlockerCount ?? 0,
          warningCount: tTask.reviewSummary?.warningCount ?? 0,
          nitCount: tTask.reviewSummary?.nitCount ?? 0,
          lastVerdict: tTask.reviewSummary?.lastVerdict ?? null,
          lastReviewerProvider: tTask.reviewSummary?.lastReviewerProvider ?? null,
          lastReviewerModel: tTask.reviewSummary?.lastReviewerModel ?? null,
          lastReviewedCommit: tTask.reviewSummary?.lastReviewedCommit ?? null,
          escalationReason: null,
          updatedAt: new Date().toISOString(),
        };
        tTask.updatedAt = new Date().toISOString();
      });
      this.persist();
      this.broadcastSnapshot();

      void this.executeReviewPipelineForTask({
        taskId,
        trigger,
        roundNumber: nextRound,
        targetDir,
        isPostLand: false,
        previousRound: existingRounds[existingRounds.length - 1] ?? null,
        effectiveConfig,
      });
      return;
    }

    this.completePostReviewAutoLandOrIdle(taskId, {
      completionExcerpt: options.completionExcerpt,
      wasConflictResolveTurn: options.wasConflictResolveTurn,
      autoLandAllowed: true,
    });
  }

  private completePostReviewAutoLandOrIdle(
    taskId: string,
    options: {
      completionExcerpt: string;
      wasConflictResolveTurn: boolean;
      autoLandAllowed: boolean;
    },
  ): void {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) return;

    const shouldAutoLand =
      options.autoLandAllowed &&
      (this.autoLandOnComplete || options.wasConflictResolveTurn) &&
      this.isTaskEligibleForAutoLand(task);

    if (shouldAutoLand) {
      const locale = this.getUiLocale();
      this.updateTask(taskId, (tTask) => {
        tTask.activeTurnId = null;
        tTask.autoResumeOnStartup = false;
        tTask.status = "running";
        tTask.landStatus = "landing";
        tTask.currentStep = t(locale, "taskStep.autoLanding");
        tTask.updatedAt = new Date().toISOString();
      });
      this.persist();
      this.broadcastSnapshot();
      void this.runAutoLandForCompletedTask(taskId, {
        completionExcerpt: options.completionExcerpt,
        wasConflictResolveTurn: options.wasConflictResolveTurn,
      });
      return;
    }

    const locale = this.getUiLocale();
    let updatedTask: AgentTask | undefined;
    this.updateTask(taskId, (tTask) => {
      tTask.activeTurnId = null;
      tTask.autoResumeOnStartup = false;
      tTask.updatedAt = new Date().toISOString();
      tTask.status = "needs_review";
      tTask.currentStep = t(locale, "taskStep.completedReview");
      updatedTask = tTask;
    });

    this.reconcileTaskLandStatusInternal(taskId, {
      allowNoChanges: true,
      allowMissingWorktree: true,
      persistAndBroadcast: false,
    });
    updatedTask = this.tasks.find((tTask) => tTask.id === taskId) ?? updatedTask;

    if (updatedTask) {
      const excerpt =
        options.completionExcerpt ||
        buildTaskCompletionExcerpt(resolveTaskFinalReport(updatedTask));
      this.appendTaskEventMessage(
        updatedTask,
        t(locale, "taskEvent.completedReview"),
        excerpt || t(locale, "taskEvent.noOutput"),
        "completed",
      );
    }
    this.persist();
    this.broadcastSnapshot();
  }

  private async executeReviewPipelineForTask(params: {
    taskId: string;
    trigger: TaskReviewTrigger;
    roundNumber: number;
    targetDir: string;
    isPostLand: boolean;
    previousRound: TaskReviewRound | null;
    effectiveConfig: CodeReviewConfig;
    runtimeOptions?: RunTaskReviewOptions;
  }): Promise<void> {
    if (this.isShuttingDown) return;
    const task = this.tasks.find((t) => t.id === params.taskId);
    if (!task) return;

    const hydrated = this.store.hydrateTaskWithArchive(task);
    const fallbackReport = this.resolveLatestFinalReportDraft(hydrated);
    const loopState = this.activeReviewFixLoopState.get(params.taskId) ?? {
      fixIterationsUsed: 0,
      maxFixIterations: params.effectiveConfig.maxFixIterations,
      autoFix: false,
      autoLandAfterApprove: false,
      wasConflictResolveTurn: false,
      completionExcerpt: buildTaskCompletionExcerpt(fallbackReport),
      latestFinalReport: fallbackReport,
    };
    const isAutoTrigger =
      params.trigger === "auto_post_worker" ||
      params.trigger === "auto_post_fix" ||
      params.trigger === "auto_post_conflict";
    const locale = this.getUiLocale();

    const result = await this.reviewManager.runReviewRound({
      task: hydrated,
      config: params.effectiveConfig,
      trigger: params.trigger,
      roundNumber: params.roundNumber,
      targetDir: params.targetDir,
      isPostLand: params.isPostLand,
      previousRound: params.previousRound,
      runtimeOptions: params.runtimeOptions,
      onRoundStarted: (runningRound) => {
        this.updateTask(params.taskId, (tTask) => {
          const prevRounds = (tTask.reviewRounds ?? []).filter(
            (r) => r.round !== runningRound.round,
          );
          tTask.reviewRounds = [...prevRounds, runningRound];
          tTask.reviewSummary = buildReviewSummaryFromRound({
            status: "running",
            round: runningRound,
            fixIterationsUsed: loopState.fixIterationsUsed,
            maxFixIterations: loopState.maxFixIterations,
          });
          tTask.currentStep = t(locale, "review.stepRunning", { round: runningRound.round });
          tTask.updatedAt = new Date().toISOString();
        });
        this.scheduleDeltaBroadcast("task", params.taskId);
      },
    });

    if (this.isShuttingDown || result.outcome === "cancelled") {
      return;
    }

    const now = new Date().toISOString();

    if (result.outcome === "skipped") {
      this.activeReviewFixLoopState.delete(params.taskId);
      this.updateTask(params.taskId, (tTask) => {
        tTask.reviewSummary = {
          status: "skipped",
          latestRound: params.roundNumber - 1,
          fixIterationsUsed: loopState.fixIterationsUsed,
          maxFixIterations: loopState.maxFixIterations,
          activeBlockerCount: 0,
          warningCount: 0,
          nitCount: 0,
          lastVerdict: null,
          updatedAt: now,
        };
        tTask.updatedAt = now;
      });
      if (isAutoTrigger) {
        this.completePostReviewAutoLandOrIdle(params.taskId, {
          completionExcerpt: loopState.completionExcerpt,
          wasConflictResolveTurn: loopState.wasConflictResolveTurn,
          autoLandAllowed: loopState.autoLandAfterApprove,
        });
      } else {
        this.updateTask(params.taskId, (tTask) => {
          tTask.status = "needs_review";
          tTask.currentStep = t(locale, "review.badgeSkipped");
          tTask.updatedAt = now;
        });
        this.persist();
        this.broadcastSnapshot();
      }
      return;
    }

    if (result.round) {
      const finalizedRound = result.round;
      this.updateTask(params.taskId, (tTask) => {
        const prevRounds = (tTask.reviewRounds ?? []).filter(
          (r) => r.round !== finalizedRound.round,
        );
        tTask.reviewRounds = [...prevRounds, finalizedRound];
        appendTaskActivity(tTask.activities, {
          id: crypto.randomUUID(),
          kind:
            result.outcome === "error" || result.outcome === "gate_failed"
              ? "error"
              : "system",
          title: `AI Code Review R${finalizedRound.round} (${finalizedRound.provider}${finalizedRound.model ? ` / ${finalizedRound.model}` : ""})`,
          detail:
            finalizedRound.errorMessage ||
            `${finalizedRound.verdict ?? finalizedRound.status}: blocker=${finalizedRound.counts.blocker}, warning=${finalizedRound.counts.warning}, nit=${finalizedRound.counts.nit}`,
          timestamp: now,
        });
        tTask.updatedAt = now;
      });
    }

    if (result.outcome === "approved" && result.round) {
      this.activeReviewFixLoopState.delete(params.taskId);
      const approvedRound = result.round;
      this.updateTask(params.taskId, (tTask) => {
        tTask.reviewSummary = buildReviewSummaryFromRound({
          status: "approved",
          round: approvedRound,
          fixIterationsUsed: loopState.fixIterationsUsed,
          maxFixIterations: loopState.maxFixIterations,
          escalationReason: null,
          updatedAt: now,
        });
        tTask.updatedAt = now;
      });

      if (isAutoTrigger) {
        this.completePostReviewAutoLandOrIdle(params.taskId, {
          completionExcerpt: loopState.completionExcerpt,
          wasConflictResolveTurn: loopState.wasConflictResolveTurn,
          autoLandAllowed: loopState.autoLandAfterApprove,
        });
      } else {
        this.updateTask(params.taskId, (tTask) => {
          tTask.status = "needs_review";
          tTask.currentStep = t(locale, "review.badgeApproved");
          tTask.updatedAt = now;
        });
        this.persist();
        this.broadcastSnapshot();
      }
      return;
    }

    if (result.outcome === "gate_failed" && result.round && result.receipt) {
      const canAutoFix =
        loopState.autoFix &&
        !params.isPostLand &&
        loopState.fixIterationsUsed < loopState.maxFixIterations;
      if (canAutoFix) {
        const previousFinalReport = loopState.latestFinalReport;
        const fixPrompt = buildDeterministicGateFixPrompt({
          round: result.round.round,
          receipt: result.receipt,
          preferredLanguage: this.preferredLanguage,
          previousFinalReport,
          taskContext: {
            title: hydrated.title,
            summary: hydrated.summary,
            workerPrompt: hydrated.workerPrompt,
          },
        });
        await this.dispatchReviewAutoFixTurn({
          taskId: params.taskId,
          round: result.round,
          loopState,
          isAutoTrigger,
          effectiveConfig: params.effectiveConfig,
          fixPrompt,
          locale,
          now,
        });
        return;
      }

      this.activeReviewFixLoopState.delete(params.taskId);
      const continueWithoutBlock =
        isAutoTrigger && params.effectiveConfig.landGatePolicy !== "block_on_blocker";
      let escalatedTask: AgentTask | undefined;
      this.updateTask(params.taskId, (tTask) => {
        if (!continueWithoutBlock) {
          tTask.status = "needs_review";
          tTask.currentStep = t(locale, "review.stepEscalated");
        }
        tTask.reviewSummary = buildReviewSummaryFromRound({
          status: "escalated",
          round: result.round!,
          fixIterationsUsed: loopState.fixIterationsUsed,
          maxFixIterations: loopState.maxFixIterations,
          escalationReason: "gate_failed",
          updatedAt: now,
        });
        tTask.updatedAt = now;
        escalatedTask = tTask;
      });
      if (escalatedTask) {
        if (continueWithoutBlock) {
          if (params.effectiveConfig.landGatePolicy === "warn") {
            this.appendTaskEventMessage(
              escalatedTask,
              "AIレビュー検証ゲート警告（警告付きで続行）",
              result.round.summary,
              "info",
            );
          }
        } else {
          this.appendTaskEventMessage(
            escalatedTask,
            "AIレビュー検証ゲート失敗（Auto-Land保留）",
            result.round.summary,
            "info",
          );
        }
      }
      if (continueWithoutBlock) {
        this.completePostReviewAutoLandOrIdle(params.taskId, {
          completionExcerpt: loopState.completionExcerpt,
          wasConflictResolveTurn: loopState.wasConflictResolveTurn,
          autoLandAllowed: loopState.autoLandAfterApprove,
        });
        return;
      }
      this.persist();
      this.broadcastSnapshot();
      return;
    }

    if (result.outcome === "changes_requested" && result.round) {
      const round = result.round;
      const activeBlockers = round.findings.filter(
        (f) => f.severity === "blocker" && !f.dismissed,
      );
      const canAutoFix =
        loopState.autoFix &&
        !params.isPostLand &&
        loopState.fixIterationsUsed < loopState.maxFixIterations &&
        activeBlockers.length > 0;

      if (canAutoFix) {
        const previousFinalReport = loopState.latestFinalReport;
        const fixPrompt = buildReviewFixPrompt({
          round: round.round,
          findings: activeBlockers,
          preferredLanguage: this.preferredLanguage,
          previousFinalReport,
          taskContext: {
            title: hydrated.title,
            summary: hydrated.summary,
            workerPrompt: hydrated.workerPrompt,
          },
        });
        await this.dispatchReviewAutoFixTurn({
          taskId: params.taskId,
          round,
          loopState,
          isAutoTrigger,
          effectiveConfig: params.effectiveConfig,
          fixPrompt,
          locale,
          now,
        });
        return;
      }

      this.activeReviewFixLoopState.delete(params.taskId);
      const reachedMaxIterations =
        loopState.autoFix &&
        !params.isPostLand &&
        loopState.fixIterationsUsed >= loopState.maxFixIterations;
      const escalationReason: TaskReviewEscalationReason | null = reachedMaxIterations
        ? "max_iterations"
        : !loopState.autoFix || params.isPostLand
          ? "auto_fix_disabled"
          : null;
      const nextReviewStatus: TaskReviewStatus = reachedMaxIterations
        ? "escalated"
        : "changes_requested";
      const continueWithoutBlock =
        isAutoTrigger && params.effectiveConfig.landGatePolicy !== "block_on_blocker";
      let escalatedTask: AgentTask | undefined;
      this.updateTask(params.taskId, (tTask) => {
        if (!continueWithoutBlock) {
          tTask.status = "needs_review";
          tTask.currentStep =
            nextReviewStatus === "escalated"
              ? t(locale, "review.stepEscalated")
              : t(locale, "review.stepChangesRequested");
        }
        tTask.reviewSummary = buildReviewSummaryFromRound({
          status: nextReviewStatus,
          round,
          fixIterationsUsed: loopState.fixIterationsUsed,
          maxFixIterations: loopState.maxFixIterations,
          escalationReason,
          updatedAt: now,
        });
        tTask.updatedAt = now;
        escalatedTask = tTask;
      });
      if (escalatedTask) {
        const blockerLines = activeBlockers
          .slice(0, 6)
          .map((b) => `- \`${b.file}${b.startLine ? `:${b.startLine}` : ""}\`: ${b.title}`)
          .join("\n");
        if (continueWithoutBlock) {
          if (params.effectiveConfig.landGatePolicy === "warn") {
            this.appendTaskEventMessage(
              escalatedTask,
              `AIコードレビュー警告: Blocker ${activeBlockers.length} 件残存（警告付きで続行）`,
              `${round.summary}\n${blockerLines}`,
              "info",
            );
          }
        } else {
          const eventTitle =
            params.effectiveConfig.landGatePolicy === "block_on_blocker"
              ? `AIコードレビューで Blocker ${activeBlockers.length} 件検出（Land保留）`
              : `AIコードレビュー警告: Blocker ${activeBlockers.length} 件検出`;
          this.appendTaskEventMessage(
            escalatedTask,
            eventTitle,
            `${round.summary}\n${blockerLines}`,
            "info",
          );
        }
      }
      if (continueWithoutBlock) {
        this.completePostReviewAutoLandOrIdle(params.taskId, {
          completionExcerpt: loopState.completionExcerpt,
          wasConflictResolveTurn: loopState.wasConflictResolveTurn,
          autoLandAllowed: loopState.autoLandAfterApprove,
        });
        return;
      }
      this.persist();
      this.broadcastSnapshot();
      return;
    }

    this.activeReviewFixLoopState.delete(params.taskId);
    const errorMsg = result.errorMessage ?? result.round?.errorMessage ?? "レビュー実行エラー";
    let erroredTask: AgentTask | undefined;
    this.updateTask(params.taskId, (tTask) => {
      tTask.reviewSummary = {
        status: "error",
        latestRound: result.round?.round ?? params.roundNumber,
        latestExecutionMode: result.round?.executionMode ?? null,
        fixIterationsUsed: loopState.fixIterationsUsed,
        maxFixIterations: loopState.maxFixIterations,
        activeBlockerCount: tTask.reviewSummary?.activeBlockerCount ?? 0,
        warningCount: tTask.reviewSummary?.warningCount ?? 0,
        nitCount: tTask.reviewSummary?.nitCount ?? 0,
        lastVerdict: null,
        lastReviewerProvider: result.round?.provider ?? null,
        lastReviewerModel: result.round?.model ?? null,
        escalationReason: "error",
        updatedAt: now,
      };
      tTask.updatedAt = now;
      erroredTask = tTask;
    });

    const continueAutoLandOnError =
      isAutoTrigger &&
      (params.effectiveConfig.landGatePolicy !== "block_on_blocker" ||
        params.effectiveConfig.onReviewError === "warn_and_continue");
    if (continueAutoLandOnError) {
      if (erroredTask && params.effectiveConfig.landGatePolicy !== "off") {
        this.appendTaskEventMessage(
          erroredTask,
          "AIコードレビューエラー（警告付きで続行）",
          errorMsg,
          "info",
        );
      }
      this.completePostReviewAutoLandOrIdle(params.taskId, {
        completionExcerpt: loopState.completionExcerpt,
        wasConflictResolveTurn: loopState.wasConflictResolveTurn,
        autoLandAllowed: loopState.autoLandAfterApprove,
      });
      return;
    }

    this.updateTask(params.taskId, (tTask) => {
      tTask.status = "needs_review";
      tTask.currentStep = t(locale, "review.stepError");
      tTask.updatedAt = now;
      erroredTask = tTask;
    });
    if (erroredTask) {
      this.appendTaskEventMessage(
        erroredTask,
        "AIコードレビューエラー（Auto-Land保留）",
        errorMsg,
        "info",
      );
    }
    this.persist();
    this.broadcastSnapshot();
  }

  private async dispatchReviewAutoFixTurn(params: {
    taskId: string;
    round: TaskReviewRound;
    loopState: {
      fixIterationsUsed: number;
      maxFixIterations: number;
      autoFix: boolean;
      autoLandAfterApprove: boolean;
      wasConflictResolveTurn: boolean;
      completionExcerpt: string;
      latestFinalReport: string;
    };
    isAutoTrigger: boolean;
    effectiveConfig: CodeReviewConfig;
    fixPrompt: string;
    locale: UiLocale;
    now: string;
  }): Promise<void> {
    const nextFixIter = params.loopState.fixIterationsUsed + 1;
    const nextLoopState = {
      ...params.loopState,
      fixIterationsUsed: nextFixIter,
    };
    const dispatchReviewGeneration = this.reviewManager.getCurrentGeneration(params.taskId);
    this.activeReviewFixLoopState.set(params.taskId, nextLoopState);
    this.updateTask(params.taskId, (tTask) => {
      tTask.reviewSummary = buildReviewSummaryFromRound({
        status: "fixing",
        round: params.round,
        fixIterationsUsed: nextFixIter,
        maxFixIterations: params.loopState.maxFixIterations,
        escalationReason: null,
        updatedAt: params.now,
      });
      tTask.currentStep = t(params.locale, "review.stepFixing", {
        used: nextFixIter,
        max: params.loopState.maxFixIterations,
      });
      tTask.updatedAt = params.now;
    });
    this.persist();
    this.broadcastSnapshot();

    let sendRes: { ok: boolean; error?: string };
    try {
      sendRes = await this.sendToTaskWorker(params.taskId, params.fixPrompt, {
        preserveReviewFixLoop: true,
        selfContainedTaskContext: true,
      });
    } catch (err) {
      sendRes = {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }

    if (sendRes.ok || this.isShuttingDown) return;

    // Ignore stale dispatch failure if task was stopped, cancelled, or re-reviewed while awaiting
    if (
      this.activeReviewFixLoopState.get(params.taskId) !== nextLoopState ||
      this.reviewManager.getCurrentGeneration(params.taskId) !== dispatchReviewGeneration
    ) {
      return;
    }

    this.activeReviewFixLoopState.delete(params.taskId);
    const errorNow = new Date().toISOString();
    const fixErrorMsg =
      sendRes.error?.trim() || "ワーカーへの自動修正依頼の送信に失敗しました。";
    const continueWithoutBlock =
      params.isAutoTrigger &&
      params.effectiveConfig.landGatePolicy !== "block_on_blocker";
    const latestTask = this.tasks.find((t) => t.id === params.taskId);
    const hydratedRounds = latestTask
      ? (this.store.hydrateTaskWithArchive(latestTask).reviewRounds ?? latestTask.reviewRounds ?? [])
      : [];
    let erroredTask: AgentTask | undefined;
    this.updateTask(params.taskId, (tTask) => {
      const existingRounds =
        tTask.reviewRounds && tTask.reviewRounds.length > 0 ? tTask.reviewRounds : hydratedRounds;
      const currentRound =
        existingRounds.find((r) => r.round === params.round.round) ?? params.round;
      const updatedRound: TaskReviewRound = {
        ...currentRound,
        errorMessage: fixErrorMsg,
      };
      tTask.reviewRounds = existingRounds.some((r) => r.round === updatedRound.round)
        ? existingRounds.map((r) => (r.round === updatedRound.round ? updatedRound : r))
        : [...existingRounds, updatedRound];
      if (!continueWithoutBlock) {
        tTask.status = "needs_review";
        tTask.currentStep = t(params.locale, "review.stepError");
      }
      tTask.reviewSummary = buildReviewSummaryFromRound({
        status: "error",
        round: updatedRound,
        fixIterationsUsed: params.loopState.fixIterationsUsed,
        maxFixIterations: params.loopState.maxFixIterations,
        escalationReason: "error",
        updatedAt: errorNow,
      });
      appendTaskActivity(tTask.activities, {
        id: crypto.randomUUID(),
        kind: "error",
        title: `AI Code Review R${updatedRound.round} auto-fix dispatch failed`,
        detail: fixErrorMsg,
        timestamp: errorNow,
      });
      tTask.updatedAt = errorNow;
      erroredTask = tTask;
    });
    if (erroredTask) {
      if (continueWithoutBlock) {
        if (params.effectiveConfig.landGatePolicy === "warn") {
          this.appendTaskEventMessage(
            erroredTask,
            "AIレビュー自動修正の開始に失敗（警告付きで続行）",
            fixErrorMsg,
            "info",
          );
        }
      } else {
        this.appendTaskEventMessage(
          erroredTask,
          "AIレビュー自動修正の開始に失敗（Auto-Land保留）",
          fixErrorMsg,
          "info",
        );
      }
    }
    if (continueWithoutBlock) {
      this.completePostReviewAutoLandOrIdle(params.taskId, {
        completionExcerpt: params.loopState.completionExcerpt,
        wasConflictResolveTurn: params.loopState.wasConflictResolveTurn,
        autoLandAllowed: params.loopState.autoLandAfterApprove,
      });
      return;
    }
    this.persist();
    this.broadcastSnapshot();
  }

  public getSubagentDetail(taskId: string, subagentId: string): TaskSubagentDetail | null {
    return this.subagentManager.getSubagentDetail(taskId, subagentId);
  }

  public async cancelSubagent(
    taskId: string,
    subagentId: string,
    reason = "ユーザーにより停止",
  ): Promise<{ ok: boolean; error?: string }> {
    return this.subagentManager.cancelSubagent(taskId, subagentId, reason);
  }

  public getSubagentManager(): SubagentManager {
    return this.subagentManager;
  }

  private cleanupWorkerClaudeMcpConfig(taskId: string): void {
    const existing = this.workerClaudeMcpConfigPaths.get(taskId);
    if (!existing) return;
    this.workerClaudeMcpConfigPaths.delete(taskId);
    removeWorkerClaudeMcpConfig(existing);
  }

  private updateProviderQuota(snapshot: ProviderQuotaSnapshot): void {
    this.providerQuotas = mergeProviderQuotasOp(this.providerQuotas, snapshot);
    this.scheduleBroadcast();
  }

  private recordClaudeRateLimitWindow(window: ProviderQuotaWindow): void {
    this.updateProviderQuota(
      createClaudeRateLimitQuotaSnapshot(window, new Date().toISOString()),
    );
  }

  public refreshProviderQuotas(): Promise<ProviderQuotasMap> {
    if (!this.providerQuotaRefreshInFlight) {
      this.providerQuotaRefreshInFlight = this.fetchProviderQuotas().finally(() => {
        this.providerQuotaRefreshInFlight = null;
      });
    }
    return this.providerQuotaRefreshInFlight;
  }

  private async fetchProviderQuotas(): Promise<ProviderQuotasMap> {
    const codexClient = this.orchestratorClient.isConnected()
      ? this.orchestratorClient
      : this.workerClient.isConnected()
        ? this.workerClient
        : null;

    const readCodex = async () => {
      if (!codexClient || typeof codexClient.readAccountRateLimits !== "function") return;
      try {
        const snapshot = await codexClient.readAccountRateLimits();
        if (snapshot) {
          this.providerQuotas = mergeProviderQuotasOp(this.providerQuotas, snapshot);
          this.broadcastSnapshot();
        }
      } catch {
        // Non-fatal: Codex quota endpoint may be unavailable for API-key or offline sessions
      }
    };

    const readAgy = async () => {
      const snapshot = await this.agyQuotaReader().catch(() => unavailableAgyQuota());
      this.providerQuotas = mergeProviderQuotasOp(this.providerQuotas, snapshot);
      this.broadcastSnapshot();
    };
    // Publish each provider as it finishes; a slow CLI must not delay the other.
    await Promise.all([readCodex(), readAgy()]);

    return this.providerQuotas;
  }

  public getRemoteAccessStatus(): RemoteAccessStatus {
    if (this.remoteServer) {
      return this.remoteServer.getStatus(this.remoteAccessEnabled);
    }
    return {
      enabled: this.remoteAccessEnabled,
      running: false,
      port: this.remoteAccessPort,
      token: this.remoteAccessToken,
      bindHost: null,
      tailscaleIp: null,
      magicDnsName: null,
      lanIp: null,
      url: null,
      tailscaleUrl: null,
      magicDnsUrl: null,
      lanUrl: null,
      connectUri: null,
      linkUri: null,
      connectedClients: 0,
      error: null,
    };
  }

  public async setRemoteAccessEnabled(enabled: boolean): Promise<RemoteAccessStatus> {
    const next = Boolean(enabled);
    this.remoteAccessEnabled = next;
    if (this.remoteServer) {
      if (next) {
        await this.remoteServer.start({
          port: this.remoteAccessPort,
          token: this.remoteAccessToken,
        });
      } else {
        await this.remoteServer.stop();
      }
    }
    this.persist();
    this.broadcastSnapshot();
    return this.getRemoteAccessStatus();
  }

  public async setRemoteAccessPort(port: number): Promise<RemoteAccessStatus> {
    const normalized = normalizeRemoteAccessPort(port, this.remoteAccessPort);
    this.remoteAccessPort = normalized;
    if (this.remoteServer) {
      if (this.remoteAccessEnabled) {
        await this.remoteServer.start({
          port: this.remoteAccessPort,
          token: this.remoteAccessToken,
        });
      } else {
        // Recreate stopped server instance config with updated port
        await this.remoteServer.stop();
        this.remoteServer = new RemoteBridgeServer(this, {
          port: this.remoteAccessPort,
          token: this.remoteAccessToken,
          detectNetwork: this.detectRemoteNetwork,
          onClientsChanged: () => this.scheduleBroadcast(),
        });
      }
    }
    this.persist();
    this.broadcastSnapshot();
    return this.getRemoteAccessStatus();
  }

  public regenerateRemoteAccessToken(): RemoteAccessStatus {
    this.remoteAccessToken = generateRemoteAccessToken();
    this.remoteServer?.setToken(this.remoteAccessToken);
    this.persist();
    this.broadcastSnapshot();
    return this.getRemoteAccessStatus();
  }

  public refreshRemoteAccessStatus(): RemoteAccessStatus {
    this.remoteServer?.refreshNetwork();
    this.broadcastSnapshot();
    return this.getRemoteAccessStatus();
  }

  public async refreshRemoteAccessStatusAsync(): Promise<RemoteAccessStatus> {
    await this.remoteServer?.refreshNetworkAsync();
    this.broadcastSnapshot();
    return this.getRemoteAccessStatus();
  }

  public getTailnetManager(): TailnetConnectionManager {
    return this.tailnetManager;
  }

  public isRemoteTailnetActive(): boolean {
    return this.tailnetManager.isRemoteActive();
  }

  public getActiveDesktopSnapshot(): AppSnapshot {
    return this.tailnetManager.composeSnapshot(this.getSnapshot());
  }

  public getTailnetState(): TailnetStateSnapshot {
    return this.tailnetManager.getStateSnapshot();
  }

  public upsertTailnetNode(input: TailnetNodeUpsertInput): TailnetNodeMutationResult {
    return this.tailnetManager.upsertNode(input);
  }

  public removeTailnetNode(nodeId: string): TailnetNodeMutationResult {
    return this.tailnetManager.removeNode(nodeId);
  }

  public async selectTailnetNode(nodeId: string): Promise<TailnetSwitchResult> {
    return this.tailnetManager.selectNode(nodeId);
  }

  public async checkTailnetNodeHealth(nodeId: string): Promise<TailnetHealthCheckResult> {
    return this.tailnetManager.checkNodeHealth(nodeId);
  }

  public async checkAllTailnetNodesHealth(): Promise<TailnetStateSnapshot> {
    return this.tailnetManager.checkAllNodesHealth();
  }

  public discoverTailnetPeers(): TailnetStateSnapshot {
    return this.tailnetManager.discoverPeers();
  }

  public async discoverTailnetPeersAsync(): Promise<TailnetStateSnapshot> {
    return this.tailnetManager.discoverPeersAsync();
  }

  public getCredentialStore(): CredentialStore {
    return this.credentialStore;
  }

  public getCredentials(): CredentialVaultSnapshot {
    return this.credentialStore.getVaultSnapshot();
  }

  public upsertCredential(input: CredentialUpsertInput): CredentialMutationResult {
    const result = this.credentialStore.upsert(input);
    if (result.ok) {
      this.broadcastSnapshot();
      void this.browser.syncAutofillAllTabs?.();
    }
    return result;
  }

  public deleteCredential(credentialId: string): CredentialDeleteResult {
    const result = this.credentialStore.delete(credentialId);
    if (result.ok) {
      this.broadcastSnapshot();
      void this.browser.syncAutofillAllTabs?.();
    }
    return result;
  }

  public previewChromeCsvImport(input: ChromeCsvPreviewInput): ChromeCsvPreviewResult {
    return this.chromeCsvImportManager.preview(
      input,
      this.credentialStore.getExistingKeySet(),
    );
  }

  public commitChromeCsvImport(input: ChromeCsvCommitInput): ChromeCsvCommitResult {
    const result = this.chromeCsvImportManager.commit(input, this.credentialStore);
    if (result.createdCount > 0 || result.updatedCount > 0) {
      this.broadcastSnapshot();
      void this.browser.syncAutofillAllTabs?.();
    }
    return result;
  }

  public cancelChromeCsvImport(sessionId: string): { ok: boolean } {
    return this.chromeCsvImportManager.cancel(sessionId);
  }

  public getPasskeyStore(): PasskeyStore {
    return this.passkeyStore;
  }

  public getPasskeys(): PasskeyVaultSnapshot {
    return this.passkeyStore.getVaultSnapshot();
  }

  public async setPasskeyAutoRespond(enabled: boolean): Promise<PasskeyToggleResult> {
    this.passkeyAutoRespondEnabled = Boolean(enabled);
    const result = this.passkeyStore.setAutoRespondEnabled(this.passkeyAutoRespondEnabled);
    this.persist();
    await this.browser.syncWebAuthnAllTabs?.();
    this.broadcastSnapshot();
    return result;
  }

  public async deletePasskey(passkeyId: string): Promise<PasskeyDeleteResult> {
    const internal = this.passkeyStore.deleteWithCredentialInfo(passkeyId);
    if (!internal.ok) {
      return { ok: false, error: internal.error };
    }
    if (internal.deletedRpId) {
      await this.browser.notifyPasskeyDeleted?.(
        internal.deletedRpId,
        internal.deletedCredentialId,
      );
    }
    this.broadcastSnapshot();
    return {
      ok: true,
      deletedId: internal.deletedId,
      deletedRpId: internal.deletedRpId,
    };
  }

  public saveRemoteImageAttachment(args: {
    buffer: Buffer;
    mimeType: string;
    label?: string;
  }): { imagePath: string; imageDataUrl: string } {
    return this.store.saveImageBuffer(args.buffer, args.mimeType, "mobile");
  }

  public getAttachmentImage(attachmentId: string): { buffer: Buffer; mimeType: string } | null {
    const trimmed = attachmentId.trim();
    if (!trimmed) return null;
    const orderedSessions = [
      this.getActiveChatSession(),
      ...this.chatSessions.filter((s) => s.id !== this.activeChatSessionId),
    ];
    for (const session of orderedSessions) {
      for (let i = session.messages.length - 1; i >= 0; i -= 1) {
        const msg = session.messages[i];
        const att = (msg.attachments ?? []).find((a) => a.id === trimmed && a.kind === "image");
        if (!att) continue;
        if (att.imagePath) {
          const mimeType = getMimeTypeForImagePath(att.imagePath);
          if (mimeType) {
            try {
              const stat = fs.statSync(att.imagePath);
              if (stat.isFile() && stat.size <= MAX_IMAGE_FILE_BYTES) {
                return { buffer: fs.readFileSync(att.imagePath), mimeType };
              }
            } catch {
              // fall back to imageDataUrl if available
            }
          }
        }
        if (att.imageDataUrl) {
          const parsed = parseImageDataUrl(att.imageDataUrl, MAX_IMAGE_FILE_BYTES);
          if (parsed.ok) {
            return { buffer: parsed.buffer, mimeType: parsed.mimeType };
          }
        }
        return null;
      }
    }
    return null;
  }

  private getActiveChatUsageSummary(): ChatSessionUsageSummary {
    return this.activeChatUsageMemo.get(this.messages);
  }

  private findChatSessionIdForMessage(messageId: string | null): string | null {
    return findChatSessionIdForMessageOp(
      messageId,
      this.activeChatSessionId,
      this.messages,
      this.chatSessions,
    );
  }

  private attachChatMessageUsage(
    messageId: string,
    input: {
      provider: AgentProvider;
      model?: string | null;
      tokens: TokenUsage;
      exactCostUsd?: number | null;
      isLive?: boolean;
    },
  ): void {
    const built = buildChatMessageUsage(input);
    if (!built) return;
    this.updateMessage(messageId, (m) => {
      m.usage = built;
    });
  }

  private recordTurnUsage(
    input: RecordTurnUsageInput,
    options?: { deferPersistAndBroadcast?: boolean },
  ): void {
    const res = recordTurnUsageOp(this.usageRecords, input);
    if (!res.recorded) return;
    this.usageRecords = res.nextUsageRecords;
    if (!options?.deferPersistAndBroadcast) {
      this.schedulePersist();
      this.scheduleBroadcast();
    }
  }

  private inferChatProjectName(assistantMessageId: string | null): string | null {
    return inferChatProjectNameOp(assistantMessageId, this.messages);
  }

  private accumulateCodexUsage(
    threadId: string,
    currentPending: TokenUsage | null | undefined,
    extracted: CodexExtractedTokenUsage,
  ): TokenUsage | null {
    return accumulateCodexUsageOp(
      this.codexThreadLastTotalUsage,
      threadId,
      currentPending,
      extracted,
    );
  }

  private refreshIdleOrchestratorLanes(): void {
    this.responderLanes = this.responderLanes.filter((l) => l.activeAssistantMessageId !== null);
    this.claudeResponderLanes = this.claudeResponderLanes.filter(
      (l) => l.activeAssistantMessageId !== null,
    );

    const idleAgyLanes = this.agyResponderLanes.filter(
      (l) => l.activeAssistantMessageId === null && !l.cancelled,
    );
    if (idleAgyLanes.length > 0) {
      const idleSet = new Set(idleAgyLanes);
      this.agyResponderLanes = this.agyResponderLanes.filter((l) => !idleSet.has(l));
      for (const lane of idleAgyLanes) {
        void this.agyOrchestratorClient.closeSession(lane.sessionId);
      }
    }

    if (!this.isShuttingDown) {
      if (this.providers.codex.available && this.isConnected) {
        void this.prewarmIdleLane();
      }
      if (
        this.chatProvider === "agy" &&
        this.providers.agy.available &&
        this.agyOrchestratorClient.isConnected()
      ) {
        void this.prewarmAgyIdleLane();
      }
    }
  }

  public setProjectIntegrationMode(projectId: string, mode: IntegrationMode | null): void {
    if (mode !== null && !isValidIntegrationMode(mode)) return;
    let changed = false;
    this.projects = this.projects.map((p) => {
      if (p.id !== projectId) return p;
      changed = true;
      const next: Project = { ...p };
      if (mode === null) {
        delete next.integrationMode;
      } else {
        next.integrationMode = mode;
      }
      return next;
    });
    if (changed) {
      this.persist();
      this.broadcastSnapshot();
    }
  }

  public getEffectiveIntegrationModeForProject(
    projectId: string | null,
    projectPath: string | null,
  ): IntegrationMode {
    const project =
      (projectId ? this.projects.find((p) => p.id === projectId) : undefined) ??
      (projectPath ? this.projects.find((p) => p.path === projectPath) : undefined);
    return resolveEffectiveIntegrationMode({
      projectMode: project?.integrationMode,
      projectPath: project?.path ?? projectPath,
      globalDefault: this.defaultIntegrationMode,
    });
  }

  // MARK: - Projects

  public registerProject(inputPath: string, customName?: string): Project | null {
    const canonical = canonicalDirectory(inputPath);
    if (!canonical) return null;
    const now = new Date().toISOString();
    const existing = this.projects.find((p) => p.path === canonical);
    if (existing) {
      existing.source = "manual";
      existing.lastActiveAt = now;
      existing.gitBranch = getGitBranchFast(canonical);
      this.persist();
      this.broadcastSnapshot();
      return existing;
    }

    const name = customName?.trim() || path.basename(canonical) || canonical;
    const project: Project = {
      id: crypto.randomUUID(),
      name,
      path: canonical,
      colorHex: PROJECT_PALETTE[this.projects.length % PROJECT_PALETTE.length],
      gitBranch: getGitBranchFast(canonical),
      addedAt: now,
      lastActiveAt: now,
      source: "manual",
    };
    this.projects = [project, ...this.projects];
    this.persist();
    this.broadcastSnapshot();
    return project;
  }

  public removeProject(projectId: string): void {
    this.projects = this.projects.filter((p) => p.id !== projectId);
    this.persist();
    this.broadcastSnapshot();
  }

  // MARK: - Unified Non-Blocking Chat (Rapid-Fire Parallel Responders)

  private getActiveChatSession(): ChatSession {
    const found = this.chatSessions.find((s) => s.id === this.activeChatSessionId);
    if (found) return found;
    const created = createEmptyChatSession(this.chatProvider);
    this.chatSessions = [created, ...this.chatSessions];
    this.activeChatSessionId = created.id;
    this.messages = created.messages;
    return created;
  }

  private syncActiveChatSession(touchUpdatedAt = false): void {
    this.activeChatSessionDirty = false;
    const active = this.getActiveChatSession();
    const cappedMessages = this.messages.slice(-MAX_MESSAGES_PER_SESSION);
    if (cappedMessages.length !== this.messages.length) {
      this.messages = cappedMessages;
    }
    const nextUpdatedAt = touchUpdatedAt ? new Date().toISOString() : active.updatedAt;
    const compactUsage = toCompactChatSessionUsage(
      summarizeChatSessionUsage(cappedMessages, { maxRecentTurns: 0 }),
    );
    const updated: ChatSession = {
      ...active,
      title: deriveChatSessionTitle(cappedMessages),
      preview: deriveChatSessionPreview(cappedMessages),
      messages: cappedMessages,
      updatedAt: nextUpdatedAt,
      provider:
        cappedMessages.length > 0
          ? active.provider ?? this.chatProvider
          : this.chatProvider,
      backendSessionIds: { ...(active.backendSessionIds ?? {}) },
      usageSummary: compactUsage.measuredTurnCount > 0 ? compactUsage : undefined,
    };
    const nextSessions = this.chatSessions.map((s) => (s.id === active.id ? updated : s));
    this.chatSessions = capChatSessionsPreservingActive(
      nextSessions,
      active.id,
      MAX_CHAT_SESSIONS,
    );
  }

  private withChatSessionLock<T>(action: () => Promise<T>): Promise<T> {
    const next = this.chatSessionTransitionQueue.then(action, action);
    this.chatSessionTransitionQueue = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  private markCancelledCodexTurn(threadId: string, turnId: string | null): void {
    if (!threadId || !turnId) return;
    if (this.cancelledCodexTurns.size >= 200) {
      const oldest = this.cancelledCodexTurns.values().next().value;
      if (oldest) this.cancelledCodexTurns.delete(oldest);
    }
    this.cancelledCodexTurns.add(`${threadId}:${turnId}`);
  }

  private isMessageStreaming(messageId: string): boolean {
    const active = this.messages.find((m) => m.id === messageId);
    if (active) return active.isStreaming;
    for (const session of this.chatSessions) {
      const found = session.messages.find((m) => m.id === messageId);
      if (found) return found.isStreaming;
    }
    return false;
  }

  private appendMessagesToActiveChat(newMessages: ChatMessage[]): void {
    if (newMessages.length === 0) return;
    this.messages = [...this.messages, ...newMessages];
    this.snapshotVersion += 1;
    this.syncActiveChatSession(true);
  }

  private recordBackendSessionId(
    sessionId: string,
    provider: AgentProvider,
    backendId: string,
    options: { overwrite?: boolean } = {},
  ): void {
    if (!backendId) return;
    let changed = false;
    this.chatSessions = this.chatSessions.map((s) => {
      if (s.id !== sessionId) return s;
      const prev = s.backendSessionIds?.[provider];
      if (prev && !options.overwrite) return s;
      if (prev === backendId) return s;
      changed = true;
      return {
        ...s,
        backendSessionIds: {
          ...(s.backendSessionIds ?? {}),
          [provider]: backendId,
        },
      };
    });
    if (changed) {
      this.schedulePersist();
    }
  }

  private recordFailedResumeId(key: string): void {
    if (this.failedResumeIds.has(key)) return;
    if (this.failedResumeIds.size >= MAX_FAILED_RESUME_IDS) {
      const oldest = this.failedResumeIds.values().next().value;
      if (oldest) this.failedResumeIds.delete(oldest);
    }
    this.failedResumeIds.add(key);
  }

  private getPreferredResumableAgySessionId(sessionId = this.activeChatSessionId): string | null {
    const session = this.chatSessions.find((s) => s.id === sessionId);
    const savedId = session?.backendSessionIds?.agy ?? null;
    if (!savedId || this.failedResumeIds.has(`agy:${savedId}`)) return null;
    if (this.agyResponderLanes.some((l) => l.sessionId === savedId)) return null;
    return savedId;
  }

  private getPreferredResumableCodexThreadId(sessionId = this.activeChatSessionId): string | null {
    const session = this.chatSessions.find((s) => s.id === sessionId);
    const savedId = session?.backendSessionIds?.codex ?? null;
    if (!savedId || this.failedResumeIds.has(`codex:${savedId}`)) return null;
    if (this.interruptingCodexThreadIds.has(savedId)) return null;
    if (this.responderLanes.some((l) => l.threadId === savedId)) return null;
    return savedId;
  }

  private getPreferredResumableClaudeSessionId(
    sessionId = this.activeChatSessionId,
  ): string | null {
    const session = this.chatSessions.find((s) => s.id === sessionId);
    const savedId = session?.backendSessionIds?.claude ?? null;
    if (!savedId || this.failedResumeIds.has(`claude:${savedId}`)) return null;
    if (this.claudeResponderLanes.some((l) => l.sessionId === savedId)) return null;
    return savedId;
  }

  private detachOrchestratorLanes(): void {
    this.chatSessionEpoch += 1;
    this.responderLanes = [];
    this.codexPrewarmPromise = null;
    this.claudeResponderLanes = [];
    this.activeTurnMetrics.clear();
    const oldAgyLanes = this.agyResponderLanes;
    this.agyResponderLanes = [];
    this.agyPrewarmPromise = null;
    for (const lane of oldAgyLanes) {
      void this.agyOrchestratorClient.closeSession(lane.sessionId);
    }
  }

  private recordProcessedClientMessageId(
    clientMessageId: string,
    chatSessionId: string,
    userMessageId: string,
  ): void {
    this.processedClientMessageIds.delete(clientMessageId);
    this.processedClientMessageIds.set(clientMessageId, { chatSessionId, userMessageId });
    while (this.processedClientMessageIds.size > MAX_PROCESSED_CLIENT_MESSAGE_IDS) {
      const oldestKey = this.processedClientMessageIds.keys().next().value;
      if (oldestKey === undefined) break;
      this.processedClientMessageIds.delete(oldestKey);
    }
  }

  public findMessageByClientId(
    rawClientMessageId: string,
  ): { chatSessionId: string; userMessageId: string } | null {
    const normalized = normalizeClientMessageId(rawClientMessageId);
    if (!normalized) return null;
    const cached = this.processedClientMessageIds.get(normalized);
    if (cached) {
      this.processedClientMessageIds.delete(normalized);
      this.processedClientMessageIds.set(normalized, cached);
      return cached;
    }
    const activeMatch = this.messages.find(
      (m) => m.role === "user" && m.clientMessageId === normalized,
    );
    if (activeMatch) {
      const record = {
        chatSessionId: this.activeChatSessionId,
        userMessageId: activeMatch.id,
      };
      this.recordProcessedClientMessageId(normalized, record.chatSessionId, record.userMessageId);
      return record;
    }
    for (const session of this.chatSessions) {
      const match = (session.messages ?? []).find(
        (m) => m.role === "user" && m.clientMessageId === normalized,
      );
      if (match) {
        const record = {
          chatSessionId: session.id,
          userMessageId: match.id,
        };
        this.recordProcessedClientMessageId(normalized, record.chatSessionId, record.userMessageId);
        return record;
      }
    }
    return null;
  }

  private findPairedAssistantMessage(
    userMessageId: string,
    chatSessionId?: string | null,
  ): ChatMessage | undefined {
    const inActive = this.messages.find(
      (m) => m.role === "assistant" && m.replyToMessageId === userMessageId,
    );
    if (inActive) return inActive;
    if (chatSessionId) {
      const targetSession = this.chatSessions.find((s) => s.id === chatSessionId);
      const found = targetSession?.messages.find(
        (m) => m.role === "assistant" && m.replyToMessageId === userMessageId,
      );
      if (found) return found;
    }
    for (const session of this.chatSessions) {
      const found = session.messages.find(
        (m) => m.role === "assistant" && m.replyToMessageId === userMessageId,
      );
      if (found) return found;
    }
    return undefined;
  }

  private notifyMessageCompletionWaiters(messageId: string): void {
    const waiters = this.messageCompletionWaiters.get(messageId);
    if (!waiters || waiters.size === 0) return;
    this.messageCompletionWaiters.delete(messageId);
    for (const notify of waiters) {
      try {
        notify();
      } catch {
        // ignore listener errors
      }
    }
  }

  private clearAllMessageCompletionWaiters(): void {
    for (const [, waiters] of [...this.messageCompletionWaiters.entries()]) {
      for (const notify of waiters) {
        try {
          notify();
        } catch {
          // ignore listener errors
        }
      }
    }
    this.messageCompletionWaiters.clear();
  }

  private waitForAssistantMessageCompletion(
    assistantMessageId: string,
    timeoutMs: number,
  ): Promise<{ completed: boolean; timedOut: boolean; message: ChatMessage | null }> {
    const initial = this.findMessageById(assistantMessageId) ?? null;
    if (!initial || !initial.isStreaming) {
      return Promise.resolve({
        completed: Boolean(initial && !initial.isStreaming),
        timedOut: false,
        message: initial,
      });
    }

    return new Promise((resolve) => {
      let settled = false;
      let timer: NodeJS.Timeout | null = null;

      const finish = (timedOut: boolean) => {
        if (settled) return;
        settled = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        const set = this.messageCompletionWaiters.get(assistantMessageId);
        if (set) {
          set.delete(onDone);
          if (set.size === 0) {
            this.messageCompletionWaiters.delete(assistantMessageId);
          }
        }
        const latest = this.findMessageById(assistantMessageId) ?? null;
        resolve({
          completed: Boolean(latest && !latest.isStreaming),
          timedOut: timedOut && Boolean(latest?.isStreaming),
          message: latest,
        });
      };

      const onDone = () => finish(false);

      let set = this.messageCompletionWaiters.get(assistantMessageId);
      if (!set) {
        set = new Set();
        this.messageCompletionWaiters.set(assistantMessageId, set);
      }
      set.add(onDone);

      timer = setTimeout(() => finish(true), Math.max(100, timeoutMs));
      timer.unref?.();

      // Re-check synchronously in case state settled before registration
      const recheck = this.findMessageById(assistantMessageId);
      if (!recheck || !recheck.isStreaming) {
        finish(false);
      }
    });
  }

  public async sendMessageWithResult(payload: SendMessagePayload): Promise<{
    ok: boolean;
    deduplicated: boolean;
    chatSessionId: string;
    userMessageId: string | null;
    assistantMessageId: string | null;
    provider: AgentProvider;
    error?: string;
  }> {
    this.syncExternalState();
    const trimmed = payload.text.trim();
    const clientMessageId = normalizeClientMessageId(payload.clientMessageId);
    const rawAttachments = payload.attachments ?? [];
    const activeSession = this.getActiveChatSession();
    const selectedProvider = this.chatProvider;
    if (!trimmed && rawAttachments.length === 0) {
      return {
        ok: false,
        deduplicated: false,
        chatSessionId: activeSession.id,
        userMessageId: null,
        assistantMessageId: null,
        provider: selectedProvider,
        error: "Message text or attachments is required.",
      };
    }

    if (clientMessageId) {
      const existing = this.findMessageByClientId(clientMessageId);
      if (existing) {
        const pairedAssistant = this.findPairedAssistantMessage(
          existing.userMessageId,
          existing.chatSessionId,
        );
        return {
          ok: true,
          deduplicated: true,
          chatSessionId: existing.chatSessionId,
          userMessageId: existing.userMessageId,
          assistantMessageId: pairedAssistant?.id ?? null,
          provider: pairedAssistant?.provider ?? selectedProvider,
        };
      }
    }

    const attachments: ChatAttachment[] = rawAttachments.map((att) => {
      if (att.kind === "image" && !att.imagePath && att.imageDataUrl) {
        const parsed = parseImageDataUrl(att.imageDataUrl, MAX_IMAGE_FILE_BYTES);
        if (parsed.ok) {
          const saved = this.store.saveImageBuffer(parsed.buffer, parsed.mimeType, "mobile");
          return stripInlineImageDataUrlFromAttachment({
            ...att,
            imagePath: saved.imagePath,
          });
        }
      }
      return stripInlineImageDataUrlFromAttachment(att);
    });
    const explicitMentions = Array.isArray(payload.mentions) ? payload.mentions : [];
    if (!trimmed && attachments.length === 0) {
      return {
        ok: false,
        deduplicated: false,
        chatSessionId: activeSession.id,
        userMessageId: null,
        assistantMessageId: null,
        provider: selectedProvider,
        error: "Message text or valid attachments is required.",
      };
    }

    this.lastErrorBanner = null;
    const displayUserText = trimmed || "(添付を参照してください)";
    const hadOtherActive =
      this.responderLanes.some((l) => l.activeAssistantMessageId !== null) ||
      this.agyResponderLanes.some((l) => l.activeAssistantMessageId !== null) ||
      this.activeCliResponders.size > 0;
    const sessionId = activeSession.id;
    const sentAtMs = this.now();

    const mentionRefs = extractMentionRefsForMessage(
      displayUserText,
      this.projects,
      this.tasks,
      explicitMentions,
    );

    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      ...(clientMessageId ? { clientMessageId } : {}),
      role: "user",
      text: displayUserText,
      attachments,
      ...(mentionRefs.length > 0 ? { mentions: mentionRefs } : {}),
      toolChips: [],
      isStreaming: false,
      createdAt: new Date(sentAtMs).toISOString(),
    };

    if (clientMessageId) {
      this.recordProcessedClientMessageId(clientMessageId, sessionId, userMsg.id);
    }

    const snippet = displayUserText.replace(/\s+/g, " ").slice(0, 44);
    const assistantMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: "assistant",
      provider: selectedProvider,
      text: "",
      attachments: [],
      toolChips: [],
      replyToMessageId: userMsg.id,
      replyToSnippet: hadOtherActive ? snippet : undefined,
      isStreaming: true,
      createdAt: new Date(sentAtMs).toISOString(),
    };

    this.appendMessagesToActiveChat([userMsg, assistantMsg]);
    this.persist();
    this.broadcastSnapshot();

    void this.dispatchParallelResponderTurn({
      chatSessionId: sessionId,
      provider: selectedProvider,
      userMessageId: userMsg.id,
      assistantMessageId: assistantMsg.id,
      userText: displayUserText,
      attachments,
      explicitMentions,
      hadOtherActive,
      sentAtMs,
    });

    return {
      ok: true,
      deduplicated: false,
      chatSessionId: sessionId,
      userMessageId: userMsg.id,
      assistantMessageId: assistantMsg.id,
      provider: selectedProvider,
    };
  }

  public async sendMessage(payload: SendMessagePayload): Promise<void> {
    await this.sendMessageWithResult(payload);
  }

  public async stopMessage(messageId: string): Promise<void> {
    this.activeTurnMetrics.delete(messageId);
    const cliHandle = this.activeCliResponders.get(messageId);
    if (cliHandle) {
      this.activeCliResponders.delete(messageId);
      this.claudeResponderLanes = this.claudeResponderLanes.filter(
        (l) => l.activeAssistantMessageId !== messageId,
      );
      cliHandle.cancel();
      this.finishAssistantMessage(messageId, "停止しました。");
      this.persist();
      this.broadcastSnapshot();
      return;
    }

    const agyLaneIdx = this.agyResponderLanes.findIndex(
      (l) => l.activeAssistantMessageId === messageId,
    );
    if (agyLaneIdx !== -1) {
      const [lane] = this.agyResponderLanes.splice(agyLaneIdx, 1);
      lane.cancelled = true;
      lane.activeAssistantMessageId = null;
      this.agyOrchestratorClient.cancelSession(lane.sessionId);
      this.finishAssistantMessage(messageId, "停止しました。");
      this.persist();
      this.broadcastSnapshot();
      return;
    }

    const laneIdx = this.responderLanes.findIndex((l) => l.activeAssistantMessageId === messageId);
    if (laneIdx === -1) {
      this.finishAssistantMessage(messageId, "停止しました。");
      this.persist();
      this.broadcastSnapshot();
      return;
    }
    // Discard the interrupted lane from the pool so subsequent rapid-fire sends cannot reuse
    // the same thread while an interrupt / late turn/completed is still in flight.
    const [lane] = this.responderLanes.splice(laneIdx, 1);
    lane.activeAssistantMessageId = null;
    const interruptedTurnId = lane.activeTurnId;
    lane.activeTurnId = null;
    lane.pendingUsage = null;
    lane.pendingSyncProjectsHash = undefined;
    lane.pendingPromptChars = undefined;
    lane.streamedItemIds?.clear();
    lane.lastAgentMessageItemId = null;
    this.markCancelledCodexTurn(lane.threadId, interruptedTurnId);
    this.interruptingCodexThreadIds.add(lane.threadId);
    this.finishAssistantMessage(messageId, "停止しました。");
    this.persist();
    this.broadcastSnapshot();
    try {
      if (interruptedTurnId) {
        await this.orchestratorClient.interruptTurn(lane.threadId, interruptedTurnId).catch(() => {});
      }
    } finally {
      this.interruptingCodexThreadIds.delete(lane.threadId);
    }
    void this.prewarmIdleLane();
  }

  public async stopAllResponders(): Promise<void> {
    const activeCodexIds = this.responderLanes
      .map((l) => l.activeAssistantMessageId)
      .filter((id): id is string => Boolean(id));
    const activeAgyIds = this.agyResponderLanes
      .map((l) => l.activeAssistantMessageId)
      .filter((id): id is string => Boolean(id));
    const activeCliIds = [...this.activeCliResponders.keys()];
    await Promise.all(
      [...activeCodexIds, ...activeAgyIds, ...activeCliIds].map((id) => this.stopMessage(id)),
    );
  }

  public async startFreshChat(): Promise<void> {
    return this.withChatSessionLock(async () => {
      await this.stopAllResponders();
      this.syncActiveChatSession(false);

      const current = this.getActiveChatSession();
      this.detachOrchestratorLanes();

      if (current.messages.length === 0) {
        // Already on an empty chat — keep it clean without creating duplicate empty entries
        const now = new Date().toISOString();
        this.chatSessions = this.chatSessions.map((s) =>
          s.id === current.id
            ? { ...s, updatedAt: now, provider: this.chatProvider, backendSessionIds: {} }
            : s,
        );
        this.messages = [];
      } else {
        // Preserve the previous chat in history and create a fresh active session
        const fresh = createEmptyChatSession(this.chatProvider);
        this.chatSessions = capChatSessionsPreservingActive(
          [fresh, ...this.chatSessions],
          fresh.id,
          MAX_CHAT_SESSIONS,
        );
        this.activeChatSessionId = fresh.id;
        this.messages = [];
      }

      this.persist();
      this.broadcastSnapshot();
      if (this.providers.codex.available) {
        void this.prewarmIdleLane();
      }
      if (this.chatProvider === "agy" && this.providers.agy.available) {
        void this.ensureAgyReadyAndPrewarm();
      }
    });
  }

  public async selectChatSession(sessionId: string): Promise<boolean> {
    return this.withChatSessionLock(async () => {
      this.syncExternalState();
      if (!sessionId) return false;
      const target = this.chatSessions.find((s) => s.id === sessionId);
      if (!target) return false;
      if (sessionId === this.activeChatSessionId) return true;

      await this.stopAllResponders();
      this.syncActiveChatSession(false);

      const outgoingId = this.activeChatSessionId;
      const outgoing = this.chatSessions.find((s) => s.id === outgoingId);
      this.detachOrchestratorLanes();

      // Prune abandoned empty draft when switching back to a historical chat
      if (outgoing && outgoing.id !== sessionId && outgoing.messages.length === 0) {
        this.chatSessions = this.chatSessions.filter((s) => s.id !== outgoing.id);
      }

      const latestTarget = this.chatSessions.find((s) => s.id === sessionId);
      if (!latestTarget) return false;

      this.activeChatSessionId = latestTarget.id;
      this.messages = latestTarget.messages;

      // Mark providers without a saved backend session ID as needing context rebind on next turn
      if (latestTarget.messages.length > 0) {
        for (const prov of ["codex", "agy", "claude"] as AgentProvider[]) {
          if (!latestTarget.backendSessionIds?.[prov]) {
            this.rebindContextNeeded.add(`${latestTarget.id}:${prov}`);
          }
        }
      }

      this.persist();
      this.broadcastSnapshot();

      if (this.providers.codex.available) {
        void this.prewarmIdleLane();
      }
      if (this.chatProvider === "agy" && this.providers.agy.available) {
        void this.ensureAgyReadyAndPrewarm();
      }
      return true;
    });
  }

  public async deleteChatSession(sessionId: string): Promise<void> {
    return this.withChatSessionLock(async () => {
      if (!sessionId) return;
      const targetSession = this.chatSessions.find((s) => s.id === sessionId);
      if (!targetSession) return;

      const deletingActive = sessionId === this.activeChatSessionId;
      if (deletingActive) {
        await this.stopAllResponders();
        this.detachOrchestratorLanes();
      }

      this.chatSessions = this.chatSessions.filter((s) => s.id !== sessionId);
      for (const prov of ["codex", "agy", "claude"] as AgentProvider[]) {
        this.rebindContextNeeded.delete(`${sessionId}:${prov}`);
        const savedBackendId = targetSession.backendSessionIds?.[prov];
        if (savedBackendId) {
          this.failedResumeIds.delete(`${prov}:${savedBackendId}`);
          if (prov === "codex") {
            this.codexThreadLastTotalUsage.delete(savedBackendId);
          }
        }
      }

      if (deletingActive) {
        if (this.chatSessions.length === 0) {
          const fresh = createEmptyChatSession(this.chatProvider);
          this.chatSessions = [fresh];
        }
        const nextActive = this.chatSessions[0]!;
        this.activeChatSessionId = nextActive.id;
        this.messages = nextActive.messages;
        this.persist();
        this.broadcastSnapshot();
        if (this.providers.codex.available) {
          void this.prewarmIdleLane();
        }
        if (this.chatProvider === "agy" && this.providers.agy.available) {
          void this.ensureAgyReadyAndPrewarm();
        }
        return;
      }

      this.persist();
      this.broadcastSnapshot();
    });
  }

  private beginTurnMetrics(
    assistantMessageId: string,
    args: {
      provider: AgentProvider;
      laneId: string;
      laneMode: LaneMode;
      rotationReason: LaneRotationReason | null;
      turnCount: number;
      built: BuiltOrchestratorPrompt;
      sentAtMs: number;
    },
  ): void {
    this.activeTurnMetrics.set(assistantMessageId, {
      provider: args.provider,
      laneId: args.laneId,
      laneMode: args.laneMode,
      rotationReason: args.rotationReason,
      turnCount: args.turnCount,
      injectedChars: args.built.prompt.length,
      injectedTranscriptCount: args.built.injectedTranscriptCount,
      projectsInjected: args.built.projectsInjected,
      tasksInjectedCount: args.built.tasksInjectedCount,
      sentAtMs: args.sentAtMs,
      firstTokenAtMs: null,
      usedSearchChatHistory: false,
    });
  }

  private markTurnFirstToken(assistantMessageId: string): void {
    const entry = this.activeTurnMetrics.get(assistantMessageId);
    if (entry && entry.firstTokenAtMs === null) {
      entry.firstTokenAtMs = this.now();
    }
  }

  private markTurnUsedSearchChatHistory(assistantMessageId: string | null | undefined): void {
    if (!assistantMessageId) return;
    const entry = this.activeTurnMetrics.get(assistantMessageId);
    if (entry) {
      entry.usedSearchChatHistory = true;
    }
  }

  private finalizeTurnMetrics(assistantMessageId: string | null | undefined): void {
    if (!assistantMessageId) return;
    const entry = this.activeTurnMetrics.get(assistantMessageId);
    if (!entry) return;
    this.activeTurnMetrics.delete(assistantMessageId);
    const completedAtMs = this.now();
    this.orchestratorMetricsLogger.record({
      timestamp: new Date(completedAtMs).toISOString(),
      provider: entry.provider,
      laneId: entry.laneId,
      laneMode: entry.laneMode,
      rotationReason: entry.rotationReason,
      turnCount: entry.turnCount,
      injectedChars: entry.injectedChars,
      injectedTranscriptCount: entry.injectedTranscriptCount,
      projectsInjected: entry.projectsInjected,
      tasksInjectedCount: entry.tasksInjectedCount,
      ttftMs:
        entry.firstTokenAtMs !== null ? Math.max(0, entry.firstTokenAtMs - entry.sentAtMs) : null,
      totalMs: Math.max(0, completedAtMs - entry.sentAtMs),
      usedSearchChatHistory: entry.usedSearchChatHistory,
    });
  }

  private commitLaneSyncState(
    lane: OrchestratorLaneState & {
      pendingSyncProjectsHash?: string | null;
      pendingPromptChars?: number;
    },
    assistantMessageId: string | null,
  ): void {
    const replyLength = assistantMessageId
      ? (this.findMessageById(assistantMessageId)?.text.length ?? 0)
      : 0;
    lane.turnCount = (lane.turnCount ?? 0) + 1;
    lane.lastUsedAt = this.now();
    if (assistantMessageId) {
      lane.lastSyncedMessageId = assistantMessageId;
    }
    if (lane.pendingSyncProjectsHash !== undefined) {
      lane.lastProjectsHash = lane.pendingSyncProjectsHash;
      lane.pendingSyncProjectsHash = undefined;
    }
    lane.cumulativeChars =
      (lane.cumulativeChars ?? 0) + (lane.pendingPromptChars ?? 0) + replyLength;
    lane.pendingPromptChars = undefined;
  }

  private async dispatchParallelResponderTurn(args: {
    chatSessionId: string;
    provider: AgentProvider;
    userMessageId: string;
    assistantMessageId: string;
    userText: string;
    attachments: ChatAttachment[];
    explicitMentions?: readonly ExplicitMentionTarget[];
    hadOtherActive: boolean;
    sentAtMs: number;
  }): Promise<void> {
    try {
      if (!this.isConnected) {
        await this.start();
      }

      const rebindKey = `${args.chatSessionId}:${args.provider}`;
      const buildPromptForTurn = (
        lane: OrchestratorLaneState | null,
        isRestoredRebind: boolean,
      ): BuiltOrchestratorPrompt =>
        this.buildOrchestratorPromptWithMeta(args.userText, args.attachments, {
          lane,
          userMessageId: args.userMessageId,
          assistantMessageId: args.assistantMessageId,
          isRestoredContextRebind: isRestoredRebind,
          explicitMentions: args.explicitMentions,
        });

      const imagePaths = args.attachments
        .map((a) => a.imagePath)
        .filter((p): p is string => Boolean(p));

      if (args.provider === "agy") {
        await this.dispatchAgyOrchestratorTurn({
          chatSessionId: args.chatSessionId,
          assistantMessageId: args.assistantMessageId,
          buildPrompt: buildPromptForTurn,
          imagePaths,
          model: this.chatModel,
          effort: this.chatEffort,
          sentAtMs: args.sentAtMs,
        });
        return;
      }

      if (args.provider === "claude") {
        this.dispatchClaudeOrchestratorTurn({
          chatSessionId: args.chatSessionId,
          assistantMessageId: args.assistantMessageId,
          buildPrompt: buildPromptForTurn,
          imagePaths,
          hadOtherActive: args.hadOtherActive,
          sentAtMs: args.sentAtMs,
        });
        return;
      }

      // Codex app-server fast parallel lane pool
      if (!this.providers.codex.available) {
        throw new Error("Codex に接続できませんでした。");
      }

      const dispatchEpoch = this.chatSessionEpoch;
      await this.ensureCodexOrchestratorConnected();
      if (dispatchEpoch !== this.chatSessionEpoch || !this.isMessageStreaming(args.assistantMessageId)) {
        return;
      }
      this.codexOrchestratorStartingCount += 1;
      let acquired: Awaited<ReturnType<ConductorController["acquireResponderLane"]>> = null;
      let turnId: string;
      let selectedModel: string | null;
      try {
        acquired = await this.acquireResponderLane(
          args.assistantMessageId,
          args.chatSessionId,
          dispatchEpoch,
        );
        if (!acquired) {
          return;
        }
        const { lane, threadId, resumed, replacedStale, laneMode, rotationReason } = acquired;
        if (dispatchEpoch !== this.chatSessionEpoch || !this.isMessageStreaming(args.assistantMessageId)) {
          this.responderLanes = this.responderLanes.filter(
            (l) => !(l.threadId === threadId && l.activeAssistantMessageId === args.assistantMessageId),
          );
          return;
        }
        const needsRebind = !resumed && this.rebindContextNeeded.has(rebindKey);
        if (resumed || needsRebind) {
          this.rebindContextNeeded.delete(rebindKey);
        }

        this.updateMessage(args.assistantMessageId, (m) => {
          m.responderThreadId = threadId;
        });
        this.recordBackendSessionId(args.chatSessionId, "codex", threadId, {
          overwrite: replacedStale,
        });

        const built = buildPromptForTurn(lane, needsRebind);
        selectedModel = this.chatModel;
        const laneBeforeStart = this.responderLanes.find(
          (l) => l.threadId === threadId && l.activeAssistantMessageId === args.assistantMessageId,
        );
        if (!laneBeforeStart) {
          return;
        }
        laneBeforeStart.activeModel = selectedModel;
        laneBeforeStart.pendingUsage = null;
        laneBeforeStart.lastUsedAt = this.now();
        laneBeforeStart.pendingSyncProjectsHash = built.projectsHash;
        laneBeforeStart.pendingPromptChars = built.prompt.length;

        this.beginTurnMetrics(args.assistantMessageId, {
          provider: "codex",
          laneId: threadId,
          laneMode,
          rotationReason,
          turnCount: (laneBeforeStart.turnCount ?? 0) + 1,
          built,
          sentAtMs: args.sentAtMs,
        });
        turnId = await this.orchestratorClient.startTurn({
          threadId,
          text: built.prompt,
          imagePaths,
          model: selectedModel,
          effort: this.chatEffort,
        });
      } finally {
        this.codexOrchestratorStartingCount = Math.max(0, this.codexOrchestratorStartingCount - 1);
      }
      const { threadId } = acquired;

      const activeLane = this.responderLanes.find(
        (l) => l.threadId === threadId && l.activeAssistantMessageId === args.assistantMessageId,
      );
      if (!activeLane || dispatchEpoch !== this.chatSessionEpoch || !this.isMessageStreaming(args.assistantMessageId)) {
        this.activeTurnMetrics.delete(args.assistantMessageId);
        this.markCancelledCodexTurn(threadId, turnId);
        void this.orchestratorClient.interruptTurn(threadId, turnId).catch(() => {});
        return;
      }
      activeLane.activeTurnId = turnId;
      activeLane.activeModel = selectedModel;
      this.updateMessage(args.assistantMessageId, (m) => {
        m.responderTurnId = turnId;
      });
      this.scheduleBroadcast();
    } catch (err) {
      this.activeTurnMetrics.delete(args.assistantMessageId);
      this.activeCliResponders.delete(args.assistantMessageId);
      this.claudeResponderLanes = this.claudeResponderLanes.filter(
        (l) => l.activeAssistantMessageId !== args.assistantMessageId,
      );
      const laneIdx = this.responderLanes.findIndex(
        (l) => l.activeAssistantMessageId === args.assistantMessageId,
      );
      if (laneIdx !== -1) {
        this.responderLanes[laneIdx].activeAssistantMessageId = null;
        this.responderLanes[laneIdx].activeTurnId = null;
        this.responderLanes[laneIdx].pendingSyncProjectsHash = undefined;
        this.responderLanes[laneIdx].pendingPromptChars = undefined;
      }
      const agyLaneIdx = this.agyResponderLanes.findIndex(
        (l) => l.activeAssistantMessageId === args.assistantMessageId,
      );
      if (agyLaneIdx !== -1) {
        const [failedLane] = this.agyResponderLanes.splice(agyLaneIdx, 1);
        void this.agyOrchestratorClient.closeSession(failedLane.sessionId);
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.updateMessage(args.assistantMessageId, (m) => {
        m.text = m.text
          ? `${m.text}\n\nエラー: ${msg}`
          : `エラーが発生しました: ${msg}`;
        m.isStreaming = false;
      });
      this.lastErrorBanner = msg;
      this.persist();
      this.broadcastSnapshot();
    }
  }

  private acquireClaudeResponderLane(
    assistantMessageId: string,
    chatSessionId: string,
    options: { retriedWithoutResume?: boolean } = {},
  ): {
    lane: ClaudeResponderLane;
    resumed: boolean;
    replacedStale: boolean;
    laneMode: LaneMode;
    rotationReason: LaneRotationReason | null;
  } {
    const now = this.now();
    const savedId =
      this.chatSessions.find((s) => s.id === chatSessionId)?.backendSessionIds?.claude ?? null;

    if (!options.retriedWithoutResume) {
      const { selected, expired, rotationReason } = partitionIdleLanesForAcquire(
        this.claudeResponderLanes,
        (l) =>
          l.activeAssistantMessageId === null &&
          Boolean(l.sessionId) &&
          !this.failedResumeIds.has(`claude:${l.sessionId}`),
        now,
        this.laneRotationPolicy,
      );

      if (expired.length > 0) {
        const expiredSet = new Set(expired);
        this.claudeResponderLanes = this.claudeResponderLanes.filter((l) => !expiredSet.has(l));
      }

      if (selected) {
        selected.activeAssistantMessageId = assistantMessageId;
        const isContinuation = (selected.turnCount ?? 0) > 0;
        const laneMode: LaneMode = isContinuation
          ? "reused"
          : rotationReason
            ? "rotated"
            : "new";
        return {
          lane: selected,
          resumed: Boolean(selected.sessionId),
          replacedStale: false,
          laneMode,
          rotationReason: laneMode === "rotated" ? rotationReason : null,
        };
      }

      if (rotationReason) {
        const rotatedLane: ClaudeResponderLane = {
          laneId: crypto.randomUUID(),
          sessionId: null,
          activeAssistantMessageId: assistantMessageId,
          ...createInitialLaneState(now),
        };
        this.claudeResponderLanes.push(rotatedLane);
        return {
          lane: rotatedLane,
          resumed: false,
          replacedStale: true,
          laneMode: "rotated",
          rotationReason,
        };
      }
    }

    const preferredSessionId = options.retriedWithoutResume
      ? null
      : this.getPreferredResumableClaudeSessionId(chatSessionId);
    const freshLane: ClaudeResponderLane = {
      laneId: crypto.randomUUID(),
      sessionId: preferredSessionId,
      activeAssistantMessageId: assistantMessageId,
      ...createInitialLaneState(now),
    };
    this.claudeResponderLanes.push(freshLane);
    return {
      lane: freshLane,
      resumed: Boolean(preferredSessionId && savedId && preferredSessionId === savedId),
      replacedStale: Boolean(options.retriedWithoutResume),
      laneMode: "new",
      rotationReason: null,
    };
  }

  private releaseClaudeLane(
    lane: ClaudeResponderLane,
    options: { discard?: boolean } = {},
  ): void {
    lane.activeAssistantMessageId = null;
    if (options.discard || !lane.sessionId) {
      this.claudeResponderLanes = this.claudeResponderLanes.filter((l) => l !== lane);
      return;
    }
    const { kept } = trimIdleLanesByMru(
      this.claudeResponderLanes,
      (l) => l.activeAssistantMessageId === null,
      this.maxIdleLanes,
    );
    this.claudeResponderLanes = kept;
  }

  private dispatchClaudeOrchestratorTurn(args: {
    chatSessionId: string;
    assistantMessageId: string;
    buildPrompt: (
      lane: OrchestratorLaneState | null,
      isRestoredRebind: boolean,
    ) => BuiltOrchestratorPrompt;
    imagePaths: string[];
    hadOtherActive: boolean;
    sentAtMs: number;
    retriedWithoutResume?: boolean;
  }): void {
    const instructions = this.buildOrchestratorDeveloperInstructions();
    const acquired = this.acquireClaudeResponderLane(args.assistantMessageId, args.chatSessionId, {
      retriedWithoutResume: args.retriedWithoutResume,
    });
    const { lane, laneMode, rotationReason } = acquired;
    const resumeId = lane.sessionId;
    const rebindKey = `${args.chatSessionId}:claude`;
    const needsRebind =
      !resumeId &&
      (Boolean(args.retriedWithoutResume) || this.rebindContextNeeded.has(rebindKey));
    const built = args.buildPrompt(lane, needsRebind);
    lane.lastUsedAt = this.now();
    lane.pendingSyncProjectsHash = built.projectsHash;
    lane.pendingPromptChars = built.prompt.length;

    this.beginTurnMetrics(args.assistantMessageId, {
      provider: "claude",
      laneId: lane.sessionId ?? lane.laneId,
      laneMode,
      rotationReason,
      turnCount: (lane.turnCount ?? 0) + 1,
      built,
      sentAtMs: args.sentAtMs,
    });

    let sawOutput = false;
    let runningHandle: RunningCliTurn | null = null;
    const isStaleClaudeCallback = (): boolean =>
      runningHandle !== null && this.activeCliResponders.get(args.assistantMessageId) !== runningHandle;

    const callbacks = {
      onSessionId: (sid: string) => {
        if (isStaleClaudeCallback()) return;
        lane.sessionId = sid;
        const metric = this.activeTurnMetrics.get(args.assistantMessageId);
        if (metric) {
          metric.laneId = sid;
        }
        this.updateMessage(args.assistantMessageId, (m) => {
          m.responderThreadId = sid;
        });
        this.recordBackendSessionId(args.chatSessionId, "claude", sid, {
          overwrite: acquired.replacedStale || Boolean(args.retriedWithoutResume),
        });
      },
      onTextDelta: (delta: string) => {
        if (isStaleClaudeCallback()) return;
        sawOutput = true;
        this.markTurnFirstToken(args.assistantMessageId);
        this.updateMessage(args.assistantMessageId, (m) => {
          m.text += delta;
        });
        this.scheduleDeltaBroadcast("message", args.assistantMessageId);
      },
      onReasoningDelta: (delta: string) => {
        if (isStaleClaudeCallback()) return;
        sawOutput = true;
        this.markTurnFirstToken(args.assistantMessageId);
        this.updateMessage(args.assistantMessageId, (m) => {
          m.reasoningSummary = (m.reasoningSummary ?? "") + delta;
        });
        this.scheduleDeltaBroadcast("message", args.assistantMessageId);
      },
      onToolEvent: (ev: {
        id: string;
        name: string;
        detail?: string;
        completed: boolean;
        isError?: boolean;
      }) => {
        if (isStaleClaudeCallback()) return;
        sawOutput = true;
        const cleanName = ev.name.replace(/^mcp_+conductor_+/, "");
        if (cleanName === "search_chat_history") {
          this.markTurnUsedSearchChatHistory(args.assistantMessageId);
        }
        this.upsertToolChip(
          args.assistantMessageId,
          ev.id,
          friendlyToolLabel(cleanName, this.getUiLocale()),
          ev.detail ?? null,
          ev.completed,
          Boolean(ev.isError),
          cleanName,
        );
        this.scheduleDeltaBroadcast("message", args.assistantMessageId);
      },
      onRateLimit: (window: ProviderQuotaWindow) => {
        this.recordClaudeRateLimitWindow(window);
      },
      onUsageUpdate: (liveUsage: CliTurnUsage) => {
        if (isStaleClaudeCallback()) return;
        this.attachChatMessageUsage(args.assistantMessageId, {
          provider: "claude",
          model: liveUsage.model ?? this.chatModel ?? "claude",
          tokens: liveUsage,
          exactCostUsd: liveUsage.costUsd,
          isLive: true,
        });
        this.scheduleDeltaBroadcast("message", args.assistantMessageId);
      },
      onComplete: (outcome: {
        ok: boolean;
        finalText: string;
        errorMessage?: string;
        interrupted?: boolean;
        usage?: CliTurnUsage;
      }) => {
        if (isStaleClaudeCallback()) {
          this.cleanupClaudeTurnMcpConfig(args.assistantMessageId);
          return;
        }
        this.activeCliResponders.delete(args.assistantMessageId);
        // If --resume failed before streaming anything, fall back cleanly with re-bound context
        if (
          !outcome.ok &&
          !outcome.interrupted &&
          !sawOutput &&
          resumeId &&
          !args.retriedWithoutResume
        ) {
          this.activeTurnMetrics.delete(args.assistantMessageId);
          this.releaseClaudeLane(lane, { discard: true });
          this.recordFailedResumeId(`claude:${resumeId}`);
          this.rebindContextNeeded.add(rebindKey);
          this.dispatchClaudeOrchestratorTurn({
            ...args,
            retriedWithoutResume: true,
          });
          return;
        }
        this.cleanupClaudeTurnMcpConfig(args.assistantMessageId);
        if (outcome.ok) {
          this.rebindContextNeeded.delete(rebindKey);
        }
        if (outcome.usage) {
          const resolvedModel = outcome.usage.model ?? this.chatModel ?? "claude";
          this.attachChatMessageUsage(args.assistantMessageId, {
            provider: "claude",
            model: resolvedModel,
            tokens: outcome.usage,
            exactCostUsd: outcome.usage.costUsd,
            isLive: false,
          });
          this.recordTurnUsage(
            {
              source: "chat",
              provider: "claude",
              model: resolvedModel,
              projectName: this.inferChatProjectName(args.assistantMessageId),
              chatSessionId: args.chatSessionId,
              messageId: args.assistantMessageId,
              tokens: outcome.usage,
              exactCostUsd: outcome.usage.costUsd,
            },
            { deferPersistAndBroadcast: true },
          );
        }
        if (!outcome.ok && outcome.errorMessage && !outcome.interrupted) {
          this.activeTurnMetrics.delete(args.assistantMessageId);
          this.releaseClaudeLane(lane, { discard: true });
          this.updateMessage(args.assistantMessageId, (m) => {
            m.text = m.text
              ? `${m.text}\n\nエラー: ${outcome.errorMessage}`
              : `エラーが発生しました: ${outcome.errorMessage}`;
            m.isStreaming = false;
          });
          this.lastErrorBanner = outcome.errorMessage;
        } else {
          this.finishAssistantMessage(
            args.assistantMessageId,
            outcome.interrupted ? "停止しました。" : undefined,
          );
          if (outcome.ok && !outcome.interrupted) {
            this.commitLaneSyncState(lane, args.assistantMessageId);
            this.finalizeTurnMetrics(args.assistantMessageId);
            this.releaseClaudeLane(lane);
          } else {
            this.activeTurnMetrics.delete(args.assistantMessageId);
            this.releaseClaudeLane(lane, { discard: true });
          }
        }
        this.schedulePersist();
        this.broadcastSnapshot();
        void this.cliBinaryCoordinator.notifyIdle("claude");
      },
    };

    let turnMcpConfigPath = this.claudeMcpConfigPath;
    const mcpUrl = this.mcpServer?.getUrl();
    if (mcpUrl && this.mcpServer) {
      try {
        const safeId = args.assistantMessageId.replace(/[^A-Za-z0-9_-]/g, "_");
        const createdPath = writeClaudeMcpConfig(
          this.store.baseDir,
          appendUrlQueryParam(
            appendUrlQueryParam(mcpUrl, "assistantMessageId", args.assistantMessageId),
            "caller",
            "orchestrator",
          ),
          this.mcpServer.bearerToken,
          `claude-mcp-${safeId}.json`,
        );
        turnMcpConfigPath = createdPath;
        this.claudeTurnMcpConfigPaths.set(args.assistantMessageId, createdPath);
      } catch {
        turnMcpConfigPath = this.claudeMcpConfigPath;
      }
    }

    this.refreshClaudeBinaryBeforeTurn();
    const running = this.runClaudeOrchestratorTurn(
      {
        cwd: this.store.baseDir,
        prompt: built.prompt,
        systemPrompt: instructions,
        model: this.chatModel,
        effort: this.chatEffort,
        sessionId: resumeId,
        mcpConfigPath: turnMcpConfigPath,
        imagePaths: args.imagePaths,
      },
      callbacks,
    );

    runningHandle = running;
    this.activeCliResponders.set(args.assistantMessageId, running);
    this.scheduleBroadcast();
  }

  // MARK: - Resident AGY ACP Orchestrator Pool

  private async ensureAgyOrchestratorConnected(): Promise<void> {
    await this.cliBinaryCoordinator.prepareForTurn("agy-orchestrator");
    if (this.agyOrchestratorClient.isConnected()) return;
    await this.agyOrchestratorClient.connect({ cwd: this.store.baseDir });
    const count = this.providers.agy.models.length;
    if (this.providers.agy.available) {
      this.providers = {
        ...this.providers,
        agy: {
          ...this.providers.agy,
          detail: `ACP 常駐接続済み (${count} models)`,
        },
      };
      this.broadcastSnapshot();
    }
  }

  private async ensureAgyReadyAndPrewarm(): Promise<void> {
    if (this.isShuttingDown || this.chatProvider !== "agy" || !this.providers.agy.available) {
      return;
    }
    try {
      await this.ensureAgyOrchestratorConnected();
      if (this.isShuttingDown || this.chatProvider !== "agy") {
        await this.shutdownAgyOrchestratorIfIdle();
        return;
      }
      await this.prewarmAgyIdleLane();
    } catch {
      // Non-fatal during background prewarm; explicit error surfaces if a user turn fails
    }
  }

  private async createOrResumeAgyLane(
    assistantMessageId: string | null,
    targetModel: string | null,
    targetEffort: string | null,
    preferredSessionId: string | null = null,
    chatSessionId: string = this.activeChatSessionId,
  ): Promise<{ lane: AgyResponderLane; resumed: boolean; replacedStale: boolean }> {
    const laneId = crypto.randomUUID();
    const mcpServers = this.agyMcpConfig
      ? [
          {
            ...this.agyMcpConfig,
            url: appendUrlQueryParam(
              appendUrlQueryParam(this.agyMcpConfig.url, "lane", laneId),
              "caller",
              "orchestrator",
            ),
          },
        ]
      : [];
    const systemPromptAppend = this.buildOrchestratorDeveloperInstructions();

    let info: Awaited<ReturnType<AgyAcpClient["createSession"]>> | null = null;
    let resumed = false;
    let replacedStale = false;

    if (preferredSessionId) {
      try {
        info = await this.agyOrchestratorClient.resumeSession({
          sessionId: preferredSessionId,
          cwd: this.store.baseDir,
          mcpServers,
          systemPromptAppend,
        });
        resumed = true;
      } catch {
        this.recordFailedResumeId(`agy:${preferredSessionId}`);
        this.rebindContextNeeded.add(`${chatSessionId}:agy`);
        replacedStale = true;
      }
    }

    if (!info) {
      info = await this.agyOrchestratorClient.createSession({
        cwd: this.store.baseDir,
        mcpServers,
        systemPromptAppend,
      });
    }

    if (info.availableModels.length > 0) {
      this.applyDiscoveredAgyModels(info.availableModels);
    }

    const lane: AgyResponderLane = {
      laneId,
      sessionId: info.sessionId,
      activeAssistantMessageId: assistantMessageId,
      currentModel: info.currentModelId,
      currentEffort: info.currentThoughtLevel,
      cancelled: false,
      hasStreamedText: false,
      syncPromise: null,
      pendingTools: new Map(),
      ...createInitialLaneState(this.now()),
    };

    try {
      await this.syncAgyLaneConfig(lane, targetModel, targetEffort, info.availableModels);
    } catch (err) {
      void this.agyOrchestratorClient.closeSession(info.sessionId);
      throw err;
    }
    return { lane, resumed, replacedStale };
  }

  private async syncAgyLaneConfig(
    lane: AgyResponderLane,
    targetModel: string | null,
    targetEffort: string | null,
    sessionModels?: readonly ModelOption[],
  ): Promise<void> {
    const acpModels =
      sessionModels && sessionModels.length > 0
        ? sessionModels
        : this.agyOrchestratorClient.getCachedModels();

    let effectiveModel = targetModel;
    if (
      effectiveModel &&
      acpModels.length > 0 &&
      !acpModels.some((m) => m.model === effectiveModel)
    ) {
      const recovered =
        fastestAgyModel(acpModels) ?? lane.currentModel ?? acpModels[0]?.model ?? null;
      if (this.chatProvider === "agy" && this.chatModel === effectiveModel && recovered) {
        this.chatModel = recovered;
        this.chatEffort = null;
        this.schedulePersist();
        this.scheduleBroadcast();
      }
      effectiveModel = recovered;
    }

    if (effectiveModel && lane.currentModel !== effectiveModel) {
      try {
        await this.agyOrchestratorClient.setModel(lane.sessionId, effectiveModel);
        lane.currentModel = effectiveModel;
        // session/set_model updates the session's thought_level to match the selected model
        lane.currentEffort = null;
      } catch (err) {
        if (!isAgyUnknownModelError(err)) {
          throw err;
        }
        const failedModel = effectiveModel;
        this.handleInvalidAgyModelDetected(failedModel, lane.currentModel);
        const remaining = (
          acpModels.length > 0 ? acpModels : this.providers.agy.models
        ).filter((m) => m.model !== failedModel);
        const fallbackModel =
          (this.chatProvider === "agy" && this.chatModel && this.chatModel !== failedModel
            ? this.chatModel
            : null) ??
          fastestAgyModel(remaining) ??
          lane.currentModel;

        if (fallbackModel && fallbackModel !== lane.currentModel && fallbackModel !== failedModel) {
          try {
            await this.agyOrchestratorClient.setModel(lane.sessionId, fallbackModel);
            lane.currentModel = fallbackModel;
            lane.currentEffort = null;
          } catch (retryErr) {
            if (!isAgyUnknownModelError(retryErr) && !lane.currentModel) {
              throw retryErr;
            }
            // Keep server-assigned `lane.currentModel` so the turn proceeds uninterrupted
          }
        }

        if (
          this.chatProvider === "agy" &&
          lane.currentModel &&
          lane.currentModel !== failedModel &&
          (!this.chatModel || this.chatModel === failedModel)
        ) {
          this.chatModel = lane.currentModel;
          this.chatEffort = null;
          this.schedulePersist();
          this.scheduleBroadcast();
        }
      }
    }
    if (targetEffort && lane.currentEffort !== targetEffort) {
      await this.agyOrchestratorClient.setEffort(lane.sessionId, targetEffort);
      lane.currentEffort = targetEffort;
    }
  }

  private async syncIdleAgyLanesModel(): Promise<void> {
    if (this.chatProvider !== "agy" || !this.agyOrchestratorClient.isConnected()) return;
    const targetModel = this.chatModel;
    const targetEffort = this.chatEffort;
    for (const lane of this.agyResponderLanes) {
      if (lane.activeAssistantMessageId !== null || lane.cancelled) continue;
      const syncTask = this.syncAgyLaneConfig(lane, targetModel, targetEffort).catch(() => {
        // Non-fatal; next acquire will re-verify or recreate lane
      });
      lane.syncPromise = syncTask;
      void syncTask.finally(() => {
        if (lane.syncPromise === syncTask) lane.syncPromise = null;
      });
    }
  }

  private async acquireAgyResponderLane(
    assistantMessageId: string,
    targetModel: string | null,
    targetEffort: string | null,
    chatSessionId: string,
    expectedEpoch = this.chatSessionEpoch,
  ): Promise<{
    lane: AgyResponderLane;
    resumed: boolean;
    replacedStale: boolean;
    laneMode: LaneMode;
    rotationReason: LaneRotationReason | null;
  } | null> {
    const now = this.now();
    const savedId = this.chatSessions.find((s) => s.id === chatSessionId)?.backendSessionIds?.agy ?? null;
    const { selected: idle, expired, rotationReason } = partitionIdleLanesForAcquire(
      this.agyResponderLanes,
      (l) => l.activeAssistantMessageId === null && !l.cancelled,
      now,
      this.laneRotationPolicy,
    );

    if (expired.length > 0) {
      const expiredSet = new Set(expired);
      this.agyResponderLanes = this.agyResponderLanes.filter((l) => !expiredSet.has(l));
      for (const stale of expired) {
        void this.agyOrchestratorClient.closeSession(stale.sessionId);
      }
    }

    if (idle) {
      idle.activeAssistantMessageId = assistantMessageId;
      idle.cancelled = false;
      idle.hasStreamedText = false;
      idle.pendingTools.clear();
      this.scheduleBroadcast();
      if (idle.syncPromise) {
        await idle.syncPromise.catch(() => {});
      }
      if (expectedEpoch !== this.chatSessionEpoch || idle.cancelled || !this.isMessageStreaming(assistantMessageId)) {
        idle.activeAssistantMessageId = null;
        return null;
      }
      await this.syncAgyLaneConfig(idle, targetModel, targetEffort);
      if (expectedEpoch !== this.chatSessionEpoch || idle.cancelled || !this.isMessageStreaming(assistantMessageId)) {
        idle.activeAssistantMessageId = null;
        return null;
      }
      const isContinuation = (idle.turnCount ?? 0) > 0;
      const laneMode: LaneMode = isContinuation
        ? "reused"
        : rotationReason
          ? "rotated"
          : "new";
      return {
        lane: idle,
        resumed: Boolean(savedId && idle.sessionId === savedId),
        replacedStale: false,
        laneMode,
        rotationReason: laneMode === "rotated" ? rotationReason : null,
      };
    }

    const preferredSessionId = rotationReason
      ? null
      : this.getPreferredResumableAgySessionId(chatSessionId);
    const created = await this.createOrResumeAgyLane(
      assistantMessageId,
      targetModel,
      targetEffort,
      preferredSessionId,
      chatSessionId,
    );
    if (expectedEpoch !== this.chatSessionEpoch || !this.isMessageStreaming(assistantMessageId)) {
      void this.agyOrchestratorClient.closeSession(created.lane.sessionId);
      return null;
    }
    this.agyResponderLanes.push(created.lane);
    this.scheduleBroadcast();
    return {
      ...created,
      replacedStale: created.replacedStale || Boolean(rotationReason),
      laneMode: rotationReason ? "rotated" : "new",
      rotationReason,
    };
  }

  private async prewarmAgyIdleLane(): Promise<void> {
    if (
      this.isShuttingDown ||
      this.chatProvider !== "agy" ||
      !this.providers.agy.available ||
      !this.agyOrchestratorClient.isConnected()
    ) {
      return;
    }
    const idleCount = this.agyResponderLanes.filter(
      (l) => l.activeAssistantMessageId === null && !l.cancelled,
    ).length;
    if (idleCount >= 1) return;
    if (this.agyPrewarmPromise) return this.agyPrewarmPromise;

    const epoch = this.chatSessionEpoch;
    const targetSessionId = this.activeChatSessionId;
    const preferredSessionId = this.getPreferredResumableAgySessionId(targetSessionId);

    const promise = (async () => {
      try {
        const { lane } = await this.createOrResumeAgyLane(
          null,
          this.chatModel,
          this.chatEffort,
          preferredSessionId,
          targetSessionId,
        );
        if (
          epoch !== this.chatSessionEpoch ||
          this.isShuttingDown ||
          this.chatProvider !== "agy" ||
          !this.agyOrchestratorClient.isConnected()
        ) {
          void this.agyOrchestratorClient.closeSession(lane.sessionId);
          if (this.chatProvider !== "agy") {
            void this.shutdownAgyOrchestratorIfIdle();
          }
          return;
        }
        this.agyResponderLanes.push(lane);
      } catch {
        // non-fatal
      }
    })();

    this.agyPrewarmPromise = promise;
    try {
      await promise;
    } finally {
      if (this.agyPrewarmPromise === promise) {
        this.agyPrewarmPromise = null;
      }
    }
  }

  private releaseAgyLane(
    lane: AgyResponderLane,
    options: { fallbackText?: string; discard?: boolean } = {},
  ): void {
    const msgId = lane.activeAssistantMessageId;
    lane.activeAssistantMessageId = null;
    lane.pendingTools.clear();

    if (msgId) {
      this.finishAssistantMessage(msgId, options.fallbackText);
    }

    if (options.discard) {
      this.agyResponderLanes = this.agyResponderLanes.filter((l) => l !== lane);
      void this.agyOrchestratorClient.closeSession(lane.sessionId);
    } else {
      // Trim extra idle lanes keeping MRU lanes and close evicted ACP sessions cleanly
      const { kept, evicted } = trimIdleLanesByMru(
        this.agyResponderLanes,
        (candidate) => candidate.activeAssistantMessageId === null,
        this.maxIdleLanes,
      );
      this.agyResponderLanes = kept;
      for (const stale of evicted) {
        void this.agyOrchestratorClient.closeSession(stale.sessionId);
      }
    }

    this.persist();
    this.broadcastSnapshot();

    if (this.chatProvider !== "agy") {
      void this.shutdownAgyOrchestratorIfIdle();
    } else if (!this.isShuttingDown) {
      void this.cliBinaryCoordinator.notifyIdle("agy-orchestrator").then((restarted) => {
        if (!restarted && !this.isShuttingDown && this.chatProvider === "agy") {
          void this.prewarmAgyIdleLane();
        }
      });
    }
  }

  private async shutdownAgyOrchestratorIfIdle(): Promise<void> {
    const hasActive = this.agyResponderLanes.some((l) => l.activeAssistantMessageId !== null);
    if (hasActive) return;

    const lanesToClose = this.agyResponderLanes;
    this.agyResponderLanes = [];
    this.agyPrewarmPromise = null;

    if (this.agyOrchestratorClient.isConnected()) {
      await Promise.all(
        lanesToClose.map((l) => this.agyOrchestratorClient.closeSession(l.sessionId)),
      );
      this.agyOrchestratorClient.stop();
    }

    if (this.providers.agy.available) {
      this.providers = {
        ...this.providers,
        agy: {
          ...this.providers.agy,
          detail: `利用可能 (${this.providers.agy.models.length} models · ACP待機)`,
        },
      };
      this.broadcastSnapshot();
    }
  }

  private async dispatchAgyOrchestratorTurn(args: {
    chatSessionId: string;
    assistantMessageId: string;
    buildPrompt: (
      lane: OrchestratorLaneState | null,
      isRestoredRebind: boolean,
    ) => BuiltOrchestratorPrompt;
    imagePaths: string[];
    model: string | null;
    effort: string | null;
    sentAtMs: number;
  }): Promise<void> {
    if (!this.providers.agy.available && !this.agyOrchestratorClient.isAvailable()) {
      throw new Error("agy CLI が見つかりませんでした。PATH またはインストール先を確認してください。");
    }

    const rebindKey = `${args.chatSessionId}:agy`;
    const dispatchEpoch = this.chatSessionEpoch;

    for (let attempt = 0; attempt < 2; attempt += 1) {
      let lane: AgyResponderLane | null = null;
      try {
        await this.ensureAgyOrchestratorConnected();
        if (dispatchEpoch !== this.chatSessionEpoch || !this.isMessageStreaming(args.assistantMessageId)) {
          return;
        }
        const acquired = await this.acquireAgyResponderLane(
          args.assistantMessageId,
          args.model,
          args.effort,
          args.chatSessionId,
          dispatchEpoch,
        );
        if (!acquired) {
          return;
        }
        lane = acquired.lane;
        const needsRebind =
          !acquired.resumed && this.rebindContextNeeded.has(rebindKey);
        if (acquired.resumed || needsRebind) {
          this.rebindContextNeeded.delete(rebindKey);
        }

        this.updateMessage(args.assistantMessageId, (m) => {
          m.responderThreadId = lane!.sessionId;
        });
        this.recordBackendSessionId(args.chatSessionId, "agy", lane.sessionId, {
          overwrite: acquired.replacedStale,
        });
        this.scheduleBroadcast();

        const built = args.buildPrompt(lane, needsRebind);
        lane.pendingUsage = null;
        lane.lastUsedAt = this.now();
        lane.pendingSyncProjectsHash = built.projectsHash;
        lane.pendingPromptChars = built.prompt.length;

        this.beginTurnMetrics(args.assistantMessageId, {
          provider: "agy",
          laneId: lane.laneId ?? lane.sessionId,
          laneMode: acquired.laneMode,
          rotationReason: acquired.rotationReason,
          turnCount: (lane.turnCount ?? 0) + 1,
          built,
          sentAtMs: args.sentAtMs,
        });

        const result = await this.agyOrchestratorClient.prompt({
          sessionId: lane.sessionId,
          text: built.prompt,
          imagePaths: args.imagePaths,
        });

        const agyUsage =
          result.normalizedUsage ??
          (result.usage ? normalizeRawTokenUsage(result.usage, "agy") : null) ??
          lane.pendingUsage ??
          null;
        lane.pendingUsage = null;
        if (agyUsage) {
          const resolvedModel =
            agyUsage.model ?? lane.currentModel ?? args.model ?? this.chatModel ?? "agy";
          this.attachChatMessageUsage(args.assistantMessageId, {
            provider: "agy",
            model: resolvedModel,
            tokens: agyUsage,
            exactCostUsd: agyUsage.costUsd,
            isLive: false,
          });
          this.recordTurnUsage(
            {
              source: "chat",
              provider: "agy",
              model: resolvedModel,
              projectName: this.inferChatProjectName(args.assistantMessageId),
              chatSessionId: args.chatSessionId,
              messageId: args.assistantMessageId,
              tokens: agyUsage,
              exactCostUsd: agyUsage.costUsd,
            },
            { deferPersistAndBroadcast: !lane.cancelled },
          );
        }

        if (lane.cancelled) {
          this.activeTurnMetrics.delete(args.assistantMessageId);
          void this.agyOrchestratorClient.closeSession(lane.sessionId);
          if (this.chatProvider !== "agy") {
            void this.shutdownAgyOrchestratorIfIdle();
          } else if (!this.isShuttingDown) {
            void this.cliBinaryCoordinator.notifyIdle("agy-orchestrator").then((restarted) => {
              if (!restarted && !this.isShuttingDown && this.chatProvider === "agy") {
                void this.prewarmAgyIdleLane();
              }
            });
          }
          return;
        }

        const wasCancelled = result.stopReason === "cancelled";
        if (!wasCancelled) {
          this.commitLaneSyncState(lane, args.assistantMessageId);
          this.finalizeTurnMetrics(args.assistantMessageId);
        } else {
          this.activeTurnMetrics.delete(args.assistantMessageId);
        }
        this.releaseAgyLane(lane, {
          fallbackText: wasCancelled ? "停止しました。" : undefined,
          discard: wasCancelled,
        });
        return;
      } catch (err) {
        this.activeTurnMetrics.delete(args.assistantMessageId);
        if (lane?.cancelled) {
          void this.agyOrchestratorClient.closeSession(lane.sessionId);
          return;
        }
        if (lane) {
          this.agyResponderLanes = this.agyResponderLanes.filter((l) => l !== lane);
          if (this.agyOrchestratorClient.isConnected()) {
            void this.agyOrchestratorClient.closeSession(lane.sessionId);
          }
        }
        const canRetryAfterCrash =
          attempt === 0 &&
          !this.isShuttingDown &&
          !(lane?.hasStreamedText) &&
          !this.agyOrchestratorClient.isConnected();
        if (canRetryAfterCrash) {
          continue;
        }
        throw err;
      }
    }
  }

  private handleAgySessionUpdate(event: AgyAcpSessionUpdate): void {
    const jobSession = this.activeJobAgySessions.get(event.sessionId);
    if (jobSession) {
      const parsed = parseAgySessionUpdate(event.raw);
      if (parsed.kind === "textDelta") {
        jobSession.accumulated += parsed.text;
      }
      return;
    }
    const lane = this.agyResponderLanes.find((l) => l.sessionId === event.sessionId);
    if (!lane || !lane.activeAssistantMessageId || lane.cancelled) return;
    const messageId = lane.activeAssistantMessageId;
    const parsed = parseAgySessionUpdate(event.raw);

    switch (parsed.kind) {
      case "textDelta":
        lane.hasStreamedText = true;
        this.markTurnFirstToken(messageId);
        this.updateMessage(messageId, (m) => {
          m.text += parsed.text;
        });
        this.scheduleDeltaBroadcast("message", messageId);
        break;

      case "reasoningDelta":
        this.markTurnFirstToken(messageId);
        this.updateMessage(messageId, (m) => {
          m.reasoningSummary = (m.reasoningSummary ?? "") + parsed.text;
        });
        this.scheduleDeltaBroadcast("message", messageId);
        break;

      case "toolEvent": {
        const toolId = parsed.id || `agy-tool-${lane.pendingTools.size}`;
        if (parsed.name) {
          lane.pendingTools.set(toolId, parsed.name);
        }
        const resolvedName = parsed.name ?? lane.pendingTools.get(toolId) ?? null;
        const cleanName = resolvedName ? resolvedName.replace(/^mcp_+conductor_+/, "") : null;
        if (cleanName === "search_chat_history") {
          this.markTurnUsedSearchChatHistory(messageId);
        }
        this.upsertToolChip(
          messageId,
          toolId,
          friendlyToolLabel(cleanName ?? "tool", this.getUiLocale()),
          parsed.detail ?? null,
          parsed.completed,
          parsed.isError,
          cleanName ?? undefined,
        );
        if (parsed.completed) {
          lane.pendingTools.delete(toolId);
        }
        this.scheduleDeltaBroadcast("message", messageId);
        break;
      }

      case "usageUpdate":
        lane.pendingUsage = parsed.usage;
        this.attachChatMessageUsage(messageId, {
          provider: "agy",
          model: parsed.usage.model ?? lane.currentModel ?? this.chatModel ?? "agy",
          tokens: parsed.usage,
          exactCostUsd: parsed.usage.costUsd,
          isLive: true,
        });
        this.scheduleDeltaBroadcast("message", messageId);
        break;

      default:
        break;
    }
  }

  private handleAgyOrchestratorDisconnect(_reason: string): void {
    const uptimeMs = this.agyOrchestratorClient.getUptimeMs();
    this.agyResponderLanes = [];
    this.agyPrewarmPromise = null;

    if (this.providers.agy.available) {
      this.providers = {
        ...this.providers,
        agy: {
          ...this.providers.agy,
          detail: `利用可能 (${this.providers.agy.models.length} models · ACP再接続待機)`,
        },
      };
      this.broadcastSnapshot();
    }

    // Proactively respawn only if the previous process had been healthy (avoids crash loops);
    // otherwise the next user turn will transparently reconnect on demand.
    if (!this.isShuttingDown && this.chatProvider === "agy" && uptimeMs >= 5_000) {
      void this.ensureAgyReadyAndPrewarm();
    }
  }

  private async startOrResumeCodexThread(
    preferredThreadId: string | null,
    chatSessionId: string,
  ): Promise<{ threadId: string; resumed: boolean; replacedStale: boolean }> {
    const developerInstructions = this.buildOrchestratorDeveloperInstructions();
    if (preferredThreadId) {
      try {
        const threadId = await this.orchestratorClient.resumeThread({
          threadId: preferredThreadId,
          cwd: this.store.baseDir,
          model: this.chatModel,
          developerInstructions,
        });
        return { threadId, resumed: true, replacedStale: false };
      } catch {
        this.recordFailedResumeId(`codex:${preferredThreadId}`);
        this.rebindContextNeeded.add(`${chatSessionId}:codex`);
        const threadId = await this.orchestratorClient.startThread({
          cwd: this.store.baseDir,
          model: this.chatModel,
          developerInstructions,
        });
        return { threadId, resumed: false, replacedStale: true };
      }
    }

    const threadId = await this.orchestratorClient.startThread({
      cwd: this.store.baseDir,
      model: this.chatModel,
      developerInstructions,
    });
    return { threadId, resumed: false, replacedStale: false };
  }

  private async acquireResponderLane(
    assistantMessageId: string,
    chatSessionId: string,
    expectedEpoch = this.chatSessionEpoch,
  ): Promise<{
    lane: ResponderLane;
    threadId: string;
    resumed: boolean;
    replacedStale: boolean;
    laneMode: LaneMode;
    rotationReason: LaneRotationReason | null;
  } | null> {
    const now = this.now();
    const savedId =
      this.chatSessions.find((s) => s.id === chatSessionId)?.backendSessionIds?.codex ?? null;
    const { selected: idle, expired, rotationReason } = partitionIdleLanesForAcquire(
      this.responderLanes,
      (l) => l.activeAssistantMessageId === null,
      now,
      this.laneRotationPolicy,
    );

    if (expired.length > 0) {
      const expiredSet = new Set(expired);
      this.responderLanes = this.responderLanes.filter((l) => !expiredSet.has(l));
    }

    if (idle) {
      idle.activeAssistantMessageId = assistantMessageId;
      idle.activeTurnId = null;
      idle.streamedItemIds = new Set();
      idle.lastAgentMessageItemId = null;
      this.scheduleBroadcast();
      const isContinuation = (idle.turnCount ?? 0) > 0;
      const laneMode: LaneMode = isContinuation
        ? "reused"
        : rotationReason
          ? "rotated"
          : "new";
      return {
        lane: idle,
        threadId: idle.threadId,
        resumed: Boolean(savedId && idle.threadId === savedId),
        replacedStale: false,
        laneMode,
        rotationReason: laneMode === "rotated" ? rotationReason : null,
      };
    }

    const preferredThreadId = rotationReason
      ? null
      : this.getPreferredResumableCodexThreadId(chatSessionId);
    const created = await this.startOrResumeCodexThread(preferredThreadId, chatSessionId);
    if (expectedEpoch !== this.chatSessionEpoch || !this.isMessageStreaming(assistantMessageId)) {
      return null;
    }
    const existingSameThread = this.responderLanes.find((l) => l.threadId === created.threadId);
    if (existingSameThread) {
      if (existingSameThread.activeAssistantMessageId === null) {
        existingSameThread.activeAssistantMessageId = assistantMessageId;
        existingSameThread.activeTurnId = null;
        existingSameThread.streamedItemIds = new Set();
        existingSameThread.lastAgentMessageItemId = null;
        this.scheduleBroadcast();
        const isContinuation = (existingSameThread.turnCount ?? 0) > 0;
        const laneMode: LaneMode = isContinuation
          ? "reused"
          : rotationReason
            ? "rotated"
            : "new";
        return {
          ...created,
          lane: existingSameThread,
          replacedStale: created.replacedStale || Boolean(rotationReason),
          laneMode,
          rotationReason: laneMode === "rotated" ? rotationReason : null,
        };
      }
      // Thread is already active on another lane; allocate a fresh thread so lanes never collide
      const freshThreadId = await this.orchestratorClient.startThread({
        cwd: this.store.baseDir,
        model: this.chatModel,
        developerInstructions: this.buildOrchestratorDeveloperInstructions(),
      });
      if (expectedEpoch !== this.chatSessionEpoch || !this.isMessageStreaming(assistantMessageId)) {
        return null;
      }
      const freshLane: ResponderLane = {
        threadId: freshThreadId,
        activeTurnId: null,
        activeAssistantMessageId: assistantMessageId,
        streamedItemIds: new Set(),
        lastAgentMessageItemId: null,
        ...createInitialLaneState(now),
      };
      this.responderLanes.push(freshLane);
      this.scheduleBroadcast();
      return {
        lane: freshLane,
        threadId: freshThreadId,
        resumed: false,
        replacedStale: Boolean(rotationReason),
        laneMode: rotationReason ? "rotated" : "new",
        rotationReason,
      };
    }
    const newLane: ResponderLane = {
      threadId: created.threadId,
      activeTurnId: null,
      activeAssistantMessageId: assistantMessageId,
      streamedItemIds: new Set(),
      lastAgentMessageItemId: null,
      ...createInitialLaneState(now),
    };
    this.responderLanes.push(newLane);
    this.scheduleBroadcast();
    return {
      ...created,
      lane: newLane,
      replacedStale: created.replacedStale || Boolean(rotationReason),
      laneMode: rotationReason ? "rotated" : "new",
      rotationReason,
    };
  }

  private async prewarmIdleLane(): Promise<void> {
    if (!this.isConnected) return;
    const idleCount = this.responderLanes.filter((l) => l.activeAssistantMessageId === null).length;
    if (idleCount >= 1) return;
    if (this.codexPrewarmPromise) return this.codexPrewarmPromise;
    const epoch = this.chatSessionEpoch;
    const targetSessionId = this.activeChatSessionId;
    const preferredThreadId = this.getPreferredResumableCodexThreadId(targetSessionId);
    const promise = (async () => {
      try {
        const { threadId } = await this.startOrResumeCodexThread(preferredThreadId, targetSessionId);
        if (epoch !== this.chatSessionEpoch || !this.isConnected) return;
        if (this.responderLanes.some((l) => l.threadId === threadId)) return;
        this.responderLanes.push({
          threadId,
          activeTurnId: null,
          activeAssistantMessageId: null,
          streamedItemIds: new Set(),
          lastAgentMessageItemId: null,
          ...createInitialLaneState(this.now()),
        });
      } catch {
        // non-fatal
      }
    })();
    this.codexPrewarmPromise = promise;
    try {
      await promise;
    } finally {
      if (this.codexPrewarmPromise === promise) {
        this.codexPrewarmPromise = null;
      }
    }
  }

  private releaseLane(
    laneIdx: number,
    fallbackText?: string,
    options: { completed?: boolean } = {},
  ): void {
    const lane = this.responderLanes[laneIdx];
    if (!lane) return;
    const msgId = lane.activeAssistantMessageId;
    lane.activeAssistantMessageId = null;
    lane.activeTurnId = null;
    lane.pendingUsage = null;
    lane.streamedItemIds?.clear();
    lane.lastAgentMessageItemId = null;
    if (msgId) {
      this.finishAssistantMessage(msgId, fallbackText);
    }

    if (options.completed !== false) {
      this.commitLaneSyncState(lane, msgId);
      this.finalizeTurnMetrics(msgId);
    } else {
      lane.pendingSyncProjectsHash = undefined;
      lane.pendingPromptChars = undefined;
      if (msgId) this.activeTurnMetrics.delete(msgId);
    }

    // Trim extra idle lanes keeping MRU lanes
    const { kept, evicted } = trimIdleLanesByMru(
      this.responderLanes,
      (l) => l.activeAssistantMessageId === null,
      this.maxIdleLanes,
    );
    for (const staleLane of evicted) {
      this.codexThreadLastTotalUsage.delete(staleLane.threadId);
    }
    this.responderLanes = kept;

    this.schedulePersist();
    this.broadcastSnapshot();
    void this.cliBinaryCoordinator.notifyIdle("codex-orchestrator");
  }

  private finishAssistantMessage(messageId: string, fallbackText?: string): void {
    for (const [itemId, entry] of this.inFlightMcpToolCalls.entries()) {
      if (entry.assistantMessageId === messageId) {
        this.inFlightMcpToolCalls.delete(itemId);
      }
    }
    this.updateMessage(messageId, (m) => {
      m.isStreaming = false;
      m.responderTurnId = undefined;
      if (m.usage?.isLive) {
        const { isLive: _live, ...settledUsage } = m.usage;
        m.usage = settledUsage;
      }
      if (!m.text.trim()) {
        if (m.toolChips.length > 0) {
          m.text = "操作を完了しました。";
        } else if (fallbackText) {
          m.text = fallbackText;
        }
      }
    });
  }

  private buildOrchestratorDeveloperInstructions(): string {
    return buildOrchestratorDeveloperInstructions(this.preferredLanguage);
  }

  private buildOrchestratorPromptWithMeta(
    userText: string,
    attachments: ChatAttachment[],
    options: {
      lane?: OrchestratorLaneState | null;
      userMessageId?: string;
      assistantMessageId?: string;
      isRestoredContextRebind?: boolean;
      explicitMentions?: readonly ExplicitMentionTarget[];
      legacyHistoryWindow?: string;
    } = {},
  ): BuiltOrchestratorPrompt {
    return buildOrchestratorPromptWithMetaOp({
      userText,
      attachments,
      preferredLanguage: this.preferredLanguage,
      projects: this.projects,
      tasks: this.tasks,
      messages: this.messages,
      activeBrowserTab: this.browser.getActiveTab(),
      ...options,
    });
  }

  private buildOrchestratorPrompt(
    userText: string,
    attachments: ChatAttachment[],
    recentHistoryWindow: string,
    options: {
      isRestoredContextRebind?: boolean;
      explicitMentions?: readonly ExplicitMentionTarget[];
      lane?: OrchestratorLaneState | null;
      userMessageId?: string;
      assistantMessageId?: string;
    } = {},
  ): string {
    return this.buildOrchestratorPromptWithMeta(userText, attachments, {
      ...options,
      legacyHistoryWindow: options.lane ? undefined : recentHistoryWindow,
    }).prompt;
  }

  // MARK: - Orchestrator Notifications

  private handleOrchestratorNotification(notification: CodexNotification): void {
    const quotaUpdate = extractCodexRateLimitUpdate(notification);
    if (quotaUpdate) {
      this.updateProviderQuota(quotaUpdate);
    }
    if (!notification.threadId) return;
    const activeJobTurn = this.activeJobCodexTurns.get(notification.threadId);
    if (activeJobTurn) {
      if (notification.method === "item/agentMessage/delta") {
        const delta = asString(notification.params.delta) ?? "";
        if (delta) activeJobTurn.finalText += delta;
      } else if (notification.method === "turn/completed") {
        this.activeJobCodexTurns.delete(notification.threadId);
        const turnStatus = asString(asRecord(notification.params.turn)?.status) ?? "completed";
        const errMsg =
          asString(asRecord(asRecord(notification.params.turn)?.error)?.message) ?? null;
        activeJobTurn.resolve({
          ok: turnStatus === "completed",
          outputSummary: activeJobTurn.finalText.trim() || null,
          errorMessage: errMsg,
          cancelled: turnStatus === "interrupted",
        });
        void this.cliBinaryCoordinator.notifyIdle("codex-orchestrator");
      }
      return;
    }
    if (notification.turnId) {
      const turnKey = `${notification.threadId}:${notification.turnId}`;
      if (this.cancelledCodexTurns.has(turnKey)) {
        if (notification.method === "turn/completed") {
          this.cancelledCodexTurns.delete(turnKey);
        }
        return;
      }
    }
    let laneIdx = -1;
    if (notification.turnId) {
      laneIdx = this.responderLanes.findIndex(
        (l) =>
          l.threadId === notification.threadId &&
          l.activeAssistantMessageId !== null &&
          l.activeTurnId === notification.turnId,
      );
    }
    if (laneIdx === -1) {
      laneIdx = this.responderLanes.findIndex(
        (l) => l.threadId === notification.threadId && l.activeAssistantMessageId !== null,
      );
    }
    if (laneIdx === -1) return;
    const lane = this.responderLanes[laneIdx];
    const messageId = lane.activeAssistantMessageId;
    if (!messageId) return;

    // Guard against stale / auxiliary / compaction turns sharing the same threadId
    if (
      lane.activeTurnId &&
      notification.turnId &&
      notification.turnId !== lane.activeTurnId
    ) {
      return;
    }

    switch (notification.method) {
      case "turn/started":
        if (notification.turnId && !lane.activeTurnId) {
          lane.activeTurnId = notification.turnId;
          this.updateMessage(messageId, (m) => {
            m.responderTurnId = notification.turnId ?? undefined;
          });
        }
        break;

      case "item/agentMessage/delta": {
        const delta = asString(notification.params.delta);
        if (!delta) return;
        this.markTurnFirstToken(messageId);
        const itemId = notification.itemId ?? null;
        if (!lane.streamedItemIds) lane.streamedItemIds = new Set();
        const isNewAgentMessageItem = Boolean(
          itemId &&
            lane.lastAgentMessageItemId &&
            lane.lastAgentMessageItemId !== itemId,
        );
        if (itemId) {
          lane.streamedItemIds.add(itemId);
          lane.lastAgentMessageItemId = itemId;
        }
        this.updateMessage(messageId, (m) => {
          if (isNewAgentMessageItem && m.text.trim().length > 0 && !/\n\n$/.test(m.text)) {
            m.text = `${m.text.replace(/\s+$/, "")}\n\n`;
          }
          m.text += delta;
        });
        this.scheduleDeltaBroadcast("message", messageId);
        break;
      }

      case "item/reasoning/summaryTextDelta": {
        const delta = asString(notification.params.delta);
        if (!delta) return;
        this.markTurnFirstToken(messageId);
        this.updateMessage(messageId, (m) => {
          m.reasoningSummary = (m.reasoningSummary ?? "") + delta;
        });
        this.scheduleDeltaBroadcast("message", messageId);
        break;
      }

      case "item/started":
      case "item/completed": {
        const completed = notification.method === "item/completed";
        const item = asRecord(notification.params.item);
        if (item) {
          this.handleOrchestratorItem(messageId, item, completed, lane);
          this.scheduleDeltaBroadcast("message", messageId);
        }
        break;
      }

      case "thread/tokenUsage/updated":
      case "token_count":
      case "codex/event/token_count": {
        const extracted = extractCodexTokenUsage(notification);
        if (extracted) {
          lane.pendingUsage = this.accumulateCodexUsage(
            notification.threadId,
            lane.pendingUsage,
            extracted,
          );
          if (lane.pendingUsage) {
            this.attachChatMessageUsage(messageId, {
              provider: "codex",
              model: lane.activeModel ?? this.chatModel ?? "codex",
              tokens: lane.pendingUsage,
              isLive: true,
            });
            this.scheduleDeltaBroadcast("message", messageId);
          }
        }
        break;
      }

      case "turn/completed": {
        const completedUsage = extractCodexTokenUsage(notification);
        if (completedUsage) {
          lane.pendingUsage = this.accumulateCodexUsage(
            notification.threadId,
            lane.pendingUsage,
            completedUsage,
          );
        }
        if (lane.pendingUsage) {
          const resolvedModel = lane.activeModel ?? this.chatModel ?? "codex";
          this.attachChatMessageUsage(messageId, {
            provider: "codex",
            model: resolvedModel,
            tokens: lane.pendingUsage,
            isLive: false,
          });
          this.recordTurnUsage(
            {
              source: "chat",
              provider: "codex",
              model: resolvedModel,
              projectName: this.inferChatProjectName(messageId),
              chatSessionId: this.findChatSessionIdForMessage(messageId),
              messageId,
              tokens: lane.pendingUsage,
            },
            { deferPersistAndBroadcast: true },
          );
          lane.pendingUsage = null;
        }
        this.releaseLane(laneIdx);
        void this.prewarmIdleLane();
        break;
      }

      case "error": {
        if (notification.params.willRetry === true) return;
        const errRec = asRecord(notification.params.error);
        const msg = asString(errRec?.message) ?? asString(notification.params.message) ?? "Codex error";
        this.lastErrorBanner = msg;
        this.broadcastSnapshot();
        break;
      }
    }
  }

  private handleOrchestratorItem(
    messageId: string,
    item: Record<string, unknown>,
    completed: boolean,
    lane?: ResponderLane,
  ): void {
    const type = asString(item.type);
    const rawItemId = asString(item.id);
    const itemId = rawItemId ?? crypto.randomUUID();
    if (!type) return;

    if (type === "agentMessage" && completed) {
      const text = asString(item.text);
      if (text) {
        if (rawItemId && lane?.streamedItemIds?.has(rawItemId)) {
          // Already streamed via item/agentMessage/delta for this item
          return;
        }
        this.markTurnFirstToken(messageId);
        const hadUntrackedStream = Boolean(lane && (!lane.streamedItemIds || lane.streamedItemIds.size === 0));
        this.updateMessage(messageId, (m) => {
          if (!m.text.trim()) {
            m.text = text;
            return;
          }
          // Backward compatibility: if deltas arrived without itemId and already match this text, avoid duplicating
          if (hadUntrackedStream && m.text.trimEnd().endsWith(text.trim())) {
            return;
          }
          m.text = `${m.text.replace(/\s+$/, "")}\n\n${text}`;
        });
        if (lane && rawItemId) {
          if (!lane.streamedItemIds) lane.streamedItemIds = new Set();
          lane.streamedItemIds.add(rawItemId);
          lane.lastAgentMessageItemId = rawItemId;
        }
      }
      return;
    }

    if (type === "mcpToolCall") {
      const rawTool = asString(item.tool);
      const tool = rawTool ?? "tool";
      const server = asString(item.server) ?? "";
      if (server === "conductor" && rawTool === "search_chat_history") {
        this.markTurnUsedSearchChatHistory(messageId);
      }
      const label =
        server === "conductor" ? friendlyToolLabel(tool, this.getUiLocale()) : `${server}.${tool}`;
      const toolName = rawTool
        ? server === "conductor"
          ? rawTool
          : server
            ? `${server}:${rawTool}`
            : rawTool
        : undefined;
      const isError = item.error !== null && item.error !== undefined;
      if (server === "conductor" && rawTool) {
        const rawArgs = asRecord(item.arguments) ?? asRecord(item.args);
        const argsKey = buildMcpArgsCorrelationKey(rawTool, rawArgs);
        if (!completed) {
          this.inFlightMcpToolCalls.set(itemId, {
            itemId,
            assistantMessageId: messageId,
            toolName: rawTool,
            argsKey,
            startedAt: Date.now(),
          });
          this.tryClaimPendingUnattributedMcpRef(messageId, rawTool, argsKey, null);
        } else {
          this.inFlightMcpToolCalls.delete(itemId);
          if (!isError) {
            this.tryClaimPendingUnattributedMcpRef(messageId, rawTool, argsKey, item.result);
          }
        }
      }
      this.upsertToolChip(messageId, itemId, label, null, completed, isError, toolName);
      return;
    }

    if (type === "commandExecution") {
      const cmd = asString(item.command) ?? "command";
      this.upsertToolChip(
        messageId,
        itemId,
        `$ ${cmd.slice(0, 40)}`,
        cmd,
        completed,
        asString(item.status) === "failed",
        "commandExecution",
      );
      return;
    }

    if (type === "fileChange") {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      this.upsertToolChip(
        messageId,
        itemId,
        `Files updated (${changes.length})`,
        null,
        completed,
        false,
        "fileChange",
      );
      return;
    }

    if (type === "webSearch") {
      const q = asString(item.query) ?? "search";
      this.upsertToolChip(messageId, itemId, `Web: ${q.slice(0, 36)}`, q, completed, false, "webSearch");
    }
  }

  private upsertToolChip(
    messageId: string,
    chipId: string,
    label: string,
    detail: string | null,
    isCompleted: boolean,
    isError: boolean,
    toolName?: string,
  ): void {
    const safeDetail = redactSensitiveToolDetail(detail);
    this.updateMessage(messageId, (m) => {
      const existing = m.toolChips.find((c) => c.id === chipId);
      if (existing) {
        existing.label = label;
        existing.isCompleted = isCompleted;
        existing.isError = isError;
        if (safeDetail !== null && existing.detail === null) {
          existing.detail = safeDetail;
        }
        if (toolName) {
          existing.toolName = toolName;
        }
      } else {
        m.toolChips.push({
          id: chipId,
          ...(toolName ? { toolName } : {}),
          label,
          detail: safeDetail,
          isCompleted,
          isError,
        });
      }
    });
  }

  // MARK: - Background Project Workers

  private hasActiveWorkerForTask(task: AgentTask): boolean {
    return (
      this.activeCliWorkers.has(task.id) ||
      Boolean(task.activeTurnId) ||
      this.pendingNetworkRecoveryTasks.has(task.id)
    );
  }

  private bumpCliWorkerGeneration(taskId: string): number {
    const next = this.nextCliWorkerGeneration++;
    this.cliWorkerGenerations.set(taskId, next);
    return next;
  }

  private markCancelledCodexWorkerTurn(turnId: string | null | undefined): void {
    if (!turnId) return;
    this.steeredCodexWorkerTurnIds.delete(turnId);
    this.cancelledCodexWorkerTurnIds.add(turnId);
    if (this.cancelledCodexWorkerTurnIds.size > 200) {
      const oldest = this.cancelledCodexWorkerTurnIds.values().next().value;
      if (oldest) this.cancelledCodexWorkerTurnIds.delete(oldest);
    }
  }

  private markCompletedCodexWorkerTurn(turnId: string | null | undefined): void {
    if (!turnId) return;
    this.steeredCodexWorkerTurnIds.delete(turnId);
    this.completedCodexWorkerTurnIds.add(turnId);
    if (this.completedCodexWorkerTurnIds.size > 200) {
      const oldest = this.completedCodexWorkerTurnIds.values().next().value;
      if (oldest) this.completedCodexWorkerTurnIds.delete(oldest);
    }
  }

  private markSteeredCodexWorkerTurn(turnId: string | null | undefined): void {
    if (!turnId) return;
    this.steeredCodexWorkerTurnIds.add(turnId);
    if (this.steeredCodexWorkerTurnIds.size > 200) {
      const oldest = this.steeredCodexWorkerTurnIds.values().next().value;
      if (oldest) this.steeredCodexWorkerTurnIds.delete(oldest);
    }
  }

  private markManuallyOverriddenCodexTurn(turnId: string | null | undefined): void {
    if (!turnId) return;
    this.manuallyOverriddenCodexTurnIds.add(turnId);
    if (this.manuallyOverriddenCodexTurnIds.size > 200) {
      const oldest = this.manuallyOverriddenCodexTurnIds.values().next().value;
      if (oldest) this.manuallyOverriddenCodexTurnIds.delete(oldest);
    }
  }

  private applyManualStatusChangeSideEffects(
    taskId: string,
    currentTask: AgentTask,
    nextStatus: AgentTaskStatus,
  ): { preservePendingNetworkRecovery: boolean } {
    if (nextStatus === "running") {
      this.manuallyOverriddenCliGenerations.delete(taskId);
      if (currentTask.activeTurnId) {
        this.manuallyOverriddenCodexTurnIds.delete(currentTask.activeTurnId);
      }
      // Re-specifying "running" on a task already waiting for network recovery must keep its recovery timer alive
      if (currentTask.status === "running" && this.pendingNetworkRecoveryTasks.has(taskId)) {
        return { preservePendingNetworkRecovery: true };
      }
      this.pendingAutoResumeTaskIds = this.pendingAutoResumeTaskIds.filter((id) => id !== taskId);
      if (currentTask.status !== "running") {
        this.cancelPendingNetworkRecovery(taskId, { resetAttempts: true });
      }
      return { preservePendingNetworkRecovery: false };
    }

    // Moving away from "running" cancels pending recovery, invalidates in-flight Codex turn starts,
    // and revokes auto-recovery eligibility for any currently running turn/worker so delayed
    // completion/failure notifications preserve the manually chosen status.
    this.pendingAutoResumeTaskIds = this.pendingAutoResumeTaskIds.filter((id) => id !== taskId);
    this.cancelPendingNetworkRecovery(taskId, { resetAttempts: true });
    this.invalidateInFlightCodexTurnStartsForTask(taskId);
    const latestAfterCancel = this.tasks.find((t) => t.id === taskId) ?? currentTask;
    if (latestAfterCancel.activeTurnId) {
      this.markManuallyOverriddenCodexTurn(latestAfterCancel.activeTurnId);
    }
    const activeCliGen = this.cliWorkerGenerations.get(taskId);
    if (activeCliGen !== undefined && this.activeCliWorkers.has(taskId)) {
      this.manuallyOverriddenCliGenerations.set(taskId, activeCliGen);
    }
    return { preservePendingNetworkRecovery: false };
  }

  private clearCancelledCodexActiveTurn(taskId: string, turnId: string | null | undefined): void {
    if (!turnId) return;
    let cleared = false;
    this.updateTask(taskId, (tTask) => {
      if (tTask.activeTurnId === turnId) {
        tTask.activeTurnId = null;
        tTask.updatedAt = new Date().toISOString();
        cleared = true;
      }
    });
    if (cleared) {
      this.codexWorkerOutputTrackers.delete(taskId);
      this.codexWorkerPendingUsage.delete(taskId);
      this.codexWorkerLastError.delete(taskId);
      this.persist();
      this.broadcastSnapshot();
    }
  }

  private bindCodexPendingThread(
    threadId: string | null | undefined,
    taskId: string,
    generation: number,
  ): void {
    if (!threadId) return;
    this.codexPendingThreadBindings.set(threadId, { taskId, generation });
  }

  private releaseCodexPendingThread(
    threadId: string | null | undefined,
    taskId: string,
    generation: number,
  ): void {
    if (!threadId) return;
    const existing = this.codexPendingThreadBindings.get(threadId);
    if (existing && existing.taskId === taskId && existing.generation === generation) {
      this.codexPendingThreadBindings.delete(threadId);
    }
  }

  private invalidateInFlightCodexTurnStartsForTask(taskId: string): void {
    if (this.codexInFlightTurnStartTasks.delete(taskId)) {
      this.bumpCliWorkerGeneration(taskId);
    }
    for (const [threadId, binding] of [...this.codexPendingThreadBindings.entries()]) {
      if (binding.taskId === taskId) {
        this.codexPendingThreadBindings.delete(threadId);
      }
    }
  }

  private cleanupTaskRuntimeState(
    taskId: string,
    options?: { clearGeneration?: boolean; workerThreadId?: string | null },
  ): void {
    this.cancelPendingNetworkRecovery(taskId, { resetAttempts: true });
    this.codexWorkerOutputTrackers.delete(taskId);
    this.codexWorkerPendingUsage.delete(taskId);
    this.codexWorkerLastError.delete(taskId);
    this.userStoppedCodexTaskIds.delete(taskId);
    this.codexInFlightTurnStartTasks.delete(taskId);
    for (const [threadId, binding] of [...this.codexPendingThreadBindings.entries()]) {
      if (binding.taskId === taskId) {
        this.codexPendingThreadBindings.delete(threadId);
      }
    }
    this.activeConflictResolveTaskIds.delete(taskId);
    this.pendingUserActionTaskIds.delete(taskId);
    this.manuallyOverriddenCliGenerations.delete(taskId);
    this.cleanupWorkerClaudeMcpConfig(taskId);
    if (options?.clearGeneration) {
      this.cliWorkerGenerations.delete(taskId);
    }
    if (options?.workerThreadId) {
      this.codexThreadLastTotalUsage.delete(options.workerThreadId);
    }
  }

  private isCurrentCliWorkerGeneration(taskId: string, generation: number): boolean {
    return this.cliWorkerGenerations.get(taskId) === generation;
  }

  private async waitForCliWorkerExit(worker: RunningCliTurn, timeoutMs = 1500): Promise<void> {
    if (!worker.waitForExit) return;
    let timer: NodeJS.Timeout | null = null;
    try {
      await Promise.race([
        worker.waitForExit().catch(() => {}),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private reconcileTaskLandStatusInternal(
    taskId: string,
    options?: {
      allowNoChanges?: boolean;
      allowMissingWorktree?: boolean;
      persistAndBroadcast?: boolean;
    },
  ): {
    updated: boolean;
    alreadyLanded: boolean;
    eval: WorktreeLandEvaluation | null;
    message: string;
  } {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) {
      return {
        updated: false,
        alreadyLanded: false,
        eval: null,
        message: "タスクが見つかりませんでした。",
      };
    }
    if (task.status === "running" || this.hasActiveWorkerForTask(task)) {
      return {
        updated: false,
        alreadyLanded: false,
        eval: null,
        message: "ワーカーが実行中のため Land 状態を再確認できません。",
      };
    }
    if (!requiresLandBeforeDone(task)) {
      return {
        updated: false,
        alreadyLanded: true,
        eval: null,
        message: "すでに Land 済みまたは Worktree がありません。",
      };
    }
    if (!task.projectPath) {
      return {
        updated: false,
        alreadyLanded: false,
        eval: null,
        message: "プロジェクトパスが未設定のため Git 状態を確認できません。",
      };
    }

    const effectiveMode = this.getEffectiveIntegrationModeForProject(
      task.projectId,
      task.projectPath,
    );
    const landEval = evaluateWorktreeLandState({
      parentPath: task.projectPath,
      worktreePath: task.worktreePath,
      worktreeBranch: task.worktreeBranch,
      baseBranch: task.baseBranch,
      baseCommit: task.baseCommit,
      mode: effectiveMode,
      landWorktreePath: task.landWorktreePath,
    });
    return this.applyReconcileTaskLandEvaluation(taskId, task, landEval, options);
  }

  private async reconcileTaskLandStatusInternalAsync(
    taskId: string,
    options?: {
      allowNoChanges?: boolean;
      allowMissingWorktree?: boolean;
      persistAndBroadcast?: boolean;
      parentContext?: ParentRepoLandContext | null;
      skipPatchIdCheck?: boolean;
    },
  ): Promise<{
    updated: boolean;
    alreadyLanded: boolean;
    eval: WorktreeLandEvaluation | null;
    message: string;
  }> {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) {
      return {
        updated: false,
        alreadyLanded: false,
        eval: null,
        message: "タスクが見つかりませんでした。",
      };
    }
    if (task.status === "running" || this.hasActiveWorkerForTask(task)) {
      return {
        updated: false,
        alreadyLanded: false,
        eval: null,
        message: "ワーカーが実行中のため Land 状態を再確認できません。",
      };
    }
    if (!requiresLandBeforeDone(task)) {
      return {
        updated: false,
        alreadyLanded: true,
        eval: null,
        message: "すでに Land 済みまたは Worktree がありません。",
      };
    }
    if (!task.projectPath) {
      return {
        updated: false,
        alreadyLanded: false,
        eval: null,
        message: "プロジェクトパスが未設定のため Git 状態を確認できません。",
      };
    }

    const effectiveMode = this.getEffectiveIntegrationModeForProject(
      task.projectId,
      task.projectPath,
    );
    const landEval = await evaluateWorktreeLandStateAsync({
      parentPath: task.projectPath,
      worktreePath: task.worktreePath,
      worktreeBranch: task.worktreeBranch,
      baseBranch: task.baseBranch,
      baseCommit: task.baseCommit,
      mode: effectiveMode,
      landWorktreePath: task.landWorktreePath,
      parentContext: options?.parentContext,
      skipPatchIdCheck: options?.skipPatchIdCheck,
    });
    if (this.isShuttingDown) {
      return {
        updated: false,
        alreadyLanded: false,
        eval: landEval,
        message: "シャットダウン中のため中断しました。",
      };
    }
    // Re-check latest task state after awaiting async git inspection
    const latestTask = this.tasks.find((t) => t.id === taskId);
    if (!latestTask || latestTask.status === "running" || this.hasActiveWorkerForTask(latestTask)) {
      return {
        updated: false,
        alreadyLanded: false,
        eval: landEval,
        message: "ワーカーが実行中のため Land 状態を再確認できません。",
      };
    }
    if (!requiresLandBeforeDone(latestTask)) {
      return {
        updated: false,
        alreadyLanded: true,
        eval: landEval,
        message: "すでに Land 済みまたは Worktree がありません。",
      };
    }
    return this.applyReconcileTaskLandEvaluation(taskId, latestTask, landEval, options);
  }

  private applyReconcileTaskLandEvaluation(
    taskId: string,
    task: AgentTask,
    landEval: WorktreeLandEvaluation,
    options?: {
      allowNoChanges?: boolean;
      allowMissingWorktree?: boolean;
      persistAndBroadcast?: boolean;
    },
  ): {
    updated: boolean;
    alreadyLanded: boolean;
    eval: WorktreeLandEvaluation | null;
    message: string;
  } {
    if (!landEval.repoRoot) {
      if (landEval.permissionDenied) {
        const detail = landEval.permissionError ? ` (${landEval.permissionError})` : "";
        return {
          updated: false,
          alreadyLanded: false,
          eval: landEval,
          message: `親ディレクトリへのアクセス権限エラー (Operation not permitted / macOS TCC 権限拒否の可能性) のため Git 状態を確認できませんでした${detail}。`,
        };
      }
      return {
        updated: false,
        alreadyLanded: false,
        eval: landEval,
        message: "親ディレクトリが Git リポジトリではないため確認できませんでした。",
      };
    }

    const allowNoChanges = Boolean(options?.allowNoChanges);
    const allowMissingWorktree = options?.allowMissingWorktree !== false;
    const shouldMarkLanded =
      landEval.alreadyMerged ||
      (allowNoChanges && landEval.noChanges) ||
      (allowMissingWorktree && landEval.worktreeMissingAndBranchGone);

    if (!shouldMarkLanded) {
      const reasonMsg = landEval.inProgressOperation
        ? `Worktree が ${landEval.inProgressOperation} の途中状態です。`
        : landEval.worktreeDirty
          ? "Worktree に未コミットの変更が残っています。Land を実行してください。"
          : !landEval.worktreeExists && landEval.branchExists
            ? `Worktree ディレクトリは存在しませんが、ブランチ ${task.worktreeBranch ?? ""} に未マージのコミットが残っています。`
            : "まだ親ブランチにマージされていない変更があります。Land を実行してください。";
      return {
        updated: false,
        alreadyLanded: false,
        eval: landEval,
        message: reasonMsg,
      };
    }

    const previousWorktreePath = task.worktreePath ?? null;
    const targetRootPath =
      landEval.targetWorktreePath ??
      landEval.repoRoot ??
      this.resolveWorktreeTargetRoot(task.projectPath);

    const removed = removeTaskWorktree({
      parentPath: landEval.repoRoot,
      worktreePath: task.worktreePath,
      worktreeBranch: task.worktreeBranch,
      deleteBranch: landEval.branchExists,
      beforeRemove: () => this.preserveTaskReportArtifacts(task),
    });
    if (!removed.ok) {
      return {
        updated: false,
        alreadyLanded: false,
        eval: landEval,
        message: removed.error ?? "Worktree の削除に失敗しました。",
      };
    }

    const targetBranch = landEval.targetBranch ?? task.landedBranch ?? task.baseBranch ?? null;
    const commitHash = landEval.commitHash ?? task.landedCommit ?? null;
    const now = new Date().toISOString();
    const activityTitle =
      landEval.alreadyMerged
        ? `Auto-synced as landed (${targetBranch ?? "merged"})`
        : landEval.noChanges
          ? "Auto-synced as landed (no changes)"
          : "Auto-synced as landed (worktree removed)";
    const message = landEval.alreadyMerged
      ? targetBranch
        ? `${task.worktreeBranch ?? "Worktree"} は既に ${targetBranch} にマージ済みのため Land 済みに更新し、Worktree をクリーンアップしました。`
        : "既に親ブランチへマージ済みのため Land 済みに更新し、Worktree をクリーンアップしました。"
      : landEval.noChanges
        ? "Worktree に差分がないため Land 済みに更新し、Worktree をクリーンアップしました。"
        : "Worktree と一時ブランチは既に存在しないため Land 済みに同期しました。";

    this.updateTask(taskId, (t) => {
      t.landStatus = "landed";
      t.landedBranch = targetBranch;
      t.landedCommit = commitHash;
      if (landEval.targetWorktreePath) {
        t.landWorktreePath = landEval.targetWorktreePath;
      }
      if (targetBranch) {
        t.landBranch = targetBranch;
      }
      t.worktreePath = null;
      t.worktreeBranch = null;
      t.landError = null;
      t.conflictFiles = undefined;
      t.conflictParentHead = null;
      t.conflictTargetBranch = null;
      t.autoResolveConflictAttempts = undefined;
      t.currentStep = landEval.alreadyMerged
        ? targetBranch
          ? `Landed → ${targetBranch}`
          : "Landed"
        : "変更なし (Worktree 削除済み)";
      rewriteWorktreePathsOnTask(t, previousWorktreePath, targetRootPath);
      appendTaskActivity(t.activities, {
        id: crypto.randomUUID(),
        kind: "system",
        title: activityTitle,
        detail: message,
        timestamp: now,
      });
      t.updatedAt = now;
    });
    this.rewriteTaskEventMessagesWorktreePaths(taskId, previousWorktreePath, targetRootPath);

    if (task.projectPath) {
      const refreshedBranch = getGitBranchFast(task.projectPath);
      this.projects = this.projects.map((p) =>
        p.path === task.projectPath || (task.projectId && p.id === task.projectId)
          ? { ...p, gitBranch: refreshedBranch }
          : p,
      );
    }

    if (options?.persistAndBroadcast) {
      this.persist();
      this.broadcastSnapshot();
    }

    return {
      updated: true,
      alreadyLanded: true,
      eval: landEval,
      message,
    };
  }

  private resolveRepoLockKey(projectPath: string): string {
    const nowMs = this.now();
    const cached = this.repoRootCache.get(projectPath);
    if (cached && cached.expiresAt > nowMs) {
      return cached.root;
    }
    const resolved =
      getGitRepoRoot(projectPath) ?? canonicalDirectory(projectPath) ?? path.resolve(projectPath);
    this.repoRootCache.set(projectPath, { root: resolved, expiresAt: nowMs + 30_000 });
    return resolved;
  }

  private async resolveRepoLockKeyAsync(projectPath: string): Promise<string> {
    const nowMs = this.now();
    const cached = this.repoRootCache.get(projectPath);
    if (cached && cached.expiresAt > nowMs) {
      return cached.root;
    }
    const resolved =
      (await getGitRepoRootAsync(projectPath)) ??
      canonicalDirectory(projectPath) ??
      path.resolve(projectPath);
    this.repoRootCache.set(projectPath, { root: resolved, expiresAt: nowMs + 30_000 });
    return resolved;
  }

  private resolveWorktreeTargetRoot(projectPath: string | null | undefined): string | null {
    const trimmed = projectPath?.trim();
    if (!trimmed) return null;
    return getGitRepoRoot(trimmed) ?? canonicalDirectory(trimmed) ?? trimmed;
  }

  public resolveDeletedWorktreePathOrUrl(pathOrUrl: string): string {
    return resolveDeletedWorktreeFallback(pathOrUrl, {
      worktreesBaseDir: this.store.worktreesDir,
      projects: this.projects,
      tasks: this.tasks,
    });
  }

  private rewriteSingleTaskEventMessage(
    msg: ChatMessage,
    taskId: string,
    rewriteText: (text: string) => string,
    rewritePath: (text: string) => string,
  ): ChatMessage {
    if (msg.role !== "taskEvent" || msg.relatedTaskId !== taskId) {
      return msg;
    }
    const nextText = rewriteText(msg.text);
    let attachmentsChanged = false;
    const nextAttachments = msg.attachments.map((att) => {
      const nextUrl =
        typeof att.url === "string"
          ? rewritePath(att.url)
          : att.url;
      const nextImagePath =
        typeof att.imagePath === "string"
          ? rewritePath(att.imagePath)
          : att.imagePath;
      if (nextUrl === att.url && nextImagePath === att.imagePath) {
        return att;
      }
      attachmentsChanged = true;
      return {
        ...att,
        ...(nextUrl !== undefined ? { url: nextUrl } : {}),
        ...(nextImagePath !== undefined ? { imagePath: nextImagePath } : {}),
      };
    });
    if (nextText === msg.text && !attachmentsChanged) {
      return msg;
    }
    return {
      ...msg,
      text: nextText,
      ...(attachmentsChanged ? { attachments: nextAttachments } : {}),
    };
  }

  private rewriteTaskEventMessagesWorktreePaths(
    taskId: string,
    worktreePath: string | null | undefined,
    targetRootPath: string | null | undefined,
  ): boolean {
    if (!worktreePath || !targetRootPath) return false;
    return this.rewriteTaskEventReports(taskId, (text) =>
      rewriteWorktreePathsInText(text, worktreePath, targetRootPath),
    );
  }

  private rewriteTaskEventReports(
    taskId: string,
    rewriteText: (text: string) => string,
    rewritePath: (text: string) => string = rewriteText,
  ): boolean {
    let activeChanged = false;
    const nextActiveMessages = this.messages.map((msg) => {
      const next = this.rewriteSingleTaskEventMessage(msg, taskId, rewriteText, rewritePath);
      if (next !== msg) activeChanged = true;
      return next;
    });
    let otherSessionChanged = false;
    const nextSessions = this.chatSessions.map((session) => {
      if (session.id === this.activeChatSessionId) return session;
      let sessionMutated = false;
      const nextMessages = session.messages.map((msg) => {
        const next = this.rewriteSingleTaskEventMessage(msg, taskId, rewriteText, rewritePath);
        if (next !== msg) sessionMutated = true;
        return next;
      });
      if (!sessionMutated) return session;
      otherSessionChanged = true;
      return {
        ...session,
        messages: nextMessages,
        title: deriveChatSessionTitle(nextMessages),
        preview: deriveChatSessionPreview(nextMessages),
      };
    });

    if (otherSessionChanged) this.chatSessions = nextSessions;
    if (activeChanged) {
      this.messages = nextActiveMessages;
      this.syncActiveChatSession(false);
    }
    if (activeChanged || otherSessionChanged) {
      this.snapshotVersion += 1;
      return true;
    }
    return false;
  }

  private preserveTaskReportArtifacts(
    task: AgentTask,
    completion?: { excerpt: string },
    retryAfterMerge = true,
  ): void {
    const worktreePath = task.worktreePath;
    if (!worktreePath || !fs.existsSync(worktreePath)) return;
    if (!fs.lstatSync(worktreePath).isDirectory()) {
      throw new Error("Worktree が実ディレクトリではないため、添付を保存できませんでした。");
    }
    const repoRoot = this.resolveWorktreeTargetRoot(task.projectPath);
    const rewriter = createWorktreeReportArtifactRewriter({
      worktreePath,
      projectRelativePath:
        repoRoot && task.projectPath
          ? path.relative(repoRoot, canonicalDirectory(task.projectPath) ?? task.projectPath)
          : "",
      taskId: task.id,
      attachmentsDir: this.store.attachmentsDir,
    });
    const latestTask = this.tasks.find((entry) => entry.id === task.id) ?? task;
    const taskWithAttachments = { ...this.store.hydrateTaskWithArchive(latestTask) };
    const taskChanged = rewriteTaskReportPaths(taskWithAttachments, rewriter.markdown, rewriter.direct);
    const excerpt = completion ? rewriter.markdown(completion.excerpt) : null;
    if (taskChanged) {
      taskWithAttachments.updatedAt = new Date().toISOString();
      if (!this.store.saveTaskArchiveSync(taskWithAttachments)) {
        throw new Error("アーカイブの添付リンクを記録できなかったため、Worktree の削除を中止しました。");
      }
    }
    const previousTasks = this.tasks;
    const previousMessages = this.messages;
    const previousSessions = this.chatSessions;
    const eventsChanged = this.rewriteTaskEventReports(task.id, rewriter.markdown, rewriter.direct);
    if (taskChanged) {
      this.tasks = this.tasks.map((entry) => entry.id === task.id ? taskWithAttachments : entry);
    }
    if (taskChanged || eventsChanged) {
      const saved = this.persist();
      if (!saved.ok) {
        this.tasks = previousTasks;
        this.messages = previousMessages;
        this.chatSessions = previousSessions;
        throw new Error("保存した添付リンクを記録できなかったため、Worktree の削除を中止しました。");
      }
      if (saved.mergedExternalChanges) {
        const mergedTask = this.tasks.find((entry) => entry.id === task.id);
        if (!retryAfterMerge || mergedTask?.worktreePath !== worktreePath) {
          throw new Error("タスクの同時更新が続いているため、Worktree の削除を中止しました。");
        }
        this.preserveTaskReportArtifacts(task, completion, false);
      }
    }
    if (completion && excerpt !== null) completion.excerpt = excerpt;
  }

  private tryRetryErroredTaskLandSync(
    taskId: string,
    options: {
      allowUnlanded?: boolean;
      persistAndBroadcast?: boolean;
      holdLockAlready?: boolean;
      preEval?: WorktreeLandEvaluation | null;
      triggerSource: "done_guard" | "sync_land" | "sibling_land" | "background_reconcile";
    },
  ): {
    attempted: boolean;
    landed: boolean;
    result: LandTaskResult | null;
  } {
    const task = this.tasks.find((t) => t.id === taskId);
    if (
      !task ||
      !task.projectPath ||
      (!task.worktreePath && !task.worktreeBranch) ||
      task.status === "running" ||
      this.hasActiveWorkerForTask(task) ||
      !requiresLandBeforeDone(task)
    ) {
      return { attempted: false, landed: false, result: null };
    }

    const eligibleStatus =
      task.landStatus === "error" || (options.allowUnlanded === true && task.landStatus === "unlanded");
    if (!eligibleStatus) {
      return { attempted: false, landed: false, result: null };
    }

    const effectiveMode = this.getEffectiveIntegrationModeForProject(task.projectId, task.projectPath);
    if (effectiveMode !== "feature-branch" && effectiveMode !== "direct") {
      return { attempted: false, landed: false, result: null };
    }

    const repoKey = this.resolveRepoLockKey(task.projectPath);
    if (!options.holdLockAlready && this.repoLandLocks.has(repoKey)) {
      return { attempted: false, landed: false, result: null };
    }

    const preEval =
      options.preEval ??
      evaluateWorktreeLandState({
        parentPath: task.projectPath,
        worktreePath: task.worktreePath,
        worktreeBranch: task.worktreeBranch,
        baseBranch: task.baseBranch,
        baseCommit: task.baseCommit,
        mode: effectiveMode,
        landWorktreePath: task.landWorktreePath,
      });
    if (!preEval.repoRoot || !preEval.parentCanLandCleanly) {
      return { attempted: false, landed: false, result: null };
    }

    const result = landTaskWorktree({
      parentPath: task.projectPath,
      worktreePath: task.worktreePath ?? "",
      worktreeBranch: task.worktreeBranch ?? "",
      baseBranch: task.baseBranch,
      baseCommit: task.baseCommit,
      worktreesBaseDir: this.store.worktreesDir,
      landWorktreePath: task.landWorktreePath,
      projectName: task.projectName,
      taskTitle: task.title,
      taskSummary: task.summary,
      taskNumber: task.taskNumber,
      taskId: task.id,
      mode: effectiveMode,
      createPr: false,
      preserveReportArtifacts: () => this.preserveTaskReportArtifacts(task),
    });

    const now = new Date().toISOString();
    let mutated = false;

    if (result.action === "landed" || result.action === "noop") {
      mutated = true;
      const previousWorktreePath = task.worktreePath ?? null;
      const targetRootPath =
        result.targetWorktreePath ??
        preEval.repoRoot ??
        this.resolveWorktreeTargetRoot(task.projectPath);
      this.updateTask(taskId, (t) => {
        t.landStatus = "landed";
        t.landedBranch = result.targetBranch ?? null;
        t.landedCommit = result.commitHash ?? null;
        if (result.targetBranch) t.landBranch = result.targetBranch;
        if (result.targetWorktreePath) t.landWorktreePath = result.targetWorktreePath;
        t.worktreePath = null;
        t.worktreeBranch = null;
        t.landError = null;
        t.conflictFiles = undefined;
        t.conflictParentHead = null;
        t.conflictTargetBranch = null;
        t.autoResolveConflictAttempts = undefined;
        t.currentStep =
          result.action === "noop"
            ? "変更なし (Worktree 削除済み)"
            : result.targetBranch
              ? `Landed → ${result.targetBranch}`
              : "Landed";
        rewriteWorktreePathsOnTask(t, previousWorktreePath, targetRootPath);
        appendTaskActivity(t.activities, {
          id: crypto.randomUUID(),
          kind: "system",
          title:
            result.action === "noop"
              ? "Auto-land retried (no changes)"
              : `Auto-land retried & completed → ${result.targetBranch ?? "branch"}`,
          detail: result.message,
          timestamp: now,
        });
        t.updatedAt = now;
      });
      this.rewriteTaskEventMessagesWorktreePaths(taskId, previousWorktreePath, targetRootPath);
      const refreshedBranch = getGitBranchFast(task.projectPath);
      this.projects = this.projects.map((p) =>
        p.path === task.projectPath || (task.projectId && p.id === task.projectId)
          ? { ...p, gitBranch: refreshedBranch }
          : p,
      );
    } else if (result.action === "conflict") {
      mutated = true;
      this.updateTask(taskId, (t) => {
        t.landStatus = "conflict";
        t.landError = result.message;
        t.conflictFiles = result.conflictFiles ?? [];
        t.conflictParentHead = result.parentHead ?? null;
        t.conflictTargetBranch = result.targetBranch ?? null;
        t.currentStep = "リベースコンフリクト";
        appendTaskActivity(t.activities, {
          id: crypto.randomUUID(),
          kind: "error",
          title: "Auto-land retry conflict (aborted cleanly)",
          detail: result.message,
          timestamp: now,
        });
        t.updatedAt = now;
      });
    } else if (result.message && result.message !== task.landError) {
      mutated = true;
      this.updateTask(taskId, (t) => {
        t.landStatus = "error";
        t.landError = result.message;
        t.updatedAt = now;
      });
    }

    if (mutated && options.persistAndBroadcast) {
      this.persist();
      this.broadcastSnapshot();
    }

    return {
      attempted: true,
      landed: result.action === "landed" || result.action === "noop",
      result,
    };
  }

  private reconcileAndRetryTaskBeforeDone(
    taskId: string,
    options: { force: boolean },
  ): {
    retriedConflictError: string | null;
    landedOrReconciledProjectPath: string | null;
  } {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) {
      return { retriedConflictError: null, landedOrReconciledProjectPath: null };
    }
    const reconciled = this.reconcileTaskLandStatusInternal(taskId, {
      allowNoChanges: options.force || task.landStatus === "error",
      allowMissingWorktree: true,
      persistAndBroadcast: false,
    });
    if (reconciled.updated) {
      return {
        retriedConflictError: null,
        landedOrReconciledProjectPath: null,
      };
    }

    const latestTask = this.tasks.find((t) => t.id === taskId) ?? task;
    if (!options.force && requiresLandBeforeDone(latestTask) && latestTask.landStatus === "error") {
      const retry = this.tryRetryErroredTaskLandSync(taskId, {
        allowUnlanded: false,
        persistAndBroadcast: false,
        triggerSource: "done_guard",
      });
      if (retry.landed) {
        return {
          retriedConflictError: null,
          landedOrReconciledProjectPath: latestTask.projectPath ?? null,
        };
      }
      if (retry.attempted && retry.result?.action === "conflict") {
        this.persist();
        this.broadcastSnapshot();
        return {
          retriedConflictError: retry.result.message,
          landedOrReconciledProjectPath: null,
        };
      }
    }

    return { retriedConflictError: null, landedOrReconciledProjectPath: null };
  }

  public syncTaskLandStatus(
    taskId: string,
    options?: SyncTaskLandStatusOptions & { skipSiblingCascade?: boolean },
  ): SyncTaskLandStatusResult {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) {
      return {
        ok: false,
        updated: false,
        reason: "error",
        message: "タスクが見つかりませんでした。",
      };
    }
    if (task.status === "running" || this.hasActiveWorkerForTask(task)) {
      return {
        ok: false,
        updated: false,
        landStatus: task.landStatus,
        reason: "error",
        message: "ワーカーが実行中のため Land 状態を再確認できません。",
      };
    }
    const outcome = this.reconcileTaskLandStatusInternal(taskId, {
      allowNoChanges: true,
      allowMissingWorktree: true,
      persistAndBroadcast: true,
    });
    const latest = this.tasks.find((t) => t.id === taskId) ?? task;
    if (outcome.updated) {
      return {
        ok: true,
        updated: true,
        landStatus: latest.landStatus,
        reason: outcome.eval?.reason ?? "no_changes",
        parentCanLandCleanly: true,
        message: outcome.message,
      };
    }
    if (outcome.alreadyLanded) {
      return {
        ok: true,
        updated: false,
        landStatus: latest.landStatus,
        reason: "already_landed",
        parentCanLandCleanly: true,
        message: outcome.message,
      };
    }

    const shouldRetryLand =
      options?.retryLandIfClean === true
        ? latest.landStatus === "error" || latest.landStatus === "unlanded"
        : options?.retryLandIfClean !== false && latest.landStatus === "error";

    if (shouldRetryLand) {
      const retry = this.tryRetryErroredTaskLandSync(taskId, {
        allowUnlanded: options?.retryLandIfClean === true,
        persistAndBroadcast: true,
        triggerSource: "sync_land",
      });
      const afterRetry = this.tasks.find((t) => t.id === taskId) ?? latest;
      if (retry.landed) {
        if (!options?.skipSiblingCascade && afterRetry.projectPath) {
          void this.reconcileProjectUnlandedTasks(afterRetry.projectPath, {
            excludeTaskId: taskId,
            retryErroredAutoLand: true,
          });
        }
        return {
          ok: true,
          updated: true,
          landStatus: afterRetry.landStatus,
          reason: "retried_land",
          parentCanLandCleanly: true,
          message:
            retry.result?.message ??
            "親リポジトリがクリーンになったため自動 Land を再試行し完了しました。",
        };
      }
      if (retry.attempted && retry.result) {
        return {
          ok: true,
          updated: retry.result.action === "conflict",
          landStatus: afterRetry.landStatus,
          reason: "unlanded",
          parentCanLandCleanly: false,
          message: retry.result.message,
        };
      }
    }

    return {
      ok: true,
      updated: false,
      landStatus: latest.landStatus,
      reason: "unlanded",
      parentCanLandCleanly: outcome.eval?.parentCanLandCleanly ?? false,
      message: outcome.message,
    };
  }

  public reconcileAllUnlandedTasks(options?: { allowNoChanges?: boolean }): number {
    let updatedCount = 0;
    for (const task of [...this.tasks]) {
      if (
        task.status === "running" ||
        task.status === "queued" ||
        this.hasActiveWorkerForTask(task) ||
        !requiresLandBeforeDone(task)
      ) {
        continue;
      }
      const outcome = this.reconcileTaskLandStatusInternal(task.id, {
        allowNoChanges: Boolean(options?.allowNoChanges) || task.landStatus === "error",
        allowMissingWorktree: true,
        persistAndBroadcast: false,
      });
      if (outcome.updated) {
        updatedCount += 1;
      }
    }
    if (updatedCount > 0) {
      this.schedulePersist();
      this.broadcastSnapshot();
    }
    return updatedCount;
  }

  public async reconcileProjectUnlandedTasks(
    projectPath: string,
    options?: {
      excludeTaskId?: string;
      retryErroredAutoLand?: boolean;
      allowNoChangesForErrored?: boolean;
      allowUnlandedRetry?: boolean;
      forceRetryAutoLand?: boolean;
      skipPatchIdCheck?: boolean;
    },
  ): Promise<{
    reconciledCount: number;
    retriedLandCount: number;
    updatedTaskIds: string[];
  }> {
    if (this.isShuttingDown || !projectPath) {
      return { reconciledCount: 0, retriedLandCount: 0, updatedTaskIds: [] };
    }
    const targetRepoKey = await this.resolveRepoLockKeyAsync(projectPath);
    if (this.isShuttingDown || this.activeProjectReconcileRepos.has(targetRepoKey)) {
      return { reconciledCount: 0, retriedLandCount: 0, updatedTaskIds: [] };
    }

    this.activeProjectReconcileRepos.add(targetRepoKey);
    let reconciledCount = 0;
    let retriedLandCount = 0;
    const updatedTaskIds: string[] = [];

    try {
      const prelimCandidates = [...this.tasks].filter((t) => {
        if (t.id === options?.excludeTaskId) return false;
        if (!t.projectPath) return false;
        if (
          t.status === "running" ||
          t.status === "queued" ||
          this.hasActiveWorkerForTask(t) ||
          !requiresLandBeforeDone(t) ||
          t.landStatus === "landing"
        ) {
          return false;
        }
        return true;
      });

      const candidates: AgentTask[] = [];
      for (const t of prelimCandidates) {
        if (this.isShuttingDown) break;
        if (t.projectPath && (await this.resolveRepoLockKeyAsync(t.projectPath)) === targetRepoKey) {
          candidates.push(t);
        }
      }
      candidates.sort((a, b) => a.createdAt.localeCompare(b.createdAt));

      if (candidates.length === 0 || this.isShuttingDown) {
        return { reconciledCount: 0, retriedLandCount: 0, updatedTaskIds: [] };
      }

      // Capture the parent repo Git state ONCE asynchronously and share it across all
      // candidate tasks in this repository (avoids N redundant `git status -uall -z` calls).
      let parentContext = await captureParentRepoLandContextAsync(projectPath);
      if (!parentContext || this.isShuttingDown) {
        return { reconciledCount: 0, retriedLandCount: 0, updatedTaskIds: [] };
      }

      const retryCandidates: Array<{ task: AgentTask; evalResult: WorktreeLandEvaluation | null }> = [];

      for (const task of candidates) {
        if (this.isShuttingDown) break;
        const outcome = await this.reconcileTaskLandStatusInternalAsync(task.id, {
          allowNoChanges:
            task.landStatus === "error" && options?.allowNoChangesForErrored !== false,
          allowMissingWorktree: true,
          persistAndBroadcast: false,
          parentContext,
          skipPatchIdCheck: options?.skipPatchIdCheck,
        });
        if (outcome.updated) {
          reconciledCount += 1;
          updatedTaskIds.push(task.id);
          continue;
        }
        const latest = this.tasks.find((t) => t.id === task.id);
        if (
          latest &&
          latest.status !== "done" &&
          (latest.landStatus === "error" ||
            (options?.allowUnlandedRetry === true && latest.landStatus === "unlanded")) &&
          // Only queue for retry if the parent repo can actually accept this task cleanly
          outcome.eval?.parentCanLandCleanly === true
        ) {
          retryCandidates.push({ task: latest, evalResult: outcome.eval });
        }
      }

      const shouldRetry =
        Boolean(options?.retryErroredAutoLand) &&
        (this.autoLandOnComplete || Boolean(options?.forceRetryAutoLand));

      if (shouldRetry && retryCandidates.length > 0 && !this.isShuttingDown) {
        await this.withRepoLandLock(targetRepoKey, async () => {
          let parentMutatedByRetry = false;
          for (const candidate of retryCandidates) {
            if (this.isShuttingDown) break;
            const latest = this.tasks.find((t) => t.id === candidate.task.id);
            if (
              !latest ||
              latest.status === "running" ||
              latest.status === "done" ||
              this.hasActiveWorkerForTask(latest) ||
              !requiresLandBeforeDone(latest)
            ) {
              continue;
            }
            let preEval = candidate.evalResult;
            if (parentMutatedByRetry) {
              parentContext = await captureParentRepoLandContextAsync(projectPath);
              if (!parentContext || this.isShuttingDown) break;
              const recheck = await this.reconcileTaskLandStatusInternalAsync(latest.id, {
                allowNoChanges: latest.landStatus === "error",
                allowMissingWorktree: true,
                persistAndBroadcast: false,
                parentContext,
                skipPatchIdCheck: options?.skipPatchIdCheck,
              });
              if (recheck.updated) {
                reconciledCount += 1;
                updatedTaskIds.push(latest.id);
                continue;
              }
              preEval = recheck.eval;
              if (!preEval?.parentCanLandCleanly) {
                continue;
              }
            }
            const retry = this.tryRetryErroredTaskLandSync(latest.id, {
              allowUnlanded: options?.allowUnlandedRetry === true,
              persistAndBroadcast: false,
              holdLockAlready: true,
              preEval,
              triggerSource: "sibling_land",
            });
            if (retry.landed) {
              retriedLandCount += 1;
              updatedTaskIds.push(latest.id);
              parentMutatedByRetry = true;
            } else if (retry.attempted && retry.result?.action === "conflict") {
              updatedTaskIds.push(latest.id);
            }
          }
        });
      }

      if (updatedTaskIds.length > 0) {
        this.schedulePersist();
        this.broadcastSnapshot();
      }
    } finally {
      this.activeProjectReconcileRepos.delete(targetRepoKey);
    }

    return { reconciledCount, retriedLandCount, updatedTaskIds };
  }

  public async reconcileAllProjectsUnlandedTasks(options?: {
    retryErroredAutoLand?: boolean;
    allowUnlandedRetry?: boolean;
    forceRetryAutoLand?: boolean;
    skipPatchIdCheck?: boolean;
  }): Promise<{
    reconciledCount: number;
    retriedLandCount: number;
    updatedTaskIds: string[];
  }> {
    if (this.isShuttingDown) {
      return { reconciledCount: 0, retriedLandCount: 0, updatedTaskIds: [] };
    }
    const seenRepoKeys = new Set<string>();
    const projectPaths: string[] = [];
    for (const task of [...this.tasks]) {
      if (this.isShuttingDown) break;
      if (
        !task.projectPath ||
        task.status === "running" ||
        task.status === "queued" ||
        this.hasActiveWorkerForTask(task) ||
        !requiresLandBeforeDone(task)
      ) {
        continue;
      }
      const key = await this.resolveRepoLockKeyAsync(task.projectPath);
      if (!seenRepoKeys.has(key)) {
        seenRepoKeys.add(key);
        projectPaths.push(task.projectPath);
      }
    }

    let reconciledCount = 0;
    let retriedLandCount = 0;
    const updatedTaskIds: string[] = [];

    for (const p of projectPaths) {
      if (this.isShuttingDown) break;
      const res = await this.reconcileProjectUnlandedTasks(p, {
        retryErroredAutoLand: options?.retryErroredAutoLand,
        allowUnlandedRetry: options?.allowUnlandedRetry,
        forceRetryAutoLand: options?.forceRetryAutoLand,
        skipPatchIdCheck: options?.skipPatchIdCheck,
      });
      reconciledCount += res.reconciledCount;
      retriedLandCount += res.retriedLandCount;
      updatedTaskIds.push(...res.updatedTaskIds);
    }

    return { reconciledCount, retriedLandCount, updatedTaskIds };
  }

  public refreshProjectBranches(options?: { force?: boolean }): boolean {
    if (this.isShuttingDown || this.projects.length === 0) return false;
    const nowMs = this.now();
    if (!options?.force && nowMs - this.lastProjectBranchRefreshAtMs < 10_000) {
      return false;
    }
    this.lastProjectBranchRefreshAtMs = nowMs;
    let changed = false;
    const nextProjects = this.projects.map((p) => {
      if (!p.path || !fs.existsSync(p.path)) return p;
      const latestBranch = getGitBranchFast(p.path);
      if (latestBranch !== p.gitBranch) {
        changed = true;
        return { ...p, gitBranch: latestBranch };
      }
      return p;
    });
    if (changed) {
      this.projects = nextProjects;
      this.schedulePersist();
      this.scheduleBroadcast();
    }
    return changed;
  }

  public refreshProjectBranchesAsync(options?: { force?: boolean }): Promise<boolean> {
    if (this.isShuttingDown || this.projects.length === 0) {
      return Promise.resolve(false);
    }
    if (this.projectBranchRefreshInFlight) {
      return this.projectBranchRefreshInFlight;
    }
    const nowMs = this.now();
    if (!options?.force && nowMs - this.lastProjectBranchRefreshAtMs < 10_000) {
      return Promise.resolve(false);
    }
    this.lastProjectBranchRefreshAtMs = nowMs;

    const snapshotProjects = this.projects;
    const run = (async () => {
      const updates = new Map<string, string | null>();
      await Promise.all(
        snapshotProjects.map(async (p) => {
          if (!p.path) return;
          try {
            const latestBranch = await getGitBranchFastAsync(p.path);
            if (latestBranch !== p.gitBranch) {
              updates.set(p.id, latestBranch);
            }
          } catch {
            // ignore inaccessible directory
          }
        }),
      );
      if (this.isShuttingDown || updates.size === 0) {
        return false;
      }
      let changed = false;
      const nextProjects = this.projects.map((p) => {
        if (!updates.has(p.id)) return p;
        const latestBranch = updates.get(p.id) ?? null;
        if (latestBranch !== p.gitBranch) {
          changed = true;
          return { ...p, gitBranch: latestBranch };
        }
        return p;
      });
      if (changed) {
        this.projects = nextProjects;
        this.schedulePersist();
        this.scheduleBroadcast();
      }
      return changed;
    })().finally(() => {
      if (this.projectBranchRefreshInFlight === run) {
        this.projectBranchRefreshInFlight = null;
      }
    });

    this.projectBranchRefreshInFlight = run;
    return run;
  }

  public reconcileStaleTasksOnFocus(): void {
    if (this.isShuttingDown) return;
    // Non-blocking async branch refresh so returning focus to Conductor never stalls the UI
    void this.refreshProjectBranchesAsync();
    // Opportunistically check if any resident agent CLI binary was updated in the background
    void this.cliBinaryCoordinator.checkAll("focus");

    if (this.focusReconcileInFlight || this.focusReconcileTimer) {
      return;
    }
    const nowMs = this.now();
    if (nowMs - this.lastFocusReconcileAtMs < 15_000) {
      return;
    }
    const hasCandidate = this.tasks.some(
      (t) =>
        t.status !== "running" &&
        t.status !== "queued" &&
        !this.hasActiveWorkerForTask(t) &&
        requiresLandBeforeDone(t),
    );
    if (!hasCandidate) {
      return;
    }

    // Defer slightly so macOS/Electron window activation & paint complete immediately without contention
    this.focusReconcileTimer = setTimeout(() => {
      this.focusReconcileTimer = null;
      if (this.isShuttingDown || this.focusReconcileInFlight) return;
      this.focusReconcileInFlight = true;
      this.lastFocusReconcileAtMs = this.now();
      void this.reconcileAllProjectsUnlandedTasks({
        retryErroredAutoLand: true,
        skipPatchIdCheck: true,
      })
        .catch(() => {
          // non-fatal background focus reconciliation
        })
        .finally(() => {
          this.focusReconcileInFlight = false;
          this.lastFocusReconcileAtMs = this.now();
        });
    }, 250);
    this.focusReconcileTimer.unref?.();
  }

  public updateTaskStatus(
    taskId: string,
    status: AgentTaskStatus,
    options?: TaskStatusUpdateOptions,
  ): TaskStatusUpdateResult {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) {
      return { ok: false, error: "Task not found" };
    }
    const hasActiveWorker = this.hasActiveWorkerForTask(task);
    const force = Boolean(options?.force);
    let retriedConflictError: string | null = null;
    let landedOrReconciledProjectPath: string | null = null;

    if (
      status === "done" &&
      task.status !== "running" &&
      !hasActiveWorker &&
      requiresLandBeforeDone(task)
    ) {
      const preDone = this.reconcileAndRetryTaskBeforeDone(taskId, { force });
      retriedConflictError = preDone.retriedConflictError;
      landedOrReconciledProjectPath = preDone.landedOrReconciledProjectPath;
    }

    const latestTask = this.tasks.find((t) => t.id === taskId) ?? task;
    const validation = validateManualTaskStatusTransition({
      currentStatus: latestTask.status,
      nextStatus: status,
      hasActiveWorker,
      worktreePath: latestTask.worktreePath,
      worktreeBranch: latestTask.worktreeBranch,
      landStatus: latestTask.landStatus,
      force,
    });
    if (!validation.ok) {
      return {
        ok: false,
        error: retriedConflictError ?? validation.error ?? RUNNING_TASK_DONE_BLOCKED_REASON,
      };
    }

    const forcedWithUnlanded =
      force && status === "done" && requiresLandBeforeDone(latestTask);
    const now = new Date().toISOString();

    const { preservePendingNetworkRecovery } = this.applyManualStatusChangeSideEffects(
      taskId,
      latestTask,
      status,
    );
    if (status !== "needs_input") {
      this.pendingUserActionTaskIds.delete(taskId);
    }
    this.updateTask(taskId, (t) => {
      t.status = status;
      if (!preservePendingNetworkRecovery) {
        t.autoResumeOnStartup = false;
        t.pendingUnsentPrompt = null;
      }
      if (status !== "needs_input") {
        t.pendingUserAction = null;
      }
      if (forcedWithUnlanded) {
        appendTaskActivity(t.activities, {
          id: crypto.randomUUID(),
          kind: "system",
          title: "Forced Done (unlanded worktree preserved)",
          detail:
            "未Landの Worktree を保持したまま手動で完了にしました。",
          timestamp: now,
        });
      }
      t.updatedAt = now;
    });
    this.persist();
    this.broadcastSnapshot();
    if (landedOrReconciledProjectPath) {
      void this.reconcileProjectUnlandedTasks(landedOrReconciledProjectPath, {
        excludeTaskId: taskId,
        retryErroredAutoLand: true,
      });
    }
    return { ok: true };
  }

  public async stopTaskWorker(taskId: string): Promise<void> {
    this.pendingAutoResumeTaskIds = this.pendingAutoResumeTaskIds.filter((id) => id !== taskId);
    const hadPendingNetworkRecovery = this.cancelPendingNetworkRecovery(taskId, {
      resetAttempts: true,
    });
    this.activeReviewFixLoopState.delete(taskId);
    await this.reviewManager.cancelReview(taskId);
    await this.subagentManager.cancelAllForTask(taskId, "親タスクがユーザーにより停止されました");
    const cliWorker = this.activeCliWorkers.get(taskId);
    if (cliWorker) {
      this.bumpCliWorkerGeneration(taskId);
      this.activeCliWorkers.delete(taskId);
      cliWorker.cancel();
      this.cleanupTaskRuntimeState(taskId, { clearGeneration: true });
      this.updateTask(taskId, (t) => {
        const stopNow = new Date().toISOString();
        if (t.lastSucceededFinalReport === undefined) {
          t.lastSucceededFinalReport = null;
        }
        t.status = "needs_review";
        t.pendingUserAction = null;
        t.pendingUnsentPrompt = null;
        t.autoResumeOnStartup = false;
        t.currentStep = "ユーザーにより停止";
        t.activeTurnId = null;
        if (t.reviewSummary?.status === "running" || t.reviewSummary?.status === "fixing") {
          t.reviewSummary = {
            ...t.reviewSummary,
            status:
              t.reviewSummary.activeBlockerCount > 0 ? "changes_requested" : "idle",
            updatedAt: stopNow,
          };
        }
        t.updatedAt = stopNow;
      });
      this.persist();
      this.broadcastSnapshot();
      return;
    }

    this.cleanupTaskRuntimeState(taskId, { clearGeneration: true });
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) return;
    let stoppedActiveCodexTurn = false;
    if (task.workerThreadId && task.activeTurnId) {
      stoppedActiveCodexTurn = true;
      this.userStoppedCodexTaskIds.add(taskId);
      this.markCancelledCodexWorkerTurn(task.activeTurnId);
      await this.workerClient.interruptTurn(task.workerThreadId, task.activeTurnId).catch(() => {});
    } else if (
      !hadPendingNetworkRecovery &&
      task.status !== "running" &&
      !task.autoResumeOnStartup &&
      task.reviewSummary?.status !== "running" &&
      task.reviewSummary?.status !== "fixing"
    ) {
      return;
    }
    this.updateTask(taskId, (t) => {
      const stopNow = new Date().toISOString();
      if (stoppedActiveCodexTurn && t.lastSucceededFinalReport === undefined) {
        t.lastSucceededFinalReport = null;
      }
      t.status = "needs_review";
      t.pendingUserAction = null;
      t.pendingUnsentPrompt = null;
      t.autoResumeOnStartup = false;
      t.currentStep = "ユーザーにより停止";
      t.activeTurnId = null;
      if (t.reviewSummary?.status === "running" || t.reviewSummary?.status === "fixing") {
        t.reviewSummary = {
          ...t.reviewSummary,
          status:
            t.reviewSummary.activeBlockerCount > 0 ? "changes_requested" : "idle",
          updatedAt: stopNow,
        };
      }
      t.updatedAt = stopNow;
    });
    this.persist();
    this.broadcastSnapshot();
    void this.cliBinaryCoordinator.notifyIdle("codex-worker");
  }

  public async deleteTask(taskId: string): Promise<void> {
    this.pendingAutoResumeTaskIds = this.pendingAutoResumeTaskIds.filter((id) => id !== taskId);
    const task = this.tasks.find((t) => t.id === taskId);
    await this.stopTaskWorker(taskId);
    this.cleanupTaskRuntimeState(taskId, {
      clearGeneration: true,
      workerThreadId: task?.workerThreadId ?? null,
    });
    this.subagentManager.clearTask(taskId);
    this.workerTaskParentMap.delete(taskId);
    this.workerTaskSpawnCounts.delete(taskId);
    if (task && (task.worktreePath || task.worktreeBranch)) {
      removeTaskWorktree({
        parentPath: task.projectPath,
        worktreePath: task.worktreePath,
        worktreeBranch: task.worktreeBranch,
        deleteBranch: task.landStatus !== "pushed" && task.landStatus !== "pr_created",
      });
    }
    this.tasks = this.tasks.filter((t) => t.id !== taskId);
    this.store.deleteTaskArchive(taskId);
    this.persist();
    this.broadcastSnapshot();
  }

  public getTaskGitStatus(taskId: string): string | null {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) return null;
    const targetDir =
      task.worktreePath && fs.existsSync(task.worktreePath) ? task.worktreePath : task.projectPath;
    if (!targetDir) return null;
    return getGitStatusSummary(targetDir);
  }

  public async getTaskGitStatusAsync(taskId: string): Promise<string | null> {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) return null;
    const targetDir =
      task.worktreePath && fs.existsSync(task.worktreePath) ? task.worktreePath : task.projectPath;
    if (!targetDir) return null;
    return getGitStatusSummaryAsync(targetDir);
  }

  public getTaskWorktreeStatus(taskId: string): TaskWorktreeStatus | null {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) return null;
    const effectiveMode = this.getEffectiveIntegrationModeForProject(task.projectId, task.projectPath);
    return inspectTaskWorktree({
      parentPath: task.projectPath,
      worktreePath: task.worktreePath,
      worktreeBranch: task.worktreeBranch,
      baseCommit: task.baseCommit,
      taskTitle: task.title,
      taskNumber: task.taskNumber,
      taskId: task.id,
      effectiveMode,
      worktreesBaseDir: this.store.worktreesDir,
      landWorktreePath: task.landWorktreePath,
    });
  }

  public async getTaskWorktreeStatusAsync(taskId: string): Promise<TaskWorktreeStatus | null> {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) return null;
    const effectiveMode = this.getEffectiveIntegrationModeForProject(task.projectId, task.projectPath);
    return inspectTaskWorktreeAsync({
      parentPath: task.projectPath,
      worktreePath: task.worktreePath,
      worktreeBranch: task.worktreeBranch,
      baseCommit: task.baseCommit,
      taskTitle: task.title,
      taskNumber: task.taskNumber,
      taskId: task.id,
      effectiveMode,
      worktreesBaseDir: this.store.worktreesDir,
      landWorktreePath: task.landWorktreePath,
      skipTargetBranchSuggestion: task.landStatus === "landed" && Boolean(task.landedBranch),
    });
  }

  private hasOtherActiveTasksForRepo(projectPath: string, excludeTaskId: string): boolean {
    const targetRepoKey = this.resolveRepoLockKey(projectPath);
    for (const t of this.tasks) {
      if (t.id === excludeTaskId) continue;
      if (!t.projectPath) continue;
      const isTaskActive =
        t.status === "running" ||
        t.landStatus === "landing" ||
        this.hasActiveWorkerForTask(t) ||
        (t.status === "queued" && Boolean(t.worktreePath));
      if (!isTaskActive) continue;
      if (this.resolveRepoLockKey(t.projectPath) === targetRepoKey) {
        return true;
      }
    }
    return false;
  }

  private formatDefaultBranchSyncActivity(sync: DefaultBranchSyncResult): {
    title: string;
    detail: string | null;
  } {
    const branchLabel = sync.branch ?? "HEAD";
    const beforeShort = sync.beforeCommit ? sync.beforeCommit.slice(0, 7) : "?";
    const afterShort = sync.afterCommit ? sync.afterCommit.slice(0, 7) : "?";
    if (sync.status === "updated") {
      return {
        title: `デフォルトブランチ自動同期: ${branchLabel} (${beforeShort} → ${afterShort})`,
        detail: sync.remoteRef ? `${sync.remoteRef} から fast-forward 更新しました。` : null,
      };
    }
    if (sync.status === "up_to_date") {
      return {
        title: `デフォルトブランチ確認: ${branchLabel} は最新 (${afterShort})`,
        detail: sync.remoteRef ? `${sync.remoteRef} と一致しています。` : null,
      };
    }
    return {
      title: `デフォルトブランチ自動同期スキップ (${sync.reason})`,
      detail: [
        sync.branch ? `branch=${sync.branch}` : null,
        sync.remoteRef ? `remote=${sync.remoteRef}` : null,
        sync.detail ?? null,
      ]
        .filter(Boolean)
        .join(" / ") || null,
    };
  }

  public provisionWorktreeForTask(
    taskId: string,
    project: Project,
  ): {
    ok: boolean;
    cwd: string;
    created: boolean;
    worktreePath: string | null;
    worktreeBranch: string | null;
    landWorktreePath?: string | null;
    landBranch?: string | null;
    reason?: CreateWorktreeResult["reason"] | "existing" | "git_repo_unavailable";
    error?: string;
    defaultBranchSync?: DefaultBranchSyncResult;
  } {
    const existing = this.tasks.find((t) => t.id === taskId);
    if (existing?.worktreePath && fs.existsSync(existing.worktreePath)) {
      return {
        ok: true,
        cwd: existing.worktreePath,
        created: false,
        worktreePath: existing.worktreePath,
        worktreeBranch: existing.worktreeBranch ?? null,
        landWorktreePath: existing.landWorktreePath ?? null,
        landBranch: existing.landBranch ?? null,
        reason: "existing",
        defaultBranchSync: existing.defaultBranchSync ?? undefined,
      };
    }

    const effectiveMode = this.getEffectiveIntegrationModeForProject(project.id, project.path);
    const hasActiveTasks = this.hasOtherActiveTasksForRepo(project.path, taskId);

    let res = this.createTaskWorktreeFn({
      projectPath: project.path,
      projectName: project.name,
      worktreesBaseDir: this.store.worktreesDir,
      taskId,
      taskNumber: existing?.taskNumber,
      mode: effectiveMode,
      hasActiveTasks,
    });

    // Safe single retry when permission_denied occurred transiently (e.g. stale child TCC cache)
    // and Conductor's own signed main process can directly read the project directory.
    if (!res.created && res.reason === "permission_denied") {
      const directProbe = this.probeProjectDirReadableFn(project.path);
      if (directProbe.ok) {
        console.info(
          `[Conductor] Direct main-process access probe succeeded for ${project.name}; retrying worktree creation once.`,
        );
        res = this.createTaskWorktreeFn({
          projectPath: project.path,
          projectName: project.name,
          worktreesBaseDir: this.store.worktreesDir,
          taskId,
          taskNumber: existing?.taskNumber,
          mode: effectiveMode,
          hasActiveTasks,
        });
      }
    }

    if (res.defaultBranchSync) {
      const s = res.defaultBranchSync;
      console.info(
        `[Conductor] Default branch sync (${project.name}): status=${s.status} reason=${s.reason}` +
          `${s.branch ? ` branch=${s.branch}` : ""}` +
          `${s.remoteRef ? ` remoteRef=${s.remoteRef}` : ""}` +
          `${s.beforeCommit && s.afterCommit && s.beforeCommit !== s.afterCommit ? ` ${s.beforeCommit.slice(0, 7)}->${s.afterCommit.slice(0, 7)}` : ""}` +
          `${s.detail ? ` detail=${s.detail}` : ""}`,
      );
    }

    const resolvedParentBranch =
      res.parentBranch !== undefined ? res.parentBranch : res.baseBranch;
    if (resolvedParentBranch !== undefined) {
      const nextBranch = resolvedParentBranch ?? null;
      let projectBranchChanged = false;
      this.projects = this.projects.map((p) => {
        if (p.id !== project.id && p.path !== project.path) return p;
        if (p.gitBranch === nextBranch) return p;
        projectBranchChanged = true;
        return { ...p, gitBranch: nextBranch };
      });
      if (projectBranchChanged) {
        this.schedulePersist();
      }
    }

    if (res.created && res.worktreePath && res.worktreeBranch) {
      const syncActivity = res.defaultBranchSync
        ? this.formatDefaultBranchSyncActivity(res.defaultBranchSync)
        : null;
      this.updateTask(taskId, (t) => {
        t.worktreePath = res.worktreePath;
        t.worktreeBranch = res.worktreeBranch;
        t.baseBranch = res.baseBranch ?? null;
        t.baseCommit = res.baseCommit ?? null;
        t.landBranch = res.landBranch ?? null;
        t.landWorktreePath = res.landWorktreePath ?? null;
        t.defaultBranchSync = res.defaultBranchSync ?? null;
        t.landStatus = "unlanded";
        t.landedBranch = null;
        t.landedCommit = null;
        t.prUrl = null;
        t.landError = null;
        t.conflictFiles = undefined;
        t.conflictParentHead = null;
        t.conflictTargetBranch = null;
        t.autoResolveConflictAttempts = undefined;
        if (syncActivity) {
          appendTaskActivity(t.activities, {
            id: crypto.randomUUID(),
            kind: "system",
            title: syncActivity.title,
            detail: syncActivity.detail,
            timestamp: res.defaultBranchSync?.syncedAt ?? new Date().toISOString(),
          });
        }
      });
      return {
        ok: true,
        cwd: res.cwd,
        created: true,
        worktreePath: res.worktreePath,
        worktreeBranch: res.worktreeBranch,
        landWorktreePath: res.landWorktreePath ?? null,
        landBranch: res.landBranch ?? null,
        defaultBranchSync: res.defaultBranchSync,
      };
    }

    let hasDotGit = false;
    try {
      hasDotGit = fs.existsSync(path.join(project.path, ".git"));
    } catch {
      hasDotGit = false;
    }
    const dirReadProbe =
      res.reason === "not_git_repo" ? this.probeProjectDirReadableFn(project.path) : { ok: true as const };
    const isGitProjectWithUnavailableRepo =
      res.reason === "not_git_repo" &&
      (hasDotGit || (!dirReadProbe.ok && (dirReadProbe.permissionDenied || Boolean(project.gitBranch) || Boolean(existing?.baseBranch))));

    const effectiveReason =
      res.reason === "not_git_repo" && !dirReadProbe.ok && dirReadProbe.permissionDenied
        ? ("permission_denied" as const)
        : res.reason;

    const shouldBlockFallback =
      effectiveReason === "permission_denied" ||
      effectiveReason === "worktree_add_failed" ||
      isGitProjectWithUnavailableRepo;

    if (shouldBlockFallback) {
      const failureReason =
        effectiveReason === "not_git_repo" ? ("git_repo_unavailable" as const) : effectiveReason;
      const errorMessage =
        effectiveReason === "permission_denied"
          ? (res.error ??
            `プロジェクトディレクトリ (${project.path}) へのアクセス権限エラー (Operation not permitted / macOS TCC 権限拒否の可能性) のため Git Worktree を作成できませんでした。親ディレクトリ直起動を中止しました。`)
          : effectiveReason === "worktree_add_failed"
            ? `Git Worktree の作成に失敗したためワーカー起動を中止しました (${project.name}): ${res.error ?? "git worktree add failed"}`
            : `Git プロジェクト (${project.name}) のリポジトリ確認に失敗したため Worktree を作成できませんでした（アクセス権限または .git の状態を確認してください）。親ディレクトリ直起動を中止しました。`;
      const stepLabel =
        effectiveReason === "permission_denied"
          ? "アクセス権限エラー (Worktree 作成中止)"
          : "Worktree 作成失敗 (起動中止)";
      const activityTitle =
        effectiveReason === "permission_denied"
          ? "Worktree 作成失敗 (アクセス権限エラー / TCC)"
          : "Worktree 作成失敗 (フォールバック中止)";
      const nowIso = new Date(this.now()).toISOString();

      this.updateTask(taskId, (t) => {
        this.preserveLastSucceededFinalReportBeforeTurnMutation(t);
        t.status = "failed";
        t.worktreePath = null;
        t.worktreeBranch = null;
        t.baseBranch = null;
        t.baseCommit = null;
        t.activeTurnId = null;
        t.autoResumeOnStartup = false;
        t.defaultBranchSync = res.defaultBranchSync ?? null;
        t.currentStep = stepLabel;
        t.latestOutput = errorMessage;
        t.finalReport = null;
        appendTaskActivity(t.activities, {
          id: crypto.randomUUID(),
          kind: "error",
          title: activityTitle,
          detail: errorMessage,
          timestamp: nowIso,
        });
        t.updatedAt = nowIso;
      });
      this.lastErrorBanner = errorMessage;
      this.persist();
      this.broadcastSnapshot();
      return {
        ok: false,
        cwd: project.path,
        created: false,
        worktreePath: null,
        worktreeBranch: null,
        reason: failureReason,
        error: errorMessage,
        defaultBranchSync: res.defaultBranchSync,
      };
    }

    this.updateTask(taskId, (t) => {
      t.worktreePath = null;
      t.worktreeBranch = null;
      t.baseBranch = null;
      t.baseCommit = null;
      t.defaultBranchSync = res.defaultBranchSync ?? null;
    });
    return {
      ok: true,
      cwd: project.path,
      created: false,
      worktreePath: null,
      worktreeBranch: null,
      reason: res.reason,
      defaultBranchSync: res.defaultBranchSync,
    };
  }

  public async cleanupTaskWorktree(taskId: string): Promise<{ ok: boolean; error?: string }> {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) return { ok: false, error: "Task not found" };
    if (task.status === "running") {
      await this.stopTaskWorker(taskId);
    }
    const preserveLandedState =
      task.landStatus === "landed" ||
      task.landStatus === "pushed" ||
      task.landStatus === "pr_created";
    const previousWorktreePath = task.worktreePath ?? null;
    const targetRootPath = this.resolveWorktreeTargetRoot(task.projectPath);
    const res = removeTaskWorktree({
      parentPath: task.projectPath,
      worktreePath: task.worktreePath,
      worktreeBranch: task.worktreeBranch,
      deleteBranch: task.landStatus !== "pushed" && task.landStatus !== "pr_created",
      beforeRemove: () => this.preserveTaskReportArtifacts(task),
    });
    if (res.ok) {
      this.updateTask(taskId, (t) => {
        t.worktreePath = null;
        if (!preserveLandedState) {
          t.worktreeBranch = null;
          t.landStatus = undefined;
          t.landError = null;
          t.conflictFiles = undefined;
          t.conflictParentHead = null;
          t.conflictTargetBranch = null;
          t.autoResolveConflictAttempts = undefined;
        }
        rewriteWorktreePathsOnTask(t, previousWorktreePath, targetRootPath);
        t.updatedAt = new Date().toISOString();
      });
      this.rewriteTaskEventMessagesWorktreePaths(taskId, previousWorktreePath, targetRootPath);
      this.persist();
      this.broadcastSnapshot();
    }
    return res;
  }

  private async withRepoLandLock<T>(repoKey: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.repoLandLocks.get(repoKey) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.catch(() => {}).then(() => gate);
    this.repoLandLocks.set(repoKey, chained);
    await prev.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (this.repoLandLocks.get(repoKey) === chained) {
        this.repoLandLocks.delete(repoKey);
      }
    }
  }

  public async landTask(
    taskId: string,
    options?: { createPr?: boolean; overrideReviewBlocker?: boolean },
  ): Promise<LandTaskResult> {
    const initialTask = this.tasks.find((t) => t.id === taskId);
    if (!initialTask) {
      return {
        ok: false,
        mode: this.defaultIntegrationMode,
        action: "error",
        message: "タスクが見つかりませんでした。",
      };
    }

    const mode = this.getEffectiveIntegrationModeForProject(
      initialTask.projectId,
      initialTask.projectPath,
    );

    if (!initialTask.projectPath) {
      return {
        ok: false,
        mode,
        action: "error",
        message: "このタスクにはプロジェクトパスが設定されていません。",
      };
    }

    if (initialTask.status === "running") {
      return {
        ok: false,
        mode,
        action: "error",
        message: "ワーカーが実行中のため Land できません。完了または停止後に実行してください。",
      };
    }

    const effectiveReviewConfig = this.getEffectiveReviewConfigForTask(initialTask);
    const activeBlockerCount = initialTask.reviewSummary?.activeBlockerCount ?? 0;
    if (
      effectiveReviewConfig.landGatePolicy === "block_on_blocker" &&
      activeBlockerCount > 0 &&
      !options?.overrideReviewBlocker
    ) {
      return {
        ok: false,
        mode,
        action: "error",
        errorCode: "review_blocker",
        activeBlockerCount,
        message: `AIコードレビューの未解消 Blocker が ${activeBlockerCount} 件残っているため Land がブロックされました。修正するか却下／Override Land を実行してください。`,
      };
    }

    const reviewWarning =
      effectiveReviewConfig.landGatePolicy === "warn" && activeBlockerCount > 0
        ? `AIコードレビューの未解消 Blocker が ${activeBlockerCount} 件残ったまま Land を実行しました（land_gate_policy: warn）。`
        : undefined;

    if (!initialTask.worktreePath && !initialTask.worktreeBranch) {
      if (requiresLandBeforeDone(initialTask)) {
        const reconciled = this.reconcileTaskLandStatusInternal(taskId, {
          allowNoChanges: true,
          allowMissingWorktree: true,
          persistAndBroadcast: false,
        });
        if (reconciled.updated) {
          this.updateTask(taskId, (t) => {
            t.status = "done";
            t.updatedAt = new Date().toISOString();
          });
          this.persist();
          this.broadcastSnapshot();
          return {
            ok: true,
            mode,
            action: "noop",
            targetBranch: reconciled.eval?.targetBranch ?? null,
            commitHash: reconciled.eval?.commitHash ?? null,
            message: reconciled.message,
            ...(reviewWarning ? { activeBlockerCount, reviewWarning } : {}),
          };
        }
      }
      return {
        ok: false,
        mode,
        action: "error",
        message: "このタスクには独立した Git Worktree がありません。",
      };
    }

    const repoKey = this.resolveRepoLockKey(initialTask.projectPath);
    const result = await this.withRepoLandLock<LandTaskResult>(repoKey, async () => {
      const task = this.tasks.find((t) => t.id === taskId);
      if (!task || !task.projectPath || (!task.worktreePath && !task.worktreeBranch)) {
        return {
          ok: false,
          mode,
          action: "error",
          message: "タスクまたは Worktree が既に存在しません。",
        };
      }

      const effectiveMode = this.getEffectiveIntegrationModeForProject(
        task.projectId,
        task.projectPath,
      );

      this.updateTask(taskId, (t) => {
        t.landStatus = "landing";
        t.landError = null;
        t.conflictFiles = undefined;
        t.updatedAt = new Date().toISOString();
      });
      this.broadcastSnapshot();

      const previousWorktreePath = task.worktreePath ?? null;
      const fallbackTargetRootPath = this.resolveWorktreeTargetRoot(task.projectPath);

      const result = landTaskWorktree({
        parentPath: task.projectPath,
        worktreePath: task.worktreePath ?? "",
        worktreeBranch: task.worktreeBranch ?? "",
        baseBranch: task.baseBranch,
        baseCommit: task.baseCommit,
        worktreesBaseDir: this.store.worktreesDir,
        landWorktreePath: task.landWorktreePath,
        projectName: task.projectName,
        taskTitle: task.title,
        taskSummary: task.summary,
        taskNumber: task.taskNumber,
        taskId: task.id,
        mode: effectiveMode,
        createPr: options?.createPr ?? false,
        preserveReportArtifacts: () => this.preserveTaskReportArtifacts(task),
      });

      const targetRootPath = result.targetWorktreePath ?? fallbackTargetRootPath;
      const now = new Date().toISOString();
      const worktreeRemoved = result.action === "landed" || result.action === "noop";
      this.updateTask(taskId, (t) => {
        if (result.action === "landed") {
          t.landStatus = "landed";
          t.landedBranch = result.targetBranch ?? null;
          t.landedCommit = result.commitHash ?? null;
          if (result.targetBranch) t.landBranch = result.targetBranch;
          if (result.targetWorktreePath) t.landWorktreePath = result.targetWorktreePath;
          t.worktreePath = null;
          t.worktreeBranch = null;
          t.landError = null;
          t.conflictFiles = undefined;
          t.conflictParentHead = null;
          t.conflictTargetBranch = null;
          t.autoResolveConflictAttempts = undefined;
          t.status = "done";
          t.currentStep = result.targetBranch ? `Landed → ${result.targetBranch}` : "Landed";
          rewriteWorktreePathsOnTask(t, previousWorktreePath, targetRootPath);
        } else if (result.action === "noop") {
          t.landStatus = "landed";
          t.landedBranch = result.targetBranch ?? null;
          t.landedCommit = result.commitHash ?? null;
          if (result.targetBranch) t.landBranch = result.targetBranch;
          if (result.targetWorktreePath) t.landWorktreePath = result.targetWorktreePath;
          t.worktreePath = null;
          t.worktreeBranch = null;
          t.landError = null;
          t.conflictFiles = undefined;
          t.conflictParentHead = null;
          t.conflictTargetBranch = null;
          t.autoResolveConflictAttempts = undefined;
          t.status = "done";
          t.currentStep = "変更なし (Worktree 削除済み)";
          rewriteWorktreePathsOnTask(t, previousWorktreePath, targetRootPath);
        } else if (result.action === "pushed") {
          t.landStatus = "pushed";
          t.landedBranch = result.targetBranch ?? t.worktreeBranch ?? null;
          t.landedCommit = result.commitHash ?? null;
          t.landError = null;
          t.conflictFiles = undefined;
          t.conflictParentHead = null;
          t.conflictTargetBranch = null;
          t.currentStep = `Pushed → ${t.landedBranch ?? ""}`;
        } else if (result.action === "pr_created") {
          t.landStatus = "pr_created";
          t.landedBranch = result.targetBranch ?? t.worktreeBranch ?? null;
          t.landedCommit = result.commitHash ?? null;
          t.prUrl = result.prUrl ?? null;
          t.landError = null;
          t.conflictFiles = undefined;
          t.conflictParentHead = null;
          t.conflictTargetBranch = null;
          t.currentStep = "PR 作成済み";
        } else if (result.action === "conflict") {
          t.landStatus = "conflict";
          t.landError = result.message;
          t.conflictFiles = result.conflictFiles ?? [];
          t.conflictParentHead = result.parentHead ?? null;
          t.conflictTargetBranch = result.targetBranch ?? null;
          if (result.targetBranch) t.landBranch = result.targetBranch;
          if (result.targetWorktreePath) t.landWorktreePath = result.targetWorktreePath;
          t.currentStep = "リベースコンフリクト";
        } else {
          t.landStatus = "error";
          t.landError = result.message;
          if (result.targetWorktreePath) t.landWorktreePath = result.targetWorktreePath;
        }

        appendTaskActivity(t.activities, {
          id: crypto.randomUUID(),
          kind: result.ok ? "system" : "error",
          title:
            result.action === "landed"
              ? `Landed to ${result.targetBranch ?? "branch"}`
              : result.action === "pr_created"
                ? `PR created (${result.targetBranch ?? ""})`
                : result.action === "pushed"
                  ? `Pushed ${result.targetBranch ?? ""}`
                  : result.action === "conflict"
                    ? "Land conflict (aborted cleanly)"
                    : result.action === "noop"
                      ? "Land no-op"
                      : "Land error",
          detail: reviewWarning && result.ok ? `${result.message}\n${reviewWarning}` : result.message,
          timestamp: now,
        });
        t.updatedAt = now;
      });

      if (reviewWarning && result.ok) {
        const landedTask = this.tasks.find((t) => t.id === taskId);
        if (landedTask) {
          this.appendTaskEventMessage(
            landedTask,
            "AIコードレビュー警告付きで Land 完了",
            reviewWarning,
            "info",
          );
        }
      }

      if (worktreeRemoved) {
        this.rewriteTaskEventMessagesWorktreePaths(taskId, previousWorktreePath, targetRootPath);
      }

      // Refresh parent project's active gitBranch so sidebar & settings immediately reflect branch changes
      if (task.projectPath) {
        const refreshedBranch = getGitBranchFast(task.projectPath);
        this.projects = this.projects.map((p) =>
          p.path === task.projectPath || (task.projectId && p.id === task.projectId)
            ? { ...p, gitBranch: refreshedBranch }
            : p,
        );
      }

      this.persist();
      this.broadcastSnapshot();
      return reviewWarning && result.ok
        ? { ...result, activeBlockerCount, reviewWarning }
        : result;
    });

    if (
      result.ok &&
      (result.action === "landed" ||
        result.action === "noop" ||
        result.action === "pushed" ||
        result.action === "pr_created")
    ) {
      await this.reconcileProjectUnlandedTasks(initialTask.projectPath, {
        excludeTaskId: taskId,
        retryErroredAutoLand: true,
      });
    }

    return result;
  }

  private getUiLocale(): UiLocale {
    return resolveUiLocale(this.preferredLanguage);
  }

  private formatTaskEventHeader(task: AgentTask): string {
    const providerLabel =
      task.provider === "agy" ? " · AGY" : task.provider === "claude" ? " · Claude" : "";
    return `**[${formatTaskCode(task.taskNumber)} · ${task.projectName}${providerLabel}] ${task.title}**`;
  }

  private appendTaskEventMessage(
    task: AgentTask,
    statusLabel: string,
    body: string,
    taskEventKind?: ChatTaskEventKind,
  ): void {
    const now = new Date().toISOString();
    const banner: ChatMessage = {
      id: crypto.randomUUID(),
      role: "taskEvent",
      ...(task.provider === "agy" || task.provider === "claude" ? { provider: task.provider } : {}),
      text: `${this.formatTaskEventHeader(task)} — ${statusLabel}\n${body}`,
      attachments: [],
      toolChips: [],
      relatedTaskId: task.id,
      ...(taskEventKind ? { taskEventKind } : {}),
      isStreaming: false,
      createdAt: now,
    };
    this.appendMessagesToActiveChat([banner]);
  }

  public requestTaskUserAction(
    taskId: string,
    input: {
      summary: string;
      message: string;
      kind?: TaskUserActionKind;
      resumeHint?: string | null;
    },
  ): { ok: boolean; task?: AgentTask; error?: string } {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) {
      return { ok: false, error: "Task not found" };
    }
    const trimmedSummary = input.summary.trim();
    const trimmedMessage = input.message.trim();
    if (!trimmedSummary || !trimmedMessage) {
      return { ok: false, error: "Both summary and message are required" };
    }
    const validKinds: ReadonlySet<TaskUserActionKind> = new Set([
      "login",
      "mfa",
      "approval",
      "decision",
      "manual_step",
      "other",
    ]);
    const kind: TaskUserActionKind =
      input.kind && validKinds.has(input.kind) ? input.kind : "other";
    const trimmedResumeHint = input.resumeHint?.trim() || null;
    const now = new Date().toISOString();
    const locale = this.getUiLocale();

    const pendingUserAction: TaskPendingUserAction = {
      summary: trimmedSummary,
      details: trimmedMessage,
      kind,
      resumeHint: trimmedResumeHint,
      requestedAt: now,
    };

    this.pendingUserActionTaskIds.add(taskId);
    this.cancelPendingNetworkRecovery(taskId, { resetAttempts: true });
    this.activeConflictResolveTaskIds.delete(taskId);

    let updatedTask: AgentTask | undefined;
    this.updateTask(taskId, (tTask) => {
      tTask.status = "needs_input";
      tTask.pendingUserAction = pendingUserAction;
      tTask.autoResumeOnStartup = false;
      tTask.currentStep = t(locale, "taskStep.needsInput", {
        summary: trimmedSummary.slice(0, 60),
      });
      if (!tTask.previewURL) {
        const localUrl = extractFirstLocalUrl(trimmedMessage);
        if (localUrl) tTask.previewURL = localUrl;
      }
      appendTaskActivity(tTask.activities, {
        id: crypto.randomUUID(),
        kind: "system",
        title: `${t(locale, "task.needsInputBadge")}: ${trimmedSummary}`,
        detail: trimmedMessage.slice(0, 1200),
        timestamp: now,
      });
      tTask.updatedAt = now;
      updatedTask = tTask;
    });

    if (updatedTask) {
      const kindPrefix =
        kind !== "other" ? `[${formatTaskUserActionKindLabel(kind, locale)}] ` : "";
      const resumeBlock = trimmedResumeHint
        ? `\n\n> **${t(locale, "taskEvent.resumeHintLabel")}**: ${trimmedResumeHint}`
        : "";
      const body = `\n**${kindPrefix}${trimmedSummary}**\n\n${trimmedMessage}${resumeBlock}`;
      this.appendTaskEventMessage(
        updatedTask,
        t(locale, "taskEvent.needsInput"),
        body,
        "needs_input",
      );
    }

    this.persist();
    this.broadcastSnapshot();
    return { ok: true, task: updatedTask ?? task };
  }

  public postWorkerMessageToChat(
    taskId: string,
    input: {
      message: string;
      title?: string | null;
    },
  ): { ok: boolean; task?: AgentTask; error?: string } {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) {
      return { ok: false, error: "Task not found" };
    }
    const trimmedMessage = input.message.trim();
    if (!trimmedMessage) {
      return { ok: false, error: "Message is required" };
    }
    const trimmedTitle = input.title?.trim() || null;
    const now = new Date().toISOString();
    const locale = this.getUiLocale();

    let updatedTask: AgentTask | undefined;
    this.updateTask(taskId, (tTask) => {
      if (!tTask.previewURL) {
        const localUrl = extractFirstLocalUrl(trimmedMessage);
        if (localUrl) tTask.previewURL = localUrl;
      }
      appendTaskActivity(tTask.activities, {
        id: crypto.randomUUID(),
        kind: "message",
        title: trimmedTitle
          ? `${t(locale, "taskEvent.workerMessage")}: ${trimmedTitle}`
          : t(locale, "taskEvent.workerMessage"),
        detail: trimmedMessage.slice(0, 1200),
        timestamp: now,
      });
      tTask.updatedAt = now;
      updatedTask = tTask;
    });

    if (updatedTask) {
      const statusLabel = trimmedTitle
        ? `${t(locale, "taskEvent.workerMessage")} · ${trimmedTitle}`
        : t(locale, "taskEvent.workerMessage");
      this.appendTaskEventMessage(updatedTask, statusLabel, `\n${trimmedMessage}`, "worker_message");
    }

    this.persist();
    this.broadcastSnapshot();
    return { ok: true, task: updatedTask ?? task };
  }

  private isTaskEligibleForAutoLand(task: AgentTask): boolean {
    if (!task.projectPath || (!task.worktreePath && !task.worktreeBranch)) {
      return false;
    }
    if (task.landStatus === "landed") {
      return false;
    }
    const effectiveMode = this.getEffectiveIntegrationModeForProject(
      task.projectId,
      task.projectPath,
    );
    return effectiveMode === "feature-branch" || effectiveMode === "direct";
  }

  private finalizeConflictResolutionFailure(
    taskId: string,
    reason: string,
    options?: { exhausted?: boolean },
  ): void {
    this.activeConflictResolveTaskIds.delete(taskId);
    const now = new Date().toISOString();
    let updatedTask: AgentTask | undefined;
    this.updateTask(taskId, (t) => {
      t.status = "needs_review";
      t.landStatus = "conflict";
      t.activeTurnId = null;
      t.autoResumeOnStartup = false;
      if (!t.landError) {
        t.landError = reason;
      }
      t.currentStep = options?.exhausted
        ? `コンフリクト自動解消の上限に到達 (${MAX_AUTO_CONFLICT_RESOLVE_ATTEMPTS}/${MAX_AUTO_CONFLICT_RESOLVE_ATTEMPTS})`
        : "コンフリクト自動解消に失敗（手動確認が必要）";
      appendTaskActivity(t.activities, {
        id: crypto.randomUUID(),
        kind: "error",
        title: options?.exhausted
          ? "コンフリクト自動解消の上限に到達"
          : "コンフリクト自動解消に失敗",
        detail: reason,
        timestamp: now,
      });
      t.updatedAt = now;
      updatedTask = t;
    });

    if (updatedTask) {
      const locale = this.getUiLocale();
      const filesLine =
        updatedTask.conflictFiles && updatedTask.conflictFiles.length > 0
          ? `\n${t(locale, "inspector.conflictFiles", { files: updatedTask.conflictFiles.join(", ") })}`
          : "";
      const targetLine = updatedTask.conflictTargetBranch
        ? locale === "en"
          ? ` (target branch: ${updatedTask.conflictTargetBranch})`
          : `（対象ブランチ: ${updatedTask.conflictTargetBranch}）`
        : "";
      const body = [
        locale === "en"
          ? `⚠️ Automatic conflict resolution could not be completed${targetLine}. The worktree has been kept — review manually or click "Resolve Conflict with AI" in Task Inspector.`
          : `⚠️ コンフリクトの自動解消を完了できませんでした${targetLine}。Worktree は保持されているため、Task Inspector から手動確認または「AIでコンフリクト解消」を再実行してください。`,
        reason,
      ]
        .filter(Boolean)
        .join("\n") + filesLine;
      this.appendTaskEventMessage(
        updatedTask,
        options?.exhausted
          ? t(locale, "taskEvent.conflictLimitReached")
          : t(locale, "taskEvent.conflictResolveFailed"),
        body,
      );
    }
    this.persist();
    this.broadcastSnapshot();
  }

  private async launchConflictResolutionWorker(options: {
    taskId: string;
    targetBranch: string;
    parentHead: string;
    conflictFiles: string[];
    attempt: number;
    triggeredManually?: boolean;
  }): Promise<{ ok: boolean; error?: string }> {
    const task = this.tasks.find((t) => t.id === options.taskId);
    if (!task || this.isShuttingDown) {
      return { ok: false, error: "タスクが見つからないか終了処理中です。" };
    }
    if (
      !task.projectPath ||
      !task.worktreePath ||
      !task.worktreeBranch ||
      !fs.existsSync(task.worktreePath)
    ) {
      return { ok: false, error: "有効な Worktree が見つかりません。" };
    }

    const project =
      (task.projectId ? this.projects.find((p) => p.id === task.projectId) : null) ??
      this.projects.find((p) => p.path === task.projectPath) ?? {
        id: task.projectId ?? "",
        name: task.projectName,
        path: task.projectPath,
        colorHex: "#6366F1",
        gitBranch: getGitBranchFast(task.projectPath),
        addedAt: task.createdAt,
      };

    const prov: AgentProvider = task.provider ?? this.workerProvider;
    const workerCwd = task.worktreePath;
    const stepText = `コンフリクトを自力解消中... (${options.attempt}/${MAX_AUTO_CONFLICT_RESOLVE_ATTEMPTS})`;
    const activityTitle = options.triggeredManually
      ? "手動トリガーで AI コンフリクト解消を実行"
      : "自動Landでコンフリクト検出 → ワーカーが自力解消を実行";
    const fileSummary =
      options.conflictFiles.length > 0 ? options.conflictFiles.join(", ") : "(検出ファイルなし)";
    const activityDetail = `試行 ${options.attempt}/${MAX_AUTO_CONFLICT_RESOLVE_ATTEMPTS} · target=${options.targetBranch} (${options.parentHead.slice(0, 8)}) · files=${fileSummary}`;

    const conflictPrompt = buildConflictResolutionPrompt({
      taskTitle: task.title,
      worktreePath: workerCwd,
      worktreeBranch: task.worktreeBranch,
      targetBranch: options.targetBranch,
      parentHead: options.parentHead,
      conflictFiles: options.conflictFiles,
      attempt: options.attempt,
      maxAttempts: MAX_AUTO_CONFLICT_RESOLVE_ATTEMPTS,
      preferredLanguage: this.preferredLanguage,
    });

    const fullWorkerInstructions = buildWorkerDeveloperInstructions({
      projectName: project.name,
      cwd: workerCwd,
      projectPath: project.path,
      worktreeBranch: task.worktreeBranch,
      preferredLanguage: this.preferredLanguage,
    });

    const rawEffectiveModel =
      task.workerModel ??
      (prov === this.workerProvider
        ? this.workerModel
        : prov === "agy"
          ? strongestAgyModel(this.providers.agy.models)
          : this.providers[prov].models[0]?.model ?? null);
    const effectiveModel =
      prov === "agy" ? this.resolveEffectiveAgyWorkerModel(rawEffectiveModel) : rawEffectiveModel;
    const effectiveEffort =
      task.workerEffort ?? (prov === this.workerProvider ? this.workerEffort : null);

    const now = new Date().toISOString();
    this.updateTask(task.id, (t) => {
      t.status = "running";
      t.landStatus = "conflict";
      t.autoResolveConflictAttempts = options.attempt;
      t.conflictParentHead = options.parentHead;
      t.conflictTargetBranch = options.targetBranch;
      t.conflictFiles = options.conflictFiles;
      t.autoResumeOnStartup = false;
      t.currentStep = stepText;
      t.updatedAt = now;
    });

    this.activeConflictResolveTaskIds.add(task.id);

    if (prov === "agy" || prov === "claude") {
      const resumeSessionId = task.workerThreadId ?? null;
      const workerInstructions = resumeSessionId
        ? buildWorkerLanguageInstruction(this.preferredLanguage)
        : fullWorkerInstructions;

      this.launchCliProjectWorker({
        taskId: task.id,
        provider: prov,
        project,
        cwd: workerCwd,
        worktreeBranch: task.worktreeBranch,
        prompt: conflictPrompt,
        workerInstructions,
        fallbackWorkerInstructions: resumeSessionId ? fullWorkerInstructions : undefined,
        model: effectiveModel,
        effort: effectiveEffort,
        resumeSessionId,
        fallbackPromptOnResumeFailure: resumeSessionId ? conflictPrompt : undefined,
        initialStep: stepText,
        startActivityTitle: activityTitle,
        startActivityDetail: activityDetail,
      });
      return { ok: true };
    }

    // Codex worker: resume existing worker thread cleanly, falling back to a fresh thread if needed
    try {
      await this.ensureCodexWorkerConnected();
      if (!this.workerClient.isConnected()) {
        throw new Error("Codex Worker に接続されていないためコンフリクト解消を開始できませんでした。");
      }

      let threadId: string | null = null;
      let turnId: string | null = null;
      let boundConflictThreadId: string | null = null;
      const conflictCodexGen = this.bumpCliWorkerGeneration(task.id);
      this.codexInFlightTurnStartTasks.set(task.id, conflictCodexGen);

      this.codexWorkerStartingCount += 1;
      try {
        if (task.workerThreadId) {
          try {
            boundConflictThreadId = task.workerThreadId;
            this.bindCodexPendingThread(task.workerThreadId, task.id, conflictCodexGen);
            turnId = await this.workerClient.startTurn({
              threadId: task.workerThreadId,
              text: conflictPrompt,
              model: effectiveModel,
              effort: effectiveEffort,
            });
            threadId = task.workerThreadId;
            this.loadedCodexWorkerThreadIds.add(threadId);
          } catch {
            this.releaseCodexPendingThread(boundConflictThreadId, task.id, conflictCodexGen);
            boundConflictThreadId = null;
            try {
              const resumedThreadId = await this.workerClient.resumeThread({
                threadId: task.workerThreadId,
                cwd: workerCwd,
                model: effectiveModel,
                developerInstructions: fullWorkerInstructions,
              });
              this.loadedCodexWorkerThreadIds.add(resumedThreadId);
              boundConflictThreadId = resumedThreadId;
              this.bindCodexPendingThread(resumedThreadId, task.id, conflictCodexGen);
              turnId = await this.workerClient.startTurn({
                threadId: resumedThreadId,
                text: conflictPrompt,
                model: effectiveModel,
                effort: effectiveEffort,
              });
              threadId = resumedThreadId;
            } catch {
              this.releaseCodexPendingThread(boundConflictThreadId, task.id, conflictCodexGen);
              boundConflictThreadId = null;
              // Fall through to fresh thread creation
            }
          }
        }

        if (this.isShuttingDown) {
          this.activeConflictResolveTaskIds.delete(task.id);
          return { ok: false, error: "終了処理中です。" };
        }

        if (!threadId || !turnId) {
          threadId = await this.workerClient.startThread({
            cwd: workerCwd,
            model: effectiveModel,
            developerInstructions: fullWorkerInstructions,
          });
          this.loadedCodexWorkerThreadIds.add(threadId);
          boundConflictThreadId = threadId;
          this.bindCodexPendingThread(threadId, task.id, conflictCodexGen);
          turnId = await this.workerClient.startTurn({
            threadId,
            text: conflictPrompt,
            model: effectiveModel,
            effort: effectiveEffort,
          });
        }
      } finally {
        this.codexWorkerStartingCount = Math.max(0, this.codexWorkerStartingCount - 1);
        if (this.codexInFlightTurnStartTasks.get(task.id) === conflictCodexGen) {
          this.codexInFlightTurnStartTasks.delete(task.id);
        }
        this.releaseCodexPendingThread(boundConflictThreadId, task.id, conflictCodexGen);
      }

      if (turnId && this.completedCodexWorkerTurnIds.has(turnId)) {
        this.updateTask(task.id, (t) => {
          t.provider = "codex";
          if (threadId) t.workerThreadId = threadId;
        });
        this.persist();
        this.broadcastSnapshot();
        return { ok: true };
      }

      if (turnId && this.steeredCodexWorkerTurnIds.has(turnId)) {
        this.updateTask(task.id, (t) => {
          t.provider = "codex";
          if (threadId) t.workerThreadId = threadId;
        });
        this.persist();
        this.broadcastSnapshot();
        return { ok: true };
      }

      if (
        this.isShuttingDown ||
        !this.isCurrentCliWorkerGeneration(task.id, conflictCodexGen) ||
        !this.tasks.some((t) => t.id === task.id)
      ) {
        this.activeConflictResolveTaskIds.delete(task.id);
        if (threadId && turnId) {
          const alreadyCancelled = this.cancelledCodexWorkerTurnIds.has(turnId);
          this.markCancelledCodexWorkerTurn(turnId);
          this.clearCancelledCodexActiveTurn(task.id, turnId);
          if (!alreadyCancelled) {
            await this.workerClient.interruptTurn(threadId, turnId).catch(() => {});
          }
        }
        return { ok: false, error: "終了処理中です。" };
      }

      const launchedAt = new Date().toISOString();
      const latestBeforeCommit = this.tasks.find((t) => t.id === task.id);
      const turnAlreadyStartedEarly = Boolean(
        turnId && latestBeforeCommit?.activeTurnId === turnId,
      );
      if (!turnAlreadyStartedEarly) {
        this.codexWorkerOutputTrackers.set(task.id, {
          collector: new WorkerOutputCollector(),
          activeItemId: null,
        });
      }
      this.updateTask(task.id, (t) => {
        this.preserveLastSucceededFinalReportBeforeTurnMutation(t);
        t.provider = "codex";
        t.workerThreadId = threadId;
        t.activeTurnId = turnId;
        t.status = "running";
        t.autoResumeOnStartup = false;
        if (!turnAlreadyStartedEarly) {
          t.latestOutput = "";
          t.finalReport = null;
          t.progressMessages = [];
          t.currentStep = stepText;
        }
        appendTaskActivity(t.activities, {
          id: crypto.randomUUID(),
          kind: "system",
          title: activityTitle,
          detail: activityDetail,
          timestamp: launchedAt,
        });
        t.updatedAt = launchedAt;
      });
      this.persist();
      this.broadcastSnapshot();
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.finalizeConflictResolutionFailure(task.id, msg);
      return { ok: false, error: msg };
    }
  }

  private async runAutoLandForCompletedTask(
    taskId: string,
    options: { completionExcerpt: string; wasConflictResolveTurn: boolean },
  ): Promise<void> {
    if (this.isShuttingDown) return;
    const initialTask = this.tasks.find((t) => t.id === taskId);
    if (!initialTask || !initialTask.projectPath) return;

    const completion = { excerpt: options.completionExcerpt };
    const repoKey = this.resolveRepoLockKey(initialTask.projectPath);
    const lockedOutcome = await this.withRepoLandLock(repoKey, async () => {
      if (this.isShuttingDown) return null;
      const task = this.tasks.find((t) => t.id === taskId);
      if (
        !task ||
        task.status !== "running" ||
        !task.projectPath ||
        (!task.worktreePath && !task.worktreeBranch)
      ) {
        return null;
      }

      const effectiveMode = this.getEffectiveIntegrationModeForProject(
        task.projectId,
        task.projectPath,
      );
      if (effectiveMode !== "feature-branch" && effectiveMode !== "direct") {
        return { skippedNonLocalMode: true as const };
      }

      this.updateTask(taskId, (t) => {
        t.landStatus = "landing";
        t.currentStep = "自動 Land を実行中...";
        t.updatedAt = new Date().toISOString();
      });
      this.broadcastSnapshot();

      const result = landTaskWorktree({
        parentPath: task.projectPath,
        worktreePath: task.worktreePath ?? "",
        worktreeBranch: task.worktreeBranch ?? "",
        baseBranch: task.baseBranch,
        baseCommit: task.baseCommit,
        worktreesBaseDir: this.store.worktreesDir,
        landWorktreePath: task.landWorktreePath,
        projectName: task.projectName,
        taskTitle: task.title,
        taskSummary: task.summary,
        taskNumber: task.taskNumber,
        taskId: task.id,
        mode: effectiveMode,
        createPr: false,
        preserveReportArtifacts: () => this.preserveTaskReportArtifacts(task, completion),
      });

      if (task.projectPath) {
        const refreshedBranch = getGitBranchFast(task.projectPath);
        this.projects = this.projects.map((p) =>
          p.path === task.projectPath || (task.projectId && p.id === task.projectId)
            ? { ...p, gitBranch: refreshedBranch }
            : p,
        );
      }

      return { skippedNonLocalMode: false as const, result };
    });

    if (this.isShuttingDown || !lockedOutcome) return;

    const latestTask = this.tasks.find((t) => t.id === taskId);
    if (!latestTask) return;

    if (lockedOutcome.skippedNonLocalMode) {
      const locale = this.getUiLocale();
      let finishedTask: AgentTask | undefined;
      this.updateTask(taskId, (tTask) => {
        tTask.status = "needs_review";
        if (tTask.landStatus === "landing") tTask.landStatus = "unlanded";
        tTask.currentStep = t(locale, "taskStep.completedReview");
        tTask.updatedAt = new Date().toISOString();
        finishedTask = tTask;
      });
      if (finishedTask) {
        this.appendTaskEventMessage(
          finishedTask,
          t(locale, "taskEvent.completedReview"),
          options.completionExcerpt || t(locale, "taskEvent.noOutput"),
          "completed",
        );
      }
      this.persist();
      this.broadcastSnapshot();
      return;
    }

    const { result } = lockedOutcome;
    const now = new Date().toISOString();
    const locale = this.getUiLocale();

    if (result.action === "landed" || result.action === "noop") {
      let updatedTask: AgentTask | undefined;
      const previousWorktreePath = latestTask.worktreePath ?? null;
      const targetRootPath =
        result.targetWorktreePath ?? this.resolveWorktreeTargetRoot(latestTask.projectPath);
      const resolvedAfterConflict =
        options.wasConflictResolveTurn || (latestTask.autoResolveConflictAttempts ?? 0) > 0;
      this.updateTask(taskId, (tTask) => {
        tTask.status = "needs_review";
        tTask.landStatus = "landed";
        tTask.landedBranch = result.targetBranch ?? null;
        tTask.landedCommit = result.commitHash ?? null;
        if (result.targetBranch) tTask.landBranch = result.targetBranch;
        if (result.targetWorktreePath) tTask.landWorktreePath = result.targetWorktreePath;
        tTask.worktreePath = null;
        tTask.worktreeBranch = null;
        tTask.landError = null;
        tTask.conflictFiles = undefined;
        tTask.conflictParentHead = null;
        tTask.conflictTargetBranch = null;
        tTask.autoResolveConflictAttempts = undefined;
        tTask.currentStep =
          result.action === "noop"
            ? t(locale, "taskStep.completedNoChanges")
            : result.targetBranch
              ? t(locale, "taskStep.completedLandedBranch", { branch: result.targetBranch })
              : t(locale, "taskStep.completedLanded");
        rewriteWorktreePathsOnTask(tTask, previousWorktreePath, targetRootPath);
        appendTaskActivity(tTask.activities, {
          id: crypto.randomUUID(),
          kind: "system",
          title:
            result.action === "noop"
              ? locale === "en"
                ? "Auto-land (no changes)"
                : "自動 Land (変更なし)"
              : locale === "en"
                ? `Auto-land completed → ${result.targetBranch ?? "branch"}`
                : `自動 Land 完了 → ${result.targetBranch ?? "branch"}`,
          detail: result.message,
          timestamp: now,
        });
        tTask.updatedAt = now;
        updatedTask = tTask;
      });
      this.rewriteTaskEventMessagesWorktreePaths(taskId, previousWorktreePath, targetRootPath);

      if (updatedTask) {
        const targetLabel = result.targetBranch ?? t(locale, "taskEvent.noChangesLabel");
        const landSummaryLine =
          result.action === "noop"
            ? t(locale, "taskEvent.autoLandNoop", { target: targetLabel })
            : resolvedAfterConflict
              ? t(locale, "taskEvent.autoLandResolved", { target: targetLabel })
              : t(locale, "taskEvent.autoLandSuccess", { target: targetLabel });
        const rewrittenExcerpt = rewriteWorktreePathsInText(
          completion.excerpt,
          previousWorktreePath,
          targetRootPath,
        );
        const body = `${landSummaryLine}\n${rewrittenExcerpt || t(locale, "taskEvent.noOutput")}`;
        this.appendTaskEventMessage(
          updatedTask,
          t(locale, "taskEvent.completedReview"),
          body,
          "completed",
        );
      }
      this.persist();
      this.broadcastSnapshot();
      await this.reconcileProjectUnlandedTasks(initialTask.projectPath, {
        excludeTaskId: taskId,
        retryErroredAutoLand: true,
      });
      return;
    }

    if (result.action === "conflict") {
      const currentAttempts = latestTask.autoResolveConflictAttempts ?? 0;
      const conflictFiles = result.conflictFiles ?? [];
      const effectiveMode = this.getEffectiveIntegrationModeForProject(
        latestTask.projectId,
        latestTask.projectPath,
      );
      const landTarget = getLandTargetInfo({
        parentPath: latestTask.projectPath,
        mode: effectiveMode,
        landWorktreePath: result.targetWorktreePath ?? latestTask.landWorktreePath,
      });
      const parentHead =
        result.parentHead ??
        landTarget.targetHead ??
        (latestTask.projectPath ? getGitHeadCommit(latestTask.projectPath) : null) ??
        "HEAD";
      const targetBranch =
        result.targetBranch ?? landTarget.targetBranch ?? latestTask.baseBranch ?? "HEAD";

      this.updateTask(taskId, (t) => {
        t.landStatus = "conflict";
        t.landError = result.message;
        t.conflictFiles = conflictFiles;
        t.conflictParentHead = parentHead;
        t.conflictTargetBranch = targetBranch;
        if (result.targetBranch) t.landBranch = result.targetBranch;
        if (result.targetWorktreePath) t.landWorktreePath = result.targetWorktreePath;
        t.updatedAt = now;
      });

      if (currentAttempts < MAX_AUTO_CONFLICT_RESOLVE_ATTEMPTS) {
        const nextAttempt = currentAttempts + 1;
        await this.launchConflictResolutionWorker({
          taskId,
          targetBranch,
          parentHead,
          conflictFiles,
          attempt: nextAttempt,
          triggeredManually: false,
        });
        return;
      }

      this.finalizeConflictResolutionFailure(
        taskId,
        `自動コンフリクト解消を ${MAX_AUTO_CONFLICT_RESOLVE_ATTEMPTS} 回試行しましたが解消できませんでした: ${result.message}`,
        { exhausted: true },
      );
      return;
    }

    // Non-conflict error (e.g., parent repo has uncommitted changes): NEVER run AI conflict resolution
    let updatedTask: AgentTask | undefined;
    this.updateTask(taskId, (tTask) => {
      tTask.status = "needs_review";
      tTask.landStatus = "error";
      tTask.landError = result.message;
      tTask.conflictFiles = undefined;
      tTask.currentStep = t(locale, "taskStep.autoLandError");
      appendTaskActivity(tTask.activities, {
        id: crypto.randomUUID(),
        kind: "error",
        title: locale === "en" ? "Auto-land error" : "自動 Land エラー",
        detail: result.message,
        timestamp: now,
      });
      tTask.updatedAt = now;
      updatedTask = tTask;
    });

    if (updatedTask) {
      const body = `${t(locale, "taskEvent.autoLandFailed", { message: result.message })}\n${completion.excerpt || t(locale, "taskEvent.noOutput")}`;
      this.appendTaskEventMessage(
        updatedTask,
        t(locale, "taskEvent.completedReviewUnlanded"),
        body,
        "completed",
      );
    }
    this.persist();
    this.broadcastSnapshot();
  }

  public async resolveTaskConflictWithAI(taskId: string): Promise<{ ok: boolean; error?: string }> {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) {
      return { ok: false, error: "タスクが見つかりませんでした。" };
    }
    if (task.status === "running") {
      return { ok: false, error: "ワーカーが実行中のため開始できません。" };
    }
    if (task.landStatus !== "conflict") {
      return { ok: false, error: "このタスクはコンフリクト状態ではありません。" };
    }
    if (
      !task.projectPath ||
      !task.worktreePath ||
      !task.worktreeBranch ||
      !fs.existsSync(task.worktreePath)
    ) {
      return { ok: false, error: "有効な Worktree が見つかりません。" };
    }

    const effectiveMode = this.getEffectiveIntegrationModeForProject(
      task.projectId,
      task.projectPath,
    );
    const landTarget = getLandTargetInfo({
      parentPath: task.projectPath,
      mode: effectiveMode,
      landWorktreePath: task.landWorktreePath,
    });
    const parentHead =
      landTarget.targetHead ??
      task.conflictParentHead ??
      getGitHeadCommit(task.projectPath) ??
      null;
    if (!parentHead) {
      return { ok: false, error: "Land 先ブランチの HEAD コミットを取得できませんでした。" };
    }

    const targetBranch =
      task.conflictTargetBranch ??
      landTarget.targetBranch ??
      getGitBranchFast(task.projectPath) ??
      task.baseBranch ??
      "HEAD";
    const conflictFiles = task.conflictFiles ?? [];

    // Reset attempt counter so manual trigger gets a fresh full retry budget (1/2, then up to 2/2)
    this.updateTask(task.id, (t) => {
      t.autoResolveConflictAttempts = 0;
      t.updatedAt = new Date().toISOString();
    });

    return this.launchConflictResolutionWorker({
      taskId: task.id,
      targetBranch,
      parentHead,
      conflictFiles,
      attempt: 1,
      triggeredManually: true,
    });
  }

  private handleWorkerNotification(notification: CodexNotification): void {
    if (this.isShuttingDown) return;
    const quotaUpdate = extractCodexRateLimitUpdate(notification);
    if (quotaUpdate) {
      this.updateProviderQuota(quotaUpdate);
    }
    if (!notification.threadId) return;
    let task = this.tasks.find((t) => t.workerThreadId === notification.threadId);
    if (!task) {
      const binding = this.codexPendingThreadBindings.get(notification.threadId);
      if (binding && this.isCurrentCliWorkerGeneration(binding.taskId, binding.generation)) {
        const boundTask = this.tasks.find((t) => t.id === binding.taskId);
        if (boundTask) {
          this.updateTask(boundTask.id, (tTask) => {
            tTask.workerThreadId = notification.threadId;
          });
          task = this.tasks.find((t) => t.id === binding.taskId);
        }
      }
    }
    if (!task) return;
    const taskId = task.id;

    // Ignore late notifications belonging to an explicitly stopped/superseded Codex turn
    if (notification.turnId && this.cancelledCodexWorkerTurnIds.has(notification.turnId)) {
      return;
    }

    switch (notification.method) {
      case "turn/started": {
        // Reject late turn/started notifications for tasks that are no longer running and
        // have no valid in-flight Codex turn start (e.g., stopped or manually moved to needs_input while startTurn was in-flight).
        const inFlightGen = this.codexInFlightTurnStartTasks.get(taskId);
        const hasValidInFlightStart =
          inFlightGen !== undefined && this.isCurrentCliWorkerGeneration(taskId, inFlightGen);
        if (task.status !== "running" && !hasValidInFlightStart) {
          if (notification.turnId) {
            this.markCancelledCodexWorkerTurn(notification.turnId);
            void this.workerClient
              .interruptTurn(notification.threadId, notification.turnId)
              .catch(() => {});
          }
          return;
        }
        this.codexWorkerPendingUsage.delete(taskId);
        this.codexWorkerLastError.delete(taskId);
        this.userStoppedCodexTaskIds.delete(taskId);
        this.pendingUserActionTaskIds.delete(taskId);
        this.codexWorkerOutputTrackers.set(taskId, {
          collector: new WorkerOutputCollector(),
          activeItemId: null,
        });
        this.updateTask(taskId, (t) => {
          this.preserveLastSucceededFinalReportBeforeTurnMutation(t);
          t.status = "running";
          t.pendingUserAction = null;
          t.activeTurnId = notification.turnId;
          t.latestOutput = "";
          t.finalReport = null;
          t.progressMessages = [];
          t.currentStep = this.activeConflictResolveTaskIds.has(taskId)
            ? `コンフリクトを自力解消中... (${t.autoResolveConflictAttempts ?? 1}/${MAX_AUTO_CONFLICT_RESOLVE_ATTEMPTS})`
            : "作業中...";
          t.updatedAt = new Date().toISOString();
        });
        this.broadcastSnapshot();
        break;
      }

      case "item/agentMessage/delta": {
        const delta = asString(notification.params.delta);
        if (!delta) return;
        const awaitingUserAction = this.pendingUserActionTaskIds.has(taskId);
        const now = new Date().toISOString();
        let tracker = this.codexWorkerOutputTrackers.get(taskId);
        if (!tracker) {
          tracker = {
            collector: new WorkerOutputCollector(task.progressMessages),
            activeItemId: null,
          };
          this.codexWorkerOutputTrackers.set(taskId, tracker);
        }
        const itemId = notification.itemId ?? null;
        if (itemId && tracker.activeItemId && tracker.activeItemId !== itemId) {
          tracker.collector.sealCurrentAsProgress(now, () => crypto.randomUUID());
        }
        if (itemId) {
          tracker.activeItemId = itemId;
        }
        const liveText = tracker.collector.appendDelta(delta);
        const progressSnapshot = tracker.collector.getProgressMessages();
        this.updateTask(taskId, (t) => {
          t.latestOutput = liveText;
          if (progressSnapshot.length > 0) {
            t.progressMessages = progressSnapshot;
          }
          if (!awaitingUserAction) {
            t.currentStep = "報告を生成中...";
          }
          t.updatedAt = now;
        });
        this.scheduleDeltaBroadcast("task", taskId);
        break;
      }

      case "item/started":
      case "item/completed": {
        const completed = notification.method === "item/completed";
        const item = asRecord(notification.params.item);
        const type = asString(item?.type);
        if (!item || !type) return;
        const awaitingUserAction = this.pendingUserActionTaskIds.has(taskId);

        this.updateTask(taskId, (t) => {
          const now = new Date().toISOString();
          if (type === "commandExecution") {
            const tracker = this.codexWorkerOutputTrackers.get(taskId);
            if (tracker) {
              const sealed = tracker.collector.sealCurrentAsProgress(now, () => crypto.randomUUID());
              if (sealed) {
                t.progressMessages = tracker.collector.getProgressMessages();
                t.latestOutput = "";
              }
              tracker.activeItemId = null;
            }
            const cmd = asString(item.command) ?? "command";
            if (!awaitingUserAction) {
              t.currentStep = completed ? `コマンド完了: ${cmd.slice(0, 40)}` : `実行中: ${cmd.slice(0, 40)}`;
            }
            if (completed) {
              const out = asString(item.aggregatedOutput);
              appendTaskActivity(t.activities, {
                id: crypto.randomUUID(),
                kind: "command",
                title: `$ ${cmd}`,
                detail: out ? out.slice(-800) : null,
                timestamp: now,
              });
            }
          } else if (type === "fileChange") {
            const tracker = this.codexWorkerOutputTrackers.get(taskId);
            if (tracker) {
              const sealed = tracker.collector.sealCurrentAsProgress(now, () => crypto.randomUUID());
              if (sealed) {
                t.progressMessages = tracker.collector.getProgressMessages();
                t.latestOutput = "";
              }
              tracker.activeItemId = null;
            }
            const changes = Array.isArray(item.changes) ? item.changes : [];
            const paths = changes
              .map((c) => asString(asRecord(c)?.path))
              .filter((p): p is string => Boolean(p))
              .slice(0, 5)
              .join(", ");
            if (!awaitingUserAction) {
              t.currentStep = `ファイル変更: ${paths}`;
            }
            if (completed) {
              appendTaskActivity(t.activities, {
                id: crypto.randomUUID(),
                kind: "file",
                title: `Modified ${changes.length} file(s)`,
                detail: paths || null,
                timestamp: now,
              });
            }
          } else if (type === "agentMessage" && completed) {
            const text = asString(item.text);
            if (text) {
              let tracker = this.codexWorkerOutputTrackers.get(taskId);
              if (!tracker) {
                tracker = {
                  collector: new WorkerOutputCollector(t.progressMessages),
                  activeItemId: null,
                };
                this.codexWorkerOutputTrackers.set(taskId, tracker);
              }
              const itemId = notification.itemId ?? asString(item.id) ?? null;
              if (itemId && tracker.activeItemId && tracker.activeItemId !== itemId) {
                const sealed = tracker.collector.sealCurrentAsProgress(now, () => crypto.randomUUID());
                if (sealed) {
                  t.progressMessages = tracker.collector.getProgressMessages();
                }
              }
              if (itemId) {
                tracker.activeItemId = itemId;
              }
              tracker.collector.replaceActiveText(text);
              t.latestOutput = text;
              if (!t.previewURL) {
                const localUrl = extractFirstLocalUrl(text);
                if (localUrl) t.previewURL = localUrl;
              }
            }
          }
          t.updatedAt = now;
        });
        this.scheduleDeltaBroadcast("task", taskId);
        break;
      }

      case "thread/tokenUsage/updated":
      case "token_count":
      case "codex/event/token_count": {
        const extracted = extractCodexTokenUsage(notification);
        if (extracted) {
          const nextPending = this.accumulateCodexUsage(
            notification.threadId,
            this.codexWorkerPendingUsage.get(taskId),
            extracted,
          );
          if (nextPending) {
            this.codexWorkerPendingUsage.set(taskId, nextPending);
          }
        }
        break;
      }

      case "turn/completed": {
        if (notification.turnId && task.activeTurnId && notification.turnId !== task.activeTurnId) {
          return;
        }
        if (
          !task.activeTurnId &&
          (task.status === "needs_review" || task.status === "done" || task.status === "failed") &&
          !this.codexInFlightTurnStartTasks.has(taskId)
        ) {
          return;
        }
        this.markCompletedCodexWorkerTurn(notification.turnId);
        const completedUsage = extractCodexTokenUsage(notification);
        let turnUsage = this.codexWorkerPendingUsage.get(taskId) ?? null;
        if (completedUsage) {
          turnUsage = this.accumulateCodexUsage(notification.threadId, turnUsage, completedUsage);
        }
        this.codexWorkerPendingUsage.delete(taskId);
        if (turnUsage) {
          this.recordTurnUsage(
            {
              source: "worker",
              provider: "codex",
              model: task.workerModel ?? this.workerModel ?? "codex",
              projectName: task.projectName,
              taskId: task.id,
              tokens: turnUsage,
            },
            { deferPersistAndBroadcast: true },
          );
        }
        const turnRec = asRecord(notification.params.turn);
        const turnStatus = asString(turnRec?.status) ?? "completed";
        const turnErrRec = asRecord(turnRec?.error);
        const turnErrorMsg =
          asString(turnErrRec?.message) ??
          asString(turnRec?.error) ??
          this.codexWorkerLastError.get(taskId) ??
          null;
        this.codexWorkerLastError.delete(taskId);
        const wasUserStopped = this.userStoppedCodexTaskIds.delete(taskId);
        const wasConflictResolveTurn = this.activeConflictResolveTaskIds.has(taskId);
        const requestedUserAction = this.pendingUserActionTaskIds.has(taskId);
        this.activeConflictResolveTaskIds.delete(taskId);
        this.pendingUserActionTaskIds.delete(taskId);
        const outputTracker = this.codexWorkerOutputTrackers.get(taskId);
        this.codexWorkerOutputTrackers.delete(taskId);
        const finalizedCodexOutput = outputTracker
          ? outputTracker.collector.finalize({
              ok: turnStatus === "completed",
              interrupted: turnStatus === "interrupted",
              allowPromoteLastProgress: turnStatus === "completed" && !requestedUserAction,
              idFactory: () => crypto.randomUUID(),
            })
          : null;
        if (finalizedCodexOutput) {
          this.updateTask(taskId, (tTask) => {
            tTask.progressMessages = finalizedCodexOutput.progressMessages;
            tTask.finalReport = finalizedCodexOutput.finalReport || null;
            tTask.latestOutput = finalizedCodexOutput.finalReport;
            if (!tTask.previewURL && finalizedCodexOutput.finalReport) {
              const localUrl = extractFirstLocalUrl(finalizedCodexOutput.finalReport);
              if (localUrl) tTask.previewURL = localUrl;
            }
          });
        } else {
          this.updateTask(taskId, (tTask) => {
            if (tTask.finalReport === undefined && tTask.latestOutput.trim()) {
              tTask.finalReport = tTask.latestOutput.trim();
            }
          });
        }
        const subagentCleanupPromise = this.subagentManager
          .cancelAllForTask(
            taskId,
            turnStatus === "completed"
              ? "親ワーカーのターンが完了しました"
              : "親ワーカーのターンが終了しました",
          )
          .then(() => undefined)
          .catch(() => undefined);

        if (notification.turnId && this.manuallyOverriddenCodexTurnIds.has(notification.turnId)) {
          this.manuallyOverriddenCodexTurnIds.delete(notification.turnId);
          this.networkRecoveryAttempts.delete(taskId);
          this.updateTask(taskId, (tTask) => {
            if (tTask.activeTurnId === notification.turnId) {
              tTask.activeTurnId = null;
            }
            tTask.updatedAt = new Date().toISOString();
          });
          this.persist();
          this.broadcastSnapshot();
          void this.cliBinaryCoordinator.notifyIdle("codex-worker");
          break;
        }

        const latestBeforeFinalize = this.tasks.find((tTask) => tTask.id === taskId) ?? task;
        const hasPendingUserAction =
          requestedUserAction || Boolean(latestBeforeFinalize.pendingUserAction);

        if (hasPendingUserAction) {
          const locale = this.getUiLocale();
          this.updateTask(taskId, (tTask) => {
            if (tTask.lastSucceededFinalReport === undefined) {
              tTask.lastSucceededFinalReport = null;
            }
            tTask.activeTurnId = null;
            tTask.autoResumeOnStartup = false;
            tTask.status = "needs_input";
            if (!tTask.currentStep) {
              tTask.currentStep = tTask.pendingUserAction?.summary
                ? t(locale, "taskStep.needsInput", {
                    summary: tTask.pendingUserAction.summary.slice(0, 60),
                  })
                : t(locale, "taskStep.needsInputGeneric");
            }
            if (turnStatus === "failed" && turnErrorMsg) {
              appendTaskActivity(tTask.activities, {
                id: crypto.randomUUID(),
                kind: "error",
                title: "Codex turn ended while waiting for user action",
                detail: turnErrorMsg,
                timestamp: new Date().toISOString(),
              });
            }
            tTask.updatedAt = new Date().toISOString();
          });
          this.persist();
          this.broadcastSnapshot();
          void this.cliBinaryCoordinator.notifyIdle("codex-worker");
          break;
        }

        const reportForClassification =
          typeof latestBeforeFinalize.finalReport === "string"
            ? latestBeforeFinalize.finalReport
            : latestBeforeFinalize.finalReport === null
              ? ""
              : latestBeforeFinalize.latestOutput;

        if (!wasUserStopped) {
          const transientMatch = detectTransientNetworkError({
            ok: turnStatus === "completed",
            interrupted: turnStatus === "interrupted",
            errorMessage: turnErrorMsg,
            finalText:
              reportForClassification ||
              latestBeforeFinalize.progressMessages?.at(-1)?.text ||
              "",
            provider: "codex",
          });
          if (
            transientMatch.isTransient &&
            this.handleTransientWorkerNetworkError(taskId, {
              provider: "codex",
              reason: transientMatch.reason ?? turnErrorMsg ?? "Transient network error",
              wasConflictResolveTurn,
              pendingCleanupPromise: subagentCleanupPromise,
            })
          ) {
            void this.cliBinaryCoordinator.notifyIdle("codex-worker");
            break;
          }
        }

        if (turnStatus === "failed" || turnStatus === "interrupted") {
          this.networkRecoveryAttempts.delete(taskId);
          if (wasConflictResolveTurn) {
            this.updateTask(taskId, (tTask) => {
              if (tTask.lastSucceededFinalReport === undefined) {
                tTask.lastSucceededFinalReport = null;
              }
            });
            this.finalizeConflictResolutionFailure(
              taskId,
              turnStatus === "interrupted"
                ? "コンフリクト解消ワーカーが中断されました。"
                : "コンフリクト解消ワーカーがエラーで終了しました。",
            );
            void this.cliBinaryCoordinator.notifyIdle("codex-worker");
            break;
          }
          const locale = this.getUiLocale();
          let updatedTask: AgentTask | undefined;
          this.updateTask(taskId, (tTask) => {
            if (tTask.lastSucceededFinalReport === undefined) {
              tTask.lastSucceededFinalReport = null;
            }
            tTask.activeTurnId = null;
            tTask.autoResumeOnStartup = false;
            tTask.updatedAt = new Date().toISOString();
            if (turnStatus === "failed") {
              tTask.status = "failed";
              tTask.currentStep = t(locale, "taskStep.failed");
            } else {
              tTask.status = "needs_review";
              tTask.currentStep = t(locale, "taskStep.interrupted");
            }
            updatedTask = tTask;
          });
          if (updatedTask) {
            const excerpt = buildTaskCompletionExcerpt(resolveTaskFinalReport(updatedTask));
            this.appendTaskEventMessage(
              updatedTask,
              updatedTask.status === "failed"
                ? t(locale, "taskEvent.failed")
                : t(locale, "taskEvent.completedReview"),
              excerpt || t(locale, "taskEvent.noOutput"),
              updatedTask.status === "failed" ? "failed" : "completed",
            );
          }
          this.persist();
          this.broadcastSnapshot();
          void this.cliBinaryCoordinator.notifyIdle("codex-worker");
          break;
        }

        const latestForExcerpt = this.tasks.find((tTask) => tTask.id === taskId) ?? task;
        const reportForExcerpt =
          typeof latestForExcerpt.finalReport === "string"
            ? latestForExcerpt.finalReport
            : latestForExcerpt.finalReport === null
              ? ""
              : latestForExcerpt.latestOutput;
        const excerpt = buildTaskCompletionExcerpt(reportForExcerpt);
        this.finalizeSucceededWorkerTurn(taskId, {
          completionExcerpt: excerpt,
          finalReport: reportForExcerpt,
          wasConflictResolveTurn,
        });
        void this.cliBinaryCoordinator.notifyIdle("codex-worker");
        break;
      }

      case "error": {
        const errRec = asRecord(notification.params.error);
        const msg = asString(errRec?.message) ?? asString(notification.params.message) ?? "Worker error";
        // Do not record internal retriable errors (`willRetry === true`) as terminal turn failure causes;
        // otherwise a later manual steer interrupt can misclassify the interrupted turn as a network failure.
        if (notification.params.willRetry !== true) {
          this.codexWorkerLastError.set(taskId, msg);
        }
        this.updateTask(taskId, (t) => {
          appendTaskActivity(t.activities, {
            id: crypto.randomUUID(),
            kind: "error",
            title: "Error",
            detail: msg,
            timestamp: new Date().toISOString(),
          });
          t.updatedAt = new Date().toISOString();
        });
        this.scheduleBroadcast();
        break;
      }
    }
  }

  // MARK: - MCP Tool Dispatch

  private async handleMCPToolCall(
    name: string,
    args: Record<string, unknown>,
    context?: MCPToolCallContext,
  ): Promise<MCPToolResult> {
    switch (name) {
      case "list_projects": {
        const limit = typeof args.limit === "number" ? Math.max(1, Math.min(200, args.limit)) : 40;
        return {
          text: JSON.stringify(
            {
              total: this.projects.length,
              projects: this.projects.slice(0, limit),
            },
            null,
            2,
          ),
        };
      }

      case "search_projects": {
        const q = (asString(args.query) ?? "").trim().toLowerCase();
        const matches = this.projects
          .filter((p) => p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q))
          .slice(0, 30);
        return { text: JSON.stringify(matches, null, 2) };
      }

      case "register_project": {
        const p = asString(args.path);
        if (!p) return { text: "Missing path", isError: true };
        const proj = this.registerProject(p, asString(args.name) ?? undefined);
        if (!proj) return { text: `Directory does not exist: ${p}`, isError: true };
        this.recordMcpMentionAssociation(
          "register_project",
          args,
          createProjectMentionRef(proj),
          context,
        );
        return { text: JSON.stringify(proj, null, 2) };
      }

      case "scan_directory_projects": {
        const dir = asString(args.directory);
        if (!dir) return { text: "Missing directory", isError: true };
        const canonical = canonicalDirectory(dir);
        if (!canonical) return { text: `Directory does not exist: ${dir}`, isError: true };
        const added = this.scanDirectoryAndRegisterProjects(canonical);
        return {
          text: JSON.stringify(
            {
              scanned_directory: canonical,
              newly_added_count: added.length,
              newly_added: added.map((p) => ({ name: p.name, path: p.path })),
              total_projects: this.projects.length,
            },
            null,
            2,
          ),
        };
      }

      case "remove_project": {
        const projRef = (asString(args.project) ?? asString(args.project_id) ?? "").trim();
        if (!projRef) {
          return {
            text: JSON.stringify({ ok: false, error: "`project` is required." }, null, 2),
            isError: true,
          };
        }
        const lower = projRef.toLowerCase();
        const matched =
          this.projects.find((p) => p.id === projRef) ??
          this.projects.find(
            (p) => p.name.toLowerCase() === lower || p.path.toLowerCase() === lower,
          ) ??
          this.findProject(projRef);
        if (!matched) {
          return {
            text: JSON.stringify(
              { ok: false, error: `Project not found: '${projRef}'` },
              null,
              2,
            ),
            isError: true,
          };
        }
        this.removeProject(matched.id);
        return {
          text: JSON.stringify(
            {
              ok: true,
              removed_project: { id: matched.id, name: matched.name, path: matched.path },
              total_projects: this.projects.length,
            },
            null,
            2,
          ),
        };
      }

      case "rescan_projects": {
        await this.rescanAllProjects();
        return {
          text: JSON.stringify(
            {
              ok: true,
              total_projects: this.projects.length,
              scan_roots: this.scanRoots,
            },
            null,
            2,
          ),
        };
      }

      case "list_tasks":
        return { text: JSON.stringify(this.tasks.map((t) => this.taskSummary(t)), null, 2) };

      case "send_to_main_chat":
        return this.handleSendToMainChatTool(args, context);

      case "search_chat_history": {
        const callerAssistantId = this.resolveAssistantMessageIdForMcpCall(
          "search_chat_history",
          context,
        );
        this.markTurnUsedSearchChatHistory(callerAssistantId);
        const requestedMessageId = (asString(args.message_id) ?? "").trim();
        let targetMessages: readonly ChatMessage[] = this.messages;
        if (requestedMessageId && !this.messages.some((m) => m.id === requestedMessageId)) {
          const owningSession = this.chatSessions.find((s) =>
            s.messages.some((m) => m.id === requestedMessageId),
          );
          if (owningSession) {
            targetMessages = owningSession.messages;
          }
        }
        const result = searchChatHistoryMessages(targetMessages, {
          messageId: requestedMessageId || undefined,
          query: asString(args.query) ?? undefined,
          role: asString(args.role) ?? undefined,
          since: asString(args.since) ?? undefined,
          until: asString(args.until) ?? undefined,
          limit: typeof args.limit === "number" ? args.limit : undefined,
          offset: typeof args.offset === "number" ? args.offset : undefined,
          order: asString(args.order) ?? undefined,
          maxCharsPerMessage:
            typeof args.max_chars_per_message === "number"
              ? args.max_chars_per_message
              : undefined,
        });
        return { text: JSON.stringify(result, null, 2) };
      }

      case "create_task": {
        const title = asString(args.title);
        if (!title) return { text: "Missing title", isError: true };
        const projQuery = asString(args.project_name) ?? "General";
        const matched = this.findProject(projQuery);
        const rawStatus = asString(args.status) as AgentTaskStatus | null;
        const validStatuses: AgentTaskStatus[] = [
          "queued",
          "running",
          "needs_input",
          "needs_review",
          "done",
          "failed",
        ];
        const status: AgentTaskStatus = rawStatus && validStatuses.includes(rawStatus) ? rawStatus : "queued";
        const now = new Date().toISOString();
        const task: AgentTask = {
          id: crypto.randomUUID(),
          taskNumber: this.allocateTaskNumber(),
          title,
          summary: asString(args.summary) ?? "",
          projectId: matched?.id ?? null,
          projectName: matched?.name ?? projQuery,
          projectPath: matched?.path ?? null,
          status,
          currentStep: asString(args.current_step),
          workerThreadId: null,
          activeTurnId: null,
          previewURL: asString(args.preview_url),
          latestOutput: "",
          activities: [],
          createdAt: now,
          updatedAt: now,
        };
        this.tasks = [task, ...this.tasks];
        this.recordMcpMentionAssociation(
          "create_task",
          args,
          createTaskMentionRef(task, this.projects),
          context,
        );
        this.persist();
        this.broadcastSnapshot();
        return { text: JSON.stringify(this.taskSummary(task), null, 2) };
      }

      case "update_task": {
        const taskRef = asString(args.task_id);
        const targetTask = this.resolveTaskByIdOrCode(taskRef);
        if (!targetTask) {
          return { text: "Task not found", isError: true };
        }
        const taskId = targetTask.id;
        const validStatuses: AgentTaskStatus[] = [
          "queued",
          "running",
          "needs_input",
          "needs_review",
          "done",
          "failed",
        ];
        const requestedStatus =
          typeof args.status === "string" && validStatuses.includes(args.status as AgentTaskStatus)
            ? (args.status as AgentTaskStatus)
            : null;
        let retriedConflictError: string | null = null;
        let landedOrReconciledProjectPath: string | null = null;
        let preservePendingNetworkRecovery = false;
        if (requestedStatus) {
          const hasActiveWorker = this.hasActiveWorkerForTask(targetTask);
          const force = args.force === true;
          if (
            requestedStatus === "done" &&
            targetTask.status !== "running" &&
            !hasActiveWorker &&
            requiresLandBeforeDone(targetTask)
          ) {
            const preDone = this.reconcileAndRetryTaskBeforeDone(taskId, { force });
            retriedConflictError = preDone.retriedConflictError;
            landedOrReconciledProjectPath = preDone.landedOrReconciledProjectPath;
          }
          const latestTarget = this.tasks.find((t) => t.id === taskId) ?? targetTask;
          const validation = validateManualTaskStatusTransition({
            currentStatus: latestTarget.status,
            nextStatus: requestedStatus,
            hasActiveWorker,
            worktreePath: latestTarget.worktreePath,
            worktreeBranch: latestTarget.worktreeBranch,
            landStatus: latestTarget.landStatus,
            force,
          });
          if (!validation.ok) {
            return {
              text: retriedConflictError ?? validation.error ?? RUNNING_TASK_DONE_BLOCKED_REASON,
              isError: true,
            };
          }
          ({ preservePendingNetworkRecovery } = this.applyManualStatusChangeSideEffects(
            taskId,
            latestTarget,
            requestedStatus,
          ));
        }
        this.updateTask(taskId, (t) => {
          if (typeof args.title === "string") t.title = args.title;
          if (typeof args.summary === "string") t.summary = args.summary;
          if (typeof args.current_step === "string") t.currentStep = args.current_step;
          if (typeof args.preview_url === "string") t.previewURL = args.preview_url;
          if (requestedStatus) {
            t.status = requestedStatus;
            if (!preservePendingNetworkRecovery) {
              t.autoResumeOnStartup = false;
              t.pendingUnsentPrompt = null;
            }
            if (requestedStatus !== "needs_input") {
              t.pendingUserAction = null;
              this.pendingUserActionTaskIds.delete(taskId);
            }
          }
          t.updatedAt = new Date().toISOString();
        });
        const updated = this.tasks.find((t) => t.id === taskId)!;
        this.recordMcpMentionAssociation(
          "update_task",
          args,
          createTaskMentionRef(updated, this.projects),
          context,
        );
        this.persist();
        this.broadcastSnapshot();
        if (landedOrReconciledProjectPath) {
          await this.reconcileProjectUnlandedTasks(landedOrReconciledProjectPath, {
            excludeTaskId: taskId,
            retryErroredAutoLand: true,
          });
        }
        return { text: JSON.stringify(this.taskSummary(updated), null, 2) };
      }

      case "sync_task_land_status": {
        const taskRef = asString(args.task_id);
        const retryLandArg = typeof args.retry_land === "boolean" ? args.retry_land : undefined;
        if (taskRef) {
          const targetTask = this.resolveTaskByIdOrCode(taskRef);
          if (!targetTask) {
            return { text: "Task not found", isError: true };
          }
          const syncRes = this.syncTaskLandStatus(targetTask.id, {
            ...(retryLandArg !== undefined ? { retryLandIfClean: retryLandArg } : {}),
            skipSiblingCascade: true,
          });
          const latest = this.tasks.find((t) => t.id === targetTask.id) ?? targetTask;
          if (syncRes.ok && syncRes.reason === "retried_land" && latest.projectPath) {
            await this.reconcileProjectUnlandedTasks(latest.projectPath, {
              excludeTaskId: latest.id,
              retryErroredAutoLand: true,
            });
          }
          this.recordMcpMentionAssociation(
            "sync_task_land_status",
            args,
            createTaskMentionRef(latest, this.projects),
            context,
          );
          return {
            text: JSON.stringify(
              {
                ...syncRes,
                task: this.taskSummary(latest),
              },
              null,
              2,
            ),
            isError: !syncRes.ok,
          };
        }

        const projQuery = asString(args.project_name) ?? asString(args.project_path);
        if (projQuery) {
          const matchedProject = this.findProject(projQuery);
          const targetPath = matchedProject?.path ?? canonicalDirectory(projQuery);
          if (!targetPath) {
            return { text: `Project not found: ${projQuery}`, isError: true };
          }
          const batchRes = await this.reconcileProjectUnlandedTasks(targetPath, {
            retryErroredAutoLand: retryLandArg !== false,
            allowUnlandedRetry: retryLandArg === true,
            forceRetryAutoLand: retryLandArg === true,
          });
          if (matchedProject) {
            this.recordMcpMentionAssociation(
              "sync_task_land_status",
              args,
              createProjectMentionRef(matchedProject),
              context,
            );
          }
          const updatedTasks = batchRes.updatedTaskIds
            .map((id) => this.tasks.find((t) => t.id === id))
            .filter((t): t is AgentTask => Boolean(t))
            .map((t) => this.taskSummary(t));
          return {
            text: JSON.stringify(
              {
                ok: true,
                scope: matchedProject?.name ?? targetPath,
                reconciled_count: batchRes.reconciledCount,
                retried_land_count: batchRes.retriedLandCount,
                updated_tasks: updatedTasks,
              },
              null,
              2,
            ),
          };
        }

        const allRes = await this.reconcileAllProjectsUnlandedTasks({
          retryErroredAutoLand: retryLandArg !== false,
          allowUnlandedRetry: retryLandArg === true,
          forceRetryAutoLand: retryLandArg === true,
        });
        const updatedTasks = allRes.updatedTaskIds
          .map((id) => this.tasks.find((t) => t.id === id))
          .filter((t): t is AgentTask => Boolean(t))
          .map((t) => this.taskSummary(t));
        return {
          text: JSON.stringify(
            {
              ok: true,
              scope: "all",
              reconciled_count: allRes.reconciledCount,
              retried_land_count: allRes.retriedLandCount,
              updated_tasks: updatedTasks,
            },
            null,
            2,
          ),
        };
      }

      case "land_task": {
        const taskRef = asString(args.task_id);
        const targetTask = this.resolveTaskByIdOrCode(taskRef);
        if (!targetTask) {
          return { text: "Task not found", isError: true };
        }
        const landRes = await this.landTask(targetTask.id, {
          createPr: args.create_pr === true,
          overrideReviewBlocker: args.override_review_blocker === true,
        });
        const latest = this.tasks.find((t) => t.id === targetTask.id) ?? targetTask;
        this.recordMcpMentionAssociation(
          "land_task",
          args,
          createTaskMentionRef(latest, this.projects),
          context,
        );
        return {
          text: JSON.stringify(
            {
              ...landRes,
              task: this.taskSummary(latest),
            },
            null,
            2,
          ),
          isError: !landRes.ok,
        };
      }

      case "review_task": {
        const taskRef = asString(args.task_id);
        const targetTask = this.resolveTaskByIdOrCode(taskRef);
        if (!targetTask) {
          return { text: "Task not found", isError: true };
        }
        const provArg = asString(args.provider);
        const modeArg = asString(args.mode);
        const res = await this.runTaskReview(targetTask.id, {
          ...(provArg === "codex" || provArg === "agy" || provArg === "claude"
            ? { provider: provArg }
            : {}),
          ...(asString(args.model) ? { model: asString(args.model) } : {}),
          ...(asString(args.effort) ? { effort: asString(args.effort) } : {}),
          ...(modeArg === "auto" || modeArg === "verify_only" || modeArg === "read_only"
            ? { mode: modeArg }
            : {}),
          ...(typeof args.verify_ui === "boolean" ? { verifyUi: args.verify_ui } : {}),
          ...(asString(args.focus) ? { focus: asString(args.focus) } : {}),
          ...(typeof args.auto_fix === "boolean" ? { autoFix: args.auto_fix } : {}),
          trigger: "manual_mcp",
        });
        this.recordMcpMentionAssociation(
          "review_task",
          args,
          createTaskMentionRef(targetTask, this.projects),
          context,
        );
        return {
          text: JSON.stringify(
            {
              ...res,
              task_id: targetTask.id,
              task_code: formatTaskCode(targetTask.taskNumber),
              status: res.ok ? "running" : "error",
            },
            null,
            2,
          ),
          isError: !res.ok,
        };
      }

      case "get_task_review": {
        const taskRef = asString(args.task_id);
        const targetTask = this.resolveTaskByIdOrCode(taskRef);
        if (!targetTask) {
          return { text: "Task not found", isError: true };
        }
        const roundArg =
          typeof args.round === "number" && Number.isInteger(args.round) ? args.round : undefined;
        const detail = this.getTaskReviewDetail(targetTask.id, roundArg);
        this.recordMcpMentionAssociation(
          "get_task_review",
          args,
          createTaskMentionRef(targetTask, this.projects),
          context,
        );
        return {
          text: JSON.stringify(
            {
              ok: true,
              task_id: targetTask.id,
              task_code: formatTaskCode(targetTask.taskNumber),
              review_summary: targetTask.reviewSummary ?? null,
              round: detail,
            },
            null,
            2,
          ),
        };
      }

      case "apply_review_fixes": {
        const taskRef = asString(args.task_id);
        const targetTask = this.resolveTaskByIdOrCode(taskRef);
        if (!targetTask) {
          return { text: "Task not found", isError: true };
        }
        const findingIds = Array.isArray(args.finding_ids)
          ? args.finding_ids.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
          : undefined;
        const res = await this.applyReviewFixes(targetTask.id, {
          findingIds,
          extraInstruction: asString(args.extra_instruction) ?? null,
        });
        this.recordMcpMentionAssociation(
          "apply_review_fixes",
          args,
          createTaskMentionRef(targetTask, this.projects),
          context,
        );
        return {
          text: JSON.stringify(
            {
              ...res,
              task_id: targetTask.id,
              task_code: formatTaskCode(targetTask.taskNumber),
            },
            null,
            2,
          ),
          isError: !res.ok,
        };
      }

      case "dismiss_review_finding": {
        const taskRef = asString(args.task_id);
        const findingId = asString(args.finding_id);
        const targetTask = this.resolveTaskByIdOrCode(taskRef);
        if (!targetTask || !findingId) {
          return { text: "Task or finding_id not found", isError: true };
        }
        const res = this.dismissReviewFinding(
          targetTask.id,
          findingId,
          asString(args.reason) ?? undefined,
        );
        const latest = this.tasks.find((t) => t.id === targetTask.id) ?? targetTask;
        return {
          text: JSON.stringify(
            {
              ...res,
              task_id: targetTask.id,
              review_summary: latest.reviewSummary ?? null,
            },
            null,
            2,
          ),
          isError: !res.ok,
        };
      }

      case "start_worker": {
        const prompt = asString(args.prompt);
        if (!prompt) return { text: "Missing prompt", isError: true };
        const existingTaskId = asString(args.task_id);
        let task = this.resolveTaskByIdOrCode(existingTaskId);

        const projQuery = asString(args.project_name) ?? asString(args.project_path);
        let project = projQuery ? this.findProject(projQuery) : null;
        if (!project && asString(args.project_path)) {
          project = this.registerProject(asString(args.project_path)!, asString(args.project_name) ?? undefined);
        }
        if (!project && task?.projectId) {
          project = this.projects.find((p) => p.id === task?.projectId) ?? null;
        }
        if (!project && task?.projectPath) {
          project = this.registerProject(task.projectPath, task.projectName);
        }
        if (!project) {
          return {
            text: "Project not found. Register a project first or pass a valid project_name / project_path.",
            isError: true,
          };
        }

        const rawProvider = asString(args.provider);
        const chosenProvider: AgentProvider =
          rawProvider === "codex" || rawProvider === "agy" || rawProvider === "claude"
            ? rawProvider
            : this.workerProvider;

        const rawEffectiveModel =
          asString(args.model) ??
          (chosenProvider === this.workerProvider
            ? this.workerModel
            : chosenProvider === "agy"
              ? strongestAgyModel(this.providers.agy.models)
              : this.providers[chosenProvider].models[0]?.model ?? null);
        const effectiveModel =
          chosenProvider === "agy"
            ? this.resolveEffectiveAgyWorkerModel(rawEffectiveModel)
            : rawEffectiveModel;
        const effectiveEffort =
          chosenProvider === this.workerProvider ? this.workerEffort : null;

        const now = new Date().toISOString();
        if (!task) {
          task = {
            id: crypto.randomUUID(),
            taskNumber: this.allocateTaskNumber(),
            title: asString(args.title) ?? prompt.slice(0, 48),
            summary: asString(args.summary) ?? "",
            projectId: project.id,
            projectName: project.name,
            projectPath: project.path,
            status: "running",
            provider: chosenProvider,
            autoResumeOnStartup: false,
            workerPrompt: prompt,
            lastWorkerPrompt: prompt,
            workerModel: effectiveModel,
            workerEffort: effectiveEffort,
            currentStep: `${this.providers[chosenProvider].label} ワーカー起動中...`,
            workerThreadId: null,
            activeTurnId: null,
            previewURL: null,
            latestOutput: "",
            activities: [],
            createdAt: now,
            updatedAt: now,
          };
          this.tasks = [task, ...this.tasks];
        } else {
          this.pendingAutoResumeTaskIds = this.pendingAutoResumeTaskIds.filter(
            (id) => id !== task!.id,
          );
          this.cancelPendingNetworkRecovery(task.id, { resetAttempts: true });
          this.pendingUserActionTaskIds.delete(task.id);
          this.updateTask(task.id, (t) => {
            t.projectId = project!.id;
            t.projectName = project!.name;
            t.projectPath = project!.path;
            t.provider = chosenProvider;
            t.status = "running";
            t.pendingUserAction = null;
            t.pendingUnsentPrompt = null;
            t.autoResumeOnStartup = false;
            t.workerPrompt = prompt;
            t.lastWorkerPrompt = prompt;
            t.workerModel = effectiveModel;
            t.workerEffort = effectiveEffort;
            t.currentStep = `${this.providers[chosenProvider].label} ワーカー起動中...`;
            t.updatedAt = now;
          });
        }

        const startedTask = this.tasks.find((t) => t.id === task!.id) ?? task;
        this.recordMcpMentionAssociation(
          "start_worker",
          args,
          createTaskMentionRef(startedTask, this.projects),
          context,
        );

        const wt = this.provisionWorktreeForTask(task.id, project);
        if (!wt.ok) {
          const failedTask = this.tasks.find((t) => t.id === task!.id) ?? task;
          const errorMsg =
            wt.error ?? "Git Worktree の作成に失敗したためワーカー起動を中止しました。";
          this.appendTaskEventMessage(
            failedTask,
            wt.reason === "permission_denied"
              ? "アクセス権限エラーのためワーカー起動を中止"
              : "Worktree 作成失敗のためワーカー起動を中止",
            errorMsg,
            "failed",
          );
          this.persist();
          this.broadcastSnapshot();
          return {
            text: JSON.stringify(
              {
                ok: false,
                status: "error",
                code: wt.reason ?? "worktree_provision_failed",
                error: errorMsg,
                task: this.taskSummary(failedTask),
              },
              null,
              2,
            ),
            isError: true,
          };
        }
        const workerCwd = wt.cwd;
        const hasWorkerMcp = Boolean(this.mcpServer?.getWorkerUrl());
        const canUseSubagents = this.subagentGuardrails.enabled && hasWorkerMcp;
        const startWorkerCodexGen =
          chosenProvider === "codex" ? this.bumpCliWorkerGeneration(task.id) : null;
        const codexWorkerToken =
          chosenProvider === "codex" && hasWorkerMcp && startWorkerCodexGen !== null
            ? this.subagentManager.issueWorkerToken({
                taskId: task.id,
                generation: startWorkerCodexGen,
                cwd: workerCwd,
                projectName: project.name,
                provider: "codex",
                model: effectiveModel,
                effort: effectiveEffort,
              }).token
            : null;
        const workerInstructions = buildWorkerDeveloperInstructions({
          projectName: project.name,
          cwd: workerCwd,
          projectPath: project.path,
          worktreeBranch: wt.worktreeBranch,
          preferredLanguage: this.preferredLanguage,
          workerChatProtocol: {
            enabled: true,
            workerToken: codexWorkerToken,
            provider: chosenProvider,
          },
          ...(canUseSubagents
            ? {
                subagentProtocol: {
                  enabled: true,
                  workerToken: codexWorkerToken,
                  provider: chosenProvider,
                },
              }
            : {}),
        });

        if (chosenProvider === "agy" || chosenProvider === "claude") {
          this.launchCliProjectWorker({
            taskId: task.id,
            provider: chosenProvider,
            project,
            cwd: workerCwd,
            worktreeBranch: wt.worktreeBranch,
            prompt,
            workerInstructions,
            model: effectiveModel,
            effort: effectiveEffort,
            resumeSessionId: null,
          });
          const latest = this.tasks.find((t) => t.id === task!.id)!;
          return { text: JSON.stringify({ status: "started", provider: chosenProvider, task: this.taskSummary(latest) }, null, 2) };
        }

        let threadId: string | null = null;
        let turnId: string | null = null;
        let boundStartThreadId: string | null = null;
        let turnDispatchStarted = false;
        let codexLaunchError: unknown = null;
        if (startWorkerCodexGen !== null) {
          this.codexInFlightTurnStartTasks.set(task.id, startWorkerCodexGen);
        }
        this.codexWorkerStartingCount += 1;
        try {
          await this.ensureCodexWorkerConnected();
          if (!this.workerClient.isConnected()) {
            throw new Error("Codex Worker network connection unavailable (ECONNRESET)");
          }
          threadId = await this.workerClient.startThread({
            cwd: workerCwd,
            model: effectiveModel,
            developerInstructions: workerInstructions,
          });
          this.loadedCodexWorkerThreadIds.add(threadId);
          if (startWorkerCodexGen !== null) {
            boundStartThreadId = threadId;
            this.bindCodexPendingThread(threadId, task.id, startWorkerCodexGen);
          }
          turnDispatchStarted = true;
          turnId = await this.workerClient.startTurn({
            threadId,
            text: prompt,
            model: effectiveModel,
            effort: effectiveEffort,
          });
        } catch (err) {
          codexLaunchError = err;
        } finally {
          this.codexWorkerStartingCount = Math.max(0, this.codexWorkerStartingCount - 1);
          if (startWorkerCodexGen !== null) {
            if (this.codexInFlightTurnStartTasks.get(task.id) === startWorkerCodexGen) {
              this.codexInFlightTurnStartTasks.delete(task.id);
            }
            this.releaseCodexPendingThread(boundStartThreadId, task.id, startWorkerCodexGen);
          }
        }

        if (codexLaunchError !== null) {
          const errMsg =
            codexLaunchError instanceof Error ? codexLaunchError.message : String(codexLaunchError);
          if (
            this.isShuttingDown ||
            (startWorkerCodexGen !== null &&
              !this.isCurrentCliWorkerGeneration(task.id, startWorkerCodexGen)) ||
            !this.tasks.some((t) => t.id === task!.id)
          ) {
            const latest = this.tasks.find((t) => t.id === task!.id);
            return {
              text: JSON.stringify(
                { status: "cancelled", provider: "codex", ...(latest ? { task: this.taskSummary(latest) } : {}) },
                null,
                2,
              ),
            };
          }

          const latestAfterErr = this.tasks.find((t) => t.id === task!.id);
          if (
            this.pendingNetworkRecoveryTasks.has(task.id) ||
            Boolean(latestAfterErr?.activeTurnId) ||
            (latestAfterErr && latestAfterErr.status !== "running")
          ) {
            if (threadId && latestAfterErr && !latestAfterErr.workerThreadId) {
              this.updateTask(task.id, (t) => {
                t.workerThreadId = threadId;
              });
              this.persist();
              this.broadcastSnapshot();
            }
            const latest = this.tasks.find((t) => t.id === task!.id)!;
            return {
              text: JSON.stringify(
                {
                  status: this.pendingNetworkRecoveryTasks.has(task.id)
                    ? "recovering_network"
                    : "started",
                  provider: "codex",
                  task: this.taskSummary(latest),
                },
                null,
                2,
              ),
            };
          }

          // When failure occurred BEFORE turn/start was dispatched (connect / thread/start),
          // prompt delivery is guaranteed not to have happened yet — schedule automatic network
          // recovery for transient network errors while preserving the original prompt.
          if (!turnDispatchStarted) {
            const transientMatch = detectTransientNetworkError({
              ok: false,
              errorMessage: errMsg,
              provider: "codex",
            });
            if (
              transientMatch.isTransient &&
              this.handleTransientWorkerNetworkError(task.id, {
                provider: "codex",
                reason: transientMatch.reason ?? errMsg,
                wasConflictResolveTurn: false,
                unsentPrompt: prompt,
                unsentFallbackPrompt: prompt,
                unsentWorkerInstructions: workerInstructions,
                unsentFallbackWorkerInstructions: workerInstructions,
              })
            ) {
              const latest = this.tasks.find((t) => t.id === task!.id)!;
              return {
                text: JSON.stringify(
                  { status: "recovering_network", provider: "codex", task: this.taskSummary(latest) },
                  null,
                  2,
                ),
              };
            }
          }

          // Non-transient launch error or indeterminate turn/start failure: settle cleanly to failed
          // without stranding the task in running ("Codex ワーカー起動中...") or duplicating turn/start.
          const locale = this.getUiLocale();
          const failNow = new Date().toISOString();
          let failedTask: AgentTask | undefined;
          this.updateTask(task.id, (tTask) => {
            if (tTask.lastSucceededFinalReport === undefined) {
              tTask.lastSucceededFinalReport = null;
            }
            if (threadId && !tTask.workerThreadId) {
              tTask.workerThreadId = threadId;
            }
            tTask.status = "failed";
            tTask.activeTurnId = null;
            tTask.autoResumeOnStartup = false;
            tTask.pendingUnsentPrompt = null;
            tTask.currentStep = errMsg || t(locale, "taskStep.failed");
            appendTaskActivity(tTask.activities, {
              id: crypto.randomUUID(),
              kind: "error",
              title: turnDispatchStarted
                ? "Codex ターン開始の結果が不明のため停止"
                : "Codex ワーカー起動に失敗",
              detail: errMsg,
              timestamp: failNow,
            });
            tTask.updatedAt = failNow;
            failedTask = tTask;
          });
          if (failedTask) {
            this.appendTaskEventMessage(
              failedTask,
              t(locale, "taskEvent.failed"),
              errMsg || t(locale, "taskEvent.noOutput"),
              "failed",
            );
          }
          this.persist();
          this.broadcastSnapshot();
          const latest = failedTask ?? this.tasks.find((t) => t.id === task!.id)!;
          return {
            text: JSON.stringify(
              { ok: false, status: "error", error: errMsg, task: this.taskSummary(latest) },
              null,
              2,
            ),
            isError: true,
          };
        }

        if (!threadId || !turnId) {
          return { text: "Failed to start Codex worker turn", isError: true };
        }

        // If the turn already finished (including scheduling a network recovery retry) or was
        // handed off to manual steering before startTurn's continuation ran, preserve its state.
        if (
          this.completedCodexWorkerTurnIds.has(turnId) ||
          this.steeredCodexWorkerTurnIds.has(turnId)
        ) {
          this.updateTask(task.id, (t) => {
            t.workerThreadId = threadId;
            t.provider = "codex";
            appendTaskActivity(t.activities, {
              id: crypto.randomUUID(),
              kind: "system",
              title: wt.worktreeBranch
                ? `Codex worker started in ${project!.name} (${wt.worktreeBranch})`
                : `Codex worker started in ${project!.name}`,
              detail: prompt.slice(0, 300),
              timestamp: new Date().toISOString(),
            });
            t.updatedAt = new Date().toISOString();
          });
          this.persist();
          this.broadcastSnapshot();
          const latest = this.tasks.find((t) => t.id === task!.id)!;
          return { text: JSON.stringify({ status: "started", provider: "codex", task: this.taskSummary(latest) }, null, 2) };
        }

        if (
          this.isShuttingDown ||
          (startWorkerCodexGen !== null &&
            !this.isCurrentCliWorkerGeneration(task.id, startWorkerCodexGen)) ||
          !this.tasks.some((t) => t.id === task!.id)
        ) {
          const alreadyCancelled = this.cancelledCodexWorkerTurnIds.has(turnId);
          this.markCancelledCodexWorkerTurn(turnId);
          this.clearCancelledCodexActiveTurn(task.id, turnId);
          if (!alreadyCancelled) {
            await this.workerClient.interruptTurn(threadId, turnId).catch(() => {});
          }
          const latest = this.tasks.find((t) => t.id === task!.id);
          return {
            text: JSON.stringify(
              { status: "cancelled", provider: "codex", ...(latest ? { task: this.taskSummary(latest) } : {}) },
              null,
              2,
            ),
          };
        }

        const latestBeforeCommit = this.tasks.find((t) => t.id === task!.id);
        const turnAlreadyStartedEarly = Boolean(
          turnId && latestBeforeCommit?.activeTurnId === turnId,
        );
        if (!turnAlreadyStartedEarly) {
          this.codexWorkerOutputTrackers.set(task.id, {
            collector: new WorkerOutputCollector(),
            activeItemId: null,
          });
        }
        this.updateTask(task.id, (t) => {
          this.preserveLastSucceededFinalReportBeforeTurnMutation(t);
          t.workerThreadId = threadId;
          t.activeTurnId = turnId;
          t.provider = "codex";
          t.status = "running";
          t.autoResumeOnStartup = false;
          if (!turnAlreadyStartedEarly) {
            t.latestOutput = "";
            t.finalReport = null;
            t.progressMessages = [];
            t.currentStep = "作業中...";
          }
          appendTaskActivity(t.activities, {
            id: crypto.randomUUID(),
            kind: "system",
            title: wt.worktreeBranch
              ? `Codex worker started in ${project!.name} (${wt.worktreeBranch})`
              : `Codex worker started in ${project!.name}`,
            detail: prompt.slice(0, 300),
            timestamp: new Date().toISOString(),
          });
          t.updatedAt = new Date().toISOString();
        });
        this.persist();
        this.broadcastSnapshot();
        const latest = this.tasks.find((t) => t.id === task!.id)!;
        return { text: JSON.stringify({ status: "started", provider: "codex", task: this.taskSummary(latest) }, null, 2) };
      }

      case "send_to_worker": {
        const taskId = asString(args.task_id);
        const prompt = asString(args.prompt);
        const res = await this.sendToTaskWorker(taskId ?? "", prompt ?? "");
        if (!res.ok) {
          return { text: res.error ?? "Failed to send to worker", isError: true };
        }
        const linkedTask = this.resolveTaskByIdOrCode(res.taskId ?? taskId);
        if (linkedTask) {
          this.recordMcpMentionAssociation(
            "send_to_worker",
            args,
            createTaskMentionRef(linkedTask, this.projects),
            context,
          );
        }
        return {
          text: JSON.stringify({
            status: res.status,
            provider: res.provider,
            task_id: res.taskId,
            task_code: res.taskCode,
            ...(res.turnId ? { turn_id: res.turnId } : {}),
          }),
        };
      }

      case "stop_worker": {
        const taskId = asString(args.task_id);
        const task = this.resolveTaskByIdOrCode(taskId);
        if (!task) return { text: "Missing task_id", isError: true };
        await this.stopTaskWorker(task.id);
        const latestTask = this.tasks.find((t) => t.id === task.id) ?? task;
        this.recordMcpMentionAssociation(
          "stop_worker",
          args,
          createTaskMentionRef(latestTask, this.projects),
          context,
        );
        return { text: JSON.stringify({ status: "stop_requested", task_id: task.id, task_code: formatTaskCode(task.taskNumber) }) };
      }

      case "get_task_detail": {
        const taskId = asString(args.task_id);
        const task = this.resolveTaskByIdOrCode(taskId);
        if (!task) return { text: "Task not found", isError: true };
        this.recordMcpMentionAssociation(
          "get_task_detail",
          args,
          createTaskMentionRef(task, this.projects),
          context,
        );
        const hydratedTask = this.store.hydrateTaskWithArchive(task);
        const gitDir = resolveTaskWorkingDir(hydratedTask);
        const provider: AgentProvider = hydratedTask.provider ?? "codex";
        const transcriptPath =
          provider === "agy"
            ? resolveAgyTranscriptPath(hydratedTask.workerThreadId, this.agyBrainBaseDir)
            : null;
        const recentTranscriptExcerpt = transcriptPath
          ? readRecentAgyTranscriptExcerpt(transcriptPath)
          : null;
        const resolvedFinalReport = resolveTaskFinalReport(hydratedTask);
        const progressEntries = getTaskProgressMessages(hydratedTask);
        const [gitStatusSummary, gitDiffStat] = gitDir
          ? await Promise.all([getGitStatusSummaryAsync(gitDir), getGitDiffStatAsync(gitDir)])
          : [null, null];
        return {
          text: JSON.stringify(
            {
              task: this.taskSummary(hydratedTask),
              is_worker_active: this.hasActiveWorkerForTask(hydratedTask),
              worker_prompt: truncateTaskText(hydratedTask.workerPrompt, 2000),
              last_worker_prompt: truncateTaskText(hydratedTask.lastWorkerPrompt, 2000),
              worktree_path: gitDir,
              latest_output: (resolvedFinalReport || hydratedTask.latestOutput).slice(-4000),
              final_report: resolvedFinalReport ? resolvedFinalReport.slice(-4000) : null,
              progress_messages: progressEntries.slice(-15).map((p) => ({
                text: p.text.slice(0, 600),
                timestamp: p.timestamp,
              })),
              git_status: gitStatusSummary,
              git_diff_stat: gitDiffStat,
              transcript_path: transcriptPath,
              recent_transcript_excerpt: recentTranscriptExcerpt,
              recent_activities: hydratedTask.activities.slice(-20),
              review_summary: hydratedTask.reviewSummary ?? null,
              ...(hydratedTask.subagents && hydratedTask.subagents.length > 0
                ? {
                    subagent_summary: hydratedTask.subagentSummary ?? null,
                    subagents: hydratedTask.subagents.map((s) => ({
                      id: s.id,
                      role: s.role,
                      title: s.title,
                      status: s.status,
                      provider: s.provider,
                      model: s.model,
                      current_step: s.currentStep,
                      owned_paths: s.ownedPaths,
                      changed_files: s.changedFiles,
                      violation_paths: s.violationPaths ?? [],
                      error_message: s.errorMessage ?? null,
                      started_at: s.startedAt ?? null,
                      finished_at: s.finishedAt ?? null,
                    })),
                  }
                : {}),
            },
            null,
            2,
          ),
        };
      }

      // --- Real Chromium CDP Browser Automation ---
      case "browser_open": {
        const url = asString(args.url);
        if (!url) return { text: "Missing url", isError: true };
        const taskId = asString(args.task_id);
        const linkedTask = this.resolveTaskByIdOrCode(taskId);
        const linkedProjectId = linkedTask
          ? (linkedTask.projectId ??
              this.projects.find(
                (p) => p.name.toLowerCase() === linkedTask.projectName.toLowerCase(),
              )?.id ??
              null)
          : undefined;
        this.showBrowserPane = true;
        const opened = await this.browser.navigate(url, args.new_tab === true, linkedProjectId);
        if (linkedTask) {
          this.updateTask(linkedTask.id, (t) => {
            t.previewURL = opened;
          });
          const latestLinked = this.tasks.find((t) => t.id === linkedTask.id) ?? linkedTask;
          this.recordMcpMentionAssociation(
            "browser_open",
            args,
            createTaskMentionRef(latestLinked, this.projects),
            context,
          );
        }
        this.schedulePersist();
        this.broadcastSnapshot();
        return { text: JSON.stringify({ opened, new_tab: args.new_tab === true }) };
      }

      case "browser_snapshot": {
        const snap = await this.browser.agentSnapshot();
        return { text: JSON.stringify(snap, null, 2) };
      }

      case "browser_click": {
        const target = asString(args.target);
        if (!target) return { text: "Missing target", isError: true };
        const res = await this.browser.agentClick(target);
        return { text: JSON.stringify(res) };
      }

      case "browser_type": {
        const target = asString(args.target);
        const text = asString(args.text);
        if (!target || text === null) return { text: "Missing target or text", isError: true };
        try {
          const res = await this.browser.agentType(
            target,
            text,
            args.clear !== false,
            args.submit === true,
          );
          return { text: JSON.stringify(res) };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          return { text: JSON.stringify({ ok: false, error: msg }), isError: true };
        }
      }

      case "list_credentials": {
        const listed = this.credentialStore.listForAgent();
        const rawQuery = (asString(args.query) ?? "").trim().toLowerCase();
        const rawDomain = (asString(args.domain) ?? "").trim();
        const probeUrl = rawDomain
          ? /^https?:\/\//i.test(rawDomain)
            ? rawDomain
            : `https://${rawDomain}`
          : null;

        let filtered = listed.credentials;
        if (rawQuery) {
          filtered = filtered.filter(
            (c) =>
              c.key.toLowerCase().includes(rawQuery) ||
              c.ref.toLowerCase().includes(rawQuery) ||
              c.label.toLowerCase().includes(rawQuery) ||
              c.memo.toLowerCase().includes(rawQuery) ||
              c.allowed_domains.some((d) => d.toLowerCase().includes(rawQuery)),
          );
        }
        if (probeUrl) {
          filtered = filtered.filter(
            (c) => evaluateCredentialDomainAccess(c.allowed_domains, probeUrl).allowed,
          );
        }

        const listedPasskeys = this.passkeyStore.listForAgent({
          query: rawQuery || undefined,
          domainUrl: probeUrl || undefined,
          recordAudit: false,
        });

        return {
          text: JSON.stringify(
            {
              encryption_available: listed.status.encryptionAvailable,
              backend: listed.status.backend,
              count: filtered.length,
              total_count: listed.credentials.length,
              credentials: filtered,
              passkey_auto_respond_enabled: listedPasskeys.status.autoRespondEnabled,
              passkey_effective_enabled: listedPasskeys.status.effectiveEnabled,
              passkey_count: listedPasskeys.passkeys.length,
              passkey_total_count: listedPasskeys.totalCount,
              passkeys: listedPasskeys.passkeys,
            },
            null,
            2,
          ),
        };
      }

      case "browser_press_key": {
        const key = asString(args.key);
        if (!key) return { text: "Missing key", isError: true };
        const res = await this.browser.agentPressKey(key);
        return { text: JSON.stringify(res) };
      }

      case "browser_scroll": {
        const deltaY = typeof args.delta_y === "number" ? args.delta_y : 500;
        const res = await this.browser.agentScroll(deltaY);
        return { text: JSON.stringify(res) };
      }

      case "browser_screenshot": {
        const att = await this.browser.captureViewportAttachment();
        if (!att) return { text: "No active page to screenshot", isError: true };
        return {
          text: JSON.stringify({
            image_path: att.imagePath,
            url: att.url,
            label: att.label,
          }),
        };
      }

      case "browser_console_errors": {
        const diag = this.browser.getDiagnostics();
        return { text: JSON.stringify(diag, null, 2) };
      }

      case "get_settings":
        return handleGetSettingsMcpOp(args, this.buildSettingsOpsContext());

      case "update_settings":
        return applyUpdateSettingsOp(args, this.buildSettingsOpsContext());

      case "get_desktop_pet_status":
        return handleGetDesktopPetStatusMcpOp(this.buildDesktopPetOpsContext());

      case "control_desktop_pet":
        return handleControlDesktopPetMcpOp(args, this.buildDesktopPetOpsContext());

      case "customize_desktop_pet":
        return handleCustomizeDesktopPetMcpOp(args, this.buildDesktopPetOpsContext());

      case "list_tailnet_nodes":
      case "upsert_tailnet_node":
      case "remove_tailnet_node":
      case "select_tailnet_node":
        return handleTailnetMcpToolCallOp(name, args, this.buildSettingsOpsContext());

      case "upsert_inbox_item":
      case "list_inbox_items":
      case "update_inbox_item":
      case "delete_inbox_item":
        return this.handleInboxMCPToolCall(name, args, context?.jobId ?? null);

      case "list_scheduled_jobs":
        return formatScheduledJobsMcpList(this.scheduledJobs, {
          projects: this.projects,
          includePrompts: args.include_prompts === true || args.includePrompts === true,
          includeTemplates: args.include_templates === true || args.includeTemplates === true,
          preferredLanguage: this.preferredLanguage,
        });

      case "create_scheduled_job":
        return createScheduledJobMcpOp(args, this.buildScheduledJobMcpContext());

      case "update_scheduled_job":
        return updateScheduledJobMcpOp(args, this.buildScheduledJobMcpContext());

      case "delete_scheduled_job":
        return deleteScheduledJobMcpOp(args, this.buildScheduledJobMcpContext());

      case "run_scheduled_job": {
        const jobRef = asString(args.job_id);
        if (!jobRef) {
          return { text: JSON.stringify({ ok: false, error: "Missing job_id" }), isError: true };
        }
        const res = this.runScheduledJobNow(jobRef);
        return {
          text: JSON.stringify(res, null, 2),
          isError: !res.ok,
        };
      }

      case "cancel_scheduled_job":
        return cancelScheduledJobMcpOp(args, this.buildScheduledJobMcpContext());

      default:
        return { text: `Unknown tool: ${name}`, isError: true };
    }
  }

  private buildSettingsOpsContext(): SettingsOpsContext {
    return {
      getProviders: () => this.providers,
      getChatProvider: () => this.chatProvider,
      getWorkerProvider: () => this.workerProvider,
      getChatModel: () => this.chatModel,
      getChatEffort: () => this.chatEffort,
      getWorkerModel: () => this.workerModel,
      getWorkerEffort: () => this.workerEffort,
      setChatProvider: (provider) => this.setChatProvider(provider),
      setWorkerProvider: (provider) => this.setWorkerProvider(provider),
      setChatModel: (model, effort) => this.setChatModel(model, effort),
      setWorkerModel: (model, effort) => this.setWorkerModel(model, effort),
      getPreferredLanguage: () => this.preferredLanguage,
      setPreferredLanguage: (lang) => this.setPreferredLanguage(lang),
      getVoiceReadbackEnabled: () => this.voiceReadbackEnabled,
      setVoiceReadbackEnabled: (enabled) => this.setVoiceReadbackEnabled(enabled),
      getVoiceAutoSend: () => this.voiceAutoSend,
      setVoiceAutoSend: (enabled) => this.setVoiceAutoSend(enabled),
      getDefaultIntegrationMode: () => this.defaultIntegrationMode,
      setDefaultIntegrationMode: (mode) => this.setDefaultIntegrationMode(mode),
      getAutoLandOnComplete: () => this.autoLandOnComplete,
      setAutoLandOnComplete: (enabled) => this.setAutoLandOnComplete(enabled),
      getProjects: () => this.projects,
      findProject: (query) => this.findProject(query) ?? null,
      getEffectiveIntegrationModeForProject: (projectId, projectPath) =>
        this.getEffectiveIntegrationModeForProject(projectId, projectPath),
      setProjectIntegrationMode: (projectId, mode) =>
        this.setProjectIntegrationMode(projectId, mode),
      getSubagentGuardrails: () => this.getSubagentGuardrails(),
      setSubagentGuardrails: (patch) => this.setSubagentGuardrails(patch),
      getCodeReviewConfig: () => this.getCodeReviewConfig(),
      setCodeReviewConfig: (patch) => this.setCodeReviewConfig(patch),
      setProjectReviewConfig: (projectId, config) =>
        this.setProjectReviewConfig(projectId, config),
      getUsageBudgets: () => this.usageBudgets,
      setUsageBudgets: (budgets) => this.setUsageBudgets(budgets),
      getQuotaDisplayMode: () => this.quotaDisplayMode,
      setQuotaDisplayMode: (mode) => this.setQuotaDisplayMode(mode),
      getUsageRecordCount: () => this.usageRecords.length,
      clearUsageRecords: () => this.clearUsageRecords(),
      refreshProviderQuotas: () => this.refreshProviderQuotas(),
      getLayout: () => ({
        showTaskSidebar: this.showTaskSidebar,
        showBrowserPane: this.showBrowserPane,
      }),
      setLayout: (patch) => this.setLayout(patch),
      getRemoteAccessStatus: () => this.getRemoteAccessStatus(),
      setRemoteAccessEnabled: (enabled) => this.setRemoteAccessEnabled(enabled),
      setRemoteAccessPort: (port) => this.setRemoteAccessPort(port),
      regenerateRemoteAccessToken: () => this.regenerateRemoteAccessToken(),
      refreshRemoteAccessStatusAsync: () => this.refreshRemoteAccessStatusAsync(),
      getTailnetState: () => this.getTailnetState(),
      upsertTailnetNode: (input) => this.upsertTailnetNode(input),
      removeTailnetNode: (nodeId) => this.removeTailnetNode(nodeId),
      selectTailnetNode: (nodeId) => this.selectTailnetNode(nodeId),
      checkTailnetNodeHealth: (nodeId) => this.checkTailnetNodeHealth(nodeId),
      checkAllTailnetNodesHealth: () => this.checkAllTailnetNodesHealth(),
      discoverTailnetPeersAsync: () => this.discoverTailnetPeersAsync(),
      getAppUpdater: () => this.getAppUpdaterAdapter(),
      getDesktopPetState: () => this.getDesktopPetState(),
      setDesktopPetEnabled: (enabled) => this.setDesktopPetEnabled(enabled),
      setDesktopPetStopOnQuit: (stopOnQuit) => this.setDesktopPetStopOnQuit(stopOnQuit),
      updateDesktopPetPreferences: (patch) => this.updateDesktopPetPreferences(patch),
    };
  }

  private buildScheduledJobMcpContext(): ScheduledJobMcpContext {
    return {
      getJobs: () => this.scheduledJobs,
      getProjects: () => this.projects,
      findProject: (query) => this.findProject(query) ?? null,
      getProviders: () => this.providers,
      getPreferredLanguage: () => this.preferredLanguage,
      upsertScheduledJob: (input) => this.upsertScheduledJob(input),
      deleteScheduledJob: (jobId) => this.deleteScheduledJob(jobId),
      cancelScheduledJob: (jobId) => this.cancelScheduledJob(jobId),
    };
  }

  // MARK: - Generic Inbox & Scheduled Agent Jobs

  private handleInboxMCPToolCall(
    name: string,
    args: Record<string, unknown>,
    contextJobId: string | null,
  ): MCPToolResult {
    return handleInboxMcpToolCallOp(name, args, contextJobId, {
      getProjects: () => this.projects,
      findProject: (query) => this.findProject(query),
      getInboxItems: () => this.inboxItems,
      upsertInboxItem: (input) => this.upsertInboxItem(input),
      listInboxItems: (filter) => this.listInboxItems(filter),
      updateInboxItem: (ref, patch) => this.updateInboxItem(ref, patch),
      deleteInboxItem: (ref) => this.deleteInboxItem(ref),
      onJobItemUpserted: (scheduledJobId) => {
        if (this.jobRunUpsertCounts.has(scheduledJobId)) {
          this.jobRunUpsertCounts.set(
            scheduledJobId,
            (this.jobRunUpsertCounts.get(scheduledJobId) ?? 0) + 1,
          );
        }
      },
    });
  }

  public listInboxItems(filter?: InboxFilterCriteria): InboxItem[] {
    return listInboxItemsOp(this.inboxItems, filter);
  }

  public upsertInboxItem(input: UpsertInboxItemInput): UpsertInboxItemResult {
    const { result, nextItems, mutated } = upsertInboxItemOp(this.inboxItems, input, {
      nowIso: new Date(this.now()).toISOString(),
      generateId: () => crypto.randomUUID(),
    });
    if (mutated) {
      this.inboxItems = nextItems;
      this.persist();
      this.broadcastSnapshot();
    }
    return result;
  }

  public updateInboxItem(
    itemIdOrSourceKey: string,
    patch: UpdateInboxItemPatch,
  ): UpsertInboxItemResult {
    const { result, nextItems, mutated } = updateInboxItemOp(
      this.inboxItems,
      itemIdOrSourceKey,
      patch,
      new Date(this.now()).toISOString(),
    );
    if (mutated) {
      this.inboxItems = nextItems;
      this.persist();
      this.broadcastSnapshot();
    }
    return result;
  }

  public deleteInboxItem(itemIdOrSourceKey: string): { ok: boolean; error?: string } {
    const { result, nextItems, mutated } = deleteInboxItemOp(this.inboxItems, itemIdOrSourceKey);
    if (mutated) {
      this.inboxItems = nextItems;
      this.persist();
      this.broadcastSnapshot();
    }
    return result;
  }

  /**
   * One-click conversion of an Inbox item into an AgentTask (and immediate background Worker run by default).
   * Supports both a registered project (isolated git worktree) and a General/no-project workspace so
   * non-code Inbox items (e.g. replying to external messages or drafting docs) can also be executed immediately.
   */
  public async convertInboxItemToTask(
    itemId: string,
    options?: ConvertInboxItemToTaskOptions,
  ): Promise<ConvertInboxItemToTaskResult> {
    const item = this.inboxItems.find((it) => it.id === itemId || it.sourceKey === itemId);
    if (!item) {
      return { ok: false, error: "Inbox item not found" };
    }

    const project = resolveInboxItemProject(
      item,
      this.projects,
      (q) => this.findProject(q),
      options?.projectId,
    );

    const prompt = buildInboxTaskWorkerPrompt(item, options?.prompt);
    const shouldStartWorker = options?.startWorker !== false;
    const nowIso = new Date(this.now()).toISOString();

    if (!shouldStartWorker) {
      const task = buildInboxQueuedTask({
        id: crypto.randomUUID(),
        taskNumber: this.allocateTaskNumber(),
        item,
        project,
        prompt,
        nowIso,
      });
      this.tasks = [task, ...this.tasks];
      const updated = this.updateInboxItem(item.id, {
        status: "converted",
        relatedTaskId: task.id,
      });
      return {
        ok: true,
        taskId: task.id,
        taskNumber: task.taskNumber,
        item: updated.item,
      };
    }

    const chosenProvider: AgentProvider =
      options?.provider === "codex" ||
      options?.provider === "agy" ||
      options?.provider === "claude"
        ? options.provider
        : this.workerProvider;

    const rawEffectiveModel =
      options?.model ??
      (chosenProvider === this.workerProvider
        ? this.workerModel
        : chosenProvider === "agy"
          ? strongestAgyModel(this.providers.agy.models)
          : this.providers[chosenProvider].models[0]?.model ?? null);
    const effectiveModel =
      chosenProvider === "agy"
        ? this.resolveEffectiveAgyWorkerModel(rawEffectiveModel)
        : rawEffectiveModel;
    const effectiveEffort =
      chosenProvider === this.workerProvider ? this.workerEffort : null;

    const generalWorkspaceDir = path.join(this.store.baseDir, "inbox-workspace");
    if (!project) {
      fs.mkdirSync(generalWorkspaceDir, { recursive: true });
    }
    const targetProject: Project = project ?? {
      id: "general-inbox",
      name: "General",
      path: generalWorkspaceDir,
      colorHex: "#6366F1",
      gitBranch: null,
      addedAt: nowIso,
    };

    const task = buildInboxRunningTask({
      id: crypto.randomUUID(),
      taskNumber: this.allocateTaskNumber(),
      item,
      project,
      targetProjectName: targetProject.name,
      provider: chosenProvider,
      providerLabel: this.providers[chosenProvider].label,
      model: effectiveModel,
      effort: effectiveEffort,
      prompt,
      nowIso,
    });
    this.tasks = [task, ...this.tasks];

    const wt = project
      ? this.provisionWorktreeForTask(task.id, project)
      : {
          ok: true as const,
          cwd: generalWorkspaceDir,
          created: false,
          worktreePath: null,
          worktreeBranch: null,
        };
    if (!wt.ok) {
      const errorMsg =
        wt.error ?? "Git Worktree の作成に失敗したためワーカー起動を中止しました。";
      return { ok: false, taskId: task.id, taskNumber: task.taskNumber, error: errorMsg };
    }
    const workerCwd = wt.cwd;
    const hasWorkerMcp = Boolean(this.mcpServer?.getWorkerUrl());
    const canUseSubagents = this.subagentGuardrails.enabled && hasWorkerMcp;
    const inboxCodexGen =
      chosenProvider === "codex" ? this.bumpCliWorkerGeneration(task.id) : null;
    const codexWorkerToken =
      chosenProvider === "codex" && hasWorkerMcp && inboxCodexGen !== null
        ? this.subagentManager.issueWorkerToken({
            taskId: task.id,
            generation: inboxCodexGen,
            cwd: workerCwd,
            projectName: targetProject.name,
            provider: "codex",
            model: effectiveModel,
            effort: effectiveEffort,
          }).token
        : null;
    const workerInstructions = buildWorkerDeveloperInstructions({
      projectName: targetProject.name,
      cwd: workerCwd,
      projectPath: project?.path ?? null,
      worktreeBranch: wt.worktreeBranch,
      preferredLanguage: this.preferredLanguage,
      workerChatProtocol: {
        enabled: true,
        workerToken: codexWorkerToken,
        provider: chosenProvider,
      },
      ...(canUseSubagents
        ? {
            subagentProtocol: {
              enabled: true,
              workerToken: codexWorkerToken,
              provider: chosenProvider,
            },
          }
        : {}),
    });

    try {
      if (chosenProvider === "agy" || chosenProvider === "claude") {
        this.launchCliProjectWorker({
          taskId: task.id,
          provider: chosenProvider,
          project: targetProject,
          cwd: workerCwd,
          worktreeBranch: wt.worktreeBranch,
          prompt,
          workerInstructions,
          model: effectiveModel,
          effort: effectiveEffort,
          resumeSessionId: null,
        });
      } else {
        let threadId: string | null = null;
        let turnId: string | null = null;
        let boundInboxThreadId: string | null = null;
        let turnDispatchStarted = false;
        let codexLaunchError: unknown = null;
        if (inboxCodexGen !== null) {
          this.codexInFlightTurnStartTasks.set(task.id, inboxCodexGen);
        }
        this.codexWorkerStartingCount += 1;
        try {
          await this.ensureCodexWorkerConnected();
          if (!this.workerClient.isConnected()) {
            throw new Error("Codex Worker network connection unavailable (ECONNRESET)");
          }
          threadId = await this.workerClient.startThread({
            cwd: workerCwd,
            model: effectiveModel,
            developerInstructions: workerInstructions,
          });
          this.loadedCodexWorkerThreadIds.add(threadId);
          if (inboxCodexGen !== null) {
            boundInboxThreadId = threadId;
            this.bindCodexPendingThread(threadId, task.id, inboxCodexGen);
          }
          turnDispatchStarted = true;
          turnId = await this.workerClient.startTurn({
            threadId,
            text: prompt,
            model: effectiveModel,
            effort: effectiveEffort,
          });
        } catch (err) {
          codexLaunchError = err;
        } finally {
          this.codexWorkerStartingCount = Math.max(0, this.codexWorkerStartingCount - 1);
          if (inboxCodexGen !== null) {
            if (this.codexInFlightTurnStartTasks.get(task.id) === inboxCodexGen) {
              this.codexInFlightTurnStartTasks.delete(task.id);
            }
            this.releaseCodexPendingThread(boundInboxThreadId, task.id, inboxCodexGen);
          }
        }
        if (codexLaunchError !== null) {
          const errMsg =
            codexLaunchError instanceof Error ? codexLaunchError.message : String(codexLaunchError);
          if (
            this.isShuttingDown ||
            (inboxCodexGen !== null && !this.isCurrentCliWorkerGeneration(task.id, inboxCodexGen)) ||
            !this.tasks.some((t) => t.id === task.id)
          ) {
            return { ok: false, taskId: task.id, taskNumber: task.taskNumber, error: "Task was cancelled" };
          }
          const latestAfterErr = this.tasks.find((t) => t.id === task.id);
          const alreadyHandledByNotification =
            this.pendingNetworkRecoveryTasks.has(task.id) ||
            Boolean(latestAfterErr?.activeTurnId) ||
            (latestAfterErr !== undefined && latestAfterErr.status !== "running");
          if (alreadyHandledByNotification) {
            if (threadId && latestAfterErr && !latestAfterErr.workerThreadId) {
              this.updateTask(task.id, (tTask) => {
                tTask.workerThreadId = threadId;
              });
            }
          } else if (!turnDispatchStarted) {
            const transientMatch = detectTransientNetworkError({
              ok: false,
              errorMessage: errMsg,
              provider: "codex",
            });
            const scheduledRecovery =
              transientMatch.isTransient &&
              this.handleTransientWorkerNetworkError(task.id, {
                provider: "codex",
                reason: transientMatch.reason ?? errMsg,
                wasConflictResolveTurn: false,
                unsentPrompt: prompt,
                unsentFallbackPrompt: prompt,
                unsentWorkerInstructions: workerInstructions,
                unsentFallbackWorkerInstructions: workerInstructions,
              });
            if (!scheduledRecovery) {
              throw codexLaunchError;
            }
          } else {
            if (threadId) {
              this.updateTask(task.id, (tTask) => {
                if (!tTask.workerThreadId) {
                  tTask.workerThreadId = threadId;
                }
              });
            }
            throw codexLaunchError;
          }
        } else if (threadId && turnId) {
          if (
            this.completedCodexWorkerTurnIds.has(turnId) ||
            this.steeredCodexWorkerTurnIds.has(turnId)
          ) {
            this.updateTask(task.id, (tTask) => {
              tTask.workerThreadId = threadId;
              tTask.provider = "codex";
              appendTaskActivity(tTask.activities, {
                id: crypto.randomUUID(),
                kind: "system",
                title: `Codex worker started from Inbox (${item.source})`,
                detail: item.title,
                timestamp: new Date(this.now()).toISOString(),
              });
              tTask.updatedAt = new Date(this.now()).toISOString();
            });
          } else if (
            this.isShuttingDown ||
            (inboxCodexGen !== null && !this.isCurrentCliWorkerGeneration(task.id, inboxCodexGen)) ||
            !this.tasks.some((t) => t.id === task.id)
          ) {
            const alreadyCancelled = this.cancelledCodexWorkerTurnIds.has(turnId);
            this.markCancelledCodexWorkerTurn(turnId);
            this.clearCancelledCodexActiveTurn(task.id, turnId);
            if (!alreadyCancelled) {
              await this.workerClient.interruptTurn(threadId, turnId).catch(() => {});
            }
          } else {
            const latestBeforeCommit = this.tasks.find((t) => t.id === task.id);
            const turnAlreadyStartedEarly = Boolean(
              turnId && latestBeforeCommit?.activeTurnId === turnId,
            );
            this.updateTask(task.id, (tTask) => {
              tTask.workerThreadId = threadId;
              tTask.activeTurnId = turnId;
              tTask.provider = "codex";
              tTask.status = "running";
              if (!turnAlreadyStartedEarly) {
                tTask.currentStep = "作業中...";
              }
              appendTaskActivity(tTask.activities, {
                id: crypto.randomUUID(),
                kind: "system",
                title: `Codex worker started from Inbox (${item.source})`,
                detail: item.title,
                timestamp: new Date(this.now()).toISOString(),
              });
              tTask.updatedAt = new Date(this.now()).toISOString();
            });
          }
        }
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.updateTask(task.id, (tTask) => {
        tTask.status = "failed";
        tTask.currentStep = errMsg;
        tTask.updatedAt = new Date(this.now()).toISOString();
      });
      this.persist();
      this.broadcastSnapshot();
      return { ok: false, taskId: task.id, taskNumber: task.taskNumber, error: errMsg };
    }

    const updatedInbox = this.updateInboxItem(item.id, {
      status: "converted",
      relatedTaskId: task.id,
    });
    return {
      ok: true,
      taskId: task.id,
      taskNumber: task.taskNumber,
      item: updatedInbox.item,
    };
  }

  public listScheduledJobs(): ScheduledJob[] {
    return listScheduledJobsOp(this.scheduledJobs);
  }

  public upsertScheduledJob(input: ScheduledJobUpsertInput): ScheduledJobMutationResult {
    const { result, nextJobs, mutated } = upsertScheduledJobOp(this.scheduledJobs, input, {
      projects: this.projects,
      nowDate: new Date(this.now()),
      generateId: () => crypto.randomUUID(),
    });
    if (mutated) {
      this.scheduledJobs = nextJobs;
      this.persist();
      this.broadcastSnapshot();
    }
    return result;
  }

  public deleteScheduledJob(jobId: string): { ok: boolean; error?: string } {
    this.scheduledJobScheduler.cancelJob(jobId);
    this.jobRunUpsertCounts.delete(jobId);
    this.cleanupJobClaudeMcpConfig(jobId);
    const { result, nextJobs, mutated } = deleteScheduledJobOp(this.scheduledJobs, jobId);
    if (mutated) {
      this.scheduledJobs = nextJobs;
      this.persist();
      this.broadcastSnapshot();
    }
    return result;
  }

  public toggleScheduledJob(jobId: string, enabled: boolean): ScheduledJobMutationResult {
    const { result, nextJobs, mutated } = toggleScheduledJobOp(
      this.scheduledJobs,
      jobId,
      enabled,
      new Date(this.now()),
    );
    if (mutated) {
      this.scheduledJobs = nextJobs;
      this.persist();
      this.broadcastSnapshot();
    }
    return result;
  }

  public runScheduledJobNow(jobIdOrName: string): ScheduledJobRunResult {
    const job = findScheduledJobByRef(this.scheduledJobs, jobIdOrName);
    if (!job) {
      return { ok: false, error: "Scheduled job not found" };
    }
    const res = this.scheduledJobScheduler.runJobNow(job);
    const latest = this.scheduledJobs.find((j) => j.id === job.id) ?? job;
    if (!res.started) {
      return { ok: false, started: false, job: latest, error: res.error };
    }
    return { ok: true, started: true, job: latest };
  }

  public cancelScheduledJob(jobId: string): { ok: boolean; error?: string } {
    const cancelled = this.scheduledJobScheduler.cancelJob(jobId);
    if (!cancelled) {
      return { ok: false, error: "Scheduled job is not currently running" };
    }
    return { ok: true };
  }

  public tickScheduledJobs(): string[] {
    return this.scheduledJobScheduler.tick();
  }

  private resolveScheduledJobCwd(job: ScheduledJob): string {
    return resolveScheduledJobCwdOp(job, this.projects, this.store.baseDir);
  }

  private cleanupJobClaudeMcpConfig(jobId: string): void {
    const cfgPath = this.jobClaudeMcpConfigPaths.get(jobId);
    if (!cfgPath) return;
    this.jobClaudeMcpConfigPaths.delete(jobId);
    removeWorkerClaudeMcpConfig(cfgPath);
  }

  private executeScheduledJobInternal(
    job: ScheduledJob,
    context: { systemInstructions: string; cwd: string; timeoutMs: number },
  ): ScheduledJobExecutionHandle {
    const mcpUrl = this.mcpServer?.getUrl() ?? null;
    const mcpToken = this.mcpServer?.bearerToken ?? null;
    const { chosenProvider, effectiveModel, effectiveEffort, jobScopedMcpUrl } =
      resolveScheduledJobExecutionConfig(job, {
        workerProvider: this.workerProvider,
        workerModel: this.workerModel,
        workerEffort: this.workerEffort,
        providers: this.providers,
        mcpUrl,
        mcpToken,
      });

    if (chosenProvider === "claude") {
      this.cleanupJobClaudeMcpConfig(job.id);
      let mcpConfigPath: string | null = null;
      if (jobScopedMcpUrl && mcpToken) {
        mcpConfigPath = writeClaudeMcpConfig(
          path.join(this.store.baseDir, "job-mcp"),
          jobScopedMcpUrl,
          mcpToken,
          `job-${job.id.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`,
          "conductor",
        );
        this.jobClaudeMcpConfigPaths.set(job.id, mcpConfigPath);
      }

      let resolveOutcome!: (outcome: ScheduledJobExecutionOutcome) => void;
      const promise = new Promise<ScheduledJobExecutionOutcome>((resolve) => {
        resolveOutcome = resolve;
      });
      this.refreshClaudeBinaryBeforeTurn();
      const turn = this.cliWorkerRunner.runClaudeTurn(
        {
          cwd: context.cwd,
          prompt: job.prompt,
          systemPrompt: context.systemInstructions,
          model: effectiveModel,
          effort: effectiveEffort,
          mcpConfigPath,
        },
        {
          onComplete: (outcome) => {
            this.cleanupJobClaudeMcpConfig(job.id);
            resolveOutcome({
              ok: outcome.ok,
              outputSummary: outcome.finalText?.trim() || null,
              errorMessage: outcome.errorMessage ?? null,
              cancelled: outcome.interrupted,
            });
            void this.cliBinaryCoordinator.notifyIdle("claude");
          },
        },
      );
      return {
        cancel: () => {
          this.cleanupJobClaudeMcpConfig(job.id);
          turn.cancel();
        },
        promise,
      };
    }

    if (chosenProvider === "agy") {
      let cancelled = false;
      let activeSessionId: string | null = null;
      let fallbackTurn: RunningCliTurn | null = null;

      const promise = (async (): Promise<ScheduledJobExecutionOutcome> => {
        if (
          !this.hasCustomAgyWorkerRunner &&
          jobScopedMcpUrl &&
          mcpToken &&
          this.agyOrchestratorClient.isAvailable()
        ) {
          let createdJobSessionId: string | null = null;
          let incrementedJobStart = false;
          try {
            await this.cliBinaryCoordinator.prepareForTurn("agy-orchestrator");
            if (cancelled) return { ok: false, cancelled: true };
            this.agyOrchestratorJobStartingCount += 1;
            incrementedJobStart = true;
            await this.agyOrchestratorClient.connect();
            if (cancelled) return { ok: false, cancelled: true };
            const session = await this.agyOrchestratorClient.createSession({
              cwd: context.cwd,
              mcpServers: [
                {
                  name: "conductor",
                  url: jobScopedMcpUrl,
                  bearerToken: mcpToken,
                },
              ],
              systemPromptAppend: context.systemInstructions,
            });
            createdJobSessionId = session.sessionId;
            activeSessionId = session.sessionId;
            if (session.availableModels.length > 0) {
              this.applyDiscoveredAgyModels(session.availableModels);
            }
            if (cancelled) return { ok: false, cancelled: true };
            const resolvedJobModel = resolveValidAgyModel(
              effectiveModel,
              session.availableModels.length > 0
                ? session.availableModels
                : this.providers.agy.models,
              "strong",
            );
            if (resolvedJobModel && resolvedJobModel !== session.currentModelId) {
              await this.agyOrchestratorClient
                .setModel(session.sessionId, resolvedJobModel)
                .catch((err) => {
                  if (isAgyUnknownModelError(err)) {
                    this.handleInvalidAgyModelDetected(resolvedJobModel, session.currentModelId);
                  }
                });
            }
            if (cancelled) return { ok: false, cancelled: true };
            const tracker = { jobId: job.id, accumulated: "" };
            this.activeJobAgySessions.set(session.sessionId, tracker);
            this.agyOrchestratorJobStartingCount = Math.max(0, this.agyOrchestratorJobStartingCount - 1);
            incrementedJobStart = false;
            try {
              await this.agyOrchestratorClient.prompt({
                sessionId: session.sessionId,
                text: job.prompt,
              });
              return {
                ok: !cancelled,
                outputSummary: tracker.accumulated.trim() || null,
                cancelled,
              };
            } finally {
              this.activeJobAgySessions.delete(session.sessionId);
            }
          } catch (err) {
            if (cancelled) return { ok: false, cancelled: true };
            const msg = err instanceof Error ? err.message : String(err);
            return { ok: false, errorMessage: msg };
          } finally {
            if (incrementedJobStart) {
              this.agyOrchestratorJobStartingCount = Math.max(0, this.agyOrchestratorJobStartingCount - 1);
            }
            if (createdJobSessionId) {
              void this.agyOrchestratorClient.closeSession(createdJobSessionId);
            }
            void this.cliBinaryCoordinator.notifyIdle("agy-orchestrator");
          }
        }

        return await new Promise<ScheduledJobExecutionOutcome>((resolve) => {
          fallbackTurn = this.cliWorkerRunner.runAgyTurn(
            {
              cwd: context.cwd,
              prompt: `${context.systemInstructions}\n\n${job.prompt}`,
              model: effectiveModel,
              effort: effectiveEffort,
            },
            {
              onComplete: (outcome) => {
                resolve({
                  ok: outcome.ok,
                  outputSummary: outcome.finalText?.trim() || null,
                  errorMessage: outcome.errorMessage ?? null,
                  cancelled: outcome.interrupted,
                });
              },
            },
          );
        });
      })();

      return {
        cancel: () => {
          cancelled = true;
          if (activeSessionId) {
            this.agyOrchestratorClient.cancelSession(activeSessionId);
          }
          fallbackTurn?.cancel();
        },
        promise,
      };
    }

    // Default: Codex via orchestratorClient (already connected to Conductor's `/mcp` server)
    let cancelled = false;
    let activeThreadId: string | null = null;
    let activeTurnId: string | null = null;
    let resolveTurn!: (outcome: ScheduledJobExecutionOutcome) => void;
    const promise = new Promise<ScheduledJobExecutionOutcome>((resolve) => {
      resolveTurn = resolve;
    });

    void (async () => {
      try {
        await this.ensureCodexOrchestratorConnected();
        if (cancelled) {
          resolveTurn({ ok: false, cancelled: true });
          return;
        }
        this.codexOrchestratorStartingCount += 1;
        let threadId: string;
        let turnId: string;
        try {
          threadId = await this.orchestratorClient.startThread({
            cwd: context.cwd,
            model: effectiveModel,
            developerInstructions: context.systemInstructions,
          });
          activeThreadId = threadId;
          if (cancelled) {
            resolveTurn({ ok: false, cancelled: true });
            return;
          }
          turnId = await this.orchestratorClient.startTurn({
            threadId,
            text: job.prompt,
            model: effectiveModel,
            effort: effectiveEffort,
          });
          activeTurnId = turnId;
          this.activeJobCodexTurns.set(threadId, {
            jobId: job.id,
            threadId,
            turnId,
            finalText: "",
            resolve: resolveTurn,
          });
        } finally {
          this.codexOrchestratorStartingCount = Math.max(0, this.codexOrchestratorStartingCount - 1);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        resolveTurn({ ok: false, errorMessage: msg });
        void this.cliBinaryCoordinator.notifyIdle("codex-orchestrator");
      }
    })();

    return {
      cancel: () => {
        cancelled = true;
        if (activeThreadId) {
          this.activeJobCodexTurns.delete(activeThreadId);
          if (activeTurnId) {
            void this.orchestratorClient.interruptTurn(activeThreadId, activeTurnId).catch(() => {});
          }
        }
        resolveTurn({ ok: false, cancelled: true });
        void this.cliBinaryCoordinator.notifyIdle("codex-orchestrator");
      },
      promise,
    };
  }

  // MARK: - Helpers

  private cleanupClaudeTurnMcpConfig(assistantMessageId: string): void {
    const configPath = this.claudeTurnMcpConfigPaths.get(assistantMessageId);
    if (!configPath) return;
    this.claudeTurnMcpConfigPaths.delete(assistantMessageId);
    try {
      fs.rmSync(configPath, { force: true });
    } catch {
      // ignore cleanup errors
    }
  }

  private findMessageById(messageId: string): ChatMessage | undefined {
    const inActive = this.messages.find((m) => m.id === messageId);
    if (inActive) return inActive;
    for (const session of this.chatSessions) {
      const found = session.messages.find((m) => m.id === messageId);
      if (found) return found;
    }
    return undefined;
  }

  private resolveUserMessageIdForAssistantMessage(assistantMessageId: string | null | undefined): string | null {
    if (!assistantMessageId) return null;
    const msg = this.findMessageById(assistantMessageId);
    return msg?.replyToMessageId ?? null;
  }

  private getActiveResponderAssistantMessageIds(): string[] {
    const ids = new Set<string>();
    for (const lane of this.responderLanes) {
      if (lane.activeAssistantMessageId) ids.add(lane.activeAssistantMessageId);
    }
    for (const lane of this.agyResponderLanes) {
      if (lane.activeAssistantMessageId) ids.add(lane.activeAssistantMessageId);
    }
    for (const assistantId of this.activeCliResponders.keys()) {
      ids.add(assistantId);
    }
    return [...ids];
  }

  private resolveAssistantMessageIdForMcpCall(
    toolName: string,
    context?: MCPToolCallContext,
  ): string | null {
    if (context?.workerTaskId || context?.jobId) {
      return null;
    }
    if (context?.assistantMessageId) {
      return context.assistantMessageId;
    }
    if (context?.laneId) {
      const agyLane = this.agyResponderLanes.find((l) => l.laneId === context.laneId);
      if (agyLane?.activeAssistantMessageId) return agyLane.activeAssistantMessageId;
      const claudeLane = this.claudeResponderLanes.find((l) => l.laneId === context.laneId);
      if (claudeLane?.activeAssistantMessageId) return claudeLane.activeAssistantMessageId;
    }
    const activeAssistantIds = this.getActiveResponderAssistantMessageIds();
    if (activeAssistantIds.length === 1) {
      return activeAssistantIds[0]!;
    }
    const activeSet = new Set(activeAssistantIds);
    const matching = [...this.inFlightMcpToolCalls.values()].filter(
      (entry) => activeSet.has(entry.assistantMessageId) && entry.toolName === toolName,
    );
    const distinctIds = new Set(matching.map((e) => e.assistantMessageId));
    if (distinctIds.size === 1) {
      return [...distinctIds][0]!;
    }
    return null;
  }

  private resolveUserMessageIdForMcpCall(
    toolName: string,
    args: Record<string, unknown>,
    context?: MCPToolCallContext,
  ): string | null {
    if (context?.workerTaskId || context?.jobId) {
      return null;
    }
    if (context?.userMessageId) {
      return context.userMessageId;
    }
    if (context?.assistantMessageId) {
      return this.resolveUserMessageIdForAssistantMessage(context.assistantMessageId);
    }
    if (context?.laneId) {
      const agyLane = this.agyResponderLanes.find((l) => l.laneId === context.laneId);
      return this.resolveUserMessageIdForAssistantMessage(agyLane?.activeAssistantMessageId);
    }

    const activeAssistantIds = this.getActiveResponderAssistantMessageIds();
    if (activeAssistantIds.length === 0) return null;
    if (activeAssistantIds.length === 1) {
      return this.resolveUserMessageIdForAssistantMessage(activeAssistantIds[0]);
    }

    // Multiple parallel responders active without explicit HTTP context (e.g. concurrent Codex lanes):
    // correlate using in-flight MCP tool call events tracked per responder thread/message.
    const activeSet = new Set(activeAssistantIds);
    const matchingToolCalls = [...this.inFlightMcpToolCalls.values()].filter(
      (entry) => activeSet.has(entry.assistantMessageId) && entry.toolName === toolName,
    );
    if (matchingToolCalls.length === 0) return null;

    const argsKey = buildMcpArgsCorrelationKey(toolName, args);
    const compatibleToolCalls = matchingToolCalls.filter(
      (entry) => !argsKey || !entry.argsKey || entry.argsKey === argsKey,
    );
    if (compatibleToolCalls.length === 0) return null;

    if (argsKey) {
      const exactMatches = compatibleToolCalls.filter((entry) => entry.argsKey === argsKey);
      const exactAssistantIds = new Set(exactMatches.map((e) => e.assistantMessageId));
      if (exactAssistantIds.size === 1) {
        const [matchedAssistantId] = exactAssistantIds;
        return this.resolveUserMessageIdForAssistantMessage(matchedAssistantId);
      }
    }

    const distinctAssistantIds = new Set(compatibleToolCalls.map((e) => e.assistantMessageId));
    if (distinctAssistantIds.size === 1) {
      const [matchedAssistantId] = distinctAssistantIds;
      return this.resolveUserMessageIdForAssistantMessage(matchedAssistantId);
    }

    return null;
  }

  private recordMcpMentionAssociation(
    toolName: string,
    args: Record<string, unknown>,
    ref: ChatMessageMentionRef,
    context?: MCPToolCallContext,
  ): void {
    if (context?.workerTaskId || context?.jobId) {
      return;
    }
    const userMessageId = this.resolveUserMessageIdForMcpCall(toolName, args, context);
    if (userMessageId) {
      this.attachInferredMentionToUserMessage(userMessageId, ref);
      return;
    }

    // If multiple parallel responders are active and Codex's stdio item/started hasn't arrived yet,
    // buffer the resolved ref briefly so handleOrchestratorItem can attribute it to the exact turn.
    if (!context?.laneId && !context?.assistantMessageId && !context?.userMessageId) {
      const activeCount = this.getActiveResponderAssistantMessageIds().length;
      if (activeCount > 1) {
        const now = Date.now();
        this.pendingUnattributedMcpRefs = this.pendingUnattributedMcpRefs
          .filter((entry) => now - entry.createdAt < 30_000)
          .slice(-31);
        this.pendingUnattributedMcpRefs.push({
          toolName,
          argsKey: buildMcpArgsCorrelationKey(toolName, args),
          ref,
          createdAt: now,
        });
      }
    }
  }

  private tryClaimPendingUnattributedMcpRef(
    assistantMessageId: string,
    toolName: string,
    argsKey: string | null,
    rawResult: unknown,
  ): void {
    if (this.pendingUnattributedMcpRefs.length === 0) return;
    const now = Date.now();
    this.pendingUnattributedMcpRefs = this.pendingUnattributedMcpRefs.filter(
      (entry) => now - entry.createdAt < 30_000,
    );
    if (this.pendingUnattributedMcpRefs.length === 0) return;

    let matchIdx = -1;
    if (argsKey) {
      matchIdx = this.pendingUnattributedMcpRefs.findIndex(
        (entry) => entry.toolName === toolName && entry.argsKey === argsKey,
      );
    }

    if (matchIdx === -1 && rawResult !== null && rawResult !== undefined) {
      let serializedResult = "";
      try {
        serializedResult =
          typeof rawResult === "string" ? rawResult : JSON.stringify(rawResult);
      } catch {
        serializedResult = "";
      }
      if (serializedResult) {
        matchIdx = this.pendingUnattributedMcpRefs.findIndex((entry) => {
          if (entry.toolName !== toolName) return false;
          if (entry.ref.kind === "task") {
            return (
              serializedResult.includes(entry.ref.taskId) ||
              serializedResult.includes(`"${formatTaskCode(entry.ref.taskNumber)}"`)
            );
          }
          return Boolean(
            (entry.ref.projectId && serializedResult.includes(entry.ref.projectId)) ||
              (entry.ref.projectPath && serializedResult.includes(entry.ref.projectPath)),
          );
        });
      }
    }

    if (matchIdx === -1) {
      const sameToolIndices: number[] = [];
      for (let i = 0; i < this.pendingUnattributedMcpRefs.length; i += 1) {
        if (this.pendingUnattributedMcpRefs[i]!.toolName === toolName) {
          sameToolIndices.push(i);
        }
      }
      if (sameToolIndices.length === 1) {
        matchIdx = sameToolIndices[0]!;
      }
    }

    if (matchIdx === -1) return;
    const [claimed] = this.pendingUnattributedMcpRefs.splice(matchIdx, 1);
    const userMessageId = this.resolveUserMessageIdForAssistantMessage(assistantMessageId);
    if (claimed && userMessageId) {
      this.attachInferredMentionToUserMessage(userMessageId, claimed.ref);
    }
  }

  private attachInferredMentionToUserMessage(
    userMessageId: string,
    ref: ChatMessageMentionRef,
  ): boolean {
    const userMsg = this.findMessageById(userMessageId);
    if (!userMsg || userMsg.role !== "user") return false;

    const explicitMentions: ChatMessageMentionRef[] = [
      ...(Array.isArray(userMsg.mentions) ? userMsg.mentions : []),
      ...extractMentionRefsForMessage(userMsg.text, this.projects, this.tasks),
    ];
    const merged = mergeChatMessageMentionRefs(userMsg.inferredMentions, [ref], explicitMentions);
    if (!merged.changed) return false;

    this.updateMessage(userMessageId, (m) => {
      m.inferredMentions = merged.refs;
    });
    this.persist();
    this.broadcastSnapshot();
    return true;
  }

  private findProject(query: string): Project | null {
    const q = query.trim();
    const byId = this.projects.find((p) => p.id === q);
    if (byId) return byId;
    const byName = this.projects.find((p) => p.name.toLowerCase() === q.toLowerCase());
    if (byName) return byName;
    const canonical = canonicalDirectory(q);
    if (canonical) {
      const byPath = this.projects.find((p) => p.path === canonical);
      if (byPath) return byPath;
    }
    return this.projects.find((p) => p.name.toLowerCase().includes(q.toLowerCase())) ?? null;
  }

  private allocateTaskNumber(): number {
    const num = this.nextTaskNumber;
    this.nextTaskNumber += 1;
    return num;
  }

  private resolveTaskByIdOrCode(idOrCode: string | null | undefined): AgentTask | undefined {
    const q = idOrCode?.trim();
    if (!q) return undefined;
    const byId = this.tasks.find((t) => t.id === q);
    if (byId) return byId;
    const match = q.match(/^@?(?:[^/\s]+\/)?[Tt](\d+)$/);
    if (match) {
      const num = Number(match[1]);
      return this.tasks.find((t) => t.taskNumber === num);
    }
    return undefined;
  }

  private taskSummary(t: AgentTask): Record<string, unknown> {
    return {
      id: t.id,
      task_number: t.taskNumber,
      task_code: formatTaskCode(t.taskNumber),
      title: t.title,
      summary: t.summary,
      project_name: t.projectName,
      project_path: t.projectPath,
      status: t.status,
      current_step: t.currentStep,
      pending_user_action: t.pendingUserAction ?? null,
      preview_url: t.previewURL,
      has_worker: Boolean(t.workerThreadId),
      worktree_path: t.worktreePath ?? null,
      worktree_branch: t.worktreeBranch ?? null,
      base_branch: t.baseBranch ?? null,
      land_status: t.landStatus ?? null,
      land_error: t.landError ?? null,
      landed_branch: t.landedBranch ?? null,
      pr_url: t.prUrl ?? null,
      review_summary: t.reviewSummary ?? null,
    };
  }

  private async handleSendToMainChatTool(
    args: Record<string, unknown>,
    context?: MCPToolCallContext,
  ): Promise<MCPToolResult> {
    if (context?.workerTaskId) {
      return {
        text: JSON.stringify(
          {
            ok: false,
            code: "worker_main_chat_dispatch_blocked",
            error:
              "Background workers cannot trigger a new Main Chat user turn via `send_to_main_chat` (prevents recursive worker loops). Use `send_message_to_chat` to post progress/updates to Main Chat, or `request_user_action` if blocked on user input.",
          },
          null,
          2,
        ),
        isError: true,
      };
    }

    const activeAssistantIds = new Set(this.getActiveResponderAssistantMessageIds());
    const hasInFlightOrchestratorSelfCall = [...this.inFlightMcpToolCalls.values()].some(
      (entry) =>
        activeAssistantIds.has(entry.assistantMessageId) &&
        entry.toolName === "send_to_main_chat",
    );
    if (
      context?.caller === "orchestrator" ||
      context?.laneId ||
      context?.assistantMessageId ||
      hasInFlightOrchestratorSelfCall
    ) {
      return {
        text: JSON.stringify(
          {
            ok: false,
            code: "orchestrator_self_recursion_blocked",
            error:
              "You are already running inside Conductor Main Chat. Reply directly or call `start_worker`, `send_to_worker`, or `get_task_detail` instead of calling `send_to_main_chat` recursively.",
          },
          null,
          2,
        ),
        isError: true,
      };
    }

    const rawMessage = (asString(args.message) ?? asString(args.text) ?? "").trim();
    if (!rawMessage) {
      return {
        text: JSON.stringify(
          {
            ok: false,
            code: "missing_message",
            error: "`message` is required for send_to_main_chat.",
          },
          null,
          2,
        ),
        isError: true,
      };
    }

    const rawSource = (asString(args.source) ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 60);
    const extraContext = (asString(args.context) ?? "").trim();
    const projectHint = (asString(args.project_name) ?? asString(args.project_path) ?? "").trim();
    const taskHint = (asString(args.task_id) ?? "").trim();
    const clientMessageId = normalizeClientMessageId(
      args.client_message_id ?? args.clientMessageId,
    );
    const waitForReply = args.wait_for_reply === true;
    const rawTimeoutSec =
      typeof args.timeout_sec === "number" && Number.isFinite(args.timeout_sec)
        ? args.timeout_sec
        : 30;
    const timeoutSec = Math.max(1, Math.min(120, Math.round(rawTimeoutSec)));

    const explicitMentions: ExplicitMentionTarget[] = [];
    const unresolvedHints: string[] = [];

    if (projectHint) {
      const matchedProject = this.findProject(projectHint);
      if (matchedProject) {
        explicitMentions.push(createProjectMentionRef(matchedProject));
      } else {
        unresolvedHints.push(`project hint: ${projectHint}`);
      }
    }

    if (taskHint) {
      const matchedTask = this.resolveTaskByIdOrCode(taskHint);
      if (matchedTask) {
        explicitMentions.push(createTaskMentionRef(matchedTask, this.projects));
      } else {
        unresolvedHints.push(`task hint: ${taskHint}`);
      }
    }

    let composedText = rawMessage;
    if (rawSource && !composedText.startsWith(`[${rawSource}]`)) {
      composedText = `[${rawSource}] ${composedText}`;
    }
    const supplementalLines: string[] = [];
    if (extraContext) {
      supplementalLines.push(
        this.preferredLanguage === "en"
          ? `> Context: ${extraContext}`
          : `> 補足コンテキスト: ${extraContext}`,
      );
    }
    if (unresolvedHints.length > 0) {
      supplementalLines.push(`> Hint: ${unresolvedHints.join(", ")}`);
    }
    if (supplementalLines.length > 0) {
      composedText = `${composedText}\n\n${supplementalLines.join("\n")}`;
    }

    const dispatchResult = await this.sendMessageWithResult({
      text: composedText,
      attachments: [],
      ...(explicitMentions.length > 0 ? { mentions: explicitMentions } : {}),
      ...(clientMessageId ? { clientMessageId } : {}),
    });

    if (!dispatchResult.ok || !dispatchResult.userMessageId) {
      return {
        text: JSON.stringify(
          {
            ok: false,
            error: dispatchResult.error ?? "Failed to dispatch message to Main Chat.",
          },
          null,
          2,
        ),
        isError: true,
      };
    }

    const formatMentionStrings = (msg: ChatMessage | undefined): string[] => {
      if (!msg) return [];
      const refs = [
        ...(Array.isArray(msg.mentions) ? msg.mentions : []),
        ...(Array.isArray(msg.inferredMentions) ? msg.inferredMentions : []),
      ];
      const labels = new Set<string>();
      for (const ref of refs) {
        if (ref.kind === "task") {
          labels.add(
            `@${formatTaskCode(ref.taskNumber)}${ref.projectName ? `(${ref.projectName})` : ""}`,
          );
        } else if (ref.projectName) {
          labels.add(`@${ref.projectName}`);
        }
      }
      return [...labels];
    };

    if (!waitForReply || !dispatchResult.assistantMessageId) {
      const postedUserMsg = this.findMessageById(dispatchResult.userMessageId);
      const resolvedMentions = formatMentionStrings(postedUserMsg);
      return {
        text: JSON.stringify(
          {
            ok: true,
            status: "dispatched",
            deduplicated: dispatchResult.deduplicated,
            chat_session_id: dispatchResult.chatSessionId,
            user_message_id: dispatchResult.userMessageId,
            assistant_message_id: dispatchResult.assistantMessageId,
            provider: dispatchResult.provider,
            ...(rawSource ? { source: rawSource } : {}),
            ...(resolvedMentions.length > 0 ? { resolved_mentions: resolvedMentions } : {}),
            note: "Posted to Conductor Main Chat and dispatched to the orchestrator. Conductor will route to the appropriate project/worker using full chat & task context. Use search_chat_history(message_id=assistant_message_id) or list_tasks() to check progress.",
          },
          null,
          2,
        ),
      };
    }

    const waitOutcome = await this.waitForAssistantMessageCompletion(
      dispatchResult.assistantMessageId,
      timeoutSec * 1000,
    );
    const assistantMsg = waitOutcome.message;
    const latestUserMsg = this.findMessageById(dispatchResult.userMessageId);
    const mentions = formatMentionStrings(latestUserMsg);
    const toolCalls = Array.isArray(assistantMsg?.toolChips)
      ? assistantMsg.toolChips.map((chip) => ({
          ...(chip.toolName ? { tool_name: chip.toolName } : {}),
          label: chip.label,
          completed: Boolean(chip.isCompleted),
          is_error: Boolean(chip.isError),
        }))
      : [];

    if (waitOutcome.completed) {
      return {
        text: JSON.stringify(
          {
            ok: true,
            status: "completed",
            deduplicated: dispatchResult.deduplicated,
            timed_out: false,
            chat_session_id: dispatchResult.chatSessionId,
            user_message_id: dispatchResult.userMessageId,
            assistant_message_id: dispatchResult.assistantMessageId,
            provider: assistantMsg?.provider ?? dispatchResult.provider,
            ...(rawSource ? { source: rawSource } : {}),
            reply: assistantMsg?.text ?? "",
            tool_calls: toolCalls,
            ...(mentions.length > 0 ? { mentions } : {}),
          },
          null,
          2,
        ),
      };
    }

    return {
      text: JSON.stringify(
        {
          ok: true,
          status: "in_progress",
          deduplicated: dispatchResult.deduplicated,
          timed_out: waitOutcome.timedOut,
          chat_session_id: dispatchResult.chatSessionId,
          user_message_id: dispatchResult.userMessageId,
          assistant_message_id: dispatchResult.assistantMessageId,
          provider: assistantMsg?.provider ?? dispatchResult.provider,
          ...(rawSource ? { source: rawSource } : {}),
          partial_reply: assistantMsg?.text ?? "",
          tool_calls: toolCalls,
          ...(mentions.length > 0 ? { mentions } : {}),
          note: "Conductor Main Chat is still processing this request in the background. Call search_chat_history(message_id=assistant_message_id) or list_tasks() shortly to inspect the final result.",
        },
        null,
        2,
      ),
    };
  }

  private updateMessage(id: string, mutate: (m: ChatMessage) => void): void {
    const activeIdx = this.messages.findIndex((m) => m.id === id);
    if (activeIdx !== -1) {
      const prev = this.messages[activeIdx];
      const copy: ChatMessage = { ...prev, toolChips: prev.toolChips.map((c) => ({ ...c })) };
      mutate(copy);
      const next = this.messages.slice();
      next[activeIdx] = copy;
      this.messages = next;
      this.snapshotVersion += 1;
      // Defer expensive syncActiveChatSession (title/preview/usage/sorting across 50 sessions)
      // until persist / session switch / full snapshot instead of running on every streaming delta.
      this.activeChatSessionDirty = true;
      if (!copy.isStreaming) {
        this.notifyMessageCompletionWaiters(id);
      }
      return;
    }

    // Message may belong to a background/previous session (e.g., stopped while switching)
    let settledInBackground = false;
    this.chatSessions = this.chatSessions.map((session) => {
      if (!session.messages.some((m) => m.id === id)) return session;
      const nextMessages = session.messages.map((m) => {
        if (m.id !== id) return m;
        const copy: ChatMessage = { ...m, toolChips: m.toolChips.map((c) => ({ ...c })) };
        mutate(copy);
        if (!copy.isStreaming) {
          settledInBackground = true;
        }
        return copy;
      });
      const compactUsage = toCompactChatSessionUsage(
        summarizeChatSessionUsage(nextMessages, { maxRecentTurns: 0 }),
      );
      return {
        ...session,
        messages: nextMessages,
        title: deriveChatSessionTitle(nextMessages),
        preview: deriveChatSessionPreview(nextMessages),
        usageSummary: compactUsage.measuredTurnCount > 0 ? compactUsage : undefined,
      };
    });
    if (settledInBackground) {
      this.notifyMessageCompletionWaiters(id);
    }
  }

  private updateTask(id: string, mutate: (t: AgentTask) => void): void {
    this.tasks = this.tasks.map((t) => {
      if (t.id !== id) return t;
      const copy: AgentTask = { ...t, activities: [...t.activities] };
      mutate(copy);
      if (copy.activities.length > MAX_TASK_ACTIVITIES) {
        copy.activities = trimTaskActivities(copy.activities, MAX_TASK_ACTIVITIES);
      }
      return copy;
    });
  }

  // MARK: - Startup Auto-Resume for Interrupted Tasks

  public async resumePendingInterruptedTasks(): Promise<void> {
    if (this.isShuttingDown || this.pendingAutoResumeTaskIds.length === 0) return;
    const taskIds = this.pendingAutoResumeTaskIds.splice(0);
    for (const taskId of taskIds) {
      if (this.isShuttingDown) {
        // Re-queue remaining unresumed tasks if shutdown starts mid-resume
        this.pendingAutoResumeTaskIds.push(taskId);
        continue;
      }
      await this.resumeInterruptedTask(taskId);
    }
  }

  private failPendingInterruptedTasks(reason: string): void {
    const taskIds = this.pendingAutoResumeTaskIds.splice(0);
    for (const taskId of taskIds) {
      this.markAutoResumeFailed(taskId, reason);
    }
  }

  private markAutoResumeFailed(taskId: string, reason: string): void {
    let failedTask: AgentTask | undefined;
    const now = new Date().toISOString();
    this.updateTask(taskId, (t) => {
      t.status = "failed";
      t.autoResumeOnStartup = false;
      t.activeTurnId = null;
      t.currentStep = "自動再開に失敗";
      appendTaskActivity(t.activities, {
        id: crypto.randomUUID(),
        kind: "error",
        title: "再起動後の自動再開に失敗",
        detail: reason,
        timestamp: now,
      });
      t.updatedAt = now;
      failedTask = t;
    });
    if (failedTask) {
      const locale = this.getUiLocale();
      this.appendMessagesToActiveChat([
        {
          id: crypto.randomUUID(),
          role: "taskEvent",
          provider: failedTask.provider,
          text: `**[${formatTaskCode(failedTask.taskNumber)} · ${failedTask.projectName}] ${failedTask.title}** — ${t(locale, "taskEvent.autoResumeFailed")}\n${reason}`,
          attachments: [],
          toolChips: [],
          relatedTaskId: failedTask.id,
          isStreaming: false,
          createdAt: now,
        },
      ]);
    }
    this.persist();
    this.broadcastSnapshot();
  }

  private async resumeInterruptedTask(taskId: string): Promise<void> {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task || this.isShuttingDown || task.status === "done" || task.status === "running") {
      return;
    }

    try {
      const matchedProject =
        (task.projectId ? this.projects.find((p) => p.id === task.projectId) : null) ??
        (task.projectPath ? this.projects.find((p) => p.path === task.projectPath) : null);
      const rawProjectPath = task.projectPath ?? matchedProject?.path ?? null;
      const existingProjectPath = rawProjectPath ? canonicalDirectory(rawProjectPath) : null;
      if (!existingProjectPath) {
        this.markAutoResumeFailed(
          task.id,
          `プロジェクトディレクトリが見つからないため自動再開できませんでした: ${rawProjectPath ?? "(未設定)"}`,
        );
        return;
      }

      let workerCwd = existingProjectPath;
      if (task.worktreePath) {
        if (!fs.existsSync(task.worktreePath)) {
          this.markAutoResumeFailed(
            task.id,
            `Worktree ディレクトリが見つからないため自動再開できませんでした: ${task.worktreePath}`,
          );
          return;
        }
        workerCwd = task.worktreePath;
      }

      const project: Project = matchedProject ?? {
        id: task.projectId ?? "",
        name: task.projectName,
        path: existingProjectPath,
        colorHex: "#6366F1",
        gitBranch: getGitBranchFast(existingProjectPath),
        addedAt: task.createdAt,
      };

      const chosenProvider: AgentProvider = task.provider ?? this.workerProvider;
      if (!this.providers[chosenProvider].available) {
        this.markAutoResumeFailed(
          task.id,
          `${this.providers[chosenProvider].label} が利用できないため自動再開できませんでした。`,
        );
        return;
      }

      const rawEffectiveModel =
        task.workerModel ??
        (chosenProvider === this.workerProvider
          ? this.workerModel
          : chosenProvider === "agy"
            ? strongestAgyModel(this.providers.agy.models)
            : this.providers[chosenProvider].models[0]?.model ?? null);
      const effectiveModel =
        chosenProvider === "agy"
          ? this.resolveEffectiveAgyWorkerModel(rawEffectiveModel)
          : rawEffectiveModel;
      const effectiveEffort =
        task.workerEffort ?? (chosenProvider === this.workerProvider ? this.workerEffort : null);

      const hasWorkerMcp = Boolean(this.mcpServer?.getWorkerUrl());
      const canUseSubagents = this.subagentGuardrails.enabled && hasWorkerMcp;
      const startupCodexGen =
        chosenProvider === "codex" ? this.bumpCliWorkerGeneration(task.id) : null;
      const codexResumeWorkerToken =
        chosenProvider === "codex" && hasWorkerMcp && startupCodexGen !== null
          ? this.subagentManager.issueWorkerToken({
              taskId: task.id,
              generation: startupCodexGen,
              cwd: workerCwd,
              projectName: project.name,
              provider: "codex",
              model: effectiveModel,
              effort: effectiveEffort,
            }).token
          : null;
      const workerInstructions = buildWorkerDeveloperInstructions({
        projectName: project.name,
        cwd: workerCwd,
        projectPath: project.path,
        worktreeBranch: task.worktreeBranch,
        preferredLanguage: this.preferredLanguage,
        workerChatProtocol: {
          enabled: true,
          workerToken: codexResumeWorkerToken,
          provider: chosenProvider,
        },
        ...(canUseSubagents
          ? {
              subagentProtocol: {
                enabled: true,
                workerToken: codexResumeWorkerToken,
                provider: chosenProvider,
              },
            }
          : {}),
      });

      const persistedUnsentPrompt = task.pendingUnsentPrompt?.trim() || null;
      const sessionResumePrompt = persistedUnsentPrompt ?? buildSessionResumePrompt(task);
      const fallbackRerunPrompt =
        !task.workerThreadId && persistedUnsentPrompt
          ? persistedUnsentPrompt
          : buildFallbackRerunPrompt(task);

      if (chosenProvider === "agy" || chosenProvider === "claude") {
        const hasSavedSession = Boolean(task.workerThreadId);
        const label = chosenProvider === "agy" ? "AGY" : "Claude";
        this.launchCliProjectWorker({
          taskId: task.id,
          provider: chosenProvider,
          project,
          cwd: workerCwd,
          worktreeBranch: task.worktreeBranch ?? null,
          prompt: hasSavedSession ? sessionResumePrompt : fallbackRerunPrompt,
          workerInstructions:
            hasSavedSession && persistedUnsentPrompt
              ? buildWorkerLanguageInstruction(this.preferredLanguage)
              : workerInstructions,
          fallbackWorkerInstructions:
            hasSavedSession && persistedUnsentPrompt ? workerInstructions : undefined,
          model: effectiveModel,
          effort: effectiveEffort,
          resumeSessionId: task.workerThreadId,
          fallbackPromptOnResumeFailure: hasSavedSession ? fallbackRerunPrompt : undefined,
          initialStep: hasSavedSession
            ? "再起動後にセッションを自動再開中..."
            : "再起動後にタスクを自動再開中...",
          startActivityTitle: hasSavedSession
            ? `再起動後に自動再開 (${label} セッション継続)`
            : `再起動後に自動再開 (${label} 新規セッション)`,
        });
        const locale = this.getUiLocale();
        this.appendMessagesToActiveChat([
          {
            id: crypto.randomUUID(),
            role: "taskEvent",
            provider: chosenProvider,
            text: `**[${formatTaskCode(task.taskNumber)} · ${task.projectName} · ${label}] ${task.title}** — ${
              hasSavedSession
                ? t(locale, "taskEvent.autoResumedSession")
                : t(locale, "taskEvent.autoResumedNew")
            }`,
            attachments: [],
            toolChips: [],
            relatedTaskId: task.id,
            isStreaming: false,
            createdAt: new Date().toISOString(),
          },
        ]);
        this.persist();
        this.broadcastSnapshot();
        return;
      }

      await this.ensureCodexWorkerConnected();
      if (!this.workerClient.isConnected()) {
        this.markAutoResumeFailed(
          task.id,
          "Codex Worker に接続されていないため自動再開できませんでした。",
        );
        return;
      }

      let threadId: string | null = null;
      let turnId: string | null = null;
      let usedSessionResume = false;
      let resumeFallbackNote: string | null = null;
      let boundStartupThreadId: string | null = null;

      if (startupCodexGen !== null) {
        this.codexInFlightTurnStartTasks.set(task.id, startupCodexGen);
      }
      this.codexWorkerStartingCount += 1;
      try {
        if (task.workerThreadId) {
          try {
            const resumedThreadId = await this.workerClient.resumeThread({
              threadId: task.workerThreadId,
              cwd: workerCwd,
              model: effectiveModel,
              developerInstructions: workerInstructions,
            });
            this.loadedCodexWorkerThreadIds.add(resumedThreadId);
            if (startupCodexGen !== null) {
              boundStartupThreadId = resumedThreadId;
              this.bindCodexPendingThread(resumedThreadId, task.id, startupCodexGen);
            }
            turnId = await this.workerClient.startTurn({
              threadId: resumedThreadId,
              text: sessionResumePrompt,
              model: effectiveModel,
              effort: effectiveEffort,
            });
            threadId = resumedThreadId;
            usedSessionResume = true;
          } catch (resumeErr) {
            resumeFallbackNote = resumeErr instanceof Error ? resumeErr.message : String(resumeErr);
          }
        }

        if (this.isShuttingDown) return;

        if (!threadId || !turnId) {
          threadId = await this.workerClient.startThread({
            cwd: workerCwd,
            model: effectiveModel,
            developerInstructions: workerInstructions,
          });
          this.loadedCodexWorkerThreadIds.add(threadId);
          if (startupCodexGen !== null) {
            boundStartupThreadId = threadId;
            this.bindCodexPendingThread(threadId, task.id, startupCodexGen);
          }
          turnId = await this.workerClient.startTurn({
            threadId,
            text: fallbackRerunPrompt,
            model: effectiveModel,
            effort: effectiveEffort,
          });
          usedSessionResume = false;
        }
      } finally {
        this.codexWorkerStartingCount = Math.max(0, this.codexWorkerStartingCount - 1);
        if (startupCodexGen !== null) {
          if (this.codexInFlightTurnStartTasks.get(task.id) === startupCodexGen) {
            this.codexInFlightTurnStartTasks.delete(task.id);
          }
          this.releaseCodexPendingThread(boundStartupThreadId, task.id, startupCodexGen);
        }
      }

      if (
        turnId &&
        (this.completedCodexWorkerTurnIds.has(turnId) ||
          this.steeredCodexWorkerTurnIds.has(turnId))
      ) {
        return;
      }

      if (
        this.isShuttingDown ||
        (startupCodexGen !== null && !this.isCurrentCliWorkerGeneration(task.id, startupCodexGen)) ||
        !this.tasks.some((t) => t.id === task.id)
      ) {
        if (threadId && turnId) {
          const alreadyCancelled = this.cancelledCodexWorkerTurnIds.has(turnId);
          this.markCancelledCodexWorkerTurn(turnId);
          this.clearCancelledCodexActiveTurn(task.id, turnId);
          if (!alreadyCancelled) {
            await this.workerClient.interruptTurn(threadId, turnId).catch(() => {});
          }
        }
        return;
      }

      const now = new Date().toISOString();
      const latestBeforeCommit = this.tasks.find((t) => t.id === task.id);
      const turnAlreadyStartedEarly = Boolean(
        turnId && latestBeforeCommit?.activeTurnId === turnId,
      );
      this.updateTask(task.id, (t) => {
        t.workerThreadId = threadId;
        t.activeTurnId = turnId;
        t.provider = "codex";
        t.status = "running";
        t.autoResumeOnStartup = false;
        t.pendingUnsentPrompt = null;
        if (!turnAlreadyStartedEarly) {
          t.currentStep = usedSessionResume
            ? "再起動後にセッションを自動再開中..."
            : "再起動後にタスクを自動再開中...";
        }
        appendTaskActivity(t.activities, {
          id: crypto.randomUUID(),
          kind: "system",
          title: usedSessionResume
            ? "再起動後に自動再開 (Codex セッション継続)"
            : "再起動後に自動再開 (Codex 新規セッション)",
          detail: resumeFallbackNote
            ? `既存スレッドの復元に失敗したため新規セッションで再開: ${resumeFallbackNote}`
            : usedSessionResume
              ? `thread=${threadId}`
              : fallbackRerunPrompt.slice(0, 300),
          timestamp: now,
        });
        t.updatedAt = now;
      });
      const locale = this.getUiLocale();
      this.appendMessagesToActiveChat([
        {
          id: crypto.randomUUID(),
          role: "taskEvent",
          provider: "codex",
          text: `**[${formatTaskCode(task.taskNumber)} · ${task.projectName} · Codex] ${task.title}** — ${
            usedSessionResume
              ? t(locale, "taskEvent.autoResumedSession")
              : t(locale, "taskEvent.autoResumedNew")
          }`,
          attachments: [],
          toolChips: [],
          relatedTaskId: task.id,
          isStreaming: false,
          createdAt: now,
        },
      ]);
      this.persist();
      this.broadcastSnapshot();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.markAutoResumeFailed(task.id, msg);
    }
  }

  // MARK: - Transient Network Error Auto-Recovery

  private cancelPendingNetworkRecovery(
    taskId: string,
    options?: { resetAttempts?: boolean },
  ): boolean {
    const entry = this.pendingNetworkRecoveryTasks.get(taskId);
    if (entry) {
      this.pendingNetworkRecoveryTasks.delete(taskId);
      if (entry.timer) {
        clearTimeout(entry.timer);
        entry.timer = null;
      }
      if (!entry.abortController.signal.aborted) {
        entry.abortController.abort();
      }
      if (entry.codexStartGen !== undefined) {
        if (this.codexInFlightTurnStartTasks.get(taskId) === entry.codexStartGen) {
          this.codexInFlightTurnStartTasks.delete(taskId);
        }
        if (this.cliWorkerGenerations.get(taskId) === entry.codexStartGen) {
          this.bumpCliWorkerGeneration(taskId);
        }
        for (const [threadId, binding] of [...this.codexPendingThreadBindings.entries()]) {
          if (binding.taskId === taskId && binding.generation === entry.codexStartGen) {
            this.codexPendingThreadBindings.delete(threadId);
          }
        }
        const task = this.tasks.find((t) => t.id === taskId);
        if (
          task?.workerThreadId &&
          task.activeTurnId &&
          !this.steeredCodexWorkerTurnIds.has(task.activeTurnId) &&
          !this.cancelledCodexWorkerTurnIds.has(task.activeTurnId)
        ) {
          const turnToCancel = task.activeTurnId;
          const threadToCancel = task.workerThreadId;
          this.markCancelledCodexWorkerTurn(turnToCancel);
          this.clearCancelledCodexActiveTurn(taskId, turnToCancel);
          void this.workerClient.interruptTurn(threadToCancel, turnToCancel).catch(() => {});
        }
      }
      if (entry.cliRecoveryGen !== undefined) {
        if (this.cliWorkerGenerations.get(taskId) === entry.cliRecoveryGen) {
          this.bumpCliWorkerGeneration(taskId);
          if (entry.cliRunningTurn && this.activeCliWorkers.get(taskId) === entry.cliRunningTurn) {
            this.activeCliWorkers.delete(taskId);
          }
          entry.cliRunningTurn?.cancel();
          this.cleanupWorkerClaudeMcpConfig(taskId);
          void this.subagentManager.cancelAllForTask(
            taskId,
            "ネットワーク復旧再開がキャンセルされました",
          );
        }
      }
    }
    if (options?.resetAttempts) {
      this.networkRecoveryAttempts.delete(taskId);
    }
    return Boolean(entry);
  }

  private cancelAllPendingNetworkRecoveries(options?: { resetAttempts?: boolean }): string[] {
    const ids = [...this.pendingNetworkRecoveryTasks.keys()];
    for (const taskId of ids) {
      this.cancelPendingNetworkRecovery(taskId, options);
    }
    if (options?.resetAttempts) {
      this.networkRecoveryAttempts.clear();
    }
    return ids;
  }

  private sleepAbortable(ms: number, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return Promise.resolve(false);
    if (ms <= 0) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve(false);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", onAbort);
        resolve(!signal.aborted);
      }, ms);
      timer.unref?.();
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  private handleTransientWorkerNetworkError(
    taskId: string,
    options: {
      provider: AgentProvider;
      reason: string;
      wasConflictResolveTurn: boolean;
      unsentPrompt?: string;
      unsentWorkerInstructions?: string;
      unsentFallbackPrompt?: string;
      unsentFallbackWorkerInstructions?: string;
      pendingCleanupPromise?: Promise<void>;
    },
  ): boolean {
    if (this.isShuttingDown) return false;
    const task = this.tasks.find((t) => t.id === taskId);
    const inFlightStartGen = this.codexInFlightTurnStartTasks.get(taskId);
    const hasValidInFlightQueuedStart =
      task?.status === "queued" &&
      inFlightStartGen !== undefined &&
      this.isCurrentCliWorkerGeneration(taskId, inFlightStartGen);
    if (
      !task ||
      (task.status !== "running" && !hasValidInFlightQueuedStart) ||
      Boolean(task.pendingUserAction) ||
      this.pendingUserActionTaskIds.has(taskId)
    ) {
      return false;
    }

    const maxAttempts = this.networkRecoveryConfig.maxResumeAttempts;
    const usedAttempts = this.networkRecoveryAttempts.get(taskId) ?? 0;

    if (maxAttempts <= 0) {
      return false;
    }

    if (usedAttempts >= maxAttempts) {
      this.finalizeNetworkRecoveryFailure(taskId, {
        kind: "exhausted",
        provider: options.provider,
        reason: options.reason,
        wasConflictResolveTurn: options.wasConflictResolveTurn,
      });
      return true;
    }

    const nextAttempt = usedAttempts + 1;
    this.networkRecoveryAttempts.set(taskId, nextAttempt);
    this.cancelPendingNetworkRecovery(taskId);
    if (options.wasConflictResolveTurn) {
      this.activeConflictResolveTaskIds.add(taskId);
    }

    const backoffMs = computeNetworkBackoffMs(nextAttempt, this.networkRecoveryConfig);
    const locale = this.getUiLocale();
    const now = new Date().toISOString();
    const waitingStep = t(locale, "taskStep.networkWaiting", {
      attempt: nextAttempt,
      max: maxAttempts,
    });
    const waitingProgressText =
      locale === "en"
        ? `Transient network error detected. Waiting for network recovery (retry ${nextAttempt}/${maxAttempts})...`
        : `ネットワークエラーを検知しました。ネットワーク復旧待ち（再試行 ${nextAttempt}/${maxAttempts}）...`;

    this.updateTask(taskId, (tTask) => {
      if (tTask.lastSucceededFinalReport === undefined) {
        tTask.lastSucceededFinalReport = null;
      }
      tTask.status = "running";
      tTask.activeTurnId = null;
      tTask.autoResumeOnStartup = false;
      tTask.finalReport = null;
      if (options.unsentPrompt !== undefined) {
        tTask.pendingUnsentPrompt = options.unsentPrompt;
      }
      tTask.currentStep = waitingStep;
      tTask.progressMessages = [
        ...(tTask.progressMessages ?? []),
        {
          id: crypto.randomUUID(),
          text: waitingProgressText,
          timestamp: now,
        },
      ];
      appendTaskActivity(tTask.activities, {
        id: crypto.randomUUID(),
        kind: "system",
        title: waitingStep,
        detail: `backoff=${Math.max(0, Math.round(backoffMs / 1000))}s · ${options.reason}`,
        timestamp: now,
      });
      tTask.updatedAt = now;
    });
    this.persist();
    this.broadcastSnapshot();

    const entry: {
      attempt: number;
      timer: NodeJS.Timeout | null;
      abortController: AbortController;
      provider: AgentProvider;
      wasConflictResolveTurn: boolean;
      errorReason: string;
      unsentPrompt?: string;
      unsentWorkerInstructions?: string;
      unsentFallbackPrompt?: string;
      unsentFallbackWorkerInstructions?: string;
      pendingCleanupPromise?: Promise<void>;
      codexStartGen?: number;
      cliRecoveryGen?: number;
      cliRunningTurn?: RunningCliTurn;
    } = {
      attempt: nextAttempt,
      timer: null,
      abortController: new AbortController(),
      provider: options.provider,
      wasConflictResolveTurn: options.wasConflictResolveTurn,
      errorReason: options.reason,
      ...(options.unsentPrompt !== undefined ? { unsentPrompt: options.unsentPrompt } : {}),
      ...(options.unsentWorkerInstructions !== undefined
        ? { unsentWorkerInstructions: options.unsentWorkerInstructions }
        : {}),
      ...(options.unsentFallbackPrompt !== undefined
        ? { unsentFallbackPrompt: options.unsentFallbackPrompt }
        : {}),
      ...(options.unsentFallbackWorkerInstructions !== undefined
        ? { unsentFallbackWorkerInstructions: options.unsentFallbackWorkerInstructions }
        : {}),
      ...(options.pendingCleanupPromise !== undefined
        ? { pendingCleanupPromise: options.pendingCleanupPromise }
        : {}),
    };

    this.pendingNetworkRecoveryTasks.set(taskId, entry);
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void this.pollAndResumeAfterNetworkRecovery(taskId, entry);
    }, backoffMs);
    entry.timer.unref?.();

    return true;
  }

  private async pollAndResumeAfterNetworkRecovery(
    taskId: string,
    entry: {
      attempt: number;
      timer: NodeJS.Timeout | null;
      abortController: AbortController;
      provider: AgentProvider;
      wasConflictResolveTurn: boolean;
      errorReason: string;
      unsentPrompt?: string;
      unsentWorkerInstructions?: string;
      unsentFallbackPrompt?: string;
      unsentFallbackWorkerInstructions?: string;
      pendingCleanupPromise?: Promise<void>;
      codexStartGen?: number;
      cliRecoveryGen?: number;
      cliRunningTurn?: RunningCliTurn;
    },
  ): Promise<void> {
    const isActive = () => {
      if (
        this.isShuttingDown ||
        entry.abortController.signal.aborted ||
        this.pendingNetworkRecoveryTasks.get(taskId) !== entry
      ) {
        return false;
      }
      const latest = this.tasks.find((t) => t.id === taskId);
      if (
        !latest ||
        latest.status !== "running" ||
        Boolean(latest.pendingUserAction) ||
        Boolean(latest.activeTurnId) ||
        this.activeCliWorkers.has(taskId)
      ) {
        return false;
      }
      return true;
    };

    if (!isActive()) {
      if (this.pendingNetworkRecoveryTasks.get(taskId) === entry) {
        this.pendingNetworkRecoveryTasks.delete(taskId);
      }
      return;
    }

    const maxAttempts = this.networkRecoveryConfig.maxResumeAttempts;
    const waitStartedAt = this.now();

    while (isActive()) {
      const locale = this.getUiLocale();
      this.updateTask(taskId, (tTask) => {
        tTask.currentStep = t(locale, "taskStep.networkChecking", {
          attempt: entry.attempt,
          max: maxAttempts,
        });
        tTask.updatedAt = new Date().toISOString();
      });
      this.scheduleDeltaBroadcast("task", taskId);

      let online = false;
      try {
        online = this.networkRecoveryConfig.probeConnectivity
          ? await this.networkRecoveryConfig.probeConnectivity(
              entry.provider,
              entry.abortController.signal,
            )
          : await probeNetworkConnectivity(entry.provider, {
              timeoutMs: this.networkRecoveryConfig.probeTimeoutMs,
              signal: entry.abortController.signal,
            });
      } catch {
        online = false;
      }

      if (!isActive()) {
        if (this.pendingNetworkRecoveryTasks.get(taskId) === entry) {
          this.pendingNetworkRecoveryTasks.delete(taskId);
        }
        return;
      }

      if (online) {
        // Keep `entry` in pendingNetworkRecoveryTasks across async resume steps so
        // stopTaskWorker / deleteTask / sendToTaskWorker / update_task can cancel mid-resume.
        await this.resumeTaskAfterNetworkRecovery(taskId, entry);
        return;
      }

      const elapsedMs = Math.max(0, this.now() - waitStartedAt);
      const remainingMs = this.networkRecoveryConfig.maxOfflineWaitMs - elapsedMs;
      if (remainingMs <= 0) {
        this.pendingNetworkRecoveryTasks.delete(taskId);
        this.finalizeNetworkRecoveryFailure(taskId, {
          kind: "timeout",
          provider: entry.provider,
          reason: entry.errorReason,
          wasConflictResolveTurn: entry.wasConflictResolveTurn,
        });
        return;
      }

      this.updateTask(taskId, (tTask) => {
        tTask.currentStep = t(locale, "taskStep.networkWaiting", {
          attempt: entry.attempt,
          max: maxAttempts,
        });
        tTask.updatedAt = new Date().toISOString();
      });
      this.scheduleDeltaBroadcast("task", taskId);

      const pollDelayMs = Math.min(this.networkRecoveryConfig.offlinePollIntervalMs, remainingMs);
      const slept = await this.sleepAbortable(pollDelayMs, entry.abortController.signal);
      if (!slept) return;
    }

    if (this.pendingNetworkRecoveryTasks.get(taskId) === entry) {
      this.pendingNetworkRecoveryTasks.delete(taskId);
    }
  }

  private async resumeTaskAfterNetworkRecovery(
    taskId: string,
    entry: {
      attempt: number;
      timer: NodeJS.Timeout | null;
      abortController: AbortController;
      provider: AgentProvider;
      wasConflictResolveTurn: boolean;
      errorReason: string;
      unsentPrompt?: string;
      unsentWorkerInstructions?: string;
      unsentFallbackPrompt?: string;
      unsentFallbackWorkerInstructions?: string;
      pendingCleanupPromise?: Promise<void>;
      codexStartGen?: number;
      cliRecoveryGen?: number;
      cliRunningTurn?: RunningCliTurn;
    },
  ): Promise<void> {
    let recoveryCodexGen: number | null = null;
    let keepEntryUntilPromptDispatch = false;
    const isRecoveryStillValid = (expectedTurnId?: string | null): boolean => {
      if (this.isShuttingDown || entry.abortController.signal.aborted) return false;
      if (this.pendingNetworkRecoveryTasks.get(taskId) !== entry) return false;
      if (recoveryCodexGen !== null && !this.isCurrentCliWorkerGeneration(taskId, recoveryCodexGen)) {
        return false;
      }
      const latest = this.tasks.find((t) => t.id === taskId);
      if (!latest) return false;
      if (
        latest.status !== "running" ||
        Boolean(latest.pendingUserAction) ||
        this.activeCliWorkers.has(taskId)
      ) {
        return false;
      }
      if (latest.activeTurnId && latest.activeTurnId !== expectedTurnId) {
        return false;
      }
      return true;
    };

    const releaseEntryIfCurrent = (): void => {
      if (this.pendingNetworkRecoveryTasks.get(taskId) === entry) {
        this.pendingNetworkRecoveryTasks.delete(taskId);
      }
    };

    if (!isRecoveryStillValid()) {
      releaseEntryIfCurrent();
      return;
    }

    // Wait for any previous-generation subagent cancellation to finish before resuming the parent worker
    if (entry.pendingCleanupPromise) {
      await entry.pendingCleanupPromise.catch(() => {});
      if (!isRecoveryStillValid()) {
        releaseEntryIfCurrent();
        return;
      }
    }

    const task = this.tasks.find((t) => t.id === taskId)!;
    const maxAttempts = this.networkRecoveryConfig.maxResumeAttempts;
    const locale = this.getUiLocale();

    let codexTurnStarted = false;
    try {
      const matchedProject =
        (task.projectId ? this.projects.find((p) => p.id === task.projectId) : null) ??
        (task.projectPath ? this.projects.find((p) => p.path === task.projectPath) : null);
      const rawProjectPath = task.projectPath ?? matchedProject?.path ?? null;
      const existingProjectPath = rawProjectPath ? canonicalDirectory(rawProjectPath) : null;
      if (!existingProjectPath) {
        releaseEntryIfCurrent();
        this.finalizeNetworkRecoveryFailure(task.id, {
          kind: "resume_error",
          provider: entry.provider,
          reason: `プロジェクトディレクトリが見つからないため自動再開できませんでした: ${rawProjectPath ?? "(未設定)"}`,
          wasConflictResolveTurn: entry.wasConflictResolveTurn,
        });
        return;
      }

      let workerCwd = existingProjectPath;
      if (task.worktreePath) {
        if (!fs.existsSync(task.worktreePath)) {
          releaseEntryIfCurrent();
          this.finalizeNetworkRecoveryFailure(task.id, {
            kind: "resume_error",
            provider: entry.provider,
            reason: `Worktree ディレクトリが見つからないため自動再開できませんでした: ${task.worktreePath}`,
            wasConflictResolveTurn: entry.wasConflictResolveTurn,
          });
          return;
        }
        workerCwd = task.worktreePath;
      }

      const project: Project = matchedProject ?? {
        id: task.projectId ?? "",
        name: task.projectName,
        path: existingProjectPath,
        colorHex: "#6366F1",
        gitBranch: getGitBranchFast(existingProjectPath),
        addedAt: task.createdAt,
      };

      const chosenProvider: AgentProvider = task.provider ?? entry.provider ?? this.workerProvider;
      if (!this.providers[chosenProvider].available) {
        releaseEntryIfCurrent();
        this.finalizeNetworkRecoveryFailure(task.id, {
          kind: "resume_error",
          provider: chosenProvider,
          reason: `${this.providers[chosenProvider].label} が利用できないため自動再開できませんでした。`,
          wasConflictResolveTurn: entry.wasConflictResolveTurn,
        });
        return;
      }

      const rawEffectiveModel =
        task.workerModel ??
        (chosenProvider === this.workerProvider
          ? this.workerModel
          : chosenProvider === "agy"
            ? strongestAgyModel(this.providers.agy.models)
            : this.providers[chosenProvider].models[0]?.model ?? null);
      const effectiveModel =
        chosenProvider === "agy"
          ? this.resolveEffectiveAgyWorkerModel(rawEffectiveModel)
          : rawEffectiveModel;
      const effectiveEffort =
        task.workerEffort ?? (chosenProvider === this.workerProvider ? this.workerEffort : null);

      const hasWorkerMcp = Boolean(this.mcpServer?.getWorkerUrl());
      const canUseSubagents = this.subagentGuardrails.enabled && hasWorkerMcp;
      if (chosenProvider === "codex") {
        recoveryCodexGen = this.bumpCliWorkerGeneration(task.id);
        entry.codexStartGen = recoveryCodexGen;
      }
      const codexResumeWorkerToken =
        chosenProvider === "codex" && hasWorkerMcp && recoveryCodexGen !== null
          ? this.subagentManager.issueWorkerToken({
              taskId: task.id,
              generation: recoveryCodexGen,
              cwd: workerCwd,
              projectName: project.name,
              provider: "codex",
              model: effectiveModel,
              effort: effectiveEffort,
            }).token
          : null;
      const fullWorkerInstructions = buildWorkerDeveloperInstructions({
        projectName: project.name,
        cwd: workerCwd,
        projectPath: project.path,
        worktreeBranch: task.worktreeBranch,
        preferredLanguage: this.preferredLanguage,
        workerChatProtocol: {
          enabled: true,
          workerToken: codexResumeWorkerToken,
          provider: chosenProvider,
        },
        ...(canUseSubagents
          ? {
              subagentProtocol: {
                enabled: true,
                workerToken: codexResumeWorkerToken,
                provider: chosenProvider,
              },
            }
          : {}),
      });

      const sessionResumePrompt =
        entry.unsentPrompt ??
        buildNetworkRecoverySessionResumePrompt(task, {
          attempt: entry.attempt,
          maxAttempts,
          preferredLanguage: this.preferredLanguage,
        });
      const fallbackRerunPrompt =
        entry.unsentFallbackPrompt ??
        buildNetworkRecoveryFallbackPrompt(task, {
          attempt: entry.attempt,
          maxAttempts,
          preferredLanguage: this.preferredLanguage,
        });
      const resumingStep = t(locale, "taskStep.networkResuming", {
        attempt: entry.attempt,
        max: maxAttempts,
      });

      if (entry.wasConflictResolveTurn) {
        this.activeConflictResolveTaskIds.add(task.id);
      }

      if (chosenProvider === "agy" || chosenProvider === "claude") {
        if (!isRecoveryStillValid()) {
          releaseEntryIfCurrent();
          return;
        }
        const hasSavedSession = Boolean(task.workerThreadId);
        const label = chosenProvider === "agy" ? "AGY" : "Claude";
        // Keep `entry` cancellable in pendingNetworkRecoveryTasks until prompt dispatch actually
        // begins (e.g. across AGY ACP resumeSession / setModel awaits) so manual status updates
        // or stops invalidate and abort the in-flight recovery launch before prompt() runs.
        const launched = this.launchCliProjectWorker({
          taskId: task.id,
          provider: chosenProvider,
          project,
          cwd: workerCwd,
          worktreeBranch: task.worktreeBranch ?? null,
          prompt: hasSavedSession ? sessionResumePrompt : fallbackRerunPrompt,
          workerInstructions:
            entry.unsentWorkerInstructions ??
            (hasSavedSession
              ? buildWorkerLanguageInstruction(this.preferredLanguage)
              : fullWorkerInstructions),
          fallbackWorkerInstructions:
            entry.unsentFallbackWorkerInstructions ??
            (hasSavedSession ? fullWorkerInstructions : undefined),
          model: effectiveModel,
          effort: effectiveEffort,
          resumeSessionId: task.workerThreadId,
          fallbackPromptOnResumeFailure: hasSavedSession ? fallbackRerunPrompt : undefined,
          initialStep: resumingStep,
          startActivityTitle: hasSavedSession
            ? `ネットワーク復旧により自動再開 (${label} セッション継続 · 再試行 ${entry.attempt}/${maxAttempts})`
            : `ネットワーク復旧により自動再開 (${label} 新規セッション · 再試行 ${entry.attempt}/${maxAttempts})`,
          startActivityDetail: entry.errorReason,
          onPromptDispatched: () => {
            if (
              this.isShuttingDown ||
              entry.abortController.signal.aborted ||
              this.pendingNetworkRecoveryTasks.get(taskId) !== entry
            ) {
              return;
            }
            releaseEntryIfCurrent();
            const resumedTask = this.tasks.find((tTask) => tTask.id === task.id) ?? task;
            this.appendTaskEventMessage(
              resumedTask,
              t(locale, "taskEvent.networkResumed", {
                attempt: entry.attempt,
                max: maxAttempts,
              }),
              hasSavedSession
                ? `${label} セッションを継続して作業を再開しました。`
                : `${label} 新規セッションで作業を再開しました。`,
              "info",
            );
            this.persist();
            this.broadcastSnapshot();
          },
        });
        if (this.pendingNetworkRecoveryTasks.get(taskId) === entry) {
          entry.cliRecoveryGen = launched.generation;
          entry.cliRunningTurn = launched.running;
          keepEntryUntilPromptDispatch = true;
        }
        return;
      }

      await this.ensureCodexWorkerConnected();
      if (!isRecoveryStillValid()) {
        releaseEntryIfCurrent();
        return;
      }
      if (!this.workerClient.isConnected()) {
        throw new Error("Codex Worker network connection unavailable (ECONNRESET)");
      }

      let threadId: string | null = null;
      let turnId: string | null = null;
      let usedSessionResume = false;
      let resumeFallbackNote: string | null = null;
      let boundPendingThreadId: string | null = null;
      if (recoveryCodexGen !== null) {
        this.codexInFlightTurnStartTasks.set(task.id, recoveryCodexGen);
      }

      this.codexWorkerStartingCount += 1;
      try {
        if (task.workerThreadId) {
          let resumedThreadId: string | null = null;
          try {
            resumedThreadId = await this.workerClient.resumeThread({
              threadId: task.workerThreadId,
              cwd: workerCwd,
              model: effectiveModel,
              developerInstructions: fullWorkerInstructions,
            });
          } catch (resumeErr) {
            if (!isRecoveryStillValid()) {
              return;
            }
            const resumeErrMsg =
              resumeErr instanceof Error ? resumeErr.message : String(resumeErr);
            // ONLY fall back to a fresh thread when the saved thread is confirmed missing/expired/unsupported.
            // Auth, quota, transient network, and timeout errors MUST NOT silently spin up a fresh thread.
            if (!isSessionNotFoundOrUnsupportedResumeError(resumeErrMsg)) {
              throw resumeErr;
            }
            resumeFallbackNote = resumeErrMsg;
          }

          if (!isRecoveryStillValid()) {
            return;
          }

          if (resumedThreadId) {
            this.loadedCodexWorkerThreadIds.add(resumedThreadId);
            if (recoveryCodexGen !== null) {
              boundPendingThreadId = resumedThreadId;
              this.bindCodexPendingThread(resumedThreadId, task.id, recoveryCodexGen);
            }
            codexTurnStarted = true;
            const startedTurnId = await this.workerClient.startTurn({
              threadId: resumedThreadId,
              text: sessionResumePrompt,
              model: effectiveModel,
              effort: effectiveEffort,
            });
            // If turn/completed for this exact turn already ran OR manual steering took over
            // ownership of this turn before startTurn's continuation resumed, leave it intact.
            if (
              this.completedCodexWorkerTurnIds.has(startedTurnId) ||
              this.steeredCodexWorkerTurnIds.has(startedTurnId)
            ) {
              releaseEntryIfCurrent();
              return;
            }
            if (!isRecoveryStillValid(startedTurnId)) {
              const alreadyCancelled = this.cancelledCodexWorkerTurnIds.has(startedTurnId);
              this.markCancelledCodexWorkerTurn(startedTurnId);
              this.clearCancelledCodexActiveTurn(task.id, startedTurnId);
              if (!alreadyCancelled) {
                await this.workerClient.interruptTurn(resumedThreadId, startedTurnId).catch(() => {});
              }
              return;
            }
            threadId = resumedThreadId;
            turnId = startedTurnId;
            usedSessionResume = true;
          }
        }

        if (!isRecoveryStillValid(turnId)) return;

        if (!threadId || !turnId) {
          const freshThreadId = await this.workerClient.startThread({
            cwd: workerCwd,
            model: effectiveModel,
            developerInstructions: fullWorkerInstructions,
          });
          if (!isRecoveryStillValid()) return;
          this.loadedCodexWorkerThreadIds.add(freshThreadId);
          // Bind the new thread BEFORE startTurn so early turn/started & turn/completed notifications route to this task
          if (recoveryCodexGen !== null) {
            boundPendingThreadId = freshThreadId;
            this.bindCodexPendingThread(freshThreadId, task.id, recoveryCodexGen);
          }
          codexTurnStarted = true;
          const freshTurnId = await this.workerClient.startTurn({
            threadId: freshThreadId,
            text: fallbackRerunPrompt,
            model: effectiveModel,
            effort: effectiveEffort,
          });
          if (
            this.completedCodexWorkerTurnIds.has(freshTurnId) ||
            this.steeredCodexWorkerTurnIds.has(freshTurnId)
          ) {
            releaseEntryIfCurrent();
            return;
          }
          if (!isRecoveryStillValid(freshTurnId)) {
            const alreadyCancelled = this.cancelledCodexWorkerTurnIds.has(freshTurnId);
            this.markCancelledCodexWorkerTurn(freshTurnId);
            this.clearCancelledCodexActiveTurn(task.id, freshTurnId);
            if (!alreadyCancelled) {
              await this.workerClient.interruptTurn(freshThreadId, freshTurnId).catch(() => {});
            }
            return;
          }
          threadId = freshThreadId;
          turnId = freshTurnId;
          usedSessionResume = false;
        }
      } finally {
        this.codexWorkerStartingCount = Math.max(0, this.codexWorkerStartingCount - 1);
        if (recoveryCodexGen !== null) {
          if (this.codexInFlightTurnStartTasks.get(task.id) === recoveryCodexGen) {
            this.codexInFlightTurnStartTasks.delete(task.id);
          }
          this.releaseCodexPendingThread(boundPendingThreadId, task.id, recoveryCodexGen);
        }
      }

      if (
        turnId &&
        (this.completedCodexWorkerTurnIds.has(turnId) ||
          this.steeredCodexWorkerTurnIds.has(turnId))
      ) {
        releaseEntryIfCurrent();
        return;
      }

      if (!isRecoveryStillValid(turnId)) {
        if (threadId && turnId) {
          const alreadyCancelled = this.cancelledCodexWorkerTurnIds.has(turnId);
          this.markCancelledCodexWorkerTurn(turnId);
          this.clearCancelledCodexActiveTurn(task.id, turnId);
          if (!alreadyCancelled) {
            await this.workerClient.interruptTurn(threadId, turnId).catch(() => {});
          }
        }
        releaseEntryIfCurrent();
        return;
      }

      releaseEntryIfCurrent();

      const now = new Date().toISOString();
      this.codexWorkerLastError.delete(task.id);
      this.userStoppedCodexTaskIds.delete(task.id);
      const latestBeforeCommit = this.tasks.find((tTask) => tTask.id === task.id);
      const turnAlreadyStartedEarly = Boolean(
        turnId && latestBeforeCommit?.activeTurnId === turnId,
      );
      if (!turnAlreadyStartedEarly) {
        this.codexWorkerOutputTrackers.set(task.id, {
          collector: new WorkerOutputCollector(),
          activeItemId: null,
        });
      }
      this.updateTask(task.id, (tTask) => {
        this.preserveLastSucceededFinalReportBeforeTurnMutation(tTask);
        tTask.workerThreadId = threadId;
        tTask.activeTurnId = turnId;
        tTask.provider = "codex";
        tTask.status = "running";
        tTask.autoResumeOnStartup = false;
        tTask.pendingUnsentPrompt = null;
        if (!turnAlreadyStartedEarly) {
          tTask.latestOutput = "";
          tTask.finalReport = null;
          tTask.progressMessages = [];
          tTask.currentStep = resumingStep;
        }
        appendTaskActivity(tTask.activities, {
          id: crypto.randomUUID(),
          kind: "system",
          title: usedSessionResume
            ? `ネットワーク復旧により自動再開 (Codex セッション継続 · 再試行 ${entry.attempt}/${maxAttempts})`
            : `ネットワーク復旧により自動再開 (Codex 新規セッション · 再試行 ${entry.attempt}/${maxAttempts})`,
          detail: resumeFallbackNote
            ? `既存スレッドの復元に失敗したため新規セッションで再開: ${resumeFallbackNote}`
            : usedSessionResume
              ? `thread=${threadId}`
              : fallbackRerunPrompt.slice(0, 300),
          timestamp: now,
        });
        tTask.updatedAt = now;
      });
      const resumedTask = this.tasks.find((tTask) => tTask.id === task.id) ?? task;
      this.appendTaskEventMessage(
        resumedTask,
        t(locale, "taskEvent.networkResumed", {
          attempt: entry.attempt,
          max: maxAttempts,
        }),
        usedSessionResume
          ? "Codex セッションを継続して作業を再開しました。"
          : "Codex 新規セッションで作業を再開しました。",
        "info",
      );
      this.persist();
      this.broadcastSnapshot();
    } catch (err) {
      if (!isRecoveryStillValid()) {
        releaseEntryIfCurrent();
        return;
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (
        detectTransientNetworkError({
          ok: false,
          errorMessage: msg,
          provider: entry.provider,
        }).isTransient
      ) {
        this.handleTransientWorkerNetworkError(task.id, {
          provider: entry.provider,
          reason: msg,
          wasConflictResolveTurn: entry.wasConflictResolveTurn,
          ...(!codexTurnStarted && entry.unsentPrompt !== undefined
            ? {
                unsentPrompt: entry.unsentPrompt,
                unsentWorkerInstructions: entry.unsentWorkerInstructions,
                unsentFallbackPrompt: entry.unsentFallbackPrompt,
                unsentFallbackWorkerInstructions: entry.unsentFallbackWorkerInstructions,
              }
            : {}),
        });
        return;
      }
      releaseEntryIfCurrent();
      this.finalizeNetworkRecoveryFailure(task.id, {
        kind: "resume_error",
        provider: entry.provider,
        reason: msg,
        wasConflictResolveTurn: entry.wasConflictResolveTurn,
      });
    } finally {
      if (!keepEntryUntilPromptDispatch) {
        releaseEntryIfCurrent();
      }
    }
  }

  private finalizeNetworkRecoveryFailure(
    taskId: string,
    options: {
      kind: "exhausted" | "timeout" | "resume_error";
      provider: AgentProvider;
      reason: string;
      wasConflictResolveTurn: boolean;
    },
  ): void {
    this.cancelPendingNetworkRecovery(taskId, { resetAttempts: true });
    this.activeConflictResolveTaskIds.delete(taskId);
    this.activeReviewFixLoopState.delete(taskId);
    void this.subagentManager.cancelAllForTask(
      taskId,
      "親ワーカーのネットワーク復旧に失敗したため中断されました",
    );

    const locale = this.getUiLocale();
    const maxAttempts = this.networkRecoveryConfig.maxResumeAttempts;
    const eventLabel =
      options.kind === "exhausted"
        ? t(locale, "taskEvent.networkRetryExhausted", { max: maxAttempts })
        : options.kind === "timeout"
          ? t(locale, "taskEvent.networkWaitTimedOut")
          : t(locale, "taskEvent.autoResumeFailed");

    if (options.wasConflictResolveTurn) {
      this.updateTask(taskId, (tTask) => {
        if (tTask.lastSucceededFinalReport === undefined) {
          tTask.lastSucceededFinalReport = null;
        }
      });
      this.finalizeConflictResolutionFailure(taskId, `${eventLabel}: ${options.reason}`);
      return;
    }

    const now = new Date().toISOString();
    let failedTask: AgentTask | undefined;
    this.updateTask(taskId, (tTask) => {
      if (tTask.lastSucceededFinalReport === undefined) {
        tTask.lastSucceededFinalReport = null;
      }
      tTask.status = "failed";
      tTask.activeTurnId = null;
      tTask.autoResumeOnStartup = false;
      tTask.pendingUnsentPrompt = null;
      tTask.currentStep = t(locale, "taskStep.failed");
      appendTaskActivity(tTask.activities, {
        id: crypto.randomUUID(),
        kind: "error",
        title: eventLabel,
        detail: options.reason,
        timestamp: now,
      });
      tTask.updatedAt = now;
      failedTask = tTask;
    });

    if (failedTask) {
      this.appendTaskEventMessage(
        failedTask,
        eventLabel,
        options.reason || t(locale, "taskEvent.noOutput"),
        "failed",
      );
    }
    this.persist();
    this.broadcastSnapshot();
  }

  public async sendToTaskWorker(
    taskIdOrCode: string,
    prompt: string,
    internalOptions?: {
      preserveReviewFixLoop?: boolean;
      selfContainedTaskContext?: boolean;
    },
  ): Promise<{
    ok: boolean;
    status?: "steered" | "sent";
    provider?: AgentProvider;
    taskId?: string;
    taskCode?: string;
    turnId?: string;
    error?: string;
  }> {
    const trimmedPrompt = prompt.trim();
    const task = this.resolveTaskByIdOrCode(taskIdOrCode);
    if (!task || !trimmedPrompt) {
      return { ok: false, error: "Task not found" };
    }

    if (!internalOptions?.preserveReviewFixLoop) {
      this.activeReviewFixLoopState.delete(task.id);
      if (this.reviewManager.isReviewRunning(task.id)) {
        await this.reviewManager.cancelReview(task.id);
      }
    }

    this.pendingAutoResumeTaskIds = this.pendingAutoResumeTaskIds.filter(
      (id) => id !== task.id,
    );
    const taskCode = formatTaskCode(task.taskNumber);
    const prov: AgentProvider = task.provider ?? "codex";
    // If a Codex recovery turn already received turn/started and we are about to steer that
    // exact turn in-place, hand off ownership to manual steering BEFORE cancelling the pending
    // recovery so neither cancellation nor a late startTurn response interrupts the steered turn.
    const steerTargetTurnId =
      prov === "codex" && task.status === "running" && task.workerThreadId && task.activeTurnId
        ? task.activeTurnId
        : null;
    if (steerTargetTurnId) {
      this.markSteeredCodexWorkerTurn(steerTargetTurnId);
    }
    const hadPendingNetworkRecovery = this.cancelPendingNetworkRecovery(task.id, {
      resetAttempts: true,
    });
    this.userStoppedCodexTaskIds.delete(task.id);

    if (prov === "agy" || prov === "claude") {
      const project =
        (task.projectId ? this.projects.find((p) => p.id === task.projectId) : null) ??
        (task.projectPath
          ? {
              id: task.projectId ?? "",
              name: task.projectName,
              path: task.projectPath,
              colorHex: "#6366F1",
              gitBranch: null,
              addedAt: task.createdAt,
            }
          : null);
      if (!project) {
        return { ok: false, error: "Task project path unavailable" };
      }

      const workerCwd = resolveTaskWorkingDir(task) ?? project.path;
      const label = prov === "agy" ? "AGY" : "Claude";
      const existingWorker = this.activeCliWorkers.get(task.id);
      const isSteer = Boolean(existingWorker);

      if (existingWorker) {
        // Supersede the previous run BEFORE cancelling so its late/sync callbacks are ignored
        // and cannot clobber the replacement worker or mark the task failed/needs_review.
        const steerGen = this.bumpCliWorkerGeneration(task.id);
        this.activeCliWorkers.delete(task.id);
        await this.subagentManager.cancelAllForTask(
          task.id,
          "親タスクへのステア指示により中断されました",
        );
        this.cleanupWorkerClaudeMcpConfig(task.id);
        existingWorker.cancel();
        await this.waitForCliWorkerExit(existingWorker, 1500);
        if (this.isShuttingDown || !this.isCurrentCliWorkerGeneration(task.id, steerGen)) {
          return {
            ok: true,
            status: "steered",
            provider: prov,
            taskId: task.id,
            taskCode,
          };
        }
      }

      const latestTask = this.tasks.find((t) => t.id === task.id);
      if (!latestTask) {
        return { ok: false, error: "Task not found" };
      }

      const originalPrompt = latestTask.workerPrompt ?? null;
      const resumeSessionId = latestTask.workerThreadId ?? null;
      const canUseSubagents =
        this.subagentGuardrails.enabled && Boolean(this.mcpServer?.getWorkerUrl());
      const fullWorkerInstructions = buildWorkerDeveloperInstructions({
        projectName: project.name,
        cwd: workerCwd,
        projectPath: project.path,
        worktreeBranch: latestTask.worktreeBranch,
        preferredLanguage: this.preferredLanguage,
        ...(canUseSubagents
          ? {
              subagentProtocol: {
                enabled: true,
                provider: prov,
              },
            }
          : {}),
      });
      const workerInstructions = resumeSessionId
        ? buildWorkerLanguageInstruction(this.preferredLanguage)
        : fullWorkerInstructions;

      const fallbackOriginalPrompt = internalOptions?.selfContainedTaskContext
        ? null
        : originalPrompt;

      const effectivePrompt = isSteer
        ? buildCliSteerPrompt({
            originalPrompt: fallbackOriginalPrompt,
            steerPrompt: trimmedPrompt,
            hasResumeSession: Boolean(resumeSessionId),
          })
        : resumeSessionId
          ? trimmedPrompt
          : buildCliFallbackFollowUpPrompt({
              originalPrompt: fallbackOriginalPrompt,
              followUpPrompt: trimmedPrompt,
            });

      const fallbackPromptOnResumeFailure = resumeSessionId
        ? isSteer
          ? buildCliSteerPrompt({
              originalPrompt: fallbackOriginalPrompt,
              steerPrompt: trimmedPrompt,
              hasResumeSession: false,
            })
          : buildCliFallbackFollowUpPrompt({
              originalPrompt: fallbackOriginalPrompt,
              followUpPrompt: trimmedPrompt,
            })
        : undefined;

      this.pendingUserActionTaskIds.delete(latestTask.id);
      this.updateTask(latestTask.id, (t) => {
        if (!t.workerPrompt && !internalOptions?.selfContainedTaskContext) {
          t.workerPrompt = trimmedPrompt;
        }
        t.lastWorkerPrompt = trimmedPrompt;
        t.pendingUserAction = null;
        t.pendingUnsentPrompt = null;
        t.autoResumeOnStartup = false;
      });

      this.launchCliProjectWorker({
        taskId: latestTask.id,
        provider: prov,
        project,
        cwd: workerCwd,
        worktreeBranch: latestTask.worktreeBranch ?? null,
        prompt: effectivePrompt,
        workerInstructions,
        fallbackWorkerInstructions: resumeSessionId ? fullWorkerInstructions : undefined,
        model:
          prov === "agy"
            ? this.resolveEffectiveAgyWorkerModel(
                latestTask.workerModel ?? (prov === this.workerProvider ? this.workerModel : null),
              )
            : latestTask.workerModel ?? (prov === this.workerProvider ? this.workerModel : null),
        effort: latestTask.workerEffort ?? (prov === this.workerProvider ? this.workerEffort : null),
        resumeSessionId,
        fallbackPromptOnResumeFailure,
        initialStep: isSteer ? "ステア指示を反映中..." : "追加指示を実行中...",
        startActivityTitle: isSteer ? `Steered worker (${label})` : `Follow-up sent (${label})`,
        startActivityDetail: trimmedPrompt.slice(0, 300),
      });

      return {
        ok: true,
        status: isSteer ? "steered" : "sent",
        provider: prov,
        taskId: latestTask.id,
        taskCode,
      };
    }

    // Codex worker: steer active turn in-place when running, otherwise start a new turn.
    if (!task.workerThreadId) {
      return { ok: false, error: "Worker thread not found" };
    }

    const model = task.workerModel ?? this.workerModel;
    const effort = task.workerEffort ?? this.workerEffort;
    const codexFollowUpBaseText = `${trimmedPrompt}\n\n${buildWorkerLanguageInstruction(this.preferredLanguage)}`;

    let interruptedPreviousTurnId: string | null = null;
    if (task.status === "running" && task.activeTurnId) {
      const expectedSteerTurnId = task.activeTurnId;
      const steerOpGen = this.bumpCliWorkerGeneration(task.id);
      try {
        const steeredTurnId = await this.workerClient.steerTurn({
          threadId: task.workerThreadId,
          expectedTurnId: expectedSteerTurnId,
          text: codexFollowUpBaseText,
        });
        this.markSteeredCodexWorkerTurn(steeredTurnId);
        if (
          this.isShuttingDown ||
          !this.isCurrentCliWorkerGeneration(task.id, steerOpGen) ||
          this.cancelledCodexWorkerTurnIds.has(steeredTurnId) ||
          !this.tasks.some((t) => t.id === task.id)
        ) {
          return { ok: false, error: "Task was stopped or superseded while steering worker" };
        }
        if (this.completedCodexWorkerTurnIds.has(steeredTurnId)) {
          return {
            ok: true,
            status: "steered",
            provider: "codex",
            taskId: task.id,
            taskCode,
            turnId: steeredTurnId,
          };
        }
        const now = new Date().toISOString();
        this.pendingUserActionTaskIds.delete(task.id);
        this.updateTask(task.id, (t) => {
          t.status = "running";
          t.pendingUserAction = null;
          t.autoResumeOnStartup = false;
          if (!t.workerPrompt && !internalOptions?.selfContainedTaskContext) {
            t.workerPrompt = trimmedPrompt;
          }
          t.lastWorkerPrompt = trimmedPrompt;
          t.activeTurnId = steeredTurnId;
          t.currentStep = "ステア指示を反映中...";
          appendTaskActivity(t.activities, {
            id: crypto.randomUUID(),
            kind: "system",
            title: "Steered worker (Codex)",
            detail: trimmedPrompt.slice(0, 300),
            timestamp: now,
          });
          t.updatedAt = now;
        });
        this.persist();
        this.broadcastSnapshot();
        return {
          ok: true,
          status: "steered",
          provider: "codex",
          taskId: task.id,
          taskCode,
          turnId: steeredTurnId,
        };
      } catch {
        this.steeredCodexWorkerTurnIds.delete(expectedSteerTurnId);
        // If the task was stopped, deleted, or superseded while steerTurn was in-flight,
        // abort cleanly instead of launching a brand-new replacement turn.
        if (
          this.isShuttingDown ||
          !this.isCurrentCliWorkerGeneration(task.id, steerOpGen) ||
          this.cancelledCodexWorkerTurnIds.has(expectedSteerTurnId) ||
          this.manuallyOverriddenCodexTurnIds.has(expectedSteerTurnId) ||
          !this.tasks.some((t) => t.id === task.id)
        ) {
          return { ok: false, error: "Task was stopped or superseded while steering worker" };
        }
        // Fallback gracefully: if the turn is still active, interrupt it before starting a new turn.
        const latest = this.tasks.find((t) => t.id === task.id);
        if (latest?.status === "running" && latest.workerThreadId && latest.activeTurnId) {
          interruptedPreviousTurnId = latest.activeTurnId;
          this.markCancelledCodexWorkerTurn(interruptedPreviousTurnId);
          this.codexWorkerLastError.delete(task.id);
          await this.workerClient
            .interruptTurn(latest.workerThreadId, interruptedPreviousTurnId)
            .catch(() => {});
          this.updateTask(task.id, (tTask) => {
            if (tTask.activeTurnId === interruptedPreviousTurnId) {
              tTask.activeTurnId = null;
            }
          });
          if (
            this.isShuttingDown ||
            !this.isCurrentCliWorkerGeneration(task.id, steerOpGen) ||
            !this.tasks.some((t) => t.id === task.id)
          ) {
            return { ok: false, error: "Task was stopped or superseded while steering worker" };
          }
        }
      }
    }

    const manualCodexGen = this.bumpCliWorkerGeneration(task.id);
    this.codexInFlightTurnStartTasks.set(task.id, manualCodexGen);
    const followUpCwd = resolveTaskWorkingDir(task) ?? task.projectPath ?? process.cwd();
    const codexFollowUpToken = this.mcpServer?.getWorkerUrl()
      ? this.subagentManager.issueWorkerToken({
          taskId: task.id,
          generation: manualCodexGen,
          cwd: followUpCwd,
          projectName: task.projectName,
          provider: "codex",
          model,
          effort,
        }).token
      : null;
    const codexFollowUpText = codexFollowUpToken
      ? `${codexFollowUpBaseText}\n\n[Worker MCP Session Token]: ${codexFollowUpToken} (pass as \`worker_token\` when calling any Conductor Worker MCP tool such as \`request_user_action\`, \`send_message_to_chat\`, scheduled jobs, Inbox, Settings, Browser, Projects/Tasks, or subagent tools)`
      : codexFollowUpBaseText;

    let effectiveThreadId = task.workerThreadId;
    let boundManualThreadId: string | null = null;
    let turnId: string;
    this.codexWorkerStartingCount += 1;
    try {
      await this.ensureCodexWorkerConnected();
      const shouldResumeFirst =
        this.codexWorkerHasRestarted &&
        !this.loadedCodexWorkerThreadIds.has(task.workerThreadId) &&
        typeof this.workerClient.resumeThread === "function";

      if (shouldResumeFirst) {
        effectiveThreadId = await this.workerClient.resumeThread({
          threadId: task.workerThreadId,
          cwd: followUpCwd,
          model,
        });
        this.loadedCodexWorkerThreadIds.add(effectiveThreadId);
        boundManualThreadId = effectiveThreadId;
        this.bindCodexPendingThread(effectiveThreadId, task.id, manualCodexGen);
        turnId = await this.workerClient.startTurn({
          threadId: effectiveThreadId,
          text: codexFollowUpText,
          model,
          effort,
        });
      } else {
        try {
          boundManualThreadId = effectiveThreadId;
          this.bindCodexPendingThread(effectiveThreadId, task.id, manualCodexGen);
          turnId = await this.workerClient.startTurn({
            threadId: effectiveThreadId,
            text: codexFollowUpText,
            model,
            effort,
          });
          this.loadedCodexWorkerThreadIds.add(effectiveThreadId);
        } catch (startErr) {
          if (typeof this.workerClient.resumeThread !== "function") {
            throw startErr;
          }
          this.releaseCodexPendingThread(boundManualThreadId, task.id, manualCodexGen);
          effectiveThreadId = await this.workerClient.resumeThread({
            threadId: task.workerThreadId,
            cwd: followUpCwd,
            model,
          });
          this.loadedCodexWorkerThreadIds.add(effectiveThreadId);
          boundManualThreadId = effectiveThreadId;
          this.bindCodexPendingThread(effectiveThreadId, task.id, manualCodexGen);
          turnId = await this.workerClient.startTurn({
            threadId: effectiveThreadId,
            text: codexFollowUpText,
            model,
            effort,
          });
        }
      }
    } catch (sendErr) {
      const errMsg = sendErr instanceof Error ? sendErr.message : String(sendErr);
      if (
        !this.isShuttingDown &&
        this.isCurrentCliWorkerGeneration(task.id, manualCodexGen) &&
        !internalOptions?.preserveReviewFixLoop
      ) {
        const latest = this.tasks.find((t) => t.id === task.id);
        if (
          latest &&
          (hadPendingNetworkRecovery ||
            interruptedPreviousTurnId !== null ||
            (latest.status === "running" && !latest.activeTurnId))
        ) {
          const locale = this.getUiLocale();
          const failNow = new Date().toISOString();
          let failedTask: AgentTask | undefined;
          this.updateTask(task.id, (tTask) => {
            if (tTask.lastSucceededFinalReport === undefined) {
              tTask.lastSucceededFinalReport = null;
            }
            tTask.status = "failed";
            tTask.activeTurnId = null;
            tTask.autoResumeOnStartup = false;
            tTask.pendingUnsentPrompt = null;
            tTask.currentStep = t(locale, "taskStep.failed");
            appendTaskActivity(tTask.activities, {
              id: crypto.randomUUID(),
              kind: "error",
              title: "追加指示の送信に失敗 (Codex)",
              detail: errMsg,
              timestamp: failNow,
            });
            tTask.updatedAt = failNow;
            failedTask = tTask;
          });
          if (failedTask) {
            this.appendTaskEventMessage(
              failedTask,
              t(locale, "taskEvent.failed"),
              errMsg || t(locale, "taskEvent.noOutput"),
              "failed",
            );
          }
          this.persist();
          this.broadcastSnapshot();
        }
      }
      return { ok: false, error: errMsg };
    } finally {
      this.codexWorkerStartingCount = Math.max(0, this.codexWorkerStartingCount - 1);
      if (this.codexInFlightTurnStartTasks.get(task.id) === manualCodexGen) {
        this.codexInFlightTurnStartTasks.delete(task.id);
      }
      this.releaseCodexPendingThread(boundManualThreadId, task.id, manualCodexGen);
    }

    // If the manual turn ALREADY completed (succeeded, failed, or scheduled a new recovery wait)
    // or was steered again before startTurn's await continuation ran, preserve its state without clobbering it!
    if (
      this.completedCodexWorkerTurnIds.has(turnId) ||
      this.steeredCodexWorkerTurnIds.has(turnId)
    ) {
      const now = new Date().toISOString();
      this.updateTask(task.id, (t) => {
        t.workerThreadId = effectiveThreadId;
        if (!t.workerPrompt && !internalOptions?.selfContainedTaskContext) {
          t.workerPrompt = trimmedPrompt;
        }
        t.lastWorkerPrompt = trimmedPrompt;
        appendTaskActivity(t.activities, {
          id: crypto.randomUUID(),
          kind: "system",
          title: "Follow-up sent (Codex)",
          detail: trimmedPrompt.slice(0, 300),
          timestamp: now,
        });
        t.updatedAt = now;
      });
      this.persist();
      this.broadcastSnapshot();
      return {
        ok: true,
        status: "sent",
        provider: "codex",
        taskId: task.id,
        taskCode,
        turnId,
      };
    }

    if (
      this.isShuttingDown ||
      !this.isCurrentCliWorkerGeneration(task.id, manualCodexGen) ||
      !this.tasks.some((t) => t.id === task.id)
    ) {
      const alreadyCancelled = this.cancelledCodexWorkerTurnIds.has(turnId);
      this.markCancelledCodexWorkerTurn(turnId);
      this.clearCancelledCodexActiveTurn(task.id, turnId);
      if (!alreadyCancelled) {
        await this.workerClient.interruptTurn(effectiveThreadId, turnId).catch(() => {});
      }
      return { ok: false, error: "Task was stopped or superseded while sending follow-up" };
    }

    // Old recovery was already cancelled before starting this manual turn; preserve any early turn/started stream
    const latestBeforeCommit = this.tasks.find((t) => t.id === task.id);
    const manualTurnAlreadyStartedEarly = Boolean(
      turnId && latestBeforeCommit?.activeTurnId === turnId,
    );
    this.codexWorkerLastError.delete(task.id);
    const now = new Date().toISOString();
    this.pendingUserActionTaskIds.delete(task.id);
    if (!manualTurnAlreadyStartedEarly) {
      this.codexWorkerOutputTrackers.set(task.id, {
        collector: new WorkerOutputCollector(),
        activeItemId: null,
      });
    }
    this.updateTask(task.id, (t) => {
      this.preserveLastSucceededFinalReportBeforeTurnMutation(t);
      t.status = "running";
      t.workerThreadId = effectiveThreadId;
      t.pendingUserAction = null;
      t.pendingUnsentPrompt = null;
      t.autoResumeOnStartup = false;
      if (!t.workerPrompt && !internalOptions?.selfContainedTaskContext) {
        t.workerPrompt = trimmedPrompt;
      }
      t.lastWorkerPrompt = trimmedPrompt;
      t.activeTurnId = turnId;
      if (!manualTurnAlreadyStartedEarly) {
        t.latestOutput = "";
        t.finalReport = null;
        t.progressMessages = [];
        t.currentStep = "追加指示を実行中...";
      }
      appendTaskActivity(t.activities, {
        id: crypto.randomUUID(),
        kind: "system",
        title: "Follow-up sent (Codex)",
        detail: trimmedPrompt.slice(0, 300),
        timestamp: now,
      });
      t.updatedAt = now;
    });
    this.persist();
    this.broadcastSnapshot();
    return {
      ok: true,
      status: "sent",
      provider: "codex",
      taskId: task.id,
      taskCode,
      turnId,
    };
  }

  private launchCliProjectWorker(args: {
    taskId: string;
    provider: "agy" | "claude";
    project: Project;
    cwd: string;
    worktreeBranch: string | null;
    prompt: string;
    workerInstructions: string;
    fallbackWorkerInstructions?: string;
    model: string | null;
    effort: string | null;
    resumeSessionId: string | null;
    fallbackPromptOnResumeFailure?: string;
    retriedWithoutResume?: boolean;
    initialStep?: string;
    startActivityTitle?: string;
    startActivityDetail?: string;
    onPromptDispatched?: () => void;
  }): { generation: number; running: RunningCliTurn } {
    const label = args.provider === "agy" ? "AGY" : "Claude";
    const generation = this.bumpCliWorkerGeneration(args.taskId);
    const outputCollector = new WorkerOutputCollector();
    let sawOutput = false;
    let finishedSync = false;
    this.pendingUserActionTaskIds.delete(args.taskId);
    this.updateTask(args.taskId, (t) => {
      this.preserveLastSucceededFinalReportBeforeTurnMutation(t);
      t.provider = args.provider;
      t.status = "running";
      t.pendingUserAction = null;
      t.autoResumeOnStartup = false;
      t.latestOutput = "";
      t.finalReport = null;
      t.progressMessages = [];
      t.currentStep = args.initialStep ?? `${label} で作業中...`;
      appendTaskActivity(t.activities, {
        id: crypto.randomUUID(),
        kind: "system",
        title:
          args.startActivityTitle ??
          (args.worktreeBranch
            ? `${label} worker started in ${args.project.name} (${args.worktreeBranch})`
            : `${label} worker started in ${args.project.name}`),
        detail: args.startActivityDetail ?? args.prompt.slice(0, 300),
        timestamp: new Date().toISOString(),
      });
      t.updatedAt = new Date().toISOString();
    });
    this.persist();
    this.broadcastSnapshot();

    const callbacks = {
      onSessionId: (sid: string) => {
        if (this.isShuttingDown || !this.isCurrentCliWorkerGeneration(args.taskId, generation)) {
          return;
        }
        let changed = false;
        this.updateTask(args.taskId, (t) => {
          if (t.workerThreadId !== sid) {
            t.workerThreadId = sid;
            changed = true;
          }
        });
        if (changed) {
          this.schedulePersist();
        }
      },
      onTextDelta: (delta: string) => {
        if (this.isShuttingDown || !this.isCurrentCliWorkerGeneration(args.taskId, generation)) {
          return;
        }
        sawOutput = true;
        const awaitingUserAction = this.pendingUserActionTaskIds.has(args.taskId);
        const liveText = outputCollector.appendDelta(delta);
        this.updateTask(args.taskId, (t) => {
          t.latestOutput = liveText;
          if (!awaitingUserAction) {
            t.currentStep = `${label} が報告を生成中...`;
          }
          t.updatedAt = new Date().toISOString();
        });
        this.scheduleDeltaBroadcast("task", args.taskId);
      },
      onTurnBoundary: () => {
        if (this.isShuttingDown || !this.isCurrentCliWorkerGeneration(args.taskId, generation)) {
          return;
        }
        const now = new Date().toISOString();
        const sealed = outputCollector.sealCurrentAsProgress(now, () => crypto.randomUUID());
        if (!sealed) return;
        const progressSnapshot = outputCollector.getProgressMessages();
        this.updateTask(args.taskId, (t) => {
          t.progressMessages = progressSnapshot;
          t.latestOutput = "";
          t.updatedAt = now;
        });
        this.scheduleDeltaBroadcast("task", args.taskId);
      },
      onToolEvent: (ev: {
        id: string;
        name: string;
        detail?: string;
        completed: boolean;
        isError?: boolean;
      }) => {
        if (this.isShuttingDown || !this.isCurrentCliWorkerGeneration(args.taskId, generation)) {
          return;
        }
        sawOutput = true;
        const awaitingUserAction = this.pendingUserActionTaskIds.has(args.taskId);
        const now = new Date().toISOString();
        const sealed = outputCollector.sealCurrentAsProgress(now, () => crypto.randomUUID());
        const progressSnapshot = sealed ? outputCollector.getProgressMessages() : null;
        this.updateTask(args.taskId, (t) => {
          if (progressSnapshot) {
            t.progressMessages = progressSnapshot;
            t.latestOutput = "";
          }
          if (!awaitingUserAction) {
            t.currentStep = ev.completed ? `完了: ${ev.name}` : `実行中: ${ev.name}`;
          }
          if (ev.completed) {
            appendTaskActivity(t.activities, {
              id: crypto.randomUUID(),
              kind: ev.isError ? "error" : "command",
              title: ev.name,
              detail: ev.detail ?? null,
              timestamp: now,
            });
          }
          t.updatedAt = now;
        });
        this.scheduleDeltaBroadcast("task", args.taskId);
      },
      onRateLimit: (window: ProviderQuotaWindow) => {
        if (args.provider === "claude") {
          this.recordClaudeRateLimitWindow(window);
        }
      },
      onComplete: (outcome: {
        ok: boolean;
        finalText: string;
        progressMessages?: string[];
        errorMessage?: string;
        interrupted?: boolean;
        usage?: CliTurnUsage;
        promptDispatched?: boolean;
      }) => {
        if (!this.isCurrentCliWorkerGeneration(args.taskId, generation)) {
          return;
        }
        finishedSync = true;
        this.activeCliWorkers.delete(args.taskId);
        if (this.pendingNetworkRecoveryTasks.get(args.taskId)?.cliRecoveryGen === generation) {
          this.pendingNetworkRecoveryTasks.delete(args.taskId);
        }
        this.cleanupWorkerClaudeMcpConfig(args.taskId);
        const subagentCleanupPromise = this.subagentManager
          .cancelAllForTask(
            args.taskId,
            outcome.ok ? "親ワーカーが完了しました" : "親ワーカーが終了しました",
          )
          .then(() => undefined)
          .catch(() => undefined);
        if (this.isShuttingDown) {
          this.cliWorkerGenerations.delete(args.taskId);
          return;
        }
        if (this.manuallyOverriddenCliGenerations.get(args.taskId) === generation) {
          this.manuallyOverriddenCliGenerations.delete(args.taskId);
          if (this.isCurrentCliWorkerGeneration(args.taskId, generation)) {
            this.cliWorkerGenerations.delete(args.taskId);
          }
          if (args.provider === "claude") {
            void this.cliBinaryCoordinator.notifyIdle("claude");
          }
          this.networkRecoveryAttempts.delete(args.taskId);
          this.updateTask(args.taskId, (tTask) => {
            tTask.activeTurnId = null;
            tTask.updatedAt = new Date().toISOString();
          });
          this.persist();
          this.broadcastSnapshot();
          return;
        }
        // Only retry in a fresh session when resuming an old CLI session failed specifically because
        // the saved session was missing/expired/unsupported (never for auth/quota/rate-limit/network errors).
        if (
          !outcome.ok &&
          !outcome.interrupted &&
          !sawOutput &&
          args.resumeSessionId &&
          args.fallbackPromptOnResumeFailure &&
          !args.retriedWithoutResume &&
          isSessionNotFoundOrUnsupportedResumeError(outcome.errorMessage)
        ) {
          this.updateTask(args.taskId, (t) => {
            t.workerThreadId = null;
            appendTaskActivity(t.activities, {
              id: crypto.randomUUID(),
              kind: "system",
              title: `${label} セッション復元に失敗したため新規セッションで再開`,
              detail: outcome.errorMessage ?? null,
              timestamp: new Date().toISOString(),
            });
            t.updatedAt = new Date().toISOString();
          });
          this.launchCliProjectWorker({
            ...args,
            prompt: args.fallbackPromptOnResumeFailure,
            workerInstructions: args.fallbackWorkerInstructions ?? args.workerInstructions,
            fallbackWorkerInstructions: undefined,
            resumeSessionId: null,
            fallbackPromptOnResumeFailure: undefined,
            retriedWithoutResume: true,
            initialStep: "新規セッションで再開中...",
            startActivityTitle: `新規セッションで再開 (${label})`,
          });
          return;
        }

        if (this.isCurrentCliWorkerGeneration(args.taskId, generation)) {
          this.cliWorkerGenerations.delete(args.taskId);
        }
        if (args.provider === "claude") {
          void this.cliBinaryCoordinator.notifyIdle("claude");
        }

        if (outcome.usage) {
          this.recordTurnUsage(
            {
              source: "worker",
              provider: args.provider,
              model: outcome.usage.model ?? args.model ?? args.provider,
              projectName: args.project.name,
              taskId: args.taskId,
              tokens: outcome.usage,
              exactCostUsd: outcome.usage.costUsd,
            },
            { deferPersistAndBroadcast: true },
          );
        }

        const wasConflictResolveTurn = this.activeConflictResolveTaskIds.has(args.taskId);
        const requestedUserAction = this.pendingUserActionTaskIds.has(args.taskId);
        this.activeConflictResolveTaskIds.delete(args.taskId);
        this.pendingUserActionTaskIds.delete(args.taskId);

        const finalizedOutput = outputCollector.finalize({
          ok: outcome.ok,
          interrupted: outcome.interrupted,
          allowPromoteLastProgress: outcome.ok && !outcome.interrupted && !requestedUserAction,
          explicitFinalText: outcome.finalText,
          explicitProgressMessages: outcome.progressMessages,
          idFactory: () => crypto.randomUUID(),
        });

        let preparedTask: AgentTask | undefined;
        this.updateTask(args.taskId, (t) => {
          t.activeTurnId = null;
          t.autoResumeOnStartup = false;
          t.progressMessages = finalizedOutput.progressMessages;
          t.finalReport = finalizedOutput.finalReport || null;
          t.latestOutput = finalizedOutput.finalReport;
          if (!t.previewURL && finalizedOutput.finalReport) {
            const localUrl = extractFirstLocalUrl(finalizedOutput.finalReport);
            if (localUrl) t.previewURL = localUrl;
          }
          t.updatedAt = new Date().toISOString();
          preparedTask = t;
        });

        const hasPendingUserAction =
          requestedUserAction || Boolean(preparedTask?.pendingUserAction);

        if (hasPendingUserAction) {
          const locale = this.getUiLocale();
          this.updateTask(args.taskId, (tTask) => {
            if (tTask.lastSucceededFinalReport === undefined) {
              tTask.lastSucceededFinalReport = null;
            }
            tTask.status = "needs_input";
            if (!tTask.currentStep) {
              tTask.currentStep = tTask.pendingUserAction?.summary
                ? t(locale, "taskStep.needsInput", {
                    summary: tTask.pendingUserAction.summary.slice(0, 60),
                  })
                : t(locale, "taskStep.needsInputGeneric");
            }
            if (!outcome.ok && !outcome.interrupted && outcome.errorMessage) {
              appendTaskActivity(tTask.activities, {
                id: crypto.randomUUID(),
                kind: "error",
                title: `${label} error while waiting for user action`,
                detail: outcome.errorMessage,
                timestamp: new Date().toISOString(),
              });
            }
            tTask.updatedAt = new Date().toISOString();
          });
          this.persist();
          this.broadcastSnapshot();
          return;
        }

        const finalTransientMatch = detectTransientNetworkError({
          ok: outcome.ok,
          interrupted: outcome.interrupted,
          errorMessage: outcome.errorMessage,
          finalText:
            finalizedOutput.finalReport ||
            outcome.finalText ||
            finalizedOutput.progressMessages.at(-1)?.text ||
            "",
          provider: args.provider,
        });

        if (
          finalTransientMatch.isTransient &&
          this.handleTransientWorkerNetworkError(args.taskId, {
            provider: args.provider,
            reason: finalTransientMatch.reason ?? outcome.errorMessage ?? "Transient network error",
            wasConflictResolveTurn,
            pendingCleanupPromise: subagentCleanupPromise,
            ...(outcome.promptDispatched === false
              ? {
                  unsentPrompt: args.prompt,
                  unsentWorkerInstructions: args.workerInstructions,
                  unsentFallbackPrompt: args.fallbackPromptOnResumeFailure,
                  unsentFallbackWorkerInstructions: args.fallbackWorkerInstructions,
                }
              : {}),
          })
        ) {
          return;
        }

        if (outcome.interrupted || !outcome.ok) {
          this.networkRecoveryAttempts.delete(args.taskId);
          if (wasConflictResolveTurn) {
            this.updateTask(args.taskId, (tTask) => {
              if (tTask.lastSucceededFinalReport === undefined) {
                tTask.lastSucceededFinalReport = null;
              }
            });
            this.finalizeConflictResolutionFailure(
              args.taskId,
              outcome.interrupted
                ? "コンフリクト解消ワーカーが中断されました。"
                : outcome.errorMessage || "コンフリクト解消ワーカーがエラーで終了しました。",
            );
            return;
          }

          const locale = this.getUiLocale();
          let finishedTask: AgentTask | undefined;
          this.updateTask(args.taskId, (tTask) => {
            if (tTask.lastSucceededFinalReport === undefined) {
              tTask.lastSucceededFinalReport = null;
            }
            if (outcome.interrupted) {
              tTask.status = "needs_review";
              tTask.currentStep = t(locale, "taskStep.interrupted");
            } else {
              tTask.status = "failed";
              tTask.currentStep = t(locale, "taskStep.failed");
              if (outcome.errorMessage) {
                appendTaskActivity(tTask.activities, {
                  id: crypto.randomUUID(),
                  kind: "error",
                  title: `${label} error`,
                  detail: outcome.errorMessage,
                  timestamp: new Date().toISOString(),
                });
              }
            }
            tTask.updatedAt = new Date().toISOString();
            finishedTask = tTask;
          });

          if (finishedTask) {
            const excerpt = buildTaskCompletionExcerpt(
              resolveTaskFinalReport(finishedTask) || outcome.errorMessage || "",
            );
            this.appendTaskEventMessage(
              finishedTask,
              finishedTask.status === "failed"
                ? t(locale, "taskEvent.failed")
                : t(locale, "taskEvent.completedReview"),
              excerpt || t(locale, "taskEvent.noOutput"),
              finishedTask.status === "failed" ? "failed" : "completed",
            );
          }
          this.persist();
          this.broadcastSnapshot();
          return;
        }

        const excerpt = buildTaskCompletionExcerpt(finalizedOutput.finalReport);
        this.finalizeSucceededWorkerTurn(args.taskId, {
          completionExcerpt: excerpt,
          finalReport: finalizedOutput.finalReport,
          wasConflictResolveTurn,
        });
      },
    };

    // Issue a per-task depth=0 Worker MCP token & wire per-provider MCP config whenever Worker MCP is available
    let workerClaudeMcpPath: string | null = null;
    let workerTokenInfo: WorkerSessionTokenInfo | null = null;
    let workerMcpUrlForTask: string | null = null;
    if (this.mcpServer?.getWorkerUrl()) {
      workerTokenInfo = this.subagentManager.issueWorkerToken({
        taskId: args.taskId,
        generation,
        cwd: args.cwd,
        projectName: args.project.name,
        provider: args.provider,
        model: args.model,
        effort: args.effort,
      });
      workerMcpUrlForTask = this.mcpServer.getWorkerUrl({
        taskId: args.taskId,
        generation,
        token: workerTokenInfo.token,
      });
      if (args.provider === "claude" && workerMcpUrlForTask) {
        this.cleanupWorkerClaudeMcpConfig(args.taskId);
        workerClaudeMcpPath = writeWorkerClaudeMcpConfig(
          this.store.baseDir,
          args.taskId,
          workerMcpUrlForTask,
          workerTokenInfo.token,
        );
        this.workerClaudeMcpConfigPaths.set(args.taskId, workerClaudeMcpPath);
      }
    }

    if (args.provider === "claude") {
      this.refreshClaudeBinaryBeforeTurn();
    }

    const useAgyAcpWorker =
      args.provider === "agy" &&
      !this.hasCustomAgyWorkerRunner &&
      Boolean(workerMcpUrlForTask && workerTokenInfo) &&
      this.agyWorkerClient.isAvailable();

    const running =
      useAgyAcpWorker && workerMcpUrlForTask && workerTokenInfo
        ? this.launchAgyAcpParentWorker({
            taskId: args.taskId,
            generation,
            cwd: args.cwd,
            prompt: args.prompt,
            workerInstructions: args.workerInstructions,
            fallbackWorkerInstructions: args.fallbackWorkerInstructions,
            fallbackPromptOnResumeFailure: args.fallbackPromptOnResumeFailure,
            model: args.model,
            effort: args.effort,
            resumeSessionId: args.resumeSessionId,
            workerMcpUrl: workerMcpUrlForTask,
            workerToken: workerTokenInfo.token,
            onPromptDispatched: () => {
              this.updateTask(args.taskId, (t) => {
                if (t.pendingUnsentPrompt) {
                  t.pendingUnsentPrompt = null;
                }
              });
              args.onPromptDispatched?.();
              this.schedulePersist();
            },
            callbacks,
          })
        : (() => {
            this.updateTask(args.taskId, (t) => {
              if (t.pendingUnsentPrompt) {
                t.pendingUnsentPrompt = null;
              }
            });
            args.onPromptDispatched?.();
            return args.provider === "agy"
              ? this.cliWorkerRunner.runAgyTurn(
                  {
                    cwd: args.cwd,
                    prompt: args.workerInstructions
                      ? `${args.workerInstructions}\n\n${args.prompt}`
                      : args.prompt,
                    model: args.model,
                    effort: args.effort,
                    conversationId: args.resumeSessionId,
                  },
                  callbacks,
                )
              : this.cliWorkerRunner.runClaudeTurn(
                  {
                    cwd: args.cwd,
                    prompt: args.prompt,
                    systemPrompt: args.workerInstructions || undefined,
                    model: args.model,
                    effort: args.effort,
                    sessionId: args.resumeSessionId,
                    mcpConfigPath: workerClaudeMcpPath,
                  },
                  callbacks,
                );
          })();

    if (!finishedSync && this.isCurrentCliWorkerGeneration(args.taskId, generation)) {
      this.activeCliWorkers.set(args.taskId, running);
    }
    return { generation, running };
  }

  private launchAgyAcpParentWorker(args: {
    taskId: string;
    generation: number;
    cwd: string;
    prompt: string;
    workerInstructions: string;
    fallbackWorkerInstructions?: string;
    fallbackPromptOnResumeFailure?: string;
    model: string | null;
    effort: string | null;
    resumeSessionId: string | null;
    workerMcpUrl: string;
    workerToken: string;
    onPromptDispatched?: () => void;
    callbacks: {
      onSessionId: (sid: string) => void;
      onTextDelta: (delta: string) => void;
      onTurnBoundary?: () => void;
      onToolEvent: (ev: {
        id: string;
        name: string;
        detail?: string;
        completed: boolean;
        isError?: boolean;
      }) => void;
      onComplete: (outcome: {
        ok: boolean;
        finalText: string;
        progressMessages?: string[];
        errorMessage?: string;
        interrupted?: boolean;
        usage?: CliTurnUsage;
        promptDispatched?: boolean;
      }) => void;
    };
  }): RunningCliTurn {
    let cancelled = false;
    let activeSessionId: string | null = null;
    let closedSession = false;
    let fallbackTurn: RunningCliTurn | null = null;
    const acpCollector = new WorkerOutputCollector();
    let resolveDone!: () => void;
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    const closeWorkerSessionOnce = (sessionId: string | null): void => {
      if (!sessionId || closedSession) return;
      closedSession = true;
      const registered = this.activeAgyWorkerSessions.get(sessionId);
      const ownedByAnotherRun = Boolean(
        registered &&
          (registered.taskId !== args.taskId || registered.generation !== args.generation),
      );
      if (ownedByAnotherRun) {
        return;
      }
      if (registered) {
        this.activeAgyWorkerSessions.delete(sessionId);
      }
      const taskNow = this.tasks.find((t) => t.id === args.taskId);
      const supersededOnSameSession =
        hadTrackedGeneration &&
        !this.isCurrentCliWorkerGeneration(args.taskId, args.generation) &&
        this.activeCliWorkers.has(args.taskId) &&
        taskNow?.workerThreadId === sessionId;
      if (supersededOnSameSession) {
        return;
      }
      void this.agyWorkerClient.closeSession(sessionId);
      this.scheduleAgyWorkerIdleShutdown();
      void this.cliBinaryCoordinator.notifyIdle("agy-worker");
    };

    const hadTrackedGeneration = this.cliWorkerGenerations.has(args.taskId);
    const isAborted = (): boolean =>
      cancelled ||
      this.isShuttingDown ||
      (hadTrackedGeneration && !this.isCurrentCliWorkerGeneration(args.taskId, args.generation));

    this.clearAgyWorkerIdleTimer();

    void (async () => {
      let createdSessionId: string | null = null;
      let incrementedStart = false;
      let promptStarted = false;
      try {
        await this.cliBinaryCoordinator.prepareForTurn("agy-worker");
        if (isAborted()) {
          args.callbacks.onComplete({ ok: false, finalText: "", interrupted: true });
          resolveDone();
          return;
        }
        this.agyWorkerStartingCount += 1;
        incrementedStart = true;
        await this.agyWorkerClient.connect();
        if (isAborted()) {
          if (incrementedStart) {
            this.agyWorkerStartingCount = Math.max(0, this.agyWorkerStartingCount - 1);
            incrementedStart = false;
          }
          args.callbacks.onComplete({ ok: false, finalText: "", interrupted: true });
          resolveDone();
          return;
        }
        const mcpServers: AgyAcpMcpServerConfig[] = [
          {
            name: "conductor_worker",
            url: args.workerMcpUrl,
            bearerToken: args.workerToken,
          },
        ];
        let usedFallbackSession = false;
        const session = args.resumeSessionId
          ? await this.agyWorkerClient
              .resumeSession({
                sessionId: args.resumeSessionId,
                cwd: args.cwd,
                mcpServers,
                systemPromptAppend: args.workerInstructions || undefined,
              })
              .catch(async (resumeErr) => {
                if (isAborted()) {
                  throw resumeErr;
                }
                const resumeErrMsg =
                  resumeErr instanceof Error ? resumeErr.message : String(resumeErr);
                // ONLY fall back to creating a fresh session when the saved session is confirmed
                // missing/expired/unsupported; rethrow network, auth, quota, and timeout errors.
                if (!isSessionNotFoundOrUnsupportedResumeError(resumeErrMsg)) {
                  throw resumeErr;
                }
                usedFallbackSession = true;
                return this.agyWorkerClient.createSession({
                  cwd: args.cwd,
                  mcpServers,
                  systemPromptAppend:
                    (args.fallbackWorkerInstructions ?? args.workerInstructions) || undefined,
                });
              })
          : await this.agyWorkerClient.createSession({
              cwd: args.cwd,
              mcpServers,
              systemPromptAppend: args.workerInstructions || undefined,
            });
        createdSessionId = session.sessionId;
        const effectivePrompt =
          usedFallbackSession && args.fallbackPromptOnResumeFailure
            ? args.fallbackPromptOnResumeFailure
            : args.prompt;

        if (isAborted()) {
          if (incrementedStart) {
            this.agyWorkerStartingCount = Math.max(0, this.agyWorkerStartingCount - 1);
            incrementedStart = false;
          }
          closeWorkerSessionOnce(createdSessionId);
          args.callbacks.onComplete({ ok: false, finalText: "", interrupted: true });
          resolveDone();
          return;
        }

        activeSessionId = session.sessionId;
        if (session.availableModels.length > 0) {
          this.applyDiscoveredAgyModels(session.availableModels);
        }
        args.callbacks.onSessionId(session.sessionId);
        const resolvedWorkerModel = resolveValidAgyModel(
          args.model,
          session.availableModels.length > 0
            ? session.availableModels
            : this.providers.agy.models,
          "strong",
        );
        if (args.model && resolvedWorkerModel && resolvedWorkerModel !== args.model) {
          this.updateTask(args.taskId, (t) => {
            if (t.workerModel === args.model) {
              t.workerModel = resolvedWorkerModel;
            }
          });
        }
        if (resolvedWorkerModel && resolvedWorkerModel !== session.currentModelId) {
          await this.agyWorkerClient
            .setModel(session.sessionId, resolvedWorkerModel)
            .catch((err) => {
              if (isAgyUnknownModelError(err)) {
                this.handleInvalidAgyModelDetected(resolvedWorkerModel, session.currentModelId);
                if (session.currentModelId) {
                  this.updateTask(args.taskId, (t) => {
                    if (t.workerModel === resolvedWorkerModel || t.workerModel === args.model) {
                      t.workerModel = session.currentModelId;
                    }
                  });
                }
              }
            });
        }
        if (isAborted()) {
          if (incrementedStart) {
            this.agyWorkerStartingCount = Math.max(0, this.agyWorkerStartingCount - 1);
            incrementedStart = false;
          }
          closeWorkerSessionOnce(activeSessionId);
          args.callbacks.onComplete({ ok: false, finalText: "", interrupted: true });
          resolveDone();
          return;
        }
        this.activeAgyWorkerSessions.set(session.sessionId, {
          taskId: args.taskId,
          generation: args.generation,
          onTextDelta: (delta) => {
            acpCollector.appendDelta(delta);
            args.callbacks.onTextDelta(delta);
          },
          onToolEvent: (ev) => {
            const sealed = acpCollector.sealCurrentAsProgress();
            if (sealed) {
              args.callbacks.onTurnBoundary?.();
            }
            args.callbacks.onToolEvent(ev);
          },
        });
        this.agyWorkerStartingCount = Math.max(0, this.agyWorkerStartingCount - 1);
        incrementedStart = false;

        promptStarted = true;
        args.onPromptDispatched?.();
        const promptRes = await this.agyWorkerClient.prompt({
          sessionId: session.sessionId,
          text: effectivePrompt,
        });
        closeWorkerSessionOnce(session.sessionId);
        const stopReason = promptRes.stopReason ?? "end_turn";
        const normalizedUsage = promptRes.usage
          ? normalizeRawTokenUsage(promptRes.usage, "agy")
          : null;
        const ok = stopReason !== "cancelled" && !cancelled;
        const interrupted = cancelled || stopReason === "cancelled";
        const finalized = acpCollector.finalize({ ok, interrupted });
        args.callbacks.onComplete({
          ok,
          finalText: finalized.finalReport,
          ...(finalized.progressMessages.length > 0
            ? { progressMessages: finalized.progressMessages.map((p) => p.text) }
            : {}),
          interrupted,
          ...(normalizedUsage ? { usage: normalizedUsage } : {}),
        });
        resolveDone();
      } catch (err) {
        if (incrementedStart) {
          this.agyWorkerStartingCount = Math.max(0, this.agyWorkerStartingCount - 1);
          incrementedStart = false;
        }
        closeWorkerSessionOnce(activeSessionId ?? createdSessionId);
        if (cancelled) {
          const finalized = acpCollector.finalize({ ok: false, interrupted: true });
          args.callbacks.onComplete({
            ok: false,
            finalText: finalized.finalReport,
            ...(finalized.progressMessages.length > 0
              ? { progressMessages: finalized.progressMessages.map((p) => p.text) }
              : {}),
            interrupted: true,
          });
          resolveDone();
          return;
        }
        const errMsg = err instanceof Error ? err.message : String(err);
        const transientErr = detectTransientNetworkError({
          ok: false,
          errorMessage: errMsg,
          provider: "agy",
        });
        if (transientErr.isTransient || promptStarted || isExcludedNonTransientError(errMsg)) {
          const finalized = acpCollector.finalize({ ok: false, interrupted: false });
          args.callbacks.onComplete({
            ok: false,
            finalText: finalized.finalReport,
            ...(finalized.progressMessages.length > 0
              ? { progressMessages: finalized.progressMessages.map((p) => p.text) }
              : {}),
            errorMessage: errMsg,
            promptDispatched: promptStarted,
          });
          resolveDone();
          return;
        }
        // Seamless fallback to runAgyTurn if ACP connection/session fails
        const fallbackModel = this.resolveEffectiveAgyWorkerModel(args.model);
        fallbackTurn = this.cliWorkerRunner.runAgyTurn(
          {
            cwd: args.cwd,
            prompt: args.workerInstructions
              ? `${args.workerInstructions}\n\n${args.prompt}`
              : args.prompt,
            model: fallbackModel,
            effort: args.effort,
            conversationId: args.resumeSessionId,
          },
          {
            ...args.callbacks,
            onComplete: (outcome) => {
              args.callbacks.onComplete(outcome);
              resolveDone();
            },
          },
        );
      } finally {
        if (incrementedStart) {
          this.agyWorkerStartingCount = Math.max(0, this.agyWorkerStartingCount - 1);
        }
        void this.cliBinaryCoordinator.notifyIdle("agy-worker");
      }
    })();

    return {
      cancel: () => {
        cancelled = true;
        if (fallbackTurn) {
          fallbackTurn.cancel();
          return;
        }
        if (activeSessionId) {
          this.agyWorkerClient.cancelSession(activeSessionId);
          closeWorkerSessionOnce(activeSessionId);
        }
      },
      waitForExit: () => donePromise,
    };
  }

  private clearAgyWorkerIdleTimer(): void {
    if (this.agyWorkerIdleTimer) {
      clearTimeout(this.agyWorkerIdleTimer);
      this.agyWorkerIdleTimer = null;
    }
  }

  private scheduleAgyWorkerIdleShutdown(idleMs = 5 * 60_000): void {
    this.clearAgyWorkerIdleTimer();
    if (this.isShuttingDown || this.activeAgyWorkerSessions.size > 0) return;
    if (!this.agyWorkerClient.isConnected()) return;
    this.agyWorkerIdleTimer = setTimeout(() => {
      this.agyWorkerIdleTimer = null;
      if (this.activeAgyWorkerSessions.size === 0 && this.agyWorkerClient.isConnected()) {
        this.agyWorkerClient.stop();
      }
    }, idleMs);
    this.agyWorkerIdleTimer.unref?.();
  }

  private handleAgyWorkerSessionUpdate(update: AgyAcpSessionUpdate): void {
    const entry = this.activeAgyWorkerSessions.get(update.sessionId);
    if (!entry) return;
    if (this.isShuttingDown || !this.isCurrentCliWorkerGeneration(entry.taskId, entry.generation)) {
      return;
    }
    const parsed = parseAgySessionUpdate(update.raw);
    if (parsed.kind === "textDelta" && parsed.text) {
      entry.onTextDelta(parsed.text);
    } else if (parsed.kind === "toolEvent") {
      entry.onToolEvent({
        id: parsed.id || "agy-worker-tool",
        name: parsed.name || "tool",
        detail: parsed.detail ?? undefined,
        completed: parsed.completed,
        isError: parsed.isError,
      });
    }
  }

  private getWorkerTaskAncestors(taskId: string): Set<string> {
    const ancestors = new Set<string>([taskId]);
    let current: string | undefined = taskId;
    while (current) {
      const parent = this.workerTaskParentMap.get(current);
      if (!parent || ancestors.has(parent)) break;
      ancestors.add(parent);
      current = parent;
    }
    return ancestors;
  }

  private getWorkerTaskSpawnDepth(taskId: string): number {
    const visited = new Set<string>([taskId]);
    let depth = 0;
    let current: string | undefined = taskId;
    while (current) {
      const parent = this.workerTaskParentMap.get(current);
      if (!parent || visited.has(parent)) break;
      visited.add(parent);
      depth += 1;
      current = parent;
    }
    return depth;
  }

  private async handleWorkerMCPToolCall(
    name: string,
    args: Record<string, unknown>,
    auth: WorkerSessionTokenInfo,
  ): Promise<MCPToolResult> {
    switch (name) {
      case "request_user_action": {
        const summary = asString(args.summary) ?? "";
        const message = asString(args.message) ?? "";
        if (!summary || !message) {
          return {
            text: JSON.stringify({
              ok: false,
              error: "Both `summary` and `message` are required for request_user_action.",
            }),
            isError: true,
          };
        }
        const rawKind = asString(args.kind);
        const kind: TaskUserActionKind =
          rawKind === "login" ||
          rawKind === "mfa" ||
          rawKind === "approval" ||
          rawKind === "decision" ||
          rawKind === "manual_step" ||
          rawKind === "other"
            ? rawKind
            : "other";
        const resumeHint = asString(args.resume_hint) ?? null;
        const result = this.requestTaskUserAction(auth.taskId, {
          summary,
          message,
          kind,
          resumeHint,
        });
        if (!result.ok) {
          return {
            text: JSON.stringify({ ok: false, error: result.error ?? "Failed to request user action" }),
            isError: true,
          };
        }
        return {
          text: JSON.stringify(
            {
              ok: true,
              status: "needs_input",
              task_id: auth.taskId,
              instruction:
                "Main Chat has been notified and this task is now marked `needs_input` (Auto-Land skipped). End your current turn promptly and wait for the user to resume you via `send_to_worker`.",
            },
            null,
            2,
          ),
        };
      }

      case "send_message_to_chat": {
        const message = asString(args.message) ?? "";
        if (!message) {
          return {
            text: JSON.stringify({
              ok: false,
              error: "`message` is required for send_message_to_chat.",
            }),
            isError: true,
          };
        }
        const title = asString(args.title) ?? null;
        const result = this.postWorkerMessageToChat(auth.taskId, {
          message,
          title,
        });
        if (!result.ok) {
          return {
            text: JSON.stringify({ ok: false, error: result.error ?? "Failed to post message to chat" }),
            isError: true,
          };
        }
        return {
          text: JSON.stringify(
            {
              ok: true,
              task_id: auth.taskId,
              delivered: true,
            },
            null,
            2,
          ),
        };
      }

      case "spawn_subagents": {
        const rawList = Array.isArray(args.subagents) ? args.subagents : [];
        const specs: SpawnSubagentSpec[] = rawList
          .map((item) => asRecord(item))
          .filter((rec): rec is Record<string, unknown> => Boolean(rec))
          .map((rec) => ({
            role: asString(rec.role) ?? "",
            title: asString(rec.title) ?? "",
            prompt: asString(rec.prompt) ?? "",
            workspace_mode:
              rec.workspace_mode === "isolated" ? ("isolated" as const) : ("shared" as const),
            owned_paths: Array.isArray(rec.owned_paths)
              ? rec.owned_paths.filter((p): p is string => typeof p === "string")
              : undefined,
            read_only: rec.read_only === true,
            model_tier:
              rec.model_tier === "inherit" ||
              rec.model_tier === "strong" ||
              rec.model_tier === "balanced" ||
              rec.model_tier === "fast"
                ? rec.model_tier
                : undefined,
          }));
        const result = this.subagentManager.spawnSubagents(auth, specs);
        return {
          text: JSON.stringify(result, null, 2),
          isError: !result.ok,
        };
      }

      case "wait_subagents": {
        const subagentIds = Array.isArray(args.subagent_ids)
          ? args.subagent_ids.filter((id): id is string => typeof id === "string" && Boolean(id.trim()))
          : undefined;
        const mode = args.mode === "any" ? "any" : "all";
        const timeoutSec =
          typeof args.timeout_sec === "number" && Number.isFinite(args.timeout_sec)
            ? args.timeout_sec
            : undefined;
        const result = await this.subagentManager.waitSubagents(auth.taskId, {
          subagentIds,
          mode,
          timeoutSec,
        });
        return {
          text: JSON.stringify(result, null, 2),
          isError: !result.ok,
        };
      }

      case "get_subagent_status": {
        const subagentId = asString(args.subagent_id) ?? undefined;
        const runs = this.subagentManager.getSubagentStatus(auth.taskId, subagentId);
        return {
          text: JSON.stringify(
            {
              ok: true,
              subagents: runs,
              budget: this.subagentManager.getTaskBudgetInfo(auth.taskId),
            },
            null,
            2,
          ),
        };
      }

      case "cancel_subagent": {
        const subagentId = asString(args.subagent_id);
        if (!subagentId) {
          return { text: JSON.stringify({ ok: false, error: "Missing subagent_id" }), isError: true };
        }
        const reason = asString(args.reason) ?? "Cancelled by parent worker";
        const result = await this.subagentManager.cancelSubagent(auth.taskId, subagentId, reason);
        return {
          text: JSON.stringify(result, null, 2),
          isError: !result.ok,
        };
      }

      default: {
        if (!CONDUCTOR_MCP_TOOL_NAMES.has(name)) {
          return {
            text: JSON.stringify({ ok: false, error: `Unknown worker MCP tool: ${name}` }),
            isError: true,
          };
        }

        // Strip worker-auth transport metadata before forwarding so strict validators
        // (e.g. `update_settings`) never reject `worker_token` / `depth`.
        const sanitizedArgs: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(args)) {
          if (key === "worker_token" || key === "depth") continue;
          sanitizedArgs[key] = value;
        }

        if (name === "send_to_main_chat") {
          return {
            text: JSON.stringify({
              ok: false,
              code: "worker_main_chat_dispatch_blocked",
              error:
                "Background workers cannot trigger a new Main Chat user turn via `send_to_main_chat` (prevents recursive worker loops). Use `send_message_to_chat` to post progress/updates to Main Chat, or `request_user_action` if blocked on user input.",
            }),
            isError: true,
          };
        }

        const selfAndAncestors = this.getWorkerTaskAncestors(auth.taskId);

        if (
          name === "send_to_worker" ||
          name === "stop_worker" ||
          name === "land_task" ||
          name === "sync_task_land_status"
        ) {
          const targetRef = asString(sanitizedArgs.task_id);
          const targetTask = targetRef ? this.resolveTaskByIdOrCode(targetRef) : null;
          if (targetTask && selfAndAncestors.has(targetTask.id)) {
            const targetCode = formatTaskCode(targetTask.taskNumber);
            return {
              text: JSON.stringify({
                ok: false,
                code: "self_recursion_blocked",
                error: `Cannot call \`${name}\` on your own or an ancestor task (${targetCode}). Continue directly in this turn, call \`request_user_action\` if blocked, or use \`spawn_subagents\` for parallel subtasks.`,
              }),
              isError: true,
            };
          }
        }

        if (name === "update_task") {
          const targetRef = asString(sanitizedArgs.task_id);
          const targetTask = targetRef ? this.resolveTaskByIdOrCode(targetRef) : null;
          if (
            targetTask &&
            targetTask.id === auth.taskId &&
            typeof sanitizedArgs.status === "string" &&
            sanitizedArgs.status !== "running"
          ) {
            const targetCode = formatTaskCode(targetTask.taskNumber);
            return {
              text: JSON.stringify({
                ok: false,
                code: "self_lifecycle_blocked",
                error: `Cannot change your own running task (${targetCode}) status to '${sanitizedArgs.status}' via \`update_task\`. Finish your turn normally or call \`request_user_action\` to pause in \`needs_input\`.`,
              }),
              isError: true,
            };
          }
        }

        let reservedWorkerSpawnSlot = false;
        if (name === "start_worker") {
          const targetRef = asString(sanitizedArgs.task_id);
          const targetTask = targetRef ? this.resolveTaskByIdOrCode(targetRef) : null;
          if (targetTask && selfAndAncestors.has(targetTask.id)) {
            const targetCode = formatTaskCode(targetTask.taskNumber);
            return {
              text: JSON.stringify({
                ok: false,
                code: "self_recursion_blocked",
                error: `Cannot call \`start_worker\` targeting your own or an ancestor task (${targetCode}).`,
              }),
              isError: true,
            };
          }
          const currentDepth = this.getWorkerTaskSpawnDepth(auth.taskId);
          if (currentDepth >= MAX_WORKER_TASK_SPAWN_DEPTH) {
            return {
              text: JSON.stringify({
                ok: false,
                code: "recursion_depth_exceeded",
                error: `Recursive \`start_worker\` call blocked (worker spawn depth ${currentDepth} reached max ${MAX_WORKER_TASK_SPAWN_DEPTH}). Complete this task directly or use \`spawn_subagents\` for in-task parallelism.`,
              }),
              isError: true,
            };
          }
          const currentSpawnCount = this.workerTaskSpawnCounts.get(auth.taskId) ?? 0;
          if (currentSpawnCount >= MAX_WORKER_TASK_SPAWNS_PER_TASK) {
            return {
              text: JSON.stringify({
                ok: false,
                code: "worker_spawn_limit_exceeded",
                error: `Per-worker \`start_worker\` limit reached (${currentSpawnCount}/${MAX_WORKER_TASK_SPAWNS_PER_TASK}) to prevent runaway task loops.`,
              }),
              isError: true,
            };
          }
          this.workerTaskSpawnCounts.set(auth.taskId, currentSpawnCount + 1);
          reservedWorkerSpawnSlot = true;
        }

        try {
          const result = await this.handleMCPToolCall(name, sanitizedArgs, {
            workerTaskId: auth.taskId,
          });
          if (reservedWorkerSpawnSlot) {
            if (result.isError) {
              const cur = this.workerTaskSpawnCounts.get(auth.taskId) ?? 1;
              this.workerTaskSpawnCounts.set(auth.taskId, Math.max(0, cur - 1));
            } else {
              try {
                const parsed = JSON.parse(result.text) as { task?: { id?: string } };
                const spawnedTaskId = typeof parsed?.task?.id === "string" ? parsed.task.id : null;
                if (spawnedTaskId && spawnedTaskId !== auth.taskId) {
                  this.workerTaskParentMap.set(spawnedTaskId, auth.taskId);
                }
              } catch {
                // ignore non-JSON responses
              }
            }
          }
          return result;
        } catch (err) {
          if (reservedWorkerSpawnSlot) {
            const cur = this.workerTaskSpawnCounts.get(auth.taskId) ?? 1;
            this.workerTaskSpawnCounts.set(auth.taskId, Math.max(0, cur - 1));
          }
          throw err;
        }
      }
    }
  }

  /**
   * Executes a single depth=1 subagent WITHOUT injecting any MCP server (physical depth=1 guard).
   */
  private async executeSubagentInternal(
    request: Parameters<SubagentExecutor>[0],
    callbacks: Parameters<SubagentExecutor>[1],
  ): Promise<SubagentExecutionHandle> {
    if (request.provider === "agy") {
      const running = this.cliWorkerRunner.runAgyTurn(
        {
          cwd: request.cwd,
          prompt: `${request.systemInstructions}\n\n${request.prompt}`,
          model: request.model,
          effort: request.effort,
          conversationId: null,
        },
        {
          onTextDelta: (delta) => callbacks.onTextDelta?.(delta),
          onToolEvent: (ev) => {
            callbacks.onStep?.(ev.completed ? `完了: ${ev.name}` : `実行中: ${ev.name}`);
            if (ev.completed) {
              callbacks.onActivity?.({
                kind: ev.isError ? "error" : "command",
                title: ev.name,
                detail: ev.detail ?? null,
              });
            }
          },
          onComplete: (outcome) => {
            callbacks.onComplete({
              ok: outcome.ok,
              finalText: outcome.finalText,
              errorMessage: outcome.errorMessage,
              interrupted: outcome.interrupted,
              ...(outcome.usage
                ? {
                    usage: {
                      tokens: outcome.usage,
                      exactCostUsd: outcome.usage.costUsd,
                      model: outcome.usage.model ?? request.model,
                    },
                  }
                : {}),
            });
          },
        },
      );
      return { cancel: () => running.cancel() };
    }

    if (request.provider === "claude") {
      this.refreshClaudeBinaryBeforeTurn();
      const running = this.cliWorkerRunner.runClaudeTurn(
        {
          cwd: request.cwd,
          prompt: request.prompt,
          systemPrompt: request.systemInstructions,
          model: request.model,
          effort: request.effort,
          sessionId: null,
          mcpConfigPath: null, // Depth=1: strictly NO MCP servers
        },
        {
          onTextDelta: (delta) => callbacks.onTextDelta?.(delta),
          onToolEvent: (ev) => {
            callbacks.onStep?.(ev.completed ? `完了: ${ev.name}` : `実行中: ${ev.name}`);
            if (ev.completed) {
              callbacks.onActivity?.({
                kind: ev.isError ? "error" : "command",
                title: ev.name,
                detail: ev.detail ?? null,
              });
            }
          },
          onComplete: (outcome) => {
            callbacks.onComplete({
              ok: outcome.ok,
              finalText: outcome.finalText,
              errorMessage: outcome.errorMessage,
              interrupted: outcome.interrupted,
              ...(outcome.usage
                ? {
                    usage: {
                      tokens: outcome.usage,
                      exactCostUsd: outcome.usage.costUsd,
                      model: outcome.usage.model ?? request.model,
                    },
                  }
                : {}),
            });
          },
        },
      );
      return { cancel: () => running.cancel() };
    }

    // Codex subagent: lazy-connect dedicated MCP-less Codex client (depth=1 guard)
    await this.cliBinaryCoordinator.prepareForTurn("codex-subagent");
    let threadId: string;
    let turnId: string;
    this.codexSubagentStartingCount += 1;
    try {
      if (!this.subagentCodexClient.isConnected()) {
        await this.subagentCodexClient.connect();
      }
      threadId = await this.subagentCodexClient.startThread({
        cwd: request.cwd,
        model: request.model,
        developerInstructions: request.systemInstructions,
      });
      turnId = await this.subagentCodexClient.startTurn({
        threadId,
        text: request.prompt,
        model: request.model,
        effort: request.effort,
      });

      this.activeCodexSubagentTurns.set(threadId, {
        threadId,
        turnId,
        finalText: "",
        usage: null,
        onTextDelta: callbacks.onTextDelta,
        onActivity: callbacks.onActivity,
        onComplete: callbacks.onComplete,
      });
    } finally {
      this.codexSubagentStartingCount = Math.max(0, this.codexSubagentStartingCount - 1);
    }

    return {
      cancel: async () => {
        const active = this.activeCodexSubagentTurns.get(threadId);
        if (active) {
          this.activeCodexSubagentTurns.delete(threadId);
        }
        await this.subagentCodexClient.interruptTurn(threadId, turnId).catch(() => {});
        void this.cliBinaryCoordinator.notifyIdle("codex-subagent");
      },
    };
  }

  private handleSubagentCodexNotification(notification: CodexNotification): void {
    const threadId = notification.threadId;
    if (!threadId) return;
    const active = this.activeCodexSubagentTurns.get(threadId);
    if (!active) return;

    const extractedUsage = extractCodexTokenUsage(notification);
    if (extractedUsage) {
      active.usage = this.accumulateCodexUsage(threadId, active.usage, extractedUsage);
    }

    switch (notification.method) {
      case "item/agentMessage/delta": {
        const delta = asString(notification.params.delta) ?? "";
        if (delta) {
          active.finalText += delta;
          active.onTextDelta?.(delta);
        }
        break;
      }
      case "item/completed": {
        const item = asRecord(notification.params.item);
        const itemType = asString(item?.type) ?? "";
        if (itemType === "commandExecution") {
          const cmd = asString(item?.command) ?? "command";
          const exitCode = typeof item?.exitCode === "number" ? item.exitCode : 0;
          active.onActivity?.({
            kind: exitCode === 0 ? "command" : "error",
            title: `$ ${cmd}`,
            detail: asString(item?.aggregatedOutput)?.slice(0, 400) ?? null,
          });
        } else if (itemType === "fileChange") {
          active.onActivity?.({
            kind: "file",
            title: "file_change",
            detail: asString(item?.path) ?? null,
          });
        }
        break;
      }
      case "turn/completed": {
        this.activeCodexSubagentTurns.delete(threadId);
        const turnStatus = asString(asRecord(notification.params.turn)?.status) ?? "completed";
        const errMsg =
          asString(asRecord(asRecord(notification.params.turn)?.error)?.message) ?? undefined;
        active.onComplete({
          ok: turnStatus === "completed",
          finalText: active.finalText,
          errorMessage: errMsg,
          interrupted: turnStatus === "interrupted",
          ...(active.usage ? { usage: { tokens: active.usage } } : {}),
        });
        void this.cliBinaryCoordinator.notifyIdle("codex-subagent");
        break;
      }
      default:
        break;
    }
  }

  private loadPersisted(): void {
    const saved = this.store.load();
    this.projects = saved.projects;
    this.scanRoots = saved.scanRoots ?? [];
    const normalized = normalizeTaskNumbers(saved.tasks, saved.nextTaskNumber);
    this.nextTaskNumber = normalized.nextTaskNumber;
    const resumePrep = prepareTasksForStartupAutoResume(normalized.tasks);
    this.tasks = resumePrep.tasks.map((task) =>
      task.activities.length > MAX_TASK_ACTIVITIES
        ? { ...task, activities: trimTaskActivities(task.activities, MAX_TASK_ACTIVITIES) }
        : task,
    );
    this.pendingAutoResumeTaskIds = resumePrep.resumeTaskIds;
    const normalizedChats = normalizeChatSessions({
      chatSessions: saved.chatSessions,
      activeChatSessionId: saved.activeChatSessionId,
      legacyMessages: saved.messages,
      chatProvider: saved.chatProvider ?? "codex",
    });
    this.chatSessions = normalizedChats.chatSessions;
    this.activeChatSessionId = normalizedChats.activeChatSessionId;
    const activeChat = this.chatSessions.find((s) => s.id === this.activeChatSessionId);
    this.messages = activeChat ? activeChat.messages : [];
    this.showTaskSidebar = saved.showTaskSidebar;
    this.showBrowserPane = saved.showBrowserPane;
    this.chatProvider = saved.chatProvider ?? "codex";
    this.workerProvider = saved.workerProvider ?? "codex";
    this.chatModel = saved.chatModel;
    this.chatEffort = saved.chatEffort;
    this.workerModel = saved.workerModel;
    this.workerEffort = saved.workerEffort;
    this.defaultIntegrationMode = isValidIntegrationMode(saved.defaultIntegrationMode)
      ? saved.defaultIntegrationMode
      : "feature-branch";
    this.autoLandOnComplete =
      typeof saved.autoLandOnComplete === "boolean" ? saved.autoLandOnComplete : true;
    this.preferredLanguage = isValidPreferredLanguage(saved.preferredLanguage)
      ? saved.preferredLanguage
      : DEFAULT_PREFERRED_LANGUAGE;
    this.voiceReadbackEnabled =
      typeof saved.voiceReadbackEnabled === "boolean"
        ? saved.voiceReadbackEnabled
        : DEFAULT_VOICE_READBACK_ENABLED;
    this.voiceAutoSend =
      typeof saved.voiceAutoSend === "boolean" ? saved.voiceAutoSend : DEFAULT_VOICE_AUTO_SEND;
    this.remoteAccessEnabled =
      typeof saved.remoteAccessEnabled === "boolean" ? saved.remoteAccessEnabled : false;
    this.remoteAccessPort = normalizeRemoteAccessPort(saved.remoteAccessPort);
    this.remoteAccessToken =
      typeof saved.remoteAccessToken === "string" && saved.remoteAccessToken.trim().length >= 16
        ? saved.remoteAccessToken.trim()
        : generateRemoteAccessToken();
    this.tailnetNodes = normalizePersistedTailnetNodes(saved.tailnetNodes);
    this.usageRecords = normalizeUsageRecords(saved.usageRecords);
    this.usageBudgets = normalizeUsageBudgetSettings(saved.usageBudgets);
    this.quotaDisplayMode = normalizeQuotaDisplayMode(saved.quotaDisplayMode);
    this.subagentGuardrails = normalizeSubagentGuardrailConfig(saved.subagentGuardrails);
    this.codeReviewConfig = normalizeCodeReviewConfig(saved.codeReviewConfig);
    this.inboxItems = normalizePersistedInboxItems(saved.inboxItems);
    this.scheduledJobs = normalizePersistedScheduledJobs(saved.scheduledJobs, {
      resetRunningToIdle: true,
    });
    this.desktopPetEnabled =
      typeof saved.desktopPetEnabled === "boolean"
        ? saved.desktopPetEnabled
        : process.platform === "darwin"
          ? DEFAULT_DESKTOP_PET_ENABLED_MACOS
          : false;
    this.desktopPetStopOnQuit =
      typeof saved.desktopPetStopOnQuit === "boolean"
        ? saved.desktopPetStopOnQuit
        : DEFAULT_DESKTOP_PET_STOP_ON_QUIT;
    this.passkeyAutoRespondEnabled =
      typeof saved.passkeyAutoRespondEnabled === "boolean"
        ? saved.passkeyAutoRespondEnabled
        : true;
    this.browser.restore(saved.browserTabs, saved.activeBrowserTabId);
    if (normalized.changed || normalizedChats.changed || resumePrep.changed) {
      this.persist();
    }
  }

  private buildPersistedState(): PersistedState {
    return {
      projects: this.projects,
      scanRoots: this.scanRoots,
      tasks: this.tasks,
      nextTaskNumber: this.nextTaskNumber,
      messages: this.messages.slice(-MAX_MESSAGES_PER_SESSION),
      chatSessions: this.chatSessions,
      activeChatSessionId: this.activeChatSessionId,
      browserTabs: this.browser.getTabs().map((t) => ({
        id: t.id,
        title: t.title,
        url: t.url,
        ...(t.projectId ? { projectId: t.projectId } : {}),
      })),
      activeBrowserTabId: this.browser.getActiveTabId(),
      showTaskSidebar: this.showTaskSidebar,
      showBrowserPane: this.showBrowserPane,
      chatProvider: this.chatProvider,
      workerProvider: this.workerProvider,
      chatModel: this.chatModel,
      chatEffort: this.chatEffort,
      workerModel: this.workerModel,
      workerEffort: this.workerEffort,
      defaultIntegrationMode: this.defaultIntegrationMode,
      autoLandOnComplete: this.autoLandOnComplete,
      preferredLanguage: this.preferredLanguage,
      voiceReadbackEnabled: this.voiceReadbackEnabled,
      voiceAutoSend: this.voiceAutoSend,
      remoteAccessEnabled: this.remoteAccessEnabled,
      remoteAccessPort: this.remoteAccessPort,
      remoteAccessToken: this.remoteAccessToken,
      tailnetNodes: this.tailnetNodes,
      usageRecords: this.usageRecords,
      usageBudgets: this.usageBudgets,
      quotaDisplayMode: this.quotaDisplayMode,
      subagentGuardrails: this.subagentGuardrails,
      codeReviewConfig: this.codeReviewConfig,
      inboxItems: this.inboxItems,
      scheduledJobs: this.scheduledJobs,
      desktopPetEnabled: this.desktopPetEnabled,
      desktopPetStopOnQuit: this.desktopPetStopOnQuit,
      passkeyAutoRespondEnabled: this.passkeyAutoRespondEnabled,
    };
  }

  private applyMergedExternalState(merged: PersistedState): void {
    this.projects = merged.projects;
    this.scanRoots = merged.scanRoots ?? [];
    const normalized = normalizeTaskNumbers(merged.tasks, merged.nextTaskNumber);
    this.tasks = normalized.tasks.map((task) =>
      task.activities.length > MAX_TASK_ACTIVITIES
        ? { ...task, activities: trimTaskActivities(task.activities, MAX_TASK_ACTIVITIES) }
        : task,
    );
    this.nextTaskNumber = normalized.nextTaskNumber;
    const normalizedChats = normalizeChatSessions({
      chatSessions: merged.chatSessions,
      activeChatSessionId: merged.activeChatSessionId,
      legacyMessages: merged.messages,
      chatProvider: merged.chatProvider ?? this.chatProvider,
    });
    this.chatSessions = normalizedChats.chatSessions;
    this.activeChatSessionId = normalizedChats.activeChatSessionId;
    const activeChat = this.chatSessions.find((s) => s.id === this.activeChatSessionId);
    this.messages = activeChat ? activeChat.messages : [];
    this.tailnetNodes = normalizePersistedTailnetNodes(merged.tailnetNodes);
    this.tailnetManager?.setNodes(this.tailnetNodes);
    this.usageRecords = normalizeUsageRecords(merged.usageRecords);
    this.subagentGuardrails = normalizeSubagentGuardrailConfig(merged.subagentGuardrails);
    this.subagentManager?.updateConfig(this.subagentGuardrails);
    this.codeReviewConfig = normalizeCodeReviewConfig(merged.codeReviewConfig);
    this.inboxItems = normalizePersistedInboxItems(merged.inboxItems);
    this.scheduledJobs = normalizePersistedScheduledJobs(merged.scheduledJobs);
  }

  /**
   * Reconciles in-memory state if `state.json` on disk was updated externally by
   * another process. Fast O(1) stat check on the common unchanged path.
   */
  public syncExternalState(): boolean {
    const externalDiskState = this.store.loadIfExternallyChanged();
    if (!externalDiskState) {
      return false;
    }
    this.syncActiveChatSession(false);
    const merged = mergePersistedStates(externalDiskState, this.buildPersistedState(), {
      preferDiskScalars: true,
    });
    this.applyMergedExternalState(merged);
    this.broadcastSnapshot();
    return true;
  }

  private schedulePersist(delayMs = 400): void {
    if (this.isShuttingDown) {
      this.persist();
      return;
    }
    this.persistDirty = true;
    if (this.persistTimer || this.persistAsyncInFlight) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      if (this.persistDirty) {
        void this.persistAsync();
      }
    }, delayMs);
    this.persistTimer.unref?.();
  }

  private persistAsync(): Promise<void> {
    if (this.isShuttingDown) {
      this.persist();
      return this.persistAsyncPromise ?? Promise.resolve();
    }
    if (this.persistAsyncInFlight) {
      this.persistDirty = true;
      return this.persistAsyncPromise ?? Promise.resolve();
    }
    this.persistAsyncInFlight = true;
    let run: Promise<void> | null = null;
    run = (async () => {
      try {
        while (this.persistDirty && !this.isShuttingDown) {
          this.persistDirty = false;
          this.syncActiveChatSession(false);
          this.lastPersistedBrowserKey = this.computePersistedBrowserKey();
          const result = await this.store.saveAsync(this.buildPersistedState());
          if (this.isShuttingDown) break;
          if (result.ok && result.mergedExternalChanges) {
            this.applyMergedExternalState(result.state);
            this.scheduleBroadcast();
          }
        }
      } finally {
        this.persistAsyncInFlight = false;
        if (this.persistAsyncPromise === run) {
          this.persistAsyncPromise = null;
        }
        if (this.persistDirty && !this.isShuttingDown && !this.persistTimer) {
          this.schedulePersist();
        }
      }
    })();
    this.persistAsyncPromise = run;
    return run;
  }

  private flushPendingPersist(): void {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    if (this.persistDirty) {
      this.persist();
    }
  }

  private persist(): SaveStateResult {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    this.persistDirty = false;
    this.syncActiveChatSession(false);
    this.lastPersistedBrowserKey = this.computePersistedBrowserKey();
    const result = this.store.save(this.buildPersistedState());
    if (result.ok && result.mergedExternalChanges) {
      this.applyMergedExternalState(result.state);
      this.scheduleBroadcast();
    }
    return result;
  }

  private scheduleDeltaBroadcast(kind: "message" | "task", id: string): void {
    if (!id) {
      this.scheduleBroadcast();
      return;
    }
    if (!this.emitSnapshotDelta || this.tailnetManager.isRemoteActive()) {
      this.scheduleBroadcast();
      return;
    }
    if (kind === "message") {
      this.pendingDeltaMessageIds.add(id);
    } else {
      this.pendingDeltaTaskIds.add(id);
    }
    if (this.snapshotTimer) return;
    const delayMs = this.subagentManager.getRunningCountGlobal() > 0 ? 120 : 50;
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = null;
      this.flushScheduledBroadcast();
    }, delayMs);
  }

  private scheduleBroadcast(): void {
    this.fullSnapshotPending = true;
    if (this.snapshotTimer) return;
    const delayMs = this.subagentManager.getRunningCountGlobal() > 0 ? 120 : 50;
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = null;
      this.flushScheduledBroadcast();
    }, delayMs);
  }

  private flushScheduledBroadcast(): void {
    if (
      this.fullSnapshotPending ||
      !this.emitSnapshotDelta ||
      this.tailnetManager.isRemoteActive() ||
      (this.pendingDeltaMessageIds.size === 0 && this.pendingDeltaTaskIds.size === 0)
    ) {
      this.broadcastSnapshot();
      return;
    }

    const msgIds = [...this.pendingDeltaMessageIds];
    const taskIds = [...this.pendingDeltaTaskIds];
    this.pendingDeltaMessageIds.clear();
    this.pendingDeltaTaskIds.clear();

    const updatedMessages: ChatMessage[] = [];
    for (const id of msgIds) {
      const found = this.messages.find((m) => m.id === id);
      if (found) updatedMessages.push(found);
    }
    const updatedTasks: AgentTask[] = [];
    for (const id of taskIds) {
      const found = this.tasks.find((t) => t.id === id);
      if (found) updatedTasks.push(compactCompletedTaskForSnapshot(found));
    }

    if (updatedMessages.length === 0 && updatedTasks.length === 0) {
      return;
    }

    this.snapshotVersion += 1;
    const activeCodexLanes = this.responderLanes.filter((l) => l.activeAssistantMessageId !== null).length;
    const activeAgyLanes = this.agyResponderLanes.filter((l) => l.activeAssistantMessageId !== null).length;
    const delta: AppSnapshotDelta = {
      snapshotEpoch: this.snapshotEpoch,
      snapshotVersion: this.snapshotVersion,
      activeChatSessionId: this.activeChatSessionId,
      ...(updatedMessages.length > 0
        ? {
            updatedMessages,
            activeResponderCount:
              activeCodexLanes + activeAgyLanes + this.activeCliResponders.size,
            activeChatUsage: this.getActiveChatUsageSummary(),
          }
        : {}),
      ...(updatedTasks.length > 0 ? { updatedTasks } : {}),
    };
    this.emitSnapshotDelta(delta);

    if (this.remoteServer?.hasActiveSseClients()) {
      this.remoteServer.publishSnapshot(this.getSnapshot());
    }
  }

  private broadcastSnapshot(): void {
    if (this.snapshotTimer) {
      clearTimeout(this.snapshotTimer);
      this.snapshotTimer = null;
    }
    this.fullSnapshotPending = false;
    this.pendingDeltaMessageIds.clear();
    this.pendingDeltaTaskIds.clear();
    this.snapshotVersion += 1;
    const localSnapshot = this.getSnapshot();
    const desktopSnapshot = this.tailnetManager.composeSnapshot(localSnapshot);
    this.emitSnapshot(desktopSnapshot);
    if (this.remoteServer?.hasActiveSseClients()) {
      this.remoteServer.publishSnapshot(localSnapshot);
    }
  }
}
