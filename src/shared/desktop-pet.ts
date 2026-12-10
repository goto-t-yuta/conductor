export type DesktopPetDisplayMode = "full_wallpaper_room" | "gadget_room" | "floating";
export type DesktopPetScale = 2 | 3 | 4 | 5;

export type DesktopPetRoomTheme =
  | "cozy_wood"
  | "cafe"
  | "cyberpunk"
  | "botanical"
  | "pastel"
  | "washitsu"
  | "minimal";

export type DesktopPetTimeOfDay = "auto" | "morning" | "day" | "sunset" | "night";
export type DesktopPetWeather = "clear" | "rain" | "snow";
export type DesktopPetLighting = "natural" | "warm" | "neon" | "dim";
export type DesktopPetLoungeType = "sofa" | "bed" | "kotatsu" | "none";

export type DesktopPetHairStyle =
  | "twintails"
  | "short_bob"
  | "long_straight"
  | "ponytail"
  | "twin_buns";

export type DesktopPetOutfitStyle =
  | "conductor_uniform"
  | "hoodie"
  | "maid"
  | "cardigan"
  | "sailor";

export type DesktopPetAccessory =
  | "cat_ears"
  | "headphones"
  | "glasses"
  | "beret"
  | "crown"
  | "halo"
  | "flower_clip"
  | "scarf";

export interface DesktopPetMotion {
  walkSpeed: "slow" | "normal" | "fast";
  idleMotion: "default" | "occasional_jump";
  workingMotion: "default" | "still";
}

export type DesktopPetMotionPatch = Partial<DesktopPetMotion & { walkEnabled: boolean }>;

export interface DesktopPetMotionInterpretation {
  patch: DesktopPetMotionPatch;
  unsupported: string[];
}

export interface DesktopPetPreferences extends DesktopPetMotion {
  version: number;
  displayMode: DesktopPetDisplayMode;
  isPetVisible: boolean;
  showRoomBackground: boolean;
  scale: DesktopPetScale;
  walkEnabled: boolean;
  autoEvacuateToMenuBar: boolean;
  joinAllSpaces: boolean;
  manualStayInMenuBar: boolean;
}

export interface DesktopPetRoomFurniture {
  hasWindow: boolean;
  hasDesk: boolean;
  dualMonitor: boolean;
  hasBookshelf: boolean;
  plantLevel: number; // 0..3
  hasRug: boolean;
  loungeType: DesktopPetLoungeType;
  hasCat: boolean;
  hasCoffeeCorner: boolean;
  hasFloorLamp: boolean;
  hasWallArt: boolean;
  hasWallClock: boolean;
  hasAquarium: boolean;
}

export interface DesktopPetRoomCustomColors {
  wallHex?: string | null;
  floorHex?: string | null;
  rugHex?: string | null;
  accentHex?: string | null;
}

export interface DesktopPetRoomConfig {
  version: number;
  theme: DesktopPetRoomTheme;
  timeOfDay: DesktopPetTimeOfDay;
  weather: DesktopPetWeather;
  lighting: DesktopPetLighting;
  furniture: DesktopPetRoomFurniture;
  customColors?: DesktopPetRoomCustomColors | null;
  customBackgroundImagePath?: string | null;
  lastPrompt?: string | null;
}

export interface DesktopPetCustomDialogues {
  greeting?: string | null;
  idle?: string[] | null;
  working?: string[] | null;
  needsInput?: string[] | null;
  needsReview?: string[] | null;
  failed?: string[] | null;
  sleep?: string[] | null;
  pickedUp?: string[] | null;
  landing?: string[] | null;
}

export interface DesktopPetCharacterConfig {
  version: number;
  name: string;
  hairStyle: DesktopPetHairStyle;
  hairColor: string;
  eyeColor: string;
  skinTone?: string | null;
  outfitStyle: DesktopPetOutfitStyle;
  outfitColor: string;
  ribbonColor: string;
  collarBowColor?: string | null;
  shoeColor?: string | null;
  accessories: DesktopPetAccessory[];
  customDialogues?: DesktopPetCustomDialogues | null;
  useCustomSprites: boolean;
  spriteOverrides?: Record<string, string[]> | null;
  customSpriteSheetPath?: string | null;
  lastPrompt?: string | null;
}

export interface DesktopPetRuntimeStatus {
  running: boolean;
  pid: number;
  bundlePath: string;
  updatedAt: string;
  dataDirectory: string;
  displayMode: string;
  isPetVisible: boolean;
  showRoomBackground: boolean;
  scale?: number;
  walkEnabled?: boolean;
  walkSpeed?: DesktopPetMotion["walkSpeed"];
  idleMotion?: DesktopPetMotion["idleMotion"];
  workingMotion?: DesktopPetMotion["workingMotion"];
  autoEvacuateToMenuBar?: boolean;
  joinAllSpaces?: boolean;
  manualStayInMenuBar?: boolean;
  isInMenuBar: boolean;
  animationState: string;
  roomTheme: string;
  roomTimeOfDay: string;
  roomWeather: string;
  customBackgroundImagePath?: string | null;
  characterName: string;
  hairStyle: string;
  hairColor: string;
  eyeColor: string;
  outfitStyle: string;
  outfitColor: string;
  accessories: string[];
  activeCustomSprites: string[];
  hotReloadCount: number;
  lastHotReloadAt?: string | null;
  lastReloadError?: string | null;
}

export interface DesktopPetPaths {
  dataDir: string;
  preferencesFile: string;
  roomConfigFile: string;
  characterConfigFile: string;
  customSpritesDir: string;
  statusFile: string;
  commandFile: string;
  appBundlePath: string;
}

export interface DesktopPetState {
  supported: boolean;
  enabled: boolean;
  stopOnQuit: boolean;
  running: boolean;
  pid: number | null;
  appBundleExists: boolean;
  paths: DesktopPetPaths;
  preferences: DesktopPetPreferences;
  roomConfig: DesktopPetRoomConfig;
  characterConfig: DesktopPetCharacterConfig;
  customSprites: string[];
  runtimeStatus: DesktopPetRuntimeStatus | null;
  lastError: string | null;
}

