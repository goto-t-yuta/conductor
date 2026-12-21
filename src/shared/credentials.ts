export const CREDENTIAL_SECRET_PREFIX = "secret://";
export const MASKED_CREDENTIAL_VALUE = "••••••••";

const CREDENTIAL_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SECRET_REF_SCHEME_RE = /^secret:\/\//i;
const MAX_ALLOWED_DOMAINS = 32;
const MAX_LABEL_LENGTH = 80;
const MAX_MEMO_LENGTH = 300;

export type CredentialStorageBackend = "keychain" | "os_safe_storage" | "unavailable" | "custom";

export interface CredentialMetadata {
  id: string;
  key: string;
  label: string;
  allowedDomains: string[];
  memo: string;
  createdAt: string;
  updatedAt: string;
}

export interface CredentialView extends CredentialMetadata {
  /** Canonical reference key string (`secret://<key>`) */
  ref: string;
  /** Fixed-length mask (`••••••••`) — never exposes characters or length */
  maskedValue: string;
  /** True when an encrypted secret payload is stored for this entry */
  hasSecret: boolean;
  /** Encryption backend label */
  storageBackend: CredentialStorageBackend;
}

export interface CredentialVaultStatus {
  encryptionAvailable: boolean;
  backend: CredentialStorageBackend;
  count: number;
  warning: string | null;
}

export interface CredentialVaultSnapshot {
  status: CredentialVaultStatus;
  credentials: CredentialView[];
  /** Normalized domains where the user chose "Never save passwords for this site". */
  neverSaveDomains?: string[];
}

export interface CredentialUpsertInput {
  id?: string;
  key: string;
  label: string;
  /** Raw secret value: required on create; optional/empty on edit to keep existing secret */
  secret?: string;
  allowedDomains?: string[] | string;
  memo?: string;
}

export type CredentialErrorCode =
  | "encryption_unavailable"
  | "invalid_key"
  | "duplicate_key"
  | "missing_secret"
  | "missing_label"
  | "invalid_domain"
  | "not_found"
  | "domain_not_allowed"
  | "invalid_ref"
  | "decrypt_failed"
  | "storage_error";

export interface CredentialMutationResult {
  ok: boolean;
  credential?: CredentialView;
  error?: string;
  code?: CredentialErrorCode;
}

export interface CredentialDeleteResult {
  ok: boolean;
  deletedId?: string;
  deletedKey?: string;
  error?: string;
}

export type CredentialAuditAction =
  | "create"
  | "update"
  | "delete"
  | "import"
  | "list"
  | "inject_allowed"
  | "inject_denied"
  | "passkey_register"
  | "passkey_register_denied"
  | "passkey_assert"
  | "passkey_assert_denied"
  | "passkey_load_for_origin"
  | "passkey_delete"
  | "passkey_list"
  | "passkey_auto_respond_toggle"
  | "never_save_add"
  | "never_save_remove";

export interface CredentialAuditEntry {
  timestamp: string;
  action: CredentialAuditAction;
  credentialId?: string | null;
  passkeyId?: string | null;
  rpId?: string | null;
  key?: string | null;
  ref?: string | null;
  targetHost?: string | null;
  targetSelector?: string | null;
  allowed?: boolean;
  reason?: string | null;
  secretChanged?: boolean;
}

export interface ParsedSecretReference {
  key: string;
  ref: string;
}

export interface DomainMatchResult {
  allowed: boolean;
  currentHost: string | null;
  matchedPattern: string | null;
  reason: string | null;
}

export type CredentialImportConflictStrategy = "skip" | "overwrite";

export interface ChromeCsvPreviewEntry {
  rowId: string;
  rowNumber: number;
  name: string;
  /** Sanitized URL with any embedded userinfo stripped */
  url: string;
  /** Extracted primary hostname or host:port (empty string if unavailable) */
  hostname: string;
  /** Normalized allowedDomains extracted from URL hostname */
  allowedDomains: string[];
  /** Username from CSV (empty string if omitted) */
  username: string;
  /** True when the CSV row contains a non-empty password */
  hasPassword: boolean;
  /** Fixed-length mask (`••••••••`) when hasPassword is true, otherwise "" */
  maskedPassword: string;
  /** Truncated note text (never contains password) */
  note: string;
  /** Auto-generated credential key for username (null when username is empty) */
  usernameKey: string | null;
  /** Auto-generated credential key for password (null when password is empty) */
  passwordKey: string | null;
  /** True when usernameKey already exists in CredentialStore */
  usernameConflict: boolean;
  /** True when passwordKey already exists in CredentialStore */
  passwordConflict: boolean;
  /** True when either usernameKey or passwordKey conflicts with an existing key */
  hasConflict: boolean;
}

