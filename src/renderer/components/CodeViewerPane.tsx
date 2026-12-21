import React, { useEffect, useMemo, useRef, useState } from "react";
import { csvParseRows } from "d3-dsv";
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  FileCode2,
  FolderOpen,
  Loader2,
  MessageSquarePlus,
  RotateCw,
  Table2,
  WrapText,
} from "lucide-react";
import { extractFileExtension } from "../../shared/file-tree.js";
import { formatByteSize } from "../lib/markdown-utils.js";
import type { CodeViewerTab } from "../lib/right-pane-tabs.js";
import { t, type UiLocale } from "../../shared/i18n.js";
import { CsvTable } from "./CsvTable.js";

export type { CodeViewerTab };

export interface CodeViewerPaneProps {
  activeTab: CodeViewerTab | null;
  locale?: UiLocale;
  onRefreshActive: () => void;
  onRevealInFinder: (filePath: string) => void;
  onAttachFileToChat?: (filePath: string, fileName: string) => void;
}

export const CodeViewerPane: React.FC<CodeViewerPaneProps> = React.memo(({
  activeTab,
  locale = "ja",
  onRefreshActive,
  onRevealInFinder,
  onAttachFileToChat,
}) => {
  const [wrapLines, setWrapLines] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedContent, setCopiedContent] = useState(false);
  const highlightRowRef = useRef<HTMLDivElement | null>(null);

  const highlightLine = activeTab?.highlightLine ?? null;
  const highlightEndLine = activeTab?.highlightEndLine ?? highlightLine;

  useEffect(() => {
    if (highlightLine && highlightRowRef.current) {
      highlightRowRef.current.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [activeTab?.filePath, highlightLine, activeTab?.lastReloadedAt]);

  const filePath = activeTab?.document?.filePath ?? activeTab?.filePath ?? "";
  const isCsv = extractFileExtension(filePath) === ".csv";
  const content = activeTab?.document?.content;
  const csvRows = useMemo(
    () => isCsv && content !== undefined ? csvParseRows(content.replace(/^\uFEFF/, "")) : null,
    [isCsv, content],
  );
  const lines = useMemo(() => !isCsv && content !== undefined ? content.split(/\r?\n/) : [], [isCsv, content]);

  const formattedUpdatedTime = activeTab?.document
    ? new Date(activeTab.document.mtimeMs).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : null;

  const lineNumberWidth = Math.max(3, String(lines.length).length);
  const FileIcon = isCsv ? Table2 : FileCode2;

  return (
    <div data-testid="code-viewer-pane" className="@container flex-1 flex flex-col min-h-0 min-w-0">
      {/* Toolbar & File Meta Header */}
      {activeTab && (
        <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 bg-zinc-100/70 dark:bg-[#171b24] border-b border-zinc-200/70 dark:border-zinc-800/80 text-[11px] text-zinc-500 dark:text-zinc-400 shrink-0 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <FileIcon className="w-3.5 h-3.5 text-sky-500 shrink-0" />
            <span
              className="font-semibold text-zinc-800 dark:text-zinc-100 truncate"
              title={filePath}
            >
              {activeTab.fileName}
            </span>
            {activeTab.document?.language && (
              <span className="px-1.5 py-0.25 rounded bg-sky-500/12 text-sky-700 dark:text-sky-300 text-[10px] font-medium shrink-0 whitespace-nowrap">
                {activeTab.document.language}
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(filePath);
                setCopiedPath(true);
                setTimeout(() => setCopiedPath(false), 1500);
              }}
              title={t(locale, "common.copyPathWith", { path: filePath })}
              aria-label={t(locale, "common.copyPath")}
              className="inline-flex items-center gap-0.5 px-1 py-0.5 rounded hover:bg-zinc-200/80 dark:hover:bg-zinc-800 transition-colors cursor-pointer shrink-0"
            >
              {copiedPath ? (
                <Check className="w-3 h-3 text-emerald-500" />
              ) : (
                <Copy className="w-3 h-3" />
              )}
            </button>
            <button
              type="button"
              onClick={() => onRevealInFinder(filePath)}
              title={t(locale, "common.revealInFinder")}
              className="text-[10.5px] hover:text-indigo-500 hover:underline cursor-pointer shrink-0 whitespace-nowrap"
            >
              {t(locale, "common.finder")}
            </button>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {activeTab.document && (
              <span className="hidden @[480px]:inline font-mono text-[10.5px] text-zinc-400 whitespace-nowrap">
                {csvRows
                  ? t(locale, "csv.rowsCount", { count: Math.max(0, csvRows.length - 1) })
                  : t(locale, "markdown.linesCount", { count: lines.length })} ·{" "}
                {formatByteSize(activeTab.document.sizeBytes)}
              </span>
            )}
            {formattedUpdatedTime && (
              <span className="hidden @[580px]:inline-flex items-center gap-1 text-[10.5px] text-zinc-400 whitespace-nowrap">
                <Clock className="w-3 h-3 shrink-0" />
                {formattedUpdatedTime}
              </span>
            )}
            {activeTab.document && (
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(activeTab.document?.content ?? "");
                  setCopiedContent(true);
                  setTimeout(() => setCopiedContent(false), 1500);
                }}
                title={t(locale, "code.copyContent")}
                aria-label={t(locale, "code.copyContent")}
                className="p-1 rounded-md text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
              >
                {copiedContent ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
              </button>
            )}
            {!isCsv && (
              <button
                type="button"
                onClick={() => setWrapLines((v) => !v)}
                title={wrapLines ? t(locale, "code.wrapOn") : t(locale, "code.wrapOff")}
                aria-label={t(locale, "code.wrapAria")}
                aria-pressed={wrapLines}
                className={`p-1 rounded-md transition-colors cursor-pointer ${
                  wrapLines
                    ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400"
                    : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800"
                }`}
              >
                <WrapText className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={onRefreshActive}
              title={t(locale, "common.reload")}
              aria-label={t(locale, "common.reload")}
              className="p-1 rounded-md text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
            >
              <RotateCw className={`w-3.5 h-3.5 ${activeTab.isLoading ? "animate-spin" : ""}`} />
            </button>
            {onAttachFileToChat && (
              <button
                type="button"
                onClick={() => onAttachFileToChat(filePath, activeTab.fileName)}
                title={t(locale, "markdown.attachFileTitle")}
                aria-label={t(locale, "markdown.attachFileTitle")}
                className="p-1 rounded-md text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
              >
                <MessageSquarePlus className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* File Path Sub-bar */}
      {activeTab && (
        <div
          title={filePath}
          className="px-3 py-1 text-[10.5px] font-mono text-zinc-400 bg-zinc-50/80 dark:bg-[#12151c] border-b border-zinc-200/60 dark:border-zinc-800/70 truncate shrink-0"
        >
          {filePath}
        </div>
      )}

      {/* Main Content Area */}
      <div className={`flex-1 min-h-0 bg-white dark:bg-[#0f1115] ${csvRows ? "flex flex-col overflow-hidden" : "overflow-auto"}`}>
        {!activeTab ? (
          <div className="h-full flex items-center justify-center p-6 text-[12px] text-zinc-400">
            {t(locale, "code.empty")}
          </div>
        ) : activeTab.isLoading && !activeTab.document ? (
          <div className="h-full flex items-center justify-center gap-2 text-[12.5px] text-zinc-400">
            <Loader2 className="w-4 h-4 text-sky-500 animate-spin" />
            <span>{t(locale, "code.loading")}</span>
          </div>
        ) : activeTab.error && !activeTab.document ? (
          <div className="h-full flex flex-col items-center justify-center p-6 text-center space-y-3">
            <div className="w-11 h-11 rounded-2xl bg-amber-500/12 flex items-center justify-center">
              <AlertTriangle className="w-5 h-5 text-amber-500" />
            </div>
            <div className="space-y-1 max-w-sm">
              <div className="text-[13.5px] font-semibold text-zinc-900 dark:text-zinc-100">
                {activeTab.isBinary
                  ? t(locale, "code.binaryTitle")
                  : activeTab.isTooLarge
                    ? t(locale, "code.tooLargeTitle")
                    : t(locale, "code.readErrorTitle")}
              </div>
              <div className="text-[12px] text-zinc-500 dark:text-zinc-400">
                {activeTab.error}
              </div>
              <div className="text-[10.5px] font-mono text-zinc-400 break-all pt-1">
                {filePath}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onRevealInFinder(filePath)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-800 dark:text-zinc-200 transition-colors cursor-pointer"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>{t(locale, "common.revealInFinder")}</span>
              </button>
              <button
                type="button"
                onClick={onRefreshActive}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-medium bg-indigo-600 hover:bg-indigo-500 text-white transition-colors cursor-pointer"
              >
                <RotateCw className="w-3.5 h-3.5" />
                <span>{t(locale, "common.reload")}</span>
              </button>
            </div>
          </div>
        ) : activeTab.document ? (
          <div className={csvRows ? "flex min-h-0 flex-1 flex-col select-text" : "min-w-full py-2 font-mono text-[12px] leading-[1.6] select-text"}>
            {activeTab.error && (
              <div className={`mx-3 mb-2 flex shrink-0 items-center gap-2 px-3 py-1.5 rounded-lg text-[11.5px] bg-rose-500/10 text-rose-600 dark:text-rose-400 border border-rose-500/20 ${csvRows ? "mt-2" : ""}`}>
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span className="flex-1">{activeTab.error}</span>
              </div>
            )}
            {csvRows ? (
              <CsvTable key={filePath} rows={csvRows} fileName={activeTab.fileName} locale={locale} />
            ) : (
              <div className={wrapLines ? "w-full" : "w-max min-w-full"}>
                {lines.map((line, idx) => {
                  const lineNo = idx + 1;
                  const isHighlighted =
                    highlightLine !== null &&
                    highlightEndLine !== null &&
                    lineNo >= highlightLine &&
                    lineNo <= highlightEndLine;
                  return (
                    <div
                      key={idx}
                      ref={lineNo === highlightLine ? highlightRowRef : undefined}
                      data-highlighted={isHighlighted ? "true" : undefined}
                      className={`flex px-2 ${
                        isHighlighted
                          ? "bg-amber-500/18 dark:bg-amber-500/20"
                          : "hover:bg-zinc-100/70 dark:hover:bg-zinc-800/40"
                      }`}
                    >
                      <span
                        style={{ minWidth: `${lineNumberWidth + 1}ch` }}
                        className="pr-3 text-right text-zinc-400/70 dark:text-zinc-600 select-none shrink-0 tabular-nums"
                      >
                        {lineNo}
                      </span>
                      <span
                        className={`flex-1 text-zinc-800 dark:text-zinc-200 ${
                          wrapLines ? "whitespace-pre-wrap break-all" : "whitespace-pre"
                        }`}
                      >
                        {line.length > 0 ? line : " "}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
});