export type DesktopPetControlAction =
  | "start"
  | "stop"
  | "restart"
  | "reload"
  | "say"
  | "update_preferences"
  | "open_popover"
  | "open_room_customizer"
  | "capture_snapshot";

export interface DesktopPetControlInput {
  action: DesktopPetControlAction;
  text?: string;
  durationSeconds?: number;
  preferences?: Partial<Omit<DesktopPetPreferences, "version">>;
  outputPath?: string;
  buildIfMissing?: boolean;
}

export interface DesktopPetControlResult {
  ok: boolean;
  state: DesktopPetState;
  snapshotPath?: string;
  snapshotBytes?: number;
  error?: string;
}

export interface DesktopPetSpriteInstallSpec {
  targetName: string;
  sourcePath: string;
}

export interface DesktopPetCustomizeInput {
  motionPrompt?: string;
  roomPrompt?: string;
  resetRoom?: boolean;
  room?: {
    theme?: DesktopPetRoomTheme;
    timeOfDay?: DesktopPetTimeOfDay;
    weather?: DesktopPetWeather;
    lighting?: DesktopPetLighting;
    furniture?: Partial<DesktopPetRoomFurniture>;
    customColors?: DesktopPetRoomCustomColors | null;
    customBackgroundImagePath?: string | null;
  };
  resetCharacter?: boolean;
  character?: {
    name?: string;
    hairStyle?: DesktopPetHairStyle | string;
    hairColor?: string;
    eyeColor?: string;
    skinTone?: string | null;
    outfitStyle?: DesktopPetOutfitStyle | string;
    outfitColor?: string;
    ribbonColor?: string;
    collarBowColor?: string | null;
    shoeColor?: string | null;
    accessories?: Array<DesktopPetAccessory | string>;
    customDialogues?: DesktopPetCustomDialogues | null;
    useCustomSprites?: boolean;
    spriteOverrides?: Record<string, string[]> | null;
    customSpriteSheetPath?: string | null;
  };
  installSprites?: DesktopPetSpriteInstallSpec[];
  clearCustomSprites?: boolean;
}

export interface DesktopPetCustomizeResult {
  ok: boolean;
  motionInterpretation?: DesktopPetMotionInterpretation;
  state: DesktopPetState;
  changedRoomItems?: string[];
  installedSprites?: string[];
  removedSprites?: string[];
  error?: string;
}

export const DEFAULT_DESKTOP_PET_ENABLED_MACOS = false;
export const DEFAULT_DESKTOP_PET_STOP_ON_QUIT = true;

export const DESKTOP_PET_DISPLAY_MODES: readonly DesktopPetDisplayMode[] = [
  "full_wallpaper_room",
  "gadget_room",
  "floating",
] as const;

export const DESKTOP_PET_SCALES: readonly DesktopPetScale[] = [2, 3, 4, 5] as const;

export const DESKTOP_PET_ROOM_THEMES: readonly DesktopPetRoomTheme[] = [
  "cozy_wood",
  "cafe",
  "cyberpunk",
  "botanical",
  "pastel",
  "washitsu",
  "minimal",
] as const;

export const DESKTOP_PET_TIMES_OF_DAY: readonly DesktopPetTimeOfDay[] = [
  "auto",
  "morning",
  "day",
  "sunset",
  "night",
] as const;

export const DESKTOP_PET_WEATHERS: readonly DesktopPetWeather[] = [
  "clear",
  "rain",
  "snow",
] as const;

export const DESKTOP_PET_LIGHTINGS: readonly DesktopPetLighting[] = [
  "natural",
  "warm",
  "neon",
  "dim",
] as const;

export const DESKTOP_PET_LOUNGE_TYPES: readonly DesktopPetLoungeType[] = [
  "sofa",
  "bed",
  "kotatsu",
  "none",
] as const;

export const DESKTOP_PET_HAIR_STYLES: readonly DesktopPetHairStyle[] = [
  "twintails",
  "short_bob",
  "long_straight",
  "ponytail",
  "twin_buns",
] as const;

export const DESKTOP_PET_OUTFIT_STYLES: readonly DesktopPetOutfitStyle[] = [
  "conductor_uniform",
  "hoodie",
  "maid",
  "cardigan",
  "sailor",
] as const;

export const DESKTOP_PET_ACCESSORIES: readonly DesktopPetAccessory[] = [
  "cat_ears",
  "headphones",
  "glasses",
  "beret",
  "crown",
  "halo",
  "flower_clip",
  "scarf",
] as const;

export const DEFAULT_DESKTOP_PET_PREFERENCES: DesktopPetPreferences = {
  version: 1,
  displayMode: "full_wallpaper_room",
  isPetVisible: true,
  showRoomBackground: true,
  scale: 3,
  walkEnabled: true,
  walkSpeed: "normal",
  idleMotion: "default",
  workingMotion: "default",
  autoEvacuateToMenuBar: true,
  joinAllSpaces: true,
  manualStayInMenuBar: false,
};

export const DEFAULT_DESKTOP_PET_ROOM_CONFIG: DesktopPetRoomConfig = {
  version: 1,
  theme: "cozy_wood",
  timeOfDay: "auto",
  weather: "clear",
  lighting: "warm",
  furniture: {
    hasWindow: true,
    hasDesk: true,
    dualMonitor: false,
    hasBookshelf: true,
    plantLevel: 1,
    hasRug: true,
    loungeType: "sofa",
    hasCat: false,
    hasCoffeeCorner: true,
    hasFloorLamp: true,
    hasWallArt: true,
    hasWallClock: true,
    hasAquarium: false,
  },
};

export const DEFAULT_DESKTOP_PET_CHARACTER_CONFIG: DesktopPetCharacterConfig = {
  version: 1,
  name: "コンダクターちゃん",
  hairStyle: "twintails",
  hairColor: "#EC94A0",
  eyeColor: "#3A88D8",
  outfitStyle: "conductor_uniform",
  outfitColor: "#344274",
  ribbonColor: "#4ED2F8",
  accessories: [],
  useCustomSprites: true,
};

