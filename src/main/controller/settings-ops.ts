import {
  isValidDesktopPetDisplayMode,
  isValidDesktopPetScale,
  type DesktopPetDisplayMode,
  type DesktopPetPreferences,
  type DesktopPetScale,
  type DesktopPetState,
} from "../../shared/desktop-pet.js";
import type {
  AgentProvider,
  AppUpdateState,
  CodeReviewConfig,
  IntegrationMode,
  ModelOption,
  PreferredLanguage,
  Project,
  ProviderStatus,
  QuotaDisplayMode,
  RemoteAccessStatus,
  SubagentGuardrailConfig,
  SubagentModelTier,
  TailnetEndpointScheme,
  TailnetHealthCheckResult,
  TailnetNodeMutationResult,
  TailnetNodeUpsertInput,
  TailnetNodeView,
  TailnetStateSnapshot,
  TailnetSwitchResult,
  UsageBudgetSettings,
  UsageBudgetUnit,
} from "../../shared/types.js";
import {
  DEFAULT_CODE_REVIEW_CONFIG,
  normalizeProjectReviewConfigPatch,
} from "../../shared/review.js";
import { isValidPreferredLanguage } from "../../shared/language.js";
import { LOCAL_TAILNET_NODE_ID } from "../../shared/tailnet.js";
import {
  DEFAULT_TOKEN_BUDGET_LIMITS,
  DEFAULT_USAGE_BUDGETS,
  DEFAULT_USD_BUDGET_LIMITS,
  isValidQuotaDisplayMode,
  normalizeUsageBudgetSettings,
} from "../../shared/usage.js";
import { isValidIntegrationMode } from "../git-worktree.js";
import type { MCPToolResult } from "../local-mcp-server.js";

export interface AppUpdaterSettingsAdapter {
  getState(): AppUpdateState;
  setApplyOnQuit(enabled: boolean): AppUpdateState;
  checkForUpdates(options?: { silent?: boolean }): Promise<AppUpdateState>;
}

export type SettingsSection =
  | "all"
  | "models"
  | "language"
  | "voice"
  | "integration"
  | "subagents"
  | "code_review"
  | "usage"
  | "layout"
  | "remote_access"
  | "tailnet"
  | "app_update"
  | "desktop_pet";

const VALID_SETTINGS_SECTIONS: ReadonlySet<SettingsSection> = new Set([
  "all",
  "models",
  "language",
  "voice",
  "integration",
  "subagents",
  "code_review",
  "usage",
  "layout",
  "remote_access",
  "tailnet",
  "app_update",
  "desktop_pet",
]);

const VALID_PROVIDERS: ReadonlySet<AgentProvider> = new Set(["codex", "agy", "claude"]);
const VALID_SUBAGENT_TIERS: ReadonlySet<SubagentModelTier> = new Set([
  "inherit",
  "strong",
  "balanced",
  "fast",
]);
const VALID_BUDGET_UNITS: ReadonlySet<UsageBudgetUnit> = new Set(["usd", "tokens"]);

export function isValidSettingsSection(value: unknown): value is SettingsSection {
  return typeof value === "string" && VALID_SETTINGS_SECTIONS.has(value as SettingsSection);
}

/**
 * Masks a secret token so raw credentials are never leaked in MCP responses or logs.
 */
export function maskSecretToken(token: string | null | undefined): string {
  const trimmed = typeof token === "string" ? token.trim() : "";
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "••••••••";
  if (trimmed.length <= 14) {
    return `${trimmed.slice(0, 2)}••••••••${trimmed.slice(-2)}`;
  }
  return `${trimmed.slice(0, 6)}••••••••${trimmed.slice(-4)}`;
}

/**
 * Redacts `token=...` query parameters inside pairing / connect URIs.
 */
