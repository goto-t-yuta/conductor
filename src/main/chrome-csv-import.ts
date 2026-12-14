import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  MASKED_CREDENTIAL_VALUE,
  normalizeAllowedDomainPattern,
  normalizeCredentialLabel,
  normalizeCredentialMemo,
  scrubRawSecretsFromText,
  suggestCredentialKeyFromLabel,
  validateCredentialKey,
  type ChromeCsvCommitInput,
  type ChromeCsvCommitResult,
  type ChromeCsvPreviewEntry,
  type ChromeCsvPreviewInput,
  type ChromeCsvPreviewResult,
  type CredentialBulkImportItem,
  type CredentialImportConflictStrategy,
} from "../shared/credentials.js";
import type { CredentialStore } from "./credential-store.js";

const MAX_CSV_BYTES = 10 * 1024 * 1024; // 10 MiB
const MAX_CSV_ROWS = 10_000;
const SESSION_TTL_MS = 15 * 60 * 1000; // 15 minutes
const MAX_ACTIVE_SESSIONS = 3;
const MAX_KEY_LENGTH = 64;
const KEY_SUFFIX_RESERVE = ".username".length; // 9 chars (same as ".password")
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

export interface Rfc4180ParsedRow {
  /** 1-based logical CSV record index */
  rowNumber: number;
  fields: string[];
  malformed: boolean;
}

export interface Rfc4180ParseResult {
  rows: Rfc4180ParsedRow[];
  malformedRowNumbers: number[];
  truncated: boolean;
}

/**
 * Strict RFC 4180 CSV parser supporting:
 * - UTF-8 BOM stripping
 * - Double-quoted fields with escaped `""`
 * - Commas and CRLF/LF/CR newlines inside quoted fields
 * - Malformed quote / unclosed quote detection without ever echoing raw values
 */
export function parseRfc4180Csv(
  rawInput: string,
  options?: { maxRows?: number },
): Rfc4180ParseResult {
  const maxRows = Math.max(1, options?.maxRows ?? MAX_CSV_ROWS);
  const text = rawInput.startsWith("\uFEFF") ? rawInput.slice(1) : rawInput;

  const rows: Rfc4180ParsedRow[] = [];
  const malformedRowNumbers: number[] = [];
  let truncated = false;

  if (text.length === 0) {
    return { rows, malformedRowNumbers, truncated };
  }

  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;
  let atFieldStart = true;
  let fieldWasQuoted = false;
  let expectingDelimiterAfterCloseQuote = false;
  let rowMalformed = false;
  let rowHasAnyQuotedField = false;
  let logicalRowNumber = 0;

  const commitRow = (): boolean => {
    currentRow.push(currentField);
    const isBlankLine =
      !rowHasAnyQuotedField &&
      !rowMalformed &&
      currentRow.length === 1 &&
      currentRow[0] === "";

    if (!isBlankLine) {
      logicalRowNumber += 1;
      if (rows.length >= maxRows) {
        truncated = true;
        return false;
      }
      if (rowMalformed) {
        malformedRowNumbers.push(logicalRowNumber);
      }
      rows.push({
        rowNumber: logicalRowNumber,
        fields: currentRow,
        malformed: rowMalformed,
      });
    }

    currentRow = [];
    currentField = "";
    inQuotes = false;
    atFieldStart = true;
    fieldWasQuoted = false;
    expectingDelimiterAfterCloseQuote = false;
    rowMalformed = false;
    rowHasAnyQuotedField = false;
    return true;
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
          expectingDelimiterAfterCloseQuote = true;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (expectingDelimiterAfterCloseQuote) {
      if (ch === ",") {
        currentRow.push(currentField);
        currentField = "";
        atFieldStart = true;
        fieldWasQuoted = false;
        expectingDelimiterAfterCloseQuote = false;
        continue;
      }
      if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && i + 1 < text.length && text[i + 1] === "\n") {
          i += 1;
        }
        if (!commitRow()) {
          return { rows, malformedRowNumbers, truncated };
        }
        continue;
      }
      // Stray characters after a closing quote violate RFC 4180
      rowMalformed = true;
      currentField += ch;
      continue;
    }

    if (atFieldStart && ch === '"') {
      inQuotes = true;
      atFieldStart = false;
      fieldWasQuoted = true;
      rowHasAnyQuotedField = true;
      continue;
    }

    if (ch === ",") {
      currentRow.push(currentField);
      currentField = "";
      atFieldStart = true;
      fieldWasQuoted = false;
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && i + 1 < text.length && text[i + 1] === "\n") {
        i += 1;
      }
      if (!commitRow()) {
        return { rows, malformedRowNumbers, truncated };
      }
      continue;
    }

    if (ch === '"' && !fieldWasQuoted) {
      // Unescaped quote inside an unquoted field
      rowMalformed = true;
      atFieldStart = false;
      currentField += ch;
      continue;
    }

    currentField += ch;
    atFieldStart = false;
  }

  // Finalize trailing row if any data remains or quote was left unclosed
  if (inQuotes) {
    rowMalformed = true;
  }
  if (currentRow.length > 0 || currentField.length > 0 || rowHasAnyQuotedField || rowMalformed) {
    commitRow();
  }

  return { rows, malformedRowNumbers, truncated };
}

