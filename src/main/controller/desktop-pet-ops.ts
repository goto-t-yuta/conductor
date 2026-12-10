import {
  isValidDesktopPetDisplayMode,
  isValidDesktopPetScale,
  type DesktopPetControlAction,
  type DesktopPetControlInput,
  type DesktopPetControlResult,
  type DesktopPetCustomizeInput,
  type DesktopPetCustomizeResult,
  type DesktopPetPreferences,
  type DesktopPetSpriteInstallSpec,
  type DesktopPetState,
} from "../../shared/desktop-pet.js";
import type { MCPToolResult } from "../local-mcp-server.js";

export interface DesktopPetOpsContext {
  getDesktopPetState(): DesktopPetState;
  setDesktopPetEnabled(enabled: boolean): Promise<DesktopPetState>;
  setDesktopPetStopOnQuit(stopOnQuit: boolean): DesktopPetState;
  controlDesktopPet(input: DesktopPetControlInput): Promise<DesktopPetControlResult>;
  customizeDesktopPet(input: DesktopPetCustomizeInput): Promise<DesktopPetCustomizeResult>;
}

const VALID_CONTROL_ACTIONS: ReadonlySet<DesktopPetControlAction> = new Set([
  "start",
  "stop",
  "restart",
  "reload",
  "say",
  "update_preferences",
  "open_popover",
  "open_room_customizer",
  "capture_snapshot",
]);

function jsonResult(payload: Record<string, unknown>, isError = false): MCPToolResult {
  return {
    text: JSON.stringify(payload, null, 2),
    ...(isError ? { isError: true } : {}),
  };
}

export function handleGetDesktopPetStatusMcpOp(ctx: DesktopPetOpsContext): MCPToolResult {
  const state = ctx.getDesktopPetState();
  return jsonResult({
    ok: true,
    desktop_pet: state,
  });
}

