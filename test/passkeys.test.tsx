import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserManager } from "../src/main/browser-manager.js";
import {
  BrowserWebAuthnManager,
  type WebAuthnCdpDebugger,
} from "../src/main/browser-webauthn-manager.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import { buildOrchestratorDeveloperInstructions } from "../src/main/controller/prompt-helpers.js";
import { redactSensitiveToolDetail } from "../src/main/controller/settings-ops.js";
import {
  createUnavailableSafeStorageAdapter,
  type SafeStorageAdapter,
} from "../src/main/credential-store.js";
import { LocalMCPServer } from "../src/main/local-mcp-server.js";
import { PasskeyStore } from "../src/main/passkey-store.js";
import { buildRemoteSnapshot } from "../src/main/remote-server.js";
import { StateStore } from "../src/main/state-store.js";
import {
  PasskeySettingsSection,
  SettingsModal,
} from "../src/renderer/components/SettingsModal.js";
import { filterPasskeyViews } from "../src/renderer/components/settings/PasskeySettingsSection.js";
import { reconcileAppSnapshot } from "../src/renderer/lib/snapshot-reconcile.js";
import { MASKED_CREDENTIAL_VALUE } from "../src/shared/credentials.js";
import {
  doesUrlMatchRpId,
  evaluateWebAuthnSecureOrigin,
  formatPasskeyCredentialIdPreview,
  normalizeRpId,
} from "../src/shared/passkeys.js";
import type { AppSnapshot, PasskeyVaultSnapshot, Project } from "../src/shared/types.js";

const JAPANESE_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;

const tempDirs: string[] = [];
const activeServers: LocalMCPServer[] = [];
const activeControllers: ConductorController[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createMockSafeStorage(options?: {
  available?: boolean;
  keyBytes?: Buffer;
  onDecrypt?: () => void;
}): SafeStorageAdapter & { setAvailable(next: boolean): void } {
  let available = options?.available ?? true;
  const masterKey = options?.keyBytes ?? crypto.randomBytes(32);

  return {
    backendKind: "keychain",
    setAvailable(next: boolean) {
      available = next;
    },
    isEncryptionAvailable() {
      return available;
    },
    encryptString(plainText: string): Buffer {
      if (!available) throw new Error("safeStorage unavailable");
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", masterKey, iv);
      const enc = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, enc]);
    },
    decryptString(encrypted: Buffer): string {
      options?.onDecrypt?.();
      if (!available) throw new Error("safeStorage unavailable");
      const iv = encrypted.subarray(0, 12);
      const tag = encrypted.subarray(12, 28);
      const ciphertext = encrypted.subarray(28);
      const decipher = crypto.createDecipheriv("aes-256-gcm", masterKey, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    },
  };
}

interface MockCdpCall {
  method: string;
  params?: Record<string, unknown>;
}

function createMockDebugger(options?: {
  attached?: boolean;
  rejectCtap21?: boolean;
}): WebAuthnCdpDebugger & {
  calls: MockCdpCall[];
  credentials: Map<string, Record<string, unknown>>;
  setAttached(next: boolean): void;
} {
  let attached = options?.attached ?? true;
  let authSeq = 0;
  const calls: MockCdpCall[] = [];
  const credentials = new Map<string, Record<string, unknown>>();

  return {
    calls,
    credentials,
    setAttached(next: boolean) {
      attached = next;
    },
    isAttached() {
      return attached;
    },
    async sendCommand(method: string, params?: Record<string, unknown>) {
      if (!attached) {
        throw new Error("Debugger is not attached");
      }
      calls.push({ method, params });
      if (method === "WebAuthn.addVirtualAuthenticator") {
        const opts = (params?.options ?? {}) as Record<string, unknown>;
        if (options?.rejectCtap21 && opts.ctap2Version === "ctap2_1") {
          throw new Error("Unknown field ctap2Version");
        }
        authSeq += 1;
        return { authenticatorId: `mock-auth-${authSeq}` };
      }
      if (method === "WebAuthn.clearCredentials") {
        credentials.clear();
        return {};
      }
      if (method === "WebAuthn.addCredential") {
        const cred = (params?.credential ?? {}) as Record<string, unknown>;
        const cid = String(cred.credentialId ?? "");
        if (credentials.has(cid)) {
          throw new Error("Duplicate credentialId");
        }
        credentials.set(cid, cred);
        return {};
      }
      if (method === "WebAuthn.removeCredential") {
        credentials.delete(String(params?.credentialId ?? ""));
        return {};
      }
      if (method === "WebAuthn.removeVirtualAuthenticator") {
        credentials.clear();
        return {};
      }
      return {};
    },
  };
}

