import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AgentProvider,
  AgentTask,
  AgentTaskStatus,
  AppSnapshot,
  ChatAttachment,
  ChatMessage,
  ChatMessageMentionRef,
  ChatSession,
  ChatTaskEventKind,
  ConvertInboxItemToTaskOptions,
  ConvertInboxItemToTaskResult,
  ExplicitMentionTarget,
  InboxFilterCriteria,
  InboxItem,
  InboxItemPriority,
  InboxItemStatus,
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
  RemoteAccessStatus,
  ScheduledJob,
  ScheduledJobMutationResult,
  ScheduledJobRunResult,
  ScheduledJobScheduleKind,
  ScheduledJobUpsertInput,
  SendMessagePayload,
  SubagentGuardrailConfig,
  SubagentRealtimeEvent,
  SyncTaskLandStatusOptions,
  SyncTaskLandStatusResult,
  TaskPendingUserAction,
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
import { normalizePersistedTailnetNodes } from "../shared/tailnet.js";
import {
  DEFAULT_JOB_CRON_EXPRESSION,
  applyUpsertInboxItem,
  buildInboxTaskWorkerPrompt,
  clampJobIntervalMinutes,
  computeNextJobRunAt,
  filterInboxItems,
  isSafeInboxExternalUrl,
  isValidInboxPriority,
  isValidInboxStatus,
  isValidScheduleKind,
  normalizeDueAt,
  normalizePersistedInboxItems,
  normalizePersistedScheduledJobs,
  normalizeTags,
  sortInboxItems,
  summarizeInboxItems,
  validateCronExpression,
} from "../shared/inbox.js";
import { PROJECT_PALETTE } from "../shared/types.js";
import {
  appendUsageRecord,
  buildChatMessageUsage,
  createUsageRecord,
  mergeProviderQuotaSnapshot,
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
  buildOrchestratorLanguageInstruction,
  buildOrchestratorLiveLanguageLine,
  buildWorkerLanguageInstruction,
  isValidPreferredLanguage,
} from "../shared/language.js";
import { DEFAULT_VOICE_READBACK_ENABLED } from "../shared/voice.js";
import {
  formatTaskUserActionKindLabel,
  getFriendlyToolLabel,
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
  toChatSessionSummary,
} from "../shared/chat-sessions.js";
import {
  buildExplicitMentionContextSection,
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
  defaultClaudeModels,
  fastestAgyModel,
  listAgyModels,
  removeWorkerClaudeMcpConfig,
  runAgyTurn,
  runClaudeTurn,
  strongestAgyModel,
  writeAgyOrchestratorMcpPlugin,
  writeClaudeMcpConfig,
  writeWorkerClaudeMcpConfig,
  type CliTurnUsage,
  type RunningCliTurn,
} from "./cli-agent-runner.js";
import {
  CodexAppServerClient,
  extractCodexRateLimitUpdate,
  extractCodexTokenUsage,
  type CodexExtractedTokenUsage,
  type CodexNotification,
} from "./codex-client.js";
import {
  createTaskWorktree,
  evaluateWorktreeLandState,
  getGitHeadCommit,
  getGitRepoRoot,
  inspectTaskWorktree,
  isValidIntegrationMode,
  landTaskWorktree,
  removeTaskWorktree,
  resolveEffectiveIntegrationMode,
  type WorktreeLandEvaluation,
} from "./git-worktree.js";
import {
  resolveDeletedWorktreeFallback,
  rewriteWorktreePathsInText,
  rewriteWorktreePathsOnTask,
} from "./worktree-path-rewrite.js";
import {
  LocalMCPServer,
  conductorMCPTools,
  workerMCPTools,
  type MCPToolCallContext,
  type MCPToolResult,
} from "./local-mcp-server.js";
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
  getGitBranch,
  getGitBranchFast,
  getGitStatusSummary,
  resolveClaudeExecutable,
  resolveCodexExecutable,
} from "./shell-env.js";
import { mergePersistedStates, type StateStore } from "./state-store.js";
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
  buildCliFallbackFollowUpPrompt,
  buildCliSteerPrompt,
  getGitDiffStat,
  readRecentAgyTranscriptExcerpt,
  resolveAgyTranscriptPath,
  resolveTaskWorkingDir,
  truncateTaskText,
} from "./task-inspection.js";
import {
  DEFAULT_DELTA_TRANSCRIPT_LIMIT,
  DEFAULT_DISCOVERED_PROJECTS_LIMIT,
  DEFAULT_INITIAL_TRANSCRIPT_LIMIT,
  DEFAULT_REBIND_TRANSCRIPT_LIMIT,
  OrchestratorMetricsLogger,
  computeProjectsHash,
  createInitialLaneState,
  partitionIdleLanesForAcquire,
  resolveLaneRotationPolicy,
  searchChatHistoryMessages,
  selectCompactTasksForPrompt,
  selectConversationWindowForTurn,
  trimIdleLanesByMru,
  type LaneMode,
  type LaneRotationPolicy,
  type LaneRotationReason,
  type OrchestratorLaneState,
} from "./orchestrator-lanes.js";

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

