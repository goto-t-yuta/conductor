import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ChevronRight,
  FileText,
  Info,
  MessageSquare,
  Terminal,
} from "lucide-react";
import type { TaskSubagentRun, WorkerActivityEntry } from "../../../shared/types.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import {
  filterTaskActivitiesBySource,
  formatToolLogSummary,
  partitionTaskActivities,
  type ActivitySourceFilter,
} from "../../lib/activity-log.js";

export const INITIAL_VISIBLE_HIGH_SIGNAL_ACTIVITIES = 30;
export const HIGH_SIGNAL_ACTIVITIES_PAGE_SIZE = 30;
export const INITIAL_VISIBLE_TOOL_LOG_ITEMS = 40;
export const TOOL_LOG_PAGE_SIZE = 40;

const HighSignalActivityItem: React.FC<{ activity: WorkerActivityEntry }> = React.memo(
  function HighSignalActivityItem({ activity }) {
    const isError = activity.kind === "error";
    const isMessage = activity.kind === "message";
    const isSystem = activity.kind === "system";

    const containerClass = isError
      ? "bg-rose-500/10 border-rose-500/25 text-rose-700 dark:text-rose-300"
      : isMessage
        ? "bg-indigo-500/[0.06] border-indigo-500/20 text-zinc-800 dark:text-zinc-200"
        : "bg-zinc-100/80 dark:bg-zinc-900/70 border-zinc-200/60 dark:border-zinc-800/80 text-zinc-800 dark:text-zinc-200";

    return (
      <div
        data-testid={`inspector-activity-${activity.kind}`}
        className={`p-2.5 rounded-lg border ${containerClass}`}
      >
        <div className="flex items-center gap-1.5 text-[12px] font-medium">
          {isError ? (
            <AlertTriangle className="w-3.5 h-3.5 text-rose-500 shrink-0" />
          ) : isMessage ? (
            <MessageSquare className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
          ) : isSystem ? (
            <Info className="w-3.5 h-3.5 text-sky-500 shrink-0" />
          ) : (
            <FileText className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
          )}
          {activity.subagentLabel && (
            <span className="px-1.5 py-0.2 rounded text-[10px] font-medium bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 shrink-0">
              {activity.subagentLabel}
            </span>
          )}
          <span>{activity.title}</span>
        </div>
        {activity.detail && (
          <pre className="mt-1 text-[11px] font-mono text-zinc-500 dark:text-zinc-400 whitespace-pre-wrap line-clamp-6">
            {activity.detail}
          </pre>
        )}
      </div>
    );
  },
);

const ToolLogActivityItem: React.FC<{ activity: WorkerActivityEntry; index: number }> = React.memo(
  function ToolLogActivityItem({ activity, index }) {
    return (
      <div
        data-testid="inspector-tool-log-item"
        className="px-3 py-2 bg-white/60 dark:bg-zinc-950/30"
      >
        <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-zinc-700 dark:text-zinc-300">
          <span className="text-[10px] font-mono text-zinc-400 tabular-nums shrink-0">
            #{index + 1}
          </span>
          <Terminal className="w-3 h-3 text-zinc-400 shrink-0" />
          <span className="font-mono truncate">{activity.title}</span>
        </div>
        {activity.detail && (
          <pre className="mt-1 pl-5 text-[11px] font-mono text-zinc-500 dark:text-zinc-400 whitespace-pre-wrap line-clamp-6">
            {activity.detail}
          </pre>
        )}
      </div>
    );
  },
);

export interface InspectorActivitySectionProps {
  taskId: string;
  activities: WorkerActivityEntry[];
  subagents: TaskSubagentRun[];
  locale: UiLocale;
  defaultToolLogExpanded?: boolean;
}

