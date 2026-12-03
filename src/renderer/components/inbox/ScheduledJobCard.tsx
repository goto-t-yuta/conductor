import React from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Cpu,
  Folder,
  Loader2,
  Pencil,
  Play,
  Square,
  Trash2,
} from "lucide-react";
import type { ScheduledJob } from "../../../shared/inbox.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import type { AgentProvider, Project, ProviderStatus } from "../../../shared/types.js";
import { formatDateTime, getProviderLabel } from "./inbox-helpers.js";

export interface ScheduledJobCardProps {
  job: ScheduledJob;
  locale: UiLocale;
  targetProject: Project | null;
  providers?: Record<AgentProvider, ProviderStatus>;
  isBusy: boolean;
  isSummaryExpanded: boolean;
  actionError: string | null;
  canCancel: boolean;
  onToggle: (job: ScheduledJob) => void;
  onRunNow: (job: ScheduledJob) => void;
  onCancel: (job: ScheduledJob) => void;
  onEdit: (job: ScheduledJob) => void;
  onDuplicate: (job: ScheduledJob) => void;
  onDelete: (jobId: string) => void;
  onToggleSummary: (jobId: string) => void;
}

export const ScheduledJobCard: React.FC<ScheduledJobCardProps> = ({
  job,
  locale,
  targetProject,
  providers,
  isBusy,
  isSummaryExpanded,
  actionError,
  canCancel,
  onToggle,
  onRunNow,
  onCancel,
  onEdit,
  onDuplicate,
  onDelete,
  onToggleSummary,
}) => {
  const isRunning = job.lastStatus === "running";
  const scheduleLabel =
    job.scheduleKind === "cron"
      ? t(locale, "jobs.scheduleCron", { expr: job.cronExpression })
      : t(locale, "jobs.scheduleEveryMin", { minutes: job.intervalMinutes });

  const statusMeta = (() => {
    switch (job.lastStatus) {
      case "running":
        return {
          label: t(locale, "jobs.statusRunning"),
          cls: "bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 border-indigo-500/30",
        };
      case "success":
        return {
          label: t(locale, "jobs.statusSuccess"),
          cls: "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
        };
      case "error":
        return {
          label: t(locale, "jobs.statusError"),
          cls: "bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/30",
        };
      default:
        return {
          label: t(locale, "jobs.statusIdle"),
          cls: "bg-zinc-200/70 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 border-zinc-300/70 dark:border-zinc-700",
        };
    }
  })();

  return (
    <div
      data-testid={`scheduled-job-${job.id}`}
      className={`rounded-xl border p-3.5 space-y-2.5 transition-colors ${
        job.enabled
          ? "bg-white dark:bg-zinc-900/60 border-zinc-200 dark:border-zinc-800"
          : "bg-zinc-50/70 dark:bg-zinc-900/30 border-zinc-200/70 dark:border-zinc-800/70 opacity-80"
      }`}
    >
      {/* Top row: Toggle + Name + Badges + Actions */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          {/* Enable/Disable Switch */}
          <button
            type="button"
            role="switch"
            aria-checked={job.enabled}
            aria-label={`${job.name}: ${
              job.enabled ? t(locale, "jobs.enabledLabel") : t(locale, "jobs.disabledLabel")
            }`}
            data-testid={`job-toggle-${job.id}`}
            disabled={isBusy}
            onClick={() => onToggle(job)}
            className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors mt-0.5 cursor-pointer disabled:opacity-60 ${
              job.enabled ? "bg-indigo-500" : "bg-zinc-300 dark:bg-zinc-700"
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow transform transition-transform ${
                job.enabled ? "translate-x-4" : "translate-x-0"
              }`}
            />
          </button>

          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[13.5px] font-semibold text-zinc-900 dark:text-zinc-100">
                {job.name}
              </span>

              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-zinc-800 border border-zinc-200/80 dark:border-zinc-700 font-mono text-[10.5px] text-zinc-700 dark:text-zinc-300">
                <Clock className="w-2.5 h-2.5 shrink-0" />
                <span>{scheduleLabel}</span>
              </span>

              {targetProject && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-zinc-800 border border-zinc-200/80 dark:border-zinc-700 text-[10.5px] text-zinc-700 dark:text-zinc-300">
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: targetProject.colorHex }}
                  />
                  <Folder className="w-2.5 h-2.5 shrink-0 text-zinc-400" />
                  <span className="truncate max-w-[140px]">{targetProject.name}</span>
                </span>
              )}

              {job.provider && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-zinc-100 dark:bg-zinc-800 border border-zinc-200/80 dark:border-zinc-700 text-[10.5px] text-zinc-600 dark:text-zinc-300">
                  <Cpu className="w-2.5 h-2.5 shrink-0" />
                  <span>{getProviderLabel(job.provider, providers)}</span>
                </span>
              )}

              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold border ${statusMeta.cls}`}
              >
                {isRunning && <Loader2 className="w-2.5 h-2.5 animate-spin" />}
                <span>{statusMeta.label}</span>
              </span>
            </div>

            {job.description && (
              <p className="text-[12px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
                {job.description}
              </p>
            )}
          </div>
        </div>

        {/* Action buttons */}
        <div className="flex items-center gap-1.5 shrink-0">
          {isRunning ? (
            <button
              type="button"
              data-testid={`job-stop-${job.id}`}
              disabled={!canCancel || isBusy}
              onClick={() => onCancel(job)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium bg-rose-500/12 border border-rose-500/35 text-rose-700 dark:text-rose-300 hover:bg-rose-500/20 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              <Square className="w-3 h-3 fill-current" />
              <span>{t(locale, "jobs.stopRunBtn")}</span>
            </button>
          ) : (
            <button
              type="button"
              data-testid={`job-run-now-${job.id}`}
              disabled={isBusy}
              onClick={() => onRunNow(job)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-semibold bg-indigo-500 text-white hover:bg-indigo-600 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
            >
              {isBusy ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Play className="w-3 h-3 fill-current" />
              )}
              <span>{t(locale, "jobs.runNowBtn")}</span>
            </button>
          )}

          <button
            type="button"
            data-testid={`job-edit-${job.id}`}
            onClick={() => onEdit(job)}
            title={t(locale, "jobs.editBtn")}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11.5px] font-medium bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:border-indigo-500/50 cursor-pointer"
          >
            <Pencil className="w-3 h-3" />
            <span>{t(locale, "jobs.editBtn")}</span>
          </button>

          <button
            type="button"
            data-testid={`job-duplicate-${job.id}`}
            onClick={() => onDuplicate(job)}
            title={t(locale, "jobs.duplicateBtn")}
            aria-label={t(locale, "jobs.duplicateBtn")}
            className="p-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:border-indigo-500/50 cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            data-testid={`job-delete-${job.id}`}
            onClick={() => onDelete(job.id)}
            title={t(locale, "common.delete")}
            aria-label={t(locale, "common.delete")}
            className="p-1.5 rounded-lg text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Metadata Row */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-500 dark:text-zinc-400 pl-11 tabular-nums">
        <span>
          {job.lastRunAt
            ? t(locale, "jobs.lastRun", {
                time: formatDateTime(job.lastRunAt, locale),
              })
            : t(locale, "jobs.neverRun")}
        </span>
        {job.enabled && job.nextRunAt && (
          <span>
            {t(locale, "jobs.nextRun", {
              time: formatDateTime(job.nextRunAt, locale),
            })}
          </span>
        )}
        <span>{t(locale, "jobs.runCount", { count: job.runCount })}</span>
        <span>{t(locale, "jobs.upsertedCount", { count: job.lastItemsUpserted })}</span>
      </div>

      {/* Last Output Summary */}
      {job.lastOutputSummary && (
        <div className="pl-11">
          <button
            type="button"
            onClick={() => onToggleSummary(job.id)}
            className="w-full text-left flex items-start justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-zinc-50 dark:bg-zinc-950/60 border border-zinc-200/70 dark:border-zinc-800/80 text-[11.5px] text-zinc-600 dark:text-zinc-300 hover:border-zinc-300 dark:hover:border-zinc-700 cursor-pointer"
          >
            <span
              className={
                isSummaryExpanded
                  ? "whitespace-pre-wrap leading-relaxed"
                  : "line-clamp-2 leading-relaxed"
              }
            >
              {job.lastOutputSummary}
            </span>
            {job.lastOutputSummary.length > 100 && (
              <span className="shrink-0 text-zinc-400 mt-0.5">
                {isSummaryExpanded ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </span>
            )}
          </button>
        </div>
      )}

      {/* Last Error / Action Error */}
      {(job.lastError || actionError) && (
        <div className="pl-11">
          <div className="flex items-start gap-1.5 px-2.5 py-2 rounded-lg bg-rose-500/10 border border-rose-500/25 text-[11.5px] text-rose-700 dark:text-rose-300">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span className="whitespace-pre-wrap break-words">{actionError ?? job.lastError}</span>
          </div>
        </div>
      )}
    </div>
  );
};
