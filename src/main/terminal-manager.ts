import { spawn as spawnChildProcess, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import {
  clampTerminalDimensions,
  formatShellDisplayName,
  type TerminalBackendKind,
  type TerminalCloseResult,
  type TerminalCreateOptions,
  type TerminalCreateResult,
  type TerminalDataEvent,
  type TerminalExitEvent,
  type TerminalResizeResult,
  type TerminalSessionInfo,
  type TerminalWriteResult,
} from "../shared/terminal.js";
import { isExecutableFile, terminateProcessTree } from "./platform.js";
import { canonicalDirectory, enrichedEnvironment } from "./shell-env.js";

export interface NodePtyDisposable {
  dispose(): void;
}

export interface NodePtyProcessLike {
  pid: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  onData(listener: (data: string) => void): NodePtyDisposable;
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): NodePtyDisposable;
}

export interface NodePtyModuleLike {
  spawn(
    file: string,
    args: string[] | string,
    options: {
      name?: string;
      cols?: number;
      rows?: number;
      cwd?: string;
      env?: Record<string, string>;
      useConpty?: boolean;
      useConptyDll?: boolean;
    },
  ): NodePtyProcessLike;
}

export interface PtyHandle {
  backend: TerminalBackendKind;
  pid: number | null;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  onData(listener: (data: string) => void): void;
  onExit(listener: (exitCode: number | null, signal?: number | null) => void): void;
}

export interface TerminalSpawnRequest {
  shell: string;
  args: string[];
  cwd: string;
  cols: number;
  rows: number;
  env: Record<string, string>;
}

export const DEFAULT_TERMINAL_OUTPUT_BATCH_MS = 16;
export const DEFAULT_TERMINAL_OUTPUT_BATCH_MAX_CHARS = 32_768;

export interface TerminalManagerOptions {
  onData: (event: TerminalDataEvent) => void;
  onExit: (event: TerminalExitEvent) => void;
  defaultCwd?: string;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  loadNodePty?: () => NodePtyModuleLike | null;
  spawnPythonPty?: (req: TerminalSpawnRequest) => PtyHandle | null;
  spawnPipeShell?: (req: TerminalSpawnRequest) => PtyHandle;
  outputBatchWindowMs?: number;
  outputBatchMaxChars?: number;
}

const PYTHON_PTY_BRIDGE_SCRIPT = `
import errno, fcntl, os, pty, select, signal, struct, sys, termios

def set_winsize(fd, rows, cols):
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
    except Exception:
        pass

def write_all(fd, data):
    view = memoryview(data)
    written = 0
    total = len(view)
    while written < total:
        try:
            n = os.write(fd, view[written:])
            if n <= 0:
                return False
            written += n
        except InterruptedError:
            continue
        except OSError:
            return False
    return True

cols = max(2, int(sys.argv[1]))
rows = max(1, int(sys.argv[2]))
shell = sys.argv[3]
args = sys.argv[4:]

master_fd, slave_fd = pty.openpty()
set_winsize(slave_fd, rows, cols)

pid = os.fork()
if pid == 0:
    os.setsid()
    try:
        fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
    except Exception:
        pass
    os.dup2(slave_fd, 0)
    os.dup2(slave_fd, 1)
    os.dup2(slave_fd, 2)
    os.close(master_fd)
    if slave_fd > 2:
        os.close(slave_fd)
    try:
        os.close(3)
    except Exception:
        pass
    try:
        os.execv(shell, [shell] + args)
    except OSError as e:
        try:
            os.write(2, f"Failed to exec {shell}: {e}\\r\\n".encode("utf-8", "ignore"))
        except Exception:
            pass
        os._exit(127)

os.close(slave_fd)
stdin_open = True
ctrl_open = True
ctrl_buf = b""
stdin_fd = 0
stdout_fd = 1
ctrl_fd = 3

try:
    while True:
        watch = [master_fd]
        if stdin_open:
            watch.append(stdin_fd)
        if ctrl_open:
            watch.append(ctrl_fd)
        try:
            ready, _, _ = select.select(watch, [], [], 0.2)
        except InterruptedError:
            continue
        except (OSError, ValueError):
            break

        if master_fd in ready:
            try:
                chunk = os.read(master_fd, 4096)
            except OSError as e:
                if e.errno in (errno.EIO, errno.EBADF):
                    break
                raise
            if not chunk:
                break
            if not write_all(stdout_fd, chunk):
                break

        if stdin_open and stdin_fd in ready:
            try:
                data = os.read(stdin_fd, 4096)
            except OSError:
                data = b""
            if not data:
                stdin_open = False
                try:
                    os.killpg(pid, signal.SIGHUP)
                except Exception:
                    pass
                break
            if not write_all(master_fd, data):
                break

        if ctrl_open and ctrl_fd in ready:
            try:
                cdata = os.read(ctrl_fd, 1024)
            except OSError:
                cdata = b""
            if not cdata:
                ctrl_open = False
            else:
                ctrl_buf += cdata
                while b"\\n" in ctrl_buf:
                    line, ctrl_buf = ctrl_buf.split(b"\\n", 1)
                    parts = line.decode("utf-8", "ignore").strip().split()
                    if len(parts) == 3 and parts[0] == "R":
                        try:
                            r = max(1, int(parts[1]))
                            c = max(2, int(parts[2]))
                            set_winsize(master_fd, r, c)
                            try:
                                os.killpg(pid, signal.SIGWINCH)
                            except Exception:
                                pass
                        except Exception:
                            pass

        try:
            wpid, status = os.waitpid(pid, os.WNOHANG)
            if wpid == pid:
                while True:
                    r2, _, _ = select.select([master_fd], [], [], 0.02)
                    if not r2:
                        break
                    try:
                        rem = os.read(master_fd, 4096)
                        if not rem:
                            break
                        if not write_all(stdout_fd, rem):
                            break
                    except OSError:
                        break
                code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else (status >> 8)
                sys.exit(code if code >= 0 else 128 + abs(code))
        except ChildProcessError:
            sys.exit(0)
finally:
    try:
        os.close(master_fd)
    except Exception:
        pass
    try:
        os.killpg(pid, signal.SIGHUP)
    except Exception:
        pass
    try:
        _, status = os.waitpid(pid, 0)
        code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else (status >> 8)
        sys.exit(code if code >= 0 else 128 + abs(code))
    except Exception:
        sys.exit(0)
`;

