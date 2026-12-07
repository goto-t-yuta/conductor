import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  expandHomePath,
  normalizePathForCompare,
  resolveDefaultAppDataDir,
  stripLeadingSlashBeforeWindowsDrive,
} from "./platform.js";

export type UserDataMode = "prod" | "dev" | "custom";

export interface ResolvedUserDataPath {
  userDataDir: string;
  mode: UserDataMode;
}

/**
 * Darwin `<sys/fcntl.h>` flags for atomic non-blocking kernel `flock(2)` on `open(2)`.
 * Verified against macOS SDK `usr/include/sys/fcntl.h`:
 *   `#define O_EXLOCK  0x00000020`
 *   `#define O_CLOEXEC 0x01000000`
 */
const DARWIN_O_EXLOCK = 0x0020;
const DARWIN_O_CLOEXEC = 0x01000000;

/**
 * Maximum plausible wall-clock skew where OS process start time appears after `instance.lock`
 * `startedAt`. Any process created strictly later than this after the lock was written could
 * not have been the writer (PID reuse).
 */
const MAX_PROC_START_AFTER_LOCK_MS = 60_000;

/**
 * Maximum plausible delay from OS process creation (`fork`/`exec`) to `DataDirectoryLock.acquire()`.
 * Catches pre-NTP early boot daemons (e.g. `1976-04-01` on Apple Silicon) if a PID were reused.
 */
const MAX_LOCK_AFTER_PROC_START_MS = 60 * 60_000;

/**
 * Tracks active locks held within the current JavaScript process (keyed by normalized `lockPath`)
 * so we can distinguish a true intra-process conflict from cross-reboot self-PID reuse
 * (`existing.pid === this.pid` with a stale `instanceId` from before reboot).
 */
const activeInProcessLocks = new Map<string, { instanceId: string; pid: number }>();

const UTC_MONTH_INDEX: Record<string, number> = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11,
};

/**
 * Resolves Conductor's Electron `userData` directory so development launches never
 * collide with a running packaged Conductor instance unless explicitly opted in
 * via `CONDUCTOR_USE_PROD_USER_DATA=1` or `CONDUCTOR_USER_DATA_DIR`.
 */
export function resolveConductorUserDataPath(params: {
  appDataDir?: string;
  isPackaged: boolean;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}): ResolvedUserDataPath {
  const env = params.env ?? process.env;
  const platform = params.platform ?? process.platform;
  const pathImpl = platform === "win32" ? path.win32 : path;
  const customDir = env.CONDUCTOR_USER_DATA_DIR?.trim();
  if (customDir) {
    const expanded = expandHomePath(customDir, undefined, platform);
    return {
      userDataDir: pathImpl.resolve(expanded),
      mode: "custom",
    };
  }

  const baseAppData =
    params.appDataDir?.trim() || resolveDefaultAppDataDir({ platform, env });

  const forceProd =
    env.CONDUCTOR_USE_PROD_USER_DATA === "1" ||
    env.CONDUCTOR_USE_PROD_USER_DATA?.trim().toLowerCase() === "true";
  const isDev = !params.isPackaged || Boolean(env.CONDUCTOR_DEV_SERVER_URL?.trim());
  if (isDev && !forceProd) {
    return {
      userDataDir: pathImpl.join(baseAppData, "Conductor-Dev"),
      mode: "dev",
    };
  }

  return {
    userDataDir: pathImpl.join(baseAppData, "Conductor"),
    mode: "prod",
  };
}

export type InstanceKernelLockKind = "darwin-exlock";

export interface InstanceLockMetadata {
  pid: number;
  instanceId: string;
  isPackaged: boolean;
  execPath: string;
  startedAt: string;
  uid?: number;
  kernelLock?: InstanceKernelLockKind;
  appVersion?: string;
  mode?: UserDataMode;
}

export type StaleLockReason =
  | "kernel_lock_unheld"
  | "self_pid_reused"
  | "pid_not_alive"
  | "uid_mismatch"
  | "permission_denied_other_user"
  | "helper_process"
  | "executable_mismatch"
  | "start_time_mismatch"
  | "corrupt_lock_expired";

export type DataDirectoryLockAcquireResult =
  | {
      ok: true;
      lockPath: string;
      metadata: InstanceLockMetadata;
      reclaimedStale: boolean;
      reclaimedReason?: StaleLockReason;
    }
  | {
      ok: false;
      lockPath: string;
      existingOwner: InstanceLockMetadata | null;
      reason: string;
    };

export interface InspectedProcessInfo {
  alive: boolean;
  /** True when `process.kill(pid, 0)` failed with `EPERM` (process belongs to another UID/sandbox). */
  permissionDenied?: boolean;
  uid?: number;
  /** Executable path or `argv[0]` / image name reported by the OS. */
  executable?: string;
  /** Full command line with arguments when available. */
  commandLine?: string;
  /** OS-reported process start timestamp in epoch milliseconds when available. */
  startedAtMs?: number;
}

export type LockOwnerEvaluation =
  | { active: true }
  | { active: false; reason: StaleLockReason };

