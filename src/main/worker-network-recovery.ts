import type { PreferredLanguage } from "../shared/language.js";
import type { AgentProvider, AgentTask } from "../shared/types.js";
import { extractTaskPromptForRerun } from "./task-auto-resume.js";

export interface NetworkRecoveryConfig {
  /** Maximum consecutive auto-resume attempts per task before giving up. */
  maxResumeAttempts: number;
  /** Initial backoff delay in ms before the first connectivity check on attempt 1. */
  baseBackoffMs: number;
  /** Upper bound for exponential backoff delay in ms. */
  maxBackoffMs: number;
  /** Polling interval in ms while waiting for offline connectivity to return. */
  offlinePollIntervalMs: number;
  /** Maximum total time in ms to wait while offline before failing the task. */
  maxOfflineWaitMs: number;
  /** Per-probe HTTP/network timeout in ms. */
  probeTimeoutMs: number;
  /** Optional connectivity probe override (mainly for deterministic testing). */
  probeConnectivity?: (provider: AgentProvider, signal: AbortSignal) => Promise<boolean>;
}

export const DEFAULT_NETWORK_RECOVERY_CONFIG: Omit<NetworkRecoveryConfig, "probeConnectivity"> = {
  maxResumeAttempts: 5,
  baseBackoffMs: 5_000,
  maxBackoffMs: 60_000,
  offlinePollIntervalMs: 15_000,
  maxOfflineWaitMs: 30 * 60_000,
  probeTimeoutMs: 5_000,
};

export type TransientNetworkErrorCategory =
  | "provider_network_banner"
  | "network_error_code"
  | "connection_failure"
  | "dns_failure"
  | "timeout"
  | "tls_disconnect"
  | "upstream_gateway";

export interface TransientNetworkErrorInput {
  /** True when the turn itself returned ok/completed (used to detect provider-emitted error banners). */
  ok?: boolean;
  /** True when the turn ended with an interruption (non-user stop). */
  interrupted?: boolean;
  /** Explicit error message reported by CLI stderr, JSON result, RPC, or Codex turn error. */
  errorMessage?: string | null;
  /** Final output text from the worker turn. */
  finalText?: string | null;
  /** Provider hint ("agy" | "codex" | "claude"). */
  provider?: AgentProvider | null;
}

export interface TransientNetworkErrorMatch {
  isTransient: boolean;
  reason?: string;
  category?: TransientNetworkErrorCategory;
}

/**
 * Non-transient error signatures that MUST NEVER trigger automatic network recovery
 * (auth, billing/quota/rate-limit, invalid model/request, user cancellation, code/local errors).
 */