function getModuleRequire(): NodeRequire {
  if (typeof require === "function") {
    return require;
  }
  return createRequire(import.meta.url);
}

export function resolveDefaultShell(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  checkExecutable?: (filePath: string) => boolean,
): { shell: string; args: string[] } {
  const isExec = checkExecutable ?? ((filePath: string) => isExecutableFile(filePath, platform));

  if (platform === "win32") {
    const sysRoot = env.SystemRoot || env.WINDIR || "C:\\Windows";
    const programFiles = env.ProgramFiles?.trim() || "C:\\Program Files";
    const programFilesX86 = env["ProgramFiles(x86)"]?.trim() || "C:\\Program Files (x86)";
    const winShellCandidates = [
      path.win32.join(programFiles, "PowerShell", "7", "pwsh.exe"),
      path.win32.join(programFilesX86, "PowerShell", "7", "pwsh.exe"),
      path.win32.join(sysRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ];
    for (const candidate of winShellCandidates) {
      if (isExec(candidate)) {
        return { shell: candidate, args: [] };
      }
    }
    const comspec = env.COMSPEC?.trim();
    if (comspec) {
      return { shell: comspec, args: [] };
    }
    const cmdExe = path.win32.join(sysRoot, "System32", "cmd.exe");
    if (isExec(cmdExe)) {
      return { shell: cmdExe, args: [] };
    }
    return { shell: "powershell.exe", args: [] };
  }

  const envShell = env.SHELL?.trim();
  const candidates = [
    ...(envShell ? [envShell] : []),
    "/bin/zsh",
    "/bin/bash",
    "/usr/bin/zsh",
    "/usr/bin/bash",
    "/bin/sh",
  ];

  let resolved = "/bin/sh";
  for (const candidate of candidates) {
    if (isExec(candidate)) {
      resolved = candidate;
      break;
    }
  }

  const base = formatShellDisplayName(resolved).toLowerCase();
  const args = base === "zsh" || base === "bash" || base === "fish" ? ["-l"] : [];
  return { shell: resolved, args };
}

export function resolveTerminalCwd(
  requestedCwd?: string | null,
  fallbackCwd?: string | null,
): string {
  for (const candidate of [requestedCwd, fallbackCwd]) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      const resolved = canonicalDirectory(candidate.trim());
      if (resolved) return resolved;
    }
  }

  try {
    const home = os.homedir();
    if (home && fs.existsSync(home) && fs.statSync(home).isDirectory()) {
      return home;
    }
  } catch {
    // ignore
  }
  return process.cwd();
}

