import {
  DEFAULT_JOB_CRON_EXPRESSION,
  DEFAULT_JOB_INTERVAL_MINUTES,
  type InboxItem,
  type InboxItemPriority,
  type InboxItemStatus,
  type ScheduledJob,
  type ScheduledJobScheduleKind,
  type ScheduledJobTemplate,
} from "../../../shared/inbox.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import { formatAgentProviderLabel } from "../../../shared/provider-labels.js";
import type { AgentProvider, Project, ProviderStatus } from "../../../shared/types.js";

export const PROVIDER_IDS: readonly AgentProvider[] = ["codex", "agy", "claude"];

export const STATUS_FILTER_ORDER: ReadonlyArray<InboxItemStatus | "all"> = [
  "open",
  "all",
  "converted",
  "done",
  "dismissed",
];

export interface ManualItemDraft {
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

export const EMPTY_MANUAL_DRAFT: ManualItemDraft = {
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

export interface JobEditorDraft {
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

export function createEmptyJobDraft(): JobEditorDraft {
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

export function createDraftFromTemplate(
  tpl: ScheduledJobTemplate,
  locale: UiLocale,
): JobEditorDraft {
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

export function createDraftFromJob(
  job: ScheduledJob,
  options?: { duplicate?: boolean; locale?: UiLocale },
): JobEditorDraft {
  const suffix =
    options?.duplicate && options.locale ? ` (${t(options.locale, "jobs.duplicateBtn")})` : "";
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

export function formatDateTime(iso: string | null | undefined, locale: UiLocale): string {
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

export function isHttpUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const protocol = new URL(raw.trim()).protocol.toLowerCase();
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

export function isItemOverdue(item: InboxItem): boolean {
  if (item.status !== "open" || !item.dueAt) return false;
  const ms = Date.parse(item.dueAt);
  return !Number.isNaN(ms) && ms < Date.now();
}

export function resolveDefaultProjectIdForItem(
  item: InboxItem,
  projects: readonly Project[],
): string {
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

export function getPriorityLabel(priority: InboxItemPriority, locale: UiLocale): string {
  switch (priority) {
    case "high":
      return t(locale, "inbox.priorityHigh");
    case "medium":
      return t(locale, "inbox.priorityMedium");
    case "low":
      return t(locale, "inbox.priorityLow");
  }
}

export function getPriorityPillClasses(priority: InboxItemPriority): string {
  switch (priority) {
    case "high":
      return "bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/30";
    case "medium":
      return "bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/30";
    case "low":
      return "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/25";
  }
}

export function getStatusFilterLabel(status: InboxItemStatus | "all", locale: UiLocale): string {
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

export function getStatusBadgeClasses(status: InboxItemStatus): string {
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

export function getProviderLabel(
  provider: AgentProvider,
  providers?: Record<AgentProvider, ProviderStatus>,
): string {
  return providers?.[provider]?.label || formatAgentProviderLabel(provider);
}
