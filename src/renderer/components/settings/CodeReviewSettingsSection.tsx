import React, { useState } from "react";
import { ChevronDown, ChevronRight, Search } from "lucide-react";
import { t, type UiLocale } from "../../../shared/i18n.js";
import { DEFAULT_CODE_REVIEW_CONFIG } from "../../../shared/review.js";
import type {
  AgentProvider,
  CodeReviewConfig,
  ReviewErrorPolicy,
  ReviewExecutionMode,
  ReviewLandGatePolicy,
  ReviewModelStrategy,
} from "../../../shared/types.js";

export interface CodeReviewSettingsSectionProps {
  config?: CodeReviewConfig;
  locale: UiLocale;
  onUpdate?: (patch: Partial<CodeReviewConfig>) => void;
}

export const CodeReviewSettingsSection: React.FC<CodeReviewSettingsSectionProps> = ({
  config = DEFAULT_CODE_REVIEW_CONFIG,
  locale,
  onUpdate,
}) => {
  const [showAdvanced, setShowAdvanced] = useState(false);

  const toggleRow = (
    testId: string,
    label: string,
    checked: boolean,
    onToggle: () => void,
    disabled = false,
  ) => (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      data-testid={testId}
      onClick={onToggle}
      className={`w-full text-left px-3 py-2.5 rounded-xl border transition-all flex items-center justify-between gap-3 ${
        disabled
          ? "opacity-55 cursor-not-allowed bg-zinc-50/50 dark:bg-zinc-900/30 border-zinc-200/70 dark:border-zinc-800"
          : checked
            ? "bg-indigo-500/8 border-indigo-500/40 cursor-pointer"
            : "bg-zinc-50/70 dark:bg-zinc-900/50 border-zinc-200 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700 cursor-pointer"
      }`}
    >
      <span className="text-[12px] font-medium text-zinc-900 dark:text-zinc-100">{label}</span>
      <span
        aria-hidden="true"
        className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors ${
          checked ? "bg-indigo-500" : "bg-zinc-300 dark:bg-zinc-700"
        }`}
      >
        <span
          className={`pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform ${
            checked ? "translate-x-4" : "translate-x-0"
          }`}
        />
      </span>
    </button>
  );

  return (
    <section
      data-testid="code-review-settings-section"
      className="space-y-3 border-t border-zinc-200 dark:border-zinc-800 pt-5"
    >
      <div className="flex items-center gap-1.5">
        <Search className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
        <h3 className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100">
          {t(locale, "review.settingsTitle")}
        </h3>
      </div>

      <div className="space-y-2">
        {toggleRow(
          "code-review-enabled-toggle",
          t(locale, "review.settingsEnabled"),
          config.enabled,
          () => onUpdate?.({ enabled: !config.enabled }),
        )}

        {toggleRow(
          "code-review-auto-toggle",
          t(locale, "review.settingsAutoOnComplete"),
          config.autoReviewOnComplete,
          () => onUpdate?.({ autoReviewOnComplete: !config.autoReviewOnComplete }),
          !config.enabled,
        )}
      </div>

      {/* Execution Mode & Model Strategy */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            {t(locale, "review.settingsExecutionMode")}
          </span>
          <select
            data-testid="code-review-execution-mode"
            value={config.executionMode}
            onChange={(e) =>
              onUpdate?.({ executionMode: e.target.value as ReviewExecutionMode })
            }
            className="w-full text-[12px] rounded-lg px-2.5 py-1.5 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200"
          >
            <option value="auto">{t(locale, "review.settingsModeAuto")}</option>
            <option value="verify_only">{t(locale, "review.settingsModeVerifyOnly")}</option>
            <option value="read_only">{t(locale, "review.settingsModeReadOnly")}</option>
          </select>
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            {t(locale, "review.settingsModelStrategy")}
          </span>
          <select
            data-testid="code-review-model-strategy"
            value={config.modelStrategy}
            onChange={(e) =>
              onUpdate?.({ modelStrategy: e.target.value as ReviewModelStrategy })
            }
            className="w-full text-[12px] rounded-lg px-2.5 py-1.5 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200"
          >
            <option value="cross_provider_auto">
              {t(locale, "review.settingsStrategyCross")}
            </option>
            <option value="fixed">{t(locale, "review.settingsStrategyFixed")}</option>
            <option value="same_provider_fresh">
              {t(locale, "review.settingsStrategySame")}
            </option>
          </select>
        </label>
      </div>

      {config.modelStrategy === "fixed" && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <select
            data-testid="code-review-fixed-provider"
            aria-label="Fixed reviewer provider"
            value={config.reviewerProvider ?? ""}
            onChange={(e) =>
              onUpdate?.({
                reviewerProvider: (e.target.value || null) as AgentProvider | null,
              })
            }
            className="text-[12px] rounded-lg px-2.5 py-1.5 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700"
          >
            <option value="">Provider...</option>
            <option value="claude">Claude</option>
            <option value="codex">Codex</option>
            <option value="agy">AGY</option>
          </select>
          <input
            type="text"
            data-testid="code-review-fixed-model"
            value={config.reviewerModel ?? ""}
            onChange={(e) => onUpdate?.({ reviewerModel: e.target.value || null })}
            placeholder="Model ID (optional)"
            className="text-[12px] rounded-lg px-2.5 py-1.5 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700"
          />
          <select
            data-testid="code-review-fixed-effort"
            aria-label="Reviewer effort"
            value={config.reviewerEffort ?? "high"}
            onChange={(e) => onUpdate?.({ reviewerEffort: e.target.value || null })}
            className="text-[12px] rounded-lg px-2.5 py-1.5 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700"
          >
            <option value="low">low</option>
            <option value="medium">medium</option>
            <option value="high">high</option>
          </select>
        </div>
      )}

      {/* Auto-fix loop & Land Gate Policy */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            {t(locale, "review.settingsLandGate")}
          </span>
          <select
            data-testid="code-review-land-gate-policy"
            value={config.landGatePolicy}
            onChange={(e) =>
              onUpdate?.({ landGatePolicy: e.target.value as ReviewLandGatePolicy })
            }
            className="w-full text-[12px] rounded-lg px-2.5 py-1.5 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200"
          >
            <option value="off">{t(locale, "review.settingsLandGateOff")}</option>
            <option value="warn">{t(locale, "review.settingsLandGateWarn")}</option>
            <option value="block_on_blocker">{t(locale, "review.settingsLandGateBlock")}</option>
          </select>
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            {t(locale, "review.settingsMaxIterations")}
          </span>
          <select
            data-testid="code-review-max-iterations"
            value={config.maxFixIterations}
            onChange={(e) => onUpdate?.({ maxFixIterations: Number(e.target.value) })}
            className="w-full text-[12px] rounded-lg px-2.5 py-1.5 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200"
          >
            <option value={0}>0</option>
            <option value={1}>1</option>
            <option value={2}>2</option>
            <option value={3}>3</option>
          </select>
        </label>
      </div>

      <div className="space-y-2">
        {toggleRow(
          "code-review-autofix-toggle",
          t(locale, "review.settingsAutoFix"),
          config.autoFixBlockers,
          () => onUpdate?.({ autoFixBlockers: !config.autoFixBlockers }),
        )}

        {toggleRow(
          "code-review-browser-verify-toggle",
          t(locale, "review.settingsBrowserVerify"),
          config.enableBrowserVerification,
          () =>
            onUpdate?.({ enableBrowserVerification: !config.enableBrowserVerification }),
        )}
      </div>

      {/* Collapsible Advanced Options */}
      <div>
        <button
          type="button"
          data-testid="code-review-advanced-toggle"
          aria-expanded={showAdvanced}
          onClick={() => setShowAdvanced((v) => !v)}
          className="inline-flex items-center gap-1 text-[11.5px] font-medium text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
        >
          {showAdvanced ? (
            <ChevronDown className="w-3.5 h-3.5" />
          ) : (
            <ChevronRight className="w-3.5 h-3.5" />
          )}
          <span>Advanced</span>
        </button>

        {showAdvanced && (
          <div className="mt-2.5 space-y-2.5 pl-2 border-l-2 border-zinc-200 dark:border-zinc-800">
            {toggleRow(
              "code-review-skip-docs-toggle",
              t(locale, "review.settingsSkipDocsOnly"),
              config.skipDocsOnly,
              () => onUpdate?.({ skipDocsOnly: !config.skipDocsOnly }),
            )}

            {toggleRow(
              "code-review-ephemeral-wt-toggle",
              t(locale, "review.settingsEphemeralWorktree"),
              config.useEphemeralVerifyWorktree,
              () =>
                onUpdate?.({
                  useEphemeralVerifyWorktree: !config.useEphemeralVerifyWorktree,
                }),
            )}

            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                {t(locale, "review.settingsOnError")}
              </span>
              <select
                data-testid="code-review-on-error"
                value={config.onReviewError}
                onChange={(e) =>
                  onUpdate?.({ onReviewError: e.target.value as ReviewErrorPolicy })
                }
                className="w-full text-[12px] rounded-lg px-2.5 py-1.5 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700"
              >
                <option value="block_autoland">
                  {t(locale, "review.settingsOnErrorBlock")}
                </option>
                <option value="warn_and_continue">
                  {t(locale, "review.settingsOnErrorContinue")}
                </option>
              </select>
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                {t(locale, "review.settingsVerifyCommands")}
              </span>
              <textarea
                rows={2}
                data-testid="code-review-verify-commands"
                value={config.verifyCommands.join("\n")}
                onChange={(e) =>
                  onUpdate?.({
                    verifyCommands: e.target.value
                      .split(/\r?\n/)
                      .map((l) => l.trim())
                      .filter(Boolean),
                  })
                }
                placeholder="pnpm typecheck&#10;pnpm test"
                className="w-full text-[11.5px] font-mono rounded-lg px-2.5 py-1.5 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500/60"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                {t(locale, "review.settingsCustomInstructions")}
              </span>
              <textarea
                rows={2}
                data-testid="code-review-custom-instructions"
                value={config.customInstructions ?? ""}
                onChange={(e) =>
                  onUpdate?.({ customInstructions: e.target.value || null })
                }
                className="w-full text-[12px] rounded-lg px-2.5 py-1.5 bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500/60"
              />
            </label>
          </div>
        )}
      </div>
    </section>
  );
};