async function callMcpTool(
  mcpUrl: string,
  bearerToken: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; payload: Record<string, unknown>; rawText: string }> {
  const res = await fetch(mcpUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${bearerToken}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Math.floor(Math.random() * 100_000) + 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  expect(res.status).toBe(200);
  const rpc = (await res.json()) as {
    result: { isError?: boolean; content: Array<{ text: string }> };
  };
  const rawText = rpc.result.content[0]?.text ?? "{}";
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    payload = { raw: rawText };
  }
  return { isError: Boolean(rpc.result.isError), payload, rawText };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.stop().catch(() => {});
  }
  while (activeControllers.length > 0) {
    const ctrl = activeControllers.pop()!;
    await ctrl.shutdown().catch(() => {});
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe("WebAuthn Passkeys — RP ID validation & domain matching", () => {
  it("normalizes valid RP IDs and rejects invalid domains, IPs, wildcards, and bare public suffixes", () => {
    expect(normalizeRpId("GitHub.com.")).toBe("github.com");
    expect(normalizeRpId("sub.example.com")).toBe("sub.example.com");
    expect(normalizeRpId("localhost")).toBe("localhost");
    expect(normalizeRpId("app.localhost")).toBe("app.localhost");

    expect(normalizeRpId("")).toBeNull();
    expect(normalizeRpId("com")).toBeNull();
    expect(normalizeRpId("co.jp")).toBeNull();
    expect(normalizeRpId("co.uk")).toBeNull();
    expect(normalizeRpId("*.github.com")).toBeNull();
    expect(normalizeRpId("https://github.com")).toBeNull();
    expect(normalizeRpId("github.com:443")).toBeNull();
    expect(normalizeRpId("127.0.0.1")).toBeNull();
    expect(normalizeRpId("[::1]")).toBeNull();
  });

  it("enforces secure WebAuthn origins and exact/subdomain RP ID matching", () => {
    expect(evaluateWebAuthnSecureOrigin("https://github.com/login").secure).toBe(true);
    expect(evaluateWebAuthnSecureOrigin("http://localhost:5173/auth").secure).toBe(true);
    expect(evaluateWebAuthnSecureOrigin("http://demo.localhost:3000/").secure).toBe(true);
    expect(evaluateWebAuthnSecureOrigin("http://github.com/login").secure).toBe(false);
    expect(evaluateWebAuthnSecureOrigin("file:///tmp/index.html").secure).toBe(false);
    expect(evaluateWebAuthnSecureOrigin("http://127.0.0.1:3000/").secure).toBe(false);
    expect(evaluateWebAuthnSecureOrigin("about:blank").secure).toBe(false);

    // Exact & subdomain suffix matching
    expect(doesUrlMatchRpId("https://github.com/login", "github.com").allowed).toBe(true);
    expect(doesUrlMatchRpId("https://gist.github.com/settings", "github.com").allowed).toBe(true);
    expect(doesUrlMatchRpId("http://localhost:8080/passkey", "localhost").allowed).toBe(true);
    expect(doesUrlMatchRpId("http://app.localhost:8080/", "localhost").allowed).toBe(true);

    // Rejects lookalike / cross-domain / insecure HTTP / parent-of-subdomain
    expect(doesUrlMatchRpId("https://evil-github.com/login", "github.com").allowed).toBe(false);
    expect(doesUrlMatchRpId("https://github.com.evil.com/login", "github.com").allowed).toBe(false);
    expect(doesUrlMatchRpId("http://github.com/login", "github.com").allowed).toBe(false);
    expect(doesUrlMatchRpId("https://example.com/login", "auth.example.com").allowed).toBe(false);
  });

  it("formats short non-sensitive credential ID previews", () => {
    expect(formatPasskeyCredentialIdPreview("N4L0juk5X865HZokA7Y+d3vRDH7DodoyV4baqdkEOGg=")).toBe(
      "N4L0juk5…OGg=",
    );
    expect(formatPasskeyCredentialIdPreview("shortId123")).toBe("shortId123");
  });
});

describe("WebAuthn Passkeys — Encrypted PasskeyStore persistence, domain guard & zero-leak", () => {
  const SAMPLE_PRIV_KEY =
    "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgSuperSecretPrivateKeyBytes0123456789ABCDEF=";
  const SAMPLE_USER_HANDLE = "dXNlci1zZWNyZXQtaGFuZGxlLTk5OQ==";
  const SAMPLE_CRED_ID = "Q3JlZElkR2l0SHViMDEyMzQ1Njc4OTAxMjM0NTY3ODk=";

  it("encrypts private keys via safeStorage, persists across reloads, and never exposes raw secrets", () => {
    const dir = makeTempDir("conductor-passkey-store-");
    const keyBytes = crypto.randomBytes(32);
    let decryptCalls = 0;
    const mockSafe = createMockSafeStorage({
      keyBytes,
      onDecrypt: () => {
        decryptCalls += 1;
      },
    });
    let currentTime = new Date("2026-12-16T09:00:00.000Z");

    const store = new PasskeyStore({
      baseDir: dir,
      safeStorage: mockSafe,
      now: () => currentTime,
    });

    const saved = store.saveFromWebAuthnEvent(
      {
        credentialId: SAMPLE_CRED_ID,
        rpId: "github.com",
        privateKey: SAMPLE_PRIV_KEY,
        isResidentCredential: true,
        signCount: 1,
        userHandle: SAMPLE_USER_HANDLE,
        userName: "alice@example.com",
        userDisplayName: "Alice Example",
        backupEligibility: true,
        backupState: true,
      },
      "https://github.com/settings/passkeys",
    );

    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.passkey.rpId).toBe("github.com");
    expect(saved.passkey.userName).toBe("alice@example.com");
    expect(saved.passkey.maskedPrivateKey).toBe(MASKED_CREDENTIAL_VALUE);
    expect(saved.passkey.hasPrivateKey).toBe(true);
    expect(saved.passkey.origin).toBe("https://github.com");

    // Zero-leak on disk (metadata, vault, and audit log)
    const rawMetadata = fs.readFileSync(store.metadataFile, "utf8");
    const rawVault = fs.readFileSync(store.vaultFile, "utf8");
    const rawAudit = fs.readFileSync(store.auditLogFile, "utf8");
    expect(rawMetadata).not.toContain(SAMPLE_PRIV_KEY);
    expect(rawMetadata).not.toContain(SAMPLE_USER_HANDLE);
    expect(rawVault).not.toContain(SAMPLE_PRIV_KEY);
    expect(rawVault).not.toContain(SAMPLE_USER_HANDLE);
    expect(rawAudit).not.toContain(SAMPLE_PRIV_KEY);
    expect(rawAudit).not.toContain(SAMPLE_USER_HANDLE);

    // Zero-leak in UI snapshot and agent metadata list
    const snapJson = JSON.stringify(store.getVaultSnapshot());
    const agentJson = JSON.stringify(store.listForAgent({ recordAudit: true }));
    expect(snapJson).not.toContain(SAMPLE_PRIV_KEY);
    expect(snapJson).not.toContain(SAMPLE_USER_HANDLE);
    expect(agentJson).not.toContain(SAMPLE_PRIV_KEY);
    expect(agentJson).not.toContain(SAMPLE_USER_HANDLE);

    // Non-matching domain returns 0 credentials and performs ZERO decryptions
    const evilResolved = store.resolveCredentialsForUrl("https://evil-github.com/login");
    expect(evilResolved.ok).toBe(true);
    expect(evilResolved.credentials).toEqual([]);
    expect(decryptCalls).toBe(0);

    // Reload from disk in a fresh PasskeyStore instance
    const reloaded = new PasskeyStore({
      baseDir: dir,
      safeStorage: createMockSafeStorage({ keyBytes }),
      now: () => currentTime,
    });
    expect(reloaded.getVaultSnapshot().passkeys).toHaveLength(1);

    // Matching origin decrypts exact CDP credential payload
    const resolved = reloaded.resolveCredentialsForUrl("https://gist.github.com/login");
    expect(resolved.ok).toBe(true);
    expect(resolved.credentials).toHaveLength(1);
    expect(resolved.credentials[0]).toMatchObject({
      credentialId: SAMPLE_CRED_ID,
      rpId: "github.com",
      privateKey: SAMPLE_PRIV_KEY,
      userHandle: SAMPLE_USER_HANDLE,
      userName: "alice@example.com",
      userDisplayName: "Alice Example",
      isResidentCredential: true,
      signCount: 1,
    });

    // Record assertion increments signCount and updates lastUsedAt
    currentTime = new Date("2026-12-16T09:15:00.000Z");
    const asserted = reloaded.recordAssertion(
      { rpId: "github.com", credentialId: SAMPLE_CRED_ID, signCount: 2 },
      "https://github.com/session",
    );
    expect(asserted.ok).toBe(true);
    if (asserted.ok) {
      expect(asserted.passkey.signCount).toBe(2);
      expect(asserted.passkey.lastUsedAt).toBe("2026-12-16T09:15:00.000Z");
    }

    // Mismatched origin assertion is denied and audited
    const badAssert = reloaded.recordAssertion(
      { rpId: "github.com", credentialId: SAMPLE_CRED_ID, signCount: 3 },
      "https://evil.com/login",
    );
    expect(badAssert.ok).toBe(false);

    const audits = reloaded.readRecentAuditEntries(20);
    expect(audits.some((a) => a.action === "passkey_register" && a.rpId === "github.com")).toBe(true);
    expect(audits.some((a) => a.action === "passkey_load_for_origin" && a.targetHost === "gist.github.com")).toBe(true);
    expect(audits.some((a) => a.action === "passkey_assert" && a.rpId === "github.com")).toBe(true);
    expect(audits.some((a) => a.action === "passkey_assert_denied" && a.reason === "rp_id_mismatch")).toBe(true);

    // Delete purges both metadata and vault ciphertext
    const deleted = reloaded.delete(saved.passkey.id);
    expect(deleted.ok).toBe(true);
    expect(reloaded.getVaultSnapshot().passkeys).toHaveLength(0);
    expect(reloaded.resolveCredentialsForUrl("https://github.com").credentials).toEqual([]);
  });

  it("replaces stale resident credential for identical (rpId, userHandle) per CTAP2 spec while keeping distinct accounts", () => {
    const dir = makeTempDir("conductor-passkey-dedup-");
    const store = new PasskeyStore({
      baseDir: dir,
      safeStorage: createMockSafeStorage(),
    });

    const first = store.saveFromWebAuthnEvent(
      {
        credentialId: "CredOne11111111111111==",
        rpId: "localhost",
        privateKey: SAMPLE_PRIV_KEY,
        isResidentCredential: true,
        userHandle: SAMPLE_USER_HANDLE,
        userName: "alice@example.com",
      },
      "http://localhost:3000",
    );
    expect(first.ok).toBe(true);

    // Second registration for same (rpId, userHandle) replaces the first
    const replaced = store.saveFromWebAuthnEvent(
      {
        credentialId: "CredTwo22222222222222==",
        rpId: "localhost",
        privateKey: SAMPLE_PRIV_KEY,
        isResidentCredential: true,
        userHandle: SAMPLE_USER_HANDLE,
        userName: "alice@example.com",
      },
      "http://localhost:3000",
    );
    expect(replaced.ok).toBe(true);
    if (replaced.ok && first.ok) {
      expect(replaced.replacedIds).toEqual([first.passkey.id]);
    }
    expect(store.getVaultSnapshot().passkeys).toHaveLength(1);

    // Different userHandle creates a second passkey
    const secondUser = store.saveFromWebAuthnEvent(
      {
        credentialId: "CredBob33333333333333==",
        rpId: "localhost",
        privateKey: SAMPLE_PRIV_KEY,
        isResidentCredential: true,
        userHandle: "Ym9iLXVzZXItaGFuZGxl",
        userName: "bob@example.com",
      },
      "http://localhost:3000",
    );
    expect(secondUser.ok).toBe(true);
    expect(store.getVaultSnapshot().passkeys).toHaveLength(2);
  });

  it("fails closed when safeStorage encryption is unavailable and scrubs secrets from encryption errors", () => {
    const dir = makeTempDir("conductor-passkey-failclosed-");
    const unavailable = new PasskeyStore({
      baseDir: dir,
      safeStorage: createUnavailableSafeStorageAdapter(),
    });

    expect(unavailable.getStatus().encryptionAvailable).toBe(false);
    expect(unavailable.getStatus().effectiveEnabled).toBe(false);

    const reg = unavailable.saveFromWebAuthnEvent(
      {
        credentialId: SAMPLE_CRED_ID,
        rpId: "github.com",
        privateKey: SAMPLE_PRIV_KEY,
        isResidentCredential: true,
      },
      "https://github.com/login",
    );
    expect(reg.ok).toBe(false);
    if (!reg.ok) {
      expect(reg.code).toBe("encryption_unavailable");
    }
    expect(fs.existsSync(unavailable.vaultFile)).toBe(false);

    // Encryption error scrubbing
    const throwingSafe: SafeStorageAdapter = {
      backendKind: "custom",
      isEncryptionAvailable: () => true,
      encryptString: (plainText: string) => {
        throw new Error(`Keychain crashed while encrypting payload=${plainText}`);
      },
      decryptString: () => {
        throw new Error("decrypt error");
      },
    };
    const throwingStore = new PasskeyStore({
      baseDir: makeTempDir("conductor-passkey-scrub-"),
      safeStorage: throwingSafe,
    });
    const failed = throwingStore.saveFromWebAuthnEvent(
      {
        credentialId: SAMPLE_CRED_ID,
        rpId: "github.com",
        privateKey: SAMPLE_PRIV_KEY,
        userHandle: SAMPLE_USER_HANDLE,
        isResidentCredential: true,
      },
      "https://github.com/login",
    );
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error).not.toContain(SAMPLE_PRIV_KEY);
      expect(failed.error).not.toContain(SAMPLE_USER_HANDLE);
    }
  });
});

