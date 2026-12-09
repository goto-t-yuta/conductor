import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { EXPECTED_MAC_BUNDLE_ID } from "../src/main/mac-self-updater.js";
import {
  DEFAULT_CONDUCTOR_BUNDLE_ID,
  DEFAULT_CONDUCTOR_CERT_NAME,
  inspectAppSignature,
  parseSecurityIdentities,
  resolveLocalP12Config,
  selectSigningIdentity,
  sign,
} from "../scripts/mac-sign.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("macOS Bundle ID & electron-builder signing configuration", () => {
  it("keeps appId, mac-self-updater, mac-sign, and entitlements aligned on com.conductor.app", () => {
    expect(DEFAULT_CONDUCTOR_BUNDLE_ID).toBe("com.conductor.app");
    expect(EXPECTED_MAC_BUNDLE_ID).toBe(DEFAULT_CONDUCTOR_BUNDLE_ID);

    const builderYml = fs.readFileSync(path.join(repoRoot, "electron-builder.yml"), "utf8");
    expect(builderYml).toMatch(/^appId:\s*com\.conductor\.app\s*$/m);
    expect(builderYml).toMatch(/^\s*sign:\s*\.\/scripts\/mac-sign\.mjs\s*$/m);
    expect(builderYml).toMatch(/^\s*entitlements:\s*build\/entitlements\.mac\.plist\s*$/m);
    expect(builderYml).toMatch(/^\s*entitlementsInherit:\s*build\/entitlements\.mac\.plist\s*$/m);

    const entitlementsPath = path.join(repoRoot, "build", "entitlements.mac.plist");
    expect(fs.existsSync(entitlementsPath)).toBe(true);
    const entitlements = fs.readFileSync(entitlementsPath, "utf8");
    expect(entitlements).toContain("com.apple.security.cs.allow-jit");
    expect(entitlements).toContain("com.apple.security.cs.allow-unsigned-executable-memory");
    expect(entitlements).toContain("com.apple.security.cs.disable-library-validation");
    expect(entitlements).toContain("com.apple.security.device.audio-input");

    const releaseYml = fs.readFileSync(
      path.join(repoRoot, ".github", "workflows", "release.yml"),
      "utf8",
    );
    expect(releaseYml).toContain("CONDUCTOR_REQUIRE_CERT_SIGNING=true");
    expect(releaseYml).toContain("Identifier=com.conductor.app");
  });

  it("parses keychain identities and ignores unrelated or expired certificates", () => {
    const sampleOutput = [
      "Policy: X.509 Basic",
      "  Matching identities",
      '  1) B2495FFABD59FCEBC33A4E4D28568F9F5BB0CD8A "Mother Ship Local Code Signing" (CSSMERR_TP_NOT_TRUSTED)',
      '  2) AD507A1076FF44C1C017A5DD7201B732BE5EFF5E "Conductor Local Signing" (CSSMERR_TP_NOT_TRUSTED)',
      '  3) 1111111111111111111111111111111111111111 "Expired Signing" (CSSMERR_TP_CERT_EXPIRED)',
      '  4) 2222222222222222222222222222222222222222 "Developer ID Installer: Example (TEAM123)"',
      "     4 identities found",
      "",
      "  Valid identities only",
      "     0 valid identities found",
    ].join("\n");

    const parsed = parseSecurityIdentities(sampleOutput);
    expect(parsed).toEqual([
      {
        hash: "B2495FFABD59FCEBC33A4E4D28568F9F5BB0CD8A",
        name: "Mother Ship Local Code Signing",
        trusted: false,
        statusNote: "CSSMERR_TP_NOT_TRUSTED",
      },
      {
        hash: "AD507A1076FF44C1C017A5DD7201B732BE5EFF5E",
        name: DEFAULT_CONDUCTOR_CERT_NAME,
        trusted: false,
        statusNote: "CSSMERR_TP_NOT_TRUSTED",
      },
    ]);

    // Must select Conductor Local Signing and NEVER pick Mother Ship Local Code Signing
    const selected = selectSigningIdentity(parsed, { isIsolatedKeychain: false });
    expect(selected?.hash).toBe("AD507A1076FF44C1C017A5DD7201B732BE5EFF5E");
    expect(selected?.name).toBe(DEFAULT_CONDUCTOR_CERT_NAME);

    // If Conductor cert is absent in shared keychain, must return null rather than picking Mother Ship
    const withoutConductor = parsed.filter((item) => item.name !== DEFAULT_CONDUCTOR_CERT_NAME);
    expect(selectSigningIdentity(withoutConductor, { isIsolatedKeychain: false })).toBeNull();

    // In an isolated CSC_LINK keychain, custom cert names are accepted
    expect(selectSigningIdentity(withoutConductor, { isIsolatedKeychain: true })?.hash).toBe(
      "B2495FFABD59FCEBC33A4E4D28568F9F5BB0CD8A",
    );
  });

  it("prefers trusted Apple Developer ID Application when present", () => {
    const raw = [
      '  1) AD507A1076FF44C1C017A5DD7201B732BE5EFF5E "Conductor Local Signing" (CSSMERR_TP_NOT_TRUSTED)',
      '  2) 9999999999999999999999999999999999999999 "Developer ID Application: Example Corp (ABCDE12345)"',
    ].join("\n");

    const parsed = parseSecurityIdentities(raw);
    const selected = selectSigningIdentity(parsed, { isIsolatedKeychain: false });
    expect(selected?.name).toBe("Developer ID Application: Example Corp (ABCDE12345)");
    expect(selected?.trusted).toBe(true);
  });

  it("resolves local .p12 configuration from custom CONDUCTOR_SIGNING_DIR", () => {
    const dir = makeTempDir("conductor-p12-cfg-");
    expect(resolveLocalP12Config({ CONDUCTOR_SIGNING_DIR: dir }, dir)).toBeNull();

    const p12Path = path.join(dir, "conductor-local-signing.p12");
    const passPath = path.join(dir, "conductor-local-signing.pass");
    fs.writeFileSync(p12Path, "dummy-p12", "utf8");
    fs.writeFileSync(passPath, "secret-pass\n", "utf8");

    expect(resolveLocalP12Config({ CONDUCTOR_SIGNING_DIR: dir }, dir)).toEqual({
      p12Path,
      password: "secret-pass",
    });
  });
});

