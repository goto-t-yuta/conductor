import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  MASKED_CREDENTIAL_VALUE,
  scrubRawSecretsFromText,
  type CredentialAuditEntry,
  type CredentialStorageBackend,
} from "../shared/credentials.js";
import {
  doesUrlMatchRpId,
  evaluateWebAuthnSecureOrigin,
  formatPasskeyCredentialIdPreview,
  normalizeRpId,
  sanitizePasskeyDisplayText,
  type PasskeyDeleteResult,
  type PasskeyErrorCode,
  type PasskeyMetadata,
  type PasskeyToggleResult,
  type PasskeyVaultSnapshot,
  type PasskeyVaultStatus,
  type PasskeyView,
} from "../shared/passkeys.js";
import {
  createUnavailableSafeStorageAdapter,
  type SafeStorageAdapter,
} from "./credential-store.js";

export interface PasskeyStoreOptions {
  /** Base conductor-data directory (stores under `<baseDir>/credentials/` and `<baseDir>/logs/`). */
  baseDir: string;
  /** Injectable OS safeStorage adapter (Electron `safeStorage` in production; mock in tests). */
  safeStorage?: SafeStorageAdapter | null;
  /** Optional platform override for backend labeling (defaults to `process.platform`). */
  platform?: NodeJS.Platform;
  /** Initial user preference for automatic passkey response (defaults to `true`). */
  autoRespondEnabled?: boolean;
  /** Shared audit writer (typically `credentialStore.recordAudit.bind(credentialStore)`). */
  onAudit?: (entry: Omit<CredentialAuditEntry, "timestamp">) => void;
  /** Optional audit log max bytes before rotation when using standalone fallback writer. */
  auditLogMaxBytes?: number;
  /** Optional clock override for deterministic tests. */
  now?: () => Date;
}

/**
 * Raw CDP `WebAuthn.Credential` payload (Main-process only, NEVER exposed to renderer/LLM/logs).
 */
export interface CdpWebAuthnCredentialPayload {
  credentialId: string;
  isResidentCredential: boolean;
  rpId: string;
  privateKey: string;
  userHandle?: string;
  signCount: number;
  largeBlob?: string;
  backupEligibility?: boolean;
  backupState?: boolean;
  userName?: string;
  userDisplayName?: string;
}

export interface PasskeyRegistrationInput {
  credentialId: string;
  rpId: string;
  privateKey: string;
  isResidentCredential: boolean;
  signCount?: number;
  userHandle?: string;
  userName?: string;
  userDisplayName?: string;
  backupEligibility?: boolean;
  backupState?: boolean;
  largeBlob?: string;
}

export type PasskeySaveResult =
  | {
      ok: true;
      passkey: PasskeyView;
      replacedIds: string[];
    }
  | {
      ok: false;
      code: PasskeyErrorCode;
      error: string;
    };

export type PasskeyAssertionResult =
  | {
      ok: true;
      passkey: PasskeyView;
    }
  | {
      ok: false;
      code: PasskeyErrorCode;
      error: string;
    };

export interface PasskeyResolveForUrlResult {
  ok: boolean;
  code?: PasskeyErrorCode;
  error?: string;
  originKey: string | null;
  currentHost: string | null;
  credentials: CdpWebAuthnCredentialPayload[];
}

export interface PasskeyDeleteInternalResult extends PasskeyDeleteResult {
  deletedCredentialId?: string;
}

interface PersistedPasskeyMetadataFile {
  version: 1;
  updatedAt: string;
  items: PasskeyMetadata[];
}

interface PersistedPasskeyVaultEntry {
  encoding: "safeStorage-base64";
  ciphertext: string;
  updatedAt: string;
}

interface PersistedPasskeyVaultFile {
  version: 1;
  updatedAt: string;
  entries: Record<string, PersistedPasskeyVaultEntry>;
}

interface DecryptedPasskeySecretPayload {
  privateKey: string;
  userHandle?: string;
  largeBlob?: string;
}

const DEFAULT_AUDIT_LOG_MAX_BYTES = 512 * 1024;
const RESTRICTED_DIR_MODE = 0o700;
const RESTRICTED_FILE_MODE = 0o600;
const BASE64_LIKE_RE = /^[A-Za-z0-9+/=_-]{4,}$/;

