import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  MASKED_CREDENTIAL_VALUE,
  evaluateCredentialDomainAccess,
  formatCredentialRef,
  normalizeAllowedDomainPattern,
  normalizeCredentialKey,
  normalizeCredentialLabel,
  normalizeCredentialMemo,
  parseAllowedDomainsInput,
  scrubRawSecretsFromText,
  validateCredentialKey,
  type CredentialAuditEntry,
  type CredentialBulkImportItem,
  type CredentialBulkImportItemError,
  type CredentialBulkImportResult,
  type CredentialDeleteResult,
  type CredentialErrorCode,
  type CredentialImportConflictStrategy,
  type CredentialMetadata,
  type CredentialMutationResult,
  type CredentialStorageBackend,
  type CredentialUpsertInput,
  type CredentialVaultSnapshot,
  type CredentialVaultStatus,
  type CredentialView,
} from "../shared/credentials.js";

export interface SafeStorageAdapter {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
  getSelectedStorageBackend?(): string;
  /** Optional explicit backend label override (mainly for tests / diagnostics). */
  backendKind?: CredentialStorageBackend;
}

export interface CredentialStoreOptions {
  /** Base conductor-data directory (stores under `<baseDir>/credentials/` and `<baseDir>/logs/`). */
  baseDir: string;
  /** Injectable OS safeStorage adapter (Electron `safeStorage` in production; mock in tests). */
  safeStorage?: SafeStorageAdapter | null;
  /** Optional platform override for backend labeling (defaults to `process.platform`). */
  platform?: NodeJS.Platform;
  /** Optional audit log max bytes before rotation (default 512 KiB). */
  auditLogMaxBytes?: number;
  /** Optional clock override for deterministic tests. */
  now?: () => Date;
}

interface PersistedMetadataFile {
  version: 1;
  updatedAt: string;
  items: CredentialMetadata[];
  neverSaveDomains?: string[];
}

interface PersistedVaultEntry {
  encoding: "safeStorage-base64";
  ciphertext: string;
  updatedAt: string;
}

interface PersistedVaultFile {
  version: 1;
  updatedAt: string;
  entries: Record<string, PersistedVaultEntry>;
}

export type CredentialInjectionPrecheckResult =
  | {
      ok: true;
      metadata: CredentialMetadata;
      ref: string;
      currentHost: string | null;
      matchedPattern: string | null;
    }
  | {
      ok: false;
      code: CredentialErrorCode;
      error: string;
      ref: string;
      currentHost: string | null;
    };

export type CredentialResolveResult =
  | {
      ok: true;
      secret: string;
      metadata: CredentialMetadata;
      ref: string;
      currentHost: string | null;
      matchedPattern: string | null;
    }
  | {
      ok: false;
      code: CredentialErrorCode;
      error: string;
      ref: string;
      currentHost: string | null;
    };

const DEFAULT_AUDIT_LOG_MAX_BYTES = 512 * 1024;
const RESTRICTED_DIR_MODE = 0o700;
const RESTRICTED_FILE_MODE = 0o600;

/**
 * Fail-closed fallback adapter used when Electron `safeStorage` is unavailable
 * (e.g. headless Node environment or missing OS keyring).
 * NEVER stores or returns plaintext.
 */
export function createUnavailableSafeStorageAdapter(
  reason = "OS encrypted credential storage (safeStorage) is not available in this environment.",
): SafeStorageAdapter {
  return {
    backendKind: "unavailable",
    isEncryptionAvailable: () => false,
    encryptString: () => {
      throw new Error(reason);
    },
    decryptString: () => {
      throw new Error(reason);
    },
  };
}

/**
 * Wraps Electron's `safeStorage` module with fail-closed Linux `basic_text` protection
 * and macOS Keychain backend labeling.
 */