export const DESKTOP_PET_NAMED_COLORS: Readonly<Record<string, string>> = {
  sakura: "#EC94A0",
  sakura_chestnut: "#EC94A0",
  pink: "#F48FB1",
  pastel_pink: "#FFB3C6",
  hot_pink: "#FF5C93",
  blonde: "#F6CF65",
  gold: "#F4C44E",
  golden: "#F4C44E",
  silver: "#D8DEE9",
  white: "#F2F4F8",
  platinum: "#E6ECF5",
  black: "#353242",
  raven: "#2A2838",
  charcoal: "#3F4252",
  brown: "#8D5B4C",
  chocolate: "#6E4337",
  chestnut: "#9C5E4E",
  mint: "#7CE8C8",
  emerald: "#2ECC8B",
  green: "#3EB489",
  forest: "#2B5B4E",
  lavender: "#B89AF8",
  violet: "#8A5CF6",
  purple: "#7C4DFF",
  sky_blue: "#68C4FF",
  cyan: "#4ED2F8",
  cyber_cyan: "#00E5FF",
  sapphire: "#3A88D8",
  blue: "#3B7DDD",
  navy: "#344274",
  crimson: "#C93B5B",
  ruby: "#E03E63",
  red: "#E24A5F",
  coral: "#FF5886",
  amber: "#F29F38",
  orange: "#F5824A",
  cream: "#F3E8D6",
  beige: "#E5D2B8",
  fair: "#FFEBDC",
  peach: "#FFE1CE",
  warm: "#F7D3BA",
  tan: "#DDA782",
  桜ピンク: "#EC94A0",
  ピンク: "#F48FB1",
  金髪: "#F6CF65",
  ゴールド: "#F4C44E",
  銀髪: "#D8DEE9",
  シルバー: "#D8DEE9",
  白: "#F2F4F8",
  黒: "#353242",
  黒髪: "#353242",
  茶髪: "#8D5B4C",
  ブラウン: "#8D5B4C",
  ミント: "#7CE8C8",
  エメラルド: "#2ECC8B",
  緑: "#3EB489",
  ラベンダー: "#B89AF8",
  紫: "#8A5CF6",
  水色: "#68C4FF",
  シアン: "#4ED2F8",
  青: "#3B7DDD",
  ネイビー: "#344274",
  紺: "#344274",
  赤: "#C93B5B",
  ルビー: "#E03E63",
  琥珀: "#F29F38",
  オレンジ: "#F5824A",
  クリーム: "#F3E8D6",
};

export const DESKTOP_PET_SWATCH_PALETTE: ReadonlyArray<{ id: string; hex: string }> = [
  { id: "sakura", hex: "#EC94A0" },
  { id: "blonde", hex: "#F6CF65" },
  { id: "silver", hex: "#D8DEE9" },
  { id: "black", hex: "#353242" },
  { id: "brown", hex: "#8D5B4C" },
  { id: "lavender", hex: "#B89AF8" },
  { id: "mint", hex: "#7CE8C8" },
  { id: "emerald", hex: "#2ECC8B" },
  { id: "cyan", hex: "#4ED2F8" },
  { id: "sapphire", hex: "#3A88D8" },
  { id: "navy", hex: "#344274" },
  { id: "crimson", hex: "#C93B5B" },
];

export interface DesktopPetPromptPreset {
  id: string;
  promptJa: string;
  promptEn: string;
}

export const DESKTOP_PET_PROMPT_PRESETS: readonly DesktopPetPromptPreset[] = [
  {
    id: "cyberpunk_night",
    promptJa: "夜のサイバーパンクな書斎、デュアルモニターと猫を追加",
    promptEn: "cyberpunk study at night with neon lighting, dual monitor and cat",
  },
  {
    id: "warm_cafe",
    promptJa: "カフェ風の温かい部屋、植物多めとコーヒー",
    promptEn: "warm cafe room at sunset with many plants and coffee",
  },
  {
    id: "washitsu_kotatsu",
    promptJa: "和風の畳とこたつの部屋、猫と観葉植物",
    promptEn: "washitsu tatami room with kotatsu, cat and plants",
  },
  {
    id: "pastel_aquarium",
    promptJa: "パステルピンクの可愛い部屋、ベッドと水槽と猫を追加",
    promptEn: "pastel kawaii room with bed, aquarium and cat",
  },
] as const;

export function isValidDesktopPetDisplayMode(val: unknown): val is DesktopPetDisplayMode {
  return (
    typeof val === "string" &&
    (DESKTOP_PET_DISPLAY_MODES as readonly string[]).includes(val)
  );
}

export function isValidDesktopPetScale(val: unknown): val is DesktopPetScale {
  return typeof val === "number" && (DESKTOP_PET_SCALES as readonly number[]).includes(val);
}

export function isValidDesktopPetRoomTheme(val: unknown): val is DesktopPetRoomTheme {
  return (
    typeof val === "string" &&
    (DESKTOP_PET_ROOM_THEMES as readonly string[]).includes(val)
  );
}

export function isValidDesktopPetTimeOfDay(val: unknown): val is DesktopPetTimeOfDay {
  return (
    typeof val === "string" &&
    (DESKTOP_PET_TIMES_OF_DAY as readonly string[]).includes(val)
  );
}

export function isValidDesktopPetWeather(val: unknown): val is DesktopPetWeather {
  return typeof val === "string" && (DESKTOP_PET_WEATHERS as readonly string[]).includes(val);
}

export function isValidDesktopPetLighting(val: unknown): val is DesktopPetLighting {
  return typeof val === "string" && (DESKTOP_PET_LIGHTINGS as readonly string[]).includes(val);
}

export function isValidDesktopPetLoungeType(val: unknown): val is DesktopPetLoungeType {
  return (
    typeof val === "string" &&
    (DESKTOP_PET_LOUNGE_TYPES as readonly string[]).includes(val)
  );
}