function writeFileAtomicallyRestricted(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: RESTRICTED_DIR_MODE });
  const tmpFile = `${filePath}.tmp-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  fs.writeFileSync(tmpFile, content, { encoding: "utf8", mode: RESTRICTED_FILE_MODE });
  try {
    fs.chmodSync(tmpFile, RESTRICTED_FILE_MODE);
  } catch {
    // chmod may be a no-op on Windows
  }
  fs.renameSync(tmpFile, filePath);
}

function hashUserHandle(userHandle: string | undefined): string | null {
  if (typeof userHandle !== "string" || userHandle.trim().length === 0) {
    return null;
  }
  return crypto.createHash("sha256").update(userHandle.trim(), "utf8").digest("hex");
}

function isValidBase64Field(raw: unknown): raw is string {
  return typeof raw === "string" && BASE64_LIKE_RE.test(raw.trim());
}

function normalizePersistedPasskeyMetadataItem(raw: unknown): PasskeyMetadata | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : null;
  const credentialId =
    typeof rec.credentialId === "string" && rec.credentialId.trim()
      ? rec.credentialId.trim()
      : null;
  const rpId = normalizeRpId(typeof rec.rpId === "string" ? rec.rpId : null);
  if (!id || !credentialId || !rpId) return null;

  const userName = sanitizePasskeyDisplayText(rec.userName, 160);
  const userDisplayName = sanitizePasskeyDisplayText(rec.userDisplayName, 160);
  const userHandleHash =
    typeof rec.userHandleHash === "string" && /^[0-9a-f]{64}$/i.test(rec.userHandleHash)
      ? rec.userHandleHash.toLowerCase()
      : null;
  const isResidentCredential = rec.isResidentCredential !== false;
  const rawSignCount =
    typeof rec.signCount === "number" && Number.isFinite(rec.signCount) && rec.signCount >= 0
      ? Math.floor(rec.signCount)
      : 0;
  const backupEligibility = rec.backupEligibility !== false;
  const backupState = rec.backupState !== false;
  const origin =
    typeof rec.origin === "string" && /^https?:\/\//i.test(rec.origin.trim())
      ? rec.origin.trim().slice(0, 256)
      : null;
  const nowIso = new Date().toISOString();
  const createdAt = typeof rec.createdAt === "string" && rec.createdAt ? rec.createdAt : nowIso;
  const updatedAt = typeof rec.updatedAt === "string" && rec.updatedAt ? rec.updatedAt : createdAt;
  const lastUsedAt = typeof rec.lastUsedAt === "string" && rec.lastUsedAt ? rec.lastUsedAt : null;

  return {
    id,
    credentialId,
    rpId,
    userName,
    userDisplayName,
    userHandleHash,
    isResidentCredential,
    signCount: rawSignCount,
    backupEligibility,
    backupState,
    origin,
    createdAt,
    updatedAt,
    lastUsedAt,
  };
}

/**
 * Main-process encrypted WebAuthn Passkey store backed by Electron `safeStorage` (macOS Keychain).
 *
 * Security invariants:
 * - Metadata (`credentials/passkeys.metadata.json`) and encrypted private key payloads
 *   (`credentials/passkeys.vault.json`, mode 0600) are stored in separate files.
 * - Private keys and raw `userHandle` values are NEVER written in plaintext to disk, logs,
 *   audit trails, IPC snapshots, or agent MCP responses.
 * - Fails closed when `safeStorage.isEncryptionAvailable()` is false (disabling registration
 *   persistence and virtual authenticator auto-response).
 * - Only decrypts and returns credentials whose `rpId` strictly matches the active tab's
 *   secure WebAuthn origin.
 */
export class PasskeyStore {
  public readonly credentialsDir: string;
  public readonly metadataFile: string;
  public readonly vaultFile: string;
  public readonly auditLogFile: string;

  private readonly safeStorage: SafeStorageAdapter;
  private readonly platform: NodeJS.Platform;
  private readonly onAudit?: (entry: Omit<CredentialAuditEntry, "timestamp">) => void;
  private readonly auditLogMaxBytes: number;
  private readonly now: () => Date;

  private autoRespondEnabled: boolean;
  private metadataItems: PasskeyMetadata[] = [];
  private vaultEntries: Record<string, PersistedPasskeyVaultEntry> = {};

  constructor(options: PasskeyStoreOptions) {
    this.credentialsDir = path.join(options.baseDir, "credentials");
    this.metadataFile = path.join(this.credentialsDir, "passkeys.metadata.json");
    this.vaultFile = path.join(this.credentialsDir, "passkeys.vault.json");
    this.auditLogFile = path.join(options.baseDir, "logs", "credential-audit.jsonl");
    this.safeStorage = options.safeStorage ?? createUnavailableSafeStorageAdapter();
    this.platform = options.platform ?? process.platform;
    this.autoRespondEnabled = options.autoRespondEnabled !== false;
    this.onAudit = options.onAudit;
    this.auditLogMaxBytes = Math.max(4096, options.auditLogMaxBytes ?? DEFAULT_AUDIT_LOG_MAX_BYTES);
    this.now = options.now ?? (() => new Date());

    fs.mkdirSync(this.credentialsDir, { recursive: true, mode: RESTRICTED_DIR_MODE });
    this.loadFromDisk();
  }

  public isEncryptionAvailable(): boolean {
    try {
      return Boolean(this.safeStorage.isEncryptionAvailable());
    } catch {
      return false;
    }
  }

  public getStorageBackend(): CredentialStorageBackend {
    if (!this.isEncryptionAvailable()) {
      return "unavailable";
    }
    if (this.safeStorage.backendKind) {
      return this.safeStorage.backendKind;
    }
    return this.platform === "darwin" ? "keychain" : "os_safe_storage";
  }

  public isAutoRespondEnabled(): boolean {
    return this.autoRespondEnabled;
  }

  public isEffectiveAutoRespondEnabled(): boolean {
    return this.autoRespondEnabled && this.isEncryptionAvailable();
  }

  public setAutoRespondEnabled(enabled: boolean): PasskeyToggleResult {
    const next = Boolean(enabled);
    this.autoRespondEnabled = next;
    const effective = this.isEffectiveAutoRespondEnabled();
    this.recordAudit({
      action: "passkey_auto_respond_toggle",
      allowed: true,
      reason: `autoRespond=${next},effective=${effective}`,
    });
    return {
      ok: true,
      autoRespondEnabled: next,
      effectiveEnabled: effective,
    };
  }

  public getStatus(): PasskeyVaultStatus {
    const encryptionAvailable = this.isEncryptionAvailable();
    const backend = this.getStorageBackend();
    return {
      encryptionAvailable,
      backend,
      count: this.metadataItems.length,
      autoRespondEnabled: this.autoRespondEnabled,
      effectiveEnabled: this.autoRespondEnabled && encryptionAvailable,
      warning: encryptionAvailable
        ? null
        : "OS Keychain / Electron safeStorage encryption is unavailable. Passkey registration and automatic WebAuthn authentication are disabled to prevent plaintext private key exposure.",
    };
  }

  public getVaultSnapshot(): PasskeyVaultSnapshot {
    const status = this.getStatus();
    const backend = status.backend;
    const passkeys = this.metadataItems.map((item) => this.toPasskeyView(item, backend));
    return { status, passkeys };
  }

  /**
   * Returns metadata-only passkey entries for read-only agent MCP tools (`list_credentials`).
   * NEVER returns `privateKey`, raw `userHandle`, full raw `credentialId`, or ciphertext.
   */
  public listForAgent(options?: {
    query?: string;
    domainUrl?: string;
    recordAudit?: boolean;
  }): {
    status: PasskeyVaultStatus;
    totalCount: number;
    passkeys: Array<{
      id: string;
      rp_id: string;
      user_name: string;
      user_display_name: string;
      credential_id_preview: string;
      is_resident: boolean;
      sign_count: number;
      origin: string | null;
      has_private_key: boolean;
      created_at: string;
      updated_at: string;
      last_used_at: string | null;
    }>;
  } {
    const snapshot = this.getVaultSnapshot();
    const query = (options?.query ?? "").trim().toLowerCase();
    const domainUrl = (options?.domainUrl ?? "").trim();

    let filtered = snapshot.passkeys;
    if (query) {
      filtered = filtered.filter(
        (p) =>
          p.rpId.toLowerCase().includes(query) ||
          p.userName.toLowerCase().includes(query) ||
          p.userDisplayName.toLowerCase().includes(query) ||
          (p.origin ?? "").toLowerCase().includes(query),
      );
    }
    if (domainUrl) {
      filtered = filtered.filter((p) => doesUrlMatchRpId(domainUrl, p.rpId).allowed);
    }

    if (options?.recordAudit) {
      this.recordAudit({
        action: "passkey_list",
        allowed: true,
        reason: `matched=${filtered.length},total=${snapshot.passkeys.length}`,
      });
    }

    return {
      status: snapshot.status,
      totalCount: snapshot.passkeys.length,
      passkeys: filtered.map((p) => ({
        id: p.id,
        rp_id: p.rpId,
        user_name: p.userName,
        user_display_name: p.userDisplayName,
        credential_id_preview: p.credentialIdPreview,
        is_resident: p.isResidentCredential,
        sign_count: p.signCount,
        origin: p.origin,
        has_private_key: p.hasPrivateKey,
        created_at: p.createdAt,
        updated_at: p.updatedAt,
        last_used_at: p.lastUsedAt,
      })),
    };
  }

  /**
   * Validates origin/RP ID match and fail-closed encryption, then encrypts and persists
   * a newly created WebAuthn credential emitted by CDP `WebAuthn.credentialAdded`.
   */
  public saveFromWebAuthnEvent(
    input: PasskeyRegistrationInput,
    currentUrl: string | null | undefined,
  ): PasskeySaveResult {
    const rawPrivateKey = typeof input.privateKey === "string" ? input.privateKey.trim() : "";
    const rawUserHandle = typeof input.userHandle === "string" ? input.userHandle.trim() : "";
    const rawLargeBlob = typeof input.largeBlob === "string" ? input.largeBlob.trim() : "";
    const secretsToScrub = [rawPrivateKey, rawUserHandle, rawLargeBlob];

    const rpMatch = doesUrlMatchRpId(currentUrl, input.rpId);
    if (!rpMatch.allowed || !rpMatch.normalizedRpId) {
      const code: PasskeyErrorCode = !rpMatch.normalizedRpId
        ? "invalid_rp_id"
        : rpMatch.origin === null && !rpMatch.currentHost
          ? "insecure_origin"
          : "rp_id_mismatch";
      this.recordAudit({
        action: "passkey_register_denied",
        rpId: rpMatch.normalizedRpId ?? sanitizePasskeyDisplayText(input.rpId, 64),
        targetHost: rpMatch.currentHost,
        allowed: false,
        reason: code,
      });
      return {
        ok: false,
        code,
        error: rpMatch.reason ?? "Passkey registration denied: origin does not match RP ID.",
      };
    }

    if (!isValidBase64Field(input.credentialId) || !isValidBase64Field(rawPrivateKey)) {
      this.recordAudit({
        action: "passkey_register_denied",
        rpId: rpMatch.normalizedRpId,
        targetHost: rpMatch.currentHost,
        allowed: false,
        reason: "invalid_credential",
      });
      return {
        ok: false,
        code: "invalid_credential",
        error: "Invalid WebAuthn credentialId or privateKey payload.",
      };
    }

    if (!this.isEncryptionAvailable()) {
      this.recordAudit({
        action: "passkey_register_denied",
        rpId: rpMatch.normalizedRpId,
        targetHost: rpMatch.currentHost,
        allowed: false,
        reason: "encryption_unavailable",
      });
      return {
        ok: false,
        code: "encryption_unavailable",
        error:
          "OS Keychain / Electron safeStorage encryption is unavailable. Refusing to store passkey private key in plaintext.",
      };
    }

    const credentialId = input.credentialId.trim();
    const rpId = rpMatch.normalizedRpId;
    const isResidentCredential = Boolean(input.isResidentCredential);
    const userName = sanitizePasskeyDisplayText(input.userName, 160);
    const userDisplayName = sanitizePasskeyDisplayText(input.userDisplayName, 160);
    const userHandleHash = hashUserHandle(rawUserHandle || undefined);
    const signCount =
      typeof input.signCount === "number" && Number.isFinite(input.signCount) && input.signCount >= 0
        ? Math.floor(input.signCount)
        : 0;
    const backupEligibility = input.backupEligibility !== false;
    const backupState = input.backupState !== false;
    const nowIso = this.now().toISOString();

    const secretPayload: DecryptedPasskeySecretPayload = {
      privateKey: rawPrivateKey,
      ...(rawUserHandle ? { userHandle: rawUserHandle } : {}),
      ...(rawLargeBlob ? { largeBlob: rawLargeBlob } : {}),
    };

    let encryptedEntry: PersistedPasskeyVaultEntry;
    try {
      const encryptedBuf = this.safeStorage.encryptString(JSON.stringify(secretPayload));
      if (!Buffer.isBuffer(encryptedBuf) || encryptedBuf.length === 0) {
        return {
          ok: false,
          code: "storage_error",
          error: "safeStorage returned an empty encrypted buffer for passkey.",
        };
      }
      encryptedEntry = {
        encoding: "safeStorage-base64",
        ciphertext: encryptedBuf.toString("base64"),
        updatedAt: nowIso,
      };
    } catch (err) {
      const msg = scrubRawSecretsFromText(
        err instanceof Error ? err.message : String(err),
        secretsToScrub,
      );
      this.recordAudit({
        action: "passkey_register_denied",
        rpId,
        targetHost: rpMatch.currentHost,
        allowed: false,
        reason: "storage_error",
      });
      return {
        ok: false,
        code: "storage_error",
        error: `Failed to encrypt passkey via safeStorage: ${msg}`,
      };
    }

    // Deduplicate exact (rpId, credentialId) OR CTAP2 resident-key replacement for same (rpId, userHandleHash)
    const existingExact = this.metadataItems.find(
      (item) => item.rpId === rpId && item.credentialId === credentialId,
    );
    const replacedIds: string[] = [];
    const nextItems = this.metadataItems.filter((item) => {
      if (item.rpId !== rpId) return true;
      if (item.credentialId === credentialId) return false;
      if (
        isResidentCredential &&
        item.isResidentCredential &&
        userHandleHash &&
        item.userHandleHash === userHandleHash
      ) {
        replacedIds.push(item.id);
        return false;
      }
      return true;
    });

    const id = existingExact ? existingExact.id : crypto.randomUUID();
    const nextMeta: PasskeyMetadata = {
      id,
      credentialId,
      rpId,
      userName: userName || existingExact?.userName || "",
      userDisplayName: userDisplayName || existingExact?.userDisplayName || "",
      userHandleHash: userHandleHash ?? existingExact?.userHandleHash ?? null,
      isResidentCredential,
      signCount: existingExact ? Math.max(existingExact.signCount, signCount) : signCount,
      backupEligibility,
      backupState,
      origin: rpMatch.origin ?? existingExact?.origin ?? null,
      createdAt: existingExact ? existingExact.createdAt : nowIso,
      updatedAt: nowIso,
      lastUsedAt: existingExact ? existingExact.lastUsedAt : null,
    };

    nextItems.unshift(nextMeta);

    const nextVault = { ...this.vaultEntries };
    for (const oldId of replacedIds) {
      delete nextVault[oldId];
    }
    nextVault[id] = encryptedEntry;

    try {
      // Persist encrypted vault BEFORE metadata so crashes never leave orphan metadata
      this.persistVault(nextVault, nowIso);
      this.persistMetadata(nextItems, nowIso);
      this.metadataItems = nextItems;
      this.vaultEntries = nextVault;
    } catch (err) {
      const msg = scrubRawSecretsFromText(
        err instanceof Error ? err.message : String(err),
        secretsToScrub,
      );
      return {
        ok: false,
        code: "storage_error",
        error: `Failed to persist passkey store: ${msg}`,
      };
    }

    this.recordAudit({
      action: "passkey_register",
      passkeyId: id,
      rpId,
      targetHost: rpMatch.currentHost,
      allowed: true,
      secretChanged: true,
      reason: isResidentCredential ? "resident" : "non_resident",
    });

    return {
      ok: true,
      passkey: this.toPasskeyView(nextMeta, this.getStorageBackend()),
      replacedIds,
    };
  }

  /**
   * Records a successful WebAuthn assertion emitted by CDP `WebAuthn.credentialAsserted`,
   * updating `signCount`, `lastUsedAt`, and the audit log.
   */
  public recordAssertion(
    input: {
      rpId: string;
      credentialId: string;
      signCount?: number;
    },
    currentUrl: string | null | undefined,
  ): PasskeyAssertionResult {
    const rpMatch = doesUrlMatchRpId(currentUrl, input.rpId);
    if (!rpMatch.allowed || !rpMatch.normalizedRpId) {
      this.recordAudit({
        action: "passkey_assert_denied",
        rpId: rpMatch.normalizedRpId ?? sanitizePasskeyDisplayText(input.rpId, 64),
        targetHost: rpMatch.currentHost,
        allowed: false,
        reason: "rp_id_mismatch",
      });
      return {
        ok: false,
        code: "rp_id_mismatch",
        error: rpMatch.reason ?? "Passkey assertion denied: origin does not match RP ID.",
      };
    }

    const rpId = rpMatch.normalizedRpId;
    const credId = typeof input.credentialId === "string" ? input.credentialId.trim() : "";
    const idx = this.metadataItems.findIndex(
      (item) => item.rpId === rpId && item.credentialId === credId,
    );
    if (idx === -1) {
      this.recordAudit({
        action: "passkey_assert_denied",
        rpId,
        targetHost: rpMatch.currentHost,
        allowed: false,
        reason: "not_found",
      });
      return {
        ok: false,
        code: "not_found",
        error: `Passkey not found for RP ID "${rpId}".`,
      };
    }

    const existing = this.metadataItems[idx]!;
    const nowIso = this.now().toISOString();
    const incomingSignCount =
      typeof input.signCount === "number" && Number.isFinite(input.signCount) && input.signCount >= 0
        ? Math.floor(input.signCount)
        : existing.signCount + 1;
    const nextSignCount = Math.max(existing.signCount + 1, incomingSignCount);

    const updated: PasskeyMetadata = {
      ...existing,
      signCount: nextSignCount,
      updatedAt: nowIso,
      lastUsedAt: nowIso,
    };

    const nextItems = [...this.metadataItems];
    nextItems[idx] = updated;

    try {
      this.persistMetadata(nextItems, nowIso);
      this.metadataItems = nextItems;
    } catch (err) {
      return {
        ok: false,
        code: "storage_error",
        error: `Failed to update passkey assertion metadata: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    this.recordAudit({
      action: "passkey_assert",
      passkeyId: updated.id,
      rpId,
      targetHost: rpMatch.currentHost,
      allowed: true,
      reason: `signCount=${nextSignCount}`,
    });

    return {
      ok: true,
      passkey: this.toPasskeyView(updated, this.getStorageBackend()),
    };
  }

  /**
   * Decrypts and returns ONLY passkeys whose `rpId` matches `currentUrl` (strictly secure
   * origin + exact-or-subdomain RP ID suffix check) for loading into a tab's CDP virtual
   * authenticator.
   *
   * Caller (Main-process CDP bridge) MUST NEVER log, return via IPC/MCP, or persist the
   * returned `privateKey` payloads.
   */
  public resolveCredentialsForUrl(
    currentUrl: string | null | undefined,
    options?: { recordAudit?: boolean },
  ): PasskeyResolveForUrlResult {
    const originCheck = evaluateWebAuthnSecureOrigin(currentUrl);
    if (!originCheck.secure || !originCheck.hostname || !originCheck.origin) {
      return {
        ok: true,
        originKey: null,
        currentHost: originCheck.hostname,
        credentials: [],
      };
    }

    if (!this.isEncryptionAvailable()) {
      return {
        ok: false,
        code: "encryption_unavailable",
        error: "OS Keychain / Electron safeStorage encryption is unavailable.",
        originKey: originCheck.origin,
        currentHost: originCheck.hostname,
        credentials: [],
      };
    }

    if (!this.autoRespondEnabled) {
      return {
        ok: true,
        originKey: originCheck.origin,
        currentHost: originCheck.hostname,
        credentials: [],
      };
    }

    const matchingMeta = this.metadataItems.filter(
      (item) => doesUrlMatchRpId(currentUrl, item.rpId).allowed,
    );
    if (matchingMeta.length === 0) {
      return {
        ok: true,
        originKey: originCheck.origin,
        currentHost: originCheck.hostname,
        credentials: [],
      };
    }

    const resolved: CdpWebAuthnCredentialPayload[] = [];
    for (const meta of matchingMeta) {
      const vaultEntry = this.vaultEntries[meta.id];
      if (!vaultEntry?.ciphertext) continue;
      try {
        const encryptedBuf = Buffer.from(vaultEntry.ciphertext, "base64");
        const decryptedJson = this.safeStorage.decryptString(encryptedBuf);
        const parsed = JSON.parse(decryptedJson) as Partial<DecryptedPasskeySecretPayload>;
        if (!isValidBase64Field(parsed.privateKey)) continue;
        resolved.push({
          credentialId: meta.credentialId,
          isResidentCredential: meta.isResidentCredential,
          rpId: meta.rpId,
          privateKey: parsed.privateKey.trim(),
          ...(typeof parsed.userHandle === "string" && parsed.userHandle.trim()
            ? { userHandle: parsed.userHandle.trim() }
            : {}),
          signCount: meta.signCount,
          ...(typeof parsed.largeBlob === "string" && parsed.largeBlob.trim()
            ? { largeBlob: parsed.largeBlob.trim() }
            : {}),
          backupEligibility: meta.backupEligibility,
          backupState: meta.backupState,
          ...(meta.userName ? { userName: meta.userName } : {}),
          ...(meta.userDisplayName ? { userDisplayName: meta.userDisplayName } : {}),
        });
      } catch {
        this.recordAudit({
          action: "passkey_assert_denied",
          passkeyId: meta.id,
          rpId: meta.rpId,
          targetHost: originCheck.hostname,
          allowed: false,
          reason: "decrypt_failed",
        });
      }
    }

    if (options?.recordAudit !== false && resolved.length > 0) {
      const rpIds = [...new Set(resolved.map((c) => c.rpId))];
      this.recordAudit({
        action: "passkey_load_for_origin",
        rpId: rpIds.length === 1 ? rpIds[0] : rpIds.join(","),
        targetHost: originCheck.hostname,
        allowed: true,
        reason: `loaded=${resolved.length}`,
      });
    }

    return {
      ok: true,
      originKey: originCheck.origin,
      currentHost: originCheck.hostname,
      credentials: resolved,
    };
  }

  public deleteWithCredentialInfo(passkeyId: string): PasskeyDeleteInternalResult {
    const trimmed = typeof passkeyId === "string" ? passkeyId.trim() : "";
    if (!trimmed) {
      return { ok: false, error: "Passkey ID is required." };
    }
    const idx = this.metadataItems.findIndex((item) => item.id === trimmed);
    if (idx === -1) {
      return { ok: false, error: "Passkey not found." };
    }

    const removed = this.metadataItems[idx]!;
    const nextItems = this.metadataItems.filter((item) => item.id !== removed.id);
    const nextVault = { ...this.vaultEntries };
    delete nextVault[removed.id];
    const nowIso = this.now().toISOString();

    try {
      this.persistMetadata(nextItems, nowIso);
      this.persistVault(nextVault, nowIso);
      this.metadataItems = nextItems;
      this.vaultEntries = nextVault;
    } catch (err) {
      return {
        ok: false,
        error: `Failed to delete passkey: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    this.recordAudit({
      action: "passkey_delete",
      passkeyId: removed.id,
      rpId: removed.rpId,
      allowed: true,
    });

    return {
      ok: true,
      deletedId: removed.id,
      deletedRpId: removed.rpId,
      deletedCredentialId: removed.credentialId,
    };
  }

  public delete(passkeyId: string): PasskeyDeleteResult {
    const res = this.deleteWithCredentialInfo(passkeyId);
    if (!res.ok) {
      return { ok: false, error: res.error };
    }
    return {
      ok: true,
      deletedId: res.deletedId,
      deletedRpId: res.deletedRpId,
    };
  }

  public recordAudit(entry: Omit<CredentialAuditEntry, "timestamp">): void {
    if (this.onAudit) {
      this.onAudit(entry);
      return;
    }
    const fullEntry: CredentialAuditEntry = {
      timestamp: this.now().toISOString(),
      ...entry,
    };
    try {
      const logDir = path.dirname(this.auditLogFile);
      fs.mkdirSync(logDir, { recursive: true, mode: RESTRICTED_DIR_MODE });
      if (fs.existsSync(this.auditLogFile)) {
        const stat = fs.statSync(this.auditLogFile);
        if (stat.size >= this.auditLogMaxBytes) {
          const rotated = `${this.auditLogFile}.1`;
          try {
            fs.renameSync(this.auditLogFile, rotated);
          } catch {
            // ignore rotation errors
          }
        }
      }
      fs.appendFileSync(this.auditLogFile, `${JSON.stringify(fullEntry)}\n`, {
        encoding: "utf8",
        mode: RESTRICTED_FILE_MODE,
      });
    } catch {
      // Audit logging must never crash passkey operations
    }
  }

  public readRecentAuditEntries(limit = 50): CredentialAuditEntry[] {
    try {
      if (!fs.existsSync(this.auditLogFile)) return [];
      const raw = fs.readFileSync(this.auditLogFile, "utf8");
      const lines = raw.split(/\r?\n/).filter(Boolean);
      const out: CredentialAuditEntry[] = [];
      for (const line of lines.slice(-Math.max(1, limit))) {
        try {
          const parsed = JSON.parse(line) as CredentialAuditEntry;
          if (parsed && typeof parsed.action === "string") {
            out.push(parsed);
          }
        } catch {
          // ignore malformed line
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  public reloadFromDisk(): void {
    this.loadFromDisk();
  }

  private toPasskeyView(
    item: PasskeyMetadata,
    backend: CredentialStorageBackend,
  ): PasskeyView {
    const hasPrivateKey = Boolean(this.vaultEntries[item.id]?.ciphertext);
    return {
      id: item.id,
      credentialIdPreview: formatPasskeyCredentialIdPreview(item.credentialId),
      rpId: item.rpId,
      userName: item.userName,
      userDisplayName: item.userDisplayName,
      isResidentCredential: item.isResidentCredential,
      signCount: item.signCount,
      backupEligibility: item.backupEligibility,
      backupState: item.backupState,
      origin: item.origin,
      hasPrivateKey,
      maskedPrivateKey: hasPrivateKey ? MASKED_CREDENTIAL_VALUE : "",
      storageBackend: backend,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      lastUsedAt: item.lastUsedAt,
    };
  }

  private loadFromDisk(): void {
    let loadedItems: PasskeyMetadata[] = [];
    try {
      if (fs.existsSync(this.metadataFile)) {
        const parsed = JSON.parse(
          fs.readFileSync(this.metadataFile, "utf8"),
        ) as Partial<PersistedPasskeyMetadataFile>;
        if (Array.isArray(parsed?.items)) {
          const seenIds = new Set<string>();
          const seenRpCred = new Set<string>();
          for (const rawItem of parsed.items) {
            const norm = normalizePersistedPasskeyMetadataItem(rawItem);
            if (!norm) continue;
            const rpCredKey = `${norm.rpId}\u0000${norm.credentialId}`;
            if (seenIds.has(norm.id) || seenRpCred.has(rpCredKey)) continue;
            seenIds.add(norm.id);
            seenRpCred.add(rpCredKey);
            loadedItems.push(norm);
          }
        }
      }
    } catch {
      loadedItems = [];
    }

    let loadedVault: Record<string, PersistedPasskeyVaultEntry> = {};
    try {
      if (fs.existsSync(this.vaultFile)) {
        const parsed = JSON.parse(
          fs.readFileSync(this.vaultFile, "utf8"),
        ) as Partial<PersistedPasskeyVaultFile>;
        if (parsed?.entries && typeof parsed.entries === "object" && !Array.isArray(parsed.entries)) {
          for (const [id, rawEntry] of Object.entries(parsed.entries)) {
            if (
              rawEntry &&
              typeof rawEntry === "object" &&
              rawEntry.encoding === "safeStorage-base64" &&
              typeof rawEntry.ciphertext === "string" &&
              rawEntry.ciphertext.length > 0
            ) {
              loadedVault[id] = {
                encoding: "safeStorage-base64",
                ciphertext: rawEntry.ciphertext,
                updatedAt:
                  typeof rawEntry.updatedAt === "string"
                    ? rawEntry.updatedAt
                    : this.now().toISOString(),
              };
            }
          }
        }
      }
    } catch {
      loadedVault = {};
    }

    this.metadataItems = loadedItems;
    this.vaultEntries = loadedVault;
  }

  private persistMetadata(items: readonly PasskeyMetadata[], updatedAt: string): void {
    const payload: PersistedPasskeyMetadataFile = {
      version: 1,
      updatedAt,
      items: items.map((item) => ({
        id: item.id,
        credentialId: item.credentialId,
        rpId: item.rpId,
        userName: item.userName,
        userDisplayName: item.userDisplayName,
        userHandleHash: item.userHandleHash ?? null,
        isResidentCredential: item.isResidentCredential,
        signCount: item.signCount,
        backupEligibility: item.backupEligibility,
        backupState: item.backupState,
        origin: item.origin,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        lastUsedAt: item.lastUsedAt,
      })),
    };
    writeFileAtomicallyRestricted(this.metadataFile, `${JSON.stringify(payload, null, 2)}\n`);
  }

  private persistVault(
    entries: Readonly<Record<string, PersistedPasskeyVaultEntry>>,
    updatedAt: string,
  ): void {
    const payload: PersistedPasskeyVaultFile = {
      version: 1,
      updatedAt,
      entries: { ...entries },
    };
    writeFileAtomicallyRestricted(this.vaultFile, `${JSON.stringify(payload, null, 2)}\n`);
  }
}
