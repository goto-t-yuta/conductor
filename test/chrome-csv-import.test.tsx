import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserWindow } from "electron";
import type { BrowserManager } from "../src/main/browser-manager.js";
import {
  ChromeCsvImportManager,
  extractChromeCsvDomainInfo,
  parseChromePasswordsCsv,
  parseRfc4180Csv,
} from "../src/main/chrome-csv-import.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import {
  CredentialStore,
  createUnavailableSafeStorageAdapter,
  type SafeStorageAdapter,
} from "../src/main/credential-store.js";
import { registerConductorCoreIpcHandlers } from "../src/main/ipc/conductor-core-ipc.js";
import { StateStore } from "../src/main/state-store.js";
import { CredentialsSettingsSection } from "../src/renderer/components/settings/CredentialsSettingsSection.js";
import { reconcileAppSnapshot } from "../src/renderer/lib/snapshot-reconcile.js";
import {
  MASKED_CREDENTIAL_VALUE,
  filterChromeCsvPreviewEntries,
  summarizeChromeCsvSelection,
  validateCredentialKey,
  type ChromeCsvCommitResult,
  type ChromeCsvPreviewResult,
  type CredentialVaultSnapshot,
} from "../src/shared/credentials.js";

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
  keyBytes?: Buffer;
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