describe("WebAuthn Passkeys — BrowserWebAuthnManager CDP lifecycle & origin isolation", () => {
  const KEY_GH = "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHGithubPrivKeyBase64Value0001==";
  const KEY_LOCAL = "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHLocalPrivKeyBase64Value0002==";

  it("enables CDP virtual authenticator, scopes credentials strictly per origin, persists registrations, and syncs toggles/deletions", async () => {
    const dir = makeTempDir("conductor-webauthn-mgr-");
    const store = new PasskeyStore({
      baseDir: dir,
      safeStorage: createMockSafeStorage(),
    });

    // Pre-seed a github.com passkey and a localhost passkey
    const ghSaved = store.saveFromWebAuthnEvent(
      {
        credentialId: "GhCredId0001==",
        rpId: "github.com",
        privateKey: KEY_GH,
        isResidentCredential: true,
        userName: "gh-user",
        signCount: 4,
      },
      "https://github.com/settings",
    );
    const localSaved = store.saveFromWebAuthnEvent(
      {
        credentialId: "LocalCredId0002==",
        rpId: "localhost",
        privateKey: KEY_LOCAL,
        isResidentCredential: true,
        userName: "local-dev",
        signCount: 1,
      },
      "http://localhost:5173/register",
    );
    expect(ghSaved.ok && localSaved.ok).toBe(true);

    let changeCount = 0;
    const manager = new BrowserWebAuthnManager({
      passkeyStore: store,
      onPasskeysChanged: () => {
        changeCount += 1;
      },
    });

    let tab1Url = "https://github.com/login";
    const dbg1 = createMockDebugger();
    await manager.onDebuggerAttached({
      tabId: "tab-1",
      getUrl: () => tab1Url,
      getDebugger: () => dbg1,
    });

    // Only github.com passkey loaded; localhost passkey is NOT loaded!
    expect(manager.getTabRuntimeState("tab-1")?.enabled).toBe(true);
    expect([...dbg1.credentials.keys()]).toEqual(["GhCredId0001=="]);
    expect(dbg1.calls.some((c) => c.method === "WebAuthn.enable")).toBe(true);
    expect(dbg1.calls.some((c) => c.method === "WebAuthn.addVirtualAuthenticator")).toBe(true);

    // Same-origin navigation does NOT redundantly clear/re-add credentials
    const callsBeforeSameOrigin = dbg1.calls.length;
    tab1Url = "https://github.com/session";
    await manager.onTabWillNavigate("tab-1", tab1Url);
    await manager.onTabNavigated("tab-1", tab1Url);
    expect(dbg1.calls.length).toBe(callsBeforeSameOrigin);

    // Cross-origin navigation to evil.com immediately clears github.com credentials
    tab1Url = "https://evil.com/phish";
    await manager.onTabWillNavigate("tab-1", tab1Url);
    expect([...dbg1.credentials.keys()]).toEqual([]);

    // Navigating to localhost loads ONLY localhost passkey
    tab1Url = "http://localhost:5173/login";
    await manager.onTabNavigated("tab-1", tab1Url);
    expect([...dbg1.credentials.keys()]).toEqual(["LocalCredId0002=="]);

    // Open sibling tab-2 on localhost
    const dbg2 = createMockDebugger();
    await manager.onDebuggerAttached({
      tabId: "tab-2",
      getUrl: () => "http://localhost:5173/dashboard",
      getDebugger: () => dbg2,
    });
    expect([...dbg2.credentials.keys()]).toEqual(["LocalCredId0002=="]);

    // Simulate WebAuthn.credentialAdded on tab-1 (new passkey registered on localhost)
    const authId1 = manager.getTabRuntimeState("tab-1")!.authenticatorId!;
    const handledAdd = manager.handleCdpEvent("tab-1", "WebAuthn.credentialAdded", {
      authenticatorId: authId1,
      credential: {
        credentialId: "NewLocalCred0003==",
        rpId: "localhost",
        privateKey: "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHNewLocalPrivKey0003==",
        isResidentCredential: true,
        userHandle: "bmV3LXVzZXI=",
        userName: "new@localhost",
        userDisplayName: "New User",
        signCount: 1,
      },
    });
    expect(handledAdd).toBe(true);
    expect(changeCount).toBeGreaterThanOrEqual(1);
    await manager.waitForTabSync("tab-2");
    expect([...dbg2.credentials.keys()].sort()).toEqual([
      "LocalCredId0002==",
      "NewLocalCred0003==",
    ]);

    // Spoofed WebAuthn.credentialAdded claiming rpId: "github.com" while tab is on localhost is rejected & purged
    manager.handleCdpEvent("tab-1", "WebAuthn.credentialAdded", {
      authenticatorId: authId1,
      credential: {
        credentialId: "SpoofedCred9999==",
        rpId: "github.com",
        privateKey: "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHSpoofKey9999==",
        isResidentCredential: true,
        signCount: 1,
      },
    });
    await manager.waitForTabSync("tab-1");
    expect(store.getVaultSnapshot().passkeys.some((p) => p.credentialIdPreview.startsWith("Spoofed"))).toBe(false);
    expect(
      dbg1.calls.some(
        (c) => c.method === "WebAuthn.removeCredential" && c.params?.credentialId === "SpoofedCred9999==",
      ),
    ).toBe(true);

    // Simulate WebAuthn.credentialAsserted updates signCount in store
    manager.handleCdpEvent("tab-1", "WebAuthn.credentialAsserted", {
      authenticatorId: authId1,
      credential: {
        credentialId: "LocalCredId0002==",
        rpId: "localhost",
        signCount: 2,
      },
    });
    const updatedLocal = store
      .getVaultSnapshot()
      .passkeys.find((p) => p.userName === "local-dev");
    expect(updatedLocal?.signCount).toBe(2);
    expect(updatedLocal?.lastUsedAt).not.toBeNull();

    // Deleting a passkey immediately purges it from active virtual authenticators
    if (localSaved.ok) {
      const del = store.deleteWithCredentialInfo(localSaved.passkey.id);
      expect(del.ok).toBe(true);
      await manager.onPasskeyDeleted(del.deletedRpId!, del.deletedCredentialId);
      expect(dbg1.credentials.has("LocalCredId0002==")).toBe(false);
      expect(dbg2.credentials.has("LocalCredId0002==")).toBe(false);
    }

    // Toggling autoRespond OFF disables virtual authenticator cleanly across all tabs
    store.setAutoRespondEnabled(false);
    await manager.syncAllTabs({ force: true });
    expect(manager.getTabRuntimeState("tab-1")?.enabled).toBe(false);
    expect(manager.getTabRuntimeState("tab-2")?.enabled).toBe(false);
    expect(dbg1.calls.some((c) => c.method === "WebAuthn.removeVirtualAuthenticator")).toBe(true);
    expect(dbg1.calls.some((c) => c.method === "WebAuthn.disable")).toBe(true);

    // Toggling autoRespond back ON re-enables and restores matching credentials
    store.setAutoRespondEnabled(true);
    await manager.syncAllTabs({ force: true });
    expect(manager.getTabRuntimeState("tab-1")?.enabled).toBe(true);
    expect([...dbg1.credentials.keys()]).toEqual(["NewLocalCred0003=="]);
  });

  it("falls back to minimal CTAP2 options if CTAP 2.1 flags are rejected, and stays disabled when encryption is unavailable", async () => {
    const dir = makeTempDir("conductor-webauthn-fallback-");
    const mockSafe = createMockSafeStorage();
    const store = new PasskeyStore({ baseDir: dir, safeStorage: mockSafe });
    const manager = new BrowserWebAuthnManager({ passkeyStore: store });

    const dbgFallback = createMockDebugger({ rejectCtap21: true });
    await manager.onDebuggerAttached({
      tabId: "tab-fallback",
      getUrl: () => "https://example.com",
      getDebugger: () => dbgFallback,
    });
    expect(manager.getTabRuntimeState("tab-fallback")?.enabled).toBe(true);

    // Now disable encryption -> fail-closed tears down virtual authenticator
    mockSafe.setAvailable(false);
    await manager.syncAllTabs({ force: true });
    expect(manager.getTabRuntimeState("tab-fallback")?.enabled).toBe(false);
  });
});

