import React, { useCallback, useMemo, useState } from "react";
import {
  BarChart3,
  BookOpen,
  Inbox,
  Loader2,
  PanelLeft,
  PanelRight,
  RefreshCw,
  Settings,
  Square,
  Volume2,
  VolumeX,
} from "lucide-react";
import type {
  AgentProvider,
  AppUpdateState,
  ChatSessionSummary,
  ProviderStatus,
  RightPaneMode,
  TailnetStateSnapshot,
  UsageBudgetSettings,
  UsageRecord,
} from "../../../shared/types.js";
import {
  evaluateUsageBudget,
  formatTokenCount,
  formatUsdCost,
  normalizeUsageBudgetSettings,
  summarizeAllUsagePeriods,
} from "../../../shared/usage.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import { isMacDesktopPlatform } from "../../lib/platform.js";
import { ChatSessionControls } from "../ChatHistoryMenu.js";
import { ProviderModelMenu, TailnetNodeSwitcher } from "./ChatHeaderMenus.js";

export interface UnifiedChatHeaderProps {
  showTaskSidebar: boolean;
  isConnected: boolean;
  connectionStatus: string;
  activeResponderCount: number;
  providers: Record<AgentProvider, ProviderStatus>;
  chatProvider: AgentProvider;
  workerProvider: AgentProvider;
  chatModel: string | null;
  chatEffort: string | null;
  workerModel: string | null;
  workerEffort: string | null;
  usageRecords: UsageRecord[];
  usageBudgets?: UsageBudgetSettings;
  chatSessions: ChatSessionSummary[];
  activeChatSessionId: string;
  activeMessageCount: number;
  showBrowserPane: boolean;
  rightPaneMode?: RightPaneMode;
  locale: UiLocale;
  newChatConfirmTrigger?: number;
  voiceReadbackEnabled: boolean;
  isSpeaking: boolean;
  appUpdate: AppUpdateState | null;
  tailnet?: TailnetStateSnapshot;
  inboxOpenCount?: number;
  inboxHighOpenCount?: number;
  runningJobCount?: number;
  onToggleSidebar: () => void;
  onReconnect: () => void;
  onStopAll: () => void;
  onStopSpeaking?: () => void;
  onSetChatProvider: (provider: AgentProvider) => void;
  onSetWorkerProvider: (provider: AgentProvider) => void;
  onSetChatModel: (model: string, effort?: string) => void;
  onSetWorkerModel: (model: string, effort?: string) => void;
  onOpenInbox?: () => void;
  onOpenUsage?: () => void;
  onToggleVoiceReadback?: () => void;
  onOpenSettings?: () => void;
  onOpenTailnetSettings?: () => void;
  onSelectTailnetNode?: (nodeId: string) => void;
  onCheckAllTailnetNodesHealth?: () => void;
  onSelectChatSession: (sessionId: string) => void;
  onNewChat: () => void;
  onDeleteChatSession: (sessionId: string) => void;
  onToggleMarkdownViewer: () => void;
  onToggleBrowser: () => void;
}

