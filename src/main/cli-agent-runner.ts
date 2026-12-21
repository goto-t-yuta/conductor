import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { ModelOption, ProviderQuotaWindow } from "../shared/types.js";
import { normalizeRawTokenUsage, type NormalizedRawUsage } from "../shared/usage.js";
import { WorkerOutputCollector } from "../shared/worker-output.js";
import {
  captureBinaryFingerprint,
  resolveFreshVerifiedExecutable,
} from "./cli-binary-watcher.js";
import { prepareSpawnCommand, terminateProcessTree } from "./platform.js";
import {
  enrichedEnvironment,
  resolveAgyExecutable,
  resolveClaudeExecutable,
} from "./shell-env.js";

export type CliTurnUsage = NormalizedRawUsage;

export interface CliTurnCallbacks {
  onSessionId?: (sessionId: string) => void;
  onTextDelta?: (delta: string) => void;
  /** Fired when an intermediate text segment finishes before a tool call or next assistant turn. */
  onTurnBoundary?: () => void;
  onReasoningDelta?: (delta: string) => void;
  onRateLimit?: (window: ProviderQuotaWindow) => void;
  onUsageUpdate?: (usage: CliTurnUsage) => void;
  onToolEvent?: (event: {
    id: string;
    name: string;
    detail?: string;
    completed: boolean;
    isError?: boolean;
  }) => void;
  onComplete?: (outcome: {
    ok: boolean;
    /** Authoritative final turn text (excludes intermediate progress segments). */
    finalText: string;
    /** Chronological intermediate progress messages emitted before subsequent tool calls/turns. */
    progressMessages?: string[];
    errorMessage?: string;
    interrupted?: boolean;
    usage?: CliTurnUsage;
  }) => void;
}

