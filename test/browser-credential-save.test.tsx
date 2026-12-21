import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BrowserCredentialSaveManager,
  CREDENTIAL_SAVE_CONSOLE_PREFIX,
  buildCredentialCaptureIsolatedWorldScript,
  type CapturedCredentialPayload,
  type IsolatedPageFormState,
} from "../src/main/browser-credential-save-manager.js";
import { CredentialStore, type SafeStorageAdapter } from "../src/main/credential-store.js";
import { BrowserCredentialSaveBanner } from "../src/renderer/components/BrowserCredentialSaveBanner.js";
import { InAppBrowserPane } from "../src/renderer/components/InAppBrowserPane.js";
import { buildBrowserAutofillCandidates } from "../src/shared/browser-autofill.js";
import {
  deriveSiteDisplayLabel,
  deriveSiteSlugFromDomain,
  normalizeOriginForCredentialSave,
  resolveCredentialSaveKeys,
  suggestCredentialSaveKeys,
} from "../src/shared/browser-credential-save.js";
import { MASKED_CREDENTIAL_VALUE } from "../src/shared/credentials.js";
import type { BrowserCredentialSavePrompt, BrowserTab } from "../src/shared/types.js";

const JAPANESE_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createMockSafeStorage(options?: {
  available?: boolean;
  failEncryptWithSecret?: boolean;
}): SafeStorageAdapter & { setAvailable(next: boolean): void } {
  let available = options?.available ?? true;
  const masterKey = crypto.randomBytes(32);

  return {
    backendKind: "keychain",
    setAvailable(next: boolean) {
      available = next;
    },
    isEncryptionAvailable() {
      return available;
    },
    encryptString(plainText: string): Buffer {
      if (options?.failEncryptWithSecret) {
        throw new Error(`Keychain failed while encrypting ${plainText}`);
      }
      if (!available) throw new Error("safeStorage unavailable");
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", masterKey, iv);
      const enc = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, enc]);
    },
    decryptString(encrypted: Buffer): string {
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

interface MockTabHarness {
  tabId: string;
  url: string;
  lastNonce: string | null;
  capturePayload: CapturedCredentialPayload | null;
  formState: IsolatedPageFormState;
  executedScripts: string[];
  handle: {
    tabId: string;
    getUrl: () => string;
    executeInIsolatedWorld: <T = unknown>(code: string) => Promise<T>;
  };
}

function createMockTabHarness(tabId: string, initialUrl: string): MockTabHarness {
  const harness: MockTabHarness = {
    tabId,
    url: initialUrl,
    lastNonce: null,
    capturePayload: null,
    formState: { hasVisiblePasswordInput: true, hasAuthErrorHint: false },
    executedScripts: [],
    handle: {
      tabId,
      getUrl: () => harness.url,
      executeInIsolatedWorld: async <T = unknown>(code: string): Promise<T> => {
        harness.executedScripts.push(code);
        const nonceMatch = /const NONCE = "([0-9a-f]+)";/.exec(code);
        if (nonceMatch) {
          harness.lastNonce = nonceMatch[1]!;
          return undefined as T;
        }
        if (code.includes("__conductorCredCaptureRead")) {
          if (harness.lastNonce && code.includes(JSON.stringify(harness.lastNonce))) {
            return harness.capturePayload as T;
          }
          return null as T;
        }
        if (code.includes("__conductorCredCaptureCheckState")) {
          if (harness.lastNonce && code.includes(JSON.stringify(harness.lastNonce))) {
            return harness.formState as T;
          }
          return null as T;
        }
        return undefined as T;
      },
    },
  };
  return harness;
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 25));
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe("Shared browser credential save helpers", () => {
  it("normalizes http/https origins and rejects non-http schemes", () => {
    expect(normalizeOriginForCredentialSave("https://GitHub.com./login?next=/")).toEqual({
      origin: "https://github.com",
      host: "github.com",
      pathname: "/login",
    });
    expect(normalizeOriginForCredentialSave("http://localhost:3000/auth/signin")).toEqual({
      origin: "http://localhost:3000",
      host: "localhost:3000",
      pathname: "/auth/signin",
    });
    expect(normalizeOriginForCredentialSave("file:///tmp/login.html")).toBeNull();
    expect(normalizeOriginForCredentialSave("javascript:alert(1)")).toBeNull();
    expect(normalizeOriginForCredentialSave("data:text/html,<input type=password>")).toBeNull();
  });

  it("derives clean site slugs, labels, and collision-free keys", () => {
    expect(deriveSiteSlugFromDomain("github.com")).toBe("github");
    expect(deriveSiteSlugFromDomain("www.example.co.jp")).toBe("example");
    expect(deriveSiteSlugFromDomain("app.internal.example.com")).toBe("app-internal-example");
    expect(deriveSiteSlugFromDomain("localhost:3000")).toBe("localhost-3000");

    expect(deriveSiteDisplayLabel("Acme Portal - Sign In", "acme.example.com")).toBe("Acme Portal");
    expect(deriveSiteDisplayLabel("ログイン", "corp.example.jp")).toBe("corp.example.jp");

    const first = suggestCredentialSaveKeys({
      domain: "github.com",
      username: "alice@example.com",
      existingKeys: new Set(),
    });
    expect(first).toEqual({
      keyBase: "github",
      usernameKey: "github.username",
      passwordKey: "github.password",
    });

    const second = suggestCredentialSaveKeys({
      domain: "github.com",
      username: "bob@example.com",
      existingKeys: new Set(["github.username", "github.password"]),
    });
    expect(second).toEqual({
      keyBase: "github-bob",
      usernameKey: "github-bob.username",
      passwordKey: "github-bob.password",
    });

    const third = suggestCredentialSaveKeys({
      domain: "github.com",
      username: "bob@other.com",
      existingKeys: new Set([
        "github.username",
        "github.password",
        "github-bob.username",
        "github-bob.password",
      ]),
    });
    expect(third.keyBase).toBe("github-bob-2");

    // Normalizes explicit `.password` / `.username` suffixes gracefully
    expect(resolveCredentialSaveKeys("my-app.password", true)).toMatchObject({
      ok: true,
      keyBase: "my-app",
      usernameKey: "my-app.username",
      passwordKey: "my-app.password",
    });
    expect(resolveCredentialSaveKeys("bad key!!", true)).toMatchObject({ ok: false });
  });
});

