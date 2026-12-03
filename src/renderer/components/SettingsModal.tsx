import React, { useEffect, useMemo, useState } from "react";
import { BarChart3, Network, Settings, X } from "lucide-react";
import { resolveUiLocale, t, type UiLocale } from "../../shared/i18n.js";
import { DEFAULT_PREFERRED_LANGUAGE } from "../../shared/language.js";
import type {
  AppUpdateState,
  IntegrationMode,
  PreferredLanguage,
  Project,
  ProviderQuotasMap,
  RemoteAccessStatus,
  SubagentGuardrailConfig,
  TailnetNodeMutationResult,
  TailnetNodeUpsertInput,
  TailnetStateSnapshot,
  TailnetSwitchResult,
  UsageBudgetSettings,
  UsageRecord,
} from "../../shared/types.js";
import {
  DEFAULT_VOICE_AUTO_SEND,
  DEFAULT_VOICE_READBACK_ENABLED,
} from "../../shared/voice.js";
import {
  getIntegrationModeOption,
  getIntegrationModeOptions,
} from "../lib/integration-mode.js";
import { TailnetPanel } from "./TailnetPanel.js";
import { UsagePanel } from "./UsagePanel.js";
import {
  AppUpdateSettingsSection,
  type AppUpdateSettingsSectionProps,
} from "./settings/AppUpdateSettingsSection.js";
import { IntegrationModeSettingsSection } from "./settings/IntegrationModeSettingsSection.js";
import {
  LanguageSettingsSection,
  type LanguageSettingsSectionProps,
} from "./settings/LanguageSettingsSection.js";
import { PerProjectIntegrationSection } from "./settings/PerProjectIntegrationSection.js";
import {
  RemoteAccessSettingsSection,
  type RemoteAccessSettingsSectionProps,
} from "./settings/RemoteAccessSettingsSection.js";
import { SubagentGuardrailsSettingsSection } from "./settings/SubagentGuardrailsSettingsSection.js";
import {
  VoiceSettingsSection,
  type VoiceSettingsSectionProps,
} from "./settings/VoiceSettingsSection.js";

export {
  AppUpdateSettingsSection,
  type AppUpdateSettingsSectionProps,
  LanguageSettingsSection,
  type LanguageSettingsSectionProps,
  RemoteAccessSettingsSection,
  type RemoteAccessSettingsSectionProps,
  VoiceSettingsSection,
  type VoiceSettingsSectionProps,
};

export type SettingsModalTab = "general" | "tailnet" | "usage";