export const InspectorActivitySection: React.FC<InspectorActivitySectionProps> = React.memo(
  function InspectorActivitySection({
    taskId,
    activities,
    subagents,
    locale,
    defaultToolLogExpanded,
  }) {
    const [activitySourceFilter, setActivitySourceFilter] = useState<ActivitySourceFilter>("all");
    const [highSignalVisibleLimit, setHighSignalVisibleLimit] = useState<number>(
      INITIAL_VISIBLE_HIGH_SIGNAL_ACTIVITIES,
    );
    const [toolLogVisibleLimit, setToolLogVisibleLimit] = useState<number>(
      INITIAL_VISIBLE_TOOL_LOG_ITEMS,
    );

    useEffect(() => {
      setActivitySourceFilter("all");
      setHighSignalVisibleLimit(INITIAL_VISIBLE_HIGH_SIGNAL_ACTIVITIES);
      setToolLogVisibleLimit(INITIAL_VISIBLE_TOOL_LOG_ITEMS);
    }, [taskId]);

    useEffect(() => {
      setHighSignalVisibleLimit(INITIAL_VISIBLE_HIGH_SIGNAL_ACTIVITIES);
      setToolLogVisibleLimit(INITIAL_VISIBLE_TOOL_LOG_ITEMS);
    }, [activitySourceFilter]);

    const filteredActivities = useMemo(
      () => filterTaskActivitiesBySource(activities, activitySourceFilter),
      [activities, activitySourceFilter],
    );

    const partitionedActivities = useMemo(
      () => partitionTaskActivities(filteredActivities),
      [filteredActivities],
    );

    const [isToolLogExpanded, setIsToolLogExpanded] = useState(
      defaultToolLogExpanded ?? !partitionedActivities.defaultToolLogCollapsed,
    );

    useEffect(() => {
      setIsToolLogExpanded(
        defaultToolLogExpanded ?? !partitionedActivities.defaultToolLogCollapsed,
      );
    }, [taskId, defaultToolLogExpanded, partitionedActivities.defaultToolLogCollapsed]);

    const visibleHighSignal = useMemo(
      () => partitionedActivities.highSignal.slice(0, highSignalVisibleLimit),
      [partitionedActivities.highSignal, highSignalVisibleLimit],
    );
    const remainingHighSignalCount = Math.max(
      0,
      partitionedActivities.highSignal.length - visibleHighSignal.length,
    );

    const visibleToolActivities = useMemo(
      () =>
        isToolLogExpanded
          ? partitionedActivities.toolActivities.slice(0, toolLogVisibleLimit)
          : [],
      [isToolLogExpanded, partitionedActivities.toolActivities, toolLogVisibleLimit],
    );
    const remainingToolLogCount = Math.max(
      0,
      partitionedActivities.toolActivities.length - visibleToolActivities.length,
    );

    if (activities.length === 0) {
      return null;
    }

    return (
      <div data-testid="inspector-activity-section" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            {t(locale, "inspector.activityLog", { count: filteredActivities.length })}
          </div>
          {subagents.length > 0 && (
            <div
              data-testid="inspector-activity-filters"
              className="flex flex-wrap items-center gap-1"
            >
              <button
                type="button"
                data-testid="inspector-activity-filter-all"
                onClick={() => setActivitySourceFilter("all")}
                className={`px-2 py-0.5 rounded-md text-[10.5px] font-medium transition-colors cursor-pointer ${
                  activitySourceFilter === "all"
                    ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30"
                    : "bg-zinc-100 dark:bg-zinc-800/80 text-zinc-500 dark:text-zinc-400 border border-transparent hover:text-zinc-800 dark:hover:text-zinc-200"
                }`}
              >
                {t(locale, "inspector.activityFilterAll")}
              </button>
              <button
                type="button"
                data-testid="inspector-activity-filter-parent"
                onClick={() => setActivitySourceFilter("parent")}
                className={`px-2 py-0.5 rounded-md text-[10.5px] font-medium transition-colors cursor-pointer ${
                  activitySourceFilter === "parent"
                    ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30"
                    : "bg-zinc-100 dark:bg-zinc-800/80 text-zinc-500 dark:text-zinc-400 border border-transparent hover:text-zinc-800 dark:hover:text-zinc-200"
                }`}
              >
                {t(locale, "inspector.activityFilterParent")}
              </button>
              {subagents.map((sub) => {
                const filterKey: ActivitySourceFilter = `subagent:${sub.id}`;
                const active = activitySourceFilter === filterKey;
                return (
                  <button
                    key={sub.id}
                    type="button"
                    data-testid={`inspector-activity-filter-subagent-${sub.id}`}
                    onClick={() => setActivitySourceFilter(filterKey)}
                    className={`px-2 py-0.5 rounded-md text-[10.5px] font-medium transition-colors cursor-pointer max-w-[140px] truncate ${
                      active
                        ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30"
                        : "bg-zinc-100 dark:bg-zinc-800/80 text-zinc-500 dark:text-zinc-400 border border-transparent hover:text-zinc-800 dark:hover:text-zinc-200"
                    }`}
                    title={`${sub.role} (${sub.id})`}
                  >
                    {sub.role}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {visibleHighSignal.length > 0 && (
          <div data-testid="inspector-high-signal-activities" className="space-y-1.5">
            {visibleHighSignal.map((act) => (
              <HighSignalActivityItem key={act.id} activity={act} />
            ))}
            {remainingHighSignalCount > 0 && (
              <div
                data-testid="inspector-high-signal-pagination"
                className="flex items-center gap-1.5 pt-0.5"
              >
                <button
                  type="button"
                  data-testid="inspector-high-signal-load-more"
                  onClick={() =>
                    setHighSignalVisibleLimit((prev) => prev + HIGH_SIGNAL_ACTIVITIES_PAGE_SIZE)
                  }
                  className="flex-1 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium bg-zinc-100 dark:bg-zinc-800/80 hover:bg-zinc-200/80 dark:hover:bg-zinc-700/80 text-zinc-700 dark:text-zinc-300 transition-colors cursor-pointer"
                >
                  {t(locale, "inspector.loadMoreEntries", { count: remainingHighSignalCount })}
                </button>
                {remainingHighSignalCount > HIGH_SIGNAL_ACTIVITIES_PAGE_SIZE && (
                  <button
                    type="button"
                    data-testid="inspector-high-signal-show-all"
                    onClick={() =>
                      setHighSignalVisibleLimit(partitionedActivities.highSignal.length)
                    }
                    className="px-2.5 py-1.5 rounded-lg text-[11px] font-medium text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-zinc-800/70 transition-colors cursor-pointer shrink-0"
                  >
                    {t(locale, "inspector.showAllEntries")}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {partitionedActivities.toolActivities.length > 0 && (
          <div
            data-testid="inspector-tool-log-section"
            className="rounded-xl border border-zinc-200/70 dark:border-zinc-800/80 bg-zinc-50/70 dark:bg-zinc-900/50 overflow-hidden"
          >
            <button
              type="button"
              data-testid="inspector-tool-log-toggle"
              aria-expanded={isToolLogExpanded}
              aria-label={
                isToolLogExpanded
                  ? t(locale, "inspector.toolLogCollapseAria")
                  : t(locale, "inspector.toolLogExpandAria")
              }
              onClick={() =>
                setIsToolLogExpanded((prev) => {
                  if (prev) {
                    setToolLogVisibleLimit(INITIAL_VISIBLE_TOOL_LOG_ITEMS);
                  }
                  return !prev;
                })
              }
              className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-[12px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100/90 dark:hover:bg-zinc-800/60 transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-1.5 min-w-0">
                <Terminal className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <span className="truncate">
                  {formatToolLogSummary(
                    partitionedActivities.toolActivities.length,
                    partitionedActivities.toolCounts,
                    locale,
                  )}
                </span>
              </span>
              <ChevronRight
                className={`w-3.5 h-3.5 text-zinc-400 shrink-0 transition-transform duration-150 ${
                  isToolLogExpanded ? "rotate-90" : ""
                }`}
              />
            </button>

            {isToolLogExpanded && (
              <div
                data-testid="inspector-tool-log-list"
                className="border-t border-zinc-200/70 dark:border-zinc-800/80 max-h-72 overflow-y-auto divide-y divide-zinc-200/60 dark:divide-zinc-800/70"
              >
                {visibleToolActivities.map((act, index) => (
                  <ToolLogActivityItem key={act.id} activity={act} index={index} />
                ))}
                {remainingToolLogCount > 0 && (
                  <div
                    data-testid="inspector-tool-log-pagination"
                    className="flex items-center gap-1.5 px-3 py-2 bg-zinc-50/90 dark:bg-zinc-900/70"
                  >
                    <button
                      type="button"
                      data-testid="inspector-tool-log-load-more"
                      onClick={() =>
                        setToolLogVisibleLimit((prev) => prev + TOOL_LOG_PAGE_SIZE)
                      }
                      className="flex-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-zinc-200/70 dark:bg-zinc-800/80 hover:bg-zinc-200 dark:hover:bg-zinc-700/80 text-zinc-700 dark:text-zinc-300 transition-colors cursor-pointer"
                    >
                      {t(locale, "inspector.loadMoreEntries", { count: remainingToolLogCount })}
                    </button>
                    {remainingToolLogCount > TOOL_LOG_PAGE_SIZE && (
                      <button
                        type="button"
                        data-testid="inspector-tool-log-show-all"
                        onClick={() =>
                          setToolLogVisibleLimit(partitionedActivities.toolActivities.length)
                        }
                        className="px-2 py-1 rounded-md text-[10.5px] font-medium text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-zinc-800/70 transition-colors cursor-pointer shrink-0"
                      >
                        {t(locale, "inspector.showAllEntries")}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  },
);
