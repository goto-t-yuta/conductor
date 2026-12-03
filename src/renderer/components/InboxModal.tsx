import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  CalendarClock,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Cpu,
  ExternalLink,
  Folder,
  Globe,
  Hash,
  Inbox,
  Loader2,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Tag,
  Terminal,
  Trash2,
  User,
  X,
  XCircle,
} from "lucide-react";
import {
  DEFAULT_JOB_CRON_EXPRESSION,
  DEFAULT_JOB_INTERVAL_MINUTES,
  MAX_JOB_INTERVAL_MINUTES,
  MIN_JOB_INTERVAL_MINUTES,
  SCHEDULED_JOB_TEMPLATES,
  computeNextCronRun,
  filterInboxItems,
  isSafeInboxExternalUrl,
  listUniqueInboxSources,
  summarizeInboxItems,
  validateCronExpression,
  type ConvertInboxItemToTaskOptions,
  type ConvertInboxItemToTaskResult,
  type InboxItem,
  type InboxItemPriority,
  type InboxItemStatus,
  type ScheduledJob,
  type ScheduledJobMutationResult,
  type ScheduledJobRunResult,
  type ScheduledJobScheduleKind,
  type ScheduledJobTemplate,
  type ScheduledJobUpsertInput,
  type UpdateInboxItemPatch,
  type UpsertInboxItemInput,
} from "../../shared/inbox.js";
import { t, type UiLocale } from "../../shared/i18n.js";
import { formatTaskCode } from "../../shared/mentions.js";
import type { AgentProvider, AgentTask, Project, ProviderStatus } from "../../shared/types.js";
import { ProjectBranchBadge } from "./ProjectBranchBadge.js";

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

const PROVIDER_IDS: readonly AgentProvider[] = ["codex", "agy", "claude"];
const PROVIDER_FALLBACK_LABELS: Record<AgentProvider, string> = {
  codex: "Codex",
  agy: "AGY",
  claude: "Claude",
};

const STATUS_FILTER_ORDER: ReadonlyArray<InboxItemStatus | "all"> = [
  "open",
  "all",
  "converted",
  "done",
  "dismissed",
];

interface ManualItemDraft {
  title: string;
  source: string;
  priority: InboxItemPriority;
  sender: string;
  channel: string;
  dueAt: string;
  sourceUrl: string;
  summary: string;
  suggestedPrompt: string;
}

const EMPTY_MANUAL_DRAFT: ManualItemDraft = {
  title: "",
  source: "Manual",
  priority: "medium",
  sender: "",
  channel: "",
  dueAt: "",
  sourceUrl: "",
  summary: "",
  suggestedPrompt: "",
};

interface JobEditorDraft {
  id?: string;
  name: string;
  description: string;
  enabled: boolean;
  scheduleKind: ScheduledJobScheduleKind;
  intervalMinutes: number;
  cronExpression: string;
  projectId: string;
  provider: AgentProvider | "";
  prompt: string;
}

function createEmptyJobDraft(): JobEditorDraft {
  return {
    name: "",
    description: "",
    enabled: true,
    scheduleKind: "interval",
    intervalMinutes: DEFAULT_JOB_INTERVAL_MINUTES,
    cronExpression: DEFAULT_JOB_CRON_EXPRESSION,
    projectId: "",
    provider: "",
    prompt: "",
  };
}

function createDraftFromTemplate(tpl: ScheduledJobTemplate, locale: UiLocale): JobEditorDraft {
  return {
    name: locale === "en" ? tpl.nameEn : tpl.nameJa,
    description: locale === "en" ? tpl.descriptionEn : tpl.descriptionJa,
    enabled: true,
    scheduleKind: tpl.scheduleKind,
    intervalMinutes: tpl.intervalMinutes,
    cronExpression: tpl.cronExpression,
    projectId: "",
    provider: "",
    prompt: locale === "en" ? tpl.promptEn : tpl.promptJa,
  };
}

function createDraftFromJob(job: ScheduledJob, options?: { duplicate?: boolean; locale?: UiLocale }): JobEditorDraft {
  const suffix =
    options?.duplicate && options.locale
      ? ` (${t(options.locale, "jobs.duplicateBtn")})`
      : "";
  return {
    id: options?.duplicate ? undefined : job.id,
    name: `${job.name}${suffix}`,
    description: job.description ?? "",
    enabled: job.enabled,
    scheduleKind: job.scheduleKind,
    intervalMinutes: job.intervalMinutes,
    cronExpression: job.cronExpression,
    projectId: job.projectId ?? "",
    provider: job.provider ?? "",
    prompt: job.prompt,
  };
}

