import type { CredentialStorageBackend } from "./credentials.js";

const MAX_DOMAIN_LENGTH = 253;
const DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/**
 * Common two-label public suffixes that must never be accepted as a bare WebAuthn RP ID.
 * Prevents overly broad suffix matching (e.g. `co.jp` matching all `*.co.jp` origins).
 */
const DISALLOWED_PUBLIC_SUFFIXES: ReadonlySet<string> = new Set([
  "co.jp",
  "or.jp",
  "ne.jp",
  "ac.jp",
  "go.jp",
  "ed.jp",
  "gr.jp",
  "lg.jp",
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "me.uk",
  "com.au",
  "net.au",
  "org.au",
  "edu.au",
  "gov.au",
  "com.br",
  "org.br",
  "net.br",
  "gov.br",
  "com.cn",
  "net.cn",
  "org.cn",
  "gov.cn",
  "co.kr",
  "or.kr",
  "go.kr",
  "com.tw",
  "org.tw",
  "com.hk",
  "com.sg",
  "co.nz",
  "co.in",
  "co.za",
  "com.mx",
]);

/**
 * Metadata persisted in `credentials/passkeys.metadata.json`.
 * NEVER contains `privateKey`, raw `userHandle`, or encrypted ciphertexts.
 */
export interface PasskeyMetadata {
  id: string;
  /** Base64 credentialId from WebAuthn / CDP (public credential handle) */
  credentialId: string;
  /** Normalized Relying Party ID (lowercase domain, e.g. "github.com", "localhost") */
  rpId: string;
  /** Human-readable account identifier (`user.name`), empty string if absent */
  userName: string;
  /** Human-readable display name (`user.displayName`), empty string if absent */
  userDisplayName: string;
  /** SHA-256 hex digest of raw `userHandle` (used only for CTAP2 resident-key replacement deduplication) */
  userHandleHash?: string | null;
  isResidentCredential: boolean;
  signCount: number;
  backupEligibility: boolean;
  backupState: boolean;
  /** Scheme + host[:port] origin where the passkey was originally registered (no path/query) */
  origin: string | null;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
}

/**
 * Renderer & snapshot view of a stored passkey.
 * Strictly metadata + fixed-length mask — NEVER contains `privateKey`, raw `userHandle`, or ciphertext.
 */
export interface PasskeyView {
  id: string;
  /** Short non-sensitive display fingerprint derived from credentialId */
  credentialIdPreview: string;
  rpId: string;
  userName: string;
  userDisplayName: string;
  isResidentCredential: boolean;
  signCount: number;
  backupEligibility: boolean;
  backupState: boolean;
  origin: string | null;
  hasPrivateKey: boolean;
  /** Fixed-length mask (`••••••••`) when an encrypted private key is stored */
  maskedPrivateKey: string;
  storageBackend: CredentialStorageBackend;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
}

export interface PasskeyVaultStatus {
  encryptionAvailable: boolean;
  backend: CredentialStorageBackend;
  count: number;
  /** User preference for automatic virtual-authenticator WebAuthn response */
  autoRespondEnabled: boolean;
  /** Runtime effective state: true ONLY when `autoRespondEnabled && encryptionAvailable` */
  effectiveEnabled: boolean;
  warning: string | null;
}

export interface PasskeyVaultSnapshot {
  status: PasskeyVaultStatus;
  passkeys: PasskeyView[];
}

export type PasskeyErrorCode =
  | "encryption_unavailable"
  | "invalid_rp_id"
  | "rp_id_mismatch"
  | "insecure_origin"
  | "invalid_credential"
  | "not_found"
  | "decrypt_failed"
  | "storage_error";

export interface PasskeyDeleteResult {
  ok: boolean;
  deletedId?: string;
  deletedRpId?: string;
  error?: string;
}

export interface PasskeyToggleResult {
  ok: boolean;
  autoRespondEnabled: boolean;
  effectiveEnabled: boolean;
  error?: string;
}

export interface WebAuthnOriginCheck {
  secure: boolean;
  hostname: string | null;
  origin: string | null;
  reason: string | null;
}

export interface WebAuthnRpIdMatchResult {
  allowed: boolean;
  currentHost: string | null;
  normalizedRpId: string | null;
  origin: string | null;
  reason: string | null;
}

export function sanitizePasskeyDisplayText(raw: unknown, maxLength = 120): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\r\n\t]+/g, " ").trim().slice(0, maxLength);
}

/**
 * Returns a short, non-sensitive display fingerprint for a base64 credential ID.
 */
export function formatPasskeyCredentialIdPreview(credentialId: string): string {
  const cleaned = credentialId.trim();
  if (!cleaned) return "";
  if (cleaned.length <= 14) return cleaned;
  return `${cleaned.slice(0, 8)}…${cleaned.slice(-4)}`;
}