export function buildTerminalEnvironment(
  platform: NodeJS.Platform = process.platform,
  baseEnv?: NodeJS.ProcessEnv,
): Record<string, string> {
  const sourceEnv: NodeJS.ProcessEnv =
    baseEnv ?? enrichedEnvironment({}, { platform });

  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value === undefined) continue;
    if (key === "ELECTRON_RUN_AS_NODE") continue;
    result[key] = value;
  }

  result.TERM = "xterm-256color";
  result.COLORTERM = "truecolor";
  result.TERM_PROGRAM = "Conductor";
  return result;
}

/**
 * Ensures `node-pty`'s `spawn-helper` binary has executable permissions on POSIX.
 * pnpm / tarball extraction on macOS can leave `prebuilds/<platform>-<arch>/spawn-helper`
 * with mode 0644, causing `Error: posix_spawnp failed.` at runtime.
 */
export function ensureNodePtySpawnHelperExecutable(
  requireFn: NodeRequire = getModuleRequire(),
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): void {
  if (platform === "win32") return;
  try {
    const pkgJsonPath = requireFn.resolve("node-pty/package.json");
    const pkgDir = path.dirname(pkgJsonPath);
    const candidates = [
      path.join(pkgDir, "prebuilds", `${platform}-${arch}`, "spawn-helper"),
      path.join(pkgDir, "build", "Release", "spawn-helper"),
      path.join(pkgDir, "build", "Debug", "spawn-helper"),
    ];
    for (const helperPath of candidates) {
      try {
        const stat = fs.statSync(helperPath);
        if (stat.isFile() && (stat.mode & 0o111) === 0) {
          fs.chmodSync(helperPath, stat.mode | 0o755);
        }
      } catch {
        // candidate doesn't exist or isn't writable
      }
    }
  } catch {
    // node-pty not resolvable; caller will handle fallback
  }
}

function defaultLoadNodePty(): NodePtyModuleLike | null {
  try {
    const req = getModuleRequire();
    ensureNodePtySpawnHelperExecutable(req);
    const mod = req("node-pty") as NodePtyModuleLike;
    if (mod && typeof mod.spawn === "function") {
      return mod;
    }
    return null;
  } catch {
    return null;
  }
}

function createNodePtyHandle(
  mod: NodePtyModuleLike,
  req: TerminalSpawnRequest,
  platform: NodeJS.Platform = process.platform,
): PtyHandle {
  const baseSpawnOpts = {
    name: "xterm-256color",
    cols: req.cols,
    rows: req.rows,
    cwd: req.cwd,
    env: req.env,
  };

  let proc: NodePtyProcessLike;
  if (platform === "win32") {
    try {
      // Prefer Windows ConPTY (Windows 10 1809+ / Windows 11); fall back to WinPTY if unavailable
      proc = mod.spawn(req.shell, req.args, {
        ...baseSpawnOpts,
        useConpty: true,
      });
    } catch {
      proc = mod.spawn(req.shell, req.args, {
        ...baseSpawnOpts,
        useConpty: false,
      });
    }
  } else {
    proc = mod.spawn(req.shell, req.args, baseSpawnOpts);
  }

  let dataDisposer: NodePtyDisposable | null = null;
  let exitDisposer: NodePtyDisposable | null = null;

  return {
    backend: "node-pty",
    pid: typeof proc.pid === "number" ? proc.pid : null,
    write: (data: string) => {
      proc.write(data);
    },
    resize: (cols: number, rows: number) => {
      proc.resize(cols, rows);
    },
    kill: () => {
      dataDisposer?.dispose();
      exitDisposer?.dispose();
      dataDisposer = null;
      exitDisposer = null;
      try {
        proc.kill();
      } catch {
        // ignore if already exited
      }
      if (platform === "win32" && typeof proc.pid === "number" && proc.pid > 0) {
        terminateProcessTree(proc.pid, { platform: "win32" });
      }
    },
    onData: (listener) => {
      dataDisposer?.dispose();
      dataDisposer = proc.onData(listener);
    },
    onExit: (listener) => {
      exitDisposer?.dispose();
      exitDisposer = proc.onExit(({ exitCode, signal }) => {
        listener(exitCode ?? null, signal ?? null);
      });
    },
  };
}

