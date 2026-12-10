import React, { useEffect, useState } from "react";
import {
  ChevronRight,
  FolderOpen,
  Footprints,
  Home,
  MessageCircle,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  User,
} from "lucide-react";
import {
  DESKTOP_PET_ACCESSORIES,
  DESKTOP_PET_DISPLAY_MODES,
  DESKTOP_PET_HAIR_STYLES,
  DESKTOP_PET_LIGHTINGS,
  DESKTOP_PET_LOUNGE_TYPES,
  DESKTOP_PET_OUTFIT_STYLES,
  DESKTOP_PET_PROMPT_PRESETS,
  DESKTOP_PET_ROOM_THEMES,
  DESKTOP_PET_SCALES,
  DESKTOP_PET_SWATCH_PALETTE,
  DESKTOP_PET_TIMES_OF_DAY,
  DESKTOP_PET_WEATHERS,
  resolveDesktopPetColorHex,
  type DesktopPetAccessory,
  type DesktopPetControlInput,
  type DesktopPetCustomizeInput,
  type DesktopPetCustomizeResult,
  type DesktopPetMotionPatch,
  type DesktopPetDisplayMode,
  type DesktopPetHairStyle,
  type DesktopPetLighting,
  type DesktopPetLoungeType,
  type DesktopPetOutfitStyle,
  type DesktopPetPreferences,
  type DesktopPetRoomTheme,
  type DesktopPetScale,
  type DesktopPetState,
  type DesktopPetTimeOfDay,
  type DesktopPetWeather,
} from "../../../shared/desktop-pet.js";
import { parseDesktopPetMotionPrompt } from "../../../shared/desktop-pet-motion.js";
import { t, type UiLocale, type UiStringKey } from "../../../shared/i18n.js";

export interface DesktopPetCallbacks {
  onSetEnabled?: (enabled: boolean) => void | Promise<unknown>;
  onSetStopOnQuit?: (stopOnQuit: boolean) => void | Promise<unknown>;
  onControl?: (input: DesktopPetControlInput) => void | Promise<unknown>;
  onCustomize?: (input: DesktopPetCustomizeInput) => Promise<DesktopPetCustomizeResult>;
  onApplyRoomPreset?: (theme: DesktopPetRoomTheme) => void | Promise<unknown>;
  onOpenFolder?: () => void | Promise<unknown>;
}

export interface DesktopPetSummaryCardProps extends DesktopPetCallbacks {
  desktopPet: DesktopPetState;
  locale: UiLocale;
  onOpenStudioTab: () => void;
}

export const DesktopPetSummaryCard: React.FC<DesktopPetSummaryCardProps> = React.memo(
  function DesktopPetSummaryCard({
    desktopPet,
    locale,
    onSetEnabled,
    onControl,
    onOpenStudioTab,
  }) {
    if (!desktopPet.supported) return null;

    const isInMenuBar = Boolean(desktopPet.runtimeStatus?.isInMenuBar);

    const handleModeClick = (mode: DesktopPetDisplayMode) => {
      void onControl?.({
        action: "update_preferences",
        preferences: { displayMode: mode },
      });
    };

    return (
      <section
        data-testid="settings-desktop-pet-summary-section"
        className="space-y-2.5 border-t border-zinc-200 dark:border-zinc-800 pt-5"
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
            <span>{t(locale, "pet.title")}</span>
            <span
              data-testid="settings-desktop-pet-status-badge"
              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                desktopPet.running
                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                  : "bg-zinc-200/80 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400"
              }`}
            >
              {desktopPet.running
                ? t(locale, "pet.statusRunning")
                : t(locale, "pet.statusStopped")}
            </span>
            {desktopPet.running && (
              <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-indigo-500/10 text-indigo-700 dark:text-indigo-300">
                {isInMenuBar
                  ? t(locale, "pet.placementMenuBar")
                  : t(locale, "pet.placementRoom")}
              </span>
            )}
          </h3>

          <label className="inline-flex items-center gap-2 cursor-pointer select-none">
            <span className="text-[11px] text-zinc-600 dark:text-zinc-400">
              {t(locale, "pet.enabledLabel")}
            </span>
            <input
              type="checkbox"
              data-testid="desktop-pet-summary-enabled-toggle"
              checked={desktopPet.enabled}
              onChange={(e) => void onSetEnabled?.(e.target.checked)}
              className="rounded border-zinc-300 dark:border-zinc-700 text-indigo-500 focus:ring-indigo-500 cursor-pointer"
            />
          </label>
        </div>

        <div className="p-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center p-0.5 rounded-lg bg-zinc-200/70 dark:bg-zinc-800/80">
            {DESKTOP_PET_DISPLAY_MODES.map((mode) => {
              const active = desktopPet.preferences.displayMode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  data-testid={`desktop-pet-summary-mode-${mode}`}
                  onClick={() => handleModeClick(mode)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                    active
                      ? "bg-white dark:bg-zinc-700 text-zinc-900 dark:text-zinc-100 shadow-xs"
                      : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
                  }`}
                >
                  {t(locale, `pet.modeShort.${mode}` as UiStringKey)}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            data-testid="settings-open-pet-tab-btn"
            onClick={onOpenStudioTab}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-[11.5px] font-medium bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/25 transition-colors cursor-pointer shrink-0"
          >
            <span>{t(locale, "pet.openStudioBtn")}</span>
            <ChevronRight className="w-3.5 h-3.5 shrink-0" />
          </button>
        </div>
      </section>
    );
  },
);