export interface RunningCliTurn {
  cancel(): void;
  waitForExit?: () => Promise<void>;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

function asString(v: unknown): string | null {
  return typeof v === "string" ? v : null;
}

function asNonNegNumber(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  return Math.max(0, v);
}

/**
 * Extracts normalized token usage & optional exact cost from an AGY `stream-json` event
 * (`result`, `usage`, `token_usage`, or `step_update`). Safely supports both camelCase and snake_case.
 */
export function extractAgyStreamJsonUsage(
  parsed: Record<string, unknown>,
): CliTurnUsage | null {
  const result = asRecord(parsed.result);
  const stepUpdate = asRecord(parsed.step_update);
  const candidates: Array<Record<string, unknown> | null> = [
    asRecord(result?.usage),
    asRecord(result?.token_usage),
    asRecord(result?.tokenUsage),
    asRecord(result?.usage_metadata),
    asRecord(result?.usageMetadata),
    asRecord(result?.stats),
    asRecord(result?.metrics),
    asRecord(parsed.usage),
    asRecord(parsed.token_usage),
    asRecord(parsed.tokenUsage),
    asRecord(parsed.usage_metadata),
    asRecord(parsed.usageMetadata),
    asRecord(stepUpdate?.usage),
    asRecord(stepUpdate?.token_usage),
    asRecord(stepUpdate?.tokenUsage),
    result,
  ];

  const topCost =
    asNonNegNumber(result?.total_cost_usd) ??
    asNonNegNumber(result?.totalCostUsd) ??
    asNonNegNumber(result?.cost_usd) ??
    asNonNegNumber(result?.costUsd) ??
    asNonNegNumber(parsed.total_cost_usd) ??
    asNonNegNumber(parsed.totalCostUsd) ??
    asNonNegNumber(parsed.cost_usd) ??
    asNonNegNumber(parsed.costUsd);

  const topModel =
    asString(result?.model) ??
    asString(parsed.model) ??
    asString(stepUpdate?.model) ??
    undefined;

  for (const candidate of candidates) {
    if (!candidate) continue;
    const normalized = normalizeRawTokenUsage(candidate, "agy");
    if (normalized) {
      return {
        ...normalized,
        ...(normalized.costUsd === undefined && topCost !== null ? { costUsd: topCost } : {}),
        ...(normalized.model === undefined && topModel ? { model: topModel } : {}),
      };
    }
  }
  return null;
}

/**
 * Extracts normalized token usage, exact `total_cost_usd`, and resolved model ID
 * from a Claude Code `stream-json` `result` event.
 */
export function extractClaudeStreamJsonUsage(
  parsed: Record<string, unknown>,
  fallbackModel?: string | null,
): CliTurnUsage | null {
  const exactCost =
    asNonNegNumber(parsed.total_cost_usd) ??
    asNonNegNumber(parsed.totalCostUsd) ??
    asNonNegNumber(parsed.cost_usd) ??
    asNonNegNumber(parsed.costUsd);

  // Inspect modelUsage to resolve exact model ID (and serve as fallback token source)
  const modelUsage = asRecord(parsed.modelUsage);
  let resolvedModel: string | undefined;
  let aggInput = 0;
  let aggCached = 0;
  let aggCacheCreate = 0;
  let aggOutput = 0;
  let aggCost = 0;
  let bestScore = -1;

  if (modelUsage) {
    for (const [modelName, rawEntry] of Object.entries(modelUsage)) {
      const entry = normalizeRawTokenUsage(rawEntry, "claude");
      if (!entry) continue;
      aggInput += entry.inputTokens;
      aggCached += entry.cachedInputTokens;
      aggCacheCreate += entry.cacheCreationInputTokens;
      aggOutput += entry.outputTokens;
      if (entry.costUsd !== undefined) aggCost += entry.costUsd;

      const score =
        entry.costUsd !== undefined && entry.costUsd > 0
          ? entry.costUsd * 1_000_000
          : entry.inputTokens + entry.cachedInputTokens + entry.cacheCreationInputTokens + entry.outputTokens;
      if (score > bestScore) {
        bestScore = score;
        resolvedModel = modelName;
      }
    }
  }

  const normalizedDirect = normalizeRawTokenUsage(parsed.usage, "claude");
  const effectiveModel =
    resolvedModel ??
    normalizedDirect?.model ??
    (fallbackModel && fallbackModel.trim() ? fallbackModel.trim() : undefined);

  if (normalizedDirect) {
    const costUsd = exactCost ?? normalizedDirect.costUsd ?? (aggCost > 0 ? aggCost : undefined);
    return {
      ...normalizedDirect,
      ...(costUsd !== undefined ? { costUsd } : {}),
      ...(effectiveModel ? { model: effectiveModel } : {}),
    };
  }

  const totalAggTokens = aggInput + aggCached + aggCacheCreate + aggOutput;
  const costUsd = exactCost ?? (aggCost > 0 ? aggCost : undefined);
  if (totalAggTokens === 0 && (costUsd === undefined || costUsd === 0)) {
    return null;
  }

  return {
    inputTokens: aggInput,
    cachedInputTokens: aggCached,
    cacheCreationInputTokens: aggCacheCreate,
    outputTokens: aggOutput,
    reasoningTokens: 0,
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(effectiveModel ? { model: effectiveModel } : {}),
  };
}

/**
 * Extracts a normalized quota window from a Claude Code `stream-json` `rate_limit_event` payload.
 */
export function extractClaudeRateLimitEvent(
  parsed: Record<string, unknown>,
): ProviderQuotaWindow | null {
  if (asString(parsed.type) !== "rate_limit_event") return null;
  const info = asRecord(parsed.rate_limit_info ?? parsed.rateLimitInfo);
  if (!info) return null;

  const rawUtil = asNonNegNumber(info.utilization ?? info.used_percent ?? info.usedPercent);
  const status = (asString(info.status) ?? "").toLowerCase();
  let usedPercent: number | null = null;
  if (rawUtil !== null) {
    // Claude stream-json utilization is typically 0..1 (e.g. 0.42), though some variants may send 0..100
    const scaled = rawUtil <= 1 && info.utilization !== undefined ? rawUtil * 100 : rawUtil;
    usedPercent = Math.max(0, Math.round(scaled * 10) / 10);
  } else if (status === "rejected" || status === "rate_limited") {
    usedPercent = 100;
  }
  if (usedPercent === null) return null;

  const rateLimitType =
    asString(info.rateLimitType ?? info.rate_limit_type) ?? "primary";
  let windowDurationMins: number | null = null;
  if (rateLimitType === "five_hour") windowDurationMins = 300;
  else if (rateLimitType === "seven_day" || rateLimitType === "seven_day_opus" || rateLimitType === "seven_day_sonnet") {
    windowDurationMins = 10_080;
  } else if (rateLimitType === "monthly" || rateLimitType === "thirty_day") {
    windowDurationMins = 43_200;
  }

  const rawResets = info.resetsAt ?? info.resets_at;
  let resetsAt: string | null = null;
  if (typeof rawResets === "number" && Number.isFinite(rawResets) && rawResets > 0) {
    const ms = rawResets > 1_000_000_000_000 ? rawResets : rawResets * 1000;
    resetsAt = new Date(ms).toISOString();
  } else if (typeof rawResets === "string" && !Number.isNaN(Date.parse(rawResets))) {
    resetsAt = new Date(Date.parse(rawResets)).toISOString();
  }

  return {
    id: rateLimitType,
    windowDurationMins,
    usedPercent,
    remainingPercent: Math.max(0, Math.round((100 - usedPercent) * 10) / 10),
    resetsAt,
  };
}

export function defaultClaudeModels(): ModelOption[] {
  return [
    {
      id: "claude-sonnet",
      model: "sonnet",
      displayName: "Claude Sonnet (Latest)",
      description: "Fast & capable default Claude Code model",
      supportedEfforts: ["low", "medium", "high", "max"],
      defaultEffort: "medium",
      isDefault: true,
    },
    {
      id: "claude-opus",
      model: "opus",
      displayName: "Claude Opus (Latest)",
      description: "Deepest reasoning for complex tasks",
      supportedEfforts: ["low", "medium", "high", "max"],
      defaultEffort: "high",
      isDefault: false,
    },
    {
      id: "claude-haiku",
      model: "haiku",
      displayName: "Claude Haiku (Fast)",
      description: "Ultra-fast responses for rapid-fire chat",
      supportedEfforts: ["low", "medium", "high"],
      defaultEffort: "low",
      isDefault: false,
    },
  ];
}

export const AGY_MODELS_CACHE_FILENAME = "agy-models-cache.json";
const AGY_MODELS_DEFAULT_TIMEOUT_MS = 20_000;
const AGY_MODELS_DEFAULT_RETRIES = 1;
const AGY_MODELS_DEFAULT_RETRY_DELAY_MS = 600;
const AGY_MODELS_MEMORY_CACHE_TTL_MS = 5 * 60_000;
const AGY_MODEL_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/i;
const ANSI_ESCAPE_PATTERN = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

/**
 * Retired AGY model IDs that no longer exist on the AGY backend and cause
 * `Unknown model ID` / `is not recognized as a known model` errors if persisted.
 */
export const DEPRECATED_AGY_MODEL_IDS: ReadonlySet<string> = new Set([
  "gemini-3.8-flash-low",
  "gemini-3.8-flash-medium",
  "gemini-3.8-flash-high",
]);

export type AgyModelsSource =
  | "live"
  | "memory-cache"
  | "disk-cache"
  | "fallback"
  | "unavailable";

export interface ListAgyModelsOptions {
  /** Directory to read/write persistent model cache (`agy-models-cache.json`), e.g. `store.baseDir`. */
  cacheDir?: string | null;
  /** Bypass in-memory live cache and force a fresh `agy models` probe. */
  forceRefresh?: boolean;
  /** Per-attempt timeout in milliseconds (default: 20_000). */
  timeoutMs?: number;
  /** Number of retry attempts after an initial failure (default: 1). */
  retries?: number;
  /** Delay in ms before retrying a failed probe (default: 600). */
  retryDelayMs?: number;
  /** Optional dependency overrides for deterministic unit testing. */
  resolveExecutable?: () => string | null;
  runProbe?: (agyBin: string, timeoutMs: number) => Promise<string>;
  now?: () => number;
}

export interface ListAgyModelsResult {
  models: ModelOption[];
  source: AgyModelsSource;
}

interface AgyModelsMemoryCacheEntry {
  agyBin: string;
  binarySignature: string | null;
  models: ModelOption[];
  expiresAt: number;
}

let agyModelsMemoryCache: AgyModelsMemoryCacheEntry | null = null;
const agyModelsInFlight = new Map<string, Promise<ModelOption[] | null>>();

export function clearAgyModelsMemoryCache(): void {
  agyModelsMemoryCache = null;
  agyModelsInFlight.clear();
}

export function isAgyUnknownModelError(errorOrMessage: unknown): boolean {
  const msg =
    errorOrMessage instanceof Error
      ? errorOrMessage.message
      : typeof errorOrMessage === "string"
        ? errorOrMessage
        : "";
  if (!msg) return false;
  return /unknown model id|not recognized as a known model|invalid model selection|unsupported model/i.test(
    msg,
  );
}

export function normalizeAgyModelDefaults(models: readonly ModelOption[]): ModelOption[] {
  if (models.length === 0) return [];
  const defaultId =
    models.find((m) => m.model === "gemini-4-neon-low")?.model ??
    models.find((m) => m.model === "gemini-4-neon-high")?.model ??
    models.find((m) => m.isDefault)?.model ??
    models[0]!.model;
  return models.map((m) => ({
    ...m,
    isDefault: m.model === defaultId,
  }));
}

export function parseAgyModelsOutput(stdout: string): ModelOption[] {
  if (!stdout) return [];
  const parsed: ModelOption[] = [];
  const seen = new Set<string>();

  for (const rawLine of stdout.split(/\r?\n/)) {
    // If TTY spinner frames were overwritten with `\r`, keep only the final visible segment
    const afterCr = rawLine.includes("\r") ? (rawLine.split("\r").at(-1) ?? "") : rawLine;
    const line = afterCr.replace(ANSI_ESCAPE_PATTERN, "").trim();
    if (!line) continue;
    if (
      line.includes("Fetching available models") ||
      line.startsWith("Fetching") ||
      line.startsWith("Usage:") ||
      line.startsWith("Flags:") ||
      line.startsWith("Available models:") ||
      /^error:/i.test(line)
    ) {
      continue;
    }

    let id = "";
    let displayName = "";
    const tabIdx = line.indexOf("\t");
    if (tabIdx !== -1) {
      id = line.slice(0, tabIdx).trim();
      displayName = line.slice(tabIdx + 1).trim() || id;
    } else {
      const spaceMatch = line.match(/^(\S+)(?:\s{2,}(.+))?$/);
      if (!spaceMatch) continue;
      id = spaceMatch[1]?.trim() ?? "";
      displayName = spaceMatch[2]?.trim() || id;
    }

    if (!id || !AGY_MODEL_ID_PATTERN.test(id) || seen.has(id)) continue;
    seen.add(id);
    parsed.push({
      id,
      model: id,
      displayName,
      description: "",
      supportedEfforts: [],
      defaultEffort: "",
      isDefault: false,
    });
  }

  return normalizeAgyModelDefaults(parsed);
}

export function loadCachedAgyModels(cacheDir: string | null | undefined): ModelOption[] | null {
  if (!cacheDir) return null;
  try {
    const filePath = path.join(cacheDir, AGY_MODELS_CACHE_FILENAME);
    if (!fs.existsSync(filePath)) return null;
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    const rec = asRecord(raw);
    const list = Array.isArray(rec?.models) ? rec.models : Array.isArray(raw) ? raw : null;
    if (!list) return null;

    const valid: ModelOption[] = [];
    const seen = new Set<string>();
    for (const entry of list) {
      const item = asRecord(entry);
      const modelId = (asString(item?.model) ?? asString(item?.id))?.trim() ?? "";
      if (
        !modelId ||
        !AGY_MODEL_ID_PATTERN.test(modelId) ||
        DEPRECATED_AGY_MODEL_IDS.has(modelId) ||
        seen.has(modelId)
      ) {
        continue;
      }
      seen.add(modelId);
      valid.push({
        id: asString(item?.id)?.trim() || modelId,
        model: modelId,
        displayName: asString(item?.displayName)?.trim() || modelId,
        description: asString(item?.description) ?? "",
        supportedEfforts: Array.isArray(item?.supportedEfforts)
          ? item.supportedEfforts.filter((e): e is string => typeof e === "string")
          : [],
        defaultEffort: asString(item?.defaultEffort) ?? "",
        isDefault: Boolean(item?.isDefault),
      });
    }
    return valid.length > 0 ? normalizeAgyModelDefaults(valid) : null;
  } catch {
    return null;
  }
}

export function saveCachedAgyModels(
  cacheDir: string | null | undefined,
  models: readonly ModelOption[],
): void {
  if (!cacheDir || models.length === 0) return;
  const sanitized = models.filter(
    (m) =>
      typeof m.model === "string" &&
      AGY_MODEL_ID_PATTERN.test(m.model.trim()) &&
      !DEPRECATED_AGY_MODEL_IDS.has(m.model.trim()),
  );
  if (sanitized.length === 0) return;
  const normalized = normalizeAgyModelDefaults(sanitized);
  const filePath = path.join(cacheDir, AGY_MODELS_CACHE_FILENAME);
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  const payload = JSON.stringify(
    {
      version: 1,
      updatedAt: new Date().toISOString(),
      models: normalized,
    },
    null,
    2,
  );
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(tmpPath, payload, "utf8");
    try {
      fs.renameSync(tmpPath, filePath);
    } catch {
      fs.writeFileSync(filePath, payload, "utf8");
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore temp cleanup failure
      }
    }
  } catch {
    // Non-fatal if cache directory is read-only or ephemeral
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
  }
}