export function defaultIsProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    // EPERM means the process exists but belongs to another user/sandbox
    if (code === "EPERM") return true;
    return false;
  }
}

function checkProcessKillZero(pid: number): { alive: boolean; permissionDenied: boolean } {
  if (!Number.isInteger(pid) || pid <= 0) {
    return { alive: false, permissionDenied: false };
  }
  try {
    process.kill(pid, 0);
    return { alive: true, permissionDenied: false };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "EPERM") {
      return { alive: true, permissionDenied: true };
    }
    return { alive: false, permissionDenied: false };
  }
}

/**
 * Parses `LC_ALL=C TZ=UTC ps -o lstart=` output (e.g. `"Mon Dec  7 02:30:18 2026"`)
 * into a UTC epoch timestamp in milliseconds.
 */
export function parsePsUtcLstart(raw: string): number | undefined {
  const match =
    /^([A-Za-z]{3})\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+(\d{4})$/.exec(
      raw.trim(),
    );
  if (!match) return undefined;
  const month = UTC_MONTH_INDEX[match[2] ?? ""];
  if (month === undefined) return undefined;
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const year = Number(match[7]);
  const ms = Date.UTC(year, month, day, hour, minute, second, 0);
  return Number.isFinite(ms) ? ms : undefined;
}

/**
 * Parses a single output line of `LC_ALL=C TZ=UTC ps -ww -p <pid> -o pid=,uid=,lstart=,comm=`.
 */
export function parsePosixPsOutputLine(line: string): {
  pid: number;
  uid: number;
  startedAtMs?: number;
  executable: string;
} | null {
  const match =
    /^\s*(\d+)\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(.+?)\s*$/.exec(
      line,
    );
  if (!match) return null;
  const pid = Number(match[1]);
  const uid = Number(match[2]);
  const startedAtMs = parsePsUtcLstart(match[3] ?? "");
  const executable = (match[4] ?? "").trim();
  if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(uid) || uid < 0 || !executable) {
    return null;
  }
  return {
    pid,
    uid,
    ...(startedAtMs !== undefined ? { startedAtMs } : {}),
    executable,
  };
}

/**
 * Inspects a live OS process (`uid`, `executable`, `commandLine`, `startedAtMs`) so PID reuse
 * after OS reboot or crash can be reliably distinguished from a running Conductor instance.
 */
