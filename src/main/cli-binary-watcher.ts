import fs from "node:fs";
import path from "node:path";
import type { AgentProvider } from "../shared/types.js";

export interface BinaryFingerprint {
  /** Path passed to / resolved for spawning (may be a symlink). */
  executablePath: string;
  /** Canonical real path after resolving symlinks (`fs.realpathSync`). */
  realPath: string;
  dev: number;
  ino: number;
  mtimeMs: number;
  size: number;
  capturedAtMs: number;
}

export type BinaryChangeReason =
  | "unchanged"
  | "untracked"
  | "path_changed"
  | "inode_changed"
  | "mtime_changed"
  | "unlinked";

export interface BinaryChangeCheckResult {
  changed: boolean;
  reason: BinaryChangeReason;
  previous: BinaryFingerprint | null;
  current: BinaryFingerprint | null;
  /** True when the previously recorded realPath no longer exists on disk (or its inode was replaced). */
  previousUnlinked: boolean;
}

export type BinaryChangeTrigger =
  | "before_turn"
  | "on_idle"
  | "watcher"
  | "periodic"
  | "focus";

export interface BinaryWatcherFsAdapter {
  statSync?: (filePath: string) => Pick<fs.Stats, "dev" | "ino" | "mtimeMs" | "size">;
  realpathSync?: (filePath: string) => string;
  existsSync?: (filePath: string) => boolean;
  watch?: (
    dirPath: string,
    listener: (eventType: string, filename: string | Buffer | null) => void,
  ) => { close(): void };
}

export interface CliBinaryTrackerOptions {
  label: string;
  provider: AgentProvider | string;
  resolveExecutable: () => string | null;
  resolveFreshExecutable?: () => string | null;
  fsAdapter?: BinaryWatcherFsAdapter;
  enableFsWatch?: boolean;
  watchDebounceMs?: number;
  now?: () => number;
}

export interface ManagedCliTarget {
  id: string;
  provider: AgentProvider;
  isConnected: () => boolean;
  isIdle: () => boolean;
  checkBinaryChanged: (options?: { bypassCache?: boolean }) => BinaryChangeCheckResult;
  onBinaryChanged?: (listener: (result: BinaryChangeCheckResult) => void) => () => void;
  onBinaryReplacedWhenIdle: (
    result: BinaryChangeCheckResult,
    trigger: BinaryChangeTrigger,
  ) => Promise<void>;
}

export interface CliBinaryLifecycleCoordinatorOptions {
  /** Periodic fallback poll interval in ms (default: 60_000; 0 disables periodic timer). */
  checkIntervalMs?: number;
  onLog?: (message: string) => void;
}

const DEFAULT_WATCH_DEBOUNCE_MS = 350;
const DEFAULT_PERIODIC_CHECK_INTERVAL_MS = 60_000;

function defaultStatSync(filePath: string): Pick<fs.Stats, "dev" | "ino" | "mtimeMs" | "size"> {
  return fs.statSync(filePath);
}

function defaultRealpathSync(filePath: string): string {
  return fs.realpathSync(filePath);
}

function defaultExistsSync(filePath: string): boolean {
  return fs.existsSync(filePath);
}

function defaultWatch(
  dirPath: string,
  listener: (eventType: string, filename: string | Buffer | null) => void,
): { close(): void } {
  const watcher = fs.watch(dirPath, { persistent: false }, listener);
  watcher.on("error", () => {
    // Ignore transient watcher errors (e.g., directory replaced during package upgrade)
  });
  return watcher;
}

/**
 * Resolves symlink realPath + `statSync` identity (`dev`, `ino`, `mtimeMs`, `size`)
 * for an agent CLI executable. Returns `null` when the path does not exist or cannot be stat'd
 * (for example, virtual mock paths in unit tests or temporarily unlinked binaries).
 */
