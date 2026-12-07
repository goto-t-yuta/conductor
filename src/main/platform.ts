import {
  execFileSync,
  spawn,
  type ChildProcess,
  type SpawnOptions,
} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SAFE_BINARY_NAME_RE = /^[a-zA-Z0-9._-]+$/;
const WINDOWS_DRIVE_ROOT_RE = /^[a-zA-Z]:[\\/]?$/;
const LEADING_SLASH_WINDOWS_DRIVE_RE = /^[\\/]+([a-zA-Z]:[\\/])/;
const EXTRA_SLASH_WINDOWS_FILE_URL_RE = /^file:\/\/+([a-zA-Z](?::|%3A)[\\/].*)$/i;
const DEFAULT_WINDOWS_PATHEXT = [".EXE", ".CMD", ".BAT", ".COM"];

export interface KillableProcessLike {
  pid?: number;
  killed?: boolean;
  kill(signal?: NodeJS.Signals | number): boolean;
}

export interface PreparedSpawnCommand {
  command: string;
  args: string[];
  shell: boolean;
  windowsHide: boolean;
  envPatch?: Record<string, string>;
}

/**
 * Returns true if `rawPath` is a Windows drive path prefixed with one or more leading
 * slashes/backslashes (e.g. `/C:/Users/...`, `/c:/Users/...`, `\C:\Users\...`).
 */
export function isLeadingSlashWindowsDrivePath(rawPath: string): boolean {
  return LEADING_SLASH_WINDOWS_DRIVE_RE.test(rawPath);
}

/**
 * Strips erroneous leading `/` or `\` before a Windows drive letter (e.g. `/C:/Users/...`
 * or `\C:\Users\...` -> `C:/Users/...` or `C:\Users\...`) on Windows so Node's `path.resolve`
 * does not prepend the current drive letter and produce a duplicated `C:\C:\...` path.
 * Leaves POSIX paths (`/Users/...`) and UNC paths (`\\server\share`) untouched, and is a
 * no-op on non-Windows platforms.
 */
export function stripLeadingSlashBeforeWindowsDrive(
  rawPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== "win32" || !rawPath) {
    return rawPath;
  }
  if (LEADING_SLASH_WINDOWS_DRIVE_RE.test(rawPath)) {
    return rawPath.replace(/^[\\/]+/, "");
  }
  return rawPath;
}

/**
 * Parses a `file://` URL into a local filesystem path and optional `#hash` fragment,
 * supporting Windows drive variants (`file:///C:/...`, `file://C:/...`, `file://localhost/C:/...`,
 * `file:///c%3A/...`, and over-slashed `file:////C:/...`) as well as POSIX `file:///Users/...`.
 * Returns `null` if the URL cannot be parsed or contains a NUL byte.
 */
export function parseFileUrlToLocalPath(
  rawUrl: string,
  platform: NodeJS.Platform = process.platform,
): { filePath: string; hash: string | null } | null {
  const trimmed = rawUrl.trim();
  if (!/^file:\/\//i.test(trimmed) || trimmed.includes("\0")) {
    return null;
  }

  let normalizedUrl = trimmed;
  if (platform === "win32") {
    const extraSlashMatch = EXTRA_SLASH_WINDOWS_FILE_URL_RE.exec(trimmed);
    if (extraSlashMatch?.[1]) {
      normalizedUrl = `file:///${extraSlashMatch[1]}`;
    }
  }

  try {
    const parsed = new URL(normalizedUrl);
    if (parsed.protocol.toLowerCase() !== "file:") {
      return null;
    }
    const hash = parsed.hash ? parsed.hash.slice(1) : null;
    parsed.hash = "";
    parsed.search = "";
    const filePath = stripLeadingSlashBeforeWindowsDrive(
      fileURLToPath(parsed, { windows: platform === "win32" }),
      platform,
    );
    if (!filePath || filePath.includes("\0")) {
      return null;
    }
    return { filePath, hash };
  } catch {
    return null;
  }
}

/**
 * Expands a leading `~`, `~/`, or `~\` to the user's home directory.
 * Leaves `~username` or other strings untouched.
 */
export function expandHomePath(
  rawPath: string,
  homeDir: string = os.homedir(),
  platform: NodeJS.Platform = process.platform,
): string {
  if (!rawPath) return rawPath;
  const pathImpl = platform === "win32" ? path.win32 : path.posix;
  if (rawPath === "~") {
    return homeDir;
  }
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return pathImpl.join(homeDir, rawPath.slice(2));
  }
  return rawPath;
}