export function defaultInspectProcess(
  pid: number,
  options?: {
    platform?: NodeJS.Platform;
    execFileSyncImpl?: typeof execFileSync;
  },
): InspectedProcessInfo {
  const signalCheck = checkProcessKillZero(pid);
  if (!signalCheck.alive) {
    return { alive: false };
  }

  const platform = options?.platform ?? process.platform;
  const execSyncFn = options?.execFileSyncImpl ?? execFileSync;

  if (platform === "win32") {
    try {
      const out = String(
        execSyncFn("tasklist.exe", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], {
          encoding: "utf8",
          timeout: 2_500,
          windowsHide: true,
          stdio: ["ignore", "pipe", "ignore"],
        }),
      );
      for (const rawLine of out.split(/\r?\n/)) {
        const line = rawLine.trim();
        const csvMatch = /^"([^"]+)","(\d+)"/.exec(line);
        if (csvMatch && Number(csvMatch[2]) === pid) {
          return {
            alive: true,
            ...(signalCheck.permissionDenied ? { permissionDenied: true } : {}),
            executable: csvMatch[1],
          };
        }
      }
      // No CSV row matched PID — verify whether process exited right after kill(pid, 0)
      if (!checkProcessKillZero(pid).alive) {
        return { alive: false };
      }
    } catch {
      // Fall back to basic signal check below if tasklist.exe is unavailable
    }
    return {
      alive: true,
      ...(signalCheck.permissionDenied ? { permissionDenied: true } : {}),
    };
  }

  let uid: number | undefined;
  let executable: string | undefined;
  let commandLine: string | undefined;
  let startedAtMs: number | undefined;

  if (platform === "linux") {
    try {
      const procStat = fs.statSync(`/proc/${pid}`);
      uid = procStat.uid;
    } catch {
      if (!checkProcessKillZero(pid).alive) {
        return { alive: false };
      }
    }
    try {
      const exeLink = fs.readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, "").trim();
      if (exeLink) {
        executable = exeLink;
      }
    } catch {
      // May fail with EACCES for other-UID processes
    }
    try {
      const rawCmdline = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8");
      const parts = rawCmdline.split("\0").filter((p) => p.length > 0);
      if (parts.length > 0) {
        commandLine = parts.join(" ");
        if (!executable) {
          executable = parts[0];
        }
      }
    } catch {
      // Ignore EACCES / ENOENT
    }
    if (!executable) {
      try {
        const comm = fs.readFileSync(`/proc/${pid}/comm`, "utf8").trim();
        if (comm) {
          executable = comm;
        }
      } catch {
        // Ignore
      }
    }
  }

  const psCandidates = platform === "darwin" ? ["/bin/ps", "ps"] : ["/bin/ps", "/usr/bin/ps", "ps"];
  const psEnv = { ...process.env, LC_ALL: "C", TZ: "UTC" };
  let psBinUsed: string | null = null;

  for (const psBin of psCandidates) {
    try {
      const out = String(
        execSyncFn(psBin, ["-ww", "-p", String(pid), "-o", "pid=,uid=,lstart=,comm="], {
          encoding: "utf8",
          timeout: 2_000,
          env: psEnv,
          stdio: ["ignore", "pipe", "ignore"],
        }),
      );
      psBinUsed = psBin;
      const firstLine = out
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0);
      if (firstLine) {
        const parsed = parsePosixPsOutputLine(firstLine);
        if (parsed && parsed.pid === pid) {
          if (uid === undefined) uid = parsed.uid;
          if (!executable) executable = parsed.executable;
          if (startedAtMs === undefined && parsed.startedAtMs !== undefined) {
            startedAtMs = parsed.startedAtMs;
          }
        }
      } else if (!checkProcessKillZero(pid).alive) {
        return { alive: false };
      }
      break;
    } catch {
      if (!checkProcessKillZero(pid).alive) {
        return { alive: false };
      }
    }
  }

  if (psBinUsed && !commandLine) {
    try {
      const argsOut = String(
        execSyncFn(psBinUsed, ["-ww", "-p", String(pid), "-o", "args="], {
          encoding: "utf8",
          timeout: 2_000,
          env: psEnv,
          stdio: ["ignore", "pipe", "ignore"],
        }),
      ).trim();
      if (argsOut) {
        commandLine = argsOut;
      }
    } catch {
      // Optional command-line enrichment
    }
  }

  // On macOS, mutating `process.title` (e.g. `"node (vitest 1)"`) overwrites `ps -o comm=`.
  // Resolve the kernel Mach-O executable path via `lsof -d txt` or immutable `ps -o ucomm=`.
  if (platform === "darwin" && (!executable || !executable.startsWith("/"))) {
    let resolvedDarwinExe: string | undefined;
    try {
      const lsofOut = String(
        execSyncFn("/usr/sbin/lsof", ["-n", "-P", "-p", String(pid), "-a", "-d", "txt", "-Fn"], {
          encoding: "utf8",
          timeout: 2_000,
          env: psEnv,
          stdio: ["ignore", "pipe", "ignore"],
        }),
      );
      const lines = lsofOut.split(/\r?\n/);
      for (let i = 0; i < lines.length - 1; i += 1) {
        if (lines[i] === "ftxt" && lines[i + 1]?.startsWith("n/")) {
          resolvedDarwinExe = lines[i + 1]!.slice(1).trim();
          break;
        }
      }
    } catch {
      // Fall back to `ucomm=` below
    }

    if (!resolvedDarwinExe && psBinUsed) {
      try {
        const ucommOut = String(
          execSyncFn(psBinUsed, ["-ww", "-p", String(pid), "-o", "ucomm="], {
            encoding: "utf8",
            timeout: 2_000,
            env: psEnv,
            stdio: ["ignore", "pipe", "ignore"],
          }),
        ).trim();
        if (ucommOut) {
          resolvedDarwinExe = ucommOut;
        }
      } catch {
        // Keep existing `executable` if any
      }
    }

    if (resolvedDarwinExe) {
      executable = resolvedDarwinExe;
    }
  }

  return {
    alive: true,
    ...(signalCheck.permissionDenied ? { permissionDenied: true } : {}),
    ...(uid !== undefined ? { uid } : {}),
    ...(executable ? { executable } : {}),
    ...(commandLine ? { commandLine } : {}),
    ...(startedAtMs !== undefined ? { startedAtMs } : {}),
  };
}

function isAbsoluteExecutablePath(rawPath: string, platform: NodeJS.Platform): boolean {
  const cleaned = stripLeadingSlashBeforeWindowsDrive(rawPath.trim(), platform);
  if (!cleaned) return false;
  if (platform === "win32") {
    return path.win32.isAbsolute(cleaned);
  }
  return path.posix.isAbsolute(cleaned);
}

function extractExecutableBasename(rawPath: string, platform: NodeJS.Platform): string {
  const cleaned = stripLeadingSlashBeforeWindowsDrive(rawPath.trim(), platform).replace(
    / \(deleted\)$/,
    "",
  );
  const normalizedSlashes = cleaned.replace(/\\/g, "/").replace(/\/+$/, "");
  const base = path.posix.basename(normalizedSlashes);
  if (platform === "win32" || platform === "darwin") {
    return base.toLowerCase();
  }
  return base;
}

function stripExeSuffix(name: string): string {
  return name.replace(/\.exe$/i, "");
}

/**
 * Compares the `execPath` recorded in `instance.lock` against the live OS process's executable.
 * Handles full paths (including symlinks/firmlinks), bare `argv[0]` / Windows `tasklist` image
 * names, and Linux `/proc/<pid>/exe` `" (deleted)"` or 15-char `TASK_COMM_LEN` truncation.
 */