export function captureBinaryFingerprint(
  executablePath: string | null | undefined,
  fsAdapter?: BinaryWatcherFsAdapter,
  now: () => number = Date.now,
): BinaryFingerprint | null {
  if (!executablePath || !executablePath.trim()) {
    return null;
  }
  const statFn = fsAdapter?.statSync ?? defaultStatSync;
  const realpathFn = fsAdapter?.realpathSync ?? defaultRealpathSync;

  let realPath: string;
  try {
    realPath = realpathFn(executablePath);
  } catch {
    // Fallback to stat'ing the raw path directly in case an intermediate directory blocks realpath
    realPath = executablePath;
  }

  try {
    const stat = statFn(realPath);
    return {
      executablePath,
      realPath,
      dev: Number(stat.dev),
      ino: Number(stat.ino),
      mtimeMs: Number(stat.mtimeMs),
      size: Number(stat.size),
      capturedAtMs: now(),
    };
  } catch {
    return null;
  }
}

export function compareBinaryFingerprints(
  previous: BinaryFingerprint | null,
  current: BinaryFingerprint | null,
  options?: { previousExists?: boolean },
): BinaryChangeCheckResult {
  if (!previous) {
    return {
      changed: false,
      reason: "untracked",
      previous: null,
      current,
      previousUnlinked: false,
    };
  }

  if (!current) {
    return {
      changed: true,
      reason: "unlinked",
      previous,
      current: null,
      previousUnlinked: true,
    };
  }

  if (previous.realPath !== current.realPath) {
    const previousUnlinked =
      options?.previousExists !== undefined ? !options.previousExists : false;
    return {
      changed: true,
      reason: "path_changed",
      previous,
      current,
      previousUnlinked,
    };
  }

  if (previous.dev !== current.dev || previous.ino !== current.ino) {
    return {
      changed: true,
      reason: "inode_changed",
      previous,
      current,
      previousUnlinked: true,
    };
  }

  if (previous.mtimeMs !== current.mtimeMs || previous.size !== current.size) {
    return {
      changed: true,
      reason: "mtime_changed",
      previous,
      current,
      previousUnlinked: false,
    };
  }

  return {
    changed: false,
    reason: "unchanged",
    previous,
    current,
    previousUnlinked: false,
  };
}

/**
 * Resolves an agent CLI executable and verifies it exists on disk.
 * If the cached resolution points to a missing/unlinked path (e.g. right after an auto-update
 * or versioned extension upgrade), immediately retries via `resolveFresh` to bypass any cache.
 */
export function resolveFreshVerifiedExecutable(options: {
  resolveCached: () => string | null;
  resolveFresh?: () => string | null;
  fsAdapter?: BinaryWatcherFsAdapter;
  now?: () => number;
}): {
  executablePath: string | null;
  fingerprint: BinaryFingerprint | null;
  refreshed: boolean;
} {
  const cachedPath = options.resolveCached();
  if (!cachedPath) {
    return { executablePath: null, fingerprint: null, refreshed: false };
  }
  const cachedFp = captureBinaryFingerprint(cachedPath, options.fsAdapter, options.now);
  if (cachedFp) {
    return { executablePath: cachedPath, fingerprint: cachedFp, refreshed: false };
  }

  if (options.resolveFresh) {
    const freshPath = options.resolveFresh();
    if (freshPath) {
      const freshFp = captureBinaryFingerprint(freshPath, options.fsAdapter, options.now);
      if (freshFp || freshPath !== cachedPath) {
        return { executablePath: freshPath, fingerprint: freshFp, refreshed: true };
      }
    }
  }

  return { executablePath: cachedPath, fingerprint: cachedFp, refreshed: false };
}

export function formatBinaryChangeSummary(
  label: string,
  result: BinaryChangeCheckResult,
): string {
  const prev = result.previous
    ? `${result.previous.realPath} (dev=${result.previous.dev}, ino=${result.previous.ino}, mtime=${Math.round(result.previous.mtimeMs)})`
    : "none";
  const curr = result.current
    ? `${result.current.realPath} (dev=${result.current.dev}, ino=${result.current.ino}, mtime=${Math.round(result.current.mtimeMs)})`
    : "missing";
  return `[${label}] binary ${result.reason}: ${prev} -> ${curr}`;
}