export function resolvePython3Executable(
  env: Record<string, string> = process.env as Record<string, string>,
  checkExecutable: (filePath: string) => boolean = isExecutableFile,
): string | null {
  // Prefer Homebrew / local installs before macOS /usr/bin/python3 (which may be an uninitialized CLT stub)
  const candidates = [
    "/opt/homebrew/bin/python3",
    "/usr/local/bin/python3",
    "/usr/bin/python3",
  ];
  const pathEnv = env.PATH ?? "";
  for (const dir of pathEnv.split(path.delimiter)) {
    const trimmed = dir.trim();
    if (!trimmed) continue;
    const candidate = path.join(trimmed, "python3");
    if (!candidates.includes(candidate)) {
      candidates.push(candidate);
    }
  }
  for (const candidate of candidates) {
    if (checkExecutable(candidate)) {
      return candidate;
    }
  }
  return null;
}

function defaultSpawnPythonPty(req: TerminalSpawnRequest): PtyHandle | null {
  if (process.platform === "win32") return null;
  const pythonBin = resolvePython3Executable(req.env);
  if (!pythonBin) return null;

  let child: ChildProcess;
  try {
    child = spawnChildProcess(
      pythonBin,
      ["-u", "-c", PYTHON_PTY_BRIDGE_SCRIPT, String(req.cols), String(req.rows), req.shell, ...req.args],
      {
        cwd: req.cwd,
        env: req.env,
        stdio: ["pipe", "pipe", "pipe", "pipe"],
      },
    );
  } catch {
    return null;
  }

  const ctrlStream = child.stdio[3] as Writable | null;
  const stdoutDecoder = new StringDecoder("utf8");
  const stderrDecoder = new StringDecoder("utf8");
  let dataListener: ((data: string) => void) | null = null;
  let exitListener: ((exitCode: number | null, signal?: number | null) => void) | null = null;
  let exited = false;

  // Prevent unhandled EPIPE errors if stdin/ctrl writes race with shell exit
  child.stdin?.on("error", () => {});
  ctrlStream?.on("error", () => {});

  const emitExit = (code: number | null) => {
    if (exited) return;
    exited = true;
    const remOut = stdoutDecoder.end();
    if (remOut) dataListener?.(remOut);
    const remErr = stderrDecoder.end();
    if (remErr) dataListener?.(remErr);
    exitListener?.(code, null);
  };

  child.stdout?.on("data", (chunk: Buffer) => {
    const text = stdoutDecoder.write(chunk);
    if (text) dataListener?.(text);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    const text = stderrDecoder.write(chunk);
    if (text) dataListener?.(text);
  });
  child.on("error", (err) => {
    dataListener?.(`\r\n${err.message}\r\n`);
    emitExit(1);
  });
  child.on("exit", (code) => {
    emitExit(code);
  });

  return {
    backend: "python-pty",
    pid: child.pid ?? null,
    write: (data: string) => {
      if (child.stdin && !child.stdin.destroyed && child.stdin.writable) {
        child.stdin.write(data);
      }
    },
    resize: (cols: number, rows: number) => {
      if (ctrlStream && !ctrlStream.destroyed && ctrlStream.writable) {
        ctrlStream.write(`R ${rows} ${cols}\n`);
      }
    },
    kill: () => {
      try {
        ctrlStream?.end();
      } catch {
        // ignore
      }
      try {
        child.kill("SIGHUP");
      } catch {
        // ignore
      }
      setTimeout(() => {
        if (!exited) {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
        }
      }, 300).unref();
    },
    onData: (listener) => {
      dataListener = listener;
    },
    onExit: (listener) => {
      exitListener = listener;
    },
  };
}

