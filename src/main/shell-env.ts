import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  expandHomePath,
  findPathEnvKey,
  getPathEnvValue,
  isExecutableFile,
  resolveExecutableInPath,
  resolveExecutableViaSystem,
} from "./platform.js";

export interface ResolveExecutableOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  checkExecutable?: (filePath: string) => boolean;
  readDirSync?: (dirPath: string) => string[];
  existsSync?: (targetPath: string) => boolean;
  resolveViaSystem?: (binaryName: string) => string | null;
}

function resolveHomeDir(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, homeDir?: string): string {
  if (homeDir) return homeDir;
  if (platform === "win32") {
    return env.USERPROFILE?.trim() || os.homedir();
  }
  return env.HOME?.trim() || os.homedir();
}

function withWinExtensions(baseDir: string, binaryName: string, exts = [".exe", ".cmd", ".bat"]): string[] {
  return exts.map((ext) => path.win32.join(baseDir, `${binaryName}${ext}`));
}

function findFirstExecutable(
  candidates: readonly string[],
  checkExecutable: (filePath: string) => boolean,
): string | null {
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (checkExecutable(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function resolveCodexExecutable(options: ResolveExecutableOptions = {}): string | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = resolveHomeDir(platform, env, options.homeDir);
  const checkExecutable =
    options.checkExecutable ?? ((p: string) => isExecutableFile(p, platform));
  const exists = options.existsSync ?? fs.existsSync;
  const readDir = options.readDirSync ?? ((d: string) => fs.readdirSync(d));

  const candidates: string[] = [];

  if (platform === "win32") {
    const appData = env.APPDATA?.trim() || path.win32.join(home, "AppData", "Roaming");
    const localAppData = env.LOCALAPPDATA?.trim() || path.win32.join(home, "AppData", "Local");
    const winDirs = [
      path.win32.join(appData, "npm"),
      path.win32.join(localAppData, "pnpm"),
      path.win32.join(home, ".local", "bin"),
      path.win32.join(home, ".cargo", "bin"),
      path.win32.join(home, "scoop", "shims"),
    ];
    for (const dir of winDirs) {
      candidates.push(...withWinExtensions(dir, "codex"));
    }
  } else {
    candidates.push(
      "/opt/homebrew/bin/codex",
      "/usr/local/bin/codex",
      path.posix.join(home, ".local/bin/codex"),
      path.posix.join(home, ".cargo/bin/codex"),
    );

    const nvmDir = path.posix.join(home, ".nvm/versions/node");
    if (exists(nvmDir)) {
      try {
        const versions = readDir(nvmDir).sort().reverse();
        for (const v of versions) {
          candidates.push(path.posix.join(nvmDir, v, "bin/codex"));
        }
      } catch {
        // ignore
      }
    }
  }

  const fromCandidates = findFirstExecutable(candidates, checkExecutable);
  if (fromCandidates) return fromCandidates;

  const fromPath = resolveExecutableInPath("codex", { platform, env, checkExecutable });
  if (fromPath) return fromPath;

  const viaSystem =
    options.resolveViaSystem ??
    ((name: string) =>
      resolveExecutableViaSystem(name, {
        platform,
        env,
        timeoutMs: 5_000,
        checkExecutable,
      }));
  return viaSystem("codex");
}

export function resolveAgyExecutable(options: ResolveExecutableOptions = {}): string | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = resolveHomeDir(platform, env, options.homeDir);
  const checkExecutable =
    options.checkExecutable ?? ((p: string) => isExecutableFile(p, platform));

  const candidates: string[] = [];

  if (platform === "win32") {
    const appData = env.APPDATA?.trim() || path.win32.join(home, "AppData", "Roaming");
    const localAppData = env.LOCALAPPDATA?.trim() || path.win32.join(home, "AppData", "Local");
    const winDirs = [
      path.win32.join(home, ".local", "bin"),
      path.win32.join(localAppData, "Programs", "antigravity"),
      path.win32.join(localAppData, "Programs", "agy"),
      path.win32.join(appData, "npm"),
      path.win32.join(localAppData, "pnpm"),
    ];
    for (const dir of winDirs) {
      candidates.push(...withWinExtensions(dir, "agy"));
    }
  } else {
    candidates.push(
      path.posix.join(home, ".local/bin/agy"),
      "/opt/homebrew/bin/agy",
      "/usr/local/bin/agy",
    );
  }

  const fromCandidates = findFirstExecutable(candidates, checkExecutable);
  if (fromCandidates) return fromCandidates;

  const fromPath = resolveExecutableInPath("agy", { platform, env, checkExecutable });
  if (fromPath) return fromPath;

  const viaSystem =
    options.resolveViaSystem ??
    ((name: string) =>
      resolveExecutableViaSystem(name, {
        platform,
        env,
        timeoutMs: 5_000,
        checkExecutable,
      }));
  return viaSystem("agy");
}

export function resolveClaudeExecutable(options: ResolveExecutableOptions = {}): string | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = resolveHomeDir(platform, env, options.homeDir);
  const checkExecutable =
    options.checkExecutable ?? ((p: string) => isExecutableFile(p, platform));
  const exists = options.existsSync ?? fs.existsSync;
  const readDir = options.readDirSync ?? ((d: string) => fs.readdirSync(d));
  const pathImpl = platform === "win32" ? path.win32 : path.posix;

  const candidates: string[] = [];

  if (platform === "win32") {
    const appData = env.APPDATA?.trim() || path.win32.join(home, "AppData", "Roaming");
    const localAppData = env.LOCALAPPDATA?.trim() || path.win32.join(home, "AppData", "Local");
    const winDirs = [
      path.win32.join(home, ".local", "bin"),
      path.win32.join(home, ".claude", "local"),
      path.win32.join(appData, "npm"),
      path.win32.join(localAppData, "pnpm"),
      path.win32.join(localAppData, "Programs", "claude-code"),
    ];
    for (const dir of winDirs) {
      candidates.push(...withWinExtensions(dir, "claude"));
    }
  } else {
    candidates.push(
      path.posix.join(home, ".local/bin/claude"),
      path.posix.join(home, ".claude/local/claude"),
      "/opt/homebrew/bin/claude",
      "/usr/local/bin/claude",
    );
  }

  // Also check VS Code's shared ms-vscode.vscode-claude-sdk extension bundle
  const vscodeExtDir = pathImpl.join(home, ".vscode", "extensions");
  if (exists(vscodeExtDir)) {
    try {
      const dirs = readDir(vscodeExtDir)
        .filter((d) => d.startsWith("ms-vscode.vscode-claude-sdk-"))
        .sort()
        .reverse();
      const sdkTargets =
        platform === "win32"
          ? [
              "node_modules/@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe",
              "node_modules/@anthropic-ai/claude-agent-sdk-win32-arm64/claude.exe",
            ]
          : platform === "darwin"
            ? [
                "node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude",
                "node_modules/@anthropic-ai/claude-agent-sdk-darwin-x64/claude",
              ]
            : [
                "node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude",
                "node_modules/@anthropic-ai/claude-agent-sdk-linux-arm64/claude",
              ];
      for (const dir of dirs) {
        for (const relTarget of sdkTargets) {
          candidates.push(pathImpl.join(vscodeExtDir, dir, ...relTarget.split("/")));
        }
      }
    } catch {
      // ignore
    }
  }

  const fromCandidates = findFirstExecutable(candidates, checkExecutable);
  if (fromCandidates) return fromCandidates;

  const fromPath = resolveExecutableInPath("claude", { platform, env, checkExecutable });
  if (fromPath) return fromPath;

  const viaSystem =
    options.resolveViaSystem ??
    ((name: string) =>
      resolveExecutableViaSystem(name, {
        platform,
        env,
        timeoutMs: 5_000,
        checkExecutable,
      }));
  return viaSystem("claude");
}