export async function handleControlDesktopPetMcpOp(
  args: Record<string, unknown>,
  ctx: DesktopPetOpsContext,
): Promise<MCPToolResult> {
  const rawAction = typeof args.action === "string" ? args.action.trim() : "";

  // Allow pure lifecycle settings patch (enabled / stop_on_quit) even without explicit `action`
  const hasEnabled = typeof args.enabled === "boolean";
  const hasStopOnQuit =
    typeof args.stop_on_quit === "boolean" || typeof args.stopOnQuit === "boolean";

  if (hasStopOnQuit) {
    const nextStop =
      typeof args.stop_on_quit === "boolean"
        ? args.stop_on_quit
        : (args.stopOnQuit as boolean);
    ctx.setDesktopPetStopOnQuit(nextStop);
  }

  if (hasEnabled && !rawAction) {
    const st = await ctx.setDesktopPetEnabled(args.enabled as boolean);
    return jsonResult({ ok: true, desktop_pet: st });
  }

  if (!rawAction || !VALID_CONTROL_ACTIONS.has(rawAction as DesktopPetControlAction)) {
    return jsonResult(
      {
        ok: false,
        error: `Invalid or missing \`action\`: '${rawAction}'. Expected one of: ${[...VALID_CONTROL_ACTIONS].join(", ")} (or pass \`enabled: true|false\`).`,
      },
      true,
    );
  }

  if (hasEnabled) {
    await ctx.setDesktopPetEnabled(args.enabled as boolean);
  }

  const action = rawAction as DesktopPetControlAction;
  const prefsPatch: Partial<Omit<DesktopPetPreferences, "version">> = {};
  const rawDisplayMode = args.display_mode ?? args.displayMode;
  if (rawDisplayMode !== undefined) {
    if (!isValidDesktopPetDisplayMode(rawDisplayMode)) {
      return jsonResult(
        {
          ok: false,
          error: `Invalid display_mode '${String(rawDisplayMode)}'. Expected: full_wallpaper_room | gadget_room | floating.`,
        },
        true,
      );
    }
    prefsPatch.displayMode = rawDisplayMode;
  }

  const rawScale = args.scale;
  if (rawScale !== undefined) {
    if (!isValidDesktopPetScale(rawScale)) {
      return jsonResult(
        {
          ok: false,
          error: `Invalid scale '${String(rawScale)}'. Expected integer 2, 3, 4, or 5.`,
        },
        true,
      );
    }
    prefsPatch.scale = rawScale;
  }

  const rawVisible = args.visible ?? args.is_pet_visible ?? args.isPetVisible;
  if (typeof rawVisible === "boolean") {
    prefsPatch.isPetVisible = rawVisible;
  }
  const rawShowRoom = args.show_room ?? args.show_room_background ?? args.showRoomBackground;
  if (typeof rawShowRoom === "boolean") {
    prefsPatch.showRoomBackground = rawShowRoom;
  }
  const rawWalk = args.walk_enabled ?? args.walkEnabled;
  if (typeof rawWalk === "boolean") {
    prefsPatch.walkEnabled = rawWalk;
  }
  const rawAutoEvac =
    args.auto_evacuate ?? args.auto_evacuate_to_menu_bar ?? args.autoEvacuateToMenuBar;
  if (typeof rawAutoEvac === "boolean") {
    prefsPatch.autoEvacuateToMenuBar = rawAutoEvac;
  }
  const rawAllSpaces = args.join_all_spaces ?? args.joinAllSpaces;
  if (typeof rawAllSpaces === "boolean") {
    prefsPatch.joinAllSpaces = rawAllSpaces;
  }
  const rawManualMenu = args.manual_stay_in_menu_bar ?? args.manualStayInMenuBar;
  if (typeof rawManualMenu === "boolean") {
    prefsPatch.manualStayInMenuBar = rawManualMenu;
  }

  const res = await ctx.controlDesktopPet({
    action,
    ...(typeof args.text === "string" ? { text: args.text } : {}),
    ...(typeof (args.duration_seconds ?? args.durationSeconds) === "number"
      ? { durationSeconds: (args.duration_seconds ?? args.durationSeconds) as number }
      : {}),
    ...(Object.keys(prefsPatch).length > 0 ? { preferences: prefsPatch } : {}),
    ...(typeof (args.output_path ?? args.outputPath) === "string"
      ? { outputPath: (args.output_path ?? args.outputPath) as string }
      : {}),
    ...(typeof (args.build_if_missing ?? args.buildIfMissing) === "boolean"
      ? { buildIfMissing: (args.build_if_missing ?? args.buildIfMissing) as boolean }
      : {}),
  });

  if (!res.ok) {
    return jsonResult(
      {
        ok: false,
        error: res.error ?? "Desktop Pet control failed.",
        desktop_pet: res.state,
      },
      true,
    );
  }

  return jsonResult({
    ok: true,
    action,
    ...(res.snapshotPath ? { snapshot_path: res.snapshotPath } : {}),
    ...(res.snapshotBytes !== undefined ? { snapshot_bytes: res.snapshotBytes } : {}),
    desktop_pet: res.state,
  });
}

