import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const DEFAULT_CONDUCTOR_BUNDLE_ID = "com.conductor.app";
export const DEFAULT_CONDUCTOR_CERT_NAME = "Conductor Local Signing";
export const KNOWN_LOCAL_CERT_NAMES = [
  DEFAULT_CONDUCTOR_CERT_NAME,
  "Conductor Local Dev",
];

const UNUSABLE_CERT_STATUS_PATTERNS = [
  /CSSMERR_TP_CERT_EXPIRED/i,
  /CSSMERR_TP_CERT_NOT_VALID_YET/i,
  /CSSMERR_TP_CERT_REVOKED/i,
  /CSSMERR_TP_CERT_SUSPENDED/i,
  /Missing required extension/i,
];

const IGNORED_IDENTITY_NAME_PATTERNS = [
  /^iPhone /i,
  /^iPad /i,
  /^Apple Development: .*iOS/i,
  /^com\.apple\.idms\.appleid\.prd\./i,
  /Installer:/i,
];

let signQueue = Promise.resolve();

function isTruthy(value) {
  if (!value) return false;
  return /^(1|true|yes|on)$/i.test(String(value).trim());
}

function isExplicitlyFalse(value) {
  if (value === undefined || value === null) return false;
  return /^(0|false|no|off)$/i.test(String(value).trim());
}

/**
 * Resolves `@electron/osx-sign` through `electron-builder` -> `app-builder-lib`
 * so strict pnpm isolation works without adding duplicate top-level dependencies.
 */
function loadElectronOsxSign() {
  const rootRequire = createRequire(import.meta.url);
  try {
    return rootRequire("@electron/osx-sign");
  } catch {
    const ebPkg = rootRequire.resolve("electron-builder/package.json");
    const ebRequire = createRequire(ebPkg);
    const ablPkg = ebRequire.resolve("app-builder-lib/package.json");
    const ablRequire = createRequire(ablPkg);
    return ablRequire("@electron/osx-sign");
  }
}

/**
 * Parses `/usr/bin/security find-identity` output into deduplicated usable code-signing identities.
 * Self-signed certificates without interactive Keychain Trust appear with `(CSSMERR_TP_NOT_TRUSTED)`,
 * which `/usr/bin/codesign` and macOS TCC (`certificate root = H"..."`) still sign and validate cleanly.
 */
export function parseSecurityIdentities(rawOutput) {
  if (!rawOutput || typeof rawOutput !== "string") {
    return [];
  }

  const byHash = new Map();
  const lineRe = /^\s*\d+\)\s+([0-9A-Fa-f]{40})\s+"([^"]+)"(?:\s+\(([^)]+)\))?\s*$/;

  for (const rawLine of rawOutput.split(/\r?\n/)) {
    const match = lineRe.exec(rawLine);
    if (!match) continue;

    const hash = match[1].toUpperCase();
    const name = match[2].trim();
    const statusNote = match[3]?.trim() || null;

    if (IGNORED_IDENTITY_NAME_PATTERNS.some((re) => re.test(name))) {
      continue;
    }
    if (statusNote && UNUSABLE_CERT_STATUS_PATTERNS.some((re) => re.test(statusNote))) {
      continue;
    }

    const trusted = !statusNote;
    const existing = byHash.get(hash);
    if (!existing || (!existing.trusted && trusted)) {
      byHash.set(hash, {
        hash,
        name,
        trusted,
        statusNote,
      });
    }
  }

  return Array.from(byHash.values());
}

/**
 * Selects the appropriate code-signing identity from discovered keychain identities.
 * Never picks unrelated third-party self-signed certificates from shared user keychains.
 */