function defaultRunAgyModelsProbe(agyBin: string, timeoutMs: number): Promise<string> {
  const env = enrichedEnvironment();
  const prepared = prepareSpawnCommand(agyBin, ["models"], { env });
  const effectiveEnv = prepared.envPatch ? { ...env, ...prepared.envPatch } : env;
  return new Promise((resolve, reject) => {
    execFile(
      prepared.command,
      prepared.args,
      {
        encoding: "utf8",
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        env: effectiveEnv,
        shell: prepared.shell,
        windowsHide: prepared.windowsHide,
      },
      (err, stdout) => {
        if (err) {
          // Even on non-zero exit or signal, check if full valid model table was already printed
          const salvaged = stdout ? parseAgyModelsOutput(stdout) : [];
          if (salvaged.length > 0) {
            resolve(stdout);
            return;
          }
          reject(err);
          return;
        }
        resolve(stdout ?? "");
      },
    );
  });
}

async function probeLiveAgyModelsWithRetry(
  agyBin: string,
  options: {
    timeoutMs: number;
    retries: number;
    retryDelayMs: number;
    runProbe: (agyBin: string, timeoutMs: number) => Promise<string>;
  },
): Promise<ModelOption[] | null> {
  const totalAttempts = Math.max(1, 1 + Math.max(0, options.retries));
  for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
    try {
      const stdout = await options.runProbe(agyBin, options.timeoutMs);
      const parsed = parseAgyModelsOutput(stdout);
      if (parsed.length > 0) {
        return parsed;
      }
    } catch {
      // retry below if attempts remain
    }
    if (attempt + 1 < totalAttempts && options.retryDelayMs > 0) {
      await new Promise((r) => setTimeout(r, options.retryDelayMs));
    }
  }
  return null;
}

