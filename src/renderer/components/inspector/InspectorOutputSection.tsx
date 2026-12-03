import React, { useEffect, useState } from "react";
import { ChevronRight, ListChecks, Loader2 } from "lucide-react";
import type { WorkerProgressEntry } from "../../../shared/types.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import type { MarkdownImageCache } from "../../lib/markdown-image-cache.js";
import type { MarkdownVideoCache } from "../../lib/markdown-video-cache.js";
import { MarkdownView, type MarkdownOpenedImage } from "../MarkdownView.js";

function formatProgressTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export interface InspectorOutputSectionProps {
  taskId: string;
  isRunning: boolean;
  currentStep: string | null | undefined;
  finalReportText: string;
  liveProgressText: string;
  progressMessages: readonly WorkerProgressEntry[];
  defaultProgressLogExpanded?: boolean;
  locale: UiLocale;
  baseFilePath?: string;
  imageCache?: MarkdownImageCache;
  videoCache?: MarkdownVideoCache;
  onOpenUrl: (url: string) => void;
  onOpenUrlNewTab: (url: string) => void;
  onOpenMarkdownFile?: (target: string, baseFilePath?: string) => void;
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
    defaultProgressLogExpanded,
    locale,
    baseFilePath,
    imageCache,
    videoCache,
    onOpenUrl,
    onOpenUrlNewTab,
    onOpenMarkdownFile,
    onOpenImage,
  }) {
    const hasFinalReport = finalReportText.trim().length > 0;
    const hasLiveProgressText = liveProgressText.trim().length > 0;
    const computedDefaultProgressExpanded =
      defaultProgressLogExpanded ?? (!hasFinalReport && progressMessages.length > 0);
    const [isProgressLogExpanded, setIsProgressLogExpanded] = useState(
      computedDefaultProgressExpanded,
    );

    useEffect(() => {
      setIsProgressLogExpanded(computedDefaultProgressExpanded);
    }, [taskId, computedDefaultProgressExpanded]);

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
                {progressMessages.map((entry, index) => (
                  <div
                    key={entry.id}
                    data-testid="inspector-progress-log-item"
                    className="px-3.5 py-2.5 text-[12.5px] text-zinc-700 dark:text-zinc-300 space-y-1"
                  >
                    <div className="flex items-center gap-2 text-[10.5px] font-mono text-zinc-400 tabular-nums">
                      <span>#{index + 1}</span>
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
                      onOpenMarkdownFile={onOpenMarkdownFile}
                      onOpenImage={onOpenImage}
                    />
                  </div>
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
                  onOpenMarkdownFile={onOpenMarkdownFile}
                  onOpenImage={onOpenImage}
                />
              </div>
            )}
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
                onOpenMarkdownFile={onOpenMarkdownFile}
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
              onClick={() => setIsProgressLogExpanded((prev) => !prev)}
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
                {progressMessages.map((entry, index) => (
                  <div
                    key={entry.id}
                    data-testid="inspector-progress-log-item"
                    className="px-3.5 py-2.5 bg-white/60 dark:bg-zinc-950/30 space-y-1 text-[12.5px]"
                  >
                    <div className="flex items-center gap-2 text-[10.5px] font-mono text-zinc-400 tabular-nums">
                      <span>#{index + 1}</span>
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
                      onOpenMarkdownFile={onOpenMarkdownFile}
                      onOpenImage={onOpenImage}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </>
    );
  },
);