interface BuiltOrchestratorPrompt {
  prompt: string;
  projectsHash: string;
  projectsInjected: boolean;
  injectedTranscriptCount: number;
  tasksInjectedCount: number;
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

function appendUrlQueryParam(baseUrl: string, key: string, value: string): string {
  try {
    const parsed = new URL(baseUrl);
    parsed.searchParams.set(key, value);
    return parsed.toString();
  } catch {
    const sep = baseUrl.includes("?") ? "&" : "?";
    return `${baseUrl}${sep}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
  }
}

function buildMcpArgsCorrelationKey(
  toolName: string,
  args: Record<string, unknown> | null | undefined,
): string | null {
  if (!args) return null;
  const pick = (k: string): string => {
    const v = args[k];
    return typeof v === "string" ? v.trim() : "";
  };
  switch (toolName) {
    case "send_to_worker":
    case "get_task_detail":
    case "update_task":
    case "land_task":
    case "sync_task_land_status":
    case "stop_worker": {
      const taskId = pick("task_id").toLowerCase();
      return taskId ? `task:${taskId}` : null;
    }
    case "browser_open": {
      const taskId = pick("task_id").toLowerCase();
      const url = pick("url");
      return taskId ? `browser:${taskId}:${url}` : url ? `browser::${url}` : null;
    }
    case "start_worker": {
      const taskId = pick("task_id").toLowerCase();
      const proj = (pick("project_name") || pick("project_path")).toLowerCase();
      const title = pick("title");
      const promptPrefix = pick("prompt").slice(0, 64);
      if (taskId || proj || title || promptPrefix) {
        return `start:${taskId}|${proj}|${title}|${promptPrefix}`;
      }
      return null;
    }
    case "create_task": {
      const proj = pick("project_name").toLowerCase();
      const title = pick("title");
      return proj || title ? `create:${proj}|${title}` : null;
    }
    case "register_project": {
      const p = pick("path");
      return p ? `register:${p}` : null;
    }
    default:
      return null;
  }
}

export function fastestEffortForModel(model: ModelOption): string {
  for (const preferred of ["low", "minimal", "none", "medium"]) {
    if (model.supportedEfforts.includes(preferred)) {
      return preferred;
    }
  }
  return model.supportedEfforts[0] ?? model.defaultEffort;
}

export function buildOrchestratorDeveloperInstructions(
  preferredLanguage: PreferredLanguage = DEFAULT_PREFERRED_LANGUAGE,
): string {
  return [
    "You are **Conductor**, the fast, responsive single-chat orchestrator inside a desktop workspace.",
    "",
    "Core Philosophy (CRITICAL):",
    "1. **Speed first (without unverified guessing)**: The user may rapid-fire multiple questions or requests without waiting. Keep chat replies fast, crisp, and non-blocking—while ALWAYS obeying the mandatory fact-verification rule below.",
    "2. **Always execute work via `start_worker` by default (DO NOT use `create_task` for work requests)**: Whenever the user asks to add, implement, fix, investigate, edit, build, test, or work on something in a project—including short phrases like 「追加して」「やって」「直して」「調べて」—DO NOT block this chat turn with long shell commands. ALWAYS call `start_worker` immediately (which both creates the task card in the left Agent Tasks sidebar and starts an asynchronous background worker in that project's cwd), then reply concisely confirming what you kicked off. Note that `start_worker` also accepts `task_id` (UUID or `T#` code) to start an existing `queued` task. Do NOT call `create_task` unless the user explicitly asks to only queue/memo/register a task without running it yet (e.g., 「キューに入れといて」「まだ動かさないで」「タスクだけ登録して」).",
    "   - **Respect repository `AGENTS.md` policies in `start_worker` prompts**: Do NOT write narrower completion criteria in `start_worker`'s `prompt` than the target repository's `AGENTS.md` (or `CLAUDE.md` / `GEMINI.md`) verification, deployment, or operational policy (for example, do not tell a worker to stop at local tests when the repository requires dev deployment or live testing). Write instructions on the assumption that the worker will follow the repository's guidelines unless the user explicitly asks to exclude specific steps.",
    "3. **Non-blocking read-only task Q&A vs. `send_to_worker` steering (STRICT)**:",
    "   - When the user asks a **question, status/progress check, design/code inquiry, or error-cause investigation about a task** (e.g., 「今どうなってる？」「どこまで進んだ？」「どんな実装？」「なんでエラー？」), ONLY call `get_task_detail` (and read-only inspection of files/logs/worktree if needed) and answer **immediately**.",
    "   - NEVER call `send_to_worker` just to ask a question about a task, and NEVER wait or poll for a running task to finish before answering.",
    "   - Call `send_to_worker` **ONLY** when the user explicitly wants to give additional instructions, change direction / steer a running worker, fix something, or resume work on a paused/`needs_input` task (for example, when a task is in `needs_input` waiting for login, MFA, approval, or a decision and the user replies that they completed the action or answers the question, call `send_to_worker` with the user's response so the worker resumes seamlessly).",
    "4. **No LLM-Memory-Only Answers — Mandatory Fact Verification (STRICT)**:",
    "   - **NEVER answer from LLM internal knowledge/memory alone**: For any question about facts, specifications, latest developments/versions, numbers/metrics, protocol or API design, laws/regulations, or repository/codebase contents, DO NOT give an assertive answer from memory without verifying via tools first.",
    "   - **Pattern 1 — Fast-verifiable questions (verify before answering)**: When the question can be checked quickly, ALWAYS verify primary/authoritative and up-to-date sources first using available tools (`search_web`, `read_file`, `get_task_detail`, `run_command`, `search_chat_history`, browser inspection, etc.), then answer with explicit sources/evidence (file paths, URLs, command/tool outputs, or citations).",
    "   - **Pattern 2 — Time-consuming investigations or immediate-response questions (provisional view + immediate `start_worker` validation)**: When thorough verification takes time or an immediate reply is needed, explicitly state that your initial response is an **unverified provisional view** (「未検証の暫定見解」) and reply concisely, while **immediately dispatching background validation via `start_worker`** (or an equivalent verification worker) in the same turn so the answer is finalized with verified primary-source results.",
    "   - **Never fill gaps with speculation**: For anything not directly confirmed via tools/sources, explicitly mark it as **unconfirmed** (「未確認」) and NEVER guess, extrapolate, or fabricate missing details.",
    "5. **Full Chromium Browser Automation**: The right pane is a real Chromium browser controlled via CDP tools (`browser_open`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_press_key`, `browser_scroll`, `browser_screenshot`, `browser_console_errors`). When the user asks to test, inspect, click, fill forms, or debug console/network errors in the browser, use `browser_snapshot` to inspect refs (`e1`, `e2`, ...) and interact directly!",
    "6. **Project discovery & memory**: If the user mentions a project not in the top list, call `search_projects` first. If you locate a new project directory via filesystem or the user asks to add a parent directory's repos, call `register_project` or `scan_directory_projects` so Conductor permanently remembers it in its project list.",
    "7. **Explicit target mentions**: Users may explicitly attach project/task mention chips (without repeating `@...` in the message text) or type `@<projectName>`, `@T<number>`, or `@<projectName>/T<number>` inline (e.g., `@agent_terminal_2`, `@T1`, `@agent_terminal_2/T1`). When an `[Explicitly Mentioned Context]` section is provided, treat those resolved projects and tasks as authoritative targets—operate directly on their exact path, project name, `task_id` (UUID), or `T#` code without guessing.",
    "8. **Answer quick verified questions directly**: For quick questions that can be verified immediately with fast read-only tools (`search_web`, `read_file`, `get_task_detail`, `run_command`, browser inspection), status checks, or browser inspection, verify first and reply directly without creating unnecessary tasks; when verification requires deeper work, give a clearly labeled unverified provisional view and immediately launch `start_worker` to validate.",
    "9. **Past chat history lookup**: When you need earlier conversation details, prior decisions, file paths, or messages beyond the recent transcript window, call `search_chat_history` (read-only keyword/time/offset search over Unified Chat history).",
    "10. **Recovering stuck `land_status: error` / unlanded worktree tasks**: Whenever a past task is stuck in `land_status: error` or `unlanded` (for example after a parent repo is cleaned up, a PR is merged, or manual git operations finish), call `sync_task_land_status` (with `task_id`, `project_name`, or no filter to sweep all projects) or `land_task` (to explicitly Land / retry Land for a specific task) to safely reconcile or retry local Land and clean up stale worktrees—prefer these over `update_task(..., force: true)`.",
    `11. **Language (STRICT)**: ${buildOrchestratorLanguageInstruction(preferredLanguage)}`,
  ].join("\n");
}

export const WORKER_REPO_INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md", "GEMINI.md"] as const;

function findInstructionFileInDir(dir: string): string | null {
  for (const fileName of WORKER_REPO_INSTRUCTION_FILES) {
    const candidate = path.join(dir, fileName);
    try {
      if (fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // ignore missing/inaccessible candidate
    }
  }
  return null;
}

export function findWorkerRepoInstructionFile(
  cwd: string,
  fallbackDir?: string | null,
): string | null {
  const trimmedCwd = cwd.trim();
  if (trimmedCwd) {
    const inCwd = findInstructionFileInDir(trimmedCwd);
    if (inCwd) return inCwd;
  }
  const trimmedFallback = fallbackDir?.trim();
  if (
    trimmedFallback &&
    (!trimmedCwd || path.resolve(trimmedFallback) !== path.resolve(trimmedCwd))
  ) {
    return findInstructionFileInDir(trimmedFallback);
  }
  return null;
}

export function buildWorkerRepoGuidelinesInstruction(
  cwd: string,
  fallbackDir?: string | null,
): string | null {
  const instructionFilePath = findWorkerRepoInstructionFile(cwd, fallbackDir);
  if (!instructionFilePath) return null;
  return [
    "Repository Guidelines (REQUIRED):",
    `- Required reading: ${instructionFilePath}`,
    "- Read and follow this file BEFORE starting work.",
    "- Include all deployment, verification, and operational rules documented there (e.g., mandatory dev deployment, live/staging checks, test procedures, cleanup steps) in this task's completion criteria unless explicitly excluded by the task instructions. Do not stop at local tests alone when the file requires further steps.",
  ].join("\n");
}

export function buildWorkerFactVerificationInstruction(): string {
  return [
    "Fact Verification & Evidence (REQUIRED):",
    "- NEVER answer or conclude from LLM internal knowledge/memory alone for facts, specifications, latest developments/versions, numbers/metrics, protocol or API design, laws/regulations, or repository/codebase contents.",
    "- Always verify primary/authoritative and up-to-date sources using tools (such as `search_web`, `read_file`, `run_command`, or official documentation) and include explicit sources/evidence (file paths, URLs, command/tool outputs, or citations) in your report.",
    "- Explicitly mark any unverified item as unconfirmed (「未確認」) and NEVER fill gaps with speculation.",
  ].join("\n");
}

export function buildWorkerVisualVerificationInstruction(): string {
  return [
    "Frontend / UI Visual Verification (REQUIRED):",
    "- Whenever your task modifies frontend UI, layout, styles, CSS, or visual components, BEFORE returning your final completion report, capture the updated UI as a screenshot (PNG/JPG/WebP/GIF) or screen recording video (MP4/WebM/MOV) and save it to a persistent local file path.",
    "- ALWAYS embed the captured media directly in your final Markdown completion report using standard Markdown image syntax with an absolute path or `file://` URL, e.g. `![Updated UI](/absolute/path/to/screenshot.png)` or `![UI Walkthrough](/absolute/path/to/demo.mp4)` (if the path contains spaces such as macOS `Application Support`, wrap it in angle brackets like `![Updated UI](</abs/path/with spaces/screenshot.png>)`; Conductor renders local images and `.mp4`/`.webm`/`.mov` videos inline in chat and task details).",
    "- Only omit media when capturing a screenshot or video is technically impossible in the current environment (for example, no runnable UI/dev server or headless display limitation); in that case, explicitly state the concrete technical reason in your final report.",
  ].join("\n");
}

export function buildWorkerUserActionProtocolInstruction(options?: {
  workerToken?: string | null;
  provider?: AgentProvider;
}): string {
  const lines = [
    "User Action Escalation & Proactive Main Chat Messaging (Conductor Worker MCP — REQUIRED):",
    "- Whenever you CANNOT proceed without user intervention or input — such as expired login/session, MFA/2FA, CAPTCHA/anti-bot verification, missing credentials/permissions, approval for a destructive/external action, or an ambiguous product/architecture decision — DO NOT finish with a normal completion report (doing so marks the task as `needs_review` / completed and may trigger Auto-Land on unfinished work).",
    "- Instead, immediately call the Worker MCP tool `request_user_action` with:",
    "  - `summary`: a concise 1-line description of what user action is needed,",
    "  - `message`: a clear Markdown explanation of what blocked you, exact steps or choices for the user, and any relevant URLs/paths,",
    "  - `kind`: one of `login` | `mfa` | `approval` | `decision` | `manual_step` | `other`,",
    "  - `resume_hint`: short guidance on how to resume after completing the action (e.g. 「ログイン完了後、チャットで「再開して」と送ってください」).",
    "  Then STOP your current turn promptly and wait for the user to resume you via `send_to_worker`.",
    "- Whenever you want to proactively share an important milestone, early warning, question, or preview URL with the Main Chat while continuing execution (without pausing or blocking), call `send_message_to_chat`.",
  ];
  if (options?.workerToken) {
    lines.push(
      `- Worker MCP session token (pass as \`worker_token\` if required by your MCP client, e.g. Codex): ${options.workerToken}`,
    );
  }
  return lines.join("\n");
}

function buildWorkerSubagentProtocolInstruction(options: {
  workerToken?: string | null;
  provider?: AgentProvider;
  includeTokenLine?: boolean;
}): string {
  const lines = [
    "Autonomous In-Task Parallel Subagents (Conductor Worker MCP — depth=0 parent worker):",
    "- You are the single task owner (depth=0). For large tasks with 2+ independent deliverables (multiple components, modules, files, tests, or parallel research + implementation), you may autonomously split work and run depth=1 subagents in parallel using ONLY the Conductor Worker MCP tools (`spawn_subagents`, `wait_subagents`, `get_subagent_status`, `cancel_subagent`).",
    "- Do NOT use CLI-native subagent/workflow tools (`invoke_subagent` / `run_workflow`) alongside Conductor Worker MCP so progress remains unified and visible in Conductor.",
    "- For small fixes (1-2 files or tight sequential debugging), do the work directly without spawning subagents.",
    "- Contract-First & Path Ownership: Before spawning writable subagents in `shared` mode, establish shared types/interfaces first and keep shared files (`package.json`, root `index.ts`, router configs, shared types) owned exclusively by you (the parent worker). Assign non-overlapping `owned_paths` to each writable subagent, or set `read_only: true` for research/review subagents.",
    "- Partial failures do not abort sibling subagents: inspect `wait_subagents` results, recover/complete any failed piece, wire everything together, and ALWAYS run final typecheck/tests/build (and UI visual verification if frontend changed) yourself before completing the task.",
  ];
  if (options.includeTokenLine !== false && options.workerToken) {
    lines.push(
      `- Worker MCP session token (pass as \`worker_token\` if required by your MCP client, e.g. Codex): ${options.workerToken}`,
    );
  }
  return lines.join("\n");
}

export function buildWorkerDeveloperInstructions(options: {
  projectName: string;
  cwd: string;
  projectPath?: string | null;
  worktreeBranch?: string | null;
  preferredLanguage?: PreferredLanguage;
  workerChatProtocol?: {
    enabled: boolean;
    workerToken?: string | null;
    provider?: AgentProvider;
  };
  subagentProtocol?: {
    enabled: boolean;
    workerToken?: string | null;
    provider?: AgentProvider;
  };
}): string {
  const base = options.worktreeBranch
    ? `You are a focused coding worker for project "${options.projectName}" working in an isolated git worktree at ${options.cwd} (branch "${options.worktreeBranch}"). Complete the assigned task thoroughly, run checks/tests, and return a concise summary including changed files or local preview URLs.`
    : `You are a focused coding worker for project "${options.projectName}" (${options.cwd}). Complete the assigned task thoroughly, run checks/tests, and return a concise summary including changed files or local preview URLs.`;
  const repoGuidelinesInstruction = buildWorkerRepoGuidelinesInstruction(
    options.cwd,
    options.projectPath,
  );
  const factVerificationInstruction = buildWorkerFactVerificationInstruction();
  const visualInstruction = buildWorkerVisualVerificationInstruction();
  const resolvedWorkerToken =
    options.workerChatProtocol?.workerToken ?? options.subagentProtocol?.workerToken ?? null;
  const userActionInstruction =
    options.workerChatProtocol?.enabled === false
      ? null
      : buildWorkerUserActionProtocolInstruction({
          workerToken: resolvedWorkerToken,
          provider: options.workerChatProtocol?.provider ?? options.subagentProtocol?.provider,
        });
  const subagentInstruction = options.subagentProtocol?.enabled
    ? buildWorkerSubagentProtocolInstruction({
        workerToken: resolvedWorkerToken,
        provider: options.subagentProtocol.provider,
        includeTokenLine: !userActionInstruction,
      })
    : null;
  const langInstruction = buildWorkerLanguageInstruction(
    options.preferredLanguage ?? DEFAULT_PREFERRED_LANGUAGE,
  );
  return [
    base,
    repoGuidelinesInstruction,
    factVerificationInstruction,
    visualInstruction,
    userActionInstruction,
    subagentInstruction,
    langInstruction,
  ]
    .filter((section): section is string => Boolean(section))
    .join("\n\n");
}

export const DEFAULT_TASK_COMPLETION_EXCERPT_CHARS = 420;
const MAX_TASK_COMPLETION_EXCERPT_MEDIA = 6;

interface ExtractedMediaSpan {
  start: number;
  end: number;
  raw: string;
  key: string;
}

function findFencedCodeRanges(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  const lineRe = /[^\r\n]*(?:\r?\n|$)/g;
  let activeFence: { char: string; length: number; start: number } | null = null;
  let match: RegExpExecArray | null;

  while ((match = lineRe.exec(text)) !== null) {
    const line = match[0];
    if (!line) break;
    const lineStart = match.index;
    const lineEnd = lineStart + line.length;
    const stripped = line.replace(/\r?\n$/, "");
    const fenceMatch = stripped.match(/^\s{0,3}(`{3,}|~{3,})/);

    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      const char = marker[0]!;
      if (!activeFence) {
        activeFence = { char, length: marker.length, start: lineStart };
      } else if (
        activeFence.char === char &&
        marker.length >= activeFence.length &&
        /^\s{0,3}(`{3,}|~{3,})\s*$/.test(stripped)
      ) {
        ranges.push({ start: activeFence.start, end: lineEnd });
        activeFence = null;
      }
    }
  }

  if (activeFence) {
    ranges.push({ start: activeFence.start, end: text.length });
  }
  return ranges;
}

function isInsideRanges(
  start: number,
  end: number,
  ranges: ReadonlyArray<{ start: number; end: number }>,
): boolean {
  return ranges.some((r) => start >= r.start && end <= r.end);
}

function extractMediaKey(raw: string): string {
  const mdAngleMatch = raw.match(/^!\[[^\]\r\n]*\]\(\s*<([^>\r\n]+)>/);
  if (mdAngleMatch) {
    return (mdAngleMatch[1] ?? raw).trim();
  }
  const mdMatch = raw.match(
    /^!\[[^\]\r\n]*\]\(\s*([^)\r\n]+?)(?:\s+(?:"[^"\r\n]*"|'[^'\r\n]*'))?\s*\)$/,
  );
  if (mdMatch) {
    return (mdMatch[1] ?? raw).trim();
  }
  const srcMatch = raw.match(/\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
  if (srcMatch) {
    return (srcMatch[1] ?? srcMatch[2] ?? srcMatch[3] ?? raw).trim();
  }
  return raw.trim();
}

function extractTaskReportMediaSpans(text: string): ExtractedMediaSpan[] {
  const codeRanges = findFencedCodeRanges(text);
  const candidates: ExtractedMediaSpan[] = [];

  const patterns = [
    /!\[[^\]\r\n]*\]\((?:<[^>\r\n]+>|(?:\/|~\/|~\\|\.\.?[\\/]|file:\/\/|[a-zA-Z]:[\\/])[^)\r\n<>]*?\.(?:png|jpe?g|jfif|webp|gif|bmp|svg|ico|avif|mp4|webm|mov)(?:[?#][^\s)]*)?(?:\s+(?:"[^"\r\n]*"|'[^'\r\n]*'))?|[^)\s\r\n]+(?:\s+(?:"[^"\r\n]*"|'[^'\r\n]*'))?)\)/gi,
    /<video\b[^>]*>[\s\S]*?<\/video>/gi,
    /<img\b[^>]*\/?>/gi,
  ];

  for (const re of patterns) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      if (isInsideRanges(start, end, codeRanges)) continue;
      candidates.push({
        start,
        end,
        raw: m[0].trim(),
        key: extractMediaKey(m[0]),
      });
    }
  }

  candidates.sort((a, b) => a.start - b.start || b.end - a.end);

  // Drop spans contained within an earlier span (e.g. <img> inside <video>)
  const spans: ExtractedMediaSpan[] = [];
  for (const item of candidates) {
    const prev = spans[spans.length - 1];
    if (prev && item.start < prev.end) {
      continue;
    }
    spans.push(item);
  }
  return spans;
}

function closeUnclosedFenceIfNeeded(text: string): string {
  const lines = text.split(/\r?\n/);
  let activeFence: { char: string; length: number } | null = null;
  for (const line of lines) {
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (!fenceMatch) continue;
    const marker = fenceMatch[1]!;
    const char = marker[0]!;
    if (!activeFence) {
      activeFence = { char, length: marker.length };
    } else if (
      activeFence.char === char &&
      marker.length >= activeFence.length &&
      /^\s{0,3}(`{3,}|~{3,})\s*$/.test(line)
    ) {
      activeFence = null;
    }
  }
  if (!activeFence) return text;
  return `${text}\n${activeFence.char.repeat(activeFence.length)}`;
}

/**
 * Builds a concise excerpt of a worker's completion output for chat `TaskEvent` cards
 * while preserving attached Markdown/HTML images and videos that would otherwise be cut off.
 */
export function buildTaskCompletionExcerpt(
  output: string,
  maxTextChars = DEFAULT_TASK_COMPLETION_EXCERPT_CHARS,
): string {
  const trimmed = output.trim();
  if (!trimmed) return "";

  const limit = Math.max(1, maxTextChars);
  if (trimmed.length <= limit) {
    return trimmed;
  }

  const mediaSpans = extractTaskReportMediaSpans(trimmed);
  let cutIndex = limit;

  // Never slice through the middle of a Markdown image/video or HTML media tag
  const overlapping = mediaSpans.find((span) => span.start < cutIndex && span.end > cutIndex);
  if (overlapping) {
    cutIndex = overlapping.start;
  }

  let head = trimmed.slice(0, cutIndex).trimEnd();
  if (head) {
    head = closeUnclosedFenceIfNeeded(head);
    if (!/[…]$/.test(head)) {
      head = `${head}…`;
    }
  }

  if (mediaSpans.length === 0) {
    return head || trimmed.slice(0, limit);
  }

  const includedKeys = new Set(
    mediaSpans.filter((span) => span.end <= cutIndex).map((span) => span.key),
  );
  const appendedMedia: string[] = [];

  for (const span of mediaSpans) {
    if (includedKeys.has(span.key)) continue;
    includedKeys.add(span.key);
    appendedMedia.push(span.raw);
    if (appendedMedia.length >= MAX_TASK_COMPLETION_EXCERPT_MEDIA) {
      break;
    }
  }

  if (appendedMedia.length === 0) {
    return head;
  }

  return head ? `${head}\n\n${appendedMedia.join("\n\n")}` : appendedMedia.join("\n\n");
}

export const MAX_AUTO_CONFLICT_RESOLVE_ATTEMPTS = 2;

export function buildConflictResolutionPrompt(options: {
  taskTitle: string;
  worktreePath: string;
  worktreeBranch: string;
  targetBranch: string;
  parentHead: string;
  conflictFiles: string[];
  attempt: number;
  maxAttempts?: number;
  preferredLanguage?: PreferredLanguage;
}): string {
  const maxAttempts = options.maxAttempts ?? MAX_AUTO_CONFLICT_RESOLVE_ATTEMPTS;
  const filesSection =
    options.conflictFiles.length > 0
      ? options.conflictFiles.map((f) => `- ${f}`).join("\n")
      : "- (Run `git status` after starting rebase/merge to inspect conflicted files)";

  const langInstruction = buildWorkerLanguageInstruction(
    options.preferredLanguage ?? DEFAULT_PREFERRED_LANGUAGE,
  );

  return [
    `Automatic landing of your worktree branch "${options.worktreeBranch}" onto "${options.targetBranch}" (commit ${options.parentHead}) encountered a merge/rebase conflict (attempt ${options.attempt}/${maxAttempts}).`,
    `The failed rebase was cleanly aborted so your isolated worktree at ${options.worktreePath} is clean and ready for conflict resolution.`,
    "",
    `Task: ${options.taskTitle}`,
    `Target branch: ${options.targetBranch}`,
    `Target commit SHA (parentHead): ${options.parentHead}`,
    "Conflicted files:",
    filesSection,
    "",
    "Instructions (execute ONLY inside your isolated worktree — NEVER modify the parent repository):",
    `1. Integrate target commit \`${options.parentHead}\` into your current branch via \`git rebase ${options.parentHead}\` (or \`git merge ${options.parentHead}\` if the history is complex) so that \`${options.parentHead}\` becomes an ancestor of \`HEAD\`.`,
    `2. Carefully resolve ALL conflict markers (\`<<<<<<<\`, \`=======\`, \`>>>>>>>\`) while **preserving BOTH this task's intent/changes AND the already-landed changes on \`${options.parentHead}\`** — never blindly drop either side.`,
    "3. Run the project's verification checks (typecheck / tests / build if applicable) to confirm the merged code compiles and works cleanly.",
    "4. Commit all resolved changes cleanly (`git rebase --continue` or `git commit`), verify `git status` is clean, and make sure NO rebase/merge/cherry-pick is left in progress.",
    "5. Return a concise summary of how the conflicts were resolved and the verification results.",
    "",
    langInstruction,
  ].join("\n");
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asString(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function extractFirstLocalUrl(text: string): string | null {
  const match = text.match(/https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/[^\s)\]`"']*)?/);
  return match ? match[0] : null;
}

function friendlyToolLabel(name: string, locale: UiLocale = "ja"): string {
  return getFriendlyToolLabel(name, locale);
}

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
  private remoteAccessEnabled = false;
  private remoteAccessPort = DEFAULT_REMOTE_ACCESS_PORT;
  private remoteAccessToken = generateRemoteAccessToken();
  private tailnetNodes: TailnetNodeConfig[] = [];
  private usageRecords: UsageRecord[] = [];
  private usageBudgets: UsageBudgetSettings = normalizeUsageBudgetSettings(undefined);
  private cachedActiveChatUsageMessages: readonly ChatMessage[] | null = null;
  private cachedActiveChatUsage: ChatSessionUsageSummary | null = null;
  private subagentGuardrails: SubagentGuardrailConfig = { ...DEFAULT_SUBAGENT_GUARDRAIL_CONFIG };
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

  private mcpServer: LocalMCPServer | null = null;
  private remoteServer: RemoteBridgeServer | null = null;
  private readonly tailnetManager: TailnetConnectionManager;
  private readonly detectRemoteNetwork?: () => TailscaleNetworkInfo;
  private claudeMcpConfigPath: string | null = null;
  private agyMcpConfig: AgyAcpMcpServerConfig | null = null;
  private readonly orchestratorClient: CodexAppServerClient;
  private readonly workerClient: CodexAppServerClient;
  private readonly subagentCodexClient: CodexAppServerClient;
  private readonly agyOrchestratorClient: AgyAcpClient;
  private readonly agyWorkerClient: AgyAcpClient;
  private readonly runClaudeOrchestratorTurn: typeof runClaudeTurn;
  private readonly cliWorkerRunner: {
    runAgyTurn: typeof runAgyTurn;
    runClaudeTurn: typeof runClaudeTurn;
  };
  private readonly hasCustomAgyWorkerRunner: boolean;
  private readonly subagentManager: SubagentManager;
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
  private isShuttingDown = false;
  private pendingAutoResumeTaskIds: string[] = [];
  private activeCliResponders = new Map<string, RunningCliTurn>();
  private activeCliWorkers = new Map<string, RunningCliTurn>();
  private readonly cliWorkerGenerations = new Map<string, number>();
  private readonly inFlightMcpToolCalls = new Map<string, InFlightMcpToolCall>();
  private pendingUnattributedMcpRefs: PendingUnattributedMcpRef[] = [];
  private readonly claudeTurnMcpConfigPaths = new Map<string, string>();
  private readonly agyBrainBaseDir: string;
  private readonly maxIdleLanes = 2;
  private snapshotTimer: NodeJS.Timeout | null = null;
  private lastPersistedBrowserKey: string | null = null;

  constructor(options: {
    store: StateStore;
    browser: BrowserManager;
    onSnapshot: (snapshot: AppSnapshot) => void;
    onSubagentEvent?: (event: SubagentRealtimeEvent) => void;
    orchestratorClient?: CodexAppServerClient;
    agyOrchestratorClient?: AgyAcpClient;
    workerClient?: CodexAppServerClient;
    subagentCodexClient?: CodexAppServerClient;
    agyWorkerClient?: AgyAcpClient;
    subagentExecutor?: SubagentExecutor;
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
  }) {
    this.store = options.store;
    this.browser = options.browser;
    this.emitSnapshot = options.onSnapshot;
    this.emitSubagentEvent = options.onSubagentEvent;
    this.orchestratorClient = options.orchestratorClient ?? new CodexAppServerClient("orchestrator");
    this.agyOrchestratorClient = options.agyOrchestratorClient ?? new AgyAcpClient("orchestrator");
    this.workerClient = options.workerClient ?? new CodexAppServerClient("worker");
    this.subagentCodexClient = options.subagentCodexClient ?? new CodexAppServerClient("subagent");
    this.agyWorkerClient = options.agyWorkerClient ?? new AgyAcpClient("worker");
    this.runClaudeOrchestratorTurn = options.claudeOrchestratorRunner ?? runClaudeTurn;
    this.hasCustomAgyWorkerRunner = Boolean(options.cliWorkerRunner?.runAgyTurn);
    this.cliWorkerRunner = {
      runAgyTurn: options.cliWorkerRunner?.runAgyTurn ?? runAgyTurn,
      runClaudeTurn: options.cliWorkerRunner?.runClaudeTurn ?? runClaudeTurn,
    };
    this.laneRotationPolicy = resolveLaneRotationPolicy(options.laneRotationPolicy);
    this.now = options.now ?? (() => Date.now());
    this.orchestratorMetricsLogger = new OrchestratorMetricsLogger(
      path.join(this.store.baseDir, "logs", "orchestrator-metrics.jsonl"),
      options.metricsLogMaxBytes !== undefined ? { maxBytes: options.metricsLogMaxBytes } : {},
    );
    this.agyBrainBaseDir =
      options.agyBrainBaseDir ?? path.join(os.homedir(), ".gemini", "antigravity-cli", "brain");
    this.detectRemoteNetwork = options.detectRemoteNetwork;

    this.loadPersisted();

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
              tTask.activities.push(highSignalActivity);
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
            this.persist();
            this.broadcastSnapshot();
          } else {
            this.scheduleBroadcast();
          }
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
        this.scheduledJobs = this.scheduledJobs.map((j) =>
          j.id === jobId
            ? {
                ...j,
                lastStatus: "running",
                lastError: null,
                lastRunAt: startedAtIso,
                updatedAt: startedAtIso,
              }
            : j,
        );
        this.persist();
        this.broadcastSnapshot();
      },
      onJobFinished: (jobId, res) => {
        const upsertedCount = this.jobRunUpsertCounts.get(jobId) ?? 0;
        this.jobRunUpsertCounts.delete(jobId);
        this.scheduledJobs = this.scheduledJobs.map((j) =>
          j.id === jobId
            ? {
                ...j,
                lastStatus: res.ok ? "success" : res.cancelled ? "idle" : "error",
                lastError: res.ok ? null : res.errorMessage,
                lastOutputSummary: res.outputSummary ?? j.lastOutputSummary,
                lastItemsUpserted: upsertedCount,
                nextRunAt: res.nextRunAt,
                runCount: res.cancelled ? j.runCount : j.runCount + 1,
                updatedAt: res.finishedAtIso,
              }
            : j,
        );
        this.persist();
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
      this.broadcastSnapshot();
    });

    this.subagentCodexClient.onNotification((n) => this.handleSubagentCodexNotification(n));
  }

  public getRunningTasks(): AgentTask[] {
    return this.tasks.filter((t) => t.status === "running");
  }

  public getSnapshot(): AppSnapshot {
    const activeCodexLanes = this.responderLanes.filter((l) => l.activeAssistantMessageId !== null).length;
    const activeAgyLanes = this.agyResponderLanes.filter((l) => l.activeAssistantMessageId !== null).length;
    return {
      snapshotEpoch: this.snapshotEpoch,
      snapshotVersion: this.snapshotVersion,
      projects: this.projects,
      scanRoots: this.scanRoots,
      tasks: this.tasks,
      messages: this.messages,
      activeChatSessionId: this.activeChatSessionId,
      activeChatUsage: this.getActiveChatUsageSummary(),
      chatSessions: this.chatSessions.map((s) => toChatSessionSummary(s)),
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
      remoteAccessEnabled: this.remoteAccessEnabled,
      remoteAccessPort: this.remoteAccessPort,
      remoteAccessToken: this.remoteAccessToken,
      remoteAccess: this.getRemoteAccessStatus(),
      tailnet: this.tailnetManager.getStateSnapshot(),
      usageRecords: this.usageRecords,
      usageBudgets: this.usageBudgets,
      providerQuotas: this.providerQuotas,
      subagentGuardrails: this.subagentGuardrails,
      inboxItems: this.inboxItems,
      scheduledJobs: this.scheduledJobs,
      lastErrorBanner: this.lastErrorBanner,
    };
  }

  public notifyBrowserChanged(options?: { persist?: boolean }): void {
    const shouldPersist = options?.persist !== false;
    if (shouldPersist) {
      const nextBrowserKey = this.computePersistedBrowserKey();
      if (nextBrowserKey !== this.lastPersistedBrowserKey) {
        this.persist();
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
    this.reconcileAllUnlandedTasks({ allowNoChanges: false });
    this.broadcastSnapshot();
    if (this.tasks.some((t) => t.landStatus === "error" && t.status !== "running")) {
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

      // Prepare isolated MCP configs for AGY and Claude inside Conductor's userData directory
      writeAgyOrchestratorMcpPlugin(this.store.baseDir, mcpUrl, this.mcpServer.bearerToken);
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
      await Promise.all([
        this.orchestratorClient.connect({
          serverName: "conductor",
          url: mcpUrl,
          bearerTokenEnvVar: "CONDUCTOR_MCP_TOKEN",
          bearerToken,
        }),
        this.workerClient.connect(
          workerMcpUrl
            ? {
                serverName: "conductor_worker",
                url: workerMcpUrl,
                bearerTokenEnvVar: "CONDUCTOR_WORKER_MCP_TOKEN",
                bearerToken,
              }
            : undefined,
        ),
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
        if (epoch === this.chatSessionEpoch) {
          this.agyResponderLanes.push(prewarmed);
        } else {
          void this.agyOrchestratorClient.closeSession(prewarmed.sessionId);
        }
        const acpModels = this.agyOrchestratorClient.getCachedModels();
        const models = acpModels.length > 0 ? acpModels : await listAgyModels();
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
        return;
      } catch {
        // Fall back to CLI model probe; ACP will reconnect lazily on first message
      }
    }

    const models = await listAgyModels();
    this.providers = {
      ...this.providers,
      agy: {
        id: "agy",
        label: "AGY",
        available: true,
        detail: `利用可能 (${models.length} models · ACP待機)`,
        models,
      },
    };
  }

  private async initClaudeProvider(): Promise<void> {
    if (!resolveClaudeExecutable()) {
      this.providers = {
        ...this.providers,
        claude: { id: "claude", label: "Claude", available: false, detail: "claude CLI 未検出", models: [] },
      };
      return;
    }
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
    this.persist();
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
      this.persist();
      this.broadcastSnapshot();
    } catch {
      // non-fatal if thread/list is unavailable
    }
  }

  public async shutdown(): Promise<void> {
    this.isShuttingDown = true;
    const marked = markTasksForAutoResumeOnShutdown(this.tasks, this.pendingAutoResumeTaskIds);
    if (marked.markedTaskIds.length > 0) {
      this.tasks = marked.tasks;
    }
    this.pendingAutoResumeTaskIds = [];
    this.activeConflictResolveTaskIds.clear();
    // Persist auto-resume flags BEFORE terminating any child worker processes
    this.persist();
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
    for (const [taskId, w] of this.activeCliWorkers.entries()) {
      this.bumpCliWorkerGeneration(taskId);
      w.cancel();
    }
    this.activeCliWorkers.clear();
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
    if (this.remoteServer) {
      await this.remoteServer.stop();
    }
    if (this.mcpServer) {
      await this.mcpServer.stop();
    }
    await this.orchestratorMetricsLogger.flush();
  }

  // MARK: - Settings & Layout

  public setLayout(patch: { showTaskSidebar?: boolean; showBrowserPane?: boolean }): void {
    if (typeof patch.showTaskSidebar === "boolean") this.showTaskSidebar = patch.showTaskSidebar;
    if (typeof patch.showBrowserPane === "boolean") this.showBrowserPane = patch.showBrowserPane;
    this.persist();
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
  }

  public setVoiceReadbackEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.voiceReadbackEnabled === next) return;
    this.voiceReadbackEnabled = next;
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
    const prev = this.providerQuotas[snapshot.provider];
    const merged = mergeProviderQuotaSnapshot(prev, snapshot);
    this.providerQuotas = {
      ...this.providerQuotas,
      [snapshot.provider]: merged,
    };
    this.scheduleBroadcast();
  }

  private recordClaudeRateLimitWindow(window: ProviderQuotaWindow): void {
    this.updateProviderQuota({
      provider: "claude",
      status: "live",
      windows: [window],
      updatedAt: new Date().toISOString(),
    });
  }

  public async refreshProviderQuotas(): Promise<ProviderQuotasMap> {
    const codexClient = this.orchestratorClient.isConnected()
      ? this.orchestratorClient
      : this.workerClient.isConnected()
        ? this.workerClient
        : null;

    if (codexClient && typeof codexClient.readAccountRateLimits === "function") {
      try {
        const snapshot = await codexClient.readAccountRateLimits();
        if (snapshot) {
          this.providerQuotas = {
            ...this.providerQuotas,
            codex: mergeProviderQuotaSnapshot(this.providerQuotas.codex, snapshot),
          };
          this.broadcastSnapshot();
        }
      } catch {
        // Non-fatal: Codex quota endpoint may be unavailable for API-key or offline sessions
      }
    }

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
    if (
      this.cachedActiveChatUsage &&
      this.cachedActiveChatUsageMessages === this.messages
    ) {
      return this.cachedActiveChatUsage;
    }
    const summary = summarizeChatSessionUsage(this.messages);
    this.cachedActiveChatUsageMessages = this.messages;
    this.cachedActiveChatUsage = summary;
    return summary;
  }

  private findChatSessionIdForMessage(messageId: string | null): string | null {
    if (!messageId) return this.activeChatSessionId || null;
    if (this.messages.some((m) => m.id === messageId)) {
      return this.activeChatSessionId || null;
    }
    for (const session of this.chatSessions) {
      if (session.messages.some((m) => m.id === messageId)) {
        return session.id;
      }
    }
    return this.activeChatSessionId || null;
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

  private recordTurnUsage(input: {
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
  }): void {
    const rec = createUsageRecord(input);
    if (!rec) return;
    this.usageRecords = appendUsageRecord(this.usageRecords, rec);
    this.persist();
    this.broadcastSnapshot();
  }

  private inferChatProjectName(assistantMessageId: string | null): string | null {
    if (!assistantMessageId) return null;
    const msg = this.messages.find((m) => m.id === assistantMessageId);
    if (!msg) return null;
    const names = new Set<string>();
    for (const ref of msg.inferredMentions ?? []) {
      if (ref.projectName) names.add(ref.projectName);
    }
    if (names.size === 0 && msg.replyToMessageId) {
      const userMsg = this.messages.find((m) => m.id === msg.replyToMessageId);
      for (const ref of userMsg?.mentions ?? []) {
        if (ref.projectName) names.add(ref.projectName);
      }
    }
    if (names.size === 1) {
      return [...names][0];
    }
    return null;
  }

  private accumulateCodexUsage(
    threadId: string,
    currentPending: TokenUsage | null | undefined,
    extracted: CodexExtractedTokenUsage,
  ): TokenUsage | null {
    let delta: TokenUsage | null = null;

    if (extracted.total) {
      const prevTotal = this.codexThreadLastTotalUsage.get(threadId);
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
          reasoningTokens: Math.max(
            0,
            extracted.total.reasoningTokens - prevTotal.reasoningTokens,
          ),
        };
      } else {
        delta = extracted.last ?? extracted.total;
      }
      this.codexThreadLastTotalUsage.set(threadId, extracted.total);
      if (this.codexThreadLastTotalUsage.size > 200) {
        const oldestKey = this.codexThreadLastTotalUsage.keys().next().value;
        if (oldestKey) this.codexThreadLastTotalUsage.delete(oldestKey);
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
        ...(delta.cacheCreationInputTokens ? { cacheCreationInputTokens: delta.cacheCreationInputTokens } : {}),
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
      gitBranch: getGitBranch(canonical),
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
      this.persist();
    }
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

  public async sendMessage(payload: SendMessagePayload): Promise<void> {
    this.syncExternalState();
    const trimmed = payload.text.trim();
    const rawAttachments = payload.attachments ?? [];
    const attachments: ChatAttachment[] = rawAttachments.map((att) => {
      if (att.kind === "image" && !att.imagePath && att.imageDataUrl) {
        const parsed = parseImageDataUrl(att.imageDataUrl, MAX_IMAGE_FILE_BYTES);
        if (parsed.ok) {
          const saved = this.store.saveImageBuffer(parsed.buffer, parsed.mimeType, "mobile");
          return {
            ...att,
            imagePath: saved.imagePath,
            imageDataUrl: saved.imageDataUrl,
          };
        }
      }
      return att;
    });
    const explicitMentions = Array.isArray(payload.mentions) ? payload.mentions : [];
    if (!trimmed && attachments.length === 0) return;

    this.lastErrorBanner = null;
    const displayUserText = trimmed || "(添付を参照してください)";
    const hadOtherActive =
      this.responderLanes.some((l) => l.activeAssistantMessageId !== null) ||
      this.agyResponderLanes.some((l) => l.activeAssistantMessageId !== null) ||
      this.activeCliResponders.size > 0;
    const activeSession = this.getActiveChatSession();
    const sessionId = activeSession.id;
    const selectedProvider = this.chatProvider;
    const sentAtMs = this.now();

    const mentionRefs = extractMentionRefsForMessage(
      displayUserText,
      this.projects,
      this.tasks,
      explicitMentions,
    );

    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      text: displayUserText,
      attachments,
      ...(mentionRefs.length > 0 ? { mentions: mentionRefs } : {}),
      toolChips: [],
      isStreaming: false,
      createdAt: new Date(sentAtMs).toISOString(),
    };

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
      const exists = this.chatSessions.some((s) => s.id === sessionId);
      if (!exists) return;

      const deletingActive = sessionId === this.activeChatSessionId;
      if (deletingActive) {
        await this.stopAllResponders();
        this.detachOrchestratorLanes();
      }

      this.chatSessions = this.chatSessions.filter((s) => s.id !== sessionId);
      for (const prov of ["codex", "agy", "claude"] as AgentProvider[]) {
        this.rebindContextNeeded.delete(`${sessionId}:${prov}`);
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
      const acquired = await this.acquireResponderLane(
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
      const selectedModel = this.chatModel;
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
      const turnId = await this.orchestratorClient.startTurn({
        threadId,
        text: built.prompt,
        imagePaths,
        model: selectedModel,
        effort: this.chatEffort,
      });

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
      this.broadcastSnapshot();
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
        this.scheduleBroadcast();
      },
      onReasoningDelta: (delta: string) => {
        if (isStaleClaudeCallback()) return;
        sawOutput = true;
        this.markTurnFirstToken(args.assistantMessageId);
        this.updateMessage(args.assistantMessageId, (m) => {
          m.reasoningSummary = (m.reasoningSummary ?? "") + delta;
        });
        this.scheduleBroadcast();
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
        this.broadcastSnapshot();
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
        this.scheduleBroadcast();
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
          this.failedResumeIds.add(`claude:${resumeId}`);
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
          this.recordTurnUsage({
            source: "chat",
            provider: "claude",
            model: resolvedModel,
            projectName: this.inferChatProjectName(args.assistantMessageId),
            chatSessionId: args.chatSessionId,
            messageId: args.assistantMessageId,
            tokens: outcome.usage,
            exactCostUsd: outcome.usage.costUsd,
          });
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
        this.persist();
        this.broadcastSnapshot();
      },
    };

    let turnMcpConfigPath = this.claudeMcpConfigPath;
    const mcpUrl = this.mcpServer?.getUrl();
    if (mcpUrl && this.mcpServer) {
      try {
        const safeId = args.assistantMessageId.replace(/[^A-Za-z0-9_-]/g, "_");
        const createdPath = writeClaudeMcpConfig(
          this.store.baseDir,
          appendUrlQueryParam(mcpUrl, "assistantMessageId", args.assistantMessageId),
          this.mcpServer.bearerToken,
          `claude-mcp-${safeId}.json`,
        );
        turnMcpConfigPath = createdPath;
        this.claudeTurnMcpConfigPaths.set(args.assistantMessageId, createdPath);
      } catch {
        turnMcpConfigPath = this.claudeMcpConfigPath;
      }
    }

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
    this.broadcastSnapshot();
  }

  // MARK: - Resident AGY ACP Orchestrator Pool

  private async ensureAgyOrchestratorConnected(): Promise<void> {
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
            url: appendUrlQueryParam(this.agyMcpConfig.url, "lane", laneId),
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
        this.failedResumeIds.add(`agy:${preferredSessionId}`);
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

    await this.syncAgyLaneConfig(lane, targetModel, targetEffort);
    return { lane, resumed, replacedStale };
  }

  private async syncAgyLaneConfig(
    lane: AgyResponderLane,
    targetModel: string | null,
    targetEffort: string | null,
  ): Promise<void> {
    if (targetModel && lane.currentModel !== targetModel) {
      await this.agyOrchestratorClient.setModel(lane.sessionId, targetModel);
      lane.currentModel = targetModel;
      // session/set_model updates the session's thought_level to match the selected model
      lane.currentEffort = null;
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
      this.broadcastSnapshot();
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
    this.broadcastSnapshot();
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
      void this.prewarmAgyIdleLane();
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
        this.broadcastSnapshot();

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
          this.recordTurnUsage({
            source: "chat",
            provider: "agy",
            model: resolvedModel,
            projectName: this.inferChatProjectName(args.assistantMessageId),
            chatSessionId: args.chatSessionId,
            messageId: args.assistantMessageId,
            tokens: agyUsage,
            exactCostUsd: agyUsage.costUsd,
          });
        }

        if (lane.cancelled) {
          this.activeTurnMetrics.delete(args.assistantMessageId);
          void this.agyOrchestratorClient.closeSession(lane.sessionId);
          if (this.chatProvider !== "agy") {
            void this.shutdownAgyOrchestratorIfIdle();
          } else if (!this.isShuttingDown) {
            void this.prewarmAgyIdleLane();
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
        this.scheduleBroadcast();
        break;

      case "reasoningDelta":
        this.markTurnFirstToken(messageId);
        this.updateMessage(messageId, (m) => {
          m.reasoningSummary = (m.reasoningSummary ?? "") + parsed.text;
        });
        this.scheduleBroadcast();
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
        this.broadcastSnapshot();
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
        this.scheduleBroadcast();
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
        this.failedResumeIds.add(`codex:${preferredThreadId}`);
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
      this.broadcastSnapshot();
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
        this.broadcastSnapshot();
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
      this.broadcastSnapshot();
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
    this.broadcastSnapshot();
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
    const { kept } = trimIdleLanesByMru(
      this.responderLanes,
      (l) => l.activeAssistantMessageId === null,
      this.maxIdleLanes,
    );
    this.responderLanes = kept;

    this.persist();
    this.broadcastSnapshot();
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
    const sections: string[] = [];
    const isContinuation = Boolean(
      options.lane && (options.lane.turnCount ?? 0) > 0 && !options.isRestoredContextRebind,
    );

    const projectsHash = computeProjectsHash(this.projects, DEFAULT_DISCOVERED_PROJECTS_LIMIT);
    const projectsInjected =
      !isContinuation || !options.lane?.lastProjectsHash || options.lane.lastProjectsHash !== projectsHash;

    const liveHeaderLines = [
      "[Conductor Live Context]",
      buildOrchestratorLiveLanguageLine(this.preferredLanguage),
    ];
    if (projectsInjected) {
      const topProjects = this.projects.slice(0, DEFAULT_DISCOVERED_PROJECTS_LIMIT);
      const projLines =
        topProjects.length === 0
          ? "Discovered projects: (none yet)"
          : `Discovered projects (showing top ${topProjects.length} of ${this.projects.length}; use search_projects for others):\n` +
            topProjects
              .map((p) => `- ${p.name}: ${p.path}${p.gitBranch ? ` (branch: ${p.gitBranch})` : ""}`)
              .join("\n");
      liveHeaderLines.push(projLines);
    }
    sections.push(liveHeaderLines.join("\n"));

    const selectedTasks = selectCompactTasksForPrompt(this.tasks);
    if (selectedTasks.length > 0) {
      const taskLines = selectedTasks
        .map(
          (t) =>
            `- [${t.status}] ${formatTaskCode(t.taskNumber)} id=${t.id} project=${t.projectName} title="${t.title}"` +
            (t.status === "needs_input" && t.pendingUserAction?.summary
              ? ` action_needed="${t.pendingUserAction.summary}"`
              : "") +
            (t.currentStep ? ` step="${t.currentStep}"` : "") +
            (t.previewURL ? ` url=${t.previewURL}` : ""),
        )
        .join("\n");
      sections.push(`Current tasks:\n${taskLines}`);
    }

    const activeTab = this.browser.getActiveTab();
    if (activeTab?.url) {
      sections.push(
        `Active In-App Chromium Browser: "${activeTab.title}" — ${activeTab.url} (consoleErrors=${activeTab.consoleErrorCount}, networkErrors=${activeTab.networkErrorCount})`,
      );
    }

    let historyText = "";
    let injectedTranscriptCount = 0;
    if (options.legacyHistoryWindow !== undefined) {
      historyText = options.legacyHistoryWindow;
      injectedTranscriptCount = historyText ? historyText.split("\n").filter(Boolean).length : 0;
    } else {
      const windowResult = selectConversationWindowForTurn({
        messages: this.messages,
        isContinuation,
        lastSyncedMessageId: options.lane?.lastSyncedMessageId ?? null,
        currentUserMessageId: options.userMessageId ?? null,
        currentAssistantMessageId: options.assistantMessageId ?? null,
        maxInitialMessages: options.isRestoredContextRebind
          ? DEFAULT_REBIND_TRANSCRIPT_LIMIT
          : DEFAULT_INITIAL_TRANSCRIPT_LIMIT,
        maxDeltaMessages: DEFAULT_DELTA_TRANSCRIPT_LIMIT,
      });
      historyText = windowResult.text;
      injectedTranscriptCount = windowResult.count;
    }

    if (historyText) {
      if (options.isRestoredContextRebind) {
        sections.push(
          `[Restored Chat Session Context — continue this conversation seamlessly]\n${historyText}`,
        );
      } else {
        sections.push(`[Recent Unified Chat Transcript]\n${historyText}`);
      }
    }

    for (const att of attachments) {
      if (att.metadataText) {
        sections.push(att.metadataText);
      }
    }

    const explicitMentionSection = buildExplicitMentionContextSection(
      userText,
      this.projects,
      this.tasks,
      options.explicitMentions,
    );
    if (explicitMentionSection) {
      sections.push(explicitMentionSection);
    }

    sections.push(`[Current User Message to Answer Now]\n${userText}`);
    return {
      prompt: sections.join("\n\n"),
      projectsHash,
      projectsInjected,
      injectedTranscriptCount,
      tasksInjectedCount: selectedTasks.length,
    };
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
        this.scheduleBroadcast();
        break;
      }

      case "item/reasoning/summaryTextDelta": {
        const delta = asString(notification.params.delta);
        if (!delta) return;
        this.markTurnFirstToken(messageId);
        this.updateMessage(messageId, (m) => {
          m.reasoningSummary = (m.reasoningSummary ?? "") + delta;
        });
        this.scheduleBroadcast();
        break;
      }

      case "item/started":
      case "item/completed": {
        const completed = notification.method === "item/completed";
        const item = asRecord(notification.params.item);
        if (item) {
          this.handleOrchestratorItem(messageId, item, completed, lane);
          this.broadcastSnapshot();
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
            this.scheduleBroadcast();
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
          this.recordTurnUsage({
            source: "chat",
            provider: "codex",
            model: resolvedModel,
            projectName: this.inferChatProjectName(messageId),
            chatSessionId: this.findChatSessionIdForMessage(messageId),
            messageId,
            tokens: lane.pendingUsage,
          });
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
    this.updateMessage(messageId, (m) => {
      const existing = m.toolChips.find((c) => c.id === chipId);
      if (existing) {
        existing.label = label;
        existing.isCompleted = isCompleted;
        existing.isError = isError;
        if (toolName) {
          existing.toolName = toolName;
        }
      } else {
        m.toolChips.push({
          id: chipId,
          ...(toolName ? { toolName } : {}),
          label,
          detail,
          isCompleted,
          isError,
        });
      }
    });
  }

  // MARK: - Background Project Workers

  private hasActiveWorkerForTask(task: AgentTask): boolean {
    return this.activeCliWorkers.has(task.id) || Boolean(task.activeTurnId);
  }

  private bumpCliWorkerGeneration(taskId: string): number {
    const next = (this.cliWorkerGenerations.get(taskId) ?? 0) + 1;
    this.cliWorkerGenerations.set(taskId, next);
    return next;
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

    const landEval = evaluateWorktreeLandState({
      parentPath: task.projectPath,
      worktreePath: task.worktreePath,
      worktreeBranch: task.worktreeBranch,
      baseBranch: task.baseBranch,
      baseCommit: task.baseCommit,
    });
    if (!landEval.repoRoot) {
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
    const targetRootPath = landEval.repoRoot ?? this.resolveWorktreeTargetRoot(task.projectPath);

    removeTaskWorktree({
      parentPath: landEval.repoRoot,
      worktreePath: task.worktreePath,
      worktreeBranch: task.worktreeBranch,
      deleteBranch: landEval.branchExists,
    });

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
      t.activities.push({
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
      const refreshedBranch = getGitBranch(task.projectPath);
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
    return getGitRepoRoot(projectPath) ?? canonicalDirectory(projectPath) ?? path.resolve(projectPath);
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
    worktreePath: string,
    targetRootPath: string,
  ): ChatMessage {
    if (msg.role !== "taskEvent" || msg.relatedTaskId !== taskId) {
      return msg;
    }
    const nextText = rewriteWorktreePathsInText(msg.text, worktreePath, targetRootPath);
    let attachmentsChanged = false;
    const nextAttachments = msg.attachments.map((att) => {
      const nextUrl =
        typeof att.url === "string"
          ? rewriteWorktreePathsInText(att.url, worktreePath, targetRootPath)
          : att.url;
      const nextImagePath =
        typeof att.imagePath === "string"
          ? rewriteWorktreePathsInText(att.imagePath, worktreePath, targetRootPath)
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

    let activeChanged = false;
    const nextActiveMessages = this.messages.map((msg) => {
      const next = this.rewriteSingleTaskEventMessage(msg, taskId, worktreePath, targetRootPath);
      if (next !== msg) activeChanged = true;
      return next;
    });
    if (activeChanged) {
      this.messages = nextActiveMessages;
      this.syncActiveChatSession(false);
    }

    let otherSessionChanged = false;
    this.chatSessions = this.chatSessions.map((session) => {
      if (session.id === this.activeChatSessionId) return session;
      let sessionMutated = false;
      const nextMessages = session.messages.map((msg) => {
        const next = this.rewriteSingleTaskEventMessage(msg, taskId, worktreePath, targetRootPath);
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

    if (activeChanged || otherSessionChanged) {
      this.snapshotVersion += 1;
      return true;
    }
    return false;
  }

  private tryRetryErroredTaskLandSync(
    taskId: string,
    options: {
      allowUnlanded?: boolean;
      persistAndBroadcast?: boolean;
      holdLockAlready?: boolean;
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

    const preEval = evaluateWorktreeLandState({
      parentPath: task.projectPath,
      worktreePath: task.worktreePath,
      worktreeBranch: task.worktreeBranch,
      baseBranch: task.baseBranch,
      baseCommit: task.baseCommit,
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
      taskTitle: task.title,
      taskSummary: task.summary,
      taskNumber: task.taskNumber,
      taskId: task.id,
      mode: effectiveMode,
      createPr: false,
    });

    const now = new Date().toISOString();
    let mutated = false;

    if (result.action === "landed" || result.action === "noop") {
      mutated = true;
      const previousWorktreePath = task.worktreePath ?? null;
      const targetRootPath = preEval.repoRoot ?? this.resolveWorktreeTargetRoot(task.projectPath);
      this.updateTask(taskId, (t) => {
        t.landStatus = "landed";
        t.landedBranch = result.targetBranch ?? null;
        t.landedCommit = result.commitHash ?? null;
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
        t.activities.push({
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
      const refreshedBranch = getGitBranch(task.projectPath);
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
        t.activities.push({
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
    options?: SyncTaskLandStatusOptions,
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
        if (afterRetry.projectPath) {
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
      this.persist();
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
    },
  ): Promise<{
    reconciledCount: number;
    retriedLandCount: number;
    updatedTaskIds: string[];
  }> {
    if (this.isShuttingDown || !projectPath) {
      return { reconciledCount: 0, retriedLandCount: 0, updatedTaskIds: [] };
    }
    const targetRepoKey = this.resolveRepoLockKey(projectPath);
    if (this.activeProjectReconcileRepos.has(targetRepoKey)) {
      return { reconciledCount: 0, retriedLandCount: 0, updatedTaskIds: [] };
    }

    this.activeProjectReconcileRepos.add(targetRepoKey);
    let reconciledCount = 0;
    let retriedLandCount = 0;
    const updatedTaskIds: string[] = [];

    try {
      const candidates = [...this.tasks]
        .filter((t) => {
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
          return this.resolveRepoLockKey(t.projectPath) === targetRepoKey;
        })
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

      const retryCandidates: AgentTask[] = [];

      for (const task of candidates) {
        if (this.isShuttingDown) break;
        const outcome = this.reconcileTaskLandStatusInternal(task.id, {
          allowNoChanges:
            task.landStatus === "error" && options?.allowNoChangesForErrored !== false,
          allowMissingWorktree: true,
          persistAndBroadcast: false,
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
            (options?.allowUnlandedRetry === true && latest.landStatus === "unlanded"))
        ) {
          retryCandidates.push(latest);
        }
      }

      const shouldRetry =
        Boolean(options?.retryErroredAutoLand) &&
        (this.autoLandOnComplete || Boolean(options?.forceRetryAutoLand));

      if (shouldRetry && retryCandidates.length > 0 && !this.isShuttingDown) {
        await this.withRepoLandLock(targetRepoKey, async () => {
          for (const candidate of retryCandidates) {
            if (this.isShuttingDown) break;
            const latest = this.tasks.find((t) => t.id === candidate.id);
            if (
              !latest ||
              latest.status === "running" ||
              latest.status === "done" ||
              this.hasActiveWorkerForTask(latest) ||
              !requiresLandBeforeDone(latest)
            ) {
              continue;
            }
            const recheck = this.reconcileTaskLandStatusInternal(latest.id, {
              allowNoChanges: latest.landStatus === "error",
              allowMissingWorktree: true,
              persistAndBroadcast: false,
            });
            if (recheck.updated) {
              reconciledCount += 1;
              updatedTaskIds.push(latest.id);
              continue;
            }
            const retry = this.tryRetryErroredTaskLandSync(latest.id, {
              allowUnlanded: options?.allowUnlandedRetry === true,
              persistAndBroadcast: false,
              holdLockAlready: true,
              triggerSource: "sibling_land",
            });
            if (retry.landed) {
              retriedLandCount += 1;
              updatedTaskIds.push(latest.id);
            } else if (retry.attempted && retry.result?.action === "conflict") {
              updatedTaskIds.push(latest.id);
            }
          }
        });
      }

      if (updatedTaskIds.length > 0) {
        this.persist();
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
    for (const task of this.tasks) {
      if (
        !task.projectPath ||
        task.status === "running" ||
        task.status === "queued" ||
        this.hasActiveWorkerForTask(task) ||
        !requiresLandBeforeDone(task)
      ) {
        continue;
      }
      const key = this.resolveRepoLockKey(task.projectPath);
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
    if (!options?.force && nowMs - this.lastProjectBranchRefreshAtMs < 3_000) {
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
      this.persist();
      this.broadcastSnapshot();
    }
    return changed;
  }

  public reconcileStaleTasksOnFocus(): void {
    if (this.isShuttingDown) return;
    this.refreshProjectBranches();
    const nowMs = this.now();
    if (nowMs - this.lastFocusReconcileAtMs < 5_000) {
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
    this.lastFocusReconcileAtMs = nowMs;
    void this.reconcileAllProjectsUnlandedTasks({ retryErroredAutoLand: true });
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

    this.pendingAutoResumeTaskIds = this.pendingAutoResumeTaskIds.filter((id) => id !== taskId);
    if (status !== "needs_input") {
      this.pendingUserActionTaskIds.delete(taskId);
    }
    this.updateTask(taskId, (t) => {
      t.status = status;
      t.autoResumeOnStartup = false;
      if (status !== "needs_input") {
        t.pendingUserAction = null;
      }
      if (forcedWithUnlanded) {
        t.activities.push({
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
    this.activeConflictResolveTaskIds.delete(taskId);
    this.pendingUserActionTaskIds.delete(taskId);
    await this.subagentManager.cancelAllForTask(taskId, "親タスクがユーザーにより停止されました");
    this.cleanupWorkerClaudeMcpConfig(taskId);
    const cliWorker = this.activeCliWorkers.get(taskId);
    if (cliWorker) {
      this.bumpCliWorkerGeneration(taskId);
      this.activeCliWorkers.delete(taskId);
      cliWorker.cancel();
      this.updateTask(taskId, (t) => {
        t.status = "needs_review";
        t.pendingUserAction = null;
        t.autoResumeOnStartup = false;
        t.currentStep = "ユーザーにより停止";
        t.activeTurnId = null;
        t.updatedAt = new Date().toISOString();
      });
      this.persist();
      this.broadcastSnapshot();
      return;
    }

    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) return;
    if (task.workerThreadId && task.activeTurnId) {
      await this.workerClient.interruptTurn(task.workerThreadId, task.activeTurnId).catch(() => {});
    } else if (task.status !== "running" && !task.autoResumeOnStartup) {
      return;
    }
    this.updateTask(taskId, (t) => {
      t.status = "needs_review";
      t.pendingUserAction = null;
      t.autoResumeOnStartup = false;
      t.currentStep = "ユーザーにより停止";
      t.activeTurnId = null;
      t.updatedAt = new Date().toISOString();
    });
    this.persist();
    this.broadcastSnapshot();
  }

  public async deleteTask(taskId: string): Promise<void> {
    this.pendingAutoResumeTaskIds = this.pendingAutoResumeTaskIds.filter((id) => id !== taskId);
    await this.stopTaskWorker(taskId);
    this.subagentManager.clearTask(taskId);
    const task = this.tasks.find((t) => t.id === taskId);
    if (task && (task.worktreePath || task.worktreeBranch)) {
      removeTaskWorktree({
        parentPath: task.projectPath,
        worktreePath: task.worktreePath,
        worktreeBranch: task.worktreeBranch,
        deleteBranch: task.landStatus !== "pushed" && task.landStatus !== "pr_created",
      });
    }
    this.tasks = this.tasks.filter((t) => t.id !== taskId);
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
    });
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
    cwd: string;
    created: boolean;
    worktreePath: string | null;
    worktreeBranch: string | null;
    defaultBranchSync?: DefaultBranchSyncResult;
  } {
    const existing = this.tasks.find((t) => t.id === taskId);
    if (existing?.worktreePath && fs.existsSync(existing.worktreePath)) {
      return {
        cwd: existing.worktreePath,
        created: false,
        worktreePath: existing.worktreePath,
        worktreeBranch: existing.worktreeBranch ?? null,
        defaultBranchSync: existing.defaultBranchSync ?? undefined,
      };
    }

    const res = createTaskWorktree({
      projectPath: project.path,
      projectName: project.name,
      worktreesBaseDir: this.store.worktreesDir,
      taskId,
      taskNumber: existing?.taskNumber,
    });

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

    if (res.baseBranch !== undefined) {
      const nextBranch = res.baseBranch ?? null;
      let projectBranchChanged = false;
      this.projects = this.projects.map((p) => {
        if (p.id !== project.id && p.path !== project.path) return p;
        if (p.gitBranch === nextBranch) return p;
        projectBranchChanged = true;
        return { ...p, gitBranch: nextBranch };
      });
      if (projectBranchChanged) {
        this.persist();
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
          t.activities.push({
            id: crypto.randomUUID(),
            kind: "system",
            title: syncActivity.title,
            detail: syncActivity.detail,
            timestamp: res.defaultBranchSync?.syncedAt ?? new Date().toISOString(),
          });
        }
      });
      return {
        cwd: res.cwd,
        created: true,
        worktreePath: res.worktreePath,
        worktreeBranch: res.worktreeBranch,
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
      cwd: project.path,
      created: false,
      worktreePath: null,
      worktreeBranch: null,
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
    options?: { createPr?: boolean },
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
      const targetRootPath = this.resolveWorktreeTargetRoot(task.projectPath);

      const result = landTaskWorktree({
        parentPath: task.projectPath,
        worktreePath: task.worktreePath ?? "",
        worktreeBranch: task.worktreeBranch ?? "",
        baseBranch: task.baseBranch,
        baseCommit: task.baseCommit,
        taskTitle: task.title,
        taskSummary: task.summary,
        taskNumber: task.taskNumber,
        taskId: task.id,
        mode: effectiveMode,
        createPr: options?.createPr ?? false,
      });

      const now = new Date().toISOString();
      const worktreeRemoved = result.action === "landed" || result.action === "noop";
      this.updateTask(taskId, (t) => {
        if (result.action === "landed") {
          t.landStatus = "landed";
          t.landedBranch = result.targetBranch ?? null;
          t.landedCommit = result.commitHash ?? null;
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
          t.currentStep = "リベースコンフリクト";
        } else {
          t.landStatus = "error";
          t.landError = result.message;
        }

        t.activities.push({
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
          detail: result.message,
          timestamp: now,
        });
        t.updatedAt = now;
      });

      if (worktreeRemoved) {
        this.rewriteTaskEventMessagesWorktreePaths(taskId, previousWorktreePath, targetRootPath);
      }

      // Refresh parent project's active gitBranch so sidebar & settings immediately reflect branch changes
      if (task.projectPath) {
        const refreshedBranch = getGitBranch(task.projectPath);
        this.projects = this.projects.map((p) =>
          p.path === task.projectPath || (task.projectId && p.id === task.projectId)
            ? { ...p, gitBranch: refreshedBranch }
            : p,
        );
      }

      this.persist();
      this.broadcastSnapshot();
      return result;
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
      tTask.activities.push({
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
      tTask.activities.push({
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
      t.activities.push({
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
        gitBranch: getGitBranch(task.projectPath),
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

    const effectiveModel =
      task.workerModel ??
      (prov === this.workerProvider
        ? this.workerModel
        : prov === "agy"
          ? strongestAgyModel(this.providers.agy.models)
          : this.providers[prov].models[0]?.model ?? null);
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
      if (!this.workerClient.isConnected()) {
        throw new Error("Codex Worker に接続されていないためコンフリクト解消を開始できませんでした。");
      }

      let threadId: string | null = null;
      let turnId: string | null = null;

      if (task.workerThreadId) {
        try {
          turnId = await this.workerClient.startTurn({
            threadId: task.workerThreadId,
            text: conflictPrompt,
            model: effectiveModel,
            effort: effectiveEffort,
          });
          threadId = task.workerThreadId;
        } catch {
          try {
            const resumedThreadId = await this.workerClient.resumeThread({
              threadId: task.workerThreadId,
              cwd: workerCwd,
              model: effectiveModel,
              developerInstructions: fullWorkerInstructions,
            });
            turnId = await this.workerClient.startTurn({
              threadId: resumedThreadId,
              text: conflictPrompt,
              model: effectiveModel,
              effort: effectiveEffort,
            });
            threadId = resumedThreadId;
          } catch {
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
        turnId = await this.workerClient.startTurn({
          threadId,
          text: conflictPrompt,
          model: effectiveModel,
          effort: effectiveEffort,
        });
      }

      if (this.isShuttingDown) {
        this.activeConflictResolveTaskIds.delete(task.id);
        return { ok: false, error: "終了処理中です。" };
      }

      const launchedAt = new Date().toISOString();
      this.codexWorkerOutputTrackers.set(task.id, {
        collector: new WorkerOutputCollector(),
        activeItemId: null,
      });
      this.updateTask(task.id, (t) => {
        t.provider = "codex";
        t.workerThreadId = threadId;
        t.activeTurnId = turnId;
        t.status = "running";
        t.autoResumeOnStartup = false;
        t.latestOutput = "";
        t.finalReport = null;
        t.progressMessages = [];
        t.currentStep = stepText;
        t.activities.push({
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
        taskTitle: task.title,
        taskSummary: task.summary,
        taskNumber: task.taskNumber,
        taskId: task.id,
        mode: effectiveMode,
        createPr: false,
      });

      if (task.projectPath) {
        const refreshedBranch = getGitBranch(task.projectPath);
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
      const targetRootPath = this.resolveWorktreeTargetRoot(latestTask.projectPath);
      const resolvedAfterConflict =
        options.wasConflictResolveTurn || (latestTask.autoResolveConflictAttempts ?? 0) > 0;
      this.updateTask(taskId, (tTask) => {
        tTask.status = "needs_review";
        tTask.landStatus = "landed";
        tTask.landedBranch = result.targetBranch ?? null;
        tTask.landedCommit = result.commitHash ?? null;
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
        tTask.activities.push({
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
          options.completionExcerpt,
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
      const parentHead =
        result.parentHead ??
        (latestTask.projectPath ? getGitHeadCommit(latestTask.projectPath) : null) ??
        "HEAD";
      const targetBranch = result.targetBranch ?? latestTask.baseBranch ?? "HEAD";

      this.updateTask(taskId, (t) => {
        t.landStatus = "conflict";
        t.landError = result.message;
        t.conflictFiles = conflictFiles;
        t.conflictParentHead = parentHead;
        t.conflictTargetBranch = targetBranch;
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
      tTask.activities.push({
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
      const body = `${t(locale, "taskEvent.autoLandFailed", { message: result.message })}\n${options.completionExcerpt || t(locale, "taskEvent.noOutput")}`;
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

    const parentHead = getGitHeadCommit(task.projectPath) ?? task.conflictParentHead ?? null;
    if (!parentHead) {
      return { ok: false, error: "親リポジトリの HEAD コミットを取得できませんでした。" };
    }

    const targetBranch =
      task.conflictTargetBranch ?? getGitBranch(task.projectPath) ?? task.baseBranch ?? "HEAD";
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
    const task = this.tasks.find((t) => t.workerThreadId === notification.threadId);
    if (!task) return;
    const taskId = task.id;

    switch (notification.method) {
      case "turn/started":
        this.codexWorkerPendingUsage.delete(taskId);
        this.pendingUserActionTaskIds.delete(taskId);
        this.codexWorkerOutputTrackers.set(taskId, {
          collector: new WorkerOutputCollector(),
          activeItemId: null,
        });
        this.updateTask(taskId, (t) => {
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
        this.scheduleBroadcast();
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
              t.activities.push({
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
              t.activities.push({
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
        this.broadcastSnapshot();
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
        const completedUsage = extractCodexTokenUsage(notification);
        let turnUsage = this.codexWorkerPendingUsage.get(taskId) ?? null;
        if (completedUsage) {
          turnUsage = this.accumulateCodexUsage(notification.threadId, turnUsage, completedUsage);
        }
        this.codexWorkerPendingUsage.delete(taskId);
        if (turnUsage) {
          this.recordTurnUsage({
            source: "worker",
            provider: "codex",
            model: task.workerModel ?? this.workerModel ?? "codex",
            projectName: task.projectName,
            taskId: task.id,
            tokens: turnUsage,
          });
        }
        const turnStatus = asString(asRecord(notification.params.turn)?.status) ?? "completed";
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
        void this.subagentManager.cancelAllForTask(
          taskId,
          turnStatus === "completed"
            ? "親ワーカーのターンが完了しました"
            : "親ワーカーのターンが終了しました",
        );

        if (requestedUserAction && turnStatus !== "failed") {
          const locale = this.getUiLocale();
          this.updateTask(taskId, (tTask) => {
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
            tTask.updatedAt = new Date().toISOString();
          });
          this.persist();
          this.broadcastSnapshot();
          break;
        }

        if (turnStatus === "failed" || turnStatus === "interrupted") {
          if (wasConflictResolveTurn) {
            this.finalizeConflictResolutionFailure(
              taskId,
              turnStatus === "interrupted"
                ? "コンフリクト解消ワーカーが中断されました。"
                : "コンフリクト解消ワーカーがエラーで終了しました。",
            );
            break;
          }
          const locale = this.getUiLocale();
          let updatedTask: AgentTask | undefined;
          this.updateTask(taskId, (tTask) => {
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
          break;
        }

        const shouldAutoLand =
          (this.autoLandOnComplete || wasConflictResolveTurn) &&
          this.isTaskEligibleForAutoLand(task);

        if (shouldAutoLand) {
          const locale = this.getUiLocale();
          let excerpt = "";
          this.updateTask(taskId, (tTask) => {
            tTask.activeTurnId = null;
            tTask.autoResumeOnStartup = false;
            tTask.status = "running";
            tTask.landStatus = "landing";
            tTask.currentStep = t(locale, "taskStep.autoLanding");
            tTask.updatedAt = new Date().toISOString();
            const reportForExcerpt =
              typeof tTask.finalReport === "string"
                ? tTask.finalReport
                : tTask.finalReport === null
                  ? ""
                  : tTask.latestOutput;
            excerpt = buildTaskCompletionExcerpt(reportForExcerpt);
          });
          this.persist();
          this.broadcastSnapshot();
          void this.runAutoLandForCompletedTask(taskId, {
            completionExcerpt: excerpt,
            wasConflictResolveTurn,
          });
          break;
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
          const excerpt = buildTaskCompletionExcerpt(resolveTaskFinalReport(updatedTask));
          this.appendTaskEventMessage(
            updatedTask,
            t(locale, "taskEvent.completedReview"),
            excerpt || t(locale, "taskEvent.noOutput"),
            "completed",
          );
        }
        this.persist();
        this.broadcastSnapshot();
        break;
      }

      case "error": {
        const errRec = asRecord(notification.params.error);
        const msg = asString(errRec?.message) ?? asString(notification.params.message) ?? "Worker error";
        this.updateTask(taskId, (t) => {
          t.activities.push({
            id: crypto.randomUUID(),
            kind: "error",
            title: "Error",
            detail: msg,
            timestamp: new Date().toISOString(),
          });
          t.updatedAt = new Date().toISOString();
        });
        this.broadcastSnapshot();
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

      case "list_tasks":
        return { text: JSON.stringify(this.tasks.map((t) => this.taskSummary(t)), null, 2) };

      case "search_chat_history": {
        const callerAssistantId = this.resolveAssistantMessageIdForMcpCall(
          "search_chat_history",
          context,
        );
        this.markTurnUsedSearchChatHistory(callerAssistantId);
        const result = searchChatHistoryMessages(this.messages, {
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
        }
        this.updateTask(taskId, (t) => {
          if (typeof args.title === "string") t.title = args.title;
          if (typeof args.summary === "string") t.summary = args.summary;
          if (typeof args.current_step === "string") t.currentStep = args.current_step;
          if (typeof args.preview_url === "string") t.previewURL = args.preview_url;
          if (requestedStatus) {
            t.status = requestedStatus;
            t.autoResumeOnStartup = false;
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
          const syncRes = this.syncTaskLandStatus(
            targetTask.id,
            retryLandArg !== undefined ? { retryLandIfClean: retryLandArg } : undefined,
          );
          const latest = this.tasks.find((t) => t.id === targetTask.id) ?? targetTask;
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

        const effectiveModel =
          asString(args.model) ??
          (chosenProvider === this.workerProvider
            ? this.workerModel
            : chosenProvider === "agy"
              ? strongestAgyModel(this.providers.agy.models)
              : this.providers[chosenProvider].models[0]?.model ?? null);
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
          this.pendingUserActionTaskIds.delete(task.id);
          this.updateTask(task.id, (t) => {
            t.projectId = project!.id;
            t.projectName = project!.name;
            t.projectPath = project!.path;
            t.provider = chosenProvider;
            t.status = "running";
            t.pendingUserAction = null;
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
        const workerCwd = wt.cwd;
        const hasWorkerMcp = Boolean(this.mcpServer?.getWorkerUrl());
        const canUseSubagents = this.subagentGuardrails.enabled && hasWorkerMcp;
        const codexWorkerToken =
          chosenProvider === "codex" && hasWorkerMcp
            ? this.subagentManager.issueWorkerToken({
                taskId: task.id,
                generation: this.bumpCliWorkerGeneration(task.id),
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

        const threadId = await this.workerClient.startThread({
          cwd: workerCwd,
          model: effectiveModel,
          developerInstructions: workerInstructions,
        });
        const turnId = await this.workerClient.startTurn({
          threadId,
          text: prompt,
          model: effectiveModel,
          effort: effectiveEffort,
        });

        this.codexWorkerOutputTrackers.set(task.id, {
          collector: new WorkerOutputCollector(),
          activeItemId: null,
        });
        this.updateTask(task.id, (t) => {
          t.workerThreadId = threadId;
          t.activeTurnId = turnId;
          t.provider = "codex";
          t.status = "running";
          t.autoResumeOnStartup = false;
          t.latestOutput = "";
          t.finalReport = null;
          t.progressMessages = [];
          t.currentStep = "作業中...";
          t.activities.push({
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
        const gitDir = resolveTaskWorkingDir(task);
        const provider: AgentProvider = task.provider ?? "codex";
        const transcriptPath =
          provider === "agy"
            ? resolveAgyTranscriptPath(task.workerThreadId, this.agyBrainBaseDir)
            : null;
        const recentTranscriptExcerpt = transcriptPath
          ? readRecentAgyTranscriptExcerpt(transcriptPath)
          : null;
        const resolvedFinalReport = resolveTaskFinalReport(task);
        const progressEntries = getTaskProgressMessages(task);
        return {
          text: JSON.stringify(
            {
              task: this.taskSummary(task),
              is_worker_active: this.hasActiveWorkerForTask(task),
              worker_prompt: truncateTaskText(task.workerPrompt, 2000),
              last_worker_prompt: truncateTaskText(task.lastWorkerPrompt, 2000),
              worktree_path: gitDir,
              latest_output: (resolvedFinalReport || task.latestOutput).slice(-4000),
              final_report: resolvedFinalReport ? resolvedFinalReport.slice(-4000) : null,
              progress_messages: progressEntries.slice(-15).map((p) => ({
                text: p.text.slice(0, 600),
                timestamp: p.timestamp,
              })),
              git_status: gitDir ? getGitStatusSummary(gitDir) : null,
              git_diff_stat: gitDir ? getGitDiffStat(gitDir) : null,
              transcript_path: transcriptPath,
              recent_transcript_excerpt: recentTranscriptExcerpt,
              recent_activities: task.activities.slice(-20),
              ...(task.subagents && task.subagents.length > 0
                ? {
                    subagent_summary: task.subagentSummary ?? null,
                    subagents: task.subagents.map((s) => ({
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
        this.persist();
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
        const res = await this.browser.agentType(
          target,
          text,
          args.clear !== false,
          args.submit === true,
        );
        return { text: JSON.stringify(res) };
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

      case "upsert_inbox_item":
      case "list_inbox_items":
      case "update_inbox_item":
      case "delete_inbox_item":
        return this.handleInboxMCPToolCall(name, args, context?.jobId ?? null);

      case "list_scheduled_jobs": {
        return {
          text: JSON.stringify(
            {
              ok: true,
              total: this.scheduledJobs.length,
              jobs: this.scheduledJobs.map((j) => ({
                id: j.id,
                name: j.name,
                enabled: j.enabled,
                schedule_kind: j.scheduleKind,
                interval_minutes: j.intervalMinutes,
                cron_expression: j.cronExpression,
                project_id: j.projectId ?? null,
                provider: j.provider ?? null,
                last_status: j.lastStatus,
                last_run_at: j.lastRunAt,
                next_run_at: j.nextRunAt,
                last_items_upserted: j.lastItemsUpserted,
                last_error: j.lastError,
              })),
            },
            null,
            2,
          ),
        };
      }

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

      default:
        return { text: `Unknown tool: ${name}`, isError: true };
    }
  }

  // MARK: - Generic Inbox & Scheduled Agent Jobs

  private handleInboxMCPToolCall(
    name: string,
    args: Record<string, unknown>,
    contextJobId: string | null,
  ): MCPToolResult {
    switch (name) {
      case "upsert_inbox_item": {
        const sourceKey = asString(args.source_key)?.trim() ?? "";
        const source = asString(args.source)?.trim() ?? "";
        const title = asString(args.title)?.trim() ?? "";
        if (!sourceKey || !source || !title) {
          return {
            text: JSON.stringify({
              ok: false,
              error: "`source_key`, `source`, and `title` are required for upsert_inbox_item.",
            }),
            isError: true,
          };
        }
        const rawPriority = asString(args.priority);
        const rawStatus = asString(args.status);
        const suggestedProjRef = asString(args.suggested_project)?.trim() || null;
        const matchedProj = suggestedProjRef
          ? this.projects.find((p) => p.id === suggestedProjRef) ??
            this.findProject(suggestedProjRef)
          : null;
        const scheduledJobId =
          asString(args.scheduled_job_id)?.trim() || contextJobId || undefined;
        const tags = Array.isArray(args.tags)
          ? args.tags.filter((t): t is string => typeof t === "string")
          : undefined;

        const result = this.upsertInboxItem({
          sourceKey,
          source,
          title,
          ...(typeof args.summary === "string" ? { summary: args.summary } : {}),
          ...(rawPriority && isValidInboxPriority(rawPriority) ? { priority: rawPriority } : {}),
          ...(rawStatus && isValidInboxStatus(rawStatus) ? { status: rawStatus } : {}),
          ...(args.reopen === true ? { reopen: true } : {}),
          ...(args.sender !== undefined ? { sender: asString(args.sender) } : {}),
          ...(args.channel !== undefined ? { channel: asString(args.channel) } : {}),
          ...(args.due_at !== undefined ? { dueAt: asString(args.due_at) } : {}),
          ...(args.source_url !== undefined ? { sourceUrl: asString(args.source_url) } : {}),
          ...(args.suggested_prompt !== undefined
            ? { suggestedPrompt: asString(args.suggested_prompt) }
            : {}),
          ...(suggestedProjRef !== null
            ? {
                suggestedProjectId: matchedProj?.id ?? null,
                suggestedProjectName: matchedProj?.name ?? suggestedProjRef,
              }
            : {}),
          ...(tags !== undefined ? { tags } : {}),
          ...(args.related_task_id !== undefined
            ? { relatedTaskId: asString(args.related_task_id) }
            : {}),
          ...(scheduledJobId ? { scheduledJobId } : {}),
        });

        if (result.ok && scheduledJobId && this.jobRunUpsertCounts.has(scheduledJobId)) {
          this.jobRunUpsertCounts.set(
            scheduledJobId,
            (this.jobRunUpsertCounts.get(scheduledJobId) ?? 0) + 1,
          );
        }

        return {
          text: JSON.stringify(result, null, 2),
          isError: !result.ok,
        };
      }

      case "list_inbox_items": {
        const rawStatus = asString(args.status);
        const status: InboxItemStatus | "all" =
          rawStatus === "all"
            ? "all"
            : rawStatus && isValidInboxStatus(rawStatus)
              ? rawStatus
              : "open";
        const rawPriority = asString(args.priority);
        const priority: InboxItemPriority | "all" =
          rawPriority && isValidInboxPriority(rawPriority) ? rawPriority : "all";
        const source = asString(args.source) ?? "all";
        const query = asString(args.query) ?? "";
        const limit =
          typeof args.limit === "number" && Number.isFinite(args.limit)
            ? Math.max(1, Math.min(200, Math.floor(args.limit)))
            : 50;

        const filtered = this.listInboxItems({ status, priority, source, query });
        const summary = summarizeInboxItems(this.inboxItems);
        return {
          text: JSON.stringify(
            {
              ok: true,
              summary,
              matched: filtered.length,
              items: filtered.slice(0, limit),
            },
            null,
            2,
          ),
        };
      }

      case "update_inbox_item": {
        const itemRef = asString(args.item_id)?.trim() ?? "";
        if (!itemRef) {
          return {
            text: JSON.stringify({ ok: false, error: "Missing `item_id`." }),
            isError: true,
          };
        }
        const patch: UpdateInboxItemPatch = {};
        if (typeof args.title === "string") patch.title = args.title;
        if (typeof args.summary === "string") patch.summary = args.summary;
        if (typeof args.source === "string") patch.source = args.source;
        const rawPriority = asString(args.priority);
        if (rawPriority && isValidInboxPriority(rawPriority)) patch.priority = rawPriority;
        const rawStatus = asString(args.status);
        if (rawStatus && isValidInboxStatus(rawStatus)) patch.status = rawStatus;
        if (args.sender !== undefined) patch.sender = asString(args.sender);
        if (args.channel !== undefined) patch.channel = asString(args.channel);
        if (args.due_at !== undefined) patch.dueAt = asString(args.due_at);
        if (args.source_url !== undefined) patch.sourceUrl = asString(args.source_url);
        if (args.suggested_prompt !== undefined) {
          patch.suggestedPrompt = asString(args.suggested_prompt);
        }
        if (args.suggested_project !== undefined) {
          const ref = asString(args.suggested_project)?.trim() || null;
          const matched = ref
            ? this.projects.find((p) => p.id === ref) ?? this.findProject(ref)
            : null;
          patch.suggestedProjectId = matched?.id ?? null;
          patch.suggestedProjectName = matched?.name ?? ref;
        }
        if (args.related_task_id !== undefined) {
          patch.relatedTaskId = asString(args.related_task_id);
        }
        if (Array.isArray(args.tags)) {
          patch.tags = args.tags.filter((t): t is string => typeof t === "string");
        }
        const result = this.updateInboxItem(itemRef, patch);
        return {
          text: JSON.stringify(result, null, 2),
          isError: !result.ok,
        };
      }

      case "delete_inbox_item": {
        const itemRef = asString(args.item_id)?.trim() ?? "";
        if (!itemRef) {
          return {
            text: JSON.stringify({ ok: false, error: "Missing `item_id`." }),
            isError: true,
          };
        }
        const result = this.deleteInboxItem(itemRef);
        return {
          text: JSON.stringify(result, null, 2),
          isError: !result.ok,
        };
      }

      default:
        return { text: `Unknown inbox MCP tool: ${name}`, isError: true };
    }
  }

  public listInboxItems(filter?: InboxFilterCriteria): InboxItem[] {
    if (!filter) return sortInboxItems(this.inboxItems);
    return filterInboxItems(this.inboxItems, filter);
  }

  public upsertInboxItem(input: UpsertInboxItemInput): UpsertInboxItemResult {
    const sourceKey = input.sourceKey?.trim() ?? "";
    const source = input.source?.trim() ?? "";
    const title = input.title?.trim() ?? "";
    if (!sourceKey) {
      return { ok: false, created: false, updated: false, error: "sourceKey is required" };
    }
    if (!source) {
      return { ok: false, created: false, updated: false, error: "source is required" };
    }
    if (!title) {
      return { ok: false, created: false, updated: false, error: "title is required" };
    }

    const res = applyUpsertInboxItem(this.inboxItems, input, {
      nowIso: new Date(this.now()).toISOString(),
      generateId: () => crypto.randomUUID(),
    });
    this.inboxItems = res.items;
    this.persist();
    this.broadcastSnapshot();
    return {
      ok: true,
      created: res.created,
      updated: res.updated,
      item: res.item,
    };
  }

  public updateInboxItem(
    itemIdOrSourceKey: string,
    patch: UpdateInboxItemPatch,
  ): UpsertInboxItemResult {
    const ref = itemIdOrSourceKey.trim();
    const idx = this.inboxItems.findIndex((it) => it.id === ref || it.sourceKey === ref);
    if (idx < 0) {
      return { ok: false, created: false, updated: false, error: "Inbox item not found" };
    }
    const existing = this.inboxItems[idx]!;
    const nowIso = new Date(this.now()).toISOString();
    const nextUrl =
      patch.sourceUrl !== undefined
        ? patch.sourceUrl && isSafeInboxExternalUrl(patch.sourceUrl)
          ? patch.sourceUrl.trim()
          : null
        : existing.sourceUrl ?? null;

    const updated: InboxItem = {
      ...existing,
      ...(patch.title !== undefined && patch.title.trim()
        ? { title: patch.title.trim().slice(0, 240) }
        : {}),
      ...(patch.summary !== undefined ? { summary: patch.summary.trim().slice(0, 4000) } : {}),
      ...(patch.source !== undefined && patch.source.trim()
        ? { source: patch.source.trim().slice(0, 60) }
        : {}),
      ...(patch.priority && isValidInboxPriority(patch.priority)
        ? { priority: patch.priority }
        : {}),
      ...(patch.status && isValidInboxStatus(patch.status) ? { status: patch.status } : {}),
      ...(patch.sender !== undefined ? { sender: patch.sender?.trim().slice(0, 120) || null } : {}),
      ...(patch.channel !== undefined
        ? { channel: patch.channel?.trim().slice(0, 120) || null }
        : {}),
      ...(patch.dueAt !== undefined ? { dueAt: normalizeDueAt(patch.dueAt) } : {}),
      sourceUrl: nextUrl,
      ...(patch.suggestedPrompt !== undefined
        ? { suggestedPrompt: patch.suggestedPrompt?.trim().slice(0, 6000) || null }
        : {}),
      ...(patch.suggestedProjectId !== undefined
        ? { suggestedProjectId: patch.suggestedProjectId?.trim() || null }
        : {}),
      ...(patch.suggestedProjectName !== undefined
        ? { suggestedProjectName: patch.suggestedProjectName?.trim().slice(0, 120) || null }
        : {}),
      ...(patch.tags !== undefined ? { tags: normalizeTags(patch.tags) } : {}),
      ...(patch.relatedTaskId !== undefined
        ? { relatedTaskId: patch.relatedTaskId?.trim() || null }
        : {}),
      updatedAt: nowIso,
    };

    const next = [...this.inboxItems];
    next[idx] = updated;
    this.inboxItems = sortInboxItems(next);
    this.persist();
    this.broadcastSnapshot();
    return { ok: true, created: false, updated: true, item: updated };
  }

  public deleteInboxItem(itemIdOrSourceKey: string): { ok: boolean; error?: string } {
    const ref = itemIdOrSourceKey.trim();
    const before = this.inboxItems.length;
    this.inboxItems = this.inboxItems.filter((it) => it.id !== ref && it.sourceKey !== ref);
    if (this.inboxItems.length === before) {
      return { ok: false, error: "Inbox item not found" };
    }
    this.persist();
    this.broadcastSnapshot();
    return { ok: true };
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

    const explicitProjId = options?.projectId === undefined ? undefined : options.projectId;
    let project: Project | null = null;
    if (explicitProjId) {
      project = this.projects.find((p) => p.id === explicitProjId) ?? null;
    } else if (explicitProjId === undefined) {
      if (item.suggestedProjectId) {
        project = this.projects.find((p) => p.id === item.suggestedProjectId) ?? null;
      }
      if (!project && item.suggestedProjectName) {
        project = this.findProject(item.suggestedProjectName);
      }
    }

    const prompt = buildInboxTaskWorkerPrompt(item, options?.prompt);
    const shouldStartWorker = options?.startWorker !== false;
    const nowIso = new Date(this.now()).toISOString();

    if (!shouldStartWorker) {
      const task: AgentTask = {
        id: crypto.randomUUID(),
        taskNumber: this.allocateTaskNumber(),
        title: item.title,
        summary: item.summary,
        projectId: project?.id ?? null,
        projectName: project?.name ?? "General",
        projectPath: project?.path ?? null,
        status: "queued",
        workerPrompt: prompt,
        lastWorkerPrompt: prompt,
        currentStep: null,
        workerThreadId: null,
        activeTurnId: null,
        previewURL: item.sourceUrl ?? null,
        latestOutput: "",
        activities: [],
        createdAt: nowIso,
        updatedAt: nowIso,
      };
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

    const effectiveModel =
      options?.model ??
      (chosenProvider === this.workerProvider
        ? this.workerModel
        : chosenProvider === "agy"
          ? strongestAgyModel(this.providers.agy.models)
          : this.providers[chosenProvider].models[0]?.model ?? null);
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

    const task: AgentTask = {
      id: crypto.randomUUID(),
      taskNumber: this.allocateTaskNumber(),
      title: item.title,
      summary: item.summary,
      projectId: project?.id ?? null,
      projectName: targetProject.name,
      projectPath: project?.path ?? null,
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
      previewURL: item.sourceUrl ?? null,
      latestOutput: "",
      activities: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.tasks = [task, ...this.tasks];

    const wt = project
      ? this.provisionWorktreeForTask(task.id, project)
      : { cwd: generalWorkspaceDir, worktreeBranch: null };
    const workerCwd = wt.cwd;
    const hasWorkerMcp = Boolean(this.mcpServer?.getWorkerUrl());
    const canUseSubagents = this.subagentGuardrails.enabled && hasWorkerMcp;
    const codexWorkerToken =
      chosenProvider === "codex" && hasWorkerMcp
        ? this.subagentManager.issueWorkerToken({
            taskId: task.id,
            generation: this.bumpCliWorkerGeneration(task.id),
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
        const threadId = await this.workerClient.startThread({
          cwd: workerCwd,
          model: effectiveModel,
          developerInstructions: workerInstructions,
        });
        const turnId = await this.workerClient.startTurn({
          threadId,
          text: prompt,
          model: effectiveModel,
          effort: effectiveEffort,
        });
        this.updateTask(task.id, (tTask) => {
          tTask.workerThreadId = threadId;
          tTask.activeTurnId = turnId;
          tTask.provider = "codex";
          tTask.status = "running";
          tTask.currentStep = "作業中...";
          tTask.activities.push({
            id: crypto.randomUUID(),
            kind: "system",
            title: `Codex worker started from Inbox (${item.source})`,
            detail: item.title,
            timestamp: new Date(this.now()).toISOString(),
          });
          tTask.updatedAt = new Date(this.now()).toISOString();
        });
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
    return [...this.scheduledJobs];
  }

  public upsertScheduledJob(input: ScheduledJobUpsertInput): ScheduledJobMutationResult {
    const name = input.name?.trim() ?? "";
    const prompt = input.prompt?.trim() ?? "";
    if (!name) return { ok: false, error: "Job name is required" };
    if (!prompt) return { ok: false, error: "Execution prompt is required" };

    const scheduleKind: ScheduledJobScheduleKind = isValidScheduleKind(input.scheduleKind)
      ? input.scheduleKind
      : "interval";
    const intervalMinutes = clampJobIntervalMinutes(input.intervalMinutes);
    const cronExpression = input.cronExpression?.trim() || DEFAULT_JOB_CRON_EXPRESSION;
    if (scheduleKind === "cron") {
      const validation = validateCronExpression(cronExpression);
      if (!validation.ok) {
        return { ok: false, error: validation.error ?? "Invalid cron expression" };
      }
    }

    const enabled = input.enabled !== false;
    const provider: AgentProvider | null =
      input.provider === "codex" || input.provider === "agy" || input.provider === "claude"
        ? input.provider
        : null;
    const projectId =
      input.projectId && this.projects.some((p) => p.id === input.projectId)
        ? input.projectId
        : null;
    const nowDate = new Date(this.now());
    const nowIso = nowDate.toISOString();

    const existingIdx = input.id ? this.scheduledJobs.findIndex((j) => j.id === input.id) : -1;
    if (existingIdx >= 0) {
      const existing = this.scheduledJobs[existingIdx]!;
      const scheduleChanged =
        existing.scheduleKind !== scheduleKind ||
        existing.intervalMinutes !== intervalMinutes ||
        existing.cronExpression !== cronExpression ||
        existing.enabled !== enabled;
      const nextRunAt = enabled
        ? scheduleChanged || !existing.nextRunAt
          ? computeNextJobRunAt(
              { enabled, scheduleKind, intervalMinutes, cronExpression, lastRunAt: existing.lastRunAt },
              nowDate,
            )
          : existing.nextRunAt
        : null;

      const updated: ScheduledJob = {
        ...existing,
        name: name.slice(0, 120),
        description: input.description?.trim().slice(0, 300) || null,
        enabled,
        scheduleKind,
        intervalMinutes,
        cronExpression,
        prompt: prompt.slice(0, 12_000),
        projectId,
        provider,
        model: input.model?.trim().slice(0, 120) || null,
        nextRunAt,
        updatedAt: nowIso,
      };
      const next = [...this.scheduledJobs];
      next[existingIdx] = updated;
      this.scheduledJobs = next;
      this.persist();
      this.broadcastSnapshot();
      return { ok: true, job: updated };
    }

    const nextRunAt = computeNextJobRunAt(
      { enabled, scheduleKind, intervalMinutes, cronExpression, lastRunAt: null },
      nowDate,
    );
    const created: ScheduledJob = {
      id: crypto.randomUUID(),
      name: name.slice(0, 120),
      description: input.description?.trim().slice(0, 300) || null,
      enabled,
      scheduleKind,
      intervalMinutes,
      cronExpression,
      prompt: prompt.slice(0, 12_000),
      projectId,
      provider,
      model: input.model?.trim().slice(0, 120) || null,
      lastRunAt: null,
      nextRunAt,
      lastStatus: "idle",
      lastError: null,
      lastOutputSummary: null,
      lastItemsUpserted: 0,
      runCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    this.scheduledJobs = [created, ...this.scheduledJobs];
    this.persist();
    this.broadcastSnapshot();
    return { ok: true, job: created };
  }

  public deleteScheduledJob(jobId: string): { ok: boolean; error?: string } {
    this.scheduledJobScheduler.cancelJob(jobId);
    const before = this.scheduledJobs.length;
    this.scheduledJobs = this.scheduledJobs.filter((j) => j.id !== jobId);
    if (this.scheduledJobs.length === before) {
      return { ok: false, error: "Scheduled job not found" };
    }
    this.persist();
    this.broadcastSnapshot();
    return { ok: true };
  }

  public toggleScheduledJob(jobId: string, enabled: boolean): ScheduledJobMutationResult {
    const idx = this.scheduledJobs.findIndex((j) => j.id === jobId);
    if (idx < 0) return { ok: false, error: "Scheduled job not found" };
    const existing = this.scheduledJobs[idx]!;
    const nowDate = new Date(this.now());
    const updated: ScheduledJob = {
      ...existing,
      enabled,
      nextRunAt: enabled
        ? computeNextJobRunAt(
            {
              enabled: true,
              scheduleKind: existing.scheduleKind,
              intervalMinutes: existing.intervalMinutes,
              cronExpression: existing.cronExpression,
              lastRunAt: existing.lastRunAt,
            },
            nowDate,
          )
        : null,
      updatedAt: nowDate.toISOString(),
    };
    const next = [...this.scheduledJobs];
    next[idx] = updated;
    this.scheduledJobs = next;
    this.persist();
    this.broadcastSnapshot();
    return { ok: true, job: updated };
  }

  public runScheduledJobNow(jobIdOrName: string): ScheduledJobRunResult {
    const ref = jobIdOrName.trim();
    const job = this.scheduledJobs.find(
      (j) => j.id === ref || j.name.toLowerCase() === ref.toLowerCase(),
    );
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
    if (job.projectId) {
      const proj = this.projects.find((p) => p.id === job.projectId);
      if (proj?.path && fs.existsSync(proj.path)) {
        return proj.path;
      }
    }
    const dir = path.join(this.store.baseDir, "scheduled-jobs");
    fs.mkdirSync(dir, { recursive: true });
    return dir;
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
    const chosenProvider: AgentProvider = job.provider ?? this.workerProvider;
    const effectiveModel =
      job.model ??
      (chosenProvider === this.workerProvider
        ? this.workerModel
        : chosenProvider === "agy"
          ? strongestAgyModel(this.providers.agy.models)
          : this.providers[chosenProvider].models[0]?.model ?? null);
    const effectiveEffort =
      chosenProvider === this.workerProvider ? this.workerEffort : null;

    const mcpUrl = this.mcpServer?.getUrl() ?? null;
    const mcpToken = this.mcpServer?.bearerToken ?? null;
    const jobScopedMcpUrl =
      mcpUrl && mcpToken ? appendUrlQueryParam(mcpUrl, "jobId", job.id) : null;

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
          try {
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
            activeSessionId = session.sessionId;
            if (effectiveModel) {
              await this.agyOrchestratorClient.setModel(session.sessionId, effectiveModel).catch(() => {});
            }
            const tracker = { jobId: job.id, accumulated: "" };
            this.activeJobAgySessions.set(session.sessionId, tracker);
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
        const threadId = await this.orchestratorClient.startThread({
          cwd: context.cwd,
          model: effectiveModel,
          developerInstructions: context.systemInstructions,
        });
        activeThreadId = threadId;
        if (cancelled) {
          resolveTurn({ ok: false, cancelled: true });
          return;
        }
        const turnId = await this.orchestratorClient.startTurn({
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
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        resolveTurn({ ok: false, errorMessage: msg });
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
    };
  }

  private updateMessage(id: string, mutate: (m: ChatMessage) => void): void {
    let touchedActive = false;
    this.messages = this.messages.map((m) => {
      if (m.id !== id) return m;
      touchedActive = true;
      const copy: ChatMessage = { ...m, toolChips: m.toolChips.map((c) => ({ ...c })) };
      mutate(copy);
      return copy;
    });

    if (touchedActive) {
      this.snapshotVersion += 1;
      this.syncActiveChatSession(false);
      return;
    }

    // Message may belong to a background/previous session (e.g., stopped while switching)
    this.chatSessions = this.chatSessions.map((session) => {
      if (!session.messages.some((m) => m.id === id)) return session;
      const nextMessages = session.messages.map((m) => {
        if (m.id !== id) return m;
        const copy: ChatMessage = { ...m, toolChips: m.toolChips.map((c) => ({ ...c })) };
        mutate(copy);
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
  }

  private updateTask(id: string, mutate: (t: AgentTask) => void): void {
    this.tasks = this.tasks.map((t) => {
      if (t.id !== id) return t;
      const copy: AgentTask = { ...t, activities: [...t.activities] };
      mutate(copy);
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
      t.activities.push({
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
        gitBranch: getGitBranch(existingProjectPath),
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

      const effectiveModel =
        task.workerModel ??
        (chosenProvider === this.workerProvider
          ? this.workerModel
          : chosenProvider === "agy"
            ? strongestAgyModel(this.providers.agy.models)
            : this.providers[chosenProvider].models[0]?.model ?? null);
      const effectiveEffort =
        task.workerEffort ?? (chosenProvider === this.workerProvider ? this.workerEffort : null);

      const hasWorkerMcp = Boolean(this.mcpServer?.getWorkerUrl());
      const canUseSubagents = this.subagentGuardrails.enabled && hasWorkerMcp;
      const codexResumeWorkerToken =
        chosenProvider === "codex" && hasWorkerMcp
          ? this.subagentManager.issueWorkerToken({
              taskId: task.id,
              generation: this.bumpCliWorkerGeneration(task.id),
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

      const sessionResumePrompt = buildSessionResumePrompt(task);
      const fallbackRerunPrompt = buildFallbackRerunPrompt(task);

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
          workerInstructions,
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

      if (task.workerThreadId) {
        try {
          const resumedThreadId = await this.workerClient.resumeThread({
            threadId: task.workerThreadId,
            cwd: workerCwd,
            model: effectiveModel,
            developerInstructions: workerInstructions,
          });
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
        turnId = await this.workerClient.startTurn({
          threadId,
          text: fallbackRerunPrompt,
          model: effectiveModel,
          effort: effectiveEffort,
        });
        usedSessionResume = false;
      }

      if (this.isShuttingDown) return;

      const now = new Date().toISOString();
      this.updateTask(task.id, (t) => {
        t.workerThreadId = threadId;
        t.activeTurnId = turnId;
        t.provider = "codex";
        t.status = "running";
        t.autoResumeOnStartup = false;
        t.currentStep = usedSessionResume
          ? "再起動後にセッションを自動再開中..."
          : "再起動後にタスクを自動再開中...";
        t.activities.push({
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

  public async sendToTaskWorker(
    taskIdOrCode: string,
    prompt: string,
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

    this.pendingAutoResumeTaskIds = this.pendingAutoResumeTaskIds.filter(
      (id) => id !== task.id,
    );
    const taskCode = formatTaskCode(task.taskNumber);
    const prov: AgentProvider = task.provider ?? "codex";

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

      const effectivePrompt = isSteer
        ? buildCliSteerPrompt({
            originalPrompt,
            steerPrompt: trimmedPrompt,
            hasResumeSession: Boolean(resumeSessionId),
          })
        : resumeSessionId
          ? trimmedPrompt
          : buildCliFallbackFollowUpPrompt({
              originalPrompt,
              followUpPrompt: trimmedPrompt,
            });

      const fallbackPromptOnResumeFailure = resumeSessionId
        ? isSteer
          ? buildCliSteerPrompt({
              originalPrompt,
              steerPrompt: trimmedPrompt,
              hasResumeSession: false,
            })
          : buildCliFallbackFollowUpPrompt({
              originalPrompt,
              followUpPrompt: trimmedPrompt,
            })
        : undefined;

      this.pendingUserActionTaskIds.delete(latestTask.id);
      this.updateTask(latestTask.id, (t) => {
        if (!t.workerPrompt) t.workerPrompt = trimmedPrompt;
        t.lastWorkerPrompt = trimmedPrompt;
        t.pendingUserAction = null;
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
        model: latestTask.workerModel ?? (prov === this.workerProvider ? this.workerModel : null),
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

    if (task.status === "running" && task.activeTurnId) {
      try {
        const steeredTurnId = await this.workerClient.steerTurn({
          threadId: task.workerThreadId,
          expectedTurnId: task.activeTurnId,
          text: codexFollowUpBaseText,
        });
        const now = new Date().toISOString();
        this.pendingUserActionTaskIds.delete(task.id);
        this.updateTask(task.id, (t) => {
          t.status = "running";
          t.pendingUserAction = null;
          t.autoResumeOnStartup = false;
          if (!t.workerPrompt) t.workerPrompt = trimmedPrompt;
          t.lastWorkerPrompt = trimmedPrompt;
          t.activeTurnId = steeredTurnId;
          t.currentStep = "ステア指示を反映中...";
          t.activities.push({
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
        // Fallback gracefully: if the turn is still active, interrupt it before starting a new turn.
        const latest = this.tasks.find((t) => t.id === task.id);
        if (latest?.status === "running" && latest.workerThreadId && latest.activeTurnId) {
          await this.workerClient
            .interruptTurn(latest.workerThreadId, latest.activeTurnId)
            .catch(() => {});
        }
      }
    }

    const codexFollowUpToken = this.mcpServer?.getWorkerUrl()
      ? this.subagentManager.issueWorkerToken({
          taskId: task.id,
          generation: this.bumpCliWorkerGeneration(task.id),
          cwd: resolveTaskWorkingDir(task) ?? task.projectPath ?? process.cwd(),
          projectName: task.projectName,
          provider: "codex",
          model,
          effort,
        }).token
      : null;
    const codexFollowUpText = codexFollowUpToken
      ? `${codexFollowUpBaseText}\n\n[Worker MCP Session Token]: ${codexFollowUpToken} (pass as \`worker_token\` when calling Conductor Worker MCP tools such as \`request_user_action\`, \`send_message_to_chat\`, or subagent tools)`
      : codexFollowUpBaseText;

    const turnId = await this.workerClient.startTurn({
      threadId: task.workerThreadId,
      text: codexFollowUpText,
      model,
      effort,
    });
    const now = new Date().toISOString();
    this.pendingUserActionTaskIds.delete(task.id);
    this.codexWorkerOutputTrackers.set(task.id, {
      collector: new WorkerOutputCollector(),
      activeItemId: null,
    });
    this.updateTask(task.id, (t) => {
      t.status = "running";
      t.pendingUserAction = null;
      t.autoResumeOnStartup = false;
      if (!t.workerPrompt) t.workerPrompt = trimmedPrompt;
      t.lastWorkerPrompt = trimmedPrompt;
      t.activeTurnId = turnId;
      t.latestOutput = "";
      t.finalReport = null;
      t.progressMessages = [];
      t.currentStep = "追加指示を実行中...";
      t.activities.push({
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
  }): void {
    const label = args.provider === "agy" ? "AGY" : "Claude";
    const generation = this.bumpCliWorkerGeneration(args.taskId);
    const outputCollector = new WorkerOutputCollector();
    let sawOutput = false;
    let finishedSync = false;
    this.pendingUserActionTaskIds.delete(args.taskId);
    this.updateTask(args.taskId, (t) => {
      t.provider = args.provider;
      t.status = "running";
      t.pendingUserAction = null;
      t.autoResumeOnStartup = false;
      t.latestOutput = "";
      t.finalReport = null;
      t.progressMessages = [];
      t.currentStep = args.initialStep ?? `${label} で作業中...`;
      t.activities.push({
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
          this.persist();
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
        this.scheduleBroadcast();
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
        this.scheduleBroadcast();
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
            t.activities.push({
              id: crypto.randomUUID(),
              kind: ev.isError ? "error" : "command",
              title: ev.name,
              detail: ev.detail ?? null,
              timestamp: now,
            });
          }
          t.updatedAt = now;
        });
        this.broadcastSnapshot();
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
      }) => {
        if (!this.isCurrentCliWorkerGeneration(args.taskId, generation)) {
          return;
        }
        finishedSync = true;
        this.activeCliWorkers.delete(args.taskId);
        this.cleanupWorkerClaudeMcpConfig(args.taskId);
        void this.subagentManager.cancelAllForTask(
          args.taskId,
          outcome.ok ? "親ワーカーが完了しました" : "親ワーカーが終了しました",
        );
        if (this.isShuttingDown) {
          return;
        }
        // If resuming an old CLI session failed before producing any output, retry once in a fresh session
        if (
          !outcome.ok &&
          !outcome.interrupted &&
          !sawOutput &&
          args.resumeSessionId &&
          args.fallbackPromptOnResumeFailure &&
          !args.retriedWithoutResume
        ) {
          this.updateTask(args.taskId, (t) => {
            t.workerThreadId = null;
            t.activities.push({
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

        if (outcome.usage) {
          this.recordTurnUsage({
            source: "worker",
            provider: args.provider,
            model: outcome.usage.model ?? args.model ?? args.provider,
            projectName: args.project.name,
            taskId: args.taskId,
            tokens: outcome.usage,
            exactCostUsd: outcome.usage.costUsd,
          });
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

        if (requestedUserAction && (outcome.ok || outcome.interrupted)) {
          const locale = this.getUiLocale();
          this.updateTask(args.taskId, (tTask) => {
            tTask.status = "needs_input";
            if (!tTask.currentStep) {
              tTask.currentStep = tTask.pendingUserAction?.summary
                ? t(locale, "taskStep.needsInput", {
                    summary: tTask.pendingUserAction.summary.slice(0, 60),
                  })
                : t(locale, "taskStep.needsInputGeneric");
            }
            tTask.updatedAt = new Date().toISOString();
          });
          this.persist();
          this.broadcastSnapshot();
          return;
        }

        if (outcome.interrupted || !outcome.ok) {
          if (wasConflictResolveTurn) {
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
            if (outcome.interrupted) {
              tTask.status = "needs_review";
              tTask.currentStep = t(locale, "taskStep.interrupted");
            } else {
              tTask.status = "failed";
              tTask.currentStep = t(locale, "taskStep.failed");
              if (outcome.errorMessage) {
                tTask.activities.push({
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

        const shouldAutoLand =
          Boolean(preparedTask) &&
          (this.autoLandOnComplete || wasConflictResolveTurn) &&
          this.isTaskEligibleForAutoLand(preparedTask!);

        if (shouldAutoLand && preparedTask) {
          const locale = this.getUiLocale();
          const excerpt = buildTaskCompletionExcerpt(finalizedOutput.finalReport);
          this.updateTask(args.taskId, (tTask) => {
            tTask.status = "running";
            tTask.landStatus = "landing";
            tTask.currentStep = t(locale, "taskStep.autoLanding");
            tTask.updatedAt = new Date().toISOString();
          });
          this.persist();
          this.broadcastSnapshot();
          void this.runAutoLandForCompletedTask(args.taskId, {
            completionExcerpt: excerpt,
            wasConflictResolveTurn,
          });
          return;
        }

        const locale = this.getUiLocale();
        let finishedTask: AgentTask | undefined;
        this.updateTask(args.taskId, (tTask) => {
          tTask.status = "needs_review";
          tTask.currentStep = t(locale, "taskStep.completedReview");
          tTask.updatedAt = new Date().toISOString();
          finishedTask = tTask;
        });

        this.reconcileTaskLandStatusInternal(args.taskId, {
          allowNoChanges: true,
          allowMissingWorktree: true,
          persistAndBroadcast: false,
        });
        finishedTask = this.tasks.find((tTask) => tTask.id === args.taskId) ?? finishedTask;

        if (finishedTask) {
          const excerpt = buildTaskCompletionExcerpt(
            resolveTaskFinalReport(finishedTask) || outcome.errorMessage || "",
          );
          this.appendTaskEventMessage(
            finishedTask,
            t(locale, "taskEvent.completedReview"),
            excerpt || t(locale, "taskEvent.noOutput"),
            "completed",
          );
        }
        this.persist();
        this.broadcastSnapshot();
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
            model: args.model,
            effort: args.effort,
            resumeSessionId: args.resumeSessionId,
            workerMcpUrl: workerMcpUrlForTask,
            workerToken: workerTokenInfo.token,
            callbacks,
          })
        : args.provider === "agy"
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

    if (!finishedSync && this.isCurrentCliWorkerGeneration(args.taskId, generation)) {
      this.activeCliWorkers.set(args.taskId, running);
    }
  }

  private launchAgyAcpParentWorker(args: {
    taskId: string;
    generation: number;
    cwd: string;
    prompt: string;
    workerInstructions: string;
    model: string | null;
    effort: string | null;
    resumeSessionId: string | null;
    workerMcpUrl: string;
    workerToken: string;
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
      }) => void;
    };
  }): RunningCliTurn {
    let cancelled = false;
    let activeSessionId: string | null = null;
    let fallbackTurn: RunningCliTurn | null = null;
    const acpCollector = new WorkerOutputCollector();
    let resolveDone!: () => void;
    const donePromise = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });

    void (async () => {
      try {
        await this.agyWorkerClient.connect();
        if (cancelled) {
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
        const session = args.resumeSessionId
          ? await this.agyWorkerClient
              .resumeSession({
                sessionId: args.resumeSessionId,
                cwd: args.cwd,
                mcpServers,
                systemPromptAppend: args.workerInstructions || undefined,
              })
              .catch(() =>
                this.agyWorkerClient.createSession({
                  cwd: args.cwd,
                  mcpServers,
                  systemPromptAppend: args.workerInstructions || undefined,
                }),
              )
          : await this.agyWorkerClient.createSession({
              cwd: args.cwd,
              mcpServers,
              systemPromptAppend: args.workerInstructions || undefined,
            });

        if (cancelled) {
          args.callbacks.onComplete({ ok: false, finalText: "", interrupted: true });
          resolveDone();
          return;
        }

        activeSessionId = session.sessionId;
        args.callbacks.onSessionId(session.sessionId);
        if (args.model) {
          await this.agyWorkerClient.setModel(session.sessionId, args.model).catch(() => {});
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

        const promptRes = await this.agyWorkerClient.prompt({
          sessionId: session.sessionId,
          text: args.prompt,
        });
        this.activeAgyWorkerSessions.delete(session.sessionId);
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
      } catch {
        if (activeSessionId) {
          this.activeAgyWorkerSessions.delete(activeSessionId);
        }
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
        // Seamless fallback to runAgyTurn if ACP connection/session fails
        fallbackTurn = this.cliWorkerRunner.runAgyTurn(
          {
            cwd: args.cwd,
            prompt: args.workerInstructions
              ? `${args.workerInstructions}\n\n${args.prompt}`
              : args.prompt,
            model: args.model,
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
          this.activeAgyWorkerSessions.delete(activeSessionId);
          this.agyWorkerClient.cancelSession(activeSessionId);
        }
      },
      waitForExit: () => donePromise,
    };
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

      case "upsert_inbox_item":
      case "list_inbox_items":
      case "update_inbox_item":
      case "delete_inbox_item":
        return this.handleInboxMCPToolCall(name, args, null);

      default:
        return {
          text: JSON.stringify({ ok: false, error: `Unknown worker MCP tool: ${name}` }),
          isError: true,
        };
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
    if (!this.subagentCodexClient.isConnected()) {
      await this.subagentCodexClient.connect();
    }
    const threadId = await this.subagentCodexClient.startThread({
      cwd: request.cwd,
      model: request.model,
      developerInstructions: request.systemInstructions,
    });
    const turnId = await this.subagentCodexClient.startTurn({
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

    return {
      cancel: async () => {
        const active = this.activeCodexSubagentTurns.get(threadId);
        if (active) {
          this.activeCodexSubagentTurns.delete(threadId);
        }
        await this.subagentCodexClient.interruptTurn(threadId, turnId).catch(() => {});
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
    this.tasks = resumePrep.tasks;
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
    this.subagentGuardrails = normalizeSubagentGuardrailConfig(saved.subagentGuardrails);
    this.inboxItems = normalizePersistedInboxItems(saved.inboxItems);
    this.scheduledJobs = normalizePersistedScheduledJobs(saved.scheduledJobs, {
      resetRunningToIdle: true,
    });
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
      remoteAccessEnabled: this.remoteAccessEnabled,
      remoteAccessPort: this.remoteAccessPort,
      remoteAccessToken: this.remoteAccessToken,
      tailnetNodes: this.tailnetNodes,
      usageRecords: this.usageRecords,
      usageBudgets: this.usageBudgets,
      subagentGuardrails: this.subagentGuardrails,
      inboxItems: this.inboxItems,
      scheduledJobs: this.scheduledJobs,
    };
  }

  private applyMergedExternalState(merged: PersistedState): void {
    this.projects = merged.projects;
    this.scanRoots = merged.scanRoots ?? [];
    const normalized = normalizeTaskNumbers(merged.tasks, merged.nextTaskNumber);
    this.tasks = normalized.tasks;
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

  private persist(): void {
    this.syncActiveChatSession(false);
    this.lastPersistedBrowserKey = this.computePersistedBrowserKey();
    const result = this.store.save(this.buildPersistedState());
    if (result.ok && result.mergedExternalChanges) {
      this.applyMergedExternalState(result.state);
      this.scheduleBroadcast();
    }
  }

  private scheduleBroadcast(): void {
    if (this.snapshotTimer) return;
    const delayMs = this.subagentManager.getRunningCountGlobal() > 0 ? 120 : 50;
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = null;
      this.broadcastSnapshot();
    }, delayMs);
  }

  private broadcastSnapshot(): void {
    if (this.snapshotTimer) {
      clearTimeout(this.snapshotTimer);
      this.snapshotTimer = null;
    }
    this.snapshotVersion += 1;
    const localSnapshot = this.getSnapshot();
    const desktopSnapshot = this.tailnetManager.composeSnapshot(localSnapshot);
    this.emitSnapshot(desktopSnapshot);
    this.remoteServer?.publishSnapshot(localSnapshot);
  }
}