function sanitizeSlugChars(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
}

function deriveSiteBaseFromHostname(hostnameWithOptionalPort: string): string {
  const lower = hostnameWithOptionalPort.trim().toLowerCase();
  if (!lower) return "";

  let hostPart = lower;
  let portPart = "";

  if (lower.startsWith("[")) {
    const closeIdx = lower.indexOf("]");
    if (closeIdx !== -1) {
      hostPart = lower.slice(1, closeIdx);
      const rest = lower.slice(closeIdx + 1);
      if (rest.startsWith(":")) {
        portPart = rest.slice(1);
      }
    }
  } else {
    const colonIdx = lower.lastIndexOf(":");
    if (colonIdx !== -1 && /^\d{1,5}$/.test(lower.slice(colonIdx + 1))) {
      hostPart = lower.slice(0, colonIdx);
      portPart = lower.slice(colonIdx + 1);
    }
  }

  // IPv4, IPv6, or localhost: keep full identifier
  const isIpOrLocalhost =
    hostPart === "localhost" ||
    /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostPart) ||
    hostPart.includes(":");

  let coreHost = hostPart;
  if (!isIpOrLocalhost) {
    const labels = hostPart.split(".").filter(Boolean);
    // Strip leading www when there are at least 3 labels (e.g. www.github.com -> github.com)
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
  return sanitizeSlugChars(combined);
}

export interface ChromeCsvDomainInfo {
  sanitizedUrl: string;
  hostname: string;
  allowedDomains: string[];
  siteBaseSlug: string;
}

/**
 * Extracts normalized `allowedDomains`, sanitized display URL (stripping any
 * embedded `user:pass@` userinfo), and a clean `<site>` slug from a Chrome CSV `url`.
 */
