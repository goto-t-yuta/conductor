import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  Square,
  Wrench,
  XCircle,
} from "lucide-react";
import type {
  AgentProvider,
  AgentTask,
  ApplyReviewFixesOptions,
  ReviewExecutionMode,
  ReviewFinding,
  ReviewFindingSeverity,
  RunTaskReviewOptions,
  TaskReviewRound,
} from "../../../shared/types.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import { formatAgentProviderLabel } from "../../../shared/provider-labels.js";
import { formatUsdCost } from "../../../shared/usage.js";

export interface InspectorReviewSectionProps {
  task: AgentTask;
  locale: UiLocale;
  canRunReview: boolean;
  onRunReview?: (options?: RunTaskReviewOptions) => Promise<{ ok: boolean; error?: string } | void> | void;
  onCancelReview?: () => Promise<{ ok: boolean; error?: string } | void> | void;
  onApplyReviewFixes?: (
    options?: ApplyReviewFixesOptions,
  ) => Promise<{ ok: boolean; error?: string } | void> | void;
  onDismissFinding?: (
    findingId: string,
    reason?: string,
  ) => Promise<{ ok: boolean; error?: string } | void> | void;
  onOpenCodeFile?: (filePath: string, line?: number | null, endLine?: number | null) => void;
  onOverrideLand?: () => void;
  showOverrideLand?: boolean;
}

type FindingFilter = "all" | ReviewFindingSeverity;

