import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Eye,
  FileCode2,
  FolderLock,
  Loader2,
  Square,
  Terminal,
  XCircle,
  Zap,
} from "lucide-react";
import { t, type UiLocale } from "../../shared/i18n.js";
import { formatAgentProviderLabel } from "../../shared/provider-labels.js";
import type {
  SubagentRealtimeEvent,
  TaskSubagentDetail,
  TaskSubagentRun,
  TaskSubagentStatus,
  TaskSubagentSummaryCounts,
  WorkerActivityEntry,
} from "../../shared/types.js";
import { formatTokenCount, formatUsdCost } from "../../shared/usage.js";

export interface ParallelSubagentsPanelProps {
  taskId: string;
  subagents: readonly TaskSubagentRun[];
  summary?: TaskSubagentSummaryCounts;
  locale?: UiLocale;
  onGetDetail?: (subagentId: string) => Promise<TaskSubagentDetail | null>;
  onCancelSubagent?: (
    subagentId: string,
  ) => Promise<{ ok: boolean; error?: string } | void> | void;
}

function formatElapsedDuration(
  startedAt: string | null | undefined,
  finishedAt: string | null | undefined,
  nowMs: number,
): string {
  if (!startedAt) return "--:--";
  const startMs = Date.parse(startedAt);
  if (Number.isNaN(startMs)) return "--:--";
  const endMs = finishedAt ? Date.parse(finishedAt) : nowMs;
  const elapsedSec = Math.max(0, Math.floor(((Number.isNaN(endMs) ? nowMs : endMs) - startMs) / 1000));
  const mins = Math.floor(elapsedSec / 60);
  const secs = elapsedSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatSubagentStatusLabel(status: TaskSubagentStatus, locale: UiLocale): string {
  switch (status) {
    case "queued":
      return t(locale, "subagentStatus.queued");
    case "running":
      return t(locale, "subagentStatus.running");
    case "completed":
      return t(locale, "subagentStatus.completed");
    case "failed":
      return t(locale, "subagentStatus.failed");
    case "cancelled":
      return t(locale, "subagentStatus.cancelled");
    case "timed_out":
      return t(locale, "subagentStatus.timed_out");
    case "interrupted":
      return t(locale, "subagentStatus.interrupted");
  }
}

function formatProviderLabel(provider: TaskSubagentRun["provider"]): string {
  return formatAgentProviderLabel(provider);
}

function getStatusVisuals(status: TaskSubagentStatus): {
  cardBorder: string;
  badgeClass: string;
} {
  switch (status) {
    case "running":
      return {
        cardBorder:
          "border-indigo-500/40 bg-indigo-500/[0.04] dark:bg-indigo-500/[0.07] shadow-[0_0_0_1px_rgba(99,102,241,0.12)]",
        badgeClass: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300",
      };
    case "queued":
      return {
        cardBorder:
          "border-amber-500/35 bg-amber-500/[0.03] dark:bg-amber-500/[0.05]",
        badgeClass: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
      };
    case "completed":
      return {
        cardBorder:
          "border-emerald-500/30 bg-white dark:bg-zinc-900/80",
        badgeClass: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
      };
    case "failed":
    case "timed_out":
      return {
        cardBorder:
          "border-rose-500/35 bg-rose-500/[0.04] dark:bg-rose-500/[0.06]",
        badgeClass: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
      };
    case "cancelled":
    case "interrupted":
      return {
        cardBorder:
          "border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/60",
        badgeClass: "bg-zinc-200/80 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400",
      };
  }
}

export const ParallelSubagentsPanel: React.FC<ParallelSubagentsPanelProps> = ({
  taskId,
  subagents,
  summary,
  locale = "ja",
  onGetDetail,
  onCancelSubagent,
}) => {
  const [expandedSubagentId, setExpandedSubagentId] = useState<string | null>(null);
  const [detailById, setDetailById] = useState<Record<string, TaskSubagentDetail>>({});
  const [loadingDetailId, setLoadingDetailId] = useState<string | null>(null);
  const [cancellingIds, setCancellingIds] = useState<Record<string, boolean>>({});
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const stats = useMemo<TaskSubagentSummaryCounts>(() => {
    if (summary && summary.total === subagents.length) {
      return summary;
    }
    let queued = 0;
    let running = 0;
    let completed = 0;
    let failed = 0;
    let totalCostUsd = 0;
    let totalTokens = 0;
    for (const s of subagents) {
      if (s.status === "queued") queued += 1;
      else if (s.status === "running") running += 1;
      else if (s.status === "completed") completed += 1;
      else failed += 1;
      if (s.usage) {
        totalCostUsd += s.usage.costUsd || 0;
        totalTokens +=
          (s.usage.inputTokens || 0) +
          (s.usage.cachedInputTokens || 0) +
          (s.usage.outputTokens || 0);
      }
    }
    return {
      total: subagents.length,
      queued,
      running,
      completed,
      failed,
      totalCostUsd,
      totalTokens,
    };
  }, [subagents, summary]);

  // Tick elapsed timers once per second only while at least one subagent is running
  useEffect(() => {
    if (stats.running === 0) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(id);
  }, [stats.running]);

  // Reset expanded selection when switching tasks
  useEffect(() => {
    setExpandedSubagentId(null);
    setDetailById({});
  }, [taskId]);

  // Subscribe to realtime subagent events while a detail drawer is open
  useEffect(() => {
    if (!expandedSubagentId) return;
    if (typeof window === "undefined" || !window.conductor?.onSubagentEvent) return;
    const unsubscribe = window.conductor.onSubagentEvent((event: SubagentRealtimeEvent) => {
      if (event.taskId !== taskId || event.subagentId !== expandedSubagentId) return;
      setDetailById((prev) => {
        const existing = prev[event.subagentId];
        if (!existing) return prev;
        const nextActivities: WorkerActivityEntry[] = event.activity
          ? existing.activities.some((a) => a.id === event.activity!.id)
            ? existing.activities
            : [...existing.activities, event.activity]
          : existing.activities;
        const nextOutput = event.outputDelta
          ? existing.fullOutput + event.outputDelta
          : existing.fullOutput;
        return {
          ...prev,
          [event.subagentId]: {
            ...existing,
            ...event.run,
            fullOutput: nextOutput,
            activities: nextActivities,
          },
        };
      });
    });
    return unsubscribe;
  }, [expandedSubagentId, taskId]);

  const loadDetail = useCallback(
    async (subagentId: string) => {
      const fetcher =
        onGetDetail ??
        (typeof window !== "undefined" && window.conductor?.getSubagentDetail
          ? (id: string) => window.conductor.getSubagentDetail(taskId, id)
          : null);
      if (!fetcher) return;
      setLoadingDetailId(subagentId);
      try {
        const detail = await fetcher(subagentId);
        if (detail) {
          setDetailById((prev) => ({ ...prev, [subagentId]: detail }));
        }
      } catch {
        // fallback to snapshot run summary
      } finally {
        setLoadingDetailId((cur) => (cur === subagentId ? null : cur));
      }
    },
    [onGetDetail, taskId],
  );

  const handleToggleExpand = useCallback(
    (subagentId: string) => {
      if (expandedSubagentId === subagentId) {
        setExpandedSubagentId(null);
        return;
      }
      setExpandedSubagentId(subagentId);
      void loadDetail(subagentId);
    },
    [expandedSubagentId, loadDetail],
  );

  const handleCancel = useCallback(
    async (subagentId: string) => {
      const cancelFn =
        onCancelSubagent ??
        (typeof window !== "undefined" && window.conductor?.cancelSubagent
          ? (id: string) => window.conductor.cancelSubagent(taskId, id)
          : null);
      if (!cancelFn) return;
      setCancellingIds((prev) => ({ ...prev, [subagentId]: true }));
      try {
        await Promise.resolve(cancelFn(subagentId));
      } finally {
        setCancellingIds((prev) => ({ ...prev, [subagentId]: false }));
      }
    },
    [onCancelSubagent, taskId],
  );

  if (subagents.length === 0) return null;

  const expandedRun = expandedSubagentId
    ? subagents.find((s) => s.id === expandedSubagentId) ?? null
    : null;
  const expandedDetail = expandedSubagentId ? detailById[expandedSubagentId] ?? null : null;
  const expandedActivities =
    expandedDetail?.activities ?? expandedRun?.recentActivities ?? [];
  const expandedOutput =
    expandedDetail?.fullOutput || expandedRun?.outputPreview || "";

  return (
    <div
      data-testid="inspector-subagents-panel"
      className="rounded-xl p-3.5 bg-zinc-50/90 dark:bg-zinc-900/70 border border-zinc-200/80 dark:border-zinc-800 space-y-3"
    >
      {/* Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-zinc-600 dark:text-zinc-300">
            <Zap className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
            <span>{t(locale, "inspector.subagentsTitle")}</span>
          </div>
          <span
            data-testid="inspector-subagents-summary"
            className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400 tabular-nums"
          >
            {t(locale, "inspector.subagentsSummaryActive", {
              running: stats.running,
              completed: stats.completed,
              failed: stats.failed,
            })}
            {stats.queued > 0
              ? t(locale, "inspector.subagentsSummaryQueuedSuffix", { queued: stats.queued })
              : ""}
          </span>
        </div>

        {(stats.totalCostUsd > 0 || stats.totalTokens > 0) && (
          <div
            data-testid="inspector-subagents-usage"
            className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10.5px] font-mono bg-zinc-200/70 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 tabular-nums"
          >
            <span>{formatUsdCost(stats.totalCostUsd, { compact: true })}</span>
            <span className="opacity-50">·</span>
            <span>{formatTokenCount(stats.totalTokens)} tok</span>
          </div>
        )}
      </div>

      {/* Subagent Lane Cards Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {subagents.map((sub) => {
          const visuals = getStatusVisuals(sub.status);
          const isExpanded = expandedSubagentId === sub.id;
          const isActive = sub.status === "running" || sub.status === "queued";
          const isCancelling = Boolean(cancellingIds[sub.id]);
          const elapsed = formatElapsedDuration(sub.startedAt, sub.finishedAt, nowMs);
          const subUsageTokens = sub.usage
            ? (sub.usage.inputTokens || 0) +
              (sub.usage.cachedInputTokens || 0) +
              (sub.usage.outputTokens || 0)
            : 0;

          return (
            <div
              key={sub.id}
              data-testid={`subagent-card-${sub.id}`}
              className={`rounded-xl p-3 border transition-all flex flex-col gap-2 ${visuals.cardBorder} ${
                isExpanded ? "ring-2 ring-indigo-500/35" : ""
              }`}
            >
              {/* Card Top Row: Status + Role + ID + Elapsed */}
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <SubagentStatusIcon status={sub.status} />
                  <span className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                    {sub.role}
                  </span>
                  <span
                    className="px-1.5 py-0.5 rounded font-mono text-[9.5px] bg-zinc-200/70 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 shrink-0"
                    title={sub.id}
                  >
                    {sub.id}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="text-[10.5px] font-mono text-zinc-400 tabular-nums">
                    {elapsed}
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[9.5px] font-semibold ${visuals.badgeClass}`}
                  >
                    {formatSubagentStatusLabel(sub.status, locale)}
                  </span>
                </div>
              </div>

              {/* Purpose / Title */}
              <div className="text-[11.5px] text-zinc-700 dark:text-zinc-300 leading-snug line-clamp-2">
                {sub.title}
              </div>

              {/* Provider / Model + Owned Paths / Read-only */}
              <div className="flex flex-wrap items-center gap-1 text-[10px]">
                <span className="px-1.5 py-0.5 rounded bg-zinc-200/70 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 font-medium">
                  {formatProviderLabel(sub.provider)}
                  {sub.model ? ` · ${sub.model}` : ` · ${sub.modelTier}`}
                </span>
                {sub.readOnly ? (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-500/12 text-sky-700 dark:text-sky-300 font-medium">
                    <Eye className="w-2.5 h-2.5" />
                    <span>{t(locale, "inspector.subagentsReadOnly")}</span>
                  </span>
                ) : (
                  sub.ownedPaths.slice(0, 2).map((p) => (
                    <span
                      key={p}
                      title={p}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded font-mono bg-zinc-100 dark:bg-zinc-800/90 text-zinc-600 dark:text-zinc-300 border border-zinc-200/70 dark:border-zinc-700/70 max-w-[160px] truncate"
                    >
                      <FolderLock className="w-2.5 h-2.5 text-zinc-400 shrink-0" />
                      <span className="truncate">{p}</span>
                    </span>
                  ))
                )}
                {!sub.readOnly && sub.ownedPaths.length > 2 && (
                  <span
                    title={sub.ownedPaths.join(", ")}
                    className="px-1.5 py-0.5 rounded font-mono bg-zinc-100 dark:bg-zinc-800 text-zinc-500"
                  >
                    +{sub.ownedPaths.length - 2}
                  </span>
                )}
              </div>

              {/* Progress Step / Changed Files / Usage */}
              <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400 min-w-0">
                <span className="truncate">
                  {sub.status === "completed" && sub.changedFiles.length > 0
                    ? t(locale, "inspector.subagentsChangedFiles", {
                        count: sub.changedFiles.length,
                      })
                    : sub.currentStep ?? ""}
                </span>
                {sub.usage && (sub.usage.costUsd > 0 || subUsageTokens > 0) && (
                  <span className="font-mono text-[10px] shrink-0 tabular-nums">
                    {formatUsdCost(sub.usage.costUsd, {
                      estimated: sub.usage.isEstimated,
                      compact: true,
                    })}
                  </span>
                )}
              </div>

              {/* Violation Warning */}
              {sub.violationPaths && sub.violationPaths.length > 0 && (
                <div
                  data-testid={`subagent-violation-${sub.id}`}
                  className="flex items-start gap-1.5 px-2 py-1 rounded-lg bg-amber-500/12 border border-amber-500/25 text-[10.5px] text-amber-800 dark:text-amber-300"
                >
                  <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5 text-amber-500" />
                  <span className="break-all">
                    {t(locale, "inspector.subagentsViolationWarning", {
                      paths: sub.violationPaths.join(", "),
                    })}
                  </span>
                </div>
              )}

              {/* Error Message */}
              {sub.errorMessage && sub.status !== "completed" && (
                <div className="text-[10.5px] text-rose-600 dark:text-rose-400 line-clamp-2">
                  {sub.errorMessage}
                </div>
              )}

              {/* Card Actions */}
              <div className="flex items-center justify-between gap-2 pt-1 mt-auto border-t border-zinc-200/60 dark:border-zinc-800/80">
                <button
                  type="button"
                  data-testid={`subagent-toggle-log-${sub.id}`}
                  aria-expanded={isExpanded}
                  onClick={() => handleToggleExpand(sub.id)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 dark:text-indigo-300 hover:text-indigo-700 dark:hover:text-indigo-200 cursor-pointer"
                >
                  {isExpanded ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isExpanded
                      ? t(locale, "inspector.subagentsHideLog")
                      : t(locale, "inspector.subagentsViewLog")}
                  </span>
                  {sub.activityCount > 0 && (
                    <span className="px-1.5 py-0.2 rounded-full text-[9.5px] font-mono bg-indigo-500/12 text-indigo-600 dark:text-indigo-300 tabular-nums">
                      {sub.activityCount}
                    </span>
                  )}
                </button>

                {isActive && (
                  <button
                    type="button"
                    disabled={isCancelling}
                    data-testid={`subagent-cancel-${sub.id}`}
                    onClick={() => void handleCancel(sub.id)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10.5px] font-medium bg-rose-500/12 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 disabled:opacity-50 transition-colors cursor-pointer"
                  >
                    {isCancelling ? (
                      <Loader2 className="w-2.5 h-2.5 animate-spin" />
                    ) : (
                      <Square className="w-2.5 h-2.5 fill-current" />
                    )}
                    <span>
                      {isCancelling
                        ? t(locale, "inspector.subagentsStopping")
                        : t(locale, "inspector.subagentsStop")}
                    </span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Expanded Subagent Realtime Log Drawer */}
      {expandedRun && (
        <div
          data-testid="subagent-detail-drawer"
          className="rounded-xl border border-indigo-500/30 bg-white dark:bg-[#12161e] overflow-hidden"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-indigo-500/[0.06] border-b border-indigo-500/20">
            <div className="flex items-center gap-2 min-w-0">
              <Terminal className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
              <span className="text-[12px] font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                {expandedRun.role} —{" "}
                {t(locale, "inspector.subagentsRealtimeLog", {
                  count: expandedActivities.length,
                })}
              </span>
              {loadingDetailId === expandedRun.id && (
                <Loader2 className="w-3 h-3 animate-spin text-indigo-500 shrink-0" />
              )}
            </div>
            <span className="font-mono text-[10px] text-zinc-400">{expandedRun.id}</span>
          </div>

          <div className="p-3 space-y-2.5 max-h-80 overflow-y-auto">
            {expandedRun.changedFiles.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 text-[10.5px]">
                <FileCode2 className="w-3 h-3 text-emerald-500 shrink-0" />
                {expandedRun.changedFiles.map((file) => (
                  <span
                    key={file}
                    className="px-1.5 py-0.5 rounded font-mono bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  >
                    {file}
                  </span>
                ))}
              </div>
            )}

            {expandedDetail?.prompt && (
              <div className="space-y-1">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  {t(locale, "inspector.subagentsPromptLabel")}
                </div>
                <pre className="p-2 rounded-lg bg-zinc-50 dark:bg-zinc-900/80 border border-zinc-200/70 dark:border-zinc-800 text-[11px] font-mono text-zinc-600 dark:text-zinc-300 whitespace-pre-wrap max-h-24 overflow-y-auto">
                  {expandedDetail.prompt}
                </pre>
              </div>
            )}

            {expandedActivities.length > 0 ? (
              <div
                data-testid="subagent-detail-activities"
                className="rounded-lg border border-zinc-200/70 dark:border-zinc-800 divide-y divide-zinc-200/60 dark:divide-zinc-800/80"
              >
                {expandedActivities.map((act, index) => (
                  <div key={act.id} className="px-2.5 py-1.5 text-[11px]">
                    <div className="flex items-center gap-1.5 font-mono text-zinc-700 dark:text-zinc-300">
                      <span className="text-[10px] text-zinc-400 tabular-nums shrink-0">
                        #{index + 1}
                      </span>
                      <span className="truncate font-medium">{act.title}</span>
                    </div>
                    {act.detail && (
                      <pre className="mt-0.5 pl-5 text-[10.5px] font-mono text-zinc-500 dark:text-zinc-400 whitespace-pre-wrap line-clamp-4">
                        {act.detail}
                      </pre>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-[11.5px] text-zinc-400 py-1">
                {t(locale, "inspector.subagentsNoLogs")}
              </div>
            )}

            {expandedOutput.trim() && (
              <div className="space-y-1">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
                  {t(locale, "inspector.subagentsOutputLabel")}
                </div>
                <pre
                  data-testid="subagent-detail-output"
                  className="p-2.5 rounded-lg bg-zinc-50 dark:bg-zinc-900/90 border border-zinc-200/70 dark:border-zinc-800 text-[11px] font-mono text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap max-h-40 overflow-y-auto"
                >
                  {expandedOutput}
                </pre>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

const SubagentStatusIcon: React.FC<{ status: TaskSubagentStatus }> = ({ status }) => {
  switch (status) {
    case "running":
      return <span className="w-2 h-2 rounded-full bg-indigo-500 animate-pulse shrink-0" />;
    case "queued":
      return <Clock className="w-3.5 h-3.5 text-amber-500 shrink-0" />;
    case "completed":
      return <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />;
    case "failed":
    case "timed_out":
      return <XCircle className="w-3.5 h-3.5 text-rose-500 shrink-0" />;
    case "cancelled":
    case "interrupted":
      return <AlertTriangle className="w-3.5 h-3.5 text-zinc-400 shrink-0" />;
  }
};
