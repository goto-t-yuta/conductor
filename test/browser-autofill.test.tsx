import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AUTOFILL_CONSOLE_PREFIX,
  BrowserAutofillManager,
  executeBrowserAutofillWithCredentials,
  type AutofillSlotName,
  type BrowserAutofillDriver,
  type BrowserAutofillTargetSlots,
} from "../src/main/browser-autofill-manager.js";
import type { BrowserManager } from "../src/main/browser-manager.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import { CredentialStore, type SafeStorageAdapter } from "../src/main/credential-store.js";
import { StateStore } from "../src/main/state-store.js";
import { InAppBrowserPane } from "../src/renderer/components/InAppBrowserPane.js";
import {
  buildBrowserAutofillCandidates,
  classifyLoginInputDescriptor,
  evaluateStrictAutofillDomainAccess,
  extractAccountHintFromMemo,
  extractAutofillHost,
  parseCredentialKeyRole,
  stripCredentialRoleFromLabel,
} from "../src/shared/browser-autofill.js";
import { MASKED_CREDENTIAL_VALUE, type CredentialView } from "../src/shared/credentials.js";
import type { BrowserAutofillRequest, BrowserTab, CredentialVaultSnapshot } from "../src/shared/types.js";

const JAPANESE_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;

const tempDirs: string[] = [];
const activeControllers: ConductorController[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createMockSafeStorage(options?: {
  available?: boolean;
  onDecrypt?: () => void;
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

function makeCredView(partial: Partial<CredentialView> & { key: string; label: string }): CredentialView {
  const now = partial.updatedAt ?? "2026-12-18T10:00:00.000Z";
  return {
    id: partial.id ?? `cred-${partial.key}`,
    key: partial.key,
    label: partial.label,
    allowedDomains: partial.allowedDomains ?? [],
    memo: partial.memo ?? "",
    createdAt: partial.createdAt ?? now,
    updatedAt: now,
    ref: `secret://${partial.key}`,
    maskedValue: partial.hasSecret === false ? "" : MASKED_CREDENTIAL_VALUE,
    hasSecret: partial.hasSecret ?? true,
    storageBackend: partial.storageBackend ?? "keychain",
  };
}

afterEach(async () => {
  while (activeControllers.length > 0) {
    const ctrl = activeControllers.pop()!;
    await ctrl.shutdown().catch(() => {});
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe("Strict allowed_domains matching for browser autofill", () => {
  it("enforces exact, wildcard subdomain, port, protocol, and rejects empty allowedDomains and phishing URLs", () => {
    expect(extractAutofillHost("https://GitHub.com./login?next=/")).toBe("github.com");
    expect(extractAutofillHost("http://localhost:3000/signin")).toBe("localhost:3000");
    expect(extractAutofillHost("file:///tmp/login.html")).toBeNull();
    expect(extractAutofillHost("javascript:alert(1)")).toBeNull();
    expect(extractAutofillHost("data:text/html,<input type=password>")).toBeNull();

    // Empty allowedDomains MUST ALWAYS be denied for autofill
    expect(
      evaluateStrictAutofillDomainAccess([], "https://github.com/login").allowed,
    ).toBe(false);

    // Exact domain match
    expect(
      evaluateStrictAutofillDomainAccess(["github.com"], "https://github.com/login"),
    ).toMatchObject({ allowed: true, currentHost: "github.com", matchedPattern: "github.com" });

    // Classic spoofing / phishing attempts MUST be rejected
    expect(
      evaluateStrictAutofillDomainAccess(["github.com"], "https://evil-github.com/login").allowed,
    ).toBe(false);
    expect(
      evaluateStrictAutofillDomainAccess(["github.com"], "https://github.com.attacker.test/login").allowed,
    ).toBe(false);
    expect(
      evaluateStrictAutofillDomainAccess(["github.com"], "https://sub.github.com/login").allowed,
    ).toBe(false);
    expect(
      evaluateStrictAutofillDomainAccess(["github.com"], "https://github.com@evil.com/login").allowed,
    ).toBe(false);
    expect(
      evaluateStrictAutofillDomainAccess(["github.com"], "file:///tmp/github.com/login.html").allowed,
    ).toBe(false);

    // Subdomain wildcard
    expect(
      evaluateStrictAutofillDomainAccess(["*.example.com"], "https://auth.example.com/signin").allowed,
    ).toBe(true);
    expect(
      evaluateStrictAutofillDomainAccess(["*.example.com"], "https://a.b.example.com/signin").allowed,
    ).toBe(true);
    expect(
      evaluateStrictAutofillDomainAccess(["*.example.com"], "https://example.com/signin").allowed,
    ).toBe(false);
    expect(
      evaluateStrictAutofillDomainAccess(["*.example.com"], "https://evil-example.com/signin").allowed,
    ).toBe(false);

    // Port-scoped
    expect(
      evaluateStrictAutofillDomainAccess(["localhost:3000"], "http://localhost:3000/login").allowed,
    ).toBe(true);
    expect(
      evaluateStrictAutofillDomainAccess(["localhost:3000"], "http://localhost:8080/login").allowed,
    ).toBe(false);
  });
});

describe("Credential pairing and candidate generation", () => {
  it("parses role suffixes across separators and extracts clean titles and account hints", () => {
    expect(parseCredentialKeyRole("github.username")).toEqual({
      base: "github",
      separator: ".",
      role: "username",
    });
    expect(parseCredentialKeyRole("github.password")).toEqual({
      base: "github",
      separator: ".",
      role: "password",
    });
    expect(parseCredentialKeyRole("corp-login-id")).toEqual({
      base: "corp",
      separator: "-",
      role: "username",
    });
    expect(parseCredentialKeyRole("portal_pwd")).toEqual({
      base: "portal",
      separator: "_",
      role: "password",
    });
    expect(parseCredentialKeyRole("username")).toEqual({
      base: "",
      separator: "",
      role: "username",
    });
    expect(parseCredentialKeyRole("password")).toEqual({
      base: "",
      separator: "",
      role: "password",
    });
    expect(parseCredentialKeyRole("oauth.secret")).toEqual({
      base: "oauth.secret",
      separator: "",
      role: null,
    });

    expect(stripCredentialRoleFromLabel("GitHub (Username)")).toBe("GitHub");
    expect(stripCredentialRoleFromLabel("GitHub (Password)")).toBe("GitHub");
    expect(stripCredentialRoleFromLabel("社内ポータル (パスワード)")).toBe("社内ポータル");
    expect(extractAccountHintFromMemo("Account: alice@example.com / Prod admin")).toBe(
      "alice@example.com",
    );
    expect(extractAccountHintFromMemo("Regular note without account prefix")).toBeNull();
  });

  it("pairs matching username + password entries, isolates multiple accounts, excludes non-matching/unrestricted entries, and sorts by focused field", () => {
    const creds: CredentialView[] = [
      makeCredView({
        key: "github-work.username",
        label: "GitHub Work (Username)",
        allowedDomains: ["github.com"],
      }),
      makeCredView({
        key: "github-work.password",
        label: "GitHub Work (Password)",
        allowedDomains: ["github.com"],
        memo: "Account: work@corp.example / SSO backup",
      }),
      makeCredView({
        key: "github-personal.email",
        label: "GitHub Personal (Email)",
        allowedDomains: ["github.com"],
      }),
      makeCredView({
        key: "github-personal.pass",
        label: "GitHub Personal (Password)",
        allowedDomains: ["github.com"],
      }),
      makeCredView({
        key: "github-deploy.password",
        label: "GitHub Deploy Key",
        allowedDomains: ["github.com"],
      }),
      makeCredView({
        key: "github-bot.username",
        label: "GitHub Bot Handle",
        allowedDomains: ["github.com"],
      }),
      makeCredView({
        key: "github-token",
        label: "GitHub PAT",
        allowedDomains: ["github.com"],
      }),
      // Should NEVER match github.com (different domain)
      makeCredView({
        key: "gitlab.username",
        label: "GitLab (Username)",
        allowedDomains: ["gitlab.com"],
      }),
      makeCredView({
        key: "gitlab.password",
        label: "GitLab (Password)",
        allowedDomains: ["gitlab.com"],
      }),
      // Should NEVER match (unrestricted empty allowedDomains)
      makeCredView({
        key: "openai.api_key",
        label: "OpenAI API Key",
        allowedDomains: [],
      }),
      // Should NEVER match (no encrypted secret payload)
      makeCredView({
        key: "broken.password",
        label: "Broken Entry",
        allowedDomains: ["github.com"],
        hasSecret: false,
      }),
    ];

    const onPasswordFocus = buildBrowserAutofillCandidates(creds, "https://github.com/login", {
      focusedFieldKind: "password",
    });

    expect(onPasswordFocus).toHaveLength(5);
    expect(onPasswordFocus[0]).toMatchObject({
      kind: "pair",
      title: "GitHub Work",
      accountHint: "work@corp.example",
      subtitle: "work@corp.example",
      usernameKey: "github-work.username",
      passwordKey: "github-work.password",
      singleKey: null,
      matchedDomains: ["github.com"],
    });
    expect(onPasswordFocus[1]).toMatchObject({
      kind: "pair",
      title: "GitHub Personal",
      usernameKey: "github-personal.email",
      passwordKey: "github-personal.pass",
    });
    // Password focus prioritizes password single before generic single before username single
    expect(onPasswordFocus[2]).toMatchObject({
      kind: "password",
      passwordKey: "github-deploy.password",
    });
    expect(onPasswordFocus[3]).toMatchObject({
      kind: "single",
      singleKey: "github-token",
    });
    expect(onPasswordFocus[4]).toMatchObject({
      kind: "username",
      usernameKey: "github-bot.username",
    });

    // When username field is focused, username single ranks ahead of password single
    const onUsernameFocus = buildBrowserAutofillCandidates(creds, "https://github.com/login", {
      focusedFieldKind: "username",
    });
    expect(onUsernameFocus[2]).toMatchObject({
      kind: "username",
      usernameKey: "github-bot.username",
    });
    expect(onUsernameFocus[4]).toMatchObject({
      kind: "password",
      passwordKey: "github-deploy.password",
    });

    // Wrong domain returns zero candidates
    expect(buildBrowserAutofillCandidates(creds, "https://evil-github.com/login")).toEqual([]);
  });

  it("pairs bare `username` + `password` and cross-separator same-base credentials cleanly", () => {
    const bareCreds: CredentialView[] = [
      makeCredView({
        key: "username",
        label: "Staging (Username)",
        allowedDomains: ["localhost:3000"],
      }),
      makeCredView({
        key: "password",
        label: "Staging (Password)",
        allowedDomains: ["localhost:3000"],
      }),
      makeCredView({
        key: "admin.user",
        label: "Admin (User)",
        allowedDomains: ["localhost:3000"],
      }),
      makeCredView({
        key: "admin-password",
        label: "Admin (Password)",
        allowedDomains: ["localhost:3000"],
      }),
    ];

    const candidates = buildBrowserAutofillCandidates(bareCreds, "http://localhost:3000/login");
    expect(candidates).toHaveLength(2);
    expect(candidates.map((c) => [c.usernameKey, c.passwordKey])).toEqual([
      ["username", "password"],
      ["admin.user", "admin-password"],
    ]);
  });
});

describe("Login input classification heuristics", () => {
  it("detects password, email/username, Japanese labels, and preceding-password fields while excluding search and OTP inputs", () => {
    expect(classifyLoginInputDescriptor({ type: "password" })).toBe("password");
    expect(classifyLoginInputDescriptor({ type: "text", autocomplete: "current-password" })).toBe(
      "password",
    );
    expect(classifyLoginInputDescriptor({ type: "email" })).toBe("username");
    expect(classifyLoginInputDescriptor({ type: "text", autocomplete: "username" })).toBe(
      "username",
    );
    expect(classifyLoginInputDescriptor({ type: "text", name: "login_id" })).toBe("username");
    expect(
      classifyLoginInputDescriptor({ type: "text", placeholder: "メールアドレスを入力" }),
    ).toBe("username");
    expect(classifyLoginInputDescriptor({ type: "text", labelText: "ユーザー名" })).toBe(
      "username",
    );
    expect(
      classifyLoginInputDescriptor({ type: "text", name: "f1", isPrecedingPasswordInput: true }),
    ).toBe("username");

    // Excluded non-login fields
    expect(classifyLoginInputDescriptor({ type: "search", name: "search" })).toBe("none");
    expect(
      classifyLoginInputDescriptor({ type: "text", role: "searchbox", placeholder: "Search..." }),
    ).toBe("other");
    expect(classifyLoginInputDescriptor({ type: "text", placeholder: "サイト内検索" })).toBe(
      "other",
    );
    expect(
      classifyLoginInputDescriptor({ type: "text", autocomplete: "one-time-code", name: "otp" }),
    ).toBe("none");
    expect(classifyLoginInputDescriptor({ type: "text", name: "totp_code" })).toBe("other");
    expect(classifyLoginInputDescriptor({ type: "password", disabled: true })).toBe("none");
    expect(classifyLoginInputDescriptor({ type: "password", readOnly: true })).toBe("none");
    expect(classifyLoginInputDescriptor({ tagName: "textarea", name: "username" })).toBe("none");
  });
});

describe("Main-process autofill execution (zero-leak & strict domain enforcement)", () => {
  function setupStoreWithPair(options?: { onDecrypt?: () => void }) {
    const dir = makeTempDir("conductor-autofill-store-");
    const safeStorage = createMockSafeStorage({ onDecrypt: options?.onDecrypt });
    const store = new CredentialStore({ baseDir: dir, safeStorage });
    store.upsert({
      key: "github.username",
      label: "GitHub (Username)",
      secret: "alice@example.com",
      allowedDomains: ["github.com"],
    });
    store.upsert({
      key: "github.password",
      label: "GitHub (Password)",
      secret: "Super$ecretPass!99",
      allowedDomains: ["github.com"],
      memo: "Account: alice@example.com",
    });
    store.upsert({
      key: "unrestricted.password",
      label: "Global Secret",
      secret: "GlobalOnlySecret!42",
      allowedDomains: [],
    });
    return { store, safeStorage };
  }

  function createMockDriver(config: {
    getUrl: () => string;
    slots: BrowserAutofillTargetSlots;
    onFocusSlot?: (slot: AutofillSlotName) => boolean;
    onInsertText?: (text: string) => void;
  }) {
    const events: string[] = [];
    const inserted: Array<{ slot: AutofillSlotName | null; text: string }> = [];
    const markedSlots: AutofillSlotName[] = [];
    const changedSlots: AutofillSlotName[] = [];
    let currentSlot: AutofillSlotName | null = null;
    let cleanedUp = false;

    const driver: BrowserAutofillDriver = {
      getCurrentUrl: config.getUrl,
      prepareFields: async () => {
        events.push("prepareFields");
        return config.slots;
      },
      focusSlot: async (slot) => {
        events.push(`focus:${slot}`);
        currentSlot = slot;
        return config.onFocusSlot ? config.onFocusSlot(slot) : true;
      },
      markSlotSecretFilled: async (slot) => {
        markedSlots.push(slot);
      },
      clearFocusedInput: async () => {
        events.push(`clear:${currentSlot}`);
      },
      insertText: async (text) => {
        if (config.onInsertText) config.onInsertText(text);
        inserted.push({ slot: currentSlot, text });
      },
      dispatchSlotChange: async (slot) => {
        changedSlots.push(slot);
      },
      cleanupTargets: async () => {
        cleanedUp = true;
      },
    };

    return { driver, events, inserted, markedSlots, changedSlots, getCleanedUp: () => cleanedUp };
  }

  it("fills both username and password in 1 click, marks fields secret-filled, and never leaks secrets in result or audit log", async () => {
    const { store } = setupStoreWithPair();
    const mock = createMockDriver({
      getUrl: () => "https://github.com/login",
      slots: {
        hasUsernameField: true,
        hasPasswordField: true,
        hasFocusedField: true,
        focusedFieldKind: "username",
      },
    });

    const result = await executeBrowserAutofillWithCredentials({
      request: {
        usernameKey: "github.username",
        passwordKey: "github.password",
        mode: "pair",
      },
      driver: mock.driver,
      credentialStore: store,
    });

    expect(result).toEqual({
      ok: true,
      filledFields: ["username", "password"],
      filledRefs: ["secret://github.username", "secret://github.password"],
    });
    expect(mock.inserted).toEqual([
      { slot: "username", text: "alice@example.com" },
      { slot: "password", text: "Super$ecretPass!99" },
    ]);
    expect(mock.markedSlots).toEqual(["username", "password"]);
    expect(mock.changedSlots).toEqual(["username", "password"]);
    expect(mock.getCleanedUp()).toBe(true);

    // Verify ZERO raw secrets in result JSON or audit log JSONL
    const resultJson = JSON.stringify(result);
    expect(resultJson).not.toContain("Super$ecretPass!99");
    expect(resultJson).not.toContain("alice@example.com");

    const auditRaw = fs.readFileSync(store.auditLogFile, "utf8");
    expect(auditRaw).not.toContain("Super$ecretPass!99");
    expect(auditRaw).not.toContain("alice@example.com");
    const entries = store.readRecentAuditEntries(10);
    expect(entries.filter((e) => e.action === "inject_allowed")).toHaveLength(2);
  });

  it("handles 2-step login pages cleanly (fills username on step 1, password on step 2)", async () => {
    const { store } = setupStoreWithPair();

    // Step 1: only username/email input visible
    const step1 = createMockDriver({
      getUrl: () => "https://github.com/login",
      slots: {
        hasUsernameField: true,
        hasPasswordField: false,
        hasFocusedField: true,
        focusedFieldKind: "username",
      },
    });
    const res1 = await executeBrowserAutofillWithCredentials({
      request: { usernameKey: "github.username", passwordKey: "github.password", mode: "pair" },
      driver: step1.driver,
      credentialStore: store,
    });
    expect(res1.ok).toBe(true);
    expect(res1.filledFields).toEqual(["username"]);
    expect(step1.inserted).toEqual([{ slot: "username", text: "alice@example.com" }]);

    // Step 2: only password input visible
    const step2 = createMockDriver({
      getUrl: () => "https://github.com/login/password",
      slots: {
        hasUsernameField: false,
        hasPasswordField: true,
        hasFocusedField: true,
        focusedFieldKind: "password",
      },
    });
    const res2 = await executeBrowserAutofillWithCredentials({
      request: { usernameKey: "github.username", passwordKey: "github.password", mode: "pair" },
      driver: step2.driver,
      credentialStore: store,
    });
    expect(res2.ok).toBe(true);
    expect(res2.filledFields).toEqual(["password"]);
    expect(step2.inserted).toEqual([{ slot: "password", text: "Super$ecretPass!99" }]);
  });

  it("blocks mismatched domains and unrestricted credentials BEFORE touching DOM or decrypting", async () => {
    let decryptCalls = 0;
    const { store } = setupStoreWithPair({ onDecrypt: () => { decryptCalls += 1; } });

    // Mismatched phishing domain
    const evilMock = createMockDriver({
      getUrl: () => "https://evil-github.com/login",
      slots: {
        hasUsernameField: true,
        hasPasswordField: true,
        hasFocusedField: true,
        focusedFieldKind: "username",
      },
    });
    const deniedDomain = await executeBrowserAutofillWithCredentials({
      request: { usernameKey: "github.username", passwordKey: "github.password", mode: "pair" },
      driver: evilMock.driver,
      credentialStore: store,
    });
    expect(deniedDomain.ok).toBe(false);
    expect(deniedDomain.code).toBe("domain_not_allowed");
    expect(decryptCalls).toBe(0);
    expect(evilMock.events).toEqual([]);
    expect(evilMock.inserted).toEqual([]);

    // Unrestricted credential (empty allowedDomains) MUST be refused for autofill
    const unrestrictedMock = createMockDriver({
      getUrl: () => "https://github.com/login",
      slots: {
        hasUsernameField: false,
        hasPasswordField: true,
        hasFocusedField: true,
        focusedFieldKind: "password",
      },
    });
    const deniedUnrestricted = await executeBrowserAutofillWithCredentials({
      request: { passwordKey: "unrestricted.password", mode: "password" },
      driver: unrestrictedMock.driver,
      credentialStore: store,
    });
    expect(deniedUnrestricted.ok).toBe(false);
    expect(deniedUnrestricted.code).toBe("domain_not_allowed");
    expect(decryptCalls).toBe(0);
    expect(unrestrictedMock.events).toEqual([]);
  });

  it("blocks mid-fill redirect phishing before decrypting the password", async () => {
    let decryptCalls = 0;
    const { store } = setupStoreWithPair({ onDecrypt: () => { decryptCalls += 1; } });
    let liveUrl = "https://github.com/login";

    const redirectMock = createMockDriver({
      getUrl: () => liveUrl,
      slots: {
        hasUsernameField: true,
        hasPasswordField: true,
        hasFocusedField: true,
        focusedFieldKind: "username",
      },
      onFocusSlot: (slot) => {
        // Simulate page redirecting to an attacker origin right when password input gets focus
        if (slot === "password") {
          liveUrl = "https://attacker.example/steal";
        }
        return true;
      },
    });

    const result = await executeBrowserAutofillWithCredentials({
      request: { usernameKey: "github.username", passwordKey: "github.password", mode: "pair" },
      driver: redirectMock.driver,
      credentialStore: store,
    });

    expect(result.ok).toBe(false);
    expect(result.code).toBe("domain_not_allowed");
    // Only username decrypted on github.com; password was NEVER decrypted on attacker.example
    expect(decryptCalls).toBe(1);
    expect(redirectMock.inserted).toEqual([{ slot: "username", text: "alice@example.com" }]);
  });

  it("scrubs accidental raw secret leakage from CDP error messages and refuses when no input exists", async () => {
    let decryptCalls = 0;
    const { store } = setupStoreWithPair({ onDecrypt: () => { decryptCalls += 1; } });

    // No target input -> returns no_target_field without decrypting
    const emptyFormMock = createMockDriver({
      getUrl: () => "https://github.com/dashboard",
      slots: {
        hasUsernameField: false,
        hasPasswordField: false,
        hasFocusedField: false,
        focusedFieldKind: "none",
      },
    });
    const noField = await executeBrowserAutofillWithCredentials({
      request: { usernameKey: "github.username", passwordKey: "github.password", mode: "pair" },
      driver: emptyFormMock.driver,
      credentialStore: store,
    });
    expect(noField.ok).toBe(false);
    expect(noField.code).toBe("no_target_field");
    expect(decryptCalls).toBe(0);

    // CDP failure containing secret -> scrubbed cleanly
    const throwingMock = createMockDriver({
      getUrl: () => "https://github.com/login",
      slots: {
        hasUsernameField: false,
        hasPasswordField: true,
        hasFocusedField: true,
        focusedFieldKind: "password",
      },
      onInsertText: (text) => {
        throw new Error(`CDP failed inserting ${text} into #password`);
      },
    });
    const failed = await executeBrowserAutofillWithCredentials({
      request: { passwordKey: "github.password", mode: "password" },
      driver: throwingMock.driver,
      credentialStore: store,
    });
    expect(failed.ok).toBe(false);
    expect(failed.code).toBe("inject_failed");
    expect(failed.error).not.toContain("Super$ecretPass!99");
    expect(failed.error).toContain(MASKED_CREDENTIAL_VALUE);
  });
});

describe("BrowserAutofillManager isolated-world bridge & security", () => {
  it("never embeds secrets or credential keys in injected scripts, rejects spoofed nonces/origins, and tears down on cross-domain navigation", async () => {
    const dir = makeTempDir("conductor-autofill-mgr-");
    const store = new CredentialStore({ baseDir: dir, safeStorage: createMockSafeStorage() });
    store.upsert({
      key: "github.username",
      label: "GitHub (Username)",
      secret: "alice@example.com",
      allowedDomains: ["github.com"],
    });
    store.upsert({
      key: "github.password",
      label: "GitHub (Password)",
      secret: "TopSecretValue!77",
      allowedDomains: ["github.com"],
      memo: "Account: alice@example.com",
    });

    const emittedStates: Array<ReturnType<BrowserAutofillManager["getActivePageState"]>> = [];
    const manager = new BrowserAutofillManager({
      credentialStore: store,
      getLocale: () => "ja",
      onStateChanged: (st) => emittedStates.push(st),
    });

    let currentUrl = "https://github.com/login";
    const executedScripts: string[] = [];
    const autofillCalls: BrowserAutofillRequest[] = [];

    manager.registerTab({
      tabId: "tab-1",
      getUrl: () => currentUrl,
      executeInIsolatedWorld: async <T = unknown,>(code: string) => {
        executedScripts.push(code);
        return undefined as T;
      },
      performAutofill: async (req) => {
        autofillCalls.push(req);
        return { ok: true, filledFields: ["username", "password"], filledRefs: [] };
      },
    });
    manager.setActiveTab("tab-1");
    await manager.syncTab("tab-1");

    expect(executedScripts).toHaveLength(1);
    const syncedScript = executedScripts[0]!;
    // Script MUST NEVER contain raw secrets OR internal credential keys!
    expect(syncedScript).not.toContain("TopSecretValue!77");
    expect(syncedScript).not.toContain("secret://");
    expect(syncedScript).not.toContain("github.password");
    expect(syncedScript).not.toContain("github.username");
    // Script contains safe metadata (title + host)
    expect(syncedScript).toContain("GitHub");
    expect(syncedScript).toContain("github.com");

    // Extract generated syncNonce & opaque token from the payload serialized in script
    const payloadMatch = syncedScript.match(/const PAYLOAD = (\{.*?\});/);
    expect(payloadMatch).toBeTruthy();
    const payload = JSON.parse(payloadMatch![1]!) as {
      nonce: string;
      host: string;
      items: Array<{ token: string; kind: string; title: string }>;
    };
    expect(payload.nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(payload.items).toHaveLength(1);
    const validToken = payload.items[0]!.token;

    // 1. Spoofed console message with wrong nonce MUST be ignored
    expect(
      manager.handleConsoleMessage(
        "tab-1",
        `${AUTOFILL_CONSOLE_PREFIX}${JSON.stringify({
          nonce: "deadbeef",
          type: "select",
          token: validToken,
        })}`,
      ),
    ).toBe(true);
    expect(autofillCalls).toHaveLength(0);

    // 2. Valid nonce + state message updates active page state
    manager.handleConsoleMessage(
      "tab-1",
      `${AUTOFILL_CONSOLE_PREFIX}${JSON.stringify({
        nonce: payload.nonce,
        type: "state",
        hasLoginForm: true,
        focusedFieldKind: "username",
      })}`,
    );
    expect(manager.getActivePageState()).toMatchObject({
      tabId: "tab-1",
      host: "github.com",
      hasLoginForm: true,
      focusedFieldKind: "username",
      candidateCount: 1,
    });

    // 3. Valid nonce + valid token triggers performAutofill with exact paired keys
    manager.handleConsoleMessage(
      "tab-1",
      `${AUTOFILL_CONSOLE_PREFIX}${JSON.stringify({
        nonce: payload.nonce,
        type: "select",
        token: validToken,
        mode: "pair",
      })}`,
    );
    expect(autofillCalls).toEqual([
      {
        usernameKey: "github.username",
        passwordKey: "github.password",
        credentialKey: null,
        mode: "pair",
      },
    ]);

    // 4. Origin changed BEFORE sync -> stale nonce MUST be rejected
    currentUrl = "https://evil.example/phish";
    manager.handleConsoleMessage(
      "tab-1",
      `${AUTOFILL_CONSOLE_PREFIX}${JSON.stringify({
        nonce: payload.nonce,
        type: "select",
        token: validToken,
      })}`,
    );
    expect(autofillCalls).toHaveLength(1);

    // 5. Cross-domain navigation sync tears down popover cleanly with nonce: null & items: []
    manager.onTabWillNavigate("tab-1");
    await manager.syncTab("tab-1");
    const teardownMatch = executedScripts[executedScripts.length - 1]!.match(
      /const PAYLOAD = (\{.*?\});/,
    );
    expect(JSON.parse(teardownMatch![1]!)).toMatchObject({
      nonce: null,
      host: null,
      items: [],
    });
    expect(emittedStates.at(-1)?.candidateCount).toBe(0);
  });
});

describe("InAppBrowserPane autofill toolbar UI & ConductorController sync", () => {
  const GITHUB_TAB: BrowserTab = {
    id: "bt-gh",
    title: "Sign in to GitHub",
    url: "https://github.com/login",
    projectId: null,
    isLoading: false,
    canGoBack: false,
    canGoForward: false,
    consoleErrorCount: 0,
    networkErrorCount: 0,
  };

  const OTHER_TAB: BrowserTab = {
    ...GITHUB_TAB,
    id: "bt-other",
    title: "Other Site",
    url: "https://other.example.org/login",
  };

  const VAULT_SNAPSHOT: CredentialVaultSnapshot = {
    status: {
      encryptionAvailable: true,
      backend: "keychain",
      count: 4,
      warning: null,
    },
    credentials: [
      makeCredView({
        key: "github.username",
        label: "GitHub (Username)",
        allowedDomains: ["github.com"],
      }),
      makeCredView({
        key: "github.password",
        label: "GitHub (Password)",
        allowedDomains: ["github.com"],
        memo: "Account: alice@example.com",
      }),
      makeCredView({
        key: "github-deploy.password",
        label: "GitHub Deploy",
        allowedDomains: ["github.com"],
      }),
      makeCredView({
        key: "global.api",
        label: "Unrestricted API Key",
        allowedDomains: [],
      }),
    ],
  };

  it("renders toolbar Key badge, login-form indicator, paired 1-click UI, and excludes unrestricted/unrelated credentials", () => {
    const html = renderToStaticMarkup(
      <InAppBrowserPane
        activeTab={GITHUB_TAB}
        isPickingElement={false}
        hideNativeView={false}
        locale="ja"
        credentials={VAULT_SNAPSHOT}
        autofillPageState={{
          tabId: GITHUB_TAB.id,
          url: GITHUB_TAB.url,
          host: "github.com",
          hasLoginForm: true,
          focusedFieldKind: "username",
          candidateCount: 2,
        }}
        defaultAutofillOpen={true}
        onNavigate={vi.fn()}
        onBack={vi.fn()}
        onForward={vi.fn()}
        onReload={vi.fn()}
        onToggleDevTools={vi.fn()}
        onTogglePicker={vi.fn()}
        onCaptureScreenshot={vi.fn()}
        onAttachErrors={vi.fn()}
        onOpenExternal={vi.fn()}
        onAutofillCredential={vi.fn()}
        onOpenCredentialsSettings={vi.fn()}
      />,
    );

    expect(html).toContain('data-testid="browser-toolbar-autofill-btn"');
    expect(html).toContain('data-match-count="2"');
    expect(html).toContain('data-testid="browser-autofill-panel"');
    expect(html).toContain('data-testid="browser-autofill-host-badge"');
    expect(html).toContain("github.com");
    expect(html).toContain("GitHub");
    expect(html).toContain("alice@example.com");
    expect(html).toContain("ID + PW");
    expect(html).toContain("自動入力");
    expect(html).toContain('data-testid="browser-autofill-fill-pair-pair:github.username:github.password"');
    expect(html).toContain('data-testid="browser-autofill-fill-id-pair:github.username:github.password"');
    expect(html).toContain('data-testid="browser-autofill-fill-pw-pair:github.username:github.password"');
    expect(html).toContain('data-testid="browser-autofill-fill-single-single:github-deploy.password"');
    // Unrestricted global secret MUST NOT be suggested!
    expect(html).not.toContain("Unrestricted API Key");
    expect(html).not.toContain("global.api");

    // Non-matching domain shows empty state & 0 matches
    const otherHtml = renderToStaticMarkup(
      <InAppBrowserPane
        activeTab={OTHER_TAB}
        isPickingElement={false}
        hideNativeView={false}
        locale="ja"
        credentials={VAULT_SNAPSHOT}
        defaultAutofillOpen={true}
        onNavigate={vi.fn()}
        onBack={vi.fn()}
        onForward={vi.fn()}
        onReload={vi.fn()}
        onToggleDevTools={vi.fn()}
        onTogglePicker={vi.fn()}
        onCaptureScreenshot={vi.fn()}
        onAttachErrors={vi.fn()}
        onOpenExternal={vi.fn()}
      />,
    );
    expect(otherHtml).toContain('data-match-count="0"');
    expect(otherHtml).toContain('data-testid="browser-autofill-empty"');
    expect(otherHtml).toContain("other.example.org");
    expect(otherHtml).not.toContain("GitHub");
  });

  it("renders Keychain Autofill UI in English with zero stray Japanese characters", () => {
    const enHtml = renderToStaticMarkup(
      <InAppBrowserPane
        activeTab={GITHUB_TAB}
        isPickingElement={false}
        hideNativeView={false}
        locale="en"
        credentials={VAULT_SNAPSHOT}
        defaultAutofillOpen={true}
        onNavigate={vi.fn()}
        onBack={vi.fn()}
        onForward={vi.fn()}
        onReload={vi.fn()}
        onToggleDevTools={vi.fn()}
        onTogglePicker={vi.fn()}
        onCaptureScreenshot={vi.fn()}
        onAttachErrors={vi.fn()}
        onOpenExternal={vi.fn()}
        onOpenCredentialsSettings={vi.fn()}
      />,
    );

    expect(enHtml).toContain("Keychain Autofill");
    expect(enHtml).toContain("Autofill");
    expect(enHtml).toContain("Manage");
    expect(enHtml).not.toMatch(JAPANESE_CHAR_RE);
  });

  it("syncs browser autofill tabs automatically when credentials are created or deleted in ConductorController", () => {
    const dir = makeTempDir("conductor-autofill-ctrl-");
    const store = new StateStore(dir);
    const syncAutofillAllTabs = vi.fn(async () => {});
    const stubBrowser = {
      getTabs: () => [],
      getActiveTabId: () => null,
      isPickingElement: () => false,
      restore: () => {},
      getDiagnostics: () => ({ url: "", console: [], networkErrors: [] }),
      setCredentialStore: () => {},
      setPasskeyStore: () => {},
      syncAutofillAllTabs,
    } as unknown as BrowserManager;

    const controller = new ConductorController({
      store,
      browser: stubBrowser,
      safeStorage: createMockSafeStorage(),
      onSnapshot: () => {},
    });
    activeControllers.push(controller);

    const created = controller.upsertCredential({
      key: "demo.password",
      label: "Demo (Password)",
      secret: "DemoPass!123",
      allowedDomains: ["demo.example.com"],
    });
    expect(created.ok).toBe(true);
    expect(syncAutofillAllTabs).toHaveBeenCalledTimes(1);

    const deleted = controller.deleteCredential(created.credential!.id);
    expect(deleted.ok).toBe(true);
    expect(syncAutofillAllTabs).toHaveBeenCalledTimes(2);
  });
});