export function maskUriTokenParam(uri: string | null | undefined): string | null {
  if (typeof uri !== "string" || !uri.trim()) return null;
  return uri.replace(/([?&]token=)[^&#\s]+/gi, "$1••••••••");
}

/**
 * Redacts sensitive token/API-key/password values from serialized tool-call details
 * before storing them in ChatMessage `toolChips` or broadcasting snapshots.
 */
export function redactSensitiveToolDetail(detail: string | null | undefined): string | null {
  if (typeof detail !== "string") return null;
  if (!detail) return detail;
  let redacted = detail;
  // Redact JSON key-value pairs for sensitive credential keys (preserving safe `secret://<key>` refs)
  redacted = redacted.replace(
    /("(?:token|worker_token|workerToken|bearer_token|bearerToken|api_key|apiKey|secret|password|passphrase|private_key|privateKey|user_handle|userHandle|client_secret|clientSecret|refresh_token|refreshToken|access_token|accessToken)"\s*:\s*")([^"]+)(")/gi,
    (_m, prefix: string, val: string, suffix: string) =>
      /^secret:\/\/[a-z0-9][a-z0-9._-]{0,63}$/i.test(val.trim())
        ? `${prefix}${val}${suffix}`
        : `${prefix}••••••••${suffix}`,
  );
  // Redact token=... inside connect URIs or URLs
  redacted = redacted.replace(/([?&]token=)[^&#"\s]+/gi, "$1••••••••");
  // Redact Authorization: Bearer <token>
  redacted = redacted.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1••••••••");
  return redacted;
}

export interface MaskedRemoteAccessView {
  enabled: boolean;
  running: boolean;
  port: number;
  has_token: boolean;
  token_masked: string;
  bind_host: string | null;
  tailscale_ip: string | null;
  magic_dns_name: string | null;
  lan_ip: string | null;
  url: string | null;
  tailscale_url: string | null;
  magic_dns_url: string | null;
  lan_url: string | null;
  connect_uri_masked: string | null;
  link_uri_masked: string | null;
  connected_clients: number;
  error: string | null;
}

export function buildMaskedRemoteAccessView(status: RemoteAccessStatus): MaskedRemoteAccessView {
  const hasToken = Boolean(status.token && status.token.trim().length > 0);
  return {
    enabled: status.enabled,
    running: status.running,
    port: status.port,
    has_token: hasToken,
    token_masked: maskSecretToken(status.token),
    bind_host: status.bindHost ?? null,
    tailscale_ip: status.tailscaleIp ?? null,
    magic_dns_name: status.magicDnsName ?? null,
    lan_ip: status.lanIp ?? null,
    url: status.url ?? null,
    tailscale_url: status.tailscaleUrl ?? null,
    magic_dns_url: status.magicDnsUrl ?? null,
    lan_url: status.lanUrl ?? null,
    connect_uri_masked: maskUriTokenParam(status.connectUri),
    link_uri_masked: maskUriTokenParam(status.linkUri),
    connected_clients: status.connectedClients,
    error: status.error ?? null,
  };
}

export interface SettingsOpsContext {
  getProviders(): Record<AgentProvider, ProviderStatus>;
  getChatProvider(): AgentProvider;
  getWorkerProvider(): AgentProvider;
  getChatModel(): string | null;
  getChatEffort(): string | null;
  getWorkerModel(): string | null;
  getWorkerEffort(): string | null;
  setChatProvider(provider: AgentProvider): void;
  setWorkerProvider(provider: AgentProvider): void;
  setChatModel(model: string, effort?: string): void;
  setWorkerModel(model: string, effort?: string): void;

  getPreferredLanguage(): PreferredLanguage;
  setPreferredLanguage(language: PreferredLanguage): void;

  getVoiceReadbackEnabled(): boolean;
  setVoiceReadbackEnabled(enabled: boolean): void;
  getVoiceAutoSend(): boolean;
  setVoiceAutoSend(enabled: boolean): void;

  getDefaultIntegrationMode(): IntegrationMode;
  setDefaultIntegrationMode(mode: IntegrationMode): void;
  getAutoLandOnComplete(): boolean;
  setAutoLandOnComplete(enabled: boolean): void;
  getProjects(): readonly Project[];
  findProject(query: string): Project | null;
  getEffectiveIntegrationModeForProject(
    projectId: string | null,
    projectPath: string | null,
  ): IntegrationMode;
  setProjectIntegrationMode(projectId: string, mode: IntegrationMode | null): void;

  getSubagentGuardrails(): SubagentGuardrailConfig;
  setSubagentGuardrails(patch: Partial<SubagentGuardrailConfig>): SubagentGuardrailConfig;

  getCodeReviewConfig?(): CodeReviewConfig;
  setCodeReviewConfig?(patch: Partial<CodeReviewConfig>): CodeReviewConfig;
  setProjectReviewConfig?(projectId: string, config: Partial<CodeReviewConfig> | null): void;

  getUsageBudgets(): UsageBudgetSettings;
  setUsageBudgets(budgets: UsageBudgetSettings): void;
  getQuotaDisplayMode(): QuotaDisplayMode;
  setQuotaDisplayMode(mode: QuotaDisplayMode): void;
  getUsageRecordCount(): number;
  clearUsageRecords(): void;
  refreshProviderQuotas(): Promise<unknown>;

  getLayout(): { showTaskSidebar: boolean; showBrowserPane: boolean };
  setLayout(patch: { showTaskSidebar?: boolean; showBrowserPane?: boolean }): void;

  getRemoteAccessStatus(): RemoteAccessStatus;
  setRemoteAccessEnabled(enabled: boolean): Promise<RemoteAccessStatus>;
  setRemoteAccessPort(port: number): Promise<RemoteAccessStatus>;
  regenerateRemoteAccessToken(): RemoteAccessStatus;
  refreshRemoteAccessStatusAsync(): Promise<RemoteAccessStatus>;

  getTailnetState(): TailnetStateSnapshot;
  upsertTailnetNode(input: TailnetNodeUpsertInput): TailnetNodeMutationResult;
  removeTailnetNode(nodeId: string): TailnetNodeMutationResult;
  selectTailnetNode(nodeId: string): Promise<TailnetSwitchResult>;
  checkTailnetNodeHealth(nodeId: string): Promise<TailnetHealthCheckResult>;
  checkAllTailnetNodesHealth(): Promise<TailnetStateSnapshot>;
  discoverTailnetPeersAsync(): Promise<TailnetStateSnapshot>;

  getAppUpdater(): AppUpdaterSettingsAdapter | null;

  getDesktopPetState?(): DesktopPetState;
  setDesktopPetEnabled?(enabled: boolean): Promise<DesktopPetState>;
  setDesktopPetStopOnQuit?(stopOnQuit: boolean): DesktopPetState;
  updateDesktopPetPreferences?(
    patch: Partial<Omit<DesktopPetPreferences, "version">>,
  ): Promise<DesktopPetState>;
}

export function buildSettingsMcpPayload(
  ctx: SettingsOpsContext,
  options?: {
    section?: SettingsSection;
    includeModelCatalog?: boolean;
  },
): Record<string, unknown> {
  const section = options?.section ?? "all";
  const includeCatalog = options?.includeModelCatalog !== false;
  const include = (target: Exclude<SettingsSection, "all">) =>
    section === "all" || section === target;

  const out: Record<string, unknown> = {};

  if (include("models")) {
    const providers = ctx.getProviders();
    const providersSummary: Record<string, unknown> = {};
    for (const pid of ["codex", "agy", "claude"] as const) {
      const p = providers[pid];
      providersSummary[pid] = {
        id: p.id,
        label: p.label,
        available: p.available,
        detail: p.detail,
        ...(includeCatalog
          ? {
              models: p.models.map((m) => ({
                id: m.id,
                model: m.model,
                display_name: m.displayName,
                description: m.description,
                supported_efforts: m.supportedEfforts,
                default_effort: m.defaultEffort,
                is_default: m.isDefault,
              })),
            }
          : { model_count: p.models.length }),
      };
    }
    out.models = {
      chat_provider: ctx.getChatProvider(),
      chat_model: ctx.getChatModel(),
      chat_effort: ctx.getChatEffort(),
      worker_provider: ctx.getWorkerProvider(),
      worker_model: ctx.getWorkerModel(),
      worker_effort: ctx.getWorkerEffort(),
      providers: providersSummary,
    };
  }

  if (include("language")) {
    out.language = {
      preferred_language: ctx.getPreferredLanguage(),
    };
  }

  if (include("voice")) {
    out.voice = {
      voice_readback_enabled: ctx.getVoiceReadbackEnabled(),
      voice_auto_send: ctx.getVoiceAutoSend(),
    };
  }

  if (include("integration")) {
    const projects = ctx.getProjects();
    out.integration = {
      default_integration_mode: ctx.getDefaultIntegrationMode(),
      auto_land_on_complete: ctx.getAutoLandOnComplete(),
      project_overrides: projects.map((p) => ({
        project_id: p.id,
        project_name: p.name,
        project_path: p.path,
        git_branch: p.gitBranch,
        integration_mode: p.integrationMode ?? null,
        effective_integration_mode: ctx.getEffectiveIntegrationModeForProject(p.id, p.path),
      })),
    };
  }

  if (include("subagents")) {
    const g = ctx.getSubagentGuardrails();
    out.subagent_guardrails = {
      enabled: g.enabled,
      max_concurrent_per_task: g.maxConcurrentPerTask,
      max_concurrent_global: g.maxConcurrentGlobal,
      max_total_spawns_per_task: g.maxTotalSpawnsPerTask,
      max_nesting_depth: g.maxNestingDepth,
      inactivity_timeout_ms: g.inactivityTimeoutMs,
      task_budget_soft_warn_usd: g.taskBudgetSoftWarnUsd,
      task_budget_hard_cap_usd: g.taskBudgetHardCapUsd,
      task_token_hard_cap: g.taskTokenHardCap,
      default_model_tier: g.defaultModelTier,
    };
  }

  if (include("code_review")) {
    const r = ctx.getCodeReviewConfig?.() ?? DEFAULT_CODE_REVIEW_CONFIG;
    out.code_review = {
      enabled: r.enabled,
      auto_review_on_complete: r.autoReviewOnComplete,
      execution_mode: r.executionMode,
      enable_browser_verification: r.enableBrowserVerification,
      use_ephemeral_verify_worktree: r.useEphemeralVerifyWorktree,
      verify_commands: r.verifyCommands,
      review_after_conflict_resolve: r.reviewAfterConflictResolve,
      skip_docs_only: r.skipDocsOnly,
      model_strategy: r.modelStrategy,
      cross_provider_priority: r.crossProviderPriority,
      reviewer_provider: r.reviewerProvider,
      reviewer_model: r.reviewerModel,
      reviewer_effort: r.reviewerEffort,
      auto_fix_blockers: r.autoFixBlockers,
      max_fix_iterations: r.maxFixIterations,
      land_gate_policy: r.landGatePolicy,
      on_review_error: r.onReviewError,
      inactivity_timeout_ms: r.inactivityTimeoutMs,
      custom_instructions: r.customInstructions ?? null,
    };
  }

  if (include("usage")) {
    const budgets = ctx.getUsageBudgets();
    out.usage = {
      weekly_budget: { unit: budgets.weekly.unit, limit: budgets.weekly.limit },
      monthly_budget: { unit: budgets.monthly.unit, limit: budgets.monthly.limit },
      quota_display_mode: ctx.getQuotaDisplayMode(),
      usage_record_count: ctx.getUsageRecordCount(),
    };
  }

  if (include("layout")) {
    const layout = ctx.getLayout();
    out.layout = {
      show_task_sidebar: layout.showTaskSidebar,
      show_browser_pane: layout.showBrowserPane,
    };
  }

  if (include("remote_access")) {
    out.remote_access = buildMaskedRemoteAccessView(ctx.getRemoteAccessStatus());
  }

  if (include("tailnet")) {
    out.tailnet = ctx.getTailnetState();
  }

  if (include("app_update")) {
    const updater = ctx.getAppUpdater();
    if (updater) {
      const st = updater.getState();
      out.app_update = {
        supported: true,
        status: st.status,
        current_version: st.currentVersion,
        current_tag: st.currentTag,
        update_available: st.updateAvailable,
        latest_tag: st.latestRelease?.tagName ?? null,
        staged_version_tag: st.stagedVersionTag,
        apply_on_quit: st.applyOnQuit,
        can_self_update: st.canSelfUpdate,
        is_dev_mode: st.isDevMode,
        last_checked_at: st.lastCheckedAt,
        error: st.error,
      };
    } else {
      out.app_update = {
        supported: false,
      };
    }
  }

  if (include("desktop_pet")) {
    const pet = ctx.getDesktopPetState?.();
    if (pet) {
      out.desktop_pet = {
        supported: pet.supported,
        enabled: pet.enabled,
        stop_on_quit: pet.stopOnQuit,
        running: pet.running,
        pid: pet.pid,
        app_bundle_exists: pet.appBundleExists,
        display_mode: pet.preferences.displayMode,
        is_pet_visible: pet.preferences.isPetVisible,
        show_room_background: pet.preferences.showRoomBackground,
        scale: pet.preferences.scale,
        walk_enabled: pet.preferences.walkEnabled,
        walk_speed: pet.preferences.walkSpeed,
        idle_motion: pet.preferences.idleMotion,
        working_motion: pet.preferences.workingMotion,
        auto_evacuate_to_menu_bar: pet.preferences.autoEvacuateToMenuBar,
        join_all_spaces: pet.preferences.joinAllSpaces,
        room_theme: pet.roomConfig.theme,
        room_time_of_day: pet.roomConfig.timeOfDay,
        room_weather: pet.roomConfig.weather,
        character_name: pet.characterConfig.name,
        hair_style: pet.characterConfig.hairStyle,
        outfit_style: pet.characterConfig.outfitStyle,
        accessories: pet.characterConfig.accessories,
        custom_sprites: pet.customSprites,
        data_dir: pet.paths.dataDir,
        last_error: pet.lastError,
      };
    } else {
      out.desktop_pet = { supported: false };
    }
  }

  return out;
}

export function handleGetSettingsMcpOp(
  args: Record<string, unknown>,
  ctx: SettingsOpsContext,
): MCPToolResult {
  const rawSection = args.section;
  if (rawSection !== undefined && rawSection !== null && rawSection !== "") {
    if (!isValidSettingsSection(rawSection)) {
      return {
        text: JSON.stringify(
          {
            ok: false,
            error: `Invalid section '${String(rawSection)}'. Expected one of: ${[...VALID_SETTINGS_SECTIONS].join(", ")}.`,
          },
          null,
          2,
        ),
        isError: true,
      };
    }
  }
  const section: SettingsSection =
    rawSection && isValidSettingsSection(rawSection) ? rawSection : "all";
  const includeModelCatalog =
    args.include_model_catalog !== undefined
      ? args.include_model_catalog !== false
      : args.includeModelCatalog !== false;

  return {
    text: JSON.stringify(
      {
        ok: true,
        section,
        settings: buildSettingsMcpPayload(ctx, { section, includeModelCatalog }),
      },
      null,
      2,
    ),
  };
}

const MODEL_SETTING_KEY_ALIASES: Record<string, string> = {
  chat_provider: "chat_provider",
  chatProvider: "chat_provider",
  chat_model: "chat_model",
  chatModel: "chat_model",
  chat_effort: "chat_effort",
  chatEffort: "chat_effort",
  worker_provider: "worker_provider",
  workerProvider: "worker_provider",
  worker_model: "worker_model",
  workerModel: "worker_model",
  worker_effort: "worker_effort",
  workerEffort: "worker_effort",
  allow_unavailable_provider: "allow_unavailable_provider",
  allowUnavailableProvider: "allow_unavailable_provider",
};

const CANONICAL_MODEL_SETTING_KEYS = [...new Set(Object.values(MODEL_SETTING_KEY_ALIASES))];

const KEY_ALIASES: Record<string, string> = {
  ...MODEL_SETTING_KEY_ALIASES,
  preferred_language: "preferred_language",
  preferredLanguage: "preferred_language",
  voice_readback_enabled: "voice_readback_enabled",
  voiceReadbackEnabled: "voice_readback_enabled",
  voice_auto_send: "voice_auto_send",
  voiceAutoSend: "voice_auto_send",
  default_integration_mode: "default_integration_mode",
  defaultIntegrationMode: "default_integration_mode",
  auto_land_on_complete: "auto_land_on_complete",
  autoLandOnComplete: "auto_land_on_complete",
  project_integration_modes: "project_integration_modes",
  projectIntegrationModes: "project_integration_modes",
  subagent_guardrails: "subagent_guardrails",
  subagentGuardrails: "subagent_guardrails",
  code_review: "code_review",
  codeReview: "code_review",
  codeReviewConfig: "code_review",
  usage_budgets: "usage_budgets",
  usageBudgets: "usage_budgets",
  quota_display_mode: "quota_display_mode",
  quotaDisplayMode: "quota_display_mode",
  clear_usage_records: "clear_usage_records",
  clearUsageRecords: "clear_usage_records",
  refresh_provider_quotas: "refresh_provider_quotas",
  refreshProviderQuotas: "refresh_provider_quotas",
  show_task_sidebar: "show_task_sidebar",
  showTaskSidebar: "show_task_sidebar",
  show_browser_pane: "show_browser_pane",
  showBrowserPane: "show_browser_pane",
  remote_access_enabled: "remote_access_enabled",
  remoteAccessEnabled: "remote_access_enabled",
  remote_access_port: "remote_access_port",
  remoteAccessPort: "remote_access_port",
  regenerate_remote_access_token: "regenerate_remote_access_token",
  regenerateRemoteAccessToken: "regenerate_remote_access_token",
  refresh_remote_access_status: "refresh_remote_access_status",
  refreshRemoteAccessStatus: "refresh_remote_access_status",
  apply_update_on_quit: "apply_update_on_quit",
  applyUpdateOnQuit: "apply_update_on_quit",
  check_for_updates: "check_for_updates",
  checkForUpdates: "check_for_updates",
  desktop_pet_enabled: "desktop_pet_enabled",
  desktopPetEnabled: "desktop_pet_enabled",
  desktop_pet_stop_on_quit: "desktop_pet_stop_on_quit",
  desktopPetStopOnQuit: "desktop_pet_stop_on_quit",
  desktop_pet_display_mode: "desktop_pet_display_mode",
  desktopPetDisplayMode: "desktop_pet_display_mode",
  desktop_pet_scale: "desktop_pet_scale",
  desktopPetScale: "desktop_pet_scale",
  desktop_pet_show_room: "desktop_pet_show_room",
  desktopPetShowRoom: "desktop_pet_show_room",
  desktop_pet_walk_enabled: "desktop_pet_walk_enabled",
  desktopPetWalkEnabled: "desktop_pet_walk_enabled",
  desktop_pet_auto_evacuate: "desktop_pet_auto_evacuate",
  desktopPetAutoEvacuate: "desktop_pet_auto_evacuate",
  desktop_pet_join_all_spaces: "desktop_pet_join_all_spaces",
  desktopPetJoinAllSpaces: "desktop_pet_join_all_spaces",
};

const CANONICAL_SETTING_KEYS = [...new Set(Object.values(KEY_ALIASES))];

export interface ModelSettingsStateView {
  providers: Partial<Record<AgentProvider, ProviderStatus>>;
  chatProvider: AgentProvider;
  chatModel: string | null;
  chatEffort: string | null;
  workerProvider: AgentProvider;
  workerModel: string | null;
  workerEffort: string | null;
}

export interface ValidatedModelSettingsPatch {
  nextChatProvider?: AgentProvider;
  nextChatModel?: string;
  resolvedChatModelOption: ModelOption | null;
  nextChatEffort?: string;
  hasChatEffortUpdate: boolean;
  nextWorkerProvider?: AgentProvider;
  nextWorkerModel?: string;
  resolvedWorkerModelOption: ModelOption | null;
  nextWorkerEffort?: string;
  hasWorkerEffortUpdate: boolean;
}

export function resolveModelOption(
  models: readonly ModelOption[],
  requested: string,
): ModelOption | null {
  const trimmed = requested.trim();
  if (!trimmed) return null;
  const exact = models.find((m) => m.model === trimmed || m.id === trimmed);
  if (exact) return exact;
  const lower = trimmed.toLowerCase();
  return (
    models.find(
      (m) =>
        m.model.toLowerCase() === lower ||
        m.id.toLowerCase() === lower ||
        m.displayName.toLowerCase() === lower,
    ) ?? null
  );
}

export function validateModelSettingsFields(
  normalized: Record<string, unknown>,
  current: ModelSettingsStateView,
): { patch: ValidatedModelSettingsPatch; errors: string[] } {
  const errors: string[] = [];
  const providers = current.providers ?? {};
  const anyProviderAvailable = (["codex", "agy", "claude"] as const).some((p) =>
    Boolean(providers[p]?.available),
  );
  const allowUnavailableProvider = normalized.allow_unavailable_provider === true;

  let nextChatProvider: AgentProvider | undefined;
  if ("chat_provider" in normalized) {
    const val = normalized.chat_provider;
    if (typeof val !== "string" || !VALID_PROVIDERS.has(val as AgentProvider)) {
      errors.push("`chat_provider` must be one of: codex, agy, claude.");
    } else {
      const p = val as AgentProvider;
      if (anyProviderAvailable && !providers[p]?.available && !allowUnavailableProvider) {
        errors.push(
          `Provider '${p}' is not available (${providers[p]?.detail || "CLI not detected"}).`,
        );
      } else {
        nextChatProvider = p;
      }
    }
  }

  const targetChatProvider = nextChatProvider ?? current.chatProvider;
  const targetChatCatalog = providers[targetChatProvider]?.models ?? [];
  let nextChatModel: string | undefined;
  let resolvedChatModelOption: ModelOption | null = null;

  if ("chat_model" in normalized) {
    const val = normalized.chat_model;
    if (typeof val !== "string" || !val.trim()) {
      errors.push("`chat_model` must be a non-empty model string.");
    } else if (targetChatCatalog.length > 0) {
      const matched = resolveModelOption(targetChatCatalog, val);
      if (!matched) {
        const validIds = targetChatCatalog.map((m) => m.model).join(", ");
        errors.push(
          `Unknown chat_model '${val}' for provider '${targetChatProvider}'. Available models: ${validIds}.`,
        );
      } else {
        nextChatModel = matched.model;
        resolvedChatModelOption = matched;
      }
    } else {
      nextChatModel = val.trim();
    }
  } else {
    const fallbackModelId =
      nextChatProvider !== undefined
        ? (targetChatCatalog.find((m) => m.isDefault) ?? targetChatCatalog[0])?.model ?? null
        : current.chatModel ??
          (targetChatCatalog.find((m) => m.isDefault) ?? targetChatCatalog[0])?.model ??
          null;
    if (fallbackModelId && targetChatCatalog.length > 0) {
      resolvedChatModelOption = resolveModelOption(targetChatCatalog, fallbackModelId);
    }
  }

  let nextChatEffort: string | undefined;
  let hasChatEffortUpdate = false;
  if ("chat_effort" in normalized) {
    const val = normalized.chat_effort;
    if (val === null || val === "") {
      hasChatEffortUpdate = true;
      nextChatEffort = "";
    } else if (typeof val !== "string") {
      errors.push("`chat_effort` must be a string or null.");
    } else {
      const trimmed = val.trim();
      if (targetChatProvider === "agy") {
        errors.push("Provider 'agy' does not support `chat_effort` (pass null to clear).");
      } else if (
        resolvedChatModelOption &&
        resolvedChatModelOption.supportedEfforts.length > 0 &&
        !resolvedChatModelOption.supportedEfforts.includes(trimmed)
      ) {
        errors.push(
          `Unsupported chat_effort '${trimmed}' for model '${resolvedChatModelOption.model}'. Supported efforts: ${resolvedChatModelOption.supportedEfforts.join(", ")}.`,
        );
      } else {
        hasChatEffortUpdate = true;
        nextChatEffort = trimmed;
      }
    }
  }

  let nextWorkerProvider: AgentProvider | undefined;
  if ("worker_provider" in normalized) {
    const val = normalized.worker_provider;
    if (typeof val !== "string" || !VALID_PROVIDERS.has(val as AgentProvider)) {
      errors.push("`worker_provider` must be one of: codex, agy, claude.");
    } else {
      const p = val as AgentProvider;
      if (anyProviderAvailable && !providers[p]?.available && !allowUnavailableProvider) {
        errors.push(
          `Provider '${p}' is not available (${providers[p]?.detail || "CLI not detected"}).`,
        );
      } else {
        nextWorkerProvider = p;
      }
    }
  }

  const targetWorkerProvider = nextWorkerProvider ?? current.workerProvider;
  const targetWorkerCatalog = providers[targetWorkerProvider]?.models ?? [];
  let nextWorkerModel: string | undefined;
  let resolvedWorkerModelOption: ModelOption | null = null;

  if ("worker_model" in normalized) {
    const val = normalized.worker_model;
    if (typeof val !== "string" || !val.trim()) {
      errors.push("`worker_model` must be a non-empty model string.");
    } else if (targetWorkerCatalog.length > 0) {
      const matched = resolveModelOption(targetWorkerCatalog, val);
      if (!matched) {
        const validIds = targetWorkerCatalog.map((m) => m.model).join(", ");
        errors.push(
          `Unknown worker_model '${val}' for provider '${targetWorkerProvider}'. Available models: ${validIds}.`,
        );
      } else {
        nextWorkerModel = matched.model;
        resolvedWorkerModelOption = matched;
      }
    } else {
      nextWorkerModel = val.trim();
    }
  } else {
    const fallbackModelId =
      nextWorkerProvider !== undefined
        ? (targetWorkerCatalog.find((m) => m.isDefault) ?? targetWorkerCatalog[0])?.model ?? null
        : current.workerModel ??
          (targetWorkerCatalog.find((m) => m.isDefault) ?? targetWorkerCatalog[0])?.model ??
          null;
    if (fallbackModelId && targetWorkerCatalog.length > 0) {
      resolvedWorkerModelOption = resolveModelOption(targetWorkerCatalog, fallbackModelId);
    }
  }

  let nextWorkerEffort: string | undefined;
  let hasWorkerEffortUpdate = false;
  if ("worker_effort" in normalized) {
    const val = normalized.worker_effort;
    if (val === null || val === "") {
      hasWorkerEffortUpdate = true;
      nextWorkerEffort = "";
    } else if (typeof val !== "string") {
      errors.push("`worker_effort` must be a string or null.");
    } else {
      const trimmed = val.trim();
      if (targetWorkerProvider === "agy") {
        errors.push("Provider 'agy' does not support `worker_effort` (pass null to clear).");
      } else if (
        resolvedWorkerModelOption &&
        resolvedWorkerModelOption.supportedEfforts.length > 0 &&
        !resolvedWorkerModelOption.supportedEfforts.includes(trimmed)
      ) {
        errors.push(
          `Unsupported worker_effort '${trimmed}' for model '${resolvedWorkerModelOption.model}'. Supported efforts: ${resolvedWorkerModelOption.supportedEfforts.join(", ")}.`,
        );
      } else {
        hasWorkerEffortUpdate = true;
        nextWorkerEffort = trimmed;
      }
    }
  }

  return {
    patch: {
      nextChatProvider,
      nextChatModel,
      resolvedChatModelOption,
      nextChatEffort,
      hasChatEffortUpdate,
      nextWorkerProvider,
      nextWorkerModel,
      resolvedWorkerModelOption,
      nextWorkerEffort,
      hasWorkerEffortUpdate,
    },
    errors,
  };
}

export function parseAndValidateModelSettingsUpdate(
  rawArgs: Record<string, unknown>,
  current: ModelSettingsStateView,
):
  | { ok: true; patch: ValidatedModelSettingsPatch }
  | { ok: false; error: string; errors?: string[]; unknownFields?: string[] } {
  const normalized: Record<string, unknown> = {};
  const unknownFields: string[] = [];

  for (const [k, v] of Object.entries(rawArgs)) {
    if (v === undefined) continue;
    const mapped = MODEL_SETTING_KEY_ALIASES[k];
    if (!mapped) {
      unknownFields.push(k);
      continue;
    }
    normalized[mapped] = v;
  }

  if (unknownFields.length > 0) {
    return {
      ok: false,
      error: `Unknown model setting field(s): ${unknownFields.join(", ")}. Supported fields: ${CANONICAL_MODEL_SETTING_KEYS.join(", ")}.`,
      unknownFields,
    };
  }

  const providedKeys = Object.keys(normalized).filter((k) => k !== "allow_unavailable_provider");
  if (providedKeys.length === 0) {
    return {
      ok: false,
      error: "At least one model setting field must be provided.",
    };
  }

  const { patch, errors } = validateModelSettingsFields(normalized, current);
  if (errors.length > 0) {
    return {
      ok: false,
      error: errors.join(" "),
      errors,
    };
  }

  return { ok: true, patch };
}

function resolveProjectByRef(
  projects: readonly Project[],
  findProject: (query: string) => Project | null,
  ref: string,
): Project | null {
  const trimmed = ref.trim();
  if (!trimmed) return null;
  const exactId = projects.find((p) => p.id === trimmed);
  if (exactId) return exactId;
  const lower = trimmed.toLowerCase();
  const exactNameOrPath = projects.find(
    (p) => p.name.toLowerCase() === lower || p.path.toLowerCase() === lower,
  );
  if (exactNameOrPath) return exactNameOrPath;
  return findProject(trimmed);
}

export async function applyUpdateSettingsOp(
  rawArgs: Record<string, unknown>,
  ctx: SettingsOpsContext,
): Promise<MCPToolResult> {
  const normalized: Record<string, unknown> = {};
  const unknownKeys: string[] = [];

  for (const [k, v] of Object.entries(rawArgs)) {
    if (v === undefined) continue;
    const mapped = KEY_ALIASES[k];
    if (!mapped) {
      unknownKeys.push(k);
      continue;
    }
    normalized[mapped] = v;
  }

  if (unknownKeys.length > 0) {
    return {
      text: JSON.stringify(
        {
          ok: false,
          error: `Unknown setting field(s): ${unknownKeys.join(", ")}. Supported fields: ${CANONICAL_SETTING_KEYS.join(", ")}.`,
          unknown_fields: unknownKeys,
        },
        null,
        2,
      ),
      isError: true,
    };
  }

  const providedKeys = Object.keys(normalized).filter((k) => k !== "allow_unavailable_provider");
  if (providedKeys.length === 0) {
    return {
      text: JSON.stringify(
        {
          ok: false,
          error: "At least one setting field must be provided to update_settings.",
        },
        null,
        2,
      ),
      isError: true,
    };
  }

  // --- 1. Validate Provider / Model / Effort (Chat & Worker) ---
  const modelValidation = validateModelSettingsFields(normalized, {
    providers: ctx.getProviders(),
    chatProvider: ctx.getChatProvider(),
    chatModel: ctx.getChatModel(),
    chatEffort: ctx.getChatEffort(),
    workerProvider: ctx.getWorkerProvider(),
    workerModel: ctx.getWorkerModel(),
    workerEffort: ctx.getWorkerEffort(),
  });
  const errors: string[] = [...modelValidation.errors];
  const {
    nextChatProvider,
    nextChatModel,
    resolvedChatModelOption,
    nextChatEffort,
    hasChatEffortUpdate,
    nextWorkerProvider,
    nextWorkerModel,
    resolvedWorkerModelOption,
    nextWorkerEffort,
    hasWorkerEffortUpdate,
  } = modelValidation.patch;

  // --- 2. Language ---
  let nextPreferredLanguage: PreferredLanguage | undefined;
  if ("preferred_language" in normalized) {
    if (!isValidPreferredLanguage(normalized.preferred_language)) {
      errors.push("`preferred_language` must be one of: ja, en, auto.");
    } else {
      nextPreferredLanguage = normalized.preferred_language;
    }
  }

  // --- 3. Voice ---
  let nextVoiceReadback: boolean | undefined;
  if ("voice_readback_enabled" in normalized) {
    if (typeof normalized.voice_readback_enabled !== "boolean") {
      errors.push("`voice_readback_enabled` must be a boolean.");
    } else {
      nextVoiceReadback = normalized.voice_readback_enabled;
    }
  }

  let nextVoiceAutoSend: boolean | undefined;
  if ("voice_auto_send" in normalized) {
    if (typeof normalized.voice_auto_send !== "boolean") {
      errors.push("`voice_auto_send` must be a boolean.");
    } else {
      nextVoiceAutoSend = normalized.voice_auto_send;
    }
  }

  // --- 4. Worktree Integration & Auto-Land ---
  let nextDefaultIntegrationMode: IntegrationMode | undefined;
  if ("default_integration_mode" in normalized) {
    if (!isValidIntegrationMode(normalized.default_integration_mode)) {
      errors.push(
        "`default_integration_mode` must be one of: feature-branch, per-task-pr, direct.",
      );
    } else {
      nextDefaultIntegrationMode = normalized.default_integration_mode;
    }
  }

  let nextAutoLand: boolean | undefined;
  if ("auto_land_on_complete" in normalized) {
    if (typeof normalized.auto_land_on_complete !== "boolean") {
      errors.push("`auto_land_on_complete` must be a boolean.");
    } else {
      nextAutoLand = normalized.auto_land_on_complete;
    }
  }

  const projectModePatches: Array<{ projectId: string; mode: IntegrationMode | null }> = [];
  if ("project_integration_modes" in normalized) {
    const list = normalized.project_integration_modes;
    if (!Array.isArray(list)) {
      errors.push("`project_integration_modes` must be an array of { project, integration_mode }.");
    } else {
      const projects = ctx.getProjects();
      for (let i = 0; i < list.length; i += 1) {
        const entry = list[i];
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
          errors.push(`project_integration_modes[${i}] must be an object.`);
          continue;
        }
        const rec = entry as Record<string, unknown>;
        const projRef =
          (typeof rec.project === "string" && rec.project) ||
          (typeof rec.project_id === "string" && rec.project_id) ||
          (typeof rec.projectId === "string" && rec.projectId) ||
          (typeof rec.project_name === "string" && rec.project_name) ||
          "";
        if (!projRef.trim()) {
          errors.push(`project_integration_modes[${i}].project is required.`);
          continue;
        }
        const matched = resolveProjectByRef(projects, (q) => ctx.findProject(q), projRef);
        if (!matched) {
          errors.push(`Project not found for project_integration_modes[${i}]: '${projRef}'.`);
          continue;
        }
        const rawMode =
          "integration_mode" in rec ? rec.integration_mode : rec.integrationMode;
        if (rawMode === null || rawMode === "" || rawMode === "default") {
          projectModePatches.push({ projectId: matched.id, mode: null });
        } else if (isValidIntegrationMode(rawMode)) {
          projectModePatches.push({ projectId: matched.id, mode: rawMode });
        } else {
          errors.push(
            `project_integration_modes[${i}].integration_mode must be feature-branch, per-task-pr, direct, 'default', or null.`,
          );
        }
      }
    }
  }

  // --- 5. Subagent Guardrails ---
  let nextSubagentPatch: Partial<SubagentGuardrailConfig> | undefined;
  if ("subagent_guardrails" in normalized) {
    const raw = normalized.subagent_guardrails;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      errors.push("`subagent_guardrails` must be an object.");
    } else {
      const rec = raw as Record<string, unknown>;
      const patch: Partial<SubagentGuardrailConfig> = {};
      const allowedGuardrailKeys = new Set([
        "enabled",
        "max_concurrent_per_task",
        "maxConcurrentPerTask",
        "max_concurrent_global",
        "maxConcurrentGlobal",
        "max_total_spawns_per_task",
        "maxTotalSpawnsPerTask",
        "max_nesting_depth",
        "maxNestingDepth",
        "inactivity_timeout_ms",
        "inactivityTimeoutMs",
        "task_budget_soft_warn_usd",
        "taskBudgetSoftWarnUsd",
        "task_budget_hard_cap_usd",
        "taskBudgetHardCapUsd",
        "task_token_hard_cap",
        "taskTokenHardCap",
        "default_model_tier",
        "defaultModelTier",
        "reset_limits_to_unlimited",
        "resetLimitsToUnlimited",
      ]);
      for (const k of Object.keys(rec)) {
        if (!allowedGuardrailKeys.has(k)) {
          errors.push(`Unknown subagent_guardrails field '${k}'.`);
        }
      }

      if (rec.reset_limits_to_unlimited === true || rec.resetLimitsToUnlimited === true) {
        patch.maxConcurrentPerTask = null;
        patch.maxConcurrentGlobal = null;
        patch.maxTotalSpawnsPerTask = null;
        patch.taskBudgetSoftWarnUsd = null;
        patch.taskBudgetHardCapUsd = null;
        patch.taskTokenHardCap = null;
      }

      if ("enabled" in rec && rec.enabled !== undefined) {
        if (typeof rec.enabled !== "boolean") {
          errors.push("`subagent_guardrails.enabled` must be a boolean.");
        } else {
          patch.enabled = rec.enabled;
        }
      }

      const checkOptionalPosInt = (
        snake: string,
        camel: keyof SubagentGuardrailConfig,
      ) => {
        const hasSnake = snake in rec && rec[snake] !== undefined;
        const hasCamel = (camel as string) in rec && rec[camel as string] !== undefined;
        if (!hasSnake && !hasCamel) return;
        const val = hasSnake ? rec[snake] : rec[camel as string];
        if (val === null) {
          (patch as Record<string, unknown>)[camel as string] = null;
        } else if (typeof val === "number" && Number.isInteger(val) && val >= 1) {
          (patch as Record<string, unknown>)[camel as string] = val;
        } else {
          errors.push(`\`subagent_guardrails.${snake}\` must be an integer >= 1 or null.`);
        }
      };

      const checkOptionalPosFloat = (
        snake: string,
        camel: keyof SubagentGuardrailConfig,
      ) => {
        const hasSnake = snake in rec && rec[snake] !== undefined;
        const hasCamel = (camel as string) in rec && rec[camel as string] !== undefined;
        if (!hasSnake && !hasCamel) return;
        const val = hasSnake ? rec[snake] : rec[camel as string];
        if (val === null) {
          (patch as Record<string, unknown>)[camel as string] = null;
        } else if (typeof val === "number" && Number.isFinite(val) && val > 0) {
          (patch as Record<string, unknown>)[camel as string] =
            Math.round(val * 10_000) / 10_000;
        } else {
          errors.push(`\`subagent_guardrails.${snake}\` must be a number > 0 or null.`);
        }
      };

      checkOptionalPosInt("max_concurrent_per_task", "maxConcurrentPerTask");
      checkOptionalPosInt("max_concurrent_global", "maxConcurrentGlobal");
      checkOptionalPosInt("max_total_spawns_per_task", "maxTotalSpawnsPerTask");
      checkOptionalPosInt("task_token_hard_cap", "taskTokenHardCap");
      checkOptionalPosFloat("task_budget_soft_warn_usd", "taskBudgetSoftWarnUsd");
      checkOptionalPosFloat("task_budget_hard_cap_usd", "taskBudgetHardCapUsd");

      const rawDepth = rec.max_nesting_depth ?? rec.maxNestingDepth;
      if (rawDepth !== undefined && rawDepth !== 1) {
        errors.push("`subagent_guardrails.max_nesting_depth` is strictly fixed to 1.");
      }

      const rawTimeout = rec.inactivity_timeout_ms ?? rec.inactivityTimeoutMs;
      if (rawTimeout !== undefined) {
        if (typeof rawTimeout !== "number" || !Number.isInteger(rawTimeout) || rawTimeout < 1_000) {
          errors.push(
            "`subagent_guardrails.inactivity_timeout_ms` must be an integer >= 1000 (ms).",
          );
        } else {
          patch.inactivityTimeoutMs = rawTimeout;
        }
      }

      const rawTier = rec.default_model_tier ?? rec.defaultModelTier;
      if (rawTier !== undefined) {
        if (typeof rawTier !== "string" || !VALID_SUBAGENT_TIERS.has(rawTier as SubagentModelTier)) {
          errors.push(
            "`subagent_guardrails.default_model_tier` must be one of: inherit, strong, balanced, fast.",
          );
        } else {
          patch.defaultModelTier = rawTier as SubagentModelTier;
        }
      }

      nextSubagentPatch = patch;
    }
  }

  // --- 5b. Code Review Config ---
  let nextCodeReviewPatch: Partial<CodeReviewConfig> | undefined;
  if ("code_review" in normalized) {
    const raw = normalized.code_review;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      errors.push("`code_review` must be an object.");
    } else {
      const rec = raw as Record<string, unknown>;
      const allowedCodeReviewKeys = new Set([
        "enabled",
        "auto_review_on_complete",
        "autoReviewOnComplete",
        "execution_mode",
        "executionMode",
        "enable_browser_verification",
        "enableBrowserVerification",
        "use_ephemeral_verify_worktree",
        "useEphemeralVerifyWorktree",
        "verify_commands",
        "verifyCommands",
        "review_after_conflict_resolve",
        "reviewAfterConflictResolve",
        "skip_docs_only",
        "skipDocsOnly",
        "model_strategy",
        "modelStrategy",
        "cross_provider_priority",
        "crossProviderPriority",
        "reviewer_provider",
        "reviewerProvider",
        "reviewer_model",
        "reviewerModel",
        "reviewer_effort",
        "reviewerEffort",
        "auto_fix_blockers",
        "autoFixBlockers",
        "max_fix_iterations",
        "maxFixIterations",
        "land_gate_policy",
        "landGatePolicy",
        "on_review_error",
        "onReviewError",
        "inactivity_timeout_ms",
        "inactivityTimeoutMs",
        "custom_instructions",
        "customInstructions",
      ]);
      for (const k of Object.keys(rec)) {
        if (!allowedCodeReviewKeys.has(k)) {
          errors.push(`Unknown code_review field '${k}'.`);
        }
      }

      const rawReviewTimeout = rec.inactivity_timeout_ms ?? rec.inactivityTimeoutMs;
      if (
        rawReviewTimeout !== undefined &&
        (typeof rawReviewTimeout !== "number" || !Number.isFinite(rawReviewTimeout))
      ) {
        errors.push(
          "`code_review.inactivity_timeout_ms` must be a finite number in milliseconds (clamped to 30000-1800000).",
        );
      }

      const camelRec: Record<string, unknown> = {
        enabled: rec.enabled,
        autoReviewOnComplete: rec.auto_review_on_complete ?? rec.autoReviewOnComplete,
        executionMode: rec.execution_mode ?? rec.executionMode,
        enableBrowserVerification:
          rec.enable_browser_verification ?? rec.enableBrowserVerification,
        useEphemeralVerifyWorktree:
          rec.use_ephemeral_verify_worktree ?? rec.useEphemeralVerifyWorktree,
        verifyCommands: rec.verify_commands ?? rec.verifyCommands,
        reviewAfterConflictResolve:
          rec.review_after_conflict_resolve ?? rec.reviewAfterConflictResolve,
        skipDocsOnly: rec.skip_docs_only ?? rec.skipDocsOnly,
        modelStrategy: rec.model_strategy ?? rec.modelStrategy,
        crossProviderPriority: rec.cross_provider_priority ?? rec.crossProviderPriority,
        reviewerProvider: rec.reviewer_provider ?? rec.reviewerProvider,
        reviewerModel: rec.reviewer_model ?? rec.reviewerModel,
        reviewerEffort: rec.reviewer_effort ?? rec.reviewerEffort,
        autoFixBlockers: rec.auto_fix_blockers ?? rec.autoFixBlockers,
        maxFixIterations: rec.max_fix_iterations ?? rec.maxFixIterations,
        landGatePolicy: rec.land_gate_policy ?? rec.landGatePolicy,
        onReviewError: rec.on_review_error ?? rec.onReviewError,
        inactivityTimeoutMs: rawReviewTimeout,
        customInstructions: rec.custom_instructions ?? rec.customInstructions,
      };
      const patch = normalizeProjectReviewConfigPatch(camelRec);
      if (patch) {
        nextCodeReviewPatch = patch;
      }
    }
  }

  // --- 6. Usage Budgets, Quota Display Mode & Usage Actions ---
  let nextUsageBudgets: UsageBudgetSettings | undefined;
  if ("usage_budgets" in normalized) {
    const raw = normalized.usage_budgets;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      errors.push("`usage_budgets` must be an object.");
    } else {
      const rec = raw as Record<string, unknown>;
      const allowedBudgetKeys = new Set([
        "weekly",
        "monthly",
        "reset_to_defaults",
        "resetToDefaults",
      ]);
      for (const k of Object.keys(rec)) {
        if (!allowedBudgetKeys.has(k)) {
          errors.push(`Unknown usage_budgets field '${k}'.`);
        }
      }
      const resetDefaults =
        rec.reset_to_defaults === true || rec.resetToDefaults === true;
      const baseBudgets = resetDefaults
        ? {
            weekly: { ...DEFAULT_USAGE_BUDGETS.weekly },
            monthly: { ...DEFAULT_USAGE_BUDGETS.monthly },
          }
        : ctx.getUsageBudgets();

      const parseScope = (
        scope: "weekly" | "monthly",
        scopeRaw: unknown,
      ): { unit: UsageBudgetUnit; limit: number } | null => {
        if (scopeRaw === undefined) return baseBudgets[scope];
        if (!scopeRaw || typeof scopeRaw !== "object" || Array.isArray(scopeRaw)) {
          errors.push(`\`usage_budgets.${scope}\` must be an object with { unit?, limit? }.`);
          return null;
        }
        const sRec = scopeRaw as Record<string, unknown>;
        let unit = baseBudgets[scope].unit;
        if ("unit" in sRec && sRec.unit !== undefined) {
          if (typeof sRec.unit !== "string" || !VALID_BUDGET_UNITS.has(sRec.unit as UsageBudgetUnit)) {
            errors.push(`\`usage_budgets.${scope}.unit\` must be 'usd' or 'tokens'.`);
            return null;
          }
          unit = sRec.unit as UsageBudgetUnit;
        }
        let limit: number;
        if ("limit" in sRec && sRec.limit !== undefined) {
          if (typeof sRec.limit !== "number" || !Number.isFinite(sRec.limit) || sRec.limit <= 0) {
            errors.push(`\`usage_budgets.${scope}.limit\` must be a positive number.`);
            return null;
          }
          limit = sRec.limit;
        } else if (unit !== baseBudgets[scope].unit) {
          limit =
            unit === "tokens"
              ? DEFAULT_TOKEN_BUDGET_LIMITS[scope]
              : DEFAULT_USD_BUDGET_LIMITS[scope];
        } else {
          limit = baseBudgets[scope].limit;
        }
        return { unit, limit };
      };

      const weekly = parseScope("weekly", rec.weekly);
      const monthly = parseScope("monthly", rec.monthly);
      if (weekly && monthly) {
        nextUsageBudgets = normalizeUsageBudgetSettings({ weekly, monthly });
      }
    }
  }

  let nextQuotaDisplayMode: QuotaDisplayMode | undefined;
  if ("quota_display_mode" in normalized) {
    if (!isValidQuotaDisplayMode(normalized.quota_display_mode)) {
      errors.push("`quota_display_mode` must be 'remaining' or 'used'.");
    } else {
      nextQuotaDisplayMode = normalized.quota_display_mode;
    }
  }

  let shouldClearUsage = false;
  if ("clear_usage_records" in normalized) {
    if (typeof normalized.clear_usage_records !== "boolean") {
      errors.push("`clear_usage_records` must be a boolean.");
    } else {
      shouldClearUsage = normalized.clear_usage_records;
    }
  }

  let shouldRefreshQuotas = false;
  if ("refresh_provider_quotas" in normalized) {
    if (typeof normalized.refresh_provider_quotas !== "boolean") {
      errors.push("`refresh_provider_quotas` must be a boolean.");
    } else {
      shouldRefreshQuotas = normalized.refresh_provider_quotas;
    }
  }

  // --- 7. Layout ---
  let nextShowTaskSidebar: boolean | undefined;
  if ("show_task_sidebar" in normalized) {
    if (typeof normalized.show_task_sidebar !== "boolean") {
      errors.push("`show_task_sidebar` must be a boolean.");
    } else {
      nextShowTaskSidebar = normalized.show_task_sidebar;
    }
  }

  let nextShowBrowserPane: boolean | undefined;
  if ("show_browser_pane" in normalized) {
    if (typeof normalized.show_browser_pane !== "boolean") {
      errors.push("`show_browser_pane` must be a boolean.");
    } else {
      nextShowBrowserPane = normalized.show_browser_pane;
    }
  }

  // --- 8. Remote Access ---
  let nextRemoteAccessEnabled: boolean | undefined;
  if ("remote_access_enabled" in normalized) {
    if (typeof normalized.remote_access_enabled !== "boolean") {
      errors.push("`remote_access_enabled` must be a boolean.");
    } else {
      nextRemoteAccessEnabled = normalized.remote_access_enabled;
    }
  }

  let nextRemoteAccessPort: number | undefined;
  if ("remote_access_port" in normalized) {
    const p = normalized.remote_access_port;
    if (typeof p !== "number" || !Number.isInteger(p) || p < 1 || p > 65535) {
      errors.push("`remote_access_port` must be an integer between 1 and 65535.");
    } else {
      nextRemoteAccessPort = p;
    }
  }

  let shouldRegenerateRemoteToken = false;
  if ("regenerate_remote_access_token" in normalized) {
    if (typeof normalized.regenerate_remote_access_token !== "boolean") {
      errors.push("`regenerate_remote_access_token` must be a boolean.");
    } else {
      shouldRegenerateRemoteToken = normalized.regenerate_remote_access_token;
    }
  }

  let shouldRefreshRemoteStatus = false;
  if ("refresh_remote_access_status" in normalized) {
    if (typeof normalized.refresh_remote_access_status !== "boolean") {
      errors.push("`refresh_remote_access_status` must be a boolean.");
    } else {
      shouldRefreshRemoteStatus = normalized.refresh_remote_access_status;
    }
  }

  // --- 9. App Updates ---
  let nextApplyUpdateOnQuit: boolean | undefined;
  if ("apply_update_on_quit" in normalized) {
    if (typeof normalized.apply_update_on_quit !== "boolean") {
      errors.push("`apply_update_on_quit` must be a boolean.");
    } else if (!ctx.getAppUpdater()) {
      errors.push("`apply_update_on_quit` is unavailable because the app updater is not attached.");
    } else {
      nextApplyUpdateOnQuit = normalized.apply_update_on_quit;
    }
  }

  let shouldCheckForUpdates = false;
  if ("check_for_updates" in normalized) {
    if (typeof normalized.check_for_updates !== "boolean") {
      errors.push("`check_for_updates` must be a boolean.");
    } else if (normalized.check_for_updates && !ctx.getAppUpdater()) {
      errors.push("`check_for_updates` is unavailable because the app updater is not attached.");
    } else {
      shouldCheckForUpdates = normalized.check_for_updates;
    }
  }

  // --- 9. Desktop Pet ---
  let nextDesktopPetEnabled: boolean | undefined;
  if ("desktop_pet_enabled" in normalized) {
    if (typeof normalized.desktop_pet_enabled !== "boolean") {
      errors.push("`desktop_pet_enabled` must be a boolean.");
    } else {
      nextDesktopPetEnabled = normalized.desktop_pet_enabled;
    }
  }

  let nextDesktopPetStopOnQuit: boolean | undefined;
  if ("desktop_pet_stop_on_quit" in normalized) {
    if (typeof normalized.desktop_pet_stop_on_quit !== "boolean") {
      errors.push("`desktop_pet_stop_on_quit` must be a boolean.");
    } else {
      nextDesktopPetStopOnQuit = normalized.desktop_pet_stop_on_quit;
    }
  }

  const nextDesktopPetPrefs: Partial<Omit<DesktopPetPreferences, "version">> = {};
  if ("desktop_pet_display_mode" in normalized) {
    if (!isValidDesktopPetDisplayMode(normalized.desktop_pet_display_mode)) {
      errors.push(
        "`desktop_pet_display_mode` must be one of: full_wallpaper_room, gadget_room, floating.",
      );
    } else {
      nextDesktopPetPrefs.displayMode = normalized.desktop_pet_display_mode as DesktopPetDisplayMode;
    }
  }
  if ("desktop_pet_scale" in normalized) {
    if (!isValidDesktopPetScale(normalized.desktop_pet_scale)) {
      errors.push("`desktop_pet_scale` must be 2, 3, 4, or 5.");
    } else {
      nextDesktopPetPrefs.scale = normalized.desktop_pet_scale as DesktopPetScale;
    }
  }
  if ("desktop_pet_show_room" in normalized) {
    if (typeof normalized.desktop_pet_show_room !== "boolean") {
      errors.push("`desktop_pet_show_room` must be a boolean.");
    } else {
      nextDesktopPetPrefs.showRoomBackground = normalized.desktop_pet_show_room;
    }
  }
  if ("desktop_pet_walk_enabled" in normalized) {
    if (typeof normalized.desktop_pet_walk_enabled !== "boolean") {
      errors.push("`desktop_pet_walk_enabled` must be a boolean.");
    } else {
      nextDesktopPetPrefs.walkEnabled = normalized.desktop_pet_walk_enabled;
    }
  }
  if ("desktop_pet_auto_evacuate" in normalized) {
    if (typeof normalized.desktop_pet_auto_evacuate !== "boolean") {
      errors.push("`desktop_pet_auto_evacuate` must be a boolean.");
    } else {
      nextDesktopPetPrefs.autoEvacuateToMenuBar = normalized.desktop_pet_auto_evacuate;
    }
  }
  if ("desktop_pet_join_all_spaces" in normalized) {
    if (typeof normalized.desktop_pet_join_all_spaces !== "boolean") {
      errors.push("`desktop_pet_join_all_spaces` must be a boolean.");
    } else {
      nextDesktopPetPrefs.joinAllSpaces = normalized.desktop_pet_join_all_spaces;
    }
  }

  if (errors.length > 0) {
    return {
      text: JSON.stringify(
        {
          ok: false,
          error: errors.join(" "),
          errors,
        },
        null,
        2,
      ),
      isError: true,
    };
  }

  // --- All validations passed: apply atomically ---
  const updatedFields: string[] = [];

  if (nextChatProvider !== undefined) {
    ctx.setChatProvider(nextChatProvider);
    updatedFields.push("chat_provider");
  }
  if (nextChatModel !== undefined || hasChatEffortUpdate) {
    const modelToApply =
      nextChatModel ??
      ctx.getChatModel() ??
      resolvedChatModelOption?.model ??
      "";
    if (modelToApply) {
      ctx.setChatModel(modelToApply, hasChatEffortUpdate ? nextChatEffort : undefined);
      if (nextChatModel !== undefined) updatedFields.push("chat_model");
      if (hasChatEffortUpdate) updatedFields.push("chat_effort");
    }
  }

  if (nextWorkerProvider !== undefined) {
    ctx.setWorkerProvider(nextWorkerProvider);
    updatedFields.push("worker_provider");
  }
  if (nextWorkerModel !== undefined || hasWorkerEffortUpdate) {
    const modelToApply =
      nextWorkerModel ??
      ctx.getWorkerModel() ??
      resolvedWorkerModelOption?.model ??
      "";
    if (modelToApply) {
      ctx.setWorkerModel(modelToApply, hasWorkerEffortUpdate ? nextWorkerEffort : undefined);
      if (nextWorkerModel !== undefined) updatedFields.push("worker_model");
      if (hasWorkerEffortUpdate) updatedFields.push("worker_effort");
    }
  }

  if (nextPreferredLanguage !== undefined) {
    ctx.setPreferredLanguage(nextPreferredLanguage);
    updatedFields.push("preferred_language");
  }

  if (nextVoiceReadback !== undefined) {
    ctx.setVoiceReadbackEnabled(nextVoiceReadback);
    updatedFields.push("voice_readback_enabled");
  }

  if (nextVoiceAutoSend !== undefined) {
    ctx.setVoiceAutoSend(nextVoiceAutoSend);
    updatedFields.push("voice_auto_send");
  }

  if (nextDefaultIntegrationMode !== undefined) {
    ctx.setDefaultIntegrationMode(nextDefaultIntegrationMode);
    updatedFields.push("default_integration_mode");
  }

  if (nextAutoLand !== undefined) {
    ctx.setAutoLandOnComplete(nextAutoLand);
    updatedFields.push("auto_land_on_complete");
  }

  if (projectModePatches.length > 0) {
    for (const patch of projectModePatches) {
      ctx.setProjectIntegrationMode(patch.projectId, patch.mode);
    }
    updatedFields.push("project_integration_modes");
  }

  if (nextSubagentPatch !== undefined) {
    ctx.setSubagentGuardrails(nextSubagentPatch);
    updatedFields.push("subagent_guardrails");
  }

  if (nextCodeReviewPatch !== undefined && ctx.setCodeReviewConfig) {
    ctx.setCodeReviewConfig(nextCodeReviewPatch);
    updatedFields.push("code_review");
  }

  if (nextUsageBudgets !== undefined) {
    ctx.setUsageBudgets(nextUsageBudgets);
    updatedFields.push("usage_budgets");
  }

  if (nextQuotaDisplayMode !== undefined) {
    ctx.setQuotaDisplayMode(nextQuotaDisplayMode);
    updatedFields.push("quota_display_mode");
  }

  if (shouldClearUsage) {
    ctx.clearUsageRecords();
    updatedFields.push("clear_usage_records");
  }

  if (shouldRefreshQuotas) {
    await ctx.refreshProviderQuotas();
    updatedFields.push("refresh_provider_quotas");
  }

  if (nextShowTaskSidebar !== undefined || nextShowBrowserPane !== undefined) {
    ctx.setLayout({
      ...(nextShowTaskSidebar !== undefined ? { showTaskSidebar: nextShowTaskSidebar } : {}),
      ...(nextShowBrowserPane !== undefined ? { showBrowserPane: nextShowBrowserPane } : {}),
    });
    if (nextShowTaskSidebar !== undefined) updatedFields.push("show_task_sidebar");
    if (nextShowBrowserPane !== undefined) updatedFields.push("show_browser_pane");
  }

  if (nextRemoteAccessEnabled === false) {
    await ctx.setRemoteAccessEnabled(false);
    updatedFields.push("remote_access_enabled");
  }

  if (nextRemoteAccessPort !== undefined) {
    await ctx.setRemoteAccessPort(nextRemoteAccessPort);
    updatedFields.push("remote_access_port");
  }

  if (shouldRegenerateRemoteToken) {
    ctx.regenerateRemoteAccessToken();
    updatedFields.push("regenerate_remote_access_token");
  }

  if (nextRemoteAccessEnabled === true) {
    await ctx.setRemoteAccessEnabled(true);
    updatedFields.push("remote_access_enabled");
  }

  if (shouldRefreshRemoteStatus) {
    await ctx.refreshRemoteAccessStatusAsync();
    updatedFields.push("refresh_remote_access_status");
  }

  const updater = ctx.getAppUpdater();
  if (nextApplyUpdateOnQuit !== undefined && updater) {
    updater.setApplyOnQuit(nextApplyUpdateOnQuit);
    updatedFields.push("apply_update_on_quit");
  }
  if (shouldCheckForUpdates && updater) {
    await updater.checkForUpdates({ silent: false });
    updatedFields.push("check_for_updates");
  }

  if (nextDesktopPetStopOnQuit !== undefined && ctx.setDesktopPetStopOnQuit) {
    ctx.setDesktopPetStopOnQuit(nextDesktopPetStopOnQuit);
    updatedFields.push("desktop_pet_stop_on_quit");
  }

  if (Object.keys(nextDesktopPetPrefs).length > 0 && ctx.updateDesktopPetPreferences) {
    await ctx.updateDesktopPetPreferences(nextDesktopPetPrefs);
    if (nextDesktopPetPrefs.displayMode !== undefined) {
      updatedFields.push("desktop_pet_display_mode");
    }
    if (nextDesktopPetPrefs.scale !== undefined) {
      updatedFields.push("desktop_pet_scale");
    }
    if (nextDesktopPetPrefs.showRoomBackground !== undefined) {
      updatedFields.push("desktop_pet_show_room");
    }
    if (nextDesktopPetPrefs.walkEnabled !== undefined) {
      updatedFields.push("desktop_pet_walk_enabled");
    }
    if (nextDesktopPetPrefs.autoEvacuateToMenuBar !== undefined) {
      updatedFields.push("desktop_pet_auto_evacuate");
    }
    if (nextDesktopPetPrefs.joinAllSpaces !== undefined) {
      updatedFields.push("desktop_pet_join_all_spaces");
    }
  }

  if (nextDesktopPetEnabled !== undefined && ctx.setDesktopPetEnabled) {
    await ctx.setDesktopPetEnabled(nextDesktopPetEnabled);
    updatedFields.push("desktop_pet_enabled");
  }

  return {
    text: JSON.stringify(
      {
        ok: true,
        updated_fields: updatedFields,
        settings: buildSettingsMcpPayload(ctx, {
          section: "all",
          includeModelCatalog: false,
        }),
      },
      null,
      2,
    ),
  };
}

