import React, { useEffect, useMemo, useState } from "react";
import { CalendarClock, Inbox, Loader2, Play, Plus, RotateCcw, Search, X } from "lucide-react";
import {
  filterInboxItems,
  isSafeInboxExternalUrl,
  listUniqueInboxSources,
  type ConvertInboxItemToTaskOptions,
  type ConvertInboxItemToTaskResult,
  type InboxItem,
  type InboxItemPriority,
  type InboxItemStatus,
  type InboxSummaryCounts,
  type ScheduledJob,
  type ScheduledJobRunResult,
  type UpdateInboxItemPatch,
  type UpsertInboxItemInput,
} from "../../../shared/inbox.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import type { AgentTask, Project } from "../../../shared/types.js";
import {
  EMPTY_MANUAL_DRAFT,
  STATUS_FILTER_ORDER,
  getStatusFilterLabel,
  resolveDefaultProjectIdForItem,
  type ManualItemDraft,
} from "./inbox-helpers.js";
import { InboxItemCard } from "./InboxItemCard.js";
import { InboxManualForm } from "./InboxManualForm.js";

export interface InboxTabPanelProps {
  items: InboxItem[];
  summary: InboxSummaryCounts;
  enabledJobs: ScheduledJob[];
  projects: Project[];
  projectsById: Map<string, Project>;
  tasksById: Map<string, AgentTask>;
  locale: UiLocale;
  onSwitchToJobsTab: () => void;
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
  onRunScheduledJobNow: (jobId: string) => Promise<ScheduledJobRunResult | void> | void;
}

