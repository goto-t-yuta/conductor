import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserManager } from "../src/main/browser-manager.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import { buildOrchestratorDeveloperInstructions } from "../src/main/controller/prompt-helpers.js";
import {
  maskSecretToken,
  maskUriTokenParam,
  redactSensitiveToolDetail,
  type AppUpdaterSettingsAdapter,
} from "../src/main/controller/settings-ops.js";
import { LocalMCPServer, conductorMCPTools } from "../src/main/local-mcp-server.js";
import { StateStore } from "../src/main/state-store.js";
import { SettingsModal } from "../src/renderer/components/SettingsModal.js";
import { UsagePanel } from "../src/renderer/components/UsagePanel.js";
import { getFriendlyToolLabel } from "../src/shared/i18n.js";
import type { AppSnapshot, AppUpdateState, ProviderStatus } from "../src/shared/types.js";
import { createInitialAppUpdateState } from "../src/shared/updater.js";

const tempDirs: string[] = [];
const activeServers: LocalMCPServer[] = [];
const activeControllers: ConductorController[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeStubBrowser(): BrowserManager {
  return {
    getTabs: () => [],
    getActiveTabId: () => null,
    isPickingElement: () => false,
    restore: () => {},
    getDiagnostics: () => ({ consoleErrors: [], networkErrors: [] }),
  } as unknown as BrowserManager;
}

async function callMcpTool(
  mcpUrl: string,
  bearerToken: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ isError: boolean; payload: Record<string, unknown>; rawText: string }> {
  const res = await fetch(mcpUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${bearerToken}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Math.floor(Math.random() * 100_000) + 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  expect(res.status).toBe(200);
  const rpc = (await res.json()) as {
    result: { isError?: boolean; content: Array<{ text: string }> };
  };
  const rawText = rpc.result.content[0]?.text ?? "{}";
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    payload = { raw: rawText };
  }
  return {
    isError: Boolean(rpc.result.isError),
    payload,
    rawText,
  };
}

function seedMockProviders(controller: ConductorController): void {
  const internal = controller as unknown as {
    providers: Record<"codex" | "agy" | "claude", ProviderStatus>;
    chatProvider: "codex" | "agy" | "claude";
    workerProvider: "codex" | "agy" | "claude";
    chatModel: string | null;
    chatEffort: string | null;
    workerModel: string | null;
    workerEffort: string | null;
  };
  internal.providers = {
    codex: {
      id: "codex",
      label: "Codex",
      available: true,
      detail: "接続済み (2 models)",
      models: [
        {
          id: "gpt-5.4",
          model: "gpt-5.4",
          displayName: "GPT-5.4",
          description: "Flagship Codex model",
          supportedEfforts: ["low", "medium", "high"],
          defaultEffort: "medium",
          isDefault: true,
        },
        {
          id: "gpt-5.4-mini",
          model: "gpt-5.4-mini",
          displayName: "GPT-5.4 Mini",
          description: "Fast Codex model",
          supportedEfforts: ["minimal", "low", "medium"],
          defaultEffort: "low",
          isDefault: false,
        },
      ],
    },
    claude: {
      id: "claude",
      label: "Claude",
      available: true,
      detail: "利用可能 (Claude Code)",
      models: [
        {
          id: "claude-sonnet-4-6",
          model: "claude-sonnet-4-6",
          displayName: "Claude Sonnet 4.6",
          description: "Balanced Claude model",
          supportedEfforts: ["low", "medium", "high"],
          defaultEffort: "medium",
          isDefault: true,
        },
        {
          id: "claude-opus-4-6",
          model: "claude-opus-4-6",
          displayName: "Claude Opus 4.6",
          description: "Strongest Claude model",
          supportedEfforts: ["medium", "high"],
          defaultEffort: "high",
          isDefault: false,
        },
      ],
    },
    agy: {
      id: "agy",
      label: "AGY",
      available: false,
      detail: "agy CLI 未検出",
      models: [],
    },
  };
  internal.chatProvider = "codex";
  internal.chatModel = "gpt-5.4";
  internal.chatEffort = "low";
  internal.workerProvider = "codex";
  internal.workerModel = "gpt-5.4";
  internal.workerEffort = "medium";
}

async function createControllerWithMcp(options?: {
  dataDir?: string;
  appUpdater?: AppUpdaterSettingsAdapter | null;
  onVoiceReadbackDisabled?: () => void;
  scheduledJobExecutor?: ConstructorParameters<typeof ConductorController>[0]["scheduledJobExecutor"];
}) {
  const dataDir = options?.dataDir ?? makeTempDir("conductor-settings-mcp-");
  const store = new StateStore(dataDir);
  const snapshots: AppSnapshot[] = [];
  const controller = new ConductorController({
    store,
    browser: makeStubBrowser(),
    onSnapshot: (snap) => {
      snapshots.push(snap);
    },
    detectRemoteNetwork: () => ({
      tailscaleIp: "100.64.0.10",
      magicDnsName: "macbook.tailnet.ts.net",
      lanIp: "192.168.1.25",
    }),
    discoverTailnetPeers: () => [
      {
        id: "peer-studio",
        hostName: "mac-studio",
        dnsName: "mac-studio.tailnet.ts.net",
        tailscaleIp: "100.64.0.42",
        tailscaleIpv6: null,
        os: "macOS",
        online: true,
        active: true,
        relay: null,
      },
    ],
    appUpdater: options?.appUpdater ?? null,
    onVoiceReadbackDisabled: options?.onVoiceReadbackDisabled,
    scheduledJobExecutor: options?.scheduledJobExecutor,
  });
  activeControllers.push(controller);
  seedMockProviders(controller);

  const internal = controller as unknown as {
    handleMCPToolCall: (
      name: string,
      args: Record<string, unknown>,
    ) => Promise<{ text: string; isError?: boolean }>;
  };
  const mcpServer = new LocalMCPServer(conductorMCPTools(), (name, args) =>
    internal.handleMCPToolCall(name, args),
  );
  activeServers.push(mcpServer);
  const mcpUrl = await mcpServer.start();

  return {
    dataDir,
    store,
    controller,
    snapshots,
    mcpServer,
    mcpUrl,
    token: mcpServer.bearerToken,
  };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop()!;
    await srv.stop();
  }
  while (activeControllers.length > 0) {
    const ctrl = activeControllers.pop()!;
    await ctrl.shutdown();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe("MCP Settings, Scheduled Jobs CRUD, Tailnet & Secret Masking", () => {
  it("registers all settings, scheduled job CRUD, Tailnet, and project tools with i18n labels and orchestrator prompt guidance", () => {
    const toolNames = conductorMCPTools().map((t) => t.name);
    const expectedNewTools = [
      "get_settings",
      "update_settings",
      "list_scheduled_jobs",
      "create_scheduled_job",
      "update_scheduled_job",
      "delete_scheduled_job",
      "run_scheduled_job",
      "cancel_scheduled_job",
      "list_tailnet_nodes",
      "upsert_tailnet_node",
      "remove_tailnet_node",
      "select_tailnet_node",
      "remove_project",
      "rescan_projects",
    ];

    for (const name of expectedNewTools) {
      expect(toolNames).toContain(name);
      expect(getFriendlyToolLabel(name, "ja")).not.toBe(name);
      expect(getFriendlyToolLabel(name, "en")).not.toBe(name);
    }

    const prompt = buildOrchestratorDeveloperInstructions("ja");
    expect(prompt).toContain("get_settings");
    expect(prompt).toContain("update_settings");
    expect(prompt).toContain("create_scheduled_job");
    expect(prompt).toContain("update_scheduled_job");
    expect(prompt).toContain("delete_scheduled_job");
    expect(prompt).toContain("upsert_tailnet_node");
  });

  it("masks all secret tokens in get_settings, remote_access, tailnet, and tool-chip redaction helpers", async () => {
    const { controller, mcpUrl, token } = await createControllerWithMcp();

    const rawRemoteToken = controller.getSnapshot().remoteAccessToken!;
    expect(rawRemoteToken.length).toBeGreaterThanOrEqual(24);

    // Register a remote Tailnet node with a secret token
    const secretNodeToken = "tailnet_secret_bearer_token_9876543210";
    const upsertNodeRes = await callMcpTool(mcpUrl, token, "upsert_tailnet_node", {
      label: "Studio Node",
      host: "100.64.0.42",
      port: 4789,
      token: secretNodeToken,
    });
    expect(upsertNodeRes.isError).toBe(false);
    expect(upsertNodeRes.rawText).not.toContain(secretNodeToken);
    expect(upsertNodeRes.rawText).toContain("tokenMasked");

    // Read full settings via get_settings and confirm ZERO raw secret leakage
    const settingsRes = await callMcpTool(mcpUrl, token, "get_settings", {});
    expect(settingsRes.isError).toBe(false);
    expect(settingsRes.rawText).not.toContain(rawRemoteToken);
    expect(settingsRes.rawText).not.toContain(secretNodeToken);

    const settings = settingsRes.payload.settings as Record<string, Record<string, unknown>>;
    expect(settings.remote_access.has_token).toBe(true);
    expect(settings.remote_access.token_masked).toBe(maskSecretToken(rawRemoteToken));
    expect(String(settings.remote_access.connect_uri_masked)).toContain("token=••••••••");
    expect(String(settings.remote_access.connect_uri_masked)).not.toContain(rawRemoteToken);

    // Section filter & invalid section validation
    const voiceOnly = await callMcpTool(mcpUrl, token, "get_settings", { section: "voice" });
    expect(voiceOnly.isError).toBe(false);
    expect(Object.keys(voiceOnly.payload.settings as object)).toEqual(["voice"]);

    const badSection = await callMcpTool(mcpUrl, token, "get_settings", { section: "invalid_sec" });
    expect(badSection.isError).toBe(true);

    // Verify tool-chip redaction helper strips tokens from JSON args, connect URIs, and Bearer headers
    const dirtyDetail = JSON.stringify({
      host: "100.64.0.42",
      token: secretNodeToken,
      connect_uri: `conductor://connect?url=http://100.64.0.42:4789&token=${rawRemoteToken}`,
      auth: `Bearer ${secretNodeToken}`,
    });
    const cleaned = redactSensitiveToolDetail(dirtyDetail)!;
    expect(cleaned).not.toContain(secretNodeToken);
    expect(cleaned).not.toContain(rawRemoteToken);
    expect(maskUriTokenParam(`conductor://connect?url=http://100.64.0.10:4789&token=${rawRemoteToken}`)).toBe(
      "conductor://connect?url=http://100.64.0.10:4789&token=••••••••",
    );
  });

  it("atomically updates all UI settings via update_settings, syncs live AppSnapshot & React UI, and persists across restarts", async () => {
    const projectDir = makeTempDir("conductor-proj-alpha-");
    let updaterState: AppUpdateState = {
      ...createInitialAppUpdateState({
        currentVersion: "0.1.0",
        isDevMode: false,
        platform: "darwin",
        arch: "arm64",
        canSelfUpdate: true,
      }),
      status: "ready_to_install",
      updateAvailable: true,
      stagedVersionTag: "v0.2.0",
    };
    const checkForUpdatesSpy = vi.fn(async () => updaterState);
    const mockUpdater: AppUpdaterSettingsAdapter = {
      getState: () => updaterState,
      setApplyOnQuit: (enabled: boolean) => {
        updaterState = { ...updaterState, applyOnQuit: enabled };
        return updaterState;
      },
      checkForUpdates: checkForUpdatesSpy,
    };
    const voiceStopSpy = vi.fn();

    const { dataDir, controller, snapshots, mcpUrl, token } = await createControllerWithMcp({
      appUpdater: mockUpdater,
      onVoiceReadbackDisabled: voiceStopSpy,
    });

    const registered = controller.registerProject(projectDir, "AlphaRepo");
    expect(registered).not.toBeNull();

    // Seed a usage record so we can verify clear_usage_records
    (controller as unknown as { usageRecords: Array<{ id: string }> }).usageRecords = [
      {
        id: "u1",
        timestamp: "2026-12-09T00:00:00.000Z",
        source: "chat",
        provider: "codex",
        model: "gpt-5.4",
        inputTokens: 100,
        cachedInputTokens: 0,
        outputTokens: 50,
        costUsd: 0.01,
        isEstimated: false,
      } as never,
    ];

    const oldRemoteToken = controller.getSnapshot().remoteAccessToken!;

    // Update multiple settings in one partial update call
    const updateRes = await callMcpTool(mcpUrl, token, "update_settings", {
      chat_provider: "claude",
      chat_model: "Claude Sonnet 4.6", // displayName resolution
      chat_effort: "high",
      worker_provider: "claude",
      worker_model: "claude-opus-4-6",
      worker_effort: "high",
      preferred_language: "en",
      voice_readback_enabled: true,
      voice_auto_send: true,
      default_integration_mode: "per-task-pr",
      auto_land_on_complete: false,
      project_integration_modes: [
        { project: "AlphaRepo", integration_mode: "direct" },
      ],
      subagent_guardrails: {
        enabled: true,
        max_concurrent_per_task: 4,
        max_concurrent_global: 8,
        max_total_spawns_per_task: 12,
        inactivity_timeout_ms: 180_000,
        task_budget_soft_warn_usd: 2.5,
        task_budget_hard_cap_usd: 5,
        task_token_hard_cap: 500_000,
        default_model_tier: "strong",
      },
      usage_budgets: {
        weekly: { unit: "usd", limit: 40 },
        monthly: { unit: "tokens", limit: 15_000_000 },
      },
      quota_display_mode: "remaining",
      clear_usage_records: true,
      show_task_sidebar: false,
      show_browser_pane: false,
      remote_access_port: 4795,
      regenerate_remote_access_token: true,
      apply_update_on_quit: true,
      check_for_updates: true,
    });

    expect(updateRes.isError).toBe(false);
    expect(updateRes.payload.ok).toBe(true);
    expect(checkForUpdatesSpy).toHaveBeenCalledTimes(1);
    expect(updaterState.applyOnQuit).toBe(true);

    // Confirm rotated remote token is NOT leaked raw in update_settings output
    const newRemoteToken = controller.getSnapshot().remoteAccessToken!;
    expect(newRemoteToken).not.toBe(oldRemoteToken);
    expect(updateRes.rawText).not.toContain(newRemoteToken);
    expect(updateRes.rawText).not.toContain(oldRemoteToken);

    // Confirm live AppSnapshot pushed to renderer matches every updated setting
    const latestSnap = snapshots[snapshots.length - 1]!;
    expect(latestSnap.chatProvider).toBe("claude");
    expect(latestSnap.chatModel).toBe("claude-sonnet-4-6");
    expect(latestSnap.chatEffort).toBe("high");
    expect(latestSnap.workerProvider).toBe("claude");
    expect(latestSnap.workerModel).toBe("claude-opus-4-6");
    expect(latestSnap.workerEffort).toBe("high");
    expect(latestSnap.preferredLanguage).toBe("en");
    expect(latestSnap.voiceReadbackEnabled).toBe(true);
    expect(latestSnap.voiceAutoSend).toBe(true);
    expect(latestSnap.defaultIntegrationMode).toBe("per-task-pr");
    expect(latestSnap.autoLandOnComplete).toBe(false);
    expect(latestSnap.projects.find((p) => p.name === "AlphaRepo")?.integrationMode).toBe("direct");
    expect(latestSnap.subagentGuardrails).toMatchObject({
      enabled: true,
      maxConcurrentPerTask: 4,
      maxConcurrentGlobal: 8,
      maxTotalSpawnsPerTask: 12,
      inactivityTimeoutMs: 180_000,
      taskBudgetSoftWarnUsd: 2.5,
      taskBudgetHardCapUsd: 5,
      taskTokenHardCap: 500_000,
      defaultModelTier: "strong",
    });
    expect(latestSnap.usageBudgets).toEqual({
      weekly: { unit: "usd", limit: 40 },
      monthly: { unit: "tokens", limit: 15_000_000 },
    });
    expect(latestSnap.quotaDisplayMode).toBe("remaining");
    expect(latestSnap.usageRecords).toEqual([]);
    expect(latestSnap.showTaskSidebar).toBe(false);
    expect(latestSnap.showBrowserPane).toBe(false);
    expect(latestSnap.remoteAccessPort).toBe(4795);

    // Verify React UI components reflect the live snapshot props immediately
    const modalHtml = renderToStaticMarkup(
      <SettingsModal
        defaultIntegrationMode={latestSnap.defaultIntegrationMode}
        autoLandOnComplete={latestSnap.autoLandOnComplete}
        preferredLanguage={latestSnap.preferredLanguage}
        voiceReadbackEnabled={Boolean(latestSnap.voiceReadbackEnabled)}
        voiceAutoSend={Boolean(latestSnap.voiceAutoSend)}
        projects={latestSnap.projects}
        subagentGuardrails={latestSnap.subagentGuardrails}
        usageBudgets={latestSnap.usageBudgets}
        quotaDisplayMode={latestSnap.quotaDisplayMode}
        onClose={vi.fn()}
        onSetDefaultIntegrationMode={vi.fn()}
        onSetProjectIntegrationMode={vi.fn()}
      />,
    );
    expect(modalHtml).toContain('data-testid="preferred-language-en" aria-pressed="true"');
    expect(modalHtml).toContain('data-testid="voice-readback-toggle"');
    expect(modalHtml).toContain('data-testid="auto-land-toggle"');

    const usageHtml = renderToStaticMarkup(
      <UsagePanel
        usageRecords={[]}
        usageBudgets={latestSnap.usageBudgets}
        quotaDisplayMode={latestSnap.quotaDisplayMode}
        providerQuotas={{
          codex: {
            provider: "codex",
            status: "live",
            updatedAt: "2026-12-09T00:00:00Z",
            windows: [
              {
                id: "five_hour",
                windowDurationMins: 300,
                usedPercent: 40,
                remainingPercent: 60,
                resetsAt: null,
              },
            ],
          },
        }}
        locale="en"
      />,
    );
    expect(usageHtml).toContain('data-testid="usage-quota-mode-remaining" aria-pressed="true"');

    // Disabling voice_readback_enabled immediately invokes onVoiceReadbackDisabled
    const disableVoice = await callMcpTool(mcpUrl, token, "update_settings", {
      voice_readback_enabled: false,
      subagent_guardrails: { reset_limits_to_unlimited: true },
      project_integration_modes: [{ project: "AlphaRepo", integration_mode: "default" }],
    });
    expect(disableVoice.isError).toBe(false);
    expect(voiceStopSpy).toHaveBeenCalledTimes(1);
    expect(controller.getSubagentGuardrails().maxConcurrentPerTask).toBeNull();
    expect(controller.getSnapshot().projects.find((p) => p.name === "AlphaRepo")?.integrationMode).toBeUndefined();

    // Verify persistence on disk by loading a fresh StateStore + ConductorController
    const reloadedStore = new StateStore(dataDir);
    const reloadedState = reloadedStore.load();
    expect(reloadedState.chatProvider).toBe("claude");
    expect(reloadedState.chatModel).toBe("claude-sonnet-4-6");
    expect(reloadedState.preferredLanguage).toBe("en");
    expect(reloadedState.voiceAutoSend).toBe(true);
    expect(reloadedState.voiceReadbackEnabled).toBe(false);
    expect(reloadedState.defaultIntegrationMode).toBe("per-task-pr");
    expect(reloadedState.autoLandOnComplete).toBe(false);
    expect(reloadedState.quotaDisplayMode).toBe("remaining");
    expect(reloadedState.remoteAccessPort).toBe(4795);
  });

  it("rejects invalid settings atomically without partially mutating other fields", async () => {
    const { controller, mcpUrl, token } = await createControllerWithMcp();

    // Unavailable provider ("agy" is marked available: false in seedMockProviders)
    const unavailRes = await callMcpTool(mcpUrl, token, "update_settings", {
      preferred_language: "en",
      chat_provider: "agy",
    });
    expect(unavailRes.isError).toBe(true);
    expect(controller.getSnapshot().preferredLanguage).toBe("ja");

    // Unsupported effort for model + invalid port
    const badEffortRes = await callMcpTool(mcpUrl, token, "update_settings", {
      auto_land_on_complete: false,
      chat_model: "gpt-5.4-mini",
      chat_effort: "high", // gpt-5.4-mini only supports minimal | low | medium
      remote_access_port: 70000,
    });
    expect(badEffortRes.isError).toBe(true);
    expect(controller.getSnapshot().autoLandOnComplete).toBe(true);
    expect(controller.getSnapshot().chatModel).toBe("gpt-5.4");

    // Unknown field rejected clearly
    const unknownKeyRes = await callMcpTool(mcpUrl, token, "update_settings", {
      non_existent_setting: true,
    });
    expect(unknownKeyRes.isError).toBe(true);
    expect(String(unknownKeyRes.payload.error)).toContain("non_existent_setting");

    // Empty payload rejected
    const emptyRes = await callMcpTool(mcpUrl, token, "update_settings", {});
    expect(emptyRes.isError).toBe(true);
  });

  it("supports full Scheduled Agent Jobs CRUD, template creation, duplication, run, and cancel via MCP", async () => {
    const projectDir = makeTempDir("conductor-job-proj-");
    let cancelRunningSpy = vi.fn();
    let resolveRunningJob: (() => void) | null = null;

    const { controller, mcpUrl, token } = await createControllerWithMcp({
      scheduledJobExecutor: () => {
        const promise = new Promise<{ ok: boolean; cancelled?: boolean }>((resolve) => {
          resolveRunningJob = () => resolve({ ok: false, cancelled: true });
        });
        return {
          cancel: () => {
            cancelRunningSpy();
            resolveRunningJob?.();
          },
          promise,
        };
      },
    });
    controller.registerProject(projectDir, "BackendService");

    // 1. List with starter templates
    const initialList = await callMcpTool(mcpUrl, token, "list_scheduled_jobs", {
      include_templates: true,
    });
    expect(initialList.isError).toBe(false);
    expect(initialList.payload.total).toBe(0);
    expect((initialList.payload.templates as unknown[]).length).toBeGreaterThanOrEqual(3);

    // 2. Create from template_id linked to project name
    const createdFromTpl = await callMcpTool(mcpUrl, token, "create_scheduled_job", {
      template_id: "repo-pr-ci-watch",
      name: "Backend PR Watch",
      project: "BackendService",
      interval_minutes: 45,
      provider: "claude",
      model: "claude-sonnet-4-6",
    });
    expect(createdFromTpl.isError).toBe(false);
    const job1 = createdFromTpl.payload.job as Record<string, unknown>;
    expect(job1.name).toBe("Backend PR Watch");
    expect(job1.project_name).toBe("BackendService");
    expect(job1.interval_minutes).toBe(45);
    expect(job1.provider).toBe("claude");
    expect(job1.model).toBe("claude-sonnet-4-6");

    // 3. Reject invalid cron expression on create
    const badCron = await callMcpTool(mcpUrl, token, "create_scheduled_job", {
      name: "Broken Cron",
      prompt: "Check inbox",
      schedule_kind: "cron",
      cron_expression: "99 * * * *",
    });
    expect(badCron.isError).toBe(true);

    // 4. Duplicate existing job via copy_from_job_id
    const duplicated = await callMcpTool(mcpUrl, token, "create_scheduled_job", {
      copy_from_job_id: "Backend PR Watch",
      name: "Weekday Morning PR Watch",
      schedule_kind: "cron",
      cron_expression: "0 9 * * 1-5",
    });
    expect(duplicated.isError).toBe(false);
    const job2 = duplicated.payload.job as Record<string, unknown>;
    expect(job2.schedule_kind).toBe("cron");
    expect(job2.cron_expression).toBe("0 9 * * 1-5");

    // 5. Partial update via update_scheduled_job (by name)
    const updated = await callMcpTool(mcpUrl, token, "update_scheduled_job", {
      job_id: "Backend PR Watch",
      enabled: false,
      description: "Paused during maintenance",
      project: "General",
    });
    expect(updated.isError).toBe(false);
    const updatedJob = updated.payload.job as Record<string, unknown>;
    expect(updatedJob.enabled).toBe(false);
    expect(updatedJob.next_run_at).toBeNull();
    expect(updatedJob.description).toBe("Paused during maintenance");
    expect(updatedJob.project_id).toBeNull();

    // 6. Run manually & cancel in-flight job via MCP
    const started = await callMcpTool(mcpUrl, token, "run_scheduled_job", {
      job_id: String(job2.id),
    });
    expect(started.isError).toBe(false);
    expect(controller.listScheduledJobs().find((j) => j.id === job2.id)?.lastStatus).toBe("running");

    const cancelled = await callMcpTool(mcpUrl, token, "cancel_scheduled_job", {
      job_id: "Weekday Morning PR Watch",
    });
    expect(cancelled.isError).toBe(false);
    expect(cancelRunningSpy).toHaveBeenCalledTimes(1);

    // 7. Delete job via delete_scheduled_job
    const deleted = await callMcpTool(mcpUrl, token, "delete_scheduled_job", {
      job_id: "Backend PR Watch",
    });
    expect(deleted.isError).toBe(false);
    expect(controller.listScheduledJobs()).toHaveLength(1);
  });

  it("manages Tailnet nodes and project registration removal via MCP safely", async () => {
    const projectDir = makeTempDir("conductor-removable-proj-");
    const { controller, mcpUrl, token } = await createControllerWithMcp();
    controller.registerProject(projectDir, "TempProject");

    // Discover Tailnet peers
    const discovered = await callMcpTool(mcpUrl, token, "list_tailnet_nodes", {
      discover_peers: true,
    });
    expect(discovered.isError).toBe(false);
    const tailnetSnap = discovered.payload.tailnet as { discoveredPeers: Array<{ hostName: string }> };
    expect(tailnetSnap.discoveredPeers.map((p) => p.hostName)).toContain("mac-studio");

    // Reject external non-Tailnet host without allow_non_tailnet
    const blockedExternal = await callMcpTool(mcpUrl, token, "upsert_tailnet_node", {
      host: "example.com",
      port: 4789,
      token: "ext_secret_token_123456",
    });
    expect(blockedExternal.isError).toBe(true);

    // Upsert via connect_uri and update label without resending token
    const secretTok = "uri_secret_token_abcdef123456";
    const added = await callMcpTool(mcpUrl, token, "upsert_tailnet_node", {
      label: "Mac Studio",
      connect_uri: `conductor://connect?url=http://mac-studio.tailnet.ts.net:4789&token=${secretTok}`,
    });
    expect(added.isError).toBe(false);
    expect(added.rawText).not.toContain(secretTok);
    const nodeId = (added.payload.node as { id: string }).id;

    const renamed = await callMcpTool(mcpUrl, token, "upsert_tailnet_node", {
      node_id: nodeId,
      label: "Mac Studio M3",
      host: "mac-studio.tailnet.ts.net",
      port: 4789,
    });
    expect(renamed.isError).toBe(false);
    expect((renamed.payload.node as { label: string; hasToken: boolean }).label).toBe("Mac Studio M3");
    expect((renamed.payload.node as { hasToken: boolean }).hasToken).toBe(true);

    // Select local & remove node by label
    const selectedLocal = await callMcpTool(mcpUrl, token, "select_tailnet_node", {
      node_id: "local",
    });
    expect(selectedLocal.isError).toBe(false);

    const removedNode = await callMcpTool(mcpUrl, token, "remove_tailnet_node", {
      node_id: "Mac Studio M3",
    });
    expect(removedNode.isError).toBe(false);
    expect(controller.getTailnetState().nodes).toHaveLength(0);

    // Remove registered project without deleting folder on disk
    const removedProj = await callMcpTool(mcpUrl, token, "remove_project", {
      project: "TempProject",
    });
    expect(removedProj.isError).toBe(false);
    expect(fs.existsSync(projectDir)).toBe(true);
    expect(controller.getSnapshot().projects.some((p) => p.name === "TempProject")).toBe(false);
  });

  it("starts/stops Remote Bridge live via update_settings and performs live Tailnet health checks, effort-only updates, and budget resets", async () => {
    const net = await import("node:net");
    const freePort = await new Promise<number>((resolve, reject) => {
      const srv = net.createServer();
      srv.once("error", reject);
      srv.listen(0, "127.0.0.1", () => {
        const port = (srv.address() as import("node:net").AddressInfo).port;
        srv.close(() => resolve(port));
      });
    });

    const { controller, mcpUrl, token } = await createControllerWithMcp();

    // Effort-only update on active chat model + budget unit switch + reset_to_defaults
    const effortAndUnitRes = await callMcpTool(mcpUrl, token, "update_settings", {
      chat_effort: "high",
      usage_budgets: {
        weekly: { unit: "tokens" }, // switches to default token weekly limit (5,000,000)
      },
    });
    expect(effortAndUnitRes.isError).toBe(false);
    expect(controller.getSnapshot().chatEffort).toBe("high");
    expect(controller.getSnapshot().usageBudgets).toEqual({
      weekly: { unit: "tokens", limit: 5_000_000 },
      monthly: { unit: "usd", limit: 100 },
    });

    const resetBudgetRes = await callMcpTool(mcpUrl, token, "update_settings", {
      usage_budgets: { reset_to_defaults: true },
    });
    expect(resetBudgetRes.isError).toBe(false);
    expect(controller.getSnapshot().usageBudgets).toEqual({
      weekly: { unit: "usd", limit: 25 },
      monthly: { unit: "usd", limit: 100 },
    });

    // Enable Remote Bridge server on freePort
    const enableRemote = await callMcpTool(mcpUrl, token, "update_settings", {
      remote_access_port: freePort,
      remote_access_enabled: true,
    });
    expect(enableRemote.isError).toBe(false);
    const remoteView = (enableRemote.payload.settings as { remote_access: { running: boolean; port: number } })
      .remote_access;
    expect(remoteView.running).toBe(true);
    expect(remoteView.port).toBe(freePort);

    // Register loopback Tailnet node pointing to that live server and verify check_health: true
    const liveToken = controller.getSnapshot().remoteAccessToken!;
    const upsertLive = await callMcpTool(mcpUrl, token, "upsert_tailnet_node", {
      label: "Loopback Peer",
      host: "127.0.0.1",
      port: freePort,
      token: liveToken,
      check_health: true,
    });
    expect(upsertLive.isError).toBe(false);
    expect(upsertLive.rawText).not.toContain(liveToken);
    expect((upsertLive.payload.health as { state: string }).state).toBe("online");

    // Disable Remote Bridge server cleanly
    const disableRemote = await callMcpTool(mcpUrl, token, "update_settings", {
      remote_access_enabled: false,
    });
    expect(disableRemote.isError).toBe(false);
    expect(controller.getRemoteAccessStatus().running).toBe(false);
  });
});
