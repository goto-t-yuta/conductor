import React, { useState } from "react";
import { CalendarClock, Clock, Plus, Sparkles } from "lucide-react";
import {
  DEFAULT_JOB_CRON_EXPRESSION,
  DEFAULT_JOB_INTERVAL_MINUTES,
  MAX_JOB_INTERVAL_MINUTES,
  MIN_JOB_INTERVAL_MINUTES,
  SCHEDULED_JOB_TEMPLATES,
  validateCronExpression,
  type ScheduledJob,
  type ScheduledJobMutationResult,
  type ScheduledJobRunResult,
  type ScheduledJobUpsertInput,
} from "../../../shared/inbox.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import type { AgentProvider, Project, ProviderStatus } from "../../../shared/types.js";
import {
  createDraftFromJob,
  createDraftFromTemplate,
  createEmptyJobDraft,
  type JobEditorDraft,
} from "./inbox-helpers.js";
import { ScheduledJobCard } from "./ScheduledJobCard.js";
import { ScheduledJobEditorForm } from "./ScheduledJobEditorForm.js";

export interface ScheduledJobsTabPanelProps {
  jobs: ScheduledJob[];
  projects: Project[];
  projectsById: Map<string, Project>;
  providers?: Record<AgentProvider, ProviderStatus>;
  locale: UiLocale;
  onUpsertScheduledJob: (
    input: ScheduledJobUpsertInput,
  ) => Promise<ScheduledJobMutationResult | void> | void;
  onDeleteScheduledJob: (jobId: string) => Promise<unknown> | void;
  onToggleScheduledJob: (
    jobId: string,
    enabled: boolean,
  ) => Promise<ScheduledJobMutationResult | void> | void;
  onRunScheduledJobNow: (jobId: string) => Promise<ScheduledJobRunResult | void> | void;
  onCancelScheduledJob?: (jobId: string) => Promise<unknown> | void;
}