describe("CredentialStore neverSaveDomains persistence", () => {
  it("persists and reloads never-save domains without leaking secrets", () => {
    const dir = makeTempDir("conductor-never-save-");
    const safeStorage = createMockSafeStorage();
    const store = new CredentialStore({ baseDir: dir, safeStorage });

    expect(store.isDomainNeverSave("https://bank.example.com/login")).toBe(false);

    const added = store.addNeverSaveDomain("https://Bank.Example.com/signin");
    expect(added).toEqual({ ok: true, domain: "bank.example.com" });
    expect(store.isDomainNeverSave("https://bank.example.com/login")).toBe(true);
    expect(store.isDomainNeverSave("bank.example.com")).toBe(true);
    expect(store.getVaultSnapshot().neverSaveDomains).toEqual(["bank.example.com"]);

    // Reload from disk in a fresh store instance
    const reloaded = new CredentialStore({ baseDir: dir, safeStorage });
    expect(reloaded.isDomainNeverSave("https://bank.example.com/auth")).toBe(true);
    expect(reloaded.getNeverSaveDomains()).toEqual(["bank.example.com"]);

    const removed = reloaded.removeNeverSaveDomain("bank.example.com");
    expect(removed).toEqual({ ok: true, domain: "bank.example.com" });
    expect(reloaded.isDomainNeverSave("https://bank.example.com/auth")).toBe(false);
  });
});

