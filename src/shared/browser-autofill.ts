import {
  evaluateCredentialDomainAccess,
  formatCredentialRef,
  normalizeCredentialKey,
  type CredentialView,
  type DomainMatchResult,
} from "./credentials.js";

export type BrowserAutofillCandidateKind = "pair" | "username" | "password" | "single";

export type BrowserAutofillFocusedFieldKind = "none" | "username" | "password" | "other";

export type BrowserAutofillFillMode = "auto" | "pair" | "username" | "password" | "focused";

export type CredentialKeyFieldRole = "username" | "password" | null;

/**
 * Metadata-only credential suggestion eligible for manual browser autofill on a
 * specific page URL.
 *
 * Security invariant: NEVER contains decrypted usernames, passwords, or ciphertexts.
 */
export interface BrowserAutofillCandidate {
  /** Stable metadata-derived identifier for UI rendering & tracking */
  id: string;
  kind: BrowserAutofillCandidateKind;
  /** Clean display title (e.g. "GitHub" for paired github.username + github.password) */
  title: string;
  /** Safe non-secret hint (account hint from metadata memo, or key reference summary) */
  subtitle: string;
  /** Non-secret account hint parsed from metadata memo (e.g. "Account: alice@example.com") */
  accountHint: string | null;
  /** Normalized allowedDomains patterns that matched the current page URL */
  matchedDomains: string[];
  /** Reference key for username/email field (null when unavailable) */
  usernameKey: string | null;
  /** Reference key for password field (null when unavailable) */
  passwordKey: string | null;
  /** Reference key for standalone generic credential (null for pair/typed roles) */
  singleKey: string | null;
  /** Canonical `secret://...` metadata references covered by this candidate */
  refs: string[];
  /** Latest ISO update timestamp across underlying credential metadata */
  updatedAt: string;
}

export interface BrowserAutofillRequest {
  usernameKey?: string | null;
  passwordKey?: string | null;
  credentialKey?: string | null;
  mode?: BrowserAutofillFillMode;
}

export type BrowserAutofillErrorCode =
  | "no_active_page"
  | "store_unavailable"
  | "encryption_unavailable"
  | "domain_not_allowed"
  | "not_found"
  | "no_target_field"
  | "inject_failed";

export interface BrowserAutofillResult {
  ok: boolean;
  filledFields: Array<"username" | "password" | "focused">;
  /** Masked `secret://...` references filled (NEVER raw values) */
  filledRefs: string[];
  code?: BrowserAutofillErrorCode;
  error?: string;
}

export interface BrowserAutofillPageState {
  tabId: string;
  url: string;
  host: string | null;
  hasLoginForm: boolean;
  focusedFieldKind: BrowserAutofillFocusedFieldKind;
  candidateCount: number;
}

export interface LoginInputDescriptor {
  tagName?: string | null;
  type?: string | null;
  name?: string | null;
  id?: string | null;
  autocomplete?: string | null;
  placeholder?: string | null;
  ariaLabel?: string | null;
  labelText?: string | null;
  role?: string | null;
  disabled?: boolean;
  readOnly?: boolean;
  /** True when the input resides in a form/container that also has a visible password input */
  hasNearbyPasswordInput?: boolean;
  /** True when this input is the nearest visible non-password text field before a password input */
  isPrecedingPasswordInput?: boolean;
}

const USERNAME_SUFFIXES = [
  "username",
  "user_name",
  "user-name",
  "login_id",
  "login-id",
  "userid",
  "user_id",
  "user-id",
  "email",
  "mail",
  "user",
  "login",
  "account",
  "id",
] as const;

const PASSWORD_SUFFIXES = ["password", "passwd", "pass", "pwd"] as const;

const BARE_USERNAME_KEYS = new Set<string>([
  "username",
  "user_name",
  "user-name",
  "login_id",
  "login-id",
  "userid",
  "user_id",
  "user-id",
  "email",
  "mail",
  "user",
  "login",
  "account",
]);

