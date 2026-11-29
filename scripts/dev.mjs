import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);
const isWindows = process.platform === "win32";

function resolveElectronBinary() {
  try {
    const electronPath = require("electron");
    if (typeof electronPath === "string" && fs.existsSync(electronPath)) {
      return electronPath;
    }
  } catch {
    // fallback to .bin shim
  }
  return path.join(rootDir, "node_modules", ".bin", isWindows ? "electron.cmd" : "electron");
}

function killProcessTree(proc) {
  if (!proc || proc.killed || proc.exitCode !== null) return;
  if (isWindows && proc.pid) {
    try {
      execFileSync("taskkill.exe", ["/pid", String(proc.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
        timeout: 3_000,
      });
      return;
    } catch {
      // fallback to proc.kill
    }
  }
  try {
    proc.kill();
  } catch {
    // ignore if already exited
  }
}

async function waitForServer(url, timeoutMs = 20_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  // Build main + preload once first
  await new Promise((resolve, reject) => {
    const build = spawn(process.execPath, ["scripts/build-main.mjs"], {
      cwd: rootDir,
      stdio: "inherit",
    });
    build.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`build-main failed (${code})`)),
    );
  });

  const viteEntry = path.join(rootDir, "node_modules", "vite", "bin", "vite.js");
  const vite = fs.existsSync(viteEntry)
    ? spawn(process.execPath, [viteEntry], { cwd: rootDir, stdio: "inherit" })
    : spawn(isWindows ? "pnpm.cmd" : "pnpm", ["exec", "vite"], {
        cwd: rootDir,
        stdio: "inherit",
        shell: isWindows,
      });
  const watchMain = spawn(process.execPath, ["scripts/build-main.mjs", "--watch"], {
    cwd: rootDir,
    stdio: "inherit",
  });

  await waitForServer("http://127.0.0.1:5179");

  const electronBin = resolveElectronBinary();
  const electronNeedsShell = isWindows && /\.(?:cmd|bat)$/i.test(electronBin);
  const electronProc = spawn(electronBin, ["."], {
    cwd: rootDir,
    stdio: "inherit",
    shell: electronNeedsShell,
    env: {
      ...process.env,
      CONDUCTOR_DEV_SERVER_URL: "http://127.0.0.1:5179",
    },
  });

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    killProcessTree(vite);
    killProcessTree(watchMain);
    killProcessTree(electronProc);
  };

  electronProc.on("exit", () => {
    cleanup();
    process.exit(0);
  });
  process.on("SIGINT", () => {
    cleanup();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    cleanup();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
