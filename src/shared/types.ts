import type {
  BrowserAutofillCandidate,
  BrowserAutofillCandidateKind,
  BrowserAutofillErrorCode,
  BrowserAutofillFillMode,
  BrowserAutofillFocusedFieldKind,
  BrowserAutofillPageState,
  BrowserAutofillRequest,
  BrowserAutofillResult,
} from "./browser-autofill.js";
import type {
  BrowserCredentialNeverSaveResult,
  BrowserCredentialRevealPasswordResult,
  BrowserCredentialSaveErrorCode,
  BrowserCredentialSaveInput,
  BrowserCredentialSavePrompt,
  BrowserCredentialSavePromptMode,
  BrowserCredentialSaveResult,
} from "./browser-credential-save.js";
import type {
  ListDirectoryResult,
  ProjectFileEntry,
  ProjectFileKind,
  TextFileDocument,
  TextFileReadResult,
} from "./file-tree.js";
import type { PreferredLanguage } from "./language.js";
import type {
  TerminalBackendKind,
  TerminalCloseResult,
  TerminalCreateOptions,
  TerminalCreateResult,
  TerminalDataEvent,
  TerminalExitEvent,
  TerminalResizeResult,
  TerminalSessionInfo,
  TerminalWriteResult,
} from "./terminal.js";
import type {
  ChatMessageUsage,
  ChatSessionUsageCompact,
  ChatSessionUsageSummary,
  ChatTurnUsageEntry,
  ProviderQuotaCredits,
  ProviderQuotaSnapshot,
  ProviderQuotasMap,
  ProviderQuotaWindow,
  TokenUsage,
  UsageBudgetLimit,
  UsageBudgetSettings,
  UsageBudgetStatus,
  UsageBudgetUnit,
  UsagePeriod,
  UsageQuotaSeverity,
  UsageRecord,
  UsageSource,
  UsageSummary,
  UsageTrendBucket,
  UsageTrendGranularity,
  QuotaDisplayMode,
} from "./usage.js";
import type {
  VoiceMicPermissionResult,
  VoiceSpeakRequest,
  VoiceSpeakResult,
} from "./voice.js";
import type {
  AppUpdateDownloadProgress,
  AppUpdateErrorCode,
  AppUpdateReleaseAsset,
  AppUpdateReleaseInfo,
  AppUpdateState,
  AppUpdateStatus,
} from "./updater.js";
import type {
  TailnetConnectionState,
  TailnetDiscoveredPeer,
  TailnetEndpointScheme,
  TailnetHealthCheckResult,
  TailnetHostKind,
  TailnetNodeCapabilities,
  TailnetNodeConfig,
  TailnetNodeHealthState,
  TailnetNodeMutationResult,
  TailnetNodeRuntimeHealth,
  TailnetNodeUpsertInput,
  TailnetNodeView,
  TailnetStateSnapshot,
  TailnetSwitchResult,
} from "./tailnet.js";
import type {
  ConvertInboxItemToTaskOptions,
  ConvertInboxItemToTaskResult,
  InboxFilterCriteria,
  InboxItem,
  InboxItemPriority,
  InboxItemStatus,
  InboxSummaryCounts,
  ScheduledJob,
  ScheduledJobMutationResult,
  ScheduledJobRunResult,
  ScheduledJobRunStatus,
  ScheduledJobScheduleKind,
  ScheduledJobTemplate,
  ScheduledJobUpsertInput,
  UpdateInboxItemPatch,
  UpsertInboxItemInput,
  UpsertInboxItemResult,
} from "./inbox.js";

export type {
  ConvertInboxItemToTaskOptions,
  ConvertInboxItemToTaskResult,
  InboxFilterCriteria,
  InboxItem,
  InboxItemPriority,
  InboxItemStatus,
  InboxSummaryCounts,
  ScheduledJob,
  ScheduledJobMutationResult,
  ScheduledJobRunResult,
  ScheduledJobRunStatus,
  ScheduledJobScheduleKind,
  ScheduledJobTemplate,
  ScheduledJobUpsertInput,
  UpdateInboxItemPatch,
  UpsertInboxItemInput,
  UpsertInboxItemResult,
} from "./inbox.js";

export type {
  AppUpdateDownloadProgress,
  AppUpdateErrorCode,
  AppUpdateReleaseAsset,
  AppUpdateReleaseInfo,
  AppUpdateState,
  AppUpdateStatus,
} from "./updater.js";
export type {
  TailnetConnectionState,
  TailnetDiscoveredPeer,
  TailnetEndpointScheme,
  TailnetHealthCheckResult,
  TailnetHostKind,
  TailnetNodeCapabilities,
  TailnetNodeConfig,
  TailnetNodeHealthState,
  TailnetNodeMutationResult,
  TailnetNodeRuntimeHealth,
  TailnetNodeUpsertInput,
  TailnetNodeView,
  TailnetStateSnapshot,
  TailnetSwitchResult,
} from "./tailnet.js";

export type {
  BrowserAutofillCandidate,
  BrowserAutofillCandidateKind,
  BrowserAutofillErrorCode,
  BrowserAutofillFillMode,
  BrowserAutofillFocusedFieldKind,
  BrowserAutofillPageState,
  BrowserAutofillRequest,
  BrowserAutofillResult,
} from "./browser-autofill.js";

export type {
  BrowserCredentialNeverSaveResult,
  BrowserCredentialRevealPasswordResult,
  BrowserCredentialSaveErrorCode,
  BrowserCredentialSaveInput,
  BrowserCredentialSavePrompt,
  BrowserCredentialSavePromptMode,
  BrowserCredentialSaveResult,
} from "./browser-credential-save.js";