function formatDateTime(iso: string | null | undefined, locale: UiLocale): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  try {
    return new Intl.DateTimeFormat(locale === "en" ? "en-US" : "ja-JP", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(ms));
  } catch {
    return iso;
  }
}

function isHttpUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const protocol = new URL(raw.trim()).protocol.toLowerCase();
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

function isItemOverdue(item: InboxItem): boolean {
  if (item.status !== "open" || !item.dueAt) return false;
  const ms = Date.parse(item.dueAt);
  return !Number.isNaN(ms) && ms < Date.now();
}

function resolveDefaultProjectIdForItem(item: InboxItem, projects: readonly Project[]): string {
  if (item.suggestedProjectId) {
    const byId = projects.find((p) => p.id === item.suggestedProjectId);
    if (byId) return byId.id;
  }
  if (item.suggestedProjectName) {
    const normalized = item.suggestedProjectName.trim().toLowerCase();
    if (normalized) {
      const byName = projects.find((p) => p.name.trim().toLowerCase() === normalized);
      if (byName) return byName.id;
    }
  }
  return "";
}

function getPriorityLabel(priority: InboxItemPriority, locale: UiLocale): string {
  switch (priority) {
    case "high":
      return t(locale, "inbox.priorityHigh");
    case "medium":
      return t(locale, "inbox.priorityMedium");
    case "low":
      return t(locale, "inbox.priorityLow");
  }
}

function getPriorityPillClasses(priority: InboxItemPriority): string {
  switch (priority) {
    case "high":
      return "bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/30";
    case "medium":
      return "bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/30";
    case "low":
      return "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/25";
  }
}

function getStatusFilterLabel(status: InboxItemStatus | "all", locale: UiLocale): string {
  switch (status) {
    case "all":
      return t(locale, "inbox.filterStatusAll");
    case "open":
      return t(locale, "inbox.filterStatusOpen");
    case "converted":
      return t(locale, "inbox.filterStatusConverted");
    case "done":
      return t(locale, "inbox.filterStatusDone");
    case "dismissed":
      return t(locale, "inbox.filterStatusDismissed");
  }
}

function getStatusBadgeClasses(status: InboxItemStatus): string {
  switch (status) {
    case "open":
      return "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/25";
    case "converted":
      return "bg-violet-500/12 text-violet-700 dark:text-violet-300 border-violet-500/30";
    case "done":
      return "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30";
    case "dismissed":
      return "bg-zinc-200/70 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400 border-zinc-300/70 dark:border-zinc-700";
  }
}

function getProviderLabel(
  provider: AgentProvider,
  providers?: Record<AgentProvider, ProviderStatus>,
): string {
  return providers?.[provider]?.label || PROVIDER_FALLBACK_LABELS[provider];
}

