import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  Code2,
  Crosshair,
  ExternalLink,
  FolderOpen,
  Globe,
  KeyRound,
  Link2,
  Lock,
  RotateCw,
  ShieldAlert,
  User,
  X,
} from "lucide-react";
import {
  buildBrowserAutofillCandidates,
  extractAutofillHost,
  type BrowserAutofillCandidate,
  type BrowserAutofillFillMode,
} from "../../shared/browser-autofill.js";
import type {
  BrowserAutofillPageState,
  BrowserAutofillRequest,
  BrowserAutofillResult,
  BrowserCredentialNeverSaveResult,
  BrowserCredentialRevealPasswordResult,
  BrowserCredentialSaveInput,
  BrowserCredentialSavePrompt,
  BrowserCredentialSaveResult,
  BrowserTab,
  CredentialVaultSnapshot,
} from "../../shared/types.js";
import { t, type UiLocale } from "../../shared/i18n.js";
import { hideBrowserBounds, syncBrowserBounds } from "../lib/browser-bounds-client.js";
import { extractLocalFilePathFromFileUrl } from "../lib/markdown-utils.js";
import { getDesktopPlatform } from "../lib/platform.js";
import { BrowserCredentialSaveBanner } from "./BrowserCredentialSaveBanner.js";

export interface InAppBrowserPaneProps {
  activeTab: BrowserTab | null;
  isPickingElement: boolean;
  hideNativeView: boolean;
  locale?: UiLocale;
  /** Changing value forces an immediate bounds re-sync (e.g. file tree toggle/resize) */
  layoutSyncKey?: string | number;
  onNavigate: (url: string, newTab?: boolean) => void;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  onToggleDevTools: () => void;
  onTogglePicker: () => void;
  onCaptureScreenshot: () => void;
  onAttachUrl?: () => void;
  onAttachErrors: () => void;
  onOpenExternal: () => void;
  onRevealInFinder?: (filePath: string) => void;
  platform?: string;
  credentials?: CredentialVaultSnapshot | null;
  autofillPageState?: BrowserAutofillPageState | null;
  onAutofillCredential?: (
    request: BrowserAutofillRequest,
  ) => Promise<BrowserAutofillResult | void> | BrowserAutofillResult | void;
  credentialSavePrompt?: BrowserCredentialSavePrompt | null;
  onSaveCredentialPrompt?: (
    input: BrowserCredentialSaveInput,
  ) => Promise<BrowserCredentialSaveResult | void> | BrowserCredentialSaveResult | void;
  onDismissCredentialSavePrompt?: (promptId?: string) => Promise<unknown> | void;
  onNeverSaveCredentialSite?: (
    promptId: string,
  ) => Promise<BrowserCredentialNeverSaveResult | void> | BrowserCredentialNeverSaveResult | void;
  onRevealPendingSavePassword?: (
    promptId: string,
  ) =>
    | Promise<BrowserCredentialRevealPasswordResult | void>
    | BrowserCredentialRevealPasswordResult
    | void;
  onOpenCredentialsSettings?: () => void;
  defaultAutofillOpen?: boolean;
}

export function resolveBrowserToolbarRevealLabel(
  locale: UiLocale,
  platform: string = getDesktopPlatform(),
): string {
  if (platform === "win32") {
    return t(locale, "browser.revealInExplorer");
  }
  if (platform === "darwin") {
    return t(locale, "browser.revealInFinder");
  }
  return t(locale, "browser.revealInFolder");
}