export function resolveGhExecutable(options: ResolveExecutableOptions = {}): string | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = resolveHomeDir(platform, env, options.homeDir);
  const checkExecutable =
    options.checkExecutable ?? ((p: string) => isExecutableFile(p, platform));

  const candidates: string[] = [];

  if (platform === "win32") {
    const programFiles = env.ProgramFiles?.trim() || "C:\\Program Files";
    const programFilesX86 = env["ProgramFiles(x86)"]?.trim() || "C:\\Program Files (x86)";
    const localAppData = env.LOCALAPPDATA?.trim() || path.win32.join(home, "AppData", "Local");
    candidates.push(
      path.win32.join(programFiles, "GitHub CLI", "gh.exe"),
      path.win32.join(programFilesX86, "GitHub CLI", "gh.exe"),
      path.win32.join(localAppData, "Programs", "GitHub CLI", "gh.exe"),
      path.win32.join(home, "scoop", "shims", "gh.exe"),
      path.win32.join(home, ".local", "bin", "gh.exe"),
    );
  } else {
    candidates.push(
      "/opt/homebrew/bin/gh",
      "/usr/local/bin/gh",
      "/usr/bin/gh",
      path.posix.join(home, ".local/bin/gh"),
    );
  }

  const fromCandidates = findFirstExecutable(candidates, checkExecutable);
  if (fromCandidates) return fromCandidates;

  const fromPath = resolveExecutableInPath("gh", { platform, env, checkExecutable });
  if (fromPath) return fromPath;

  const viaSystem =
    options.resolveViaSystem ??
    ((name: string) =>
      resolveExecutableViaSystem(name, {
        platform,
        env,
        timeoutMs: 3_000,
        checkExecutable,
      }));
  return viaSystem("gh");
}