export function parseDesktopPetHairStyle(raw: unknown): DesktopPetHairStyle | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;
  if ((DESKTOP_PET_HAIR_STYLES as readonly string[]).includes(cleaned)) {
    return cleaned as DesktopPetHairStyle;
  }
  switch (cleaned) {
    case "twin_tails":
    case "twin-tails":
    case "twin":
    case "ツインテ":
    case "ツインテール":
      return "twintails";
    case "bob":
    case "short":
    case "short-bob":
    case "shortbob":
    case "ボブ":
    case "ショート":
    case "ショートボブ":
      return "short_bob";
    case "long":
    case "straight":
    case "long-straight":
    case "longstraight":
    case "hime":
    case "ロング":
    case "ストレート":
    case "ロングヘア":
    case "ロングストレート":
      return "long_straight";
    case "pony":
    case "pony_tail":
    case "side_tail":
    case "sidetail":
    case "ポニテ":
    case "ポニーテール":
    case "サイドテール":
      return "ponytail";
    case "bun":
    case "buns":
    case "twin-buns":
    case "odango":
    case "お団子":
    case "おだんご":
    case "お団子ヘア":
      return "twin_buns";
    default:
      return null;
  }
}

export function parseDesktopPetOutfitStyle(raw: unknown): DesktopPetOutfitStyle | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;
  if ((DESKTOP_PET_OUTFIT_STYLES as readonly string[]).includes(cleaned)) {
    return cleaned as DesktopPetOutfitStyle;
  }
  switch (cleaned) {
    case "uniform":
    case "default":
    case "blazer":
    case "dress":
    case "制服":
    case "コンダクター制服":
    case "ワンピース":
      return "conductor_uniform";
    case "parka":
    case "casual":
    case "sweatshirt":
    case "パーカー":
    case "フーディー":
    case "私服":
      return "hoodie";
    case "maid_dress":
    case "apron":
    case "メイド":
    case "メイド服":
      return "maid";
    case "sweater":
    case "knit":
    case "カーディガン":
    case "ニット":
    case "セーター":
      return "cardigan";
    case "sailor_uniform":
    case "school":
    case "セーラー":
    case "セーラー服":
      return "sailor";
    default:
      return null;
  }
}

export function parseDesktopPetAccessory(raw: unknown): DesktopPetAccessory | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;
  if ((DESKTOP_PET_ACCESSORIES as readonly string[]).includes(cleaned)) {
    return cleaned as DesktopPetAccessory;
  }
  switch (cleaned) {
    case "catears":
    case "cat-ears":
    case "nekomimi":
    case "cat":
    case "ネコミミ":
    case "猫耳":
    case "ねこみみ":
      return "cat_ears";
    case "headphone":
    case "headset":
    case "ヘッドホン":
    case "ヘッドフォン":
    case "ヘッドセット":
      return "headphones";
    case "eyeglasses":
    case "megane":
    case "specs":
    case "メガネ":
    case "眼鏡":
    case "めがね":
      return "glasses";
    case "hat":
    case "ベレー":
    case "ベレー帽":
    case "帽子":
      return "beret";
    case "tiara":
    case "王冠":
    case "クラウン":
    case "ティアラ":
      return "crown";
    case "angel_ring":
    case "angel":
    case "天使の輪":
    case "ヘイロー":
      return "halo";
    case "flower":
    case "flower-clip":
    case "hairpin":
    case "花":
    case "花飾り":
    case "お花の髪飾り":
    case "ヘアピン":
      return "flower_clip";
    case "muffler":
    case "マフラー":
    case "スカーフ":
      return "scarf";
    default:
      return null;
  }
}

export function resolveDesktopPetColorHex(
  raw: string | null | undefined,
  fallbackHex: string,
): string {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed) {
      const preset =
        DESKTOP_PET_NAMED_COLORS[trimmed.toLowerCase()] ?? DESKTOP_PET_NAMED_COLORS[trimmed];
      const candidate = preset ?? trimmed;
      const stripped = candidate.startsWith("#") ? candidate.slice(1) : candidate;
      if (/^[0-9a-fA-F]{3}$/.test(stripped)) {
        const r = stripped[0]!;
        const g = stripped[1]!;
        const b = stripped[2]!;
        return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
      }
      if (/^[0-9a-fA-F]{6}$/.test(stripped)) {
        return `#${stripped}`.toUpperCase();
      }
    }
  }
  return fallbackHex.toUpperCase();
}

export function normalizeDesktopPetPreferences(raw: unknown): DesktopPetPreferences {
  const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rawMode = rec.displayMode;
  let displayMode: DesktopPetDisplayMode = isValidDesktopPetDisplayMode(rawMode)
    ? rawMode
    : rawMode === "desktop_background"
      ? "gadget_room"
      : DEFAULT_DESKTOP_PET_PREFERENCES.displayMode;
  const showRoomBackground =
    typeof rec.showRoomBackground === "boolean"
      ? rec.showRoomBackground
      : DEFAULT_DESKTOP_PET_PREFERENCES.showRoomBackground;
  if (!showRoomBackground && displayMode === "full_wallpaper_room") {
    displayMode = "gadget_room";
  }
  const rawScale = typeof rec.scale === "number" ? Math.round(rec.scale) : 3;
  const scale: DesktopPetScale = isValidDesktopPetScale(rawScale) ? rawScale : 3;

  return {
    version: 1,
    displayMode,
    isPetVisible:
      typeof rec.isPetVisible === "boolean"
        ? rec.isPetVisible
        : DEFAULT_DESKTOP_PET_PREFERENCES.isPetVisible,
    showRoomBackground,
    scale,
    walkSpeed: rec.walkSpeed === "slow" || rec.walkSpeed === "fast" ? rec.walkSpeed : "normal",
    idleMotion: rec.idleMotion === "occasional_jump" ? rec.idleMotion : "default",
    workingMotion: rec.workingMotion === "still" ? rec.workingMotion : "default",
    walkEnabled:
      typeof rec.walkEnabled === "boolean"
        ? rec.walkEnabled
        : DEFAULT_DESKTOP_PET_PREFERENCES.walkEnabled,
    autoEvacuateToMenuBar:
      typeof rec.autoEvacuateToMenuBar === "boolean"
        ? rec.autoEvacuateToMenuBar
        : DEFAULT_DESKTOP_PET_PREFERENCES.autoEvacuateToMenuBar,
    joinAllSpaces:
      typeof rec.joinAllSpaces === "boolean"
        ? rec.joinAllSpaces
        : DEFAULT_DESKTOP_PET_PREFERENCES.joinAllSpaces,
    manualStayInMenuBar:
      typeof rec.manualStayInMenuBar === "boolean"
        ? rec.manualStayInMenuBar
        : DEFAULT_DESKTOP_PET_PREFERENCES.manualStayInMenuBar,
  };
}

