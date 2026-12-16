import React, { useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  Copy,
  Globe,
  Info,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  Search,
  ShieldAlert,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  MASKED_CREDENTIAL_VALUE,
  filterCredentials,
  summarizeCredentialVault,
  type CredentialDomainFilter,
} from "../../../shared/credentials.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import type {
  ChromeCsvCommitInput,
  ChromeCsvCommitResult,
  ChromeCsvPreviewInput,
  ChromeCsvPreviewResult,
  CredentialDeleteResult,
  CredentialMutationResult,
  CredentialUpsertInput,
  CredentialVaultSnapshot,
  CredentialView,
} from "../../../shared/types.js";
import { ChromeCsvImportPanel } from "./ChromeCsvImportPanel.js";
import {
  CredentialBackendBadge,
  CredentialCsvResultBanner,
  CredentialForm,
} from "./CredentialForm.js";

export interface CredentialsListViewProps {
  vault: CredentialVaultSnapshot;
  locale?: UiLocale;
  onBack?: () => void;
  /** Renders a back button + title header inside this view when not hosted in SettingsModal's subview header. */
  showBackHeader?: boolean;
  /** Applies modal edge-to-edge horizontal padding (px-5) when hosted directly inside SettingsModal. */
  padded?: boolean;
  initialFormMode?: "create" | null;
  initialEditingId?: string | null;
  initialImportOpen?: boolean;
  initialCsvPreview?: ChromeCsvPreviewResult | null;
  initialCsvSelectedRowIds?: string[];
  initialImportResult?: ChromeCsvCommitResult | null;
  initialSearchQuery?: string;
  initialDomainFilter?: CredentialDomainFilter;
  onUpsertCredential?: (
    input: CredentialUpsertInput,
  ) => Promise<CredentialMutationResult | void> | CredentialMutationResult | void;
  onDeleteCredential?: (
    credentialId: string,
  ) => Promise<CredentialDeleteResult | void> | CredentialDeleteResult | void;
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

export const CredentialsListView: React.FC<CredentialsListViewProps> = ({
  vault,
  locale = "ja",
  onBack,
  showBackHeader = true,
  padded = false,
  initialFormMode = null,
  initialEditingId = null,
  initialImportOpen = false,
  initialCsvPreview = null,
  initialCsvSelectedRowIds,
  initialImportResult = null,
  initialSearchQuery = "",
  initialDomainFilter = "all",
  onUpsertCredential,
  onDeleteCredential,
  onPickAndPreviewChromeCsv,
  onPreviewChromeCsv,
  onCommitChromeCsvImport,
  onCancelChromeCsvImport,
}) => {
  const [searchQuery, setSearchQuery] = useState(initialSearchQuery);
  const [domainFilter, setDomainFilter] = useState<CredentialDomainFilter>(initialDomainFilter);
  const [formOpen, setFormOpen] = useState(
    initialFormMode === "create" || Boolean(initialEditingId),
  );
  const [editingId, setEditingId] = useState<string | null>(initialEditingId);
  const [importOpen, setImportOpen] = useState(
    initialImportOpen || Boolean(initialCsvPreview),
  );
  const [importResult, setImportResult] = useState<ChromeCsvCommitResult | null>(
    initialImportResult,
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [showInfo, setShowInfo] = useState(false);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const isEncryptionAvailable = vault.status.encryptionAvailable;

  const summary = useMemo(
    () => summarizeCredentialVault(vault.credentials),
    [vault.credentials],
  );

  const filteredCredentials = useMemo(
    () => filterCredentials(vault.credentials, searchQuery, domainFilter),
    [vault.credentials, searchQuery, domainFilter],
  );

  const editingCredential = useMemo(
    () => (editingId ? vault.credentials.find((c) => c.id === editingId) ?? null : null),
    [vault.credentials, editingId],
  );

  const isFiltered = searchQuery.trim().length > 0 || domainFilter !== "all";
  const showSearchControls = vault.credentials.length > 0 || isFiltered;
  const editingVisibleInFilteredList =
    Boolean(editingCredential) &&
    filteredCredentials.some((c) => c.id === editingCredential?.id);

  const closeForm = () => {
    setFormOpen(false);
    setEditingId(null);
  };

  const openCreateForm = () => {
    setEditingId(null);
    setConfirmDeleteId(null);
    setImportOpen(false);
    setActionError(null);
    setFormOpen(true);
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };

  const openEditForm = (cred: CredentialView) => {
    setEditingId(cred.id);
    setConfirmDeleteId(null);
    setImportOpen(false);
    setActionError(null);
    setFormOpen(true);
  };

  const toggleImportPanel = () => {
    setImportOpen((prev) => {
      const next = !prev;
      if (next) {
        closeForm();
        setImportResult(null);
        setActionError(null);
        scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
      }
      return next;
    });
  };

  const handleCopyRef = (cred: CredentialView) => {
    void navigator.clipboard?.writeText(cred.ref);
    setCopiedId(cred.id);
    setTimeout(() => {
      setCopiedId((prev) => (prev === cred.id ? null : prev));
    }, 1800);
  };

  const handleConfirmDelete = async (credId: string) => {
    if (!onDeleteCredential) {
      setConfirmDeleteId(null);
      return;
    }
    setDeletingId(credId);
    setActionError(null);
    try {
      const result = await onDeleteCredential(credId);
      if (result && !result.ok) {
        setActionError(result.error || t(locale, "credentials.errorDeleteFailed"));
      } else if (editingId === credId) {
        closeForm();
      }
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : t(locale, "credentials.errorDeleteFailed"),
      );
    } finally {
      setDeletingId(null);
      setConfirmDeleteId(null);
    }
  };

  const clearFilters = () => {
    setSearchQuery("");
    setDomainFilter("all");
  };

  const filterOptions: Array<{
    id: CredentialDomainFilter;
    testId: string;
    label: string;
  }> = [
    {
      id: "all",
      testId: "credentials-filter-all",
      label: t(locale, "credentials.filterAll", { count: summary.total }),
    },
    {
      id: "restricted",
      testId: "credentials-filter-restricted",
      label: t(locale, "credentials.filterRestricted", { count: summary.restrictedCount }),
    },
    {
      id: "unrestricted",
      testId: "credentials-filter-unrestricted",
      label: t(locale, "credentials.filterUnrestricted", { count: summary.unrestrictedCount }),
    },
  ];

  const padX = padded ? "px-5" : "";

  return (
    <div
      data-testid="credentials-list-view"
      className="flex flex-col flex-1 min-h-0 overflow-hidden"
    >
      {/* Optional Standalone Subview Back Header */}
      {showBackHeader && (
        <div
          className={`shrink-0 ${padX} pb-3 flex items-center justify-between gap-2 border-b border-zinc-200 dark:border-zinc-800`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {onBack && (
              <>
                <button
                  type="button"
                  data-testid="credentials-back-btn"
                  onClick={onBack}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11.5px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors cursor-pointer shrink-0"
                >
                  <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
                  <span>{t(locale, "credentials.backToSettingsBtn")}</span>
                </button>
                <span className="h-4 w-px bg-zinc-200 dark:bg-zinc-800 shrink-0" />
              </>
            )}
            <KeyRound className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
            <h3 className="text-[13px] font-semibold text-zinc-900 dark:text-zinc-100 truncate">
              {t(locale, "credentials.listViewTitle")}
            </h3>
            <span className="px-1.5 py-0.5 rounded-full text-[10px] tabular-nums font-medium bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 shrink-0">
              {summary.total}
            </span>
          </div>
        </div>
      )}

      {/* Pinned Subview Toolbar: Storage Status + Primary Actions + Search / Filter */}
      <div
        className={`shrink-0 ${padX} ${
          padded ? "pt-3.5 pb-3 border-b border-zinc-200/80 dark:border-zinc-800/80" : "py-3"
        } space-y-2.5`}
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <CredentialBackendBadge
              locale={locale}
              backend={vault.status.backend}
              isEncryptionAvailable={isEncryptionAvailable}
            />
            <button
              type="button"
              data-testid="credentials-info-toggle"
              aria-expanded={showInfo}
              aria-label={t(locale, "credentials.infoAria")}
              onClick={() => setShowInfo((v) => !v)}
              className={`p-1 rounded-md transition-colors cursor-pointer ${
                showInfo
                  ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-300"
                  : "text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              }`}
            >
              <Info className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
            <button
              type="button"
              data-testid="credentials-import-csv-btn"
              disabled={!isEncryptionAvailable && !importOpen}
              onClick={toggleImportPanel}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium border transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                importOpen
                  ? "bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 border-indigo-500/40"
                  : "bg-white dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200 border-zinc-200 dark:border-zinc-700 hover:border-indigo-500/60"
              }`}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{t(locale, "credentials.importCsvBtn")}</span>
            </button>

            <button
              type="button"
              data-testid="credentials-add-btn"
              disabled={!isEncryptionAvailable && !formOpen}
              onClick={() => (formOpen && !editingId ? closeForm() : openCreateForm())}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium bg-indigo-500 text-white hover:bg-indigo-600 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{t(locale, "credentials.addBtn")}</span>
            </button>
          </div>
        </div>

        {/* Search & Domain Filter Bar */}
        {showSearchControls && (
          <div className="space-y-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                data-testid="credentials-search-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && searchQuery) {
                    e.stopPropagation();
                    setSearchQuery("");
                  }
                }}
                placeholder={t(locale, "credentials.searchPlaceholder")}
                className="w-full pl-8 pr-8 py-1.5 rounded-lg text-[12px] bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 outline-none focus:border-indigo-500/70"
              />
              {searchQuery.length > 0 && (
                <button
                  type="button"
                  data-testid="credentials-search-clear-btn"
                  onClick={() => setSearchQuery("")}
                  aria-label={t(locale, "credentials.clearSearchAria")}
                  className="p-1 rounded-md text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div
                role="group"
                aria-label={t(locale, "credentials.summaryDomainScopeLabel")}
                className="inline-flex items-center p-0.5 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800"
              >
                {filterOptions.map((opt) => {
                  const active = domainFilter === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={opt.testId}
                      aria-pressed={active}
                      onClick={() => setDomainFilter(opt.id)}
                      className={`px-2 py-0.5 rounded-md text-[11px] font-medium tabular-nums transition-colors cursor-pointer ${
                        active
                          ? "bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs"
                          : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-2 text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                <span data-testid="credentials-match-count">
                  {isFiltered
                    ? t(locale, "credentials.filterMatchCount", {
                        shown: filteredCredentials.length,
                        total: summary.total,
                      })
                    : t(locale, "credentials.totalCountBadge", { count: summary.total })}
                </span>
                {isFiltered && (
                  <button
                    type="button"
                    data-testid="credentials-clear-filters-btn"
                    onClick={clearFilters}
                    className="text-indigo-600 dark:text-indigo-400 hover:underline font-medium cursor-pointer"
                  >
                    {t(locale, "credentials.clearFiltersBtn")}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Dedicated Scrollable Content Region */}
      <div
        ref={scrollContainerRef}
        data-testid="credentials-scroll-container"
        className={`flex-1 min-h-0 overflow-y-auto ${
          padded ? "px-5 py-3.5" : "max-h-[60vh] pr-0.5"
        } space-y-2.5 select-text`}
      >
        {/* On-demand info disclosure */}
        {showInfo && (
          <div
            data-testid="credentials-info-panel"
            className="p-2.5 rounded-xl bg-indigo-500/6 border border-indigo-500/20 text-[11.5px] text-zinc-600 dark:text-zinc-300 leading-relaxed"
          >
            {t(locale, "credentials.infoBody")}
          </div>
        )}

        {/* Fail-closed warning when OS safeStorage is unavailable */}
        {!isEncryptionAvailable && (
          <div
            data-testid="credentials-unavailable-warning"
            className="flex items-start gap-2 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[11.5px] text-amber-800 dark:text-amber-200 leading-relaxed"
          >
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
            <span>{t(locale, "credentials.unavailableWarning")}</span>
          </div>
        )}

        {/* Action error (e.g. delete failed) */}
        {actionError && (
          <div
            data-testid="credentials-action-error"
            className="p-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[11.5px] text-rose-600 dark:text-rose-300"
          >
            {actionError}
          </div>
        )}

        {/* Chrome Password CSV Selective Import Panel */}
        {importOpen && (
          <ChromeCsvImportPanel
            locale={locale}
            isEncryptionAvailable={isEncryptionAvailable}
            initialPreview={initialCsvPreview}
            initialSelectedRowIds={initialCsvSelectedRowIds}
            onClose={() => setImportOpen(false)}
            onImportComplete={(res) => {
              setImportOpen(false);
              setImportResult(res);
            }}
            onPickAndPreviewChromeCsv={onPickAndPreviewChromeCsv}
            onPreviewChromeCsv={onPreviewChromeCsv}
            onCommitChromeCsvImport={onCommitChromeCsvImport}
            onCancelChromeCsvImport={onCancelChromeCsvImport}
          />
        )}

        {/* Post-Import Result Summary & Plaintext CSV Deletion Reminder */}
        {importResult && (
          <CredentialCsvResultBanner
            locale={locale}
            result={importResult}
            onDismiss={() => setImportResult(null)}
          />
        )}

        {/* Create Form (or Edit Form when edited row is hidden by active filter) */}
        {formOpen && (!editingCredential || !editingVisibleInFilteredList) && (
          <CredentialForm
            key={editingCredential?.id ?? "create"}
            locale={locale}
            isEncryptionAvailable={isEncryptionAvailable}
            editingCredential={editingCredential}
            onCancel={closeForm}
            onSaved={closeForm}
            onUpsertCredential={onUpsertCredential}
          />
        )}

        {/* Registered Credentials List */}
        {vault.credentials.length === 0 ? (
          !formOpen && !importOpen && (
            <div
              data-testid="credentials-empty-state"
              className="p-6 rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/30 text-center"
            >
              <span className="text-[12px] text-zinc-500 dark:text-zinc-400">
                {t(locale, "credentials.empty")}
              </span>
            </div>
          )
        ) : filteredCredentials.length === 0 ? (
          <div
            data-testid="credentials-no-match"
            className="p-6 rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/30 flex flex-col items-center gap-2 text-center"
          >
            <span className="text-[12px] text-zinc-500 dark:text-zinc-400">
              {t(locale, "credentials.noFilterMatch")}
            </span>
            <button
              type="button"
              onClick={clearFilters}
              className="px-2.5 py-1 rounded-lg text-[11.5px] font-medium bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/25 cursor-pointer"
            >
              {t(locale, "credentials.clearFiltersBtn")}
            </button>
          </div>
        ) : (
          <div data-testid="credentials-list" className="space-y-2">
            {filteredCredentials.map((cred) => {
              if (formOpen && editingId === cred.id) {
                return (
                  <CredentialForm
                    key={cred.id}
                    locale={locale}
                    isEncryptionAvailable={isEncryptionAvailable}
                    editingCredential={cred}
                    onCancel={closeForm}
                    onSaved={closeForm}
                    onUpsertCredential={onUpsertCredential}
                  />
                );
              }

              const isCopied = copiedId === cred.id;
              const isConfirmingDelete = confirmDeleteId === cred.id;
              const isDeleting = deletingId === cred.id;
              return (
                <div
                  key={cred.id}
                  data-testid={`credential-row-${cred.key}`}
                  className="p-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                          {cred.label}
                        </span>
                        <span
                          data-testid={`credential-masked-${cred.key}`}
                          aria-label={t(locale, "credentials.maskedValueAria")}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-zinc-200/70 dark:bg-zinc-800 font-mono text-[10.5px] text-zinc-600 dark:text-zinc-300 select-none"
                        >
                          <Lock className="w-2.5 h-2.5 text-zinc-400 shrink-0" />
                          <span>{cred.maskedValue || MASKED_CREDENTIAL_VALUE}</span>
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5 flex-wrap">
                        <code
                          data-testid={`credential-ref-${cred.key}`}
                          className="px-1.5 py-0.5 rounded-md bg-indigo-500/10 border border-indigo-500/20 font-mono text-[11px] text-indigo-700 dark:text-indigo-300"
                        >
                          {cred.ref}
                        </code>
                        {cred.allowedDomains.length > 0 ? (
                          cred.allowedDomains.map((dom) => (
                            <span
                              key={dom}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-mono bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300"
                            >
                              <Globe className="w-2.5 h-2.5 text-emerald-500 shrink-0" />
                              <span>{dom}</span>
                            </span>
                          ))
                        ) : (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] bg-amber-500/10 border border-amber-500/25 text-amber-700 dark:text-amber-300">
                            <Globe className="w-2.5 h-2.5 shrink-0" />
                            <span>{t(locale, "credentials.unrestrictedDomainBadge")}</span>
                          </span>
                        )}
                      </div>

                      {cred.memo && (
                        <p className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-snug">
                          {cred.memo}
                        </p>
                      )}
                    </div>

                    {/* Row Actions */}
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        data-testid={`credential-copy-${cred.key}`}
                        onClick={() => handleCopyRef(cred)}
                        title={cred.ref}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:border-indigo-500/60 cursor-pointer"
                      >
                        {isCopied ? (
                          <Check className="w-3 h-3 text-emerald-500" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                        <span>
                          {isCopied
                            ? t(locale, "credentials.copiedBtn")
                            : t(locale, "credentials.copyRefBtn")}
                        </span>
                      </button>

                      <button
                        type="button"
                        data-testid={`credential-edit-${cred.key}`}
                        onClick={() => openEditForm(cred)}
                        aria-label={t(locale, "credentials.editBtn")}
                        title={t(locale, "credentials.editBtn")}
                        className="p-1.5 rounded-lg bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:border-indigo-500/60 cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>

                      {isConfirmingDelete ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            data-testid={`credential-confirm-delete-${cred.key}`}
                            disabled={isDeleting}
                            onClick={() => void handleConfirmDelete(cred.id)}
                            className="px-2 py-1 rounded-lg text-[11px] font-medium bg-rose-500 hover:bg-rose-600 text-white disabled:opacity-50 cursor-pointer"
                          >
                            {t(locale, "credentials.confirmDeleteBtn")}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="p-1 rounded-lg text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 cursor-pointer"
                            aria-label={t(locale, "credentials.cancelBtn")}
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          data-testid={`credential-delete-${cred.key}`}
                          onClick={() => setConfirmDeleteId(cred.id)}
                          aria-label={t(locale, "credentials.deleteBtn")}
                          title={t(locale, "credentials.deleteBtn")}
                          className="p-1.5 rounded-lg bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-500 hover:text-rose-500 hover:border-rose-500/50 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
