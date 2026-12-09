import type { ChildProcess, ChildProcessWithoutNullStreams } from "node:child_process";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("node:child_process", { spy: true });
vi.mock("../src/main/shell-env.js", { spy: true });
import { AgyAcpClient, parseAgyAvailableModels } from "../src/main/agy-acp-client.js";
import type { BrowserManager } from "../src/main/browser-manager.js";
import {
  AGY_MODELS_CACHE_FILENAME,
  DEPRECATED_AGY_MODEL_IDS,
  clearAgyModelsMemoryCache,
  fallbackAgyModels,
  fastestAgyModel,
  isAgyUnknownModelError,
  listAgyModelsWithMeta,
  loadCachedAgyModels,
  parseAgyModelsOutput,
  resolveValidAgyModel,
  runAgyTurn,
  saveCachedAgyModels,
  strongestAgyModel,
} from "../src/main/cli-agent-runner.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import { resolveScheduledJobExecutionConfig } from "../src/main/controller/scheduled-job-ops.js";
import { LocalMCPServer, conductorMCPTools } from "../src/main/local-mcp-server.js";
import * as shellEnv from "../src/main/shell-env.js";
import { StateStore } from "../src/main/state-store.js";
import { resolveSubagentModelAndEffort } from "../src/main/subagents/subagent-manager.js";
import type { ModelOption, ProviderStatus, ScheduledJob } from "../src/shared/types.js";

interface FakeRpcMessage {
  jsonrpc?: string;
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
}

class FakeAcpProcess extends EventEmitter {
  public readonly stdin = new PassThrough();
  public readonly stdout = new PassThrough();
  public readonly stderr = new PassThrough();
  public killed = false;
  public readonly received: FakeRpcMessage[] = [];
  private stdinBuf = "";

  constructor(onMessage: (msg: FakeRpcMessage, proc: FakeAcpProcess) => void) {
    super();
    this.stdin.setEncoding("utf8");
    this.stdin.on("data", (chunk: string) => {
      this.stdinBuf += chunk;
      let idx = this.stdinBuf.indexOf("\n");
      while (idx !== -1) {
        const line = this.stdinBuf.slice(0, idx).trim();
        this.stdinBuf = this.stdinBuf.slice(idx + 1);
        if (line) {
          const parsed = JSON.parse(line) as FakeRpcMessage;
          this.received.push(parsed);
          onMessage(parsed, this);
        }
        idx = this.stdinBuf.indexOf("\n");
      }
    });
  }

  public sendToClient(payload: Record<string, unknown>): void {
    this.stdout.write(`${JSON.stringify(payload)}\n`);
  }

  public kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    if (this.killed) return true;
    this.killed = true;
    queueMicrotask(() => {
      this.emit("exit", null, signal);
    });
    return true;
  }
}

function createFakeBrowserManager(): BrowserManager {
  return {
    getTabs: () => [],
    getActiveTabId: () => null,
    getActiveTab: () => null,
    isPickingElement: () => false,
    restore: () => {},
  } as unknown as BrowserManager;
}

async function waitFor(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("Timed out waiting for condition");
}

const SAMPLE_LIVE_MODELS_STDOUT = [
  "gemini-4-neon-high\tGemini 4 Neon (High)",
  "gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)",
  "gemini-4-neon-medium\tGemini 4 Neon (Medium)",
  "gemini-4-neon-low\tGemini 4 Neon (Low)",
  "gemini-4-carbon-medium\tGemini 4 Carbon (Medium)",
  "gemini-4-carbon-high\tGemini 4 Carbon (High)",
  "gemini-4-carbon-low\tGemini 4 Carbon (Low)",
  "gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)",
  "gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)",
  "claude-sonnet-5-5-high\tClaude Sonnet 5.5 (High)",
].join("\n");

afterEach(() => {
  clearAgyModelsMemoryCache();
  vi.restoreAllMocks();
});

