import fs from "node:fs";
import path from "node:path";
import type {
  AgentProvider,
  AgentTask,
  BrowserTab,
  ChatAttachment,
  ChatMessage,
  ExplicitMentionTarget,
  ModelOption,
  PreferredLanguage,
  Project,
  WorkerActivityEntry,
} from "../../shared/types.js";
import {
  DEFAULT_PREFERRED_LANGUAGE,
  buildOrchestratorLanguageInstruction,
  buildOrchestratorLiveLanguageLine,
  buildWorkerLanguageInstruction,
} from "../../shared/language.js";
import { getFriendlyToolLabel, type UiLocale } from "../../shared/i18n.js";
import { buildExplicitMentionContextSection, formatTaskCode } from "../../shared/mentions.js";
import {
  DEFAULT_DELTA_TRANSCRIPT_LIMIT,
  DEFAULT_DISCOVERED_PROJECTS_LIMIT,
  DEFAULT_INITIAL_TRANSCRIPT_LIMIT,
  DEFAULT_REBIND_TRANSCRIPT_LIMIT,
  computeProjectsHash,
  selectCompactTasksForPrompt,
  selectConversationWindowForTurn,
  type OrchestratorLaneState,
} from "../orchestrator-lanes.js";

export interface BuiltOrchestratorPrompt {
  prompt: string;
  projectsHash: string;
  projectsInjected: boolean;
  injectedTranscriptCount: number;
  tasksInjectedCount: number;
}

export const MAX_TASK_ACTIVITIES = 200;

export function trimTaskActivities(
  activities: WorkerActivityEntry[],
  maxEntries = MAX_TASK_ACTIVITIES,
): WorkerActivityEntry[] {
  if (activities.length <= maxEntries) {
    return activities;
  }
  return activities.slice(-maxEntries);
}

export function appendTaskActivity(
  activities: WorkerActivityEntry[],
  entry: WorkerActivityEntry,
  maxEntries = MAX_TASK_ACTIVITIES,
): void {
  activities.push(entry);
  if (activities.length > maxEntries) {
    activities.splice(0, activities.length - maxEntries);
  }
}