/**
 * Resolves the OS-standard per-user application data directory when Electron's
 * `app.getPath("appData")` is not available (e.g. CLI tools or tests).
 */
export function resolveDefaultAppDataDir(options?: {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}): string {
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  const homeDir = options?.homeDir ?? (
    platform === "win32"
      ? env.USERPROFILE?.trim() || os.homedir()
      : env.HOME?.trim() || os.homedir()
  );

  if (platform === "win32") {
    const appData = env.APPDATA?.trim();
    if (appData) return appData;
    return path.win32.join(homeDir, "AppData", "Roaming");
  }
  if (platform === "darwin") {
    return path.posix.join(homeDir, "Library", "Application Support");
  }
  const xdgConfig = env.XDG_CONFIG_HOME?.trim();
  if (xdgConfig) return xdgConfig;
  return path.posix.join(homeDir, ".config");
}

/**
 * Returns true if `dirPath` represents a filesystem root (`/` on POSIX, `C:\` / `C:/` on Windows).
 */
export function isFilesystemRoot(dirPath: string): boolean {
  const trimmed = dirPath.trim();
  if (!trimmed) return false;
  if (trimmed === "/" || trimmed === "\\") return true;
  if (WINDOWS_DRIVE_ROOT_RE.test(trimmed)) return true;
  try {
    const parsed = path.parse(trimmed);
    return parsed.root !== "" && path.resolve(trimmed) === path.resolve(parsed.root);
  } catch {
    return false;
  }
}

/**
 * Normalizes a filesystem path for cross-platform equality/prefix comparisons.
 * Applies case-folding on case-insensitive platforms (`win32` and `darwin`).
 */
export function normalizePathForCompare(
  rawPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const trimmed = stripLeadingSlashBeforeWindowsDrive(rawPath.trim(), platform);
  if (!trimmed) return "";
  const isUnc = trimmed.startsWith("\\\\") || trimmed.startsWith("//");
  let normalized = trimmed.replace(/\\/g, "/");
  if (isUnc) {
    normalized = `//${normalized.replace(/^\/+/, "").replace(/\/+/g, "/")}`;
  } else {
    normalized = normalized.replace(/\/+/g, "/");
  }
  if (normalized.length > 1 && !/^[a-zA-Z]:\/$/.test(normalized)) {
    normalized = normalized.replace(/\/+$/, "");
  }
  if (platform === "win32" || platform === "darwin") {
    return normalized.toLowerCase();
  }
  return normalized;
}

/**
 * Checks whether `targetPath` is equal to or strictly inside `rootDir`,
 * respecting Windows drive-letter/path case insensitivity.
 */
export function isWithinDirectoryCrossPlatform(
  targetPath: string,
  rootDir: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === "win32") {
    const cleanTarget = stripLeadingSlashBeforeWindowsDrive(targetPath.trim(), "win32");
    const cleanRoot = stripLeadingSlashBeforeWindowsDrive(rootDir.trim(), "win32");
    const normTarget = normalizePathForCompare(path.win32.resolve(cleanTarget), "win32");
    const normRoot = normalizePathForCompare(path.win32.resolve(cleanRoot), "win32");
    if (!normTarget || !normRoot) return false;
    if (normTarget === normRoot) return true;
    const prefix = normRoot.endsWith("/") ? normRoot : `${normRoot}/`;
    return normTarget.startsWith(prefix);
  }
  const rel = path.relative(rootDir, targetPath);
  if (rel === "") return true;
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

/**
 * Finds the actual key name for `PATH` in `env` (e.g. `"Path"` on Windows, `"PATH"` on POSIX)
 * so modifying PATH never creates duplicate case-colliding entries on Windows.
 */
export function findPathEnvKey(env: NodeJS.ProcessEnv = process.env): string {
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === "path") {
      return key;
    }
  }
  return "PATH";
}

/**
 * Reads the PATH environment variable case-insensitively.
 */
export function getPathEnvValue(env: NodeJS.ProcessEnv = process.env): string {
  const key = findPathEnvKey(env);
  return env[key] ?? "";
}

