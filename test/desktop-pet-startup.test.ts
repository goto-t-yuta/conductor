import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserManager } from "../src/main/browser-manager.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import { DesktopPetManager } from "../src/main/desktop-pet-manager.js";
import { StateStore } from "../src/main/state-store.js";

describe("desktop pet on Conductor startup", () => {
  let directory: string;
  let controller: ConductorController | undefined;

  afterEach(async () => {
    await controller?.shutdown();
    controller = undefined;
    vi.restoreAllMocks();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  function setup(saved?: Record<string, unknown>, alreadyRunning = false) {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-pet-startup-"));
    vi.spyOn(os, "homedir").mockReturnValue(directory);
    const app = path.join(directory, "ConductorPet.app");
    const executable = path.join(app, "Contents", "MacOS", "ConductorPetApp");
    fs.mkdirSync(path.dirname(executable), { recursive: true });
    fs.writeFileSync(executable, "");
    const store = new StateStore(directory);
    if (saved) fs.writeFileSync(store.stateFile, JSON.stringify(saved));

    let running = alreadyRunning;
    const pid = process.pid;
    const statusFile = path.join(directory, "desktop-pet", "status.json");
    if (running) {
      fs.mkdirSync(path.dirname(statusFile), { recursive: true });
      fs.writeFileSync(statusFile, JSON.stringify({ running, pid }));
    }
    const driver = {
      listRunningProcesses: async () => running ? [{ pid, executablePath: executable }] : [],
      listRunningPidsSync: () => [],
      launchExecutable: vi.fn(async (_file: string, env: NodeJS.ProcessEnv) => {
        running = true;
        fs.writeFileSync(path.join(env.CONDUCTOR_PET_DIR!, "status.json"), JSON.stringify({ running, pid }));
      }),
      terminatePid: vi.fn(() => { running = false; }),
    };
    const sync = vi.spyOn(DesktopPetManager.prototype, "syncOnConductorStart");
    async function boot() {
      const instance = new ConductorController({
        store: new StateStore(directory),
        browser: {
          getTabs: () => [],
          getActiveTabId: () => null,
          isPickingElement: () => false,
          restore: () => {},
        } as unknown as BrowserManager,
        onSnapshot: () => {},
        desktopPetOptions: {
          platform: "darwin",
          autoManageProcess: true,
          watchWorkspace: false,
          processDriver: driver,
          env: { CONDUCTOR_PET_APP: app },
          homeDir: directory,
        },
      });
      controller = instance;
      const providers = instance as unknown as Record<
        "initCodexProvider" | "initAgyProvider" | "initClaudeProvider", () => Promise<void>
      >;
      for (const probe of ["initCodexProvider", "initAgyProvider", "initClaudeProvider"] as const) {
        vi.spyOn(providers, probe).mockResolvedValue(undefined);
      }
      sync.mockClear();
      await instance.start();
      expect(sync).toHaveBeenCalledTimes(1);
      await sync.mock.results[0]!.value;
      return instance;
    }
    return { boot, driver, store };
  }

  it.each([
    ["fresh installation", undefined, false],
    ["older settings without the toggle", { desktopPetStopOnQuit: false }, false],
    ["saved off", { desktopPetEnabled: false }, false],
    ["saved on", { desktopPetEnabled: true }, true],
  ] as const)("%s", async (_label, saved, enabled) => {
    const { boot, driver, store } = setup(saved);
    const instance = await boot();
    expect(instance.getDesktopPetState()).toMatchObject({ enabled, running: enabled });
    expect(driver.launchExecutable).toHaveBeenCalledTimes(enabled ? 1 : 0);
    expect(store.load().desktopPetEnabled).toBe(enabled);
    if (saved && "desktopPetStopOnQuit" in saved) {
      expect(instance.getDesktopPetState().stopOnQuit).toBe(false);
    }
  });

  it("keeps auto-start off when a running pet is detected", async () => {
    const { boot, driver } = setup(undefined, true);
    const instance = await boot();
    expect(instance.getDesktopPetState()).toMatchObject({ running: true, enabled: false });
    expect(driver.terminatePid).not.toHaveBeenCalled();
    expect(driver.launchExecutable).not.toHaveBeenCalled();
  });

  it("restores the off default after removing a previously enabled setting", async () => {
    const { boot, driver, store } = setup({ desktopPetEnabled: true });
    const first = await boot();
    await first.shutdown();
    const restored = store.load();
    delete restored.desktopPetEnabled;
    store.save(restored);

    const second = await boot();
    expect(second.getDesktopPetState()).toMatchObject({ enabled: false, running: false });
    expect(driver.launchExecutable).toHaveBeenCalledTimes(1);
  });

  it("persists enabling and disabling across Conductor restarts", async () => {
    const { boot, driver } = setup();
    const first = await boot();
    expect((await first.setDesktopPetEnabled(true)).running).toBe(true);
    expect(driver.launchExecutable).toHaveBeenCalledTimes(1);
    await first.shutdown();

    const second = await boot();
    expect(second.getDesktopPetState()).toMatchObject({ enabled: true, running: true });
    expect(driver.launchExecutable).toHaveBeenCalledTimes(2);
    expect((await second.setDesktopPetEnabled(false)).running).toBe(false);
    await second.shutdown();

    const third = await boot();
    expect(third.getDesktopPetState()).toMatchObject({ enabled: false, running: false });
    expect(driver.launchExecutable).toHaveBeenCalledTimes(2);
  });
});