export async function listAgyModelsWithMeta(
  options: ListAgyModelsOptions = {},
): Promise<ListAgyModelsResult> {
  const agyBin = options.resolveExecutable
    ? options.resolveExecutable()
    : resolveFreshVerifiedExecutable({
        resolveCached: () => resolveAgyExecutable(),
        resolveFresh: () => resolveAgyExecutable({ bypassCache: true }),
      }).executablePath;
  if (!agyBin) {
    return { models: [], source: "unavailable" };
  }

  const hasCustomProbe = Boolean(options.runProbe || options.resolveExecutable);
  const currentFp = hasCustomProbe ? null : captureBinaryFingerprint(agyBin);
  const currentBinarySig = currentFp
    ? `${currentFp.realPath}|${currentFp.dev}|${currentFp.ino}|${currentFp.mtimeMs}|${currentFp.size}`
    : null;
  const nowFn = options.now ?? Date.now;
  const now = nowFn();

  if (
    !hasCustomProbe &&
    !options.forceRefresh &&
    agyModelsMemoryCache &&
    agyModelsMemoryCache.agyBin === agyBin &&
    agyModelsMemoryCache.binarySignature === currentBinarySig &&
    now < agyModelsMemoryCache.expiresAt &&
    agyModelsMemoryCache.models.length > 0
  ) {
    return {
      models: agyModelsMemoryCache.models.map((m) => ({ ...m })),
      source: "memory-cache",
    };
  }

  const timeoutMs = options.timeoutMs ?? AGY_MODELS_DEFAULT_TIMEOUT_MS;
  const retries = options.retries ?? AGY_MODELS_DEFAULT_RETRIES;
  const retryDelayMs = options.retryDelayMs ?? AGY_MODELS_DEFAULT_RETRY_DELAY_MS;
  const runProbe = options.runProbe ?? defaultRunAgyModelsProbe;

  let liveModels: ModelOption[] | null = null;
  if (!hasCustomProbe) {
    let inflight = agyModelsInFlight.get(agyBin);
    if (!inflight) {
      inflight = probeLiveAgyModelsWithRetry(agyBin, {
        timeoutMs,
        retries,
        retryDelayMs,
        runProbe,
      }).finally(() => {
        agyModelsInFlight.delete(agyBin);
      });
      agyModelsInFlight.set(agyBin, inflight);
    }
    liveModels = await inflight;
  } else {
    liveModels = await probeLiveAgyModelsWithRetry(agyBin, {
      timeoutMs,
      retries,
      retryDelayMs,
      runProbe,
    });
  }

  if (liveModels && liveModels.length > 0) {
    if (!hasCustomProbe) {
      agyModelsMemoryCache = {
        agyBin,
        binarySignature: currentBinarySig,
        models: liveModels,
        expiresAt: nowFn() + AGY_MODELS_MEMORY_CACHE_TTL_MS,
      };
    }
    if (options.cacheDir) {
      saveCachedAgyModels(options.cacheDir, liveModels);
    }
    return {
      models: liveModels.map((m) => ({ ...m })),
      source: "live",
    };
  }

  // Never cache failed probes in agyModelsMemoryCache so subsequent calls retry promptly.
  const diskCached = loadCachedAgyModels(options.cacheDir);
  if (diskCached && diskCached.length > 0) {
    return {
      models: diskCached,
      source: "disk-cache",
    };
  }

  return {
    models: fallbackAgyModels(),
    source: "fallback",
  };
}

export async function listAgyModels(options: ListAgyModelsOptions = {}): Promise<ModelOption[]> {
  const result = await listAgyModelsWithMeta(options);
  return result.models;
}

export function fallbackAgyModels(): ModelOption[] {
  return [
    {
      id: "gemini-4-neon-low",
      model: "gemini-4-neon-low",
      displayName: "Gemini 4 Neon (Low)",
      description: "Fast responses",
      supportedEfforts: [],
      defaultEffort: "",
      isDefault: true,
    },
    {
      id: "gemini-4-neon-medium",
      model: "gemini-4-neon-medium",
      displayName: "Gemini 4 Neon (Medium)",
      description: "Balanced coding",
      supportedEfforts: [],
      defaultEffort: "",
      isDefault: false,
    },
    {
      id: "gemini-4-neon-high",
      model: "gemini-4-neon-high",
      displayName: "Gemini 4 Neon (High)",
      description: "Deep coding",
      supportedEfforts: [],
      defaultEffort: "",
      isDefault: false,
    },
    {
      id: "gemini-4-carbon-high",
      model: "gemini-4-carbon-high",
      displayName: "Gemini 4 Carbon (High)",
      description: "Deep reasoning",
      supportedEfforts: [],
      defaultEffort: "",
      isDefault: false,
    },
    {
      id: "gemini-4-hydrogen-low",
      model: "gemini-4-hydrogen-low",
      displayName: "Gemini 4 Hydrogen (Low)",
      description: "Fast responses",
      supportedEfforts: [],
      defaultEffort: "",
      isDefault: false,
    },
    {
      id: "gemini-4-hydrogen-high",
      model: "gemini-4-hydrogen-high",
      displayName: "Gemini 4 Hydrogen (High)",
      description: "Deep coding",
      supportedEfforts: [],
      defaultEffort: "",
      isDefault: false,
    },
  ];
}

export function fastestAgyModel(models: readonly ModelOption[]): string | null {
  for (const preferred of [
    "gemini-4-neon-low",
    "gemini-4-hydrogen-low",
    "gemini-4-carbon-low",
    "gemini-4-neon-medium",
    "gemini-4-hydrogen-medium",
    "gemini-4-carbon-medium",
  ]) {
    if (models.some((m) => m.model === preferred)) return preferred;
  }
  const anyLow = models.find((m) => /-low$/i.test(m.model));
  if (anyLow) return anyLow.model;
  const def = models.find((m) => m.isDefault);
  if (def) return def.model;
  return models[0]?.model ?? null;
}

export function strongestAgyModel(models: readonly ModelOption[]): string | null {
  for (const preferred of [
    "gemini-4-neon-high",
    "gemini-4-hydrogen-high",
    "gemini-4-carbon-high",
    "gemini-4-neon-xhigh",
    "gemini-4-hydrogen-xhigh",
  ]) {
    if (models.some((m) => m.model === preferred)) return preferred;
  }
  const anyHigh = models.find((m) => /-(?:xhigh|high)$/i.test(m.model));
  if (anyHigh) return anyHigh.model;
  return models[0]?.model ?? null;
}

/**
 * Resolves a requested AGY model ID against an authoritative available model list,
 * automatically recovering from retired/unknown model IDs (e.g. `gemini-3.8-flash-low`).
 */
export function resolveValidAgyModel(
  requestedModel: string | null | undefined,
  availableModels: readonly ModelOption[],
  prefer: "fast" | "strong" = "fast",
): string | null {
  const trimmed = typeof requestedModel === "string" ? requestedModel.trim() : "";
  if (availableModels.length > 0) {
    if (trimmed && availableModels.some((m) => m.model === trimmed)) {
      return trimmed;
    }
    return prefer === "fast"
      ? fastestAgyModel(availableModels)
      : strongestAgyModel(availableModels);
  }
  if (!trimmed) return null;
  if (DEPRECATED_AGY_MODEL_IDS.has(trimmed)) {
    const fallback = fallbackAgyModels();
    return prefer === "fast" ? fastestAgyModel(fallback) : strongestAgyModel(fallback);
  }
  return trimmed;
}

/**
 * Writes an isolated workspace plugin inside Conductor's userData directory so `agy`
 * automatically discovers our embedded Streamable HTTP MCP server without touching ~/.gemini.
 */