export interface DesktopPetPanelProps extends DesktopPetCallbacks {
  desktopPet: DesktopPetState;
  locale: UiLocale;
}

interface ColorFieldProps {
  label: string;
  value: string;
  fallbackHex: string;
  testIdPrefix: string;
  onChange: (nextColor: string) => void;
}

const ColorField: React.FC<ColorFieldProps> = ({
  label,
  value,
  fallbackHex,
  testIdPrefix,
  onChange,
}) => {
  const resolvedHex = resolveDesktopPetColorHex(value, fallbackHex);
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-medium text-zinc-600 dark:text-zinc-400">{label}</span>
        <span className="text-[10.5px] font-mono text-zinc-500 dark:text-zinc-400">
          {resolvedHex}
        </span>
      </div>
      <div className="flex items-center gap-1.5 flex-wrap">
        <input
          type="color"
          data-testid={`${testIdPrefix}-picker`}
          aria-label={label}
          value={resolvedHex}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="w-6 h-6 rounded border border-zinc-300 dark:border-zinc-700 bg-transparent p-0 cursor-pointer shrink-0"
        />
        {DESKTOP_PET_SWATCH_PALETTE.map((sw) => {
          const isSelected = resolvedHex.toUpperCase() === sw.hex.toUpperCase();
          return (
            <button
              key={sw.id}
              type="button"
              data-testid={`${testIdPrefix}-swatch-${sw.id}`}
              aria-label={`${label} ${sw.id}`}
              onClick={() => onChange(sw.hex)}
              style={{ backgroundColor: sw.hex }}
              className={`w-4 h-4 rounded-full border transition-transform cursor-pointer ${
                isSelected
                  ? "ring-2 ring-indigo-500 border-white dark:border-zinc-900 scale-110"
                  : "border-black/15 dark:border-white/15 hover:scale-110"
              }`}
            />
          );
        })}
      </div>
    </div>
  );
};

function describeMotion(patch: DesktopPetMotionPatch, locale: UiLocale) {
  const labels: string[] = [];
  if (patch.walkEnabled !== undefined) {
    labels.push(t(locale, patch.walkEnabled ? "pet.motion.walkOn" : "pet.motion.walkOff"));
  }
  if (patch.walkSpeed) labels.push(t(locale, `pet.motion.speed.${patch.walkSpeed}`));
  if (patch.idleMotion) labels.push(t(locale, `pet.motion.idle.${patch.idleMotion}`));
  if (patch.workingMotion) labels.push(t(locale, `pet.motion.working.${patch.workingMotion}`));
  return labels.join(" · ");
}

