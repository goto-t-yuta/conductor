import React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderOpen,
  Laptop,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import type { AppUpdateState, TailnetStateSnapshot } from "../../../shared/types.js";
import { t, type UiLocale } from "../../../shared/i18n.js";

export interface ChatBannersProps {
  locale: UiLocale;
  appUpdate?: AppUpdateState | null;
  updateBannerDismissed?: boolean;
  tailnet?: TailnetStateSnapshot;
  lastErrorBanner?: string | null;
  onDismissUpdateBanner?: () => void;
  onDownloadAndOpenUpdate?: () => void;
  onOpenDownloadedUpdate?: () => void;
  onShowDownloadedUpdateInFolder?: () => void;
  onOpenUpdateReleasePage?: (url?: string) => void;
  onInstallAndRestartUpdate?: () => void;
  onOpenSettings?: () => void;
  onReconnect: () => void;
  onOpenTailnetSettings?: () => void;
  onSelectTailnetNode?: (nodeId: string) => void;
  onDismissError: () => void;
}

export const ChatBanners: React.FC<ChatBannersProps> = React.memo(({
  locale,
  appUpdate = null,
  updateBannerDismissed = false,
  tailnet,
  lastErrorBanner,
  onDismissUpdateBanner,
  onDownloadAndOpenUpdate,
  onOpenDownloadedUpdate,
  onShowDownloadedUpdateInFolder,
  onOpenUpdateReleasePage,
  onInstallAndRestartUpdate,
  onOpenSettings,
  onReconnect,
  onOpenTailnetSettings,
  onSelectTailnetNode,
  onDismissError,
}) => {
  const showUpdateBanner = Boolean(
    appUpdate &&
      appUpdate.latestRelease &&
      !updateBannerDismissed &&
      (appUpdate.status === "available" ||
        appUpdate.status === "downloading" ||
        appUpdate.status === "staging" ||
        appUpdate.status === "ready_to_install" ||
        appUpdate.status === "installing" ||
        appUpdate.status === "downloaded"),
  );

  if (!showUpdateBanner && !tailnet?.isRemote && !lastErrorBanner) {
    return null;
  }

  return (
    <>
      {/* Subtle App Update Banner */}
      {showUpdateBanner && appUpdate && appUpdate.latestRelease && (
        <div
          data-testid="app-update-banner"
          className={`flex items-center gap-2 px-4 py-1.5 text-[11.5px] border-b shrink-0 ${
            appUpdate.status === "ready_to_install" || appUpdate.status === "installing"
              ? "bg-emerald-500/10 dark:bg-emerald-500/12 text-emerald-800 dark:text-emerald-200 border-emerald-500/25"
              : "bg-indigo-500/8 dark:bg-indigo-500/12 text-indigo-700 dark:text-indigo-200 border-indigo-500/20"
          }`}
        >
          {appUpdate.status === "downloading" ||
          appUpdate.status === "staging" ||
          appUpdate.status === "installing" ? (
            <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin text-indigo-500" />
          ) : appUpdate.status === "ready_to_install" || appUpdate.status === "downloaded" ? (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-emerald-500" />
          ) : (
            <Download className="w-3.5 h-3.5 shrink-0 text-indigo-500" />
          )}

          <span className="flex-1 min-w-0 truncate font-medium">
            {appUpdate.status === "downloading"
              ? appUpdate.downloadProgress?.percent !== null &&
                appUpdate.downloadProgress?.percent !== undefined
                ? t(locale, "update.bannerDownloading", {
                    tag: appUpdate.latestRelease.tagName,
                    percent: appUpdate.downloadProgress.percent,
                  })
                : t(locale, "update.bannerDownloadingIndeterminate", {
                    tag: appUpdate.latestRelease.tagName,
                  })
              : appUpdate.status === "staging"
                ? t(locale, "update.bannerStaging", {
                    tag: appUpdate.latestRelease.tagName,
                  })
                : appUpdate.status === "ready_to_install"
                  ? `${t(locale, "update.bannerReadyToInstall", {
                      tag: appUpdate.stagedVersionTag ?? appUpdate.latestRelease.tagName,
                    })}${
                      appUpdate.applyOnQuit && appUpdate.canSelfUpdate && !appUpdate.isDevMode
                        ? t(locale, "update.bannerReadyApplyOnQuitSuffix")
                        : ""
                    }`
                  : appUpdate.status === "installing"
                    ? t(locale, "update.bannerInstalling", {
                        tag: appUpdate.stagedVersionTag ?? appUpdate.latestRelease.tagName,
                      })
                    : appUpdate.status === "downloaded"
                      ? t(locale, "update.bannerDownloaded", {
                          tag: appUpdate.latestRelease.tagName,
                        })
                      : t(locale, "update.bannerAvailable", {
                          tag: appUpdate.latestRelease.tagName,
                        })}
          </span>

          <div className="flex items-center gap-1.5 shrink-0">
            {appUpdate.status === "available" &&
              appUpdate.latestRelease.selectedAsset &&
              onDownloadAndOpenUpdate && (
                <button
                  type="button"
                  data-testid="app-update-banner-download-btn"
                  onClick={onDownloadAndOpenUpdate}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-indigo-600 hover:bg-indigo-500 text-white transition-colors cursor-pointer"
                >
                  <Download className="w-3 h-3" />
                  <span>
                    {appUpdate.platform === "darwin"
                      ? t(locale, "update.prepareUpdateBtn")
                      : t(locale, "update.downloadAndOpenBtn")}
                  </span>
                </button>
              )}

            {appUpdate.status === "ready_to_install" && onInstallAndRestartUpdate && (
              <button
                type="button"
                data-testid="app-update-banner-restart-btn"
                disabled={!appUpdate.canSelfUpdate || appUpdate.isDevMode}
                onClick={onInstallAndRestartUpdate}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white transition-colors cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                <span>{t(locale, "update.restartAndUpdateBtn")}</span>
              </button>
            )}

            {appUpdate.status === "downloaded" && onOpenDownloadedUpdate && (
              <button
                type="button"
                data-testid="app-update-banner-open-btn"
                onClick={onOpenDownloadedUpdate}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition-colors cursor-pointer"
              >
                <Download className="w-3 h-3" />
                <span>{t(locale, "update.openInstallerBtn")}</span>
              </button>
            )}

            {appUpdate.status === "downloaded" && onShowDownloadedUpdateInFolder && (
              <button
                type="button"
                onClick={onShowDownloadedUpdateInFolder}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-white/80 dark:bg-zinc-800/80 border border-indigo-500/25 hover:border-indigo-500/50 transition-colors cursor-pointer"
              >
                <FolderOpen className="w-3 h-3" />
                <span>{t(locale, "update.showInFolderBtn")}</span>
              </button>
            )}

            {onOpenSettings && (
              <button
                type="button"
                data-testid="app-update-banner-details-btn"
                onClick={onOpenSettings}
                className="px-2 py-0.5 rounded-md text-[11px] font-medium hover:bg-indigo-500/15 transition-colors cursor-pointer"
              >
                {t(locale, "update.bannerDetailsBtn")}
              </button>
            )}

            {onOpenUpdateReleasePage && (
              <button
                type="button"
                onClick={() => onOpenUpdateReleasePage(appUpdate.latestRelease?.htmlUrl)}
                title={t(locale, "update.openReleasePageBtn")}
                className="p-1 rounded hover:bg-indigo-500/15 transition-colors cursor-pointer"
              >
                <ExternalLink className="w-3 h-3" />
              </button>
            )}

            {onDismissUpdateBanner &&
              appUpdate.status !== "downloading" &&
              appUpdate.status !== "staging" &&
              appUpdate.status !== "installing" && (
                <button
                  type="button"
                  data-testid="app-update-banner-dismiss-btn"
                  onClick={onDismissUpdateBanner}
                  aria-label={t(locale, "update.bannerDismissAria")}
                  className="p-0.5 rounded hover:bg-indigo-500/15 transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
          </div>
        </div>
      )}

      {/* Remote Tailnet Target Banner */}
      {tailnet?.isRemote && (
        <div
          data-testid="tailnet-remote-banner"
          className={`flex items-center gap-2 px-4 py-1.5 text-[11.5px] border-b shrink-0 ${
            tailnet.connectionState === "auth_error" || tailnet.connectionState === "error"
              ? "bg-amber-500/10 text-amber-800 dark:text-amber-200 border-amber-500/25"
              : "bg-indigo-500/10 text-indigo-800 dark:text-indigo-200 border-indigo-500/25"
          }`}
        >
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              tailnet.connectionState === "connected"
                ? "bg-emerald-500"
                : tailnet.connectionState === "connecting" ||
                    tailnet.connectionState === "reconnecting"
                  ? "bg-indigo-500 animate-pulse"
                  : "bg-amber-500"
            }`}
          />
          <span className="font-semibold truncate">
            {t(locale, "tailnet.remoteBannerTitle", {
              label: tailnet.activeNodeLabel,
            })}
          </span>
          {tailnet.activeNodeUrl && (
            <span className="font-mono text-[10.5px] opacity-75 truncate hidden @[560px]:inline">
              {tailnet.activeNodeUrl}
            </span>
          )}
          <div className="ml-auto flex items-center gap-1.5 shrink-0">
            {tailnet.connectionState !== "connected" && (
              <button
                type="button"
                data-testid="tailnet-banner-reconnect-btn"
                onClick={onReconnect}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-white/80 dark:bg-zinc-900/80 border border-current/20 hover:opacity-90 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                <span>{t(locale, "tailnet.reconnectBtn")}</span>
              </button>
            )}
            {onOpenTailnetSettings && (
              <button
                type="button"
                data-testid="tailnet-banner-manage-btn"
                onClick={onOpenTailnetSettings}
                className="px-2 py-0.5 rounded-md text-[11px] font-medium hover:bg-indigo-500/15 cursor-pointer"
              >
                {t(locale, "settings.tailnetTabTitle")}
              </button>
            )}
            {onSelectTailnetNode && (
              <button
                type="button"
                data-testid="tailnet-banner-local-btn"
                onClick={() => onSelectTailnetNode("local")}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 hover:opacity-90 cursor-pointer"
              >
                <Laptop className="w-3 h-3" />
                <span>{t(locale, "tailnet.switchToLocalBtn")}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Error banner */}
      {lastErrorBanner && (
        <div className="flex items-center gap-2 px-4 py-2 text-[12px] bg-rose-500/10 text-rose-600 dark:text-rose-400 border-b border-rose-500/20 min-w-0 shrink-0">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span className="flex-1 min-w-0 truncate">{lastErrorBanner}</span>
          <button type="button" onClick={onDismissError} className="p-0.5 cursor-pointer shrink-0">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </>
  );
});