export function appendUrlQueryParam(baseUrl: string, key: string, value: string): string {
  try {
    const parsed = new URL(baseUrl);
    parsed.searchParams.set(key, value);
    return parsed.toString();
  } catch {
    const sep = baseUrl.includes("?") ? "&" : "?";
    return `${baseUrl}${sep}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
  }
}

export function buildMcpArgsCorrelationKey(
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
    "5. **Full Chromium Browser Automation, Masked Credentials & WebAuthn Passkeys**: The right pane is a real Chromium browser controlled via CDP tools (`browser_open`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_press_key`, `browser_scroll`, `browser_screenshot`, `browser_console_errors`). When the user asks to test, inspect, click, fill forms, or debug console/network errors in the browser, use `browser_snapshot` to inspect refs (`e1`, `e2`, ...) and interact directly! When logging in or filling secrets, call `list_credentials` (read-only metadata only; never exposes raw values or passkey private keys) and pass `secret://<key>` to `browser_type` so Conductor decrypts and injects securely on matching `allowed_domains` without exposing raw secrets. For sites supporting Passkeys (WebAuthn / FIDO2), Conductor's Keychain-backed virtual authenticator automatically handles passkey registration and sign-in on matching RP ID domains when passkey auto-respond is enabled.",
    "6. **Project discovery & memory**: If the user mentions a project not in the top list, call `search_projects` first. If you locate a new project directory via filesystem or the user asks to add a parent directory's repos, call `register_project` or `scan_directory_projects` so Conductor permanently remembers it in its project list.",
    "7. **Explicit target mentions & relayed external-assistant requests**: Users may explicitly attach project/task mention chips (without repeating `@...` in the message text) or type `@<projectName>`, `@T<number>`, or `@<projectName>/T<number>` inline (e.g., `@agent_terminal_2`, `@T1`, `@agent_terminal_2/T1`). When an `[Explicitly Mentioned Context]` section is provided, treat those resolved projects and tasks as authoritative targets—operate directly on their exact path, project name, `task_id` (UUID), or `T#` code without guessing. Messages prefixed with an external assistant label (e.g. `[ユイ] ...` or `[yui] ...`) are real user requests relayed into Main Chat via MCP (`send_to_main_chat`): handle them just like direct user messages, using full Main Chat history, discovered projects, and active/recent tasks to route accurately via `start_worker` / `send_to_worker` / `get_task_detail`.",
    "8. **Answer quick verified questions directly**: For quick questions that can be verified immediately with fast read-only tools (`search_web`, `read_file`, `get_task_detail`, `run_command`, browser inspection), status checks, or browser inspection, verify first and reply directly without creating unnecessary tasks; when verification requires deeper work, give a clearly labeled unverified provisional view and immediately launch `start_worker` to validate.",
    "9. **Past chat history lookup**: When you need earlier conversation details, prior decisions, file paths, or messages beyond the recent transcript window, call `search_chat_history` (read-only keyword/time/offset search over Unified Chat history).",
    "10. **Recovering stuck `land_status: error` / unlanded worktree tasks**: Whenever a past task is stuck in `land_status: error` or `unlanded` (for example after a parent repo is cleaned up, a PR is merged, or manual git operations finish), call `sync_task_land_status` (with `task_id`, `project_name`, or no filter to sweep all projects) or `land_task` (to explicitly Land / retry Land for a specific task) to safely reconcile or retry local Land and clean up stale worktrees—prefer these over `update_task(..., force: true)`.",
    "11. **Direct Conductor settings, Desktop Pet, Scheduled Jobs & Tailnet management**: Whenever the user asks to inspect or change Conductor's own UI settings (chat/worker provider, model, effort, language, voice readback/auto-send, global or per-project worktree integration mode, Auto-Land, subagent guardrails, usage budgets, quota display mode, sidebar/right-pane layout, Remote Access, App Update apply-on-quit, or Desktop Pet preferences), call `get_settings` / `update_settings` directly without spawning a background repo worker. For Conductor's built-in macOS Desktop Pet (starting/stopping, speaking messages, switching display modes, natural-language room makeovers, character hairstyle/outfit/color/accessory hot-reload, or installing custom pixel-art PNG sprites into `conductor-data/desktop-pet/custom_sprites/`), call `get_desktop_pet_status` / `control_desktop_pet` / `customize_desktop_pet` directly. For walking speed, idle movement, or working movement, send the original Japanese or English motion request in `customize_desktop_pet.motion_prompt`. Confirm the applied motion_interpretation.patch on success. If motion_interpretation.unsupported contains any phrases, tell the user which motions were unsupported and that no changes were applied. Likewise, manage Scheduled Agent Jobs directly via `list_scheduled_jobs` / `create_scheduled_job` / `update_scheduled_job` / `delete_scheduled_job` / `run_scheduled_job` / `cancel_scheduled_job`, and manage remote Tailnet nodes via `list_tailnet_nodes` / `upsert_tailnet_node` / `remove_tailnet_node` / `select_tailnet_node`.",
    `12. **Language (STRICT)**: ${buildOrchestratorLanguageInstruction(preferredLanguage)}`,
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
    "- You also have access to Conductor's full MCP toolset on this Worker MCP server (Scheduled Jobs such as `list_scheduled_jobs` / `create_scheduled_job` / `update_scheduled_job` / `delete_scheduled_job` / `run_scheduled_job` / `cancel_scheduled_job`, Inbox, Settings, Chromium Browser, Credentials, Projects, Tasks, Tailnet, and Desktop Pet). Never target your own running task with `send_to_worker`, `stop_worker`, `land_task`, or `start_worker`.",
  ];
  if (options?.workerToken) {
    lines.push(
      `- Worker MCP session token (pass as \`worker_token\` on any Conductor Worker MCP tool call if required by your MCP client, e.g. Codex): ${options.workerToken}`,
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

export function buildOrchestratorPromptWithMetaOp(params: {
  userText: string;
  attachments: ChatAttachment[];
  preferredLanguage: PreferredLanguage;
  projects: Project[];
  tasks: AgentTask[];
  messages: ChatMessage[];
  activeBrowserTab: BrowserTab | null | undefined;
  lane?: OrchestratorLaneState | null;
  userMessageId?: string;
  assistantMessageId?: string;
  isRestoredContextRebind?: boolean;
  explicitMentions?: readonly ExplicitMentionTarget[];
  legacyHistoryWindow?: string;
}): BuiltOrchestratorPrompt {
  const sections: string[] = [];
  const isContinuation = Boolean(
    params.lane && (params.lane.turnCount ?? 0) > 0 && !params.isRestoredContextRebind,
  );

  const projectsHash = computeProjectsHash(params.projects, DEFAULT_DISCOVERED_PROJECTS_LIMIT);
  const projectsInjected =
    !isContinuation || !params.lane?.lastProjectsHash || params.lane.lastProjectsHash !== projectsHash;

  const liveHeaderLines = [
    "[Conductor Live Context]",
    buildOrchestratorLiveLanguageLine(params.preferredLanguage),
  ];
  if (projectsInjected) {
    const topProjects = params.projects.slice(0, DEFAULT_DISCOVERED_PROJECTS_LIMIT);
    const projLines =
      topProjects.length === 0
        ? "Discovered projects: (none yet)"
        : `Discovered projects (showing top ${topProjects.length} of ${params.projects.length}; use search_projects for others):\n` +
          topProjects
            .map((p) => `- ${p.name}: ${p.path}${p.gitBranch ? ` (branch: ${p.gitBranch})` : ""}`)
            .join("\n");
    liveHeaderLines.push(projLines);
  }
  sections.push(liveHeaderLines.join("\n"));

  const selectedTasks = selectCompactTasksForPrompt(params.tasks);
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

  const activeTab = params.activeBrowserTab;
  if (activeTab?.url) {
    sections.push(
      `Active In-App Chromium Browser: "${activeTab.title}" — ${activeTab.url} (consoleErrors=${activeTab.consoleErrorCount}, networkErrors=${activeTab.networkErrorCount})`,
    );
  }

  let historyText = "";
  let injectedTranscriptCount = 0;
  if (params.legacyHistoryWindow !== undefined) {
    historyText = params.legacyHistoryWindow;
    injectedTranscriptCount = historyText ? historyText.split("\n").filter(Boolean).length : 0;
  } else {
    const windowResult = selectConversationWindowForTurn({
      messages: params.messages,
      isContinuation,
      lastSyncedMessageId: params.lane?.lastSyncedMessageId ?? null,
      currentUserMessageId: params.userMessageId ?? null,
      currentAssistantMessageId: params.assistantMessageId ?? null,
      maxInitialMessages: params.isRestoredContextRebind
        ? DEFAULT_REBIND_TRANSCRIPT_LIMIT
        : DEFAULT_INITIAL_TRANSCRIPT_LIMIT,
      maxDeltaMessages: DEFAULT_DELTA_TRANSCRIPT_LIMIT,
    });
    historyText = windowResult.text;
    injectedTranscriptCount = windowResult.count;
  }

  if (historyText) {
    if (params.isRestoredContextRebind) {
      sections.push(
        `[Restored Chat Session Context — continue this conversation seamlessly]\n${historyText}`,
      );
    } else {
      sections.push(`[Recent Unified Chat Transcript]\n${historyText}`);
    }
  }

  for (const att of params.attachments) {
    if (att.metadataText) {
      sections.push(att.metadataText);
    }
  }

  const explicitMentionSection = buildExplicitMentionContextSection(
    params.userText,
    params.projects,
    params.tasks,
    params.explicitMentions,
  );
  if (explicitMentionSection) {
    sections.push(explicitMentionSection);
  }

  sections.push(`[Current User Message to Answer Now]\n${params.userText}`);
  return {
    prompt: sections.join("\n\n"),
    projectsHash,
    projectsInjected,
    injectedTranscriptCount,
    tasksInjectedCount: selectedTasks.length,
  };
}

export function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

export function asString(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

export function extractFirstLocalUrl(text: string): string | null {
  const match = text.match(/https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/[^\s)\]`"']*)?/);
  return match ? match[0] : null;
}

export function friendlyToolLabel(name: string, locale: UiLocale = "ja"): string {
  return getFriendlyToolLabel(name, locale);
}