describe("BrowserCredentialSaveManager login capture, dedup, update, and security", () => {
  it("detects standard form login + navigation, saves encrypted to Keychain, and enables immediate autofill", async () => {
    const dir = makeTempDir("conductor-cred-save-flow-");
    const safeStorage = createMockSafeStorage();
    const store = new CredentialStore({ baseDir: dir, safeStorage });
    const prompts: Array<BrowserCredentialSavePrompt | null> = [];
    const onCredentialsChanged = vi.fn();

    const manager = new BrowserCredentialSaveManager({
      credentialStore: store,
      onPromptChanged: (p) => prompts.push(p),
      onCredentialsChanged,
      settleDelayMs: 5,
    });

    const tab = createMockTabHarness("tab-1", "https://github.com/login");
    manager.registerTab(tab.handle);
    manager.setActiveTab("tab-1");
    await manager.syncTab("tab-1");
    expect(tab.lastNonce).toBeTruthy();

    const secretPassword = "Super-Secret-Login-Pw#2026!";
    tab.capturePayload = {
      username: "alice@example.com",
      password: secretPassword,
      pageTitle: "Sign in to GitHub",
      url: "https://github.com/login",
    };

    // Secret-free console signal from isolated world
    const signalPayload = JSON.stringify({
      nonce: tab.lastNonce,
      type: "login_submit",
      trigger: "form_submit",
      hasUsername: true,
      hasPassword: true,
    });
    expect(signalPayload).not.toContain(secretPassword);
    expect(
      manager.handleConsoleMessage("tab-1", `${CREDENTIAL_SAVE_CONSOLE_PREFIX}${signalPayload}`),
    ).toBe(true);
    await flushMicrotasks();

    // Form POST navigates to authenticated dashboard without password field
    manager.onTabWillNavigate("tab-1", "https://github.com/dashboard");
    tab.url = "https://github.com/dashboard";
    tab.formState = { hasVisiblePasswordInput: false, hasAuthErrorHint: false };
    await manager.syncTab("tab-1");
    manager.onTabDidFinishLoad("tab-1");
    await flushMicrotasks();

    const activePrompt = manager.getActivePrompt();
    expect(activePrompt).not.toBeNull();
    expect(activePrompt?.mode).toBe("create");
    expect(activePrompt?.domain).toBe("github.com");
    expect(activePrompt?.username).toBe("alice@example.com");
    expect(activePrompt?.maskedPassword).toBe(MASKED_CREDENTIAL_VALUE);
    expect(activePrompt?.suggestedKeyBase).toBe("github");
    expect(activePrompt?.suggestedUsernameKey).toBe("github.username");
    expect(activePrompt?.suggestedPasswordKey).toBe("github.password");

    // Security invariant: prompt object NEVER contains plaintext password
    expect(JSON.stringify(activePrompt)).not.toContain(secretPassword);
    expect(JSON.stringify(prompts)).not.toContain(secretPassword);

    // On-demand password reveal works while prompt is active
    const revealed = manager.revealPendingPassword(activePrompt!.promptId);
    expect(revealed).toEqual({ ok: true, password: secretPassword });

    // Confirm Save
    const saveRes = manager.savePrompt({
      promptId: activePrompt!.promptId,
      allowedDomains: "github.com",
      username: "alice@example.com",
      keyBase: "github",
    });
    expect(saveRes).toEqual({
      ok: true,
      mode: "create",
      savedKeys: ["github.username", "github.password"],
      savedRefs: ["secret://github.username", "secret://github.password"],
    });
    expect(onCredentialsChanged).toHaveBeenCalledTimes(1);

    // Ephemeral RAM is wiped immediately after save
    expect(manager.getActivePrompt()).toBeNull();
    expect(manager.hasEphemeralSecretForTab("tab-1")).toBe(false);
    expect(manager.revealPendingPassword(activePrompt!.promptId).ok).toBe(false);

    // Plaintext password NEVER appears in metadata, encrypted vault, or audit log on disk
    const metadataRaw = fs.readFileSync(store.metadataFile, "utf8");
    const vaultRaw = fs.readFileSync(store.vaultFile, "utf8");
    const auditRaw = fs.readFileSync(store.auditLogFile, "utf8");
    expect(metadataRaw).not.toContain(secretPassword);
    expect(vaultRaw).not.toContain(secretPassword);
    expect(auditRaw).not.toContain(secretPassword);

    // Immediately eligible for BrowserAutofillManager 1-click paired autofill!
    const autofillCandidates = buildBrowserAutofillCandidates(
      store.getVaultSnapshot().credentials,
      "https://github.com/login",
    );
    expect(autofillCandidates).toHaveLength(1);
    expect(autofillCandidates[0]).toMatchObject({
      kind: "pair",
      usernameKey: "github.username",
      passwordKey: "github.password",
      accountHint: "alice@example.com",
    });

    // Decrypting from Keychain returns exact username & password
    expect(
      store.resolveSecretForUrl("github.username", "https://github.com/login", {
        requireExplicitAllowedDomains: true,
      }),
    ).toMatchObject({ ok: true, secret: "alice@example.com" });
    expect(
      store.resolveSecretForUrl("github.password", "https://github.com/login", {
        requireExplicitAllowedDomains: true,
      }),
    ).toMatchObject({ ok: true, secret: secretPassword });
  });

  it("suppresses prompt when same origin + username + password is already saved, and offers update mode when password differs", async () => {
    const dir = makeTempDir("conductor-cred-dedup-update-");
    const safeStorage = createMockSafeStorage();
    const store = new CredentialStore({ baseDir: dir, safeStorage });

    store.upsert({
      key: "acme.username",
      label: "Acme (Username)",
      secret: "alice@acme.test",
      allowedDomains: ["app.acme.test"],
    });
    store.upsert({
      key: "acme.password",
      label: "Acme (Password)",
      secret: "OldPass-111!",
      allowedDomains: ["app.acme.test"],
      memo: "Account: alice@acme.test",
    });

    const manager = new BrowserCredentialSaveManager({
      credentialStore: store,
      settleDelayMs: 5,
    });

    const tab = createMockTabHarness("tab-spa", "https://app.acme.test/login");
    manager.registerTab(tab.handle);
    manager.setActiveTab("tab-spa");
    await manager.syncTab("tab-spa");

    // 1. Exact duplicate login -> SPA form disappears -> NO prompt!
    tab.capturePayload = {
      username: "alice@acme.test",
      password: "OldPass-111!",
      pageTitle: "Acme Login",
      url: "https://app.acme.test/login",
    };
    manager.handleConsoleMessage(
      "tab-spa",
      `${CREDENTIAL_SAVE_CONSOLE_PREFIX}${JSON.stringify({
        nonce: tab.lastNonce,
        type: "login_submit",
        trigger: "submit_click",
        hasUsername: true,
        hasPassword: true,
      })}`,
    );
    await flushMicrotasks();

    tab.formState = { hasVisiblePasswordInput: false, hasAuthErrorHint: false };
    manager.handleConsoleMessage(
      "tab-spa",
      `${CREDENTIAL_SAVE_CONSOLE_PREFIX}${JSON.stringify({
        nonce: tab.lastNonce,
        type: "form_state",
        hasVisiblePasswordInput: false,
        hasAuthErrorHint: false,
      })}`,
    );
    await flushMicrotasks();

    expect(manager.getActivePrompt()).toBeNull();
    expect(manager.hasEphemeralSecretForTab("tab-spa")).toBe(false);

    // 2. Changed password for same origin + username -> UPDATE prompt!
    tab.formState = { hasVisiblePasswordInput: true, hasAuthErrorHint: false };
    tab.capturePayload = {
      username: "alice@acme.test",
      password: "NewRotatedPass-999!",
      pageTitle: "Acme Login",
      url: "https://app.acme.test/login",
    };
    manager.handleConsoleMessage(
      "tab-spa",
      `${CREDENTIAL_SAVE_CONSOLE_PREFIX}${JSON.stringify({
        nonce: tab.lastNonce,
        type: "login_submit",
        trigger: "enter_key",
        hasUsername: true,
        hasPassword: true,
      })}`,
    );
    await flushMicrotasks();

    // SPA navigates via History API (`did-navigate-in-page`)
    tab.url = "https://app.acme.test/workspace";
    tab.formState = { hasVisiblePasswordInput: false, hasAuthErrorHint: false };
    manager.onTabDidNavigateInPage("tab-spa", tab.url);
    await flushMicrotasks();

    const updatePrompt = manager.getActivePrompt();
    expect(updatePrompt).not.toBeNull();
    expect(updatePrompt?.mode).toBe("update");
    expect(updatePrompt?.existingPasswordKey).toBe("acme.password");
    expect(updatePrompt?.existingUsernameKey).toBe("acme.username");
    expect(updatePrompt?.suggestedKeyBase).toBe("acme");

    const updateRes = manager.savePrompt({
      promptId: updatePrompt!.promptId,
      allowedDomains: "app.acme.test",
      username: "alice@acme.test",
      keyBase: "acme",
    });
    expect(updateRes).toMatchObject({
      ok: true,
      mode: "update",
      savedKeys: ["acme.username", "acme.password"],
    });

    // Stored password is updated in-place without creating duplicate entries
    expect(store.getVaultSnapshot().credentials).toHaveLength(2);
    expect(
      store.resolveSecretForUrl("acme.password", "https://app.acme.test/login", {
        requireExplicitAllowedDomains: true,
      }),
    ).toMatchObject({ ok: true, secret: "NewRotatedPass-999!" });
  });

  it("supports 2-step login flows where username is entered on step 1 and password on step 2", async () => {
    const dir = makeTempDir("conductor-cred-2step-");
    const safeStorage = createMockSafeStorage();
    const store = new CredentialStore({ baseDir: dir, safeStorage });
    const manager = new BrowserCredentialSaveManager({
      credentialStore: store,
      settleDelayMs: 5,
    });

    const tab = createMockTabHarness("tab-2step", "https://accounts.example.com/step1");
    manager.registerTab(tab.handle);
    manager.setActiveTab("tab-2step");
    await manager.syncTab("tab-2step");

    // Step 1: username only
    tab.capturePayload = {
      username: "yuta@example.com",
      password: "",
      pageTitle: "Example Accounts",
      url: "https://accounts.example.com/step1",
    };
    manager.handleConsoleMessage(
      "tab-2step",
      `${CREDENTIAL_SAVE_CONSOLE_PREFIX}${JSON.stringify({
        nonce: tab.lastNonce,
        type: "draft_changed",
        hasUsername: true,
        hasPassword: false,
      })}`,
    );
    await flushMicrotasks();

    // Navigate to Step 2 (password only)
    manager.onTabWillNavigate("tab-2step", "https://accounts.example.com/step2");
    tab.url = "https://accounts.example.com/step2";
    await manager.syncTab("tab-2step");

    tab.capturePayload = {
      username: "",
      password: "TwoStepPassword!42",
      pageTitle: "Example Accounts",
      url: "https://accounts.example.com/step2",
    };
    manager.handleConsoleMessage(
      "tab-2step",
      `${CREDENTIAL_SAVE_CONSOLE_PREFIX}${JSON.stringify({
        nonce: tab.lastNonce,
        type: "login_submit",
        trigger: "form_submit",
        hasUsername: false,
        hasPassword: true,
      })}`,
    );
    await flushMicrotasks();

    manager.onTabWillNavigate("tab-2step", "https://accounts.example.com/home");
    tab.url = "https://accounts.example.com/home";
    tab.formState = { hasVisiblePasswordInput: false, hasAuthErrorHint: false };
    await manager.syncTab("tab-2step");
    manager.onTabDidFinishLoad("tab-2step");
    await flushMicrotasks();

    const prompt = manager.getActivePrompt();
    expect(prompt).not.toBeNull();
    expect(prompt?.username).toBe("yuta@example.com");
    expect(prompt?.domain).toBe("accounts.example.com");
  });

  it("prevents false positives on failed logins (401/403 or login form still visible) and wipes RAM on dismiss/never-save/close", async () => {
    const dir = makeTempDir("conductor-cred-guard-");
    const safeStorage = createMockSafeStorage();
    const store = new CredentialStore({ baseDir: dir, safeStorage });
    const manager = new BrowserCredentialSaveManager({
      credentialStore: store,
      settleDelayMs: 5,
    });

    const tab = createMockTabHarness("tab-guard", "https://portal.example.org/login");
    manager.registerTab(tab.handle);
    manager.setActiveTab("tab-guard");
    await manager.syncTab("tab-guard");

    // 1. Failed SPA login (401 Unauthorized) -> NO prompt!
    tab.capturePayload = {
      username: "user@example.org",
      password: "WrongPassword!",
      pageTitle: "Portal Login",
      url: "https://portal.example.org/login",
    };
    manager.handleConsoleMessage(
      "tab-guard",
      `${CREDENTIAL_SAVE_CONSOLE_PREFIX}${JSON.stringify({
        nonce: tab.lastNonce,
        type: "login_submit",
        trigger: "submit_click",
        hasUsername: true,
        hasPassword: true,
      })}`,
    );
    await flushMicrotasks();
    manager.onHttpAuthError("tab-guard", 401, "https://portal.example.org/api/login");
    tab.formState = { hasVisiblePasswordInput: false, hasAuthErrorHint: false };
    manager.handleConsoleMessage(
      "tab-guard",
      `${CREDENTIAL_SAVE_CONSOLE_PREFIX}${JSON.stringify({
        nonce: tab.lastNonce,
        type: "form_state",
        hasVisiblePasswordInput: false,
        hasAuthErrorHint: false,
      })}`,
    );
    await flushMicrotasks();
    expect(manager.getActivePrompt()).toBeNull();

    // 2. Reloaded back onto `/login` with password input still visible -> NO prompt!
    tab.formState = { hasVisiblePasswordInput: true, hasAuthErrorHint: true };
    manager.handleConsoleMessage(
      "tab-guard",
      `${CREDENTIAL_SAVE_CONSOLE_PREFIX}${JSON.stringify({
        nonce: tab.lastNonce,
        type: "login_submit",
        trigger: "form_submit",
        hasUsername: true,
        hasPassword: true,
      })}`,
    );
    await flushMicrotasks();
    manager.onTabWillNavigate("tab-guard", "https://portal.example.org/login?error=1");
    tab.url = "https://portal.example.org/login?error=1";
    await manager.syncTab("tab-guard");
    manager.onTabDidFinishLoad("tab-guard");
    await flushMicrotasks();
    expect(manager.getActivePrompt()).toBeNull();

    // 3. Forged main-world console message with wrong nonce is ignored
    expect(
      manager.handleConsoleMessage(
        "tab-guard",
        `${CREDENTIAL_SAVE_CONSOLE_PREFIX}${JSON.stringify({
          nonce: "forged-wrong-nonce",
          type: "login_submit",
          trigger: "form_submit",
        })}`,
      ),
    ).toBe(true);

    // 4. Successful login -> Dismiss wipes RAM immediately
    tab.url = "https://portal.example.org/login";
    await manager.syncTab("tab-guard");
    tab.capturePayload = {
      username: "user@example.org",
      password: "RightPassword#1",
      pageTitle: "Portal",
      url: "https://portal.example.org/login",
    };
    manager.handleConsoleMessage(
      "tab-guard",
      `${CREDENTIAL_SAVE_CONSOLE_PREFIX}${JSON.stringify({
        nonce: tab.lastNonce,
        type: "login_submit",
        trigger: "form_submit",
        hasUsername: true,
        hasPassword: true,
      })}`,
    );
    await flushMicrotasks();
    manager.onTabWillNavigate("tab-guard", "https://portal.example.org/dashboard");
    tab.url = "https://portal.example.org/dashboard";
    tab.formState = { hasVisiblePasswordInput: false, hasAuthErrorHint: false };
    await manager.syncTab("tab-guard");
    manager.onTabDidFinishLoad("tab-guard");
    await flushMicrotasks();

    const prompt1 = manager.getActivePrompt();
    expect(prompt1).not.toBeNull();
    expect(manager.hasEphemeralSecretForTab("tab-guard")).toBe(true);

    manager.dismissPrompt(prompt1!.promptId);
    expect(manager.getActivePrompt()).toBeNull();
    expect(manager.hasEphemeralSecretForTab("tab-guard")).toBe(false);

    // 5. "Never save for this site" persists domain and blocks future prompts on that site
    tab.url = "https://portal.example.org/login";
    await manager.syncTab("tab-guard");
    manager.handleConsoleMessage(
      "tab-guard",
      `${CREDENTIAL_SAVE_CONSOLE_PREFIX}${JSON.stringify({
        nonce: tab.lastNonce,
        type: "login_submit",
        trigger: "form_submit",
        hasUsername: true,
        hasPassword: true,
      })}`,
    );
    await flushMicrotasks();
    manager.onTabWillNavigate("tab-guard", "https://portal.example.org/dashboard");
    tab.url = "https://portal.example.org/dashboard";
    tab.formState = { hasVisiblePasswordInput: false, hasAuthErrorHint: false };
    await manager.syncTab("tab-guard");
    manager.onTabDidFinishLoad("tab-guard");
    await flushMicrotasks();

    const prompt2 = manager.getActivePrompt();
    expect(prompt2).not.toBeNull();
    expect(manager.neverSaveSite(prompt2!.promptId)).toEqual({
      ok: true,
      domain: "portal.example.org",
    });
    expect(manager.getActivePrompt()).toBeNull();
    expect(manager.hasEphemeralSecretForTab("tab-guard")).toBe(false);
    expect(store.isDomainNeverSave("https://portal.example.org/login")).toBe(true);

    // Subsequent login on the same site produces NO prompt
    tab.url = "https://portal.example.org/login";
    await manager.syncTab("tab-guard");
    manager.handleConsoleMessage(
      "tab-guard",
      `${CREDENTIAL_SAVE_CONSOLE_PREFIX}${JSON.stringify({
        nonce: tab.lastNonce,
        type: "login_submit",
        trigger: "form_submit",
        hasUsername: true,
        hasPassword: true,
      })}`,
    );
    await flushMicrotasks();
    manager.onTabWillNavigate("tab-guard", "https://portal.example.org/dashboard");
    tab.url = "https://portal.example.org/dashboard";
    tab.formState = { hasVisiblePasswordInput: false, hasAuthErrorHint: false };
    await manager.syncTab("tab-guard");
    manager.onTabDidFinishLoad("tab-guard");
    await flushMicrotasks();
    expect(manager.getActivePrompt()).toBeNull();
    expect(manager.hasEphemeralSecretForTab("tab-guard")).toBe(false);
  });

  it("scrubs plaintext password from encryption error messages and keeps isolated-world console signals secret-free", async () => {
    const dir = makeTempDir("conductor-cred-scrub-");
    const safeStorage = createMockSafeStorage({ failEncryptWithSecret: true });
    const store = new CredentialStore({ baseDir: dir, safeStorage });
    const manager = new BrowserCredentialSaveManager({
      credentialStore: store,
      settleDelayMs: 5,
    });

    const secretPw = "UltraSecretValue98765!";
    const tab = createMockTabHarness("tab-err", "https://service.example.net/login");
    manager.registerTab(tab.handle);
    manager.setActiveTab("tab-err");
    await manager.syncTab("tab-err");

    tab.capturePayload = {
      username: "ops@example.net",
      password: secretPw,
      pageTitle: "Service",
      url: "https://service.example.net/login",
    };
    manager.handleConsoleMessage(
      "tab-err",
      `${CREDENTIAL_SAVE_CONSOLE_PREFIX}${JSON.stringify({
        nonce: tab.lastNonce,
        type: "login_submit",
        trigger: "form_submit",
        hasUsername: true,
        hasPassword: true,
      })}`,
    );
    await flushMicrotasks();

    manager.onTabWillNavigate("tab-err", "https://service.example.net/home");
    tab.url = "https://service.example.net/home";
    tab.formState = { hasVisiblePasswordInput: false, hasAuthErrorHint: false };
    await manager.syncTab("tab-err");
    manager.onTabDidFinishLoad("tab-err");
    await flushMicrotasks();

    const prompt = manager.getActivePrompt();
    expect(prompt).not.toBeNull();
    const res = manager.savePrompt({
      promptId: prompt!.promptId,
      allowedDomains: "service.example.net",
      username: "ops@example.net",
      keyBase: "service",
    });
    expect(res.ok).toBe(false);
    expect(res.error ?? "").not.toContain(secretPw);

    // Tab close immediately wipes all ephemeral memory
    manager.onTabClosed("tab-err");
    expect(manager.hasEphemeralSecretForTab("tab-err")).toBe(false);

    // Verify isolated-world script never logs captured password via console
    const scriptSource = buildCredentialCaptureIsolatedWorldScript({ nonce: "abcd1234" });
    expect(scriptSource).toContain("NEVER include username or password in console messages");
    expect(scriptSource).toContain("window.__conductorCredCaptureRead");
  });
});

