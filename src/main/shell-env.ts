import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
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
  /** Bypass the in-memory executable path cache and re-probe immediately. */
  bypassCache?: boolean;
}

const SHELL_ENV_CACHE_TTL_MS = 30_000;

interface ExecutableCacheEntry {
  value: string | null;
  createdAt: number;
  expiresAt: number;
  pathValue: string;
  homeDir: string;
}

interface EnrichedPathCacheEntry {
  pathKey: string;
  rawExistingPath: string;
  homeDir: string;
  winEnvSig: string;
  enrichedPath: string;
  createdAt: number;
  expiresAt: number;
}

const executableCache = new Map<string, ExecutableCacheEntry>();
let cachedEnrichedPath: EnrichedPathCacheEntry | null = null;
let cachedGitExecutable: string | null | undefined;

export function clearShellEnvCache(): void {
  executableCache.clear();
  cachedEnrichedPath = null;
  cachedGitExecutable = undefined;
}

export function invalidateExecutableCache(
  cacheKey?: "codex" | "agy" | "claude" | "gh",
): void {
  if (cacheKey) {
    executableCache.delete(cacheKey);
    return;
  }
  executableCache.clear();
}

function hasCustomResolveOptions(options: ResolveExecutableOptions | undefined): boolean {
  if (!options) return false;
  return (
    options.platform !== undefined ||
    options.env !== undefined ||
    options.homeDir !== undefined ||
    options.checkExecutable !== undefined ||
    options.readDirSync !== undefined ||
    options.existsSync !== undefined ||
    options.resolveViaSystem !== undefined
  );
}

function hasCustomEnrichedEnvOptions(
  options?: {
    platform?: NodeJS.Platform;
    baseEnv?: NodeJS.ProcessEnv;
    homeDir?: string;
    existsSync?: (targetPath: string) => boolean;
    readDirSync?: (dirPath: string) => string[];
  },
): boolean {
  if (!options) return false;
  return (
    options.platform !== undefined ||
    options.baseEnv !== undefined ||
    options.homeDir !== undefined ||
    options.existsSync !== undefined ||
    options.readDirSync !== undefined
  );
}

function getWinEnrichedEnvSig(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  if (platform !== "win32") return "";
  return `${env.APPDATA ?? ""}\0${env.LOCALAPPDATA ?? ""}\0${env.ProgramFiles ?? ""}\0${env["ProgramFiles(x86)"] ?? ""}\0${env.NVM_SYMLINK ?? ""}`;
}

function resolveWithExecutableCache(
  cacheKey: string,
  options: ResolveExecutableOptions,
  resolver: () => string | null,
): string | null {
  if (hasCustomResolveOptions(options)) {
    return resolver();
  }
  const now = Date.now();
  const pathValue = getPathEnvValue(process.env);
  const homeDir = resolveHomeDir(process.platform, process.env);
  if (!options.bypassCache) {
    const cached = executableCache.get(cacheKey);
    if (
      cached &&
      now >= cached.createdAt &&
      now < cached.expiresAt &&
      cached.pathValue === pathValue &&
      cached.homeDir === homeDir
    ) {
      return cached.value;
    }
  }
  const value = resolver();
  executableCache.set(cacheKey, {
    value,
    createdAt: now,
    expiresAt: now + SHELL_ENV_CACHE_TTL_MS,
    pathValue,
    homeDir,
  });
  return value;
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
  return resolveWithExecutableCache("codex", options, () => {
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
  });
}

export function resolveAgyExecutable(options: ResolveExecutableOptions = {}): string | null {
  return resolveWithExecutableCache("agy", options, () => {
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
  });
}

export function resolveClaudeExecutable(options: ResolveExecutableOptions = {}): string | null {
  return resolveWithExecutableCache("claude", options, () => {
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
  });
}

export function resolveGhExecutable(options: ResolveExecutableOptions = {}): string | null {
  return resolveWithExecutableCache("gh", options, () => {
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
  });
}