export type {
  ListDirectoryResult,
  ProjectFileEntry,
  ProjectFileKind,
  TextFileDocument,
  TextFileReadResult,
} from "./file-tree.js";
export type { PreferredLanguage } from "./language.js";
export type {
  TerminalBackendKind,
  TerminalCloseResult,
  TerminalCreateOptions,
  TerminalCreateResult,
  TerminalDataEvent,
  TerminalExitEvent,
  TerminalResizeResult,
  TerminalSessionInfo,
  TerminalWriteResult,
} from "./terminal.js";
export type {
  ChatMessageUsage,
  ChatSessionUsageCompact,
  ChatSessionUsageSummary,
  ChatTurnUsageEntry,
  ProviderQuotaCredits,
  ProviderQuotaSnapshot,
  ProviderQuotasMap,
  ProviderQuotaWindow,
  TokenUsage,
  UsageBudgetLimit,
  UsageBudgetSettings,
  UsageBudgetStatus,
  UsageBudgetUnit,
  UsagePeriod,
  UsageQuotaSeverity,
  UsageRecord,
  UsageSource,
  UsageSummary,
  UsageTrendBucket,
  UsageTrendGranularity,
  QuotaDisplayMode,
} from "./usage.js";
export type {
  VoiceMicPermissionResult,
  VoiceSpeakRequest,
  VoiceSpeakResult,
} from "./voice.js";

export * from "./desktop-pet.js";
export * from "./credentials.js";
export * from "./passkeys.js";
export * from "./review.js";
import type {
  ApplyReviewFixesOptions,
  CodeReviewConfig,
  RunTaskReviewOptions,
  TaskReviewRound,
  TaskReviewSummary,
} from "./review.js";
import type {
  ChromeCsvCommitInput,
  ChromeCsvCommitResult,
  ChromeCsvPreviewInput,
  ChromeCsvPreviewResult,
  CredentialDeleteResult,
  CredentialMutationResult,
  CredentialUpsertInput,
  CredentialVaultSnapshot,
} from "./credentials.js";
import type {
  PasskeyDeleteResult,
  PasskeyToggleResult,
  PasskeyVaultSnapshot,
} from "./passkeys.js";
import type {
  DesktopPetControlInput,
  DesktopPetControlResult,
  DesktopPetCustomizeInput,
  DesktopPetCustomizeResult,
  DesktopPetRoomTheme,
  DesktopPetState,
} from "./desktop-pet.js";

export type AgentProvider = "codex" | "agy" | "claude";

export interface ProviderStatus {
  id: AgentProvider;
  label: string;
  available: boolean;
  detail: string;
  models: ModelOption[];
}

export type ProjectSource = "manual" | "codex_history" | "workspace_scan";

export type IntegrationMode = "feature-branch" | "per-task-pr" | "direct";

export type TaskLandStatus =
  | "unlanded"
  | "landing"
  | "landed"
  | "pushed"
  | "pr_created"
  | "conflict"
  | "error";

export type DefaultBranchSyncStatus = "updated" | "up_to_date" | "skipped";

export type DefaultBranchSyncReason =
  | "fast_forwarded"
  | "already_up_to_date"
  | "no_remote"
  | "detached_head"
  | "not_default_branch"
  | "operation_in_progress"
  | "dirty_working_tree"
  | "fetch_timeout"
  | "fetch_failed"
  | "remote_ref_missing"
  | "local_ahead"
  | "diverged"
  | "ff_merge_failed"
  | "land_has_unmerged_changes"
  | "active_tasks_running"
  | "land_dirty"
  | "land_operation_in_progress";

export interface DefaultBranchSyncResult {
  status: DefaultBranchSyncStatus;
  reason: DefaultBranchSyncReason;
  branch?: string | null;
  remote?: string | null;
  remoteRef?: string | null;
  beforeCommit?: string | null;
  afterCommit?: string | null;
  detail?: string | null;
  syncedAt: string;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  colorHex: string;
  gitBranch: string | null;
  integrationMode?: IntegrationMode;
  reviewConfig?: Partial<CodeReviewConfig> | null;
  addedAt: string;
  lastActiveAt?: string;
  source?: ProjectSource;
}

export const PROJECT_PALETTE = [
  "#3B82F6", // Blue
  "#10B981", // Emerald
  "#F59E0B", // Amber
  "#8B5CF6", // Violet
  "#EC4899", // Pink
  "#06B6D4", // Cyan
  "#EF4444", // Red
  "#84CC16", // Lime
] as const;

export type AgentTaskStatus =
  | "queued"
  | "running"
  | "needs_input"
  | "needs_review"
  | "done"
  | "failed";

export type TaskUserActionKind =
  | "login"
  | "mfa"
  | "approval"
  | "decision"
  | "manual_step"
  | "other";

export interface TaskPendingUserAction {
  /** Concise one-line summary of the action/decision needed from the user. */
  summary: string;
  /** Optional detailed instructions, choices, or context. */
  details?: string | null;
  /** Category hint for UI badges/icons. */
  kind?: TaskUserActionKind;
  /** Optional guidance on how to resume after completing the action. */
  resumeHint?: string | null;
  /** ISO-8601 timestamp when the worker requested user action. */
  requestedAt: string;
}

export type ChatTaskEventKind =
  | "completed"
  | "failed"
  | "needs_input"
  | "worker_message"
  | "info";

export type TaskSubagentStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "timed_out"
  | "interrupted";

