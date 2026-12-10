import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  applyDesktopPetRoomPrompt,
  DEFAULT_DESKTOP_PET_CHARACTER_CONFIG,
  DEFAULT_DESKTOP_PET_ENABLED_MACOS,
  DEFAULT_DESKTOP_PET_PREFERENCES,
  DEFAULT_DESKTOP_PET_ROOM_CONFIG,
  DEFAULT_DESKTOP_PET_STOP_ON_QUIT,
  getDesktopPetRoomPreset,
  isValidDesktopPetLighting,
  isValidDesktopPetLoungeType,
  isValidDesktopPetRoomTheme,
  isValidDesktopPetTimeOfDay,
  isValidDesktopPetWeather,
  normalizeDesktopPetCharacterConfig,
  normalizeDesktopPetPreferences,
  normalizeDesktopPetRoomConfig,
  type DesktopPetCharacterConfig,
  type DesktopPetControlInput,
  type DesktopPetControlResult,
  type DesktopPetCustomizeInput,
  type DesktopPetCustomizeResult,
  type DesktopPetPaths,
  type DesktopPetPreferences,
  type DesktopPetRoomConfig,
  type DesktopPetRuntimeStatus,
  type DesktopPetState,
} from "../shared/desktop-pet.js";
import { expandHomePath } from "./platform.js";
import { parseDesktopPetMotionPrompt } from "../shared/desktop-pet-motion.js";

const execFileAsync = promisify(execFile);

export interface DesktopPetProcessInfo {
  pid: number;
  executablePath: string;
}

export interface DesktopPetProcessDriver {
  listRunningProcesses(): Promise<DesktopPetProcessInfo[]>;
  listRunningPidsSync(): number[];
  launchExecutable(executablePath: string, env: NodeJS.ProcessEnv): Promise<void>;
  terminatePid(pid: number, signal: NodeJS.Signals): void;
  buildPetApp?(forceBuild?: boolean): Promise<void>;
}

export interface DesktopPetManagerOptions {
  conductorDataDir: string;
  repoRootDir?: string;
  resourcesPath?: string;
  isPackaged?: boolean;
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  enabled?: boolean;
  stopOnQuit?: boolean;
  autoManageProcess?: boolean;
  watchWorkspace?: boolean;
  processDriver?: DesktopPetProcessDriver;
  onStateChange?: (state: DesktopPetState) => void;
}

function atomicWriteJsonSync(filePath: string, payload: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`,
  );
  fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  fs.renameSync(tmpPath, filePath);
}

async function atomicWriteJsonAsync(filePath: string, payload: unknown): Promise<void> {
  const dir = path.dirname(filePath);
  await fsp.mkdir(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`,
  );
  await fsp.writeFile(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  await fsp.rename(tmpPath, filePath);
}

