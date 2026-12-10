import React, { useEffect, useMemo, useState } from "react";
import { ChevronRight, ListChecks, Loader2 } from "lucide-react";
import type { WorkerProgressEntry } from "../../../shared/types.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import type { MarkdownImageCache } from "../../lib/markdown-image-cache.js";
import type { MarkdownVideoCache } from "../../lib/markdown-video-cache.js";
import type { OpenLinkContextMenuRequest } from "../LinkContextMenu.js";
import { MarkdownView, type MarkdownOpenedImage } from "../MarkdownView.js";

export const INITIAL_VISIBLE_PROGRESS_LOG_ITEMS = 15;
export const PROGRESS_LOG_PAGE_SIZE = 15;

function formatProgressTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

interface ProgressLogItemProps {
  entry: WorkerProgressEntry;
  displayIndex: number;
  variant: "live" | "history";
  locale: UiLocale;
  baseFilePath?: string;
  imageCache?: MarkdownImageCache;
  videoCache?: MarkdownVideoCache;
  onOpenUrl: (url: string) => void;
  onOpenUrlNewTab: (url: string) => void;
  onLinkContextMenu?: (request: OpenLinkContextMenuRequest) => void;
  onOpenMarkdownFile?: (target: string, baseFilePath?: string) => void;
  onOpenCodeFile?: (filePath: string) => void;
  onOpenImage?: (image: MarkdownOpenedImage) => void;
}

const ProgressLogItem: React.FC<ProgressLogItemProps> = React.memo(function ProgressLogItem({
  entry,
  displayIndex,
  variant,
  locale,
  baseFilePath,
  imageCache,
  videoCache,
  onOpenUrl,
  onOpenUrlNewTab,
  onLinkContextMenu,
  onOpenMarkdownFile,
  onOpenCodeFile,
  onOpenImage,
}) {
  return (
    <div
      data-testid="inspector-progress-log-item"
      className={
        variant === "live"
          ? "px-3.5 py-2.5 text-[12.5px] text-zinc-700 dark:text-zinc-300 space-y-1"
          : "px-3.5 py-2.5 bg-white/60 dark:bg-zinc-950/30 space-y-1 text-[12.5px]"
      }
    >
      <div className="flex items-center gap-2 text-[10.5px] font-mono text-zinc-400 tabular-nums">
        <span>#{displayIndex}</span>
        {entry.timestamp && <span>{formatProgressTime(entry.timestamp)}</span>}
      </div>
      <MarkdownView
        content={entry.text}
        locale={locale}
        baseFilePath={baseFilePath}
        imageCache={imageCache}
        videoCache={videoCache}
        onOpenUrl={onOpenUrl}
        onOpenUrlNewTab={onOpenUrlNewTab}
        onLinkContextMenu={onLinkContextMenu}
        onOpenMarkdownFile={onOpenMarkdownFile}
        onOpenCodeFile={onOpenCodeFile}
        onOpenImage={onOpenImage}
      />
    </div>
  );
});

export interface InspectorOutputSectionProps {
  taskId: string;
  isRunning: boolean;
  currentStep: string | null | undefined;
  finalReportText: string;
  liveProgressText: string;
  progressMessages: readonly WorkerProgressEntry[];
  isHydratingDetails?: boolean;
  defaultProgressLogExpanded?: boolean;
  locale: UiLocale;
  baseFilePath?: string;
  imageCache?: MarkdownImageCache;
  videoCache?: MarkdownVideoCache;
  onOpenUrl: (url: string) => void;
  onOpenUrlNewTab: (url: string) => void;
  onLinkContextMenu?: (request: OpenLinkContextMenuRequest) => void;
  onOpenMarkdownFile?: (target: string, baseFilePath?: string) => void;
  onOpenCodeFile?: (filePath: string) => void;
  onOpenImage?: (image: MarkdownOpenedImage) => void;
}

