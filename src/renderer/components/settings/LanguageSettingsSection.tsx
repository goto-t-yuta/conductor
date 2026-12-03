import React from "react";
import { Check, Globe } from "lucide-react";
import {
  getLocalizedLanguageOptionMeta,
  resolveUiLocale,
  t,
  type UiLocale,
} from "../../../shared/i18n.js";
import { LANGUAGE_OPTIONS } from "../../../shared/language.js";
import type { PreferredLanguage } from "../../../shared/types.js";

export interface LanguageSettingsSectionProps {
  preferredLanguage: PreferredLanguage;
  locale?: UiLocale;
  onChangePreferredLanguage?: (language: PreferredLanguage) => void;
}

export const LanguageSettingsSection: React.FC<LanguageSettingsSectionProps> = ({
  preferredLanguage,
  locale,
  onChangePreferredLanguage,
}) => {
  const activeLocale = locale ?? resolveUiLocale(preferredLanguage);
  return (
    <section className="space-y-2.5">
      <div>
        <h3 className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
          <Globe className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
          <span>{t(activeLocale, "settings.languageTitle")}</span>
        </h3>
        <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 mt-0.5">
          {t(activeLocale, "settings.languageDesc")}
        </p>
      </div>

      <div className="space-y-2">
        {LANGUAGE_OPTIONS.map((opt) => {
          const active = preferredLanguage === opt.id;
          const meta = getLocalizedLanguageOptionMeta(opt.id, activeLocale);
          return (
            <button
              key={opt.id}
              type="button"
              data-testid={`preferred-language-${opt.id}`}
              aria-pressed={active}
              onClick={() => onChangePreferredLanguage?.(opt.id)}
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
                    {meta.label}
                  </span>
                  <code className="text-[10.5px] px-1.5 py-0.5 rounded bg-zinc-200/70 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400">
                    {opt.id}
                  </code>
                </div>
              </div>
              <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 mt-1.5 pl-6 leading-relaxed">
                {meta.description}
              </p>
            </button>
          );
        })}
      </div>
    </section>
  );
};