export type SubagentWorkspaceMode = "shared" | "isolated";
export type SubagentModelTier = "inherit" | "strong" | "balanced" | "fast";

export interface TaskSubagentUsageSummary {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  costUsd: number;
  isEstimated: boolean;
}

export interface TaskSubagentSummaryCounts {
  total: number;
  queued: number;
  running: number;
  completed: number;
  failed: number;
  totalCostUsd: number;
  totalTokens: number;
}

/**
 * Lightweight subagent summary carried in AppSnapshot / state.json.
 * Full prompt, output, and complete tool logs are retrieved on demand via IPC.
 */
export interface TaskSubagentRun {
  id: string;
  parentTaskId: string;
  depth: 1;
  role: string;
  title: string;
  status: TaskSubagentStatus;
  provider: AgentProvider;
  model: string | null;
  modelTier: SubagentModelTier;
  workspaceMode: SubagentWorkspaceMode;
  readOnly: boolean;
  ownedPaths: string[];
  worktreePath?: string | null;
  worktreeBranch?: string | null;
  merged?: boolean;
  currentStep: string | null;
  /** Tail preview (up to 1,000 chars) of output */
  outputPreview: string;
  changedFiles: string[];
  violationPaths?: string[];
  /** Ring buffer of recent activities (up to 10 entries) */
  recentActivities: WorkerActivityEntry[];
  activityCount: number;
  usage?: TaskSubagentUsageSummary;
  errorMessage?: string | null;
  createdAt: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  updatedAt: string;
}

/** Full detail returned on-demand when inspecting a subagent */
export interface TaskSubagentDetail extends TaskSubagentRun {
  prompt: string;
  fullOutput: string;
  activities: WorkerActivityEntry[];
}

export interface SubagentGuardrailConfig {
  enabled: boolean;
  /** Max concurrent subagents per parent task. null = unlimited (default). */
  maxConcurrentPerTask: number | null;
  /** Max concurrent subagents across the entire app. null = unlimited (default). */
  maxConcurrentGlobal: number | null;
  /** Max cumulative subagent spawns per task. null = unlimited (default). */
  maxTotalSpawnsPerTask: number | null;
  /** Strictly fixed to 1 (no recursive subagent spawning). */
  maxNestingDepth: 1;
  /** Inactivity watchdog timeout in ms (default: 300_000 = 5 min). Resets on every progress event (text/step/activity); no fixed overall execution timeout. */
  inactivityTimeoutMs: number;
  /** Soft budget warning threshold per task in USD. null = unlimited (default). */
  taskBudgetSoftWarnUsd: number | null;
  /** Hard budget cap per task in USD. null = unlimited (default). */
  taskBudgetHardCapUsd: number | null;
  /** Hard token cap per task. null = unlimited (default). */
  taskTokenHardCap: number | null;
  /** Default model tier for subagents. */
  defaultModelTier: SubagentModelTier;
}

export interface SubagentRealtimeEvent {
  taskId: string;
  subagentId: string;
  kind: "status" | "activity" | "output_delta" | "completed";
  run: TaskSubagentRun;
  activity?: WorkerActivityEntry;
  outputDelta?: string;
  timestamp: string;
}

export interface WorkerActivityEntry {
  id: string;
  kind: "command" | "file" | "message" | "reasoning" | "error" | "system";
  title: string;
  detail: string | null;
  timestamp: string;
  subagentId?: string;
  subagentLabel?: string;
}

export interface WorkerProgressEntry {
  id: string;
  text: string;
  timestamp: string;
}

export interface AgentTask {
  id: string;
  taskNumber: number;
  title: string;
  summary: string;
  projectId: string | null;
  projectName: string;
  projectPath: string | null;
  status: AgentTaskStatus;
  provider?: AgentProvider;
  autoResumeOnStartup?: boolean;
  workerPrompt?: string | null;
  lastWorkerPrompt?: string | null;
  /** Unsent prompt persisted when a turn fails before prompt dispatch (cleared once dispatched or cancelled). */
  pendingUnsentPrompt?: string | null;
  workerModel?: string | null;
  workerEffort?: string | null;
  currentStep: string | null;
  /** Populated when a worker explicitly requested user action/input (status === "needs_input"). */
  pendingUserAction?: TaskPendingUserAction | null;
  workerThreadId: string | null;
  activeTurnId: string | null;
  previewURL: string | null;
  /**
   * Canonical output field kept for backwards compatibility:
   * - While running: active model turn's live streaming text.
   * - When finished: clean final report ONLY (without intermediate progress concatenated).
   */
  latestOutput: string;
  /**
   * Authoritative final completion report (null while running or when failed without a report;
   * undefined on legacy persisted tasks which fall back to `latestOutput`).
   */
  finalReport?: string | null;
  /**
   * Final completion report from the most recent SUCCEEDED worker turn, persisted independently
   * of review status transitions and app restarts so failed/interrupted partial outputs never
   * masquerade as rewrite source material (`null` = no succeeded report yet; `undefined` = legacy task).
   */
  lastSucceededFinalReport?: string | null;
  /**
   * Intermediate progress / commentary messages emitted before tool calls or subsequent turns
   * in chronological order. Never concatenated into `finalReport` or completed `latestOutput`.
   */
  progressMessages?: WorkerProgressEntry[];
  activities: WorkerActivityEntry[];
  /** True when verbose logs (`activities`, `progressMessages`, `workerPrompt`, etc.) are offloaded to per-task archive files for completed tasks. */
  hasArchivedDetails?: boolean;
  /** Number of archived activity entries stored off-snapshot for completed tasks. */
  archivedActivityCount?: number;
  subagents?: TaskSubagentRun[];
  subagentSummary?: TaskSubagentSummaryCounts;
  reviewSummary?: TaskReviewSummary | null;
  reviewRounds?: TaskReviewRound[];
  worktreePath?: string | null;
  worktreeBranch?: string | null;
  baseBranch?: string | null;
  baseCommit?: string | null;
  landBranch?: string | null;
  landWorktreePath?: string | null;
  defaultBranchSync?: DefaultBranchSyncResult | null;
  landStatus?: TaskLandStatus;
  landedBranch?: string | null;
  landedCommit?: string | null;
  prUrl?: string | null;
  landError?: string | null;
  conflictFiles?: string[];
  conflictParentHead?: string | null;
  conflictTargetBranch?: string | null;
  autoResolveConflictAttempts?: number;
  createdAt: string;
  updatedAt: string;
}