const EXCLUDED_NON_TRANSIENT_PATTERNS: readonly RegExp[] = [
  // Authentication / Authorization (including snake_case error codes like authentication_error)
  /\b(?:401|403)\b(?:\s*(?:unauthorized|forbidden|unauthenticated))?/i,
  /\b(?:unauthorized|unauthenticated|forbidden)\b/i,
  /(?:^|[^a-z0-9])(?:invalid[_\s-]?api[_\s-]?key(?:[_\s-]?error)?|incorrect api key|api key not valid|api_key_invalid)(?=$|[^a-z0-9])/i,
  /(?:^|[^a-z0-9])(?:authentication[_\s-]?failed|authentication[_\s-]?error|auth[_\s-]?error|authorization[_\s-]?error|permission[_\s-]?error|invalid[_\s-]?grant|oauth\s+error)(?=$|[^a-z0-9])/i,
  /\b(?:login required|not logged in|please (?:log in|login|sign in)|re-?authenticate)\b/i,
  /\b(?:token expired|expired token|session expired|invalid credentials|missing credentials)\b/i,
  /\b(?:access denied|permission denied)\b/i,

  // Billing / Quota / Rate Limit / Capacity Exhaustion (including rate_limit_error, insufficient_quota, etc.)
  /\b(?:402|429)\b/,
  /(?:^|[^a-z0-9])(?:payment required|insufficient[_\s-]?quota(?:[_\s-]?error)?|quota[_\s-]?exceeded(?:[_\s-]?error)?|quota[_\s-]?error|out of credits|credit balance)(?=$|[^a-z0-9])/i,
  /(?:^|[^a-z0-9])(?:billing(?:[_\s-]?error)?|usage[_\s-]?limit|rate[_\s-]?limit(?:ed|ing|[_\s-]?error|[_\s-]?exceeded)?|too many requests|plan limit|spending limit)(?=$|[^a-z0-9])/i,
  /(?:^|[^a-z0-9])(?:resource[_\s-]?exhausted|monthly limit|daily limit)(?=$|[^a-z0-9])/i,

  // Invalid Request / Model / Context Length / Policy
  /(?:^|[^a-z0-9])(?:400\s+bad request|invalid[_\s-]?request(?:[_\s-]?error)?|422\s+unprocessable)(?=$|[^a-z0-9])/i,
  /\b(?:unknown model id|not recognized as a known model|invalid model|unsupported model)\b/i,
  /(?:^|[^a-z0-9])(?:context[_\s-]?length[_\s-]?exceeded|maximum context length|prompt is too long)(?=$|[^a-z0-9])/i,
  /(?:^|[^a-z0-9])(?:content[_\s-]?policy|safety[_\s-]?filter|blocked by safety)(?=$|[^a-z0-9])/i,

  // User-initiated cancellation / stop
  /\b(?:cancelled by user|canceled by user|user cancelled|user canceled|aborted by user|stopped by user)\b/i,
  /ユーザーにより停止/,

  // Local code / test / loopback / filesystem / compiler / binary errors
  /\b(?:SyntaxError|ReferenceError|RangeError|AssertionError)\b/,
  /\b(?:Cannot find module|MODULE_NOT_FOUND|command not found)\b/i,
  /\b(?:ENOENT|EACCES|EPERM|EISDIR|ENOTDIR)\b/,
  /\bTS\d{4}:/,
  /\b(?:unit test|integration test|tests? failed|test failed|vitest|jest|pytest|mocha)\b/i,
  /(?:^|[^a-z0-9])(?:127\.0\.0\.1|localhost|\[::1\]|::1|0\.0\.0\.0)(?::\d+)?(?=$|[^a-z0-9])/i,
];

/**
 * Generic wrapper error messages that do not carry root-cause detail by themselves,
 * allowing inspection of a short provider-formatted error in `finalText`.
 */
const GENERIC_WRAPPER_ERROR_PATTERN =
  /^(?:(?:agy|claude|codex)\s+(?:exited with code\s+\d+|status:\s*\S+|error)|worker error|claude code error|unknown (?:acp |codex )?rpc error)\s*$/i;

/**
 * Provider/runtime error prefixes allowed when inspecting short `finalText` under a generic exit wrapper.
 */
const PROVIDER_LIKE_ERROR_PREFIX_PATTERN =
  /^(?:(?:⚠|⚠️)\s*|(?:TypeError|FetchError|Error|APIConnectionError|APIConnectionTimeoutError|NetworkError):\s*|getaddrinfo\s+|(?:connect|read|write)\s+(?:ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH)\b|There was a network issue connecting to the server)/i;

/**
 * Exact AGY provider banner emitted when upstream network connectivity fails mid-turn.
 */
const AGY_NETWORK_BANNER_STANDALONE_PATTERN =
  /^(?:(?:⚠|⚠️)\s*)?There was a network issue connecting to the server,?\s*please try again\.?$/i;

const AGY_NETWORK_BANNER_TRAILING_LINE_PATTERN =
  /^(?:⚠|⚠️)\s*There was a network issue connecting to the server,?\s*please try again\.?$/i;

/**
 * Strict standalone provider error banners with explicit warning/error prefix and NO arbitrary trailing prose.
 */
const EXPLICIT_PREFIX_NETWORK_BANNER_PATTERN =
  /^(?:(?:⚠|⚠️|error:)\s*)(?:API\s*Connection(?:\s*Timeout)?\s*Error|Connection error|Network error|Network issue|Failed to connect to (?:the )?server|Lost connection to (?:the )?server|Connection to (?:the )?server was lost)\.?(?:\s*Please try again\.?)?$/i;

/**
 * Patterns confirming that a resume failure is specifically due to a missing/expired/unsupported
 * session (and therefore safe to fall back to creating a fresh session).
 */