const BARE_PASSWORD_KEYS = new Set<string>(["password", "passwd", "pass", "pwd"]);

const USERNAME_SUFFIX_RE = new RegExp(
  `^(.+?)([._-])(${USERNAME_SUFFIXES.join("|")})$`,
  "i",
);

const PASSWORD_SUFFIX_RE = new RegExp(
  `^(.+?)([._-])(${PASSWORD_SUFFIXES.join("|")})$`,
  "i",
);

const TRAILING_LABEL_ROLE_RE =
  /\s*(?:\((?:username|user\s*name|user|email|e-mail|mail|login(?:\s*id)?|account|id|password|passwd|pass|pwd|ユーザー名|ユーザ名|メール(?:アドレス)?|ログインid|パスワード)\)|[-–—]\s*(?:username|user|email|login(?:\s*id)?|password|pass|ユーザー名|パスワード))\s*$/i;

const ACCOUNT_MEMO_RE = /^account\s*:\s*([^/\r\n]+)/i;

const ELIGIBLE_LOGIN_INPUT_TYPES = new Set(["", "text", "email", "password", "tel"]);

const EXCLUDED_FIELD_HINT_RE =
  /(?:^|[^a-z0-9])(search|query|filter|keyword|otp|totp|2fa|mfa|pin|captcha|verification|verify|passcode|token|coupon|promo|voucher|comment|message|subject|title|address|zip|postal|city|country|card|cvv|cvc)(?:$|[^a-z0-9])|検索|絞り込|認証コード|確認コード|ワンタイム|クーポン|郵便番号|住所|カード番号/i;

const USERNAME_FIELD_HINT_RE =
  /(?:^|[^a-z0-9])(user(?:name|_?name|-?name|id|_?id|-?id)?|e?-?mail|login(?:_?id|-?id)?|sign-?in|account|acct|identifier|handle|member(?:_?id|-?id)?|uid)(?:$|[^a-z0-9])|ユーザー|ユーザ|メール|ログイン|アカウント|社員番号|会員番号|会員id/i;

const PASSWORD_FIELD_HINT_RE =
  /(?:^|[^a-z0-9])(pass(?:word|wd)?|pwd)(?:$|[^a-z0-9])|パスワード|暗証番号/i;

/**
 * Extracts a normalized display host (`host` or `host:port`) from an `http:` or `https:` URL.
 * Returns null for invalid or non-http(s) URLs.
 */
export function extractAutofillHost(rawUrl: string | null | undefined): string | null {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, "");
    if (!hostname) return null;
    return parsed.port ? `${hostname}:${parsed.port}` : hostname;
  } catch {
    return null;
  }
}

/**
 * Strict domain authorization check for browser autofill suggestion and injection.
 *
 * Security invariants:
 * - REQUIRES non-empty `allowedDomains` (unrestricted credentials with `allowedDomains: []`
 *   are NEVER suggested or auto-injected into arbitrary pages).
 * - Enforces exact host, subdomain wildcard (`*.example.com`), port (`localhost:3000`),
 *   and `http:` / `https:` protocol matching via `evaluateCredentialDomainAccess`.
 */
export function evaluateStrictAutofillDomainAccess(
  allowedDomains: readonly string[],
  currentUrl: string | null | undefined,
): DomainMatchResult {
  const host = extractAutofillHost(currentUrl);
  if (!Array.isArray(allowedDomains) || allowedDomains.length === 0) {
    return {
      allowed: false,
      currentHost: host,
      matchedPattern: null,
      reason: "Credential has no allowedDomains configured; browser autofill requires explicit allowed_domains.",
    };
  }
  return evaluateCredentialDomainAccess(allowedDomains, currentUrl);
}

export interface ParsedCredentialKeyRole {
  base: string;
  separator: "." | "-" | "_" | "";
  role: CredentialKeyFieldRole;
}

/**
 * Parses a normalized credential key into `(base, separator, role)` for deterministic
 * username + password pairing (e.g. `github.username` + `github.password`).
 */