export interface TaskWorktreeStatus {
  hasWorktree: boolean;
  worktreeExists: boolean;
  worktreePath: string | null;
  worktreeBranch: string | null;
  parentBranch: string | null;
  parentDirty: boolean;
  worktreeDirty: boolean;
  changedFilesCount: number;
  aheadCommits: number;
  diffSummary: string | null;
  effectiveMode: IntegrationMode;
  suggestedTargetBranch: string | null;
  landBranch?: string | null;
  landWorktreePath?: string | null;
  ghAvailable: boolean;
}

export interface LandTaskResult {
  ok: boolean;
  mode: IntegrationMode;
  action: "landed" | "noop" | "pushed" | "pr_created" | "conflict" | "error";
  errorCode?: "permission_denied" | "not_git_repo" | "review_blocker";
  targetBranch?: string | null;
  targetWorktreePath?: string | null;
  parentHead?: string | null;
  commitHash?: string | null;
  prUrl?: string | null;
  message: string;
  conflictFiles?: string[];
  activeBlockerCount?: number;
  reviewWarning?: string;
}

export interface TaskStatusUpdateOptions {
  force?: boolean;
}

export interface SyncTaskLandStatusOptions {
  retryLandIfClean?: boolean;
}

export interface SyncTaskLandStatusResult {
  ok: boolean;
  updated: boolean;
  landStatus?: TaskLandStatus;
  reason?:
    | "merged_into_parent"
    | "merged_into_base"
    | "no_changes"
    | "worktree_removed"
    | "retried_land"
    | "already_landed"
    | "unlanded"
    | "error";
  parentCanLandCleanly?: boolean;
  message: string;
}

export type ChatAttachmentKind =
  | "image"
  | "browserElement"
  | "browserURL"
  | "taskRef"
  | "consoleErrors"
  | "inboxItem";

export interface ChatAttachment {
  id: string;
  kind: ChatAttachmentKind;
  label: string;
  imagePath?: string;
  imageDataUrl?: string;
  url?: string;
  metadataText?: string;
  /** Optional Inbox item ID when `kind === "inboxItem"` (used for deduplication and UI rendering). */
  inboxItemId?: string;
  /** Optional source label (e.g. "Slack", "Teams", "GitHub") when `kind === "inboxItem"`. */
  inboxSource?: string;
  /** Optional Inbox item priority when `kind === "inboxItem"`. */
  inboxPriority?: InboxItemPriority;
}

export type ChatMessageRole = "user" | "assistant" | "taskEvent" | "system";

export interface ToolActivityChip {
  id: string;
  toolName?: string;
  label: string;
  detail: string | null;
  isCompleted: boolean;
  isError: boolean;
}

export type ChatMessageMentionRef =
  | {
      kind: "project";
      projectId: string | null;
      projectName: string;
      projectPath: string | null;
      projectColorHex: string;
    }
  | {
      kind: "task";
      taskId: string;
      taskNumber: number;
      taskTitle: string;
      taskStatus?: AgentTaskStatus;
      projectId: string | null;
      projectName: string;
      projectPath: string | null;
      projectColorHex: string;
    };

export interface ChatMessage {
  id: string;
  clientMessageId?: string;
  role: ChatMessageRole;
  provider?: AgentProvider;
  text: string;
  reasoningSummary?: string;
  attachments: ChatAttachment[];
  mentions?: ChatMessageMentionRef[];
  inferredMentions?: ChatMessageMentionRef[];
  toolChips: ToolActivityChip[];
  relatedTaskId?: string;
  taskEventKind?: ChatTaskEventKind;
  replyToMessageId?: string;
  replyToSnippet?: string;
  responderThreadId?: string;
  responderTurnId?: string;
  usage?: ChatMessageUsage;
  isStreaming: boolean;
  createdAt: string;
}

export interface ChatSessionBackendIds {
  codex?: string | null;
  agy?: string | null;
  claude?: string | null;
}

export interface ChatSession {
  id: string;
  title: string;
  preview: string;
  messages: ChatMessage[];
  createdAt: string;
  updatedAt: string;
  provider?: AgentProvider;
  backendSessionIds?: ChatSessionBackendIds;
  usageSummary?: ChatSessionUsageCompact;
}

export interface ChatSessionSummary {
  id: string;
  title: string;
  preview: string;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
  provider?: AgentProvider;
  usageSummary?: ChatSessionUsageCompact;
}

export interface BrowserConsoleEntry {
  id: string;
  level: "error" | "warning" | "log";
  text: string;
  source?: string;
  line?: number;
  timestamp: string;
}

export interface BrowserNetworkError {
  id: string;
  url: string;
  method: string;
  status: number | null;
  errorText: string;
  timestamp: string;
}