export function extractChromeCsvDomainInfo(rawUrl: string): ChromeCsvDomainInfo {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { sanitizedUrl: "", hostname: "", allowedDomains: [], siteBaseSlug: "" };
  }

  // Android app credentials exported by Chrome: `android://<cert-hash>@<package>/`
  if (/^android:\/\//i.test(trimmed)) {
    const atIdx = trimmed.indexOf("@");
    const afterAt =
      atIdx !== -1 ? trimmed.slice(atIdx + 1).replace(/[/?#].*$/, "").trim() : "";
    const pkgSlug = sanitizeSlugChars(
      afterAt.replace(/^(?:com|org|net|jp|io|app)\./i, ""),
    );
    return {
      sanitizedUrl: afterAt ? `android://${afterAt}` : "android://",
      hostname: "",
      allowedDomains: [],
      siteBaseSlug: pkgSlug || sanitizeSlugChars(afterAt),
    };
  }

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const pathname = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "";
      const sanitizedUrl = `${parsed.protocol}//${parsed.host}${pathname}`;
      const normalizedDomain = normalizeAllowedDomainPattern(
        `${parsed.protocol}//${parsed.host}/`,
      );
      if (normalizedDomain) {
        return {
          sanitizedUrl,
          hostname: normalizedDomain,
          allowedDomains: [normalizedDomain],
          siteBaseSlug: deriveSiteBaseFromHostname(normalizedDomain),
        };
      }
      return {
        sanitizedUrl,
        hostname: "",
        allowedDomains: [],
        siteBaseSlug: "",
      };
    } catch {
      return { sanitizedUrl: "", hostname: "", allowedDomains: [], siteBaseSlug: "" };
    }
  }

  // Reject non-http schemes like chrome://, ftp://, javascript:, data:
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return { sanitizedUrl: "", hostname: "", allowedDomains: [], siteBaseSlug: "" };
  }

  // Bare host or host/path without scheme (e.g. `github.com/login`)
  const normalizedDomain = normalizeAllowedDomainPattern(trimmed);
  if (normalizedDomain) {
    return {
      sanitizedUrl: normalizedDomain,
      hostname: normalizedDomain,
      allowedDomains: [normalizedDomain],
      siteBaseSlug: deriveSiteBaseFromHostname(normalizedDomain),
    };
  }

  return { sanitizedUrl: "", hostname: "", allowedDomains: [], siteBaseSlug: "" };
}