export interface ChromeCsvPreviewInput {
  /** Preferred local file path (Electron reads & parses directly in Main without sending plaintext to renderer) */
  filePath?: string;
  /** Optional raw CSV text fallback (parsed in Main and never echoed back) */
  csvText?: string;
  /** Optional display file name */
  fileName?: string;
}

export interface ChromeCsvPreviewResult {
  ok: boolean;
  canceled?: boolean;
  sessionId?: string;
  sourceFileName?: string;
  totalRows?: number;
  skippedRowCount?: number;
  malformedRowCount?: number;
  warnings?: string[];
  entries?: ChromeCsvPreviewEntry[];
  error?: string;
}

export interface ChromeCsvCommitInput {
  sessionId: string;
  selectedRowIds: string[];
  conflictStrategy: CredentialImportConflictStrategy;
}

export interface CredentialBulkImportItem {
  key: string;
  label: string;
  secret: string;
  allowedDomains?: string[] | string;
  memo?: string;
}

export interface CredentialBulkImportItemError {
  key: string;
  code: CredentialErrorCode;
  error: string;
}

export interface CredentialBulkImportResult {
  ok: boolean;
  code?: CredentialErrorCode;
  error?: string;
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  failedCount: number;
  importedKeys: string[];
  updatedKeys: string[];
  skippedKeys: string[];
  errors: CredentialBulkImportItemError[];
}

export interface ChromeCsvCommitResult extends CredentialBulkImportResult {
  selectedSiteCount: number;
  vault?: CredentialVaultSnapshot;
}

export interface ChromeCsvSelectionSummary {
  selectedSites: number;
  credentialCount: number;
  conflictKeyCount: number;
  conflictSiteCount: number;
}

export type CredentialDomainFilter = "all" | "restricted" | "unrestricted";

export interface CredentialVaultSummary {
  total: number;
  restrictedCount: number;
  unrestrictedCount: number;
  uniqueDomainCount: number;
}

/**
 * Always returns a fixed-length mask so neither characters nor secret length leak.
 */
export function maskCredentialValue(secret?: string | null): string {
  if (typeof secret === "string" && secret.length === 0) return "";
  return MASKED_CREDENTIAL_VALUE;
}

/**
 * Scrubs any occurrences of known raw secret values from an arbitrary string
 * (logs, error messages, diagnostics) before emitting or persisting it.
 */
export function scrubRawSecretsFromText(
  text: string,
  rawSecrets: Iterable<string | null | undefined>,
): string {
  if (!text) return text;
  let scrubbed = text;
  for (const secret of rawSecrets) {
    if (typeof secret !== "string" || secret.length === 0) continue;
    if (scrubbed.includes(secret)) {
      scrubbed = scrubbed.split(secret).join(MASKED_CREDENTIAL_VALUE);
    }
  }
  return scrubbed;
}

/**
 * Normalizes a credential reference key by trimming whitespace, stripping any
 * leading `secret://` prefix, and lowercasing.
 */
export function normalizeCredentialKey(raw: string): string {
  const trimmed = raw.trim();
  const withoutScheme = SECRET_REF_SCHEME_RE.test(trimmed)
    ? trimmed.slice(CREDENTIAL_SECRET_PREFIX.length).trim()
    : trimmed;
  return withoutScheme.toLowerCase();
}

/**
 * Suggests a valid credential key slug from a human-readable display label.
 */
export function suggestCredentialKeyFromLabel(label: string): string {
  const ascii = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/[-_.]+$/, "")
    .slice(0, 64);
  return ascii;
}

export function validateCredentialKey(
  raw: string,
): { ok: true; key: string } | { ok: false; error: string } {
  const key = normalizeCredentialKey(raw);
  if (!key) {
    return { ok: false, error: "Credential reference key is required." };
  }
  if (key.includes("..")) {
    return { ok: false, error: "Credential key must not contain '..'." };
  }
  if (!CREDENTIAL_KEY_RE.test(key)) {
    return {
      ok: false,
      error:
        "Credential key must be 1-64 characters of lowercase letters, digits, '.', '_', or '-', starting with a letter or digit.",
    };
  }
  return { ok: true, key };
}

export function formatCredentialRef(key: string): string {
  return `${CREDENTIAL_SECRET_PREFIX}${normalizeCredentialKey(key)}`;
}

