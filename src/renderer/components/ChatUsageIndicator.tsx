import React, { useEffect, useId, useRef, useState } from "react";
import { BarChart3, Layers } from "lucide-react";
import { t, type UiLocale } from "../../shared/i18n.js";
import type { AgentProvider, ChatSessionUsageSummary } from "../../shared/types.js";
import {
  formatCacheHitRate,
  formatExactTokenCount,
  formatTokenCount,
  formatUsdCost,
  PROVIDER_LABELS,
} from "../../shared/usage.js";

export interface ChatUsageIndicatorProps {
  usage: ChatSessionUsageSummary;
  locale?: UiLocale;
  onOpenUsage?: () => void;
  /** Initial pinned-open state (used in tests and visual verification). */
  defaultOpen?: boolean;
}

function cacheRateTextClass(rate: number | null): string {
  if (rate === null) return "text-zinc-400 dark:text-zinc-500";
  if (rate >= 50) return "text-emerald-600 dark:text-emerald-400";
  if (rate > 0) return "text-indigo-600 dark:text-indigo-400";
  return "text-zinc-500 dark:text-zinc-400";
}

function providerShortBadge(provider?: AgentProvider): string | null {
  if (!provider) return null;
  return PROVIDER_LABELS[provider] ?? provider;
}

export const ChatUsageIndicator: React.FC<ChatUsageIndicatorProps> = React.memo(({
  usage,
  locale = "ja",
  onOpenUsage,
  defaultOpen = false,
}) => {
  const [pinnedOpen, setPinnedOpen] = useState(defaultOpen);
  const [hoverOpen, setHoverOpen] = useState(false);
  const [focusOpen, setFocusOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const popoverId = useId();

  const isOpen = pinnedOpen || hoverOpen || focusOpen;
  const hasData = usage.measuredTurnCount > 0;
  const compactTotal = hasData ? formatTokenCount(usage.totalTokens) : "—";
  const compactCache = hasData
    ? formatCacheHitRate(usage.cacheHitRate, { compact: true })
    : "—";
  const detailedCache = hasData ? formatCacheHitRate(usage.cacheHitRate) : "—";

  const clearCloseTimer = () => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => clearCloseTimer();
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setPinnedOpen(false);
        setHoverOpen(false);
        setFocusOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPinnedOpen(false);
        setHoverOpen(false);
        setFocusOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [isOpen]);

  const handleMouseEnter = () => {
    clearCloseTimer();
    setHoverOpen(true);
  };

  const handleMouseLeave = () => {
    clearCloseTimer();
    closeTimerRef.current = setTimeout(() => {
      setHoverOpen(false);
    }, 140);
  };

  const handleBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    const nextTarget = e.relatedTarget as Node | null;
    if (nextTarget && wrapperRef.current?.contains(nextTarget)) {
      return;
    }
    setFocusOpen(false);
  };

  const cachedBarPercent =
    usage.totalInputTokens > 0
      ? Math.min(100, Math.max(0, (usage.cachedInputTokens / usage.totalInputTokens) * 100))
      : 0;
  const cacheWriteBarPercent =
    usage.totalInputTokens > 0 && usage.cacheCreationInputTokens > 0
      ? Math.min(
          100 - cachedBarPercent,
          Math.max(0, (usage.cacheCreationInputTokens / usage.totalInputTokens) * 100),
        )
      : 0;

  return (
    <div
      ref={wrapperRef}
      className="relative inline-flex items-center shrink-0"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onBlur={handleBlur}
    >
      <button
        type="button"
        data-testid="chat-usage-indicator-btn"
        aria-expanded={isOpen}
        aria-haspopup="dialog"
        aria-controls={isOpen ? popoverId : undefined}
        aria-label={t(locale, "chatUsage.pillAria")}
        onClick={() => {
          setPinnedOpen((prev) => {
            const next = !prev;
            if (!next) {
              setHoverOpen(false);
              setFocusOpen(false);
            }
            return next;
          });
        }}
        onFocus={() => setFocusOpen(true)}
        className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11px] font-medium tabular-nums transition-colors cursor-pointer whitespace-nowrap shrink-0 border ${
          isOpen
            ? "bg-indigo-500/10 text-zinc-800 dark:text-zinc-100 border-indigo-500/30"
            : hasData
              ? "bg-zinc-200/55 dark:bg-zinc-800/75 text-zinc-600 dark:text-zinc-300 border-transparent hover:bg-zinc-200/85 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100"
              : "bg-transparent text-zinc-400 dark:text-zinc-500 border-transparent hover:bg-zinc-200/50 dark:hover:bg-zinc-800/70 hover:text-zinc-600 dark:hover:text-zinc-300"
        }`}
      >
        {usage.hasLiveUsage ? (
          <span
            data-testid="chat-usage-live-dot"
            aria-hidden="true"
            className="w-1.5 h-1.5 rounded-full bg-indigo-500 animate-pulse shrink-0"
          />
        ) : (
          <Layers className="w-3 h-3 shrink-0 opacity-75" />
        )}
        <span data-testid="chat-usage-total-label">{compactTotal} tok</span>
        <span aria-hidden="true" className="text-zinc-400/80 dark:text-zinc-500">
          ·
        </span>
        <span
          data-testid="chat-usage-cache-label"
          className={hasData ? cacheRateTextClass(usage.cacheHitRate) : undefined}
        >
          Cache {compactCache}
        </span>
      </button>

      {isOpen && (
        <div
          id={popoverId}
          role="dialog"
          aria-label={t(locale, "chatUsage.popoverTitle")}
          data-testid="chat-usage-popover"
          className="absolute right-0 bottom-full mb-2 z-40 w-[min(320px,calc(100vw-32px))] rounded-xl bg-white dark:bg-[#191d26] border border-zinc-200 dark:border-zinc-700/90 shadow-xl text-left overflow-hidden"
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 border-b border-zinc-200/70 dark:border-zinc-800">
            <div className="flex items-center gap-1.5 min-w-0">
              <Layers className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
              <span className="text-[12px] font-semibold text-zinc-800 dark:text-zinc-100 truncate">
                {t(locale, "chatUsage.popoverTitle")}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {usage.hasLiveUsage && (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-indigo-500/12 text-indigo-600 dark:text-indigo-300">
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 animate-pulse" />
                  {t(locale, "chatUsage.liveBadge")}
                </span>
              )}
              {hasData && (
                <span
                  data-testid="chat-usage-turns-badge"
                  className="px-1.5 py-0.5 rounded-md text-[10.5px] font-medium bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 tabular-nums"
                >
                  {t(locale, "chatUsage.turnsCount", { count: usage.measuredTurnCount })}
                </span>
              )}
              {usage.unmeasuredTurnCount > 0 && hasData && (
                <span
                  data-testid="chat-usage-unmeasured-badge"
                  className="px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-amber-500/10 text-amber-700 dark:text-amber-300 tabular-nums"
                >
                  {t(locale, "chatUsage.unmeasuredBadge", { count: usage.unmeasuredTurnCount })}
                </span>
              )}
            </div>
          </div>

          {!hasData ? (
            <div
              data-testid="chat-usage-empty-state"
              className="px-3.5 py-4 text-center space-y-1"
            >
              <div className="text-[13px] font-semibold text-zinc-500 dark:text-zinc-400 tabular-nums">
                {t(locale, "chatUsage.emptyUnmeasured")}
              </div>
              <div className="text-[11px] text-zinc-400 dark:text-zinc-500">
                {usage.totalAssistantTurnCount > 0
                  ? t(locale, "chatUsage.emptyLegacyHint", {
                      count: usage.totalAssistantTurnCount,
                    })
                  : t(locale, "chatUsage.emptyNoTurns")}
              </div>
            </div>
          ) : (
            <div className="p-3.5 space-y-3">
              {/* Cache Hit Rate Highlight */}
              <div className="rounded-lg bg-zinc-50 dark:bg-zinc-900/60 border border-zinc-200/70 dark:border-zinc-800/90 px-3 py-2.5 space-y-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                    {t(locale, "chatUsage.cacheHitRateLabel")}
                  </span>
                  <span
                    data-testid="chat-usage-detail-cache-rate"
                    className={`text-[16px] font-bold tabular-nums leading-none ${cacheRateTextClass(usage.cacheHitRate)}`}
                  >
                    {detailedCache}
                  </span>
                </div>
                <div
                  aria-hidden="true"
                  className="h-1.5 w-full rounded-full bg-zinc-200/90 dark:bg-zinc-800 overflow-hidden flex"
                >
                  {cachedBarPercent > 0 && (
                    <div
                      className="h-full bg-emerald-500 transition-all"
                      style={{ width: `${cachedBarPercent}%` }}
                    />
                  )}
                  {cacheWriteBarPercent > 0 && (
                    <div
                      className="h-full bg-amber-400/90 transition-all"
                      style={{ width: `${cacheWriteBarPercent}%` }}
                    />
                  )}
                </div>
                <div className="flex items-center justify-between text-[10.5px] text-zinc-400 dark:text-zinc-500 tabular-nums">
                  <span>
                    {t(locale, "chatUsage.cachedLabel")} {formatTokenCount(usage.cachedInputTokens)}
                  </span>
                  <span>
                    {t(locale, "chatUsage.inputTotalLabel")} {formatTokenCount(usage.totalInputTokens)}
                  </span>
                </div>
              </div>

              {/* Cumulative Token Breakdown */}
              <div className="space-y-1.5 text-[11.5px] tabular-nums">
                <div
                  className="flex items-center justify-between font-semibold text-zinc-800 dark:text-zinc-100"
                  title={formatExactTokenCount(usage.totalTokens)}
                >
                  <span>{t(locale, "chatUsage.totalLabel")}</span>
                  <span data-testid="chat-usage-detail-total">
                    {formatTokenCount(usage.totalTokens)}
                    <span className="ml-1.5 text-[10.5px] font-normal text-zinc-400">
                      ({formatExactTokenCount(usage.totalTokens)})
                    </span>
                  </span>
                </div>

                <div className="pt-1 border-t border-zinc-100 dark:border-zinc-800/80 space-y-1">
                  <div
                    className="flex items-center justify-between text-zinc-700 dark:text-zinc-200 font-medium"
                    title={formatExactTokenCount(usage.totalInputTokens)}
                  >
                    <span>{t(locale, "chatUsage.inputTotalLabel")}</span>
                    <span data-testid="chat-usage-detail-input">
                      {formatTokenCount(usage.totalInputTokens)}
                    </span>
                  </div>

                  <div
                    className="flex items-center justify-between pl-2.5 text-[11px] text-zinc-500 dark:text-zinc-400"
                    title={formatExactTokenCount(usage.cachedInputTokens)}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                      <span>{t(locale, "chatUsage.cachedLabel")}</span>
                    </span>
                    <span
                      data-testid="chat-usage-detail-cached"
                      className="text-emerald-600 dark:text-emerald-400 font-medium"
                    >
                      {formatTokenCount(usage.cachedInputTokens)}
                    </span>
                  </div>

                  <div
                    className="flex items-center justify-between pl-2.5 text-[11px] text-zinc-500 dark:text-zinc-400"
                    title={formatExactTokenCount(usage.uncachedInputTokens)}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 dark:bg-zinc-500 shrink-0" />
                      <span>{t(locale, "chatUsage.uncachedLabel")}</span>
                    </span>
                    <span data-testid="chat-usage-detail-uncached">
                      {formatTokenCount(usage.uncachedInputTokens)}
                    </span>
                  </div>

                  {usage.cacheCreationInputTokens > 0 && (
                    <div
                      className="flex items-center justify-between pl-5 text-[10.5px] text-zinc-400 dark:text-zinc-500"
                      title={formatExactTokenCount(usage.cacheCreationInputTokens)}
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
                        <span>{t(locale, "chatUsage.cacheWriteLabel")}</span>
                      </span>
                      <span data-testid="chat-usage-detail-cache-write">
                        {formatTokenCount(usage.cacheCreationInputTokens)}
                      </span>
                    </div>
                  )}
                </div>

                <div className="pt-1 border-t border-zinc-100 dark:border-zinc-800/80 space-y-1">
                  <div
                    className="flex items-center justify-between text-zinc-700 dark:text-zinc-200 font-medium"
                    title={formatExactTokenCount(usage.outputTokens)}
                  >
                    <span>{t(locale, "chatUsage.outputLabel")}</span>
                    <span data-testid="chat-usage-detail-output">
                      {formatTokenCount(usage.outputTokens)}
                    </span>
                  </div>

                  {usage.reasoningTokens > 0 && (
                    <div
                      className="flex items-center justify-between pl-2.5 text-[10.5px] text-zinc-400 dark:text-zinc-500"
                      title={formatExactTokenCount(usage.reasoningTokens)}
                    >
                      <span>{t(locale, "chatUsage.reasoningLabel")}</span>
                      <span data-testid="chat-usage-detail-reasoning">
                        {formatTokenCount(usage.reasoningTokens)}
                      </span>
                    </div>
                  )}
                </div>

                {usage.costUsd > 0 && (
                  <div className="pt-1 border-t border-zinc-100 dark:border-zinc-800/80 flex items-center justify-between text-zinc-600 dark:text-zinc-300">
                    <span>{t(locale, "chatUsage.costLabel")}</span>
                    <span data-testid="chat-usage-detail-cost" className="font-medium">
                      {formatUsdCost(usage.costUsd, {
                        estimated: usage.hasEstimatedCost,
                      })}
                    </span>
                  </div>
                )}
              </div>

              {/* Recent Turns Breakdown */}
              {usage.recentTurns.length > 0 && (
                <div className="pt-2 border-t border-zinc-200/70 dark:border-zinc-800 space-y-1.5">
                  <div className="text-[10.5px] font-semibold text-zinc-400 uppercase tracking-wider">
                    {t(locale, "chatUsage.recentTurnsTitle")}
                  </div>
                  <div
                    data-testid="chat-usage-recent-turns"
                    className="max-h-[136px] overflow-y-auto space-y-1 pr-0.5"
                  >
                    {usage.recentTurns.map((turn) => {
                      const provLabel = providerShortBadge(turn.provider);
                      const turnTitle = `In ${formatExactTokenCount(turn.totalInputTokens)} (Cached ${formatExactTokenCount(turn.cachedInputTokens)} / Uncached ${formatExactTokenCount(turn.uncachedInputTokens)}) · Out ${formatExactTokenCount(turn.outputTokens)}`;
                      return (
                        <div
                          key={turn.messageId}
                          data-testid={`chat-usage-turn-${turn.turnIndex}`}
                          title={turnTitle}
                          className="flex items-center justify-between gap-2 px-2 py-1 rounded-md bg-zinc-50/90 dark:bg-zinc-900/50 text-[11px] tabular-nums"
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="font-mono text-[10px] font-semibold text-zinc-400 shrink-0">
                              {t(locale, "chatUsage.turnNumber", { num: turn.turnIndex })}
                            </span>
                            {turn.isLive && (
                              <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 animate-pulse shrink-0" />
                            )}
                            <span className="truncate text-zinc-600 dark:text-zinc-300">
                              {turn.model ?? provLabel ?? "—"}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="text-zinc-700 dark:text-zinc-200 font-medium">
                              {formatTokenCount(turn.totalTokens)}
                            </span>
                            <span className="text-zinc-300 dark:text-zinc-600">·</span>
                            <span className={`font-medium ${cacheRateTextClass(turn.cacheHitRate)}`}>
                              {formatCacheHitRate(turn.cacheHitRate, { compact: true })}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {onOpenUsage && (
            <div className="px-3 py-2 border-t border-zinc-200/70 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/40">
              <button
                type="button"
                data-testid="chat-usage-open-full-btn"
                onClick={() => {
                  setPinnedOpen(false);
                  setHoverOpen(false);
                  setFocusOpen(false);
                  onOpenUsage();
                }}
                className="w-full inline-flex items-center justify-center gap-1.5 px-2 py-1 rounded-lg text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:bg-indigo-500/10 transition-colors cursor-pointer"
              >
                <BarChart3 className="w-3 h-3" />
                <span>{t(locale, "chatUsage.openFullUsage")}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
});