export const UnifiedChatHeader: React.FC<UnifiedChatHeaderProps> = React.memo(({
  showTaskSidebar,
  isConnected,
  connectionStatus,
  activeResponderCount,
  providers,
  chatProvider,
  workerProvider,
  chatModel,
  chatEffort,
  workerModel,
  workerEffort,
  usageRecords,
  usageBudgets,
  chatSessions,
  activeChatSessionId,
  activeMessageCount,
  showBrowserPane,
  rightPaneMode,
  locale,
  newChatConfirmTrigger,
  voiceReadbackEnabled,
  isSpeaking,
  appUpdate,
  tailnet,
  inboxOpenCount = 0,
  inboxHighOpenCount = 0,
  runningJobCount = 0,
  onToggleSidebar,
  onReconnect,
  onStopAll,
  onStopSpeaking,
  onSetChatProvider,
  onSetWorkerProvider,
  onSetChatModel,
  onSetWorkerModel,
  onOpenInbox,
  onOpenUsage,
  onToggleVoiceReadback,
  onOpenSettings,
  onOpenTailnetSettings,
  onSelectTailnetNode,
  onCheckAllTailnetNodesHealth,
  onSelectChatSession,
  onNewChat,
  onDeleteChatSession,
  onToggleMarkdownViewer,
  onToggleBrowser,
}) => {
  const [showModelMenu, setShowModelMenu] = useState(false);
  const [showNodeMenu, setShowNodeMenu] = useState(false);

  const handleToggleNodeMenu = useCallback(() => {
    setShowModelMenu(false);
    setShowNodeMenu((v) => !v);
  }, []);

  const handleCloseNodeMenu = useCallback(() => {
    setShowNodeMenu(false);
  }, []);

  const handleToggleModelMenu = useCallback(() => {
    setShowModelMenu((v) => !v);
  }, []);

  const handleCloseModelMenu = useCallback(() => {
    setShowModelMenu(false);
  }, []);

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
    <header
      data-testid="chat-header"
      className="drag-region relative z-20 border-b border-zinc-200/70 dark:border-zinc-800/80 shrink-0 bg-white dark:bg-[#0f1115]"
    >
      <div className="flex flex-wrap @[840px]:flex-nowrap items-center justify-between gap-x-2 @[840px]:px-3">
        {/* Row 1 Left: Sidebar toggle + Brand + Connection status */}
        <div
          className={`no-drag order-1 h-11 flex items-center gap-2 min-w-0 flex-1 @[840px]:flex-initial pr-1 @[840px]:pr-0 ${
            showTaskSidebar || !isMacDesktopPlatform()
              ? "pl-3 @[840px]:pl-0"
              : "pl-[78px] @[840px]:pl-[66px]"
          }`}
        >
          <button
            type="button"
            onClick={onToggleSidebar}
            title={t(locale, "chat.toggleSidebarTitle")}
            className="p-1.5 rounded-md text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer shrink-0"
          >
            <PanelLeft className="w-4 h-4" />
          </button>

          <div className="flex items-center gap-1.5 min-w-0">
            <span
              title={connectionStatus}
              className={`w-2 h-2 rounded-full shrink-0 ${
                isConnected ? "bg-emerald-500" : "bg-amber-500"
              }`}
            />
            <span className="text-[13px] font-semibold truncate whitespace-nowrap">
              Conductor
            </span>
            {!isConnected && (
              <span
                title={connectionStatus}
                className="text-[11px] text-zinc-400 truncate hidden @[520px]:inline @[840px]:max-w-[140px]"
              >
                {connectionStatus}
              </span>
            )}
          </div>
        </div>

        {/* Context & Status Pills: neat sub-toolbar below 840px, inline before icons at 840px+ */}
        <div
          data-testid="chat-header-controls"
          className="no-drag order-3 basis-full flex flex-wrap items-center gap-1.5 min-w-0 px-3 py-1.5 border-t border-zinc-200/60 dark:border-zinc-800/70 bg-zinc-50/60 dark:bg-[#12151c]/70 @[840px]:order-2 @[840px]:basis-auto @[840px]:ml-auto @[840px]:flex-nowrap @[840px]:justify-end @[840px]:h-11 @[840px]:px-0 @[840px]:py-0 @[840px]:border-t-0 @[840px]:bg-transparent"
        >
          {!isConnected && (
            <button
              type="button"
              data-testid="chat-reconnect-btn"
              onClick={onReconnect}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 cursor-pointer whitespace-nowrap shrink-0"
            >
              <RefreshCw className="w-3 h-3 shrink-0" />
              <span>{t(locale, "chat.reconnect")}</span>
            </button>
          )}

          {activeResponderCount > 0 && (
            <div
              data-testid="chat-parallel-responding-pill"
              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-600 dark:text-indigo-400 text-[11px] font-medium whitespace-nowrap shrink-0"
            >
              <Loader2 className="w-3 h-3 animate-spin shrink-0" />
              <span className="whitespace-nowrap">
                {t(locale, "chat.parallelResponding", {
                  count: activeResponderCount,
                })}
              </span>
              <button
                type="button"
                data-testid="chat-stop-all-btn"
                onClick={onStopAll}
                className="text-rose-500 hover:underline ml-0.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                {t(locale, "chat.stopAll")}
              </button>
            </div>
          )}

          {isSpeaking && onStopSpeaking && (
            <button
              type="button"
              data-testid="voice-stop-speaking-btn"
              onClick={onStopSpeaking}
              title={t(locale, "voice.stopSpeakingTitle")}
              aria-label={t(locale, "voice.stopSpeakingTitle")}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 hover:bg-rose-500/15 hover:text-rose-600 dark:hover:text-rose-300 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-500 animate-ping shrink-0" />
              <Square className="w-2.5 h-2.5 fill-current shrink-0" />
              <span className="whitespace-nowrap">{t(locale, "voice.stopSpeaking")}</span>
            </button>
          )}

          {/* Tailnet Target Device Switcher */}
          {tailnet && (
            <TailnetNodeSwitcher
              tailnet={tailnet}
              locale={locale}
              isOpen={showNodeMenu}
              onToggle={handleToggleNodeMenu}
              onClose={handleCloseNodeMenu}
              onSelectTailnetNode={onSelectTailnetNode}
              onCheckAllTailnetNodesHealth={onCheckAllTailnetNodesHealth}
              onOpenTailnetSettings={onOpenTailnetSettings}
            />
          )}

          {/* Provider & Model Split Menu (Codex / AGY / Claude) */}
          <ProviderModelMenu
            providers={providers}
            chatProvider={chatProvider}
            workerProvider={workerProvider}
            chatModel={chatModel}
            chatEffort={chatEffort}
            workerModel={workerModel}
            workerEffort={workerEffort}
            locale={locale}
            isOpen={showModelMenu}
            onToggle={handleToggleModelMenu}
            onClose={handleCloseModelMenu}
            onSetChatProvider={onSetChatProvider}
            onSetWorkerProvider={onSetWorkerProvider}
            onSetChatModel={onSetChatModel}
            onSetWorkerModel={onSetWorkerModel}
          />

          {onOpenInbox && (
            <button
              type="button"
              data-testid="open-inbox-btn"
              onClick={onOpenInbox}
              title={t(locale, "inbox.headerPillTitle")}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium transition-colors cursor-pointer tabular-nums whitespace-nowrap shrink-0 ${
                inboxHighOpenCount > 0
                  ? "bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/25 hover:bg-rose-500/20"
                  : inboxOpenCount > 0
                    ? "bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 border border-indigo-500/25 hover:bg-indigo-500/20"
                    : "text-zinc-600 dark:text-zinc-300 bg-zinc-100/80 dark:bg-zinc-800/70 hover:bg-zinc-200/80 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100"
              }`}
            >
              {runningJobCount > 0 ? (
                <Loader2 className="w-3 h-3 shrink-0 animate-spin text-indigo-500" />
              ) : (
                <Inbox
                  className={`w-3 h-3 shrink-0 ${
                    inboxHighOpenCount > 0 ? "text-rose-500" : "text-indigo-500"
                  }`}
                />
              )}
              <span className="hidden @[420px]:inline">{t(locale, "inbox.headerPillLabel")}</span>
              {inboxOpenCount > 0 && (
                <span
                  data-testid="inbox-open-count-badge"
                  className={`px-1.5 py-0.2 rounded-full text-[10px] font-semibold leading-4 ${
                    inboxHighOpenCount > 0
                      ? "bg-rose-500 text-white"
                      : "bg-indigo-500/20 text-indigo-700 dark:text-indigo-200"
                  }`}
                >
                  {inboxOpenCount}
                </span>
              )}
            </button>
          )}

          {onOpenUsage && (
            <button
              type="button"
              data-testid="open-usage-btn"
              onClick={onOpenUsage}
              title={
                allTimeUsage.totalTokens > 0
                  ? t(locale, "chat.usagePillTitle", {
                      todayTokens: formatTokenCount(todayUsage.totalTokens),
                      todayCost: formatUsdCost(todayUsage.costUsd, {
                        estimated: todayUsage.hasEstimatedCost,
                      }),
                      allTokens: formatTokenCount(allTimeUsage.totalTokens),
                      allCost: formatUsdCost(allTimeUsage.costUsd, {
                        estimated: allTimeUsage.hasEstimatedCost,
                      }),
                    })
                  : t(locale, "chat.usagePillEmptyTitle")
              }
              className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[11px] font-medium text-zinc-600 dark:text-zinc-300 bg-zinc-100/80 dark:bg-zinc-800/70 hover:bg-zinc-200/80 dark:hover:bg-zinc-800 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors cursor-pointer tabular-nums whitespace-nowrap shrink-0"
            >
              <BarChart3
                className={`w-3 h-3 shrink-0 ${
                  usageAlertSeverity === "exceeded"
                    ? "text-rose-500"
                    : usageAlertSeverity === "warning"
                      ? "text-amber-500"
                      : "text-indigo-500"
                }`}
              />
              {usageAlertSeverity !== "ok" && (
                <span
                  data-testid="usage-pill-alert-dot"
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    usageAlertSeverity === "exceeded" ? "bg-rose-500" : "bg-amber-500"
                  }`}
                />
              )}
              {todayUsage.totalTokens > 0 ? (
                <>
                  <span className="hidden @[480px]:inline @[840px]:hidden @[980px]:inline">
                    {formatTokenCount(todayUsage.totalTokens)}
                  </span>
                  <span className="hidden @[480px]:inline @[840px]:hidden @[980px]:inline text-zinc-400">
                    ·
                  </span>
                  <span>
                    {formatUsdCost(todayUsage.costUsd, {
                      estimated: todayUsage.hasEstimatedCost,
                      compact: true,
                    })}
                  </span>
                </>
              ) : (
                <span className="hidden @[420px]:inline">Usage</span>
              )}
            </button>
          )}
        </div>

        {/* Row 1 Right: Utility icon buttons */}
        <div className="no-drag order-2 @[840px]:order-3 h-11 flex items-center gap-0.5 shrink-0 pr-3 @[840px]:pr-0">
          {onToggleVoiceReadback && (
            <button
              type="button"
              data-testid="voice-readback-toggle-btn"
              aria-pressed={voiceReadbackEnabled}
              onClick={onToggleVoiceReadback}
              title={
                voiceReadbackEnabled
                  ? t(locale, "voice.readbackOnTitle")
                  : t(locale, "voice.readbackOffTitle")
              }
              aria-label={
                voiceReadbackEnabled
                  ? t(locale, "voice.readbackDisableAria")
                  : t(locale, "voice.readbackEnableAria")
              }
              className={`p-1.5 rounded-md transition-colors cursor-pointer shrink-0 ${
                voiceReadbackEnabled
                  ? "text-indigo-500 bg-indigo-500/10 hover:bg-indigo-500/20"
                  : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              }`}
            >
              {voiceReadbackEnabled ? (
                <Volume2 className="w-4 h-4" />
              ) : (
                <VolumeX className="w-4 h-4" />
              )}
            </button>
          )}

          {onOpenSettings && (
            <button
              type="button"
              data-testid="open-settings-btn"
              onClick={onOpenSettings}
              title={
                appUpdate?.updateAvailable && appUpdate.latestRelease
                  ? t(locale, "chat.settingsTitleWithUpdate", {
                      tag: appUpdate.latestRelease.tagName,
                    })
                  : t(locale, "chat.settingsTitle")
              }
              className="relative p-1.5 rounded-md text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer shrink-0"
            >
              <Settings className="w-4 h-4" />
              {appUpdate &&
                (appUpdate.updateAvailable ||
                  appUpdate.status === "downloading" ||
                  appUpdate.status === "staging" ||
                  appUpdate.status === "ready_to_install" ||
                  appUpdate.status === "installing" ||
                  appUpdate.status === "downloaded") && (
                  <span
                    data-testid="settings-update-badge"
                    aria-hidden="true"
                    className={`absolute top-1 right-1 w-2 h-2 rounded-full ring-2 ring-white dark:ring-[#0f1115] ${
                      appUpdate.status === "ready_to_install" ||
                      appUpdate.status === "installing" ||
                      appUpdate.status === "downloaded"
                        ? "bg-emerald-500"
                        : "bg-indigo-500"
                    }`}
                  />
                )}
            </button>
          )}

          <ChatSessionControls
            sessions={chatSessions}
            activeSessionId={activeChatSessionId}
            activeMessageCount={activeMessageCount}
            activeResponderCount={activeResponderCount}
            locale={locale}
            newChatConfirmTrigger={newChatConfirmTrigger}
            onSelectSession={onSelectChatSession}
            onNewChat={onNewChat}
            onDeleteSession={onDeleteChatSession}
          />

          <button
            type="button"
            onClick={onToggleMarkdownViewer}
            title={t(locale, "chat.toggleMarkdownTitle")}
            className={`p-1.5 rounded-md transition-colors cursor-pointer shrink-0 ${
              showBrowserPane && rightPaneMode === "markdown"
                ? "text-indigo-500 bg-indigo-500/10"
                : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            }`}
          >
            <BookOpen className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={onToggleBrowser}
            title={t(locale, "chat.toggleRightPaneTitle")}
            className={`p-1.5 rounded-md transition-colors cursor-pointer shrink-0 ${
              showBrowserPane
                ? "text-indigo-500 bg-indigo-500/10"
                : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            }`}
          >
            <PanelRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    </header>
  );
});
