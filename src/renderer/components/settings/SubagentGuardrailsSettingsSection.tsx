import React from "react";
import { Zap } from "lucide-react";
import { t, type UiLocale } from "../../../shared/i18n.js";
import type { SubagentGuardrailConfig, SubagentModelTier } from "../../../shared/types.js";

const DEFAULT_UI_SUBAGENT_GUARDRAILS: SubagentGuardrailConfig = {
  enabled: true,
  maxConcurrentPerTask: null,
  maxConcurrentGlobal: null,
  maxTotalSpawnsPerTask: null,
  maxNestingDepth: 1,
  inactivityTimeoutMs: 300_000,
  taskBudgetSoftWarnUsd: null,
  taskBudgetHardCapUsd: null,
  taskTokenHardCap: null,
  defaultModelTier: "balanced",
};

export interface SubagentGuardrailsSettingsSectionProps {
  config?: SubagentGuardrailConfig;
  locale: UiLocale;
  onUpdate?: (patch: Partial<SubagentGuardrailConfig>) => void;
}

export const SubagentGuardrailsSettingsSection: React.FC<SubagentGuardrailsSettingsSectionProps> = ({
  config,
  locale,
  onUpdate,
}) => {
  const effective = config ?? DEFAULT_UI_SUBAGENT_GUARDRAILS;
  const hasAnyLimit =
    effective.maxConcurrentPerTask !== null ||
    effective.maxConcurrentGlobal !== null ||
    effective.maxTotalSpawnsPerTask !== null ||
    effective.taskBudgetSoftWarnUsd !== null ||
    effective.taskBudgetHardCapUsd !== null ||
    effective.taskTokenHardCap !== null;

  const parseOptionalInt = (raw: string): number | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n <= 0) return null;
    return Math.floor(n);
  };

  const parseOptionalFloat = (raw: string): number | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n <= 0) return null;
    return Math.round(n * 10_000) / 10_000;
  };

  return (
    <section
      data-testid="settings-subagents-section"
      className="space-y-3 border-t border-zinc-200 dark:border-zinc-800 pt-5"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Zap className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
            <h3 className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100">
              {t(locale, "settings.subagentsHeading")}
            </h3>
            {!hasAnyLimit && effective.enabled && (
              <span
                data-testid="settings-subagents-unlimited-badge"
                className="px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-500/12 text-indigo-600 dark:text-indigo-300"
              >
                {t(locale, "settings.subagentsUnlimitedBadge")}
              </span>
            )}
          </div>
          <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">
            {t(locale, "settings.subagentsDesc")}
          </p>
        </div>
      </div>

      {/* Master Enable/Disable Switch */}
      <button
        type="button"
        role="switch"
        aria-checked={effective.enabled}
        data-testid="settings-subagents-enabled-toggle"
        onClick={() => onUpdate?.({ enabled: !effective.enabled })}
        className={`w-full text-left p-3 rounded-xl border transition-all cursor-pointer flex items-start justify-between gap-3 ${
          effective.enabled
            ? "bg-indigo-500/[0.06] border-indigo-500/35 ring-1 ring-indigo-500/15"
            : "bg-zinc-50/70 dark:bg-zinc-900/50 border-zinc-200 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700"
        }`}
      >
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100">
              {t(locale, "settings.subagentsEnabledLabel")}
            </span>
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                effective.enabled
                  ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
                  : "bg-zinc-200/80 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400"
              }`}
            >
              {effective.enabled ? "ON" : "OFF"}
            </span>
          </div>
          <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
            {t(locale, "settings.subagentsEnabledDesc")}
          </p>
        </div>
        <span
          aria-hidden="true"
          className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors mt-0.5 ${
            effective.enabled ? "bg-indigo-500" : "bg-zinc-300 dark:bg-zinc-700"
          }`}
        >
          <span
            className={`pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform ${
              effective.enabled ? "translate-x-4" : "translate-x-0"
            }`}
          />
        </span>
      </button>

      {/* Optional Limits Grid (Blank = Unlimited) */}
      {effective.enabled && (
        <div className="rounded-xl p-3 bg-zinc-50/80 dark:bg-zinc-900/50 border border-zinc-200/80 dark:border-zinc-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              {t(locale, "settings.subagentsUnlimitedHint")}
            </p>
            {hasAnyLimit && (
              <button
                type="button"
                data-testid="settings-subagents-reset-unlimited"
                onClick={() =>
                  onUpdate?.({
                    maxConcurrentPerTask: null,
                    maxConcurrentGlobal: null,
                    maxTotalSpawnsPerTask: null,
                    taskBudgetSoftWarnUsd: null,
                    taskBudgetHardCapUsd: null,
                    taskTokenHardCap: null,
                  })
                }
                className="px-2 py-0.5 rounded-md text-[11px] font-medium text-indigo-600 dark:text-indigo-300 bg-indigo-500/10 hover:bg-indigo-500/18 transition-colors cursor-pointer"
              >
                {t(locale, "settings.subagentsResetUnlimited")}
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <label className="space-y-1">
              <span className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                {t(locale, "settings.subagentsMaxPerTask")}
              </span>
              <input
                type="number"
                min={1}
                step={1}
                data-testid="settings-subagents-max-per-task"
                placeholder={t(locale, "settings.subagentsUnlimitedPlaceholder")}
                value={effective.maxConcurrentPerTask ?? ""}
                onChange={(e) =>
                  onUpdate?.({ maxConcurrentPerTask: parseOptionalInt(e.target.value) })
                }
                className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-950/80 border border-zinc-200 dark:border-zinc-700/80 outline-none focus:border-indigo-500 tabular-nums"
              />
            </label>

            <label className="space-y-1">
              <span className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                {t(locale, "settings.subagentsMaxGlobal")}
              </span>
              <input
                type="number"
                min={1}
                step={1}
                data-testid="settings-subagents-max-global"
                placeholder={t(locale, "settings.subagentsUnlimitedPlaceholder")}
                value={effective.maxConcurrentGlobal ?? ""}
                onChange={(e) =>
                  onUpdate?.({ maxConcurrentGlobal: parseOptionalInt(e.target.value) })
                }
                className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-950/80 border border-zinc-200 dark:border-zinc-700/80 outline-none focus:border-indigo-500 tabular-nums"
              />
            </label>

            <label className="space-y-1">
              <span className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                {t(locale, "settings.subagentsMaxTotalSpawns")}
              </span>
              <input
                type="number"
                min={1}
                step={1}
                data-testid="settings-subagents-max-total-spawns"
                placeholder={t(locale, "settings.subagentsUnlimitedPlaceholder")}
                value={effective.maxTotalSpawnsPerTask ?? ""}
                onChange={(e) =>
                  onUpdate?.({ maxTotalSpawnsPerTask: parseOptionalInt(e.target.value) })
                }
                className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-950/80 border border-zinc-200 dark:border-zinc-700/80 outline-none focus:border-indigo-500 tabular-nums"
              />
            </label>

            <label className="space-y-1">
              <span className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                {t(locale, "settings.subagentsDefaultModelTier")}
              </span>
              <select
                data-testid="settings-subagents-default-tier"
                value={effective.defaultModelTier}
                onChange={(e) =>
                  onUpdate?.({ defaultModelTier: e.target.value as SubagentModelTier })
                }
                className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-950/80 border border-zinc-200 dark:border-zinc-700/80 outline-none focus:border-indigo-500"
              >
                <option value="inherit">{t(locale, "settings.subagentsTierInherit")}</option>
                <option value="balanced">{t(locale, "settings.subagentsTierBalanced")}</option>
                <option value="fast">{t(locale, "settings.subagentsTierFast")}</option>
                <option value="strong">{t(locale, "settings.subagentsTierStrong")}</option>
              </select>
            </label>

            <label className="space-y-1">
              <span className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                {t(locale, "settings.subagentsBudgetSoftWarnUsd")}
              </span>
              <input
                type="number"
                min={0.01}
                step={0.5}
                data-testid="settings-subagents-budget-soft-warn"
                placeholder={t(locale, "settings.subagentsUnlimitedPlaceholder")}
                value={effective.taskBudgetSoftWarnUsd ?? ""}
                onChange={(e) =>
                  onUpdate?.({ taskBudgetSoftWarnUsd: parseOptionalFloat(e.target.value) })
                }
                className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-950/80 border border-zinc-200 dark:border-zinc-700/80 outline-none focus:border-indigo-500 tabular-nums"
              />
            </label>

            <label className="space-y-1">
              <span className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                {t(locale, "settings.subagentsBudgetHardCapUsd")}
              </span>
              <input
                type="number"
                min={0.01}
                step={0.5}
                data-testid="settings-subagents-budget-hard-cap"
                placeholder={t(locale, "settings.subagentsUnlimitedPlaceholder")}
                value={effective.taskBudgetHardCapUsd ?? ""}
                onChange={(e) =>
                  onUpdate?.({ taskBudgetHardCapUsd: parseOptionalFloat(e.target.value) })
                }
                className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-950/80 border border-zinc-200 dark:border-zinc-700/80 outline-none focus:border-indigo-500 tabular-nums"
              />
            </label>

            <label className="space-y-1 sm:col-span-2">
              <span className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                {t(locale, "settings.subagentsTokenHardCap")}
              </span>
              <input
                type="number"
                min={1000}
                step={50000}
                data-testid="settings-subagents-token-hard-cap"
                placeholder={t(locale, "settings.subagentsUnlimitedPlaceholder")}
                value={effective.taskTokenHardCap ?? ""}
                onChange={(e) =>
                  onUpdate?.({ taskTokenHardCap: parseOptionalInt(e.target.value) })
                }
                className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-950/80 border border-zinc-200 dark:border-zinc-700/80 outline-none focus:border-indigo-500 tabular-nums"
              />
            </label>
          </div>
        </div>
      )}
    </section>
  );
};