function MotionSettings({ preferences, locale, onCustomize }: {
  preferences: DesktopPetPreferences;
  locale: UiLocale;
  onCustomize: DesktopPetCallbacks["onCustomize"];
}) {
  const [prompt, setPrompt] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; detail?: string } | null>(null);
  const interpretation = parseDesktopPetMotionPrompt(prompt.trim());
  const preview = describeMotion(interpretation.patch, locale);
  const unsupported = interpretation.unsupported.join(" / ");
  const canSave = Boolean(onCustomize && prompt.trim() && preview && !unsupported && !saving);

  async function save() {
    if (!canSave || !onCustomize) return;
    setSaving(true);
    setFeedback(null);
    try {
      const result = await onCustomize({ motionPrompt: prompt.trim() });
      setFeedback({ ok: result.ok, detail: result.motionInterpretation?.unsupported.join(" / ") || result.error });
    } catch (error) {
      setFeedback({ ok: false, detail: error instanceof Error ? error.message : String(error) });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-3">
      <h3 className="flex items-center gap-1.5 text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100">
        <Footprints className="w-3.5 h-3.5 text-indigo-500" />
        <label htmlFor="desktop-pet-motion-prompt">{t(locale, "pet.motion.title")}</label>
      </h3>
      <form onSubmit={(event) => { event.preventDefault(); void save(); }}
        className="space-y-2 p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/40 text-[11.5px] text-zinc-700 dark:text-zinc-300">
        <div className="flex items-center gap-2">
          <input id="desktop-pet-motion-prompt" data-testid="desktop-pet-motion-prompt-input"
            value={prompt} disabled={saving} placeholder={t(locale, "pet.motion.example")}
            onChange={(event) => { setPrompt(event.target.value); setFeedback(null); }}
            className="min-w-0 flex-1 px-3 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/40" />
          <button type="submit" data-testid="desktop-pet-motion-apply-btn" disabled={!canSave}
            className="px-3 py-1.5 rounded-lg font-medium bg-indigo-500/12 hover:bg-indigo-500/20 disabled:opacity-40 text-indigo-700 dark:text-indigo-300 border border-indigo-500/25">
            {t(locale, saving ? "pet.motion.saving" : "pet.motion.save")}
          </button>
        </div>
        <details>
          <summary className="cursor-pointer">{t(locale, "pet.motion.examplesTitle")}</summary>
          <p className="mt-1">{t(locale, "pet.motion.examples")}</p>
        </details>
        <div aria-live="polite" className="space-y-1 break-words">
          {prompt.trim() && preview && <p data-testid="desktop-pet-motion-preview">{t(locale, "pet.motion.preview", { value: preview })}</p>}
          {prompt.trim() && unsupported && <p data-testid="desktop-pet-motion-unsupported" className="text-amber-700 dark:text-amber-300">{t(locale, "pet.motion.unsupported", { value: unsupported })}</p>}
          {feedback && <p data-testid="desktop-pet-motion-result" className={feedback.ok ? "text-emerald-700 dark:text-emerald-300" : "text-rose-700 dark:text-rose-300"}>
            {t(locale, feedback.ok ? "pet.motion.success" : "pet.motion.failure")} {feedback.detail}
          </p>}
        </div>
        <p data-testid="desktop-pet-motion-saved" className="pt-2 border-t border-zinc-200 dark:border-zinc-800">
          {t(locale, "pet.motion.saved", { value: describeMotion(preferences, locale) })}
        </p>
      </form>
    </section>
  );
}

