import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserManager } from "../src/main/browser-manager.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import {
  DesktopPetManager,
  type DesktopPetProcessDriver,
  type DesktopPetProcessInfo,
} from "../src/main/desktop-pet-manager.js";
import { LocalMCPServer, conductorMCPTools } from "../src/main/local-mcp-server.js";
import { StateStore } from "../src/main/state-store.js";
import {
  DesktopPetSummaryCard,
  SettingsModal,
} from "../src/renderer/components/SettingsModal.js";
import {
  applyDesktopPetRoomPrompt,
  normalizeDesktopPetCharacterConfig,
  normalizeDesktopPetPreferences,
  resolveDesktopPetColorHex,
} from "../src/shared/desktop-pet.js";
import { getFriendlyToolLabel } from "../src/shared/i18n.js";

const JAPANESE_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;

const tempDirs: string[] = [];
const activeServers: LocalMCPServer[] = [];
const activeControllers: ConductorController[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeStubBrowser(): BrowserManager {
  return {
    getTabs: () => [],
    getActiveTabId: () => null,
    isPickingElement: () => false,
    restore: () => {},
    getDiagnostics: () => ({ consoleErrors: [], networkErrors: [] }),
  } as unknown as BrowserManager;
}

async function callMcpTool(
  mcpUrl: string,
  bearerToken: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; payload: Record<string, unknown> }> {
  const res = await fetch(mcpUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${bearerToken}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  expect(res.status).toBe(200);
  const rpc = (await res.json()) as {
    result: { isError?: boolean; content: Array<{ text: string }> };
  };
  const rawText = rpc.result.content[0]?.text ?? "{}";
  return {
    isError: Boolean(rpc.result.isError),
    payload: JSON.parse(rawText) as Record<string, unknown>,
  };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    await activeServers.pop()!.stop();
  }
  while (activeControllers.length > 0) {
    await activeControllers.pop()!.shutdown();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe("Desktop Pet shared domain helpers (src/shared/desktop-pet.ts)", () => {
  it("parses Japanese & English room makeover prompts, negations, colors, and reset", () => {
    const cyber = applyDesktopPetRoomPrompt("夜のサイバーパンクな書斎、デュアルモニターと猫を追加");
    expect(cyber.config.theme).toBe("cyberpunk");
    expect(cyber.config.timeOfDay).toBe("night");
    expect(cyber.config.lighting).toBe("neon");
    expect(cyber.config.furniture.dualMonitor).toBe(true);
    expect(cyber.config.furniture.hasCat).toBe(true);

    const noCatRain = applyDesktopPetRoomPrompt("雨の夕方、猫なし、こたつと水槽を追加", cyber.config);
    expect(noCatRain.config.timeOfDay).toBe("sunset");
    expect(noCatRain.config.weather).toBe("rain");
    expect(noCatRain.config.furniture.hasCat).toBe(false);
    expect(noCatRain.config.furniture.loungeType).toBe("kotatsu");
    expect(noCatRain.config.furniture.hasAquarium).toBe(true);

    const reset = applyDesktopPetRoomPrompt("初期状態にリセット", noCatRain.config);
    expect(reset.config.theme).toBe("cozy_wood");
    expect(reset.config.furniture.hasCat).toBe(false);
    expect(reset.config.furniture.loungeType).toBe("sofa");
  });

  it("normalizes character aliases, color presets, and window preferences", () => {
    const char = normalizeDesktopPetCharacterConfig({
      name: "ネオンちゃん",
      hairStyle: "ショートボブ",
      clothesStyle: "メイド服",
      clothesColor: "#2D1B4E",
      accentColor: "cyber_cyan",
      accessories: ["ネコミミ", "メガネ", "cat_ears"],
    });
    expect(char.hairStyle).toBe("short_bob");
    expect(char.outfitStyle).toBe("maid");
    expect(char.outfitColor).toBe("#2D1B4E");
    expect(char.ribbonColor).toBe("cyber_cyan");
    expect(char.accessories).toEqual(["cat_ears", "glasses"]);

    expect(resolveDesktopPetColorHex("lavender", "#000000")).toBe("#B89AF8");
    expect(resolveDesktopPetColorHex("エメラルド", "#000000")).toBe("#2ECC8B");
    expect(resolveDesktopPetColorHex("#0CF", "#000000")).toBe("#00CCFF");

    const prefs = normalizeDesktopPetPreferences({
      displayMode: "full_wallpaper_room",
      showRoomBackground: false,
      scale: 5,
    });
    expect(prefs.displayMode).toBe("gadget_room");
    expect(prefs.scale).toBe(5);
  });
});

describe("DesktopPetManager lifecycle, bundle migration & cross-platform safety", () => {
  it("reports supported=false cleanly on Windows and Linux without touching disk or processes", async () => {
    const dataDir = makeTempDir("conductor-pet-win-");
    const winMgr = new DesktopPetManager({
      conductorDataDir: dataDir,
      platform: "win32",
      watchWorkspace: false,
    });
    const st = winMgr.getState();
    expect(st.supported).toBe(false);
    expect(st.enabled).toBe(false);
    expect(st.running).toBe(false);
    expect(fs.existsSync(path.join(dataDir, "desktop-pet"))).toBe(false);

    const ctrlRes = await winMgr.control({ action: "start" });
    expect(ctrlRes.ok).toBe(false);
    winMgr.dispose();
  });

  it("migrates a legacy external ConductorPetApp process to Conductor's integrated bundle on start and stops on shutdown", async () => {
    const rootDir = makeTempDir("conductor-pet-root-");
    const dataDir = path.join(rootDir, "conductor-data");
    const fakeBundle = path.join(rootDir, "dist", "ConductorPet.app");
    const fakeBin = path.join(fakeBundle, "Contents", "MacOS", "ConductorPetApp");
    fs.mkdirSync(path.dirname(fakeBin), { recursive: true });
    fs.writeFileSync(fakeBin, "#!/bin/sh\n", { mode: 0o755 });

    const petDir = path.join(dataDir, "desktop-pet");
    fs.mkdirSync(petDir, { recursive: true });
    // Seed a legacy status.json pointing to an old external repository bundle
    fs.writeFileSync(
      path.join(petDir, "status.json"),
      JSON.stringify({
        running: true,
        pid: 41111,
        bundlePath: "/legacy/external-repo/dist/ConductorPet.app",
        dataDirectory: petDir,
      }),
      "utf8",
    );

    let running: DesktopPetProcessInfo[] = [
      { pid: 41111, executablePath: "/legacy/external-repo/dist/ConductorPet.app/Contents/MacOS/ConductorPetApp" },
    ];
    const terminated: Array<{ pid: number; signal: string }> = [];
    const launched: Array<{ exec: string; env: NodeJS.ProcessEnv }> = [];

    const mockDriver: DesktopPetProcessDriver = {
      async listRunningProcesses() {
        return [...running];
      },
      listRunningPidsSync() {
        return running.map((p) => p.pid);
      },
      async launchExecutable(executablePath, env) {
        launched.push({ exec: executablePath, env });
        running = [{ pid: 52222, executablePath }];
        fs.writeFileSync(
          path.join(petDir, "status.json"),
          JSON.stringify({
            running: true,
            pid: 52222,
            bundlePath: fakeBundle,
            dataDirectory: petDir,
          }),
          "utf8",
        );
      },
      terminatePid(pid, signal) {
        terminated.push({ pid, signal });
        running = running.filter((p) => p.pid !== pid);
      },
    };

    const mgr = new DesktopPetManager({
      conductorDataDir: dataDir,
      repoRootDir: rootDir,
      platform: "darwin",
      enabled: true,
      stopOnQuit: true,
      autoManageProcess: false,
      watchWorkspace: false,
      processDriver: mockDriver,
    });

    const startRes = await mgr.start();
    expect(startRes.ok).toBe(true);
    expect(terminated).toEqual([{ pid: 41111, signal: "SIGTERM" }]);
    expect(launched).toHaveLength(1);
    expect(launched[0]!.exec).toBe(fakeBin);
    expect(launched[0]!.env.CONDUCTOR_DATA_DIR).toBe(dataDir);
    expect(launched[0]!.env.CONDUCTOR_PET_DIR).toBe(petDir);
    expect(startRes.state.running).toBe(true);
    expect(startRes.state.pid).toBe(52222);

    const stopRes = await mgr.stop();
    expect(stopRes.ok).toBe(true);
    expect(stopRes.state.running).toBe(false);
    mgr.dispose();
  });
});

describe("ConductorController MCP tools & SettingsModal UI for Desktop Pet", () => {
  it("exposes get_desktop_pet_status, control_desktop_pet, customize_desktop_pet, and get_settings/update_settings(desktop_pet)", async () => {
    const dataDir = makeTempDir("conductor-pet-mcp-");
    const spriteSrc = path.join(dataDir, "sample_idle.png");
    fs.writeFileSync(
      spriteSrc,
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );

    const store = new StateStore(dataDir);
    const controller = new ConductorController({
      store,
      browser: makeStubBrowser(),
      onSnapshot: () => {},
      desktopPetOptions: {
        platform: "darwin",
        autoManageProcess: false,
        watchWorkspace: false,
      },
    });
    activeControllers.push(controller);

    const server = new LocalMCPServer(
      conductorMCPTools(),
      (name, args, ctx) =>
        (
          controller as unknown as {
            handleMCPToolCall: (
              n: string,
              a: Record<string, unknown>,
              c?: unknown,
            ) => Promise<{ text: string; isError?: boolean }>;
          }
        ).handleMCPToolCall(name, args, ctx),
    );
    const mcpUrl = await server.start();
    activeServers.push(server);

    expect(getFriendlyToolLabel("get_desktop_pet_status", "ja")).toBe("ペットの状態を確認");
    expect(getFriendlyToolLabel("control_desktop_pet", "ja")).toBe("ペットを操作");
    expect(getFriendlyToolLabel("customize_desktop_pet", "ja")).toBe("ペットを模様替え・着せ替え");
    expect(getFriendlyToolLabel("customize_desktop_pet", "en")).toBe("Customize Desktop Pet");

    const discovery = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${server.bearerToken}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(discovery.status).toBe(200);
    expect((await discovery.json()).result.tools).toContainEqual(expect.objectContaining({
      name: "customize_desktop_pet",
      inputSchema: expect.objectContaining({
        properties: expect.objectContaining({ motion_prompt: expect.objectContaining({ type: "string" }) }),
      }),
    }));

    // 1. Read initial status
    const statusRes = await callMcpTool(mcpUrl, server.bearerToken, "get_desktop_pet_status");
    expect(statusRes.isError).toBe(false);
    const initialPet = statusRes.payload.desktop_pet as Record<string, unknown>;
    expect(initialPet.supported).toBe(true);

    // 2. 動き、部屋、外見、台詞、スプライトを同時に変更する。
    const customRes = await callMcpTool(mcpUrl, server.bearerToken, "customize_desktop_pet", {
      motion_prompt: "ゆっくり歩いて、待機中にたまにジャンプ、作業中はじっとして",
      room_prompt: "夜のサイバーパンクな書斎、デュアルモニターと猫を追加",
      character: {
        name: "Neon-chan",
        custom_dialogues: { greeting: "Hello!" },
        hair_style: "short_bob",
        hair_color: "#B89AF8",
        outfit_style: "maid",
        accessories: ["cat_ears", "glasses"],
      },
      install_sprites: [{ target_name: "idle_0", source_path: spriteSrc }],
    });
    expect(customRes.isError).toBe(false);
    const expectedMotion = {
      walkSpeed: "slow", walkEnabled: true, idleMotion: "occasional_jump", workingMotion: "still",
    };
    expect(customRes.payload.motion_interpretation).toEqual({ patch: expectedMotion, unsupported: [] });
    expect(customRes.payload.desktop_pet).toMatchObject({
      preferences: expectedMotion,
      characterConfig: { customDialogues: { greeting: "Hello!" } },
    });
    const updatedPet = customRes.payload.desktop_pet as {
      roomConfig: { theme: string; timeOfDay: string; furniture: { hasCat: boolean } };
      characterConfig: {
        name: string;
        hairStyle: string;
        outfitStyle: string;
        accessories: string[];
      };
      customSprites: string[];
    };
    expect(updatedPet.roomConfig.theme).toBe("cyberpunk");
    expect(updatedPet.roomConfig.timeOfDay).toBe("night");
    expect(updatedPet.roomConfig.furniture.hasCat).toBe(true);
    expect(updatedPet.characterConfig.name).toBe("Neon-chan");
    expect(updatedPet.characterConfig.hairStyle).toBe("short_bob");
    expect(updatedPet.characterConfig.outfitStyle).toBe("maid");
    expect(updatedPet.characterConfig.accessories).toEqual(["cat_ears", "glasses"]);
    expect(updatedPet.customSprites).toEqual(["idle_0.png"]);

    // 3. Update preferences via update_settings & read back via get_settings(section: "desktop_pet")
    const updSettings = await callMcpTool(mcpUrl, server.bearerToken, "update_settings", {
      desktop_pet_display_mode: "floating",
      desktop_pet_scale: 4,
      desktop_pet_walk_enabled: false,
      desktop_pet_stop_on_quit: false,
    });
    expect(updSettings.isError).toBe(false);

    const getSettings = await callMcpTool(mcpUrl, server.bearerToken, "get_settings", {
      section: "desktop_pet",
    });
    expect(getSettings.isError).toBe(false);
    const petSettings = (getSettings.payload.settings as { desktop_pet: Record<string, unknown> })
      .desktop_pet;
    expect(petSettings.display_mode).toBe("floating");
    expect(petSettings.scale).toBe(4);
    expect(petSettings.walk_enabled).toBe(false);
    expect(petSettings.walk_speed).toBe("slow");
    expect(petSettings.idle_motion).toBe("occasional_jump");
    expect(petSettings.working_motion).toBe("still");
    expect(petSettings.stop_on_quit).toBe(false);

    const petDir = path.join(dataDir, "desktop-pet");
    const savedConfigs = () =>
      ["preferences.json", "room_config.json", "character_config.json"].map((file) => {
        const configPath = path.join(petDir, file);
        return {
          content: fs.readFileSync(configPath, "utf8"),
          mtime: fs.statSync(configPath, { bigint: true }).mtimeNs,
        };
      });
    const before = savedConfigs();
    for (const [motionPrompt, patch] of [
      ["teleport", {}],
      ["walk slowly, teleport", { walkSpeed: "slow", walkEnabled: true }],
    ] as const) {
      const rejected = await callMcpTool(mcpUrl, server.bearerToken, "customize_desktop_pet", {
        motion_prompt: motionPrompt, reset_room: true, reset_character: true, clear_custom_sprites: true,
      });
      expect(rejected.isError).toBe(true);
      expect(rejected.payload.motion_interpretation).toEqual({ patch, unsupported: ["teleport"] });
      expect(savedConfigs()).toEqual(before);
      expect(fs.existsSync(path.join(petDir, "custom_sprites", "idle_0.png"))).toBe(true);
    }
    const walk = await callMcpTool(mcpUrl, server.bearerToken, "customize_desktop_pet", {
      motion_prompt: "walk slowly",
    });
    expect(walk.isError).toBe(false);
    expect(walk.payload.motion_interpretation).toEqual({
      patch: { walkSpeed: "slow", walkEnabled: true }, unsupported: [],
    });
    expect(walk.payload.desktop_pet).toMatchObject({ preferences: expectedMotion });

    // 4. Send speech bubble command via control_desktop_pet
    const sayRes = await callMcpTool(mcpUrl, server.bearerToken, "control_desktop_pet", {
      action: "say",
      text: "Hello from Conductor!",
      duration_seconds: 4,
    });
    expect(sayRes.isError).toBe(false);
    const cmdJson = JSON.parse(
      fs.readFileSync(path.join(dataDir, "desktop-pet", "command.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(cmdJson.action).toBe("say");
    expect(cmdJson.text).toBe("Hello from Conductor!");

    // 5. Render SettingsModal with Desktop Pet in both Japanese and English (zero Japanese leakage in EN)
    const petState = controller.getDesktopPetState();
    const jaHtml = renderToStaticMarkup(
      <SettingsModal
        defaultIntegrationMode="feature-branch"
        preferredLanguage="ja"
        initialTab="pet"
        projects={[]}
        desktopPet={petState}
        onClose={vi.fn()}
        onSetDefaultIntegrationMode={vi.fn()}
        onSetProjectIntegrationMode={vi.fn()}
      />,
    );
    expect(jaHtml).toContain(">ペット</h2>");
    expect(jaHtml).not.toContain("デスクトップペット");
    expect(jaHtml).toContain("お部屋の模様替え");
    expect(jaHtml).toContain("キャラクター着せ替え");

    const enPetState = {
      ...petState,
      roomConfig: {
        ...petState.roomConfig,
        lastPrompt: "cyberpunk study at night with dual monitor and cat",
      },
    };

    const enSummaryCardHtml = renderToStaticMarkup(
      <DesktopPetSummaryCard
        desktopPet={enPetState}
        locale="en"
        onOpenStudioTab={vi.fn()}
      />,
    );
    expect(enSummaryCardHtml).toContain("Desktop Pet");
    expect(enSummaryCardHtml).toContain("Customize");
    expect(enSummaryCardHtml).not.toMatch(JAPANESE_CHAR_RE);

    const enPetTabHtml = renderToStaticMarkup(
      <SettingsModal
        defaultIntegrationMode="feature-branch"
        preferredLanguage="en"
        initialTab="pet"
        projects={[]}
        desktopPet={enPetState}
        onClose={vi.fn()}
        onSetDefaultIntegrationMode={vi.fn()}
        onSetProjectIntegrationMode={vi.fn()}
      />,
    );
    expect(enPetTabHtml).toContain("Display &amp; Window");
    expect(enPetTabHtml).toContain("Room Makeover");
    expect(enPetTabHtml).toContain("Character Outfit");
    expect(enPetTabHtml).not.toMatch(JAPANESE_CHAR_RE);
  });
});