export function doesExecutableMatchLockOwner(
  expectedExecPath: string,
  actualExecutable: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const cleanExpected = expectedExecPath.replace(/ \(deleted\)$/, "").trim();
  const cleanActual = actualExecutable.replace(/ \(deleted\)$/, "").trim();
  if (!cleanExpected || !cleanActual) return true;

  const bothAbsolute =
    isAbsoluteExecutablePath(cleanExpected, platform) &&
    isAbsoluteExecutablePath(cleanActual, platform);

  if (bothAbsolute) {
    if (
      normalizePathForCompare(cleanExpected, platform) ===
      normalizePathForCompare(cleanActual, platform)
    ) {
      return true;
    }
    if (platform !== "win32") {
      try {
        const realExpected = fs.realpathSync.native(cleanExpected);
        const realActual = fs.realpathSync.native(cleanActual);
        if (
          normalizePathForCompare(realExpected, platform) ===
          normalizePathForCompare(realActual, platform)
        ) {
          return true;
        }
      } catch {
        // Ignore non-existent paths during comparison
      }
    }
    return false;
  }

  const expectedBase = extractExecutableBasename(cleanExpected, platform);
  const actualBase = extractExecutableBasename(cleanActual, platform);
  if (!expectedBase || !actualBase) return true;

  if (expectedBase === actualBase) return true;
  if (platform === "win32" && stripExeSuffix(expectedBase) === stripExeSuffix(actualBase)) {
    return true;
  }
  // Linux `/proc/<pid>/comm` truncates task names to 15 bytes (`TASK_COMM_LEN - 1`)
  if (
    platform === "linux" &&
    !cleanActual.includes("/") &&
    actualBase.length === 15 &&
    expectedBase.startsWith(actualBase)
  ) {
    return true;
  }
  return false;
}

/**
 * Evaluates whether `procInfo` for `existing.pid` actually represents the Conductor main process
 * that wrote `existing` into `instance.lock`, or an unrelated/reused PID.
 */
export function evaluateExistingLockOwner(
  existing: InstanceLockMetadata,
  procInfo: InspectedProcessInfo,
  context?: {
    currentUid?: number;
    platform?: NodeJS.Platform;
  },
): LockOwnerEvaluation {
  if (!procInfo.alive) {
    return { active: false, reason: "pid_not_alive" };
  }

  const platform = context?.platform ?? process.platform;
  const expectedUid =
    typeof existing.uid === "number"
      ? existing.uid
      : typeof context?.currentUid === "number"
        ? context.currentUid
        : undefined;

  if (
    typeof procInfo.uid === "number" &&
    typeof expectedUid === "number" &&
    procInfo.uid !== expectedUid
  ) {
    return { active: false, reason: "uid_mismatch" };
  }

  if (
    procInfo.permissionDenied &&
    procInfo.uid === undefined &&
    !procInfo.executable &&
    typeof expectedUid === "number"
  ) {
    return { active: false, reason: "permission_denied_other_user" };
  }

  // Chromium / Electron child helpers (`--type=renderer`, `--type=gpu-process`, etc.) never own `instance.lock`
  if (procInfo.commandLine && /(?:^|\s)--type=[a-zA-Z0-9_-]+/.test(procInfo.commandLine)) {
    return { active: false, reason: "helper_process" };
  }
  if (procInfo.executable) {
    const actualBase = extractExecutableBasename(procInfo.executable, platform);
    const expectedBase = existing.execPath
      ? extractExecutableBasename(existing.execPath, platform)
      : "";
    if (
      /\bhelper(?:\s*\([^)]+\))?(?:\.exe)?$/i.test(actualBase) &&
      !/\bhelper/i.test(expectedBase)
    ) {
      return { active: false, reason: "helper_process" };
    }
  }

  if (existing.execPath.trim() && procInfo.executable?.trim()) {
    if (!doesExecutableMatchLockOwner(existing.execPath, procInfo.executable, platform)) {
      return { active: false, reason: "executable_mismatch" };
    }
  } else if (!existing.execPath.trim() && procInfo.executable?.trim()) {
    const actualBase = stripExeSuffix(
      extractExecutableBasename(procInfo.executable, platform),
    ).toLowerCase();
    if (
      actualBase !== "conductor" &&
      actualBase !== "electron" &&
      actualBase !== "node"
    ) {
      return { active: false, reason: "executable_mismatch" };
    }
  }

  const lockStartedAtMs = existing.startedAt ? Date.parse(existing.startedAt) : Number.NaN;
  if (
    Number.isFinite(lockStartedAtMs) &&
    typeof procInfo.startedAtMs === "number" &&
    Number.isFinite(procInfo.startedAtMs)
  ) {
    if (
      procInfo.startedAtMs - lockStartedAtMs > MAX_PROC_START_AFTER_LOCK_MS ||
      lockStartedAtMs - procInfo.startedAtMs > MAX_LOCK_AFTER_PROC_START_MS
    ) {
      return { active: false, reason: "start_time_mismatch" };
    }
  }

  return { active: true };
}