/**
 * Returns true if the input appears to be a `secret://...` credential reference.
 */
export function isSecretReferenceInput(text: string): boolean {
  return SECRET_REF_SCHEME_RE.test(text.trim());
}

/**
 * Parses an exact `secret://<key>` reference string.
 * Returns null if the input does not start with `secret://`.
 * Returns `{ ok: false, error }` if it starts with `secret://` but has an invalid key.
 */
export function parseCredentialSecretRef(
  text: string,
): { ok: true; parsed: ParsedSecretReference } | { ok: false; error: string } | null {
  const trimmed = text.trim();
  if (!SECRET_REF_SCHEME_RE.test(trimmed)) {
    return null;
  }
  const rawKey = trimmed.slice(CREDENTIAL_SECRET_PREFIX.length);
  if (!rawKey || /\s/.test(rawKey) || rawKey.includes("/")) {
    return {
      ok: false,
      error: `Invalid credential reference syntax: "${trimmed.slice(0, 64)}". Expected secret://<key>.`,
    };
  }
  const validated = validateCredentialKey(rawKey);
  if (!validated.ok) {
    return { ok: false, error: validated.error };
  }
  return {
    ok: true,
    parsed: {
      key: validated.key,
      ref: formatCredentialRef(validated.key),
    },
  };
}

export function normalizeCredentialLabel(raw: string): string {
  return raw.trim().slice(0, MAX_LABEL_LENGTH);
}

export function normalizeCredentialMemo(raw: string | null | undefined): string {
  return typeof raw === "string" ? raw.trim().slice(0, MAX_MEMO_LENGTH) : "";
}

function isValidPortNumber(portStr: string): boolean {
  if (!/^\d{1,5}$/.test(portStr)) return false;
  const num = Number(portStr);
  return Number.isInteger(num) && num >= 1 && num <= 65535;
}

function isValidHostnamePart(host: string): boolean {
  if (!host || host.length > 253) return false;
  if (host === "localhost") return true;
  // IPv6 literal in brackets e.g. [::1]
  if (host.startsWith("[") && host.endsWith("]")) {
    const inner = host.slice(1, -1);
    return /^[0-9a-f:]+$/i.test(inner) && inner.includes(":");
  }
  // IPv4 literal
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    return host.split(".").every((octet) => {
      const n = Number(octet);
      return Number.isInteger(n) && n >= 0 && n <= 255;
    });
  }
  // Standard domain labels (no empty labels, no underscores/wildcards inside)
  const labels = host.split(".");
  if (labels.some((l) => l.length === 0 || l.length > 63)) return false;
  return labels.every((l) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(l));
}

/**
 * Normalizes a single allowed-domain rule such as:
 * - `github.com`
 * - `*.example.com`
 * - `localhost:3000`
 * - `https://app.example.com/login` -> `app.example.com`
 * Rejects bare wildcards (`*`, `*.*`) or malformed hosts.
 */
export function normalizeAllowedDomainPattern(raw: string): string | null {
  let s = raw.trim().toLowerCase();
  if (!s) return null;

  // Allow pasting a full URL; strip scheme and path/query/hash
  if (/^https?:\/\//i.test(s)) {
    try {
      const parsed = new URL(s);
      const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, "");
      const port = parsed.port;
      if (!isValidHostnamePart(hostname)) return null;
      return port ? `${hostname}:${port}` : hostname;
    } catch {
      return null;
    }
  }

  // Strip trailing path/query/hash if user typed `example.com/login`
  s = s.replace(/[/?#].*$/, "").trim();
  if (!s) return null;

  let wildcard = false;
  if (s.startsWith("*.")) {
    wildcard = true;
    s = s.slice(2);
  }
  if (!s || s.includes("*")) {
    return null;
  }

  // Split optional :port (handling IPv6 `[::1]:8080`)
  let hostPart = s;
  let portPart = "";
  if (s.startsWith("[")) {
    const closeIdx = s.indexOf("]");
    if (closeIdx === -1) return null;
    hostPart = s.slice(0, closeIdx + 1);
    const rest = s.slice(closeIdx + 1);
    if (rest) {
      if (!rest.startsWith(":")) return null;
      portPart = rest.slice(1);
      if (!isValidPortNumber(portPart)) return null;
    }
  } else {
    const colonIdx = s.lastIndexOf(":");
    if (colonIdx !== -1) {
      hostPart = s.slice(0, colonIdx);
      portPart = s.slice(colonIdx + 1);
      if (!isValidPortNumber(portPart)) return null;
    }
  }

  hostPart = hostPart.replace(/\.+$/, "");
  if (!isValidHostnamePart(hostPart)) return null;

  // Wildcard must cover a real domain (at least one dot, e.g. *.example.com, not *.com or *.localhost)
  if (wildcard) {
    if (!hostPart.includes(".") || hostPart.startsWith("[") || /^\d+(\.\d+){3}$/.test(hostPart)) {
      return null;
    }
  }

  const prefix = wildcard ? "*." : "";
  return portPart ? `${prefix}${hostPart}:${portPart}` : `${prefix}${hostPart}`;
}

export function parseAllowedDomainsInput(raw: string[] | string | undefined | null): {
  domains: string[];
  invalid: string[];
} {
  if (!raw) return { domains: [], invalid: [] };
  const tokens = Array.isArray(raw)
    ? raw.flatMap((entry) => (typeof entry === "string" ? entry.split(/[\n,;]+/) : []))
    : typeof raw === "string"
      ? raw.split(/[\n,;]+/)
      : [];

  const domains: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();

  for (const token of tokens) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    const normalized = normalizeAllowedDomainPattern(trimmed);
    if (!normalized) {
      invalid.push(trimmed);
      continue;
    }
    if (!seen.has(normalized)) {
      seen.add(normalized);
      domains.push(normalized);
      if (domains.length >= MAX_ALLOWED_DOMAINS) break;
    }
  }

  return { domains, invalid };
}