function createStubBrowser(): BrowserManager {
  return {
    getTabs: () => [],
    getActiveTabId: () => null,
    isPickingElement: () => false,
    restore: () => {},
    getDiagnostics: () => ({ consoleErrors: [], networkErrors: [] }),
    setCredentialStore: () => {},
  } as unknown as BrowserManager;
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

describe("RFC 4180 CSV parser & Chrome password CSV extraction", () => {
  it("parses quoted commas, escaped quotes, embedded newlines, UTF-8 BOM, and preserves verbatim password whitespace", () => {
    const trickyPassword = '  p"ss,with\nnewline""end  ';
    const csv = [
      "\uFEFFname,url,username,password,note",
      `"Acme, Inc.",https://portal.acme.co.jp/login,alice@acme.co.jp,"  p""ss,with\nnewline""""end  ","Line 1\r\nLine 2, ""quoted"""`,
      `EmptyUser,https://github.com/login,"","""only-quote""",`,
    ].join("\r\n");

    const raw = parseRfc4180Csv(csv);
    expect(raw.malformedRowNumbers).toEqual([]);
    expect(raw.rows).toHaveLength(3);

    const parsed = parseChromePasswordsCsv(csv);
    expect(parsed.ok).toBe(true);
    expect(parsed.malformedRowCount).toBe(0);
    expect(parsed.skippedRowCount).toBe(0);
    expect(parsed.previewEntries).toHaveLength(2);

    // Preview entries MUST NEVER contain plaintext passwords
    const previewJson = JSON.stringify(parsed.previewEntries);
    expect(previewJson).not.toContain(trickyPassword);
    expect(previewJson).not.toContain("only-quote");

    const firstPreview = parsed.previewEntries[0]!;
    expect(firstPreview.name).toBe("Acme, Inc.");
    expect(firstPreview.allowedDomains).toEqual(["portal.acme.co.jp"]);
    expect(firstPreview.username).toBe("alice@acme.co.jp");
    expect(firstPreview.hasPassword).toBe(true);
    expect(firstPreview.maskedPassword).toBe(MASKED_CREDENTIAL_VALUE);
    expect(firstPreview.note).toBe('Line 1\r\nLine 2, "quoted"');
    expect(firstPreview.usernameKey).toBe("portal-acme.username");
    expect(firstPreview.passwordKey).toBe("portal-acme.password");

    // Main-only secret map preserves exact characters including spaces, quotes, commas, newlines
    const firstSecret = parsed.secretEntries.get(firstPreview.rowId)!;
    expect(firstSecret.password).toBe(trickyPassword);

    const secondPreview = parsed.previewEntries[1]!;
    expect(secondPreview.usernameKey).toBeNull();
    expect(secondPreview.passwordKey).toBe("github.password");
    expect(parsed.secretEntries.get(secondPreview.rowId)!.password).toBe('"only-quote"');
  });

  it("supports legacy 4-column Chrome exports and reordered case-insensitive headers", () => {
    const csv = [
      "URL,Password,Username,Name",
      "https://www.amazon.co.jp/ap/signin,AmzSecret!42,shopper@example.jp,Amazon Japan",
    ].join("\n");

    const parsed = parseChromePasswordsCsv(csv);
    expect(parsed.ok).toBe(true);
    expect(parsed.previewEntries).toHaveLength(1);
    expect(parsed.previewEntries[0]).toMatchObject({
      name: "Amazon Japan",
      hostname: "www.amazon.co.jp",
      allowedDomains: ["www.amazon.co.jp"],
      username: "shopper@example.jp",
      usernameKey: "amazon.username",
      passwordKey: "amazon.password",
      maskedPassword: MASKED_CREDENTIAL_VALUE,
    });
    expect(parsed.secretEntries.get("row-1")?.password).toBe("AmzSecret!42");
  });

  it("skips malformed, truncated, extra-column, empty, and unclosed-quote rows without leaking raw passwords", () => {
    const leakedCandidate1 = "BrokenRowSecret#111";
    const leakedCandidate2 = "ExtraColSecret#222";
    const leakedCandidate3 = "UnclosedQuoteSecret#333";

    const csv = [
      "name,url,username,password,note",
      "ValidSite,https://example.com/login,validuser,ValidPass!1,ok",
      `BrokenCols,https://broken.example/${leakedCandidate1}`,
      `ExtraCols,https://extra.example,user,${leakedCandidate2},note,unexpected_sixth`,
      "EmptyCreds,https://empty.example,,,just a note",
      `BadQuote,https://badquote.example,user,"abc"stray,${leakedCandidate1}`,
      `Unclosed,https://unclosed.example,user,"${leakedCandidate3}`,
    ].join("\n");

    const parsed = parseChromePasswordsCsv(csv);
    expect(parsed.ok).toBe(true);
    expect(parsed.previewEntries).toHaveLength(1);
    expect(parsed.previewEntries[0]?.name).toBe("ValidSite");
    expect(parsed.malformedRowCount).toBe(4);
    expect(parsed.skippedRowCount).toBe(5);
    expect(parsed.warnings.length).toBeGreaterThan(0);

    // Neither preview nor warnings may EVER leak any raw password from valid or malformed rows
    const serialized = JSON.stringify({
      preview: parsed.previewEntries,
      warnings: parsed.warnings,
      error: parsed.error,
    });
    expect(serialized).not.toContain("ValidPass!1");
    expect(serialized).not.toContain(leakedCandidate1);
    expect(serialized).not.toContain(leakedCandidate2);
    expect(serialized).not.toContain(leakedCandidate3);
  });

  it("rejects non-Chrome CSV headers cleanly", () => {
    const csv = "title,email,secret_value\nFoo,a@b.com,TopSecret999\n";
    const parsed = parseChromePasswordsCsv(csv);
    expect(parsed.ok).toBe(false);
    expect(parsed.error).toMatch(/Unsupported CSV format/i);
    expect(parsed.error).not.toContain("TopSecret999");
  });

  it("extracts allowedDomains cleanly, strips embedded URL credentials, and handles localhost/IP/android URLs", () => {
    expect(extractChromeCsvDomainInfo("https://github.com/login")).toEqual({
      sanitizedUrl: "https://github.com/login",
      hostname: "github.com",
      allowedDomains: ["github.com"],
      siteBaseSlug: "github",
    });

    expect(extractChromeCsvDomainInfo("https://www.amazon.co.jp/ap/signin")).toEqual({
      sanitizedUrl: "https://www.amazon.co.jp/ap/signin",
      hostname: "www.amazon.co.jp",
      allowedDomains: ["www.amazon.co.jp"],
      siteBaseSlug: "amazon",
    });

    expect(extractChromeCsvDomainInfo("https://console.aws.amazon.com/console/home")).toEqual({
      sanitizedUrl: "https://console.aws.amazon.com/console/home",
      hostname: "console.aws.amazon.com",
      allowedDomains: ["console.aws.amazon.com"],
      siteBaseSlug: "console-aws-amazon",
    });

    expect(extractChromeCsvDomainInfo("http://localhost:3000/auth?token=abc")).toEqual({
      sanitizedUrl: "http://localhost:3000/auth",
      hostname: "localhost:3000",
      allowedDomains: ["localhost:3000"],
      siteBaseSlug: "localhost-3000",
    });

    expect(extractChromeCsvDomainInfo("http://192.168.1.10:8080/")).toEqual({
      sanitizedUrl: "http://192.168.1.10:8080",
      hostname: "192.168.1.10:8080",
      allowedDomains: ["192.168.1.10:8080"],
      siteBaseSlug: "192-168-1-10-8080",
    });

    // Embedded basic-auth credentials in URL are stripped
    const embedded = extractChromeCsvDomainInfo(
      "https://admin:UrlEmbeddedSecret!@internal.example.org/panel",
    );
    expect(embedded.sanitizedUrl).toBe("https://internal.example.org/panel");
    expect(embedded.sanitizedUrl).not.toContain("UrlEmbeddedSecret!");
    expect(embedded.allowedDomains).toEqual(["internal.example.org"]);

    // Chrome Android app password URL strips certificate hash and omits web allowedDomains
    const androidInfo = extractChromeCsvDomainInfo(
      "android://SecretCertHashBase64==@com.slack.app/",
    );
    expect(androidInfo.allowedDomains).toEqual([]);
    expect(androidInfo.sanitizedUrl).toBe("android://com.slack.app");
    expect(androidInfo.sanitizedUrl).not.toContain("SecretCertHashBase64");
    expect(androidInfo.siteBaseSlug).toBe("slack-app");
  });

  it("avoids duplicate keys within the same CSV via username suffixes & sequential counters while flagging existing vault conflicts", () => {
    const veryLongHost = `${"a".repeat(35)}.${"b".repeat(35)}.example.com`;
    const csv = [
      "name,url,username,password,note",
      "GitHub Personal,https://github.com/login,alice@example.com,PassA!1,",
      "GitHub Work,https://github.com/login,bob@company.com,PassB!2,",
      "GitHub Work Dup,https://github.com/login,bob@company.com,PassB!3,",
      "Solo Site,https://solo.dev/signin,dev@solo.dev,SoloPass!4,",
      "Anon 1,https://anon.example.com,,AnonPass!1,",
      "Anon 2,https://anon.example.com,,AnonPass!2,",
      `Long Domain,https://${veryLongHost}/login,verylongusername@example.com,LongPass!9,`,
    ].join("\n");

    const existingKeys = new Set(["solo.password", "github-alice.username"]);
    const parsed = parseChromePasswordsCsv(csv, { existingKeys });
    expect(parsed.ok).toBe(true);
    expect(parsed.previewEntries).toHaveLength(7);

    // Duplicate site entries get deterministic username suffixes and numeric fallback
    expect(parsed.previewEntries[0]).toMatchObject({
      usernameKey: "github-alice.username",
      passwordKey: "github-alice.password",
      usernameConflict: true,
      passwordConflict: false,
      hasConflict: true,
    });
    expect(parsed.previewEntries[1]).toMatchObject({
      usernameKey: "github-bob.username",
      passwordKey: "github-bob.password",
      hasConflict: false,
    });
    expect(parsed.previewEntries[2]).toMatchObject({
      usernameKey: "github-bob-2.username",
      passwordKey: "github-bob-2.password",
      hasConflict: false,
    });

    // Single site keeps clean <site>.username / <site>.password and flags existing vault conflict
    expect(parsed.previewEntries[3]).toMatchObject({
      usernameKey: "solo.username",
      passwordKey: "solo.password",
      usernameConflict: false,
      passwordConflict: true,
      hasConflict: true,
    });

    // Password-only duplicates get sequential suffixes
    expect(parsed.previewEntries[4]?.passwordKey).toBe("anon-example.password");
    expect(parsed.previewEntries[5]?.passwordKey).toBe("anon-example-2.password");

    // All generated keys are unique and satisfy canonical 1-64 char credential key rules
    const allGeneratedKeys = parsed.previewEntries.flatMap((e) =>
      [e.usernameKey, e.passwordKey].filter((k): k is string => Boolean(k)),
    );
    expect(new Set(allGeneratedKeys).size).toBe(allGeneratedKeys.length);
    for (const key of allGeneratedKeys) {
      expect(key.length).toBeLessThanOrEqual(64);
      expect(validateCredentialKey(key).ok).toBe(true);
    }
  });
});

describe("Bulk import IPC handlers, CredentialStore.bulkImport, and ephemeral session security", () => {
  it("handles pickAndPreview, selective commit (skip vs overwrite), cancel, and zero plaintext exposure end-to-end", async () => {
    const dir = makeTempDir("conductor-csv-ipc-");
    const stateStore = new StateStore(dir);
    const mockSafe = createMockSafeStorage();

    const emittedSnapshots: unknown[] = [];
    const controller = new ConductorController({
      store: stateStore,
      browser: createStubBrowser(),
      safeStorage: mockSafe,
      onSnapshot: (snap) => {
        emittedSnapshots.push(snap);
      },
    });
    activeControllers.push(controller);

    // Pre-populate an existing credential to test skip vs overwrite
    const initialSave = controller.upsertCredential({
      key: "github.password",
      label: "Existing GitHub Password",
      secret: "OldGitHubPassword!000",
      allowedDomains: ["github.com"],
      memo: "Original",
    });
    expect(initialSave.ok).toBe(true);

    // Write a Chrome export CSV file to disk
    const csvPath = path.join(dir, "Chrome Passwords.csv");
    const newGitHubPass = "NewGitHubSecret!999";
    const awsPass = "AwsConsoleSecret!777";
    const skippedUnselectedPass = "NeverImportThisSecret!555";
    fs.writeFileSync(
      csvPath,
      [
        "name,url,username,password,note",
        `GitHub,https://github.com/login,octocat@example.com,${newGitHubPass},Work repo`,
        `AWS Console,https://console.aws.amazon.com/,admin@corp.test,${awsPass},Prod`,
        `Personal Bank,https://bank.example.jp/,user01,${skippedUnselectedPass},Do not import`,
      ].join("\n"),
      "utf8",
    );

    // Register real IPC handlers with injected mock showOpenDialog
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    let dialogCanceled = true;
    registerConductorCoreIpcHandlers(
      {
        handle: (channel, listener) => {
          handlers.set(channel, listener);
        },
      },
      {
        getController: () => controller,
        getMainWindow: () => ({} as BrowserWindow),
        resolveFallbackFilePathOrUrl: (p) => p,
        showOpenDialog: async () =>
          dialogCanceled
            ? { canceled: true, filePaths: [] }
            : { canceled: false, filePaths: [csvPath] },
      },
    );

    const pickHandler = handlers.get("conductor:pickAndPreviewChromeCsv")!;
    const previewHandler = handlers.get("conductor:previewChromeCsv")!;
    const commitHandler = handlers.get("conductor:commitChromeCsvImport")!;
    const cancelHandler = handlers.get("conductor:cancelChromeCsvImport")!;

    // 1. Canceled dialog returns { ok: true, canceled: true }
    const canceledRes = (await pickHandler({})) as ChromeCsvPreviewResult;
    expect(canceledRes).toEqual({ ok: true, canceled: true });

    // 2. Picking CSV returns masked preview only (ZERO raw passwords across IPC!)
    dialogCanceled = false;
    const previewRes = (await pickHandler({})) as ChromeCsvPreviewResult;
    expect(previewRes.ok).toBe(true);
    expect(previewRes.sessionId).toBeTruthy();
    expect(previewRes.sourceFileName).toBe("Chrome Passwords.csv");
    expect(previewRes.entries).toHaveLength(3);

    const previewSerialized = JSON.stringify(previewRes);
    expect(previewSerialized).not.toContain(newGitHubPass);
    expect(previewSerialized).not.toContain(awsPass);
    expect(previewSerialized).not.toContain(skippedUnselectedPass);

    const githubRow = previewRes.entries![0]!;
    const awsRow = previewRes.entries![1]!;
    expect(githubRow.passwordConflict).toBe(true);
    expect(githubRow.usernameConflict).toBe(false);
    expect(awsRow.hasConflict).toBe(false);

    // 3. Selective commit (GitHub + AWS only; Bank unselected) with conflictStrategy = "skip"
    const skipCommitRes = (await commitHandler(
      {},
      {
        sessionId: previewRes.sessionId!,
        selectedRowIds: [githubRow.rowId, awsRow.rowId],
        conflictStrategy: "skip",
      },
    )) as ChromeCsvCommitResult;

    expect(skipCommitRes.ok).toBe(true);
    expect(skipCommitRes.selectedSiteCount).toBe(2);
    expect(skipCommitRes.createdCount).toBe(3); // github.username, console-aws-amazon.username, console-aws-amazon.password
    expect(skipCommitRes.updatedCount).toBe(0);
    expect(skipCommitRes.skippedCount).toBe(1); // github.password skipped!
    expect(skipCommitRes.skippedKeys).toEqual(["github.password"]);
    expect(JSON.stringify(skipCommitRes)).not.toContain(newGitHubPass);
    expect(JSON.stringify(skipCommitRes)).not.toContain(awsPass);

    // Unselected row ("bank") MUST NOT be imported
    const credStore = controller.getCredentialStore();
    expect(credStore.findMetadataByKey("bank-example.password")).toBeNull();
    expect(credStore.findMetadataByKey("bank-example.username")).toBeNull();

    // Existing github.password MUST retain original secret under "skip"
    const ghAfterSkip = credStore.resolveSecretForUrl(
      "github.password",
      "https://github.com/login",
    );
    expect(ghAfterSkip.ok).toBe(true);
    if (ghAfterSkip.ok) {
      expect(ghAfterSkip.secret).toBe("OldGitHubPassword!000");
    }

    // Newly imported AWS password decrypts on matching domain and blocks phishing domain
    const awsAllowed = credStore.resolveSecretForUrl(
      "console-aws-amazon.password",
      "https://console.aws.amazon.com/signin",
    );
    expect(awsAllowed.ok).toBe(true);
    if (awsAllowed.ok) {
      expect(awsAllowed.secret).toBe(awsPass);
    }
    const awsDenied = credStore.resolveSecretForUrl(
      "console-aws-amazon.password",
      "https://evil-aws.test/signin",
    );
    expect(awsDenied.ok).toBe(false);

    // Session MUST be purged after successful commit
    const replayAttempt = (await commitHandler(
      {},
      {
        sessionId: previewRes.sessionId!,
        selectedRowIds: [githubRow.rowId],
        conflictStrategy: "overwrite",
      },
    )) as ChromeCsvCommitResult;
    expect(replayAttempt.ok).toBe(false);
    expect(replayAttempt.code).toBe("not_found");

    // 4. Re-preview via drag-and-drop filePath and commit with conflictStrategy = "overwrite"
    const preview2 = (await previewHandler({}, { filePath: csvPath })) as ChromeCsvPreviewResult;
    expect(preview2.ok).toBe(true);
    const overwriteRes = (await commitHandler(
      {},
      {
        sessionId: preview2.sessionId!,
        selectedRowIds: [preview2.entries![0]!.rowId],
        conflictStrategy: "overwrite",
      },
    )) as ChromeCsvCommitResult;
    expect(overwriteRes.ok).toBe(true);
    expect(overwriteRes.createdCount).toBe(0);
    expect(overwriteRes.updatedCount).toBe(2); // github.username + github.password overwritten
    expect(overwriteRes.skippedCount).toBe(0);

    const ghAfterOverwrite = credStore.resolveSecretForUrl(
      "github.password",
      "https://github.com/login",
    );
    expect(ghAfterOverwrite.ok).toBe(true);
    if (ghAfterOverwrite.ok) {
      expect(ghAfterOverwrite.secret).toBe(newGitHubPass);
    }

    // 5. Cancel handler immediately wipes session
    const preview3 = (await previewHandler({}, { filePath: csvPath })) as ChromeCsvPreviewResult;
    expect(preview3.ok).toBe(true);
    const cancelRes = (await cancelHandler({}, preview3.sessionId!)) as { ok: boolean };
    expect(cancelRes.ok).toBe(true);
    const afterCancel = (await commitHandler(
      {},
      {
        sessionId: preview3.sessionId!,
        selectedRowIds: [preview3.entries![0]!.rowId],
        conflictStrategy: "skip",
      },
    )) as ChromeCsvCommitResult;
    expect(afterCancel.ok).toBe(false);
    expect(afterCancel.code).toBe("not_found");

    // 6. Verify metadata, vault, audit files, and emitted snapshots NEVER contain plaintext secrets
    const metadataDisk = fs.readFileSync(credStore.metadataFile, "utf8");
    const vaultDisk = fs.readFileSync(credStore.vaultFile, "utf8");
    const auditDisk = fs.readFileSync(credStore.auditLogFile, "utf8");
    const snapshotsSerialized = JSON.stringify(emittedSnapshots);
    expect(emittedSnapshots.length).toBeGreaterThanOrEqual(3);
    for (const text of [metadataDisk, vaultDisk, auditDisk, snapshotsSerialized]) {
      expect(text).not.toContain(newGitHubPass);
      expect(text).not.toContain(awsPass);
      expect(text).not.toContain(skippedUnselectedPass);
      expect(text).not.toContain("OldGitHubPassword!000");
    }
    expect(auditDisk).toContain('"action":"import"');

    // 7. Reloading from disk preserves all encrypted imported credentials
    const reloaded = new CredentialStore({ baseDir: dir, safeStorage: mockSafe });
    const reloadedGh = reloaded.resolveSecretForUrl("github.password", "https://github.com/login");
    expect(reloadedGh.ok).toBe(true);
    if (reloadedGh.ok) {
      expect(reloadedGh.secret).toBe(newGitHubPass);
    }
  });

  it("fails closed on bulkImport when OS safeStorage is unavailable and never writes plaintext", () => {
    const dir = makeTempDir("conductor-csv-unavail-");
    const store = new CredentialStore({
      baseDir: dir,
      safeStorage: createUnavailableSafeStorageAdapter(),
    });
    const manager = new ChromeCsvImportManager();

    const preview = manager.preview(
      {
        csvText: "name,url,username,password,note\nGitHub,https://github.com,alice,NoPlaintext!1,\n",
      },
      store.getExistingKeySet(),
    );
    expect(preview.ok).toBe(true);

    const commit = manager.commit(
      {
        sessionId: preview.sessionId!,
        selectedRowIds: [preview.entries![0]!.rowId],
        conflictStrategy: "skip",
      },
      store,
    );
    expect(commit.ok).toBe(false);
    expect(commit.code).toBe("encryption_unavailable");
    expect(fs.existsSync(store.vaultFile)).toBe(false);
    expect(JSON.stringify(commit)).not.toContain("NoPlaintext!1");
  });
});

describe("Chrome CSV selective import UI helpers and CredentialsSettingsSection rendering", () => {
  const sampleVault: CredentialVaultSnapshot = {
    status: {
      encryptionAvailable: true,
      backend: "keychain",
      count: 1,
      warning: null,
    },
    credentials: [
      {
        id: "cred-1",
        key: "github.password",
        ref: "secret://github.password",
        label: "GitHub (Password)",
        allowedDomains: ["github.com"],
        memo: "Account: octocat@example.com",
        maskedValue: MASKED_CREDENTIAL_VALUE,
        hasSecret: true,
        storageBackend: "keychain",
        createdAt: "2026-12-14T01:00:00.000Z",
        updatedAt: "2026-12-14T01:00:00.000Z",
      },
    ],
  };

  const samplePreview: ChromeCsvPreviewResult = {
    ok: true,
    sessionId: "session-preview-1",
    sourceFileName: "Chrome Passwords.csv",
    totalRows: 3,
    skippedRowCount: 1,
    malformedRowCount: 1,
    warnings: ["Skipped 1 malformed row(s) (rows: 4)."],
    entries: [
      {
        rowId: "row-1",
        rowNumber: 2,
        name: "GitHub",
        url: "https://github.com/login",
        hostname: "github.com",
        allowedDomains: ["github.com"],
        username: "octocat@example.com",
        hasPassword: true,
        maskedPassword: MASKED_CREDENTIAL_VALUE,
        note: "Work repo",
        usernameKey: "github.username",
        passwordKey: "github.password",
        usernameConflict: false,
        passwordConflict: true,
        hasConflict: true,
      },
      {
        rowId: "row-2",
        rowNumber: 3,
        name: "AWS Console",
        url: "https://console.aws.amazon.com",
        hostname: "console.aws.amazon.com",
        allowedDomains: ["console.aws.amazon.com"],
        username: "admin@corp.test",
        hasPassword: true,
        maskedPassword: MASKED_CREDENTIAL_VALUE,
        note: "Staging",
        usernameKey: "console-aws-amazon.username",
        passwordKey: "console-aws-amazon.password",
        usernameConflict: false,
        passwordConflict: false,
        hasConflict: false,
      },
    ],
  };

  it("filters preview rows by multi-keyword search and accurately summarizes selections & conflicts", () => {
    const entries = samplePreview.entries!;
    expect(filterChromeCsvPreviewEntries(entries, "")).toHaveLength(2);
    expect(filterChromeCsvPreviewEntries(entries, "github")).toHaveLength(1);
    expect(filterChromeCsvPreviewEntries(entries, "aws admin")).toHaveLength(1);
    expect(filterChromeCsvPreviewEntries(entries, "console-aws-amazon.password")).toHaveLength(1);
    expect(filterChromeCsvPreviewEntries(entries, "nonexistent")).toHaveLength(0);

    expect(summarizeChromeCsvSelection(entries, new Set())).toEqual({
      selectedSites: 0,
      credentialCount: 0,
      conflictKeyCount: 0,
      conflictSiteCount: 0,
    });
    expect(summarizeChromeCsvSelection(entries, new Set(["row-1", "row-2"]))).toEqual({
      selectedSites: 2,
      credentialCount: 4,
      conflictKeyCount: 1,
      conflictSiteCount: 1,
    });
  });

  it("renders Chrome CSV import trigger, dropzone, masked selective preview (unchecked by default), and post-import deletion warning in JA and EN", () => {
    // 1. Dropzone state (JA)
    const dropzoneJa = renderToStaticMarkup(
      <CredentialsSettingsSection
        vault={sampleVault}
        locale="ja"
        initialImportOpen={true}
        onPickAndPreviewChromeCsv={vi.fn()}
        onPreviewChromeCsv={vi.fn()}
      />,
    );
    expect(dropzoneJa).toContain("Chrome CSV からインポート");
    expect(dropzoneJa).toContain("credentials-csv-dropzone");
    expect(dropzoneJa).toContain("CSV ファイルを選択");

    // 2. Selective preview state (default unchecked!)
    const previewJa = renderToStaticMarkup(
      <CredentialsSettingsSection
        vault={sampleVault}
        locale="ja"
        initialCsvPreview={samplePreview}
      />,
    );
    expect(previewJa).toContain("Chrome Passwords.csv");
    expect(previewJa).toContain("0 / 2 サイト選択中（0 キー）");
    expect(previewJa).toContain("credentials-csv-search-input");
    expect(previewJa).toContain("全選択");
    expect(previewJa).toContain("全解除");
    expect(previewJa).toContain("スキップ");
    expect(previewJa).toContain("上書き");
    expect(previewJa).toContain("既存キーあり");
    expect(previewJa).toContain("secret://github.username");
    expect(previewJa).toContain("secret://github.password");
    expect(previewJa).toContain("secret://console-aws-amazon.password");
    expect(previewJa).toContain(MASKED_CREDENTIAL_VALUE);
    // Default checkboxes must NOT be pre-checked
    expect(previewJa).not.toMatch(/data-testid="credentials-csv-checkbox-row-1"[^>]*checked/);
    expect(previewJa).not.toMatch(/data-testid="credentials-csv-checkbox-row-2"[^>]*checked/);
    // Commit button disabled when 0 rows selected
    expect(previewJa).toMatch(/data-testid="credentials-csv-commit-btn"[^>]*disabled/);

    // 3. Preview state with explicit selection in English (zero Japanese leakage!)
    const previewEn = renderToStaticMarkup(
      <CredentialsSettingsSection
        vault={sampleVault}
        locale="en"
        initialCsvPreview={samplePreview}
        initialCsvSelectedRowIds={["row-1", "row-2"]}
      />,
    );
    expect(previewEn).not.toMatch(JAPANESE_CHAR_RE);
    expect(previewEn).toContain("Import Chrome CSV");
    expect(previewEn).toContain("2 / 2 sites selected (4 keys)");
    expect(previewEn).toContain("1 existing key(s) will be skipped");
    expect(previewEn).toContain("Import 2 Selected");

    // 4. Completion summary + plaintext CSV deletion security warning in JA and EN
    const sampleResult: ChromeCsvCommitResult = {
      ok: true,
      selectedSiteCount: 2,
      createdCount: 3,
      updatedCount: 0,
      skippedCount: 1,
      failedCount: 0,
      importedKeys: ["github.username", "console-aws-amazon.username", "console-aws-amazon.password"],
      updatedKeys: [],
      skippedKeys: ["github.password"],
      errors: [],
    };

    const resultJa = renderToStaticMarkup(
      <CredentialsSettingsSection
        vault={sampleVault}
        locale="ja"
        initialImportResult={sampleResult}
      />,
    );
    expect(resultJa).toContain("credentials-csv-result-banner");
    expect(resultJa).toContain("新規 3 件 / 上書き 0 件 / スキップ 1 件");
    expect(resultJa).toContain("エクスポートした平文 CSV ファイルを削除してください");

    const resultEn = renderToStaticMarkup(
      <CredentialsSettingsSection
        vault={sampleVault}
        locale="en"
        initialImportResult={sampleResult}
      />,
    );
    expect(resultEn).not.toMatch(JAPANESE_CHAR_RE);
    expect(resultEn).toContain("3 created / 0 overwritten / 1 skipped");
    expect(resultEn).toContain("delete the exported plaintext CSV file");
  });

  it("propagates credential-only snapshot updates through reconcileAppSnapshot so imported credentials appear immediately", () => {
    const baseSnapshot = {
      projects: [],
      scanRoots: [],
      tasks: [],
      messages: [],
      activeChatSessionId: "s1",
      chatSessions: [],
      browserTabs: [],
      activeBrowserTabId: null,
      isPickingElement: false,
      showTaskSidebar: true,
      showBrowserPane: false,
      isConnected: true,
      connectionStatus: "ready",
      activeResponderCount: 0,
      providers: {
        codex: { id: "codex" as const, label: "Codex", available: true, detail: "", models: [] },
        agy: { id: "agy" as const, label: "AGY", available: true, detail: "", models: [] },
        claude: { id: "claude" as const, label: "Claude", available: true, detail: "", models: [] },
      },
      chatProvider: "codex" as const,
      workerProvider: "agy" as const,
      models: [],
      chatModel: null,
      chatEffort: null,
      workerModel: null,
      workerEffort: null,
      defaultIntegrationMode: "feature-branch" as const,
      autoLandOnComplete: true,
      preferredLanguage: "ja" as const,
      credentials: sampleVault,
      lastErrorBanner: null,
    };

    const nextSnapshot = {
      ...baseSnapshot,
      credentials: {
        status: { ...sampleVault.status, count: 2 },
        credentials: [
          ...sampleVault.credentials,
          {
            id: "cred-2",
            key: "console-aws-amazon.password",
            ref: "secret://console-aws-amazon.password",
            label: "AWS Console (Password)",
            allowedDomains: ["console.aws.amazon.com"],
            memo: "Account: admin@corp.test",
            maskedValue: MASKED_CREDENTIAL_VALUE,
            hasSecret: true,
            storageBackend: "keychain" as const,
            createdAt: "2026-12-14T02:00:00.000Z",
            updatedAt: "2026-12-14T02:00:00.000Z",
          },
        ],
      },
    };

    const reconciled = reconcileAppSnapshot(baseSnapshot, nextSnapshot);
    expect(reconciled).not.toBe(baseSnapshot);
    expect(reconciled.credentials?.credentials).toHaveLength(2);
    expect(reconciled.credentials?.status.count).toBe(2);

    // Identical credentials preserve reference stability
    const clonedSame = { ...nextSnapshot, credentials: JSON.parse(JSON.stringify(nextSnapshot.credentials)) };
    const stable = reconcileAppSnapshot(reconciled, clonedSame);
    expect(stable).toBe(reconciled);
  });
});