export const InspectorOutputSection: React.FC<InspectorOutputSectionProps> = React.memo(
  function InspectorOutputSection({
    taskId,
    isRunning,
    currentStep,
    finalReportText,
    liveProgressText,
    progressMessages,
    isHydratingDetails = false,
    defaultProgressLogExpanded,
    locale,
    baseFilePath,
    imageCache,
    videoCache,
    onOpenUrl,
    onOpenUrlNewTab,
    onLinkContextMenu,
    onOpenMarkdownFile,
    onOpenCodeFile,
    onOpenImage,
  }) {
    const hasFinalReport = finalReportText.trim().length > 0;
    const hasLiveProgressText = liveProgressText.trim().length > 0;
    const computedDefaultProgressExpanded =
      defaultProgressLogExpanded ?? (!hasFinalReport && progressMessages.length > 0);
    const [isProgressLogExpanded, setIsProgressLogExpanded] = useState(
      computedDefaultProgressExpanded,
    );
    const [progressVisibleLimit, setProgressVisibleLimit] = useState<number>(
      INITIAL_VISIBLE_PROGRESS_LOG_ITEMS,
    );

    useEffect(() => {
      setIsProgressLogExpanded(computedDefaultProgressExpanded);
    }, [taskId, computedDefaultProgressExpanded]);

    useEffect(() => {
      setProgressVisibleLimit(INITIAL_VISIBLE_PROGRESS_LOG_ITEMS);
    }, [taskId]);

    const liveProgressWindow = useMemo(() => {
      if (!isRunning || progressMessages.length === 0) {
        return { items: [] as WorkerProgressEntry[], startOffset: 0, remainingCount: 0 };
      }
      const startOffset = Math.max(0, progressMessages.length - progressVisibleLimit);
      return {
        items: progressMessages.slice(startOffset),
        startOffset,
        remainingCount: startOffset,
      };
    }, [isRunning, progressMessages, progressVisibleLimit]);

    const historyProgressWindow = useMemo(() => {
      if (isRunning || !isProgressLogExpanded || progressMessages.length === 0) {
        return { items: [] as WorkerProgressEntry[], remainingCount: 0 };
      }
      const items = progressMessages.slice(0, progressVisibleLimit);
      return {
        items,
        remainingCount: Math.max(0, progressMessages.length - items.length),
      };
    }, [isRunning, isProgressLogExpanded, progressMessages, progressVisibleLimit]);

    return (
      <>
        {isRunning && (progressMessages.length > 0 || hasLiveProgressText || currentStep) && (
          <div data-testid="inspector-live-progress" className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-indigo-500 dark:text-indigo-400">
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                <span>{t(locale, "inspector.liveProgress")}</span>
              </div>
              {currentStep && (
                <span
                  data-testid="inspector-live-current-step"
                  className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-indigo-500/10 text-indigo-600 dark:text-indigo-300 border border-indigo-500/20 truncate max-w-[65%]"
                  title={currentStep}
                >
                  {currentStep}
                </span>
              )}
            </div>

            {progressMessages.length > 0 && (
              <div
                data-testid="inspector-live-progress-history"
                className="rounded-xl border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 divide-y divide-zinc-200/60 dark:divide-zinc-800/70 max-h-60 overflow-y-auto"
              >
                {liveProgressWindow.remainingCount > 0 && (
                  <div
                    data-testid="inspector-progress-log-pagination"
                    className="flex items-center gap-1.5 px-3 py-2 bg-zinc-100/70 dark:bg-zinc-900/80"
                  >
                    <button
                      type="button"
                      data-testid="inspector-progress-log-load-more"
                      onClick={() =>
                        setProgressVisibleLimit((prev) => prev + PROGRESS_LOG_PAGE_SIZE)
                      }
                      className="flex-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-zinc-200/70 dark:bg-zinc-800/80 hover:bg-zinc-200 dark:hover:bg-zinc-700/80 text-zinc-700 dark:text-zinc-300 transition-colors cursor-pointer"
                    >
                      {t(locale, "inspector.loadMoreEntries", {
                        count: liveProgressWindow.remainingCount,
                      })}
                    </button>
                    {liveProgressWindow.remainingCount > PROGRESS_LOG_PAGE_SIZE && (
                      <button
                        type="button"
                        data-testid="inspector-progress-log-show-all"
                        onClick={() => setProgressVisibleLimit(progressMessages.length)}
                        className="px-2 py-1 rounded-md text-[10.5px] font-medium text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-zinc-800/70 transition-colors cursor-pointer shrink-0"
                      >
                        {t(locale, "inspector.showAllEntries")}
                      </button>
                    )}
                  </div>
                )}
                {liveProgressWindow.items.map((entry, idx) => (
                  <ProgressLogItem
                    key={entry.id}
                    entry={entry}
                    displayIndex={liveProgressWindow.startOffset + idx + 1}
                    variant="live"
                    locale={locale}
                    baseFilePath={baseFilePath}
                    imageCache={imageCache}
                    videoCache={videoCache}
                    onOpenUrl={onOpenUrl}
                    onOpenUrlNewTab={onOpenUrlNewTab}
                    onLinkContextMenu={onLinkContextMenu}
                    onOpenMarkdownFile={onOpenMarkdownFile}
                    onOpenCodeFile={onOpenCodeFile}
                    onOpenImage={onOpenImage}
                  />
                ))}
              </div>
            )}

            {hasLiveProgressText && (
              <div
                data-testid="inspector-live-output"
                className="p-3.5 rounded-xl bg-indigo-500/[0.04] dark:bg-indigo-500/[0.07] border border-indigo-500/25 space-y-1.5"
              >
                <div className="flex items-center gap-1.5 text-[10.5px] font-semibold text-indigo-600 dark:text-indigo-300">
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 animate-pulse" />
                  <span>{t(locale, "inspector.streamingNow")}</span>
                </div>
                <MarkdownView
                  content={liveProgressText}
                  locale={locale}
                  baseFilePath={baseFilePath}
                  imageCache={imageCache}
                  videoCache={videoCache}
                  onOpenUrl={onOpenUrl}
                  onOpenUrlNewTab={onOpenUrlNewTab}
                  onLinkContextMenu={onLinkContextMenu}
                  onOpenMarkdownFile={onOpenMarkdownFile}
                  onOpenCodeFile={onOpenCodeFile}
                  onOpenImage={onOpenImage}
                />
              </div>
            )}
          </div>
        )}

        {!isRunning && !hasFinalReport && isHydratingDetails && (
          <div
            data-testid="inspector-hydrating-details"
            className="flex items-center gap-2 px-3.5 py-3 rounded-xl bg-zinc-50 dark:bg-zinc-900/70 border border-zinc-200/70 dark:border-zinc-800 text-[12px] text-zinc-500 dark:text-zinc-400"
          >
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0 text-indigo-500" />
            <span>{t(locale, "inspector.loadingDetails")}</span>
          </div>
        )}

        {!isRunning && hasFinalReport && (
          <div data-testid="inspector-latest-output">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400 mb-1.5">
              {t(locale, "inspector.finalReport")}
            </div>
            <div className="p-3.5 rounded-xl bg-zinc-50 dark:bg-zinc-900/80 border border-zinc-200/80 dark:border-zinc-800">
              <MarkdownView
                content={finalReportText}
                locale={locale}
                baseFilePath={baseFilePath}
                imageCache={imageCache}
                videoCache={videoCache}
                onOpenUrl={onOpenUrl}
                onOpenUrlNewTab={onOpenUrlNewTab}
                onLinkContextMenu={onLinkContextMenu}
                onOpenMarkdownFile={onOpenMarkdownFile}
                onOpenCodeFile={onOpenCodeFile}
                onOpenImage={onOpenImage}
              />
            </div>
          </div>
        )}

        {!isRunning && progressMessages.length > 0 && (
          <div
            data-testid="inspector-progress-log-section"
            className="rounded-xl border border-zinc-200/70 dark:border-zinc-800/80 bg-zinc-50/70 dark:bg-zinc-900/50 overflow-hidden"
          >
            <button
              type="button"
              data-testid="inspector-progress-log-toggle"
              aria-expanded={isProgressLogExpanded}
              aria-label={
                isProgressLogExpanded
                  ? t(locale, "inspector.progressLogCollapseAria")
                  : t(locale, "inspector.progressLogExpandAria")
              }
              onClick={() =>
                setIsProgressLogExpanded((prev) => {
                  if (prev) {
                    setProgressVisibleLimit(INITIAL_VISIBLE_PROGRESS_LOG_ITEMS);
                  }
                  return !prev;
                })
              }
              className="w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-[12px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100/90 dark:hover:bg-zinc-800/60 transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-1.5 min-w-0">
                <ListChecks className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <span className="truncate">
                  {t(locale, "inspector.progressLogSummary", {
                    count: progressMessages.length,
                  })}
                </span>
              </span>
              <ChevronRight
                className={`w-3.5 h-3.5 text-zinc-400 shrink-0 transition-transform duration-150 ${
                  isProgressLogExpanded ? "rotate-90" : ""
                }`}
              />
            </button>

            {isProgressLogExpanded && (
              <div
                data-testid="inspector-progress-log-list"
                className="border-t border-zinc-200/70 dark:border-zinc-800/80 max-h-72 overflow-y-auto divide-y divide-zinc-200/60 dark:divide-zinc-800/70"
              >
                {historyProgressWindow.items.map((entry, index) => (
                  <ProgressLogItem
                    key={entry.id}
                    entry={entry}
                    displayIndex={index + 1}
                    variant="history"
                    locale={locale}
                    baseFilePath={baseFilePath}
                    imageCache={imageCache}
                    videoCache={videoCache}
                    onOpenUrl={onOpenUrl}
                    onOpenUrlNewTab={onOpenUrlNewTab}
                    onLinkContextMenu={onLinkContextMenu}
                    onOpenMarkdownFile={onOpenMarkdownFile}
                    onOpenCodeFile={onOpenCodeFile}
                    onOpenImage={onOpenImage}
                  />
                ))}
                {historyProgressWindow.remainingCount > 0 && (
                  <div
                    data-testid="inspector-progress-log-pagination"
                    className="flex items-center gap-1.5 px-3 py-2 bg-zinc-50/90 dark:bg-zinc-900/70"
                  >
                    <button
                      type="button"
                      data-testid="inspector-progress-log-load-more"
                      onClick={() =>
                        setProgressVisibleLimit((prev) => prev + PROGRESS_LOG_PAGE_SIZE)
                      }
                      className="flex-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-zinc-200/70 dark:bg-zinc-800/80 hover:bg-zinc-200 dark:hover:bg-zinc-700/80 text-zinc-700 dark:text-zinc-300 transition-colors cursor-pointer"
                    >
                      {t(locale, "inspector.loadMoreEntries", {
                        count: historyProgressWindow.remainingCount,
                      })}
                    </button>
                    {historyProgressWindow.remainingCount > PROGRESS_LOG_PAGE_SIZE && (
                      <button
                        type="button"
                        data-testid="inspector-progress-log-show-all"
                        onClick={() => setProgressVisibleLimit(progressMessages.length)}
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
      </>
    );
  },
);
