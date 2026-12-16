import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  Globe,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  CREDENTIAL_SECRET_PREFIX,
  normalizeCredentialKey,
  parseAllowedDomainsInput,
  suggestCredentialKeyFromLabel,
  validateCredentialKey,
} from "../../../shared/credentials.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import type {
  ChromeCsvCommitResult,
  CredentialMutationResult,
  CredentialStorageBackend,
  CredentialUpsertInput,
  CredentialView,
} from "../../../shared/types.js";

export function getCredentialBackendBadgeLabel(
  locale: UiLocale,
  backend: CredentialStorageBackend,
): string {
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

export interface CredentialBackendBadgeProps {
  locale: UiLocale;
  backend: CredentialStorageBackend;
  isEncryptionAvailable: boolean;
}

export const CredentialBackendBadge: React.FC<CredentialBackendBadgeProps> = ({
  locale,
  backend,
  isEncryptionAvailable,
}) => {
  const backendLabel = getCredentialBackendBadgeLabel(locale, backend);
  return (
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
  );
};

export interface CredentialCsvResultBannerProps {
  locale: UiLocale;
  result: ChromeCsvCommitResult;
  onDismiss: () => void;
}

export const CredentialCsvResultBanner: React.FC<CredentialCsvResultBannerProps> = ({
  locale,
  result,
  onDismiss,
}) => (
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
              created: result.createdCount,
              updated: result.updatedCount,
              skipped: result.skippedCount,
            })}
            {result.failedCount > 0 && (
              <span className="ml-1.5 text-rose-600 dark:text-rose-400 font-medium">
                ({t(locale, "credentials.csvResultFailed", { failed: result.failedCount })})
              </span>
            )}
          </div>
        </div>
      </div>
      <button
        type="button"
        data-testid="credentials-csv-result-dismiss"
        onClick={onDismiss}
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
);

export interface CredentialFormProps {
  locale: UiLocale;
  isEncryptionAvailable: boolean;
  editingCredential?: CredentialView | null;
  onCancel: () => void;
  onSaved?: () => void;
  onUpsertCredential?: (
    input: CredentialUpsertInput,
  ) => Promise<CredentialMutationResult | void> | CredentialMutationResult | void;
}

export const CredentialForm: React.FC<CredentialFormProps> = ({
  locale,
  isEncryptionAvailable,
  editingCredential = null,
  onCancel,
  onSaved,
  onUpsertCredential,
}) => {
  const editingId = editingCredential?.id ?? null;
  const [labelDraft, setLabelDraft] = useState(editingCredential?.label ?? "");
  const [keyDraft, setKeyDraft] = useState(editingCredential?.key ?? "");
  const [keyManuallyEdited, setKeyManuallyEdited] = useState(Boolean(editingCredential));
  const [secretDraft, setSecretDraft] = useState("");
  const [showDraftSecret, setShowDraftSecret] = useState(false);
  const [domainsDraft, setDomainsDraft] = useState(
    editingCredential ? editingCredential.allowedDomains.join(", ") : "",
  );
  const [memoDraft, setMemoDraft] = useState(editingCredential?.memo ?? "");
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const parsedDomainsPreview = useMemo(
    () => parseAllowedDomainsInput(domainsDraft),
    [domainsDraft],
  );

  const handleLabelChange = (nextLabel: string) => {
    setLabelDraft(nextLabel);
    if (!editingId && !keyManuallyEdited) {
      setKeyDraft(suggestCredentialKeyFromLabel(nextLabel));
    }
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
      onSaved?.();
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
      onSaved?.();
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : t(locale, "credentials.errorSaveFailed"),
      );
    } finally {
      setIsSaving(false);
    }
  };

  return (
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
          onClick={onCancel}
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
          onClick={onCancel}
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
  );
};