export function resolveGitExecutable(options: ResolveExecutableOptions = {}): string {
  const hasCustomOptions = hasCustomResolveOptions(options);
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
  const useCache = !hasCustomEnrichedEnvOptions(options);
  const platform = options?.platform ?? process.platform;
  const baseEnv = options?.baseEnv ?? process.env;
  const home = resolveHomeDir(platform, baseEnv, options?.homeDir);
  const pathKey = findPathEnvKey(baseEnv);
  const rawExistingPath = baseEnv[pathKey] ?? "";
  const winEnvSig = useCache ? getWinEnrichedEnvSig(platform, baseEnv) : "";

  if (useCache) {
    const now = Date.now();
    if (
      cachedEnrichedPath &&
      now >= cachedEnrichedPath.createdAt &&
      now < cachedEnrichedPath.expiresAt &&
      cachedEnrichedPath.pathKey === pathKey &&
      cachedEnrichedPath.rawExistingPath === rawExistingPath &&
      cachedEnrichedPath.homeDir === home &&
      cachedEnrichedPath.winEnvSig === winEnvSig
    ) {
      return {
        ...baseEnv,
        [pathKey]: cachedEnrichedPath.enrichedPath,
        ...extra,
      };
    }
  }

  const exists = options?.existsSync ?? fs.existsSync;
  const readDir = options?.readDirSync ?? ((d: string) => fs.readdirSync(d));
  const delimiter = platform === "win32" ? ";" : ":";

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

  const enrichedPath = merged.join(delimiter);
  if (useCache) {
    const now = Date.now();
    cachedEnrichedPath = {
      pathKey,
      rawExistingPath,
      homeDir: home,
      winEnvSig,
      enrichedPath,
      createdAt: now,
      expiresAt: now + SHELL_ENV_CACHE_TTL_MS,
    };
  }

  return {
    ...baseEnv,
    [pathKey]: enrichedPath,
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

/**
 * Lightweight, subprocess-free lookup of a Git repository's checked-out branch
 * by reading `.git/HEAD` (including linked worktree `.git` gitdir files).
 * Falls back to `getGitBranch()` if reading fails unexpectedly.
 */
export function getGitBranchFast(dir: string): string | null {
  try {
    let current = path.resolve(dir);
    for (let depth = 0; depth < 16; depth += 1) {
      const dotGit = path.join(current, ".git");
      if (fs.existsSync(dotGit)) {
        const stat = fs.statSync(dotGit);
        let gitDir: string | null = null;
        if (stat.isDirectory()) {
          gitDir = dotGit;
        } else if (stat.isFile()) {
          const content = fs.readFileSync(dotGit, "utf8").trim();
          const match = /^gitdir:\s*(.+)$/i.exec(content);
          if (match?.[1]) {
            gitDir = path.resolve(current, match[1].trim());
          }
        }
        if (gitDir) {
          const headFile = path.join(gitDir, "HEAD");
          if (fs.existsSync(headFile)) {
            const head = fs.readFileSync(headFile, "utf8").trim();
            if (head.startsWith("ref:")) {
              const ref = head.slice("ref:".length).trim();
              if (ref.startsWith("refs/heads/")) {
                return ref.slice("refs/heads/".length) || null;
              }
              return ref || null;
            }
            if (head.length > 0) {
              return "HEAD";
            }
          }
        }
        return null;
      }
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
    return null;
  } catch {
    return getGitBranch(dir);
  }
}

export function getGitBranchAsync(dir: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      resolveGitExecutable(),
      ["-C", dir, "rev-parse", "--abbrev-ref", "HEAD"],
      {
        encoding: "utf8",
        timeout: 3000,
        env: enrichedEnvironment({ GIT_TERMINAL_PROMPT: "0" }),
        windowsHide: true,
      },
      (err, stdout) => {
        if (err) {
          resolve(null);
          return;
        }
        const out = typeof stdout === "string" ? stdout.trim() : "";
        resolve(out || null);
      },
    );
  });
}

/**
 * Non-blocking, subprocess-free lookup of a Git repository's checked-out branch
 * using `fs.promises` to read `.git/HEAD` (including linked worktree `.git` gitdir files).
 * Falls back to `getGitBranchAsync()` if reading fails unexpectedly.
 */
export async function getGitBranchFastAsync(dir: string): Promise<string | null> {
  try {
    let current = path.resolve(dir);
    for (let depth = 0; depth < 16; depth += 1) {
      const dotGit = path.join(current, ".git");
      let stat: fs.Stats | null = null;
      try {
        stat = await fsp.stat(dotGit);
      } catch {
        stat = null;
      }
      if (stat) {
        let gitDir: string | null = null;
        if (stat.isDirectory()) {
          gitDir = dotGit;
        } else if (stat.isFile()) {
          const content = (await fsp.readFile(dotGit, "utf8")).trim();
          const match = /^gitdir:\s*(.+)$/i.exec(content);
          if (match?.[1]) {
            gitDir = path.resolve(current, match[1].trim());
          }
        }
        if (gitDir) {
          const headFile = path.join(gitDir, "HEAD");
          try {
            const head = (await fsp.readFile(headFile, "utf8")).trim();
            if (head.startsWith("ref:")) {
              const ref = head.slice("ref:".length).trim();
              if (ref.startsWith("refs/heads/")) {
                return ref.slice("refs/heads/".length) || null;
              }
              return ref || null;
            }
            if (head.length > 0) {
              return "HEAD";
            }
          } catch {
            // HEAD missing or unreadable
          }
        }
        return null;
      }
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
    return null;
  } catch {
    return getGitBranchAsync(dir);
  }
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
    execFile(
      resolveGitExecutable(),
      ["-C", dir, "status", "--short"],
      {
        encoding: "utf8",
        timeout: 3000,
        env: enrichedEnvironment({ GIT_TERMINAL_PROMPT: "0" }),
        windowsHide: true,
      },
      (err, stdout) => {
        if (err) {
          resolve(null);
          return;
        }
        const out = typeof stdout === "string" ? stdout.trim() : "";
        resolve(out || "(clean working tree)");
      },
    );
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
