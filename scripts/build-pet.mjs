import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const petPackageDir = path.join(rootDir, "native", "desktop-pet");
const spritesSrcDir = path.join(
  petPackageDir,
  "Sources",
  "ConductorPetApp",
  "Resources",
  "Sprites",
);
const outAppDir = path.join(rootDir, "dist", "ConductorPet.app");
const outMacOsDir = path.join(outAppDir, "Contents", "MacOS");
const outResourcesDir = path.join(outAppDir, "Contents", "Resources");
const outBinaryPath = path.join(outMacOsDir, "ConductorPetApp");
const outInfoPlistPath = path.join(outAppDir, "Contents", "Info.plist");

const args = new Set(process.argv.slice(2));
const runTestsOnly = args.has("--test");
const isUniversal = args.has("--universal");
const isDebug = args.has("--debug");
const isForce = args.has("--force");

if (process.platform !== "darwin") {
  console.log(`[build-pet] Skipping macOS desktop pet task on ${process.platform}.`);
  process.exit(0);
}

function readPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
    if (typeof pkg.version === "string" && pkg.version.trim()) {
      return pkg.version.trim();
    }
  } catch {
    // fallback
  }
  return "0.1.0";
}

function newestMtimeMsRecursive(targetPath) {
  if (!fs.existsSync(targetPath)) return 0;
  const stat = fs.statSync(targetPath);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = stat.mtimeMs;
  for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
    if (entry.name === ".build" || entry.name.startsWith(".")) continue;
    const childNewest = newestMtimeMsRecursive(path.join(targetPath, entry.name));
    if (childNewest > newest) newest = childNewest;
  }
  return newest;
}