function splitPatternHostAndPort(pattern: string): {
  wildcard: boolean;
  host: string;
  port: string | null;
} {
  let rest = pattern.toLowerCase();
  const wildcard = rest.startsWith("*.");
  if (wildcard) {
    rest = rest.slice(2);
  }
  if (rest.startsWith("[")) {
    const closeIdx = rest.indexOf("]");
    if (closeIdx !== -1) {
      const host = rest.slice(0, closeIdx + 1);
      const after = rest.slice(closeIdx + 1);
      const port = after.startsWith(":") ? after.slice(1) : null;
      return { wildcard, host, port };
    }
  }
  const colonIdx = rest.lastIndexOf(":");
  if (colonIdx !== -1) {
    return {
      wildcard,
      host: rest.slice(0, colonIdx),
      port: rest.slice(colonIdx + 1) || null,
    };
  }
  return { wildcard, host: rest, port: null };
}

function getEffectiveUrlPort(url: URL): string {
  if (url.port) return url.port;
  if (url.protocol === "https:") return "443";
  if (url.protocol === "http:") return "80";
  return "";
}

/**
 * Validates whether a credential with `allowedDomains` may be injected into `currentUrl`.
 * - If `allowedDomains` is empty, injection is permitted on any valid active page URL.
 * - If `allowedDomains` is non-empty, `currentUrl` must be an `http:` or `https:` URL
 *   whose hostname (and optional port) matches at least one allowed pattern.
 *   - Exact rule `example.com` matches `example.com` only (NOT `evil-example.com` or `sub.example.com`).
 *   - Wildcard rule `*.example.com` matches subdomains (`app.example.com`, `a.b.example.com`) only.
 *   - Port-scoped rule `localhost:3000` matches `localhost` on port `3000` only.
 */
export function evaluateCredentialDomainAccess(
  allowedDomains: readonly string[],
  currentUrl: string | null | undefined,
): DomainMatchResult {
  const rawUrl = typeof currentUrl === "string" ? currentUrl.trim() : "";
  if (!rawUrl) {
    return {
      allowed: false,
      currentHost: null,
      matchedPattern: null,
      reason: "No active browser page URL.",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      allowed: false,
      currentHost: null,
      matchedPattern: null,
      reason: "Active browser page URL is invalid.",
    };
  }

  const isHttp = parsed.protocol === "http:" || parsed.protocol === "https:";
  const hostname = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  const effectivePort = getEffectiveUrlPort(parsed);
  const displayHost = parsed.port ? `${hostname}:${parsed.port}` : hostname || parsed.protocol;

  if (allowedDomains.length === 0) {
    // Disallow javascript: / data: / about: even when unrestricted
    if (!isHttp && parsed.protocol !== "file:") {
      return {
        allowed: false,
        currentHost: displayHost,
        matchedPattern: null,
        reason: `Credential injection is not permitted on ${parsed.protocol} pages.`,
      };
    }
    return {
      allowed: true,
      currentHost: displayHost,
      matchedPattern: null,
      reason: null,
    };
  }

  if (!isHttp || !hostname) {
    return {
      allowed: false,
      currentHost: displayHost,
      matchedPattern: null,
      reason: `Current page (${parsed.protocol}) is not an http/https origin matching allowedDomains.`,
    };
  }

  for (const rawPattern of allowedDomains) {
    const normalized = normalizeAllowedDomainPattern(rawPattern);
    if (!normalized) continue;
    const { wildcard, host, port } = splitPatternHostAndPort(normalized);

    if (port !== null && port !== effectivePort) {
      continue;
    }

    if (wildcard) {
      if (hostname.endsWith(`.${host}`) && hostname.length > host.length + 1) {
        return {
          allowed: true,
          currentHost: displayHost,
          matchedPattern: normalized,
          reason: null,
        };
      }
    } else if (hostname === host) {
      return {
        allowed: true,
        currentHost: displayHost,
        matchedPattern: normalized,
        reason: null,
      };
    }
  }

  return {
    allowed: false,
    currentHost: displayHost,
    matchedPattern: null,
    reason: `Host "${displayHost}" is not in allowedDomains (${allowedDomains.join(", ")}).`,
  };
}