function defaultSpawnPipeShell(req: TerminalSpawnRequest): PtyHandle {
  const pipeArgs =
    process.platform === "win32"
      ? req.args
      : req.args.includes("-i")
        ? req.args
        : [...req.args, "-i"];

  const child = spawnChildProcess(req.shell, pipeArgs, {
    cwd: req.cwd,
    env: req.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });

  const stdoutDecoder = new StringDecoder("utf8");
  const stderrDecoder = new StringDecoder("utf8");
  let dataListener: ((data: string) => void) | null = null;
  let exitListener: ((exitCode: number | null, signal?: number | null) => void) | null = null;
  let exited = false;

  child.stdin?.on("error", () => {});

  const emitExit = (code: number | null) => {
    if (exited) return;
    exited = true;
    const remOut = stdoutDecoder.end();
    if (remOut) dataListener?.(remOut);
    const remErr = stderrDecoder.end();
    if (remErr) dataListener?.(remErr);
    exitListener?.(code, null);
  };

  child.stdout?.on("data", (chunk: Buffer) => {
    const text = stdoutDecoder.write(chunk);
    if (text) dataListener?.(text);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    const text = stderrDecoder.write(chunk);
    if (text) dataListener?.(text);
  });
  child.on("error", (err) => {
    dataListener?.(`\r\n${err.message}\r\n`);
    emitExit(1);
  });
  child.on("exit", (code) => {
    emitExit(code);
  });

  return {
    backend: "pipe",
    pid: child.pid ?? null,
    write: (data: string) => {
      if (child.stdin && !child.stdin.destroyed && child.stdin.writable) {
        child.stdin.write(data);
      }
    },
    resize: () => {
      // Pipe fallback does not support PTY window size ioctl
    },
    kill: () => {
      terminateProcessTree(child, {
        initialSignal: "SIGTERM",
        forceAfterMs: 300,
        isExited: () => exited,
      });
    },
    onData: (listener) => {
      dataListener = listener;
    },
    onExit: (listener) => {
      exitListener = listener;
    },
  };
}

interface ManagedTerminalSession {
  info: TerminalSessionInfo;
  handle: PtyHandle;
  closed: boolean;
  pendingOutputChunks: string[];
  pendingOutputChars: number;
  outputFlushTimer: ReturnType<typeof setTimeout> | null;
}

export class TerminalManager {
  private readonly sessions = new Map<string, ManagedTerminalSession>();
  private readonly onDataCallback: (event: TerminalDataEvent) => void;
  private readonly onExitCallback: (event: TerminalExitEvent) => void;
  private readonly defaultCwd?: string;
  private readonly platform: NodeJS.Platform;
  private readonly envOverride?: NodeJS.ProcessEnv;
  private readonly loadNodePty: () => NodePtyModuleLike | null;
  private readonly spawnPythonPty: (req: TerminalSpawnRequest) => PtyHandle | null;
  private readonly spawnPipeShell: (req: TerminalSpawnRequest) => PtyHandle;
  private readonly outputBatchWindowMs: number;
  private readonly outputBatchMaxChars: number;

  constructor(options: TerminalManagerOptions) {
    this.onDataCallback = options.onData;
    this.onExitCallback = options.onExit;
    this.defaultCwd = options.defaultCwd;
    this.platform = options.platform ?? process.platform;
    this.envOverride = options.env;
    this.loadNodePty = options.loadNodePty ?? defaultLoadNodePty;
    this.spawnPythonPty = options.spawnPythonPty ?? defaultSpawnPythonPty;
    this.spawnPipeShell = options.spawnPipeShell ?? defaultSpawnPipeShell;
    const hasCustomBackend =
      options.loadNodePty !== undefined ||
      options.spawnPythonPty !== undefined ||
      options.spawnPipeShell !== undefined;
    this.outputBatchWindowMs =
      options.outputBatchWindowMs !== undefined
        ? Math.max(0, options.outputBatchWindowMs)
        : hasCustomBackend
          ? 0
          : DEFAULT_TERMINAL_OUTPUT_BATCH_MS;
    this.outputBatchMaxChars = Math.max(
      1,
      options.outputBatchMaxChars ?? DEFAULT_TERMINAL_OUTPUT_BATCH_MAX_CHARS,
    );
  }

  private clearOutputFlushTimer(managed: ManagedTerminalSession): void {
    if (managed.outputFlushTimer) {
      clearTimeout(managed.outputFlushTimer);
      managed.outputFlushTimer = null;
    }
  }

  private flushSessionOutput(managed: ManagedTerminalSession): void {
    this.clearOutputFlushTimer(managed);
    if (managed.pendingOutputChunks.length === 0) return;
    const data =
      managed.pendingOutputChunks.length === 1
        ? managed.pendingOutputChunks[0]!
        : managed.pendingOutputChunks.join("");
    managed.pendingOutputChunks = [];
    managed.pendingOutputChars = 0;
    this.onDataCallback({ sessionId: managed.info.id, data });
  }

