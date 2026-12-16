import React, { useMemo, useState } from "react";
import {
  Fingerprint,
  Globe,
  Info,
  Lock,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  User,
  X,
} from "lucide-react";
import { MASKED_CREDENTIAL_VALUE } from "../../../shared/credentials.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import type {
  CredentialStorageBackend,
  PasskeyDeleteResult,
  PasskeyToggleResult,
  PasskeyVaultSnapshot,
  PasskeyView,
} from "../../../shared/types.js";

export interface PasskeySettingsSectionProps {
  vault: PasskeyVaultSnapshot;
  locale?: UiLocale;
  onSetPasskeyAutoRespond?: (
    enabled: boolean,
  ) => Promise<PasskeyToggleResult | void> | PasskeyToggleResult | void;
  onDeletePasskey?: (
    passkeyId: string,
  ) => Promise<PasskeyDeleteResult | void> | PasskeyDeleteResult | void;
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

function formatPasskeyTimestamp(iso: string | null | undefined, locale: UiLocale): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return locale === "ja" ? `${y}/${m}/${day} ${hh}:${mm}` : `${y}-${m}-${day} ${hh}:${mm}`;
}

export function filterPasskeyViews(
  passkeys: readonly PasskeyView[],
  rawQuery: string,
): PasskeyView[] {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return [...passkeys];
  const terms = query.split(/\s+/).filter(Boolean);
  return passkeys.filter((p) => {
    const haystack = [
      p.rpId,
      p.userName,
      p.userDisplayName,
      p.origin ?? "",
      p.credentialIdPreview,
    ]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

export const PasskeySettingsSection: React.FC<PasskeySettingsSectionProps> = ({
  vault,
  locale = "ja",
  onSetPasskeyAutoRespond,
  onDeletePasskey,
}) => {
  const [showInfo, setShowInfo] = useState(false);
  const [query, setQuery] = useState("");
  const [isToggling, setIsToggling] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const isEncryptionAvailable = vault.status.encryptionAvailable;
  const isAutoRespondEffective = vault.status.effectiveEnabled;
  const backendLabel = getBackendBadgeLabel(locale, vault.status.backend);

  const visiblePasskeys = useMemo(
    () => filterPasskeyViews(vault.passkeys, query),
    [vault.passkeys, query],
  );

  const handleToggleAutoRespond = async () => {
    if (!onSetPasskeyAutoRespond || !isEncryptionAvailable || isToggling) return;
    setIsToggling(true);
    setActionError(null);
    try {
      const next = !vault.status.autoRespondEnabled;
      const res = await onSetPasskeyAutoRespond(next);
      if (res && !res.ok) {
        setActionError(res.error || t(locale, "passkeys.errorToggleFailed"));
      }
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : t(locale, "passkeys.errorToggleFailed"),
      );
    } finally {
      setIsToggling(false);
    }
  };

  const handleConfirmDelete = async (passkeyId: string) => {
    if (!onDeletePasskey) {
      setConfirmDeleteId(null);
      return;
    }
    setDeletingId(passkeyId);
    setActionError(null);
    try {
      const res = await onDeletePasskey(passkeyId);
      if (res && !res.ok) {
        setActionError(res.error || t(locale, "passkeys.errorDeleteFailed"));
      }
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : t(locale, "passkeys.errorDeleteFailed"),
      );
    } finally {
      setDeletingId(null);
      setConfirmDeleteId(null);
    }
  };

  return (
    <section
      data-testid="passkeys-settings-section"
      className="space-y-3 border-t border-zinc-200 dark:border-zinc-800 pt-5"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <h3 className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
            <Fingerprint className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
            <span>{t(locale, "passkeys.title")}</span>
          </h3>
          <span
            data-testid="passkeys-backend-badge"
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
          {vault.passkeys.length > 0 && (
            <span
              data-testid="passkeys-count-badge"
              className="px-1.5 py-0.2 rounded-full text-[10px] tabular-nums font-medium bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300"
            >
              {vault.passkeys.length}
            </span>
          )}
          <button
            type="button"
            data-testid="passkeys-info-toggle"
            aria-expanded={showInfo}
            aria-label={t(locale, "passkeys.infoAria")}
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

        {/* Passkey Auto-Respond Toggle */}
        <button
          type="button"
          role="switch"
          aria-checked={isAutoRespondEffective}
          aria-label={t(locale, "passkeys.autoRespondToggleAria")}
          data-testid="passkeys-auto-respond-toggle"
          disabled={!isEncryptionAvailable || isToggling}
          onClick={() => void handleToggleAutoRespond()}
          className={`inline-flex items-center gap-2 px-2.5 py-1 rounded-lg text-[11.5px] font-medium border transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed shrink-0 ${
            isAutoRespondEffective
              ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/15"
              : "bg-white dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 border-zinc-200 dark:border-zinc-700 hover:border-indigo-500/50"
          }`}
        >
          <span>
            {isAutoRespondEffective
              ? t(locale, "passkeys.autoRespondOn")
              : t(locale, "passkeys.autoRespondOff")}
          </span>
          <span
            aria-hidden="true"
            className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
              isAutoRespondEffective
                ? "bg-emerald-500"
                : "bg-zinc-300 dark:bg-zinc-600"
            }`}
          >
            <span
              className={`inline-block h-3 w-3 transform rounded-full bg-white shadow-xs transition-transform ${
                isAutoRespondEffective ? "translate-x-3.5" : "translate-x-0.5"
              }`}
            />
          </span>
        </button>
      </div>

      {/* On-demand info disclosure */}
      {showInfo && (
        <div
          data-testid="passkeys-info-panel"
          className="p-2.5 rounded-xl bg-indigo-500/6 border border-indigo-500/20 text-[11.5px] text-zinc-600 dark:text-zinc-300 leading-relaxed"
        >
          {t(locale, "passkeys.infoBody")}
        </div>
      )}

      {/* Fail-closed warning when OS safeStorage is unavailable */}
      {!isEncryptionAvailable && (
        <div
          data-testid="passkeys-unavailable-warning"
          className="flex items-start gap-2 p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-[11.5px] text-amber-800 dark:text-amber-200 leading-relaxed"
        >
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
          <span>{t(locale, "passkeys.unavailableWarning")}</span>
        </div>
      )}

      {/* Action error banner */}
      {actionError && (
        <div
          data-testid="passkeys-error"
          className="p-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[11.5px] text-rose-600 dark:text-rose-300"
        >
          {actionError}
        </div>
      )}

      {/* Search filter when multiple passkeys are stored */}
      {vault.passkeys.length >= 4 && (
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            data-testid="passkeys-search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t(locale, "passkeys.searchPlaceholder")}
            className="w-full pl-8 pr-7 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-700 text-zinc-900 dark:text-zinc-100 outline-none focus:border-indigo-500/70"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label={t(locale, "passkeys.cancelBtn")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Saved Passkeys List */}
      {vault.passkeys.length === 0 ? (
        <div
          data-testid="passkeys-empty-state"
          className="p-4 rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/30"
        >
          <span className="text-[12px] text-zinc-500 dark:text-zinc-400">
            {t(locale, "passkeys.empty")}
          </span>
        </div>
      ) : visiblePasskeys.length === 0 ? (
        <div
          data-testid="passkeys-no-match"
          className="p-3 rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 text-[12px] text-zinc-500 dark:text-zinc-400"
        >
          {t(locale, "passkeys.noFilterMatch")}
        </div>
      ) : (
        <div data-testid="passkeys-list" className="space-y-2">
          {visiblePasskeys.map((passkey) => {
            const isConfirmingDelete = confirmDeleteId === passkey.id;
            const isDeleting = deletingId === passkey.id;
            const displayUser = passkey.userName || passkey.userDisplayName;
            const showExtraDisplayName =
              Boolean(passkey.userName) &&
              Boolean(passkey.userDisplayName) &&
              passkey.userDisplayName !== passkey.userName;

            return (
              <div
                key={passkey.id}
                data-testid={`passkey-row-${passkey.rpId}`}
                data-passkey-id={passkey.id}
                className="p-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    {/* Top row: RP ID + masked private key + type badge */}
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="inline-flex items-center gap-1 text-[12.5px] font-semibold font-mono text-zinc-900 dark:text-zinc-100">
                        <Globe className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                        <span>{passkey.rpId}</span>
                      </span>
                      <span
                        data-testid={`passkey-masked-${passkey.rpId}`}
                        aria-label={t(locale, "passkeys.maskedKeyAria")}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-zinc-200/70 dark:bg-zinc-800 font-mono text-[10.5px] text-zinc-600 dark:text-zinc-300 select-none"
                      >
                        <Lock className="w-2.5 h-2.5 text-zinc-400 shrink-0" />
                        <span>{passkey.maskedPrivateKey || MASKED_CREDENTIAL_VALUE}</span>
                      </span>
                      <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-medium bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/20">
                        {passkey.isResidentCredential
                          ? t(locale, "passkeys.residentBadge")
                          : t(locale, "passkeys.nonResidentBadge")}
                      </span>
                    </div>

                    {/* User row */}
                    <div className="flex items-center gap-1.5 text-[11.5px] text-zinc-700 dark:text-zinc-300 flex-wrap">
                      <User className="w-3 h-3 text-zinc-400 shrink-0" />
                      <span className="font-medium truncate">
                        {displayUser || t(locale, "passkeys.unnamedAccount")}
                      </span>
                      {showExtraDisplayName && (
                        <span className="text-zinc-500 dark:text-zinc-400 truncate">
                          ({passkey.userDisplayName})
                        </span>
                      )}
                      {passkey.credentialIdPreview && (
                        <code className="px-1.5 py-0.2 rounded bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 font-mono text-[10px] text-zinc-500 dark:text-zinc-400">
                          {passkey.credentialIdPreview}
                        </code>
                      )}
                    </div>

                    {/* Timestamps & signCount */}
                    <div className="flex items-center gap-2.5 text-[10.5px] text-zinc-500 dark:text-zinc-400 tabular-nums flex-wrap">
                      <span>
                        {t(locale, "passkeys.createdAtLabel", {
                          date: formatPasskeyTimestamp(passkey.createdAt, locale),
                        })}
                      </span>
                      {passkey.lastUsedAt && (
                        <span>
                          {t(locale, "passkeys.lastUsedAtLabel", {
                            date: formatPasskeyTimestamp(passkey.lastUsedAt, locale),
                          })}
                        </span>
                      )}
                      <span>
                        {t(locale, "passkeys.signCountLabel", { count: passkey.signCount })}
                      </span>
                    </div>
                  </div>

                  {/* Delete action */}
                  <div className="flex items-center gap-1 shrink-0">
                    {isConfirmingDelete ? (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          data-testid={`passkey-confirm-delete-${passkey.rpId}`}
                          disabled={isDeleting}
                          onClick={() => void handleConfirmDelete(passkey.id)}
                          className="px-2 py-1 rounded-lg text-[11px] font-medium bg-rose-500 hover:bg-rose-600 text-white disabled:opacity-50 cursor-pointer"
                        >
                          {t(locale, "passkeys.confirmDeleteBtn")}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="p-1 rounded-lg text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 cursor-pointer"
                          aria-label={t(locale, "passkeys.cancelBtn")}
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        data-testid={`passkey-delete-${passkey.rpId}`}
                        onClick={() => setConfirmDeleteId(passkey.id)}
                        aria-label={t(locale, "passkeys.deleteBtn")}
                        title={t(locale, "passkeys.deleteBtn")}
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