export function createElectronSafeStorageAdapter(
  electronSafeStorage: {
    isEncryptionAvailable(): boolean;
    encryptString(plainText: string): Buffer;
    decryptString(encrypted: Buffer): string;
    getSelectedStorageBackend?: () => string;
  },
  platform: NodeJS.Platform = process.platform,
): SafeStorageAdapter {
  const isAvailable = (): boolean => {
    try {
      if (!electronSafeStorage.isEncryptionAvailable()) {
        return false;
      }
      if (platform === "linux" && typeof electronSafeStorage.getSelectedStorageBackend === "function") {
        const backend = electronSafeStorage.getSelectedStorageBackend();
        // Electron's `basic_text` on Linux uses a hardcoded key, not a real OS keystore.
        if (backend === "basic_text" || backend === "unknown") {
          return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  };

  return {
    backendKind: platform === "darwin" ? "keychain" : "os_safe_storage",
    isEncryptionAvailable: isAvailable,
    encryptString: (plainText: string) => {
      if (!isAvailable()) {
        throw new Error("Electron safeStorage encryption is currently unavailable.");
      }
      return electronSafeStorage.encryptString(plainText);
    },
    decryptString: (encrypted: Buffer) => {
      if (!isAvailable()) {
        throw new Error("Electron safeStorage decryption is currently unavailable.");
      }
      return electronSafeStorage.decryptString(encrypted);
    },
    getSelectedStorageBackend: () => {
      try {
        return electronSafeStorage.getSelectedStorageBackend?.() ?? "unknown";
      } catch {
        return "unknown";
      }
    },
  };
}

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

function normalizePersistedMetadataItem(raw: unknown): CredentialMetadata | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : null;
  const rawKey = typeof rec.key === "string" ? rec.key : "";
  const validatedKey = validateCredentialKey(rawKey);
  if (!id || !validatedKey.ok) return null;
  const label = normalizeCredentialLabel(typeof rec.label === "string" ? rec.label : validatedKey.key);
  const { domains } = parseAllowedDomainsInput(
    Array.isArray(rec.allowedDomains)
      ? rec.allowedDomains.filter((d): d is string => typeof d === "string")
      : [],
  );
  const memo = normalizeCredentialMemo(typeof rec.memo === "string" ? rec.memo : "");
  const nowIso = new Date().toISOString();
  const createdAt = typeof rec.createdAt === "string" && rec.createdAt ? rec.createdAt : nowIso;
  const updatedAt = typeof rec.updatedAt === "string" && rec.updatedAt ? rec.updatedAt : createdAt;

  return {
    id,
    key: validatedKey.key,
    label: label || validatedKey.key,
    allowedDomains: domains,
    memo,
    createdAt,
    updatedAt,
  };
}

/**
 * Main-process encrypted credential store backed by Electron `safeStorage` (macOS Keychain).
 *
 * Security invariants:
 * - Metadata (`credentials/metadata.json`) and encrypted secret payloads
 *   (`credentials/secrets.vault.json`, mode 0600) are stored in separate files.
 * - Plaintext secrets are NEVER written to disk, logs, audit trails, IPC payloads, or snapshots.
 * - Fails closed when `safeStorage.isEncryptionAvailable()` is false.
 */
export class CredentialStore {
  public readonly credentialsDir: string;
  public readonly metadataFile: string;
  public readonly vaultFile: string;
  public readonly auditLogFile: string;

  private readonly safeStorage: SafeStorageAdapter;
  private readonly platform: NodeJS.Platform;
  private readonly auditLogMaxBytes: number;
  private readonly now: () => Date;

  private metadataItems: CredentialMetadata[] = [];
  private vaultEntries: Record<string, PersistedVaultEntry> = {};
  private neverSaveDomains: string[] = [];

  constructor(options: CredentialStoreOptions) {
    this.credentialsDir = path.join(options.baseDir, "credentials");
    this.metadataFile = path.join(this.credentialsDir, "metadata.json");
    this.vaultFile = path.join(this.credentialsDir, "secrets.vault.json");
    this.auditLogFile = path.join(options.baseDir, "logs", "credential-audit.jsonl");
    this.safeStorage = options.safeStorage ?? createUnavailableSafeStorageAdapter();
    this.platform = options.platform ?? process.platform;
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

  public getStatus(): CredentialVaultStatus {
    const encryptionAvailable = this.isEncryptionAvailable();
    const backend = this.getStorageBackend();
    return {
      encryptionAvailable,
      backend,
      count: this.metadataItems.length,
      warning: encryptionAvailable
        ? null
        : "OS Keychain / Electron safeStorage encryption is unavailable. Storing or injecting secrets is disabled to prevent plaintext exposure.",
    };
  }

  public getVaultSnapshot(): CredentialVaultSnapshot {
    const status = this.getStatus();
    const backend = status.backend;
    const credentials: CredentialView[] = this.metadataItems.map((item) => {
      const hasSecret = Boolean(this.vaultEntries[item.id]?.ciphertext);
      return {
        ...item,
        allowedDomains: [...item.allowedDomains],
        ref: formatCredentialRef(item.key),
        maskedValue: hasSecret ? MASKED_CREDENTIAL_VALUE : "",
        hasSecret,
        storageBackend: backend,
      };
    });
    return {
      status,
      credentials,
      ...(this.neverSaveDomains.length > 0
        ? { neverSaveDomains: [...this.neverSaveDomains] }
        : {}),
    };
  }

  public getNeverSaveDomains(): string[] {
    return [...this.neverSaveDomains];
  }

  public isDomainNeverSave(urlOrDomain: string | null | undefined): boolean {
    if (typeof urlOrDomain !== "string" || !urlOrDomain.trim()) return false;
    const normalized = normalizeAllowedDomainPattern(urlOrDomain);
    if (!normalized) return false;
    return this.neverSaveDomains.includes(normalized);
  }

  public addNeverSaveDomain(
    urlOrDomain: string,
  ): { ok: boolean; domain?: string; error?: string } {
    const normalized = normalizeAllowedDomainPattern(urlOrDomain);
    if (!normalized) {
      return { ok: false, error: "Invalid domain for never-save list." };
    }
    if (!this.neverSaveDomains.includes(normalized)) {
      const nextDomains = [...this.neverSaveDomains, normalized];
      const nowIso = this.now().toISOString();
      try {
        this.persistMetadata(this.metadataItems, nowIso, nextDomains);
        this.neverSaveDomains = nextDomains;
      } catch (err) {
        return {
          ok: false,
          error: `Failed to persist never-save domain: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      this.recordAudit({
        action: "never_save_add",
        targetHost: normalized,
        allowed: true,
      });
    }
    return { ok: true, domain: normalized };
  }

  public removeNeverSaveDomain(
    urlOrDomain: string,
  ): { ok: boolean; domain?: string; error?: string } {
    const normalized = normalizeAllowedDomainPattern(urlOrDomain);
    if (!normalized) {
      return { ok: false, error: "Invalid domain for never-save list." };
    }
    if (this.neverSaveDomains.includes(normalized)) {
      const nextDomains = this.neverSaveDomains.filter((d) => d !== normalized);
      const nowIso = this.now().toISOString();
      try {
        this.persistMetadata(this.metadataItems, nowIso, nextDomains);
        this.neverSaveDomains = nextDomains;
      } catch (err) {
        return {
          ok: false,
          error: `Failed to persist never-save domain removal: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      this.recordAudit({
        action: "never_save_remove",
        targetHost: normalized,
        allowed: true,
      });
    }
    return { ok: true, domain: normalized };
  }

  /**
   * Returns metadata-only credential entries for read-only agent MCP tools (`list_credentials`).
   * NEVER returns secrets, ciphertexts, or secret lengths.
   */
  public listForAgent(options?: { recordAudit?: boolean }): {
    status: CredentialVaultStatus;
    credentials: Array<{
      key: string;
      ref: string;
      label: string;
      allowed_domains: string[];
      memo: string;
      has_secret: boolean;
      created_at: string;
      updated_at: string;
    }>;
  } {
    const snapshot = this.getVaultSnapshot();
    if (options?.recordAudit !== false) {
      this.recordAudit({
        action: "list",
        allowed: true,
        reason: `count=${snapshot.credentials.length}`,
      });
    }
    return {
      status: snapshot.status,
      credentials: snapshot.credentials.map((c) => ({
        key: c.key,
        ref: c.ref,
        label: c.label,
        allowed_domains: [...c.allowedDomains],
        memo: c.memo,
        has_secret: c.hasSecret,
        created_at: c.createdAt,
        updated_at: c.updatedAt,
      })),
    };
  }

  public findMetadataByKey(rawKey: string): CredentialMetadata | null {
    const key = normalizeCredentialKey(rawKey);
    if (!key) return null;
    const found = this.metadataItems.find((item) => item.key === key);
    return found ? { ...found, allowedDomains: [...found.allowedDomains] } : null;
  }

  public getExistingKeySet(): Set<string> {
    return new Set(this.metadataItems.map((item) => item.key));
  }

  /**
   * Bulk-imports credentials with atomic vault+metadata persistence and fail-closed
   * encryption. Never writes or returns plaintext secrets.
   */
  public bulkImport(
    items: readonly CredentialBulkImportItem[],
    options?: {
      conflictStrategy?: CredentialImportConflictStrategy;
      source?: string;
    },
  ): CredentialBulkImportResult {
    const conflictStrategy: CredentialImportConflictStrategy =
      options?.conflictStrategy === "overwrite" ? "overwrite" : "skip";

    if (!Array.isArray(items) || items.length === 0) {
      return {
        ok: true,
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

    if (!this.isEncryptionAvailable()) {
      return {
        ok: false,
        code: "encryption_unavailable",
        error:
          "OS Keychain / Electron safeStorage encryption is unavailable. Refusing to store credentials in plaintext.",
        createdCount: 0,
        updatedCount: 0,
        skippedCount: 0,
        failedCount: items.length,
        importedKeys: [],
        updatedKeys: [],
        skippedKeys: [],
        errors: [],
      };
    }

    const nowIso = this.now().toISOString();
    const nextItems = [...this.metadataItems];
    const nextVault = { ...this.vaultEntries };
    const keyToIndex = new Map<string, number>();
    for (let i = 0; i < nextItems.length; i += 1) {
      keyToIndex.set(nextItems[i]!.key, i);
    }

    const createdItems: CredentialMetadata[] = [];
    const importedKeys: string[] = [];
    const updatedKeys: string[] = [];
    const skippedKeys: string[] = [];
    const errors: CredentialBulkImportItemError[] = [];
    const rawSecretsForScrub: string[] = [];

    for (const input of items) {
      const rawSecret = typeof input.secret === "string" ? input.secret : "";
      if (rawSecret.length > 0) {
        rawSecretsForScrub.push(rawSecret);
      }

      const validatedKey = validateCredentialKey(input.key ?? "");
      if (!validatedKey.ok) {
        errors.push({
          key: typeof input.key === "string" ? input.key.slice(0, 64) : "",
          code: "invalid_key",
          error: validatedKey.error,
        });
        continue;
      }
      const key = validatedKey.key;

      const label = normalizeCredentialLabel(input.label ?? "");
      if (!label) {
        errors.push({
          key,
          code: "missing_label",
          error: "Display name is required.",
        });
        continue;
      }

      if (rawSecret.length === 0) {
        errors.push({
          key,
          code: "missing_secret",
          error: "Secret value is required.",
        });
        continue;
      }

      const parsedDomains = parseAllowedDomainsInput(input.allowedDomains);
      if (parsedDomains.invalid.length > 0) {
        errors.push({
          key,
          code: "invalid_domain",
          error: `Invalid allowed domain pattern(s): ${parsedDomains.invalid.join(", ")}`,
        });
        continue;
      }

      const memo = normalizeCredentialMemo(input.memo);
      const existingIdx = keyToIndex.get(key);

      if (existingIdx !== undefined && conflictStrategy === "skip") {
        skippedKeys.push(key);
        continue;
      }

      let encryptedEntry: PersistedVaultEntry;
      try {
        const encryptedBuf = this.safeStorage.encryptString(rawSecret);
        if (!Buffer.isBuffer(encryptedBuf) || encryptedBuf.length === 0) {
          errors.push({
            key,
            code: "storage_error",
            error: "safeStorage returned an empty encrypted buffer.",
          });
          continue;
        }
        encryptedEntry = {
          encoding: "safeStorage-base64",
          ciphertext: encryptedBuf.toString("base64"),
          updatedAt: nowIso,
        };
      } catch (err) {
        const msg = scrubRawSecretsFromText(
          err instanceof Error ? err.message : String(err),
          [rawSecret],
        );
        errors.push({
          key,
          code: "storage_error",
          error: `Failed to encrypt credential via safeStorage: ${msg}`,
        });
        continue;
      }

      if (existingIdx !== undefined) {
        const existing = nextItems[existingIdx]!;
        nextItems[existingIdx] = {
          id: existing.id,
          key,
          label,
          allowedDomains: parsedDomains.domains,
          memo,
          createdAt: existing.createdAt,
          updatedAt: nowIso,
        };
        nextVault[existing.id] = encryptedEntry;
        updatedKeys.push(key);
      } else {
        const id = crypto.randomUUID();
        const meta: CredentialMetadata = {
          id,
          key,
          label,
          allowedDomains: parsedDomains.domains,
          memo,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        createdItems.push(meta);
        nextItems.push(meta);
        keyToIndex.set(key, nextItems.length - 1);
        nextVault[id] = encryptedEntry;
        importedKeys.push(key);
      }
    }

    // Place newly imported items at the top (preserving their import order)
    const finalItems =
      createdItems.length > 0
        ? [
            ...createdItems,
            ...nextItems.slice(0, nextItems.length - createdItems.length),
          ]
        : nextItems;

    if (importedKeys.length > 0 || updatedKeys.length > 0) {
      try {
        // Persist vault before metadata so a crash never leaves metadata without ciphertext
        this.persistVault(nextVault, nowIso);
        this.persistMetadata(finalItems, nowIso);
        this.metadataItems = finalItems;
        this.vaultEntries = nextVault;
      } catch (err) {
        const msg = scrubRawSecretsFromText(
          err instanceof Error ? err.message : String(err),
          rawSecretsForScrub,
        );
        return {
          ok: false,
          code: "storage_error",
          error: `Failed to persist credential store: ${msg}`,
          createdCount: 0,
          updatedCount: 0,
          skippedCount: skippedKeys.length,
          failedCount: items.length - skippedKeys.length,
          importedKeys: [],
          updatedKeys: [],
          skippedKeys,
          errors,
        };
      }
    }

    this.recordAudit({
      action: "import",
      allowed: true,
      secretChanged: importedKeys.length > 0 || updatedKeys.length > 0,
      reason: `source=${options?.source ?? "bulk"},strategy=${conflictStrategy},created=${importedKeys.length},updated=${updatedKeys.length},skipped=${skippedKeys.length},failed=${errors.length}`,
    });

    return {
      ok: true,
      createdCount: importedKeys.length,
      updatedCount: updatedKeys.length,
      skippedCount: skippedKeys.length,
      failedCount: errors.length,
      importedKeys,
      updatedKeys,
      skippedKeys,
      errors,
    };
  }

  public upsert(input: CredentialUpsertInput): CredentialMutationResult {
    const validatedKey = validateCredentialKey(input.key ?? "");
    if (!validatedKey.ok) {
      return { ok: false, code: "invalid_key", error: validatedKey.error };
    }
    const key = validatedKey.key;
    const label = normalizeCredentialLabel(input.label ?? "");
    if (!label) {
      return { ok: false, code: "missing_label", error: "Display name is required." };
    }

    const parsedDomains = parseAllowedDomainsInput(input.allowedDomains);
    if (parsedDomains.invalid.length > 0) {
      return {
        ok: false,
        code: "invalid_domain",
        error: `Invalid allowed domain pattern(s): ${parsedDomains.invalid.join(", ")}`,
      };
    }

    const memo = normalizeCredentialMemo(input.memo);
    const existingIndex = input.id
      ? this.metadataItems.findIndex((item) => item.id === input.id)
      : -1;
    if (input.id && existingIndex === -1) {
      return { ok: false, code: "not_found", error: "Credential not found." };
    }

    const existing = existingIndex >= 0 ? this.metadataItems[existingIndex]! : null;
    const duplicate = this.metadataItems.find(
      (item) => item.key === key && (!existing || item.id !== existing.id),
    );
    if (duplicate) {
      return {
        ok: false,
        code: "duplicate_key",
        error: `Credential key "${formatCredentialRef(key)}" already exists.`,
      };
    }

    const rawSecret = typeof input.secret === "string" ? input.secret : "";
    const hasNewSecret = rawSecret.length > 0;
    const nowIso = this.now().toISOString();

    if (!existing && !hasNewSecret) {
      return {
        ok: false,
        code: "missing_secret",
        error: "Secret value is required when creating a new credential.",
      };
    }

    const id = existing ? existing.id : crypto.randomUUID();
    let encryptedEntry: PersistedVaultEntry | null = null;

    if (hasNewSecret) {
      if (!this.isEncryptionAvailable()) {
        return {
          ok: false,
          code: "encryption_unavailable",
          error:
            "OS Keychain / Electron safeStorage encryption is unavailable. Refusing to store credential in plaintext.",
        };
      }
      try {
        const encryptedBuf = this.safeStorage.encryptString(rawSecret);
        if (!Buffer.isBuffer(encryptedBuf) || encryptedBuf.length === 0) {
          return {
            ok: false,
            code: "storage_error",
            error: "safeStorage returned an empty encrypted buffer.",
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
          [rawSecret],
        );
        return {
          ok: false,
          code: "storage_error",
          error: `Failed to encrypt credential via safeStorage: ${msg}`,
        };
      }
    }

    const nextMeta: CredentialMetadata = {
      id,
      key,
      label,
      allowedDomains: parsedDomains.domains,
      memo,
      createdAt: existing ? existing.createdAt : nowIso,
      updatedAt: nowIso,
    };

    const nextItems = [...this.metadataItems];
    if (existingIndex >= 0) {
      nextItems[existingIndex] = nextMeta;
    } else {
      nextItems.unshift(nextMeta);
    }

    const nextVault = { ...this.vaultEntries };
    if (encryptedEntry) {
      nextVault[id] = encryptedEntry;
    }

    try {
      // Persist vault before metadata so a crash never leaves metadata without ciphertext
      if (encryptedEntry) {
        this.persistVault(nextVault, nowIso);
      }
      this.persistMetadata(nextItems, nowIso);
      this.metadataItems = nextItems;
      this.vaultEntries = nextVault;
    } catch (err) {
      const msg = scrubRawSecretsFromText(
        err instanceof Error ? err.message : String(err),
        [rawSecret],
      );
      return {
        ok: false,
        code: "storage_error",
        error: `Failed to persist credential store: ${msg}`,
      };
    }

    this.recordAudit({
      action: existing ? "update" : "create",
      credentialId: id,
      key,
      ref: formatCredentialRef(key),
      allowed: true,
      secretChanged: hasNewSecret,
    });

    const hasSecret = Boolean(this.vaultEntries[id]?.ciphertext);
    return {
      ok: true,
      credential: {
        ...nextMeta,
        allowedDomains: [...nextMeta.allowedDomains],
        ref: formatCredentialRef(key),
        maskedValue: hasSecret ? MASKED_CREDENTIAL_VALUE : "",
        hasSecret,
        storageBackend: this.getStorageBackend(),
      },
    };
  }

  public delete(idOrKey: string): CredentialDeleteResult {
    const trimmed = typeof idOrKey === "string" ? idOrKey.trim() : "";
    if (!trimmed) {
      return { ok: false, error: "Credential ID or key is required." };
    }
    const normalizedKey = normalizeCredentialKey(trimmed);
    const idx = this.metadataItems.findIndex(
      (item) => item.id === trimmed || item.key === normalizedKey,
    );
    if (idx === -1) {
      return { ok: false, error: "Credential not found." };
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
        error: `Failed to delete credential: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    this.recordAudit({
      action: "delete",
      credentialId: removed.id,
      key: removed.key,
      ref: formatCredentialRef(removed.key),
      allowed: true,
    });

    return {
      ok: true,
      deletedId: removed.id,
      deletedKey: removed.key,
    };
  }

  /**
   * Validates existence, allowedDomains, and encryption availability WITHOUT decrypting.
   */
  public precheckInjection(
    rawKey: string,
    currentUrl: string | null | undefined,
    options?: {
      targetSelector?: string;
      recordAuditOnDeny?: boolean;
      /** When true, credentials with empty `allowedDomains` are denied (strict browser autofill). */
      requireExplicitAllowedDomains?: boolean;
    },
  ): CredentialInjectionPrecheckResult {
    const key = normalizeCredentialKey(rawKey);
    const ref = formatCredentialRef(key || rawKey.trim());
    const meta = this.metadataItems.find((item) => item.key === key);
    if (!meta) {
      const error = `Credential not found: ${ref}`;
      if (options?.recordAuditOnDeny) {
        this.recordAudit({
          action: "inject_denied",
          key,
          ref,
          targetSelector: options.targetSelector ?? null,
          allowed: false,
          reason: "not_found",
        });
      }
      return { ok: false, code: "not_found", error, ref, currentHost: null };
    }

    if (options?.requireExplicitAllowedDomains && meta.allowedDomains.length === 0) {
      const domainInfo = evaluateCredentialDomainAccess([], currentUrl);
      const error = `Credential autofill denied for ${ref}: allowedDomains must be explicitly configured.`;
      if (options?.recordAuditOnDeny) {
        this.recordAudit({
          action: "inject_denied",
          credentialId: meta.id,
          key: meta.key,
          ref,
          targetHost: domainInfo.currentHost,
          targetSelector: options.targetSelector ?? null,
          allowed: false,
          reason: "allowed_domains_required",
        });
      }
      return {
        ok: false,
        code: "domain_not_allowed",
        error,
        ref,
        currentHost: domainInfo.currentHost,
      };
    }

    const domainCheck = evaluateCredentialDomainAccess(meta.allowedDomains, currentUrl);
    if (!domainCheck.allowed) {
      const error = `Credential injection denied for ${ref}: ${domainCheck.reason ?? "domain mismatch"}`;
      if (options?.recordAuditOnDeny) {
        this.recordAudit({
          action: "inject_denied",
          credentialId: meta.id,
          key: meta.key,
          ref,
          targetHost: domainCheck.currentHost,
          targetSelector: options.targetSelector ?? null,
          allowed: false,
          reason: "domain_not_allowed",
        });
      }
      return {
        ok: false,
        code: "domain_not_allowed",
        error,
        ref,
        currentHost: domainCheck.currentHost,
      };
    }

    const vaultEntry = this.vaultEntries[meta.id];
    if (!vaultEntry?.ciphertext) {
      const error = `Encrypted secret payload missing for ${ref}. Re-save the credential in Settings.`;
      if (options?.recordAuditOnDeny) {
        this.recordAudit({
          action: "inject_denied",
          credentialId: meta.id,
          key: meta.key,
          ref,
          targetHost: domainCheck.currentHost,
          targetSelector: options.targetSelector ?? null,
          allowed: false,
          reason: "missing_secret",
        });
      }
      return {
        ok: false,
        code: "missing_secret",
        error,
        ref,
        currentHost: domainCheck.currentHost,
      };
    }

    if (!this.isEncryptionAvailable()) {
      const error = `Cannot decrypt ${ref}: OS Keychain / Electron safeStorage encryption is unavailable.`;
      if (options?.recordAuditOnDeny) {
        this.recordAudit({
          action: "inject_denied",
          credentialId: meta.id,
          key: meta.key,
          ref,
          targetHost: domainCheck.currentHost,
          targetSelector: options.targetSelector ?? null,
          allowed: false,
          reason: "encryption_unavailable",
        });
      }
      return {
        ok: false,
        code: "encryption_unavailable",
        error,
        ref,
        currentHost: domainCheck.currentHost,
      };
    }

    return {
      ok: true,
      metadata: { ...meta, allowedDomains: [...meta.allowedDomains] },
      ref,
      currentHost: domainCheck.currentHost,
      matchedPattern: domainCheck.matchedPattern,
    };
  }

  /**
   * Validates domain access and decrypts the secret immediately before browser input injection.
   * Caller MUST never log, return, or persist the returned `secret`.
   */
  public resolveSecretForUrl(
    rawKey: string,
    currentUrl: string | null | undefined,
    options?: {
      targetSelector?: string;
      recordAuditOnDeny?: boolean;
      requireExplicitAllowedDomains?: boolean;
    },
  ): CredentialResolveResult {
    const precheck = this.precheckInjection(rawKey, currentUrl, {
      targetSelector: options?.targetSelector,
      recordAuditOnDeny: options?.recordAuditOnDeny ?? true,
      requireExplicitAllowedDomains: options?.requireExplicitAllowedDomains,
    });
    if (!precheck.ok) {
      return precheck;
    }

    const vaultEntry = this.vaultEntries[precheck.metadata.id]!;
    try {
      const encryptedBuf = Buffer.from(vaultEntry.ciphertext, "base64");
      const secret = this.safeStorage.decryptString(encryptedBuf);
      return {
        ok: true,
        secret,
        metadata: precheck.metadata,
        ref: precheck.ref,
        currentHost: precheck.currentHost,
        matchedPattern: precheck.matchedPattern,
      };
    } catch {
      const error = `Failed to decrypt ${precheck.ref} from OS Keychain / safeStorage.`;
      if (options?.recordAuditOnDeny !== false) {
        this.recordAudit({
          action: "inject_denied",
          credentialId: precheck.metadata.id,
          key: precheck.metadata.key,
          ref: precheck.ref,
          targetHost: precheck.currentHost,
          targetSelector: options?.targetSelector ?? null,
          allowed: false,
          reason: "decrypt_failed",
        });
      }
      return {
        ok: false,
        code: "decrypt_failed",
        error,
        ref: precheck.ref,
        currentHost: precheck.currentHost,
      };
    }
  }

  public recordAudit(entry: Omit<CredentialAuditEntry, "timestamp">): void {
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
      // Audit logging should never crash credential operations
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

  private loadFromDisk(): void {
    let loadedItems: CredentialMetadata[] = [];
    let loadedNeverSaveDomains: string[] = [];
    try {
      if (fs.existsSync(this.metadataFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.metadataFile, "utf8")) as Partial<PersistedMetadataFile>;
        if (Array.isArray(parsed?.items)) {
          const seenIds = new Set<string>();
          const seenKeys = new Set<string>();
          for (const rawItem of parsed.items) {
            const norm = normalizePersistedMetadataItem(rawItem);
            if (!norm) continue;
            if (seenIds.has(norm.id) || seenKeys.has(norm.key)) continue;
            seenIds.add(norm.id);
            seenKeys.add(norm.key);
            loadedItems.push(norm);
          }
        }
        if (Array.isArray(parsed?.neverSaveDomains)) {
          const seenDomains = new Set<string>();
          for (const rawDomain of parsed.neverSaveDomains) {
            if (typeof rawDomain !== "string") continue;
            const normDomain = normalizeAllowedDomainPattern(rawDomain);
            if (!normDomain || seenDomains.has(normDomain)) continue;
            seenDomains.add(normDomain);
            loadedNeverSaveDomains.push(normDomain);
          }
        }
      }
    } catch {
      loadedItems = [];
      loadedNeverSaveDomains = [];
    }

    let loadedVault: Record<string, PersistedVaultEntry> = {};
    try {
      if (fs.existsSync(this.vaultFile)) {
        const parsed = JSON.parse(fs.readFileSync(this.vaultFile, "utf8")) as Partial<PersistedVaultFile>;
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
    this.neverSaveDomains = loadedNeverSaveDomains;
  }

  private persistMetadata(
    items: readonly CredentialMetadata[],
    updatedAt: string,
    neverSaveDomains: readonly string[] = this.neverSaveDomains,
  ): void {
    const payload: PersistedMetadataFile = {
      version: 1,
      updatedAt,
      items: items.map((item) => ({
        id: item.id,
        key: item.key,
        label: item.label,
        allowedDomains: [...item.allowedDomains],
        memo: item.memo,
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      })),
      ...(neverSaveDomains.length > 0 ? { neverSaveDomains: [...neverSaveDomains] } : {}),
    };
    writeFileAtomicallyRestricted(this.metadataFile, `${JSON.stringify(payload, null, 2)}\n`);
  }

  private persistVault(
    entries: Readonly<Record<string, PersistedVaultEntry>>,
    updatedAt: string,
  ): void {
    const payload: PersistedVaultFile = {
      version: 1,
      updatedAt,
      entries: { ...entries },
    };
    writeFileAtomicallyRestricted(this.vaultFile, `${JSON.stringify(payload, null, 2)}\n`);
  }
}