const SESSION_NOT_FOUND_OR_UNSUPPORTED_PATTERNS: readonly RegExp[] = [
  /\b(?:session|conversation|thread)(?:\s+id)?\s+(?:not found|does not exist|no longer exists|expired|invalid|missing|unknown|unavailable|archived)\b/i,
  /\bno\s+(?:session|conversation|thread)\s+found\b/i,
  /\b(?:could not|failed to|unable to)\s+(?:find|resume|load)\s+(?:the\s+)?(?:session|conversation|thread)\b/i,
  /\bdoes not support\s+session\/resume\b/i,
  /\b(?:session|thread)\/resume\b.*(?:not supported|unsupported|method not found|-32601|not found)/i,
  /\brollout\b.*not found/i,
  /\binvalid\s+(?:session|conversation|thread)(?:\s+id)?\b/i,
];

const TRANSIENT_ERROR_RULES: ReadonlyArray<{
  category: TransientNetworkErrorCategory;
  pattern: RegExp;
}> = [
  {
    category: "provider_network_banner",
    pattern:
      /There was a network issue connecting to the server|(?:lost|failed to|unable to) connect(?:ion)? to (?:the )?server|connection to (?:the )?server was lost/i,
  },
  {
    category: "dns_failure",
    pattern:
      /\b(?:ENOTFOUND|EAI_AGAIN|ERR_NAME_NOT_RESOLVED)\b|getaddrinfo\s+(?:ENOTFOUND|EAI_AGAIN)|temporary failure in name resolution|could not resolve host/i,
  },
  {
    category: "network_error_code",
    pattern:
      /\b(?:ECONNRESET|ETIMEDOUT|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ENETDOWN|EPIPE|ECONNABORTED|ESOCKETTIMEDOUT|ERR_NETWORK|ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_RESET|ERR_CONNECTION_CLOSED|ERR_CONNECTION_TIMED_OUT|ERR_TIMED_OUT|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|UND_ERR_SOCKET|UND_ERR_ABORTED)\b/i,
  },
  {
    category: "tls_disconnect",
    pattern:
      /client network socket disconnected before secure TLS connection was established|\b(?:TLS|SSL)\s+(?:handshake|connection)\s+(?:failed|timed out|reset|closed)\b/i,
  },
  {
    category: "timeout",
    pattern:
      /\bAPIConnectionTimeoutError\b|\b(?:connection|connect|socket|network|request|stream)\s+timed?\s*out\b/i,
  },
  {
    category: "connection_failure",
    pattern:
      /\bfetch failed\b|\bsocket hang up\b|\bnetwork error\b|\bnetwork issue\b|\bnetwork is unreachable\b|\bAPIConnectionError\b|\bconnection (?:reset|closed|refused|timed out|dropped|terminated|lost|aborted)\b|\bstream disconnected\b|\bunexpected EOF\b|\b(?:internal|upstream) connection error\b|\b14\s+UNAVAILABLE\b/i,
  },
  {
    category: "upstream_gateway",
    pattern:
      /\b(?:502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout)\b|\bHTTP\s+(?:502|503|504)\b/i,
  },
];

function compactReason(text: string, maxLen = 220): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  if (oneLine.length <= maxLen) return oneLine;
  return `${oneLine.slice(0, maxLen - 1)}…`;
}

