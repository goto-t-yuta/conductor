import { parseCredentialKeyRole } from "./browser-autofill.js";
import {
  formatCredentialRef,
  normalizeAllowedDomainPattern,
  normalizeCredentialKey,
  normalizeCredentialLabel,
  validateCredentialKey,
} from "./credentials.js";

export type BrowserCredentialSavePromptMode = "create" | "update";

/**
 * Non-secret prompt state sent from Main -> Renderer when a new or changed
 * login credential is detected in the In-App Chromium Browser.
 *
 * Security invariant: NEVER contains the plaintext password.
 */
export interface BrowserCredentialSavePrompt {
  promptId: string;
  tabId: string;
  mode: BrowserCredentialSavePromptMode;
  /** Normalized allowed domain candidate (e.g. "github.com", "localhost:3000") */
  domain: string;
  /** Strict origin where the login form was submitted (e.g. "https://github.com") */
  origin: string;
  /** Sanitized page title for display label generation */
  pageTitle: string;
  /** Captured username/email (empty string for password-only login forms) */
  username: string;
  /** Fixed-length mask (`••••••••`) — never exposes characters or length */
  maskedPassword: string;
  /** Always true when a save/update prompt is active */
  hasPassword: boolean;
  /** Editable credential key base (e.g. "github" or "github-alice") */
  suggestedKeyBase: string;
  /** Auto-generated site display label (e.g. "GitHub") */
  suggestedLabel: string;
  /** Preview username key when username is non-empty (e.g. "github.username") */
  suggestedUsernameKey: string | null;
  /** Preview password key (e.g. "github.password") */
  suggestedPasswordKey: string;
  /** Populated in "update" mode when updating an existing password entry */
  existingPasswordCredentialId: string | null;
  existingPasswordKey: string | null;
  /** Populated in "update" mode when a paired username entry also exists */
  existingUsernameCredentialId: string | null;
  existingUsernameKey: string | null;
  createdAt: string;
}

export interface BrowserCredentialSaveInput {
  promptId: string;
  allowedDomains: string[] | string;
  username: string;
  keyBase: string;
  label?: string;
}

export type BrowserCredentialSaveErrorCode =
  | "not_found"
  | "encryption_unavailable"
  | "invalid_key"
  | "invalid_domain"
  | "duplicate_key"
  | "storage_error";

export interface BrowserCredentialSaveResult {
  ok: boolean;
  mode?: BrowserCredentialSavePromptMode;
  savedKeys?: string[];
  savedRefs?: string[];
  code?: BrowserCredentialSaveErrorCode;
  error?: string;
}

export interface BrowserCredentialRevealPasswordResult {
  ok: boolean;
  password?: string;
  error?: string;
}

export interface BrowserCredentialNeverSaveResult {
  ok: boolean;
  domain?: string;
  error?: string;
}

const MAX_KEY_LENGTH = 64;
const KEY_SUFFIX_RESERVE = ".username".length; // 9 chars (matches ".password")
const MAX_SITE_BASE_LENGTH = MAX_KEY_LENGTH - KEY_SUFFIX_RESERVE; // 55 chars

const TWO_PART_PUBLIC_SUFFIXES = new Set([
  "co.jp",
  "ne.jp",
  "or.jp",
  "go.jp",
  "ac.jp",
  "ed.jp",
  "gr.jp",
  "lg.jp",
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "com.au",
  "net.au",
  "org.au",
  "co.nz",
  "co.kr",
  "or.kr",
  "com.cn",
  "net.cn",
  "org.cn",
  "com.tw",
  "com.hk",
  "com.sg",
  "com.br",
  "com.mx",
  "co.in",
  "co.id",
  "co.za",
]);

const LOGIN_TITLE_NOISE_RE =
  /\s*(?:[-–—|·•:]\s*)?(?:sign\s*in|log\s*in|login|signin|sign\s*up|register|authentication|auth|ログイン|サインイン|認証|新規登録)\s*$/i;

function sanitizeSlugChars(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
}