export function getDesktopPetRoomPreset(theme: DesktopPetRoomTheme): DesktopPetRoomConfig {
  const base = DEFAULT_DESKTOP_PET_ROOM_CONFIG.furniture;
  switch (theme) {
    case "cozy_wood":
      return structuredClone(DEFAULT_DESKTOP_PET_ROOM_CONFIG);
    case "cafe":
      return {
        version: 1,
        theme: "cafe",
        timeOfDay: "sunset",
        weather: "clear",
        lighting: "warm",
        furniture: { ...base, plantLevel: 2, loungeType: "sofa" },
      };
    case "cyberpunk":
      return {
        version: 1,
        theme: "cyberpunk",
        timeOfDay: "night",
        weather: "clear",
        lighting: "neon",
        furniture: { ...base, dualMonitor: true, loungeType: "bed" },
      };
    case "botanical":
      return {
        version: 1,
        theme: "botanical",
        timeOfDay: "day",
        weather: "clear",
        lighting: "natural",
        furniture: { ...base, plantLevel: 3, hasFloorLamp: false, loungeType: "sofa" },
      };
    case "pastel":
      return {
        version: 1,
        theme: "pastel",
        timeOfDay: "day",
        weather: "clear",
        lighting: "natural",
        furniture: { ...base, loungeType: "bed", hasCat: true },
      };
    case "washitsu":
      return {
        version: 1,
        theme: "washitsu",
        timeOfDay: "sunset",
        weather: "clear",
        lighting: "warm",
        furniture: {
          ...base,
          plantLevel: 2,
          hasRug: false,
          loungeType: "kotatsu",
          hasCat: true,
          hasWallClock: false,
        },
      };
    case "minimal":
      return {
        version: 1,
        theme: "minimal",
        timeOfDay: "day",
        weather: "clear",
        lighting: "natural",
        furniture: {
          ...base,
          hasBookshelf: false,
          hasCoffeeCorner: false,
          hasWallArt: false,
          loungeType: "sofa",
        },
      };
  }
}

export function normalizeDesktopPetRoomConfig(raw: unknown): DesktopPetRoomConfig {
  const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const theme: DesktopPetRoomTheme = isValidDesktopPetRoomTheme(rec.theme)
    ? rec.theme
    : DEFAULT_DESKTOP_PET_ROOM_CONFIG.theme;
  const fRaw =
    rec.furniture && typeof rec.furniture === "object"
      ? (rec.furniture as Record<string, unknown>)
      : {};
  const defF = DEFAULT_DESKTOP_PET_ROOM_CONFIG.furniture;
  const rawPlants = typeof fRaw.plantLevel === "number" ? Math.round(fRaw.plantLevel) : defF.plantLevel;

  const customColorsRaw =
    rec.customColors && typeof rec.customColors === "object"
      ? (rec.customColors as Record<string, unknown>)
      : null;
  const customColors: DesktopPetRoomCustomColors = {};
  if (customColorsRaw) {
    for (const key of ["wallHex", "floorHex", "rugHex", "accentHex"] as const) {
      const val = customColorsRaw[key];
      if (typeof val === "string" && val.trim()) {
        customColors[key] = val.trim();
      }
    }
  }
  const hasCustomColors = Object.keys(customColors).length > 0;

  return {
    version: 1,
    theme,
    timeOfDay: isValidDesktopPetTimeOfDay(rec.timeOfDay)
      ? rec.timeOfDay
      : DEFAULT_DESKTOP_PET_ROOM_CONFIG.timeOfDay,
    weather: isValidDesktopPetWeather(rec.weather)
      ? rec.weather
      : DEFAULT_DESKTOP_PET_ROOM_CONFIG.weather,
    lighting: isValidDesktopPetLighting(rec.lighting)
      ? rec.lighting
      : DEFAULT_DESKTOP_PET_ROOM_CONFIG.lighting,
    furniture: {
      hasWindow: typeof fRaw.hasWindow === "boolean" ? fRaw.hasWindow : defF.hasWindow,
      hasDesk: typeof fRaw.hasDesk === "boolean" ? fRaw.hasDesk : defF.hasDesk,
      dualMonitor: typeof fRaw.dualMonitor === "boolean" ? fRaw.dualMonitor : defF.dualMonitor,
      hasBookshelf: typeof fRaw.hasBookshelf === "boolean" ? fRaw.hasBookshelf : defF.hasBookshelf,
      plantLevel: Math.max(0, Math.min(3, rawPlants)),
      hasRug: typeof fRaw.hasRug === "boolean" ? fRaw.hasRug : defF.hasRug,
      loungeType: isValidDesktopPetLoungeType(fRaw.loungeType)
        ? fRaw.loungeType
        : defF.loungeType,
      hasCat: typeof fRaw.hasCat === "boolean" ? fRaw.hasCat : defF.hasCat,
      hasCoffeeCorner:
        typeof fRaw.hasCoffeeCorner === "boolean" ? fRaw.hasCoffeeCorner : defF.hasCoffeeCorner,
      hasFloorLamp: typeof fRaw.hasFloorLamp === "boolean" ? fRaw.hasFloorLamp : defF.hasFloorLamp,
      hasWallArt: typeof fRaw.hasWallArt === "boolean" ? fRaw.hasWallArt : defF.hasWallArt,
      hasWallClock: typeof fRaw.hasWallClock === "boolean" ? fRaw.hasWallClock : defF.hasWallClock,
      hasAquarium: typeof fRaw.hasAquarium === "boolean" ? fRaw.hasAquarium : defF.hasAquarium,
    },
    ...(hasCustomColors ? { customColors } : {}),
    ...(typeof rec.customBackgroundImagePath === "string" && rec.customBackgroundImagePath.trim()
      ? { customBackgroundImagePath: rec.customBackgroundImagePath.trim() }
      : {}),
    ...(typeof rec.lastPrompt === "string" && rec.lastPrompt.trim()
      ? { lastPrompt: rec.lastPrompt.trim() }
      : {}),
  };
}

