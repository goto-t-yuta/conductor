import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, BarChart3, ChevronRight, KeyRound, Network, Settings, Sparkles, X } from "lucide-react";
import { resolveUiLocale, t, type UiLocale } from "../../shared/i18n.js";
import { DEFAULT_PREFERRED_LANGUAGE } from "../../shared/language.js";
import {
  evaluateUsageBudget,
  formatTokenCount,
  formatUsdCost,
  normalizeUsageBudgetSettings,
  summarizeAllUsagePeriods,
} from "../../shared/usage.js";
import type {
  AgentProvider,
  AppUpdateState,
  ChromeCsvCommitInput,
  ChromeCsvCommitResult,
  ChromeCsvPreviewInput,
  ChromeCsvPreviewResult,
  CodeReviewConfig,
  CredentialDeleteResult,
  CredentialMutationResult,
  CredentialUpsertInput,
  CredentialVaultSnapshot,
  PasskeyDeleteResult,
  PasskeyToggleResult,
  PasskeyVaultSnapshot,
  DesktopPetControlInput,
  DesktopPetCustomizeInput,
  DesktopPetCustomizeResult,
  DesktopPetRoomTheme,
  DesktopPetState,
  IntegrationMode,
  PreferredLanguage,
  Project,
  ProviderQuotasMap,
  ProviderStatus,
  QuotaDisplayMode,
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
import {
  CredentialsListView,
  type CredentialsListViewProps,
} from "./settings/CredentialsListView.js";
import {
  CredentialsSettingsSection,
  type CredentialsSettingsSectionProps,
} from "./settings/CredentialsSettingsSection.js";
import {
  PasskeySettingsSection,
  type PasskeySettingsSectionProps,
} from "./settings/PasskeySettingsSection.js";
import { IntegrationModeSettingsSection } from "./settings/IntegrationModeSettingsSection.js";
import { CodeReviewSettingsSection } from "./settings/CodeReviewSettingsSection.js";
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
import {
  DesktopPetPanel,
  DesktopPetSummaryCard,
} from "./settings/DesktopPetSettingsPanel.js";

export {
  AppUpdateSettingsSection,
  type AppUpdateSettingsSectionProps,
  CredentialsListView,
  type CredentialsListViewProps,
  CredentialsSettingsSection,
  type CredentialsSettingsSectionProps,
  PasskeySettingsSection,
  type PasskeySettingsSectionProps,
  DesktopPetPanel,
  DesktopPetSummaryCard,
  LanguageSettingsSection,
  type LanguageSettingsSectionProps,
  RemoteAccessSettingsSection,
  type RemoteAccessSettingsSectionProps,
  VoiceSettingsSection,
  type VoiceSettingsSectionProps,
};

export type SettingsModalTab = "general" | "pet" | "tailnet" | "usage";
export type SettingsModalSubView = "credentials" | null;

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
  initialSubView?: SettingsModalSubView;
  usageRecords?: UsageRecord[];
  usageBudgets?: UsageBudgetSettings;
  quotaDisplayMode?: QuotaDisplayMode;
  providerQuotas?: ProviderQuotasMap;
  providers?: Record<AgentProvider, ProviderStatus>;
  subagentGuardrails?: SubagentGuardrailConfig;
  codeReviewConfig?: CodeReviewConfig;
  onClearUsage?: () => void;
  onUpdateUsageBudgets?: (budgets: UsageBudgetSettings) => void;
  onUpdateQuotaDisplayMode?: (mode: QuotaDisplayMode) => void;
  onUpdateSubagentGuardrails?: (patch: Partial<SubagentGuardrailConfig>) => void;
  onUpdateCodeReviewConfig?: (patch: Partial<CodeReviewConfig>) => void;
  onSetProjectReviewConfig?: (
    projectId: string,
    config: Partial<CodeReviewConfig> | null,
  ) => void;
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
  desktopPet?: DesktopPetState | null;
  onSetDesktopPetEnabled?: (enabled: boolean) => void | Promise<unknown>;
  onSetDesktopPetStopOnQuit?: (stopOnQuit: boolean) => void | Promise<unknown>;
  onControlDesktopPet?: (input: DesktopPetControlInput) => void | Promise<unknown>;
  onCustomizeDesktopPet?: (input: DesktopPetCustomizeInput) => Promise<DesktopPetCustomizeResult>;
  onApplyDesktopPetRoomPreset?: (theme: DesktopPetRoomTheme) => void | Promise<unknown>;
  onOpenDesktopPetFolder?: () => void | Promise<unknown>;
  credentials?: CredentialVaultSnapshot | null;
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
  passkeys?: PasskeyVaultSnapshot | null;
  onSetPasskeyAutoRespond?: (
    enabled: boolean,
  ) => Promise<PasskeyToggleResult | void> | PasskeyToggleResult | void;
  onDeletePasskey?: (
    passkeyId: string,
  ) => Promise<PasskeyDeleteResult | void> | PasskeyDeleteResult | void;
}