export function selectSigningIdentity(identities, options = {}) {
  const requestedName = (options.requestedName || "").trim();
  const defaultCertName = (options.defaultCertName || DEFAULT_CONDUCTOR_CERT_NAME).trim();
  const isIsolatedKeychain = Boolean(options.isIsolatedKeychain);

  const preferTrustedFirst = (list) => {
    const trusted = list.find((item) => item.trusted);
    return trusted || list[0] || null;
  };

  if (requestedName) {
    const exact = identities.filter((item) => item.name === requestedName);
    if (exact.length > 0) return preferTrustedFirst(exact);

    const substring = identities.filter((item) => item.name.includes(requestedName));
    if (substring.length > 0) return preferTrustedFirst(substring);

    return null;
  }

  // 1. Official Apple Developer ID Application (trusted)
  const appleDevId = identities.filter(
    (item) => item.trusted && item.name.startsWith("Developer ID Application:"),
  );
  if (appleDevId.length > 0) {
    return appleDevId[0];
  }

  // 2. Conductor's dedicated fixed signing certificate(s)
  const preferredLocalNames = Array.from(
    new Set([defaultCertName, ...KNOWN_LOCAL_CERT_NAMES].filter(Boolean)),
  );
  for (const certName of preferredLocalNames) {
    const matches = identities.filter((item) => item.name === certName);
    if (matches.length > 0) {
      return preferTrustedFirst(matches);
    }
  }

  // 3. In an isolated keychain explicitly populated from CSC_LINK / CONDUCTOR_SIGNING_P12_PATH,
  //    accept whatever code-signing certificate was imported into that isolated keychain.
  if (isIsolatedKeychain && identities.length > 0) {
    return preferTrustedFirst(identities);
  }

  return null;
}

/**
 * Resolves local persistent PKCS#12 path & password created by `scripts/setup-macos-signing.sh`.
 */
export function resolveLocalP12Config(env = process.env, homeDir = os.homedir()) {
  const explicitP12 = (env.CONDUCTOR_SIGNING_P12_PATH || "").trim();
  const signingDir = (env.CONDUCTOR_SIGNING_DIR || "").trim() || path.join(homeDir, ".config", "conductor", "signing");
  const slug = (env.CONDUCTOR_SIGNING_SLUG || "").trim() || "conductor-local-signing";

  const p12Path = explicitP12 || path.join(signingDir, `${slug}.p12`);
  if (!fs.existsSync(p12Path)) {
    return null;
  }

  let password = env.CONDUCTOR_SIGNING_P12_PASSWORD;
  if (password === undefined) {
    const explicitPassPath = (env.CONDUCTOR_SIGNING_PASS_PATH || "").trim();
    const passPath = explicitPassPath || path.join(path.dirname(p12Path), `${slug}.pass`);
    if (fs.existsSync(passPath)) {
      password = fs.readFileSync(passPath, "utf8").replace(/[\r\n]+$/, "");
    } else {
      password = "";
    }
  }

  return {
    p12Path,
    password,
  };
}

async function listUserKeychains() {
  const { stdout } = await execFileAsync("/usr/bin/security", ["list-keychains", "-d", "user"]);
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
}

async function queryKeychainIdentities(keychainPath) {
  const validArgs = ["find-identity", "-v", "-p", "codesigning"];
  const allArgs = ["find-identity", "-p", "codesigning"];
  if (keychainPath) {
    validArgs.push(keychainPath);
    allArgs.push(keychainPath);
  }

  const [validOut, allOut] = await Promise.all([
    execFileAsync("/usr/bin/security", validArgs)
      .then((res) => res.stdout)
      .catch(() => ""),
    execFileAsync("/usr/bin/security", allArgs)
      .then((res) => res.stdout)
      .catch(() => ""),
  ]);

  return parseSecurityIdentities(`${validOut}\n${allOut}`);
}

async function createEphemeralKeychainFromP12(p12Path, p12Password) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-codesign-kc-"));
  fs.chmodSync(tmpDir, 0o700);
  const keychainPath = path.join(tmpDir, "conductor-signing.keychain-db");
  const keychainPassword = crypto.randomBytes(32).toString("base64");

  await execFileAsync("/usr/bin/security", ["create-keychain", "-p", keychainPassword, keychainPath]);
  await execFileAsync("/usr/bin/security", ["unlock-keychain", "-p", keychainPassword, keychainPath]);
  await execFileAsync("/usr/bin/security", ["set-keychain-settings", keychainPath]);

  const existingKeychains = await listUserKeychains();
  if (!existingKeychains.includes(keychainPath)) {
    await execFileAsync("/usr/bin/security", [
      "list-keychains",
      "-d",
      "user",
      "-s",
      keychainPath,
      ...existingKeychains,
    ]);
  }

  try {
    await execFileAsync("/usr/bin/security", [
      "import",
      p12Path,
      "-k",
      keychainPath,
      "-P",
      p12Password,
      "-T",
      "/usr/bin/codesign",
      "-T",
      "/usr/bin/security",
    ]);
    await execFileAsync("/usr/bin/security", [
      "set-key-partition-list",
      "-S",
      "apple-tool:,apple:,codesign:",
      "-s",
      "-k",
      keychainPassword,
      keychainPath,
    ]);
  } catch (err) {
    await cleanupEphemeralKeychain(keychainPath, tmpDir);
    throw err;
  }

  return {
    keychainPath,
    cleanup: () => cleanupEphemeralKeychain(keychainPath, tmpDir),
  };
}