function readJsonSyncSafe(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function createDefaultMacProcessDriver(repoRootDir: string): DesktopPetProcessDriver {
  return {
    async listRunningProcesses(): Promise<DesktopPetProcessInfo[]> {
      try {
        const { stdout } = await execFileAsync("/usr/bin/pgrep", ["-x", "ConductorPetApp"]);
        const pids = stdout
          .split(/\r?\n/)
          .map((line) => Number(line.trim()))
          .filter((n) => Number.isInteger(n) && n > 0);
        if (pids.length === 0) return [];

        const results: DesktopPetProcessInfo[] = [];
        for (const pid of pids) {
          let executablePath = "";
          try {
            const psOut = await execFileAsync("/bin/ps", ["-p", String(pid), "-o", "comm="]);
            executablePath = psOut.stdout.trim();
          } catch {
            // ignore if exited between pgrep and ps
          }
          if (isPidAlive(pid)) {
            results.push({ pid, executablePath });
          }
        }
        return results;
      } catch {
        return [];
      }
    },

    listRunningPidsSync(): number[] {
      // Non-blocking fast check via status.json PID liveness; full pgrep is used in async ops
      return [];
    },

    async launchExecutable(executablePath: string, env: NodeJS.ProcessEnv): Promise<void> {
      const child = spawn(executablePath, [], {
        detached: true,
        stdio: "ignore",
        env,
      });
      child.unref();
    },

    terminatePid(pid: number, signal: NodeJS.Signals): void {
      try {
        process.kill(pid, signal);
      } catch {
        // already exited
      }
    },

    async buildPetApp(forceBuild = false): Promise<void> {
      const scriptPath = path.join(repoRootDir, "scripts", "build-pet.mjs");
      if (!fs.existsSync(scriptPath)) {
        throw new Error(`Desktop Pet build script not found at ${scriptPath}`);
      }
      const args = [scriptPath, ...(forceBuild ? ["--force"] : [])];
      await execFileAsync(process.execPath, args, {
        cwd: repoRootDir,
        timeout: 180_000,
      });
    },
  };
}

function createNoopProcessDriver(): DesktopPetProcessDriver {
  return {
    async listRunningProcesses() {
      return [];
    },
    listRunningPidsSync() {
      return [];
    },
    async launchExecutable() {},
    terminatePid() {},
    async buildPetApp() {},
  };
}

export class DesktopPetManager {
  private readonly conductorDataDir: string;
  private readonly repoRootDir: string;
  private readonly resourcesPath: string | null;
  private readonly isPackaged: boolean;
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly homeDir: string;
  private readonly autoManageProcess: boolean;
  private readonly driver: DesktopPetProcessDriver;
  private readonly onStateChange?: (state: DesktopPetState) => void;

  private enabled: boolean;
  private stopOnQuit: boolean;
  private lastError: string | null = null;
  private knownRunningPid: number | null = null;
  private watcher: fs.FSWatcher | null = null;
  private spritesWatcher: fs.FSWatcher | null = null;
  private watchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(options: DesktopPetManagerOptions) {
    this.conductorDataDir = path.resolve(options.conductorDataDir);
    this.platform = options.platform ?? process.platform;
    this.env = options.env ?? process.env;
    this.homeDir = options.homeDir ?? os.homedir();
    this.isPackaged = options.isPackaged ?? false;
    this.resourcesPath =
      options.resourcesPath ??
      (typeof (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath === "string"
        ? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath!
        : null);
    this.repoRootDir =
      options.repoRootDir ??
      path.resolve(
        typeof __dirname === "string" ? path.join(__dirname, "../..") : process.cwd(),
      );

    const isVitest = Boolean(this.env.VITEST);
    this.autoManageProcess = options.autoManageProcess ?? (!isVitest && this.platform === "darwin");

    this.enabled =
      options.enabled !== undefined
        ? Boolean(options.enabled)
        : this.platform === "darwin"
          ? DEFAULT_DESKTOP_PET_ENABLED_MACOS
          : false;
    this.stopOnQuit =
      options.stopOnQuit !== undefined
        ? Boolean(options.stopOnQuit)
        : DEFAULT_DESKTOP_PET_STOP_ON_QUIT;

    this.driver =
      options.processDriver ??
      (this.platform === "darwin" && this.autoManageProcess
        ? createDefaultMacProcessDriver(this.repoRootDir)
        : createNoopProcessDriver());
    this.onStateChange = options.onStateChange;

    if (this.isSupported() && (options.watchWorkspace ?? !isVitest)) {
      this.ensureInitializedSync();
      this.startWatchingWorkspace();
    }
  }

  public isSupported(): boolean {
    return this.platform === "darwin";
  }

  public getEnabled(): boolean {
    return this.isSupported() ? this.enabled : false;
  }

  public getStopOnQuit(): boolean {
    return this.stopOnQuit;
  }

  public resolveDataDir(): string {
    const explicit = (this.env.CONDUCTOR_PET_DIR || "").trim();
    if (explicit) {
      return path.resolve(expandHomePath(explicit, this.homeDir, this.platform));
    }
    return path.join(this.conductorDataDir, "desktop-pet");
  }

  public resolveAppBundlePath(): string {
    const explicit = (this.env.CONDUCTOR_PET_APP || "").trim();
    if (explicit) {
      return path.resolve(expandHomePath(explicit, this.homeDir, this.platform));
    }

    const candidates: string[] = [];
    if (this.isPackaged && this.resourcesPath) {
      candidates.push(path.join(this.resourcesPath, "ConductorPet.app"));
    }
    candidates.push(path.join(this.repoRootDir, "dist", "ConductorPet.app"));
    if (this.resourcesPath) {
      candidates.push(path.join(this.resourcesPath, "ConductorPet.app"));
    }
    candidates.push("/Applications/Conductor.app/Contents/Resources/ConductorPet.app");

    for (const candidate of candidates) {
      if (fs.existsSync(path.join(candidate, "Contents", "MacOS", "ConductorPetApp"))) {
        return candidate;
      }
    }
    return this.isPackaged && this.resourcesPath
      ? path.join(this.resourcesPath, "ConductorPet.app")
      : path.join(this.repoRootDir, "dist", "ConductorPet.app");
  }

  public getPaths(): DesktopPetPaths {
    const dataDir = this.resolveDataDir();
    return {
      dataDir,
      preferencesFile: path.join(dataDir, "preferences.json"),
      roomConfigFile: path.join(dataDir, "room_config.json"),
      characterConfigFile: path.join(dataDir, "character_config.json"),
      customSpritesDir: path.join(dataDir, "custom_sprites"),
      statusFile: path.join(dataDir, "status.json"),
      commandFile: path.join(dataDir, "command.json"),
      appBundlePath: this.resolveAppBundlePath(),
    };
  }

  public ensureInitializedSync(): DesktopPetPaths {
    const paths = this.getPaths();
    if (!this.isSupported()) {
      return paths;
    }

    fs.mkdirSync(paths.dataDir, { recursive: true });
    fs.mkdirSync(paths.customSpritesDir, { recursive: true });

    if (!fs.existsSync(paths.preferencesFile)) {
      atomicWriteJsonSync(paths.preferencesFile, DEFAULT_DESKTOP_PET_PREFERENCES);
    }

    if (!fs.existsSync(paths.roomConfigFile)) {
      const legacyRoomPath = path.join(
        this.homeDir,
        "Library",
        "Application Support",
        "ConductorPet",
        "room_config.json",
      );
      const migrated = readJsonSyncSafe(legacyRoomPath);
      atomicWriteJsonSync(
        paths.roomConfigFile,
        migrated ? normalizeDesktopPetRoomConfig(migrated) : DEFAULT_DESKTOP_PET_ROOM_CONFIG,
      );
    }

    if (!fs.existsSync(paths.characterConfigFile)) {
      atomicWriteJsonSync(paths.characterConfigFile, DEFAULT_DESKTOP_PET_CHARACTER_CONFIG);
    }

    return paths;
  }

  private resolveRunningPidFast(runtimeStatus: DesktopPetRuntimeStatus | null): number | null {
    if (!this.isSupported()) return null;

    if (runtimeStatus && runtimeStatus.running && Number.isInteger(runtimeStatus.pid)) {
      if (this.autoManageProcess) {
        if (isPidAlive(runtimeStatus.pid)) {
          this.knownRunningPid = runtimeStatus.pid;
          return runtimeStatus.pid;
        }
      } else if (this.knownRunningPid === runtimeStatus.pid) {
        return runtimeStatus.pid;
      }
    }

    if (this.knownRunningPid !== null) {
      if (this.autoManageProcess) {
        if (isPidAlive(this.knownRunningPid)) {
          return this.knownRunningPid;
        }
        this.knownRunningPid = null;
      } else {
        return this.knownRunningPid;
      }
    }

    const syncPids = this.driver.listRunningPidsSync();
    if (syncPids.length > 0) {
      this.knownRunningPid = syncPids[0] ?? null;
      return this.knownRunningPid;
    }

    return null;
  }

  public getState(): DesktopPetState {
    const supported = this.isSupported();
    const paths = this.getPaths();
    const executablePath = path.join(
      paths.appBundlePath,
      "Contents",
      "MacOS",
      "ConductorPetApp",
    );
    const appBundleExists = supported && fs.existsSync(executablePath);

    const rawPrefs = supported ? readJsonSyncSafe(paths.preferencesFile) : null;
    const rawRoom = supported ? readJsonSyncSafe(paths.roomConfigFile) : null;
    const rawChar = supported ? readJsonSyncSafe(paths.characterConfigFile) : null;
    const rawStatus = supported ? readJsonSyncSafe(paths.statusFile) : null;

    const runtimeStatus = rawStatus
      ? (rawStatus as unknown as DesktopPetRuntimeStatus)
      : null;

    const preferences = normalizeDesktopPetPreferences(rawPrefs ?? runtimeStatus);
    const roomConfig = normalizeDesktopPetRoomConfig(rawRoom);
    const characterConfig = normalizeDesktopPetCharacterConfig(rawChar);

    let customSprites: string[] = [];
    if (supported && fs.existsSync(paths.customSpritesDir)) {
      try {
        customSprites = fs
          .readdirSync(paths.customSpritesDir)
          .filter((name) => !name.startsWith(".") && name.toLowerCase().endsWith(".png"))
          .sort();
      } catch {
        customSprites = [];
      }
    }

    const pid = this.resolveRunningPidFast(runtimeStatus);
    const running = pid !== null;

    return {
      supported,
      enabled: supported ? this.enabled : false,
      stopOnQuit: this.stopOnQuit,
      running,
      pid,
      appBundleExists,
      paths,
      preferences,
      roomConfig,
      characterConfig,
      customSprites,
      runtimeStatus,
      lastError: this.lastError ?? runtimeStatus?.lastReloadError ?? null,
    };
  }

  public async setEnabled(enabled: boolean): Promise<DesktopPetState> {
    this.enabled = this.isSupported() ? Boolean(enabled) : false;
    if (!this.isSupported()) {
      return this.getState();
    }
    if (this.enabled) {
      if (this.autoManageProcess) {
        await this.start({ buildIfMissing: !this.isPackaged });
      }
    } else if (this.autoManageProcess) {
      await this.stop();
    }
    const next = this.getState();
    this.emitStateChange(next);
    return next;
  }

  public setStopOnQuit(stopOnQuit: boolean): DesktopPetState {
    this.stopOnQuit = Boolean(stopOnQuit);
    const next = this.getState();
    this.emitStateChange(next);
    return next;
  }

  /**
   * Synchronizes the Desktop Pet companion process on Conductor startup:
   * - If `enabled` is true on macOS, launches `ConductorPet.app` (and seamlessly migrates
   *   any standalone or legacy external `ConductorPet.app` instance
   *   over to Conductor's own integrated `ConductorPet.app` bundle).
   */
  public async syncOnConductorStart(options?: {
    enabled?: boolean;
    stopOnQuit?: boolean;
  }): Promise<DesktopPetState> {
    if (options?.enabled !== undefined) {
      this.enabled = this.isSupported() ? Boolean(options.enabled) : false;
    }
    if (options?.stopOnQuit !== undefined) {
      this.stopOnQuit = Boolean(options.stopOnQuit);
    }
    if (!this.isSupported() || !this.autoManageProcess) {
      return this.getState();
    }
    if (!this.enabled) {
      return this.getState();
    }
    const res = await this.start({ buildIfMissing: !this.isPackaged });
    return res.state;
  }

  public async syncOnConductorShutdown(): Promise<void> {
    this.stopWatchingWorkspace();
    if (!this.isSupported() || !this.autoManageProcess) return;
    if (this.stopOnQuit) {
      await this.stop().catch(() => {});
    }
  }

  public dispose(): void {
    this.disposed = true;
    this.stopWatchingWorkspace();
  }

  public async start(options?: {
    buildIfMissing?: boolean;
    forceBuild?: boolean;
  }): Promise<DesktopPetControlResult> {
    if (!this.isSupported()) {
      return {
        ok: false,
        state: this.getState(),
        error: "Desktop Pet is only supported on macOS.",
      };
    }

    const paths = this.ensureInitializedSync();
    let appBundlePath = this.resolveAppBundlePath();
    let executablePath = path.join(appBundlePath, "Contents", "MacOS", "ConductorPetApp");

    try {
      if ((options?.forceBuild || (options?.buildIfMissing && !fs.existsSync(executablePath))) && !this.isPackaged) {
        if (this.driver.buildPetApp) {
          await this.driver.buildPetApp(Boolean(options?.forceBuild));
        }
        appBundlePath = this.resolveAppBundlePath();
        executablePath = path.join(appBundlePath, "Contents", "MacOS", "ConductorPetApp");
      }

      if (!fs.existsSync(executablePath) && this.autoManageProcess) {
        this.lastError = `ConductorPetApp binary not found at ${executablePath}`;
        const st = this.getState();
        this.emitStateChange(st);
        return { ok: false, state: st, error: this.lastError };
      }

      const runningProcs = await this.driver.listRunningProcesses();
      const rawStatus = readJsonSyncSafe(paths.statusFile);
      const expectedBundleNormalized = path.resolve(appBundlePath);
      const expectedDataNormalized = path.resolve(paths.dataDir);
      const expectedExecNormalized = path.resolve(executablePath);

      if (runningProcs.length > 0) {
        const statusBundle =
          typeof rawStatus?.bundlePath === "string" ? path.resolve(rawStatus.bundlePath) : "";
        const statusDataDir =
          typeof rawStatus?.dataDirectory === "string"
            ? path.resolve(rawStatus.dataDirectory)
            : "";
        const primaryProc = runningProcs[0]!;
        const procExecNormalized = primaryProc.executablePath
          ? path.resolve(primaryProc.executablePath)
          : "";

        const matchesIntegratedBundle =
          runningProcs.length === 1 &&
          (statusBundle === expectedBundleNormalized ||
            procExecNormalized === expectedExecNormalized) &&
          (!statusDataDir || statusDataDir === expectedDataNormalized);

        if (matchesIntegratedBundle) {
          this.knownRunningPid = primaryProc.pid;
          this.lastError = null;
          const st = this.getState();
          this.emitStateChange(st);
          return { ok: true, state: st };
        }

        // Legacy or mismatched bundle/dataDir detected -> stop and migrate seamlessly!
        await this.stopRunningProcessesInternal(runningProcs.map((p) => p.pid));
      }

      const launchEnv: NodeJS.ProcessEnv = {
        ...this.env,
        CONDUCTOR_DATA_DIR: this.conductorDataDir,
        CONDUCTOR_PET_DIR: paths.dataDir,
      };
      delete launchEnv.ELECTRON_RUN_AS_NODE;

      await this.driver.launchExecutable(executablePath, launchEnv);

      // Wait briefly for ConductorPetApp to write fresh status.json
      const deadline = Date.now() + (this.autoManageProcess ? 5_000 : 120);
      while (Date.now() < deadline) {
        const procs = await this.driver.listRunningProcesses();
        if (procs.length > 0) {
          this.knownRunningPid = procs[0]!.pid;
          const stJson = readJsonSyncSafe(paths.statusFile);
          if (stJson?.running === true && stJson?.pid === this.knownRunningPid) {
            break;
          }
        }
        await sleep(100);
      }

      this.lastError = null;
      const st = this.getState();
      this.emitStateChange(st);
      return { ok: true, state: st };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      const st = this.getState();
      this.emitStateChange(st);
      return { ok: false, state: st, error: msg };
    }
  }

  private async stopRunningProcessesInternal(pids: number[], timeoutMs = 3_500): Promise<void> {
    for (const pid of pids) {
      this.driver.terminatePid(pid, "SIGTERM");
    }

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const remaining = await this.driver.listRunningProcesses();
      if (remaining.length === 0) break;
      await sleep(90);
    }

    const stubborn = await this.driver.listRunningProcesses();
    for (const proc of stubborn) {
      this.driver.terminatePid(proc.pid, "SIGKILL");
    }

    this.knownRunningPid = null;
    const statusPath = this.getPaths().statusFile;
    const existing = readJsonSyncSafe(statusPath);
    if (existing) {
      existing.running = false;
      try {
        await atomicWriteJsonAsync(statusPath, existing);
      } catch {
        // best-effort status file update
      }
    }
  }

  public async stop(): Promise<DesktopPetControlResult> {
    if (!this.isSupported()) {
      return {
        ok: false,
        state: this.getState(),
        error: "Desktop Pet is only supported on macOS.",
      };
    }

    const runningProcs = await this.driver.listRunningProcesses();
    const pids = runningProcs.map((p) => p.pid);
    if (this.knownRunningPid && !pids.includes(this.knownRunningPid)) {
      pids.push(this.knownRunningPid);
    }

    if (pids.length > 0) {
      await this.stopRunningProcessesInternal(pids);
    } else {
      this.knownRunningPid = null;
    }

    this.lastError = null;
    const st = this.getState();
    this.emitStateChange(st);
    return { ok: true, state: st };
  }

  public async restart(options?: { forceBuild?: boolean }): Promise<DesktopPetControlResult> {
    await this.stop();
    return this.start({
      buildIfMissing: !this.isPackaged,
      forceBuild: options?.forceBuild,
    });
  }

  private async sendCommandFile(payload: Record<string, unknown>): Promise<void> {
    const paths = this.ensureInitializedSync();
    await atomicWriteJsonAsync(paths.commandFile, {
      id: crypto.randomUUID(),
      ...payload,
    });
  }

  private patchPreferences(file: string, patch: Partial<Omit<DesktopPetPreferences, "version">>): void {
    const current = readJsonSyncSafe(file);
    const mergedRaw: Record<string, unknown> = {
      ...current,
      ...patch,
    };
    if (patch.displayMode === "full_wallpaper_room" && patch.showRoomBackground === undefined) {
      mergedRaw.showRoomBackground = true;
    }
    const next = normalizeDesktopPetPreferences(mergedRaw);
    // スタジオと MCP の同時更新で値が欠落しないよう、読み込みから置換までを同期実行する。
    atomicWriteJsonSync(file, { ...current, ...next });
  }

  public async updatePreferences(
    patch: Partial<Omit<DesktopPetPreferences, "version">>,
  ): Promise<DesktopPetState> {
    if (!this.isSupported()) {
      return this.getState();
    }
    this.patchPreferences(this.ensureInitializedSync().preferencesFile, patch);
    if (this.autoManageProcess && this.resolveRunningPidFast(null) !== null) {
      await sleep(160);
    }
    const st = this.getState();
    this.emitStateChange(st);
    return st;
  }

  public async control(input: DesktopPetControlInput): Promise<DesktopPetControlResult> {
    if (!this.isSupported()) {
      return {
        ok: false,
        state: this.getState(),
        error: "Desktop Pet is only supported on macOS.",
      };
    }

    switch (input.action) {
      case "start": {
        this.enabled = true;
        return this.start({ buildIfMissing: input.buildIfMissing ?? !this.isPackaged });
      }
      case "stop": {
        return this.stop();
      }
      case "restart": {
        return this.restart({ forceBuild: Boolean(input.buildIfMissing) });
      }
      case "reload": {
        await this.sendCommandFile({ action: "reload" });
        if (this.autoManageProcess) await sleep(150);
        const st = this.getState();
        this.emitStateChange(st);
        return { ok: true, state: st };
      }
      case "say": {
        const text = (input.text || "").trim();
        if (!text) {
          return {
            ok: false,
            state: this.getState(),
            error: "`text` is required when action is 'say'.",
          };
        }
        const durationSeconds =
          typeof input.durationSeconds === "number" && input.durationSeconds > 0
            ? Math.min(30, input.durationSeconds)
            : 5.0;
        await this.sendCommandFile({ action: "say", text, durationSeconds });
        const st = this.getState();
        this.emitStateChange(st);
        return { ok: true, state: st };
      }
      case "update_preferences": {
        const st = await this.updatePreferences(input.preferences ?? {});
        return { ok: true, state: st };
      }
      case "open_popover": {
        await this.sendCommandFile({ action: "open_popover" });
        return { ok: true, state: this.getState() };
      }
      case "open_room_customizer": {
        await this.sendCommandFile({ action: "open_room_customizer" });
        return { ok: true, state: this.getState() };
      }
      case "capture_snapshot": {
        const rawOut = (input.outputPath || "").trim();
        const outPath = rawOut
          ? path.resolve(expandHomePath(rawOut, this.homeDir, this.platform))
          : path.join(this.resolveDataDir(), `snapshot-${Date.now()}.png`);
        try {
          if (fs.existsSync(outPath)) {
            await fsp.unlink(outPath);
          }
        } catch {
          // ignore
        }
        await this.sendCommandFile({ action: "capture_snapshot", outputPath: outPath });
        if (this.autoManageProcess) {
          const deadline = Date.now() + 4_000;
          while (Date.now() < deadline) {
            try {
              const stat = fs.statSync(outPath);
              if (stat.isFile() && stat.size > 0) {
                return {
                  ok: true,
                  state: this.getState(),
                  snapshotPath: outPath,
                  snapshotBytes: stat.size,
                };
              }
            } catch {
              // wait
            }
            await sleep(80);
          }
          return {
            ok: false,
            state: this.getState(),
            error: "Timed out waiting for live snapshot from ConductorPet.app (ensure it is running).",
          };
        }
        return { ok: true, state: this.getState(), snapshotPath: outPath };
      }
      default:
        return {
          ok: false,
          state: this.getState(),
          error: `Unsupported Desktop Pet action: ${String(input.action)}`,
        };
    }
  }

  public async customize(input: DesktopPetCustomizeInput): Promise<DesktopPetCustomizeResult> {
    if (!this.isSupported()) {
      return {
        ok: false,
        state: this.getState(),
        error: "Desktop Pet is only supported on macOS.",
      };
    }

    const motionInterpretation = typeof input.motionPrompt === "string"
      ? parseDesktopPetMotionPrompt(input.motionPrompt)
      : undefined;
    if (input.motionPrompt !== undefined && (!motionInterpretation || motionInterpretation.unsupported.length)) {
      return {
        ok: false,
        state: this.getState(),
        motionInterpretation,
        error: "Unsupported motion instruction. Try ‘ゆっくり歩いて’, ‘待機中にたまにジャンプ’ or ‘作業中はじっとして’.",
      };
    }
    const paths = this.ensureInitializedSync();
    let changedRoomItems: string[] | undefined;
    let installedSprites: string[] | undefined;
    let removedSprites: string[] | undefined;

    try {
      // 1. Room updates (reset / natural-language prompt / structured patch)
      if (input.resetRoom || input.roomPrompt !== undefined || input.room !== undefined) {
        let nextRoom: DesktopPetRoomConfig = input.resetRoom
          ? structuredClone(DEFAULT_DESKTOP_PET_ROOM_CONFIG)
          : normalizeDesktopPetRoomConfig(readJsonSyncSafe(paths.roomConfigFile));

        if (typeof input.roomPrompt === "string" && input.roomPrompt.trim()) {
          const applied = applyDesktopPetRoomPrompt(input.roomPrompt, nextRoom);
          nextRoom = applied.config;
          changedRoomItems = applied.changedItems;
        }

        if (input.room) {
          const r = input.room;
          if (r.theme !== undefined) {
            if (!isValidDesktopPetRoomTheme(r.theme)) {
              return {
                ok: false,
                state: this.getState(),
                error: `Invalid room theme '${String(r.theme)}'.`,
              };
            }
            // If only theme changed without explicit time/weather/lighting/furniture, preserve existing furniture unless reset,
            // or if theme changed explicitly via preset request, update theme field cleanly:
            nextRoom.theme = r.theme;
          }
          if (r.timeOfDay !== undefined) {
            if (!isValidDesktopPetTimeOfDay(r.timeOfDay)) {
              return {
                ok: false,
                state: this.getState(),
                error: `Invalid room timeOfDay '${String(r.timeOfDay)}'.`,
              };
            }
            nextRoom.timeOfDay = r.timeOfDay;
          }
          if (r.weather !== undefined) {
            if (!isValidDesktopPetWeather(r.weather)) {
              return {
                ok: false,
                state: this.getState(),
                error: `Invalid room weather '${String(r.weather)}'.`,
              };
            }
            nextRoom.weather = r.weather;
          }
          if (r.lighting !== undefined) {
            if (!isValidDesktopPetLighting(r.lighting)) {
              return {
                ok: false,
                state: this.getState(),
                error: `Invalid room lighting '${String(r.lighting)}'.`,
              };
            }
            nextRoom.lighting = r.lighting;
          }
          if (r.furniture) {
            if (
              r.furniture.loungeType !== undefined &&
              !isValidDesktopPetLoungeType(r.furniture.loungeType)
            ) {
              return {
                ok: false,
                state: this.getState(),
                error: `Invalid room loungeType '${String(r.furniture.loungeType)}'.`,
              };
            }
            nextRoom.furniture = {
              ...nextRoom.furniture,
              ...r.furniture,
              plantLevel:
                typeof r.furniture.plantLevel === "number"
                  ? Math.max(0, Math.min(3, Math.round(r.furniture.plantLevel)))
                  : nextRoom.furniture.plantLevel,
            };
          }
          if (r.customColors === null) {
            delete nextRoom.customColors;
          } else if (r.customColors) {
            const mergedColors = {
              ...(nextRoom.customColors ?? {}),
              ...r.customColors,
            };
            const cleaned: Record<string, string> = {};
            for (const key of ["wallHex", "floorHex", "rugHex", "accentHex"] as const) {
              const v = mergedColors[key];
              if (typeof v === "string" && v.trim()) {
                cleaned[key] = v.trim();
              }
            }
            if (Object.keys(cleaned).length > 0) {
              nextRoom.customColors = cleaned;
            } else {
              delete nextRoom.customColors;
            }
          }
          if (r.customBackgroundImagePath !== undefined) {
            if (
              r.customBackgroundImagePath === null ||
              r.customBackgroundImagePath.trim() === "" ||
              r.customBackgroundImagePath.trim().toLowerCase() === "none"
            ) {
              delete nextRoom.customBackgroundImagePath;
            } else {
              nextRoom.customBackgroundImagePath = r.customBackgroundImagePath.trim();
            }
          }
        }

        await atomicWriteJsonAsync(
          paths.roomConfigFile,
          normalizeDesktopPetRoomConfig(nextRoom),
        );
      }

      // 2. Custom sprites clear / install
      if (input.clearCustomSprites) {
        removedSprites = [];
        if (fs.existsSync(paths.customSpritesDir)) {
          for (const entry of await fsp.readdir(paths.customSpritesDir)) {
            if (!entry.startsWith(".") && entry.toLowerCase().endsWith(".png")) {
              await fsp.unlink(path.join(paths.customSpritesDir, entry)).catch(() => {});
              removedSprites.push(entry);
            }
          }
        }
      }

      if (Array.isArray(input.installSprites) && input.installSprites.length > 0) {
        installedSprites = [];
        for (const spec of input.installSprites) {
          const srcResolved = path.resolve(
            expandHomePath(spec.sourcePath || "", this.homeDir, this.platform),
          );
          if (!fs.existsSync(srcResolved) || !fs.statSync(srcResolved).isFile()) {
            return {
              ok: false,
              state: this.getState(),
              error: `Source sprite PNG not found: ${srcResolved}`,
            };
          }
          const rawTarget = path.basename((spec.targetName || "").trim());
          if (!rawTarget) {
            return {
              ok: false,
              state: this.getState(),
              error: "Each sprite in `installSprites` must specify a non-empty `targetName`.",
            };
          }
          const targetFileName = rawTarget.toLowerCase().endsWith(".png")
            ? rawTarget
            : `${rawTarget}.png`;
          const dstPath = path.join(paths.customSpritesDir, targetFileName);
          const tmpPath = path.join(
            paths.customSpritesDir,
            `.${targetFileName}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`,
          );
          await fsp.copyFile(srcResolved, tmpPath);
          await fsp.rename(tmpPath, dstPath);
          installedSprites.push(targetFileName);
        }
      }

      // 3. Character config updates
      if (input.resetCharacter || input.character !== undefined) {
        const currentChar: DesktopPetCharacterConfig = input.resetCharacter
          ? structuredClone(DEFAULT_DESKTOP_PET_CHARACTER_CONFIG)
          : normalizeDesktopPetCharacterConfig(readJsonSyncSafe(paths.characterConfigFile));

        const mergedRaw: Record<string, unknown> = { ...currentChar };
        if (input.character) {
          const c = input.character;
          if (c.name !== undefined) mergedRaw.name = c.name;
          if (c.hairStyle !== undefined) mergedRaw.hairStyle = c.hairStyle;
          if (c.hairColor !== undefined) mergedRaw.hairColor = c.hairColor;
          if (c.eyeColor !== undefined) mergedRaw.eyeColor = c.eyeColor;
          if (c.skinTone !== undefined) {
            if (!c.skinTone || c.skinTone === "none" || c.skinTone === "default") {
              delete mergedRaw.skinTone;
            } else {
              mergedRaw.skinTone = c.skinTone;
            }
          }
          if (c.outfitStyle !== undefined) mergedRaw.outfitStyle = c.outfitStyle;
          if (c.outfitColor !== undefined) mergedRaw.outfitColor = c.outfitColor;
          if (c.ribbonColor !== undefined) mergedRaw.ribbonColor = c.ribbonColor;
          if (c.collarBowColor !== undefined) {
            if (!c.collarBowColor || c.collarBowColor === "none" || c.collarBowColor === "default") {
              delete mergedRaw.collarBowColor;
            } else {
              mergedRaw.collarBowColor = c.collarBowColor;
            }
          }
          if (c.shoeColor !== undefined) {
            if (!c.shoeColor || c.shoeColor === "none" || c.shoeColor === "default") {
              delete mergedRaw.shoeColor;
            } else {
              mergedRaw.shoeColor = c.shoeColor;
            }
          }
          if (c.accessories !== undefined) {
            mergedRaw.accessories = c.accessories;
          }
          if (c.customDialogues !== undefined) {
            if (c.customDialogues === null) {
              delete mergedRaw.customDialogues;
            } else {
              mergedRaw.customDialogues = {
                ...(currentChar.customDialogues ?? {}),
                ...c.customDialogues,
              };
            }
          }
          if (c.useCustomSprites !== undefined) {
            mergedRaw.useCustomSprites = c.useCustomSprites;
          }
          if (c.spriteOverrides !== undefined) {
            if (c.spriteOverrides === null) delete mergedRaw.spriteOverrides;
            else mergedRaw.spriteOverrides = c.spriteOverrides;
          }
          if (c.customSpriteSheetPath !== undefined) {
            if (!c.customSpriteSheetPath || c.customSpriteSheetPath === "none") {
              delete mergedRaw.customSpriteSheetPath;
            } else {
              mergedRaw.customSpriteSheetPath = c.customSpriteSheetPath;
            }
          }
        }

        const normalizedChar = normalizeDesktopPetCharacterConfig(mergedRaw);
        await atomicWriteJsonAsync(paths.characterConfigFile, normalizedChar);
      }

      if (motionInterpretation) {
        this.patchPreferences(paths.preferencesFile, motionInterpretation.patch);
      }

      if (this.autoManageProcess && this.resolveRunningPidFast(null) !== null) {
        await sleep(180);
      }

      this.lastError = null;
      const st = this.getState();
      this.emitStateChange(st);
      return {
        ok: true,
        state: st,
        ...(changedRoomItems ? { changedRoomItems } : {}),
        ...(motionInterpretation ? { motionInterpretation } : {}),
        ...(installedSprites ? { installedSprites } : {}),
        ...(removedSprites ? { removedSprites } : {}),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = msg;
      const st = this.getState();
      this.emitStateChange(st);
      return { ok: false, state: st, error: msg };
    }
  }

  public applyRoomPreset(theme: DesktopPetRoomConfig["theme"]): Promise<DesktopPetCustomizeResult> {
    const preset = getDesktopPetRoomPreset(theme);
    return this.customize({
      room: {
        theme: preset.theme,
        timeOfDay: preset.timeOfDay,
        weather: preset.weather,
        lighting: preset.lighting,
        furniture: preset.furniture,
        customColors: null,
      },
    });
  }

  private emitStateChange(state: DesktopPetState): void {
    if (this.disposed) return;
    this.onStateChange?.(state);
  }

  private startWatchingWorkspace(): void {
    if (this.watcher || !this.isSupported()) return;
    const paths = this.ensureInitializedSync();
    const triggerDebounced = (_event: string, filename: string | Buffer | null) => {
      const name = typeof filename === "string" ? filename : filename?.toString() ?? "";
      if (name.startsWith(".") && name.endsWith(".tmp")) return;
      if (name === "command.json") return;
      if (this.watchDebounceTimer) {
        clearTimeout(this.watchDebounceTimer);
      }
      this.watchDebounceTimer = setTimeout(() => {
        this.watchDebounceTimer = null;
        if (!this.disposed) {
          this.emitStateChange(this.getState());
        }
      }, 130);
      this.watchDebounceTimer.unref?.();
    };

    try {
      this.watcher = fs.watch(paths.dataDir, triggerDebounced);
      this.watcher.unref?.();
    } catch {
      this.watcher = null;
    }
    try {
      this.spritesWatcher = fs.watch(paths.customSpritesDir, triggerDebounced);
      this.spritesWatcher.unref?.();
    } catch {
      this.spritesWatcher = null;
    }
  }

  private stopWatchingWorkspace(): void {
    if (this.watchDebounceTimer) {
      clearTimeout(this.watchDebounceTimer);
      this.watchDebounceTimer = null;
    }
    try {
      this.watcher?.close();
    } catch {
      // ignore
    }
    this.watcher = null;
    try {
      this.spritesWatcher?.close();
    } catch {
      // ignore
    }
    this.spritesWatcher = null;
  }
}
