import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckSquare,
  FileSpreadsheet,
  Globe,
  Lock,
  Search,
  Square,
  Upload,
  X,
} from "lucide-react";
import {
  CREDENTIAL_SECRET_PREFIX,
  MASKED_CREDENTIAL_VALUE,
  filterChromeCsvPreviewEntries,
  summarizeChromeCsvSelection,
  type ChromeCsvCommitInput,
  type ChromeCsvCommitResult,
  type ChromeCsvPreviewEntry,
  type ChromeCsvPreviewInput,
  type ChromeCsvPreviewResult,
  type CredentialImportConflictStrategy,
} from "../../../shared/credentials.js";
import { t, type UiLocale } from "../../../shared/i18n.js";

export interface ChromeCsvImportPanelProps {
  locale: UiLocale;
  isEncryptionAvailable: boolean;
  initialPreview?: ChromeCsvPreviewResult | null;
  initialSelectedRowIds?: string[];
  onClose: () => void;
  onImportComplete: (result: ChromeCsvCommitResult) => void;
  onPickAndPreviewChromeCsv?: () =>
    | Promise<ChromeCsvPreviewResult | void>
    | ChromeCsvPreviewResult
    | void;
  onPreviewChromeCsv?: (
    input: ChromeCsvPreviewInput,
  ) => Promise<ChromeCsvPreviewResult | void> | ChromeCsvPreviewResult | void;
  onCommitChromeCsvImport?: (
    input: ChromeCsvCommitInput,
  ) => Promise<ChromeCsvCommitResult | void> | ChromeCsvCommitResult | void;
  onCancelChromeCsvImport?: (
    sessionId: string,
  ) => Promise<{ ok: boolean } | void> | { ok: boolean } | void;
}