export function parseCredentialKeyRole(rawKey: string): ParsedCredentialKeyRole {
  const key = normalizeCredentialKey(rawKey);
  if (!key) {
    return { base: "", separator: "", role: null };
  }

  const passMatch = PASSWORD_SUFFIX_RE.exec(key);
  if (passMatch) {
    return {
      base: passMatch[1]!,
      separator: passMatch[2] as "." | "-" | "_",
      role: "password",
    };
  }

  const userMatch = USERNAME_SUFFIX_RE.exec(key);
  if (userMatch) {
    return {
      base: userMatch[1]!,
      separator: userMatch[2] as "." | "-" | "_",
      role: "username",
    };
  }

  if (BARE_PASSWORD_KEYS.has(key)) {
    return { base: "", separator: "", role: "password" };
  }
  if (BARE_USERNAME_KEYS.has(key)) {
    return { base: "", separator: "", role: "username" };
  }

  return { base: key, separator: "", role: null };
}

/**
 * Removes trailing role qualifiers like `(Username)` or `(Password)` from display labels
 * so paired entries present a single clean site title (e.g. `"GitHub"`).
 */
export function stripCredentialRoleFromLabel(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return "";
  const stripped = trimmed.replace(TRAILING_LABEL_ROLE_RE, "").trim();
  return stripped || trimmed;
}

/**
 * Extracts a safe, non-secret account hint (e.g. `alice@example.com`) from Chrome CSV
 * metadata memo (`Account: alice@example.com / ...`).
 */
export function extractAccountHintFromMemo(memo: string | null | undefined): string | null {
  if (typeof memo !== "string") return null;
  const trimmed = memo.trim();
  if (!trimmed) return null;
  const match = ACCOUNT_MEMO_RE.exec(trimmed);
  const hint = match?.[1]?.trim() ?? "";
  return hint ? hint.slice(0, 80) : null;
}

/**
 * Classifies an HTML input descriptor into `"password"`, `"username"`, `"other"`, or `"none"`
 * (ineligible for login autofill).
 */
export function classifyLoginInputDescriptor(
  desc: LoginInputDescriptor | null | undefined,
): BrowserAutofillFocusedFieldKind {
  if (!desc) return "none";
  const tag = (desc.tagName ?? "input").toLowerCase();
  if (tag !== "input") return "none";
  if (desc.disabled || desc.readOnly) return "none";

  const type = (desc.type ?? "").trim().toLowerCase();
  if (!ELIGIBLE_LOGIN_INPUT_TYPES.has(type)) {
    return "none";
  }

  const autocomplete = (desc.autocomplete ?? "").trim().toLowerCase();
  const acTokens = autocomplete ? autocomplete.split(/\s+/).filter(Boolean) : [];
  if (acTokens.includes("one-time-code")) {
    return "none";
  }

  if (type === "password" || acTokens.includes("current-password")) {
    return "password";
  }

  const role = (desc.role ?? "").trim().toLowerCase();
  if (role === "searchbox") {
    return "other";
  }

  if (acTokens.includes("username") || acTokens.includes("email") || type === "email") {
    return "username";
  }

  const combinedHints = [
    desc.name ?? "",
    desc.id ?? "",
    desc.placeholder ?? "",
    desc.ariaLabel ?? "",
    desc.labelText ?? "",
  ]
    .join(" ")
    .trim();

  if (combinedHints && EXCLUDED_FIELD_HINT_RE.test(combinedHints)) {
    return "other";
  }

  if (combinedHints && PASSWORD_FIELD_HINT_RE.test(combinedHints)) {
    return "password";
  }

  if (combinedHints && USERNAME_FIELD_HINT_RE.test(combinedHints)) {
    return "username";
  }

  if (desc.isPrecedingPasswordInput && (type === "" || type === "text" || type === "tel")) {
    return "username";
  }

  return "other";
}