/**
 * Checks whether `filePath` is an existing executable file.
 * On Windows, checks that it exists and is a regular file (since `X_OK` is not POSIX-enforced).
 */
export function isExecutableFile(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    if (platform !== "win32") {
      fs.accessSync(filePath, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Returns prioritized executable extensions for Windows (`PATHEXT`),
 * always preferring native `.exe` over `.cmd`/`.bat` shims.
 */
export function getWindowsPathExtensions(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.PATHEXT ?? env.PathExt ?? "";
  const parsed = raw
    .split(";")
    .map((ext) => ext.trim())
    .filter((ext) => ext.startsWith(".") && ext.length > 1)
    .map((ext) => ext.toLowerCase());

  const ordered: string[] = [];
  const pushUnique = (ext: string) => {
    const lower = ext.toLowerCase();
    if (!ordered.includes(lower)) {
      ordered.push(lower);
    }
  };

  // Prefer native executables and npm/pnpm shims first
  for (const preferred of [".exe", ".cmd", ".bat", ".com"]) {
    if (parsed.length === 0 || parsed.includes(preferred)) {
      pushUnique(preferred);
    }
  }
  for (const ext of parsed) {
    pushUnique(ext);
  }
  for (const fallback of DEFAULT_WINDOWS_PATHEXT) {
    pushUnique(fallback);
  }
  return ordered;
}

/**
 * Searches `PATH` directories for `binaryName` without spawning a subprocess.
 */
export function resolveExecutableInPath(
  binaryName: string,
  options?: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    checkExecutable?: (filePath: string) => boolean;
  },
): string | null {
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  const checkExecutable =
    options?.checkExecutable ?? ((filePath: string) => isExecutableFile(filePath, platform));
  const delimiter = platform === "win32" ? ";" : ":";
  const pathImpl = platform === "win32" ? path.win32 : path.posix;
  const pathValue = getPathEnvValue(env);
  if (!pathValue) return null;

  const hasExt = platform === "win32" && /\.[a-z0-9]+$/i.test(binaryName);
  const extensions = platform === "win32" && !hasExt ? getWindowsPathExtensions(env) : [""];

  for (const rawDir of pathValue.split(delimiter)) {
    const dir = rawDir.trim().replace(/^"(.*)"$/, "$1");
    if (!dir) continue;
    for (const ext of extensions) {
      const candidate = pathImpl.join(dir, `${binaryName}${ext}`);
      if (checkExecutable(candidate)) {
        return candidate;
      }
    }
    if (platform === "win32" && !hasExt) {
      const bare = pathImpl.join(dir, binaryName);
      if (checkExecutable(bare)) {
        return bare;
      }
    }
  }
  return null;
}

/**
 * Resolves an executable via OS tooling:
 * - Windows: `where.exe <name>` (preferring `.exe` over `.cmd`/`.bat`)
 * - POSIX: login shell (`$SHELL`, `/bin/zsh`, `/bin/bash`, `/bin/sh`) running `command -v <name>`
 */
export function resolveExecutableViaSystem(
  binaryName: string,
  options?: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    execFileSyncImpl?: typeof execFileSync;
    checkExecutable?: (filePath: string) => boolean;
  },
): string | null {
  if (!SAFE_BINARY_NAME_RE.test(binaryName)) {
    return null;
  }
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  const timeoutMs = options?.timeoutMs ?? 4_000;
  const execSyncFn = options?.execFileSyncImpl ?? execFileSync;
  const checkExecutable =
    options?.checkExecutable ?? ((filePath: string) => isExecutableFile(filePath, platform));

  if (platform === "win32") {
    try {
      const out = String(
        execSyncFn("where.exe", [binaryName], {
          encoding: "utf8",
          timeout: timeoutMs,
          env,
          windowsHide: true,
          stdio: ["ignore", "pipe", "ignore"],
        }),
      );
      const matches = out
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && checkExecutable(line));
      if (matches.length === 0) return null;

      const score = (p: string): number => {
        const lower = p.toLowerCase();
        if (lower.endsWith(".exe")) return 0;
        if (lower.endsWith(".cmd")) return 1;
        if (lower.endsWith(".bat")) return 2;
        if (lower.endsWith(".com")) return 3;
        return 4;
      };
      matches.sort((a, b) => score(a) - score(b));
      return matches[0] ?? null;
    } catch {
      return null;
    }
  }

  const shellCandidates = [
    ...(env.SHELL?.trim() ? [env.SHELL.trim()] : []),
    "/bin/zsh",
    "/bin/bash",
    "/usr/bin/zsh",
    "/usr/bin/bash",
    "/bin/sh",
  ];
  const loginShell = shellCandidates.find((s) => checkExecutable(s)) ?? "/bin/sh";
  const shellBase = path.posix.basename(loginShell).toLowerCase();
  const shellArgs =
    shellBase === "zsh" || shellBase === "bash"
      ? ["-lc", `command -v ${binaryName}`]
      : ["-c", `command -v ${binaryName}`];

  try {
    const out = String(
      execSyncFn(loginShell, shellArgs, {
        encoding: "utf8",
        timeout: timeoutMs,
        env,
        stdio: ["ignore", "pipe", "ignore"],
      }),
    ).trim();
    if (out && checkExecutable(out)) {
      return out;
    }
  } catch {
    // ignore
  }
  return null;
}

