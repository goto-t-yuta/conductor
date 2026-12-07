import React from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  Link2,
  Power,
  QrCode,
  RefreshCw,
} from "lucide-react";
import { t, type UiLocale } from "../../../shared/i18n.js";
import {
  ANDROID_APK_DOWNLOAD_URL,
  ANDROID_RELEASES_PAGE_URL,
  type PairingEndpoints,
  type PairingTransportMode,
  type ResolvedPairingTarget,
  type TailscaleAddressKind,
} from "../../../shared/remote-access.js";
import { getGlobalLinkContextMenu, handleLinkContextMenu } from "../LinkContextMenu.js";
import { QrCodeSvg } from "../QrCodeSvg.js";

export interface RemoteAccessQrPanelProps {
  locale: UiLocale;
  isRunning: boolean;
  pairingEndpoints: PairingEndpoints;
  pairingTarget: ResolvedPairingTarget;
  activeEndpointBadge: string | null;
  copiedKey: string | null;
  onCopyText: (key: string, value: string | null | undefined) => void;
  onSelectTransport: (transport: PairingTransportMode) => void;
  onSelectTailscaleKind: (kind: TailscaleAddressKind) => void;
  onRefreshRemoteAccessStatus?: () => void;
  onSetRemoteAccessEnabled?: (enabled: boolean) => void;
  onOpenExternalLink: (e: React.MouseEvent<HTMLAnchorElement>, url: string) => void;
}