/**
 * Filters Chrome CSV preview rows by keyword across site name, hostname/URL,
 * username, note, and generated credential keys.
 */
export function filterChromeCsvPreviewEntries(
  entries: readonly ChromeCsvPreviewEntry[],
  rawQuery: string,
): ChromeCsvPreviewEntry[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [...entries];
  const terms = query.split(/\s+/).filter(Boolean);
  return entries.filter((entry) => {
    const haystack = [
      entry.name,
      entry.hostname,
      entry.url,
      entry.username,
      entry.note,
      entry.usernameKey ?? "",
      entry.passwordKey ?? "",
      ...entry.allowedDomains,
    ]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

/**
 * Summarizes how many sites, credential keys, and existing-key conflicts are
 * covered by the current checkbox selection.
 */
export function summarizeChromeCsvSelection(
  entries: readonly ChromeCsvPreviewEntry[],
  selectedIds: ReadonlySet<string>,
): ChromeCsvSelectionSummary {
  let selectedSites = 0;
  let credentialCount = 0;
  let conflictKeyCount = 0;
  let conflictSiteCount = 0;

  for (const entry of entries) {
    if (!selectedIds.has(entry.rowId)) continue;
    selectedSites += 1;
    if (entry.usernameKey) {
      credentialCount += 1;
      if (entry.usernameConflict) conflictKeyCount += 1;
    }
    if (entry.passwordKey) {
      credentialCount += 1;
      if (entry.passwordConflict) conflictKeyCount += 1;
    }
    if (entry.hasConflict) {
      conflictSiteCount += 1;
    }
  }

  return {
    selectedSites,
    credentialCount,
    conflictKeyCount,
    conflictSiteCount,
  };
}

/**
 * Filters stored credential views by multi-keyword search (matching label, key,
 * canonical `secret://` reference, allowed domains, and memo) and optional
 * domain-restriction filter.
 */
export function filterCredentials(
  credentials: readonly CredentialView[],
  rawQuery: string,
  domainFilter: CredentialDomainFilter = "all",
): CredentialView[] {
  const query = rawQuery.trim().toLowerCase();
  const terms = query ? query.split(/\s+/).filter(Boolean) : [];

  return credentials.filter((cred) => {
    if (domainFilter === "restricted" && cred.allowedDomains.length === 0) {
      return false;
    }
    if (domainFilter === "unrestricted" && cred.allowedDomains.length > 0) {
      return false;
    }
    if (terms.length === 0) return true;

    const haystack = [
      cred.label,
      cred.key,
      cred.ref,
      cred.memo,
      ...cred.allowedDomains,
    ]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

/**
 * Computes compact count & domain-scope summary metrics for the Settings overview card.
 */
export function summarizeCredentialVault(
  credentials: readonly CredentialView[],
): CredentialVaultSummary {
  let restrictedCount = 0;
  let unrestrictedCount = 0;
  const uniqueDomains = new Set<string>();

  for (const cred of credentials) {
    if (cred.allowedDomains.length > 0) {
      restrictedCount += 1;
      for (const dom of cred.allowedDomains) {
        uniqueDomains.add(dom.toLowerCase());
      }
    } else {
      unrestrictedCount += 1;
    }
  }

  return {
    total: credentials.length,
    restrictedCount,
    unrestrictedCount,
    uniqueDomainCount: uniqueDomains.size,
  };
}