export interface SettingsModalProps {
  defaultIntegrationMode: IntegrationMode;
  autoLandOnComplete?: boolean;
  preferredLanguage?: PreferredLanguage;
  voiceReadbackEnabled?: boolean;
  voiceAutoSend?: boolean;
  remoteAccess?: RemoteAccessStatus;
  tailnet?: TailnetStateSnapshot;
  locale?: UiLocale;
  projects: Project[];
  initialTab?: SettingsModalTab;
  usageRecords?: UsageRecord[];
  usageBudgets?: UsageBudgetSettings;
  providerQuotas?: ProviderQuotasMap;
  subagentGuardrails?: SubagentGuardrailConfig;
  onClearUsage?: () => void;
  onUpdateUsageBudgets?: (budgets: UsageBudgetSettings) => void;
  onUpdateSubagentGuardrails?: (patch: Partial<SubagentGuardrailConfig>) => void;
  onRefreshProviderQuotas?: () => void | Promise<unknown>;
  onClose: () => void;
  onSetDefaultIntegrationMode: (mode: IntegrationMode) => void;
  onSetAutoLandOnComplete?: (enabled: boolean) => void;
  onSetProjectIntegrationMode: (projectId: string, mode: IntegrationMode | null) => void;
  onChangePreferredLanguage?: (language: PreferredLanguage) => void;
  onSetVoiceReadbackEnabled?: (enabled: boolean) => void;
  onSetVoiceAutoSend?: (enabled: boolean) => void;
  onSetRemoteAccessEnabled?: (enabled: boolean) => void;
  onSetRemoteAccessPort?: (port: number) => void;
  onRegenerateRemoteAccessToken?: () => void;
  onRefreshRemoteAccessStatus?: () => void;
  onSelectTailnetNode?: (nodeId: string) => Promise<TailnetSwitchResult | void> | void;
  onUpsertTailnetNode?: (
    input: TailnetNodeUpsertInput,
  ) => Promise<TailnetNodeMutationResult | void> | void;
  onRemoveTailnetNode?: (nodeId: string) => Promise<TailnetNodeMutationResult | void> | void;
  onCheckTailnetNodeHealth?: (nodeId: string) => Promise<unknown> | void;
  onCheckAllTailnetNodesHealth?: () => Promise<unknown> | void;
  onDiscoverTailnetPeers?: () => Promise<unknown> | void;
  appUpdate?: AppUpdateState | null;
  onCheckForUpdates?: () => void;
  onDownloadAndOpenUpdate?: () => void;
  onCancelUpdateDownload?: () => void;
  onOpenDownloadedUpdate?: () => void;
  onShowDownloadedUpdateInFolder?: () => void;
  onOpenUpdateReleasePage?: (url?: string) => void;
  onInstallAndRestartUpdate?: () => void;
  onSetApplyUpdateOnQuit?: (enabled: boolean) => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  defaultIntegrationMode,
  autoLandOnComplete = true,
  preferredLanguage = DEFAULT_PREFERRED_LANGUAGE,
  voiceReadbackEnabled = DEFAULT_VOICE_READBACK_ENABLED,
  voiceAutoSend = DEFAULT_VOICE_AUTO_SEND,
  remoteAccess,
  tailnet,
  locale,
  projects,
  initialTab = "general",
  usageRecords = [],
  usageBudgets,
  providerQuotas,
  subagentGuardrails,
  onClearUsage,
  onUpdateUsageBudgets,
  onUpdateSubagentGuardrails,
  onRefreshProviderQuotas,
  onClose,
  onSetDefaultIntegrationMode,
  onSetAutoLandOnComplete,
  onSetProjectIntegrationMode,
  onChangePreferredLanguage,
  onSetVoiceReadbackEnabled,
  onSetVoiceAutoSend,
  onSetRemoteAccessEnabled,
  onSetRemoteAccessPort,
  onRegenerateRemoteAccessToken,
  onRefreshRemoteAccessStatus,
  onSelectTailnetNode,
  onUpsertTailnetNode,
  onRemoveTailnetNode,
  onCheckTailnetNodeHealth,
  onCheckAllTailnetNodesHealth,
  onDiscoverTailnetPeers,
  appUpdate,
  onCheckForUpdates,
  onDownloadAndOpenUpdate,
  onCancelUpdateDownload,
  onOpenDownloadedUpdate,
  onShowDownloadedUpdateInFolder,
  onOpenUpdateReleasePage,
  onInstallAndRestartUpdate,
  onSetApplyUpdateOnQuit,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsModalTab>(initialTab);
  const activeLocale = locale ?? resolveUiLocale(preferredLanguage);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    onRefreshRemoteAccessStatus?.();
  }, []);

  useEffect(() => {
    if (activeTab === "usage") {
      void onRefreshProviderQuotas?.();
    }
  }, [activeTab]);

  const integrationOptions = useMemo(
    () => getIntegrationModeOptions(activeLocale),
    [activeLocale],
  );
  const globalOption = getIntegrationModeOption(defaultIntegrationMode, activeLocale);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-6"
      onClick={onClose}
    >
      <div
        className={`w-full ${
          activeTab === "usage" || activeTab === "tailnet" ? "max-w-3xl" : "max-w-2xl"
        } max-h-[84vh] flex flex-col rounded-2xl bg-white dark:bg-[#161a22] border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center gap-2.5 px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
          {activeTab === "usage" ? (
            <BarChart3 className="w-4 h-4 text-indigo-500 shrink-0" />
          ) : activeTab === "tailnet" ? (
            <Network className="w-4 h-4 text-indigo-500 shrink-0" />
          ) : (
            <Settings className="w-4 h-4 text-indigo-500 shrink-0" />
          )}
          <h2 className="text-[15px] font-semibold">
            {activeTab === "usage"
              ? t(activeLocale, "settings.usageTabTitle")
              : activeTab === "tailnet"
                ? t(activeLocale, "settings.tailnetTabTitle")
                : t(activeLocale, "settings.title")}
          </h2>

          <div className="flex-1 flex items-center justify-end gap-2">
            <div
              role="tablist"
              aria-label={t(activeLocale, "settings.tabsAria")}
              className="inline-flex items-center p-0.5 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800"
            >
              <button
                type="button"
                role="tab"
                data-testid="settings-tab-general"
                aria-selected={activeTab === "general"}
                onClick={() => setActiveTab("general")}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
                  activeTab === "general"
                    ? "bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs"
                    : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                }`}
              >
                <Settings className="w-3 h-3" />
                <span>{t(activeLocale, "settings.generalTab")}</span>
              </button>
              {tailnet && (
                <button
                  type="button"
                  role="tab"
                  data-testid="settings-tab-tailnet"
                  aria-selected={activeTab === "tailnet"}
                  onClick={() => setActiveTab("tailnet")}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
                    activeTab === "tailnet"
                      ? "bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs"
                      : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                  }`}
                >
                  <Network className="w-3 h-3" />
                  <span>{t(activeLocale, "settings.tailnetTabTitle")}</span>
                  {tailnet.nodes.length > 0 && (
                    <span className="px-1.2 py-0.2 rounded-full text-[10px] tabular-nums bg-indigo-500/15 text-indigo-600 dark:text-indigo-300">
                      {tailnet.nodes.length}
                    </span>
                  )}
                </button>
              )}
              <button
                type="button"
                role="tab"
                data-testid="settings-tab-usage"
                aria-selected={activeTab === "usage"}
                onClick={() => setActiveTab("usage")}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
                  activeTab === "usage"
                    ? "bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs"
                    : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                }`}
              >
                <BarChart3 className="w-3 h-3" />
                <span>{t(activeLocale, "settings.usageTabTitle")}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label={t(activeLocale, "settings.closeAria")}
              className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-6 select-text">
          {activeTab === "usage" ? (
            <UsagePanel
              usageRecords={usageRecords}
              usageBudgets={usageBudgets}
              providerQuotas={providerQuotas}
              locale={activeLocale}
              onClearUsage={onClearUsage}
              onUpdateBudgets={onUpdateUsageBudgets}
              onRefreshProviderQuotas={onRefreshProviderQuotas}
            />
          ) : activeTab === "tailnet" && tailnet ? (
            <TailnetPanel
              tailnet={tailnet}
              locale={activeLocale}
              onSelectNode={onSelectTailnetNode}
              onUpsertNode={onUpsertTailnetNode}
              onRemoveNode={onRemoveTailnetNode}
              onCheckNodeHealth={onCheckTailnetNodeHealth}
              onCheckAllNodesHealth={onCheckAllTailnetNodesHealth}
              onDiscoverPeers={onDiscoverTailnetPeers}
            />
          ) : (
            <>
              {/* App Updates (GitHub Releases) */}
              {appUpdate && (
                <div className="border-b border-zinc-200 dark:border-zinc-800 pb-5">
                  <AppUpdateSettingsSection
                    appUpdate={appUpdate}
                    locale={activeLocale}
                    onCheckForUpdates={onCheckForUpdates}
                    onDownloadAndOpenUpdate={onDownloadAndOpenUpdate}
                    onCancelUpdateDownload={onCancelUpdateDownload}
                    onOpenDownloadedUpdate={onOpenDownloadedUpdate}
                    onShowDownloadedUpdateInFolder={onShowDownloadedUpdateInFolder}
                    onOpenUpdateReleasePage={onOpenUpdateReleasePage}
                    onInstallAndRestartUpdate={onInstallAndRestartUpdate}
                    onSetApplyUpdateOnQuit={onSetApplyUpdateOnQuit}
                  />
                </div>
              )}

              {/* Output Language Preference */}
              <LanguageSettingsSection
                preferredLanguage={preferredLanguage}
                locale={activeLocale}
                onChangePreferredLanguage={onChangePreferredLanguage}
              />

              {/* Voice Input & Readback (OS-Standard Zero-Cost) */}
              <VoiceSettingsSection
                voiceReadbackEnabled={voiceReadbackEnabled}
                voiceAutoSend={voiceAutoSend}
                locale={activeLocale}
                onSetVoiceReadbackEnabled={onSetVoiceReadbackEnabled}
                onSetVoiceAutoSend={onSetVoiceAutoSend}
              />

              {/* Remote Access / Tailscale Mobile Bridge */}
              {remoteAccess && (
                <div className="space-y-3">
                  <RemoteAccessSettingsSection
                    remoteAccess={remoteAccess}
                    locale={activeLocale}
                    onSetRemoteAccessEnabled={onSetRemoteAccessEnabled}
                    onSetRemoteAccessPort={onSetRemoteAccessPort}
                    onRegenerateRemoteAccessToken={onRegenerateRemoteAccessToken}
                    onRefreshRemoteAccessStatus={onRefreshRemoteAccessStatus}
                    onOpenExternalUrl={onOpenUpdateReleasePage}
                  />
                  {tailnet && (
                    <div className="flex items-center justify-end">
                      <button
                        type="button"
                        data-testid="remote-access-open-tailnet-nodes"
                        onClick={() => setActiveTab("tailnet")}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[11.5px] font-medium bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/25 cursor-pointer"
                      >
                        <Network className="w-3.5 h-3.5" />
                        <span>{t(activeLocale, "remote.manageTailnetNodesBtn")}</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Global Default Integration Mode & Auto-Land */}
              <IntegrationModeSettingsSection
                defaultIntegrationMode={defaultIntegrationMode}
                autoLandOnComplete={autoLandOnComplete}
                integrationOptions={integrationOptions}
                locale={activeLocale}
                onSetDefaultIntegrationMode={onSetDefaultIntegrationMode}
                onSetAutoLandOnComplete={onSetAutoLandOnComplete}
              />

              {/* Autonomous In-Task Parallel Subagents Settings */}
              <SubagentGuardrailsSettingsSection
                config={subagentGuardrails}
                locale={activeLocale}
                onUpdate={onUpdateSubagentGuardrails}
              />

              {/* Per-Project Override */}
              <PerProjectIntegrationSection
                projects={projects}
                integrationOptions={integrationOptions}
                globalOption={globalOption}
                locale={activeLocale}
                onSetProjectIntegrationMode={onSetProjectIntegrationMode}
              />
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end px-5 py-3 border-t border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/40">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg text-[12px] font-medium bg-indigo-500 text-white hover:bg-indigo-600 transition-colors cursor-pointer"
          >
            {t(activeLocale, "common.close")}
          </button>
        </div>
      </div>
    </div>
  );
};