export function writeAgyOrchestratorMcpPlugin(
  baseDir: string,
  mcpUrl: string,
  bearerToken: string,
): void {
  const pluginDir = path.join(baseDir, ".agents", "plugins", "conductor");
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(
    path.join(pluginDir, "plugin.json"),
    JSON.stringify(
      {
        name: "conductor",
        version: "0.1.0",
        description: "Conductor orchestration, task management, and Chromium CDP tools",
      },
      null,
      2,
    ),
    "utf8",
  );
  const parsedUrl = new URL(mcpUrl);
  parsedUrl.searchParams.set("token", bearerToken);
  const urlWithToken = parsedUrl.toString();
  fs.writeFileSync(
    path.join(pluginDir, "mcp_config.json"),
    JSON.stringify(
      {
        mcpServers: {
          conductor: {
            url: urlWithToken,
          },
        },
      },
      null,
      2,
    ),
    "utf8",
  );
}

/**
 * Writes a temporary MCP config file passed via `--mcp-config` to Claude Code.
 */
export function writeClaudeMcpConfig(
  baseDir: string,
  mcpUrl: string,
  bearerToken: string,
  filename = "claude-mcp.json",
  serverName = "conductor",
): string {
  const configPath = path.join(baseDir, filename);
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(
    configPath,
    JSON.stringify(
      {
        mcpServers: {
          [serverName]: {
            type: "http",
            url: mcpUrl,
            headers: {
              Authorization: `Bearer ${bearerToken}`,
            },
          },
        },
      },
      null,
      2,
    ),
    "utf8",
  );
  return configPath;
}

/**
 * Writes a per-task temporary MCP config file for a depth=0 Claude parent worker
 * inside Conductor's userData directory (never inside the project worktree).
 */
export function writeWorkerClaudeMcpConfig(
  baseDir: string,
  taskId: string,
  workerMcpUrl: string,
  workerToken: string,
): string {
  const safeTaskId = taskId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const dir = path.join(baseDir, "worker-mcp");
  fs.mkdirSync(dir, { recursive: true });
  return writeClaudeMcpConfig(
    dir,
    workerMcpUrl,
    workerToken,
    `task-${safeTaskId}.json`,
    "conductor_worker",
  );
}

export function removeWorkerClaudeMcpConfig(configPath: string | null | undefined): void {
  if (!configPath) return;
  try {
    if (fs.existsSync(configPath)) {
      fs.unlinkSync(configPath);
    }
  } catch {
    // ignore cleanup errors
  }
}

export interface StreamParserHandle {
  handleLine(line: string): void;
  finalizeOnExit(options: {
    cancelled: boolean;
    exitCode: number | null;
    stderrText?: string;
    errorMessage?: string;
  }): void;
}

export function createAgyStreamParser(
  callbacks: CliTurnCallbacks,
): StreamParserHandle {
  const collector = new WorkerOutputCollector();
  let currentAgentStepIndex: number | null = null;
  let sawAnyTextDelta = false;
  let latestUsage: CliTurnUsage | undefined;
  let completed = false;

  const sealSegment = () => {
    const sealed = collector.sealCurrentAsProgress();
    if (sealed) {
      callbacks.onTurnBoundary?.();
    }
  };

  const finish = (outcome: {
    ok: boolean;
    finalText: string;
    progressMessages?: string[];
    errorMessage?: string;
    interrupted?: boolean;
    usage?: CliTurnUsage;
  }) => {
    if (completed) return;
    completed = true;
    callbacks.onComplete?.(outcome);
  };

  return {
    handleLine(line: string): void {
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = asRecord(JSON.parse(line));
      } catch {
        return;
      }
      if (!parsed) return;

      const eventType = asString(parsed.event);
      const convId = asString(parsed.conversation_id);
      if (convId) callbacks.onSessionId?.(convId);

      if (eventType === "step_update") {
        const update = asRecord(parsed.step_update);
        if (!update) return;
        const stepType = asString(update.step_type) ?? "";
        const state = asString(update.state) ?? "";
        const stepIndex = typeof update.step_index === "number" ? update.step_index : 0;

        if (stepType === "agent_response") {
          if (currentAgentStepIndex !== null && stepIndex !== currentAgentStepIndex) {
            sealSegment();
          }
          currentAgentStepIndex = stepIndex;
          const delta = asString(update.text_delta);
          if (delta) {
            sawAnyTextDelta = true;
            collector.appendDelta(delta);
            callbacks.onTextDelta?.(delta);
          }
          const thought = asString(update.thinking_delta) ?? asString(update.thought_delta);
          if (thought) {
            callbacks.onReasoningDelta?.(thought);
          }
        } else if (stepType && stepType !== "user_input") {
          sealSegment();
          currentAgentStepIndex = null;
          const rawToolName =
            asString(update.tool_name) ??
            asString(asRecord(update.tool_call)?.name) ??
            stepType;
          const toolArgs = asRecord(asRecord(update.tool_call)?.arguments);
          const normalizedToolName = rawToolName
            .replace(/^default_api:/, "")
            .replace(/^mcp_+conductor_worker_+/, "");
          let detail =
            asString(update.summary) ??
            asString(update.command) ??
            asString(update.path) ??
            undefined;
          // Failsafe observation for native AGY subagents/workflows and Conductor worker MCP tools
          if (normalizedToolName === "invoke_subagent" && !detail) {
            const role = asString(toolArgs?.Role) ?? asString(toolArgs?.role);
            const typeName = asString(toolArgs?.TypeName) ?? asString(toolArgs?.type_name);
            detail = [role, typeName ? `(${typeName})` : null].filter(Boolean).join(" ") || undefined;
          } else if (normalizedToolName === "run_workflow" && !detail) {
            detail = asString(toolArgs?.Description) ?? asString(toolArgs?.description) ?? undefined;
          } else if (normalizedToolName === "spawn_subagents" && !detail) {
            const subs = Array.isArray(toolArgs?.subagents) ? toolArgs.subagents : [];
            if (subs.length > 0) {
              detail = `${subs.length} subagent(s)`;
            }
          }
          callbacks.onToolEvent?.({
            id: `agy-step-${stepIndex}`,
            name: rawToolName,
            detail,
            completed: state === "DONE" || state === "ERROR" || state === "CANCELLED",
            isError: state === "ERROR",
          });
        }
        return;
      }

      if (eventType === "usage" || eventType === "token_usage") {
        const parsedUsage = extractAgyStreamJsonUsage(parsed);
        if (parsedUsage) {
          latestUsage = parsedUsage;
          callbacks.onUsageUpdate?.(parsedUsage);
        }
        return;
      }

      if (eventType === "result") {
        const result = asRecord(parsed.result);
        const status = asString(result?.status) ?? "SUCCESS";
        const ok = status === "SUCCESS";
        const rawResponse = asString(result?.response) ?? "";
        const finalized = collector.finalize({
          ok,
          explicitFinalText: rawResponse,
        });
        if (!sawAnyTextDelta && finalized.finalReport) {
          sawAnyTextDelta = true;
          callbacks.onTextDelta?.(finalized.finalReport);
        }
        const errMsg = asString(result?.error) ?? undefined;
        const resultUsage = extractAgyStreamJsonUsage(parsed) ?? latestUsage;
        finish({
          ok,
          finalText: finalized.finalReport,
          ...(finalized.progressMessages.length > 0
            ? { progressMessages: finalized.progressMessages.map((p) => p.text) }
            : {}),
          errorMessage: ok ? undefined : errMsg ?? `agy status: ${status}`,
          ...(resultUsage ? { usage: resultUsage } : {}),
        });
      }
    },

    finalizeOnExit(options): void {
      if (completed) return;
      const ok = !options.cancelled && !options.errorMessage && options.exitCode === 0;
      const finalized = collector.finalize({
        ok,
        interrupted: options.cancelled,
      });
      const progressMessages =
        finalized.progressMessages.length > 0
          ? finalized.progressMessages.map((p) => p.text)
          : undefined;
      if (options.errorMessage) {
        finish({
          ok: false,
          finalText: finalized.finalReport,
          ...(progressMessages ? { progressMessages } : {}),
          errorMessage: options.errorMessage,
          usage: latestUsage,
        });
      } else if (options.cancelled) {
        finish({
          ok: false,
          finalText: finalized.finalReport,
          ...(progressMessages ? { progressMessages } : {}),
          interrupted: true,
          usage: latestUsage,
        });
      } else if (options.exitCode === 0) {
        finish({
          ok: true,
          finalText: finalized.finalReport,
          ...(progressMessages ? { progressMessages } : {}),
          usage: latestUsage,
        });
      } else {
        finish({
          ok: false,
          finalText: finalized.finalReport,
          ...(progressMessages ? { progressMessages } : {}),
          errorMessage:
            options.stderrText?.trim() || `agy exited with code ${options.exitCode ?? "null"}`,
          usage: latestUsage,
        });
      }
    },
  };
}

