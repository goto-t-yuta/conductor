import React, { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Ban,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Lock,
  ShieldCheck,
  User,
  X,
} from "lucide-react";
import { resolveCredentialSaveKeys } from "../../shared/browser-credential-save.js";
import {
  MASKED_CREDENTIAL_VALUE,
  parseAllowedDomainsInput,
} from "../../shared/credentials.js";
import { t, type UiLocale } from "../../shared/i18n.js";
import type {
  BrowserCredentialNeverSaveResult,
  BrowserCredentialRevealPasswordResult,
  BrowserCredentialSaveInput,
  BrowserCredentialSavePrompt,
  BrowserCredentialSaveResult,
} from "../../shared/types.js";

export interface BrowserCredentialSaveBannerProps {
  prompt: BrowserCredentialSavePrompt;
  locale?: UiLocale;
  onSave: (
    input: BrowserCredentialSaveInput,
  ) => Promise<BrowserCredentialSaveResult | void> | BrowserCredentialSaveResult | void;
  onDismiss: (promptId: string) => Promise<unknown> | void;
  onNeverSaveSite: (
    promptId: string,
  ) => Promise<BrowserCredentialNeverSaveResult | void> | BrowserCredentialNeverSaveResult | void;
  onRevealPassword?: (
    promptId: string,
  ) =>
    | Promise<BrowserCredentialRevealPasswordResult | void>
    | BrowserCredentialRevealPasswordResult
    | void;
  onSavedFeedback?: (mode: "create" | "update") => void;
}