export function buildChromeCsvUsernameSlug(username: string): string {
  const trimmed = username.trim().toLowerCase();
  if (!trimmed) return "";
  const atIdx = trimmed.indexOf("@");
  const localPart = atIdx > 0 ? trimmed.slice(0, atIdx) : trimmed;
  return sanitizeSlugChars(localPart).slice(0, 16).replace(/-+$/, "");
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

export interface ChromeCsvInternalSecretEntry {
  rowId: string;
  rowNumber: number;
  name: string;
  url: string;
  hostname: string;
  allowedDomains: string[];
  username: string;
  password: string;
  note: string;
  usernameKey: string | null;
  passwordKey: string | null;
}

export interface ParsedChromePasswordsCsv {
  ok: boolean;
  error?: string;
  totalRows: number;
  skippedRowCount: number;
  malformedRowCount: number;
  warnings: string[];
  previewEntries: ChromeCsvPreviewEntry[];
  secretEntries: Map<string, ChromeCsvInternalSecretEntry>;
}

/**
 * Parses Chrome Password Manager CSV (`name,url,username,password,note` or 4-column variant)
 * into:
 * - `previewEntries`: safe UI-ready masked records (NEVER includes plaintext passwords)
 * - `secretEntries`: main-process-only secret map (NEVER sent across IPC)
 */
export function parseChromePasswordsCsv(
  rawText: string,
  options?: { existingKeys?: ReadonlySet<string> },
): ParsedChromePasswordsCsv {
  if (typeof rawText !== "string") {
    return {
      ok: false,
      error: "CSV input is empty or invalid.",
      totalRows: 0,
      skippedRowCount: 0,
      malformedRowCount: 0,
      warnings: [],
      previewEntries: [],
      secretEntries: new Map(),
    };
  }

  if (Buffer.byteLength(rawText, "utf8") > MAX_CSV_BYTES) {
    return {
      ok: false,
      error: "CSV file exceeds the 10 MB safety limit.",
      totalRows: 0,
      skippedRowCount: 0,
      malformedRowCount: 0,
      warnings: [],
      previewEntries: [],
      secretEntries: new Map(),
    };
  }

  const parsed = parseRfc4180Csv(rawText, { maxRows: MAX_CSV_ROWS + 1 });
  if (parsed.rows.length === 0) {
    return {
      ok: false,
      error: "CSV file is empty.",
      totalRows: 0,
      skippedRowCount: 0,
      malformedRowCount: 0,
      warnings: [],
      previewEntries: [],
      secretEntries: new Map(),
    };
  }

  const headerRow = parsed.rows[0]!;
  if (headerRow.malformed) {
    return {
      ok: false,
      error: "CSV header row is malformed.",
      totalRows: 0,
      skippedRowCount: 0,
      malformedRowCount: 1,
      warnings: [],
      previewEntries: [],
      secretEntries: new Map(),
    };
  }

  const normalizedHeaders = headerRow.fields.map((h) => h.trim().toLowerCase());
  const nameIdx = normalizedHeaders.indexOf("name");
  const urlIdx = normalizedHeaders.indexOf("url");
  const usernameIdx = normalizedHeaders.indexOf("username");
  const passwordIdx = normalizedHeaders.indexOf("password");
  const noteIdx = normalizedHeaders.indexOf("note");

  if (urlIdx === -1 || usernameIdx === -1 || passwordIdx === -1) {
    return {
      ok: false,
      error:
        "Unsupported CSV format. Expected Chrome password export headers (name, url, username, password, note).",
      totalRows: 0,
      skippedRowCount: 0,
      malformedRowCount: 0,
      warnings: [],
      previewEntries: [],
      secretEntries: new Map(),
    };
  }

  const headerLen = normalizedHeaders.length;
  const requiredMaxIdx = Math.max(urlIdx, usernameIdx, passwordIdx);
  const dataRows = parsed.rows.slice(1);
  const warnings: string[] = [];

  if (parsed.truncated) {
    warnings.push(`CSV exceeded ${MAX_CSV_ROWS} rows and was truncated.`);
  }

  interface StagedRow {
    rowNumber: number;
    name: string;
    domainInfo: ChromeCsvDomainInfo;
    username: string;
    password: string;
    note: string;
    siteBaseSlug: string;
  }

  const staged: StagedRow[] = [];
  let skippedRowCount = 0;
  let malformedRowCount = 0;
  const malformedRowNums: number[] = [];
  let emptyCredRowCount = 0;

  for (const row of dataRows) {
    const missingOnlyTrailingNote =
      noteIdx === headerLen - 1 && row.fields.length === headerLen - 1;
    const wrongColumnCount =
      row.fields.length > headerLen ||
      (row.fields.length < headerLen &&
        (!missingOnlyTrailingNote || row.fields.length <= requiredMaxIdx));

    if (row.malformed || wrongColumnCount) {
      malformedRowCount += 1;
      skippedRowCount += 1;
      malformedRowNums.push(row.rowNumber);
      continue;
    }

    const rawName = nameIdx >= 0 ? (row.fields[nameIdx] ?? "").trim() : "";
    const rawUrl = (row.fields[urlIdx] ?? "").trim();
    const username = (row.fields[usernameIdx] ?? "").trim();
    // Preserve password characters verbatim (leading/trailing spaces may be intentional)
    const password = row.fields[passwordIdx] ?? "";
    const note = noteIdx >= 0 ? (row.fields[noteIdx] ?? "").trim() : "";

    if (!username && password.length === 0) {
      emptyCredRowCount += 1;
      skippedRowCount += 1;
      continue;
    }

    const domainInfo = extractChromeCsvDomainInfo(rawUrl);
    const displayName = normalizeCredentialLabel(
      rawName || domainInfo.hostname || domainInfo.siteBaseSlug || `Entry ${row.rowNumber}`,
    );

    const fallbackNameSlug = sanitizeSlugChars(suggestCredentialKeyFromLabel(rawName));
    const rawSiteSlug = domainInfo.siteBaseSlug || fallbackNameSlug || "site";
    const siteBaseSlug =
      rawSiteSlug.slice(0, MAX_SITE_BASE_LENGTH).replace(/-+$/, "") || "site";

    staged.push({
      rowNumber: row.rowNumber,
      name: displayName,
      domainInfo,
      username,
      password,
      note: normalizeCredentialMemo(note),
      siteBaseSlug,
    });
  }

  if (malformedRowCount > 0) {
    const sampleRows = malformedRowNums.slice(0, 5).join(", ");
    const suffix = malformedRowNums.length > 5 ? ", ..." : "";
    warnings.push(
      `Skipped ${malformedRowCount} malformed row(s) (rows: ${sampleRows}${suffix}).`,
    );
  }
  if (emptyCredRowCount > 0) {
    warnings.push(
      `Skipped ${emptyCredRowCount} row(s) with neither username nor password.`,
    );
  }

  // Pass 1: count how many valid rows map to the same siteBaseSlug
  const siteBaseCounts = new Map<string, number>();
  for (const item of staged) {
    siteBaseCounts.set(item.siteBaseSlug, (siteBaseCounts.get(item.siteBaseSlug) ?? 0) + 1);
  }

  // Pass 2: assign deterministic, collision-free keys within this CSV
  const usedKeysInCsv = new Set<string>();
  const existingKeys = options?.existingKeys;
  const previewEntries: ChromeCsvPreviewEntry[] = [];
  const secretEntries = new Map<string, ChromeCsvInternalSecretEntry>();

  const hasCsvCollision = (slug: string, hasUser: boolean, hasPass: boolean): boolean => {
    if (hasUser && usedKeysInCsv.has(`${slug}.username`)) return true;
    if (hasPass && usedKeysInCsv.has(`${slug}.password`)) return true;
    return false;
  };

  for (let idx = 0; idx < staged.length; idx += 1) {
    const item = staged[idx]!;
    const hasUsername = item.username.length > 0;
    const hasPassword = item.password.length > 0;
    const multiForSite = (siteBaseCounts.get(item.siteBaseSlug) ?? 0) > 1;

    let preferredSlug = item.siteBaseSlug;
    if (multiForSite) {
      const userSlug = buildChromeCsvUsernameSlug(item.username);
      if (userSlug) {
        preferredSlug = fitSlugWithSuffix(item.siteBaseSlug, userSlug, MAX_SITE_BASE_LENGTH);
      }
    }

    let resolvedSlug = preferredSlug;
    if (hasCsvCollision(resolvedSlug, hasUsername, hasPassword)) {
      let counter = 2;
      while (counter < 100_000) {
        const numbered = fitSlugWithSuffix(
          preferredSlug,
          String(counter),
          MAX_SITE_BASE_LENGTH,
        );
        if (!hasCsvCollision(numbered, hasUsername, hasPassword)) {
          resolvedSlug = numbered;
          break;
        }
        counter += 1;
      }
    }

    // Validate generated keys against canonical credential key rules
    const usernameKeyCandidate = hasUsername ? `${resolvedSlug}.username` : null;
    const passwordKeyCandidate = hasPassword ? `${resolvedSlug}.password` : null;

    const usernameKey =
      usernameKeyCandidate && validateCredentialKey(usernameKeyCandidate).ok
        ? usernameKeyCandidate
        : null;
    const passwordKey =
      passwordKeyCandidate && validateCredentialKey(passwordKeyCandidate).ok
        ? passwordKeyCandidate
        : null;

    if (!usernameKey && !passwordKey) {
      skippedRowCount += 1;
      continue;
    }

    if (usernameKey) usedKeysInCsv.add(usernameKey);
    if (passwordKey) usedKeysInCsv.add(passwordKey);

    const rowId = `row-${idx + 1}`;
    const usernameConflict = Boolean(usernameKey && existingKeys?.has(usernameKey));
    const passwordConflict = Boolean(passwordKey && existingKeys?.has(passwordKey));

    secretEntries.set(rowId, {
      rowId,
      rowNumber: item.rowNumber,
      name: item.name,
      url: item.domainInfo.sanitizedUrl,
      hostname: item.domainInfo.hostname,
      allowedDomains: [...item.domainInfo.allowedDomains],
      username: item.username,
      password: item.password,
      note: item.note,
      usernameKey,
      passwordKey,
    });

    previewEntries.push({
      rowId,
      rowNumber: item.rowNumber,
      name: item.name,
      url: item.domainInfo.sanitizedUrl,
      hostname: item.domainInfo.hostname,
      allowedDomains: [...item.domainInfo.allowedDomains],
      username: item.username,
      hasPassword,
      maskedPassword: hasPassword ? MASKED_CREDENTIAL_VALUE : "",
      note: item.note,
      usernameKey,
      passwordKey,
      usernameConflict,
      passwordConflict,
      hasConflict: usernameConflict || passwordConflict,
    });
  }

  return {
    ok: true,
    totalRows: dataRows.length,
    skippedRowCount,
    malformedRowCount,
    warnings,
    previewEntries,
    secretEntries,
  };
}

interface EphemeralImportSession {
  id: string;
  createdAt: number;
  sourceFileName: string;
  secretEntries: Map<string, ChromeCsvInternalSecretEntry>;
}

/**
 * Main-process-only ephemeral session manager for Chrome Password CSV selective import.
 *
 * Security invariants:
 * - Plaintext CSV files are read and parsed strictly in the Main process.
 * - Passwords stay solely inside the short-lived in-memory session map and are NEVER
 *   returned in preview IPC payloads, persisted to temp files, or logged.
 * - Sessions expire automatically and are immediately purged upon commit, cancel, or shutdown.
 */
export class ChromeCsvImportManager {
  private readonly sessions = new Map<string, EphemeralImportSession>();
  private readonly now: () => number;
  private readonly ttlMs: number;

  constructor(options?: { now?: () => number; ttlMs?: number }) {
    this.now = options?.now ?? (() => Date.now());
    this.ttlMs = Math.max(1_000, options?.ttlMs ?? SESSION_TTL_MS);
  }

  public get activeSessionCount(): number {
    this.pruneExpired();
    return this.sessions.size;
  }

  private pruneExpired(): void {
    const cutoff = this.now() - this.ttlMs;
    for (const [id, session] of this.sessions) {
      if (session.createdAt < cutoff) {
        session.secretEntries.clear();
        this.sessions.delete(id);
      }
    }
  }

  public preview(
    input: ChromeCsvPreviewInput,
    existingKeys: ReadonlySet<string>,
  ): ChromeCsvPreviewResult {
    this.pruneExpired();

    let rawText = "";
    let sourceFileName = input.fileName?.trim() || "chrome-passwords.csv";

    if (typeof input.filePath === "string" && input.filePath.trim().length > 0) {
      const targetPath = input.filePath.trim();
      sourceFileName = path.basename(targetPath) || sourceFileName;
      try {
        const stat = fs.statSync(targetPath);
        if (!stat.isFile()) {
          return { ok: false, error: "Selected path is not a regular file." };
        }
        if (stat.size > MAX_CSV_BYTES) {
          return { ok: false, error: "CSV file exceeds the 10 MB safety limit." };
        }
        rawText = fs.readFileSync(targetPath, "utf8");
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to read CSV file.";
        return { ok: false, error: `Failed to read CSV file: ${msg}` };
      }
    } else if (typeof input.csvText === "string") {
      rawText = input.csvText;
    } else {
      return { ok: false, error: "No CSV file or content provided." };
    }

    const parsed = parseChromePasswordsCsv(rawText, { existingKeys });
    if (!parsed.ok) {
      return {
        ok: false,
        error: parsed.error || "Failed to parse Chrome passwords CSV.",
        totalRows: parsed.totalRows,
        skippedRowCount: parsed.skippedRowCount,
        malformedRowCount: parsed.malformedRowCount,
        warnings: parsed.warnings,
      };
    }

    // Evict oldest session if cap reached
    while (this.sessions.size >= MAX_ACTIVE_SESSIONS) {
      const oldestKey = this.sessions.keys().next().value;
      if (!oldestKey) break;
      this.sessions.get(oldestKey)?.secretEntries.clear();
      this.sessions.delete(oldestKey);
    }

    const sessionId = crypto.randomUUID();
    this.sessions.set(sessionId, {
      id: sessionId,
      createdAt: this.now(),
      sourceFileName,
      secretEntries: parsed.secretEntries,
    });

    return {
      ok: true,
      sessionId,
      sourceFileName,
      totalRows: parsed.totalRows,
      skippedRowCount: parsed.skippedRowCount,
      malformedRowCount: parsed.malformedRowCount,
      warnings: parsed.warnings,
      entries: parsed.previewEntries,
    };
  }

  public commit(
    input: ChromeCsvCommitInput,
    credentialStore: CredentialStore,
  ): ChromeCsvCommitResult {
    this.pruneExpired();

    const sessionId = typeof input.sessionId === "string" ? input.sessionId.trim() : "";
    const session = sessionId ? this.sessions.get(sessionId) : undefined;
    if (!session) {
      return {
        ok: false,
        code: "not_found",
        error: "Import session expired or not found. Please select the CSV file again.",
        selectedSiteCount: 0,
        createdCount: 0,
        updatedCount: 0,
        skippedCount: 0,
        failedCount: 0,
        importedKeys: [],
        updatedKeys: [],
        skippedKeys: [],
        errors: [],
      };
    }

    const uniqueSelectedIds = Array.from(
      new Set(
        Array.isArray(input.selectedRowIds)
          ? input.selectedRowIds.filter((id): id is string => typeof id === "string" && id.length > 0)
          : [],
      ),
    );

    const selectedEntries: ChromeCsvInternalSecretEntry[] = [];
    for (const rowId of uniqueSelectedIds) {
      const entry = session.secretEntries.get(rowId);
      if (entry) {
        selectedEntries.push(entry);
      }
    }

    if (selectedEntries.length === 0) {
      return {
        ok: false,
        error: "No valid sites selected for import.",
        selectedSiteCount: 0,
        createdCount: 0,
        updatedCount: 0,
        skippedCount: 0,
        failedCount: 0,
        importedKeys: [],
        updatedKeys: [],
        skippedKeys: [],
        errors: [],
      };
    }

    const conflictStrategy: CredentialImportConflictStrategy =
      input.conflictStrategy === "overwrite" ? "overwrite" : "skip";

    const bulkItems: CredentialBulkImportItem[] = [];
    const secretsForScrub: string[] = [];

    for (const entry of selectedEntries) {
      if (entry.password) {
        secretsForScrub.push(entry.password);
      }

      if (entry.usernameKey && entry.username) {
        bulkItems.push({
          key: entry.usernameKey,
          label: normalizeCredentialLabel(`${entry.name} (Username)`),
          secret: entry.username,
          allowedDomains: entry.allowedDomains,
          memo: entry.note,
        });
      }

      if (entry.passwordKey && entry.password.length > 0) {
        const memoParts = [
          entry.username ? `Account: ${entry.username}` : "",
          entry.note,
        ].filter(Boolean);
        bulkItems.push({
          key: entry.passwordKey,
          label: normalizeCredentialLabel(`${entry.name} (Password)`),
          secret: entry.password,
          allowedDomains: entry.allowedDomains,
          memo: normalizeCredentialMemo(memoParts.join(" / ")),
        });
      }
    }

    const bulkResult = credentialStore.bulkImport(bulkItems, {
      conflictStrategy,
      source: "chrome_csv",
    });

    // Always purge the ephemeral session once an encryption-available import completes
    if (bulkResult.ok) {
      session.secretEntries.clear();
      this.sessions.delete(sessionId);
    }

    return {
      ...bulkResult,
      error: bulkResult.error
        ? scrubRawSecretsFromText(bulkResult.error, secretsForScrub)
        : undefined,
      errors: bulkResult.errors.map((e) => ({
        ...e,
        error: scrubRawSecretsFromText(e.error, secretsForScrub),
      })),
      selectedSiteCount: selectedEntries.length,
      vault: credentialStore.getVaultSnapshot(),
    };
  }

  public cancel(sessionId: string): { ok: boolean } {
    this.pruneExpired();
    const session = typeof sessionId === "string" ? this.sessions.get(sessionId.trim()) : undefined;
    if (session) {
      session.secretEntries.clear();
      this.sessions.delete(session.id);
    }
    return { ok: true };
  }

  public clearAll(): void {
    for (const session of this.sessions.values()) {
      session.secretEntries.clear();
    }
    this.sessions.clear();
  }
}