function fitSlugWithSuffix(base: string, suffix: string, maxLen: number): string {
  const cleanBase = sanitizeSlugChars(base) || "site";
  const cleanSuffix = sanitizeSlugChars(suffix);
  if (!cleanSuffix) {
    return cleanBase.slice(0, maxLen).replace(/-+$/, "") || "site";
  }
  const available = Math.max(1, maxLen - cleanSuffix.length - 1);
  const clippedBase = cleanBase.slice(0, available).replace(/-+$/, "") || "site";
  return `${clippedBase}-${cleanSuffix}`;
}

/**
 * Extracts strict `origin`, normalized `host` (`host` or `host:port`), and `pathname`
 * from an `http:` or `https:` URL. Returns null for non-http(s) or invalid URLs.
 */
export function normalizeOriginForCredentialSave(
  rawUrl: string | null | undefined,
): { origin: string; host: string; pathname: string } | null {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, "");
    if (!hostname) return null;
    const host = parsed.port ? `${hostname}:${parsed.port}` : hostname;
    const normalizedDomain = normalizeAllowedDomainPattern(host);
    if (!normalizedDomain) return null;
    return {
      origin: `${parsed.protocol}//${host}`,
      host: normalizedDomain,
      pathname: parsed.pathname || "/",
    };
  } catch {
    return null;
  }
}

/**
 * Derives a clean site slug from a normalized domain or `host:port`
 * (matching Chrome CSV import key conventions: e.g. `github.com` -> `github`,
 * `app.example.co.jp` -> `app-example`, `localhost:3000` -> `localhost-3000`).
 */
export function deriveSiteSlugFromDomain(domain: string): string {
  const lower = domain.trim().toLowerCase();
  if (!lower) return "site";

  let hostPart = lower;
  let portPart = "";

  if (lower.startsWith("*.")) {
    hostPart = lower.slice(2);
  }
  if (hostPart.startsWith("[")) {
    const closeIdx = hostPart.indexOf("]");
    if (closeIdx !== -1) {
      const rest = hostPart.slice(closeIdx + 1);
      hostPart = hostPart.slice(1, closeIdx);
      if (rest.startsWith(":")) {
        portPart = rest.slice(1);
      }
    }
  } else {
    const colonIdx = hostPart.lastIndexOf(":");
    if (colonIdx !== -1 && /^\d{1,5}$/.test(hostPart.slice(colonIdx + 1))) {
      portPart = hostPart.slice(colonIdx + 1);
      hostPart = hostPart.slice(0, colonIdx);
    }
  }

  const isIpOrLocalhost =
    hostPart === "localhost" ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostPart) ||
    hostPart.includes(":");

  let coreHost = hostPart;
  if (!isIpOrLocalhost) {
    const labels = hostPart.split(".").filter(Boolean);
    if (labels.length >= 3 && labels[0] === "www") {
      labels.shift();
    }
    if (labels.length >= 3) {
      const lastTwo = `${labels[labels.length - 2]}.${labels[labels.length - 1]}`;
      if (TWO_PART_PUBLIC_SUFFIXES.has(lastTwo)) {
        labels.splice(-2, 2);
      } else {
        labels.pop();
      }
    } else if (labels.length === 2) {
      labels.pop();
    }
    coreHost = labels.join("-");
  }

  const combined = portPart ? `${coreHost}-${portPart}` : coreHost;
  return sanitizeSlugChars(combined).slice(0, MAX_SITE_BASE_LENGTH).replace(/-+$/, "") || "site";
}

export function deriveUsernameSlug(username: string): string {
  const trimmed = username.trim().toLowerCase();
  if (!trimmed) return "";
  const atIdx = trimmed.indexOf("@");
  const localPart = atIdx > 0 ? trimmed.slice(0, atIdx) : trimmed;
  return sanitizeSlugChars(localPart).slice(0, 16).replace(/-+$/, "");
}

/**
 * Generates a clean display label from the page title and domain
 * (e.g. `"Sign in to GitHub · GitHub"` -> `"GitHub"` or domain fallback).
 */