interface MatchedCredentialItem {
  cred: CredentialView;
  matchedPattern: string;
  parsed: ParsedCredentialKeyRole;
  originalIndex: number;
}

function pickLatestIso(a: string, b: string): string {
  return a >= b ? a : b;
}

function dedupeStrings(values: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of values) {
    if (v && !seen.has(v)) {
      seen.add(v);
      out.push(v);
    }
  }
  return out;
}

function candidateSortRank(
  kind: BrowserAutofillCandidateKind,
  focusedFieldKind: BrowserAutofillFocusedFieldKind,
): number {
  if (kind === "pair") return 0;
  if (focusedFieldKind === "password") {
    if (kind === "password") return 1;
    if (kind === "single") return 2;
    return 3;
  }
  if (focusedFieldKind === "username") {
    if (kind === "username") return 1;
    if (kind === "single") return 2;
    return 3;
  }
  if (kind === "password" || kind === "username") return 1;
  return 2;
}

/**
 * Filters `credentials` strictly by `allowedDomains` matching `currentUrl` (excluding
 * unrestricted or secret-less entries), pairs matching username + password keys
 * (e.g. `github.username` + `github.password`), and returns deterministic metadata-only
 * autofill candidates.
 */
export function buildBrowserAutofillCandidates(
  credentials: readonly CredentialView[],
  currentUrl: string | null | undefined,
  options?: { focusedFieldKind?: BrowserAutofillFocusedFieldKind },
): BrowserAutofillCandidate[] {
  if (!Array.isArray(credentials) || credentials.length === 0) {
    return [];
  }
  if (!extractAutofillHost(currentUrl)) {
    return [];
  }

  const matched: MatchedCredentialItem[] = [];
  for (let i = 0; i < credentials.length; i += 1) {
    const cred = credentials[i]!;
    if (!cred.hasSecret) continue;
    const access = evaluateStrictAutofillDomainAccess(cred.allowedDomains, currentUrl);
    if (!access.allowed || !access.matchedPattern) continue;
    matched.push({
      cred,
      matchedPattern: access.matchedPattern,
      parsed: parseCredentialKeyRole(cred.key),
      originalIndex: i,
    });
  }

  if (matched.length === 0) {
    return [];
  }

  const consumedIds = new Set<string>();
  const rawCandidates: Array<{ candidate: BrowserAutofillCandidate; order: number }> = [];

  const createPairCandidate = (
    userItem: MatchedCredentialItem,
    passItem: MatchedCredentialItem,
  ): void => {
    consumedIds.add(userItem.cred.id);
    consumedIds.add(passItem.cred.id);

    const userTitle = stripCredentialRoleFromLabel(userItem.cred.label);
    const passTitle = stripCredentialRoleFromLabel(passItem.cred.label);
    const title = userTitle || passTitle || userItem.parsed.base || userItem.cred.key;
    const accountHint =
      extractAccountHintFromMemo(passItem.cred.memo) ??
      extractAccountHintFromMemo(userItem.cred.memo);
    const subtitle = accountHint || `${userItem.cred.key} + ${passItem.cred.key}`;
    const matchedDomains = dedupeStrings([
      userItem.matchedPattern,
      passItem.matchedPattern,
    ]);

    rawCandidates.push({
      order: Math.min(userItem.originalIndex, passItem.originalIndex),
      candidate: {
        id: `pair:${userItem.cred.key}:${passItem.cred.key}`,
        kind: "pair",
        title,
        subtitle,
        accountHint,
        matchedDomains,
        usernameKey: userItem.cred.key,
        passwordKey: passItem.cred.key,
        singleKey: null,
        refs: [
          formatCredentialRef(userItem.cred.key),
          formatCredentialRef(passItem.cred.key),
        ],
        updatedAt: pickLatestIso(userItem.cred.updatedAt, passItem.cred.updatedAt),
      },
    });
  };

  // Pass 1: exact (base, separator) match for non-empty base (e.g. github.username + github.password)
  const usersByBaseSep = new Map<string, MatchedCredentialItem[]>();
  const passesByBaseSep = new Map<string, MatchedCredentialItem[]>();

  for (const item of matched) {
    if (!item.parsed.base || !item.parsed.separator || !item.parsed.role) continue;
    const bucketKey = `${item.parsed.base}\0${item.parsed.separator}`;
    const targetMap = item.parsed.role === "username" ? usersByBaseSep : passesByBaseSep;
    const list = targetMap.get(bucketKey) ?? [];
    list.push(item);
    targetMap.set(bucketKey, list);
  }

  for (const [bucketKey, users] of usersByBaseSep.entries()) {
    const passes = passesByBaseSep.get(bucketKey);
    if (!passes || passes.length === 0) continue;
    if (users.length === 1 && passes.length === 1) {
      createPairCandidate(users[0]!, passes[0]!);
    } else {
      // Deterministic 1:1 pairing when multiple suffixes share exact base+sep (prefer `.username` with `.password`)
      const pairCount = Math.min(users.length, passes.length);
      for (let i = 0; i < pairCount; i += 1) {
        createPairCandidate(users[i]!, passes[i]!);
      }
    }
  }

  // Pass 2: unambiguous cross-separator same-base match (e.g. github.username + github-password)
  const remUsersByBase = new Map<string, MatchedCredentialItem[]>();
  const remPassesByBase = new Map<string, MatchedCredentialItem[]>();
  for (const item of matched) {
    if (consumedIds.has(item.cred.id)) continue;
    if (!item.parsed.base || !item.parsed.role) continue;
    const targetMap = item.parsed.role === "username" ? remUsersByBase : remPassesByBase;
    const list = targetMap.get(item.parsed.base) ?? [];
    list.push(item);
    targetMap.set(item.parsed.base, list);
  }
  for (const [base, users] of remUsersByBase.entries()) {
    const passes = remPassesByBase.get(base);
    if (users.length === 1 && passes && passes.length === 1) {
      createPairCandidate(users[0]!, passes[0]!);
    }
  }

  // Pass 3: unambiguous bare keys (e.g. literal `username` + `password` scoped to same domain)
  const bareUsers = matched.filter(
    (item) => !consumedIds.has(item.cred.id) && !item.parsed.base && item.parsed.role === "username",
  );
  const barePasses = matched.filter(
    (item) => !consumedIds.has(item.cred.id) && !item.parsed.base && item.parsed.role === "password",
  );
  if (bareUsers.length === 1 && barePasses.length === 1) {
    createPairCandidate(bareUsers[0]!, barePasses[0]!);
  }

  // Pass 4: remaining unpaired credentials as standalone candidates
  for (const item of matched) {
    if (consumedIds.has(item.cred.id)) continue;
    const role = item.parsed.role;
    const kind: BrowserAutofillCandidateKind =
      role === "username" ? "username" : role === "password" ? "password" : "single";
    const accountHint = extractAccountHintFromMemo(item.cred.memo);
    const subtitle = accountHint || item.cred.ref;

    rawCandidates.push({
      order: item.originalIndex,
      candidate: {
        id: `single:${item.cred.key}`,
        kind,
        title: item.cred.label,
        subtitle,
        accountHint,
        matchedDomains: [item.matchedPattern],
        usernameKey: kind === "username" ? item.cred.key : null,
        passwordKey: kind === "password" ? item.cred.key : null,
        singleKey: kind === "single" ? item.cred.key : null,
        refs: [item.cred.ref],
        updatedAt: item.cred.updatedAt,
      },
    });
  }

  const focusedFieldKind = options?.focusedFieldKind ?? "none";
  rawCandidates.sort((a, b) => {
    const rankDiff =
      candidateSortRank(a.candidate.kind, focusedFieldKind) -
      candidateSortRank(b.candidate.kind, focusedFieldKind);
    if (rankDiff !== 0) return rankDiff;
    return a.order - b.order;
  });

  return rawCandidates.map((entry) => entry.candidate);
}