export function createClaudeStreamParser(
  callbacks: CliTurnCallbacks,
  initialModel?: string | null,
): StreamParserHandle {
  const collector = new WorkerOutputCollector();
  let observedModel: string | null = initialModel ?? null;
  let sawStreamText = false;
  let sawAnyTextDelta = false;
  let completed = false;
  const activeToolIds = new Set<string>();
  const assistantStepUsages = new Map<string, NormalizedRawUsage>();
  let anonymousAssistantStepSeq = 0;

  const aggregateAssistantStepUsage = (): CliTurnUsage | undefined => {
    if (assistantStepUsages.size === 0) return undefined;
    let inputTokens = 0;
    let cachedInputTokens = 0;
    let cacheCreationInputTokens = 0;
    let outputTokens = 0;
    let reasoningTokens = 0;
    for (const u of assistantStepUsages.values()) {
      inputTokens += u.inputTokens;
      cachedInputTokens += u.cachedInputTokens;
      cacheCreationInputTokens += u.cacheCreationInputTokens;
      outputTokens += u.outputTokens;
      reasoningTokens += u.reasoningTokens;
    }
    if (inputTokens + cachedInputTokens + cacheCreationInputTokens + outputTokens === 0) {
      return undefined;
    }
    return {
      inputTokens,
      cachedInputTokens,
      cacheCreationInputTokens,
      outputTokens,
      reasoningTokens,
      ...(observedModel ? { model: observedModel } : {}),
    };
  };

  const sealSegment = () => {
    const sealed = collector.sealCurrentAsProgress();
    if (sealed) {
      callbacks.onTurnBoundary?.();
    }
  };

  const finish = (outcome: {
    ok: boolean;
    finalText: string;
    progressMessages?: string[];
    errorMessage?: string;
    interrupted?: boolean;
    usage?: CliTurnUsage;
  }) => {
    if (completed) return;
    completed = true;
    callbacks.onComplete?.(outcome);
  };

  return {
    handleLine(line: string): void {
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = asRecord(JSON.parse(line));
      } catch {
        return;
      }
      if (!parsed) return;

      const sessionId = asString(parsed.session_id);
      if (sessionId) callbacks.onSessionId?.(sessionId);

      const type = asString(parsed.type);

      if (type === "stream_event") {
        const ev = asRecord(parsed.event);
        const evType = asString(ev?.type);
        if (evType === "message_start") {
          sealSegment();
        } else if (evType === "content_block_start") {
          const contentBlock = asRecord(ev?.content_block);
          if (asString(contentBlock?.type) === "tool_use") {
            sealSegment();
          }
        } else if (evType === "content_block_delta") {
          const delta = asRecord(ev?.delta);
          const deltaType = asString(delta?.type);
          if (deltaType === "text_delta") {
            const text = asString(delta?.text);
            if (text) {
              sawStreamText = true;
              sawAnyTextDelta = true;
              collector.appendDelta(text);
              callbacks.onTextDelta?.(text);
            }
          } else if (deltaType === "thinking_delta") {
            const thinking = asString(delta?.thinking);
            if (thinking) callbacks.onReasoningDelta?.(thinking);
          }
        }
        return;
      }

      if (type === "system") {
        const sysModel = asString(parsed.model);
        if (sysModel) observedModel = sysModel;
        return;
      }

      if (type === "assistant") {
        const message = asRecord(parsed.message);
        const msgModel = asString(message?.model);
        if (msgModel) observedModel = msgModel;
        const stepUsage = normalizeRawTokenUsage(message?.usage, "claude");
        if (stepUsage) {
          const stepKey = asString(message?.id) ?? `anon-${(anonymousAssistantStepSeq += 1)}`;
          const prevStep = assistantStepUsages.get(stepKey);
          const prevTotal = prevStep
            ? prevStep.inputTokens +
              prevStep.cachedInputTokens +
              prevStep.cacheCreationInputTokens +
              prevStep.outputTokens
            : -1;
          const nextTotal =
            stepUsage.inputTokens +
            stepUsage.cachedInputTokens +
            stepUsage.cacheCreationInputTokens +
            stepUsage.outputTokens;
          if (nextTotal >= prevTotal) {
            assistantStepUsages.set(stepKey, stepUsage);
            const liveAgg = aggregateAssistantStepUsage();
            if (liveAgg) callbacks.onUsageUpdate?.(liveAgg);
          }
        }
        const content = Array.isArray(message?.content) ? message.content : [];
        for (const rawBlock of content) {
          const block = asRecord(rawBlock);
          const blockType = asString(block?.type);
          if (blockType === "tool_use") {
            sealSegment();
            const id = asString(block?.id) ?? `claude-tool-${activeToolIds.size}`;
            const name = asString(block?.name) ?? "tool";
            activeToolIds.add(id);
            const input = asRecord(block?.input);
            const detail =
              asString(input?.command) ??
              asString(input?.file_path) ??
              asString(input?.url) ??
              asString(input?.title) ??
              undefined;
            callbacks.onToolEvent?.({ id, name, detail, completed: false });
          } else if (blockType === "text" && !sawStreamText) {
            const text = asString(block?.text);
            if (text) {
              sawAnyTextDelta = true;
              collector.appendDelta(text);
              callbacks.onTextDelta?.(text);
            }
          }
        }
        // Reset per-message stream flag so subsequent assistant messages in a multi-step
        // or post-compaction turn still emit fallback text if stream_event deltas are absent.
        sawStreamText = false;
        return;
      }

      if (type === "user") {
        // Tool results arrive in synthetic user messages — mark those tool chips completed
        const message = asRecord(parsed.message);
        const content = Array.isArray(message?.content) ? message.content : [];
        for (const rawBlock of content) {
          const block = asRecord(rawBlock);
          if (asString(block?.type) === "tool_result") {
            sealSegment();
            const toolUseId = asString(block?.tool_use_id);
            if (toolUseId && activeToolIds.has(toolUseId)) {
              activeToolIds.delete(toolUseId);
              callbacks.onToolEvent?.({
                id: toolUseId,
                name: "tool",
                completed: true,
                isError: block?.is_error === true,
              });
            }
          }
        }
        return;
      }

      if (type === "rate_limit_event") {
        const rateLimitWindow = extractClaudeRateLimitEvent(parsed);
        if (rateLimitWindow) {
          callbacks.onRateLimit?.(rateLimitWindow);
        }
        return;
      }

      if (type === "result") {
        const isError = parsed.is_error === true;
        const rawResult = asString(parsed.result) ?? "";
        const finalized = collector.finalize({
          ok: !isError,
          explicitFinalText: isError ? "" : rawResult,
        });
        if (!sawAnyTextDelta && finalized.finalReport && !isError) {
          sawAnyTextDelta = true;
          callbacks.onTextDelta?.(finalized.finalReport);
        }
        const usage =
          extractClaudeStreamJsonUsage(parsed, observedModel) ?? aggregateAssistantStepUsage();
        finish({
          ok: !isError,
          finalText: finalized.finalReport,
          ...(finalized.progressMessages.length > 0
            ? { progressMessages: finalized.progressMessages.map((p) => p.text) }
            : {}),
          errorMessage: isError ? rawResult || "Claude Code error" : undefined,
          ...(usage ? { usage } : {}),
        });
      }
    },

    finalizeOnExit(options): void {
      if (completed) return;
      const ok = !options.cancelled && !options.errorMessage && options.exitCode === 0;
      const finalized = collector.finalize({
        ok,
        interrupted: options.cancelled,
      });
      const progressMessages =
        finalized.progressMessages.length > 0
          ? finalized.progressMessages.map((p) => p.text)
          : undefined;
      const fallbackUsage = aggregateAssistantStepUsage();
      if (options.errorMessage) {
        finish({
          ok: false,
          finalText: finalized.finalReport,
          ...(progressMessages ? { progressMessages } : {}),
          errorMessage: options.errorMessage,
          ...(fallbackUsage ? { usage: fallbackUsage } : {}),
        });
      } else if (options.cancelled) {
        finish({
          ok: false,
          finalText: finalized.finalReport,
          ...(progressMessages ? { progressMessages } : {}),
          interrupted: true,
          ...(fallbackUsage ? { usage: fallbackUsage } : {}),
        });
      } else if (options.exitCode === 0) {
        finish({
          ok: true,
          finalText: finalized.finalReport,
          ...(progressMessages ? { progressMessages } : {}),
          ...(fallbackUsage ? { usage: fallbackUsage } : {}),
        });
      } else {
        finish({
          ok: false,
          finalText: finalized.finalReport,
          ...(progressMessages ? { progressMessages } : {}),
          errorMessage:
            options.stderrText?.trim() || `claude exited with code ${options.exitCode ?? "null"}`,
          ...(fallbackUsage ? { usage: fallbackUsage } : {}),
        });
      }
    },
  };
}