function makeChangeNotificationKey(result: BinaryChangeCheckResult): string {
  const curr = result.current;
  return `${result.reason}|${curr?.realPath ?? "null"}|${curr?.dev ?? ""}|${curr?.ino ?? ""}|${curr?.mtimeMs ?? ""}|${curr?.size ?? ""}`;
}

function filenameMatchesWatchedBinary(
  rawFilename: string | Buffer | null,
  targetBaseName: string,
): boolean {
  if (!rawFilename) return true;
  const name = typeof rawFilename === "string" ? rawFilename : rawFilename.toString("utf8");
  if (!name) return true;
  return name === targetBaseName || name.startsWith(`${targetBaseName}.`);
}

/**
 * Tracks the on-disk identity (`realPath`, `dev`, `ino`, `mtimeMs`, `size`) of a spawned
 * or reused agent CLI executable (`agy`, `codex`, `claude`, etc.) and detects background
 * self-updates / package upgrades via both explicit checks and optional `fs.watch`.
 */
export class CliBinaryTracker {
  public readonly label: string;
  public readonly provider: AgentProvider | string;
  private readonly resolveExecutable: () => string | null;
  private readonly resolveFreshExecutable?: () => string | null;
  private readonly fsAdapter?: BinaryWatcherFsAdapter;
  private readonly enableFsWatch: boolean;
  private readonly watchDebounceMs: number;
  private readonly now: () => number;

  private recorded: BinaryFingerprint | null = null;
  private pendingChange: BinaryChangeCheckResult | null = null;
  private lastNotifiedKey: string | null = null;
  private watchers: Array<{ close(): void }> = [];
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<(result: BinaryChangeCheckResult) => void>();

  constructor(options: CliBinaryTrackerOptions) {
    this.label = options.label;
    this.provider = options.provider;
    this.resolveExecutable = options.resolveExecutable;
    this.resolveFreshExecutable = options.resolveFreshExecutable;
    this.fsAdapter = options.fsAdapter;
    this.enableFsWatch = options.enableFsWatch ?? true;
    this.watchDebounceMs = options.watchDebounceMs ?? DEFAULT_WATCH_DEBOUNCE_MS;
    this.now = options.now ?? Date.now;
  }

  public recordSpawnedBinary(executablePath: string): BinaryFingerprint | null {
    this.clear();
    const fp = captureBinaryFingerprint(executablePath, this.fsAdapter, this.now);
    this.recorded = fp;
    if (fp && this.enableFsWatch) {
      this.installDirectoryWatchers(fp);
    }
    return fp;
  }

  public getRecordedFingerprint(): BinaryFingerprint | null {
    return this.recorded ? { ...this.recorded } : null;
  }

  public getPendingChange(): BinaryChangeCheckResult | null {
    return this.pendingChange;
  }