let cachedGitExecutable: string | null | undefined;

export function resolveGitExecutable(options: ResolveExecutableOptions = {}): string {
  const hasCustomOptions = Object.keys(options).length > 0;
  if (!hasCustomOptions && cachedGitExecutable !== undefined) {
    return cachedGitExecutable ?? "git";
  }

  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = resolveHomeDir(platform, env, options.homeDir);
  const checkExecutable =
    options.checkExecutable ?? ((p: string) => isExecutableFile(p, platform));

  const fromPath = resolveExecutableInPath("git", { platform, env, checkExecutable });
  if (fromPath) {
    if (!hasCustomOptions) cachedGitExecutable = fromPath;
    return fromPath;
  }

  const candidates: string[] = [];
  if (platform === "win32") {
    const programFiles = env.ProgramFiles?.trim() || "C:\\Program Files";
    const programFilesX86 = env["ProgramFiles(x86)"]?.trim() || "C:\\Program Files (x86)";
    const localAppData = env.LOCALAPPDATA?.trim() || path.win32.join(home, "AppData", "Local");
    candidates.push(
      path.win32.join(programFiles, "Git", "cmd", "git.exe"),
      path.win32.join(programFiles, "Git", "bin", "git.exe"),
      path.win32.join(programFilesX86, "Git", "cmd", "git.exe"),
      path.win32.join(localAppData, "Programs", "Git", "cmd", "git.exe"),
      path.win32.join(home, "scoop", "shims", "git.exe"),
    );
  } else {
    candidates.push("/opt/homebrew/bin/git", "/usr/local/bin/git", "/usr/bin/git");
  }

  const fromCandidates = findFirstExecutable(candidates, checkExecutable);
  if (fromCandidates) {
    if (!hasCustomOptions) cachedGitExecutable = fromCandidates;
    return fromCandidates;
  }

  const viaSystem =
    options.resolveViaSystem ??
    ((name: string) =>
      resolveExecutableViaSystem(name, {
        platform,
        env,
        timeoutMs: 3_000,
        checkExecutable,
      }));
  const found = viaSystem("git");
  if (!hasCustomOptions) {
    cachedGitExecutable = found;
  }
  return found ?? "git";
}

const ENRICHED_ENV_CACHE_TTL_MS = 60_000;
let cachedEnrichedPath:
  | { key: string; mergedPath: string; expiresAt: number }
  | null = null;