const EMPTY_USAGE_RECORDS: UsageRecord[] = [];

export const SettingsModal: React.FC<SettingsModalProps> = React.memo(function SettingsModal({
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
  initialSubView = null,
  usageRecords = EMPTY_USAGE_RECORDS,
  usageBudgets,
  quotaDisplayMode,
  providerQuotas,
  providers,
  subagentGuardrails,
  codeReviewConfig,
  onClearUsage,
  onUpdateUsageBudgets,
  onUpdateQuotaDisplayMode,
  onUpdateSubagentGuardrails,
  onUpdateCodeReviewConfig,
  onSetProjectReviewConfig,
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
  desktopPet,
  onSetDesktopPetEnabled,
  onSetDesktopPetStopOnQuit,
  onControlDesktopPet,
  onCustomizeDesktopPet,
  onApplyDesktopPetRoomPreset,
  onOpenDesktopPetFolder,
  credentials,
  onUpsertCredential,
  onDeleteCredential,
  onPickAndPreviewChromeCsv,
  onPreviewChromeCsv,
  onCommitChromeCsvImport,
  onCancelChromeCsvImport,
  passkeys,
  onSetPasskeyAutoRespond,
  onDeletePasskey,
}) {
  const [activeTab, setActiveTab] = useState<SettingsModalTab>(initialTab);
  const [activeSubView, setActiveSubView] = useState<SettingsModalSubView>(initialSubView);
  const generalBodyRef = useRef<HTMLDivElement | null>(null);
  const generalScrollTopRef = useRef<number>(0);
  const activeLocale = locale ?? resolveUiLocale(preferredLanguage);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    setActiveSubView(initialSubView);
  }, [initialSubView]);

  const isCredentialsSubView =
    activeTab === "general" && activeSubView === "credentials" && Boolean(credentials);

  useEffect(() => {
    if (activeTab === "general" && activeSubView === null && generalBodyRef.current) {
      generalBodyRef.current.scrollTop = generalScrollTopRef.current;
    }
  }, [activeTab, activeSubView]);

  const handleSelectTab = (tab: SettingsModalTab) => {
    setActiveTab(tab);
    setActiveSubView(null);
  };

  const handleOpenCredentialsSubView = () => {
    generalScrollTopRef.current = generalBodyRef.current?.scrollTop ?? 0;
    setActiveSubView("credentials");
  };

  const handleCloseCredentialsSubView = () => {
    setActiveSubView(null);
  };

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

  const usageSummaries = useMemo(
    () => summarizeAllUsagePeriods(usageRecords),
    [usageRecords],
  );
  const todayUsage = usageSummaries.today;
  const allTimeUsage = usageSummaries.all;
  const usageAlertSeverity = useMemo(() => {
    const budgets = normalizeUsageBudgetSettings(usageBudgets);
    const w = evaluateUsageBudget(
      usageSummaries.week.costUsd,
      usageSummaries.week.totalTokens,
      budgets.weekly,
    );
    const m = evaluateUsageBudget(
      usageSummaries.month.costUsd,
      usageSummaries.month.totalTokens,
      budgets.monthly,
    );
    if (w.severity === "exceeded" || m.severity === "exceeded") return "exceeded";
    if (w.severity === "warning" || m.severity === "warning") return "warning";
    return "ok";
  }, [usageSummaries.week, usageSummaries.month, usageBudgets]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-[2px] p-6"
      onClick={onClose}
    >
      <div
        className={`w-full ${
          activeTab === "usage" ||
          activeTab === "tailnet" ||
          activeTab === "pet" ||
          isCredentialsSubView
            ? "max-w-3xl"
            : "max-w-2xl"
        } ${
          isCredentialsSubView ? "h-[min(84vh,640px)]" : "max-h-[84vh]"
        } flex flex-col rounded-2xl bg-white dark:bg-[#161a22] border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center gap-2.5 px-5 py-3.5 border-b border-zinc-200 dark:border-zinc-800">
          {isCredentialsSubView && credentials ? (
            <>
              <button
                type="button"
                data-testid="credentials-back-btn"
                onClick={handleCloseCredentialsSubView}
                className="inline-flex items-center gap-1 px-2 py-1 -ml-1 rounded-lg text-[12px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors cursor-pointer shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5 shrink-0" />
                <span>{t(activeLocale, "credentials.backToSettingsBtn")}</span>
              </button>
              <span className="h-4 w-px bg-zinc-200 dark:bg-zinc-800 shrink-0" />
              <KeyRound className="w-4 h-4 text-indigo-500 shrink-0" />
              <h2 className="text-[15px] font-semibold truncate">
                {t(activeLocale, "credentials.listViewTitle")}
              </h2>
              <span className="px-1.5 py-0.5 rounded-full text-[10.5px] tabular-nums font-medium bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 shrink-0">
                {credentials.credentials.length}
              </span>
              <div className="flex-1 flex items-center justify-end">
                <button
                  type="button"
                  onClick={onClose}
                  aria-label={t(activeLocale, "settings.closeAria")}
                  className="p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 text-zinc-500 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </>
          ) : (
            <>
              {activeTab === "usage" ? (
                <BarChart3 className="w-4 h-4 text-indigo-500 shrink-0" />
              ) : activeTab === "tailnet" ? (
                <Network className="w-4 h-4 text-indigo-500 shrink-0" />
              ) : activeTab === "pet" ? (
                <Sparkles className="w-4 h-4 text-indigo-500 shrink-0" />
              ) : (
                <Settings className="w-4 h-4 text-indigo-500 shrink-0" />
              )}
              <h2 className="text-[15px] font-semibold">
                {activeTab === "usage"
                  ? t(activeLocale, "settings.usageTabTitle")
                  : activeTab === "tailnet"
                    ? t(activeLocale, "settings.tailnetTabTitle")
                    : activeTab === "pet"
                      ? t(activeLocale, "settings.petTabTitle")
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
                    onClick={() => handleSelectTab("general")}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
                      activeTab === "general"
                        ? "bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs"
                        : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                    }`}
                  >
                    <Settings className="w-3 h-3" />
                    <span>{t(activeLocale, "settings.generalTab")}</span>
                  </button>
                  {desktopPet?.supported && (
                    <button
                      type="button"
                      role="tab"
                      data-testid="settings-tab-pet"
                      aria-selected={activeTab === "pet"}
                      onClick={() => handleSelectTab("pet")}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
                        activeTab === "pet"
                          ? "bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs"
                          : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                      }`}
                    >
                      <Sparkles className="w-3 h-3" />
                      <span>{t(activeLocale, "settings.petTabTitle")}</span>
                      <span
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          desktopPet.running ? "bg-emerald-500" : "bg-zinc-400"
                        }`}
                      />
                    </button>
                  )}
                  {tailnet && (
                    <button
                      type="button"
                      role="tab"
                      data-testid="settings-tab-tailnet"
                      aria-selected={activeTab === "tailnet"}
                      onClick={() => handleSelectTab("tailnet")}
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
                    onClick={() => handleSelectTab("usage")}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11.5px] font-medium transition-colors cursor-pointer ${
                      activeTab === "usage"
                        ? "bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs"
                        : "text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                    }`}
                  >
                    <BarChart3
                      className={`w-3 h-3 shrink-0 ${
                        usageAlertSeverity === "exceeded"
                          ? "text-rose-500"
                          : usageAlertSeverity === "warning"
                            ? "text-amber-500"
                            : ""
                      }`}
                    />
                    <span>{t(activeLocale, "settings.usageTabTitle")}</span>
                    {usageAlertSeverity !== "ok" && (
                      <span
                        data-testid="settings-usage-alert-dot"
                        aria-hidden="true"
                        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          usageAlertSeverity === "exceeded" ? "bg-rose-500" : "bg-amber-500"
                        }`}
                      />
                    )}
                    {todayUsage.totalTokens > 0 && (
                      <span
                        data-testid="settings-tab-usage-today"
                        className="px-1.5 py-0.2 rounded-full text-[10px] tabular-nums bg-indigo-500/12 text-indigo-600 dark:text-indigo-300"
                      >
                        {formatUsdCost(todayUsage.costUsd, {
                          estimated: todayUsage.hasEstimatedCost,
                          compact: true,
                        })}
                      </span>
                    )}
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
            </>
          )}
        </div>

        {/* Body */}
        {isCredentialsSubView && credentials ? (
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
            <CredentialsListView
              vault={credentials}
              locale={activeLocale}
              showBackHeader={false}
              padded={true}
              onBack={handleCloseCredentialsSubView}
              onUpsertCredential={onUpsertCredential}
              onDeleteCredential={onDeleteCredential}
              onPickAndPreviewChromeCsv={onPickAndPreviewChromeCsv}
              onPreviewChromeCsv={onPreviewChromeCsv}
              onCommitChromeCsvImport={onCommitChromeCsvImport}
              onCancelChromeCsvImport={onCancelChromeCsvImport}
            />
          </div>
        ) : (
        <div ref={generalBodyRef} className="flex-1 overflow-y-auto p-5 space-y-6 select-text">
          {activeTab === "usage" ? (
            <UsagePanel
              usageRecords={usageRecords}
              usageBudgets={usageBudgets}
              quotaDisplayMode={quotaDisplayMode}
              providerQuotas={providerQuotas}
              locale={activeLocale}
              onClearUsage={onClearUsage}
              onUpdateBudgets={onUpdateUsageBudgets}
              onUpdateQuotaDisplayMode={onUpdateQuotaDisplayMode}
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
          ) : activeTab === "pet" && desktopPet?.supported ? (
            <DesktopPetPanel
              desktopPet={desktopPet}
              locale={activeLocale}
              onSetEnabled={onSetDesktopPetEnabled}
              onSetStopOnQuit={onSetDesktopPetStopOnQuit}
              onControl={onControlDesktopPet}
              onCustomize={onCustomizeDesktopPet}
              onApplyRoomPreset={onApplyDesktopPetRoomPreset}
              onOpenFolder={onOpenDesktopPetFolder}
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

              {/* Desktop Pet (macOS Companion) Quick Controls */}
              {desktopPet?.supported && (
                <DesktopPetSummaryCard
                  desktopPet={desktopPet}
                  locale={activeLocale}
                  onSetEnabled={onSetDesktopPetEnabled}
                  onControl={onControlDesktopPet}
                  onOpenStudioTab={() => setActiveTab("pet")}
                />
              )}

              {/* Usage / API Cost Quick Overview */}
              <section
                data-testid="settings-usage-summary-section"
                className="space-y-2.5 border-t border-zinc-200 dark:border-zinc-800 pt-5"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
                    <BarChart3
                      className={`w-3.5 h-3.5 shrink-0 ${
                        usageAlertSeverity === "exceeded"
                          ? "text-rose-500"
                          : usageAlertSeverity === "warning"
                            ? "text-amber-500"
                            : "text-indigo-500"
                      }`}
                    />
                    <span>{t(activeLocale, "settings.usageTabTitle")}</span>
                    {usageAlertSeverity !== "ok" && (
                      <span
                        data-testid="settings-usage-summary-alert-badge"
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          usageAlertSeverity === "exceeded"
                            ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                            : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                        }`}
                      >
                        {usageAlertSeverity === "exceeded"
                          ? t(activeLocale, "usage.statusExceeded")
                          : t(activeLocale, "usage.statusWarning")}
                      </span>
                    )}
                  </h3>
                </div>

                <div className="p-3 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-4 tabular-nums">
                    <div>
                      <div className="text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">
                        {t(activeLocale, "usage.periodToday")}
                      </div>
                      <div
                        data-testid="settings-usage-summary-today"
                        className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100"
                      >
                        {formatTokenCount(todayUsage.totalTokens)}{" "}
                        <span className="text-zinc-400 font-normal">·</span>{" "}
                        {formatUsdCost(todayUsage.costUsd, {
                          estimated: todayUsage.hasEstimatedCost,
                          compact: true,
                        })}
                      </div>
                    </div>
                    <div className="h-6 w-px bg-zinc-200 dark:bg-zinc-800" />
                    <div>
                      <div className="text-[10.5px] font-medium text-zinc-500 dark:text-zinc-400">
                        {t(activeLocale, "usage.periodAll")}
                      </div>
                      <div
                        data-testid="settings-usage-summary-all"
                        className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100"
                      >
                        {formatTokenCount(allTimeUsage.totalTokens)}{" "}
                        <span className="text-zinc-400 font-normal">·</span>{" "}
                        {formatUsdCost(allTimeUsage.costUsd, {
                          estimated: allTimeUsage.hasEstimatedCost,
                          compact: true,
                        })}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    data-testid="settings-open-usage-tab-btn"
                    onClick={() => setActiveTab("usage")}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-[11.5px] font-medium bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-500/25 transition-colors cursor-pointer shrink-0"
                  >
                    <span>{t(activeLocale, "settings.usageSummaryOpenBtn")}</span>
                    <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                  </button>
                </div>
              </section>

              {/* Masked Credentials (macOS Keychain / Electron safeStorage) */}
              {credentials && (
                <CredentialsSettingsSection
                  vault={credentials}
                  locale={activeLocale}
                  onOpenListView={handleOpenCredentialsSubView}
                  onUpsertCredential={onUpsertCredential}
                  onDeleteCredential={onDeleteCredential}
                  onPickAndPreviewChromeCsv={onPickAndPreviewChromeCsv}
                  onPreviewChromeCsv={onPreviewChromeCsv}
                  onCommitChromeCsvImport={onCommitChromeCsvImport}
                  onCancelChromeCsvImport={onCancelChromeCsvImport}
                />
              )}

              {/* Passkeys (WebAuthn / FIDO2 Virtual Authenticator) */}
              {passkeys && (
                <PasskeySettingsSection
                  vault={passkeys}
                  locale={activeLocale}
                  onSetPasskeyAutoRespond={onSetPasskeyAutoRespond}
                  onDeletePasskey={onDeletePasskey}
                />
              )}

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

              {/* Independent AI Code Review Settings */}
              <CodeReviewSettingsSection
                config={codeReviewConfig}
                providers={providers}
                locale={activeLocale}
                onUpdate={onUpdateCodeReviewConfig}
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
                onSetProjectReviewConfig={onSetProjectReviewConfig}
              />
            </>
          )}
        </div>
        )}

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
});