  public onBinaryChanged(listener: (result: BinaryChangeCheckResult) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public checkForChange(
    options: { notify?: boolean; bypassCache?: boolean } = {},
  ): BinaryChangeCheckResult {
    if (!this.recorded) {
      return {
        changed: false,
        reason: "untracked",
        previous: null,
        current: null,
        previousUnlinked: false,
      };
    }

    const useFreshFirst = Boolean(options.bypassCache && this.resolveFreshExecutable);
    let candidatePath = useFreshFirst
      ? this.resolveFreshExecutable!()
      : this.resolveExecutable();
    let current = candidatePath
      ? captureBinaryFingerprint(candidatePath, this.fsAdapter, this.now)
      : null;

    if (!current && !useFreshFirst && this.resolveFreshExecutable) {
      // Cached path may have been unlinked during an upgrade — bypass cache and re-resolve
      candidatePath = this.resolveFreshExecutable();
      current = candidatePath
        ? captureBinaryFingerprint(candidatePath, this.fsAdapter, this.now)
        : null;
    }

    let previousExists: boolean | undefined;
    if (current && current.realPath !== this.recorded.realPath) {
      const existsFn = this.fsAdapter?.existsSync ?? defaultExistsSync;
      try {
        previousExists = existsFn(this.recorded.realPath);
      } catch {
        previousExists = false;
      }
    }

    const result = compareBinaryFingerprints(this.recorded, current, { previousExists });
    if (result.changed) {
      this.pendingChange = result;
      if (options.notify !== false) {
        const key = makeChangeNotificationKey(result);
        if (key !== this.lastNotifiedKey) {
          this.lastNotifiedKey = key;
          for (const listener of this.listeners) {
            try {
              listener(result);
            } catch {
              // isolate subscriber errors
            }
          }
        }
      }
    } else {
      this.pendingChange = null;
      this.lastNotifiedKey = null;
    }

    return result;
  }

  public clear(): void {
    this.recorded = null;
    this.pendingChange = null;
    this.lastNotifiedKey = null;
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    for (const w of this.watchers) {
      try {
        w.close();
      } catch {
        // ignore watcher close errors
      }
    }
    this.watchers = [];
  }

  public dispose(): void {
    this.clear();
    this.listeners.clear();
  }

  private installDirectoryWatchers(fp: BinaryFingerprint): void {
    const watchFn = this.fsAdapter?.watch ?? defaultWatch;
    const targets = new Map<string, Set<string>>();

    const addTarget = (filePath: string) => {
      const dir = path.dirname(filePath);
      const base = path.basename(filePath);
      if (!dir || !base) return;
      let names = targets.get(dir);
      if (!names) {
        names = new Set<string>();
        targets.set(dir, names);
      }
      names.add(base);
    };

    addTarget(fp.executablePath);
    addTarget(fp.realPath);

    for (const [dir, watchedNames] of targets.entries()) {
      try {
        const watcher = watchFn(dir, (_eventType, rawFilename) => {
          if (!this.recorded) return;
          let matched = false;
          for (const baseName of watchedNames) {
            if (filenameMatchesWatchedBinary(rawFilename, baseName)) {
              matched = true;
              break;
            }
          }
          if (!matched) return;
          this.scheduleWatchCheck();
        });
        this.watchers.push(watcher);
      } catch {
        // Best-effort: fallback periodic / pre-turn checks still cover environments where fs.watch fails
      }
    }
  }

  private scheduleWatchCheck(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (!this.recorded) return;
      this.checkForChange({ notify: true, bypassCache: true });
    }, this.watchDebounceMs);
    this.debounceTimer.unref?.();
  }
}

/**
 * Coordinates binary replacement detection and idle-safe graceful restarts across all
 * Conductor agent CLI targets (`agy`, `codex`, `claude`, orchestrator/worker/subagent).
 *
 * Guarantees:
 * - Never interrupts an in-progress turn; defers restart until `isIdle()` becomes true.
 * - Serializes concurrent restart triggers per target so callers cleanly share one restart.
 * - Supports pre-turn checks, idle-drain triggers, `fs.watch` events, window focus, and periodic checks.
 */
export class CliBinaryLifecycleCoordinator {
  private readonly checkIntervalMs: number;
  private readonly onLog?: (message: string) => void;
  private readonly targets = new Map<string, ManagedCliTarget>();
  private readonly unsubscribers: Array<() => void> = [];
  private readonly pendingChanges = new Map<string, BinaryChangeCheckResult>();
  private readonly activeRestarts = new Map<string, Promise<boolean>>();
  private periodicTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(options: CliBinaryLifecycleCoordinatorOptions = {}) {
    this.checkIntervalMs = options.checkIntervalMs ?? DEFAULT_PERIODIC_CHECK_INTERVAL_MS;
    this.onLog = options.onLog;
  }

  public register(target: ManagedCliTarget): void {
    if (this.disposed) return;
    this.targets.set(target.id, target);
    if (target.onBinaryChanged) {
      const unsub = target.onBinaryChanged((result) => {
        if (this.disposed || !result.changed) return;
        void this.handleDetectedChange(target, result, "watcher");
      });
      this.unsubscribers.push(unsub);
    }
  }

  public start(): void {
    if (this.disposed || this.periodicTimer || this.checkIntervalMs <= 0) return;
    this.periodicTimer = setInterval(() => {
      if (this.disposed) return;
      void this.checkAll("periodic");
    }, this.checkIntervalMs);
    this.periodicTimer.unref?.();
  }