export function clearEnrichedEnvironmentCacheForTests(): void {
  cachedEnrichedPath = null;
}

export function enrichedEnvironment(
  extra: Record<string, string> = {},
  options?: {
    platform?: NodeJS.Platform;
    baseEnv?: NodeJS.ProcessEnv;
    homeDir?: string;
    existsSync?: (targetPath: string) => boolean;
    readDirSync?: (dirPath: string) => string[];
  },
): NodeJS.ProcessEnv {
  const platform = options?.platform ?? process.platform;
  const baseEnv = options?.baseEnv ?? process.env;
  const home = resolveHomeDir(platform, baseEnv, options?.homeDir);
  const exists = options?.existsSync ?? fs.existsSync;
  const readDir = options?.readDirSync ?? ((d: string) => fs.readdirSync(d));
  const delimiter = platform === "win32" ? ";" : ":";

  const pathKey = findPathEnvKey(baseEnv);
  const rawExistingPath = getPathEnvValue(baseEnv);

  const useCache = options === undefined;
  const cacheKey = useCache ? `${platform}\0${home}\0${rawExistingPath}` : null;
  const now = useCache ? Date.now() : 0;

  if (
    useCache &&
    cachedEnrichedPath !== null &&
    cachedEnrichedPath.key === cacheKey &&
    now < cachedEnrichedPath.expiresAt
  ) {
    return {
      ...baseEnv,
      [pathKey]: cachedEnrichedPath.mergedPath,
      ...extra,
    };
  }

  const defaultPath = platform === "win32" ? "" : "/usr/bin:/bin:/usr/sbin:/sbin";
  const existing = (rawExistingPath || defaultPath).split(delimiter);

  const prefixes: string[] = [];
  if (platform === "win32") {
    const appData = baseEnv.APPDATA?.trim() || path.win32.join(home, "AppData", "Roaming");
    const localAppData = baseEnv.LOCALAPPDATA?.trim() || path.win32.join(home, "AppData", "Local");
    const programFiles = baseEnv.ProgramFiles?.trim() || "C:\\Program Files";
    const programFilesX86 = baseEnv["ProgramFiles(x86)"]?.trim() || "C:\\Program Files (x86)";

    const winCandidates = [
      path.win32.join(home, ".local", "bin"),
      path.win32.join(home, ".cargo", "bin"),
      path.win32.join(appData, "npm"),
      path.win32.join(localAppData, "pnpm"),
      ...(baseEnv.NVM_SYMLINK?.trim() ? [baseEnv.NVM_SYMLINK.trim()] : []),
      path.win32.join(programFiles, "nodejs"),
      path.win32.join(programFiles, "Git", "cmd"),
      path.win32.join(programFilesX86, "Git", "cmd"),
      path.win32.join(localAppData, "Programs", "Git", "cmd"),
      path.win32.join(programFiles, "GitHub CLI"),
      path.win32.join(home, "scoop", "shims"),
    ];
    for (const dir of winCandidates) {
      if (dir && exists(dir)) {
        prefixes.push(dir);
      }
    }
  } else {
    if (platform === "darwin") {
      prefixes.push("/opt/homebrew/bin", "/opt/homebrew/sbin", path.posix.join(home, "Library/pnpm"));
    }
    prefixes.push(
      "/usr/local/bin",
      path.posix.join(home, ".local/bin"),
      path.posix.join(home, ".local/share/pnpm"),
      path.posix.join(home, ".cargo/bin"),
    );
    const nvmDir = path.posix.join(home, ".nvm/versions/node");
    if (exists(nvmDir)) {
      try {
        const latest = readDir(nvmDir).sort().at(-1);
        if (latest) {
          prefixes.push(path.posix.join(nvmDir, latest, "bin"));
        }
      } catch {
        // ignore
      }
    }
  }

  const merged: string[] = [];
  const seen = new Set<string>();
  for (const rawDir of [...prefixes, ...existing]) {
    const dir = rawDir.trim();
    if (!dir) continue;
    const dedupeKey = platform === "win32" ? dir.toLowerCase() : dir;
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      merged.push(dir);
    }
  }

  const mergedPath = merged.join(delimiter);
  if (useCache && cacheKey !== null) {
    cachedEnrichedPath = {
      key: cacheKey,
      mergedPath,
      expiresAt: now + ENRICHED_ENV_CACHE_TTL_MS,
    };
  }

  return {
    ...baseEnv,
    [pathKey]: mergedPath,
    ...extra,
  };
}

