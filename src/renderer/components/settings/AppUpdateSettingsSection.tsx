import React, { useState } from "react";
import {
  AlertTriangle,
  ArrowUpCircle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import { t, type UiLocale } from "../../../shared/i18n.js";
import type { AppUpdateState } from "../../../shared/types.js";
import {
  MACOS_GATEKEEPER_FIX_COMMAND,
  formatBytes,
  formatPlatformArchLabel,
} from "../../../shared/updater.js";
import { handleLinkContextMenu, useLinkContextMenu } from "../LinkContextMenu.js";

export interface AppUpdateSettingsSectionProps {
  appUpdate: AppUpdateState;
  locale?: UiLocale;
  onCheckForUpdates?: () => void;
  onDownloadAndOpenUpdate?: () => void;
  onCancelUpdateDownload?: () => void;
  onOpenDownloadedUpdate?: () => void;
  onShowDownloadedUpdateInFolder?: () => void;
  onOpenUpdateReleasePage?: (url?: string) => void;
  onInstallAndRestartUpdate?: () => void;
  onSetApplyUpdateOnQuit?: (enabled: boolean) => void;
}

function formatUpdateTimestamp(iso: string | null, locale: UiLocale): string {
  if (!iso) return t(locale, "update.notCheckedYet");
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(locale === "ja" ? "ja-JP" : "en-US", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

function resolveUpdateErrorText(appUpdate: AppUpdateState, locale: UiLocale): string | null {
  if (!appUpdate.errorCode && !appUpdate.error) return null;
  switch (appUpdate.errorCode) {
    case "network":
      return t(locale, "update.errorNetwork");
    case "rate_limit":
      return t(locale, "update.errorRateLimit");
    case "no_release":
      return t(locale, "update.errorNoRelease");
    case "download_failed":
      return t(locale, "update.errorDownloadFailed");
    case "staging_failed":
      return t(locale, "update.errorStagingFailed");
    case "install_failed":
      return t(locale, "update.errorInstallFailed");
    case "dev_mode_blocked":
      return t(locale, "update.errorDevModeBlocked");
    case "open_failed":
      return t(locale, "update.errorOpenFailed");
    case "no_asset":
      return t(locale, "update.noAssetForPlatform", {
        platform: formatPlatformArchLabel(appUpdate.platform, appUpdate.arch),
      });
    default:
      return appUpdate.error;
  }
}

export const AppUpdateSettingsSection: React.FC<AppUpdateSettingsSectionProps> = ({
  appUpdate,
  locale = "ja",
  onCheckForUpdates,
  onDownloadAndOpenUpdate,
  onCancelUpdateDownload,
  onOpenDownloadedUpdate,
  onShowDownloadedUpdateInFolder,
  onOpenUpdateReleasePage,
  onInstallAndRestartUpdate,
  onSetApplyUpdateOnQuit,
}) => {
  const [copiedGatekeeperCmd, setCopiedGatekeeperCmd] = useState(false);
  const linkMenuCtx = useLinkContextMenu();
  const handleReleaseUrlContextMenu = (e: React.MouseEvent<HTMLElement>, url?: string) => {
    if (!linkMenuCtx || !url) return;
    handleLinkContextMenu(e, {
      href: url,
      onLinkContextMenu: linkMenuCtx.openLinkContextMenu,
    });
  };

  const handleCopyGatekeeperCmd = () => {
    void navigator.clipboard?.writeText(MACOS_GATEKEEPER_FIX_COMMAND);
    setCopiedGatekeeperCmd(true);
    setTimeout(() => {
      setCopiedGatekeeperCmd(false);
    }, 1800);
  };

  const isChecking = appUpdate.status === "checking";
  const isDownloading = appUpdate.status === "downloading";
  const isStaging = appUpdate.status === "staging";
  const isReadyToInstall = appUpdate.status === "ready_to_install";
  const isInstalling = appUpdate.status === "installing";
  const isDownloaded = appUpdate.status === "downloaded";
  const isAvailable = appUpdate.status === "available";
  const isUpToDate = appUpdate.status === "up_to_date";
  const isError = appUpdate.status === "error";
  const isBusyPreparing = isDownloading || isStaging || isInstalling;
  const isMacStageFlow = appUpdate.platform === "darwin";
  const canApplyStagedNow = appUpdate.canSelfUpdate && !appUpdate.isDevMode;
  const release = appUpdate.latestRelease;
  const asset = release?.selectedAsset ?? null;
  const progress = appUpdate.downloadProgress;
  const platformLabel = formatPlatformArchLabel(appUpdate.platform, appUpdate.arch);
  const localizedError = resolveUpdateErrorText(appUpdate, locale);

  const currentVersionDisplay = appUpdate.currentTag
    ? appUpdate.currentTag
    : appUpdate.currentCommitSha
      ? `v${appUpdate.currentVersion} (${appUpdate.currentCommitSha})`
      : `v${appUpdate.currentVersion}`;

  const statusBadge = (() => {
    if (isAvailable) {
      return {
        label: t(locale, "update.statusAvailable"),
        cls: "bg-indigo-500/15 text-indigo-600 dark:text-indigo-300",
      };
    }
    if (isDownloading) {
      return {
        label: t(locale, "update.statusDownloading"),
        cls: "bg-indigo-500/15 text-indigo-600 dark:text-indigo-300",
      };
    }
    if (isStaging) {
      return {
        label: t(locale, "update.statusStaging"),
        cls: "bg-indigo-500/15 text-indigo-600 dark:text-indigo-300",
      };
    }
    if (isReadyToInstall) {
      return {
        label: t(locale, "update.statusReadyToInstall"),
        cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
      };
    }
    if (isInstalling) {
      return {
        label: t(locale, "update.statusInstalling"),
        cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
      };
    }
    if (isDownloaded) {
      return {
        label: t(locale, "update.statusDownloaded"),
        cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
      };
    }
    if (isUpToDate) {
      return {
        label: t(locale, "update.statusUpToDate"),
        cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
      };
    }
    if (isError) {
      return {
        label: t(locale, "update.statusError"),
        cls: "bg-rose-500/15 text-rose-600 dark:text-rose-300",
      };
    }
    return null;
  })();

  return (
    <section
      data-testid="app-update-section"
      className="space-y-3"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5 flex-wrap">
            <ArrowUpCircle className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
            <span>{t(locale, "update.title")}</span>
            {statusBadge && (
              <span
                data-testid="app-update-status-badge"
                className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${statusBadge.cls}`}
              >
                {statusBadge.label}
              </span>
            )}
            {appUpdate.isDevMode && (
              <span
                data-testid="app-update-dev-badge"
                className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300"
              >
                {t(locale, "update.devModeBadge")}
              </span>
            )}
          </h3>
          <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 mt-0.5">
            {t(locale, "update.desc")}
          </p>
        </div>

        <button
          type="button"
          data-testid="app-update-check-btn"
          disabled={isChecking || isBusyPreparing}
          onClick={() => onCheckForUpdates?.()}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-medium bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer shrink-0"
        >
          <RefreshCw className={`w-3 h-3 ${isChecking ? "animate-spin" : ""}`} />
          <span>
            {isChecking ? t(locale, "update.checkingBtn") : t(locale, "update.checkBtn")}
          </span>
        </button>
      </div>

      <div className="p-3.5 rounded-xl bg-zinc-50/80 dark:bg-zinc-900/60 border border-zinc-200 dark:border-zinc-800 space-y-3">
        {/* Version summary row */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="space-y-0.5 min-w-0">
            <div className="text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">
              {t(locale, "update.currentVersionLabel")}
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <code
                data-testid="app-update-current-version"
                className="text-[12px] font-mono font-semibold text-zinc-900 dark:text-zinc-100"
              >
                {currentVersionDisplay}
              </code>
              <span className="px-1.5 py-0.5 rounded bg-zinc-200/70 dark:bg-zinc-800 text-[10px] font-mono text-zinc-600 dark:text-zinc-400">
                {platformLabel}
              </span>
            </div>
          </div>

          <div className="text-right space-y-0.5">
            {release && (
              <div className="text-[11px] font-mono text-zinc-700 dark:text-zinc-300">
                <span className="text-zinc-400 mr-1">{t(locale, "update.latestVersionLabel")}:</span>
                <span data-testid="app-update-latest-version" className="font-semibold">
                  {release.tagName}
                </span>
              </div>
            )}
            <div className="text-[10.5px] text-zinc-400">
              {t(locale, "update.lastChecked", {
                time: formatUpdateTimestamp(appUpdate.lastCheckedAt, locale),
              })}
            </div>
          </div>
        </div>

        {/* Dev mode info notice */}
        {appUpdate.isDevMode && (
          <div
            data-testid="app-update-dev-mode-notice"
            className="flex items-start gap-2 px-2.5 py-2 rounded-lg bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-800 dark:text-amber-200 leading-relaxed"
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{t(locale, "update.devModeHint")}</span>
          </div>
        )}

        {/* Up-to-date message */}
        {isUpToDate && (
          <div
            data-testid="app-update-uptodate"
            className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-[11.5px] text-emerald-700 dark:text-emerald-300"
          >
            <div className="flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>{t(locale, "update.upToDateMessage")}</span>
            </div>
            <button
              type="button"
              onClick={() => onOpenUpdateReleasePage?.(release?.htmlUrl)}
              onContextMenu={(e) => handleReleaseUrlContextMenu(e, release?.htmlUrl)}
              className="inline-flex items-center gap-1 text-[11px] font-medium hover:underline cursor-pointer shrink-0"
            >
              <span>{t(locale, "update.openReleasePageBtn")}</span>
              <ExternalLink className="w-3 h-3" />
            </button>
          </div>
        )}

        {/* Release details when update is available / downloading / staging / ready_to_install / installing / downloaded */}
        {release &&
          (appUpdate.updateAvailable ||
            isDownloading ||
            isStaging ||
            isReadyToInstall ||
            isInstalling ||
            isDownloaded) && (
            <div className="space-y-2.5 pt-1 border-t border-zinc-200/80 dark:border-zinc-800">
              {/* Release notes excerpt */}
              {release.notesExcerpt && (
                <div className="space-y-1">
                  <div className="text-[10.5px] font-semibold text-zinc-500 dark:text-zinc-400">
                    {t(locale, "update.releaseNotesTitle")}
                  </div>
                  <pre
                    data-testid="app-update-release-notes"
                    className="text-[11px] font-sans whitespace-pre-wrap break-words text-zinc-700 dark:text-zinc-300 bg-white/90 dark:bg-zinc-950/70 border border-zinc-200/80 dark:border-zinc-800 rounded-lg p-2.5 max-h-36 overflow-y-auto leading-relaxed"
                  >
                    {release.notesExcerpt}
                  </pre>
                </div>
              )}

              {/* Selected installer asset info */}
              {asset ? (
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-600 dark:text-zinc-300">
                    <span className="text-zinc-400 shrink-0">
                      {t(locale, "update.selectedAssetLabel")}:
                    </span>
                    <span
                      data-testid="app-update-selected-asset"
                      className="font-mono truncate"
                      title={asset.name}
                    >
                      {asset.name}
                      {asset.size > 0 ? ` (${formatBytes(asset.size)})` : ""}
                    </span>
                  </div>
                  {appUpdate.targetAppPath && (
                    <div className="flex items-center justify-between gap-2 text-[10.5px] text-zinc-500 dark:text-zinc-400">
                      <span className="shrink-0">{t(locale, "update.targetAppPathLabel")}:</span>
                      <code
                        data-testid="app-update-target-path"
                        className="font-mono truncate"
                        title={appUpdate.targetAppPath}
                      >
                        {appUpdate.targetAppPath}
                      </code>
                    </div>
                  )}
                </div>
              ) : (
                <div className="px-2.5 py-2 rounded-lg bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-800 dark:text-amber-200">
                  {t(locale, "update.noAssetForPlatform", { platform: platformLabel })}
                </div>
              )}

              {/* macOS non-blocking background preparation hint */}
              {isMacStageFlow && isAvailable && asset && (
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
                  {t(locale, "update.prepareHintMac")}
                </div>
              )}

              {/* Download progress bar */}
              {isDownloading && progress && (
                <div data-testid="app-update-progress" className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-indigo-600 dark:text-indigo-300 font-medium tabular-nums">
                    <span className="inline-flex items-center gap-1.5">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      {progress.percent !== null && progress.totalBytes
                        ? t(locale, "update.downloadingProgress", {
                            percent: progress.percent,
                            downloaded: formatBytes(progress.downloadedBytes),
                            total: formatBytes(progress.totalBytes),
                          })
                        : t(locale, "update.downloadingProgressIndeterminate", {
                            downloaded: formatBytes(progress.downloadedBytes),
                          })}
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                    <div
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={progress.percent ?? undefined}
                      className={`h-full rounded-full bg-indigo-500 transition-all duration-150 ${
                        progress.percent === null ? "w-1/2 animate-pulse" : ""
                      }`}
                      style={
                        progress.percent !== null
                          ? { width: `${Math.max(2, Math.min(100, progress.percent))}%` }
                          : undefined
                      }
                    />
                  </div>
                </div>
              )}

              {/* Background staging (extracting & verifying .app) progress */}
              {isStaging && (
                <div data-testid="app-update-staging-progress" className="space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] text-indigo-600 dark:text-indigo-300 font-medium">
                    <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                    <span>{t(locale, "update.stagingProgress")}</span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                    <div
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      className="h-full w-2/3 rounded-full bg-indigo-500 animate-pulse"
                    />
                  </div>
                </div>
              )}

              {/* Ready to install (staged macOS .app verified) */}
              {(isReadyToInstall || isInstalling) && (
                <div
                  data-testid="app-update-ready-hint"
                  className="px-2.5 py-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-[11px] text-emerald-700 dark:text-emerald-300 space-y-2 leading-relaxed"
                >
                  <div className="flex items-start gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>
                      {canApplyStagedNow
                        ? t(locale, "update.readyToInstallHint", {
                            tag: appUpdate.stagedVersionTag ?? release.tagName,
                          })
                        : t(locale, "update.readyToInstallDevModeHint", {
                            tag: appUpdate.stagedVersionTag ?? release.tagName,
                          })}
                    </span>
                  </div>

                  {canApplyStagedNow && (
                    <label
                      data-testid="app-update-apply-on-quit-toggle"
                      className="flex items-start gap-2 pt-1.5 border-t border-emerald-500/20 cursor-pointer select-none"
                    >
                      <input
                        type="checkbox"
                        checked={appUpdate.applyOnQuit}
                        disabled={isInstalling}
                        onChange={(e) => onSetApplyUpdateOnQuit?.(e.target.checked)}
                        className="mt-0.5 rounded border-emerald-500/50 text-emerald-600 focus:ring-emerald-500"
                      />
                      <span className="space-y-0.5">
                        <span className="block font-medium text-emerald-800 dark:text-emerald-200">
                          {t(locale, "update.applyOnQuitLabel")}
                        </span>
                        <span className="block text-[10.5px] text-emerald-700/80 dark:text-emerald-300/80">
                          {t(locale, "update.applyOnQuitHint")}
                        </span>
                      </span>
                    </label>
                  )}
                </div>
              )}

              {/* Downloaded hint (non-macOS or external installer fallback) */}
              {isDownloaded && (
                <div
                  data-testid="app-update-downloaded-hint"
                  className="px-2.5 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-[11px] text-emerald-700 dark:text-emerald-300 leading-relaxed"
                >
                  <div>
                    {appUpdate.openedInstaller
                      ? t(locale, "update.downloadedOpenedHint")
                      : t(locale, "update.downloadedManualHint")}
                  </div>
                  {appUpdate.platform === "darwin" && (
                    <div
                      data-testid="app-update-macos-gatekeeper-hint"
                      className="mt-2 pt-2 border-t border-emerald-500/20 space-y-1 text-[10.5px] text-emerald-800/90 dark:text-emerald-200/85"
                    >
                      <div>{t(locale, "update.macosGatekeeperHint")}</div>
                      <div className="flex items-center gap-1.5">
                        <code
                          data-testid="app-update-macos-gatekeeper-cmd"
                          className="flex-1 min-w-0 truncate px-2 py-1 rounded-md bg-white/80 dark:bg-zinc-950/70 border border-emerald-500/25 font-mono text-[10.5px] text-zinc-800 dark:text-zinc-200 select-all"
                        >
                          {MACOS_GATEKEEPER_FIX_COMMAND}
                        </code>
                        <button
                          type="button"
                          data-testid="app-update-copy-gatekeeper-cmd"
                          aria-label={t(locale, "update.copyCommandAria")}
                          onClick={handleCopyGatekeeperCmd}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10px] font-medium bg-white/90 dark:bg-zinc-900 border border-emerald-500/30 hover:border-emerald-500/60 text-zinc-700 dark:text-zinc-200 cursor-pointer shrink-0 transition-colors"
                        >
                          {copiedGatekeeperCmd ? (
                            <Check className="w-3 h-3 text-emerald-500" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          <span>
                            {copiedGatekeeperCmd
                              ? t(locale, "remote.copiedBtn")
                              : t(locale, "remote.copyBtn")}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Action buttons */}
              <div className="flex items-center gap-2 flex-wrap pt-0.5">
                {isAvailable && asset && (
                  <button
                    type="button"
                    data-testid="app-update-download-btn"
                    onClick={() => onDownloadAndOpenUpdate?.()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11.5px] font-semibold bg-indigo-600 hover:bg-indigo-500 text-white shadow-xs transition-colors cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>
                      {isMacStageFlow
                        ? t(locale, "update.prepareUpdateBtn")
                        : t(locale, "update.downloadAndOpenBtn")}
                    </span>
                  </button>
                )}

                {(isDownloading || isStaging) && (
                  <button
                    type="button"
                    data-testid="app-update-cancel-btn"
                    onClick={() => onCancelUpdateDownload?.()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11.5px] font-medium bg-zinc-200/80 dark:bg-zinc-800 hover:bg-zinc-300/80 dark:hover:bg-zinc-700 text-zinc-800 dark:text-zinc-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>{t(locale, "update.cancelDownloadBtn")}</span>
                  </button>
                )}

                {(isReadyToInstall || isInstalling) && (
                  <button
                    type="button"
                    data-testid="app-update-restart-apply-btn"
                    disabled={!canApplyStagedNow || isInstalling}
                    onClick={() => onInstallAndRestartUpdate?.()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11.5px] font-semibold bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white shadow-xs transition-colors cursor-pointer"
                  >
                    {isInstalling ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {isInstalling
                        ? t(locale, "update.restartingBtn")
                        : t(locale, "update.restartAndUpdateBtn")}
                    </span>
                  </button>
                )}

                {isDownloaded && (
                  <>
                    <button
                      type="button"
                      data-testid="app-update-open-installer-btn"
                      onClick={() => onOpenDownloadedUpdate?.()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11.5px] font-semibold bg-emerald-600 hover:bg-emerald-500 text-white shadow-xs transition-colors cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>{t(locale, "update.openInstallerBtn")}</span>
                    </button>
                    <button
                      type="button"
                      data-testid="app-update-show-folder-btn"
                      onClick={() => onShowDownloadedUpdateInFolder?.()}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 hover:border-indigo-500/60 text-zinc-700 dark:text-zinc-200 cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>{t(locale, "update.showInFolderBtn")}</span>
                    </button>
                  </>
                )}

                <button
                  type="button"
                  data-testid="app-update-open-release-btn"
                  onClick={() => onOpenUpdateReleasePage?.(release.htmlUrl)}
                  onContextMenu={(e) => handleReleaseUrlContextMenu(e, release.htmlUrl)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 hover:border-indigo-500/60 text-zinc-700 dark:text-zinc-200 cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>{t(locale, "update.openReleasePageBtn")}</span>
                </button>
              </div>
            </div>
          )}

        {/* Error notice with fallback button */}
        {(isError ||
          (isDownloaded && appUpdate.errorCode === "open_failed") ||
          (isReadyToInstall && Boolean(appUpdate.errorCode))) &&
          localizedError && (
            <div
              data-testid="app-update-error"
              className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[11.5px] text-rose-700 dark:text-rose-300 space-y-2"
            >
              <div className="flex items-start gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <div className="space-y-0.5 min-w-0">
                  <div>{localizedError}</div>
                  {appUpdate.error && appUpdate.error !== localizedError && (
                    <div className="text-[10.5px] font-mono opacity-80 break-all">
                      {appUpdate.error}
                    </div>
                  )}
                </div>
              </div>
              {isError && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onCheckForUpdates?.()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-white dark:bg-zinc-900 border border-rose-300 dark:border-rose-700/60 hover:bg-rose-50 dark:hover:bg-rose-950/50 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>{t(locale, "common.retry")}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="app-update-error-release-btn"
                    onClick={() => onOpenUpdateReleasePage?.(release?.htmlUrl)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-medium bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:border-indigo-500/60 cursor-pointer"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>{t(locale, "update.openReleasePageBtn")}</span>
                  </button>
                </div>
              )}
            </div>
          )}
      </div>
    </section>
  );
};