export interface BrowserTab {
  id: string;
  title: string;
  url: string;
  projectId?: string | null;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  consoleErrorCount: number;
  networkErrorCount: number;
}

export interface BrowserBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}

export type RightPaneMode = "browser" | "markdown" | "image" | "code" | "terminal";

export interface ImageReadResult {
  ok: boolean;
  filePath: string;
  fileName?: string;
  dataUrl?: string;
  mediaUrl?: string;
  mimeType?: string;
  sizeBytes?: number;
  error?: string;
}

export interface ImageActionInput {
  /** Local filesystem path (or file:// URL) if the image originates from disk. */
  filePath?: string;
  /** Rendered image src (`conductor-media://...`, `data:...`, `http(s)://...`, etc.). */
  src?: string;
  /** Optional suggested file name for Save As. */
  fileName?: string;
  /** Optional alt/label fallback for Save As default filename. */
  label?: string;
}

export interface ImageCopyResult {
  ok: boolean;
  /** True when the format (e.g. WebP/SVG/AVIF) needs renderer canvas rasterization to PNG. */
  needsRasterize?: boolean;
  /** Same-origin data URL returned with `needsRasterize: true` so renderer can rasterize safely. */
  dataUrl?: string;
  error?: string;
}

export interface ImageSaveResult {
  ok: boolean;
  canceled?: boolean;
  savedPath?: string;
  error?: string;
}

export interface ImageOpenDefaultAppResult {
  ok: boolean;
  error?: string;
}

export interface VideoReadResult {
  ok: boolean;
  filePath: string;
  fileName?: string;
  mediaUrl?: string;
  mimeType?: string;
  sizeBytes?: number;
  error?: string;
}

export interface MarkdownDocument {
  filePath: string;
  fileName: string;
  content: string;
  mtimeMs: number;
  sizeBytes: number;
}

export interface MarkdownReadResult {
  ok: boolean;
  filePath: string;
  document?: MarkdownDocument;
  error?: string;
}

export interface MarkdownWriteResult {
  ok: boolean;
  filePath: string;
  document?: MarkdownDocument;
  error?: string;
}

export interface MarkdownWatchEvent {
  filePath: string;
  kind: "changed" | "deleted" | "error";
  document?: MarkdownDocument;
  error?: string;
}

export interface ModelOption {
  id: string;
  model: string;
  displayName: string;
  description: string;
  supportedEfforts: string[];
  defaultEffort: string;
  isDefault: boolean;
}

export interface RemoteAccessStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  token: string;
  bindHost: string | null;
  tailscaleIp: string | null;
  magicDnsName: string | null;
  lanIp: string | null;
  url: string | null;
  tailscaleUrl?: string | null;
  magicDnsUrl: string | null;
  lanUrl?: string | null;
  connectUri: string | null;
  linkUri?: string | null;
  connectedClients: number;
  error: string | null;
}

export interface AppSnapshot {
  snapshotEpoch?: string;
  snapshotVersion?: number;
  projects: Project[];
  scanRoots: string[];
  tasks: AgentTask[];
  messages: ChatMessage[];
  activeChatSessionId: string;
  activeChatUsage?: ChatSessionUsageSummary;
  chatSessions: ChatSessionSummary[];
  browserTabs: BrowserTab[];
  activeBrowserTabId: string | null;
  isPickingElement: boolean;
  showTaskSidebar: boolean;
  showBrowserPane: boolean;
  isConnected: boolean;
  connectionStatus: string;
  activeResponderCount: number;
  providers: Record<AgentProvider, ProviderStatus>;
  chatProvider: AgentProvider;
  workerProvider: AgentProvider;
  models: ModelOption[];
  chatModel: string | null;
  chatEffort: string | null;
  workerModel: string | null;
  workerEffort: string | null;
  defaultIntegrationMode: IntegrationMode;
  autoLandOnComplete: boolean;
  preferredLanguage: PreferredLanguage;
  voiceReadbackEnabled?: boolean;
  voiceAutoSend?: boolean;
  remoteAccessEnabled?: boolean;
  remoteAccessPort?: number;
  remoteAccessToken?: string;
  remoteAccess?: RemoteAccessStatus;
  tailnet?: TailnetStateSnapshot;
  usageRecords?: UsageRecord[];
  usageBudgets?: UsageBudgetSettings;
  quotaDisplayMode?: QuotaDisplayMode;
  providerQuotas?: ProviderQuotasMap;
  subagentGuardrails?: SubagentGuardrailConfig;
  codeReviewConfig?: CodeReviewConfig;
  inboxItems?: InboxItem[];
  scheduledJobs?: ScheduledJob[];
  desktopPet?: DesktopPetState;
  credentials?: CredentialVaultSnapshot;
  passkeys?: PasskeyVaultSnapshot;
  lastErrorBanner: string | null;
}

export interface TaskArchivedDetails {
  taskId: string;
  updatedAt: string;
  activities: WorkerActivityEntry[];
  progressMessages?: WorkerProgressEntry[];
  workerPrompt?: string | null;
  lastWorkerPrompt?: string | null;
  finalReport?: string | null;
  lastSucceededFinalReport?: string | null;
  latestOutput?: string;
  subagents?: TaskSubagentRun[];
  reviewRounds?: TaskReviewRound[];
}

export interface AppSnapshotDelta {
  snapshotEpoch: string;
  snapshotVersion: number;
  activeChatSessionId: string;
  updatedMessages?: ChatMessage[];
  updatedTasks?: AgentTask[];
  activeResponderCount?: number;
  activeChatUsage?: ChatSessionUsageSummary;
}