async function cleanupEphemeralKeychain(keychainPath, tmpDir) {
  try {
    const currentKeychains = await listUserKeychains();
    const filtered = currentKeychains.filter((kc) => kc !== keychainPath);
    if (filtered.length > 0 && filtered.length !== currentKeychains.length) {
      await execFileAsync("/usr/bin/security", ["list-keychains", "-d", "user", "-s", ...filtered]);
    }
  } catch {
    // ignore keychain list cleanup failure
  }
  try {
    await execFileAsync("/usr/bin/security", ["delete-keychain", keychainPath]);
  } catch {
    // ignore delete-keychain failure
  }
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore temp dir cleanup failure
  }
}

/**
 * Ensures unpacked macOS helper binaries (such as `node-pty`'s `spawn-helper`) have `+x` mode
 * BEFORE signing so executable bits are sealed cleanly across both arm64 and x64 packages.
 */
function ensureUnpackedDarwinHelpersExecutable(appPath) {
  const petBinaryPath = path.join(
    appPath,
    "Contents",
    "Resources",
    "ConductorPet.app",
    "Contents",
    "MacOS",
    "ConductorPetApp",
  );
  if (fs.existsSync(petBinaryPath)) {
    const mode = fs.statSync(petBinaryPath).mode & 0o777;
    if ((mode & 0o111) === 0) {
      fs.chmodSync(petBinaryPath, 0o755);
    }
  }

  const prebuildsRoot = path.join(
    appPath,
    "Contents",
    "Resources",
    "app.asar.unpacked",
    "node_modules",
    "node-pty",
    "prebuilds",
  );
  if (!fs.existsSync(prebuildsRoot)) return;

  for (const archDir of ["darwin-arm64", "darwin-x64"]) {
    const helperPath = path.join(prebuildsRoot, archDir, "spawn-helper");
    if (fs.existsSync(helperPath)) {
      const mode = fs.statSync(helperPath).mode & 0o777;
      if ((mode & 0o111) === 0) {
        fs.chmodSync(helperPath, 0o755);
      }
    }
  }
}