export function normalizeDesktopPetCharacterConfig(raw: unknown): DesktopPetCharacterConfig {
  const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rawName = typeof rec.name === "string" ? rec.name.trim() : "";
  const hairStyle =
    parseDesktopPetHairStyle(rec.hairStyle) ?? DEFAULT_DESKTOP_PET_CHARACTER_CONFIG.hairStyle;
  const outfitStyle =
    parseDesktopPetOutfitStyle(rec.outfitStyle ?? rec.clothesStyle) ??
    DEFAULT_DESKTOP_PET_CHARACTER_CONFIG.outfitStyle;

  const accessories: DesktopPetAccessory[] = [];
  const seenAcc = new Set<DesktopPetAccessory>();
  if (Array.isArray(rec.accessories)) {
    for (const item of rec.accessories) {
      const parsed = parseDesktopPetAccessory(item);
      if (parsed && !seenAcc.has(parsed)) {
        seenAcc.add(parsed);
        accessories.push(parsed);
      }
    }
  }

  const rawDialogues = (rec.customDialogues ?? rec.customLines) as
    | Record<string, unknown>
    | undefined;
  let customDialogues: DesktopPetCustomDialogues | undefined;
  if (rawDialogues && typeof rawDialogues === "object") {
    const cleanList = (v: unknown): string[] | undefined => {
      if (!Array.isArray(v)) return undefined;
      const items = v
        .filter((x): x is string => typeof x === "string")
        .map((x) => x.trim())
        .filter(Boolean);
      return items.length > 0 ? items : undefined;
    };
    const nextD: DesktopPetCustomDialogues = {
      ...(typeof rawDialogues.greeting === "string" && rawDialogues.greeting.trim()
        ? { greeting: rawDialogues.greeting.trim() }
        : {}),
      ...(cleanList(rawDialogues.idle) ? { idle: cleanList(rawDialogues.idle) } : {}),
      ...(cleanList(rawDialogues.working) ? { working: cleanList(rawDialogues.working) } : {}),
      ...(cleanList(rawDialogues.needsInput)
        ? { needsInput: cleanList(rawDialogues.needsInput) }
        : {}),
      ...(cleanList(rawDialogues.needsReview)
        ? { needsReview: cleanList(rawDialogues.needsReview) }
        : {}),
      ...(cleanList(rawDialogues.failed) ? { failed: cleanList(rawDialogues.failed) } : {}),
      ...(cleanList(rawDialogues.sleep) ? { sleep: cleanList(rawDialogues.sleep) } : {}),
      ...(cleanList(rawDialogues.pickedUp)
        ? { pickedUp: cleanList(rawDialogues.pickedUp) }
        : {}),
      ...(cleanList(rawDialogues.landing) ? { landing: cleanList(rawDialogues.landing) } : {}),
    };
    if (Object.keys(nextD).length > 0) {
      customDialogues = nextD;
    }
  }

  const outfitColorRaw =
    typeof rec.outfitColor === "string" && rec.outfitColor.trim()
      ? rec.outfitColor.trim()
      : typeof rec.clothesColor === "string" && rec.clothesColor.trim()
        ? rec.clothesColor.trim()
        : DEFAULT_DESKTOP_PET_CHARACTER_CONFIG.outfitColor;

  const ribbonColorRaw =
    typeof rec.ribbonColor === "string" && rec.ribbonColor.trim()
      ? rec.ribbonColor.trim()
      : typeof rec.accentColor === "string" && rec.accentColor.trim()
        ? rec.accentColor.trim()
        : DEFAULT_DESKTOP_PET_CHARACTER_CONFIG.ribbonColor;

  return {
    version: 1,
    name: rawName || DEFAULT_DESKTOP_PET_CHARACTER_CONFIG.name,
    hairStyle,
    hairColor:
      typeof rec.hairColor === "string" && rec.hairColor.trim()
        ? rec.hairColor.trim()
        : DEFAULT_DESKTOP_PET_CHARACTER_CONFIG.hairColor,
    eyeColor:
      typeof rec.eyeColor === "string" && rec.eyeColor.trim()
        ? rec.eyeColor.trim()
        : DEFAULT_DESKTOP_PET_CHARACTER_CONFIG.eyeColor,
    ...(typeof rec.skinTone === "string" && rec.skinTone.trim()
      ? { skinTone: rec.skinTone.trim() }
      : {}),
    outfitStyle,
    outfitColor: outfitColorRaw,
    ribbonColor: ribbonColorRaw,
    ...(typeof rec.collarBowColor === "string" && rec.collarBowColor.trim()
      ? { collarBowColor: rec.collarBowColor.trim() }
      : {}),
    ...(typeof rec.shoeColor === "string" && rec.shoeColor.trim()
      ? { shoeColor: rec.shoeColor.trim() }
      : {}),
    accessories,
    ...(customDialogues ? { customDialogues } : {}),
    useCustomSprites: typeof rec.useCustomSprites === "boolean" ? rec.useCustomSprites : true,
    ...(rec.spriteOverrides && typeof rec.spriteOverrides === "object"
      ? { spriteOverrides: rec.spriteOverrides as Record<string, string[]> }
      : {}),
    ...(typeof rec.customSpriteSheetPath === "string" && rec.customSpriteSheetPath.trim()
      ? { customSpriteSheetPath: rec.customSpriteSheetPath.trim() }
      : {}),
    ...(typeof rec.lastPrompt === "string" && rec.lastPrompt.trim()
      ? { lastPrompt: rec.lastPrompt.trim() }
      : {}),
  };
}

function matchesAny(text: string, patterns: readonly string[]): boolean {
  return patterns.some((p) => text.includes(p.toLowerCase()));
}

function isNegated(text: string, targets: readonly string[]): boolean {
  const negSuffixes = ["なし", "無し", "を消", "を削除", "撤去", "なくす", "いらない", "オフ"];
  const negPrefixes = ["no ", "without ", "remove "];
  for (const target of targets) {
    const t = target.toLowerCase();
    if (!text.includes(t)) continue;
    for (const suf of negSuffixes) {
      if (text.includes(`${t}${suf}`) || text.includes(`${t}を${suf}`)) {
        return true;
      }
    }
    for (const pre of negPrefixes) {
      if (text.includes(`${pre}${t}`)) {
        return true;
      }
    }
  }
  return false;
}