export interface PersistedState {
  stateRevision?: number;
  stateUpdatedAt?: string;
  stateWriterId?: string;
  projects: Project[];
  scanRoots: string[];
  tasks: AgentTask[];
  nextTaskNumber?: number;
  messages: ChatMessage[];
  chatSessions?: ChatSession[];
  activeChatSessionId?: string | null;
  browserTabs: Array<{ id: string; title: string; url: string; projectId?: string | null }>;
  activeBrowserTabId: string | null;
  showTaskSidebar: boolean;
  showBrowserPane: boolean;
  chatProvider?: AgentProvider;
  workerProvider?: AgentProvider;
  chatModel: string | null;
  chatEffort: string | null;
  workerModel: string | null;
  workerEffort: string | null;
  defaultIntegrationMode?: IntegrationMode;
  autoLandOnComplete?: boolean;
  preferredLanguage?: PreferredLanguage;
  voiceReadbackEnabled?: boolean;
  voiceAutoSend?: boolean;
  remoteAccessEnabled?: boolean;
  remoteAccessPort?: number;
  remoteAccessToken?: string;
  tailnetNodes?: TailnetNodeConfig[];
  usageRecords?: UsageRecord[];
  usageBudgets?: UsageBudgetSettings;
  quotaDisplayMode?: QuotaDisplayMode;
  subagentGuardrails?: SubagentGuardrailConfig;
  codeReviewConfig?: CodeReviewConfig;
  inboxItems?: InboxItem[];
  scheduledJobs?: ScheduledJob[];
  desktopPetEnabled?: boolean;
  desktopPetStopOnQuit?: boolean;
  passkeyAutoRespondEnabled?: boolean;
}

export interface TaskStatusUpdateResult {
  ok: boolean;
  error?: string;
}

export type ExplicitMentionTarget =
  | {
      kind: "project";
      projectId: string | null;
      projectName?: string;
      projectPath?: string | null;
      projectColorHex?: string;
    }
  | {
      kind: "task";
      taskId: string;
      taskNumber?: number;
      taskTitle?: string;
      taskStatus?: AgentTaskStatus;
      projectId?: string | null;
      projectName?: string;
      projectPath?: string | null;
      projectColorHex?: string;
    };

export interface SendMessagePayload {
  text: string;
  attachments: ChatAttachment[];
  mentions?: ExplicitMentionTarget[];
  clientMessageId?: string;
}

export interface ConductorAPI {
  platform?: NodeJS.Platform;
  getSnapshot(): Promise<AppSnapshot>;
  onSnapshot(listener: (snapshot: AppSnapshot) => void): () => void;
  onSnapshotDelta?(listener: (delta: AppSnapshotDelta) => void): () => void;
  onAttachmentFromBrowser(listener: (attachment: ChatAttachment) => void): () => void;
  onShortcut(listener: (action: string) => void): () => void;

  // Engine
  reconnect(): Promise<void>;
  setChatProvider(provider: AgentProvider): Promise<void>;
  setWorkerProvider(provider: AgentProvider): Promise<void>;
  setChatModel(model: string, effort?: string): Promise<void>;
  setWorkerModel(model: string, effort?: string): Promise<void>;
  dismissError(): Promise<void>;

  // Layout
  setLayout(patch: { showTaskSidebar?: boolean; showBrowserPane?: boolean }): Promise<void>;

  // Projects
  addProjectDialog(): Promise<Project[]>;
  scanDirectoryDialog(): Promise<Project[]>;
  rescanProjects(): Promise<void>;
  removeProject(projectId: string): Promise<void>;
  openPathInFinder(path: string): Promise<void>;
  openPathInDefaultApp?(path: string): Promise<{ ok: boolean; error?: string }>;

  // Chat (100% non-blocking)
  sendMessage(payload: SendMessagePayload): Promise<void>;
  stopMessage(messageId: string): Promise<void>;
  stopAllResponders(): Promise<void>;
  startFreshChat(): Promise<void>;
  selectChatSession(sessionId: string): Promise<void>;
  deleteChatSession(sessionId: string): Promise<void>;
  pickLocalImages(): Promise<ChatAttachment[]>;
  savePastedImage(base64Png: string): Promise<ChatAttachment | null>;

  // Settings & Integration
  setDefaultIntegrationMode(mode: IntegrationMode): Promise<void>;
  setAutoLandOnComplete(enabled: boolean): Promise<void>;
  setProjectIntegrationMode(projectId: string, mode: IntegrationMode | null): Promise<void>;
  setPreferredLanguage(language: PreferredLanguage): Promise<void>;
  setVoiceReadbackEnabled(enabled: boolean): Promise<void>;
  setVoiceAutoSend?(enabled: boolean): Promise<void>;
  setRemoteAccessEnabled(enabled: boolean): Promise<RemoteAccessStatus>;
  setRemoteAccessPort(port: number): Promise<RemoteAccessStatus>;
  regenerateRemoteAccessToken(): Promise<RemoteAccessStatus>;
  refreshRemoteAccessStatus(): Promise<RemoteAccessStatus>;
  getTailnetState(): Promise<TailnetStateSnapshot>;
  upsertTailnetNode(input: TailnetNodeUpsertInput): Promise<TailnetNodeMutationResult>;
  removeTailnetNode(nodeId: string): Promise<TailnetNodeMutationResult>;
  selectTailnetNode(nodeId: string): Promise<TailnetSwitchResult>;
  checkTailnetNodeHealth(nodeId: string): Promise<TailnetHealthCheckResult>;
  checkAllTailnetNodesHealth(): Promise<TailnetStateSnapshot>;
  discoverTailnetPeers(): Promise<TailnetStateSnapshot>;
  clearUsageRecords(): Promise<void>;
  setUsageBudgets(budgets: UsageBudgetSettings): Promise<void>;
  setQuotaDisplayMode?(mode: QuotaDisplayMode): Promise<void>;
  refreshProviderQuotas(): Promise<ProviderQuotasMap>;
  setSubagentGuardrails(
    config: Partial<SubagentGuardrailConfig>,
  ): Promise<SubagentGuardrailConfig>;
  setCodeReviewConfig(
    patch: Partial<CodeReviewConfig>,
  ): Promise<CodeReviewConfig>;
  setProjectReviewConfig(
    projectId: string,
    config: Partial<CodeReviewConfig> | null,
  ): Promise<void>;

