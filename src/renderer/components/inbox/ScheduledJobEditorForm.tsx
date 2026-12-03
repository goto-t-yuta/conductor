import React, { useMemo } from "react";
import { AlertTriangle, CheckCircle2, Loader2, Terminal, X } from "lucide-react";
import {
  DEFAULT_JOB_CRON_EXPRESSION,
  DEFAULT_JOB_INTERVAL_MINUTES,
  MAX_JOB_INTERVAL_MINUTES,
  MIN_JOB_INTERVAL_MINUTES,
  computeNextCronRun,
  validateCronExpression,
  type ScheduledJobScheduleKind,
} from "../../../shared/inbox.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import type { AgentProvider, Project, ProviderStatus } from "../../../shared/types.js";
import {
  PROVIDER_IDS,
  formatDateTime,
  getProviderLabel,
  type JobEditorDraft,
} from "./inbox-helpers.js";

export interface ScheduledJobEditorFormProps {
  draft: JobEditorDraft;
  projects: Project[];
  providers?: Record<AgentProvider, ProviderStatus>;
  locale: UiLocale;
  saving: boolean;
  error: string | null;
  onChangeDraft: React.Dispatch<React.SetStateAction<JobEditorDraft | null>>;
  onSubmit: (e: React.FormEvent) => void;
  onCancel: () => void;
}