function binaryHasRequiredArchs(binPath, universal) {
  if (!fs.existsSync(binPath)) return false;
  try {
    const archsOut = execFileSync("/usr/bin/lipo", ["-archs", binPath], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const archs = new Set(archsOut.split(/\s+/).filter(Boolean));
    if (universal) {
      return archs.has("arm64") && archs.has("x86_64");
    }
    const hostArch = process.arch === "arm64" ? "arm64" : "x86_64";
    return archs.has(hostArch);
  } catch {
    return false;
  }
}

function isUpToDate() {
  if (isForce || !fs.existsSync(outBinaryPath) || !fs.existsSync(outInfoPlistPath)) {
    return false;
  }
  if (!binaryHasRequiredArchs(outBinaryPath, isUniversal)) {
    return false;
  }
  const outMtime = fs.statSync(outBinaryPath).mtimeMs;
  const sourceNewest = Math.max(
    newestMtimeMsRecursive(path.join(petPackageDir, "Package.swift")),
    newestMtimeMsRecursive(path.join(petPackageDir, "Sources")),
    newestMtimeMsRecursive(fileURLToPath(import.meta.url)),
  );
  return outMtime >= sourceNewest;
}

function ensureSpritesGenerated() {
  const idleSprite = path.join(spritesSrcDir, "idle_0.png");
  if (fs.existsSync(idleSprite)) return;
  console.log("[build-pet] Generating pixel-art sprites...");
  execFileSync("python3", [path.join(rootDir, "scripts", "generate-pet-sprites.py")], {
    cwd: rootDir,
    stdio: "inherit",
  });
}

function buildIcnsIfPossible(destIcnsPath) {
  const iconSrc = path.join(spritesSrcDir, "app_icon_512.png");
  if (!fs.existsSync(iconSrc)) return;
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-pet-icon-"));
  const iconsetDir = path.join(tmpRoot, "AppIcon.iconset");
  fs.mkdirSync(iconsetDir, { recursive: true });
  try {
    for (const sz of [16, 32, 128, 256, 512]) {
      execFileSync(
        "/usr/bin/sips",
        ["-z", String(sz), String(sz), iconSrc, "--out", path.join(iconsetDir, `icon_${sz}x${sz}.png`)],
        { stdio: "ignore" },
      );
      const sz2 = sz * 2;
      if (sz2 <= 512) {
        execFileSync(
          "/usr/bin/sips",
          [
            "-z",
            String(sz2),
            String(sz2),
            iconSrc,
            "--out",
            path.join(iconsetDir, `icon_${sz}x${sz}@2x.png`),
          ],
          { stdio: "ignore" },
        );
      }
    }
    fs.copyFileSync(iconSrc, path.join(iconsetDir, "icon_512x512@2x.png"));
    execFileSync("/usr/bin/iconutil", ["-c", "icns", iconsetDir, "-o", destIcnsPath], {
      stdio: "ignore",
    });
  } catch {
    // iconutil/sips best-effort
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function runSwiftTests() {
  ensureSpritesGenerated();
  const res = spawnSync("swift", ["run", "ConductorPetTestRunner"], {
    cwd: petPackageDir,
    stdio: "inherit",
  });
  process.exit(res.status ?? 1);
}

function buildSingleTriple(config, tripleArgs) {
  const buildRes = spawnSync(
    "swift",
    ["build", "-c", config, ...tripleArgs, "--product", "ConductorPetApp"],
    {
      cwd: petPackageDir,
      stdio: "inherit",
    },
  );
  if (buildRes.status !== 0) {
    process.exit(buildRes.status ?? 1);
  }
  const binDir = execFileSync(
    "swift",
    ["build", "-c", config, ...tripleArgs, "--show-bin-path"],
    {
      cwd: petPackageDir,
      encoding: "utf8",
    },
  ).trim();
  const builtBinary = path.join(binDir, "ConductorPetApp");
  if (!fs.existsSync(builtBinary)) {
    throw new Error(`[build-pet] Expected compiled binary not found at ${builtBinary}`);
  }
  return builtBinary;
}

function buildConductorPetApp() {
  ensureSpritesGenerated();
  if (isUpToDate()) {
    console.log(
      `[build-pet] dist/ConductorPet.app is up to date (${isUniversal ? "universal" : process.arch}).`,
    );
    return;
  }

  const config = isDebug ? "debug" : "release";
  console.log(
    `[build-pet] Building ConductorPetApp (${config}${isUniversal ? ", universal arm64+x86_64" : ""})...`,
  );

  let arm64Binary = null;
  let x64Binary = null;
  let singleBinary = null;
  if (isUniversal) {
    // Build each slice separately with SwiftPM's native llbuild backend + lipo so
    // universal builds work on Command Line Tools Macs without requiring full Xcode/XCBuild.
    arm64Binary = buildSingleTriple(config, ["--triple", "arm64-apple-macosx14.0"]);
    x64Binary = buildSingleTriple(config, ["--triple", "x86_64-apple-macosx14.0"]);
  } else {
    singleBinary = buildSingleTriple(config, []);
  }

  fs.rmSync(outAppDir, { recursive: true, force: true });
  fs.mkdirSync(outMacOsDir, { recursive: true });
  fs.mkdirSync(outResourcesDir, { recursive: true });

  if (isUniversal && arm64Binary && x64Binary) {
    execFileSync("/usr/bin/lipo", ["-create", arm64Binary, x64Binary, "-output", outBinaryPath], {
      stdio: "inherit",
    });
  } else if (singleBinary) {
    fs.copyFileSync(singleBinary, outBinaryPath);
  }
  fs.chmodSync(outBinaryPath, 0o755);
  fs.cpSync(spritesSrcDir, path.join(outResourcesDir, "Sprites"), { recursive: true });
  buildIcnsIfPossible(path.join(outResourcesDir, "AppIcon.icns"));

  const version = readPackageVersion();
  const infoPlist = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>CFBundleDevelopmentRegion</key>",
    "  <string>ja</string>",
    "  <key>CFBundleDisplayName</key>",
    "  <string>Conductor Pet</string>",
    "  <key>CFBundleExecutable</key>",
    "  <string>ConductorPetApp</string>",
    "  <key>CFBundleIconFile</key>",
    "  <string>AppIcon</string>",
    "  <key>CFBundleIdentifier</key>",
    "  <string>com.conductor.app.pet</string>",
    "  <key>CFBundleInfoDictionaryVersion</key>",
    "  <string>6.0</string>",
    "  <key>CFBundleName</key>",
    "  <string>ConductorPet</string>",
    "  <key>CFBundlePackageType</key>",
    "  <string>APPL</string>",
    "  <key>CFBundleShortVersionString</key>",
    `  <string>${version}</string>`,
    "  <key>CFBundleVersion</key>",
    `  <string>${version}</string>`,
    "  <key>LSMinimumSystemVersion</key>",
    "  <string>14.0</string>",
    "  <key>LSUIElement</key>",
    "  <true/>",
    "  <key>NSHighResolutionCapable</key>",
    "  <true/>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
  fs.writeFileSync(outInfoPlistPath, infoPlist, "utf8");

  try {
    execFileSync("/usr/bin/codesign", ["--force", "--deep", "--sign", "-", outAppDir], {
      stdio: "ignore",
    });
  } catch {
    // local ad-hoc signature best-effort; electron-builder mac-sign.mjs signs packaged builds
  }

  console.log(`[build-pet] Built ${outAppDir}`);
}

if (runTestsOnly) {
  runSwiftTests();
} else {
  buildConductorPetApp();
}