export const InboxTabPanel: React.FC<InboxTabPanelProps> = ({
  items,
  summary,
  enabledJobs,
  projects,
  projectsById,
  tasksById,
  locale,
  onSwitchToJobsTab,
  onUpsertInboxItem,
  onUpdateInboxItem,
  onDeleteInboxItem,
  onConvertInboxItemToTask,
  onQuoteInboxItemInChat,
  onOpenExternalUrl,
  onOpenInAppBrowser,
  onOpenTask,
  onRunScheduledJobNow,
}) => {
  const [statusFilter, setStatusFilter] = useState<InboxItemStatus | "all">("open");
  const [priorityFilter, setPriorityFilter] = useState<InboxItemPriority | "all">("all");
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [showManualForm, setShowManualForm] = useState(false);
  const [manualDraft, setManualDraft] = useState<ManualItemDraft>(EMPTY_MANUAL_DRAFT);
  const [manualSubmitting, setManualSubmitting] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  const [selectedProjectByItemId, setSelectedProjectByItemId] = useState<Record<string, string>>(
    {},
  );
  const [convertingItemIds, setConvertingItemIds] = useState<Set<string>>(() => new Set());
  const [itemErrors, setItemErrors] = useState<Record<string, string>>({});
  const [runningAllJobs, setRunningAllJobs] = useState(false);

  const uniqueSources = useMemo(() => listUniqueInboxSources(items), [items]);

  useEffect(() => {
    if (
      sourceFilter !== "all" &&
      !uniqueSources.some((src) => src.toLowerCase() === sourceFilter.toLowerCase())
    ) {
      setSourceFilter("all");
    }
  }, [sourceFilter, uniqueSources]);

  const filteredItems = useMemo(
    () =>
      filterInboxItems(items, {
        status: statusFilter,
        priority: priorityFilter,
        source: sourceFilter,
        query: searchQuery,
      }),
    [items, statusFilter, priorityFilter, sourceFilter, searchQuery],
  );

  const hasActiveFilters =
    statusFilter !== "open" ||
    priorityFilter !== "all" ||
    sourceFilter !== "all" ||
    searchQuery.trim() !== "";

  const resetFilters = () => {
    setStatusFilter("open");
    setPriorityFilter("all");
    setSourceFilter("all");
    setSearchQuery("");
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = manualDraft.title.trim();
    const source = manualDraft.source.trim() || "Manual";
    const sourceUrl = manualDraft.sourceUrl.trim();
    if (!title) {
      setManualError(t(locale, "inbox.fieldTitle"));
      return;
    }
    if (sourceUrl && !isSafeInboxExternalUrl(sourceUrl)) {
      setManualError(`${t(locale, "common.error")}: ${t(locale, "inbox.fieldSourceUrl")}`);
      return;
    }

    setManualSubmitting(true);
    setManualError(null);
    try {
      await Promise.resolve(
        onUpsertInboxItem({
          sourceKey: `manual:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          source,
          title,
          summary: manualDraft.summary.trim() || undefined,
          priority: manualDraft.priority,
          sender: manualDraft.sender.trim() || null,
          channel: manualDraft.channel.trim() || null,
          dueAt: manualDraft.dueAt.trim() || null,
          sourceUrl: sourceUrl || null,
          suggestedPrompt: manualDraft.suggestedPrompt.trim() || null,
        }),
      );
      setManualDraft(EMPTY_MANUAL_DRAFT);
      setShowManualForm(false);
    } catch (err) {
      setManualError(
        err instanceof Error && err.message.trim() ? err.message.trim() : t(locale, "common.error"),
      );
    } finally {
      setManualSubmitting(false);
    }
  };

  const handleConvertItem = async (item: InboxItem) => {
    setConvertingItemIds((prev) => new Set(prev).add(item.id));
    setItemErrors((prev) => {
      if (!(item.id in prev)) return prev;
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    try {
      const selectedProjectId =
        selectedProjectByItemId[item.id] !== undefined
          ? selectedProjectByItemId[item.id]
          : resolveDefaultProjectIdForItem(item, projects);
      const result = await Promise.resolve(
        onConvertInboxItemToTask(item.id, {
          projectId: selectedProjectId || null,
          startWorker: true,
        }),
      );
      if (result && result.ok === false) {
        setItemErrors((prev) => ({
          ...prev,
          [item.id]: result.error?.trim() || t(locale, "common.error"),
        }));
      }
    } catch (err) {
      setItemErrors((prev) => ({
        ...prev,
        [item.id]:
          err instanceof Error && err.message.trim()
            ? err.message.trim()
            : t(locale, "common.error"),
      }));
    } finally {
      setConvertingItemIds((prev) => {
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
    }
  };

  const handleRunAllEnabledJobs = async () => {
    const runnable = enabledJobs.filter((job) => job.lastStatus !== "running");
    if (runnable.length === 0) return;
    setRunningAllJobs(true);
    try {
      await Promise.allSettled(
        runnable.map((job) => Promise.resolve(onRunScheduledJobNow(job.id))),
      );
    } finally {
      setRunningAllJobs(false);
    }
  };

  return (
    <>
      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <button
          type="button"
          onClick={() => {
            setStatusFilter("open");
            setPriorityFilter("all");
          }}
          className={`text-left px-3.5 py-2.5 rounded-xl border transition-all cursor-pointer ${
            statusFilter === "open" && priorityFilter === "all"
              ? "bg-indigo-500/8 border-indigo-500/40 ring-1 ring-indigo-500/20"
              : "bg-zinc-50/80 dark:bg-zinc-900/50 border-zinc-200/80 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700"
          }`}
        >
          <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            {t(locale, "inbox.kpiOpen")}
          </div>
          <div className="text-[20px] font-semibold tabular-nums text-zinc-900 dark:text-zinc-100 leading-tight mt-0.5">
            {summary.open}
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter("open");
            setPriorityFilter("high");
          }}
          className={`text-left px-3.5 py-2.5 rounded-xl border transition-all cursor-pointer ${
            statusFilter === "open" && priorityFilter === "high"
              ? "bg-rose-500/10 border-rose-500/45 ring-1 ring-rose-500/20"
              : "bg-zinc-50/80 dark:bg-zinc-900/50 border-zinc-200/80 dark:border-zinc-800 hover:border-rose-400/50"
          }`}
        >
          <div className="text-[11px] font-medium text-rose-600 dark:text-rose-400">
            {t(locale, "inbox.kpiHigh")}
          </div>
          <div className="text-[20px] font-semibold tabular-nums text-rose-600 dark:text-rose-400 leading-tight mt-0.5">
            {summary.highOpen}
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter("converted");
            setPriorityFilter("all");
          }}
          className={`text-left px-3.5 py-2.5 rounded-xl border transition-all cursor-pointer ${
            statusFilter === "converted"
              ? "bg-violet-500/10 border-violet-500/45 ring-1 ring-violet-500/20"
              : "bg-zinc-50/80 dark:bg-zinc-900/50 border-zinc-200/80 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700"
          }`}
        >
          <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            {t(locale, "inbox.kpiConverted")}
          </div>
          <div className="text-[20px] font-semibold tabular-nums text-violet-600 dark:text-violet-400 leading-tight mt-0.5">
            {summary.converted}
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setStatusFilter("done");
            setPriorityFilter("all");
          }}
          className={`text-left px-3.5 py-2.5 rounded-xl border transition-all cursor-pointer ${
            statusFilter === "done" || statusFilter === "dismissed"
              ? "bg-emerald-500/10 border-emerald-500/45 ring-1 ring-emerald-500/20"
              : "bg-zinc-50/80 dark:bg-zinc-900/50 border-zinc-200/80 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700"
          }`}
        >
          <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            {t(locale, "inbox.kpiDone")}
          </div>
          <div className="text-[20px] font-semibold tabular-nums text-emerald-600 dark:text-emerald-400 leading-tight mt-0.5">
            {summary.done + summary.dismissed}
          </div>
        </button>
      </div>

      {/* Toolbar */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {/* Status filter pills */}
          <div className="inline-flex items-center p-0.5 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800">
            {STATUS_FILTER_ORDER.map((status) => {
              const active = statusFilter === status;
              return (
                <button
                  key={status}
                  type="button"
                  data-testid={`inbox-filter-status-${status}`}
                  onClick={() => setStatusFilter(status)}
                  className={`px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
                    active
                      ? "bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs"
                      : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                  }`}
                >
                  {getStatusFilterLabel(status, locale)}
                </button>
              );
            })}
          </div>

          {/* Priority filter select */}
          <select
            data-testid="inbox-filter-priority"
            aria-label={t(locale, "inbox.fieldPriority")}
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value as InboxItemPriority | "all")}
            className="text-[11.5px] rounded-lg px-2.5 py-1.5 bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-800 dark:text-zinc-200 outline-none focus:border-indigo-500/60 cursor-pointer"
          >
            <option value="all">{t(locale, "inbox.filterPriorityAll")}</option>
            <option value="high">{t(locale, "inbox.priorityHigh")}</option>
            <option value="medium">{t(locale, "inbox.priorityMedium")}</option>
            <option value="low">{t(locale, "inbox.priorityLow")}</option>
          </select>

          {/* Search input */}
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              data-testid="inbox-search-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t(locale, "inbox.searchPlaceholder")}
              className="w-full pl-8 pr-7 py-1.5 rounded-lg text-[12px] bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 outline-none focus:border-indigo-500/60 placeholder:text-zinc-400 dark:placeholder:text-zinc-500"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label={t(locale, "inbox.clearFiltersBtn")}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Quick actions */}
          <div className="flex items-center gap-1.5 shrink-0">
            {enabledJobs.length > 0 && (
              <button
                type="button"
                data-testid="inbox-run-enabled-jobs-btn"
                disabled={runningAllJobs}
                onClick={() => void handleRunAllEnabledJobs()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:border-indigo-500/50 hover:text-indigo-600 dark:hover:text-indigo-300 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {runningAllJobs ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                <span>{t(locale, "inbox.runAllEnabledJobsBtn")}</span>
              </button>
            )}

            <button
              type="button"
              data-testid="inbox-add-manual-btn"
              onClick={() => {
                setShowManualForm((v) => !v);
                setManualError(null);
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11.5px] font-medium transition-colors cursor-pointer ${
                showManualForm
                  ? "bg-zinc-200 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200"
                  : "bg-indigo-500 text-white hover:bg-indigo-600"
              }`}
            >
              {showManualForm ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
              <span>{t(locale, "inbox.addManualBtn")}</span>
            </button>
          </div>
        </div>

        {/* Dynamic Source Filter Pills */}
        {uniqueSources.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="inbox-filter-source-all"
              onClick={() => setSourceFilter("all")}
              className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                sourceFilter === "all"
                  ? "bg-indigo-500/12 border-indigo-500/40 text-indigo-700 dark:text-indigo-300"
                  : "bg-zinc-50 dark:bg-zinc-900/60 border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 hover:border-zinc-300 dark:hover:border-zinc-700"
              }`}
            >
              {t(locale, "inbox.filterSourceAll")}
            </button>
            {uniqueSources.map((src) => {
              const active = sourceFilter.toLowerCase() === src.toLowerCase();
              return (
                <button
                  key={src}
                  type="button"
                  data-testid={`inbox-filter-source-${src}`}
                  onClick={() => setSourceFilter(active ? "all" : src)}
                  className={`px-2.5 py-0.5 rounded-full text-[11px] font-medium border transition-colors cursor-pointer ${
                    active
                      ? "bg-indigo-500/12 border-indigo-500/40 text-indigo-700 dark:text-indigo-300"
                      : "bg-zinc-50 dark:bg-zinc-900/60 border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 hover:border-zinc-300 dark:hover:border-zinc-700"
                  }`}
                >
                  {src}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Inline Manual Creation Form */}
      {showManualForm && (
        <InboxManualForm
          locale={locale}
          draft={manualDraft}
          submitting={manualSubmitting}
          error={manualError}
          onChangeDraft={setManualDraft}
          onSubmit={(e) => void handleManualSubmit(e)}
          onCancel={() => {
            setShowManualForm(false);
            setManualError(null);
          }}
        />
      )}

      {/* Inbox Item List or Empty State */}
      {filteredItems.length === 0 ? (
        <div
          data-testid="inbox-empty-state"
          className="rounded-2xl border border-dashed border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/30 p-10 text-center space-y-3"
        >
          <div className="w-10 h-10 rounded-xl bg-zinc-200/70 dark:bg-zinc-800 flex items-center justify-center mx-auto text-zinc-500 dark:text-zinc-400">
            <Inbox className="w-5 h-5" />
          </div>
          <div className="space-y-1 max-w-md mx-auto">
            <h3 className="text-[13.5px] font-semibold text-zinc-800 dark:text-zinc-200">
              {t(locale, "inbox.emptyTitle")}
            </h3>
            <p className="text-[12px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
              {items.length > 0
                ? t(locale, "inbox.emptyFilteredDesc")
                : t(locale, "inbox.emptyDesc")}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            {items.length > 0 && hasActiveFilters && (
              <button
                type="button"
                data-testid="inbox-reset-filters-btn"
                onClick={resetFilters}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:border-indigo-500/50 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{t(locale, "inbox.clearFiltersBtn")}</span>
              </button>
            )}
            <button
              type="button"
              data-testid="inbox-empty-open-jobs-btn"
              onClick={onSwitchToJobsTab}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[12px] font-medium bg-indigo-500 text-white hover:bg-indigo-600 cursor-pointer"
            >
              <CalendarClock className="w-3.5 h-3.5" />
              <span>{t(locale, "inbox.openJobsTabBtn")}</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          {filteredItems.map((item) => {
            const linkedTask = item.relatedTaskId
              ? tasksById.get(item.relatedTaskId) ?? null
              : null;
            const chosenProjectId =
              selectedProjectByItemId[item.id] !== undefined
                ? selectedProjectByItemId[item.id]
                : resolveDefaultProjectIdForItem(item, projects);

            return (
              <InboxItemCard
                key={item.id}
                item={item}
                locale={locale}
                projects={projects}
                projectsById={projectsById}
                linkedTask={linkedTask}
                chosenProjectId={chosenProjectId}
                isConverting={convertingItemIds.has(item.id)}
                itemError={itemErrors[item.id] ?? null}
                onSelectProject={(itemId, projectId) =>
                  setSelectedProjectByItemId((prev) => ({ ...prev, [itemId]: projectId }))
                }
                onConvert={(targetItem) => void handleConvertItem(targetItem)}
                onQuoteInChat={
                  onQuoteInboxItemInChat
                    ? (targetItem) =>
                        onQuoteInboxItemInChat(targetItem, {
                          projectId: chosenProjectId || null,
                          linkedTask,
                        })
                    : undefined
                }
                onUpdateItem={onUpdateInboxItem}
                onDeleteItem={onDeleteInboxItem}
                onOpenExternalUrl={onOpenExternalUrl}
                onOpenInAppBrowser={onOpenInAppBrowser}
                onOpenTask={onOpenTask}
              />
            );
          })}
        </div>
      )}
    </>
  );
};