export const RemoteAccessQrPanel: React.FC<RemoteAccessQrPanelProps> = ({
  locale,
  isRunning,
  pairingEndpoints,
  pairingTarget,
  activeEndpointBadge,
  copiedKey,
  onCopyText,
  onSelectTransport,
  onSelectTailscaleKind,
  onRefreshRemoteAccessStatus,
  onSetRemoteAccessEnabled,
  onOpenExternalLink,
}) => {
  const handleQrLinkContextMenu = (e: React.MouseEvent<HTMLAnchorElement>, url: string) => {
    const linkMenuCtx = getGlobalLinkContextMenu();
    if (!linkMenuCtx) return;
    handleLinkContextMenu(e, {
      href: url,
      onLinkContextMenu: linkMenuCtx.openLinkContextMenu,
    });
  };
  return (
  <div
    data-testid="remote-access-qr-panel"
    className="p-3.5 rounded-xl bg-zinc-50/80 dark:bg-zinc-900/60 border border-zinc-200 dark:border-zinc-800 space-y-3"
  >
    <div className="flex items-start gap-2">
      <QrCode className="w-4 h-4 text-indigo-500 shrink-0 mt-0.5" />
      <div className="min-w-0">
        <h4 className="text-[12px] font-semibold text-zinc-900 dark:text-zinc-100">
          {t(locale, "remote.qrHeading")}
        </h4>
        <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
          {t(locale, "remote.qrSubheading")}
        </p>
      </div>
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      {/* Step 1: Android APK Download QR */}
      <div
        data-testid="remote-access-qr-download-card"
        className="flex flex-col justify-between gap-2.5 p-3 rounded-xl bg-white dark:bg-zinc-950/80 border border-zinc-200 dark:border-zinc-800"
      >
        <div className="space-y-1">
          <div className="flex items-center gap-1.5">
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-indigo-500/12 text-indigo-600 dark:text-indigo-300 shrink-0 whitespace-nowrap">
              <Download className="w-2.5 h-2.5" />
              <span>{t(locale, "remote.step1Badge")}</span>
            </span>
            <span className="text-[12px] font-semibold text-zinc-900 dark:text-zinc-100">
              {t(locale, "remote.step1Title")}
            </span>
          </div>
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
            {t(locale, "remote.step1Desc")}
          </p>
        </div>

        <div className="flex justify-center py-1">
          <QrCodeSvg
            value={ANDROID_APK_DOWNLOAD_URL}
            size={136}
            ariaLabel={t(locale, "remote.step1QrAria")}
            testId="remote-access-qr-download"
          />
        </div>

        <div className="space-y-1.5">
          <a
            href={ANDROID_APK_DOWNLOAD_URL}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="remote-access-apk-url"
            title={ANDROID_APK_DOWNLOAD_URL}
            onClick={(e) => onOpenExternalLink(e, ANDROID_APK_DOWNLOAD_URL)}
            onContextMenu={(e) => handleQrLinkContextMenu(e, ANDROID_APK_DOWNLOAD_URL)}
            className="block px-2 py-1.5 rounded-md bg-zinc-100/90 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 hover:border-indigo-500/50 font-mono text-[9.5px] leading-snug break-all text-indigo-600 dark:text-indigo-400 hover:underline"
          >
            {ANDROID_APK_DOWNLOAD_URL}
          </a>
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              data-testid="remote-access-apk-copy"
              onClick={() => onCopyText("apkUrl", ANDROID_APK_DOWNLOAD_URL)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[10.5px] font-medium bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 hover:border-indigo-500/60 text-zinc-700 dark:text-zinc-200 cursor-pointer shrink-0"
            >
              {copiedKey === "apkUrl" ? (
                <Check className="w-3 h-3 text-emerald-500" />
              ) : (
                <Copy className="w-3 h-3" />
              )}
              <span>
                {copiedKey === "apkUrl"
                  ? t(locale, "remote.copiedBtn")
                  : t(locale, "remote.step1CopyUrl")}
              </span>
            </button>
            <a
              href={ANDROID_RELEASES_PAGE_URL}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="remote-access-releases-link"
              onClick={(e) => onOpenExternalLink(e, ANDROID_RELEASES_PAGE_URL)}
              onContextMenu={(e) => handleQrLinkContextMenu(e, ANDROID_RELEASES_PAGE_URL)}
              className="inline-flex items-center gap-1 text-[10px] text-zinc-500 dark:text-zinc-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:underline transition-colors shrink-0"
            >
              <span>{t(locale, "remote.step1ReleasesLink")}</span>
              <ExternalLink className="w-2.5 h-2.5 shrink-0" />
            </a>
          </div>
        </div>
      </div>

      {/* Step 2: Desktop Pairing QR */}
      <div
        data-testid="remote-access-qr-pair-card"
        className="flex flex-col justify-between gap-2.5 p-3 rounded-xl bg-white dark:bg-zinc-950/80 border border-zinc-200 dark:border-zinc-800"
      >
        <div className="space-y-1">
          <div className="flex items-center gap-1.5">
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 shrink-0 whitespace-nowrap">
              <Link2 className="w-2.5 h-2.5" />
              <span>{t(locale, "remote.step2Badge")}</span>
            </span>
            <span className="text-[12px] font-semibold text-zinc-900 dark:text-zinc-100">
              {t(locale, "remote.step2Title")}
            </span>
          </div>
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400 leading-relaxed">
            {isRunning
              ? t(locale, "remote.step2DescActive")
              : t(locale, "remote.step2DisabledDesc")}
          </p>
        </div>

        {isRunning ? (
          <div className="flex-1 flex flex-col justify-between gap-2">
            {/* Tailscale / LAN endpoint selector */}
            <div className="space-y-1.5">
              <div
                role="tablist"
                aria-label={t(locale, "remote.step2EndpointSelectorAria")}
                data-testid="remote-access-qr-endpoint-selector"
                className="grid grid-cols-2 p-0.5 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800"
              >
                <button
                  type="button"
                  role="tab"
                  data-testid="remote-access-qr-mode-tailscale"
                  aria-selected={pairingTarget.transport === "tailscale"}
                  onClick={() => onSelectTransport("tailscale")}
                  className={`inline-flex items-center justify-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                    pairingTarget.transport === "tailscale"
                      ? "bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs"
                      : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      pairingEndpoints.hasTailscale
                        ? "bg-emerald-500"
                        : "bg-amber-400 dark:bg-amber-500/80"
                    }`}
                  />
                  <span>{t(locale, "remote.step2ModeTailscale")}</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  data-testid="remote-access-qr-mode-lan"
                  aria-selected={pairingTarget.transport === "lan"}
                  onClick={() => onSelectTransport("lan")}
                  className={`inline-flex items-center justify-center gap-1.5 px-2 py-1 rounded-md text-[11px] font-semibold transition-colors cursor-pointer ${
                    pairingTarget.transport === "lan"
                      ? "bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs"
                      : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                      pairingEndpoints.lanUrl
                        ? "bg-indigo-500"
                        : "bg-zinc-300 dark:bg-zinc-600"
                    }`}
                  />
                  <span>{t(locale, "remote.step2ModeLan")}</span>
                </button>
              </div>

              {/* Tailscale IP / MagicDNS sub-selector when both are detected */}
              {pairingTarget.transport === "tailscale" &&
                pairingEndpoints.hasBothTailscaleEndpoints && (
                  <div
                    role="group"
                    aria-label={t(locale, "remote.step2TailscaleVariantAria")}
                    data-testid="remote-access-qr-tailscale-variant"
                    className="flex items-center justify-center gap-1"
                  >
                    <button
                      type="button"
                      data-testid="remote-access-qr-tailscale-ip-btn"
                      aria-pressed={pairingTarget.tailscaleAddressKind === "ip"}
                      onClick={() => onSelectTailscaleKind("ip")}
                      className={`px-2 py-0.5 rounded-full text-[10px] font-medium border transition-colors cursor-pointer ${
                        pairingTarget.tailscaleAddressKind === "ip"
                          ? "bg-emerald-500/12 border-emerald-500/40 text-emerald-700 dark:text-emerald-300"
                          : "bg-zinc-50 dark:bg-zinc-900 border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                      }`}
                    >
                      {t(locale, "remote.step2TailscaleIpBtn")}
                    </button>
                    <button
                      type="button"
                      data-testid="remote-access-qr-tailscale-magicdns-btn"
                      aria-pressed={pairingTarget.tailscaleAddressKind === "magicdns"}
                      onClick={() => onSelectTailscaleKind("magicdns")}
                      className={`px-2 py-0.5 rounded-full text-[10px] font-medium border transition-colors cursor-pointer ${
                        pairingTarget.tailscaleAddressKind === "magicdns"
                          ? "bg-emerald-500/12 border-emerald-500/40 text-emerald-700 dark:text-emerald-300"
                          : "bg-zinc-50 dark:bg-zinc-900 border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                      }`}
                    >
                      {t(locale, "remote.step2MagicDnsBtn")}
                    </button>
                  </div>
                )}
            </div>

            {pairingTarget.linkUri && pairingTarget.url ? (
              <>
                <div
                  className="flex justify-center py-0.5"
                  data-pairing-uri={pairingTarget.linkUri}
                >
                  <QrCodeSvg
                    value={pairingTarget.linkUri}
                    size={136}
                    ariaLabel={t(locale, "remote.step2QrAria")}
                    testId="remote-access-qr-pair"
                  />
                </div>

                <div className="space-y-1.5">
                  {/* Current endpoint URL below QR */}
                  <div
                    data-testid="remote-access-qr-endpoint-url"
                    className="px-2 py-1.5 rounded-md bg-zinc-100/90 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[9.5px] font-medium text-zinc-500 dark:text-zinc-400">
                        {t(locale, "remote.step2CurrentUrlLabel")}
                      </span>
                      {activeEndpointBadge && (
                        <span
                          data-testid="remote-access-qr-endpoint-badge"
                          className={`px-1.5 py-0.25 rounded text-[9px] font-semibold ${
                            pairingTarget.transport === "tailscale"
                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                              : "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300"
                          }`}
                        >
                          {activeEndpointBadge}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <code className="flex-1 min-w-0 break-all font-mono text-[9.5px] leading-snug text-zinc-800 dark:text-zinc-200">
                        {pairingTarget.url}
                      </code>
                      <button
                        type="button"
                        data-testid="remote-access-qr-copy-url"
                        onClick={() => onCopyText("qrEndpointUrl", pairingTarget.url)}
                        aria-label={t(locale, "remote.copyBtn")}
                        className="p-1 rounded bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 hover:border-indigo-500/60 text-zinc-600 dark:text-zinc-300 cursor-pointer shrink-0"
                      >
                        {copiedKey === "qrEndpointUrl" ? (
                          <Check className="w-2.5 h-2.5 text-emerald-500" />
                        ) : (
                          <Copy className="w-2.5 h-2.5" />
                        )}
                      </button>
                    </div>
                  </div>

                  {!pairingEndpoints.hasTailscale && (
                    <div
                      data-testid="remote-access-qr-tailscale-warning"
                      className="flex items-start gap-1.5 px-2 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[10px] text-amber-700 dark:text-amber-300 leading-snug"
                    >
                      <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                      <span>{t(locale, "remote.step2TailscaleLanHint")}</span>
                    </div>
                  )}
                  <p className="text-[10px] text-zinc-500 dark:text-zinc-400 leading-snug">
                    {t(locale, "remote.step2TokenHint")}
                  </p>
                </div>
              </>
            ) : pairingTarget.transport === "tailscale" ? (
              <div
                data-testid="remote-access-qr-tailscale-unavailable"
                className="flex-1 flex flex-col items-center justify-center gap-2 py-4 px-3 rounded-xl border border-dashed border-amber-400/60 dark:border-amber-600/50 bg-amber-500/5 text-center"
              >
                <AlertTriangle className="w-6 h-6 text-amber-500" />
                <div
                  data-testid="remote-access-qr-tailscale-warning"
                  className="space-y-1"
                >
                  <div className="text-[11.5px] font-semibold text-amber-800 dark:text-amber-200">
                    {t(locale, "remote.step2TailscaleUnavailableTitle")}
                  </div>
                  <p className="text-[10.5px] text-amber-700/90 dark:text-amber-300/90 leading-snug">
                    {t(locale, "remote.step2TailscaleUnavailableDesc")}
                  </p>
                </div>
                <div className="flex items-center justify-center gap-1.5 flex-wrap pt-0.5">
                  <button
                    type="button"
                    data-testid="remote-access-qr-tailscale-redetect"
                    onClick={() => onRefreshRemoteAccessStatus?.()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10.5px] font-medium bg-white dark:bg-zinc-900 border border-amber-400/60 dark:border-amber-600/60 text-amber-800 dark:text-amber-200 hover:bg-amber-50 dark:hover:bg-amber-950/40 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>{t(locale, "remote.refreshBtn")}</span>
                  </button>
                  {pairingEndpoints.lanUrl && (
                    <button
                      type="button"
                      data-testid="remote-access-qr-switch-lan"
                      onClick={() => onSelectTransport("lan")}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10.5px] font-medium bg-indigo-500/12 border border-indigo-500/30 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-500/20 cursor-pointer"
                    >
                      <span>{t(locale, "remote.step2SwitchToLanBtn")}</span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div
                data-testid="remote-access-qr-lan-unavailable"
                className="flex-1 flex flex-col items-center justify-center gap-2 py-4 px-3 rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 bg-zinc-50/70 dark:bg-zinc-900/50 text-center"
              >
                <AlertTriangle className="w-6 h-6 text-zinc-400" />
                <div className="space-y-1">
                  <div className="text-[11.5px] font-semibold text-zinc-700 dark:text-zinc-200">
                    {t(locale, "remote.step2LanUnavailableTitle")}
                  </div>
                  <p className="text-[10.5px] text-zinc-500 dark:text-zinc-400 leading-snug">
                    {t(locale, "remote.step2LanUnavailableDesc")}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => onRefreshRemoteAccessStatus?.()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[10.5px] font-medium bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>{t(locale, "remote.refreshBtn")}</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <div
            data-testid="remote-access-qr-pair-disabled"
            className="flex-1 flex flex-col items-center justify-center gap-2.5 py-4 px-3 rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 bg-zinc-50/70 dark:bg-zinc-900/50 text-center"
          >
            <QrCode className="w-8 h-8 text-zinc-400 dark:text-zinc-600" />
            <button
              type="button"
              data-testid="remote-access-qr-enable-btn"
              onClick={() => onSetRemoteAccessEnabled?.(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11.5px] font-semibold bg-emerald-600 hover:bg-emerald-500 text-white shadow-xs transition-colors cursor-pointer"
            >
              <Power className="w-3.5 h-3.5" />
              <span>{t(locale, "remote.step2EnableBtn")}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  </div>
  );
};