export const DesktopPetPanel: React.FC<DesktopPetPanelProps> = React.memo(function DesktopPetPanel({
  desktopPet,
  locale,
  onSetEnabled,
  onSetStopOnQuit,
  onControl,
  onCustomize,
  onApplyRoomPreset,
  onOpenFolder,
}) {
  const [roomPromptText, setRoomPromptText] = useState(desktopPet.roomConfig.lastPrompt ?? "");
  const [characterNameText, setCharacterNameText] = useState(desktopPet.characterConfig.name);
  const [sayText, setSayText] = useState("");

  useEffect(() => {
    setCharacterNameText(desktopPet.characterConfig.name);
  }, [desktopPet.characterConfig.name]);

  const prefs = desktopPet.preferences;
  const room = desktopPet.roomConfig;
  const char = desktopPet.characterConfig;
  const rt = desktopPet.runtimeStatus;
  const isInMenuBar = Boolean(rt?.isInMenuBar);
  const hotReloadCount = rt?.hotReloadCount ?? 0;

  const updatePrefs = (patch: Partial<Omit<DesktopPetPreferences, "version">>) => {
    void onControl?.({
      action: "update_preferences",
      preferences: patch,
    });
  };

  const handleApplyPrompt = (promptOverride?: string) => {
    const target = (promptOverride ?? roomPromptText).trim();
    if (!target) return;
    if (promptOverride !== undefined) {
      setRoomPromptText(promptOverride);
    }
    void onCustomize?.({ roomPrompt: target });
  };

  const handleCommitCharacterName = () => {
    const trimmed = characterNameText.trim();
    if (trimmed && trimmed !== char.name) {
      void onCustomize?.({ character: { name: trimmed } });
    } else if (!trimmed) {
      setCharacterNameText(char.name);
    }
  };

  const handleToggleAccessory = (acc: DesktopPetAccessory) => {
    const has = char.accessories.includes(acc);
    const next = has
      ? char.accessories.filter((item) => item !== acc)
      : [...char.accessories, acc];
    void onCustomize?.({ character: { accessories: next } });
  };

  const handleSendSay = () => {
    const trimmed = sayText.trim();
    if (!trimmed) return;
    void onControl?.({ action: "say", text: trimmed, durationSeconds: 5.5 });
    setSayText("");
  };

  return (
    <div data-testid="desktop-pet-panel" className="space-y-5">
      {/* 1. Live Status & Process Controls */}
      <section className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/80 dark:bg-zinc-900/50 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="desktop-pet-panel-status"
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                desktopPet.running
                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                  : "bg-zinc-200 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400"
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  desktopPet.running ? "bg-emerald-500" : "bg-zinc-400"
                }`}
              />
              {desktopPet.running
                ? `${t(locale, "pet.statusRunning")}${desktopPet.pid ? ` · PID ${desktopPet.pid}` : ""}`
                : t(locale, "pet.statusStopped")}
            </span>

            {desktopPet.running && (
              <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-indigo-500/12 text-indigo-700 dark:text-indigo-300">
                {isInMenuBar
                  ? t(locale, "pet.placementMenuBar")
                  : t(locale, "pet.placementRoom")}
              </span>
            )}

            {hotReloadCount > 0 && (
              <span className="px-2 py-0.5 rounded-full text-[10.5px] tabular-nums bg-amber-500/12 text-amber-700 dark:text-amber-300">
                {t(locale, "pet.hotReloadBadge", { count: hotReloadCount })}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {desktopPet.running ? (
              <button
                type="button"
                data-testid="desktop-pet-stop-btn"
                onClick={() => void onControl?.({ action: "stop" })}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-zinc-200/80 hover:bg-zinc-300/80 dark:bg-zinc-800 dark:hover:bg-zinc-700 text-zinc-800 dark:text-zinc-200 cursor-pointer"
              >
                <Square className="w-3 h-3" />
                <span>{t(locale, "pet.stopBtn")}</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="desktop-pet-start-btn"
                onClick={() => void onControl?.({ action: "start" })}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium bg-indigo-500 hover:bg-indigo-600 text-white cursor-pointer"
              >
                <Play className="w-3 h-3" />
                <span>{t(locale, "pet.startBtn")}</span>
              </button>
            )}

            <button
              type="button"
              data-testid="desktop-pet-restart-btn"
              onClick={() => void onControl?.({ action: "restart" })}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800/80 hover:bg-zinc-100 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>{t(locale, "pet.restartBtn")}</span>
            </button>

            {desktopPet.running && (
              <>
                <button
                  type="button"
                  data-testid="desktop-pet-popover-btn"
                  onClick={() => void onControl?.({ action: "open_popover" })}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800/80 hover:bg-zinc-100 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 cursor-pointer"
                >
                  <span>{t(locale, "pet.openPopoverBtn")}</span>
                </button>
                <button
                  type="button"
                  data-testid="desktop-pet-customizer-btn"
                  onClick={() => void onControl?.({ action: "open_room_customizer" })}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800/80 hover:bg-zinc-100 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 cursor-pointer"
                >
                  <span>{t(locale, "pet.openCustomizerBtn")}</span>
                </button>
              </>
            )}

            <button
              type="button"
              data-testid="desktop-pet-folder-btn"
              onClick={() => void onOpenFolder?.()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-800/80 hover:bg-zinc-100 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 cursor-pointer"
            >
              <FolderOpen className="w-3 h-3" />
              <span>{t(locale, "pet.openFolderBtn")}</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-5 pt-1 border-t border-zinc-200/70 dark:border-zinc-800">
          <label className="inline-flex items-center gap-2 text-[11.5px] text-zinc-700 dark:text-zinc-300 cursor-pointer select-none">
            <input
              type="checkbox"
              data-testid="desktop-pet-enabled-checkbox"
              checked={desktopPet.enabled}
              onChange={(e) => void onSetEnabled?.(e.target.checked)}
              className="rounded border-zinc-300 dark:border-zinc-700 text-indigo-500 focus:ring-indigo-500 cursor-pointer"
            />
            <span>{t(locale, "pet.enabledLabel")}</span>
          </label>

          <label className="inline-flex items-center gap-2 text-[11.5px] text-zinc-700 dark:text-zinc-300 cursor-pointer select-none">
            <input
              type="checkbox"
              data-testid="desktop-pet-stop-on-quit-checkbox"
              checked={desktopPet.stopOnQuit}
              onChange={(e) => void onSetStopOnQuit?.(e.target.checked)}
              className="rounded border-zinc-300 dark:border-zinc-700 text-indigo-500 focus:ring-indigo-500 cursor-pointer"
            />
            <span>{t(locale, "pet.stopOnQuitLabel")}</span>
          </label>
        </div>

        {desktopPet.lastError && (
          <div
            data-testid="desktop-pet-error-banner"
            className="px-2.5 py-1.5 rounded-lg text-[11px] bg-rose-500/10 border border-rose-500/25 text-rose-700 dark:text-rose-300"
          >
            {desktopPet.lastError}
          </div>
        )}
      </section>

      {/* 2. Display & Window Settings */}
      <section className="space-y-3">
        <h3 className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
          <Sparkles className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
          <span>{t(locale, "pet.displaySectionTitle")}</span>
        </h3>

        <div className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/40 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                {t(locale, "pet.displayModeLabel")}
              </div>
              <div className="inline-flex items-center p-0.5 rounded-lg bg-zinc-200/70 dark:bg-zinc-800">
                {DESKTOP_PET_DISPLAY_MODES.map((mode) => {
                  const active = prefs.displayMode === mode;
                  return (
                    <button
                      key={mode}
                      type="button"
                      data-testid={`desktop-pet-mode-${mode}`}
                      onClick={() => updatePrefs({ displayMode: mode })}
                      className={`px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
                        active
                          ? "bg-white dark:bg-zinc-700 text-zinc-900 dark:text-zinc-100 shadow-xs"
                          : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
                      }`}
                    >
                      {t(locale, `pet.mode.${mode}` as UiStringKey)}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                {t(locale, "pet.scaleLabel")}
              </div>
              <div className="inline-flex items-center p-0.5 rounded-lg bg-zinc-200/70 dark:bg-zinc-800">
                {DESKTOP_PET_SCALES.map((sc: DesktopPetScale) => {
                  const active = prefs.scale === sc;
                  return (
                    <button
                      key={sc}
                      type="button"
                      data-testid={`desktop-pet-scale-${sc}`}
                      onClick={() => updatePrefs({ scale: sc })}
                      className={`px-2.5 py-1 rounded-md text-[11.5px] font-medium tabular-nums transition-colors cursor-pointer ${
                        active
                          ? "bg-white dark:bg-zinc-700 text-zinc-900 dark:text-zinc-100 shadow-xs"
                          : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
                      }`}
                    >
                      {sc}x
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2 border-t border-zinc-200/70 dark:border-zinc-800">
            <label className="inline-flex items-center gap-2 text-[11.5px] text-zinc-700 dark:text-zinc-300 cursor-pointer select-none">
              <input
                type="checkbox"
                data-testid="desktop-pet-show-room-checkbox"
                checked={prefs.showRoomBackground}
                onChange={(e) => updatePrefs({ showRoomBackground: e.target.checked })}
                className="rounded border-zinc-300 dark:border-zinc-700 text-indigo-500 cursor-pointer"
              />
              <span>{t(locale, "pet.showRoomLabel")}</span>
            </label>

            <label className="inline-flex items-center gap-2 text-[11.5px] text-zinc-700 dark:text-zinc-300 cursor-pointer select-none">
              <input
                type="checkbox"
                data-testid="desktop-pet-walk-checkbox"
                checked={prefs.walkEnabled}
                onChange={(e) => updatePrefs({ walkEnabled: e.target.checked })}
                className="rounded border-zinc-300 dark:border-zinc-700 text-indigo-500 cursor-pointer"
              />
              <span>{t(locale, "pet.walkEnabledLabel")}</span>
            </label>

            <label className="inline-flex items-center gap-2 text-[11.5px] text-zinc-700 dark:text-zinc-300 cursor-pointer select-none">
              <input
                type="checkbox"
                data-testid="desktop-pet-auto-evacuate-checkbox"
                checked={prefs.autoEvacuateToMenuBar}
                onChange={(e) => updatePrefs({ autoEvacuateToMenuBar: e.target.checked })}
                className="rounded border-zinc-300 dark:border-zinc-700 text-indigo-500 cursor-pointer"
              />
              <span>{t(locale, "pet.autoEvacuateLabel")}</span>
            </label>

            <label className="inline-flex items-center gap-2 text-[11.5px] text-zinc-700 dark:text-zinc-300 cursor-pointer select-none">
              <input
                type="checkbox"
                data-testid="desktop-pet-all-spaces-checkbox"
                checked={prefs.joinAllSpaces}
                onChange={(e) => updatePrefs({ joinAllSpaces: e.target.checked })}
                className="rounded border-zinc-300 dark:border-zinc-700 text-indigo-500 cursor-pointer"
              />
              <span>{t(locale, "pet.joinAllSpacesLabel")}</span>
            </label>
          </div>
        </div>
      </section>

      <MotionSettings preferences={prefs} locale={locale} onCustomize={onCustomize} />

      {/* 3. Room Makeover (Hot Reload) */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
            <Home className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
            <span>{t(locale, "pet.roomSectionTitle")}</span>
          </h3>
          <button
            type="button"
            data-testid="desktop-pet-reset-room-btn"
            onClick={() => {
              setRoomPromptText("");
              void onCustomize?.({ resetRoom: true });
            }}
            className="text-[11px] font-medium text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
          >
            {t(locale, "pet.resetRoomBtn")}
          </button>
        </div>

        <div className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/40 space-y-3">
          <div className="flex items-center gap-2">
            <input
              type="text"
              data-testid="desktop-pet-room-prompt-input"
              value={roomPromptText}
              onChange={(e) => setRoomPromptText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleApplyPrompt();
                }
              }}
              placeholder={t(locale, "pet.roomPromptPlaceholder")}
              className="flex-1 px-3 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
            />
            <button
              type="button"
              data-testid="desktop-pet-apply-prompt-btn"
              onClick={() => handleApplyPrompt()}
              disabled={!roomPromptText.trim()}
              className="px-3 py-1.5 rounded-lg text-[11.5px] font-medium bg-indigo-500 hover:bg-indigo-600 disabled:opacity-40 text-white transition-colors cursor-pointer shrink-0"
            >
              {t(locale, "pet.applyPromptBtn")}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {DESKTOP_PET_PROMPT_PRESETS.map((preset) => {
              const prompt = locale === "en" ? preset.promptEn : preset.promptJa;
              return (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`desktop-pet-prompt-preset-${preset.id}`}
                  onClick={() => handleApplyPrompt(prompt)}
                  className="px-2.5 py-1 rounded-full text-[11px] font-medium bg-white dark:bg-zinc-800 hover:bg-indigo-500/10 dark:hover:bg-indigo-500/20 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 cursor-pointer"
                >
                  {t(locale, `pet.preset.${preset.id}` as UiStringKey)}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-2 border-t border-zinc-200/70 dark:border-zinc-800">
            <label className="space-y-1">
              <span className="block text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">
                {t(locale, "pet.roomThemeLabel")}
              </span>
              <select
                data-testid="desktop-pet-room-theme-select"
                value={room.theme}
                onChange={(e) => {
                  const theme = e.target.value as DesktopPetRoomTheme;
                  if (onApplyRoomPreset) {
                    void onApplyRoomPreset(theme);
                  } else {
                    void onCustomize?.({ room: { theme } });
                  }
                }}
                className="w-full px-2.5 py-1.5 rounded-lg text-[11.5px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100"
              >
                {DESKTOP_PET_ROOM_THEMES.map((th) => (
                  <option key={th} value={th}>
                    {t(locale, `pet.theme.${th}` as UiStringKey)}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="block text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">
                {t(locale, "pet.roomTimeLabel")}
              </span>
              <select
                data-testid="desktop-pet-room-time-select"
                value={room.timeOfDay}
                onChange={(e) =>
                  void onCustomize?.({
                    room: { timeOfDay: e.target.value as DesktopPetTimeOfDay },
                  })
                }
                className="w-full px-2.5 py-1.5 rounded-lg text-[11.5px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100"
              >
                {DESKTOP_PET_TIMES_OF_DAY.map((tm) => (
                  <option key={tm} value={tm}>
                    {t(locale, `pet.time.${tm}` as UiStringKey)}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="block text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">
                {t(locale, "pet.roomWeatherLabel")}
              </span>
              <select
                data-testid="desktop-pet-room-weather-select"
                value={room.weather}
                onChange={(e) =>
                  void onCustomize?.({
                    room: { weather: e.target.value as DesktopPetWeather },
                  })
                }
                className="w-full px-2.5 py-1.5 rounded-lg text-[11.5px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100"
              >
                {DESKTOP_PET_WEATHERS.map((w) => (
                  <option key={w} value={w}>
                    {t(locale, `pet.weather.${w}` as UiStringKey)}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="block text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">
                {t(locale, "pet.roomLightingLabel")}
              </span>
              <select
                data-testid="desktop-pet-room-lighting-select"
                value={room.lighting}
                onChange={(e) =>
                  void onCustomize?.({
                    room: { lighting: e.target.value as DesktopPetLighting },
                  })
                }
                className="w-full px-2.5 py-1.5 rounded-lg text-[11.5px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100"
              >
                {DESKTOP_PET_LIGHTINGS.map((lt) => (
                  <option key={lt} value={lt}>
                    {t(locale, `pet.lighting.${lt}` as UiStringKey)}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="block text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">
                {t(locale, "pet.roomLoungeLabel")}
              </span>
              <select
                data-testid="desktop-pet-room-lounge-select"
                value={room.furniture.loungeType}
                onChange={(e) =>
                  void onCustomize?.({
                    room: {
                      furniture: { loungeType: e.target.value as DesktopPetLoungeType },
                    },
                  })
                }
                className="w-full px-2.5 py-1.5 rounded-lg text-[11.5px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100"
              >
                {DESKTOP_PET_LOUNGE_TYPES.map((lg) => (
                  <option key={lg} value={lg}>
                    {t(locale, `pet.lounge.${lg}` as UiStringKey)}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="block text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">
                {t(locale, "pet.roomPlantsLabel")}
              </span>
              <select
                data-testid="desktop-pet-room-plants-select"
                value={room.furniture.plantLevel}
                onChange={(e) =>
                  void onCustomize?.({
                    room: { furniture: { plantLevel: Number(e.target.value) } },
                  })
                }
                className="w-full px-2.5 py-1.5 rounded-lg text-[11.5px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100"
              >
                {[0, 1, 2, 3].map((lvl) => (
                  <option key={lvl} value={lvl}>
                    Lv.{lvl}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {(
              [
                "dualMonitor",
                "hasCat",
                "hasAquarium",
                "hasBookshelf",
                "hasRug",
                "hasCoffeeCorner",
              ] as const
            ).map((key) => {
              const active = room.furniture[key];
              return (
                <button
                  key={key}
                  type="button"
                  data-testid={`desktop-pet-furniture-${key}`}
                  aria-pressed={active}
                  onClick={() =>
                    void onCustomize?.({
                      room: { furniture: { [key]: !active } },
                    })
                  }
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                    active
                      ? "bg-indigo-500/15 border-indigo-500/40 text-indigo-700 dark:text-indigo-300"
                      : "bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
                  }`}
                >
                  {t(locale, `pet.furniture.${key}` as UiStringKey)}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* 4. Character Customization & Speech (Hot Reload) */}
      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
            <User className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
            <span>{t(locale, "pet.characterSectionTitle")}</span>
          </h3>
          <button
            type="button"
            data-testid="desktop-pet-reset-character-btn"
            onClick={() => void onCustomize?.({ resetCharacter: true })}
            className="text-[11px] font-medium text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
          >
            {t(locale, "pet.resetCharacterBtn")}
          </button>
        </div>

        <div className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/40 space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <label className="space-y-1">
              <span className="block text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">
                {t(locale, "pet.characterNameLabel")}
              </span>
              <input
                type="text"
                data-testid="desktop-pet-character-name-input"
                value={characterNameText}
                onChange={(e) => setCharacterNameText(e.target.value)}
                onBlur={handleCommitCharacterName}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleCommitCharacterName();
                  }
                }}
                className="w-full px-2.5 py-1.5 rounded-lg text-[11.5px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100"
              />
            </label>

            <label className="space-y-1">
              <span className="block text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">
                {t(locale, "pet.hairStyleLabel")}
              </span>
              <select
                data-testid="desktop-pet-hair-style-select"
                value={char.hairStyle}
                onChange={(e) =>
                  void onCustomize?.({
                    character: { hairStyle: e.target.value as DesktopPetHairStyle },
                  })
                }
                className="w-full px-2.5 py-1.5 rounded-lg text-[11.5px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100"
              >
                {DESKTOP_PET_HAIR_STYLES.map((hs) => (
                  <option key={hs} value={hs}>
                    {t(locale, `pet.hair.${hs}` as UiStringKey)}
                  </option>
                ))}
              </select>
            </label>

            <label className="space-y-1">
              <span className="block text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">
                {t(locale, "pet.outfitStyleLabel")}
              </span>
              <select
                data-testid="desktop-pet-outfit-style-select"
                value={char.outfitStyle}
                onChange={(e) =>
                  void onCustomize?.({
                    character: { outfitStyle: e.target.value as DesktopPetOutfitStyle },
                  })
                }
                className="w-full px-2.5 py-1.5 rounded-lg text-[11.5px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100"
              >
                {DESKTOP_PET_OUTFIT_STYLES.map((os) => (
                  <option key={os} value={os}>
                    {t(locale, `pet.outfit.${os}` as UiStringKey)}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-zinc-200/70 dark:border-zinc-800">
            <ColorField
              label={t(locale, "pet.hairColorLabel")}
              value={char.hairColor}
              fallbackHex="#EC94A0"
              testIdPrefix="desktop-pet-hair-color"
              onChange={(hairColor) => void onCustomize?.({ character: { hairColor } })}
            />
            <ColorField
              label={t(locale, "pet.eyeColorLabel")}
              value={char.eyeColor}
              fallbackHex="#3A88D8"
              testIdPrefix="desktop-pet-eye-color"
              onChange={(eyeColor) => void onCustomize?.({ character: { eyeColor } })}
            />
            <ColorField
              label={t(locale, "pet.outfitColorLabel")}
              value={char.outfitColor}
              fallbackHex="#344274"
              testIdPrefix="desktop-pet-outfit-color"
              onChange={(outfitColor) => void onCustomize?.({ character: { outfitColor } })}
            />
            <ColorField
              label={t(locale, "pet.ribbonColorLabel")}
              value={char.ribbonColor}
              fallbackHex="#4ED2F8"
              testIdPrefix="desktop-pet-ribbon-color"
              onChange={(ribbonColor) => void onCustomize?.({ character: { ribbonColor } })}
            />
          </div>

          <div className="space-y-1.5 pt-2 border-t border-zinc-200/70 dark:border-zinc-800">
            <div className="text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">
              {t(locale, "pet.accessoriesLabel")}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {DESKTOP_PET_ACCESSORIES.map((acc) => {
                const active = char.accessories.includes(acc);
                return (
                  <button
                    key={acc}
                    type="button"
                    data-testid={`desktop-pet-accessory-${acc}`}
                    aria-pressed={active}
                    onClick={() => handleToggleAccessory(acc)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                      active
                        ? "bg-indigo-500/15 border-indigo-500/40 text-indigo-700 dark:text-indigo-300"
                        : "bg-white dark:bg-zinc-900 border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
                    }`}
                  >
                    {t(locale, `pet.acc.${acc}` as UiStringKey)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Speech Bubble Tester */}
          <div className="flex items-center gap-2 pt-2 border-t border-zinc-200/70 dark:border-zinc-800">
            <MessageCircle className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
            <input
              type="text"
              data-testid="desktop-pet-say-input"
              value={sayText}
              onChange={(e) => setSayText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleSendSay();
                }
              }}
              placeholder={t(locale, "pet.sayPlaceholder")}
              className="flex-1 px-3 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
            />
            <button
              type="button"
              data-testid="desktop-pet-say-btn"
              onClick={handleSendSay}
              disabled={!sayText.trim() || !desktopPet.running}
              className="px-3 py-1.5 rounded-lg text-[11.5px] font-medium bg-indigo-500/12 hover:bg-indigo-500/20 disabled:opacity-40 text-indigo-700 dark:text-indigo-300 border border-indigo-500/25 cursor-pointer shrink-0"
            >
              {t(locale, "pet.sayBtn")}
            </button>
          </div>
        </div>
      </section>

      {/* 5. Collapsible Custom PNG & Canonical Paths Disclosure */}
      <details className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/30 px-3.5 py-2.5 text-[11px]">
        <summary className="font-medium text-zinc-700 dark:text-zinc-300 cursor-pointer select-none">
          {t(locale, "pet.advancedDetailsSummary")}
        </summary>
        <div className="mt-2.5 space-y-2 text-zinc-600 dark:text-zinc-400">
          <div className="font-mono text-[10.5px] break-all bg-white dark:bg-zinc-900 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800">
            {desktopPet.paths.dataDir}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              {desktopPet.customSprites.length > 0 ? (
                <span className="font-mono text-[10.5px]">
                  {desktopPet.customSprites.join(", ")}
                </span>
              ) : (
                <span>{t(locale, "pet.customSpritesEmpty")}</span>
              )}
            </div>
            {desktopPet.customSprites.length > 0 && (
              <button
                type="button"
                data-testid="desktop-pet-clear-sprites-btn"
                onClick={() => void onCustomize?.({ clearCustomSprites: true })}
                className="px-2 py-1 rounded text-[10.5px] font-medium bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 cursor-pointer"
              >
                {t(locale, "pet.clearSpritesBtn")}
              </button>
            )}
          </div>
        </div>
      </details>
    </div>
  );
});
