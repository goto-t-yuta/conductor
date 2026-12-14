import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Globe,
  Info,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  CREDENTIAL_SECRET_PREFIX,
  MASKED_CREDENTIAL_VALUE,
  normalizeCredentialKey,
  parseAllowedDomainsInput,
  suggestCredentialKeyFromLabel,
  validateCredentialKey,
} from "../../../shared/credentials.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import type {
  ChromeCsvCommitInput,
  ChromeCsvCommitResult,
  ChromeCsvPreviewInput,
  ChromeCsvPreviewResult,
  CredentialDeleteResult,
  CredentialMutationResult,
  CredentialStorageBackend,
  CredentialUpsertInput,
  CredentialVaultSnapshot,
  CredentialView,
} from "../../../shared/types.js";
import { ChromeCsvImportPanel } from "./ChromeCsvImportPanel.js";

export interface CredentialsSettingsSectionProps {
  vault: CredentialVaultSnapshot;
  locale?: UiLocale;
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

function getBackendBadgeLabel(locale: UiLocale, backend: CredentialStorageBackend): string {
  switch (backend) {
    case "keychain":
      return t(locale, "credentials.backendKeychain");
    case "os_safe_storage":
      return t(locale, "credentials.backendOsSafeStorage");
    case "custom":
      return t(locale, "credentials.backendCustom");
    default:
      return t(locale, "credentials.backendUnavailable");
  }
}

export const CredentialsSettingsSection: React.FC<CredentialsSettingsSectionProps> = ({
  vault,
  locale = "ja",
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
  const [formOpen, setFormOpen] = useState(initialFormMode === "create");
  const [importOpen, setImportOpen] = useState(
    initialImportOpen || Boolean(initialCsvPreview),
  );
  const [importResult, setImportResult] = useState<ChromeCsvCommitResult | null>(
    initialImportResult,
  );
  const [editingId, setEditingId] = useState<string | null>(null);
  const [labelDraft, setLabelDraft] = useState("");
  const [keyDraft, setKeyDraft] = useState("");
  const [keyManuallyEdited, setKeyManuallyEdited] = useState(false);
  const [secretDraft, setSecretDraft] = useState("");
  const [showDraftSecret, setShowDraftSecret] = useState(false);
  const [domainsDraft, setDomainsDraft] = useState("");
  const [memoDraft, setMemoDraft] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [showInfo, setShowInfo] = useState(false);

  const parsedDomainsPreview = useMemo(
    () => parseAllowedDomainsInput(domainsDraft),
    [domainsDraft],
  );

  const resetForm = () => {
    setFormOpen(false);
    setEditingId(null);
    setLabelDraft("");
    setKeyDraft("");
    setKeyManuallyEdited(false);
    setSecretDraft("");
    setShowDraftSecret(false);
    setDomainsDraft("");
    setMemoDraft("");
    setFormError(null);
  };

  const openCreateForm = () => {
    setEditingId(null);
    setLabelDraft("");
    setKeyDraft("");
    setKeyManuallyEdited(false);
    setSecretDraft("");
    setShowDraftSecret(false);
    setDomainsDraft("");
    setMemoDraft("");
    setFormError(null);
    setConfirmDeleteId(null);
    setImportOpen(false);
    setFormOpen(true);
  };

  const openEditForm = (cred: CredentialView) => {
    setEditingId(cred.id);
    setLabelDraft(cred.label);
    setKeyDraft(cred.key);
    setKeyManuallyEdited(true);
    setSecretDraft("");
    setShowDraftSecret(false);
    setDomainsDraft(cred.allowedDomains.join(", "));
    setMemoDraft(cred.memo);
    setFormError(null);
    setConfirmDeleteId(null);
    setImportOpen(false);
    setFormOpen(true);
  };

  const toggleImportPanel = () => {
    setImportOpen((prev) => {
      const next = !prev;
      if (next) {
        resetForm();
        setImportResult(null);
      }
      return next;
    });
  };

  const handleLabelChange = (nextLabel: string) => {
    setLabelDraft(nextLabel);
    if (!editingId && !keyManuallyEdited) {
      setKeyDraft(suggestCredentialKeyFromLabel(nextLabel));
    }
  };

  const handleCopyRef = (cred: CredentialView) => {
    void navigator.clipboard?.writeText(cred.ref);
    setCopiedId(cred.id);
    setTimeout(() => {
      setCopiedId((prev) => (prev === cred.id ? null : prev));
    }, 1800);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedLabel = labelDraft.trim();
    if (!trimmedLabel) {
      setFormError(t(locale, "credentials.errorLabelRequired"));
      return;
    }

    const normalizedKey = normalizeCredentialKey(keyDraft);
    if (!normalizedKey) {
      setFormError(t(locale, "credentials.errorKeyRequired"));
      return;
    }
    const keyValidation = validateCredentialKey(normalizedKey);
    if (!keyValidation.ok) {
      setFormError(keyValidation.error);
      return;
    }

    if (!editingId && secretDraft.length === 0) {
      setFormError(t(locale, "credentials.errorSecretRequired"));
      return;
    }

    if (parsedDomainsPreview.invalid.length > 0) {
      setFormError(
        t(locale, "credentials.domainsInvalidHint", {
          domains: parsedDomainsPreview.invalid.join(", "),
        }),
      );
      return;
    }

    if (!onUpsertCredential) {
      resetForm();
      return;
    }

    setIsSaving(true);
    try {
      const result = await onUpsertCredential({
        ...(editingId ? { id: editingId } : {}),
        key: keyValidation.key,
        label: trimmedLabel,
        ...(secretDraft.length > 0 ? { secret: secretDraft } : {}),
        allowedDomains: parsedDomainsPreview.domains,
        memo: memoDraft.trim(),
      });
      if (result && !result.ok) {
        setFormError(result.error || t(locale, "credentials.errorSaveFailed"));
        return;
      }
      resetForm();
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : t(locale, "credentials.errorSaveFailed"),
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmDelete = async (credId: string) => {
    if (!onDeleteCredential) {
      setConfirmDeleteId(null);
      return;
    }
    setDeletingId(credId);
    setFormError(null);
    try {
      const result = await onDeleteCredential(credId);
      if (result && !result.ok) {
        setFormError(result.error || t(locale, "credentials.errorDeleteFailed"));
      } else {
        if (editingId === credId) {
          resetForm();
        }
      }
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : t(locale, "credentials.errorDeleteFailed"),
      );
    } finally {
      setDeletingId(null);
      setConfirmDeleteId(null);
    }
  };

  const isEncryptionAvailable = vault.status.encryptionAvailable;
  const backendLabel = getBackendBadgeLabel(locale, vault.status.backend);

  return (
    <section
      data-testid="credentials-settings-section"
      className="space-y-3 border-t border-zinc-200 dark:border-zinc-800 pt-5"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <h3 className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
            <KeyRound className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
            <span>{t(locale, "credentials.title")}</span>
          </h3>
          <span
            data-testid="credentials-backend-badge"
            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold border ${
              isEncryptionAvailable
                ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/25"
                : "bg-amber-500/12 text-amber-700 dark:text-amber-300 border-amber-500/30"
            }`}
          >
            {isEncryptionAvailable ? (
              <ShieldCheck className="w-3 h-3 shrink-0" />
            ) : (
              <ShieldAlert className="w-3 h-3 shrink-0" />
            )}
            <span>{backendLabel}</span>
          </span>
          {vault.credentials.length > 0 && (
            <span className="px-1.5 py-0.2 rounded-full text-[10px] tabular-nums font-medium bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">
              {vault.credentials.length}
            </span>
          )}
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
            onClick={() => (formOpen && !editingId ? resetForm() : openCreateForm())}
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
        <div
          data-testid="credentials-csv-result-banner"
          className="p-3 rounded-xl bg-emerald-500/8 border border-emerald-500/25 space-y-2"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0">
              <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0 mt-0.5" />
              <div className="space-y-0.5 min-w-0">
                <div className="text-[12px] font-semibold text-zinc-900 dark:text-zinc-100">
                  {t(locale, "credentials.csvResultTitle")}
                </div>
                <div
                  data-testid="credentials-csv-result-summary"
                  className="text-[11.5px] text-zinc-600 dark:text-zinc-300 tabular-nums"
                >
                  {t(locale, "credentials.csvResultSummary", {
                    created: importResult.createdCount,
                    updated: importResult.updatedCount,
                    skipped: importResult.skippedCount,
                  })}
                  {importResult.failedCount > 0 && (
                    <span className="ml-1.5 text-rose-600 dark:text-rose-400 font-medium">
                      ({t(locale, "credentials.csvResultFailed", { failed: importResult.failedCount })})
                    </span>
                  )}
                </div>
              </div>
            </div>
            <button
              type="button"
              data-testid="credentials-csv-result-dismiss"
              onClick={() => setImportResult(null)}
              aria-label={t(locale, "credentials.cancelBtn")}
              className="p-1 rounded-md text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div
            data-testid="credentials-csv-delete-warning"
            className="flex items-start gap-2 p-2 rounded-lg bg-amber-500/12 border border-amber-500/30 text-[11.5px] text-amber-800 dark:text-amber-200 leading-relaxed"
          >
            <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
            <span>{t(locale, "credentials.csvDeleteFileWarning")}</span>
          </div>
        </div>
      )}

      {/* Create / Edit Form */}
      {formOpen && (
        <form
          data-testid="credentials-form"
          onSubmit={(e) => void handleSubmit(e)}
          className="p-3.5 rounded-xl bg-zinc-50/90 dark:bg-zinc-900/70 border border-indigo-500/30 space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-semibold text-zinc-900 dark:text-zinc-100">
              {editingId
                ? t(locale, "credentials.formEditTitle")
                : t(locale, "credentials.formAddTitle")}
            </span>
            <button
              type="button"
              onClick={resetForm}
              aria-label={t(locale, "credentials.cancelBtn")}
              className="p-1 rounded-md text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {/* Display Name */}
            <div className="space-y-1">
              <label
                htmlFor="credential-label-input"
                className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400"
              >
                {t(locale, "credentials.labelField")}
              </label>
              <input
                id="credential-label-input"
                data-testid="credential-label-input"
                type="text"
                value={labelDraft}
                onChange={(e) => handleLabelChange(e.target.value)}
                placeholder={t(locale, "credentials.labelPlaceholder")}
                className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 outline-none focus:border-indigo-500/70"
              />
            </div>

            {/* Reference Key */}
            <div className="space-y-1">
              <label
                htmlFor="credential-key-input"
                className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400"
              >
                {t(locale, "credentials.keyField")}
              </label>
              <div className="flex items-center rounded-lg bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-700 focus-within:border-indigo-500/70 overflow-hidden">
                <span className="px-2 py-1.5 text-[11px] font-mono text-indigo-600 dark:text-indigo-300 bg-indigo-500/8 border-r border-zinc-200 dark:border-zinc-800 shrink-0 select-none">
                  {CREDENTIAL_SECRET_PREFIX}
                </span>
                <input
                  id="credential-key-input"
                  data-testid="credential-key-input"
                  type="text"
                  value={keyDraft}
                  onChange={(e) => {
                    setKeyManuallyEdited(true);
                    setKeyDraft(e.target.value);
                  }}
                  placeholder={t(locale, "credentials.keyPlaceholder")}
                  spellCheck={false}
                  autoCapitalize="off"
                  className="w-full min-w-0 px-2 py-1.5 text-[12px] font-mono bg-transparent text-zinc-900 dark:text-zinc-100 outline-none"
                />
              </div>
            </div>
          </div>

          {/* Secret Value */}
          <div className="space-y-1">
            <label
              htmlFor="credential-secret-input"
              className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400"
            >
              {t(locale, "credentials.secretField")}
            </label>
            <div className="flex items-center gap-1.5">
              <input
                id="credential-secret-input"
                data-testid="credential-secret-input"
                type={showDraftSecret ? "text" : "password"}
                value={secretDraft}
                onChange={(e) => setSecretDraft(e.target.value)}
                autoComplete="new-password"
                spellCheck={false}
                placeholder={
                  editingId
                    ? t(locale, "credentials.secretPlaceholderEdit")
                    : t(locale, "credentials.secretPlaceholderCreate")
                }
                className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg text-[12px] font-mono bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 outline-none focus:border-indigo-500/70"
              />
              <button
                type="button"
                onClick={() => setShowDraftSecret((v) => !v)}
                aria-label={
                  showDraftSecret
                    ? t(locale, "credentials.hideDraftSecretAria")
                    : t(locale, "credentials.showDraftSecretAria")
                }
                className="p-1.5 rounded-lg bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-500 dark:text-zinc-300 hover:border-indigo-500/60 cursor-pointer shrink-0"
              >
                {showDraftSecret ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>

          {/* Allowed Domains */}
          <div className="space-y-1">
            <label
              htmlFor="credential-domains-input"
              className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400"
            >
              {t(locale, "credentials.domainsField")}
            </label>
            <input
              id="credential-domains-input"
              data-testid="credential-domains-input"
              type="text"
              value={domainsDraft}
              onChange={(e) => setDomainsDraft(e.target.value)}
              placeholder={t(locale, "credentials.domainsPlaceholder")}
              spellCheck={false}
              className="w-full px-2.5 py-1.5 rounded-lg text-[12px] font-mono bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 outline-none focus:border-indigo-500/70"
            />
            {parsedDomainsPreview.domains.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                {parsedDomainsPreview.domains.map((dom) => (
                  <span
                    key={dom}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10.5px] font-mono bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20"
                  >
                    <Globe className="w-2.5 h-2.5 shrink-0" />
                    <span>{dom}</span>
                  </span>
                ))}
              </div>
            )}
            {parsedDomainsPreview.invalid.length > 0 && (
              <div className="text-[11px] text-rose-600 dark:text-rose-400">
                {t(locale, "credentials.domainsInvalidHint", {
                  domains: parsedDomainsPreview.invalid.join(", "),
                })}
              </div>
            )}
          </div>

          {/* Memo */}
          <div className="space-y-1">
            <label
              htmlFor="credential-memo-input"
              className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400"
            >
              {t(locale, "credentials.memoField")}
            </label>
            <input
              id="credential-memo-input"
              data-testid="credential-memo-input"
              type="text"
              value={memoDraft}
              onChange={(e) => setMemoDraft(e.target.value)}
              placeholder={t(locale, "credentials.memoPlaceholder")}
              className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 outline-none focus:border-indigo-500/70"
            />
          </div>

          {formError && (
            <div
              data-testid="credentials-form-error"
              className="p-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[11.5px] text-rose-600 dark:text-rose-300"
            >
              {formError}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={resetForm}
              className="px-3 py-1.5 rounded-lg text-[11.5px] font-medium bg-zinc-200/80 dark:bg-zinc-800 hover:bg-zinc-300/80 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 cursor-pointer"
            >
              {t(locale, "credentials.cancelBtn")}
            </button>
            <button
              type="submit"
              data-testid="credential-save-btn"
              disabled={isSaving || (!isEncryptionAvailable && (!editingId || secretDraft.length > 0))}
              className="px-3 py-1.5 rounded-lg text-[11.5px] font-medium bg-indigo-500 hover:bg-indigo-600 text-white disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {isSaving
                ? t(locale, "credentials.savingBtn")
                : editingId
                  ? t(locale, "credentials.saveUpdateBtn")
                  : t(locale, "credentials.saveCreateBtn")}
            </button>
          </div>
        </form>
      )}

      {/* Registered Credentials List */}
      {vault.credentials.length === 0 ? (
        !formOpen && !importOpen && (
          <div
            data-testid="credentials-empty-state"
            className="p-4 rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/30 flex items-center justify-between gap-3"
          >
            <span className="text-[12px] text-zinc-500 dark:text-zinc-400">
              {t(locale, "credentials.empty")}
            </span>
          </div>
        )
      ) : (
        <div data-testid="credentials-list" className="space-y-2">
          {vault.credentials.map((cred) => {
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
    </section>
  );
};