export function runAgyTurn(
  options: {
    cwd: string;
    prompt: string;
    model?: string | null;
    effort?: string | null;
    conversationId?: string | null;
    imagePaths?: string[];
    sandbox?: boolean;
    skipPermissions?: boolean;
    mode?: string | null;
    settingsJson?: string | null;
    jsonSchema?: string | null;
    envOverrides?: Record<string, string | undefined>;
  },
  callbacks: CliTurnCallbacks,
): RunningCliTurn {
  const agyBin = resolveFreshVerifiedExecutable({
    resolveCached: () => resolveAgyExecutable(),
    resolveFresh: () => resolveAgyExecutable({ bypassCache: true }),
  }).executablePath;
  if (!agyBin) {
    callbacks.onComplete?.({
      ok: false,
      finalText: "",
      errorMessage: "agy CLI が見つかりませんでした。PATH またはインストール先を確認してください。",
    });
    return { cancel: () => {}, waitForExit: () => Promise.resolve() };
  }

  let effectivePrompt = options.prompt;
  if (options.imagePaths && options.imagePaths.length > 0) {
    effectivePrompt +=
      "\n\n[Attached local image files (inspect with read_file/view_file if needed)]\n" +
      options.imagePaths.map((p) => `- ${p}`).join("\n");
  }

  let cancelled = false;
  let activeCancel: (() => void) | null = null;
  let resolveOverallExit!: () => void;
  const overallExitPromise = new Promise<void>((resolve) => {
    resolveOverallExit = resolve;
  });

  const initialModel = options.model?.trim() ? options.model.trim() : null;

  const launchAttempt = (modelToUse: string | null, allowUnknownModelRetry: boolean): void => {
    const args: string[] = [
      "--output-format",
      "stream-json",
    ];
    if (options.skipPermissions !== false) {
      args.push("--dangerously-skip-permissions");
    }
    if (options.sandbox) {
      args.push("--sandbox");
    }
    if (options.mode) {
      args.push(`--mode=${options.mode}`);
    }
    if (options.settingsJson) {
      args.push("--settings", options.settingsJson);
    }
    if (options.jsonSchema) {
      args.push("--json-schema", options.jsonSchema);
    }
    if (modelToUse) {
      args.push("--model", modelToUse);
    }
    if (options.effort) {
      args.push("--effort", options.effort);
    }
    if (options.conversationId) {
      args.push("--conversation", options.conversationId);
    }
    args.push(`-p=${effectivePrompt}`);

    const env: NodeJS.ProcessEnv = { ...enrichedEnvironment() };
    if (options.envOverrides) {
      for (const [k, v] of Object.entries(options.envOverrides)) {
        if (v === undefined) {
          delete env[k];
        } else {
          env[k] = v;
        }
      }
    }
    const prepared = prepareSpawnCommand(agyBin, args, { env });
    const proc = spawn(prepared.command, prepared.args, {
      cwd: options.cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: prepared.envPatch ? { ...env, ...prepared.envPatch } : env,
      shell: prepared.shell,
      windowsHide: prepared.windowsHide,
    });

    let sawTextOutput = false;
    let exited = false;
    let cancelForceKill: (() => void) | null = null;

    const parser = createAgyStreamParser({
      ...callbacks,
      onTextDelta: (delta) => {
        sawTextOutput = true;
        callbacks.onTextDelta?.(delta);
      },
      onComplete: (outcome) => {
        if (
          !outcome.ok &&
          !cancelled &&
          !sawTextOutput &&
          allowUnknownModelRetry &&
          modelToUse !== null &&
          isAgyUnknownModelError(outcome.errorMessage)
        ) {
          // Automatically recover by omitting `--model` so AGY uses its valid server default
          launchAttempt(null, false);
          return;
        }
        resolveOverallExit();
        callbacks.onComplete?.(outcome);
      },
    });

    let stdoutBuf = "";
    let stderrBuf = "";

    const markExited = () => {
      if (exited) return;
      exited = true;
      if (cancelForceKill) {
        cancelForceKill();
        cancelForceKill = null;
      }
    };

    activeCancel = () => {
      if (!exited && !proc.killed) {
        cancelForceKill?.();
        cancelForceKill = terminateProcessTree(proc, {
          initialSignal: "SIGTERM",
          forceAfterMs: 1200,
          isExited: () => exited,
        });
      }
    };

    if (cancelled) {
      activeCancel();
    }

    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      stdoutBuf += chunk;
      let idx = stdoutBuf.indexOf("\n");
      while (idx !== -1) {
        const line = stdoutBuf.slice(0, idx).trim();
        stdoutBuf = stdoutBuf.slice(idx + 1);
        if (line) parser.handleLine(line);
        idx = stdoutBuf.indexOf("\n");
      }
    });

    proc.stderr.setEncoding("utf8");
    proc.stderr.on("data", (chunk: string) => {
      stderrBuf = (stderrBuf + chunk).slice(-3000);
    });

    proc.on("error", (err) => {
      markExited();
      parser.finalizeOnExit({ cancelled, exitCode: null, errorMessage: err.message });
    });

    proc.on("exit", (code) => {
      markExited();
      if (stdoutBuf.trim()) parser.handleLine(stdoutBuf.trim());
      parser.finalizeOnExit({ cancelled, exitCode: code, stderrText: stderrBuf });
    });
  };

  launchAttempt(initialModel, Boolean(initialModel));

  return {
    cancel() {
      cancelled = true;
      activeCancel?.();
    },
    waitForExit: () => overallExitPromise,
  };
}