function resolveTailnetNodeByRef(
  nodes: readonly TailnetNodeView[],
  ref: string,
): TailnetNodeView | null {
  const trimmed = ref.trim();
  if (!trimmed) return null;
  const exactId = nodes.find((n) => n.id === trimmed);
  if (exactId) return exactId;
  const lower = trimmed.toLowerCase();
  return (
    nodes.find(
      (n) =>
        n.label.toLowerCase() === lower ||
        n.host.toLowerCase() === lower ||
        n.baseUrl.toLowerCase() === lower,
    ) ?? null
  );
}

export async function handleTailnetMcpToolCallOp(
  name: string,
  args: Record<string, unknown>,
  ctx: SettingsOpsContext,
): Promise<MCPToolResult> {
  switch (name) {
    case "list_tailnet_nodes": {
      if (args.discover_peers === true || args.discoverPeers === true) {
        await ctx.discoverTailnetPeersAsync();
      }
      if (args.check_health === true || args.checkHealth === true) {
        const nodeRef =
          typeof args.node_id === "string"
            ? args.node_id.trim()
            : typeof args.nodeId === "string"
              ? args.nodeId.trim()
              : "";
        if (nodeRef) {
          const current = ctx.getTailnetState();
          const matched = resolveTailnetNodeByRef(current.nodes, nodeRef);
          if (!matched) {
            return {
              text: JSON.stringify(
                { ok: false, error: `Tailnet node not found: '${nodeRef}'` },
                null,
                2,
              ),
              isError: true,
            };
          }
          await ctx.checkTailnetNodeHealth(matched.id);
        } else {
          await ctx.checkAllTailnetNodesHealth();
        }
      }
      return {
        text: JSON.stringify(
          {
            ok: true,
            tailnet: ctx.getTailnetState(),
          },
          null,
          2,
        ),
      };
    }

    case "upsert_tailnet_node": {
      const rawScheme = args.scheme;
      if (
        rawScheme !== undefined &&
        rawScheme !== null &&
        rawScheme !== "" &&
        rawScheme !== "http" &&
        rawScheme !== "https"
      ) {
        return {
          text: JSON.stringify(
            { ok: false, error: "`scheme` must be 'http' or 'https'." },
            null,
            2,
          ),
          isError: true,
        };
      }
      const nodeIdRaw =
        typeof args.node_id === "string" && args.node_id.trim()
          ? args.node_id.trim()
          : typeof args.id === "string" && args.id.trim()
            ? args.id.trim()
            : undefined;
      const existingMatch = nodeIdRaw
        ? resolveTailnetNodeByRef(ctx.getTailnetState().nodes, nodeIdRaw)
        : null;

      const input: TailnetNodeUpsertInput = {
        ...(nodeIdRaw ? { id: existingMatch?.id ?? nodeIdRaw } : {}),
        ...(typeof args.label === "string" ? { label: args.label } : {}),
        ...(rawScheme === "http" || rawScheme === "https"
          ? { scheme: rawScheme as TailnetEndpointScheme }
          : {}),
        ...(typeof args.host === "string" ? { host: args.host } : {}),
        ...(typeof args.port === "number" ? { port: args.port } : {}),
        ...(typeof args.token === "string" ? { token: args.token } : {}),
        ...(typeof args.connect_uri === "string"
          ? { connectUri: args.connect_uri }
          : typeof args.connectUri === "string"
            ? { connectUri: args.connectUri }
            : {}),
        ...(typeof args.allow_non_tailnet === "boolean"
          ? { allowNonTailnet: args.allow_non_tailnet }
          : typeof args.allowNonTailnet === "boolean"
            ? { allowNonTailnet: args.allowNonTailnet }
            : {}),
        ...(typeof args.tailscale_ip === "string" || args.tailscale_ip === null
          ? { tailscaleIp: args.tailscale_ip as string | null }
          : {}),
        ...(typeof args.magic_dns_name === "string" || args.magic_dns_name === null
          ? { magicDnsName: args.magic_dns_name as string | null }
          : {}),
        ...(typeof args.hostname === "string" || args.hostname === null
          ? { hostname: args.hostname as string | null }
          : {}),
        ...(typeof args.os === "string" || args.os === null
          ? { os: args.os as string | null }
          : {}),
      };

      const res = ctx.upsertTailnetNode(input);
      if (!res.ok) {
        return {
          text: JSON.stringify({ ok: false, error: res.error ?? "Failed to save Tailnet node" }, null, 2),
          isError: true,
        };
      }

      if ((args.check_health === true || args.checkHealth === true) && res.node?.id) {
        const checked = await ctx.checkTailnetNodeHealth(res.node.id);
        const latestNode =
          checked.state.nodes.find((n) => n.id === res.node!.id) ?? res.node;
        return {
          text: JSON.stringify(
            {
              ok: true,
              node: latestNode,
              health: checked.health,
              state: checked.state,
            },
            null,
            2,
          ),
        };
      }

      return {
        text: JSON.stringify(
          {
            ok: true,
            node: res.node,
            state: res.state,
          },
          null,
          2,
        ),
      };
    }

    case "remove_tailnet_node": {
      const rawRef =
        typeof args.node_id === "string"
          ? args.node_id.trim()
          : typeof args.nodeId === "string"
            ? args.nodeId.trim()
            : "";
      if (!rawRef) {
        return {
          text: JSON.stringify({ ok: false, error: "`node_id` is required." }, null, 2),
          isError: true,
        };
      }
      if (rawRef.toLowerCase() === LOCAL_TAILNET_NODE_ID) {
        return {
          text: JSON.stringify({ ok: false, error: "Cannot remove the built-in local node." }, null, 2),
          isError: true,
        };
      }
      const matched = resolveTailnetNodeByRef(ctx.getTailnetState().nodes, rawRef);
      const targetId = matched?.id ?? rawRef;
      const res = ctx.removeTailnetNode(targetId);
      return {
        text: JSON.stringify(
          {
            ok: res.ok,
            ...(res.ok ? { removed_node_id: targetId } : {}),
            ...(res.error ? { error: res.error } : {}),
            state: res.state,
          },
          null,
          2,
        ),
        isError: !res.ok,
      };
    }

    case "select_tailnet_node": {
      const rawRef =
        typeof args.node_id === "string"
          ? args.node_id.trim()
          : typeof args.nodeId === "string"
            ? args.nodeId.trim()
            : "";
      if (!rawRef) {
        return {
          text: JSON.stringify(
            { ok: false, error: "`node_id` ('local' or a registered node ID/label) is required." },
            null,
            2,
          ),
          isError: true,
        };
      }
      const targetId =
        rawRef.toLowerCase() === LOCAL_TAILNET_NODE_ID
          ? LOCAL_TAILNET_NODE_ID
          : resolveTailnetNodeByRef(ctx.getTailnetState().nodes, rawRef)?.id ?? rawRef;
      const res = await ctx.selectTailnetNode(targetId);
      return {
        text: JSON.stringify(
          {
            ok: res.ok,
            active_node_id: res.activeNodeId,
            ...(res.error ? { error: res.error } : {}),
            state: res.state,
          },
          null,
          2,
        ),
        isError: !res.ok,
      };
    }

    default:
      return {
        text: JSON.stringify({ ok: false, error: `Unknown Tailnet MCP tool: ${name}` }),
        isError: true,
      };
  }
}