describe("WebAuthn Passkeys — ConductorController, MCP list_credentials, Remote Snapshot & UI", () => {
  const RAW_PRIVATE_KEY = "MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHTopSecretControllerKey888==";
  const RAW_USER_HANDLE = "Y29udHJvbGxlci1zZWNyZXQtdXNlcg==";

  it("integrates with ConductorController, persists toggle, exposes metadata-only MCP list_credentials, and guarantees zero leak", async () => {
    const dir = makeTempDir("conductor-ctrl-passkey-");
    const stateStore = new StateStore(dir);
    const mockSafe = createMockSafeStorage();
    const syncSpy = vi.fn().mockResolvedValue(undefined);
    const deleteNotifySpy = vi.fn().mockResolvedValue(undefined);

    const mockBrowser = {
      restore: vi.fn(),
      getTabs: () => [],
      getActiveTabId: () => null,
      isPickingElement: () => false,
      setCredentialStore: vi.fn(),
      setPasskeyStore: vi.fn(),
      syncWebAuthnAllTabs: syncSpy,
      notifyPasskeyDeleted: deleteNotifySpy,
      destroyAll: vi.fn(),
    } as unknown as BrowserManager;

    const controller = new ConductorController({
      store: stateStore,
      browser: mockBrowser,
      safeStorage: mockSafe,
      onSnapshot: () => {},
    });
    activeControllers.push(controller);

    // Save a passkey via PasskeyStore
    const saved = controller.getPasskeyStore().saveFromWebAuthnEvent(
      {
        credentialId: "CtrlPasskeyId001==",
        rpId: "example.com",
        privateKey: RAW_PRIVATE_KEY,
        userHandle: RAW_USER_HANDLE,
        userName: "yuta@example.com",
        userDisplayName: "Yuta",
        isResidentCredential: true,
        signCount: 3,
      },
      "https://auth.example.com/register",
    );
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    // Zero leak in desktop AppSnapshot and mobile buildRemoteSnapshot
    const snap = controller.getSnapshot();
    expect(snap.passkeys?.passkeys).toHaveLength(1);
    expect(snap.passkeys?.status.autoRespondEnabled).toBe(true);
    expect(JSON.stringify(snap)).not.toContain(RAW_PRIVATE_KEY);
    expect(JSON.stringify(snap)).not.toContain(RAW_USER_HANDLE);

    const remoteSnap = buildRemoteSnapshot(snap);
    expect(JSON.stringify(remoteSnap)).not.toContain(RAW_PRIVATE_KEY);
    expect(JSON.stringify(remoteSnap)).not.toContain(RAW_USER_HANDLE);
    expect(remoteSnap).not.toHaveProperty("passkeys");

    // reconcileAppSnapshot preserves reference when unchanged and updates when changed
    const sameSnap = reconcileAppSnapshot(snap, { ...snap });
    expect(sameSnap.passkeys).toBe(snap.passkeys);

    // Toggle autoRespond OFF persists to disk and notifies BrowserManager
    const toggled = await controller.setPasskeyAutoRespond(false);
    expect(toggled.ok).toBe(true);
    expect(toggled.autoRespondEnabled).toBe(false);
    expect(toggled.effectiveEnabled).toBe(false);
    expect(syncSpy).toHaveBeenCalled();

    const persisted = stateStore.load();
    expect(persisted.passkeyAutoRespondEnabled).toBe(false);

    // Re-enable for MCP check
    await controller.setPasskeyAutoRespond(true);

    // Verify orchestrator instructions and redaction
    expect(buildOrchestratorDeveloperInstructions("ja")).toContain("Passkey");
    const redacted = redactSensitiveToolDetail(
      JSON.stringify({ privateKey: RAW_PRIVATE_KEY, userHandle: RAW_USER_HANDLE }),
    );
    expect(redacted).not.toContain(RAW_PRIVATE_KEY);
    expect(redacted).not.toContain(RAW_USER_HANDLE);

    // Real HTTP JSON-RPC MCP call to `list_credentials`
    const mcpHandler = (
      controller as unknown as {
        handleMCPToolCall: (
          name: string,
          args: Record<string, unknown>,
        ) => Promise<{ text: string; isError?: boolean }>;
      }
    ).handleMCPToolCall.bind(controller);
    const mcpServer = new LocalMCPServer([], (name, args) => mcpHandler(name, args));
    activeServers.push(mcpServer);
    const mcpUrl = await mcpServer.start();

    const listed = await callMcpTool(mcpUrl, mcpServer.bearerToken, "list_credentials", {
      domain: "app.example.com",
    });
    expect(listed.isError).toBe(false);
    expect(listed.rawText).not.toContain(RAW_PRIVATE_KEY);
    expect(listed.rawText).not.toContain(RAW_USER_HANDLE);
    expect(listed.payload.passkey_auto_respond_enabled).toBe(true);
    expect(listed.payload.passkey_effective_enabled).toBe(true);
    expect(listed.payload.passkey_count).toBe(1);
    const passkeys = listed.payload.passkeys as Array<Record<string, unknown>>;
    expect(passkeys[0]).toMatchObject({
      rp_id: "example.com",
      user_name: "yuta@example.com",
      user_display_name: "Yuta",
      is_resident: true,
      sign_count: 3,
      has_private_key: true,
    });
    expect(passkeys[0]).not.toHaveProperty("privateKey");
    expect(passkeys[0]).not.toHaveProperty("private_key");
    expect(passkeys[0]).not.toHaveProperty("userHandle");
    expect(passkeys[0]).not.toHaveProperty("user_handle");

    // Domain mismatch excludes passkey
    const unmatched = await callMcpTool(mcpUrl, mcpServer.bearerToken, "list_credentials", {
      domain: "other.org",
    });
    expect(unmatched.payload.passkey_count).toBe(0);

    // Delete via controller notifies browserManager and updates snapshot
    const delRes = await controller.deletePasskey(saved.passkey.id);
    expect(delRes.ok).toBe(true);
    expect(deleteNotifySpy).toHaveBeenCalledWith("example.com", "CtrlPasskeyId001==");
    expect(controller.getPasskeys().passkeys).toHaveLength(0);
  });

  it("renders PasskeySettingsSection and SettingsModal cleanly in JA and EN with zero secret leak", () => {
    const sampleVault: PasskeyVaultSnapshot = {
      status: {
        encryptionAvailable: true,
        backend: "keychain",
        count: 2,
        autoRespondEnabled: true,
        effectiveEnabled: true,
        warning: null,
      },
      passkeys: [
        {
          id: "pk-1",
          credentialIdPreview: "N4L0juk5…OGg=",
          rpId: "github.com",
          userName: "yuta@example.com",
          userDisplayName: "Yuta Goto",
          isResidentCredential: true,
          signCount: 5,
          backupEligibility: true,
          backupState: true,
          origin: "https://github.com",
          hasPrivateKey: true,
          maskedPrivateKey: MASKED_CREDENTIAL_VALUE,
          storageBackend: "keychain",
          createdAt: "2026-12-15T10:00:00.000Z",
          updatedAt: "2026-12-16T02:30:00.000Z",
          lastUsedAt: "2026-12-16T02:30:00.000Z",
        },
        {
          id: "pk-2",
          credentialIdPreview: "ZyuW2ZD2…ygQ=",
          rpId: "localhost",
          userName: "dev@localhost",
          userDisplayName: "",
          isResidentCredential: false,
          signCount: 1,
          backupEligibility: false,
          backupState: false,
          origin: "http://localhost:5173",
          hasPrivateKey: true,
          maskedPrivateKey: MASKED_CREDENTIAL_VALUE,
          storageBackend: "keychain",
          createdAt: "2026-12-16T01:00:00.000Z",
          updatedAt: "2026-12-16T01:00:00.000Z",
          lastUsedAt: null,
        },
      ],
    };

    // Search filter helper
    expect(filterPasskeyViews(sampleVault.passkeys, "github")).toHaveLength(1);
    expect(filterPasskeyViews(sampleVault.passkeys, "dev@localhost")).toHaveLength(1);
    expect(filterPasskeyViews(sampleVault.passkeys, "nomatch")).toHaveLength(0);

    // JA render
    const jaHtml = renderToStaticMarkup(
      <PasskeySettingsSection vault={sampleVault} locale="ja" />,
    );
    expect(jaHtml).toContain("パスキー（WebAuthn）");
    expect(jaHtml).toContain("自動応答 ON");
    expect(jaHtml).toContain("github.com");
    expect(jaHtml).toContain("yuta@example.com");
    expect(jaHtml).toContain(MASKED_CREDENTIAL_VALUE);
    expect(jaHtml).toContain("passkey-row-github.com");

    // EN render of PasskeySettingsSection contains zero Japanese characters
    const enSectionHtml = renderToStaticMarkup(
      <PasskeySettingsSection vault={sampleVault} locale="en" />,
    );
    expect(enSectionHtml).toContain("Passkeys (WebAuthn)");
    expect(enSectionHtml).toContain("Auto-respond ON");
    expect(enSectionHtml).toContain("github.com");
    expect(enSectionHtml).not.toMatch(JAPANESE_CHAR_RE);

    // SettingsModal integrates PasskeySettingsSection cleanly
    const modalHtml = renderToStaticMarkup(
      <SettingsModal
        defaultIntegrationMode="feature-branch"
        preferredLanguage="en"
        locale="en"
        projects={[] as Project[]}
        passkeys={sampleVault}
        onClose={() => {}}
        onSetDefaultIntegrationMode={() => {}}
        onSetProjectIntegrationMode={() => {}}
      />,
    );
    expect(modalHtml).toContain("passkeys-settings-section");
    expect(modalHtml).toContain("Passkeys (WebAuthn)");
    expect(modalHtml).toContain("github.com");

    // Fail-closed unavailable encryption state shows warning & disables switch
    const unavailableVault: PasskeyVaultSnapshot = {
      status: {
        encryptionAvailable: false,
        backend: "unavailable",
        count: 0,
        autoRespondEnabled: true,
        effectiveEnabled: false,
        warning: "Unavailable",
      },
      passkeys: [],
    };
    const warnHtml = renderToStaticMarkup(
      <PasskeySettingsSection vault={unavailableVault} locale="ja" />,
    );
    expect(warnHtml).toContain("passkeys-unavailable-warning");
    expect(warnHtml).toContain("自動応答 OFF");
    expect(warnHtml).toContain("disabled");
    expect(warnHtml).toContain("passkeys-empty-state");
  });
});
