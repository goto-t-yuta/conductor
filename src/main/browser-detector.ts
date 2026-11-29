import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { isExecutableFile, resolveExecutableInPath } from "./platform.js";

export type DetectedBrowserKind = "chrome" | "edge" | "brave" | "chromium" | "custom";

export interface DetectedBrowserInfo {
  executablePath: string;
  browserKind: DetectedBrowserKind;
  source: "env" | "standard-path" | "registry" | "path";
}

export interface DetectChromiumOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  checkExecutable?: (filePath: string) => boolean;
  queryWindowsRegistry?: (regKey: string) => string | null;
}

const WINDOWS_BROWSER_REG_KEYS: ReadonlyArray<{
  key: string;
  browserKind: DetectedBrowserKind;
}> = [
  {
    key: "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe",
    browserKind: "chrome",
  },
  {
    key: "HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe",
    browserKind: "chrome",
  },
  {
    key: "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\App Paths\\chrome.exe",
    browserKind: "chrome",
  },
  {
    key: "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\msedge.exe",
    browserKind: "edge",
  },
  {
    key: "HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\msedge.exe",
    browserKind: "edge",
  },
  {
    key: "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\brave.exe",
    browserKind: "brave",
  },
];

/**
 * Queries the default value of a Windows Registry App Paths key using `reg.exe`.
 */
export function queryWindowsRegistryAppPath(
  regKey: string,
  execFileSyncImpl: typeof execFileSync = execFileSync,
): string | null {
  try {
    const out = String(
      execFileSyncImpl("reg.exe", ["query", regKey, "/ve"], {
        encoding: "utf8",
        timeout: 2_500,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      }),
    );
    const match = /REG_(?:SZ|EXPAND_SZ)\s+(.+)$/im.exec(out);
    const value = match?.[1]?.trim().replace(/^"(.*)"$/, "$1");
    return value || null;
  } catch {
    return null;
  }
}

/**
 * Detects an installed Chromium-based browser executable (Chrome, Edge, Brave, Chromium)
 * across macOS, Windows (Program Files, LocalAppData, Windows Registry, PATH), and Linux.
 */
export function detectChromiumExecutable(
  options: DetectChromiumOptions = {},
): DetectedBrowserInfo | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? (
    platform === "win32"
      ? env.USERPROFILE?.trim() || os.homedir()
      : env.HOME?.trim() || os.homedir()
  );
  const checkExecutable =
    options.checkExecutable ?? ((filePath: string) => isExecutableFile(filePath, platform));

  // 1. Explicit environment override
  for (const envKey of ["CONDUCTOR_CHROME_PATH", "CHROME_PATH", "CHROMIUM_PATH"] as const) {
    const override = env[envKey]?.trim();
    if (override && checkExecutable(override)) {
      return {
        executablePath: override,
        browserKind: "custom",
        source: "env",
      };
    }
  }

  // 2. Platform-specific standard installation directories
  const standardCandidates: Array<{ path: string; browserKind: DetectedBrowserKind }> = [];

  if (platform === "darwin") {
    const appRoots = ["/Applications", path.posix.join(homeDir, "Applications")];
    const macBundles: Array<{ rel: string; browserKind: DetectedBrowserKind }> = [
      { rel: "Google Chrome.app/Contents/MacOS/Google Chrome", browserKind: "chrome" },
      { rel: "Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary", browserKind: "chrome" },
      { rel: "Chromium.app/Contents/MacOS/Chromium", browserKind: "chromium" },
      { rel: "Brave Browser.app/Contents/MacOS/Brave Browser", browserKind: "brave" },
      { rel: "Microsoft Edge.app/Contents/MacOS/Microsoft Edge", browserKind: "edge" },
    ];
    for (const root of appRoots) {
      for (const bundle of macBundles) {
        standardCandidates.push({
          path: path.posix.join(root, bundle.rel),
          browserKind: bundle.browserKind,
        });
      }
    }
  } else if (platform === "win32") {
    const programFiles = env.ProgramFiles?.trim() || "C:\\Program Files";
    const programFilesX86 = env["ProgramFiles(x86)"]?.trim() || "C:\\Program Files (x86)";
    const localAppData =
      env.LOCALAPPDATA?.trim() || path.win32.join(homeDir, "AppData", "Local");

    const winRoots = [programFiles, programFilesX86, localAppData];
    const winRelPaths: Array<{ rel: string[]; browserKind: DetectedBrowserKind }> = [
      { rel: ["Google", "Chrome", "Application", "chrome.exe"], browserKind: "chrome" },
      { rel: ["Google", "Chrome SxS", "Application", "chrome.exe"], browserKind: "chrome" },
      { rel: ["Chromium", "Application", "chrome.exe"], browserKind: "chromium" },
      { rel: ["Microsoft", "Edge", "Application", "msedge.exe"], browserKind: "edge" },
      { rel: ["BraveSoftware", "Brave-Browser", "Application", "brave.exe"], browserKind: "brave" },
    ];
    for (const spec of winRelPaths) {
      for (const root of winRoots) {
        standardCandidates.push({
          path: path.win32.join(root, ...spec.rel),
          browserKind: spec.browserKind,
        });
      }
    }
  } else {
    const linuxPaths: Array<{ path: string; browserKind: DetectedBrowserKind }> = [
      { path: "/usr/bin/google-chrome", browserKind: "chrome" },
      { path: "/usr/bin/google-chrome-stable", browserKind: "chrome" },
      { path: "/usr/bin/chromium", browserKind: "chromium" },
      { path: "/usr/bin/chromium-browser", browserKind: "chromium" },
      { path: "/snap/bin/chromium", browserKind: "chromium" },
      { path: "/usr/bin/microsoft-edge", browserKind: "edge" },
      { path: "/usr/bin/brave-browser", browserKind: "brave" },
    ];
    standardCandidates.push(...linuxPaths);
  }

  const seen = new Set<string>();
  for (const candidate of standardCandidates) {
    const key = platform === "win32" ? candidate.path.toLowerCase() : candidate.path;
    if (seen.has(key)) continue;
    seen.add(key);
    if (checkExecutable(candidate.path)) {
      return {
        executablePath: candidate.path,
        browserKind: candidate.browserKind,
        source: "standard-path",
      };
    }
  }

  // 3. Windows Registry App Paths lookup
  if (platform === "win32") {
    const queryReg =
      options.queryWindowsRegistry ??
      ((key: string) => (process.platform === "win32" ? queryWindowsRegistryAppPath(key) : null));
    for (const entry of WINDOWS_BROWSER_REG_KEYS) {
      const regPath = queryReg(entry.key);
      if (regPath && checkExecutable(regPath)) {
        return {
          executablePath: regPath,
          browserKind: entry.browserKind,
          source: "registry",
        };
      }
    }
  }

  // 4. PATH lookup
  const pathNames: Array<{ name: string; browserKind: DetectedBrowserKind }> =
    platform === "win32"
      ? [
          { name: "chrome", browserKind: "chrome" },
          { name: "msedge", browserKind: "edge" },
          { name: "brave", browserKind: "brave" },
          { name: "chromium", browserKind: "chromium" },
        ]
      : [
          { name: "google-chrome", browserKind: "chrome" },
          { name: "google-chrome-stable", browserKind: "chrome" },
          { name: "chromium", browserKind: "chromium" },
          { name: "chromium-browser", browserKind: "chromium" },
          { name: "microsoft-edge", browserKind: "edge" },
          { name: "brave-browser", browserKind: "brave" },
        ];

  for (const entry of pathNames) {
    const found = resolveExecutableInPath(entry.name, { platform, env, checkExecutable });
    if (found) {
      return {
        executablePath: found,
        browserKind: entry.browserKind,
        source: "path",
      };
    }
  }

  return null;
}