describe("AGY model catalog parsing, persistent cache, and updated fallbacks", () => {
  it("removes retired gemini-3.8-flash-low from fallbackAgyModels and selects valid Gemini 4 defaults", () => {
    const fallback = fallbackAgyModels();
    expect(fallback.length).toBeGreaterThan(0);
    for (const m of fallback) {
      expect(DEPRECATED_AGY_MODEL_IDS.has(m.model)).toBe(false);
      expect(m.model).not.toContain("gemini-3.8");
    }
    expect(fallback.some((m) => m.model === "gemini-4-neon-low")).toBe(true);
    expect(fallback.some((m) => m.model === "gemini-4-neon-high")).toBe(true);
    expect(fastestAgyModel(fallback)).toBe("gemini-4-neon-low");
    expect(strongestAgyModel(fallback)).toBe("gemini-4-neon-high");
    expect(fallback.filter((m) => m.isDefault).map((m) => m.model)).toEqual([
      "gemini-4-neon-low",
    ]);
  });

  it("parses both clean tab-delimited output and TTY carriage-return spinner output", () => {
    const ttyOutput =
      "\r⠋ Fetching available models...\r⠙ Fetching available models...\rgemini-4-neon-high             Gemini 4 Neon (High)\n" +
      "gemini-4-neon-low              Gemini 4 Neon (Low)\n" +
      "gemini-4-carbon-high           Gemini 4 Carbon (High)\n";

    const parsedTty = parseAgyModelsOutput(ttyOutput);
    expect(parsedTty.map((m) => m.model)).toEqual([
      "gemini-4-neon-high",
      "gemini-4-neon-low",
      "gemini-4-carbon-high",
    ]);
    expect(parsedTty.find((m) => m.model === "gemini-4-neon-low")?.displayName).toBe(
      "Gemini 4 Neon (Low)",
    );
    expect(parsedTty.find((m) => m.isDefault)?.model).toBe("gemini-4-neon-low");

    const parsedTab = parseAgyModelsOutput(SAMPLE_LIVE_MODELS_STDOUT);
    expect(parsedTab).toHaveLength(10);
    expect(fastestAgyModel(parsedTab)).toBe("gemini-4-neon-low");
    expect(strongestAgyModel(parsedTab)).toBe("gemini-4-neon-high");

    const acpModels = parseAgyAvailableModels({
      currentModelId: "gemini-4-neon-high",
      availableModels: [
        { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
        { modelId: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
      ],
    });
    expect(acpModels.find((m) => m.isDefault)?.model).toBe("gemini-4-neon-low");
  });

  it("retries transient probe failures, persists successful models to disk, and uses disk cache instead of hardcoded fallback without caching failures", async () => {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-agy-cache-"));
    try {
      let probeCalls = 0;
      // 1. First attempt times out, retry succeeds -> persists to disk
      const liveRes = await listAgyModelsWithMeta({
        cacheDir,
        retries: 1,
        retryDelayMs: 5,
        resolveExecutable: () => "/fake/agy",
        runProbe: async () => {
          probeCalls += 1;
          if (probeCalls === 1) {
            throw new Error("ETIMEDOUT");
          }
          return SAMPLE_LIVE_MODELS_STDOUT;
        },
      });

      expect(probeCalls).toBe(2);
      expect(liveRes.source).toBe("live");
      expect(liveRes.models).toHaveLength(10);
      expect(fs.existsSync(path.join(cacheDir, AGY_MODELS_CACHE_FILENAME))).toBe(true);

      // 2. Subsequent probe completely fails -> serves full 10-model persistent disk cache (not 6-model fallback)
      let failCalls = 0;
      const cachedRes = await listAgyModelsWithMeta({
        cacheDir,
        retries: 1,
        retryDelayMs: 5,
        resolveExecutable: () => "/fake/agy",
        runProbe: async () => {
          failCalls += 1;
          throw new Error("Network temporarily offline");
        },
      });
      expect(failCalls).toBe(2);
      expect(cachedRes.source).toBe("disk-cache");
      expect(cachedRes.models).toHaveLength(10);
      expect(cachedRes.models.some((m) => m.model === "claude-sonnet-5-5-high")).toBe(true);

      // 3. Failure was NOT cached: next call immediately probes live again and succeeds
      let recoveryCalls = 0;
      const recoveredRes = await listAgyModelsWithMeta({
        cacheDir,
        retries: 0,
        resolveExecutable: () => "/fake/agy",
        runProbe: async () => {
          recoveryCalls += 1;
          return "gemini-4-neon-low\tGemini 4 Neon (Low)\n";
        },
      });
      expect(recoveryCalls).toBe(1);
      expect(recoveredRes.source).toBe("live");
      expect(recoveredRes.models.map((m) => m.model)).toEqual(["gemini-4-neon-low"]);
    } finally {
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it("strips retired gemini-3.8-flash-* IDs and survives corrupt JSON when loading disk cache", () => {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-agy-corrupt-"));
    try {
      const cacheFile = path.join(cacheDir, AGY_MODELS_CACHE_FILENAME);
      fs.writeFileSync(cacheFile, "{corrupt json", "utf8");
      expect(loadCachedAgyModels(cacheDir)).toBeNull();

      fs.writeFileSync(
        cacheFile,
        JSON.stringify({
          version: 1,
          models: [
            { id: "gemini-3.8-flash-low", model: "gemini-3.8-flash-low", displayName: "Old" },
            { id: "gemini-4-neon-low", model: "gemini-4-neon-low", displayName: "Gemini 4 Neon (Low)" },
          ],
        }),
        "utf8",
      );
      const sanitized = loadCachedAgyModels(cacheDir);
      expect(sanitized?.map((m) => m.model)).toEqual(["gemini-4-neon-low"]);

      // If cache only contained retired models, returns null so fresh fallback is used
      fs.writeFileSync(
        cacheFile,
        JSON.stringify({
          version: 1,
          models: [{ id: "gemini-3.8-flash-low", model: "gemini-3.8-flash-low" }],
        }),
        "utf8",
      );
      expect(loadCachedAgyModels(cacheDir)).toBeNull();

      // saveCachedAgyModels also refuses to persist retired IDs
      saveCachedAgyModels(cacheDir, [
        {
          id: "gemini-3.8-flash-low",
          model: "gemini-3.8-flash-low",
          displayName: "Retired",
          description: "",
          supportedEfforts: [],
          defaultEffort: "",
          isDefault: true,
        },
        {
          id: "gemini-4-neon-high",
          model: "gemini-4-neon-high",
          displayName: "Gemini 4 Neon (High)",
          description: "",
          supportedEfforts: [],
          defaultEffort: "",
          isDefault: false,
        },
      ]);
      expect(loadCachedAgyModels(cacheDir)?.map((m) => m.model)).toEqual([
        "gemini-4-neon-high",
      ]);
    } finally {
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });
});

describe("Automatic recovery from invalid/retired AGY model IDs", () => {
  it("recovers persisted gemini-3.8-flash-low on startup and during live ACP turns without throwing Unknown model ID", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-agy-recover-"));
    let sessionSeq = 0;
    const setModelAttempts: string[] = [];
    const serverValidModels = [
      { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
      { modelId: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
    ];

    const makeStrictAgyClient = (returnAvailableModelsInSessionNew: boolean) =>
      new AgyAcpClient("strict-test", {
        resolveExecutable: () => "/fake/agy",
        spawnProcess: () => {
          const fake = new FakeAcpProcess((msg, proc) => {
            if (msg.method === "initialize") {
              proc.sendToClient({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
              return;
            }
            if (msg.method === "session/new") {
              sessionSeq += 1;
              proc.sendToClient({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  sessionId: `strict-sess-${sessionSeq}`,
                  models: {
                    currentModelId: "gemini-4-neon-high",
                    availableModels: returnAvailableModelsInSessionNew ? serverValidModels : [],
                  },
                },
              });
              return;
            }
            if (msg.method === "session/set_model") {
              const requested = String(msg.params?.modelId ?? "");
              setModelAttempts.push(requested);
              if (!serverValidModels.some((m) => m.modelId === requested)) {
                proc.sendToClient({
                  jsonrpc: "2.0",
                  id: msg.id,
                  error: { code: -32602, message: `Unknown model ID: ${requested}` },
                });
                return;
              }
              proc.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
              return;
            }
            if (msg.method === "session/close") {
              proc.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
              return;
            }
            if (msg.method === "session/prompt") {
              const sid = String(msg.params?.sessionId ?? "");
              setTimeout(() => {
                proc.sendToClient({
                  jsonrpc: "2.0",
                  method: "session/update",
                  params: {
                    sessionId: sid,
                    update: {
                      sessionUpdate: "agent_message_chunk",
                      content: { type: "text", text: "Recovered reply OK" },
                    },
                  },
                });
                proc.sendToClient({
                  jsonrpc: "2.0",
                  id: msg.id,
                  result: { stopReason: "end_turn" },
                });
              }, 10);
            }
          });
          return fake as unknown as ChildProcessWithoutNullStreams;
        },
      });

    const mcp = new LocalMCPServer(conductorMCPTools(), async () => ({ text: "{}" }));
    const mcpUrl = await mcp.start();

    try {
      // Case 1: Persisted state has retired `gemini-3.8-flash-low` for both chat & worker,
      // and session/new returns authoritative Gemini 4 models -> pre-emptively switches before set_model!
      const store = new StateStore(tmpDir);
      const initial = store.load();
      store.save({
        ...initial,
        chatProvider: "agy",
        chatModel: "gemini-3.8-flash-low",
        workerProvider: "agy",
        workerModel: "gemini-3.8-flash-low",
      });

      const ctrl1 = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        agyOrchestratorClient: makeStrictAgyClient(true),
        agyModelsLoader: async () => ({ models: fallbackAgyModels(), source: "fallback" }),
      });

      try {
        (ctrl1 as unknown as Record<string, unknown>).mcpServer = mcp;
        (ctrl1 as unknown as Record<string, unknown>).agyMcpConfig = {
          name: "conductor",
          url: mcpUrl,
          bearerToken: mcp.bearerToken,
        };
        await (ctrl1 as unknown as { initAgyProvider: () => Promise<void> }).initAgyProvider();
        (ctrl1 as unknown as { ensureValidChatModelForProvider: () => void }).ensureValidChatModelForProvider();
        (ctrl1 as unknown as { ensureValidWorkerModelForProvider: () => void }).ensureValidWorkerModelForProvider();
        (ctrl1 as unknown as Record<string, unknown>).isConnected = true;

        // `gemini-3.8-flash-low` was never even sent to `session/set_model`!
        expect(setModelAttempts).not.toContain("gemini-3.8-flash-low");
        expect(setModelAttempts).toContain("gemini-4-neon-low");
        expect(ctrl1.getSnapshot().chatModel).toBe("gemini-4-neon-low");
        expect(ctrl1.getSnapshot().workerModel).toBe("gemini-4-neon-high");
        expect(loadCachedAgyModels(tmpDir)?.map((m) => m.model)).toEqual([
          "gemini-4-neon-high",
          "gemini-4-neon-low",
        ]);

        await ctrl1.sendMessage({ text: "Hello after startup recovery", attachments: [] });
        await waitFor(() => {
          const assistants = ctrl1.getSnapshot().messages.filter((m) => m.role === "assistant");
          return assistants.length === 1 && !assistants[0]!.isStreaming;
        });
        const msg1 = ctrl1.getSnapshot().messages.find((m) => m.role === "assistant")!;
        expect(msg1.text).toBe("Recovered reply OK");
        expect(ctrl1.getSnapshot().lastErrorBanner).toBeNull();
      } finally {
        await ctrl1.shutdown();
      }

      // Case 2: Even if ACP `session/new` omits `availableModels` and an outdated model ID
      // actually hits `session/set_model` with `-32602 Unknown model ID`, the turn auto-recovers!
      setModelAttempts.length = 0;
      const ctrl2 = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        agyOrchestratorClient: makeStrictAgyClient(false),
        agyModelsLoader: async () => ({
          models: parseAgyModelsOutput(SAMPLE_LIVE_MODELS_STDOUT),
          source: "live",
        }),
      });

      try {
        (ctrl2 as unknown as Record<string, unknown>).mcpServer = mcp;
        (ctrl2 as unknown as Record<string, unknown>).agyMcpConfig = {
          name: "conductor",
          url: mcpUrl,
          bearerToken: mcp.bearerToken,
        };
        (ctrl2 as unknown as Record<string, unknown>).isConnected = true;
        (ctrl2 as unknown as Record<string, unknown>).providers = {
          codex: { id: "codex", label: "Codex", available: false, detail: "", models: [] },
          agy: {
            id: "agy",
            label: "AGY",
            available: true,
            detail: "利用可能 (2 models · ACP待機)",
            models: [
              {
                id: "retired-custom-model",
                model: "retired-custom-model",
                displayName: "Retired Custom",
                description: "",
                supportedEfforts: [],
                defaultEffort: "",
                isDefault: true,
              },
              {
                id: "gemini-4-neon-low",
                model: "gemini-4-neon-low",
                displayName: "Gemini 4 Neon (Low)",
                description: "",
                supportedEfforts: [],
                defaultEffort: "",
                isDefault: false,
              },
            ],
          },
          claude: { id: "claude", label: "Claude", available: false, detail: "", models: [] },
        };
        ctrl2.setChatModel("retired-custom-model");

        await ctrl2.sendMessage({ text: "Test runtime Unknown model ID recovery", attachments: [] });
        await waitFor(() => {
          const assistants = ctrl2.getSnapshot().messages.filter((m) => m.role === "assistant");
          return assistants.length > 0 && !assistants.at(-1)!.isStreaming;
        });

        const latestReply = ctrl2
          .getSnapshot()
          .messages.filter((m) => m.role === "assistant")
          .at(-1)!;
        expect(setModelAttempts).toEqual(["retired-custom-model", "gemini-4-neon-low"]);
        expect(latestReply.text).toBe("Recovered reply OK");
        expect(latestReply.text).not.toContain("Unknown model ID");
        expect(ctrl2.getSnapshot().lastErrorBanner).toBeNull();
        expect(ctrl2.getSnapshot().chatModel).toBe("gemini-4-neon-low");
        expect(
          ctrl2.getSnapshot().providers.agy.models.some((m) => m.model === "retired-custom-model"),
        ).toBe(false);
      } finally {
        await ctrl2.shutdown();
      }
    } finally {
      await mcp.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("refreshes AGY models in the background when initial probe fell back, without pinning the fallback list", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-agy-bg-refresh-"));
    try {
      const store = new StateStore(tmpDir);
      const initial = store.load();
      store.save({ ...initial, chatProvider: "claude", workerProvider: "claude" });

      let loaderCallCount = 0;
      const agyClient = new AgyAcpClient("bg-refresh", {
        resolveExecutable: () => "/fake/agy",
      });

      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        agyOrchestratorClient: agyClient,
        agyModelsLoader: async (opts) => {
          loaderCallCount += 1;
          if (loaderCallCount === 1) {
            return { models: fallbackAgyModels(), source: "fallback" };
          }
          const live = parseAgyModelsOutput(SAMPLE_LIVE_MODELS_STDOUT);
          if (opts?.cacheDir) {
            saveCachedAgyModels(opts.cacheDir, live);
          }
          return { models: live, source: "live" };
        },
      });

      try {
        await (ctrl as unknown as { initAgyProvider: () => Promise<void> }).initAgyProvider();
        expect(loaderCallCount).toBe(1);
        expect(ctrl.getSnapshot().providers.agy.models).toHaveLength(fallbackAgyModels().length);

        // Switching to AGY triggers immediate background refresh since initial probe was fallback
        ctrl.setWorkerProvider("agy");
        await waitFor(() => ctrl.getSnapshot().providers.agy.models.length === 10);
        expect(loaderCallCount).toBe(2);
        expect(ctrl.getSnapshot().workerModel).toBe("gemini-4-neon-high");
      } finally {
        await ctrl.shutdown();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("recovers invalid AGY model IDs across subagents, scheduled jobs, and CLI runAgyTurn", async () => {
    expect(isAgyUnknownModelError(new Error("AGY ACP RPC error (session/set_model): Unknown model ID: gemini-3.8-flash-low"))).toBe(true);
    expect(isAgyUnknownModelError('invalid model selection (--model "gemini-3.8-flash-low"): model gemini-3.8-flash-low is not recognized as a known model')).toBe(true);
    expect(isAgyUnknownModelError("Network connection reset")).toBe(false);

    const validModels: ModelOption[] = parseAgyModelsOutput(SAMPLE_LIVE_MODELS_STDOUT);
    expect(resolveValidAgyModel("gemini-3.8-flash-low", validModels, "fast")).toBe(
      "gemini-4-neon-low",
    );
    expect(resolveValidAgyModel("gemini-3.8-flash-low", validModels, "strong")).toBe(
      "gemini-4-neon-high",
    );
    expect(resolveValidAgyModel("gemini-3.8-flash-low", [], "fast")).toBe("gemini-4-neon-low");

    // Subagent inherit/balanced tiers replace invalid parentModel with valid model
    expect(
      resolveSubagentModelAndEffort({
        provider: "agy",
        tier: "inherit",
        parentModel: "gemini-3.8-flash-low",
        parentEffort: null,
        availableModels: validModels,
      }),
    ).toEqual({ model: "gemini-4-neon-high", effort: null });

    expect(
      resolveSubagentModelAndEffort({
        provider: "agy",
        tier: "balanced",
        parentModel: "gemini-3.8-flash-low",
        parentEffort: null,
        availableModels: validModels,
      }),
    ).toEqual({ model: "gemini-4-neon-high", effort: null });

    // Scheduled job config replaces invalid job.model / workerModel with valid model
    const fakeProviders: Record<"codex" | "agy" | "claude", ProviderStatus> = {
      codex: { id: "codex", label: "Codex", available: false, detail: "", models: [] },
      agy: { id: "agy", label: "AGY", available: true, detail: "ok", models: validModels },
      claude: { id: "claude", label: "Claude", available: false, detail: "", models: [] },
    };
    const fakeJob: ScheduledJob = {
      id: "job-1",
      name: "Daily check",
      prompt: "Check status",
      provider: "agy",
      model: "gemini-3.8-flash-low",
      enabled: true,
      scheduleKind: "interval",
      intervalMinutes: 60,
      cronExpression: "",
      lastRunAt: null,
      nextRunAt: null,
      lastStatus: "idle",
      lastError: null,
      lastOutputSummary: null,
      lastItemsUpserted: 0,
      runCount: 0,
      createdAt: "2026-12-09T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:00.000Z",
    };
    const jobCfg = resolveScheduledJobExecutionConfig(fakeJob, {
      workerProvider: "agy",
      workerModel: "gemini-3.8-flash-low",
      workerEffort: null,
      providers: fakeProviders,
      mcpUrl: null,
      mcpToken: null,
    });
    expect(jobCfg.effectiveModel).toBe("gemini-4-neon-high");

    // CLI runAgyTurn retries automatically without --model when initial model is rejected as unknown
    vi.spyOn(shellEnv, "resolveAgyExecutable").mockReturnValue("/fake/agy");
    vi.spyOn(shellEnv, "enrichedEnvironment").mockReturnValue({});
    const spawnedArgv: string[][] = [];
    vi.mocked(spawn).mockImplementation(((_cmd: string, args?: readonly string[]) => {
      const argv = [...(args ?? [])];
      spawnedArgv.push(argv);
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const fakeProc = Object.assign(new EventEmitter(), {
        stdout,
        stderr,
        killed: false,
        kill: () => true,
      }) as unknown as ChildProcess;

      queueMicrotask(() => {
        if (argv.includes("--model")) {
          stdout.write(
            JSON.stringify({
              event: "result",
              result: {
                status: "ERROR",
                response: "",
                error:
                  'invalid model selection (--model "retired-x"): model retired-x is not recognized as a known model',
              },
            }) + "\n",
          );
          fakeProc.emit("exit", 1);
        } else {
          stdout.write(
            JSON.stringify({
              event: "result",
              result: {
                status: "SUCCESS",
                response: "CLI fallback succeeded",
              },
            }) + "\n",
          );
          fakeProc.emit("exit", 0);
        }
      });
      return fakeProc;
    }) as typeof spawn);

    const cliOutcome = await new Promise<{ ok: boolean; finalText: string; errorMessage?: string }>(
      (resolve) => {
        runAgyTurn(
          {
            cwd: os.tmpdir(),
            prompt: "ping",
            model: "retired-x",
          },
          {
            onComplete: (res) => resolve(res),
          },
        );
      },
    );

    expect(spawnedArgv).toHaveLength(2);
    expect(spawnedArgv[0]).toContain("--model");
    expect(spawnedArgv[1]).not.toContain("--model");
    expect(cliOutcome.ok).toBe(true);
    expect(cliOutcome.finalText).toBe("CLI fallback succeeded");
  });

  it("recovers invalid workerModel in launchAgyAcpParentWorker and updates task.workerModel", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-agy-worker-recover-"));
    try {
      const workerSetModels: string[] = [];
      const agyWorkerClient = new AgyAcpClient("worker-test", {
        resolveExecutable: () => "/fake/agy",
        spawnProcess: () => {
          const fake = new FakeAcpProcess((msg, proc) => {
            if (msg.method === "initialize") {
              proc.sendToClient({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
              return;
            }
            if (msg.method === "session/new") {
              proc.sendToClient({
                jsonrpc: "2.0",
                id: msg.id,
                result: {
                  sessionId: "worker-sess-1",
                  models: {
                    currentModelId: "gemini-4-neon-low",
                    availableModels: [
                      { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
                      { modelId: "gemini-4-neon-low", name: "Gemini 4 Neon (Low)" },
                    ],
                  },
                },
              });
              return;
            }
            if (msg.method === "session/set_model") {
              const requested = String(msg.params?.modelId ?? "");
              workerSetModels.push(requested);
              if (requested === "gemini-3.8-flash-low") {
                proc.sendToClient({
                  jsonrpc: "2.0",
                  id: msg.id,
                  error: { code: -32602, message: `Unknown model ID: ${requested}` },
                });
                return;
              }
              proc.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
              return;
            }
            if (msg.method === "session/close") {
              proc.sendToClient({ jsonrpc: "2.0", id: msg.id, result: {} });
              return;
            }
            if (msg.method === "session/prompt") {
              const sid = String(msg.params?.sessionId ?? "");
              setTimeout(() => {
                proc.sendToClient({
                  jsonrpc: "2.0",
                  method: "session/update",
                  params: {
                    sessionId: sid,
                    update: {
                      sessionUpdate: "agent_message_chunk",
                      content: { type: "text", text: "Worker completed cleanly" },
                    },
                  },
                });
                proc.sendToClient({
                  jsonrpc: "2.0",
                  id: msg.id,
                  result: { stopReason: "end_turn" },
                });
              }, 10);
            }
          });
          return fake as unknown as ChildProcessWithoutNullStreams;
        },
      });

      const store = new StateStore(tmpDir);
      const ctrl = new ConductorController({
        store,
        browser: createFakeBrowserManager(),
        onSnapshot: () => {},
        agyWorkerClient,
      });

      try {
        const internals = ctrl as unknown as {
          bumpCliWorkerGeneration: (taskId: string) => number;
          tasks: Array<{
            id: string;
            taskNumber: number;
            title: string;
            summary: string;
            projectId: string;
            projectName: string;
            projectPath: string;
            status: "running";
            provider: "agy";
            workerModel: string | null;
            currentStep: string;
            workerThreadId: string | null;
            activeTurnId: string | null;
            previewURL: null;
            latestOutput: string;
            activities: never[];
            createdAt: string;
            updatedAt: string;
          }>;
          launchAgyAcpParentWorker: (args: {
            taskId: string;
            generation: number;
            cwd: string;
            prompt: string;
            workerInstructions: string;
            model: string | null;
            effort: string | null;
            resumeSessionId: string | null;
            workerMcpUrl: string;
            workerToken: string;
            callbacks: {
              onSessionId: (sid: string) => void;
              onTextDelta: (delta: string) => void;
              onToolEvent: () => void;
              onComplete: (outcome: { ok: boolean; finalText: string }) => void;
            };
          }) => { waitForExit?: () => Promise<void> };
        };

        internals.tasks = [
          {
            id: "task-retired-model",
            taskNumber: 1,
            title: "Test worker recovery",
            summary: "",
            projectId: "p1",
            projectName: "demo",
            projectPath: tmpDir,
            status: "running",
            provider: "agy",
            workerModel: "gemini-3.8-flash-low",
            currentStep: "Running",
            workerThreadId: null,
            activeTurnId: null,
            previewURL: null,
            latestOutput: "",
            activities: [],
            createdAt: "2026-12-09T00:00:00.000Z",
            updatedAt: "2026-12-09T00:00:00.000Z",
          },
        ];

        const gen = internals.bumpCliWorkerGeneration("task-retired-model");
        const outcome = await new Promise<{ ok: boolean; finalText: string }>((resolve) => {
          internals.launchAgyAcpParentWorker({
            taskId: "task-retired-model",
            generation: gen,
            cwd: tmpDir,
            prompt: "Do work",
            workerInstructions: "",
            model: "gemini-3.8-flash-low",
            effort: null,
            resumeSessionId: null,
            workerMcpUrl: "http://127.0.0.1:9999/worker-mcp",
            workerToken: "tok",
            callbacks: {
              onSessionId: () => {},
              onTextDelta: () => {},
              onToolEvent: () => {},
              onComplete: (res) => resolve(res),
            },
          });
        });

        expect(outcome.ok).toBe(true);
        expect(outcome.finalText).toBe("Worker completed cleanly");
        expect(workerSetModels).toEqual(["gemini-4-neon-high"]);
        expect(internals.tasks[0]?.workerModel).toBe("gemini-4-neon-high");
      } finally {
        await ctrl.shutdown();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
});