function isExcludedNonTransientText(text: string): boolean {
  for (const pattern of EXCLUDED_NON_TRANSIENT_PATTERNS) {
    if (pattern.test(text)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true if `errorMessage` is explicitly classified as a non-transient error
 * (auth, billing/quota, rate limit, invalid model/request, user stop, or local/test failure).
 */
export function isExcludedNonTransientError(
  errorMessage: string | null | undefined,
): boolean {
  const trimmed = typeof errorMessage === "string" ? errorMessage.trim() : "";
  if (!trimmed) return false;
  return isExcludedNonTransientText(trimmed);
}

/**
 * Extracts the last non-empty line from `text` while ignoring lines inside fenced code blocks.
 */
function extractLastLineOutsideCodeFences(text: string): {
  lastLine: string | null;
  hasCodeFence: boolean;
  nonEmptyLineCount: number;
} {
  const lines = text.split(/\r?\n/);
  let inFence = false;
  let hasCodeFence = false;
  let lastLine: string | null = null;
  let nonEmptyLineCount = 0;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^(?:```|~~~)/.test(trimmed)) {
      hasCodeFence = true;
      inFence = !inFence;
      continue;
    }
    if (inFence || !trimmed) continue;
    nonEmptyLineCount += 1;
    lastLine = trimmed;
  }

  return { lastLine, hasCodeFence, nonEmptyLineCount };
}

function detectProviderNetworkBannerInFinalText(
  finalText: string | null | undefined,
  provider?: AgentProvider | null,
): TransientNetworkErrorMatch | null {
  const trimmed = typeof finalText === "string" ? finalText.trim() : "";
  if (!trimmed) return null;

  const isAgyOrUnknownProvider = !provider || provider === "agy";

  // 1. Standalone single-line provider banner (no markdown bullets/headings/backticks, no arbitrary trailing prose)
  const { lastLine, hasCodeFence, nonEmptyLineCount } = extractLastLineOutsideCodeFences(trimmed);
  if (
    !hasCodeFence &&
    nonEmptyLineCount === 1 &&
    trimmed.length <= 240 &&
    !/^[#>*`-]|^\d+\.\s/.test(trimmed) &&
    !trimmed.includes("`")
  ) {
    if (isExcludedNonTransientText(trimmed)) {
      return null;
    }
    const hasExplicitWarningSymbol = /^(?:⚠|⚠️)\s*/.test(trimmed);
    if (
      (isAgyOrUnknownProvider || hasExplicitWarningSymbol) &&
      AGY_NETWORK_BANNER_STANDALONE_PATTERN.test(trimmed)
    ) {
      return {
        isTransient: true,
        category: "provider_network_banner",
        reason: compactReason(trimmed),
      };
    }
    if (EXPLICIT_PREFIX_NETWORK_BANNER_PATTERN.test(trimmed)) {
      return {
        isTransient: true,
        category: "provider_network_banner",
        reason: compactReason(trimmed),
      };
    }
  }

  // 2. Trailing warning line appended by AGY when a network drop interrupts partial output
  //    (requires the explicit ⚠ / ⚠️ prefix so prose quoting the phrase never false-positives).
  if (
    isAgyOrUnknownProvider &&
    lastLine &&
    AGY_NETWORK_BANNER_TRAILING_LINE_PATTERN.test(lastLine)
  ) {
    return {
      isTransient: true,
      category: "provider_network_banner",
      reason: compactReason(lastLine),
    };
  }

  return null;
}

/**
 * Returns true ONLY when an error message confirms that the saved session/conversation/thread
 * does not exist, expired, or that resume is unsupported — never for auth/quota/network/timeout errors.
 */
export function isSessionNotFoundOrUnsupportedResumeError(
  errorMessage: string | null | undefined,
): boolean {
  const trimmed = typeof errorMessage === "string" ? errorMessage.trim() : "";
  if (!trimmed) return false;
  if (isExcludedNonTransientText(trimmed)) return false;
  if (/\bRPC timeout\b|\btimed?\s*out\b/i.test(trimmed)) return false;
  if (matchTransientErrorMessage(trimmed)) return false;
  return SESSION_NOT_FOUND_OR_UNSUPPORTED_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function matchTransientErrorMessage(text: string): TransientNetworkErrorMatch | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (isExcludedNonTransientText(trimmed)) {
    return null;
  }
  for (const rule of TRANSIENT_ERROR_RULES) {
    if (rule.pattern.test(trimmed)) {
      return {
        isTransient: true,
        category: rule.category,
        reason: compactReason(trimmed),
      };
    }
  }
  return null;
}

/**
 * Classifies whether a worker turn ended due to a transient network error that is safe
 * to auto-resume once network connectivity recovers.
 */
export function detectTransientNetworkError(
  input: TransientNetworkErrorInput,
): TransientNetworkErrorMatch {
  const errorMessage = typeof input.errorMessage === "string" ? input.errorMessage.trim() : "";
  const finalText = typeof input.finalText === "string" ? input.finalText.trim() : "";

  // Case 1: Turn reported ok=true (e.g. AGY ACP/CLI returning end_turn/SUCCESS with a network banner).
  // Only match confirmed provider network-interruption banners so normal reports mentioning
  // network error terms or describing a resolved incident never trigger false-positive retries.
  if (input.ok === true) {
    const bannerMatch = detectProviderNetworkBannerInFinalText(finalText, input.provider);
    return bannerMatch ?? { isTransient: false };
  }

  // Case 2: Turn failed or was interrupted (non-user stop).
  if (errorMessage) {
    // Explicit non-transient error always wins (prevents retry loops on auth/quota/code failures).
    if (isExcludedNonTransientText(errorMessage)) {
      return { isTransient: false };
    }
    const errMatch = matchTransientErrorMessage(errorMessage);
    if (errMatch) {
      return errMatch;
    }
  }

  // Check strict provider banner in finalText even if errorMessage was empty or generic.
  const bannerMatch = detectProviderNetworkBannerInFinalText(finalText, input.provider);
  if (bannerMatch) {
    return bannerMatch;
  }

  // If errorMessage is missing or a generic exit wrapper (e.g. "agy exited with code 1"),
  // only inspect a short provider/runtime-formatted error in finalText (never test output or loopback failures).
  if (
    !input.interrupted &&
    finalText &&
    finalText.length <= 240 &&
    !finalText.includes("```") &&
    (!errorMessage || GENERIC_WRAPPER_ERROR_PATTERN.test(errorMessage)) &&
    PROVIDER_LIKE_ERROR_PREFIX_PATTERN.test(finalText)
  ) {
    const finalTextMatch = matchTransientErrorMessage(finalText);
    if (finalTextMatch) {
      return finalTextMatch;
    }
  }

  return { isTransient: false };
}

/**
 * Computes exponential backoff delay in ms for 1-indexed retry attempt `attempt`.
 */
export function computeNetworkBackoffMs(
  attempt: number,
  config: Pick<NetworkRecoveryConfig, "baseBackoffMs" | "maxBackoffMs"> = DEFAULT_NETWORK_RECOVERY_CONFIG,
): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const base = Math.max(0, config.baseBackoffMs);
  const max = Math.max(base, config.maxBackoffMs);
  const raw = base * 2 ** (safeAttempt - 1);
  if (!Number.isFinite(raw)) return max;
  return Math.min(max, Math.round(raw));
}

export function resolveNetworkRecoveryConfig(
  overrides?: Partial<NetworkRecoveryConfig>,
): NetworkRecoveryConfig {
  return {
    maxResumeAttempts:
      overrides?.maxResumeAttempts !== undefined
        ? Math.max(0, Math.floor(overrides.maxResumeAttempts))
        : DEFAULT_NETWORK_RECOVERY_CONFIG.maxResumeAttempts,
    baseBackoffMs:
      overrides?.baseBackoffMs !== undefined
        ? Math.max(0, overrides.baseBackoffMs)
        : DEFAULT_NETWORK_RECOVERY_CONFIG.baseBackoffMs,
    maxBackoffMs:
      overrides?.maxBackoffMs !== undefined
        ? Math.max(0, overrides.maxBackoffMs)
        : DEFAULT_NETWORK_RECOVERY_CONFIG.maxBackoffMs,
    offlinePollIntervalMs:
      overrides?.offlinePollIntervalMs !== undefined
        ? Math.max(1, overrides.offlinePollIntervalMs)
        : DEFAULT_NETWORK_RECOVERY_CONFIG.offlinePollIntervalMs,
    maxOfflineWaitMs:
      overrides?.maxOfflineWaitMs !== undefined
        ? Math.max(1, overrides.maxOfflineWaitMs)
        : DEFAULT_NETWORK_RECOVERY_CONFIG.maxOfflineWaitMs,
    probeTimeoutMs:
      overrides?.probeTimeoutMs !== undefined
        ? Math.max(50, overrides.probeTimeoutMs)
        : DEFAULT_NETWORK_RECOVERY_CONFIG.probeTimeoutMs,
    ...(overrides?.probeConnectivity ? { probeConnectivity: overrides.probeConnectivity } : {}),
  };
}

function getConnectivityProbeUrls(provider: AgentProvider): string[] {
  switch (provider) {
    case "agy":
      return [
        "https://generativelanguage.googleapis.com",
        "https://www.gstatic.com/generate_204",
      ];
    case "claude":
      return [
        "https://api.anthropic.com",
        "https://www.gstatic.com/generate_204",
      ];
    case "codex":
    default:
      return [
        "https://api.openai.com",
        "https://www.gstatic.com/generate_204",
      ];
  }
}

/**
 * Lightweight HTTPS reachability check. Returns true as soon as any probe endpoint responds
 * with an HTTP status (even 401/403/404, which proves DNS + TCP + TLS + HTTP succeeded).
 */
export async function probeNetworkConnectivity(
  provider: AgentProvider,
  options?: {
    timeoutMs?: number;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  },
): Promise<boolean> {
  if (options?.signal?.aborted) return false;
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== "function") return true;

  const timeoutMs = Math.max(50, options?.timeoutMs ?? DEFAULT_NETWORK_RECOVERY_CONFIG.probeTimeoutMs);
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  options?.signal?.addEventListener("abort", onParentAbort, { once: true });

  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();

  const urls = getConnectivityProbeUrls(provider);
  try {
    await Promise.any(
      urls.map(async (url) => {
        const res = await fetchFn(url, {
          method: "HEAD",
          redirect: "manual",
          signal: controller.signal,
        });
        // Cancel response body immediately to avoid keeping sockets open
        try {
          await res.body?.cancel();
        } catch {
          // ignore body cancel errors
        }
        return true;
      }),
    );
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
    options?.signal?.removeEventListener("abort", onParentAbort);
    // Abort any slower sibling probe once Promise.any settles
    if (!controller.signal.aborted) {
      controller.abort();
    }
  }
}