export interface ChromeCdpLaunchOptions {
  port?: number;
  userDataDir?: string;
  url?: string;
  headless?: boolean;
  extraArgs?: string[];
}

/**
 * Builds cross-platform Chromium command-line flags for CDP remote debugging.
 */
export function buildChromeCdpLaunchArgs(options: ChromeCdpLaunchOptions = {}): string[] {
  const port = options.port ?? 9222;
  const args: string[] = [
    `--remote-debugging-port=${port}`,
    "--no-first-run",
    "--no-default-browser-check",
  ];
  if (options.userDataDir?.trim()) {
    args.push(`--user-data-dir=${options.userDataDir.trim()}`);
  }
  if (options.headless) {
    args.push("--headless=new");
  }
  if (options.extraArgs && options.extraArgs.length > 0) {
    args.push(...options.extraArgs);
  }
  if (options.url?.trim()) {
    args.push(options.url.trim());
  }
  return args;
}

/**
 * Spawns a detected system Chromium browser with CDP enabled.
 */
export function launchSystemChromiumWithCdp(
  options: ChromeCdpLaunchOptions & {
    executablePath?: string;
    detectOptions?: DetectChromiumOptions;
  } = {},
): { child: ChildProcess; executablePath: string; args: string[] } {
  const executablePath =
    options.executablePath?.trim() ||
    detectChromiumExecutable(options.detectOptions)?.executablePath;
  if (!executablePath) {
    throw new Error(
      "Chrome / Chromium / Edge 実行ファイルが見つかりませんでした。CONDUCTOR_CHROME_PATH を設定するかブラウザをインストールしてください。",
    );
  }
  const args = buildChromeCdpLaunchArgs(options);
  const child = spawn(executablePath, args, {
    stdio: "ignore",
    detached: false,
    windowsHide: Boolean(options.headless),
  });
  return { child, executablePath, args };
}

/**
 * Returns the CDP `Input.dispatchKeyEvent` modifier bitmask for "Select All" (`A`):
 * - macOS (`darwin`): `4` (Meta / Command)
 * - Windows / Linux: `2` (Control)
 */
export function getCdpSelectAllModifier(platform: NodeJS.Platform = process.platform): number {
  return platform === "darwin" ? 4 : 2;
}