export const ScheduledJobsTabPanel: React.FC<ScheduledJobsTabPanelProps> = ({
  jobs,
  projects,
  projectsById,
  providers,
  locale,
  onUpsertScheduledJob,
  onDeleteScheduledJob,
  onToggleScheduledJob,
  onRunScheduledJobNow,
  onCancelScheduledJob,
}) => {
  const [jobEditorDraft, setJobEditorDraft] = useState<JobEditorDraft | null>(null);
  const [jobEditorSaving, setJobEditorSaving] = useState(false);
  const [jobEditorError, setJobEditorError] = useState<string | null>(null);
  const [busyJobIds, setBusyJobIds] = useState<Set<string>>(() => new Set());
  const [jobErrors, setJobErrors] = useState<Record<string, string>>({});
  const [expandedJobSummaries, setExpandedJobSummaries] = useState<Set<string>>(() => new Set());

  const handleSaveJob = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!jobEditorDraft) return;
    const trimmedName = jobEditorDraft.name.trim();
    const trimmedPrompt = jobEditorDraft.prompt.trim();
    if (!trimmedName) {
      setJobEditorError(t(locale, "jobs.fieldName"));
      return;
    }
    if (!trimmedPrompt) {
      setJobEditorError(t(locale, "jobs.fieldPrompt"));
      return;
    }
    if (jobEditorDraft.scheduleKind === "cron") {
      const check = validateCronExpression(jobEditorDraft.cronExpression);
      if (!check.ok) {
        setJobEditorError(t(locale, "jobs.cronInvalid", { error: check.error ?? "" }));
        return;
      }
    }

    setJobEditorSaving(true);
    setJobEditorError(null);
    try {
      const result = await Promise.resolve(
        onUpsertScheduledJob({
          id: jobEditorDraft.id,
          name: trimmedName,
          description: jobEditorDraft.description.trim() || null,
          enabled: jobEditorDraft.enabled,
          scheduleKind: jobEditorDraft.scheduleKind,
          intervalMinutes: Math.max(
            MIN_JOB_INTERVAL_MINUTES,
            Math.min(
              MAX_JOB_INTERVAL_MINUTES,
              Math.round(jobEditorDraft.intervalMinutes) || DEFAULT_JOB_INTERVAL_MINUTES,
            ),
          ),
          cronExpression: jobEditorDraft.cronExpression.trim() || DEFAULT_JOB_CRON_EXPRESSION,
          projectId: jobEditorDraft.projectId || null,
          provider: jobEditorDraft.provider || null,
          prompt: trimmedPrompt,
        }),
      );
      if (result && result.ok === false) {
        setJobEditorError(result.error?.trim() || t(locale, "common.error"));
        return;
      }
      setJobEditorDraft(null);
    } catch (err) {
      setJobEditorError(
        err instanceof Error && err.message.trim() ? err.message.trim() : t(locale, "common.error"),
      );
    } finally {
      setJobEditorSaving(false);
    }
  };

  const handleToggleJob = async (job: ScheduledJob) => {
    setBusyJobIds((prev) => new Set(prev).add(job.id));
    setJobErrors((prev) => {
      if (!(job.id in prev)) return prev;
      const next = { ...prev };
      delete next[job.id];
      return next;
    });
    try {
      const result = await Promise.resolve(onToggleScheduledJob(job.id, !job.enabled));
      if (result && result.ok === false) {
        setJobErrors((prev) => ({
          ...prev,
          [job.id]: result.error?.trim() || t(locale, "common.error"),
        }));
      }
    } catch (err) {
      setJobErrors((prev) => ({
        ...prev,
        [job.id]:
          err instanceof Error && err.message.trim()
            ? err.message.trim()
            : t(locale, "common.error"),
      }));
    } finally {
      setBusyJobIds((prev) => {
        const next = new Set(prev);
        next.delete(job.id);
        return next;
      });
    }
  };

  const handleRunJobNow = async (job: ScheduledJob) => {
    setBusyJobIds((prev) => new Set(prev).add(job.id));
    setJobErrors((prev) => {
      if (!(job.id in prev)) return prev;
      const next = { ...prev };
      delete next[job.id];
      return next;
    });
    try {
      const result = await Promise.resolve(onRunScheduledJobNow(job.id));
      if (result && result.ok === false) {
        setJobErrors((prev) => ({
          ...prev,
          [job.id]: result.error?.trim() || t(locale, "common.error"),
        }));
      }
    } catch (err) {
      setJobErrors((prev) => ({
        ...prev,
        [job.id]:
          err instanceof Error && err.message.trim()
            ? err.message.trim()
            : t(locale, "common.error"),
      }));
    } finally {
      setBusyJobIds((prev) => {
        const next = new Set(prev);
        next.delete(job.id);
        return next;
      });
    }
  };

  const handleCancelJob = async (job: ScheduledJob) => {
    if (!onCancelScheduledJob) return;
    setBusyJobIds((prev) => new Set(prev).add(job.id));
    try {
      await Promise.resolve(onCancelScheduledJob(job.id));
    } catch (err) {
      setJobErrors((prev) => ({
        ...prev,
        [job.id]:
          err instanceof Error && err.message.trim()
            ? err.message.trim()
            : t(locale, "common.error"),
      }));
    } finally {
      setBusyJobIds((prev) => {
        const next = new Set(prev);
        next.delete(job.id);
        return next;
      });
    }
  };

  const toggleJobSummaryExpanded = (jobId: string) => {
    setExpandedJobSummaries((prev) => {
      const next = new Set(prev);
      if (next.has(jobId)) {
        next.delete(jobId);
      } else {
        next.add(jobId);
      }
      return next;
    });
  };

  return (
    <>
      {/* Starter Templates Strip */}
      <section className="space-y-2.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <h3 className="text-[13px] font-semibold text-zinc-900 dark:text-zinc-100">
              {t(locale, "jobs.templatesHeading")}
            </h3>
            <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 mt-0.5 leading-relaxed">
              {t(locale, "jobs.templatesHint")}
            </p>
          </div>
          <button
            type="button"
            data-testid="job-new-btn"
            onClick={() => {
              setJobEditorDraft(createEmptyJobDraft());
              setJobEditorError(null);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-indigo-500 text-white hover:bg-indigo-600 transition-colors cursor-pointer shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t(locale, "jobs.newJobBtn")}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          {SCHEDULED_JOB_TEMPLATES.map((tpl) => {
            const tplName = locale === "en" ? tpl.nameEn : tpl.nameJa;
            const tplDesc = locale === "en" ? tpl.descriptionEn : tpl.descriptionJa;
            const scheduleLabel =
              tpl.scheduleKind === "cron"
                ? t(locale, "jobs.scheduleCron", { expr: tpl.cronExpression })
                : t(locale, "jobs.scheduleEveryMin", { minutes: tpl.intervalMinutes });

            return (
              <div
                key={tpl.id}
                className="flex flex-col justify-between gap-2.5 p-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 hover:border-indigo-500/40 transition-colors"
              >
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100 leading-snug">
                      {tplName}
                    </span>
                  </div>
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-zinc-200/70 dark:bg-zinc-800 font-mono text-[10px] text-zinc-600 dark:text-zinc-400">
                    <Clock className="w-2.5 h-2.5 shrink-0" />
                    <span>{scheduleLabel}</span>
                  </span>
                  <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
                    {tplDesc}
                  </p>
                </div>

                <button
                  type="button"
                  data-testid={`job-template-${tpl.id}`}
                  onClick={() => {
                    setJobEditorDraft(createDraftFromTemplate(tpl, locale));
                    setJobEditorError(null);
                  }}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200 hover:border-indigo-500/60 hover:text-indigo-600 dark:hover:text-indigo-300 transition-colors cursor-pointer"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>{t(locale, "jobs.useTemplateBtn")}</span>
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* Inline Job Editor Form */}
      {jobEditorDraft && (
        <ScheduledJobEditorForm
          draft={jobEditorDraft}
          projects={projects}
          providers={providers}
          locale={locale}
          saving={jobEditorSaving}
          error={jobEditorError}
          onChangeDraft={setJobEditorDraft}
          onSubmit={(e) => void handleSaveJob(e)}
          onCancel={() => {
            setJobEditorDraft(null);
            setJobEditorError(null);
          }}
        />
      )}

      {/* Registered Jobs List */}
      {jobs.length === 0 ? (
        <div
          data-testid="jobs-empty-state"
          className="rounded-2xl border border-dashed border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/30 p-8 text-center space-y-2"
        >
          <div className="w-10 h-10 rounded-xl bg-zinc-200/70 dark:bg-zinc-800 flex items-center justify-center mx-auto text-zinc-500 dark:text-zinc-400">
            <CalendarClock className="w-5 h-5" />
          </div>
          <h3 className="text-[13.5px] font-semibold text-zinc-800 dark:text-zinc-200">
            {t(locale, "jobs.emptyTitle")}
          </h3>
          <p className="text-[12px] text-zinc-500 dark:text-zinc-400 max-w-md mx-auto leading-relaxed">
            {t(locale, "jobs.emptyDesc")}
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {jobs.map((job) => (
            <ScheduledJobCard
              key={job.id}
              job={job}
              locale={locale}
              targetProject={job.projectId ? projectsById.get(job.projectId) ?? null : null}
              providers={providers}
              isBusy={busyJobIds.has(job.id)}
              isSummaryExpanded={expandedJobSummaries.has(job.id)}
              actionError={jobErrors[job.id] ?? null}
              canCancel={Boolean(onCancelScheduledJob)}
              onToggle={(targetJob) => void handleToggleJob(targetJob)}
              onRunNow={(targetJob) => void handleRunJobNow(targetJob)}
              onCancel={(targetJob) => void handleCancelJob(targetJob)}
              onEdit={(targetJob) => {
                setJobEditorDraft(createDraftFromJob(targetJob));
                setJobEditorError(null);
              }}
              onDuplicate={(targetJob) => {
                setJobEditorDraft(createDraftFromJob(targetJob, { duplicate: true, locale }));
                setJobEditorError(null);
              }}
              onDelete={(jobId) => void onDeleteScheduledJob(jobId)}
              onToggleSummary={toggleJobSummaryExpanded}
            />
          ))}
        </div>
      )}
    </>
  );
};