function parseInstanceLockMetadata(raw: string): InstanceLockMetadata | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as Partial<InstanceLockMetadata>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.pid !== "number" ||
      !Number.isInteger(parsed.pid) ||
      parsed.pid <= 0 ||
      typeof parsed.instanceId !== "string" ||
      !parsed.instanceId.trim()
    ) {
      return null;
    }
    return {
      pid: parsed.pid,
      instanceId: parsed.instanceId.trim(),
      isPackaged: Boolean(parsed.isPackaged),
      execPath: typeof parsed.execPath === "string" ? parsed.execPath : "",
      startedAt: typeof parsed.startedAt === "string" ? parsed.startedAt : "",
      ...(typeof parsed.uid === "number" && Number.isInteger(parsed.uid) && parsed.uid >= 0
        ? { uid: parsed.uid }
        : {}),
      ...(parsed.kernelLock === "darwin-exlock" ? { kernelLock: "darwin-exlock" } : {}),
      ...(typeof parsed.appVersion === "string" ? { appVersion: parsed.appVersion } : {}),
      ...(parsed.mode === "prod" || parsed.mode === "dev" || parsed.mode === "custom"
        ? { mode: parsed.mode }
        : {}),
    };
  } catch {
    return null;
  }
}

function readInstanceLockMetadataFromFd(fd: number): InstanceLockMetadata | null {
  try {
    const stat = fs.fstatSync(fd);
    if (stat.size <= 0) return null;
    const maxBytes = Math.min(stat.size, 64 * 1024);
    const buf = Buffer.alloc(maxBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
    if (bytesRead <= 0) return null;
    return parseInstanceLockMetadata(buf.subarray(0, bytesRead).toString("utf8"));
  } catch {
    return null;
  }
}

function writeInstanceLockMetadataToFd(fd: number, metadata: InstanceLockMetadata): void {
  const payload = Buffer.from(`${JSON.stringify(metadata, null, 2)}\n`, "utf8");
  fs.ftruncateSync(fd, 0);
  fs.writeSync(fd, payload, 0, payload.length, 0);
  try {
    fs.fsyncSync(fd);
  } catch {
    // best-effort fsync
  }
}

function sleepSync(ms: number): void {
  if (ms <= 0) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // fallback busy wait
    }
  }
}

export interface DataDirectoryLockOptions {
  pid?: number;
  uid?: number;
  instanceId?: string;
  isPackaged?: boolean;
  execPath?: string;
  appVersion?: string;
  mode?: UserDataMode;
  platform?: NodeJS.Platform;
  /**
   * Enables OS kernel exclusive file locking (`O_EXLOCK | O_NONBLOCK` on macOS).
   * Defaults to `true` on `darwin` when locking for the real current process without
   * a synthetic `isProcessAlive` / `inspectProcess` mock.
   */
  enableKernelLock?: boolean;
  isProcessAlive?: (pid: number) => boolean;
  inspectProcess?: (pid: number) => InspectedProcessInfo;
  corruptLockGraceMs?: number;
}

/**
 * Cross-process lock file (`<conductor-data>/instance.lock`) protecting `state.json` and
 * `worktrees/` even if Electron's `requestSingleInstanceLock()` is bypassed (e.g. `open -n`,
 * dev/prod pointing at the same directory, or updater relaunch overlap).
 *
 * Combines two independent layers against stale locks & post-reboot PID reuse:
 *  1. Kernel-level non-blocking exclusive `flock` (`O_EXLOCK | O_CLOEXEC`) on macOS, held for
 *     the lifetime of the Conductor main process and automatically released by the kernel on
 *     crash, `SIGKILL`, or OS reboot.
 *  2. Process identity verification (`uid`, helper `--type=` exclusion, executable path match,
 *     and OS process start time vs `startedAt`) across macOS, Linux, and Windows — including
 *     backward-compatible recovery of legacy `instance.lock` files written without `kernelLock`.
 */
export class DataDirectoryLock {
  public readonly baseDir: string;
  public readonly lockPath: string;
  public readonly instanceId: string;
  private readonly normLockKey: string;
  private readonly pid: number;
  private readonly uid?: number;
  private readonly isPackaged: boolean;
  private readonly execPath: string;
  private readonly appVersion?: string;
  private readonly mode?: UserDataMode;
  private readonly platform: NodeJS.Platform;
  private readonly enableKernelLock: boolean;
  private readonly inspectProcessFn: (pid: number) => InspectedProcessInfo;
  private readonly corruptLockGraceMs: number;
  private acquired = false;
  private lockFd: number | null = null;
  private metadata: InstanceLockMetadata | null = null;

  constructor(baseDir: string, options: DataDirectoryLockOptions = {}) {
    const platform = options.platform ?? process.platform;
    this.platform = platform;
    this.baseDir = baseDir;
    this.lockPath = path.join(baseDir, "instance.lock");
    this.normLockKey = normalizePathForCompare(path.resolve(this.lockPath), platform);
    this.pid = options.pid ?? process.pid;
    this.uid =
      options.uid ?? (typeof process.getuid === "function" ? process.getuid() : undefined);
    this.instanceId = options.instanceId ?? crypto.randomUUID();
    this.isPackaged = options.isPackaged ?? false;
    this.execPath = options.execPath ?? process.execPath;
    this.appVersion = options.appVersion;
    this.mode = options.mode;
    const isRealCurrentProcess =
      (options.pid === undefined || options.pid === process.pid) &&
      options.isProcessAlive === undefined &&
      options.inspectProcess === undefined;
    this.enableKernelLock =
      options.enableKernelLock ?? (platform === "darwin" && isRealCurrentProcess);

    if (options.inspectProcess) {
      this.inspectProcessFn = options.inspectProcess;
    } else if (options.isProcessAlive) {
      const aliveFn = options.isProcessAlive;
      this.inspectProcessFn = (targetPid) => ({ alive: aliveFn(targetPid) });
    } else {
      this.inspectProcessFn = (targetPid) => defaultInspectProcess(targetPid, { platform });
    }

    this.corruptLockGraceMs = Math.max(0, options.corruptLockGraceMs ?? 2_000);
  }