function readBundleIdFromInfoPlist(appPath) {
  try {
    const plistPath = path.join(appPath, "Contents", "Info.plist");
    const raw = fs.readFileSync(plistPath, "utf8");
    const match = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/i.exec(raw);
    return match?.[1]?.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Inspects a signed `.app` bundle using `/usr/bin/codesign` and returns structured signature details.
 */
export async function inspectAppSignature(appPath) {
  const [dvResult, reqResult] = await Promise.all([
    execFileAsync("/usr/bin/codesign", ["-dv", "--verbose=4", appPath]),
    execFileAsync("/usr/bin/codesign", ["-d", "-r-", appPath]),
  ]);

  // `codesign -dv` outputs metadata on stderr; `codesign -d -r-` outputs designated requirement on stdout.
  const dvOutput = `${dvResult.stdout}\n${dvResult.stderr}`.trim();
  const reqOutput = `${reqResult.stdout}\n${reqResult.stderr}`.trim();

  let identifier = null;
  let signatureType = null;
  let infoPlistBound = true;
  const authorities = [];

  for (const line of dvOutput.split(/\r?\n/)) {
    if (line.startsWith("Identifier=")) {
      identifier = line.slice("Identifier=".length).trim();
    } else if (line.startsWith("Signature=")) {
      signatureType = line.slice("Signature=".length).trim();
    } else if (line.startsWith("Authority=")) {
      authorities.push(line.slice("Authority=".length).trim());
    } else if (line.trim() === "Info.plist=not bound") {
      infoPlistBound = false;
    }
  }

  let designatedRequirement = null;
  for (const line of reqOutput.split(/\r?\n/)) {
    const match = /^(?:#\s*)?designated\s*=>\s*(.+)$/.exec(line.trim());
    if (match) {
      designatedRequirement = match[1].trim();
      break;
    }
  }

  await execFileAsync("/usr/bin/codesign", ["--verify", "--deep", "--strict", "--verbose=2", appPath]);

  return {
    identifier,
    signatureType,
    authorities,
    infoPlistBound,
    isAdhoc: signatureType === "adhoc" || authorities.length === 0,
    designatedRequirement,
    usesCdHashRequirement: Boolean(designatedRequirement && /\bcdhash\s+H"/i.test(designatedRequirement)),
    rawDisplayVerbose: dvOutput,
    rawRequirements: reqOutput,
  };
}

async function verifySignedAppBundle(appPath, expectedBundleId, expectCertificateSignature) {
  const info = await inspectAppSignature(appPath);

  if (info.identifier !== expectedBundleId) {
    throw new Error(
      `[mac-sign] Signed app Identifier mismatch for ${appPath}: expected "${expectedBundleId}", got "${info.identifier}".`,
    );
  }
  if (!info.infoPlistBound) {
    throw new Error(`[mac-sign] Info.plist is not bound in code signature for ${appPath}.`);
  }

  if (expectCertificateSignature) {
    if (info.isAdhoc) {
      throw new Error(
        `[mac-sign] Expected certificate-backed signature on ${appPath}, but got ad-hoc signature.`,
      );
    }
    if (!info.designatedRequirement || info.usesCdHashRequirement) {
      throw new Error(
        `[mac-sign] Expected stable certificate-anchored Designated Requirement on ${appPath}, got: ${info.designatedRequirement || "(none)"}`,
      );
    }
    if (!info.designatedRequirement.includes(`identifier "${expectedBundleId}"`)) {
      throw new Error(
        `[mac-sign] Designated Requirement does not bind identifier "${expectedBundleId}": ${info.designatedRequirement}`,
      );
    }

    const nestedPetAppPath = path.join(appPath, "Contents", "Resources", "ConductorPet.app");
    if (fs.existsSync(nestedPetAppPath)) {
      const petInfo = await inspectAppSignature(nestedPetAppPath);
      if (petInfo.isAdhoc) {
        throw new Error(
          `[mac-sign] Nested ConductorPet.app was only ad-hoc signed despite certificate signing on ${appPath}.`,
        );
      }
      if (petInfo.usesCdHashRequirement) {
        throw new Error(
          `[mac-sign] Nested ConductorPet.app Designated Requirement still depends on cdhash: ${petInfo.designatedRequirement || "(none)"}`,
        );
      }
    }
  }

  return info;
}

async function signMacAppInternal(opts, packager, env = process.env) {
  const appPath = opts.app;
  const expectedBundleId =
    packager?.appInfo?.id || readBundleIdFromInfoPlist(appPath) || DEFAULT_CONDUCTOR_BUNDLE_ID;

  ensureUnpackedDarwinHelpersExecutable(appPath);

  const requestedName = (env.CONDUCTOR_CODESIGN_IDENTITY || env.CSC_NAME || "").trim();
  const defaultCertName = (env.CONDUCTOR_DEFAULT_CERT_NAME || DEFAULT_CONDUCTOR_CERT_NAME).trim();
  const envKeychain = (env.CSC_KEYCHAIN || "").trim();
  const hasCscLink = Boolean((env.CSC_LINK || "").trim());
  const hasCscKeychain = Boolean(envKeychain);
  const hasExplicitP12 = Boolean((env.CONDUCTOR_SIGNING_P12_PATH || "").trim());
  const autoDiscoveryEnabled = !isExplicitlyFalse(env.CSC_IDENTITY_AUTO_DISCOVERY);
  const requireCertSigning =
    isTruthy(env.CONDUCTOR_REQUIRE_CERT_SIGNING) ||
    hasCscLink ||
    hasCscKeychain ||
    hasExplicitP12 ||
    Boolean(requestedName && requestedName !== "-");

  let selectedIdentity = null;
  let activeKeychain = opts.keychain || envKeychain || undefined;
  let ephemeralCleanup = null;

  try {
    if (requestedName === "-") {
      selectedIdentity = null;
    } else {
      // 1. Keychain provided directly by electron-builder (e.g. CSC_LINK in GitHub Actions or CSC_KEYCHAIN)
      if (activeKeychain) {
        const kcIdentities = await queryKeychainIdentities(activeKeychain);
        selectedIdentity = selectSigningIdentity(kcIdentities, {
          requestedName,
          defaultCertName,
          isIsolatedKeychain: true,
        });
      }

      // 2. Local persistent PKCS#12 created by `scripts/setup-macos-signing.sh` (~/.config/conductor/signing/)
      if (!selectedIdentity && (hasExplicitP12 || autoDiscoveryEnabled)) {
        const localP12 = resolveLocalP12Config(env);
        if (localP12) {
          const ephemeral = await createEphemeralKeychainFromP12(localP12.p12Path, localP12.password);
          ephemeralCleanup = ephemeral.cleanup;
          activeKeychain = ephemeral.keychainPath;
          const p12Identities = await queryKeychainIdentities(activeKeychain);
          selectedIdentity = selectSigningIdentity(p12Identities, {
            requestedName,
            defaultCertName,
            isIsolatedKeychain: true,
          });
        }
      }

      // 3. Default macOS user keychains (e.g. Developer ID Application or Conductor Local Signing in login.keychain-db)
      if (!selectedIdentity && autoDiscoveryEnabled) {
        const userIdentities = await queryKeychainIdentities(undefined);
        selectedIdentity = selectSigningIdentity(userIdentities, {
          requestedName,
          defaultCertName,
          isIsolatedKeychain: false,
        });
      }
    }

    if (!selectedIdentity && requireCertSigning) {
      throw new Error(
        `[mac-sign] Required macOS code signing certificate was not found` +
          (requestedName ? ` (requested: "${requestedName}")` : "") +
          `. Run 'pnpm signing:setup' locally or verify MACOS_CERT_P12_BASE64 / MACOS_CERT_PASSWORD (or CSC_LINK / CSC_KEY_PASSWORD) in CI.`,
      );
    }

    const isAppleDeveloperId = Boolean(
      selectedIdentity &&
        selectedIdentity.trusted &&
        selectedIdentity.name.startsWith("Developer ID Application:"),
    );

    // Use RFC 3161 Apple timestamp server only for Apple Developer ID notarizable builds
    // (or when explicitly requested via CONDUCTOR_CODESIGN_TIMESTAMP=true); disable network
    // timestamping for local self-signed / ad-hoc builds so builds are fast and offline-safe.
    const useAppleTimestamp = isTruthy(env.CONDUCTOR_CODESIGN_TIMESTAMP) || isAppleDeveloperId;
    const effectiveTimestamp = useAppleTimestamp ? undefined : "none";

    const baseOptionsForFile = opts.optionsForFile;
    const wrappedOptionsForFile = (filePath) => {
      const base = baseOptionsForFile ? baseOptionsForFile(filePath) : {};
      return {
        ...base,
        ...(effectiveTimestamp && !base?.timestamp ? { timestamp: effectiveTimestamp } : {}),
      };
    };

    const identityArg = selectedIdentity ? selectedIdentity.hash : "-";
    if (selectedIdentity) {
      console.log(
        `[mac-sign] Signing ${path.basename(appPath)} (${expectedBundleId}) with certificate "${selectedIdentity.name}" (${selectedIdentity.hash})`,
      );
    } else {
      console.warn(
        `[mac-sign] WARNING: No fixed signing certificate found; ad-hoc signing ${path.basename(appPath)} with Bundle ID "${expectedBundleId}". ` +
          `Run 'pnpm signing:setup' so macOS TCC permissions persist across updates.`,
      );
    }

    const { signAsync } = loadElectronOsxSign();
    await signAsync({
      ...opts,
      app: appPath,
      identity: identityArg,
      identityValidation: false,
      keychain: selectedIdentity ? activeKeychain : undefined,
      optionsForFile: wrappedOptionsForFile,
    });

    const verified = await verifySignedAppBundle(
      appPath,
      expectedBundleId,
      Boolean(selectedIdentity),
    );
    console.log(
      `[mac-sign] Verified ${path.basename(appPath)}: Identifier=${verified.identifier}, ` +
        `Authority=${verified.authorities[0] || "adhoc"}, ` +
        `DR=${verified.designatedRequirement || "none"}`,
    );
    return verified;
  } finally {
    if (ephemeralCleanup) {
      await ephemeralCleanup();
    }
  }
}

export async function sign(opts, packager) {
  const run = signQueue.then(() => signMacAppInternal(opts, packager));
  signQueue = run.catch(() => {});
  return run;
}

export default sign;