  // Masked Credentials (macOS Keychain / Electron safeStorage)
  getCredentials(): Promise<CredentialVaultSnapshot>;
  upsertCredential(input: CredentialUpsertInput): Promise<CredentialMutationResult>;
  deleteCredential(credentialId: string): Promise<CredentialDeleteResult>;
  pickAndPreviewChromeCsv(): Promise<ChromeCsvPreviewResult>;
  previewChromeCsv(input: ChromeCsvPreviewInput): Promise<ChromeCsvPreviewResult>;
  commitChromeCsvImport(input: ChromeCsvCommitInput): Promise<ChromeCsvCommitResult>;
  cancelChromeCsvImport(sessionId: string): Promise<{ ok: boolean }>;

  // Passkeys (WebAuthn / FIDO2 virtual authenticator backed by Keychain / safeStorage)
  getPasskeys(): Promise<PasskeyVaultSnapshot>;
  setPasskeyAutoRespond(enabled: boolean): Promise<PasskeyToggleResult>;
  deletePasskey(passkeyId: string): Promise<PasskeyDeleteResult>;

  // Voice (TTS & macOS Microphone Permission)
  voiceSpeak(request: VoiceSpeakRequest): Promise<VoiceSpeakResult>;
  voiceStop(): Promise<void>;
  voiceRequestMicPermission(): Promise<VoiceMicPermissionResult>;

  // Tasks
  updateTaskStatus(
    taskId: string,
    status: AgentTaskStatus,
    options?: TaskStatusUpdateOptions,
  ): Promise<TaskStatusUpdateResult>;
  stopTaskWorker(taskId: string): Promise<void>;
  deleteTask(taskId: string): Promise<void>;
  getTaskDetail?(taskId: string): Promise<AgentTask | null>;
  getTaskGitStatus(taskId: string): Promise<string | null>;
  getTaskWorktreeStatus(taskId: string): Promise<TaskWorktreeStatus | null>;
  landTask(
    taskId: string,
    options?: { createPr?: boolean; overrideReviewBlocker?: boolean },
  ): Promise<LandTaskResult>;
  runTaskReview(
    taskId: string,
    options?: RunTaskReviewOptions,
  ): Promise<{ ok: boolean; round?: number; error?: string }>;
  cancelTaskReview(taskId: string): Promise<{ ok: boolean; error?: string }>;
  getTaskReviewDetail(taskId: string, round?: number): Promise<TaskReviewRound | null>;
  applyReviewFixes(
    taskId: string,
    options?: ApplyReviewFixesOptions,
  ): Promise<{ ok: boolean; error?: string }>;
  dismissReviewFinding(
    taskId: string,
    findingId: string,
    reason?: string,
  ): Promise<{ ok: boolean; error?: string }>;
  syncTaskLandStatus(
    taskId: string,
    options?: SyncTaskLandStatusOptions,
  ): Promise<SyncTaskLandStatusResult>;
  resolveTaskConflictWithAI(taskId: string): Promise<{ ok: boolean; error?: string }>;
  cleanupTaskWorktree(taskId: string): Promise<{ ok: boolean; error?: string }>;
  getSubagentDetail(taskId: string, subagentId: string): Promise<TaskSubagentDetail | null>;
  cancelSubagent(
    taskId: string,
    subagentId: string,
    reason?: string,
  ): Promise<{ ok: boolean; error?: string }>;
  onSubagentEvent(listener: (event: SubagentRealtimeEvent) => void): () => void;

  // Generic Inbox & Scheduled Agent Jobs
  openExternalUrl(url: string): Promise<{ ok: boolean; error?: string }>;
  listInboxItems(filter?: InboxFilterCriteria): Promise<InboxItem[]>;
  upsertInboxItem(input: UpsertInboxItemInput): Promise<UpsertInboxItemResult>;
  updateInboxItem(itemId: string, patch: UpdateInboxItemPatch): Promise<UpsertInboxItemResult>;
  deleteInboxItem(itemId: string): Promise<{ ok: boolean; error?: string }>;
  convertInboxItemToTask(
    itemId: string,
    options?: ConvertInboxItemToTaskOptions,
  ): Promise<ConvertInboxItemToTaskResult>;
  listScheduledJobs(): Promise<ScheduledJob[]>;
  upsertScheduledJob(input: ScheduledJobUpsertInput): Promise<ScheduledJobMutationResult>;
  deleteScheduledJob(jobId: string): Promise<{ ok: boolean; error?: string }>;
  toggleScheduledJob(jobId: string, enabled: boolean): Promise<ScheduledJobMutationResult>;
  runScheduledJobNow(jobId: string): Promise<ScheduledJobRunResult>;
  cancelScheduledJob(jobId: string): Promise<{ ok: boolean; error?: string }>;