/**
 * Inspects a Windows npm/pnpm `.cmd` shim and extracts the underlying Node.js JS entrypoint
 * if present. Spawning Node directly with the JS script avoids `cmd.exe` quoting pitfalls
 * (multiline prompts, `%VAR%`, `^`, `&`, `|`) and the 8,191-character command-line limit.
 */
export function resolveNpmCmdShimScript(
  cmdPath: string,
  options?: {
    readFileSyncImpl?: (filePath: string, encoding: BufferEncoding) => string;
    existsSyncImpl?: (filePath: string) => boolean;
  },
): string | null {
  if (!/\.(?:cmd|bat)$/i.test(cmdPath)) {
    return null;
  }
  const readFile = options?.readFileSyncImpl ?? ((p, enc) => fs.readFileSync(p, enc));
  const exists = options?.existsSyncImpl ?? fs.existsSync;

  let content: string;
  try {
    content = readFile(cmdPath, "utf8");
  } catch {
    return null;
  }

  // Matches standard npm / pnpm / yarn cmd shims such as:
  //   "%_prog%"  "%dp0%\node_modules\@openai\codex\bin\codex.js" %*
  //   "%~dp0\node_modules\@anthropic-ai\claude-code\cli.js" %*
  const re = /"(?:%dp0%|%~dp0\\?|%basedir%\\?)([^"\r\n]+?\.(?:c|m)?js)"/gi;
  const cmdDir = path.win32.dirname(cmdPath);
  let match: RegExpExecArray | null;
  while ((match = re.exec(content)) !== null) {
    const rel = match[1]?.replace(/^[\\/]+/, "");
    if (!rel) continue;
    const resolved = path.win32.resolve(cmdDir, rel);
    if (exists(resolved)) {
      return resolved;
    }
  }
  return null;
}

/**
 * Resolves a Node.js executable suitable for directly invoking JS CLI entrypoints.
 */