export const InAppBrowserPane: React.FC<InAppBrowserPaneProps> = React.memo(({
  activeTab,
  isPickingElement,
  hideNativeView,
  locale = "ja",
  layoutSyncKey,
  onNavigate,
  onBack,
  onForward,
  onReload,
  onToggleDevTools,
  onTogglePicker,
  onCaptureScreenshot,
  onAttachUrl,
  onAttachErrors,
  onOpenExternal,
  onRevealInFinder,
  platform,
  credentials,
  autofillPageState,
  onAutofillCredential,
  credentialSavePrompt,
  onSaveCredentialPrompt,
  onDismissCredentialSavePrompt,
  onNeverSaveCredentialSite,
  onRevealPendingSavePassword,
  onOpenCredentialsSettings,
  defaultAutofillOpen = false,
}) => {
  const [urlInput, setUrlInput] = useState(activeTab?.url ?? "");
  const [autofillOpen, setAutofillOpen] = useState(defaultAutofillOpen);
  const [autofillBusyId, setAutofillBusyId] = useState<string | null>(null);
  const [autofillFeedback, setAutofillFeedback] = useState<{
    kind: "success" | "error";
    text: string;
  } | null>(null);
  const [saveFeedbackText, setSaveFeedbackText] = useState<string | null>(null);
  const autofillFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);

  const activeSavePrompt = useMemo(() => {
    if (!credentialSavePrompt || !activeTab) return null;
    return credentialSavePrompt.tabId === activeTab.id ? credentialSavePrompt : null;
  }, [credentialSavePrompt, activeTab]);

  useEffect(() => {
    setUrlInput(activeTab?.url ?? "");
    setAutofillFeedback(null);
    if (!defaultAutofillOpen) {
      setAutofillOpen(false);
    }
  }, [activeTab?.id, activeTab?.url, defaultAutofillOpen]);

  useEffect(() => {
    return () => {
      if (autofillFeedbackTimerRef.current) {
        clearTimeout(autofillFeedbackTimerRef.current);
      }
      if (saveFeedbackTimerRef.current) {
        clearTimeout(saveFeedbackTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!autofillOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAutofillOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [autofillOpen]);

  // Synchronize native Chromium WebContentsView pixel bounds with this div
  useEffect(() => {
    if (typeof window === "undefined" || !window.conductor?.browserSetBounds) {
      return;
    }

    if (hideNativeView || !activeTab?.url) {
      hideBrowserBounds();
      return;
    }

    let pendingRafId: number | null = null;

    const syncBounds = () => {
      const el = canvasRef.current;
      if (!el) {
        hideBrowserBounds();
        return;
      }
      const rect = el.getBoundingClientRect();
      syncBrowserBounds({
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        visible: rect.width > 10 && rect.height > 10,
      });
    };

    const scheduleSync = () => {
      if (typeof requestAnimationFrame === "undefined") {
        syncBounds();
        return;
      }
      if (pendingRafId !== null) return;
      pendingRafId = requestAnimationFrame(() => {
        pendingRafId = null;
        syncBounds();
      });
    };

    syncBounds();
    scheduleSync();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleSync) : null;
    if (ro && canvasRef.current) ro.observe(canvasRef.current);
    window.addEventListener("resize", scheduleSync);

    return () => {
      if (pendingRafId !== null && typeof cancelAnimationFrame !== "undefined") {
        cancelAnimationFrame(pendingRafId);
      }
      ro?.disconnect();
      window.removeEventListener("resize", scheduleSync);
    };
  }, [
    hideNativeView,
    activeTab?.id,
    activeTab?.url,
    isPickingElement,
    autofillOpen,
    autofillFeedback,
    activeSavePrompt?.promptId,
    saveFeedbackText,
    layoutSyncKey,
  ]);

  useEffect(() => {
    return () => {
      hideBrowserBounds();
    };
  }, []);

  const totalErrors = (activeTab?.consoleErrorCount ?? 0) + (activeTab?.networkErrorCount ?? 0);
  const activeLocalFilePath = useMemo(
    () => extractLocalFilePathFromFileUrl(activeTab?.url),
    [activeTab?.url],
  );
  const revealInFinderLabel = useMemo(
    () => resolveBrowserToolbarRevealLabel(locale, platform),
    [locale, platform],
  );

  const activeAutofillHost = useMemo(
    () => extractAutofillHost(activeTab?.url),
    [activeTab?.url],
  );

  const activePageAutofillState = useMemo(() => {
    if (!autofillPageState || !activeTab) return null;
    return autofillPageState.tabId === activeTab.id ? autofillPageState : null;
  }, [autofillPageState, activeTab]);

  const isEncryptionAvailable = credentials ? credentials.status.encryptionAvailable : true;

  const autofillCandidates = useMemo(() => {
    if (!credentials || !isEncryptionAvailable || !activeTab?.url) return [];
    return buildBrowserAutofillCandidates(credentials.credentials, activeTab.url, {
      focusedFieldKind: activePageAutofillState?.focusedFieldKind ?? "none",
    });
  }, [credentials, isEncryptionAvailable, activeTab?.url, activePageAutofillState?.focusedFieldKind]);

  const showAutofillSuccessOrError = (result: BrowserAutofillResult | null | undefined) => {
    if (autofillFeedbackTimerRef.current) {
      clearTimeout(autofillFeedbackTimerRef.current);
      autofillFeedbackTimerRef.current = null;
    }
    if (!result) return;
    if (result.ok) {
      const hasUser = result.filledFields.includes("username");
      const hasPass = result.filledFields.includes("password");
      const text =
        hasUser && hasPass
          ? t(locale, "browser.autofillSuccessPair")
          : hasUser
            ? t(locale, "browser.autofillSuccessUsername")
            : hasPass
              ? t(locale, "browser.autofillSuccessPassword")
              : t(locale, "browser.autofillSuccessSingle");
      setAutofillFeedback({ kind: "success", text });
      autofillFeedbackTimerRef.current = setTimeout(() => {
        setAutofillFeedback(null);
        setAutofillOpen(false);
        autofillFeedbackTimerRef.current = null;
      }, 1300);
      return;
    }

    const errText =
      result.code === "no_target_field"
        ? t(locale, "browser.autofillErrNoField")
        : result.code === "domain_not_allowed"
          ? t(locale, "browser.autofillErrDomainBlocked")
          : result.code === "encryption_unavailable"
            ? t(locale, "browser.autofillEncryptionUnavailable")
            : t(locale, "browser.autofillErrGeneric");
    setAutofillFeedback({ kind: "error", text: errText });
  };

  const handleRunAutofill = async (
    candidate: BrowserAutofillCandidate,
    modeOverride?: BrowserAutofillFillMode,
  ) => {
    const mode: BrowserAutofillFillMode =
      modeOverride ?? (candidate.kind === "pair" ? "pair" : "auto");
    const request: BrowserAutofillRequest = {
      usernameKey: candidate.usernameKey,
      passwordKey: candidate.passwordKey,
      credentialKey: candidate.singleKey,
      mode,
    };
    const busyKey = `${candidate.id}:${mode}`;
    setAutofillBusyId(busyKey);
    setAutofillFeedback(null);
    try {
      const runner =
        onAutofillCredential ??
        (typeof window !== "undefined" && window.conductor?.browserAutofillCredential
          ? (req: BrowserAutofillRequest) => window.conductor.browserAutofillCredential(req)
          : null);
      if (!runner) return;
      const res = await runner(request);
      if (res) {
        showAutofillSuccessOrError(res);
      }
    } catch {
      showAutofillSuccessOrError({
        ok: false,
        filledFields: [],
        filledRefs: [],
        code: "inject_failed",
      });
    } finally {
      setAutofillBusyId(null);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Navigation Toolbar */}
      <div className="flex items-center gap-1 px-2 py-1.5 border-b border-zinc-200/70 dark:border-zinc-800/80 shrink-0 min-w-0">
        <button
          type="button"
          onClick={onBack}
          disabled={!activeTab?.canGoBack}
          title={t(locale, "browser.back")}
          aria-label={t(locale, "browser.back")}
          className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 disabled:opacity-30 cursor-pointer shrink-0"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={onForward}
          disabled={!activeTab?.canGoForward}
          title={t(locale, "browser.forward")}
          aria-label={t(locale, "browser.forward")}
          className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 disabled:opacity-30 cursor-pointer shrink-0"
        >
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={onReload}
          title={activeTab?.isLoading ? t(locale, "browser.stopLoading") : t(locale, "browser.reload")}
          aria-label={
            activeTab?.isLoading ? t(locale, "browser.stopLoading") : t(locale, "browser.reload")
          }
          className="p-1.5 rounded-md text-zinc-500 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 cursor-pointer shrink-0"
        >
          {activeTab?.isLoading ? <X className="w-3.5 h-3.5" /> : <RotateCw className="w-3.5 h-3.5" />}
        </button>

        <form
          className="flex-1 min-w-0"
          onSubmit={(e) => {
            e.preventDefault();
            if (urlInput.trim()) onNavigate(urlInput.trim(), false);
          }}
        >
          <input
            type="text"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder={t(locale, "browser.urlPlaceholder")}
            className="w-full px-2.5 py-1 rounded-lg text-[12px] bg-white dark:bg-[#0f1115] border border-zinc-200 dark:border-zinc-800 focus:border-indigo-500/60 outline-none select-text"
          />
        </form>

        {activeLocalFilePath && (
          <button
            type="button"
            data-testid="browser-reveal-in-finder-btn"
            data-local-path={activeLocalFilePath}
            onClick={() => {
              if (onRevealInFinder) {
                onRevealInFinder(activeLocalFilePath);
              } else if (typeof window !== "undefined" && window.conductor?.openPathInFinder) {
                void window.conductor.openPathInFinder(activeLocalFilePath);
              }
            }}
            title={revealInFinderLabel}
            aria-label={revealInFinderLabel}
            className="p-1.5 rounded-md text-indigo-600 dark:text-indigo-400 hover:bg-indigo-500/12 dark:hover:bg-indigo-500/15 transition-colors cursor-pointer shrink-0"
          >
            <FolderOpen className="w-3.5 h-3.5" />
          </button>
        )}

        <button
          type="button"
          data-testid="browser-toolbar-autofill-btn"
          data-match-count={autofillCandidates.length}
          disabled={!activeTab?.url}
          onClick={() => setAutofillOpen((v) => !v)}
          aria-expanded={autofillOpen}
          aria-haspopup="true"
          aria-label={t(locale, "browser.autofillBtnAria")}
          title={
            autofillCandidates.length > 0
              ? t(locale, "browser.autofillBtnTitleWithCount", {
                  count: autofillCandidates.length,
                })
              : t(locale, "browser.autofillBtnTitleEmpty")
          }
          className={`relative inline-flex items-center gap-1 px-1.5 py-1 rounded-md text-[11px] font-medium transition-colors shrink-0 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer ${
            autofillOpen
              ? "bg-indigo-600 text-white shadow-xs"
              : autofillCandidates.length > 0
                ? "bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 border border-indigo-500/30 hover:bg-indigo-500/20"
                : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800"
          }`}
        >
          <KeyRound className="w-3.5 h-3.5 shrink-0" />
          {autofillCandidates.length > 0 && (
            <span
              data-testid="browser-toolbar-autofill-count"
              className="tabular-nums text-[10.5px] font-semibold leading-none"
            >
              {autofillCandidates.length}
            </span>
          )}
          {activePageAutofillState?.hasLoginForm &&
            autofillCandidates.length > 0 &&
            !autofillOpen && (
              <span
                data-testid="browser-toolbar-autofill-form-dot"
                className="w-1.5 h-1.5 rounded-full bg-emerald-500 absolute -top-0.5 -right-0.5 ring-1 ring-white dark:ring-[#13161c]"
              />
            )}
        </button>

        <button
          type="button"
          onClick={onToggleDevTools}
          title={t(locale, "browser.devToolsTitle")}
          aria-label={t(locale, "browser.devToolsAria")}
          className="p-1.5 rounded-md text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 cursor-pointer shrink-0"
        >
          <Code2 className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={onOpenExternal}
          title={t(locale, "browser.openExternal")}
          aria-label={t(locale, "browser.openExternal")}
          className="p-1.5 rounded-md text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 cursor-pointer shrink-0"
        >
          <ExternalLink className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Browser Inspection & Chat-Attach Toolbar */}
      <div
        data-testid="browser-inspection-toolbar"
        className="flex items-center gap-1 px-2 py-1 bg-zinc-100/70 dark:bg-[#171b24] border-b border-zinc-200/70 dark:border-zinc-800/80 shrink-0 overflow-x-auto"
      >
        <button
          type="button"
          data-testid="browser-toolbar-screenshot-btn"
          onClick={onCaptureScreenshot}
          title={t(locale, "browser.screenshotTitle")}
          aria-label={t(locale, "browser.screenshotAria")}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
        >
          <Camera className="w-3.5 h-3.5 shrink-0" />
          <span>{t(locale, "browser.screenshotBtn")}</span>
        </button>

        <button
          type="button"
          data-testid="browser-toolbar-element-picker-btn"
          onClick={onTogglePicker}
          title={t(locale, "browser.pickerTitle")}
          aria-label={t(locale, "browser.pickerAria")}
          aria-pressed={isPickingElement}
          className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer shrink-0 whitespace-nowrap ${
            isPickingElement
              ? "bg-indigo-600 text-white"
              : "text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800"
          }`}
        >
          <Crosshair className="w-3.5 h-3.5 shrink-0" />
          <span>{t(locale, "browser.pickerBtn")}</span>
        </button>

        {onAttachUrl && (
          <button
            type="button"
            data-testid="browser-toolbar-attach-url-btn"
            onClick={onAttachUrl}
            disabled={!activeTab?.url}
            title={
              activeTab?.url
                ? t(locale, "browser.attachUrlTitle")
                : t(locale, "browser.attachUrlDisabledTitle")
            }
            aria-label={t(locale, "browser.attachUrlTitle")}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer shrink-0 whitespace-nowrap"
          >
            <Link2 className="w-3.5 h-3.5 shrink-0" />
            <span>{t(locale, "browser.attachUrlBtn")}</span>
          </button>
        )}

        <button
          type="button"
          data-testid="browser-toolbar-attach-errors-btn"
          onClick={onAttachErrors}
          disabled={totalErrors === 0}
          title={
            totalErrors > 0
              ? t(locale, "browser.attachErrorsTitleWithCount", { count: totalErrors })
              : t(locale, "browser.attachErrorsEmptyTitle")
          }
          aria-label={t(locale, "browser.attachErrorsAria")}
          className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium transition-colors shrink-0 whitespace-nowrap ${
            totalErrors > 0
              ? "bg-rose-500/15 text-rose-600 dark:text-rose-400 hover:bg-rose-500/25 cursor-pointer font-semibold"
              : "text-zinc-400 dark:text-zinc-500 opacity-55 cursor-not-allowed"
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{t(locale, "browser.attachErrorsBtn")}</span>
          {totalErrors > 0 && (
            <span className="px-1 py-0.5 rounded-full text-[10px] leading-none bg-rose-500/20 text-rose-700 dark:text-rose-300">
              {totalErrors}
            </span>
          )}
        </button>
      </div>

      {/* Credential Save / Update Confirmation Banner (in-flow above canvas) */}
      {activeSavePrompt && (
        <BrowserCredentialSaveBanner
          prompt={activeSavePrompt}
          locale={locale}
          onSave={(input) => {
            if (onSaveCredentialPrompt) return onSaveCredentialPrompt(input);
            if (typeof window !== "undefined" && window.conductor?.browserSaveCredentialPrompt) {
              return window.conductor.browserSaveCredentialPrompt(input);
            }
            return { ok: false, code: "storage_error" as const };
          }}
          onDismiss={(promptId) => {
            if (onDismissCredentialSavePrompt) return onDismissCredentialSavePrompt(promptId);
            if (
              typeof window !== "undefined" &&
              window.conductor?.browserDismissCredentialSavePrompt
            ) {
              return window.conductor.browserDismissCredentialSavePrompt(promptId);
            }
          }}
          onNeverSaveSite={(promptId) => {
            if (onNeverSaveCredentialSite) return onNeverSaveCredentialSite(promptId);
            if (
              typeof window !== "undefined" &&
              window.conductor?.browserNeverSaveCredentialSite
            ) {
              return window.conductor.browserNeverSaveCredentialSite(promptId);
            }
            return { ok: false };
          }}
          onRevealPassword={
            onRevealPendingSavePassword ??
            (typeof window !== "undefined" && window.conductor?.browserRevealPendingSavePassword
              ? (promptId: string) => window.conductor.browserRevealPendingSavePassword(promptId)
              : undefined)
          }
          onSavedFeedback={(mode) => {
            if (saveFeedbackTimerRef.current) {
              clearTimeout(saveFeedbackTimerRef.current);
            }
            setSaveFeedbackText(
              mode === "update"
                ? t(locale, "browser.savePromptSuccessUpdate")
                : t(locale, "browser.savePromptSuccessCreate"),
            );
            saveFeedbackTimerRef.current = setTimeout(() => {
              setSaveFeedbackText(null);
              saveFeedbackTimerRef.current = null;
            }, 1800);
          }}
        />
      )}

      {saveFeedbackText && !activeSavePrompt && (
        <div
          data-testid="browser-credential-save-feedback"
          className="flex items-center gap-1.5 px-3 py-1.5 border-b border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-[11px] font-medium shrink-0"
        >
          <Check className="w-3.5 h-3.5 shrink-0" />
          <span>{saveFeedbackText}</span>
        </div>
      )}

      {/* Keychain Autofill Panel (in-flow above canvas so WebContentsView stays visible) */}
      {autofillOpen && activeTab?.url && (
        <div
          data-testid="browser-autofill-panel"
          className="shrink-0 border-b border-indigo-500/25 bg-white dark:bg-[#161a22] px-2.5 py-2 space-y-2 shadow-xs"
        >
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <KeyRound className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
              <span className="text-[11.5px] font-semibold text-zinc-900 dark:text-zinc-100 whitespace-nowrap">
                {t(locale, "browser.autofillPanelTitle")}
              </span>
              {activeAutofillHost && (
                <span
                  data-testid="browser-autofill-host-badge"
                  className="px-1.5 py-0.5 rounded-full text-[10px] font-mono bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border border-indigo-500/20 truncate max-w-[180px]"
                >
                  {activeAutofillHost}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {onOpenCredentialsSettings && (
                <button
                  type="button"
                  data-testid="browser-autofill-manage-btn"
                  onClick={() => {
                    setAutofillOpen(false);
                    onOpenCredentialsSettings();
                  }}
                  title={t(locale, "browser.autofillManageTitle")}
                  className="px-2 py-0.5 rounded-md text-[10.5px] font-medium text-indigo-600 dark:text-indigo-400 hover:bg-indigo-500/10 transition-colors cursor-pointer whitespace-nowrap"
                >
                  {t(locale, "browser.autofillManageBtn")}
                </button>
              )}
              <button
                type="button"
                data-testid="browser-autofill-close-btn"
                onClick={() => setAutofillOpen(false)}
                aria-label={t(locale, "common.close")}
                className="p-1 rounded-md text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {!isEncryptionAvailable ? (
            <div
              data-testid="browser-autofill-unavailable"
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-800 dark:text-amber-200"
            >
              <ShieldAlert className="w-3.5 h-3.5 text-amber-500 shrink-0" />
              <span>{t(locale, "browser.autofillEncryptionUnavailable")}</span>
            </div>
          ) : autofillCandidates.length === 0 ? (
            <div
              data-testid="browser-autofill-empty"
              className="px-2.5 py-2 rounded-lg bg-zinc-50 dark:bg-[#0f1115] border border-zinc-200/70 dark:border-zinc-800 text-[11px] text-zinc-500 dark:text-zinc-400"
            >
              {activeAutofillHost
                ? t(locale, "browser.autofillEmptyForHost", { host: activeAutofillHost })
                : t(locale, "browser.autofillEmptyNoHost")}
            </div>
          ) : (
            <div
              data-testid="browser-autofill-list"
              className="max-h-[172px] overflow-y-auto space-y-1 pr-0.5"
            >
              {autofillCandidates.map((candidate) => {
                const isPair = candidate.kind === "pair";
                const isBusy = autofillBusyId !== null;
                return (
                  <div
                    key={candidate.id}
                    data-testid={`browser-autofill-item-${candidate.id}`}
                    data-candidate-kind={candidate.kind}
                    className="flex items-center gap-2 px-2 py-1.5 rounded-lg border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/80 dark:bg-[#0f1115]/90 hover:border-indigo-500/40 transition-colors"
                  >
                    <div className="w-6 h-6 rounded-md bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                      {candidate.kind === "username" ? (
                        <User className="w-3.5 h-3.5" />
                      ) : candidate.kind === "single" ? (
                        <Lock className="w-3.5 h-3.5" />
                      ) : (
                        <KeyRound className="w-3.5 h-3.5" />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-[11.5px] font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                          {candidate.title}
                        </span>
                        {isPair ? (
                          <span className="px-1.5 py-0.25 rounded-full text-[9.5px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0">
                            {t(locale, "browser.autofillPairBadge")}
                          </span>
                        ) : candidate.kind === "username" ? (
                          <span className="px-1.5 py-0.25 rounded-full text-[9.5px] font-bold bg-sky-500/15 text-sky-700 dark:text-sky-300 shrink-0">
                            {t(locale, "browser.autofillIdOnlyBtn")}
                          </span>
                        ) : candidate.kind === "password" ? (
                          <span className="px-1.5 py-0.25 rounded-full text-[9.5px] font-bold bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 shrink-0">
                            {t(locale, "browser.autofillPwOnlyBtn")}
                          </span>
                        ) : null}
                      </div>
                      <div className="text-[10.5px] font-mono text-zinc-500 dark:text-zinc-400 truncate">
                        {candidate.subtitle}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {isPair ? (
                        <>
                          <button
                            type="button"
                            data-testid={`browser-autofill-fill-pair-${candidate.id}`}
                            disabled={isBusy}
                            onClick={() => void handleRunAutofill(candidate, "pair")}
                            title={t(locale, "browser.autofillPairBtnTitle")}
                            className="px-2 py-1 rounded-md text-[10.5px] font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition-colors disabled:opacity-45 cursor-pointer whitespace-nowrap"
                          >
                            {t(locale, "browser.autofillPairBtn")}
                          </button>
                          <button
                            type="button"
                            data-testid={`browser-autofill-fill-id-${candidate.id}`}
                            disabled={isBusy}
                            onClick={() => void handleRunAutofill(candidate, "username")}
                            title={t(locale, "browser.autofillIdOnlyTitle")}
                            className="px-1.5 py-1 rounded-md text-[10px] font-medium bg-zinc-200/75 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 transition-colors disabled:opacity-45 cursor-pointer"
                          >
                            {t(locale, "browser.autofillIdOnlyBtn")}
                          </button>
                          <button
                            type="button"
                            data-testid={`browser-autofill-fill-pw-${candidate.id}`}
                            disabled={isBusy}
                            onClick={() => void handleRunAutofill(candidate, "password")}
                            title={t(locale, "browser.autofillPwOnlyTitle")}
                            className="px-1.5 py-1 rounded-md text-[10px] font-medium bg-zinc-200/75 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 transition-colors disabled:opacity-45 cursor-pointer"
                          >
                            {t(locale, "browser.autofillPwOnlyBtn")}
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          data-testid={`browser-autofill-fill-single-${candidate.id}`}
                          disabled={isBusy}
                          onClick={() => void handleRunAutofill(candidate, "auto")}
                          className="px-2 py-1 rounded-md text-[10.5px] font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition-colors disabled:opacity-45 cursor-pointer whitespace-nowrap"
                        >
                          {t(locale, "browser.autofillFillBtn")}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {autofillFeedback && (
            <div
              data-testid="browser-autofill-feedback"
              data-feedback-kind={autofillFeedback.kind}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium ${
                autofillFeedback.kind === "success"
                  ? "bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25"
                  : "bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/25"
              }`}
            >
              {autofillFeedback.kind === "success" ? (
                <Check className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{autofillFeedback.text}</span>
            </div>
          )}
        </div>
      )}

      {/* Picker Active Banner */}
      {isPickingElement && (
        <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-indigo-600 text-white text-[11.5px] shrink-0 min-w-0">
          <span className="truncate">{t(locale, "browser.pickerBanner")}</span>
          <button
            type="button"
            onClick={onTogglePicker}
            className="px-2 py-0.5 rounded bg-white/20 hover:bg-white/30 text-[11px] font-medium cursor-pointer shrink-0 whitespace-nowrap"
          >
            {t(locale, "browser.pickerDone")}
          </button>
        </div>
      )}

      {/* Chromium WebContentsView Mount Canvas */}
      <div
        ref={canvasRef}
        data-testid="in-app-browser-canvas"
        data-native-view-visible={!hideNativeView && Boolean(activeTab?.url) ? "true" : "false"}
        className="flex-1 relative bg-white dark:bg-[#0f1115] overflow-hidden"
      >
        {!activeTab?.url && (
          <div className="h-full flex flex-col items-center justify-center p-6 text-center space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-zinc-100 dark:bg-zinc-800/80 flex items-center justify-center">
              <Globe className="w-6 h-6 text-zinc-400" />
            </div>
            <div className="space-y-1">
              <h2 className="text-[15px] font-semibold">In-App Chromium Browser</h2>
              <p className="text-[12px] text-zinc-500 dark:text-zinc-400 max-w-xs leading-relaxed">
                {t(locale, "browser.emptyDesc")}
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-1.5">
              {["localhost:3000", "localhost:5173", "localhost:8080", "github.com"].map((shortcut) => (
                <button
                  key={shortcut}
                  type="button"
                  onClick={() => onNavigate(shortcut, false)}
                  className="px-3 py-1 rounded-full text-[11.5px] font-mono bg-zinc-100 dark:bg-zinc-800 hover:bg-indigo-500/15 hover:text-indigo-500 transition-colors cursor-pointer"
                >
                  {shortcut}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
});