  private enqueueSessionOutput(managed: ManagedTerminalSession, data: string): void {
    if (managed.closed || !data) return;
    if (this.outputBatchWindowMs <= 0) {
      this.onDataCallback({ sessionId: managed.info.id, data });
      return;
    }
    managed.pendingOutputChunks.push(data);
    managed.pendingOutputChars += data.length;
    if (managed.pendingOutputChars >= this.outputBatchMaxChars) {
      this.flushSessionOutput(managed);
      return;
    }
    if (!managed.outputFlushTimer) {
      managed.outputFlushTimer = setTimeout(() => {
        managed.outputFlushTimer = null;
        if (managed.closed) {
          managed.pendingOutputChunks = [];
          managed.pendingOutputChars = 0;
          return;
        }
        this.flushSessionOutput(managed);
      }, this.outputBatchWindowMs);
      managed.outputFlushTimer.unref?.();
    }
  }

  create(options: TerminalCreateOptions = {}): TerminalCreateResult {
    const id = options.id?.trim() || `term-${crypto.randomUUID()}`;

    // Replace any stale session sharing the same ID cleanly
    if (this.sessions.has(id)) {
      this.close(id);
    }

    const { cols, rows } = clampTerminalDimensions(options.cols, options.rows);
    const cwd = resolveTerminalCwd(options.cwd, this.defaultCwd);
    const env = buildTerminalEnvironment(this.platform, this.envOverride);
    const { shell, args } = resolveDefaultShell(this.platform, env);
    const req: TerminalSpawnRequest = { shell, args, cwd, cols, rows, env };

    let handle: PtyHandle | null = null;
    const errors: string[] = [];

    // 1. Primary backend: node-pty native PTY
    try {
      const nodePty = this.loadNodePty();
      if (nodePty) {
        handle = createNodePtyHandle(nodePty, req, this.platform);
      }
    } catch (err) {
      errors.push(`node-pty: ${err instanceof Error ? err.message : String(err)}`);
    }

    // 2. POSIX fallback: python3 stdlib PTY bridge (real PTY with colors & TIOCSWINSZ resize)
    if (!handle && this.platform !== "win32") {
      try {
        handle = this.spawnPythonPty(req);
      } catch (err) {
        errors.push(`python-pty: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 3. Universal last-resort fallback: child_process pipe shell
    if (!handle) {
      try {
        handle = this.spawnPipeShell(req);
      } catch (err) {
        errors.push(`pipe: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (!handle) {
      return {
        ok: false,
        error: errors.join(" | ") || "Failed to spawn terminal shell.",
      };
    }

    const info: TerminalSessionInfo = {
      id,
      shell,
      shellName: formatShellDisplayName(shell),
      cwd,
      pid: handle.pid,
      backend: handle.backend,
      cols,
      rows,
    };

    const managed: ManagedTerminalSession = {
      info,
      handle,
      closed: false,
      pendingOutputChunks: [],
      pendingOutputChars: 0,
      outputFlushTimer: null,
    };
    this.sessions.set(id, managed);

    handle.onData((data) => {
      this.enqueueSessionOutput(managed, data);
    });

    handle.onExit((exitCode, signal) => {
      if (managed.closed) return;
      this.flushSessionOutput(managed);
      managed.closed = true;
      this.clearOutputFlushTimer(managed);
      this.sessions.delete(id);
      this.onExitCallback({ sessionId: id, exitCode, signal: signal ?? null });
    });

    return { ok: true, session: info };
  }

  write(sessionId: string, data: string): TerminalWriteResult {
    const managed = this.sessions.get(sessionId);
    if (!managed || managed.closed) {
      return { ok: false, error: `Terminal session not found: ${sessionId}` };
    }
    try {
      managed.handle.write(data);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  resize(sessionId: string, cols: number, rows: number): TerminalResizeResult {
    const managed = this.sessions.get(sessionId);
    if (!managed || managed.closed) {
      return { ok: false, error: `Terminal session not found: ${sessionId}` };
    }
    const clamped = clampTerminalDimensions(cols, rows);
    try {
      managed.handle.resize(clamped.cols, clamped.rows);
      managed.info.cols = clamped.cols;
      managed.info.rows = clamped.rows;
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  close(sessionId: string): TerminalCloseResult {
    const managed = this.sessions.get(sessionId);
    if (!managed) {
      return { ok: false };
    }
    this.flushSessionOutput(managed);
    managed.closed = true;
    this.clearOutputFlushTimer(managed);
    this.sessions.delete(sessionId);
    try {
      managed.handle.kill();
    } catch {
      // ignore kill errors
    }
    return { ok: true };
  }

  disposeAll(): void {
    const ids = Array.from(this.sessions.keys());
    for (const id of ids) {
      this.close(id);
    }
  }

  getSessionIds(): string[] {
    return Array.from(this.sessions.keys());
  }

  hasSession(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }
}
