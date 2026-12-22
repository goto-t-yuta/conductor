import React, { useMemo } from "react";
import type { AgentProvider, ProviderStatus } from "../../shared/types.js";
import { formatAgentProviderLabel } from "../../shared/provider-labels.js";
import { ALL_PROVIDERS } from "./chat/chat-helpers.js";

export interface ProviderModelSelectorProps {
  label?: string;
  providers: Record<AgentProvider, ProviderStatus>;
  selectedProvider: AgentProvider | null;
  selectedModel: string | null;
  selectedEffort: string | null;
  disabled?: boolean;
  emptyModelsLabel?: string;
  testIdPrefix?: string;
  providerGroupAriaLabel?: string;
  modelSelectAriaLabel?: string;
  effortGroupAriaLabel?: string;
  onSelectProvider: (provider: AgentProvider) => void;
  onSelectModel: (model: string, effort?: string) => void;
}

export const ProviderModelSelector: React.FC<ProviderModelSelectorProps> = React.memo(
  function ProviderModelSelector({
    label,
    providers,
    selectedProvider,
    selectedModel,
    selectedEffort,
    disabled = false,
    emptyModelsLabel,
    testIdPrefix,
    providerGroupAriaLabel,
    modelSelectAriaLabel,
    effortGroupAriaLabel,
    onSelectProvider,
    onSelectModel,
  }) {
    const providerInfo = selectedProvider ? providers[selectedProvider] : undefined;
    const models = providerInfo?.models ?? [];

    const activeModel = useMemo(
      () => models.find((m) => m.model === selectedModel),
      [models, selectedModel],
    );

    const hasUnknownSelectedModel = Boolean(
      selectedModel && !models.some((m) => m.model === selectedModel),
    );
    const shouldRenderModelSelect = Boolean(
      selectedProvider && (models.length > 0 || hasUnknownSelectedModel),
    );

    return (
      <div className="space-y-1.5">
        {label && (
          <div className="text-[10.5px] font-semibold text-zinc-400 uppercase tracking-wider">
            {label}
          </div>
        )}

        <div
          role="group"
          aria-label={providerGroupAriaLabel}
          data-testid={testIdPrefix ? `${testIdPrefix}-provider` : undefined}
          className="grid grid-cols-3 gap-1"
        >
          {ALL_PROVIDERS.map((pId) => {
            const info = providers[pId];
            const active = selectedProvider === pId;
            const isButtonDisabled = disabled || !info?.available;
            return (
              <button
                key={pId}
                type="button"
                disabled={isButtonDisabled}
                aria-pressed={active}
                data-testid={testIdPrefix ? `${testIdPrefix}-provider-${pId}` : undefined}
                onClick={() => onSelectProvider(pId)}
                title={info?.detail}
                className={`px-2 py-1 rounded-lg text-[11.5px] font-medium border transition-colors whitespace-nowrap ${
                  active
                    ? "bg-indigo-600 text-white border-indigo-600 cursor-pointer"
                    : !isButtonDisabled
                      ? "bg-zinc-100 dark:bg-zinc-800 border-transparent hover:border-zinc-300 dark:hover:border-zinc-600 cursor-pointer"
                      : "bg-zinc-100/50 dark:bg-zinc-900/50 border-transparent text-zinc-400 opacity-50 cursor-not-allowed"
                }`}
              >
                {info?.label ?? formatAgentProviderLabel(pId)}
              </button>
            );
          })}
        </div>

        {shouldRenderModelSelect ? (
          <select
            aria-label={modelSelectAriaLabel}
            data-testid={testIdPrefix ? `${testIdPrefix}-model` : undefined}
            disabled={disabled}
            value={selectedModel ?? ""}
            onChange={(e) => onSelectModel(e.target.value)}
            className="w-full text-[12px] rounded-lg px-2 py-1.5 bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200 disabled:opacity-55 disabled:cursor-not-allowed"
          >
            {models.map((m) => (
              <option key={m.id} value={m.model}>
                {m.displayName}
              </option>
            ))}
            {hasUnknownSelectedModel && selectedModel && (
              <option value={selectedModel}>{selectedModel}</option>
            )}
          </select>
        ) : (
          selectedProvider &&
          emptyModelsLabel && (
            <div
              data-testid={testIdPrefix ? `${testIdPrefix}-models-empty` : undefined}
              className="text-[11px] text-zinc-400 dark:text-zinc-500 px-1"
            >
              {emptyModelsLabel}
            </div>
          )
        )}

        {activeModel && activeModel.supportedEfforts.length > 0 && (
          <div
            role="group"
            aria-label={effortGroupAriaLabel}
            data-testid={testIdPrefix ? `${testIdPrefix}-effort` : undefined}
            className="flex flex-wrap gap-1"
          >
            {activeModel.supportedEfforts.map((eff) => (
              <button
                key={eff}
                type="button"
                disabled={disabled}
                aria-pressed={selectedEffort === eff}
                data-testid={testIdPrefix ? `${testIdPrefix}-effort-${eff}` : undefined}
                onClick={() => onSelectModel(activeModel.model, eff)}
                className={`px-2 py-0.5 rounded text-[11px] cursor-pointer whitespace-nowrap disabled:opacity-55 disabled:cursor-not-allowed ${
                  selectedEffort === eff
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
    );
  },
);
