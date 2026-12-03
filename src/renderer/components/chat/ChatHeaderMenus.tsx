import React, { useMemo } from "react";
import { Check, ChevronDown, Network, RefreshCw, Server, Zap } from "lucide-react";
import type {
  AgentProvider,
  ProviderStatus,
  TailnetStateSnapshot,
} from "../../../shared/types.js";
import { formatAgentProviderLabel } from "../../../shared/provider-labels.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import { ALL_PROVIDERS } from "./chat-helpers.js";

export interface TailnetNodeSwitcherProps {
  tailnet: TailnetStateSnapshot;
  locale: UiLocale;
  isOpen: boolean;
  onToggle: () => void;
  onClose: () => void;
  onSelectTailnetNode?: (nodeId: string) => void;
  onCheckAllTailnetNodesHealth?: () => void;
  onOpenTailnetSettings?: () => void;
}

export const TailnetNodeSwitcher: React.FC<TailnetNodeSwitcherProps> = React.memo(({
  tailnet,
  locale,
  isOpen,
  onToggle,
  onClose,
  onSelectTailnetNode,
  onCheckAllTailnetNodesHealth,
  onOpenTailnetSettings,
}) => (
  <div className="relative min-w-0 shrink-0">
    <button
      type="button"
      data-testid="tailnet-node-switcher-btn"
      onClick={onToggle}
      aria-label={t(locale, "tailnet.switcherAria")}
      title={
        tailnet.isRemote
          ? `${tailnet.activeNodeLabel}${tailnet.activeNodeUrl ? ` (${tailnet.activeNodeUrl})` : ""}`
          : `${t(locale, "tailnet.localBadge")} · ${tailnet.localHostname}`
      }
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 max-w-[180px] ${
        tailnet.isRemote
          ? tailnet.connectionState === "auth_error" || tailnet.connectionState === "error"
            ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/35 hover:bg-amber-500/20"
            : "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/35 hover:bg-indigo-500/20"
          : "bg-zinc-100 dark:bg-zinc-800/90 hover:bg-zinc-200/80 dark:hover:bg-zinc-800 text-zinc-700 dark:text-zinc-200"
      }`}
    >
      <span
        className={`w-1.5 h-1.5 rounded-full shrink-0 ${
          !tailnet.isRemote || tailnet.connectionState === "connected"
            ? "bg-emerald-500"
            : tailnet.connectionState === "connecting" ||
                tailnet.connectionState === "reconnecting"
              ? "bg-indigo-500 animate-pulse"
              : "bg-amber-500"
        }`}
      />
      {tailnet.isRemote ? (
        <Server className="w-3 h-3 shrink-0" />
      ) : (
        <Network className="w-3 h-3 text-indigo-500 shrink-0" />
      )}
      <span className="truncate">
        {tailnet.isRemote ? tailnet.activeNodeLabel : t(locale, "tailnet.localBadge")}
      </span>
      {tailnet.nodes.length > 0 && !tailnet.isRemote && (
        <span className="text-[10px] text-zinc-400 tabular-nums shrink-0">
          ({tailnet.nodes.length})
        </span>
      )}
      <ChevronDown className="w-3 h-3 opacity-60 shrink-0" />
    </button>

    {isOpen && (
      <>
        <div className="fixed inset-0 z-30" onClick={onClose} />
        <div
          data-testid="tailnet-node-switcher-menu"
          className="absolute left-0 @[840px]:left-auto @[840px]:right-0 mt-1.5 z-40 w-[min(19rem,calc(100vw-24px))] rounded-xl bg-white dark:bg-[#191d26] border border-zinc-200 dark:border-zinc-700 shadow-xl p-2 space-y-1.5"
        >
          <div className="flex items-center justify-between px-2 pt-1">
            <span className="text-[10.5px] font-semibold text-zinc-400 uppercase tracking-wider">
              {t(locale, "tailnet.registeredNodesTitle")}
            </span>
            {tailnet.nodes.length > 0 && onCheckAllTailnetNodesHealth && (
              <button
                type="button"
                onClick={() => onCheckAllTailnetNodesHealth()}
                className="inline-flex items-center gap-1 text-[10.5px] text-indigo-500 hover:underline cursor-pointer"
              >
                <RefreshCw className="w-2.5 h-2.5" />
                <span>{t(locale, "tailnet.checkAllBtn")}</span>
              </button>
            )}
          </div>

          <div className="max-h-64 overflow-y-auto space-y-1">
            {/* Local Target */}
            <button
              type="button"
              data-testid="tailnet-switcher-item-local"
              onClick={() => {
                onClose();
                onSelectTailnetNode?.("local");
              }}
              className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                !tailnet.isRemote
                  ? "bg-emerald-500/12 text-emerald-800 dark:text-emerald-200"
                  : "hover:bg-zinc-100 dark:hover:bg-zinc-800/80"
              }`}
            >
              <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
              <div className="min-w-0 flex-1">
                <div className="text-[12px] font-medium truncate">
                  {t(locale, "tailnet.localNodeLabel")}
                </div>
                <div className="text-[10.5px] text-zinc-500 dark:text-zinc-400 truncate font-mono">
                  {tailnet.localMagicDnsName || tailnet.localTailscaleIp || tailnet.localHostname}
                </div>
              </div>
              {!tailnet.isRemote && <Check className="w-3.5 h-3.5 text-emerald-500 shrink-0" />}
            </button>

            {/* Remote Tailnet Targets */}
            {tailnet.nodes.map((node) => {
              const active = tailnet.activeNodeId === node.id;
              const dotColor =
                node.health.state === "online"
                  ? "bg-emerald-500"
                  : node.health.state === "checking"
                    ? "bg-indigo-500 animate-pulse"
                    : node.health.state === "auth_error"
                      ? "bg-amber-500"
                      : node.health.state === "offline"
                        ? "bg-rose-500"
                        : "bg-zinc-400";
              return (
                <button
                  key={node.id}
                  type="button"
                  data-testid={`tailnet-switcher-item-${node.id}`}
                  onClick={() => {
                    onClose();
                    onSelectTailnetNode?.(node.id);
                  }}
                  className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left transition-colors cursor-pointer ${
                    active
                      ? "bg-indigo-500/15 text-indigo-800 dark:text-indigo-200"
                      : "hover:bg-zinc-100 dark:hover:bg-zinc-800/80"
                  }`}
                >
                  <span className={`w-2 h-2 rounded-full shrink-0 ${dotColor}`} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[12px] font-medium truncate">{node.label}</span>
                      {node.health.latencyMs !== null && node.health.state === "online" && (
                        <span className="text-[10px] text-zinc-400 tabular-nums shrink-0">
                          {node.health.latencyMs}ms
                        </span>
                      )}
                    </div>
                    <div className="text-[10.5px] text-zinc-500 dark:text-zinc-400 truncate font-mono">
                      {node.host}:{node.port}
                    </div>
                  </div>
                  {active && <Check className="w-3.5 h-3.5 text-indigo-500 shrink-0" />}
                </button>
              );
            })}
          </div>

          {onOpenTailnetSettings && (
            <div className="pt-1 border-t border-zinc-200 dark:border-zinc-800">
              <button
                type="button"
                data-testid="tailnet-switcher-manage-btn"
                onClick={() => {
                  onClose();
                  onOpenTailnetSettings();
                }}
                className="w-full flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11.5px] font-medium text-indigo-600 dark:text-indigo-400 hover:bg-indigo-500/10 transition-colors cursor-pointer"
              >
                <Network className="w-3.5 h-3.5" />
                <span>{t(locale, "tailnet.switcherManageBtn")}</span>
              </button>
            </div>
          )}
        </div>
      </>
    )}
  </div>
));

export interface ProviderModelMenuProps {
  providers: Record<AgentProvider, ProviderStatus>;
  chatProvider: AgentProvider;
  workerProvider: AgentProvider;
  chatModel: string | null;
  chatEffort: string | null;
  workerModel: string | null;
  workerEffort: string | null;
  locale: UiLocale;
  isOpen: boolean;
  onToggle: () => void;
  onClose: () => void;
  onSetChatProvider: (provider: AgentProvider) => void;
  onSetWorkerProvider: (provider: AgentProvider) => void;
  onSetChatModel: (model: string, effort?: string) => void;
  onSetWorkerModel: (model: string, effort?: string) => void;
}

export const ProviderModelMenu: React.FC<ProviderModelMenuProps> = React.memo(({
  providers,
  chatProvider,
  workerProvider,
  chatModel,
  chatEffort,
  workerModel,
  workerEffort,
  locale,
  isOpen,
  onToggle,
  onClose,
  onSetChatProvider,
  onSetWorkerProvider,
  onSetChatModel,
  onSetWorkerModel,
}) => {
  const chatProviderInfo = providers[chatProvider];
  const workerProviderInfo = providers[workerProvider];

  const activeChatModel = useMemo(
    () => chatProviderInfo?.models.find((m) => m.model === chatModel),
    [chatProviderInfo?.models, chatModel],
  );
  const activeWorkerModel = useMemo(
    () => workerProviderInfo?.models.find((m) => m.model === workerModel),
    [workerProviderInfo?.models, workerModel],
  );

  const chatProviderLabel = chatProviderInfo?.label ?? formatAgentProviderLabel(chatProvider);
  const chatModelDisplayName = activeChatModel?.displayName ?? chatModel ?? "Default";
  const chatModelFullTitle = useMemo(
    () => [chatProviderLabel, chatModelDisplayName, chatEffort].filter(Boolean).join(" · "),
    [chatProviderLabel, chatModelDisplayName, chatEffort],
  );

  return (
    <div className="relative min-w-0 max-w-full">
      <button
        type="button"
        data-testid="chat-model-selector-btn"
        onClick={onToggle}
        title={chatModelFullTitle}
        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-medium bg-zinc-100 dark:bg-zinc-800/90 hover:bg-zinc-200/80 dark:hover:bg-zinc-800 transition-colors cursor-pointer whitespace-nowrap max-w-full min-w-0"
      >
        <Zap className="w-3 h-3 text-amber-500 shrink-0" />
        <span className="font-semibold text-indigo-600 dark:text-indigo-400 shrink-0 whitespace-nowrap">
          {chatProviderLabel}
        </span>
        <span className="min-w-0 max-w-[116px] @[520px]:max-w-[148px] @[840px]:max-w-[110px] @[1020px]:max-w-[148px] truncate">
          {chatModelDisplayName}
        </span>
        {chatEffort && (
          <span className="hidden @[600px]:inline @[840px]:hidden @[1080px]:inline text-zinc-400 shrink-0 whitespace-nowrap">
            · {chatEffort}
          </span>
        )}
        <ChevronDown className="w-3 h-3 text-zinc-400 shrink-0" />
      </button>

      {isOpen && (
        <>
          <div className="fixed inset-0 z-30" onClick={onClose} />
          <div className="absolute left-0 @[840px]:left-auto @[840px]:right-0 mt-1.5 z-40 w-[min(20rem,calc(100vw-24px))] rounded-xl bg-white dark:bg-[#191d26] border border-zinc-200 dark:border-zinc-700 shadow-xl p-3 space-y-3">
            {/* Front-Desk Chat Provider & Model */}
            <div className="space-y-1.5">
              <div className="text-[10.5px] font-semibold text-zinc-400 uppercase tracking-wider">
                {t(locale, "chat.frontDeskProvider")}
              </div>
              <div className="grid grid-cols-3 gap-1">
                {ALL_PROVIDERS.map((pId) => {
                  const info = providers[pId];
                  const active = chatProvider === pId;
                  return (
                    <button
                      key={pId}
                      type="button"
                      disabled={!info?.available}
                      onClick={() => onSetChatProvider(pId)}
                      title={info?.detail}
                      className={`px-2 py-1 rounded-lg text-[11.5px] font-medium border transition-colors whitespace-nowrap ${
                        active
                          ? "bg-indigo-600 text-white border-indigo-600 cursor-pointer"
                          : info?.available
                            ? "bg-zinc-100 dark:bg-zinc-800 border-transparent hover:border-zinc-300 dark:hover:border-zinc-600 cursor-pointer"
                            : "bg-zinc-100/50 dark:bg-zinc-900/50 border-transparent text-zinc-400 opacity-50 cursor-not-allowed"
                      }`}
                    >
                      {info?.label ?? formatAgentProviderLabel(pId)}
                    </button>
                  );
                })}
              </div>
              {chatProviderInfo && chatProviderInfo.models.length > 0 && (
                <select
                  value={chatModel ?? ""}
                  onChange={(e) => onSetChatModel(e.target.value)}
                  className="w-full text-[12px] rounded-lg px-2 py-1.5 bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700"
                >
                  {chatProviderInfo.models.map((m) => (
                    <option key={m.id} value={m.model}>
                      {m.displayName}
                    </option>
                  ))}
                </select>
              )}
              {activeChatModel && activeChatModel.supportedEfforts.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {activeChatModel.supportedEfforts.map((eff) => (
                    <button
                      key={eff}
                      type="button"
                      onClick={() => onSetChatModel(activeChatModel.model, eff)}
                      className={`px-2 py-0.5 rounded text-[11px] cursor-pointer whitespace-nowrap ${
                        chatEffort === eff
                          ? "bg-indigo-500 text-white"
                          : "bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300"
                      }`}
                    >
                      {eff}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Background Worker Provider & Model */}
            <div className="border-t border-zinc-200 dark:border-zinc-800 pt-2.5 space-y-1.5">
              <div className="text-[10.5px] font-semibold text-zinc-400 uppercase tracking-wider">
                {t(locale, "chat.workerProvider")}
              </div>
              <div className="grid grid-cols-3 gap-1">
                {ALL_PROVIDERS.map((pId) => {
                  const info = providers[pId];
                  const active = workerProvider === pId;
                  return (
                    <button
                      key={pId}
                      type="button"
                      disabled={!info?.available}
                      onClick={() => onSetWorkerProvider(pId)}
                      title={info?.detail}
                      className={`px-2 py-1 rounded-lg text-[11.5px] font-medium border transition-colors whitespace-nowrap ${
                        active
                          ? "bg-indigo-600 text-white border-indigo-600 cursor-pointer"
                          : info?.available
                            ? "bg-zinc-100 dark:bg-zinc-800 border-transparent hover:border-zinc-300 dark:hover:border-zinc-600 cursor-pointer"
                            : "bg-zinc-100/50 dark:bg-zinc-900/50 border-transparent text-zinc-400 opacity-50 cursor-not-allowed"
                      }`}
                    >
                      {info?.label ?? formatAgentProviderLabel(pId)}
                    </button>
                  );
                })}
              </div>
              {workerProviderInfo && workerProviderInfo.models.length > 0 && (
                <select
                  value={workerModel ?? ""}
                  onChange={(e) => onSetWorkerModel(e.target.value)}
                  className="w-full text-[12px] rounded-lg px-2 py-1.5 bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700"
                >
                  {workerProviderInfo.models.map((m) => (
                    <option key={m.id} value={m.model}>
                      {m.displayName}
                    </option>
                  ))}
                </select>
              )}
              {activeWorkerModel && activeWorkerModel.supportedEfforts.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {activeWorkerModel.supportedEfforts.map((eff) => (
                    <button
                      key={eff}
                      type="button"
                      onClick={() => onSetWorkerModel(activeWorkerModel.model, eff)}
                      className={`px-2 py-0.5 rounded text-[11px] cursor-pointer whitespace-nowrap ${
                        workerEffort === eff
                          ? "bg-indigo-500 text-white"
                          : "bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300"
                      }`}
                    >
                      {eff}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
});