function detectRoomThemeFromPrompt(lower: string): DesktopPetRoomTheme | null {
  if (
    matchesAny(lower, [
      "サイバーパンク",
      "サイバー",
      "近未来",
      "sf",
      "ハッカー",
      "cyberpunk",
      "scifi",
      "sci-fi",
      "futuristic",
    ])
  ) {
    return "cyberpunk";
  }
  if (
    matchesAny(lower, [
      "カフェ",
      "喫茶",
      "コーヒーショップ",
      "レンガ",
      "cafe",
      "coffee shop",
      "bistro",
    ])
  ) {
    return "cafe";
  }
  if (
    matchesAny(lower, [
      "和風",
      "和室",
      "和モダン",
      "畳",
      "旅館",
      "japanese",
      "tatami",
      "washitsu",
      "zen",
    ])
  ) {
    return "washitsu";
  }
  if (
    matchesAny(lower, [
      "パステル",
      "ゆめかわ",
      "ガーリー",
      "姫系",
      "かわいいピンク",
      "pastel",
      "kawaii",
      "girly",
    ])
  ) {
    return "pastel";
  }
  if (
    matchesAny(lower, ["ボタニカル", "温室", "ナチュラル植物", "森の部屋", "botanical", "greenhouse"])
  ) {
    return "botanical";
  }
  if (
    matchesAny(lower, [
      "ミニマル",
      "シンプル",
      "北欧",
      "モダン白",
      "minimal",
      "minimalist",
      "scandinavian",
      "nordic",
    ])
  ) {
    return "minimal";
  }
  if (
    matchesAny(lower, [
      "木目",
      "ウッディ",
      "木の部屋",
      "ログハウス",
      "ナチュラルな部屋",
      "woody",
      "cozy wood",
    ])
  ) {
    return "cozy_wood";
  }
  return null;
}

/**
 * TypeScript port of `RoomPromptParser.apply(prompt:to:)` in `ConductorPetCore`
 * so natural-language room customization works identically whether `ConductorPet.app` is running or stopped.
 */
