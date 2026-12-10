import { describe, expect, it } from "vitest";
import { parseDesktopPetMotionPrompt as parse } from "../src/shared/desktop-pet-motion.js";
import { normalizeDesktopPetPreferences } from "../src/shared/desktop-pet.js";

describe("desktop pet movement instructions", () => {
  it.each([
    ["ゆっくり歩いて", { walkEnabled: true, walkSpeed: "slow" }],
    ["待機中にたまにジャンプ", { idleMotion: "occasional_jump" }],
    ["作業中は、じっとしてください", { workingMotion: "still" }],
    ["歩行ＯＦＦ", { walkEnabled: false }],
    ["散歩を再開して", { walkEnabled: true }],
    ["速く歩いて", { walkEnabled: true, walkSpeed: "fast" }],
    ["普通に歩いて", { walkEnabled: true, walkSpeed: "normal" }],
    ["待機中はジャンプしないで", { idleMotion: "default" }],
    ["作業中の静止を解除して", { workingMotion: "default" }],
    ["動きを元に戻して", { walkEnabled: true, walkSpeed: "normal", idleMotion: "default", workingMotion: "default" }],
    ["Please walk slowly and stay still while working.", { walkEnabled: true, walkSpeed: "slow", workingMotion: "still" }],
    ["When idle, jump occasionally.", { idleMotion: "occasional_jump" }],
    ["stop walking, disable idle jumps and restore working animation", { walkEnabled: false, idleMotion: "default", workingMotion: "default" }],
  ])("understands %s", (prompt, patch) => {
    expect(parse(String(prompt))).toEqual({ patch, unsupported: [] });
  });

  it("exposes unrecognized conditions and negations instead of treating keywords as actions", () => {
    expect(parse("散歩をオフ、失敗したらジャンプ")).toEqual({
      patch: { walkEnabled: false },
      unsupported: ["失敗したらジャンプ"],
    });
    for (const text of ["don't walk slowly", "待機中には絶対にジャンプしない", "通知中はじっとして", "", " ！ "]) {
      expect(parse(text).unsupported).toHaveLength(1);
      expect(parse(text).patch).toEqual({});
    }
  });

  it("supplies original motion defaults for old files and ignores unknown enum values", () => {
    const legacy = { walkEnabled: false, displayMode: "floating", scale: 5 };
    const expected = { ...legacy, walkSpeed: "normal", idleMotion: "default", workingMotion: "default" };
    expect(normalizeDesktopPetPreferences(legacy)).toMatchObject(expected);
    expect(normalizeDesktopPetPreferences({ ...legacy, walkSpeed: -1, idleMotion: "spin", workingMotion: {} })).toMatchObject(expected);
  });
});