  public isAcquired(): boolean {
    return this.acquired;
  }

  public readOwner(): InstanceLockMetadata | null {
    try {
      const raw = fs.readFileSync(this.lockPath, "utf8");
      return parseInstanceLockMetadata(raw);
    } catch {
      return null;
    }
  }

  private checkExistingOwner(existing: InstanceLockMetadata): LockOwnerEvaluation {
    if (existing.pid === this.pid) {
      const inProc = activeInProcessLocks.get(this.normLockKey);
      if (inProc && inProc.instanceId === existing.instanceId && inProc.pid === existing.pid) {
        return { active: true };
      }
      if (this.pid === process.pid) {
        return { active: false, reason: "self_pid_reused" };
      }
    }

    const procInfo = this.inspectProcessFn(existing.pid);
    return evaluateExistingLockOwner(existing, procInfo, {
      currentUid: this.uid,
      platform: this.platform,
    });
  }

  private markAcquired(metadata: InstanceLockMetadata, fd: number | null): void {
    this.acquired = true;
    this.lockFd = fd;
    this.metadata = metadata;
    activeInProcessLocks.set(this.normLockKey, {
      instanceId: this.instanceId,
      pid: this.pid,
    });
  }

  public acquire(options?: {
    retryMs?: number;
    retryIntervalMs?: number;
  }): DataDirectoryLockAcquireResult {
    if (this.acquired && this.metadata) {
      return {
        ok: true,
        lockPath: this.lockPath,
        metadata: this.metadata,
        reclaimedStale: false,
      };
    }

    fs.mkdirSync(this.baseDir, { recursive: true });
    const retryMs = Math.max(0, options?.retryMs ?? 0);
    const retryIntervalMs = Math.max(10, options?.retryIntervalMs ?? 50);
    const deadline = Date.now() + retryMs;
    let reclaimedStale = false;
    let reclaimedReason: StaleLockReason | undefined;
    let useKernelLock = this.enableKernelLock && this.platform === "darwin";

    const buildCandidate = (withKernelLock: boolean): InstanceLockMetadata => ({
      pid: this.pid,
      instanceId: this.instanceId,
      isPackaged: this.isPackaged,
      execPath: this.execPath,
      startedAt: new Date().toISOString(),
      ...(this.uid !== undefined ? { uid: this.uid } : {}),
      ...(withKernelLock ? { kernelLock: "darwin-exlock" as const } : {}),
      ...(this.appVersion ? { appVersion: this.appVersion } : {}),
      ...(this.mode ? { mode: this.mode } : {}),
    });

    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (useKernelLock) {
        const createFlags =
          fs.constants.O_CREAT |
          fs.constants.O_EXCL |
          fs.constants.O_RDWR |
          fs.constants.O_NONBLOCK |
          DARWIN_O_EXLOCK |
          DARWIN_O_CLOEXEC;
        try {
          const fd = fs.openSync(this.lockPath, createFlags, 0o600);
          const candidate = buildCandidate(true);
          try {
            writeInstanceLockMetadataToFd(fd, candidate);
          } catch (writeErr) {
            try {
              fs.unlinkSync(this.lockPath);
            } catch {
              // ignore
            }
            try {
              fs.closeSync(fd);
            } catch {
              // ignore
            }
            return {
              ok: false,
              lockPath: this.lockPath,
              existingOwner: null,
              reason: writeErr instanceof Error ? writeErr.message : String(writeErr),
            };
          }
          this.markAcquired(candidate, fd);
          return {
            ok: true,
            lockPath: this.lockPath,
            metadata: candidate,
            reclaimedStale,
            ...(reclaimedReason ? { reclaimedReason } : {}),
          };
        } catch (err) {
          const code = (err as NodeJS.ErrnoException | null)?.code;
          if (code === "ENOTSUP" || code === "EOPNOTSUPP" || code === "EINVAL") {
            // Filesystem does not support BSD flock (`O_EXLOCK`); fall back to standard path
            useKernelLock = false;
            continue;
          }
          if (code !== "EEXIST") {
            return {
              ok: false,
              lockPath: this.lockPath,
              existingOwner: null,
              reason: err instanceof Error ? err.message : String(err),
            };
          }
        }

        // `instance.lock` exists: probe non-blocking `O_EXLOCK` to check whether the kernel lock is held
        const probeFlags =
          fs.constants.O_RDWR |
          fs.constants.O_NONBLOCK |
          DARWIN_O_EXLOCK |
          DARWIN_O_CLOEXEC;
        let probeFd: number | null = null;
        try {
          probeFd = fs.openSync(this.lockPath, probeFlags);
        } catch (probeErr) {
          const probeCode = (probeErr as NodeJS.ErrnoException | null)?.code;
          if (probeCode === "ENOENT") {
            continue;
          }
          if (probeCode === "ENOTSUP" || probeCode === "EOPNOTSUPP" || probeCode === "EINVAL") {
            useKernelLock = false;
            continue;
          }
          if (probeCode === "EAGAIN" || probeCode === "EWOULDBLOCK") {
            const existing = this.readOwner();
            if (existing && existing.instanceId === this.instanceId && existing.pid === this.pid) {
              this.markAcquired(existing, null);
              return {
                ok: true,
                lockPath: this.lockPath,
                metadata: existing,
                reclaimedStale,
                ...(reclaimedReason ? { reclaimedReason } : {}),
              };
            }
            if (Date.now() < deadline) {
              sleepSync(Math.min(retryIntervalMs, Math.max(10, deadline - Date.now())));
              continue;
            }
            const latestOwner = this.readOwner();
            return {
              ok: false,
              lockPath: this.lockPath,
              existingOwner: latestOwner,
              reason: latestOwner
                ? `Another Conductor process (PID ${latestOwner.pid}) is already using ${this.baseDir}`
                : `Lock file ${this.lockPath} is currently held by another running Conductor process`,
            };
          }
          return {
            ok: false,
            lockPath: this.lockPath,
            existingOwner: this.readOwner(),
            reason: probeErr instanceof Error ? probeErr.message : String(probeErr),
          };
        }

        // We acquired `O_EXLOCK` on `probeFd`! Ensure `probeFd` is always closed unless transferred.
        let transferredFd = false;
        try {
          let fdStat: fs.Stats;
          let pathStat: fs.Stats;
          try {
            fdStat = fs.fstatSync(probeFd);
            pathStat = fs.statSync(this.lockPath);
          } catch {
            continue;
          }
          if (fdStat.ino !== pathStat.ino || fdStat.dev !== pathStat.dev || fdStat.nlink === 0) {
            continue;
          }

          const existing = readInstanceLockMetadataFromFd(probeFd);
          if (existing) {
            if (existing.instanceId === this.instanceId && existing.pid === this.pid) {
              transferredFd = true;
              this.markAcquired(existing, probeFd);
              return {
                ok: true,
                lockPath: this.lockPath,
                metadata: existing,
                reclaimedStale,
                ...(reclaimedReason ? { reclaimedReason } : {}),
              };
            }

            // If previous owner wrote `kernelLock: "darwin-exlock"`, acquiring `O_EXLOCK` proves
            // in the kernel that the previous process has exited (even if its PID was reused).
            // For legacy lock files without `kernelLock`, verify the live OS process identity.
            const ownerEval: LockOwnerEvaluation =
              existing.kernelLock === "darwin-exlock"
                ? { active: false, reason: "kernel_lock_unheld" }
                : this.checkExistingOwner(existing);

            if (!ownerEval.active) {
              const candidate = buildCandidate(true);
              writeInstanceLockMetadataToFd(probeFd, candidate);
              transferredFd = true;
              this.markAcquired(candidate, probeFd);
              return {
                ok: true,
                lockPath: this.lockPath,
                metadata: candidate,
                reclaimedStale: true,
                reclaimedReason: ownerEval.reason,
              };
            }

            if (Date.now() < deadline) {
              // Release probeFd before sleeping so the legacy owner stays untouched
              fs.closeSync(probeFd);
              transferredFd = true;
              sleepSync(Math.min(retryIntervalMs, Math.max(10, deadline - Date.now())));
              continue;
            }

            return {
              ok: false,
              lockPath: this.lockPath,
              existingOwner: existing,
              reason: `Another Conductor process (PID ${existing.pid}) is already using ${this.baseDir}`,
            };
          }

          // Corrupt or empty lock file while `O_EXLOCK` is unheld
          const ageMs = Date.now() - fdStat.mtimeMs;
          if (ageMs >= this.corruptLockGraceMs) {
            const candidate = buildCandidate(true);
            writeInstanceLockMetadataToFd(probeFd, candidate);
            transferredFd = true;
            this.markAcquired(candidate, probeFd);
            return {
              ok: true,
              lockPath: this.lockPath,
              metadata: candidate,
              reclaimedStale: true,
              reclaimedReason: "corrupt_lock_expired",
            };
          }

          if (Date.now() < deadline) {
            fs.closeSync(probeFd);
            transferredFd = true;
            sleepSync(Math.min(retryIntervalMs, Math.max(10, deadline - Date.now())));
            continue;
          }

          return {
            ok: false,
            lockPath: this.lockPath,
            existingOwner: null,
            reason: `Lock file ${this.lockPath} is currently held by another starting process`,
          };
        } finally {
          if (!transferredFd) {
            try {
              fs.closeSync(probeFd);
            } catch {
              // ignore
            }
          }
        }
      }

      // Standard atomic `wx` path (Linux, Windows, non-flock filesystems, or simulated-PID tests)
      const candidate = buildCandidate(false);
      try {
        const fd = fs.openSync(this.lockPath, "wx", 0o600);
        try {
          fs.writeFileSync(fd, `${JSON.stringify(candidate, null, 2)}\n`, "utf8");
          try {
            fs.fsyncSync(fd);
          } catch {
            // best-effort fsync
          }
        } finally {
          fs.closeSync(fd);
        }
        this.markAcquired(candidate, null);
        return {
          ok: true,
          lockPath: this.lockPath,
          metadata: candidate,
          reclaimedStale,
          ...(reclaimedReason ? { reclaimedReason } : {}),
        };
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (code !== "EEXIST") {
          return {
            ok: false,
            lockPath: this.lockPath,
            existingOwner: null,
            reason: err instanceof Error ? err.message : String(err),
          };
        }

        const existing = this.readOwner();
        if (existing) {
          if (existing.instanceId === this.instanceId && existing.pid === this.pid) {
            this.markAcquired(existing, null);
            return {
              ok: true,
              lockPath: this.lockPath,
              metadata: existing,
              reclaimedStale,
              ...(reclaimedReason ? { reclaimedReason } : {}),
            };
          }

          const ownerEval = this.checkExistingOwner(existing);
          if (!ownerEval.active) {
            try {
              fs.unlinkSync(this.lockPath);
              reclaimedStale = true;
              reclaimedReason = ownerEval.reason;
            } catch {
              // another process may have already unlinked/reclaimed it
            }
            continue;
          }

          if (Date.now() < deadline) {
            sleepSync(Math.min(retryIntervalMs, Math.max(10, deadline - Date.now())));
            continue;
          }

          return {
            ok: false,
            lockPath: this.lockPath,
            existingOwner: existing,
            reason: `Another Conductor process (PID ${existing.pid}) is already using ${this.baseDir}`,
          };
        }

        // Unreadable or empty lock file (e.g. writer crashed mid-write or is currently flushing)
        let shouldReclaimCorrupt = false;
        try {
          const stat = fs.statSync(this.lockPath);
          const ageMs = Date.now() - stat.mtimeMs;
          if (ageMs >= this.corruptLockGraceMs) {
            shouldReclaimCorrupt = true;
          }
        } catch {
          // Lock disappeared between EEXIST and statSync; retry immediately
          continue;
        }

        if (shouldReclaimCorrupt) {
          try {
            fs.unlinkSync(this.lockPath);
            reclaimedStale = true;
            reclaimedReason = "corrupt_lock_expired";
          } catch {
            // ignore race
          }
          continue;
        }

        if (Date.now() < deadline) {
          sleepSync(Math.min(retryIntervalMs, Math.max(10, deadline - Date.now())));
          continue;
        }

        return {
          ok: false,
          lockPath: this.lockPath,
          existingOwner: null,
          reason: `Lock file ${this.lockPath} is currently held by another starting process`,
        };
      }
    }