export const InboxModal: React.FC<InboxModalProps> = ({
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
  onOpenExternalUrl,
  onOpenInAppBrowser,
  onOpenTask,
  onUpsertScheduledJob,
  onDeleteScheduledJob,
  onToggleScheduledJob,
  onRunScheduledJobNow,
  onCancelScheduledJob,
}) => {
  const [activeTab, setActiveTab] = useState<InboxModalTab>(initialTab);

  // Inbox filter & UI state
  const [statusFilter, setStatusFilter] = useState<InboxItemStatus | "all">("open");
  const [priorityFilter, setPriorityFilter] = useState<InboxItemPriority | "all">("all");
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [showManualForm, setShowManualForm] = useState(false);
  const [manualDraft, setManualDraft] = useState<ManualItemDraft>(EMPTY_MANUAL_DRAFT);
  const [manualSubmitting, setManualSubmitting] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  // Per-item conversion & project selection state
  const [selectedProjectByItemId, setSelectedProjectByItemId] = useState<Record<string, string>>({});
  const [convertingItemIds, setConvertingItemIds] = useState<Set<string>>(() => new Set());
  const [itemErrors, setItemErrors] = useState<Record<string, string>>({});
  const [runningAllJobs, setRunningAllJobs] = useState(false);

  // Scheduled Jobs UI state
  const [jobEditorDraft, setJobEditorDraft] = useState<JobEditorDraft | null>(null);
  const [jobEditorSaving, setJobEditorSaving] = useState(false);
  const [jobEditorError, setJobEditorError] = useState<string | null>(null);
  const [busyJobIds, setBusyJobIds] = useState<Set<string>>(() => new Set());
  const [jobErrors, setJobErrors] = useState<Record<string, string>>({});
  const [expandedJobSummaries, setExpandedJobSummaries] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const summary = useMemo(() => summarizeInboxItems(items), [items]);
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

  // Live cron validation for job editor
  const cronPreview = useMemo(() => {
    if (!jobEditorDraft || jobEditorDraft.scheduleKind !== "cron") {
      return null;
    }
    const validation = validateCronExpression(jobEditorDraft.cronExpression);
    if (!validation.ok) {
      return {
        valid: false as const,
        error: validation.error ?? "",
        nextRun: null,
      };
    }
    const nextRun = computeNextCronRun(jobEditorDraft.cronExpression);
    return {
      valid: true as const,
      error: null,
      nextRun,
    };
  }, [jobEditorDraft]);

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
      await Promise.allSettled(runnable.map((job) => Promise.resolve(onRunScheduledJobNow(job.id))));
    } finally {
      setRunningAllJobs(false);
    }
  };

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
            Math.min(MAX_JOB_INTERVAL_MINUTES, Math.round(jobEditorDraft.intervalMinutes) || DEFAULT_JOB_INTERVAL_MINUTES),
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

  const applySchedulePreset = (preset: {
    scheduleKind: ScheduledJobScheduleKind;
    intervalMinutes?: number;
    cronExpression?: string;
  }) => {
    setJobEditorDraft((prev) => {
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
                <form
                  data-testid="inbox-manual-form"
                  onSubmit={(e) => void handleManualSubmit(e)}
                  className="rounded-xl border border-indigo-500/35 bg-indigo-500/[0.04] dark:bg-indigo-500/[0.06] p-4 space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[13px] font-semibold text-zinc-900 dark:text-zinc-100">
                      {t(locale, "inbox.manualFormTitle")}
                    </h3>
                    <button
                      type="button"
                      onClick={() => setShowManualForm(false)}
                      aria-label={t(locale, "common.close")}
                      className="p-1 rounded-md hover:bg-zinc-200/70 dark:hover:bg-zinc-800 text-zinc-500 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                    <div className="sm:col-span-6 space-y-1">
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                        {t(locale, "inbox.fieldTitle")} *
                      </label>
                      <input
                        type="text"
                        required
                        data-testid="inbox-manual-title"
                        value={manualDraft.title}
                        onChange={(e) =>
                          setManualDraft((prev) => ({ ...prev, title: e.target.value }))
                        }
                        placeholder={t(locale, "inbox.fieldTitlePlaceholder")}
                        className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
                      />
                    </div>

                    <div className="sm:col-span-3 space-y-1">
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                        {t(locale, "inbox.fieldSource")}
                      </label>
                      <input
                        type="text"
                        data-testid="inbox-manual-source"
                        value={manualDraft.source}
                        onChange={(e) =>
                          setManualDraft((prev) => ({ ...prev, source: e.target.value }))
                        }
                        placeholder={t(locale, "inbox.fieldSourcePlaceholder")}
                        className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
                      />
                    </div>

                    <div className="sm:col-span-3 space-y-1">
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                        {t(locale, "inbox.fieldPriority")}
                      </label>
                      <select
                        data-testid="inbox-manual-priority"
                        value={manualDraft.priority}
                        onChange={(e) =>
                          setManualDraft((prev) => ({
                            ...prev,
                            priority: e.target.value as InboxItemPriority,
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
                      >
                        <option value="high">{t(locale, "inbox.priorityHigh")}</option>
                        <option value="medium">{t(locale, "inbox.priorityMedium")}</option>
                        <option value="low">{t(locale, "inbox.priorityLow")}</option>
                      </select>
                    </div>

                    <div className="sm:col-span-3 space-y-1">
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                        {t(locale, "inbox.fieldSender")}
                      </label>
                      <input
                        type="text"
                        value={manualDraft.sender}
                        onChange={(e) =>
                          setManualDraft((prev) => ({ ...prev, sender: e.target.value }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
                      />
                    </div>

                    <div className="sm:col-span-3 space-y-1">
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                        {t(locale, "inbox.fieldChannel")}
                      </label>
                      <input
                        type="text"
                        value={manualDraft.channel}
                        onChange={(e) =>
                          setManualDraft((prev) => ({ ...prev, channel: e.target.value }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
                      />
                    </div>

                    <div className="sm:col-span-3 space-y-1">
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                        {t(locale, "inbox.fieldDueAt")}
                      </label>
                      <input
                        type="text"
                        value={manualDraft.dueAt}
                        onChange={(e) =>
                          setManualDraft((prev) => ({ ...prev, dueAt: e.target.value }))
                        }
                        placeholder="2026-12-05T18:00"
                        className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500 font-mono"
                      />
                    </div>

                    <div className="sm:col-span-3 space-y-1">
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                        {t(locale, "inbox.fieldSourceUrl")}
                      </label>
                      <input
                        type="text"
                        value={manualDraft.sourceUrl}
                        onChange={(e) =>
                          setManualDraft((prev) => ({ ...prev, sourceUrl: e.target.value }))
                        }
                        placeholder="https://..."
                        className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
                      />
                    </div>

                    <div className="sm:col-span-6 space-y-1">
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                        {t(locale, "inbox.fieldSummary")}
                      </label>
                      <textarea
                        rows={2}
                        data-testid="inbox-manual-summary"
                        value={manualDraft.summary}
                        onChange={(e) =>
                          setManualDraft((prev) => ({ ...prev, summary: e.target.value }))
                        }
                        placeholder={t(locale, "inbox.fieldSummaryPlaceholder")}
                        className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500 resize-y"
                      />
                    </div>

                    <div className="sm:col-span-6 space-y-1">
                      <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                        {t(locale, "inbox.fieldSuggestedPrompt")}
                      </label>
                      <textarea
                        rows={2}
                        value={manualDraft.suggestedPrompt}
                        onChange={(e) =>
                          setManualDraft((prev) => ({ ...prev, suggestedPrompt: e.target.value }))
                        }
                        placeholder={t(locale, "inbox.fieldSuggestedPromptPlaceholder")}
                        className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500 resize-y"
                      />
                    </div>
                  </div>

                  {manualError && (
                    <div className="flex items-center gap-1.5 text-[11.5px] text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/25 rounded-lg px-3 py-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>{manualError}</span>
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setShowManualForm(false);
                        setManualError(null);
                      }}
                      className="px-3 py-1.5 rounded-lg text-[12px] font-medium bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-700/80 cursor-pointer"
                    >
                      {t(locale, "common.cancel")}
                    </button>
                    <button
                      type="submit"
                      data-testid="inbox-manual-submit"
                      disabled={manualSubmitting || !manualDraft.title.trim()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[12px] font-medium bg-indigo-500 text-white hover:bg-indigo-600 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                    >
                      {manualSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>{t(locale, "inbox.saveItemBtn")}</span>
                    </button>
                  </div>
                </form>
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
                      onClick={() => setActiveTab("jobs")}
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
                    const overdue = isItemOverdue(item);
                    const hasSafeUrl = Boolean(item.sourceUrl && isSafeInboxExternalUrl(item.sourceUrl));
                    const canOpenInAppBrowser = Boolean(
                      hasSafeUrl && isHttpUrl(item.sourceUrl) && onOpenInAppBrowser,
                    );
                    const linkedTask = item.relatedTaskId
                      ? tasksById.get(item.relatedTaskId) ?? null
                      : null;
                    const chosenProjectId =
                      selectedProjectByItemId[item.id] !== undefined
                        ? selectedProjectByItemId[item.id]
                        : resolveDefaultProjectIdForItem(item, projects);
                    const isConverting = convertingItemIds.has(item.id);
                    const itemError = itemErrors[item.id] ?? null;

                    return (
                      <div
                        key={item.id}
                        data-testid={`inbox-item-${item.id}`}
                        className={`rounded-xl border p-3.5 space-y-2.5 transition-colors ${
                          item.status === "open"
                            ? overdue || item.priority === "high"
                              ? "bg-white dark:bg-zinc-900/70 border-zinc-200 dark:border-zinc-800 shadow-2xs"
                              : "bg-white dark:bg-zinc-900/50 border-zinc-200/90 dark:border-zinc-800/90"
                            : "bg-zinc-50/70 dark:bg-zinc-900/30 border-zinc-200/70 dark:border-zinc-800/60 opacity-85"
                        }`}
                      >
                        {/* Top metadata row */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            {/* Priority pill */}
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10.5px] font-semibold border ${getPriorityPillClasses(
                                item.priority,
                              )}`}
                            >
                              {getPriorityLabel(item.priority, locale)}
                            </span>

                            {/* Non-open status badge */}
                            {item.status !== "open" && (
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10.5px] font-medium border ${getStatusBadgeClasses(
                                  item.status,
                                )}`}
                              >
                                {getStatusFilterLabel(item.status, locale)}
                              </span>
                            )}

                            {/* Source badge */}
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10.5px] font-medium bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border border-zinc-200/80 dark:border-zinc-700/80">
                              {item.source}
                            </span>

                            {/* Optional channel */}
                            {item.channel && (
                              <span className="inline-flex items-center gap-0.5 text-[11px] text-zinc-500 dark:text-zinc-400 truncate max-w-[180px]">
                                <Hash className="w-3 h-3 shrink-0" />
                                <span className="truncate">
                                  {item.channel.replace(/^#+/, "") || item.channel}
                                </span>
                              </span>
                            )}

                            {/* Optional sender */}
                            {item.sender && (
                              <span className="inline-flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400 truncate max-w-[180px]">
                                <User className="w-3 h-3 shrink-0" />
                                <span className="truncate">{item.sender}</span>
                              </span>
                            )}

                            {/* Optional due date */}
                            {item.dueAt && (
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium border ${
                                  overdue
                                    ? "bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/35"
                                    : "bg-zinc-100 dark:bg-zinc-800/80 text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700"
                                }`}
                              >
                                <Clock className="w-3 h-3 shrink-0" />
                                <span>
                                  {t(locale, "inbox.dueLabel", {
                                    due: formatDateTime(item.dueAt, locale),
                                  })}
                                </span>
                                {overdue && (
                                  <span className="font-semibold">
                                    · {t(locale, "inbox.overdueBadge")}
                                  </span>
                                )}
                              </span>
                            )}
                          </div>

                          <span className="text-[10.5px] text-zinc-400 dark:text-zinc-500 tabular-nums shrink-0">
                            {t(locale, "inbox.lastSeen", {
                              time: formatDateTime(item.lastSeenAt, locale),
                            })}
                          </span>
                        </div>

                        {/* Title, Summary & Tags */}
                        <div className="space-y-1">
                          <h3 className="text-[13.5px] font-semibold text-zinc-900 dark:text-zinc-100 leading-snug">
                            {item.title}
                          </h3>
                          {item.summary && (
                            <p className="text-[12px] text-zinc-600 dark:text-zinc-400 leading-relaxed whitespace-pre-wrap">
                              {item.summary}
                            </p>
                          )}
                          {item.tags && item.tags.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1 pt-0.5">
                              {item.tags.map((tag) => (
                                <span
                                  key={tag}
                                  className="inline-flex items-center gap-0.5 px-1.5 py-0.2 rounded bg-zinc-100 dark:bg-zinc-800/90 text-[10.5px] text-zinc-500 dark:text-zinc-400"
                                >
                                  <Tag className="w-2.5 h-2.5" />
                                  <span>{tag}</span>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* Conversion error */}
                        {itemError && (
                          <div className="flex items-center gap-1.5 text-[11.5px] text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/25 rounded-lg px-2.5 py-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">{itemError}</span>
                          </div>
                        )}

                        {/* Action row */}
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-zinc-100 dark:border-zinc-800/80">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {/* Source URL & Right Browser */}
                            {hasSafeUrl && item.sourceUrl && (
                              <>
                                <button
                                  type="button"
                                  data-testid={`inbox-open-url-${item.id}`}
                                  onClick={() => void onOpenExternalUrl(item.sourceUrl!)}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:border-indigo-500/50 hover:text-indigo-600 dark:hover:text-indigo-300 transition-colors cursor-pointer"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                  <span>{t(locale, "inbox.openOriginalUrl")}</span>
                                </button>
                                {canOpenInAppBrowser && (
                                  <button
                                    type="button"
                                    data-testid={`inbox-open-browser-${item.id}`}
                                    onClick={() => onOpenInAppBrowser?.(item.sourceUrl!)}
                                    title={t(locale, "inbox.openInAppBrowser")}
                                    aria-label={t(locale, "inbox.openInAppBrowser")}
                                    className="p-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:border-indigo-500/50 hover:text-indigo-600 dark:hover:text-indigo-300 transition-colors cursor-pointer"
                                  >
                                    <Globe className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </>
                            )}

                            {/* Linked Task OR Convert to Task */}
                            {linkedTask ? (
                              <button
                                type="button"
                                data-testid={`inbox-open-task-${item.id}`}
                                onClick={() => onOpenTask(linkedTask.id)}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-semibold bg-violet-500/12 border border-violet-500/35 text-violet-700 dark:text-violet-300 hover:bg-violet-500/20 transition-colors cursor-pointer"
                              >
                                <ArrowUpRight className="w-3.5 h-3.5" />
                                <span>
                                  {t(locale, "inbox.openLinkedTaskBtn", {
                                    code: formatTaskCode(linkedTask.taskNumber),
                                  })}
                                </span>
                              </button>
                            ) : (
                              <div className="inline-flex flex-wrap items-center gap-1.5">
                                <select
                                  data-testid={`inbox-project-select-${item.id}`}
                                  aria-label={t(locale, "jobs.fieldProject")}
                                  value={chosenProjectId}
                                  onChange={(e) =>
                                    setSelectedProjectByItemId((prev) => ({
                                      ...prev,
                                      [item.id]: e.target.value,
                                    }))
                                  }
                                  className="text-[11.5px] rounded-lg px-2 py-1 bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 outline-none focus:border-indigo-500 max-w-[180px] cursor-pointer"
                                >
                                  <option value="">{t(locale, "inbox.projectGeneral")}</option>
                                  {projects.map((proj) => (
                                    <option key={proj.id} value={proj.id}>
                                      {proj.gitBranch ? `${proj.name} (${proj.gitBranch})` : proj.name}
                                    </option>
                                  ))}
                                </select>
                                {(() => {
                                  const selectedProj = chosenProjectId
                                    ? projects.find((p) => p.id === chosenProjectId)
                                    : null;
                                  return selectedProj?.gitBranch ? (
                                    <ProjectBranchBadge
                                      branch={selectedProj.gitBranch}
                                      locale={locale}
                                      size="xs"
                                      maxWidthClass="max-w-[110px]"
                                      testId={`inbox-project-branch-${item.id}`}
                                    />
                                  ) : null;
                                })()}

                                <button
                                  type="button"
                                  data-testid={`inbox-convert-${item.id}`}
                                  disabled={isConverting}
                                  onClick={() => void handleConvertItem(item)}
                                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-[11.5px] font-semibold bg-indigo-500 text-white hover:bg-indigo-600 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed shadow-2xs"
                                >
                                  {isConverting ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Sparkles className="w-3.5 h-3.5" />
                                  )}
                                  <span>
                                    {isConverting
                                      ? t(locale, "inbox.convertingBtn")
                                      : t(locale, "inbox.convertToTaskBtn")}
                                  </span>
                                </button>
                              </div>
                            )}
                          </div>

                          {/* Quick status & delete controls */}
                          <div className="flex items-center gap-1 shrink-0">
                            {item.status !== "done" && (
                              <button
                                type="button"
                                data-testid={`inbox-done-${item.id}`}
                                onClick={() => void onUpdateInboxItem(item.id, { status: "done" })}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-emerald-500/10 border border-emerald-500/25 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 transition-colors cursor-pointer"
                              >
                                <Check className="w-3 h-3" />
                                <span>{t(locale, "inbox.markDone")}</span>
                              </button>
                            )}
                            {item.status !== "dismissed" && (
                              <button
                                type="button"
                                data-testid={`inbox-dismiss-${item.id}`}
                                onClick={() =>
                                  void onUpdateInboxItem(item.id, { status: "dismissed" })
                                }
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-700/80 transition-colors cursor-pointer"
                              >
                                <XCircle className="w-3 h-3" />
                                <span>{t(locale, "inbox.markDismissed")}</span>
                              </button>
                            )}
                            {item.status !== "open" && (
                              <button
                                type="button"
                                data-testid={`inbox-reopen-${item.id}`}
                                onClick={() => void onUpdateInboxItem(item.id, { status: "open" })}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:border-indigo-500/50 transition-colors cursor-pointer"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>{t(locale, "inbox.reopen")}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              data-testid={`inbox-delete-${item.id}`}
                              onClick={() => void onDeleteInboxItem(item.id)}
                              title={t(locale, "common.delete")}
                              aria-label={t(locale, "common.delete")}
                              className="p-1.5 rounded-lg text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-500/10 transition-colors cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            /* Scheduled Jobs Tab */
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
                <form
                  data-testid="scheduled-job-editor"
                  onSubmit={(e) => void handleSaveJob(e)}
                  className="rounded-xl border border-indigo-500/40 bg-indigo-500/[0.04] dark:bg-indigo-500/[0.06] p-4 space-y-3.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[13.5px] font-semibold text-zinc-900 dark:text-zinc-100">
                      {jobEditorDraft.id
                        ? t(locale, "jobs.editorEditTitle")
                        : t(locale, "jobs.editorCreateTitle")}
                    </h3>
                    <button
                      type="button"
                      onClick={() => {
                        setJobEditorDraft(null);
                        setJobEditorError(null);
                      }}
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
                        value={jobEditorDraft.name}
                        onChange={(e) =>
                          setJobEditorDraft((prev) =>
                            prev ? { ...prev, name: e.target.value } : prev,
                          )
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
                        value={jobEditorDraft.description}
                        onChange={(e) =>
                          setJobEditorDraft((prev) =>
                            prev ? { ...prev, description: e.target.value } : prev,
                          )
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
                          checked={jobEditorDraft.enabled}
                          onChange={(e) =>
                            setJobEditorDraft((prev) =>
                              prev ? { ...prev, enabled: e.target.checked } : prev,
                            )
                          }
                          className="rounded border-zinc-300 dark:border-zinc-600 text-indigo-500 focus:ring-indigo-500"
                        />
                        <span>
                          {jobEditorDraft.enabled
                            ? t(locale, "jobs.enabledLabel")
                            : t(locale, "jobs.disabledLabel")}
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
                              setJobEditorDraft((prev) =>
                                prev ? { ...prev, scheduleKind: "interval" } : prev,
                              )
                            }
                            className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                              jobEditorDraft.scheduleKind === "interval"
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
                              setJobEditorDraft((prev) =>
                                prev ? { ...prev, scheduleKind: "cron" } : prev,
                              )
                            }
                            className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                              jobEditorDraft.scheduleKind === "cron"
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
                          onClick={() =>
                            applySchedulePreset({ scheduleKind: "interval", intervalMinutes: 15 })
                          }
                          className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:border-indigo-500/50 hover:text-indigo-600 dark:hover:text-indigo-300 cursor-pointer"
                        >
                          {t(locale, "jobs.preset15m")}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            applySchedulePreset({ scheduleKind: "interval", intervalMinutes: 30 })
                          }
                          className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:border-indigo-500/50 hover:text-indigo-600 dark:hover:text-indigo-300 cursor-pointer"
                        >
                          {t(locale, "jobs.preset30m")}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            applySchedulePreset({ scheduleKind: "interval", intervalMinutes: 60 })
                          }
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

                    {jobEditorDraft.scheduleKind === "interval" ? (
                      <div className="flex items-center gap-2.5 pt-1">
                        <label className="text-[11.5px] font-medium text-zinc-600 dark:text-zinc-400">
                          {t(locale, "jobs.fieldIntervalMinutes")}
                        </label>
                        <input
                          type="number"
                          data-testid="job-editor-interval"
                          min={MIN_JOB_INTERVAL_MINUTES}
                          max={MAX_JOB_INTERVAL_MINUTES}
                          value={jobEditorDraft.intervalMinutes}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            setJobEditorDraft((prev) =>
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
                              Math.round(jobEditorDraft.intervalMinutes) || DEFAULT_JOB_INTERVAL_MINUTES,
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
                          value={jobEditorDraft.cronExpression}
                          onChange={(e) =>
                            setJobEditorDraft((prev) =>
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
                            <span>
                              {t(locale, "jobs.cronInvalid", { error: cronPreview.error })}
                            </span>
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
                        value={jobEditorDraft.projectId}
                        onChange={(e) =>
                          setJobEditorDraft((prev) =>
                            prev ? { ...prev, projectId: e.target.value } : prev,
                          )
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
                        value={jobEditorDraft.provider}
                        onChange={(e) =>
                          setJobEditorDraft((prev) =>
                            prev
                              ? { ...prev, provider: e.target.value as AgentProvider | "" }
                              : prev,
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
                      value={jobEditorDraft.prompt}
                      onChange={(e) =>
                        setJobEditorDraft((prev) =>
                          prev ? { ...prev, prompt: e.target.value } : prev,
                        )
                      }
                      placeholder={t(locale, "jobs.fieldPromptPlaceholder")}
                      className="w-full px-3 py-2 rounded-lg text-[12px] font-mono leading-relaxed bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500 resize-y"
                    />
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 text-[10.5px] font-mono text-zinc-600 dark:text-zinc-400">
                      <Terminal className="w-3 h-3 text-indigo-500 shrink-0" />
                      <span>{t(locale, "jobs.mcpHint")}</span>
                    </div>
                  </div>

                  {jobEditorError && (
                    <div className="flex items-center gap-1.5 text-[11.5px] text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/25 rounded-lg px-3 py-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>{jobEditorError}</span>
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      data-testid="job-editor-cancel"
                      onClick={() => {
                        setJobEditorDraft(null);
                        setJobEditorError(null);
                      }}
                      className="px-3 py-1.5 rounded-lg text-[12px] font-medium bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-700/80 cursor-pointer"
                    >
                      {t(locale, "common.cancel")}
                    </button>
                    <button
                      type="submit"
                      data-testid="job-editor-save"
                      disabled={
                        jobEditorSaving ||
                        !jobEditorDraft.name.trim() ||
                        !jobEditorDraft.prompt.trim() ||
                        (jobEditorDraft.scheduleKind === "cron" &&
                          cronPreview !== null &&
                          !cronPreview.valid)
                      }
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-[12px] font-semibold bg-indigo-500 text-white hover:bg-indigo-600 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
                    >
                      {jobEditorSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      <span>{t(locale, "jobs.saveJobBtn")}</span>
                    </button>
                  </div>
                </form>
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
                  {jobs.map((job) => {
                    const isRunning = job.lastStatus === "running";
                    const isBusy = busyJobIds.has(job.id);
                    const targetProject = job.projectId ? projectsById.get(job.projectId) ?? null : null;
                    const scheduleLabel =
                      job.scheduleKind === "cron"
                        ? t(locale, "jobs.scheduleCron", { expr: job.cronExpression })
                        : t(locale, "jobs.scheduleEveryMin", { minutes: job.intervalMinutes });
                    const isSummaryExpanded = expandedJobSummaries.has(job.id);
                    const actionError = jobErrors[job.id] ?? null;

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
                        key={job.id}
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
                                job.enabled
                                  ? t(locale, "jobs.enabledLabel")
                                  : t(locale, "jobs.disabledLabel")
                              }`}
                              data-testid={`job-toggle-${job.id}`}
                              disabled={isBusy}
                              onClick={() => void handleToggleJob(job)}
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
                                    <span className="truncate max-w-[140px]">
                                      {targetProject.name}
                                    </span>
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
                                disabled={!onCancelScheduledJob || isBusy}
                                onClick={() => void handleCancelJob(job)}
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
                                onClick={() => void handleRunJobNow(job)}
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
                              onClick={() => {
                                setJobEditorDraft(createDraftFromJob(job));
                                setJobEditorError(null);
                              }}
                              title={t(locale, "jobs.editBtn")}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11.5px] font-medium bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:border-indigo-500/50 cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                              <span>{t(locale, "jobs.editBtn")}</span>
                            </button>

                            <button
                              type="button"
                              data-testid={`job-duplicate-${job.id}`}
                              onClick={() => {
                                setJobEditorDraft(
                                  createDraftFromJob(job, { duplicate: true, locale }),
                                );
                                setJobEditorError(null);
                              }}
                              title={t(locale, "jobs.duplicateBtn")}
                              aria-label={t(locale, "jobs.duplicateBtn")}
                              className="p-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:border-indigo-500/50 cursor-pointer"
                            >
                              <Copy className="w-3.5 h-3.5" />
                            </button>

                            <button
                              type="button"
                              data-testid={`job-delete-${job.id}`}
                              onClick={() => void onDeleteScheduledJob(job.id)}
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
                          <span>
                            {t(locale, "jobs.upsertedCount", { count: job.lastItemsUpserted })}
                          </span>
                        </div>

                        {/* Last Output Summary */}
                        {job.lastOutputSummary && (
                          <div className="pl-11">
                            <button
                              type="button"
                              onClick={() => toggleJobSummaryExpanded(job.id)}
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
                              <span className="whitespace-pre-wrap break-words">
                                {actionError ?? job.lastError}
                              </span>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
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
};
