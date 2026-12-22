import { formatAgentProviderLabel } from "../../shared/provider-labels.js";
import type {
  AgentProvider,
  CodeReviewConfig,
  ModelOption,
  ProviderStatus,
  ReviewModelStrategy,
} from "../../shared/types.js";
import { ALL_PROVIDERS } from "../components/chat/chat-helpers.js";

export const DEFAULT_FALLBACK_PROVIDERS: Record<AgentProvider, ProviderStatus> = {
  codex: {
    id: "codex",
    label: "Codex",
    available: true,
    detail: "Codex",
    models: [],
  },
  agy: {
    id: "agy",
    label: "AGY",
    available: true,
    detail: "AGY",
    models: [],
  },
  claude: {
    id: "claude",
    label: "Claude",
    available: true,
    detail: "Claude",
    models: [],
  },
};

export function resolveEffectiveProviders(
  providers?: Record<AgentProvider, ProviderStatus>,
): Record<AgentProvider, ProviderStatus> {
  return providers ?? DEFAULT_FALLBACK_PROVIDERS;
}

export function resolveEffortForModel(
  provider: AgentProvider,
  modelOption: ModelOption | null | undefined,
  preferredEffort: string | null | undefined,
): string | null {
  if (provider === "agy") return null;
  const trimmed = preferredEffort?.trim() || null;
  if (modelOption) {
    if (modelOption.supportedEfforts.length === 0) {
      return null;
    }
    if (trimmed && modelOption.supportedEfforts.includes(trimmed)) {
      return trimmed;
    }
    if (
      modelOption.defaultEffort &&
      modelOption.supportedEfforts.includes(modelOption.defaultEffort)
    ) {
      return modelOption.defaultEffort;
    }
    return modelOption.supportedEfforts[0] ?? null;
  }
  return trimmed ?? "high";
}

export function pickDefaultModelForProvider(
  provider: AgentProvider,
  providers: Record<AgentProvider, ProviderStatus>,
  preferredEffort: string | null | undefined,
): { model: string | null; effort: string | null } {
  const models = providers[provider]?.models ?? [];
  const chosen = models.find((m) => m.isDefault) ?? models[0] ?? null;
  return {
    model: chosen?.model ?? null,
    effort: resolveEffortForModel(provider, chosen, preferredEffort),
  };
}

export function pickInitialFixedProvider(
  config: CodeReviewConfig,
  providers: Record<AgentProvider, ProviderStatus>,
): AgentProvider {
  if (config.reviewerProvider && providers[config.reviewerProvider]?.available) {
    return config.reviewerProvider;
  }
  const priority = [
    ...config.crossProviderPriority,
    ...ALL_PROVIDERS.filter((p) => !config.crossProviderPriority.includes(p)),
  ];
  const firstAvailable = priority.find((p) => providers[p]?.available);
  if (firstAvailable) {
    return firstAvailable;
  }
  return config.reviewerProvider ?? priority[0] ?? "claude";
}

export function buildSwitchReviewStrategyPatch(
  nextStrategy: ReviewModelStrategy,
  config: CodeReviewConfig,
  providers: Record<AgentProvider, ProviderStatus>,
): Partial<CodeReviewConfig> {
  if (nextStrategy !== "fixed") {
    return { modelStrategy: nextStrategy };
  }

  const provider = pickInitialFixedProvider(config, providers);
  const models = providers[provider]?.models ?? [];
  const keepExistingModel =
    config.reviewerProvider === provider &&
    Boolean(config.reviewerModel) &&
    (models.length === 0 || models.some((m) => m.model === config.reviewerModel));

  if (keepExistingModel && config.reviewerModel) {
    const matched = models.find((m) => m.model === config.reviewerModel) ?? null;
    return {
      modelStrategy: "fixed",
      reviewerProvider: provider,
      reviewerModel: config.reviewerModel,
      reviewerEffort: resolveEffortForModel(provider, matched, config.reviewerEffort),
    };
  }

  const picked = pickDefaultModelForProvider(provider, providers, config.reviewerEffort);
  return {
    modelStrategy: "fixed",
    reviewerProvider: provider,
    reviewerModel: picked.model,
    reviewerEffort: picked.effort,
  };
}

export function buildFixedReviewerProviderPatch(
  provider: AgentProvider,
  config: CodeReviewConfig,
  providers: Record<AgentProvider, ProviderStatus>,
): Partial<CodeReviewConfig> {
  const picked = pickDefaultModelForProvider(provider, providers, config.reviewerEffort);
  return {
    modelStrategy: "fixed",
    reviewerProvider: provider,
    reviewerModel: picked.model,
    reviewerEffort: picked.effort,
  };
}

export function buildFixedReviewerModelPatch(
  provider: AgentProvider | null,
  model: string,
  effort: string | undefined,
  config: CodeReviewConfig,
  providers: Record<AgentProvider, ProviderStatus>,
): Partial<CodeReviewConfig> {
  const effectiveProvider = provider ?? pickInitialFixedProvider(config, providers);
  const models = providers[effectiveProvider]?.models ?? [];
  const matched = models.find((m) => m.model === model) ?? null;
  const resolvedEffort =
    effort !== undefined
      ? effectiveProvider === "agy"
        ? null
        : effort.trim() || null
      : resolveEffortForModel(effectiveProvider, matched, config.reviewerEffort);

  return {
    modelStrategy: "fixed",
    reviewerProvider: effectiveProvider,
    reviewerModel: model.trim() || null,
    reviewerEffort: resolvedEffort,
  };
}

export function formatReviewerModelSummary(
  provider: AgentProvider | null,
  model: string | null,
  effort: string | null,
  providers: Record<AgentProvider, ProviderStatus>,
): string | null {
  if (!provider) return null;
  const info = providers[provider];
  const providerLabel = info?.label ?? formatAgentProviderLabel(provider);
  const matched = model ? info?.models.find((m) => m.model === model) : undefined;
  const modelLabel = matched?.displayName ?? model ?? null;
  const parts = [providerLabel, modelLabel, provider === "agy" ? null : effort].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}