export function applyDesktopPetRoomPrompt(
  rawPrompt: string,
  current: DesktopPetRoomConfig = DEFAULT_DESKTOP_PET_ROOM_CONFIG,
): { config: DesktopPetRoomConfig; changedItems: string[] } {
  const trimmed = rawPrompt.trim();
  if (!trimmed) {
    return { config: structuredClone(current), changedItems: [] };
  }
  const lower = trimmed.toLowerCase();

  if (matchesAny(lower, ["リセット", "初期状態", "デフォルトに戻", "reset", "default room"])) {
    const resetCfg = structuredClone(DEFAULT_DESKTOP_PET_ROOM_CONFIG);
    resetCfg.lastPrompt = trimmed;
    return { config: resetCfg, changedItems: ["reset"] };
  }

  let next = structuredClone(current);
  const changes: string[] = [];

  const detectedTheme = detectRoomThemeFromPrompt(lower);
  if (detectedTheme) {
    const prevBg = current.customBackgroundImagePath;
    next = getDesktopPetRoomPreset(detectedTheme);
    if (prevBg) next.customBackgroundImagePath = prevBg;
    changes.push(`theme:${detectedTheme}`);
  }

  if (matchesAny(lower, ["自動時間", "時刻連動", "auto time", "リアルタイム時間"])) {
    next.timeOfDay = "auto";
    changes.push("time:auto");
  } else if (matchesAny(lower, ["夜", "深夜", "真夜中", "星空", "月夜", "night", "midnight"])) {
    next.timeOfDay = "night";
    changes.push("time:night");
  } else if (
    matchesAny(lower, ["夕", "夕暮れ", "夕焼け", "黄昏", "sunset", "evening", "dusk"])
  ) {
    next.timeOfDay = "sunset";
    changes.push("time:sunset");
  } else if (matchesAny(lower, ["朝", "早朝", "朝日", "morning", "sunrise", "dawn"])) {
    next.timeOfDay = "morning";
    changes.push("time:morning");
  } else if (
    matchesAny(lower, ["昼", "日中", "明るい部屋", "晴れた昼", "daytime", "sunny", "bright"])
  ) {
    next.timeOfDay = "day";
    changes.push("time:day");
  }

  if (matchesAny(lower, ["雨", "レイニー", "rain", "rainy"])) {
    next.weather = "rain";
    changes.push("weather:rain");
  } else if (matchesAny(lower, ["雪", "スノー", "snow", "snowy"])) {
    next.weather = "snow";
    changes.push("weather:snow");
  } else if (matchesAny(lower, ["晴れ", "快晴", "clear sky"])) {
    next.weather = "clear";
    changes.push("weather:clear");
  }

  if (matchesAny(lower, ["ネオン", "ゲーミング", "レーザー", "neon", "rgb", "cyber"])) {
    next.lighting = "neon";
    changes.push("lighting:neon");
  } else if (
    matchesAny(lower, ["温か", "暖か", "暖色", "電球色", "オレンジの光", "warm", "cozy"])
  ) {
    next.lighting = "warm";
    changes.push("lighting:warm");
  } else if (
    matchesAny(lower, ["暗め", "落ち着いた", "間接照明", "ムーディ", "dim", "moody", "calm"])
  ) {
    next.lighting = "dim";
    changes.push("lighting:dim");
  } else if (matchesAny(lower, ["自然光", "日差し", "明るい光", "natural light", "sunlight"])) {
    next.lighting = "natural";
    changes.push("lighting:natural");
  }

  if (isNegated(lower, ["猫", "ねこ", "ネコ", "にゃんこ", "cat"])) {
    next.furniture.hasCat = false;
    changes.push("cat:false");
  } else if (
    matchesAny(lower, ["猫", "ねこ", "ネコ", "にゃんこ", "三毛猫", "黒猫", "cat", "kitty", "kitten"])
  ) {
    next.furniture.hasCat = true;
    changes.push("cat:true");
  }

  if (isNegated(lower, ["本棚", "書棚", "bookshelf", "books"])) {
    next.furniture.hasBookshelf = false;
    changes.push("bookshelf:false");
  } else if (matchesAny(lower, ["本棚", "書棚", "書斎", "本", "読書", "bookshelf", "library", "study"])) {
    next.furniture.hasBookshelf = true;
    changes.push("bookshelf:true");
  }

  if (isNegated(lower, ["植物", "観葉植物", "グリーン", "plant", "plants"])) {
    next.furniture.plantLevel = 0;
    changes.push("plants:0");
  } else if (
    matchesAny(lower, [
      "植物多め",
      "植物たっぷり",
      "植物たくさん",
      "ジャングル",
      "緑いっぱい",
      "観葉植物多め",
      "lots of plants",
      "many plants",
      "botanical",
    ])
  ) {
    next.furniture.plantLevel = 3;
    changes.push("plants:3");
  } else if (
    matchesAny(lower, ["植物", "観葉植物", "グリーン", "鉢植え", "モンステラ", "plant", "plants", "greenery"])
  ) {
    next.furniture.plantLevel = Math.max(2, next.furniture.plantLevel);
    changes.push("plants:2");
  }

  if (
    matchesAny(lower, [
      "デュアルモニター",
      "マルチモニター",
      "2画面",
      "トリプルモニター",
      "ワイドモニター",
      "ゲーミングpc",
      "dual monitor",
      "multi monitor",
    ])
  ) {
    next.furniture.hasDesk = true;
    next.furniture.dualMonitor = true;
    changes.push("dualMonitor:true");
  } else if (matchesAny(lower, ["シングルモニター", "ノートだけ", "single monitor"])) {
    next.furniture.dualMonitor = false;
    changes.push("dualMonitor:false");
  }

  if (
    isNegated(lower, ["ベッド", "ソファ", "こたつ", "bed", "sofa"]) &&
    matchesAny(lower, ["ベッドなし", "ソファなし", "ラウンジなし"])
  ) {
    next.furniture.loungeType = "none";
    changes.push("lounge:none");
  } else if (matchesAny(lower, ["こたつ", "コタツ", "炬燵", "kotatsu"])) {
    next.furniture.loungeType = "kotatsu";
    changes.push("lounge:kotatsu");
  } else if (matchesAny(lower, ["ベッド", "布団", "寝室", "bed", "bedroom"])) {
    next.furniture.loungeType = "bed";
    changes.push("lounge:bed");
  } else if (matchesAny(lower, ["ソファ", "カウチ", "sofa", "couch"])) {
    next.furniture.loungeType = "sofa";
    changes.push("lounge:sofa");
  }

  if (isNegated(lower, ["ラグ", "カーペット", "絨毯", "rug", "carpet"])) {
    next.furniture.hasRug = false;
    changes.push("rug:false");
  } else if (matchesAny(lower, ["ラグ", "カーペット", "絨毯", "マット", "rug", "carpet"])) {
    next.furniture.hasRug = true;
    changes.push("rug:true");
  }

  if (isNegated(lower, ["水槽", "アクアリウム", "aquarium", "fish"])) {
    next.furniture.hasAquarium = false;
    changes.push("aquarium:false");
  } else if (
    matchesAny(lower, ["水槽", "アクアリウム", "熱帯魚", "金魚", "魚", "aquarium", "fish tank"])
  ) {
    next.furniture.hasAquarium = true;
    changes.push("aquarium:true");
  }

  if (isNegated(lower, ["窓", "window"])) {
    next.furniture.hasWindow = false;
    changes.push("window:false");
  } else if (matchesAny(lower, ["窓", "大きな窓", "window"])) {
    next.furniture.hasWindow = true;
  }

  if (
    matchesAny(lower, [
      "コーヒー",
      "エスプレッソ",
      "マグカップ",
      "ティー",
      "紅茶",
      "coffee",
      "tea",
      "espresso",
    ])
  ) {
    next.furniture.hasCoffeeCorner = true;
    changes.push("coffee:true");
  }

  if (isNegated(lower, ["ランプ", "フロアランプ", "lamp"])) {
    next.furniture.hasFloorLamp = false;
  } else if (matchesAny(lower, ["ランプ", "フロアランプ", "スタンドライト", "lamp"])) {
    next.furniture.hasFloorLamp = true;
    changes.push("lamp:true");
  }

  const colorPalette: Array<{
    keywords: string[];
    wall: string;
    rug: string;
    accent: string;
  }> = [
    { keywords: ["ピンク", "桜色", "pink", "sakura"], wall: "#F4DCE4", rug: "#E68AAE", accent: "#FF6FA5" },
    { keywords: ["青", "ブルー", "ネイビー", "blue", "navy"], wall: "#2A3654", rug: "#4A78B8", accent: "#5EC8F8" },
    { keywords: ["緑", "グリーン", "ミント", "セージ", "green", "mint", "sage"], wall: "#DCE8DF", rug: "#5E9E7E", accent: "#7AD6A4" },
    { keywords: ["紫", "パープル", "ラベンダー", "purple", "lavender", "violet"], wall: "#E2DCF2", rug: "#8872C8", accent: "#B494FF" },
    { keywords: ["ベージュ", "アイボリー", "クリーム", "beige", "ivory", "cream"], wall: "#F3ECE1", rug: "#C9A882", accent: "#E09F67" },
    { keywords: ["黒", "ダーク", "モノトーン", "black", "dark mode"], wall: "#232530", rug: "#454A60", accent: "#70D6FF" },
  ];

  const colors: DesktopPetRoomCustomColors = { ...(next.customColors ?? {}) };
  for (const entry of colorPalette) {
    if (!matchesAny(lower, entry.keywords)) continue;
    if (matchesAny(lower, ["壁", "クロス", "wall"])) {
      colors.wallHex = entry.wall;
      changes.push(`wallColor:${entry.wall}`);
    } else if (matchesAny(lower, ["ラグ", "カーペット", "マット", "rug", "carpet"])) {
      colors.rugHex = entry.rug;
      changes.push(`rugColor:${entry.rug}`);
    } else if (!matchesAny(lower, ["パステル", "サイバー", "カフェ", "ボタニカル"])) {
      colors.rugHex = entry.rug;
      colors.accentHex = entry.accent;
      changes.push(`accentColor:${entry.accent}`);
    }
  }
  if (Object.keys(colors).length > 0) {
    next.customColors = colors;
  } else {
    delete next.customColors;
  }

  next.lastPrompt = trimmed;
  return { config: next, changedItems: changes };
}
