import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  executeBrowserTypeWithCredentials,
  type BrowserTypeDriver,
} from "../src/main/browser-credential-injector.js";
import type { BrowserManager } from "../src/main/browser-manager.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import { buildOrchestratorDeveloperInstructions } from "../src/main/controller/prompt-helpers.js";
import { redactSensitiveToolDetail } from "../src/main/controller/settings-ops.js";
import {
  CredentialStore,
  createElectronSafeStorageAdapter,
  createUnavailableSafeStorageAdapter,
  type SafeStorageAdapter,
} from "../src/main/credential-store.js";
import { LocalMCPServer, conductorMCPTools } from "../src/main/local-mcp-server.js";
import { buildRemoteSnapshot } from "../src/main/remote-server.js";
import { StateStore } from "../src/main/state-store.js";
import {
  CredentialsListView,
  CredentialsSettingsSection,
  SettingsModal,
} from "../src/renderer/components/SettingsModal.js";
import {
  MASKED_CREDENTIAL_VALUE,
  evaluateCredentialDomainAccess,
  filterCredentials,
  maskCredentialValue,
  normalizeAllowedDomainPattern,
  parseAllowedDomainsInput,
  parseCredentialSecretRef,
  scrubRawSecretsFromText,
  suggestCredentialKeyFromLabel,
  summarizeCredentialVault,
} from "../src/shared/credentials.js";
import { getFriendlyToolLabel } from "../src/shared/i18n.js";
import type { AppSnapshot, Project } from "../src/shared/types.js";

const JAPANESE_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;