export function buildNetworkRecoverySessionResumePrompt(
  task: Pick<AgentTask, "worktreeBranch">,
  options: {
    attempt: number;
    maxAttempts: number;
    preferredLanguage?: PreferredLanguage;
  },
): string {
  if (options.preferredLanguage === "en") {
    const lines = [
      `Your previous turn was interrupted by a transient network error (auto-resume ${options.attempt}/${options.maxAttempts}).`,
      "Please check the current workspace and git state (`git status` / `git diff`), avoid overwriting or repeating already-completed work, and resume from where you left off until the task is complete and verified.",
    ];
    if (task.worktreeBranch) {
      lines.push(`Continue working in the isolated git worktree branch "${task.worktreeBranch}".`);
    }
    return lines.join("\n");
  }

  const lines = [
    `直前のネットワークエラーで中断した箇所から作業を再開してください（自動再開 ${options.attempt}/${options.maxAttempts}）。`,
    "現在のワークスペースや git の状態（`git status` / `git diff`）を確認し、完了済みの変更を上書き・重複させずに、残りの作業と検証を最後まで完了してください。",
  ];
  if (task.worktreeBranch) {
    lines.push(`引き続き git worktree ブランチ "${task.worktreeBranch}" 上で作業してください。`);
  }
  return lines.join("\n");
}

