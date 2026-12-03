import React from "react";
import { Check } from "lucide-react";
import { t, type UiLocale } from "../../../shared/i18n.js";
import type { IntegrationMode } from "../../../shared/types.js";
import type { IntegrationModeOption } from "../../lib/integration-mode.js";

export interface IntegrationModeSettingsSectionProps {
  defaultIntegrationMode: IntegrationMode;
  autoLandOnComplete: boolean;
  integrationOptions: readonly IntegrationModeOption[];
  locale: UiLocale;
  onSetDefaultIntegrationMode: (mode: IntegrationMode) => void;
  onSetAutoLandOnComplete?: (enabled: boolean) => void;
}

export const IntegrationModeSettingsSection: React.FC<IntegrationModeSettingsSectionProps> = ({
  defaultIntegrationMode,
  autoLandOnComplete,
  integrationOptions,
  locale,
  onSetDefaultIntegrationMode,
  onSetAutoLandOnComplete,
}) => (
  <section className="space-y-2.5 border-t border-zinc-200 dark:border-zinc-800 pt-5">
    <div>
      <h3 className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100">
        {t(locale, "settings.integrationTitle")}
      </h3>
      <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 mt-0.5">
        {t(locale, "settings.integrationDesc")}
      </p>
    </div>

    <div className="space-y-2">
      {integrationOptions.map((opt) => {
        const active = defaultIntegrationMode === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            data-testid={`integration-mode-${opt.id}`}
            onClick={() => onSetDefaultIntegrationMode(opt.id)}
            className={`w-full text-left p-3 rounded-xl border transition-all cursor-pointer ${
              active
                ? "bg-indigo-500/10 border-indigo-500/60 ring-1 ring-indigo-500/30"
                : "bg-zinc-50/70 dark:bg-zinc-900/50 border-zinc-200 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span
                  className={`w-4 h-4 rounded-full flex items-center justify-center border ${
                    active
                      ? "bg-indigo-500 border-indigo-500 text-white"
                      : "border-zinc-300 dark:border-zinc-600"
                  }`}
                >
                  {active && <Check className="w-2.5 h-2.5" />}
                </span>
                <span className="text-[13px] font-semibold text-zinc-900 dark:text-zinc-100">
                  {opt.label}
                </span>
                <code className="text-[10.5px] px-1.5 py-0.5 rounded bg-zinc-200/70 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400">
                  {opt.id}
                </code>
              </div>
            </div>
            <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 mt-1.5 pl-6 leading-relaxed">
              {opt.description}
            </p>
          </button>
        );
      })}
    </div>

    {/* Auto-Land on Worker Completion Toggle */}
    <div className="pt-2">
      <button
        type="button"
        role="switch"
        aria-checked={autoLandOnComplete}
        data-testid="auto-land-toggle"
        onClick={() => onSetAutoLandOnComplete?.(!autoLandOnComplete)}
        className={`w-full text-left p-3 rounded-xl border transition-all cursor-pointer flex items-start justify-between gap-3 ${
          autoLandOnComplete
            ? "bg-emerald-500/8 border-emerald-500/40 ring-1 ring-emerald-500/20"
            : "bg-zinc-50/70 dark:bg-zinc-900/50 border-zinc-200 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700"
        }`}
      >
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100">
              {t(locale, "settings.autoLandTitle")}
            </span>
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                autoLandOnComplete
                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                  : "bg-zinc-200/80 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400"
              }`}
            >
              {autoLandOnComplete ? "ON" : "OFF"}
            </span>
          </div>
          <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
            {t(locale, "settings.autoLandDesc")}
          </p>
        </div>
        <span
          aria-hidden="true"
          className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors mt-0.5 ${
            autoLandOnComplete ? "bg-emerald-500" : "bg-zinc-300 dark:bg-zinc-700"
          }`}
        >
          <span
            className={`pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform ${
              autoLandOnComplete ? "translate-x-4" : "translate-x-0"
            }`}
          />
        </span>
      </button>
    </div>
  </section>
);