export function deriveSiteDisplayLabel(pageTitle: string, domain: string): string {
  const cleanedTitle = pageTitle
    .replace(/\s+/g, " ")
    .trim()
    .replace(LOGIN_TITLE_NOISE_RE, "")
    .trim();
  if (cleanedTitle && cleanedTitle.length >= 2 && cleanedTitle.length <= 48) {
    return normalizeCredentialLabel(cleanedTitle);
  }
  return normalizeCredentialLabel(domain || "Site");
}

export type ResolvedCredentialSaveKeys =
  | {
      ok: true;
      keyBase: string;
      usernameKey: string | null;
      passwordKey: string;
      refs: string[];
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Resolves a user-editable key base (e.g. `github` or `github-work`) into validated
 * `.username` + `.password` credential keys compatible with `BrowserAutofillManager`.
 * If the user enters an explicit `.password` / `.username` suffix, it is normalized cleanly.
 */
export function resolveCredentialSaveKeys(
  rawKeyBase: string,
  hasUsername: boolean,
): ResolvedCredentialSaveKeys {
  const normalized = normalizeCredentialKey(rawKeyBase);
  if (!normalized) {
    return { ok: false, error: "Credential key name is required." };
  }

  const parsed = parseCredentialKeyRole(normalized);
  let base = normalized;
  if (parsed.base && (parsed.role === "password" || parsed.role === "username")) {
    base = parsed.base;
  }

  const baseCheck = validateCredentialKey(base);
  if (!baseCheck.ok) {
    return { ok: false, error: baseCheck.error };
  }

  const passwordKey =
    !hasUsername && parsed.role === "password" && parsed.base
      ? normalized
      : `${baseCheck.key}.password`;
  const usernameKey = hasUsername ? `${baseCheck.key}.username` : null;

  const passValid = validateCredentialKey(passwordKey);
  if (!passValid.ok) {
    return { ok: false, error: passValid.error };
  }
  if (usernameKey) {
    const userValid = validateCredentialKey(usernameKey);
    if (!userValid.ok) {
      return { ok: false, error: userValid.error };
    }
  }

  const refs = [
    ...(usernameKey ? [formatCredentialRef(usernameKey)] : []),
    formatCredentialRef(passValid.key),
  ];

  return {
    ok: true,
    keyBase: baseCheck.key,
    usernameKey,
    passwordKey: passValid.key,
    refs,
  };
}

/**
 * Generates deterministic, collision-free key names for a newly captured site login.
 */
export function suggestCredentialSaveKeys(params: {
  domain: string;
  username: string;
  existingKeys: ReadonlySet<string>;
}): {
  keyBase: string;
  usernameKey: string | null;
  passwordKey: string;
} {
  const hasUsername = params.username.trim().length > 0;
  const siteSlug = deriveSiteSlugFromDomain(params.domain);
  const existing = params.existingKeys;

  const collides = (slug: string): boolean => {
    if (existing.has(`${slug}.password`) || existing.has(slug)) return true;
    if (hasUsername && existing.has(`${slug}.username`)) return true;
    return false;
  };

  let candidateSlug = siteSlug;
  if (collides(candidateSlug)) {
    const userSlug = deriveUsernameSlug(params.username);
    if (userSlug) {
      candidateSlug = fitSlugWithSuffix(siteSlug, userSlug, MAX_SITE_BASE_LENGTH);
    }
  }

  if (collides(candidateSlug)) {
    let counter = 2;
    while (counter < 10_000) {
      const numbered = fitSlugWithSuffix(candidateSlug, String(counter), MAX_SITE_BASE_LENGTH);
      if (!collides(numbered)) {
        candidateSlug = numbered;
        break;
      }
      counter += 1;
    }
  }

  const resolved = resolveCredentialSaveKeys(candidateSlug, hasUsername);
  if (resolved.ok) {
    return {
      keyBase: resolved.keyBase,
      usernameKey: resolved.usernameKey,
      passwordKey: resolved.passwordKey,
    };
  }

  return {
    keyBase: "site",
    usernameKey: hasUsername ? "site.username" : null,
    passwordKey: "site.password",
  };
}