export function buildNetworkRecoveryFallbackPrompt(
  task: Pick<
    AgentTask,
    "title" | "summary" | "workerPrompt" | "lastWorkerPrompt" | "activities" | "worktreeBranch"
  >,
  options: {
    attempt: number;
    maxAttempts: number;
    preferredLanguage?: PreferredLanguage;
  },
): string {
  const originalPrompt = extractTaskPromptForRerun(task);
  const followUp = task.lastWorkerPrompt?.trim();
  const hasDistinctFollowUp = Boolean(followUp && followUp !== originalPrompt.trim());

  if (options.preferredLanguage === "en") {
    const header = [
      `[Auto-Resumed After Network Recovery (${options.attempt}/${options.maxAttempts})]`,
      "The previous worker turn was interrupted by a transient network error and the previous session could not be resumed.",
      "Inspect the current workspace and git state (`git status` / `git diff`) before editing so you do not overwrite completed work, and continue from where the task left off until finished and verified.",
    ];
    if (task.worktreeBranch) {
      header.push(`Working in isolated git worktree branch "${task.worktreeBranch}".`);
    }
    const sections = [header.join("\n"), `[Original Task Instructions]\n${originalPrompt}`];
    if (hasDistinctFollowUp) {
      sections.push(`[Latest Follow-up Instructions]\n${followUp}`);
    }
    return sections.join("\n\n");
  }

  const header = [
    `[ネットワーク復旧による自動再開 (${options.attempt}/${options.maxAttempts})]`,
    "直前のターンが一時的なネットワークエラーで中断し、既存セッションを復元できなかったため新規セッションで再開しました。",
    "編集前に現在のワークスペースや git の状態（`git status` / `git diff`）を確認し、完了済みの作業を上書き・重複させずに、中断した箇所から完了・検証まで進めてください。",
  ];
  if (task.worktreeBranch) {
    header.push(`作業ブランチ: "${task.worktreeBranch}"`);
  }
  const sections = [header.join("\n"), `[元のタスク指示]\n${originalPrompt}`];
  if (hasDistinctFollowUp) {
    sections.push(`[直近の追加指示]\n${followUp}`);
  }
  return sections.join("\n\n");
}