export const BrowserCredentialSaveBanner: React.FC<BrowserCredentialSaveBannerProps> = ({
  prompt,
  locale = "ja",
  onSave,
  onDismiss,
  onNeverSaveSite,
  onRevealPassword,
  onSavedFeedback,
}) => {
  const [domainInput, setDomainInput] = useState(prompt.domain);
  const [usernameInput, setUsernameInput] = useState(prompt.username);
  const [keyBaseInput, setKeyBaseInput] = useState(prompt.suggestedKeyBase);
  const [showPassword, setShowPassword] = useState(false);
  const [revealedPassword, setRevealedPassword] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  // Reset form fields and wipe any revealed password whenever prompt changes or unmounts
  useEffect(() => {
    setDomainInput(prompt.domain);
    setUsernameInput(prompt.username);
    setKeyBaseInput(prompt.suggestedKeyBase);
    setShowPassword(false);
    setRevealedPassword(null);
    setIsBusy(false);
    setErrorText(null);
    return () => {
      setRevealedPassword(null);
    };
  }, [prompt.promptId, prompt.domain, prompt.username, prompt.suggestedKeyBase]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setRevealedPassword(null);
        setShowPassword(false);
        void onDismiss(prompt.promptId);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onDismiss, prompt.promptId]);

  const hasUsername = usernameInput.trim().length > 0;

  const keyPreview = useMemo(() => {
    const trimmed = keyBaseInput.trim();
    if (!trimmed) return null;
    if (
      prompt.mode === "update" &&
      trimmed === prompt.suggestedKeyBase &&
      prompt.existingPasswordKey
    ) {
      const refs = [
        ...(hasUsername && prompt.suggestedUsernameKey
          ? [`secret://${prompt.suggestedUsernameKey}`]
          : []),
        `secret://${prompt.existingPasswordKey}`,
      ];
      return { ok: true as const, refs };
    }
    const resolved = resolveCredentialSaveKeys(trimmed, hasUsername);
    if (!resolved.ok) {
      return { ok: false as const, error: resolved.error };
    }
    return { ok: true as const, refs: resolved.refs };
  }, [
    keyBaseInput,
    hasUsername,
    prompt.mode,
    prompt.suggestedKeyBase,
    prompt.existingPasswordKey,
    prompt.suggestedUsernameKey,
  ]);

  const domainValidation = useMemo(() => parseAllowedDomainsInput(domainInput), [domainInput]);
  const isFormValid =
    domainValidation.domains.length > 0 &&
    domainValidation.invalid.length === 0 &&
    Boolean(keyPreview?.ok);

  const handleToggleReveal = async () => {
    if (showPassword) {
      setShowPassword(false);
      setRevealedPassword(null);
      return;
    }
    if (!onRevealPassword) return;
    setErrorText(null);
    try {
      const res = await onRevealPassword(prompt.promptId);
      if (res && res.ok && typeof res.password === "string") {
        setRevealedPassword(res.password);
        setShowPassword(true);
      } else {
        setErrorText(t(locale, "browser.savePromptErrReveal"));
      }
    } catch {
      setErrorText(t(locale, "browser.savePromptErrReveal"));
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isBusy) return;
    if (domainValidation.domains.length === 0 || domainValidation.invalid.length > 0) {
      setErrorText(t(locale, "browser.savePromptErrDomain"));
      return;
    }
    if (!keyPreview || !keyPreview.ok) {
      setErrorText(t(locale, "browser.savePromptErrKey"));
      return;
    }

    setIsBusy(true);
    setErrorText(null);
    try {
      const res = await onSave({
        promptId: prompt.promptId,
        allowedDomains: domainValidation.domains,
        username: usernameInput.trim(),
        keyBase: keyBaseInput.trim(),
        label: prompt.suggestedLabel,
      });
      if (!res || res.ok) {
        setRevealedPassword(null);
        setShowPassword(false);
        onSavedFeedback?.(res?.mode ?? prompt.mode);
      } else {
        const msg =
          res.code === "duplicate_key"
            ? t(locale, "browser.savePromptErrDuplicate")
            : res.code === "invalid_domain"
              ? t(locale, "browser.savePromptErrDomain")
              : res.code === "invalid_key"
                ? t(locale, "browser.savePromptErrKey")
                : res.code === "encryption_unavailable"
                  ? t(locale, "browser.autofillEncryptionUnavailable")
                  : t(locale, "browser.savePromptErrGeneric");
        setErrorText(msg);
      }
    } catch {
      setErrorText(t(locale, "browser.savePromptErrGeneric"));
    } finally {
      setIsBusy(false);
    }
  };

  const handleNeverSave = async () => {
    if (isBusy) return;
    setIsBusy(true);
    setRevealedPassword(null);
    setShowPassword(false);
    try {
      await onNeverSaveSite(prompt.promptId);
    } finally {
      setIsBusy(false);
    }
  };

  const handleDismissClick = () => {
    setRevealedPassword(null);
    setShowPassword(false);
    void onDismiss(prompt.promptId);
  };

  const isUpdate = prompt.mode === "update";

  return (
    <form
      data-testid="browser-credential-save-banner"
      data-save-mode={prompt.mode}
      onSubmit={(e) => void handleSubmit(e)}
      className="shrink-0 border-b border-indigo-500/30 bg-white dark:bg-[#161a22] px-2.5 py-2 space-y-2 shadow-xs"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <div
            className={`w-5 h-5 rounded-md flex items-center justify-center shrink-0 ${
              isUpdate
                ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                : "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400"
            }`}
          >
            {isUpdate ? (
              <ShieldCheck className="w-3.5 h-3.5" />
            ) : (
              <KeyRound className="w-3.5 h-3.5" />
            )}
          </div>
          <span
            data-testid="credential-save-title"
            className="text-[11.5px] font-semibold text-zinc-900 dark:text-zinc-100 truncate"
          >
            {isUpdate
              ? t(locale, "browser.savePromptTitleUpdate")
              : t(locale, "browser.savePromptTitleCreate")}
          </span>
          <span
            data-testid="credential-save-domain-badge"
            className="px-1.5 py-0.5 rounded-full text-[10px] font-mono bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/20 truncate max-w-[160px]"
          >
            {prompt.domain}
          </span>
        </div>

        <button
          type="button"
          data-testid="credential-save-close-icon-btn"
          onClick={handleDismissClick}
          title={t(locale, "browser.savePromptDismissTitle")}
          aria-label={t(locale, "browser.savePromptDismissTitle")}
          className="p-1 rounded-md text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Compact Editable Fields */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
        {/* Allowed Domain */}
        <label className="space-y-0.5 min-w-0">
          <span className="flex items-center gap-1 text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
            <Globe className="w-3 h-3 shrink-0" />
            <span>{t(locale, "browser.savePromptDomainLabel")}</span>
          </span>
          <input
            type="text"
            data-testid="credential-save-domain-input"
            value={domainInput}
            onChange={(e) => {
              setDomainInput(e.target.value);
              setErrorText(null);
            }}
            placeholder="example.com"
            className="w-full px-2 py-1 rounded-md text-[11px] font-mono bg-zinc-50 dark:bg-[#0f1115] border border-zinc-200 dark:border-zinc-800 focus:border-indigo-500/60 outline-none text-zinc-900 dark:text-zinc-100 select-text"
          />
        </label>

        {/* Key Name */}
        <label className="space-y-0.5 min-w-0">
          <span className="flex items-center justify-between gap-1 text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
            <span className="inline-flex items-center gap-1">
              <KeyRound className="w-3 h-3 shrink-0" />
              <span>{t(locale, "browser.savePromptKeyLabel")}</span>
            </span>
            {keyPreview?.ok && (
              <span
                data-testid="credential-save-key-preview"
                className="font-mono text-[9.5px] text-indigo-600 dark:text-indigo-400 truncate max-w-[155px]"
                title={keyPreview.refs.join(", ")}
              >
                {keyPreview.refs[keyPreview.refs.length - 1]}
              </span>
            )}
          </span>
          <input
            type="text"
            data-testid="credential-save-key-input"
            value={keyBaseInput}
            onChange={(e) => {
              setKeyBaseInput(e.target.value);
              setErrorText(null);
            }}
            placeholder="github"
            className="w-full px-2 py-1 rounded-md text-[11px] font-mono bg-zinc-50 dark:bg-[#0f1115] border border-zinc-200 dark:border-zinc-800 focus:border-indigo-500/60 outline-none text-zinc-900 dark:text-zinc-100 select-text"
          />
        </label>

        {/* Username */}
        <label className="space-y-0.5 min-w-0">
          <span className="flex items-center gap-1 text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
            <User className="w-3 h-3 shrink-0" />
            <span>{t(locale, "browser.savePromptUsernameLabel")}</span>
          </span>
          <input
            type="text"
            data-testid="credential-save-username-input"
            value={usernameInput}
            onChange={(e) => {
              setUsernameInput(e.target.value);
              setErrorText(null);
            }}
            placeholder={t(locale, "browser.savePromptUsernamePlaceholder")}
            className="w-full px-2 py-1 rounded-md text-[11px] bg-zinc-50 dark:bg-[#0f1115] border border-zinc-200 dark:border-zinc-800 focus:border-indigo-500/60 outline-none text-zinc-900 dark:text-zinc-100 select-text"
          />
        </label>

        {/* Masked Password + On-Demand Reveal Toggle */}
        <div className="space-y-0.5 min-w-0">
          <span className="flex items-center gap-1 text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
            <Lock className="w-3 h-3 shrink-0" />
            <span>{t(locale, "browser.savePromptPasswordLabel")}</span>
          </span>
          <div className="flex items-center gap-1 px-2 py-1 rounded-md bg-zinc-50 dark:bg-[#0f1115] border border-zinc-200 dark:border-zinc-800">
            <span
              data-testid="credential-save-password-display"
              data-revealed={showPassword ? "true" : "false"}
              className="flex-1 min-w-0 text-[11px] font-mono text-zinc-800 dark:text-zinc-200 truncate select-text"
            >
              {showPassword && revealedPassword !== null
                ? revealedPassword
                : prompt.maskedPassword || MASKED_CREDENTIAL_VALUE}
            </span>
            {onRevealPassword && (
              <button
                type="button"
                data-testid="credential-save-password-toggle"
                aria-pressed={showPassword}
                aria-label={
                  showPassword
                    ? t(locale, "browser.savePromptHidePassword")
                    : t(locale, "browser.savePromptShowPassword")
                }
                title={
                  showPassword
                    ? t(locale, "browser.savePromptHidePassword")
                    : t(locale, "browser.savePromptShowPassword")
                }
                onClick={() => void handleToggleReveal()}
                className="p-0.5 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer shrink-0"
              >
                {showPassword ? (
                  <EyeOff className="w-3.5 h-3.5" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Inline Validation / Save Error */}
      {errorText && (
        <div
          data-testid="credential-save-error"
          className="flex items-center gap-1.5 px-2 py-1 rounded-md bg-rose-500/12 border border-rose-500/25 text-[11px] text-rose-700 dark:text-rose-300"
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{errorText}</span>
        </div>
      )}

      {/* Action Buttons */}
      <div className="flex items-center justify-between gap-2 pt-0.5 flex-wrap">
        <button
          type="button"
          data-testid="credential-save-never-btn"
          disabled={isBusy}
          onClick={() => void handleNeverSave()}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors disabled:opacity-45 cursor-pointer whitespace-nowrap"
        >
          <Ban className="w-3 h-3 shrink-0" />
          <span>{t(locale, "browser.savePromptNeverBtn")}</span>
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            data-testid="credential-save-dismiss-btn"
            disabled={isBusy}
            onClick={handleDismissClick}
            className="px-2.5 py-1 rounded-md text-[11px] font-medium bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 transition-colors disabled:opacity-45 cursor-pointer whitespace-nowrap"
          >
            {t(locale, "browser.savePromptDismissBtn")}
          </button>
          <button
            type="submit"
            data-testid="credential-save-confirm-btn"
            disabled={isBusy || !isFormValid}
            className="px-3 py-1 rounded-md text-[11px] font-semibold bg-indigo-600 hover:bg-indigo-500 text-white shadow-xs transition-colors disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
          >
            {isUpdate
              ? t(locale, "browser.savePromptUpdateBtn")
              : t(locale, "browser.savePromptSaveBtn")}
          </button>
        </div>
      </div>
    </form>
  );
};