describe.runIf(process.platform === "darwin")(
  "macOS end-to-end certificate setup, signing, and cross-update Designated Requirement stability",
  () => {
    async function createMinimalMachOApp(
      parentDir: string,
      version: string,
      options?: { includeNonExecutableSpawnHelper?: boolean },
    ): Promise<string> {
      const appPath = path.join(parentDir, `Conductor-${version}.app`);
      const macOsDir = path.join(appPath, "Contents", "MacOS");
      const resourcesDir = path.join(appPath, "Contents", "Resources");
      fs.mkdirSync(macOsDir, { recursive: true });
      fs.mkdirSync(resourcesDir, { recursive: true });

      const cSourcePath = path.join(parentDir, `main-${version}.c`);
      fs.writeFileSync(
        cSourcePath,
        `#include <stdio.h>\nint main(void) { puts("Conductor ${version}"); return 0; }\n`,
        "utf8",
      );
      const binPath = path.join(macOsDir, "Conductor");
      await execFileAsync("/usr/bin/cc", [cSourcePath, "-o", binPath]);
      fs.unlinkSync(cSourcePath);

      const infoPlist = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
        '<plist version="1.0">',
        "<dict>",
        "  <key>CFBundleDisplayName</key><string>Conductor</string>",
        "  <key>CFBundleExecutable</key><string>Conductor</string>",
        "  <key>CFBundleIdentifier</key><string>com.conductor.app</string>",
        "  <key>CFBundleName</key><string>Conductor</string>",
        "  <key>CFBundlePackageType</key><string>APPL</string>",
        `  <key>CFBundleShortVersionString</key><string>${version}</string>`,
        `  <key>CFBundleVersion</key><string>${version}</string>`,
        "</dict>",
        "</plist>",
      ].join("\n");
      fs.writeFileSync(path.join(appPath, "Contents", "Info.plist"), infoPlist, "utf8");
      fs.writeFileSync(path.join(resourcesDir, "app.asar"), `asar-payload-${version}`, "utf8");

      if (options?.includeNonExecutableSpawnHelper) {
        const helperDir = path.join(
          resourcesDir,
          "app.asar.unpacked",
          "node_modules",
          "node-pty",
          "prebuilds",
          "darwin-x64",
        );
        fs.mkdirSync(helperDir, { recursive: true });
        const helperPath = path.join(helperDir, "spawn-helper");
        fs.copyFileSync(binPath, helperPath);
        fs.chmodSync(helperPath, 0o644);
      }

      return appPath;
    }

    it(
      "generates an idempotent fixed certificate and keeps Designated Requirement identical across rebuilds",
      async () => {
        const tempRoot = makeTempDir("conductor-e2e-codesign-");
        const signingDir = path.join(tempRoot, "signing");
        const setupScript = path.join(repoRoot, "scripts", "setup-macos-signing.sh");

        const setupEnv = {
          ...process.env,
          CONDUCTOR_SIGNING_DIR: signingDir,
          CONDUCTOR_SKIP_LOGIN_KEYCHAIN_IMPORT: "1",
        };

        // 1st run generates certificate
        const firstRun = await execFileAsync("bash", [setupScript], { env: setupEnv });
        expect(firstRun.stdout).toContain("Created 'Conductor Local Signing'");

        const crtPath = path.join(signingDir, "conductor-local-signing.crt");
        const p12Path = path.join(signingDir, "conductor-local-signing.p12");
        const passPath = path.join(signingDir, "conductor-local-signing.pass");
        expect(fs.existsSync(crtPath)).toBe(true);
        expect(fs.existsSync(p12Path)).toBe(true);
        expect(fs.existsSync(passPath)).toBe(true);
        const crtContentFirst = fs.readFileSync(crtPath, "utf8");

        // 2nd run must reuse existing certificate without changing fingerprint
        const secondRun = await execFileAsync("bash", [setupScript], { env: setupEnv });
        expect(secondRun.stdout).toContain("Reusing existing 'Conductor Local Signing'");
        expect(fs.readFileSync(crtPath, "utf8")).toBe(crtContentFirst);

        // Build two distinct app versions (simulating an app rebuild / update)
        const appV1 = await createMinimalMachOApp(tempRoot, "0.1.0", {
          includeNonExecutableSpawnHelper: true,
        });
        const appV2 = await createMinimalMachOApp(tempRoot, "0.2.0");

        const entitlementsPath = path.join(repoRoot, "build", "entitlements.mac.plist");
        const origSigningDir = process.env.CONDUCTOR_SIGNING_DIR;
        const origRequireCert = process.env.CONDUCTOR_REQUIRE_CERT_SIGNING;
        process.env.CONDUCTOR_SIGNING_DIR = signingDir;
        process.env.CONDUCTOR_REQUIRE_CERT_SIGNING = "true";

        try {
          await sign(
            {
              app: appV1,
              platform: "darwin",
              type: "distribution",
              optionsForFile: () => ({
                entitlements: entitlementsPath,
                hardenedRuntime: false,
              }),
            },
            { appInfo: { id: "com.conductor.app" } },
          );

          await sign(
            {
              app: appV2,
              platform: "darwin",
              type: "distribution",
              optionsForFile: () => ({
                entitlements: entitlementsPath,
                hardenedRuntime: false,
              }),
            },
            { appInfo: { id: "com.conductor.app" } },
          );
        } finally {
          if (origSigningDir === undefined) delete process.env.CONDUCTOR_SIGNING_DIR;
          else process.env.CONDUCTOR_SIGNING_DIR = origSigningDir;
          if (origRequireCert === undefined) delete process.env.CONDUCTOR_REQUIRE_CERT_SIGNING;
          else process.env.CONDUCTOR_REQUIRE_CERT_SIGNING = origRequireCert;
        }

        // Verify unpacked spawn-helper executable bit was fixed before signing
        const helperMode =
          fs.statSync(
            path.join(
              appV1,
              "Contents",
              "Resources",
              "app.asar.unpacked",
              "node_modules",
              "node-pty",
              "prebuilds",
              "darwin-x64",
              "spawn-helper",
            ),
          ).mode & 0o777;
        expect(helperMode & 0o111).not.toBe(0);

        const sigV1 = await inspectAppSignature(appV1);
        const sigV2 = await inspectAppSignature(appV2);

        expect(sigV1.identifier).toBe("com.conductor.app");
        expect(sigV1.infoPlistBound).toBe(true);
        expect(sigV1.isAdhoc).toBe(false);
        expect(sigV1.authorities).toContain(DEFAULT_CONDUCTOR_CERT_NAME);
        expect(sigV1.usesCdHashRequirement).toBe(false);
        expect(sigV1.designatedRequirement).toMatch(
          /^identifier "com\.conductor\.app" and certificate root = H"[0-9a-f]{40}"$/,
        );

        // Updated v0.2.0 binary has a different CDHash, yet the EXACT SAME Designated Requirement!
        expect(sigV2.identifier).toBe("com.conductor.app");
        expect(sigV2.designatedRequirement).toBe(sigV1.designatedRequirement);

        // OS codesign check: v0.2.0 satisfies v0.1.0's stored Designated Requirement (exact TCC check)
        await execFileAsync("/usr/bin/codesign", [
          "-vv",
          `-R=${sigV1.designatedRequirement}`,
          appV2,
        ]);
      },
      30_000,
    );

    it(
      "binds Identifier=com.conductor.app on ad-hoc fallback and fails fast when CONDUCTOR_REQUIRE_CERT_SIGNING=true without a cert",
      async () => {
        const tempRoot = makeTempDir("conductor-fallback-codesign-");
        const emptySigningDir = path.join(tempRoot, "empty-signing");
        fs.mkdirSync(emptySigningDir, { recursive: true });
        const entitlementsPath = path.join(repoRoot, "build", "entitlements.mac.plist");

        const savedEnv = {
          CONDUCTOR_SIGNING_DIR: process.env.CONDUCTOR_SIGNING_DIR,
          CSC_IDENTITY_AUTO_DISCOVERY: process.env.CSC_IDENTITY_AUTO_DISCOVERY,
          CONDUCTOR_REQUIRE_CERT_SIGNING: process.env.CONDUCTOR_REQUIRE_CERT_SIGNING,
          CSC_LINK: process.env.CSC_LINK,
          CSC_NAME: process.env.CSC_NAME,
          CONDUCTOR_CODESIGN_IDENTITY: process.env.CONDUCTOR_CODESIGN_IDENTITY,
        };

        try {
          process.env.CONDUCTOR_SIGNING_DIR = emptySigningDir;
          process.env.CSC_IDENTITY_AUTO_DISCOVERY = "false";
          delete process.env.CSC_LINK;
          delete process.env.CSC_NAME;
          delete process.env.CONDUCTOR_CODESIGN_IDENTITY;

          // 1. Strict mode must reject missing certificate
          process.env.CONDUCTOR_REQUIRE_CERT_SIGNING = "true";
          const strictApp = await createMinimalMachOApp(tempRoot, "0.3.0");
          await expect(
            sign(
              {
                app: strictApp,
                platform: "darwin",
                type: "distribution",
                optionsForFile: () => ({
                  entitlements: entitlementsPath,
                  hardenedRuntime: false,
                }),
              },
              { appInfo: { id: "com.conductor.app" } },
            ),
          ).rejects.toThrow(/Required macOS code signing certificate was not found/);

          // 2. Fallback mode (e.g. fork without secrets) must still bind Identifier=com.conductor.app
          delete process.env.CONDUCTOR_REQUIRE_CERT_SIGNING;
          const fallbackApp = await createMinimalMachOApp(tempRoot, "0.4.0");
          const fallbackSig = await sign(
            {
              app: fallbackApp,
              platform: "darwin",
              type: "distribution",
              optionsForFile: () => ({
                entitlements: entitlementsPath,
                hardenedRuntime: false,
              }),
            },
            { appInfo: { id: "com.conductor.app" } },
          );
          expect(fallbackSig.identifier).toBe("com.conductor.app");
          expect(fallbackSig.infoPlistBound).toBe(true);
          expect(fallbackSig.isAdhoc).toBe(true);
        } finally {
          for (const [key, val] of Object.entries(savedEnv)) {
            if (val === undefined) delete process.env[key];
            else process.env[key] = val;
          }
        }
      },
      30_000,
    );
  },
);
