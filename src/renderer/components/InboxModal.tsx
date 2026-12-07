import React, { useEffect, useMemo, useRef, useState } from "react";
import { CalendarClock, Inbox, Loader2, X } from "lucide-react";
import {
  summarizeInboxItems,
  type ConvertInboxItemToTaskOptions,
  type ConvertInboxItemToTaskResult,
  type InboxItem,
  type ScheduledJob,
  type ScheduledJobMutationResult,
  type ScheduledJobRunResult,
  type ScheduledJobUpsertInput,
  type UpdateInboxItemPatch,
  type UpsertInboxItemInput,
} from "../../shared/inbox.js";
import { t, type UiLocale } from "../../shared/i18n.js";
import type { AgentProvider, AgentTask, Project, ProviderStatus } from "../../shared/types.js";
import { InboxTabPanel } from "./inbox/InboxTabPanel.js";
import { ScheduledJobsTabPanel } from "./inbox/ScheduledJobsTabPanel.js";

export type InboxModalTab = "inbox" | "jobs";

export interface InboxModalProps {
  items: InboxItem[];
  jobs: ScheduledJob[];
  projects: Project[];
  tasks: AgentTask[];
  providers?: Record<AgentProvider, ProviderStatus>;
  locale?: UiLocale;
  initialTab?: InboxModalTab;
  onClose: () => void;
  onUpsertInboxItem: (input: UpsertInboxItemInput) => Promise<unknown> | void;
  onUpdateInboxItem: (itemId: string, patch: UpdateInboxItemPatch) => Promise<unknown> | void;
  onDeleteInboxItem: (itemId: string) => Promise<unknown> | void;
  onConvertInboxItemToTask: (
    itemId: string,
    options?: ConvertInboxItemToTaskOptions,
  ) => Promise<ConvertInboxItemToTaskResult | void> | void;
  onQuoteInboxItemInChat?: (
    item: InboxItem,
    options?: { projectId?: string | null; linkedTask?: AgentTask | null },
  ) => void;
  onOpenExternalUrl: (url: string) => Promise<unknown> | void;
  onOpenInAppBrowser?: (url: string) => void;
  onOpenTask: (taskId: string) => void;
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

export const InboxModal: React.FC<InboxModalProps> = React.memo(function InboxModal({
  items,
  jobs,
  projects,
  tasks,
  providers,
  locale = "ja",
  initialTab = "inbox",
  onClose,
  onUpsertInboxItem,
  onUpdateInboxItem,
  onDeleteInboxItem,
  onConvertInboxItemToTask,
  onQuoteInboxItemInChat,
  onOpenExternalUrl,
  onOpenInAppBrowser,
  onOpenTask,
  onUpsertScheduledJob,
  onDeleteScheduledJob,
  onToggleScheduledJob,
  onRunScheduledJobNow,
  onCancelScheduledJob,
}) {
  const [activeTab, setActiveTab] = useState<InboxModalTab>(initialTab);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const summary = useMemo(() => summarizeInboxItems(items), [items]);

  const tasksById = useMemo(() => {
    const map = new Map<string, AgentTask>();
    for (const task of tasks) {
      map.set(task.id, task);
    }
    return map;
  }, [tasks]);

  const projectsById = useMemo(() => {
    const map = new Map<string, Project>();
    for (const project of projects) {
      map.set(project.id, project);
    }
    return map;
  }, [projects]);

  const enabledJobs = useMemo(() => jobs.filter((job) => job.enabled), [jobs]);
  const runningJobsCount = useMemo(
    () => jobs.filter((job) => job.lastStatus === "running").length,
    [jobs],
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-4 sm:p-6"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t(locale, "inbox.modalTitle")}
        data-testid="inbox-modal"
        className="w-full max-w-5xl h-[84vh] max-h-[820px] flex flex-col rounded-2xl bg-white dark:bg-[#14171f] border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden text-zinc-900 dark:text-zinc-100"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-900/40 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-xl bg-indigo-500/12 border border-indigo-500/25 flex items-center justify-center text-indigo-600 dark:text-indigo-400 shrink-0">
              {activeTab === "jobs" ? (
                <CalendarClock className="w-4 h-4" />
              ) : (
                <Inbox className="w-4 h-4" />
              )}
            </span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold leading-tight truncate">
                {t(locale, "inbox.modalTitle")}
              </h2>
              <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 truncate mt-0.5">
                {t(locale, "inbox.modalSubtitle")}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div
              role="tablist"
              aria-label={t(locale, "inbox.modalTitle")}
              className="inline-flex items-center p-0.5 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800"
            >
              <button
                type="button"
                role="tab"
                data-testid="inbox-tab-inbox"
                aria-selected={activeTab === "inbox"}
                onClick={() => setActiveTab("inbox")}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[12px] font-medium transition-colors cursor-pointer ${
                  activeTab === "inbox"
                    ? "bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs"
                    : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                }`}
              >
                <Inbox className="w-3.5 h-3.5" />
                <span>{t(locale, "inbox.tabInbox")}</span>
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10.5px] font-semibold tabular-nums ${
                    summary.highOpen > 0
                      ? "bg-rose-500/15 text-rose-600 dark:text-rose-300"
                      : summary.open > 0
                        ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-300"
                        : "bg-zinc-200/80 dark:bg-zinc-700/80 text-zinc-500 dark:text-zinc-400"
                  }`}
                >
                  {summary.open}
                </span>
              </button>

              <button
                type="button"
                role="tab"
                data-testid="inbox-tab-jobs"
                aria-selected={activeTab === "jobs"}
                onClick={() => setActiveTab("jobs")}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[12px] font-medium transition-colors cursor-pointer ${
                  activeTab === "jobs"
                    ? "bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs"
                    : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                }`}
              >
                <CalendarClock className="w-3.5 h-3.5" />
                <span>{t(locale, "inbox.tabJobs")}</span>
                <span
                  className={`inline-flex items-center gap-1 px-1.5 py-0.2 rounded-full text-[10.5px] font-semibold tabular-nums ${
                    runningJobsCount > 0
                      ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-300"
                      : enabledJobs.length > 0
                        ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                        : "bg-zinc-200/80 dark:bg-zinc-700/80 text-zinc-500 dark:text-zinc-400"
                  }`}
                >
                  {runningJobsCount > 0 && <Loader2 className="w-2.5 h-2.5 animate-spin" />}
                  {runningJobsCount > 0 ? runningJobsCount : enabledJobs.length}
                </span>
              </button>
            </div>

            <button
              type="button"
              data-testid="inbox-modal-close"
              onClick={onClose}
              aria-label={t(locale, "common.close")}
              className="p-1.5 rounded-lg hover:bg-zinc-200/70 dark:hover:bg-zinc-800 text-zinc-500 dark:text-zinc-400 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 select-text">
          {activeTab === "inbox" ? (
            <InboxTabPanel
              items={items}
              summary={summary}
              enabledJobs={enabledJobs}
              projects={projects}
              projectsById={projectsById}
              tasksById={tasksById}
              locale={locale}
              onSwitchToJobsTab={() => setActiveTab("jobs")}
              onUpsertInboxItem={onUpsertInboxItem}
              onUpdateInboxItem={onUpdateInboxItem}
              onDeleteInboxItem={onDeleteInboxItem}
              onConvertInboxItemToTask={onConvertInboxItemToTask}
              onQuoteInboxItemInChat={onQuoteInboxItemInChat}
              onOpenExternalUrl={onOpenExternalUrl}
              onOpenInAppBrowser={onOpenInAppBrowser}
              onOpenTask={onOpenTask}
              onRunScheduledJobNow={onRunScheduledJobNow}
            />
          ) : (
            <ScheduledJobsTabPanel
              jobs={jobs}
              projects={projects}
              projectsById={projectsById}
              providers={providers}
              locale={locale}
              onUpsertScheduledJob={onUpsertScheduledJob}
              onDeleteScheduledJob={onDeleteScheduledJob}
              onToggleScheduledJob={onToggleScheduledJob}
              onRunScheduledJobNow={onRunScheduledJobNow}
              onCancelScheduledJob={onCancelScheduledJob}
            />
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end px-5 py-3 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/40 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg text-[12px] font-medium bg-indigo-500 text-white hover:bg-indigo-600 transition-colors cursor-pointer"
          >
            {t(locale, "common.close")}
          </button>
        </div>
      </div>
    </div>
  );
});