export const ChromeCsvImportPanel: React.FC<ChromeCsvImportPanelProps> = ({
  locale,
  isEncryptionAvailable,
  initialPreview = null,
  initialSelectedRowIds,
  onClose,
  onImportComplete,
  onPickAndPreviewChromeCsv,
  onPreviewChromeCsv,
  onCommitChromeCsvImport,
  onCancelChromeCsvImport,
}) => {
  const [preview, setPreview] = useState<ChromeCsvPreviewResult | null>(initialPreview);
  // Default unselected to prevent accidental bulk import of sensitive entries
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(initialSelectedRowIds ?? []),
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [conflictStrategy, setConflictStrategy] =
    useState<CredentialImportConflictStrategy>("skip");
  const [isLoading, setIsLoading] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeSessionIdRef = useRef<string | null>(initialPreview?.sessionId ?? null);

  useEffect(() => {
    activeSessionIdRef.current = preview?.sessionId ?? null;
  }, [preview?.sessionId]);

  useEffect(() => {
    return () => {
      const pendingSessionId = activeSessionIdRef.current;
      if (pendingSessionId && onCancelChromeCsvImport) {
        void onCancelChromeCsvImport(pendingSessionId);
      }
    };
  }, [onCancelChromeCsvImport]);

  const entries: ChromeCsvPreviewEntry[] = useMemo(
    () => (preview?.ok && Array.isArray(preview.entries) ? preview.entries : []),
    [preview],
  );

  const filteredEntries = useMemo(
    () => filterChromeCsvPreviewEntries(entries, searchQuery),
    [entries, searchQuery],
  );

  const selectionSummary = useMemo(
    () => summarizeChromeCsvSelection(entries, selectedIds),
    [entries, selectedIds],
  );

  const discardPreviousSession = () => {
    const prevId = activeSessionIdRef.current;
    if (prevId && onCancelChromeCsvImport) {
      activeSessionIdRef.current = null;
      void onCancelChromeCsvImport(prevId);
    }
  };

  const applyPreviewResult = (result: ChromeCsvPreviewResult | void) => {
    if (!result) return;
    if (result.canceled) return;
    if (!result.ok) {
      setErrorMessage(result.error || t(locale, "credentials.csvErrorReadFailed"));
      return;
    }
    discardPreviousSession();
    setPreview(result);
    setSelectedIds(new Set());
    setSearchQuery("");
    setErrorMessage(null);
  };

  const handleChooseFile = async () => {
    if (isLoading || isImporting) return;
    setErrorMessage(null);

    if (onPickAndPreviewChromeCsv) {
      setIsLoading(true);
      try {
        const res = await onPickAndPreviewChromeCsv();
        applyPreviewResult(res);
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : t(locale, "credentials.csvErrorReadFailed"),
        );
      } finally {
        setIsLoading(false);
      }
      return;
    }

    fileInputRef.current?.click();
  };

  const handleLocalFile = async (file: File | null | undefined) => {
    if (!file || !onPreviewChromeCsv) return;
    setErrorMessage(null);
    setIsLoading(true);
    try {
      const resolvedPath =
        (typeof window !== "undefined" ? window.conductor?.getPathForFile?.(file) : "") ||
        (file as File & { path?: string }).path ||
        "";

      const res = resolvedPath
        ? await onPreviewChromeCsv({ filePath: resolvedPath, fileName: file.name })
        : await onPreviewChromeCsv({ csvText: await file.text(), fileName: file.name });

      applyPreviewResult(res);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : t(locale, "credentials.csvErrorReadFailed"),
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) {
      void handleLocalFile(file);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isDragOver) setIsDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      void handleLocalFile(file);
    }
  };

  const toggleRow = (rowId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(rowId)) {
        next.delete(rowId);
      } else {
        next.add(rowId);
      }
      return next;
    });
  };

  const handleSelectVisible = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const entry of filteredEntries) {
        next.add(entry.rowId);
      }
      return next;
    });
  };

  const handleDeselectAll = () => {
    setSelectedIds(new Set());
  };

  const handleCancel = () => {
    discardPreviousSession();
    onClose();
  };

  const handleCommit = async () => {
    if (
      !preview?.sessionId ||
      selectedIds.size === 0 ||
      !onCommitChromeCsvImport ||
      !isEncryptionAvailable
    ) {
      return;
    }

    setErrorMessage(null);
    setIsImporting(true);
    try {
      const res = await onCommitChromeCsvImport({
        sessionId: preview.sessionId,
        selectedRowIds: Array.from(selectedIds),
        conflictStrategy,
      });
      if (!res) return;
      if (!res.ok) {
        setErrorMessage(res.error || t(locale, "credentials.csvErrorImportFailed"));
        return;
      }
      // Session is already purged in Main on successful commit
      activeSessionIdRef.current = null;
      onImportComplete(res);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : t(locale, "credentials.csvErrorImportFailed"),
      );
    } finally {
      setIsImporting(false);
    }
  };

  const hasFilter = searchQuery.trim().length > 0;

  return (
    <div
      data-testid="credentials-csv-import-panel"
      className="p-3.5 rounded-xl bg-zinc-50/90 dark:bg-zinc-900/70 border border-indigo-500/30 space-y-3"
    >
      {/* Hidden fallback file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,text/csv"
        onChange={handleFileInputChange}
        className="hidden"
        tabIndex={-1}
      />

      {/* Panel Header */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <FileSpreadsheet className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
          <span className="text-[12px] font-semibold text-zinc-900 dark:text-zinc-100">
            {t(locale, "credentials.csvPanelTitle")}
          </span>
          {preview?.sourceFileName && (
            <span className="px-1.5 py-0.5 rounded text-[10.5px] font-mono bg-zinc-200/70 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 truncate max-w-[200px]">
              {preview.sourceFileName}
            </span>
          )}
          {preview?.skippedRowCount ? (
            <span
              title={preview.warnings?.join(" ")}
              className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-amber-500/12 text-amber-700 dark:text-amber-300 border border-amber-500/25"
            >
              {t(locale, "credentials.csvSkippedRowsBadge", { count: preview.skippedRowCount })}
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {preview && (
            <button
              type="button"
              data-testid="credentials-csv-change-file-btn"
              disabled={isLoading || isImporting}
              onClick={() => void handleChooseFile()}
              className="px-2 py-1 rounded-md text-[11px] font-medium bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:border-indigo-500/60 disabled:opacity-50 cursor-pointer"
            >
              {t(locale, "credentials.csvChangeFileBtn")}
            </button>
          )}
          <button
            type="button"
            data-testid="credentials-csv-close-btn"
            onClick={handleCancel}
            aria-label={t(locale, "credentials.cancelBtn")}
            className="p-1 rounded-md text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* State 1: File Drop Zone / Picker */}
      {!preview && (
        <div
          data-testid="credentials-csv-dropzone"
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          className={`flex flex-col items-center justify-center gap-2.5 p-5 rounded-xl border-2 border-dashed transition-colors ${
            isDragOver
              ? "border-indigo-500 bg-indigo-500/10"
              : "border-zinc-300 dark:border-zinc-700 bg-white/70 dark:bg-zinc-950/40"
          }`}
        >
          <Upload className="w-5 h-5 text-indigo-500" />
          <p className="text-[12px] text-zinc-600 dark:text-zinc-300 text-center">
            {isLoading
              ? t(locale, "credentials.csvReading")
              : t(locale, "credentials.csvDropPrompt")}
          </p>
          <button
            type="button"
            data-testid="credentials-csv-select-file-btn"
            disabled={isLoading || !isEncryptionAvailable}
            onClick={() => void handleChooseFile()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11.5px] font-medium bg-indigo-500 hover:bg-indigo-600 text-white disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>{t(locale, "credentials.csvSelectFileBtn")}</span>
          </button>
        </div>
      )}

      {/* Error Message */}
      {errorMessage && (
        <div
          data-testid="credentials-csv-error"
          className="p-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[11.5px] text-rose-600 dark:text-rose-300"
        >
          {errorMessage}
        </div>
      )}

      {/* State 2: Selective Import Preview */}
      {preview?.ok && (
        <div className="space-y-2.5">
          {entries.length === 0 ? (
            <div
              data-testid="credentials-csv-empty"
              className="p-4 rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 text-center text-[12px] text-zinc-500 dark:text-zinc-400"
            >
              {t(locale, "credentials.csvNoEntries")}
            </div>
          ) : (
            <>
              {/* Search & Selection Toolbar */}
              <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                <div className="relative flex-1 min-w-0">
                  <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    data-testid="credentials-csv-search-input"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={t(locale, "credentials.csvSearchPlaceholder")}
                    className="w-full pl-8 pr-7 py-1.5 rounded-lg text-[11.5px] bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 outline-none focus:border-indigo-500/70"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery("")}
                      aria-label={t(locale, "credentials.cancelBtn")}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                  <button
                    type="button"
                    data-testid="credentials-csv-select-all-btn"
                    disabled={filteredEntries.length === 0}
                    onClick={handleSelectVisible}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:border-indigo-500/60 disabled:opacity-45 cursor-pointer"
                  >
                    <CheckSquare className="w-3 h-3 text-indigo-500" />
                    <span>
                      {hasFilter
                        ? t(locale, "credentials.csvSelectVisibleBtn")
                        : t(locale, "credentials.csvSelectAllBtn")}
                    </span>
                  </button>
                  <button
                    type="button"
                    data-testid="credentials-csv-deselect-all-btn"
                    disabled={selectedIds.size === 0}
                    onClick={handleDeselectAll}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:border-indigo-500/60 disabled:opacity-45 cursor-pointer"
                  >
                    <Square className="w-3 h-3 text-zinc-400" />
                    <span>{t(locale, "credentials.csvDeselectAllBtn")}</span>
                  </button>
                </div>
              </div>

              {/* Status & Conflict Strategy Bar */}
              <div className="flex items-center justify-between gap-2 flex-wrap text-[11px]">
                <span
                  data-testid="credentials-csv-selection-count"
                  className="font-medium text-zinc-600 dark:text-zinc-300 tabular-nums"
                >
                  {t(locale, "credentials.csvSelectedCount", {
                    sites: selectionSummary.selectedSites,
                    total: entries.length,
                    keys: selectionSummary.credentialCount,
                  })}
                </span>

                <div className="flex items-center gap-1.5">
                  <span className="text-zinc-500 dark:text-zinc-400">
                    {t(locale, "credentials.csvConflictLabel")}:
                  </span>
                  <div
                    role="radiogroup"
                    aria-label={t(locale, "credentials.csvConflictLabel")}
                    className="inline-flex rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 p-0.5"
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={conflictStrategy === "skip"}
                      data-testid="credentials-csv-conflict-skip"
                      onClick={() => setConflictStrategy("skip")}
                      className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                        conflictStrategy === "skip"
                          ? "bg-indigo-500 text-white"
                          : "text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100"
                      }`}
                    >
                      {t(locale, "credentials.csvConflictSkip")}
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={conflictStrategy === "overwrite"}
                      data-testid="credentials-csv-conflict-overwrite"
                      onClick={() => setConflictStrategy("overwrite")}
                      className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                        conflictStrategy === "overwrite"
                          ? "bg-amber-500 text-white"
                          : "text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100"
                      }`}
                    >
                      {t(locale, "credentials.csvConflictOverwrite")}
                    </button>
                  </div>
                </div>
              </div>

              {/* Site List */}
              {filteredEntries.length === 0 ? (
                <div
                  data-testid="credentials-csv-no-match"
                  className="p-4 rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 text-center text-[11.5px] text-zinc-500 dark:text-zinc-400"
                >
                  {t(locale, "credentials.csvNoFilterMatch")}
                </div>
              ) : (
                <div
                  data-testid="credentials-csv-preview-list"
                  className="max-h-72 overflow-y-auto space-y-1.5 pr-0.5"
                >
                  {filteredEntries.map((entry) => {
                    const isSelected = selectedIds.has(entry.rowId);
                    return (
                      <label
                        key={entry.rowId}
                        data-testid={`credentials-csv-row-${entry.rowId}`}
                        className={`flex items-start gap-2.5 p-2.5 rounded-lg border transition-colors cursor-pointer ${
                          isSelected
                            ? "border-indigo-500/50 bg-indigo-500/6 dark:bg-indigo-500/10"
                            : "border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950/70 hover:border-zinc-300 dark:hover:border-zinc-700"
                        }`}
                      >
                        <input
                          type="checkbox"
                          data-testid={`credentials-csv-checkbox-${entry.rowId}`}
                          checked={isSelected}
                          onChange={() => toggleRow(entry.rowId)}
                          aria-label={t(locale, "credentials.csvRowSelectAria", {
                            name: entry.name,
                          })}
                          className="mt-0.5 h-3.5 w-3.5 rounded border-zinc-300 dark:border-zinc-600 accent-indigo-500 cursor-pointer shrink-0"
                        />

                        <div className="min-w-0 flex-1 space-y-1">
                          {/* Row 1: Site name, domain badge, conflict badge */}
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-[12px] font-semibold text-zinc-900 dark:text-zinc-100 truncate max-w-[200px]">
                              {entry.name}
                            </span>

                            {entry.allowedDomains.length > 0 ? (
                              entry.allowedDomains.map((dom) => (
                                <span
                                  key={dom}
                                  className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[10px] font-mono bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 border border-zinc-200 dark:border-zinc-700"
                                >
                                  <Globe className="w-2.5 h-2.5 text-emerald-500 shrink-0" />
                                  <span>{dom}</span>
                                </span>
                              ))
                            ) : (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[10px] bg-amber-500/10 border border-amber-500/25 text-amber-700 dark:text-amber-300">
                                <Globe className="w-2.5 h-2.5 shrink-0" />
                                <span>{t(locale, "credentials.unrestrictedDomainBadge")}</span>
                              </span>
                            )}

                            {entry.hasConflict && (
                              <span
                                data-testid={`credentials-csv-conflict-badge-${entry.rowId}`}
                                className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded text-[10px] font-medium bg-amber-500/12 text-amber-700 dark:text-amber-300 border border-amber-500/30"
                              >
                                <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                                <span>{t(locale, "credentials.csvConflictBadge")}</span>
                              </span>
                            )}
                          </div>

                          {/* Row 2: Username & Masked Password */}
                          <div className="flex items-center gap-2 flex-wrap text-[11px]">
                            {entry.username && (
                              <span className="font-mono text-zinc-600 dark:text-zinc-300 truncate max-w-[240px]">
                                {entry.username}
                              </span>
                            )}
                            {entry.hasPassword && (
                              <span
                                data-testid={`credentials-csv-masked-${entry.rowId}`}
                                aria-label={t(locale, "credentials.csvMaskedPasswordAria")}
                                className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-zinc-200/70 dark:bg-zinc-800 font-mono text-[10.5px] text-zinc-600 dark:text-zinc-300 select-none"
                              >
                                <Lock className="w-2.5 h-2.5 text-zinc-400 shrink-0" />
                                <span>{entry.maskedPassword || MASKED_CREDENTIAL_VALUE}</span>
                              </span>
                            )}
                          </div>

                          {/* Row 3: Auto-generated reference keys */}
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {entry.usernameKey && (
                              <code
                                data-testid={`credentials-csv-userkey-${entry.rowId}`}
                                className={`px-1.5 py-0.2 rounded font-mono text-[10.5px] border ${
                                  entry.usernameConflict
                                    ? "bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300"
                                    : "bg-indigo-500/8 border-indigo-500/20 text-indigo-700 dark:text-indigo-300"
                                }`}
                              >
                                {`${CREDENTIAL_SECRET_PREFIX}${entry.usernameKey}`}
                              </code>
                            )}
                            {entry.passwordKey && (
                              <code
                                data-testid={`credentials-csv-passkey-${entry.rowId}`}
                                className={`px-1.5 py-0.2 rounded font-mono text-[10.5px] border ${
                                  entry.passwordConflict
                                    ? "bg-amber-500/10 border-amber-500/30 text-amber-700 dark:text-amber-300"
                                    : "bg-indigo-500/8 border-indigo-500/20 text-indigo-700 dark:text-indigo-300"
                                }`}
                              >
                                {`${CREDENTIAL_SECRET_PREFIX}${entry.passwordKey}`}
                              </code>
                            )}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              )}

              {/* Footer Action Bar */}
              <div className="flex items-center justify-between gap-2 flex-wrap pt-1 border-t border-zinc-200/80 dark:border-zinc-800">
                <div className="text-[11px] text-amber-700 dark:text-amber-300 min-h-[16px]">
                  {selectionSummary.conflictKeyCount > 0 && (
                    <span data-testid="credentials-csv-conflict-summary">
                      {conflictStrategy === "overwrite"
                        ? t(locale, "credentials.csvConflictSummaryOverwrite", {
                            count: selectionSummary.conflictKeyCount,
                          })
                        : t(locale, "credentials.csvConflictSummarySkip", {
                            count: selectionSummary.conflictKeyCount,
                          })}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCancel}
                    className="px-3 py-1.5 rounded-lg text-[11.5px] font-medium bg-zinc-200/80 dark:bg-zinc-800 hover:bg-zinc-300/80 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 cursor-pointer"
                  >
                    {t(locale, "credentials.cancelBtn")}
                  </button>
                  <button
                    type="button"
                    data-testid="credentials-csv-commit-btn"
                    disabled={
                      selectionSummary.selectedSites === 0 ||
                      isImporting ||
                      !isEncryptionAvailable
                    }
                    onClick={() => void handleCommit()}
                    className="px-3 py-1.5 rounded-lg text-[11.5px] font-medium bg-indigo-500 hover:bg-indigo-600 text-white disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                  >
                    {isImporting
                      ? t(locale, "credentials.csvImportingBtn")
                      : t(locale, "credentials.csvImportSubmitBtn", {
                          count: selectionSummary.selectedSites,
                        })}
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