    return {
      ok: false,
      lockPath: this.lockPath,
      existingOwner: this.readOwner(),
      reason: `Timed out acquiring data directory lock at ${this.lockPath}`,
    };
  }

  public release(): void {
    if (!this.acquired) return;
    this.acquired = false;
    const fd = this.lockFd;
    this.lockFd = null;

    const currentInProc = activeInProcessLocks.get(this.normLockKey);
    if (currentInProc && currentInProc.instanceId === this.instanceId) {
      activeInProcessLocks.delete(this.normLockKey);
    }

    try {
      if (fd !== null) {
        // Unlink while still holding `O_EXLOCK` on `fd` after verifying the path points to our inode
        try {
          const fdStat = fs.fstatSync(fd);
          const pathStat = fs.statSync(this.lockPath);
          if (fdStat.ino === pathStat.ino && fdStat.dev === pathStat.dev) {
            fs.unlinkSync(this.lockPath);
          }
        } catch {
          // ignore if already removed
        }
      } else {
        const current = this.readOwner();
        if (current && current.instanceId === this.instanceId && current.pid === this.pid) {
          fs.unlinkSync(this.lockPath);
        }
      }
    } catch {
      // ignore cleanup errors
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // ignore close errors
        }
      }
    }
  }
}

export function formatDataDirectoryLockConflictMessage(
  baseDir: string,
  owner: InstanceLockMetadata | null,
): string {
  const ownerSummary = owner
    ? `PID ${owner.pid}${owner.execPath ? ` (${owner.execPath})` : ""}${owner.startedAt ? ` / 起動時刻: ${owner.startedAt}` : ""}`
    : "別の実行中プロセス";
  return [
    `別の Conductor プロセスが同じデータディレクトリを使用中です。`,
    `競合プロセス: ${ownerSummary}`,
    `データディレクトリ: ${baseDir}`,
    ``,
    `state.json の競合や履歴の上書きを防ぐため、このプロセスの起動を中止します。`,
    `既存の Conductor ウィンドウを使用するか、既存プロセスを終了してから再起動してください。`,
  ].join("\n");
}