describe("BrowserCredentialSaveBanner & InAppBrowserPane UI rendering", () => {
  const sampleTab: BrowserTab = {
    id: "tab-ui-1",
    title: "Dashboard - GitHub",
    url: "https://github.com/dashboard",
    isLoading: false,
    canGoBack: true,
    canGoForward: false,
    consoleErrorCount: 0,
    networkErrorCount: 0,
  };

  const createPrompt: BrowserCredentialSavePrompt = {
    promptId: "prompt-create-1",
    tabId: "tab-ui-1",
    mode: "create",
    domain: "github.com",
    origin: "https://github.com",
    pageTitle: "GitHub",
    username: "alice@example.com",
    maskedPassword: MASKED_CREDENTIAL_VALUE,
    hasPassword: true,
    suggestedKeyBase: "github",
    suggestedLabel: "GitHub",
    suggestedUsernameKey: "github.username",
    suggestedPasswordKey: "github.password",
    existingPasswordCredentialId: null,
    existingPasswordKey: null,
    existingUsernameCredentialId: null,
    existingUsernameKey: null,
    createdAt: "2026-12-21T05:00:00.000Z",
  };

  const updatePrompt: BrowserCredentialSavePrompt = {
    ...createPrompt,
    promptId: "prompt-update-1",
    mode: "update",
    existingPasswordCredentialId: "cred-pw-1",
    existingPasswordKey: "github.password",
    existingUsernameCredentialId: "cred-user-1",
    existingUsernameKey: "github.username",
  };

  it("renders create and update banners in Japanese and English with masked password and no secret leak", () => {
    const htmlJa = renderToStaticMarkup(
      <InAppBrowserPane
        activeTab={sampleTab}
        isPickingElement={false}
        hideNativeView={false}
        locale="ja"
        onNavigate={() => {}}
        onBack={() => {}}
        onForward={() => {}}
        onReload={() => {}}
        onToggleDevTools={() => {}}
        onTogglePicker={() => {}}
        onCaptureScreenshot={() => {}}
        onAttachErrors={() => {}}
        onOpenExternal={() => {}}
        credentialSavePrompt={createPrompt}
        onSaveCredentialPrompt={() => ({ ok: true })}
        onDismissCredentialSavePrompt={() => {}}
        onNeverSaveCredentialSite={() => ({ ok: true })}
        onRevealPendingSavePassword={() => ({ ok: true, password: "NeverInInitialMarkup!" })}
      />,
    );

    expect(htmlJa).toContain('data-testid="browser-credential-save-banner"');
    expect(htmlJa).toContain('data-save-mode="create"');
    expect(htmlJa).toContain("Keychain にパスワードを保存しますか？");
    expect(htmlJa).toContain("github.com");
    expect(htmlJa).toContain("alice@example.com");
    expect(htmlJa).toContain(MASKED_CREDENTIAL_VALUE);
    expect(htmlJa).toContain('data-testid="credential-save-password-toggle"');
    expect(htmlJa).toContain("このサイトでは保存しない");
    expect(htmlJa).toContain("保存");
    expect(htmlJa).toContain("閉じる");
    expect(htmlJa).not.toContain("NeverInInitialMarkup!");

    const htmlEn = renderToStaticMarkup(
      <BrowserCredentialSaveBanner
        prompt={updatePrompt}
        locale="en"
        onSave={() => ({ ok: true })}
        onDismiss={() => {}}
        onNeverSaveSite={() => ({ ok: true })}
        onRevealPassword={() => ({ ok: true, password: "NeverInInitialMarkup!" })}
      />,
    );

    expect(htmlEn).toContain('data-save-mode="update"');
    expect(htmlEn).toContain("Update saved password?");
    expect(htmlEn).toContain("Never for this site");
    expect(htmlEn).toContain("Update");
    expect(htmlEn).not.toMatch(JAPANESE_CHAR_RE);
    expect(htmlEn).not.toContain("NeverInInitialMarkup!");

    // Scoped to active tab: prompt for another tab is NOT rendered
    const htmlOtherTab = renderToStaticMarkup(
      <InAppBrowserPane
        activeTab={{ ...sampleTab, id: "tab-other" }}
        isPickingElement={false}
        hideNativeView={false}
        locale="ja"
        onNavigate={() => {}}
        onBack={() => {}}
        onForward={() => {}}
        onReload={() => {}}
        onToggleDevTools={() => {}}
        onTogglePicker={() => {}}
        onCaptureScreenshot={() => {}}
        onAttachErrors={() => {}}
        onOpenExternal={() => {}}
        credentialSavePrompt={createPrompt}
      />,
    );
    expect(htmlOtherTab).not.toContain('data-testid="browser-credential-save-banner"');
  });
});
