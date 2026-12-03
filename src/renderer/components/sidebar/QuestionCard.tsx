import React from "react";
import { CheckCircle2, Clock, Loader2, XCircle } from "lucide-react";
import { t, type UiLocale } from "../../../shared/i18n.js";
import { formatAgentProviderLabel } from "../../../shared/provider-labels.js";
import { formatQuestionTime, type QuestionItem } from "../../lib/questions.js";

function QuestionStatusIcon({ item, locale }: { item: QuestionItem; locale: UiLocale }) {
  if (item.status === "streaming") {
    return <Loader2 className="w-3.5 h-3.5 text-indigo-500 animate-spin shrink-0" />;
  }
  if (item.status === "error") {
    return (
      <span className="relative inline-flex items-center justify-center shrink-0">
        <XCircle className="w-3.5 h-3.5 text-rose-500" />
        {item.isUnread && (
          <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-rose-500 ring-1 ring-white dark:ring-[#191d26]" />
        )}
      </span>
    );
  }
  if (item.status === "pending") {
    return <Clock className="w-3.5 h-3.5 text-zinc-400 shrink-0" />;
  }
  if (item.isUnread) {
    return (
      <span
        title={t(locale, "sidebar.questionUnreadTooltip")}
        className="w-2.5 h-2.5 mx-0.5 rounded-full bg-emerald-500 ring-2 ring-emerald-500/25 shrink-0"
      />
    );
  }
  return <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500/80 shrink-0" />;
}

export interface QuestionCardProps {
  item: QuestionItem;
  locale: UiLocale;
  onSelect?: (item: QuestionItem) => void;
}

export const QuestionCard: React.FC<QuestionCardProps> = React.memo(function QuestionCard({
  item,
  locale,
  onSelect,
}) {
  const timeLabel = formatQuestionTime(item.updatedAt);
  const providerLabel = item.provider ? formatAgentProviderLabel(item.provider) : null;

  const cardSurface = item.isUnread
    ? item.status === "error"
      ? "bg-rose-500/[0.08] dark:bg-rose-500/[0.12] border-rose-500/45 hover:border-rose-500/70"
      : "bg-emerald-500/[0.08] dark:bg-emerald-500/[0.12] border-emerald-500/45 hover:border-emerald-500/70"
    : item.status === "streaming"
      ? "bg-indigo-500/[0.06] dark:bg-indigo-500/[0.1] border-indigo-500/35 hover:border-indigo-500/55"
      : "bg-white dark:bg-[#191d26] border-zinc-200/80 dark:border-zinc-800/90 hover:border-zinc-300 dark:hover:border-zinc-700";

  return (
    <button
      type="button"
      onClick={() => onSelect?.(item)}
      className={`w-full text-left group rounded-xl p-2 border transition-colors cursor-pointer ${cardSurface}`}
    >
      <div className="flex items-center gap-1.5 mb-1">
        <QuestionStatusIcon item={item} locale={locale} />
        {item.status === "streaming" ? (
          <span className="text-[10px] font-semibold text-indigo-600 dark:text-indigo-400 shrink-0">
            {t(locale, "sidebar.questionStreaming")}
          </span>
        ) : item.isUnread ? (
          <span
            className={`px-1.5 py-0.2 rounded-full text-[9.5px] font-semibold shrink-0 ${
              item.status === "error"
                ? "bg-rose-500/15 text-rose-600 dark:text-rose-400"
                : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
            }`}
          >
            {t(locale, "sidebar.questionUnread")}
          </span>
        ) : item.status === "error" ? (
          <span className="text-[10px] font-medium text-rose-500 shrink-0">
            {t(locale, "common.error")}
          </span>
        ) : null}
        {providerLabel && (
          <span className="px-1 py-0.2 rounded text-[9px] font-medium bg-zinc-200/70 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 shrink-0">
            {providerLabel}
          </span>
        )}
        <div className="flex-1" />
        {timeLabel && (
          <span className="text-[10px] text-zinc-400 tabular-nums shrink-0">{timeLabel}</span>
        )}
      </div>

      <div className="text-[12px] font-medium leading-snug text-zinc-900 dark:text-zinc-100 line-clamp-2">
        {item.questionSnippet}
      </div>

      {((item.relatedTasks && item.relatedTasks.length > 0) ||
        (item.relatedProjects && item.relatedProjects.length > 0)) &&
        (() => {
          const relatedTasks = item.relatedTasks ?? [];
          const coveredProjectIds = new Set(
            relatedTasks.map((rt) => rt.projectId).filter((id): id is string => Boolean(id)),
          );
          const coveredProjectNames = new Set(
            relatedTasks
              .map((rt) => rt.projectName.trim().toLowerCase())
              .filter(Boolean),
          );
          const standaloneProjects = (item.relatedProjects ?? []).filter((rp) => {
            if (rp.projectId && coveredProjectIds.has(rp.projectId)) return false;
            if (coveredProjectNames.has(rp.projectName.trim().toLowerCase())) return false;
            return true;
          });

          return (
            <div
              data-testid="question-relation-badges"
              className="mt-1 flex flex-wrap items-center gap-1 min-w-0"
            >
              {relatedTasks.map((rt) => {
                const colorHex = rt.projectColorHex || "#6366F1";
                const tooltip = [
                  rt.projectName ? `${rt.taskCode} · ${rt.projectName}` : rt.taskCode,
                  rt.taskTitle,
                ]
                  .filter(Boolean)
                  .join(": ");
                return (
                  <span
                    key={`task:${rt.taskId || rt.taskNumber}`}
                    title={tooltip}
                    className="inline-flex items-center gap-1 max-w-full min-w-0"
                  >
                    <span className="px-1 py-0.2 rounded font-mono text-[9.5px] font-semibold bg-indigo-500/12 text-indigo-600 dark:text-indigo-300 border border-indigo-500/20 shrink-0">
                      {rt.taskCode}
                    </span>
                    {rt.projectName && (
                      <span
                        className="px-1 py-0.2 rounded text-[9.5px] font-semibold truncate max-w-[96px]"
                        style={{ backgroundColor: `${colorHex}22`, color: colorHex }}
                      >
                        {rt.projectName}
                      </span>
                    )}
                  </span>
                );
              })}
              {standaloneProjects.map((rp) => {
                const colorHex = rp.projectColorHex || "#6366F1";
                return (
                  <span
                    key={`project:${rp.projectId ?? rp.projectName.toLowerCase()}`}
                    title={rp.projectName}
                    className="px-1 py-0.2 rounded text-[9.5px] font-semibold truncate max-w-[110px]"
                    style={{ backgroundColor: `${colorHex}22`, color: colorHex }}
                  >
                    {rp.projectName}
                  </span>
                );
              })}
            </div>
          );
        })()}

      <div className="mt-1 flex items-center gap-1 text-[10.5px] text-zinc-500 dark:text-zinc-400 min-w-0">
        {item.status === "streaming" && item.hasRunningTool && (
          <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 animate-pulse shrink-0" />
        )}
        <span className="truncate">{item.detailLine}</span>
      </div>
    </button>
  );
});