export async function handleCustomizeDesktopPetMcpOp(
  args: Record<string, unknown>,
  ctx: DesktopPetOpsContext,
): Promise<MCPToolResult> {
  const roomPrompt =
    typeof args.room_prompt === "string"
      ? args.room_prompt
      : typeof args.roomPrompt === "string"
        ? args.roomPrompt
        : undefined;
  const motionPrompt = args.motion_prompt !== undefined ? args.motion_prompt : args.motionPrompt;
  if (motionPrompt !== undefined && typeof motionPrompt !== "string") {
    return jsonResult({ ok: false, error: "motion_prompt must be a string." }, true);
  }
  const resetRoom = Boolean(args.reset_room ?? args.resetRoom);
  const resetCharacter = Boolean(args.reset_character ?? args.resetCharacter);
  const clearCustomSprites = Boolean(args.clear_custom_sprites ?? args.clearCustomSprites);

  let room: DesktopPetCustomizeInput["room"];
  if (args.room && typeof args.room === "object" && !Array.isArray(args.room)) {
    const r = args.room as Record<string, unknown>;
    const fRaw =
      r.furniture && typeof r.furniture === "object" && !Array.isArray(r.furniture)
        ? (r.furniture as Record<string, unknown>)
        : undefined;
    const cRaw =
      r.custom_colors ?? r.customColors;

    room = {
      ...(typeof r.theme === "string" ? { theme: r.theme as NonNullable<typeof room>["theme"] } : {}),
      ...(typeof (r.time_of_day ?? r.timeOfDay) === "string"
        ? { timeOfDay: (r.time_of_day ?? r.timeOfDay) as NonNullable<typeof room>["timeOfDay"] }
        : {}),
      ...(typeof r.weather === "string"
        ? { weather: r.weather as NonNullable<typeof room>["weather"] }
        : {}),
      ...(typeof r.lighting === "string"
        ? { lighting: r.lighting as NonNullable<typeof room>["lighting"] }
        : {}),
      ...(fRaw
        ? {
            furniture: {
              ...(typeof (fRaw.has_window ?? fRaw.hasWindow) === "boolean"
                ? { hasWindow: (fRaw.has_window ?? fRaw.hasWindow) as boolean }
                : {}),
              ...(typeof (fRaw.has_desk ?? fRaw.hasDesk) === "boolean"
                ? { hasDesk: (fRaw.has_desk ?? fRaw.hasDesk) as boolean }
                : {}),
              ...(typeof (fRaw.dual_monitor ?? fRaw.dualMonitor) === "boolean"
                ? { dualMonitor: (fRaw.dual_monitor ?? fRaw.dualMonitor) as boolean }
                : {}),
              ...(typeof (fRaw.has_bookshelf ?? fRaw.hasBookshelf) === "boolean"
                ? { hasBookshelf: (fRaw.has_bookshelf ?? fRaw.hasBookshelf) as boolean }
                : {}),
              ...(typeof (fRaw.plant_level ?? fRaw.plantLevel) === "number"
                ? { plantLevel: (fRaw.plant_level ?? fRaw.plantLevel) as number }
                : {}),
              ...(typeof (fRaw.has_rug ?? fRaw.hasRug) === "boolean"
                ? { hasRug: (fRaw.has_rug ?? fRaw.hasRug) as boolean }
                : {}),
              ...(typeof (fRaw.lounge_type ?? fRaw.loungeType) === "string"
                ? {
                    loungeType: (fRaw.lounge_type ?? fRaw.loungeType) as NonNullable<
                      NonNullable<typeof room>["furniture"]
                    >["loungeType"],
                  }
                : {}),
              ...(typeof (fRaw.has_cat ?? fRaw.hasCat) === "boolean"
                ? { hasCat: (fRaw.has_cat ?? fRaw.hasCat) as boolean }
                : {}),
              ...(typeof (fRaw.has_coffee_corner ?? fRaw.hasCoffeeCorner) === "boolean"
                ? { hasCoffeeCorner: (fRaw.has_coffee_corner ?? fRaw.hasCoffeeCorner) as boolean }
                : {}),
              ...(typeof (fRaw.has_floor_lamp ?? fRaw.hasFloorLamp) === "boolean"
                ? { hasFloorLamp: (fRaw.has_floor_lamp ?? fRaw.hasFloorLamp) as boolean }
                : {}),
              ...(typeof (fRaw.has_wall_art ?? fRaw.hasWallArt) === "boolean"
                ? { hasWallArt: (fRaw.has_wall_art ?? fRaw.hasWallArt) as boolean }
                : {}),
              ...(typeof (fRaw.has_wall_clock ?? fRaw.hasWallClock) === "boolean"
                ? { hasWallClock: (fRaw.has_wall_clock ?? fRaw.hasWallClock) as boolean }
                : {}),
              ...(typeof (fRaw.has_aquarium ?? fRaw.hasAquarium) === "boolean"
                ? { hasAquarium: (fRaw.has_aquarium ?? fRaw.hasAquarium) as boolean }
                : {}),
            },
          }
        : {}),
      ...(cRaw === null
        ? { customColors: null }
        : cRaw && typeof cRaw === "object" && !Array.isArray(cRaw)
          ? {
              customColors: {
                wallHex:
                  ((cRaw as Record<string, unknown>).wall_hex as string | undefined) ??
                  ((cRaw as Record<string, unknown>).wallHex as string | undefined),
                floorHex:
                  ((cRaw as Record<string, unknown>).floor_hex as string | undefined) ??
                  ((cRaw as Record<string, unknown>).floorHex as string | undefined),
                rugHex:
                  ((cRaw as Record<string, unknown>).rug_hex as string | undefined) ??
                  ((cRaw as Record<string, unknown>).rugHex as string | undefined),
                accentHex:
                  ((cRaw as Record<string, unknown>).accent_hex as string | undefined) ??
                  ((cRaw as Record<string, unknown>).accentHex as string | undefined),
              },
            }
          : {}),
      ...("custom_background_image_path" in r || "customBackgroundImagePath" in r
        ? {
            customBackgroundImagePath:
              (r.custom_background_image_path as string | null | undefined) ??
              (r.customBackgroundImagePath as string | null | undefined) ??
              null,
          }
        : {}),
    };
  }

  let character: DesktopPetCustomizeInput["character"];
  if (args.character && typeof args.character === "object" && !Array.isArray(args.character)) {
    const c = args.character as Record<string, unknown>;
    const rawDialogues = c.custom_dialogues ?? c.customDialogues;
    character = {
      ...(typeof c.name === "string" ? { name: c.name } : {}),
      ...(typeof (c.hair_style ?? c.hairStyle) === "string"
        ? { hairStyle: (c.hair_style ?? c.hairStyle) as string }
        : {}),
      ...(typeof (c.hair_color ?? c.hairColor) === "string"
        ? { hairColor: (c.hair_color ?? c.hairColor) as string }
        : {}),
      ...(typeof (c.eye_color ?? c.eyeColor) === "string"
        ? { eyeColor: (c.eye_color ?? c.eyeColor) as string }
        : {}),
      ...("skin_tone" in c || "skinTone" in c
        ? { skinTone: ((c.skin_tone ?? c.skinTone) as string | null) ?? null }
        : {}),
      ...(typeof (c.outfit_style ?? c.outfitStyle) === "string"
        ? { outfitStyle: (c.outfit_style ?? c.outfitStyle) as string }
        : {}),
      ...(typeof (c.outfit_color ?? c.outfitColor) === "string"
        ? { outfitColor: (c.outfit_color ?? c.outfitColor) as string }
        : {}),
      ...(typeof (c.ribbon_color ?? c.ribbonColor) === "string"
        ? { ribbonColor: (c.ribbon_color ?? c.ribbonColor) as string }
        : {}),
      ...("collar_bow_color" in c || "collarBowColor" in c
        ? { collarBowColor: ((c.collar_bow_color ?? c.collarBowColor) as string | null) ?? null }
        : {}),
      ...("shoe_color" in c || "shoeColor" in c
        ? { shoeColor: ((c.shoe_color ?? c.shoeColor) as string | null) ?? null }
        : {}),
      ...(Array.isArray(c.accessories)
        ? { accessories: c.accessories.filter((x): x is string => typeof x === "string") }
        : {}),
      ...(rawDialogues === null
        ? { customDialogues: null }
        : rawDialogues && typeof rawDialogues === "object" && !Array.isArray(rawDialogues)
          ? {
              customDialogues: {
                greeting: (rawDialogues as Record<string, unknown>).greeting as string | undefined,
                idle: (rawDialogues as Record<string, unknown>).idle as string[] | undefined,
                working: (rawDialogues as Record<string, unknown>).working as string[] | undefined,
                needsInput: ((rawDialogues as Record<string, unknown>).needs_input ??
                  (rawDialogues as Record<string, unknown>).needsInput) as string[] | undefined,
                needsReview: ((rawDialogues as Record<string, unknown>).needs_review ??
                  (rawDialogues as Record<string, unknown>).needsReview) as string[] | undefined,
                failed: (rawDialogues as Record<string, unknown>).failed as string[] | undefined,
                sleep: (rawDialogues as Record<string, unknown>).sleep as string[] | undefined,
                pickedUp: ((rawDialogues as Record<string, unknown>).picked_up ??
                  (rawDialogues as Record<string, unknown>).pickedUp) as string[] | undefined,
                landing: (rawDialogues as Record<string, unknown>).landing as string[] | undefined,
              },
            }
          : {}),
      ...(typeof (c.use_custom_sprites ?? c.useCustomSprites) === "boolean"
        ? { useCustomSprites: (c.use_custom_sprites ?? c.useCustomSprites) as boolean }
        : {}),
      ...("sprite_overrides" in c || "spriteOverrides" in c
        ? {
            spriteOverrides:
              ((c.sprite_overrides ?? c.spriteOverrides) as Record<string, string[]> | null) ??
              null,
          }
        : {}),
      ...("custom_sprite_sheet_path" in c || "customSpriteSheetPath" in c
        ? {
            customSpriteSheetPath:
              ((c.custom_sprite_sheet_path ?? c.customSpriteSheetPath) as string | null) ?? null,
          }
        : {}),
    };
  }

  let installSprites: DesktopPetSpriteInstallSpec[] | undefined;
  const rawInstall = args.install_sprites ?? args.installSprites;
  if (Array.isArray(rawInstall)) {
    installSprites = [];
    for (const item of rawInstall) {
      if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        const targetName = String(rec.target_name ?? rec.targetName ?? "").trim();
        const sourcePath = String(rec.source_path ?? rec.sourcePath ?? "").trim();
        installSprites.push({ targetName, sourcePath });
      }
    }
  }

  if (
    !resetRoom &&
    roomPrompt === undefined &&
    motionPrompt === undefined &&
    room === undefined &&
    !resetCharacter &&
    character === undefined &&
    !clearCustomSprites &&
    (!installSprites || installSprites.length === 0)
  ) {
    return jsonResult(
      {
        ok: false,
        error:
          "Provide at least one customization field (`motion_prompt`, `room_prompt`, `room`, `reset_room`, `character`, `reset_character`, `install_sprites`, or `clear_custom_sprites`).",
      },
      true,
    );
  }

  const res = await ctx.customizeDesktopPet({
    ...(motionPrompt !== undefined ? { motionPrompt } : {}),
    ...(roomPrompt !== undefined ? { roomPrompt } : {}),
    ...(resetRoom ? { resetRoom: true } : {}),
    ...(room ? { room } : {}),
    ...(resetCharacter ? { resetCharacter: true } : {}),
    ...(character ? { character } : {}),
    ...(installSprites ? { installSprites } : {}),
    ...(clearCustomSprites ? { clearCustomSprites: true } : {}),
  });

  if (!res.ok) {
    return jsonResult(
      {
        ok: false,
        error: res.error ?? "Desktop Pet customization failed.",
        ...(res.motionInterpretation ? { motion_interpretation: res.motionInterpretation } : {}),
        desktop_pet: res.state,
      },
      true,
    );
  }

  return jsonResult({
    ok: true,
    ...(res.motionInterpretation ? { motion_interpretation: res.motionInterpretation } : {}),
    ...(res.changedRoomItems ? { changed_room_items: res.changedRoomItems } : {}),
    ...(res.installedSprites ? { installed_sprites: res.installedSprites } : {}),
    ...(res.removedSprites ? { removed_sprites: res.removedSprites } : {}),
    desktop_pet: res.state,
  });
}