export const ScheduledJobEditorForm: React.FC<ScheduledJobEditorFormProps> = ({
  draft,
  projects,
  providers,
  locale,
  saving,
  error,
  onChangeDraft,
  onSubmit,
  onCancel,
}) => {
  const cronPreview = useMemo(() => {
    if (draft.scheduleKind !== "cron") {
      return null;
    }
    const validation = validateCronExpression(draft.cronExpression);
    if (!validation.ok) {
      return {
        valid: false as const,
        error: validation.error ?? "",
        nextRun: null,
      };
    }
    const nextRun = computeNextCronRun(draft.cronExpression);
    return {
      valid: true as const,
      error: null,
      nextRun,
    };
  }, [draft.scheduleKind, draft.cronExpression]);

  const applySchedulePreset = (preset: {
    scheduleKind: ScheduledJobScheduleKind;
    intervalMinutes?: number;
    cronExpression?: string;
  }) => {
    onChangeDraft((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        scheduleKind: preset.scheduleKind,
        intervalMinutes: preset.intervalMinutes ?? prev.intervalMinutes,
        cronExpression: preset.cronExpression ?? prev.cronExpression,
      };
    });
  };

  return (
    <form
      data-testid="scheduled-job-editor"
      onSubmit={onSubmit}
      className="rounded-xl border border-indigo-500/40 bg-indigo-500/[0.04] dark:bg-indigo-500/[0.06] p-4 space-y-3.5"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[13.5px] font-semibold text-zinc-900 dark:text-zinc-100">
          {draft.id ? t(locale, "jobs.editorEditTitle") : t(locale, "jobs.editorCreateTitle")}
        </h3>
        <button
          type="button"
          onClick={onCancel}
          aria-label={t(locale, "common.close")}
          className="p-1 rounded-md hover:bg-zinc-200/70 dark:hover:bg-zinc-800 text-zinc-500 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Name, Description & Enabled */}
      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
        <div className="sm:col-span-5 space-y-1">
          <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
            {t(locale, "jobs.fieldName")} *
          </label>
          <input
            type="text"
            required
            data-testid="job-editor-name"
            value={draft.name}
            onChange={(e) =>
              onChangeDraft((prev) => (prev ? { ...prev, name: e.target.value } : prev))
            }
            placeholder={t(locale, "jobs.fieldNamePlaceholder")}
            className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
          />
        </div>

        <div className="sm:col-span-5 space-y-1">
          <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
            {t(locale, "jobs.fieldDescription")}
          </label>
          <input
            type="text"
            data-testid="job-editor-description"
            value={draft.description}
            onChange={(e) =>
              onChangeDraft((prev) => (prev ? { ...prev, description: e.target.value } : prev))
            }
            placeholder={t(locale, "jobs.fieldDescriptionPlaceholder")}
            className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
          />
        </div>

        <div className="sm:col-span-2 flex items-end pb-1">
          <label className="inline-flex items-center gap-2 text-[12px] font-medium text-zinc-700 dark:text-zinc-200 cursor-pointer select-none">
            <input
              type="checkbox"
              data-testid="job-editor-enabled"
              checked={draft.enabled}
              onChange={(e) =>
                onChangeDraft((prev) => (prev ? { ...prev, enabled: e.target.checked } : prev))
              }
              className="rounded border-zinc-300 dark:border-zinc-600 text-indigo-500 focus:ring-indigo-500"
            />
            <span>
              {draft.enabled ? t(locale, "jobs.enabledLabel") : t(locale, "jobs.disabledLabel")}
            </span>
          </label>
        </div>
      </div>

      {/* Schedule Kind, Presets & Live Cron Preview */}
      <div className="space-y-2 rounded-lg border border-zinc-200/80 dark:border-zinc-800 bg-white/80 dark:bg-zinc-900/60 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
              {t(locale, "jobs.fieldScheduleKind")}
            </span>
            <div className="inline-flex items-center p-0.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-zinc-200/80 dark:border-zinc-700">
              <button
                type="button"
                data-testid="job-schedule-kind-interval"
                onClick={() =>
                  onChangeDraft((prev) => (prev ? { ...prev, scheduleKind: "interval" } : prev))
                }
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                  draft.scheduleKind === "interval"
                    ? "bg-white dark:bg-zinc-700 text-zinc-900 dark:text-zinc-100 shadow-xs"
                    : "text-zinc-500 dark:text-zinc-400"
                }`}
              >
                {t(locale, "jobs.scheduleKindInterval")}
              </button>
              <button
                type="button"
                data-testid="job-schedule-kind-cron"
                onClick={() =>
                  onChangeDraft((prev) => (prev ? { ...prev, scheduleKind: "cron" } : prev))
                }
                className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                  draft.scheduleKind === "cron"
                    ? "bg-white dark:bg-zinc-700 text-zinc-900 dark:text-zinc-100 shadow-xs"
                    : "text-zinc-500 dark:text-zinc-400"
                }`}
              >
                {t(locale, "jobs.scheduleKindCron")}
              </button>
            </div>
          </div>

          {/* Quick preset chips */}
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              onClick={() => applySchedulePreset({ scheduleKind: "interval", intervalMinutes: 15 })}
              className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:border-indigo-500/50 hover:text-indigo-600 dark:hover:text-indigo-300 cursor-pointer"
            >
              {t(locale, "jobs.preset15m")}
            </button>
            <button
              type="button"
              onClick={() => applySchedulePreset({ scheduleKind: "interval", intervalMinutes: 30 })}
              className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:border-indigo-500/50 hover:text-indigo-600 dark:hover:text-indigo-300 cursor-pointer"
            >
              {t(locale, "jobs.preset30m")}
            </button>
            <button
              type="button"
              onClick={() => applySchedulePreset({ scheduleKind: "interval", intervalMinutes: 60 })}
              className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:border-indigo-500/50 hover:text-indigo-600 dark:hover:text-indigo-300 cursor-pointer"
            >
              {t(locale, "jobs.preset60m")}
            </button>
            <button
              type="button"
              onClick={() =>
                applySchedulePreset({
                  scheduleKind: "cron",
                  cronExpression: "*/30 9-19 * * 1-5",
                })
              }
              className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:border-indigo-500/50 hover:text-indigo-600 dark:hover:text-indigo-300 cursor-pointer"
            >
              {t(locale, "jobs.presetWorkdays30m")}
            </button>
            <button
              type="button"
              onClick={() =>
                applySchedulePreset({
                  scheduleKind: "cron",
                  cronExpression: "0 9 * * 1-5",
                })
              }
              className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:border-indigo-500/50 hover:text-indigo-600 dark:hover:text-indigo-300 cursor-pointer"
            >
              {t(locale, "jobs.presetWeekday9am")}
            </button>
          </div>
        </div>

        {draft.scheduleKind === "interval" ? (
          <div className="flex items-center gap-2.5 pt-1">
            <label className="text-[11.5px] font-medium text-zinc-600 dark:text-zinc-400">
              {t(locale, "jobs.fieldIntervalMinutes")}
            </label>
            <input
              type="number"
              data-testid="job-editor-interval"
              min={MIN_JOB_INTERVAL_MINUTES}
              max={MAX_JOB_INTERVAL_MINUTES}
              value={draft.intervalMinutes}
              onChange={(e) => {
                const val = Number(e.target.value);
                onChangeDraft((prev) =>
                  prev
                    ? {
                        ...prev,
                        intervalMinutes: Number.isFinite(val) ? val : DEFAULT_JOB_INTERVAL_MINUTES,
                      }
                    : prev,
                );
              }}
              className="w-28 px-2.5 py-1 rounded-lg text-[12px] font-mono bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
            />
            <span className="text-[11.5px] text-zinc-500 dark:text-zinc-400">
              {t(locale, "jobs.scheduleEveryMin", {
                minutes: Math.max(
                  MIN_JOB_INTERVAL_MINUTES,
                  Math.round(draft.intervalMinutes) || DEFAULT_JOB_INTERVAL_MINUTES,
                ),
              })}
            </span>
          </div>
        ) : (
          <div className="space-y-1.5 pt-1">
            <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
              {t(locale, "jobs.fieldCronExpression")}
            </label>
            <input
              type="text"
              data-testid="job-editor-cron"
              value={draft.cronExpression}
              onChange={(e) =>
                onChangeDraft((prev) =>
                  prev ? { ...prev, cronExpression: e.target.value } : prev,
                )
              }
              placeholder={DEFAULT_JOB_CRON_EXPRESSION}
              className="w-full px-2.5 py-1.5 rounded-lg text-[12px] font-mono bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
            />
            {cronPreview && cronPreview.valid && cronPreview.nextRun && (
              <div
                data-testid="job-cron-preview"
                className="inline-flex items-center gap-1.5 text-[11px] text-emerald-700 dark:text-emerald-300"
              >
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {t(locale, "jobs.cronValidNext", {
                    time: formatDateTime(cronPreview.nextRun.toISOString(), locale),
                  })}
                </span>
              </div>
            )}
            {cronPreview && !cronPreview.valid && (
              <div
                data-testid="job-cron-error"
                className="inline-flex items-center gap-1.5 text-[11px] text-rose-600 dark:text-rose-400"
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>{t(locale, "jobs.cronInvalid", { error: cronPreview.error })}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Target Project & Provider */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1">
          <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
            {t(locale, "jobs.fieldProject")}
          </label>
          <select
            data-testid="job-editor-project"
            value={draft.projectId}
            onChange={(e) =>
              onChangeDraft((prev) => (prev ? { ...prev, projectId: e.target.value } : prev))
            }
            className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500 cursor-pointer"
          >
            <option value="">{t(locale, "inbox.projectGeneral")}</option>
            {projects.map((proj) => (
              <option key={proj.id} value={proj.id}>
                {proj.gitBranch ? `${proj.name} (${proj.gitBranch})` : proj.name}
              </option>
            ))}
          </select>
        </div>

        <div className="space-y-1">
          <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
            {t(locale, "jobs.fieldProvider")}
          </label>
          <select
            data-testid="job-editor-provider"
            value={draft.provider}
            onChange={(e) =>
              onChangeDraft((prev) =>
                prev ? { ...prev, provider: e.target.value as AgentProvider | "" } : prev,
              )
            }
            className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500 cursor-pointer"
          >
            <option value="">{t(locale, "jobs.providerDefault")}</option>
            {PROVIDER_IDS.map((pid) => (
              <option key={pid} value={pid}>
                {getProviderLabel(pid, providers)}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Execution Prompt */}
      <div className="space-y-1.5">
        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
          {t(locale, "jobs.fieldPrompt")} *
        </label>
        <textarea
          rows={6}
          required
          data-testid="job-editor-prompt"
          value={draft.prompt}
          onChange={(e) =>
            onChangeDraft((prev) => (prev ? { ...prev, prompt: e.target.value } : prev))
          }
          placeholder={t(locale, "jobs.fieldPromptPlaceholder")}
          className="w-full px-3 py-2 rounded-lg text-[12px] font-mono leading-relaxed bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500 resize-y"
        />
        <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 text-[10.5px] font-mono text-zinc-600 dark:text-zinc-400">
          <Terminal className="w-3 h-3 text-indigo-500 shrink-0" />
          <span>{t(locale, "jobs.mcpHint")}</span>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-1.5 text-[11.5px] text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/25 rounded-lg px-3 py-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          data-testid="job-editor-cancel"
          onClick={onCancel}
          className="px-3 py-1.5 rounded-lg text-[12px] font-medium bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-700/80 cursor-pointer"
        >
          {t(locale, "common.cancel")}
        </button>
        <button
          type="submit"
          data-testid="job-editor-save"
          disabled={
            saving ||
            !draft.name.trim() ||
            !draft.prompt.trim() ||
            (draft.scheduleKind === "cron" && cronPreview !== null && !cronPreview.valid)
          }
          className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-[12px] font-semibold bg-indigo-500 text-white hover:bg-indigo-600 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
        >
          {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          <span>{t(locale, "jobs.saveJobBtn")}</span>
        </button>
      </div>
    </form>
  );
};