export function runClaudeTurn(
  options: {
    cwd: string;
    prompt: string;
    systemPrompt?: string;
    model?: string | null;
    effort?: string | null;
    sessionId?: string | null;
    mcpConfigPath?: string | null;
    imagePaths?: string[];
    permissionMode?: string;
    allowedTools?: string[];
    disallowedTools?: string[];
    settingsPath?: string | null;
    jsonSchema?: string | null;
    envOverrides?: Record<string, string | undefined>;
  },
  callbacks: CliTurnCallbacks,
): RunningCliTurn {
  const claudeBin = resolveFreshVerifiedExecutable({
    resolveCached: () => resolveClaudeExecutable(),
    resolveFresh: () => resolveClaudeExecutable({ bypassCache: true }),
  }).executablePath;
  if (!claudeBin) {
    callbacks.onComplete?.({
      ok: false,
      finalText: "",
      errorMessage:
        "Claude Code CLI が見つかりませんでした。`claude` をインストールするか VS Code の Claude 拡張を確認してください。",
    });
    return { cancel: () => {}, waitForExit: () => Promise.resolve() };
  }

  let effectivePrompt = options.prompt;
  if (options.imagePaths && options.imagePaths.length > 0) {
    effectivePrompt +=
      "\n\n[Attached local image files (inspect with Read tool if needed)]\n" +
      options.imagePaths.map((p) => `- ${p}`).join("\n");
  }

  const args: string[] = [
    "--print",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--permission-mode",
    options.permissionMode ?? "auto",
  ];
  if (options.allowedTools && options.allowedTools.length > 0) {
    args.push("--allowedTools", ...options.allowedTools);
  }
  if (options.disallowedTools && options.disallowedTools.length > 0) {
    args.push("--disallowedTools", ...options.disallowedTools);
  }
  if (options.settingsPath) {
    args.push("--settings", options.settingsPath);
  }
  if (options.jsonSchema) {
    args.push("--json-schema", options.jsonSchema);
  }
  if (options.model) {
    args.push("--model", options.model);
  }
  if (options.effort) {
    args.push("--effort", options.effort);
  }
  if (options.systemPrompt) {
    args.push("--append-system-prompt", options.systemPrompt);
  }
  if (options.mcpConfigPath) {
    args.push("--mcp-config", options.mcpConfigPath);
  }
  if (options.sessionId) {
    args.push("--resume", options.sessionId);
  }
  // End option parsing so variadic flags like --mcp-config/--allowedTools cannot consume the prompt.
  args.push("--", effectivePrompt);

  const env: NodeJS.ProcessEnv = { ...enrichedEnvironment() };
  if (options.envOverrides) {
    for (const [k, v] of Object.entries(options.envOverrides)) {
      if (v === undefined) {
        delete env[k];
      } else {
        env[k] = v;
      }
    }
  }
  const prepared = prepareSpawnCommand(claudeBin, args, { env });
  const proc = spawn(prepared.command, prepared.args, {
    cwd: options.cwd,
    stdio: ["ignore", "pipe", "pipe"],
    env: prepared.envPatch ? { ...env, ...prepared.envPatch } : env,
    shell: prepared.shell,
    windowsHide: prepared.windowsHide,
  });

  const parser = createClaudeStreamParser(callbacks, options.model ?? null);
  let stdoutBuf = "";
  let stderrBuf = "";
  let cancelled = false;
  let exited = false;
  let cancelForceKill: (() => void) | null = null;
  let resolveExit!: () => void;
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });

  const markExited = () => {
    if (exited) return;
    exited = true;
    if (cancelForceKill) {
      cancelForceKill();
      cancelForceKill = null;
    }
    resolveExit();
  };

  proc.stdout.setEncoding("utf8");
  proc.stdout.on("data", (chunk: string) => {
    stdoutBuf += chunk;
    let idx = stdoutBuf.indexOf("\n");
    while (idx !== -1) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (line) parser.handleLine(line);
      idx = stdoutBuf.indexOf("\n");
    }
  });

  proc.stderr.setEncoding("utf8");
  proc.stderr.on("data", (chunk: string) => {
    stderrBuf = (stderrBuf + chunk).slice(-3000);
  });

  proc.on("error", (err) => {
    markExited();
    parser.finalizeOnExit({ cancelled, exitCode: null, errorMessage: err.message });
  });

  proc.on("exit", (code) => {
    markExited();
    if (stdoutBuf.trim()) parser.handleLine(stdoutBuf.trim());
    parser.finalizeOnExit({ cancelled, exitCode: code, stderrText: stderrBuf });
  });

  return {
    cancel() {
      cancelled = true;
      if (!exited && !proc.killed) {
        cancelForceKill?.();
        cancelForceKill = terminateProcessTree(proc, {
          initialSignal: "SIGTERM",
          forceAfterMs: 1200,
          isExited: () => exited,
        });
      }
    },
    waitForExit: () => exitPromise,
  };
}
