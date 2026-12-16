import React, { useMemo, useState } from "react";
import {
  ChevronRight,
  Info,
  KeyRound,
  Plus,
  ShieldAlert,
  Upload,
} from "lucide-react";
import {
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
} from "../../../shared/types.js";
import { ChromeCsvImportPanel } from "./ChromeCsvImportPanel.js";
import {
  CredentialBackendBadge,
  CredentialCsvResultBanner,
  CredentialForm,
} from "./CredentialForm.js";
import { CredentialsListView } from "./CredentialsListView.js";

export interface CredentialsSettingsSectionProps {
  vault: CredentialVaultSnapshot;
  locale?: UiLocale;
  /**
   * Optional handler invoked when opening the dedicated Saved Credentials subview
   * (used by SettingsModal to perform a full-modal 1-page subview transition).
   * When omitted, this component falls back to toggling into CredentialsListView internally.
   */
  onOpenListView?: () => void;
  initialView?: "summary" | "list";
  initialSearchQuery?: string;
  initialDomainFilter?: CredentialDomainFilter;
  initialFormMode?: "create" | null;
  initialImportOpen?: boolean;
  initialCsvPreview?: ChromeCsvPreviewResult | null;
  initialCsvSelectedRowIds?: string[];
  initialImportResult?: ChromeCsvCommitResult | null;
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

export const CredentialsSettingsSection: React.FC<CredentialsSettingsSectionProps> = ({
  vault,
  locale = "ja",
  onOpenListView,
  initialView = "summary",
  initialSearchQuery = "",
  initialDomainFilter = "all",
  initialFormMode = null,
  initialImportOpen = false,
  initialCsvPreview = null,
  initialCsvSelectedRowIds,
  initialImportResult = null,
  onUpsertCredential,
  onDeleteCredential,
  onPickAndPreviewChromeCsv,
  onPreviewChromeCsv,
  onCommitChromeCsvImport,
  onCancelChromeCsvImport,
}) => {
  const [internalView, setInternalView] = useState<"summary" | "list">(initialView);
  const [formOpen, setFormOpen] = useState(initialFormMode === "create");
  const [importOpen, setImportOpen] = useState(
    initialImportOpen || Boolean(initialCsvPreview),
  );
  const [importResult, setImportResult] = useState<ChromeCsvCommitResult | null>(
    initialImportResult,
  );
  const [showInfo, setShowInfo] = useState(false);

  const isEncryptionAvailable = vault.status.encryptionAvailable;
  const summary = useMemo(
    () => summarizeCredentialVault(vault.credentials),
    [vault.credentials],
  );

  // Standalone fallback: render dedicated list subview when no parent modal controls subview navigation
  if (!onOpenListView && internalView === "list") {
    return (
      <section
        data-testid="credentials-settings-section"
        className="space-y-3 border-t border-zinc-200 dark:border-zinc-800 pt-5"
      >
        <CredentialsListView
          vault={vault}
          locale={locale}
          showBackHeader={true}
          padded={false}
          onBack={() => setInternalView("summary")}
          initialSearchQuery={initialSearchQuery}
          initialDomainFilter={initialDomainFilter}
          initialFormMode={initialFormMode}
          initialImportOpen={initialImportOpen}
          initialCsvPreview={initialCsvPreview}
          initialCsvSelectedRowIds={initialCsvSelectedRowIds}
          initialImportResult={initialImportResult}
          onUpsertCredential={onUpsertCredential}
          onDeleteCredential={onDeleteCredential}
          onPickAndPreviewChromeCsv={onPickAndPreviewChromeCsv}
          onPreviewChromeCsv={onPreviewChromeCsv}
          onCommitChromeCsvImport={onCommitChromeCsvImport}
          onCancelChromeCsvImport={onCancelChromeCsvImport}
        />
      </section>
    );
  }

  const handleOpenList = () => {
    if (onOpenListView) {
      onOpenListView();
    } else {
      setInternalView("list");
    }
  };

  const toggleCreateForm = () => {
    setFormOpen((prev) => {
      const next = !prev;
      if (next) {
        setImportOpen(false);
      }
      return next;
    });
  };

  const toggleImportPanel = () => {
    setImportOpen((prev) => {
      const next = !prev;
      if (next) {
        setFormOpen(false);
        setImportResult(null);
      }
      return next;
    });
  };

  return (
    <section
      data-testid="credentials-settings-section"
      className="space-y-2.5 border-t border-zinc-200 dark:border-zinc-800 pt-5"
    >
      {/* Header: Title + Storage Status + Quick Actions */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <h3 className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
            <KeyRound className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
            <span>{t(locale, "credentials.title")}</span>
          </h3>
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
            onClick={toggleCreateForm}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium bg-indigo-500 text-white hover:bg-indigo-600 disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t(locale, "credentials.addBtn")}</span>
          </button>
        </div>
      </div>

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

      {/* Compact Vault Summary Card (no full credential list inline) */}
      <div
        data-testid="credentials-summary-card"
        className="p-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 flex flex-wrap items-center justify-between gap-3"
      >
        {summary.total === 0 ? (
          <span
            data-testid="credentials-empty-state"
            className="text-[12px] text-zinc-500 dark:text-zinc-400"
          >
            {t(locale, "credentials.empty")}
          </span>
        ) : (
          <div className="flex flex-wrap items-center gap-4 tabular-nums">
            <div>
              <div className="text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">
                {t(locale, "credentials.summaryCountLabel")}
              </div>
              <div
                data-testid="credentials-summary-count"
                className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100"
              >
                {t(locale, "credentials.summaryCountValue", { count: summary.total })}
              </div>
            </div>
            <div className="h-6 w-px bg-zinc-200 dark:bg-zinc-800" />
            <div>
              <div className="text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">
                {t(locale, "credentials.summaryDomainScopeLabel")}
              </div>
              <div
                data-testid="credentials-summary-scope"
                className="text-[12px] font-medium text-zinc-700 dark:text-zinc-300"
              >
                {t(locale, "credentials.summaryDomainScopeValue", {
                  restricted: summary.restrictedCount,
                  unrestricted: summary.unrestrictedCount,
                })}
              </div>
            </div>
          </div>
        )}

        <button
          type="button"
          data-testid="credentials-open-list-btn"
          onClick={handleOpenList}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-[11.5px] font-medium bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/25 transition-colors cursor-pointer shrink-0"
        >
          <span>{t(locale, "credentials.openListBtn", { count: summary.total })}</span>
          <ChevronRight className="w-3.5 h-3.5 shrink-0" />
        </button>
      </div>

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

      {/* Quick Create Form */}
      {formOpen && (
        <CredentialForm
          locale={locale}
          isEncryptionAvailable={isEncryptionAvailable}
          onCancel={() => setFormOpen(false)}
          onSaved={() => setFormOpen(false)}
          onUpsertCredential={onUpsertCredential}
        />
      )}
    </section>
  );
};