/**
 * Normalizes and validates a WebAuthn Relying Party ID (RP ID).
 * Per W3C WebAuthn spec, an RP ID must be a valid domain string (not an IP address,
 * not a URL with scheme/port/path, not a wildcard, and not a bare public suffix).
 */
export function normalizeRpId(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase().replace(/\.+$/, "");
  if (!s || s.length > MAX_DOMAIN_LENGTH) return null;
  if (/[\s/:*?#@[\]]/.test(s)) return null;
  if (IPV4_RE.test(s)) return null;

  if (s === "localhost") return "localhost";

  const labels = s.split(".");
  if (labels.length < 2) return null;
  if (labels.some((l) => l.length === 0 || !DOMAIN_LABEL_RE.test(l))) {
    return null;
  }
  if (DISALLOWED_PUBLIC_SUFFIXES.has(s)) {
    return null;
  }
  return s;
}

/**
 * Checks whether a browser page URL is a potentially trustworthy WebAuthn origin
 * (`https://...` or `http://localhost` / `http://*.localhost`).
 */
export function evaluateWebAuthnSecureOrigin(
  currentUrl: string | null | undefined,
): WebAuthnOriginCheck {
  const raw = typeof currentUrl === "string" ? currentUrl.trim() : "";
  if (!raw) {
    return {
      secure: false,
      hostname: null,
      origin: null,
      reason: "No active browser page URL.",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return {
      secure: false,
      hostname: null,
      origin: null,
      reason: "Active browser page URL is invalid.",
    };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (!hostname) {
    return {
      secure: false,
      hostname: null,
      origin: null,
      reason: `URL (${parsed.protocol}) has no valid hostname.`,
    };
  }

  // WebAuthn RP IDs must be valid domains (not IP literals)
  if (hostname.startsWith("[") || hostname.includes(":") || IPV4_RE.test(hostname)) {
    return {
      secure: false,
      hostname,
      origin: parsed.origin,
      reason: `IP address origins (${hostname}) are not valid WebAuthn RP IDs.`,
    };
  }

  const isLocalhost = hostname === "localhost" || hostname.endsWith(".localhost");
  if (parsed.protocol === "https:") {
    return {
      secure: true,
      hostname,
      origin: parsed.origin,
      reason: null,
    };
  }

  if (parsed.protocol === "http:" && isLocalhost) {
    return {
      secure: true,
      hostname,
      origin: parsed.origin,
      reason: null,
    };
  }

  return {
    secure: false,
    hostname,
    origin: parsed.protocol === "http:" ? parsed.origin : null,
    reason: `WebAuthn requires an https: or localhost origin (got ${parsed.protocol}//${hostname}).`,
  };
}

/**
 * Checks whether a page URL is permitted to use or register a passkey scoped to `rpId`.
 * Enforces W3C WebAuthn secure-origin and exact-or-subdomain suffix matching:
 * - `rpId = "github.com"` matches `https://github.com` and `https://gist.github.com`
 * - `rpId = "github.com"` rejects `https://evil-github.com`, `https://github.com.evil.com`, and `http://github.com`
 * - `rpId = "localhost"` matches `http://localhost:3000`, `https://localhost:8443`, `http://app.localhost:5173`
 */
export function doesUrlMatchRpId(
  currentUrl: string | null | undefined,
  rpId: string | null | undefined,
): WebAuthnRpIdMatchResult {
  const normalizedRpId = normalizeRpId(rpId);
  const originCheck = evaluateWebAuthnSecureOrigin(currentUrl);
  if (!normalizedRpId) {
    return {
      allowed: false,
      currentHost: originCheck.hostname,
      normalizedRpId: null,
      origin: originCheck.origin,
      reason: `Invalid WebAuthn RP ID: "${String(rpId ?? "").slice(0, 64)}".`,
    };
  }

  if (!originCheck.secure || !originCheck.hostname) {
    return {
      allowed: false,
      currentHost: originCheck.hostname,
      normalizedRpId,
      origin: originCheck.origin,
      reason: originCheck.reason ?? "Active origin is not a secure WebAuthn context.",
    };
  }

  const host = originCheck.hostname;
  const isMatch = host === normalizedRpId || host.endsWith(`.${normalizedRpId}`);
  if (!isMatch) {
    return {
      allowed: false,
      currentHost: host,
      normalizedRpId,
      origin: originCheck.origin,
      reason: `Active host "${host}" does not match passkey RP ID "${normalizedRpId}".`,
    };
  }

  return {
    allowed: true,
    currentHost: host,
    normalizedRpId,
    origin: originCheck.origin,
    reason: null,
  };
}
