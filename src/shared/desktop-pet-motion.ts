import {
  DEFAULT_DESKTOP_PET_PREFERENCES,
  type DesktopPetMotionInterpretation,
  type DesktopPetMotionPatch,
} from "./desktop-pet.js";

// 否定や未対応の条件に含まれる「ジャンプ」などの単語を誤認しないよう、指示全体を照合する。
const instructions: ReadonlyArray<{ ja: RegExp; en: RegExp; patch: DesktopPetMotionPatch }> = [
  {
    ja: /^(?:ゆっくり|のんびり|遅く)(?:と)?(?:歩いて|歩く|お?散歩して)$/,
    en: /^walk (?:slowly|slower)$/,
    patch: { walkEnabled: true, walkSpeed: "slow" },
  },
  {
    ja: /^(?:普通の速さで|いつもの速さで|普通に)(?:歩いて|歩く|お?散歩して)$/,
    en: /^walk (?:normally|at (?:a |the )?normal (?:pace|speed))$/,
    patch: { walkEnabled: true, walkSpeed: "normal" },
  },
  {
    ja: /^(?:速く|早く|速めに)(?:歩いて|歩く|お?散歩して)$/,
    en: /^walk (?:fast|faster|quickly)$/,
    patch: { walkEnabled: true, walkSpeed: "fast" },
  },
  {
    ja: /^(?:歩いて|お?散歩して|(?:お?散歩|歩行)(?:を|は)?(?:オン|on|再開)(?:にして|して)?)$/,
    en: /^(?:walk|(?:start|resume|enable) (?:walking|strolling))$/,
    patch: { walkEnabled: true },
  },
  {
    ja: /^(?:歩かないで|歩くのをやめて|(?:お?散歩|歩行)(?:を|は)?(?:オフ|off|停止|やめて)(?:にして|して)?)$/,
    en: /^(?:stop|disable) (?:walking|strolling)$/,
    patch: { walkEnabled: false },
  },
  {
    ja: /^待機(?:中|時)(?:に|は)?(?:たまに|時々|ときどき)?(?:ジャンプ(?:して|する)?|跳ねて)$/,
    en: /^(?:(?:occasionally |sometimes )?jump(?: occasionally| sometimes)? (?:when|while) idle|(?:when|while) idle (?:occasionally jump|sometimes jump|jump(?: occasionally| sometimes)?))$/,
    patch: { idleMotion: "occasional_jump" },
  },
  {
    ja: /^(?:待機(?:中|時)(?:に|は)?ジャンプしないで|(?:待機(?:中)?の?)?ジャンプ(?:を|は)?(?:やめて|オフ(?:にして)?|解除(?:して)?))$/,
    en: /^(?:stop jumping (?:when|while) idle|disable idle jumps?)$/,
    patch: { idleMotion: "default" },
  },
  {
    ja: /^(?:作業|仕事)(?:中|時)(?:は|に)?(?:じっとして|静止(?:して)?|動かないで)$/,
    en: /^(?:(?:stay|stand|sit) still (?:when|while) working|(?:when|while) working (?:stay|stand|sit) still)$/,
    patch: { workingMotion: "still" },
  },
  {
    ja: /^(?:作業|仕事)(?:中|時)(?:は(?:いつも通り|普通に)?動いて|の静止を解除(?:して)?|の動きを元に戻して)$/,
    en: /^(?:move normally (?:when|while) working|restore (?:the )?working animation)$/,
    patch: { workingMotion: "default" },
  },
  {
    ja: /^(?:動き|動作)(?:を)?(?:元に戻して|初期化して|リセット(?:して)?)$/,
    en: /^(?:reset|restore)(?: all| default)? (?:motion|movement|motions)$/,
    patch: {
      walkEnabled: DEFAULT_DESKTOP_PET_PREFERENCES.walkEnabled,
      walkSpeed: DEFAULT_DESKTOP_PET_PREFERENCES.walkSpeed,
      idleMotion: DEFAULT_DESKTOP_PET_PREFERENCES.idleMotion,
      workingMotion: DEFAULT_DESKTOP_PET_PREFERENCES.workingMotion,
    },
  },
];

export function parseDesktopPetMotionPrompt(prompt: string): DesktopPetMotionInterpretation {
  const patch: DesktopPetMotionPatch = {};
  const unsupported: string[] = [];
  const clauses = prompt.normalize("NFKC")
    .replace(/\b((?:when|while) (?:working|idle))\s*,\s*/gi, "$1 ")
    .replace(/((?:待機|作業|仕事)(?:中|時)(?:には|は|に))[、,]\s*/gu, "$1")
    .split(/[,、。.!！;；\n]+|\band(?: then)?\b|そして/iu)
    .map((clause) => clause.trim())
    .filter(Boolean);
  for (const clause of clauses) {
    const text = clause.toLowerCase().replace(/^please\s+|\s+please$|(?:ください|下さい|ほしい|欲しい|ね)$/gu, "").trim();
    const match = instructions.find(({ ja, en }) => ja.test(text) || en.test(text));
    if (match) Object.assign(patch, match.patch);
    else unsupported.push(clause);
  }
  if (!clauses.length) unsupported.push(prompt.trim());
  return { patch, unsupported };
}