const tempDirs: string[] = [];
const activeServers: LocalMCPServer[] = [];
const activeControllers: ConductorController[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * Deterministic AES-256-GCM test double simulating Electron `safeStorage` (macOS Keychain).
 */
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
  return {
    isError: Boolean(rpc.result.isError),
    payload,
    rawText,
  };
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

describe("Shared credential helpers: reference parsing, domain matching, and masking", () => {
  it("parses valid secret://<key> references and rejects malformed ones", () => {
    expect(parseCredentialSecretRef("plain text")).toBeNull();
    expect(parseCredentialSecretRef("secret://GitHub-Prod_01")).toEqual({
      ok: true,
      parsed: { key: "github-prod_01", ref: "secret://github-prod_01" },
    });
    expect(parseCredentialSecretRef("SECRET://aws.console")).toEqual({
      ok: true,
      parsed: { key: "aws.console", ref: "secret://aws.console" },
    });

    const malformed = parseCredentialSecretRef("secret://bad/path");
    expect(malformed).toMatchObject({ ok: false });
    const traversal = parseCredentialSecretRef("secret://foo..bar");
    expect(traversal).toMatchObject({ ok: false });
    const empty = parseCredentialSecretRef("secret://");
    expect(empty).toMatchObject({ ok: false });
    expect(suggestCredentialKeyFromLabel("GitHub Corp Login!")).toBe("github-corp-login");
  });

  it("normalizes allowedDomains patterns and rejects overly broad wildcards", () => {
    expect(normalizeAllowedDomainPattern("https://App.GitHub.com/login?next=/")).toBe(
      "app.github.com",
    );
    expect(normalizeAllowedDomainPattern("*.Corp.Example.com")).toBe("*.corp.example.com");
    expect(normalizeAllowedDomainPattern("localhost:3000")).toBe("localhost:3000");
    expect(normalizeAllowedDomainPattern("127.0.0.1:5173")).toBe("127.0.0.1:5173");
    expect(normalizeAllowedDomainPattern("*")).toBeNull();
    expect(normalizeAllowedDomainPattern("*.*")).toBeNull();
    expect(normalizeAllowedDomainPattern("*.com")).toBeNull();
    expect(normalizeAllowedDomainPattern("foo.*.example.com")).toBeNull();

    const parsed = parseAllowedDomainsInput("github.com, *.example.com\nlocalhost:3000, *, github.com");
    expect(parsed.domains).toEqual(["github.com", "*.example.com", "localhost:3000"]);
    expect(parsed.invalid).toEqual(["*"]);
  });

  it("enforces strict hostname, wildcard subdomain, port, and protocol matching", () => {
    // Exact host
    expect(evaluateCredentialDomainAccess(["github.com"], "https://github.com/login").allowed).toBe(
      true,
    );
    expect(
      evaluateCredentialDomainAccess(["github.com"], "https://evil-github.com/login").allowed,
    ).toBe(false);
    expect(
      evaluateCredentialDomainAccess(["github.com"], "https://sub.github.com/login").allowed,
    ).toBe(false);
    expect(
      evaluateCredentialDomainAccess(["github.com"], "https://github.com.attacker.test/").allowed,
    ).toBe(false);

    // Wildcard subdomain
    expect(
      evaluateCredentialDomainAccess(["*.example.com"], "https://app.example.com/auth").allowed,
    ).toBe(true);
    expect(
      evaluateCredentialDomainAccess(["*.example.com"], "https://a.b.example.com/auth").allowed,
    ).toBe(true);
    expect(
      evaluateCredentialDomainAccess(["*.example.com"], "https://example.com/auth").allowed,
    ).toBe(false);
    expect(
      evaluateCredentialDomainAccess(["*.example.com"], "https://evil-example.com/auth").allowed,
    ).toBe(false);

    // Explicit port
    expect(
      evaluateCredentialDomainAccess(["localhost:3000"], "http://localhost:3000/login").allowed,
    ).toBe(true);
    expect(
      evaluateCredentialDomainAccess(["localhost:3000"], "http://localhost:8080/login").allowed,
    ).toBe(false);

    // Non-http schemes blocked when domains configured; javascript/data always blocked
    expect(
      evaluateCredentialDomainAccess(["github.com"], "data:text/html,<input>").allowed,
    ).toBe(false);
    expect(evaluateCredentialDomainAccess(["github.com"], "about:blank").allowed).toBe(false);
    expect(evaluateCredentialDomainAccess([], "javascript:alert(1)").allowed).toBe(false);
    expect(evaluateCredentialDomainAccess([], "https://any.example.org/login").allowed).toBe(true);
  });

  it("masks secrets with fixed-length mask and scrubs raw secret values without hiding secret:// refs", () => {
    expect(maskCredentialValue("short")).toBe(MASKED_CREDENTIAL_VALUE);
    expect(maskCredentialValue("a-very-long-super-secret-password-123456")).toBe(
      MASKED_CREDENTIAL_VALUE,
    );
    expect(maskCredentialValue("")).toBe("");

    const scrubbed = scrubRawSecretsFromText("CDP failed while inserting MyS3cr3tP@ss! in #pw", [
      "MyS3cr3tP@ss!",
    ]);
    expect(scrubbed).not.toContain("MyS3cr3tP@ss!");
    expect(scrubbed).toContain(MASKED_CREDENTIAL_VALUE);

    // redactSensitiveToolDetail keeps safe `secret://<key>` references while redacting raw passwords
    const safeRefDetail = redactSensitiveToolDetail(
      '{"target":"e2","text":"secret://github-login","password":"secret://github-login"}',
    );
    expect(safeRefDetail).toContain("secret://github-login");

    const rawSecretDetail = redactSensitiveToolDetail(
      '{"password":"RawPassword999!","client_secret":"top-secret-xyz"}',
    );
    expect(rawSecretDetail).not.toContain("RawPassword999!");
    expect(rawSecretDetail).not.toContain("top-secret-xyz");
    expect(rawSecretDetail).toContain("••••••••");
  });
});

describe("CredentialStore: safeStorage encryption, file separation, and fail-closed fallback", () => {
  it("encrypts secrets via safeStorage, separates metadata from vault, never writes plaintext, and reloads cleanly", () => {
    const dir = makeTempDir("conductor-cred-store-");
    const mockSafeStorage = createMockSafeStorage();
    const rawSecret = "UltraSecret!Pass#2026-KeychainTest";

    const store = new CredentialStore({ baseDir: dir, safeStorage: mockSafeStorage });
    expect(store.isEncryptionAvailable()).toBe(true);
    expect(store.getStatus().backend).toBe("keychain");

    const created = store.upsert({
      key: "GitHub-Login",
      label: "GitHub Work Login",
      secret: rawSecret,
      allowedDomains: ["github.com", "*.github.com"],
      memo: "Primary engineering account",
    });
    expect(created.ok).toBe(true);
    expect(created.credential?.key).toBe("github-login");
    expect(created.credential?.ref).toBe("secret://github-login");
    expect(created.credential?.maskedValue).toBe(MASKED_CREDENTIAL_VALUE);
    expect(JSON.stringify(created)).not.toContain(rawSecret);

    // Verify metadata and vault files are separate and NEITHER contains plaintext secret
    const metadataRaw = fs.readFileSync(store.metadataFile, "utf8");
    const vaultRaw = fs.readFileSync(store.vaultFile, "utf8");
    expect(metadataRaw).toContain("github-login");
    expect(metadataRaw).toContain("GitHub Work Login");
    expect(metadataRaw).not.toContain(rawSecret);
    expect(metadataRaw).not.toContain("ciphertext");

    expect(vaultRaw).toContain("safeStorage-base64");
    expect(vaultRaw).not.toContain(rawSecret);
    expect(vaultRaw).not.toContain(Buffer.from(rawSecret, "utf8").toString("base64"));

    // Restrictive file permissions on POSIX
    if (process.platform !== "win32") {
      const vaultMode = fs.statSync(store.vaultFile).mode & 0o777;
      expect(vaultMode).toBe(0o600);
    }

    // Metadata-only edit preserves encrypted secret without re-entering it
    const updated = store.upsert({
      id: created.credential!.id,
      key: "github-login",
      label: "GitHub Enterprise Login",
      allowedDomains: ["github.com"],
      memo: "Updated memo",
    });
    expect(updated.ok).toBe(true);
    expect(updated.credential?.label).toBe("GitHub Enterprise Login");
    expect(updated.credential?.hasSecret).toBe(true);

    // Reload in a brand-new CredentialStore instance using the same safeStorage key
    const reloaded = new CredentialStore({ baseDir: dir, safeStorage: mockSafeStorage });
    const snap = reloaded.getVaultSnapshot();
    expect(snap.credentials).toHaveLength(1);
    expect(snap.credentials[0]?.label).toBe("GitHub Enterprise Login");
    expect(JSON.stringify(snap)).not.toContain(rawSecret);

    // Decrypt works on allowed domain and refuses disallowed domain
    const allowedRes = reloaded.resolveSecretForUrl("github-login", "https://github.com/login");
    expect(allowedRes.ok).toBe(true);
    if (allowedRes.ok) {
      expect(allowedRes.secret).toBe(rawSecret);
    }
    const deniedRes = reloaded.resolveSecretForUrl("github-login", "https://phishing.test/login");
    expect(deniedRes.ok).toBe(false);
    if (!deniedRes.ok) {
      expect(deniedRes.code).toBe("domain_not_allowed");
    }

    // Duplicate key rejected
    const dup = reloaded.upsert({
      key: "github-login",
      label: "Duplicate",
      secret: "another-secret",
    });
    expect(dup.ok).toBe(false);
    expect(dup.code).toBe("duplicate_key");

    // Delete removes from both metadata and vault files
    const del = reloaded.delete(created.credential!.id);
    expect(del.ok).toBe(true);
    expect(reloaded.getVaultSnapshot().credentials).toHaveLength(0);
    expect(JSON.parse(fs.readFileSync(reloaded.vaultFile, "utf8")).entries).toEqual({});

    // Audit log never contains raw secret
    const auditRaw = fs.readFileSync(reloaded.auditLogFile, "utf8");
    expect(auditRaw).not.toContain(rawSecret);
    expect(auditRaw).toContain("secret://github-login");
  });

  it("fails closed when safeStorage.isEncryptionAvailable() is false (never writes plaintext)", () => {
    const dir = makeTempDir("conductor-cred-unavail-");
    const store = new CredentialStore({
      baseDir: dir,
      safeStorage: createUnavailableSafeStorageAdapter(),
    });

    expect(store.isEncryptionAvailable()).toBe(false);
    expect(store.getStatus().backend).toBe("unavailable");
    expect(store.getStatus().warning).toBeTruthy();

    const attempt = store.upsert({
      key: "prod-token",
      label: "Prod Token",
      secret: "NeverWriteMeInPlaintext123",
      allowedDomains: ["api.example.com"],
    });
    expect(attempt.ok).toBe(false);
    expect(attempt.code).toBe("encryption_unavailable");
    expect(fs.existsSync(store.vaultFile)).toBe(false);

    // Linux Electron `basic_text` backend is also treated as fail-closed unavailable
    const linuxBasicAdapter = createElectronSafeStorageAdapter(
      {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(s),
        decryptString: (b) => b.toString("utf8"),
        getSelectedStorageBackend: () => "basic_text",
      },
      "linux",
    );
    expect(linuxBasicAdapter.isEncryptionAvailable()).toBe(false);
  });

  it("handles safeStorage turning unavailable after save and corrupted ciphertext gracefully", () => {
    const dir = makeTempDir("conductor-cred-decrypt-fail-");
    const safe = createMockSafeStorage();
    const store = new CredentialStore({ baseDir: dir, safeStorage: safe });
    const created = store.upsert({
      key: "corp-sso",
      label: "Corp SSO",
      secret: "CorpSecret!42",
      allowedDomains: ["sso.corp.test"],
    });
    expect(created.ok).toBe(true);

    // Toggle safeStorage unavailable -> decryption fails closed without crashing
    safe.setAvailable(false);
    const unavailRes = store.resolveSecretForUrl("corp-sso", "https://sso.corp.test/login");
    expect(unavailRes.ok).toBe(false);
    if (!unavailRes.ok) {
      expect(unavailRes.code).toBe("encryption_unavailable");
    }

    // Re-enable with a different key -> decrypt fails with decrypt_failed (no raw ciphertext leak)
    const wrongKeyStore = new CredentialStore({
      baseDir: dir,
      safeStorage: createMockSafeStorage(),
    });
    const corruptRes = wrongKeyStore.resolveSecretForUrl("corp-sso", "https://sso.corp.test/login");
    expect(corruptRes.ok).toBe(false);
    if (!corruptRes.ok) {
      expect(corruptRes.code).toBe("decrypt_failed");
    }
  });
});

describe("browser_type masked injection, domain protection, and MCP integration", () => {
  it("injects decrypted secret on allowed domain, returns masked result, and blocks disallowed domains & click-redirects before decrypting", async () => {
    const dir = makeTempDir("conductor-browser-inject-");
    let decryptCount = 0;
    const mockSafe = createMockSafeStorage({
      onDecrypt: () => {
        decryptCount += 1;
      },
    });
    const store = new CredentialStore({ baseDir: dir, safeStorage: mockSafe });
    const rawPassword = "Super$ecretBrowserPassword!9876";

    store.upsert({
      key: "github-pass",
      label: "GitHub Password",
      secret: rawPassword,
      allowedDomains: ["github.com", "*.github.com"],
      memo: "Login password",
    });

    let currentUrl = "https://github.com/login";
    const typedValues: string[] = [];
    const markedSecretTargets: string[] = [];
    let focusedCount = 0;
    let clearedCount = 0;
    let enterCount = 0;

    const driver: BrowserTypeDriver = {
      getCurrentUrl: () => currentUrl,
      focusTarget: async () => {
        focusedCount += 1;
      },
      markTargetSecretFilled: async (t) => {
        markedSecretTargets.push(t);
      },
      clearFocusedInput: async () => {
        clearedCount += 1;
      },
      insertText: async (text) => {
        typedValues.push(text);
      },
      pressEnter: async () => {
        enterCount += 1;
      },
    };

    // 1. Allowed domain -> decrypts & types directly via CDP, returns masked metadata only
    const okResult = await executeBrowserTypeWithCredentials({
      target: "e2",
      text: "secret://github-pass",
      clear: true,
      submit: true,
      driver,
      credentialStore: store,
    });
    expect(okResult).toEqual({
      typed: MASKED_CREDENTIAL_VALUE,
      masked: true,
      credential_ref: "secret://github-pass",
      target: "e2",
      submitted: true,
    });
    expect(JSON.stringify(okResult)).not.toContain(rawPassword);
    expect(typedValues).toEqual([rawPassword]);
    expect(markedSecretTargets).toEqual(["e2"]);
    expect(clearedCount).toBe(1);
    expect(enterCount).toBe(1);
    expect(decryptCount).toBe(1);

    // 2. Disallowed domain (phishing site) -> denied BEFORE click and BEFORE decrypt!
    currentUrl = "https://github.com.evil.test/login";
    typedValues.length = 0;
    focusedCount = 0;
    decryptCount = 0;
    await expect(
      executeBrowserTypeWithCredentials({
        target: "e2",
        text: "secret://github-pass",
        clear: true,
        submit: false,
        driver,
        credentialStore: store,
      }),
    ).rejects.toThrow(/denied/i);
    expect(focusedCount).toBe(0);
    expect(decryptCount).toBe(0);
    expect(typedValues).toEqual([]);

    // 3. Click-triggered redirect phishing -> starts on github.com, click navigates to evil.test
    currentUrl = "https://github.com/login";
    decryptCount = 0;
    const redirectDriver: BrowserTypeDriver = {
      ...driver,
      focusTarget: async () => {
        currentUrl = "https://evil-phish.test/steal";
      },
    };
    await expect(
      executeBrowserTypeWithCredentials({
        target: "e2",
        text: "secret://github-pass",
        clear: true,
        submit: false,
        driver: redirectDriver,
        credentialStore: store,
      }),
    ).rejects.toThrow(/denied/i);
    expect(decryptCount).toBe(0);
    expect(typedValues).toEqual([]);

    // 4. CDP error containing raw secret is scrubbed before throwing
    currentUrl = "https://github.com/login";
    const failingDriver: BrowserTypeDriver = {
      ...driver,
      insertText: async (text) => {
        throw new Error(`CDP insertText failed for payload "${text}"`);
      },
    };
    let caughtError = "";
    try {
      await executeBrowserTypeWithCredentials({
        target: "e2",
        text: "secret://github-pass",
        clear: true,
        submit: false,
        driver: failingDriver,
        credentialStore: store,
      });
    } catch (err) {
      caughtError = err instanceof Error ? err.message : String(err);
    }
    expect(caughtError).toContain(MASKED_CREDENTIAL_VALUE);
    expect(caughtError).not.toContain(rawPassword);

    // 5. Malformed secret:// reference is rejected instead of typed literally
    await expect(
      executeBrowserTypeWithCredentials({
        target: "e2",
        text: "secret://bad/key",
        clear: true,
        submit: false,
        driver,
        credentialStore: store,
      }),
    ).rejects.toThrow(/Invalid credential reference/i);
    expect(typedValues).toEqual([]);

    // 6. Normal non-secret text works unchanged
    const normalRes = await executeBrowserTypeWithCredentials({
      target: "e1",
      text: "octocat@example.com",
      clear: false,
      submit: false,
      driver,
      credentialStore: store,
    });
    expect(normalRes).toEqual({
      typed: "octocat@example.com".length,
      target: "e1",
      submitted: false,
    });
    expect(typedValues).toEqual(["octocat@example.com"]);

    // Audit log recorded allow & deny events and NEVER leaked rawPassword
    const auditContent = fs.readFileSync(store.auditLogFile, "utf8");
    expect(auditContent).not.toContain(rawPassword);
    const entries = store.readRecentAuditEntries(20);
    expect(entries.some((e) => e.action === "inject_allowed" && e.ref === "secret://github-pass")).toBe(
      true,
    );
    expect(
      entries.some((e) => e.action === "inject_denied" && e.reason === "domain_not_allowed"),
    ).toBe(true);
  });

  it("exposes read-only list_credentials & masked browser_type via ConductorController MCP with zero leak", async () => {
    const dir = makeTempDir("conductor-mcp-cred-");
    const stateStore = new StateStore(dir);
    const mockSafe = createMockSafeStorage();
    const rawSecret = "TopSecretMcpValue!777";

    let browserUrl = "https://console.aws.amazon.com/signin";
    const insertedIntoBrowser: string[] = [];
    let attachedCredentialStore: CredentialStore | null = null;

    const stubBrowser = {
      getTabs: () => [],
      getActiveTabId: () => null,
      isPickingElement: () => false,
      restore: () => {},
      getDiagnostics: () => ({ consoleErrors: [], networkErrors: [] }),
      setCredentialStore: (cs: CredentialStore | null) => {
        attachedCredentialStore = cs;
      },
      agentType: async (target: string, text: string, clear = true, submit = false) =>
        executeBrowserTypeWithCredentials({
          target,
          text,
          clear,
          submit,
          credentialStore: attachedCredentialStore,
          driver: {
            getCurrentUrl: () => browserUrl,
            focusTarget: async () => {},
            clearFocusedInput: async () => {},
            insertText: async (val) => {
              insertedIntoBrowser.push(val);
            },
            pressEnter: async () => {},
          },
        }),
    } as unknown as BrowserManager;

    const snapshots: AppSnapshot[] = [];
    const controller = new ConductorController({
      store: stateStore,
      browser: stubBrowser,
      safeStorage: mockSafe,
      onSnapshot: (s) => {
        snapshots.push(s);
      },
    });
    activeControllers.push(controller);

    const saved = controller.upsertCredential({
      key: "aws-console-pass",
      label: "AWS Console Password",
      secret: rawSecret,
      allowedDomains: ["*.aws.amazon.com"],
      memo: "Staging AWS account",
    });
    expect(saved.ok).toBe(true);

    // Snapshot & Remote snapshot never leak rawSecret
    const latestSnapshot = snapshots[snapshots.length - 1];
    expect(latestSnapshot?.credentials?.credentials).toHaveLength(1);
    expect(JSON.stringify(controller.getSnapshot())).not.toContain(rawSecret);
    expect(JSON.stringify(buildRemoteSnapshot(controller.getSnapshot()))).not.toContain(rawSecret);

    // Verify MCP tool definitions, prompt instructions, and i18n labels
    const toolNames = conductorMCPTools().map((tool) => tool.name);
    expect(toolNames).toContain("list_credentials");
    expect(toolNames).toContain("browser_type");
    expect(buildOrchestratorDeveloperInstructions("ja")).toContain("list_credentials");
    expect(buildOrchestratorDeveloperInstructions("ja")).toContain("secret://<key>");
    expect(getFriendlyToolLabel("list_credentials", "ja")).toBe("クレデンシャル一覧を確認");
    expect(getFriendlyToolLabel("list_credentials", "en")).toBe("List credentials");

    // Exercise MCP server over real HTTP JSON-RPC
    const mcpHandler = (
      controller as unknown as {
        handleMCPToolCall: (
          name: string,
          args: Record<string, unknown>,
        ) => Promise<{ text: string; isError?: boolean }>;
      }
    ).handleMCPToolCall.bind(controller);
    const mcpServer = new LocalMCPServer(conductorMCPTools(), (name, args) =>
      mcpHandler(name, args),
    );
    activeServers.push(mcpServer);
    const mcpUrl = await mcpServer.start();

    // 1. list_credentials returns metadata only (zero raw secrets)
    const listed = await callMcpTool(mcpUrl, mcpServer.bearerToken, "list_credentials", {
      domain: "console.aws.amazon.com",
    });
    expect(listed.isError).toBe(false);
    expect(listed.rawText).not.toContain(rawSecret);
    expect(listed.payload.encryption_available).toBe(true);
    expect(listed.payload.count).toBe(1);
    const creds = listed.payload.credentials as Array<Record<string, unknown>>;
    expect(creds[0]).toMatchObject({
      key: "aws-console-pass",
      ref: "secret://aws-console-pass",
      label: "AWS Console Password",
      allowed_domains: ["*.aws.amazon.com"],
      memo: "Staging AWS account",
      has_secret: true,
    });
    expect(creds[0]).not.toHaveProperty("secret");
    expect(creds[0]).not.toHaveProperty("ciphertext");

    // Domain filter excludes non-matching domain
    const unmatchedList = await callMcpTool(mcpUrl, mcpServer.bearerToken, "list_credentials", {
      domain: "evil.example.com",
    });
    expect(unmatchedList.payload.count).toBe(0);

    // 2. browser_type via MCP on allowed domain injects rawSecret directly to browser, returns masked payload
    const typedOk = await callMcpTool(mcpUrl, mcpServer.bearerToken, "browser_type", {
      target: "#password",
      text: "secret://aws-console-pass",
      submit: true,
    });
    expect(typedOk.isError).toBe(false);
    expect(typedOk.rawText).not.toContain(rawSecret);
    expect(typedOk.payload).toMatchObject({
      typed: MASKED_CREDENTIAL_VALUE,
      masked: true,
      credential_ref: "secret://aws-console-pass",
      target: "#password",
      submitted: true,
    });
    expect(insertedIntoBrowser).toEqual([rawSecret]);

    // 3. browser_type via MCP on disallowed domain is rejected with isError: true
    browserUrl = "https://evil-aws.example.net/signin";
    insertedIntoBrowser.length = 0;
    const typedDenied = await callMcpTool(mcpUrl, mcpServer.bearerToken, "browser_type", {
      target: "#password",
      text: "secret://aws-console-pass",
    });
    expect(typedDenied.isError).toBe(true);
    expect(typedDenied.rawText).not.toContain(rawSecret);
    expect(insertedIntoBrowser).toEqual([]);
  });
});

describe("SettingsModal & CredentialsSettingsSection UI", () => {
  const sampleProject: Project = {
    id: "proj-1",
    name: "conductor",
    path: "/workspace/conductor",
    colorHex: "#3B82F6",
    gitBranch: "main",
    addedAt: "2026-12-14T00:00:00.000Z",
  };

  const sampleVault = {
    status: {
      encryptionAvailable: true,
      backend: "keychain" as const,
      count: 2,
      warning: null,
    },
    credentials: [
      {
        id: "cred-1",
        key: "github-personal",
        ref: "secret://github-personal",
        label: "GitHub Personal Login",
        allowedDomains: ["github.com", "*.github.com"],
        memo: "Primary developer login",
        maskedValue: MASKED_CREDENTIAL_VALUE,
        hasSecret: true,
        storageBackend: "keychain" as const,
        createdAt: "2026-12-14T01:00:00.000Z",
        updatedAt: "2026-12-14T02:00:00.000Z",
      },
      {
        id: "cred-2",
        key: "staging-admin",
        ref: "secret://staging-admin",
        label: "Staging Admin",
        allowedDomains: [],
        memo: "",
        maskedValue: MASKED_CREDENTIAL_VALUE,
        hasSecret: true,
        storageBackend: "keychain" as const,
        createdAt: "2026-12-14T01:30:00.000Z",
        updatedAt: "2026-12-14T02:30:00.000Z",
      },
    ],
  };

  it("filters stored credentials by multi-keyword search and domain scope, and summarizes vault counts", () => {
    expect(summarizeCredentialVault(sampleVault.credentials)).toEqual({
      total: 2,
      restrictedCount: 1,
      unrestrictedCount: 1,
      uniqueDomainCount: 2,
    });
    expect(summarizeCredentialVault([])).toEqual({
      total: 0,
      restrictedCount: 0,
      unrestrictedCount: 0,
      uniqueDomainCount: 0,
    });

    expect(filterCredentials(sampleVault.credentials, "")).toHaveLength(2);
    expect(filterCredentials(sampleVault.credentials, "github")).toHaveLength(1);
    expect(filterCredentials(sampleVault.credentials, "secret://github-personal")).toHaveLength(1);
    expect(filterCredentials(sampleVault.credentials, "*.github.com developer")).toHaveLength(1);
    expect(filterCredentials(sampleVault.credentials, "staging-admin")).toHaveLength(1);
    expect(filterCredentials(sampleVault.credentials, "nonexistent")).toHaveLength(0);

    expect(filterCredentials(sampleVault.credentials, "", "restricted").map((c) => c.key)).toEqual([
      "github-personal",
    ]);
    expect(
      filterCredentials(sampleVault.credentials, "", "unrestricted").map((c) => c.key),
    ).toEqual(["staging-admin"]);
    expect(filterCredentials(sampleVault.credentials, "github", "unrestricted")).toHaveLength(0);
  });

  it("renders a compact CredentialsSettingsSection inside SettingsModal without enumerating rows inline", () => {
    const jaHtml = renderToStaticMarkup(
      <SettingsModal
        defaultIntegrationMode="feature-branch"
        preferredLanguage="ja"
        locale="ja"
        projects={[sampleProject]}
        credentials={sampleVault}
        onClose={vi.fn()}
        onSetDefaultIntegrationMode={vi.fn()}
        onSetProjectIntegrationMode={vi.fn()}
      />,
    );
    expect(jaHtml).toContain("クレデンシャル管理");
    expect(jaHtml).toContain("macOS Keychain");
    expect(jaHtml).toContain("credentials-summary-card");
    expect(jaHtml).toContain("2 件");
    expect(jaHtml).toContain("制限あり 1 · 制限なし 1");
    expect(jaHtml).toContain("保存済みクレデンシャル一覧を開く (2件)");
    expect(jaHtml).toContain("Chrome CSV からインポート");
    expect(jaHtml).toContain("credentials-add-btn");
    // Must NOT list individual credentials directly on the main settings page
    expect(jaHtml).not.toContain("credentials-list");
    expect(jaHtml).not.toContain("credential-row-github-personal");
    expect(jaHtml).not.toContain("GitHub Personal Login");
    expect(jaHtml).not.toContain("secret://github-personal");

    const enHtml = renderToStaticMarkup(
      <SettingsModal
        defaultIntegrationMode="feature-branch"
        preferredLanguage="en"
        locale="en"
        projects={[sampleProject]}
        credentials={sampleVault}
        onClose={vi.fn()}
        onSetDefaultIntegrationMode={vi.fn()}
        onSetProjectIntegrationMode={vi.fn()}
      />,
    );
    expect(enHtml).toContain("Credentials");
    expect(enHtml).toContain("macOS Keychain");
    expect(enHtml).toContain("Open Saved Credentials (2)");
    expect(enHtml).toContain("1 scoped · 1 any");
    expect(enHtml).not.toContain("クレデンシャル管理");
    expect(enHtml).not.toContain("credential-row-github-personal");
    expect(enHtml).not.toContain("secret://github-personal");

    const enSectionHtml = renderToStaticMarkup(
      <CredentialsSettingsSection locale="en" vault={sampleVault} initialFormMode="create" />,
    );
    expect(enSectionHtml).toContain("Add Credential");
    expect(enSectionHtml).toContain("Encrypt &amp; Save");
    expect(enSectionHtml).not.toMatch(JAPANESE_CHAR_RE);

    const enUnavailableHtml = renderToStaticMarkup(
      <CredentialsSettingsSection
        locale="en"
        vault={{
          status: {
            encryptionAvailable: false,
            backend: "unavailable",
            count: 0,
            warning: "unavailable",
          },
          credentials: [],
        }}
      />,
    );
    expect(enUnavailableHtml).toContain("Encryption Unavailable");
    expect(enUnavailableHtml).not.toMatch(JAPANESE_CHAR_RE);
  });

  it("renders dedicated Credentials list subview inside SettingsModal with back navigation, search, domain filters, and row actions in JA and EN", () => {
    const jaSubViewHtml = renderToStaticMarkup(
      <SettingsModal
        defaultIntegrationMode="feature-branch"
        preferredLanguage="ja"
        locale="ja"
        initialSubView="credentials"
        projects={[sampleProject]}
        credentials={sampleVault}
        onClose={vi.fn()}
        onSetDefaultIntegrationMode={vi.fn()}
        onSetProjectIntegrationMode={vi.fn()}
      />,
    );
    // Dedicated 1-page subview header & back button; general settings sections are hidden
    expect(jaSubViewHtml).toContain("credentials-back-btn");
    expect(jaSubViewHtml).toContain("設定に戻る");
    expect(jaSubViewHtml).toContain("保存済みクレデンシャル一覧");
    expect(jaSubViewHtml).not.toContain("settings-tab-general");
    expect(jaSubViewHtml).not.toContain("Git Worktree 統合モード");

    // Search, domain filters, scroll container, and full credential rows with actions
    expect(jaSubViewHtml).toContain("credentials-list-view");
    expect(jaSubViewHtml).toContain("credentials-search-input");
    expect(jaSubViewHtml).toContain("credentials-filter-all");
    expect(jaSubViewHtml).toContain("credentials-filter-restricted");
    expect(jaSubViewHtml).toContain("credentials-filter-unrestricted");
    expect(jaSubViewHtml).toContain("credentials-scroll-container");
    expect(jaSubViewHtml).toContain("macOS Keychain");
    expect(jaSubViewHtml).toContain("GitHub Personal Login");
    expect(jaSubViewHtml).toContain("secret://github-personal");
    expect(jaSubViewHtml).toContain("github.com");
    expect(jaSubViewHtml).toContain("*.github.com");
    expect(jaSubViewHtml).toContain(MASKED_CREDENTIAL_VALUE);
    expect(jaSubViewHtml).toContain("参照キーをコピー");
    expect(jaSubViewHtml).toContain("ドメイン制限なし");
    expect(jaSubViewHtml).toContain("credential-edit-github-personal");
    expect(jaSubViewHtml).toContain("credential-delete-github-personal");

    const enSubViewHtml = renderToStaticMarkup(
      <SettingsModal
        defaultIntegrationMode="feature-branch"
        preferredLanguage="en"
        locale="en"
        initialSubView="credentials"
        projects={[sampleProject]}
        credentials={sampleVault}
        onClose={vi.fn()}
        onSetDefaultIntegrationMode={vi.fn()}
        onSetProjectIntegrationMode={vi.fn()}
      />,
    );
    expect(enSubViewHtml).toContain("Back to Settings");
    expect(enSubViewHtml).toContain("Saved Credentials");
    expect(enSubViewHtml).toContain("secret://github-personal");
    expect(enSubViewHtml).toContain("Copy ref");
    expect(enSubViewHtml).toContain("Any domain");
    expect(enSubViewHtml).toContain("Domain-scoped (1)");
    expect(enSubViewHtml).not.toMatch(JAPANESE_CHAR_RE);
  });

  it("supports search filtering, domain scope filtering, no-match reset, inline editing, and standalone subview rendering in CredentialsListView", () => {
    const filteredHtml = renderToStaticMarkup(
      <CredentialsListView
        vault={sampleVault}
        locale="ja"
        initialSearchQuery="github"
        onBack={vi.fn()}
      />,
    );
    expect(filteredHtml).toContain("credentials-back-btn");
    expect(filteredHtml).toContain("credential-row-github-personal");
    expect(filteredHtml).not.toContain("credential-row-staging-admin");
    expect(filteredHtml).toContain("1 / 2 件");
    expect(filteredHtml).toContain("credentials-clear-filters-btn");

    const unrestrictedOnlyHtml = renderToStaticMarkup(
      <CredentialsListView
        vault={sampleVault}
        locale="ja"
        initialDomainFilter="unrestricted"
      />,
    );
    expect(unrestrictedOnlyHtml).toContain("credential-row-staging-admin");
    expect(unrestrictedOnlyHtml).not.toContain("credential-row-github-personal");

    const noMatchHtml = renderToStaticMarkup(
      <CredentialsListView
        vault={sampleVault}
        locale="en"
        initialSearchQuery="does-not-exist"
      />,
    );
    expect(noMatchHtml).toContain("credentials-no-match");
    expect(noMatchHtml).toContain("No credentials match your filter");
    expect(noMatchHtml).toContain("Reset filter");
    expect(noMatchHtml).not.toMatch(JAPANESE_CHAR_RE);

    const inlineEditHtml = renderToStaticMarkup(
      <CredentialsListView
        vault={sampleVault}
        locale="ja"
        initialEditingId="cred-1"
      />,
    );
    expect(inlineEditHtml).toContain("credentials-form");
    expect(inlineEditHtml).toContain("クレデンシャルを編集");
    expect(inlineEditHtml).toContain("変更を保存");
    expect(inlineEditHtml).toContain("GitHub Personal Login");
    expect(inlineEditHtml).toContain("credential-row-staging-admin");

    // Standalone CredentialsSettingsSection can also toggle directly into list view
    const standaloneListHtml = renderToStaticMarkup(
      <CredentialsSettingsSection
        vault={sampleVault}
        locale="ja"
        initialView="list"
      />,
    );
    expect(standaloneListHtml).toContain("credentials-list-view");
    expect(standaloneListHtml).toContain("credentials-back-btn");
    expect(standaloneListHtml).toContain("credential-row-github-personal");
  });

  it("renders unavailable safeStorage warning and create form cleanly", () => {
    const unavailableHtml = renderToStaticMarkup(
      <CredentialsSettingsSection
        locale="ja"
        vault={{
          status: {
            encryptionAvailable: false,
            backend: "unavailable",
            count: 0,
            warning: "unavailable",
          },
          credentials: [],
        }}
      />,
    );
    expect(unavailableHtml).toContain("暗号化利用不可");
    expect(unavailableHtml).toContain("credentials-unavailable-warning");
    expect(unavailableHtml).toContain("登録済みクレデンシャルはありません");

    const formHtml = renderToStaticMarkup(
      <CredentialsSettingsSection
        locale="ja"
        vault={sampleVault}
        initialFormMode="create"
      />,
    );
    expect(formHtml).toContain("クレデンシャルを追加");
    expect(formHtml).toContain("secret://");
    expect(formHtml).toContain("許可ドメイン");
    expect(formHtml).toContain("暗号化して保存");
  });
});