export function resolveNodeExecutable(options?: {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  checkExecutable?: (filePath: string) => boolean;
}): string | null {
  const platform = options?.platform ?? process.platform;
  const env = options?.env ?? process.env;
  const checkExecutable =
    options?.checkExecutable ?? ((filePath: string) => isExecutableFile(filePath, platform));

  const fromPath = resolveExecutableInPath("node", { platform, env, checkExecutable });
  if (fromPath) return fromPath;

  if (platform === "win32") {
    const candidates = [
      ...(env.ProgramFiles ? [path.win32.join(env.ProgramFiles, "nodejs", "node.exe")] : []),
      ...(env["ProgramFiles(x86)"]
        ? [path.win32.join(env["ProgramFiles(x86)"], "nodejs", "node.exe")]
        : []),
      "C:\\Program Files\\nodejs\\node.exe",
    ];
    for (const candidate of candidates) {
      if (checkExecutable(candidate)) return candidate;
    }
  } else {
    for (const candidate of ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"]) {
      if (checkExecutable(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Prepares a command + argument list for cross-platform `spawn` / `execFile`.
 * On Windows:
 *  - Attempts to unwrap npm/pnpm `.cmd` shims to direct `node <script>` execution
 *    (falling back to Electron's `process.execPath` with `ELECTRON_RUN_AS_NODE=1` if needed).
 *  - Falls back to `shell: true` for non-Node `.cmd`/`.bat` batch scripts (since Node 22+
 *    throws `EINVAL` if `.cmd`/`.bat` is spawned without `shell: true`).
 *  - Always sets `windowsHide: true` to prevent flashing console windows.
 */
export function prepareSpawnCommand(
  command: string,
  args: string[],
  options?: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    execPath?: string;
    isElectronRuntime?: boolean;
    resolveShimScript?: (cmdPath: string) => string | null;
    resolveNodeBin?: () => string | null;
  },
): PreparedSpawnCommand {
  const platform = options?.platform ?? process.platform;
  if (platform !== "win32") {
    return {
      command,
      args,
      shell: false,
      windowsHide: true,
    };
  }

  if (/\.(?:cmd|bat)$/i.test(command)) {
    const resolveShim = options?.resolveShimScript ?? resolveNpmCmdShimScript;
    const scriptPath = resolveShim(command);
    if (scriptPath) {
      const resolveNode =
        options?.resolveNodeBin ?? (() => resolveNodeExecutable({ platform, env: options?.env }));
      const nodeBin = resolveNode();
      if (nodeBin) {
        return {
          command: nodeBin,
          args: [scriptPath, ...args],
          shell: false,
          windowsHide: true,
        };
      }
      const execPath = options?.execPath ?? process.execPath;
      const isElectron =
        options?.isElectronRuntime ?? Boolean((process.versions as Record<string, string>)?.electron);
      if (execPath) {
        return {
          command: execPath,
          args: [scriptPath, ...args],
          shell: false,
          windowsHide: true,
          ...(isElectron ? { envPatch: { ELECTRON_RUN_AS_NODE: "1" } } : {}),
        };
      }
    }

    return {
      command,
      args,
      shell: true,
      windowsHide: true,
    };
  }

  return {
    command,
    args,
    shell: false,
    windowsHide: true,
  };
}

export interface TerminateProcessTreeOptions {
  platform?: NodeJS.Platform;
  initialSignal?: NodeJS.Signals;
  forceAfterMs?: number;
  isExited?: () => boolean;
  spawnFn?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  killPidFn?: (pid: number, signal?: NodeJS.Signals | number) => void;
}

/**
 * Terminates a child process and its descendant process tree reliably across platforms:
 * - On Windows (`win32`): uses `taskkill.exe /pid <pid> /T /F` (POSIX signals do not kill
 *   process trees on Windows) with direct `proc.kill()` fallback.
 * - On POSIX (`darwin`/`linux`): sends `initialSignal` (default `SIGTERM`) and optionally
 *   escalates to `SIGKILL` after `forceAfterMs` if still alive.
 *
 * Returns a cleanup function that cancels any pending escalation timer.
 */
export function terminateProcessTree(
  target: KillableProcessLike | number | null | undefined,
  options: TerminateProcessTreeOptions = {},
): () => void {
  if (target === null || target === undefined) {
    return () => {};
  }

  const platform = options.platform ?? process.platform;
  const initialSignal = options.initialSignal ?? "SIGTERM";
  const forceAfterMs = options.forceAfterMs ?? 0;
  const isExited = options.isExited ?? (() => false);
  const proc = typeof target === "number" ? null : target;
  const pid = typeof target === "number" ? target : target.pid;

  if (platform === "win32") {
    if (typeof pid === "number" && Number.isInteger(pid) && pid > 0) {
      const spawnImpl = options.spawnFn ?? spawn;
      try {
        const killer = spawnImpl("taskkill.exe", ["/pid", String(pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        });
        killer.on("error", () => {
          try {
            proc?.kill();
          } catch {
            // ignore
          }
        });
        killer.unref?.();
        return () => {};
      } catch {
        // fall through to proc.kill()
      }
    }
    try {
      proc?.kill();
    } catch {
      // ignore if already exited
    }
    return () => {};
  }

  const sendSignal = (sig: NodeJS.Signals) => {
    if (proc) {
      try {
        proc.kill(sig);
        return;
      } catch {
        // fallback to pid kill below
      }
    }
    if (typeof pid === "number" && Number.isInteger(pid) && pid > 0) {
      const killPid = options.killPidFn ?? ((p, s) => process.kill(p, s));
      try {
        killPid(pid, sig);
      } catch {
        // already exited
      }
    }
  };

  sendSignal(initialSignal);

  if (forceAfterMs > 0) {
    const timer = setTimeout(() => {
      if (!isExited()) {
        sendSignal("SIGKILL");
      }
    }, forceAfterMs);
    timer.unref?.();
    return () => clearTimeout(timer);
  }

  return () => {};
}

/**
 * Synchronous best-effort process-tree termination for process exit / signal handlers.
 */
export function terminateProcessTreeSync(
  pid: number | null | undefined,
  options?: {
    platform?: NodeJS.Platform;
    execFileSyncImpl?: typeof execFileSync;
    killPidFn?: (pid: number, signal?: NodeJS.Signals | number) => void;
  },
): void {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) {
    return;
  }
  const platform = options?.platform ?? process.platform;
  if (platform === "win32") {
    const execSyncFn = options?.execFileSyncImpl ?? execFileSync;
    try {
      execSyncFn("taskkill.exe", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        timeout: 3_000,
        windowsHide: true,
      });
      return;
    } catch {
      // fallback to process.kill
    }
  }
  const killPid = options?.killPidFn ?? ((p, s) => process.kill(p, s));
  try {
    killPid(pid, "SIGTERM");
  } catch {
    // already exited
  }
}

/**
 * Normalizes a local filesystem path before handing it to Electron's
 * `shell.showItemInFolder()` or `shell.openPath()`.
 * On Windows, `shell.showItemInFolder` fails silently if forward slashes are passed.
 */
export function normalizePathForOsShell(
  targetPath: string,
  platform: NodeJS.Platform = process.platform,
  homeDir: string = os.homedir(),
): string {
  const trimmed = targetPath.trim();
  if (!trimmed || trimmed.includes("\0")) return "";
  const fromFileUrl = /^file:\/\//i.test(trimmed)
    ? (parseFileUrlToLocalPath(trimmed, platform)?.filePath ?? trimmed)
    : trimmed.split(/[?#]/)[0] ?? trimmed;
  const cleaned = stripLeadingSlashBeforeWindowsDrive(fromFileUrl, platform);
  const expanded = expandHomePath(cleaned, homeDir, platform);
  if (!expanded) return "";
  return platform === "win32" ? path.win32.normalize(expanded) : path.posix.normalize(expanded);
}

/**
 * Strips a trailing `:line` or `:line:column` suffix (e.g. `/repo/src/App.tsx:42:10`
 * -> `/repo/src/App.tsx`) unless a literal file with that exact suffix exists on disk,
 * while preserving Windows drive roots (`C:` / `C:\`).
 */
export function resolveExistingPathWithLineSuffixFallback(
  normalizedPath: string,
  options?: {
    existsSyncImpl?: (candidate: string) => boolean;
  },
): string {
  if (!normalizedPath) return "";
  const exists = options?.existsSyncImpl ?? fs.existsSync;
  if (exists(normalizedPath)) {
    return normalizedPath;
  }
  const lineColMatch = /^(.+?[^:\\/]):\d+(?::\d+)?$/.exec(normalizedPath);
  if (lineColMatch?.[1] && !/^[a-zA-Z]$/.test(lineColMatch[1])) {
    return lineColMatch[1];
  }
  return normalizedPath;
}

/**
 * Opens a URL or file path using the OS-native command when Electron's `shell`
 * API is unavailable (e.g. standalone Node scripts or tests).
 */
export function buildOsOpenCommand(
  target: string,
  options?: {
    platform?: NodeJS.Platform;
    revealInFolder?: boolean;
  },
): { command: string; args: string[]; windowsHide: boolean } {
  const platform = options?.platform ?? process.platform;
  const reveal = Boolean(options?.revealInFolder);

  if (platform === "darwin") {
    return {
      command: "open",
      args: reveal ? ["-R", target] : [target],
      windowsHide: true,
    };
  }

  if (platform === "win32") {
    if (reveal) {
      const winPath = path.win32.normalize(target);
      return {
        command: "explorer.exe",
        args: [`/select,${winPath}`],
        windowsHide: false,
      };
    }
    return {
      command: "cmd.exe",
      args: ["/d", "/s", "/c", "start", "", target],
      windowsHide: true,
    };
  }

  // Linux / BSD
  const linuxTarget = reveal ? path.posix.dirname(target) : target;
  return {
    command: "xdg-open",
    args: [linuxTarget],
    windowsHide: true,
  };
}