  // In-App Chromium Browser (WebContentsView + CDP)
  browserSetBounds(bounds: BrowserBounds): Promise<void>;
  browserNavigate(url: string, newTab?: boolean, projectId?: string | null): Promise<string | void>;
  browserNewTab(url?: string, projectId?: string | null): Promise<string | void>;
  browserSelectTab(tabId: string): Promise<void>;
  browserCloseTab(tabId: string): Promise<void>;
  browserBack(): Promise<void>;
  browserForward(): Promise<void>;
  browserReload(): Promise<void>;
  browserToggleDevTools(): Promise<void>;
  browserToggleElementPicker(): Promise<void>;
  browserCaptureScreenshot(): Promise<ChatAttachment | null>;
  browserGetConsoleAttachment(): Promise<ChatAttachment | null>;
  browserOpenExternal(): Promise<void>;
  browserAutofillCredential(request: BrowserAutofillRequest): Promise<BrowserAutofillResult>;
  browserGetAutofillState(): Promise<BrowserAutofillPageState | null>;
  onBrowserAutofillState(listener: (state: BrowserAutofillPageState | null) => void): () => void;
  browserGetCredentialSavePrompt(): Promise<BrowserCredentialSavePrompt | null>;
  browserSaveCredentialPrompt(
    input: BrowserCredentialSaveInput,
  ): Promise<BrowserCredentialSaveResult>;
  browserDismissCredentialSavePrompt(promptId?: string): Promise<{ ok: boolean }>;
  browserNeverSaveCredentialSite(promptId: string): Promise<BrowserCredentialNeverSaveResult>;
  browserRevealPendingSavePassword(
    promptId: string,
  ): Promise<BrowserCredentialRevealPasswordResult>;
  onBrowserCredentialSavePrompt(
    listener: (prompt: BrowserCredentialSavePrompt | null) => void,
  ): () => void;

  // Local Markdown Viewer
  markdownOpenDialog(): Promise<string[]>;
  markdownReadFile(filePathOrUrl: string, baseFilePath?: string): Promise<MarkdownReadResult>;
  markdownWriteFile(filePath: string, content: string): Promise<MarkdownWriteResult>;
  markdownWatchFile(filePathOrUrl: string): Promise<{ ok: boolean; filePath?: string; error?: string }>;
  markdownUnwatch(): Promise<void>;
  onMarkdownFileChanged(listener: (event: MarkdownWatchEvent) => void): () => void;

  // Local Image Viewer
  imageReadFile(filePathOrUrl: string, baseFilePath?: string): Promise<ImageReadResult>;
  imageCopyToClipboard(input: ImageActionInput): Promise<ImageCopyResult>;
  imageSaveAs(input: ImageActionInput): Promise<ImageSaveResult>;
  imageOpenInDefaultApp(input: ImageActionInput): Promise<ImageOpenDefaultAppResult>;
  mediaReadVideo(filePathOrUrl: string, baseFilePath?: string): Promise<VideoReadResult>;

  // Project File Tree (read-only)
  fsListDir(
    dirPath: string,
    options?: { rootPath?: string; includeIgnored?: boolean },
  ): Promise<ListDirectoryResult>;
  fsReadTextFile(
    filePath: string,
    options?: { rootPath?: string },
  ): Promise<TextFileReadResult>;

  // Interactive Terminal (PTY)
  terminalCreate(options?: TerminalCreateOptions): Promise<TerminalCreateResult>;
  terminalWrite(sessionId: string, data: string): Promise<TerminalWriteResult>;
  terminalResize(sessionId: string, cols: number, rows: number): Promise<TerminalResizeResult>;
  terminalClose(sessionId: string): Promise<TerminalCloseResult>;
  onTerminalData(listener: (event: TerminalDataEvent) => void): () => void;
  onTerminalExit(listener: (event: TerminalExitEvent) => void): () => void;

  // App Updates (GitHub Releases)
  updaterGetState(): Promise<AppUpdateState>;
  updaterCheckForUpdates(): Promise<AppUpdateState>;
  updaterDownloadAndOpen(): Promise<AppUpdateState>;
  updaterCancelDownload(): Promise<AppUpdateState>;
  updaterOpenDownloaded(): Promise<{ ok: boolean; error?: string }>;
  updaterShowInFolder(): Promise<{ ok: boolean; error?: string }>;
  updaterOpenReleasePage(url?: string): Promise<void>;
  updaterInstallAndRestart(): Promise<{ ok: boolean; cancelled?: boolean; error?: string }>;
  updaterSetApplyOnQuit(enabled: boolean): Promise<AppUpdateState>;
  onUpdaterStateChanged(listener: (state: AppUpdateState) => void): () => void;

  // Desktop Pet (macOS native companion)
  desktopPetGetState(): Promise<DesktopPetState>;
  desktopPetSetEnabled(enabled: boolean): Promise<DesktopPetState>;
  desktopPetSetStopOnQuit(stopOnQuit: boolean): Promise<DesktopPetState>;
  desktopPetControl(input: DesktopPetControlInput): Promise<DesktopPetControlResult>;
  desktopPetCustomize(input: DesktopPetCustomizeInput): Promise<DesktopPetCustomizeResult>;
  desktopPetApplyRoomPreset(theme: DesktopPetRoomTheme): Promise<DesktopPetCustomizeResult>;
  desktopPetOpenFolder(): Promise<{ ok: boolean; path: string; error?: string }>;

  getPathForFile(file: File): string;
}

declare global {
  interface Window {
    conductor: ConductorAPI;
  }
}