export function canonicalDirectory(inputPath: string): string | null {
  const expanded = expandHomePath(inputPath);
  try {
    const stat = fs.statSync(expanded);
    if (!stat.isDirectory()) return null;
    return fs.realpathSync(expanded);
  } catch {
    return null;
  }
}

export async function canonicalDirectoryAsync(inputPath: string): Promise<string | null> {
  const expanded = expandHomePath(inputPath);
  try {
    const stat = await fs.promises.stat(expanded);
    if (!stat.isDirectory()) return null;
    return await fs.promises.realpath(expanded);
  } catch {
    return null;
  }
}

export function getGitBranch(dir: string): string | null {
  try {
    const out = execFileSync(resolveGitExecutable(), ["-C", dir, "rev-parse", "--abbrev-ref", "HEAD"], {
      encoding: "utf8",
      timeout: 3000,
      env: enrichedEnvironment({ GIT_TERMINAL_PROMPT: "0" }),
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

export function getGitBranchAsync(dir: string): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile(
        resolveGitExecutable(),
        ["-C", dir, "rev-parse", "--abbrev-ref", "HEAD"],
        {
          encoding: "utf8",
          timeout: 3000,
          env: enrichedEnvironment({ GIT_TERMINAL_PROMPT: "0" }),
          windowsHide: true,
          maxBuffer: 2 * 1024 * 1024,
        },
        (err, stdout) => {
          if (err) {
            resolve(null);
            return;
          }
          const out = (stdout ?? "").trim();
          resolve(out || null);
        },
      );
    } catch {
      resolve(null);
    }
  });
}

export function getGitStatusSummary(dir: string): string | null {
  try {
    const out = execFileSync(resolveGitExecutable(), ["-C", dir, "status", "--short"], {
      encoding: "utf8",
      timeout: 3000,
      env: enrichedEnvironment({ GIT_TERMINAL_PROMPT: "0" }),
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out || "(clean working tree)";
  } catch {
    return null;
  }
}

export function getGitStatusSummaryAsync(dir: string): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile(
        resolveGitExecutable(),
        ["-C", dir, "status", "--short"],
        {
          encoding: "utf8",
          timeout: 3000,
          env: enrichedEnvironment({ GIT_TERMINAL_PROMPT: "0" }),
          windowsHide: true,
          maxBuffer: 2 * 1024 * 1024,
        },
        (err, stdout) => {
          if (err) {
            resolve(null);
            return;
          }
          const out = (stdout ?? "").trim();
          resolve(out || "(clean working tree)");
        },
      );
    } catch {
      resolve(null);
    }
  });
}

export function normalizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^(https?|file|about|chrome):\/\//i.test(trimmed)) {
    return trimmed;
  }
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/.*)?$/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  if (trimmed.includes(".") && !trimmed.includes(" ")) {
    return `https://${trimmed}`;
  }
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

export function shortTitleFromUrl(urlString: string): string {
  if (!urlString) return "New Tab";
  try {
    const u = new URL(urlString);
    if (u.protocol === "file:") {
      let decodedPath = u.pathname;
      try {
        decodedPath = decodeURIComponent(u.pathname);
      } catch {
        // keep raw pathname
      }
      const base = decodedPath.split("/").filter(Boolean).pop();
      if (base) return base;
    }
    return u.port ? `${u.hostname}:${u.port}` : u.hostname || urlString;
  } catch {
    return urlString;
  }
}