  public hasPendingRestart(targetId: string): boolean {
    return this.pendingChanges.has(targetId);
  }

  public async prepareForTurn(targetId: string): Promise<boolean> {
    if (this.disposed) return false;
    const inflight = this.activeRestarts.get(targetId);
    if (inflight) {
      return inflight;
    }
    const target = this.targets.get(targetId);
    if (!target || !target.isConnected()) {
      this.pendingChanges.delete(targetId);
      return false;
    }
    const check = target.checkBinaryChanged({ bypassCache: true });
    if (!check.changed) {
      this.pendingChanges.delete(targetId);
      return false;
    }
    return this.handleDetectedChange(target, check, "before_turn");
  }

  public async notifyIdle(targetId: string): Promise<boolean> {
    if (this.disposed) return false;
    const inflight = this.activeRestarts.get(targetId);
    if (inflight) {
      return inflight;
    }
    const target = this.targets.get(targetId);
    if (!target || !target.isConnected() || !target.isIdle()) {
      return false;
    }
    const pending = this.pendingChanges.get(targetId);
    const check = target.checkBinaryChanged({ bypassCache: Boolean(pending) });
    if (!check.changed) {
      this.pendingChanges.delete(targetId);
      return false;
    }
    return this.handleDetectedChange(target, check, "on_idle");
  }

  public async checkAll(trigger: "periodic" | "focus"): Promise<string[]> {
    if (this.disposed) return [];
    const restartedIds: string[] = [];
    for (const target of this.targets.values()) {
      if (this.disposed) break;
      if (!target.isConnected()) {
        this.pendingChanges.delete(target.id);
        continue;
      }
      const check = target.checkBinaryChanged({ bypassCache: true });
      if (!check.changed) {
        this.pendingChanges.delete(target.id);
        continue;
      }
      const didRestart = await this.handleDetectedChange(target, check, trigger);
      if (didRestart) {
        restartedIds.push(target.id);
      }
    }
    return restartedIds;
  }

  public dispose(): void {
    this.disposed = true;
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
    for (const unsub of this.unsubscribers.splice(0)) {
      try {
        unsub();
      } catch {
        // ignore
      }
    }
    this.pendingChanges.clear();
    this.activeRestarts.clear();
    this.targets.clear();
  }

  private async handleDetectedChange(
    target: ManagedCliTarget,
    result: BinaryChangeCheckResult,
    trigger: BinaryChangeTrigger,
  ): Promise<boolean> {
    if (this.disposed) return false;

    const existingRestart = this.activeRestarts.get(target.id);
    if (existingRestart) {
      return existingRestart;
    }

    if (!target.isConnected()) {
      this.pendingChanges.delete(target.id);
      return false;
    }

    if (!target.isIdle()) {
      this.pendingChanges.set(target.id, result);
      this.onLog?.(
        `[Conductor] ${formatBinaryChangeSummary(target.id, result)} — active turn in progress; deferring graceful restart until idle (trigger=${trigger})`,
      );
      return false;
    }

    this.pendingChanges.delete(target.id);
    const run = (async (): Promise<boolean> => {
      try {
        if (this.disposed || !target.isConnected() || !target.isIdle()) {
          if (!this.disposed && target.isConnected()) {
            this.pendingChanges.set(target.id, result);
          }
          return false;
        }
        this.onLog?.(
          `[Conductor] ${formatBinaryChangeSummary(target.id, result)} — restarting gracefully while idle (trigger=${trigger})`,
        );
        await target.onBinaryReplacedWhenIdle(result, trigger);
        return true;
      } catch (err) {
        this.onLog?.(
          `[Conductor] Graceful binary-update restart failed for ${target.id}: ${err instanceof Error ? err.message : String(err)}`,
        );
        return false;
      }
    })();

    this.activeRestarts.set(target.id, run);
    try {
      return await run;
    } finally {
      if (this.activeRestarts.get(target.id) === run) {
        this.activeRestarts.delete(target.id);
      }
    }
  }
}
