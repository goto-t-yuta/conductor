import React from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  Clock,
  ExternalLink,
  Globe,
  Hash,
  Loader2,
  MessageSquareQuote,
  RotateCcw,
  Sparkles,
  Tag,
  Trash2,
  User,
  XCircle,
} from "lucide-react";
import {
  isSafeInboxExternalUrl,
  type InboxItem,
  type UpdateInboxItemPatch,
} from "../../../shared/inbox.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import { formatTaskCode } from "../../../shared/mentions.js";
import type { AgentTask, Project } from "../../../shared/types.js";
import { getGlobalLinkContextMenu, handleLinkContextMenu } from "../LinkContextMenu.js";
import { ProjectBranchBadge } from "../ProjectBranchBadge.js";
import {
  formatDateTime,
  getPriorityLabel,
  getPriorityPillClasses,
  getStatusBadgeClasses,
  getStatusFilterLabel,
  isHttpUrl,
  isItemOverdue,
} from "./inbox-helpers.js";

export interface InboxItemCardProps {
  item: InboxItem;
  locale: UiLocale;
  projects: Project[];
  projectsById: Map<string, Project>;
  linkedTask: AgentTask | null;
  chosenProjectId: string;
  isConverting: boolean;
  itemError: string | null;
  onSelectProject: (itemId: string, projectId: string) => void;
  onConvert: (item: InboxItem) => void;
  onQuoteInChat?: (item: InboxItem) => void;
  onUpdateItem: (itemId: string, patch: UpdateInboxItemPatch) => Promise<unknown> | void;
  onDeleteItem: (itemId: string) => Promise<unknown> | void;
  onOpenExternalUrl: (url: string) => Promise<unknown> | void;
  onOpenInAppBrowser?: (url: string) => void;
  onOpenTask: (taskId: string) => void;
}

export const InboxItemCard: React.FC<InboxItemCardProps> = ({
  item,
  locale,
  projects,
  projectsById,
  linkedTask,
  chosenProjectId,
  isConverting,
  itemError,
  onSelectProject,
  onConvert,
  onQuoteInChat,
  onUpdateItem,
  onDeleteItem,
  onOpenExternalUrl,
  onOpenInAppBrowser,
  onOpenTask,
}) => {
  const overdue = isItemOverdue(item);
  const hasSafeUrl = Boolean(item.sourceUrl && isSafeInboxExternalUrl(item.sourceUrl));
  const canOpenInAppBrowser = Boolean(
    hasSafeUrl && isHttpUrl(item.sourceUrl) && onOpenInAppBrowser,
  );
  const selectedProj = chosenProjectId ? projectsById.get(chosenProjectId) ?? null : null;

  const handleSourceUrlContextMenu = (e: React.MouseEvent<HTMLElement>) => {
    const linkMenuCtx = getGlobalLinkContextMenu();
    if (!linkMenuCtx || !item.sourceUrl) return;
    handleLinkContextMenu(e, {
      href: item.sourceUrl,
      onLinkContextMenu: linkMenuCtx.openLinkContextMenu,
      onOpenInAppBrowser: onOpenInAppBrowser,
      onOpenExternalUrl: (url) => {
        void onOpenExternalUrl(url);
      },
    });
  };

  return (
    <div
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
              <span className="truncate">{item.channel.replace(/^#+/, "") || item.channel}</span>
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
              {overdue && <span className="font-semibold">· {t(locale, "inbox.overdueBadge")}</span>}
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
                onContextMenu={handleSourceUrlContextMenu}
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
                  onContextMenu={handleSourceUrlContextMenu}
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
            <>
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
              {onQuoteInChat && (
                <button
                  type="button"
                  data-testid={`inbox-quote-chat-${item.id}`}
                  onClick={() => onQuoteInChat(item)}
                  title={t(locale, "inbox.quoteInChatTitle")}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-medium bg-indigo-500/10 dark:bg-indigo-500/15 border border-indigo-500/25 dark:border-indigo-400/30 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/18 dark:hover:bg-indigo-500/25 transition-colors cursor-pointer"
                >
                  <MessageSquareQuote className="w-3.5 h-3.5 shrink-0" />
                  <span>{t(locale, "inbox.quoteInChatBtn")}</span>
                </button>
              )}
            </>
          ) : (
            <div className="inline-flex flex-wrap items-center gap-1.5">
              <select
                data-testid={`inbox-project-select-${item.id}`}
                aria-label={t(locale, "jobs.fieldProject")}
                value={chosenProjectId}
                onChange={(e) => onSelectProject(item.id, e.target.value)}
                className="text-[11.5px] rounded-lg px-2 py-1 bg-zinc-50 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 outline-none focus:border-indigo-500 max-w-[180px] cursor-pointer"
              >
                <option value="">{t(locale, "inbox.projectGeneral")}</option>
                {projects.map((proj) => (
                  <option key={proj.id} value={proj.id}>
                    {proj.gitBranch ? `${proj.name} (${proj.gitBranch})` : proj.name}
                  </option>
                ))}
              </select>
              {selectedProj?.gitBranch && (
                <ProjectBranchBadge
                  branch={selectedProj.gitBranch}
                  locale={locale}
                  size="xs"
                  maxWidthClass="max-w-[110px]"
                  testId={`inbox-project-branch-${item.id}`}
                />
              )}

              {onQuoteInChat && (
                <button
                  type="button"
                  data-testid={`inbox-quote-chat-${item.id}`}
                  onClick={() => onQuoteInChat(item)}
                  title={t(locale, "inbox.quoteInChatTitle")}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-medium bg-indigo-500/10 dark:bg-indigo-500/15 border border-indigo-500/25 dark:border-indigo-400/30 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/18 dark:hover:bg-indigo-500/25 transition-colors cursor-pointer"
                >
                  <MessageSquareQuote className="w-3.5 h-3.5 shrink-0" />
                  <span>{t(locale, "inbox.quoteInChatBtn")}</span>
                </button>
              )}

              <button
                type="button"
                data-testid={`inbox-convert-${item.id}`}
                disabled={isConverting}
                onClick={() => onConvert(item)}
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
              onClick={() => void onUpdateItem(item.id, { status: "done" })}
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
              onClick={() => void onUpdateItem(item.id, { status: "dismissed" })}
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
              onClick={() => void onUpdateItem(item.id, { status: "open" })}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:border-indigo-500/50 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              <span>{t(locale, "inbox.reopen")}</span>
            </button>
          )}
          <button
            type="button"
            data-testid={`inbox-delete-${item.id}`}
            onClick={() => void onDeleteItem(item.id)}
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
};