function formatDurationSeconds(startedAt?: string | null, finishedAt?: string | null): string | null {
  if (!startedAt || !finishedAt) return null;
  const s = Date.parse(startedAt);
  const e = Date.parse(finishedAt);
  if (Number.isNaN(s) || Number.isNaN(e) || e < s) return null;
  const sec = Math.round((e - s) / 1000);
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${mins}m${rem}s`;
}

function resolveFileAbsolutePath(task: AgentTask, relFile: string): string {
  const base = (task.worktreePath?.trim() || task.projectPath?.trim() || "").replace(/\/+$/, "");
  if (!base || relFile.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(relFile)) {
    return relFile;
  }
  return `${base}/${relFile.replace(/^\/+/, "")}`;
}

export const InspectorReviewSection: React.FC<InspectorReviewSectionProps> = React.memo(
  function InspectorReviewSection({
    task,
    locale,
    canRunReview,
    onRunReview,
    onCancelReview,
    onApplyReviewFixes,
    onDismissFinding,
    onOpenCodeFile,
    onOverrideLand,
    showOverrideLand = false,
  }) {
    const summary = task.reviewSummary ?? null;
    const rounds = task.reviewRounds ?? [];
    const [selectedRoundNum, setSelectedRoundNum] = useState<number | null>(null);
    const [filter, setFilter] = useState<FindingFilter>("all");
    const [expandedFindingIds, setExpandedFindingIds] = useState<Record<string, boolean>>({});
    const [showRunOptions, setShowRunOptions] = useState(false);
    const [overrideProvider, setOverrideProvider] = useState<AgentProvider | "">("");
    const [overrideMode, setOverrideMode] = useState<ReviewExecutionMode>("auto");
    const [focusText, setFocusText] = useState("");
    const [busyAction, setBusyAction] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);

    const activeRound: TaskReviewRound | null = useMemo(() => {
      if (rounds.length === 0) return null;
      if (selectedRoundNum !== null) {
        const matched = rounds.find((r) => r.round === selectedRoundNum);
        if (matched) return matched;
      }
      return rounds[rounds.length - 1];
    }, [rounds, selectedRoundNum]);

    const isReviewRunning = summary?.status === "running";
    const isFixing = summary?.status === "fixing";
    const findings = activeRound?.findings ?? [];

    const filteredFindings = useMemo(() => {
      if (filter === "all") return findings;
      return findings.filter((f) => f.severity === filter);
    }, [findings, filter]);

    const filterCounts = useMemo(() => {
      let blocker = 0;
      let warning = 0;
      let nit = 0;
      for (const f of findings) {
        if (f.severity === "blocker") blocker += 1;
        else if (f.severity === "warning") warning += 1;
        else nit += 1;
      }
      return { all: findings.length, blocker, warning, nit };
    }, [findings]);

    const activeBlockerCount = useMemo(
      () => findings.filter((f) => f.severity === "blocker" && !f.dismissed).length,
      [findings],
    );

    const toggleExpanded = (id: string) => {
      setExpandedFindingIds((prev) => ({ ...prev, [id]: !prev[id] }));
    };

    const handleTriggerReview = async () => {
      if (!onRunReview) return;
      setBusyAction("run");
      setActionError(null);
      try {
        const res = await onRunReview({
          ...(overrideProvider ? { provider: overrideProvider } : {}),
          mode: overrideMode,
          ...(focusText.trim() ? { focus: focusText.trim() } : {}),
        });
        if (res && !res.ok && res.error) {
          setActionError(res.error);
        } else {
          setShowRunOptions(false);
          setSelectedRoundNum(null);
        }
      } finally {
        setBusyAction(null);
      }
    };

    const handleCancel = async () => {
      if (!onCancelReview) return;
      setBusyAction("cancel");
      setActionError(null);
      try {
        await onCancelReview();
      } finally {
        setBusyAction(null);
      }
    };

    const handleApplyFixes = async (findingIds?: string[]) => {
      if (!onApplyReviewFixes) return;
      const key = findingIds ? `fix:${findingIds.join(",")}` : "fix:all";
      setBusyAction(key);
      setActionError(null);
      try {
        const res = await onApplyReviewFixes({ findingIds });
        if (res && !res.ok && res.error) {
          setActionError(res.error);
        }
      } finally {
        setBusyAction(null);
      }
    };

    const handleDismiss = async (findingId: string) => {
      if (!onDismissFinding) return;
      setBusyAction(`dismiss:${findingId}`);
      setActionError(null);
      try {
        const res = await onDismissFinding(findingId);
        if (res && !res.ok && res.error) {
          setActionError(res.error);
        }
      } finally {
        setBusyAction(null);
      }
    };

    const durationLabel = formatDurationSeconds(activeRound?.startedAt, activeRound?.finishedAt);
    const receipt = activeRound?.verificationReceipt ?? null;
    const tamperingSignals = receipt?.tamperingSignals ?? [];

    return (
      <div
        data-testid="inspector-review-section"
        className="rounded-xl p-3.5 bg-zinc-50 dark:bg-zinc-900/70 border border-zinc-200/80 dark:border-zinc-800 space-y-3"
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <Search className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
            <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-600 dark:text-zinc-300">
              {t(locale, "review.sectionTitle")}
            </span>

            {/* Status / Verdict Pill */}
            {isReviewRunning ? (
              <span
                data-testid="review-status-pill"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
              >
                <Loader2 className="w-2.5 h-2.5 animate-spin" />
                {t(locale, "review.badgeRunning", { round: summary?.latestRound ?? 1 })}
              </span>
            ) : isFixing ? (
              <span
                data-testid="review-status-pill"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300"
              >
                <Wrench className="w-2.5 h-2.5" />
                {t(locale, "review.badgeFixing", {
                  used: summary?.fixIterationsUsed ?? 1,
                  max: summary?.maxFixIterations ?? 2,
                })}
              </span>
            ) : summary?.status === "approved" ? (
              <span
                data-testid="review-status-pill"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
              >
                <CheckCircle2 className="w-2.5 h-2.5" />
                {t(locale, "review.badgeApproved")}
              </span>
            ) : summary?.status === "escalated" || summary?.status === "changes_requested" ? (
              <span
                data-testid="review-status-pill"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-rose-500/15 text-rose-700 dark:text-rose-300"
              >
                <AlertTriangle className="w-2.5 h-2.5" />
                {t(
                  locale,
                  task.landStatus === "landed" ||
                    task.landStatus === "pushed" ||
                    task.landStatus === "pr_created"
                    ? "review.badgeChangesRequested"
                    : "review.badgeBlockers",
                  { count: summary.activeBlockerCount },
                )}
              </span>
            ) : summary?.status === "error" ? (
              <span
                data-testid="review-status-pill"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold bg-rose-500/15 text-rose-700 dark:text-rose-300"
              >
                <XCircle className="w-2.5 h-2.5" />
                {t(locale, "review.badgeError")}
              </span>
            ) : summary?.status === "skipped" ? (
              <span
                data-testid="review-status-pill"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-zinc-200/80 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400"
              >
                {t(locale, "review.badgeSkipped")}
              </span>
            ) : (
              <span
                data-testid="review-status-pill"
                className="px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-zinc-200/70 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400"
              >
                {t(locale, "review.notRunYet")}
              </span>
            )}

            {/* Reviewer model & execution metadata */}
            {activeRound && (
              <span className="inline-flex items-center gap-1 text-[10.5px] text-zinc-500 dark:text-zinc-400 font-mono">
                <span>
                  {formatAgentProviderLabel(activeRound.provider)}
                  {activeRound.model ? ` · ${activeRound.model}` : ""}
                </span>
                {activeRound.crossModel && (
                  <span className="px-1 py-0.2 rounded bg-violet-500/15 text-violet-700 dark:text-violet-300 font-sans font-semibold text-[9.5px]">
                    {t(locale, "review.crossModelBadge")}
                  </span>
                )}
                <span className="px-1 py-0.2 rounded bg-zinc-200/70 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 text-[9.5px]">
                  {activeRound.executionMode}
                </span>
                {receipt && (
                  <span
                    data-testid="review-gate-badge"
                    className={`px-1 py-0.2 rounded text-[9.5px] font-sans font-semibold ${
                      receipt.passed
                        ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300"
                        : "bg-rose-500/12 text-rose-700 dark:text-rose-300"
                    }`}
                  >
                    {receipt.passed ? t(locale, "review.gatePass") : t(locale, "review.gateFail")}
                    {receipt.cacheHit ? ` (${t(locale, "review.gateCached")})` : ""}
                  </span>
                )}
                {durationLabel && <span>· {durationLabel}</span>}
                {activeRound.usage && activeRound.usage.costUsd > 0 && (
                  <span>
                    ·{" "}
                    {formatUsdCost(activeRound.usage.costUsd, {
                      estimated: activeRound.usage.isEstimated,
                      compact: true,
                    })}
                  </span>
                )}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {rounds.length > 1 && (
              <select
                data-testid="review-round-select"
                aria-label="Review round"
                value={activeRound?.round ?? ""}
                onChange={(e) => setSelectedRoundNum(Number(e.target.value))}
                className="text-[11px] font-mono rounded-md px-1.5 py-0.5 bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 cursor-pointer"
              >
                {rounds.map((r) => (
                  <option key={r.round} value={r.round}>
                    R{r.round}/{rounds.length}
                  </option>
                ))}
              </select>
            )}

            {isReviewRunning ? (
              onCancelReview && (
                <button
                  type="button"
                  data-testid="review-cancel-btn"
                  disabled={busyAction !== null}
                  onClick={() => void handleCancel()}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-rose-500/15 text-rose-600 dark:text-rose-300 hover:bg-rose-500/25 cursor-pointer"
                >
                  <Square className="w-2.5 h-2.5 fill-current" />
                  <span>{t(locale, "review.cancelBtn")}</span>
                </button>
              )
            ) : (
              onRunReview && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    data-testid="review-run-btn"
                    disabled={!canRunReview || busyAction !== null}
                    onClick={() => void handleTriggerReview()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 hover:bg-indigo-500/20 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <RefreshCw className={`w-3 h-3 ${busyAction === "run" ? "animate-spin" : ""}`} />
                    <span>
                      {rounds.length > 0 ? t(locale, "review.rerunBtn") : t(locale, "review.runBtn")}
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid="review-options-toggle"
                    aria-expanded={showRunOptions}
                    onClick={() => setShowRunOptions((v) => !v)}
                    className="p-1 rounded-lg text-zinc-500 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 cursor-pointer"
                  >
                    <ChevronDown
                      className={`w-3.5 h-3.5 transition-transform ${showRunOptions ? "rotate-180" : ""}`}
                    />
                  </button>
                </div>
              )
            )}
          </div>
        </div>

        {/* Optional quick run overrides */}
        {showRunOptions && !isReviewRunning && (
          <div
            data-testid="review-run-options"
            className="flex flex-wrap items-center gap-2 p-2.5 rounded-lg bg-white dark:bg-zinc-950/60 border border-zinc-200/80 dark:border-zinc-800 text-[11.5px]"
          >
            <select
              aria-label="Provider override"
              value={overrideProvider}
              onChange={(e) => setOverrideProvider(e.target.value as AgentProvider | "")}
              className="rounded-md px-2 py-1 bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700"
            >
              <option value="">Auto</option>
              <option value="claude">Claude</option>
              <option value="codex">Codex</option>
              <option value="agy">AGY</option>
            </select>
            <select
              aria-label="Mode override"
              value={overrideMode}
              onChange={(e) => setOverrideMode(e.target.value as ReviewExecutionMode)}
              className="rounded-md px-2 py-1 bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700"
            >
              <option value="auto">auto</option>
              <option value="verify_only">verify-only</option>
              <option value="read_only">read-only</option>
            </select>
            <input
              type="text"
              value={focusText}
              onChange={(e) => setFocusText(e.target.value)}
              placeholder="Focus (e.g. security, edge cases)"
              className="flex-1 min-w-[160px] rounded-md px-2 py-1 bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500/60"
            />
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            className="px-2.5 py-1.5 rounded-lg bg-rose-500/10 border border-rose-500/25 text-[11.5px] text-rose-700 dark:text-rose-300"
          >
            {actionError}
          </div>
        )}

        {/* Violation & Test-Tampering alerts */}
        {activeRound?.violationPaths && activeRound.violationPaths.length > 0 && (
          <div
            data-testid="review-violation-alert"
            className="flex items-start gap-1.5 px-2.5 py-1.5 rounded-lg bg-rose-500/12 border border-rose-500/30 text-[11.5px] text-rose-700 dark:text-rose-300"
          >
            <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>
              {t(locale, "review.violationAlert", {
                paths: activeRound.violationPaths.join(", "),
              })}
            </span>
          </div>
        )}

        {tamperingSignals.length > 0 && (
          <div
            data-testid="review-tampering-alert"
            className="flex items-start gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-500/12 border border-amber-500/30 text-[11.5px] text-amber-800 dark:text-amber-200"
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="font-semibold">
                {t(locale, "review.tamperingAlert", { count: tamperingSignals.length })}
              </div>
              {tamperingSignals.map((s, idx) => (
                <div key={`${s.file}-${idx}`} className="text-[11px] font-mono">
                  [{s.kind}] {s.file}: {s.detail}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Summary / Error message */}
        {activeRound?.errorMessage && (
          <div className="text-[12px] text-rose-600 dark:text-rose-400">
            {activeRound.errorMessage}
          </div>
        )}
        {activeRound?.summary && (
          <p className="text-[12px] text-zinc-700 dark:text-zinc-300 leading-relaxed">
            {activeRound.summary}
          </p>
        )}

        {/* Bulk actions for active blockers */}
        {activeBlockerCount > 0 && !isReviewRunning && (
          <div className="flex flex-wrap items-center gap-2">
            {onApplyReviewFixes && (
              <button
                type="button"
                data-testid="review-fix-all-blockers-btn"
                disabled={busyAction !== null}
                onClick={() => void handleApplyFixes()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-semibold bg-amber-500/15 text-amber-800 dark:text-amber-200 border border-amber-500/35 hover:bg-amber-500/25 cursor-pointer"
              >
                <Wrench className="w-3 h-3" />
                <span>{t(locale, "review.fixAllBlockersBtn")}</span>
              </button>
            )}
            {showOverrideLand && onOverrideLand && (
              <button
                type="button"
                data-testid="review-override-land-btn"
                onClick={onOverrideLand}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11.5px] font-medium bg-zinc-200/80 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-300/80 dark:hover:bg-zinc-700 cursor-pointer"
              >
                <span>{t(locale, "review.overrideLandBtn")}</span>
              </button>
            )}
          </div>
        )}

        {/* Findings Filter & List */}
        {activeRound && activeRound.status === "completed" && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(["all", "blocker", "warning", "nit"] as const).map((key) => {
                const active = filter === key;
                const label =
                  key === "all"
                    ? t(locale, "review.filterAll", { count: filterCounts.all })
                    : key === "blocker"
                      ? t(locale, "review.filterBlocker", { count: filterCounts.blocker })
                      : key === "warning"
                        ? t(locale, "review.filterWarning", { count: filterCounts.warning })
                        : t(locale, "review.filterNit", { count: filterCounts.nit });
                return (
                  <button
                    key={key}
                    type="button"
                    data-testid={`review-filter-${key}`}
                    onClick={() => setFilter(key)}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                      active
                        ? "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/35"
                        : "bg-zinc-200/60 dark:bg-zinc-800/70 text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {filteredFindings.length === 0 ? (
              <div className="text-[11.5px] text-zinc-400 py-1">
                {t(locale, "review.noFindings")}
              </div>
            ) : (
              <div className="space-y-2">
                {filteredFindings.map((finding) => (
                  <FindingCard
                    key={finding.id}
                    task={task}
                    finding={finding}
                    locale={locale}
                    expanded={Boolean(expandedFindingIds[finding.id])}
                    busy={busyAction !== null}
                    onToggleExpanded={() => toggleExpanded(finding.id)}
                    onOpenCodeFile={onOpenCodeFile}
                    onApplyFix={
                      onApplyReviewFixes ? () => void handleApplyFixes([finding.id]) : undefined
                    }
                    onDismiss={onDismissFinding ? () => void handleDismiss(finding.id) : undefined}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    );
  },
);

const FindingCard: React.FC<{
  task: AgentTask;
  finding: ReviewFinding;
  locale: UiLocale;
  expanded: boolean;
  busy: boolean;
  onToggleExpanded: () => void;
  onOpenCodeFile?: (filePath: string, line?: number | null, endLine?: number | null) => void;
  onApplyFix?: () => void;
  onDismiss?: () => void;
}> = ({
  task,
  finding,
  locale,
  expanded,
  busy,
  onToggleExpanded,
  onOpenCodeFile,
  onApplyFix,
  onDismiss,
}) => {
  const sevStyle =
    finding.severity === "blocker"
      ? "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30"
      : finding.severity === "warning"
        ? "bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30"
        : "bg-zinc-200/80 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 border-zinc-300/70 dark:border-zinc-700";

  const locLabel = finding.startLine
    ? finding.endLine && finding.endLine !== finding.startLine
      ? `${finding.file}:${finding.startLine}-${finding.endLine}`
      : `${finding.file}:${finding.startLine}`
    : finding.file;

  return (
    <div
      data-testid={`review-finding-${finding.id}`}
      className={`rounded-lg p-2.5 border text-[12px] space-y-1.5 ${
        finding.dismissed
          ? "opacity-60 bg-zinc-100/70 dark:bg-zinc-900/40 border-zinc-200/70 dark:border-zinc-800"
          : "bg-white dark:bg-[#191d26] border-zinc-200/90 dark:border-zinc-800"
      }`}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <span className={`px-1.5 py-0.25 rounded text-[10px] font-bold uppercase border ${sevStyle}`}>
          {finding.severity}
        </span>
        <span className="px-1.5 py-0.25 rounded text-[10px] font-medium bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">
          {finding.category}
        </span>
        <span className="text-[10px] text-zinc-400 font-mono">{finding.confidence}</span>
        {finding.verifiedByExecution && (
          <span
            data-testid={`finding-verified-${finding.id}`}
            className="inline-flex items-center gap-0.5 px-1.5 py-0.25 rounded text-[10px] font-semibold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
          >
            <CheckCircle2 className="w-2.5 h-2.5" />
            {t(locale, "review.verifiedBadge")}
          </span>
        )}
        {finding.downgradedFromBlocker && (
          <span className="px-1.5 py-0.25 rounded text-[10px] bg-zinc-200/70 dark:bg-zinc-800 text-zinc-500">
            {t(locale, "review.downgradedBadge")}
          </span>
        )}
        {finding.dismissed && (
          <span className="px-1.5 py-0.25 rounded text-[10px] font-semibold bg-zinc-200 dark:bg-zinc-700 text-zinc-600 dark:text-zinc-300">
            {t(locale, "review.dismissedLabel")}
          </span>
        )}
      </div>

      <div className="font-semibold text-zinc-900 dark:text-zinc-100 leading-snug">
        {finding.title}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          data-testid={`finding-open-code-${finding.id}`}
          onClick={() =>
            onOpenCodeFile?.(
              resolveFileAbsolutePath(task, finding.file),
              finding.startLine,
              finding.endLine,
            )
          }
          className="inline-flex items-center gap-1 font-mono text-[11px] text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer truncate max-w-full"
        >
          <span className="truncate">{locLabel}</span>
          <ExternalLink className="w-3 h-3 shrink-0" />
        </button>

        <button
          type="button"
          onClick={onToggleExpanded}
          aria-expanded={expanded}
          className="inline-flex items-center gap-0.5 text-[11px] text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 cursor-pointer shrink-0"
        >
          {expanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
          <span>{finding.id}</span>
        </button>
      </div>

      {expanded && (
        <div className="pt-1.5 mt-1 border-t border-zinc-200/70 dark:border-zinc-800 space-y-1.5 text-[11.5px] text-zinc-600 dark:text-zinc-300">
          <p className="leading-relaxed">{finding.description}</p>
          <div className="p-2 rounded bg-zinc-100/80 dark:bg-zinc-900 font-mono text-[11px] whitespace-pre-wrap break-words">
            {finding.evidence}
          </div>
          {finding.reproCommand && (
            <div className="font-mono text-[11px] text-zinc-500">
              $ {finding.reproCommand}
            </div>
          )}
          {finding.suggestedFix && (
            <div className="p-2 rounded bg-emerald-500/8 border border-emerald-500/20 text-emerald-900 dark:text-emerald-200 whitespace-pre-wrap">
              {finding.suggestedFix}
            </div>
          )}
          {finding.ruleRef && (
            <div className="text-[10.5px] font-mono text-zinc-400">Rule: {finding.ruleRef}</div>
          )}
        </div>
      )}

      {!finding.dismissed && (onApplyFix || onDismiss) && (
        <div className="flex items-center justify-end gap-1.5 pt-1">
          {onApplyFix && (
            <button
              type="button"
              data-testid={`finding-fix-${finding.id}`}
              disabled={busy}
              onClick={onApplyFix}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/20 cursor-pointer"
            >
              <Wrench className="w-2.5 h-2.5" />
              <span>{t(locale, "review.fixSingleBtn")}</span>
            </button>
          )}
          {onDismiss && (
            <button
              type="button"
              data-testid={`finding-dismiss-${finding.id}`}
              disabled={busy}
              onClick={onDismiss}
              className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700 cursor-pointer"
            >
              {t(locale, "review.dismissBtn")}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
