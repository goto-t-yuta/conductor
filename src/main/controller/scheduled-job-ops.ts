import fs from "node:fs";
import path from "node:path";
import type {
  AgentProvider,
  Project,
  ProviderStatus,
  ScheduledJob,
  ScheduledJobMutationResult,
  ScheduledJobScheduleKind,
  ScheduledJobUpsertInput,
} from "../../shared/types.js";
import {
  DEFAULT_JOB_CRON_EXPRESSION,
  clampJobIntervalMinutes,
  computeNextJobRunAt,
  isValidScheduleKind,
  validateCronExpression,
} from "../../shared/inbox.js";
import { resolveValidAgyModel, strongestAgyModel } from "../cli-agent-runner.js";
import type { MCPToolResult } from "../local-mcp-server.js";
import { appendUrlQueryParam } from "./prompt-helpers.js";

export function listScheduledJobsOp(jobs: readonly ScheduledJob[]): ScheduledJob[] {
  return [...jobs];
}

export function findScheduledJobByRef(
  jobs: readonly ScheduledJob[],
  jobIdOrName: string,
): ScheduledJob | undefined {
  const ref = jobIdOrName.trim();
  const refLower = ref.toLowerCase();
  return jobs.find((j) => j.id === ref || j.name.toLowerCase() === refLower);
}

export function upsertScheduledJobOp(
  jobs: readonly ScheduledJob[],
  input: ScheduledJobUpsertInput,
  options: {
    projects: readonly Project[];
    nowDate: Date;
    generateId: () => string;
  },
): { result: ScheduledJobMutationResult; nextJobs: ScheduledJob[]; mutated: boolean } {
  const name = input.name?.trim() ?? "";
  const prompt = input.prompt?.trim() ?? "";
  if (!name) {
    return {
      result: { ok: false, error: "Job name is required" },
      nextJobs: [...jobs],
      mutated: false,
    };
  }
  if (!prompt) {
    return {
      result: { ok: false, error: "Execution prompt is required" },
      nextJobs: [...jobs],
      mutated: false,
    };
  }

  const scheduleKind: ScheduledJobScheduleKind = isValidScheduleKind(input.scheduleKind)
    ? input.scheduleKind
    : "interval";
  const intervalMinutes = clampJobIntervalMinutes(input.intervalMinutes);
  const cronExpression = input.cronExpression?.trim() || DEFAULT_JOB_CRON_EXPRESSION;
  if (scheduleKind === "cron") {
    const validation = validateCronExpression(cronExpression);
    if (!validation.ok) {
      return {
        result: { ok: false, error: validation.error ?? "Invalid cron expression" },
        nextJobs: [...jobs],
        mutated: false,
      };
    }
  }

  const enabled = input.enabled !== false;
  const provider: AgentProvider | null =
    input.provider === "codex" || input.provider === "agy" || input.provider === "claude"
      ? input.provider
      : null;
  const projectId =
    input.projectId && options.projects.some((p) => p.id === input.projectId)
      ? input.projectId
      : null;
  const nowIso = options.nowDate.toISOString();

  const existingIdx = input.id ? jobs.findIndex((j) => j.id === input.id) : -1;
  if (existingIdx >= 0) {
    const existing = jobs[existingIdx]!;
    const scheduleChanged =
      existing.scheduleKind !== scheduleKind ||
      existing.intervalMinutes !== intervalMinutes ||
      existing.cronExpression !== cronExpression ||
      existing.enabled !== enabled;
    const nextRunAt = enabled
      ? scheduleChanged || !existing.nextRunAt
        ? computeNextJobRunAt(
            { enabled, scheduleKind, intervalMinutes, cronExpression, lastRunAt: existing.lastRunAt },
            options.nowDate,
          )
        : existing.nextRunAt
      : null;

    const updated: ScheduledJob = {
      ...existing,
      name: name.slice(0, 120),
      description: input.description?.trim().slice(0, 300) || null,
      enabled,
      scheduleKind,
      intervalMinutes,
      cronExpression,
      prompt: prompt.slice(0, 12_000),
      projectId,
      provider,
      model: input.model?.trim().slice(0, 120) || null,
      nextRunAt,
      updatedAt: nowIso,
    };
    const next = [...jobs];
    next[existingIdx] = updated;
    return {
      result: { ok: true, job: updated },
      nextJobs: next,
      mutated: true,
    };
  }

  const nextRunAt = computeNextJobRunAt(
    { enabled, scheduleKind, intervalMinutes, cronExpression, lastRunAt: null },
    options.nowDate,
  );
  const created: ScheduledJob = {
    id: options.generateId(),
    name: name.slice(0, 120),
    description: input.description?.trim().slice(0, 300) || null,
    enabled,
    scheduleKind,
    intervalMinutes,
    cronExpression,
    prompt: prompt.slice(0, 12_000),
    projectId,
    provider,
    model: input.model?.trim().slice(0, 120) || null,
    lastRunAt: null,
    nextRunAt,
    lastStatus: "idle",
    lastError: null,
    lastOutputSummary: null,
    lastItemsUpserted: 0,
    runCount: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  return {
    result: { ok: true, job: created },
    nextJobs: [created, ...jobs],
    mutated: true,
  };
}

export function deleteScheduledJobOp(
  jobs: readonly ScheduledJob[],
  jobId: string,
): { result: { ok: boolean; error?: string }; nextJobs: ScheduledJob[]; mutated: boolean } {
  const nextJobs = jobs.filter((j) => j.id !== jobId);
  if (nextJobs.length === jobs.length) {
    return {
      result: { ok: false, error: "Scheduled job not found" },
      nextJobs: [...jobs],
      mutated: false,
    };
  }
  return {
    result: { ok: true },
    nextJobs,
    mutated: true,
  };
}

export function toggleScheduledJobOp(
  jobs: readonly ScheduledJob[],
  jobId: string,
  enabled: boolean,
  nowDate: Date,
): { result: ScheduledJobMutationResult; nextJobs: ScheduledJob[]; mutated: boolean } {
  const idx = jobs.findIndex((j) => j.id === jobId);
  if (idx < 0) {
    return {
      result: { ok: false, error: "Scheduled job not found" },
      nextJobs: [...jobs],
      mutated: false,
    };
  }
  const existing = jobs[idx]!;
  const updated: ScheduledJob = {
    ...existing,
    enabled,
    nextRunAt: enabled
      ? computeNextJobRunAt(
          {
            enabled: true,
            scheduleKind: existing.scheduleKind,
            intervalMinutes: existing.intervalMinutes,
            cronExpression: existing.cronExpression,
            lastRunAt: existing.lastRunAt,
          },
          nowDate,
        )
      : null,
    updatedAt: nowDate.toISOString(),
  };
  const next = [...jobs];
  next[idx] = updated;
  return {
    result: { ok: true, job: updated },
    nextJobs: next,
    mutated: true,
  };
}

export function markScheduledJobStartedOp(
  jobs: readonly ScheduledJob[],
  jobId: string,
  startedAtIso: string,
): ScheduledJob[] {
  return jobs.map((j) =>
    j.id === jobId
      ? {
          ...j,
          lastStatus: "running",
          lastError: null,
          lastRunAt: startedAtIso,
          updatedAt: startedAtIso,
        }
      : j,
  );
}

export function markScheduledJobFinishedOp(
  jobs: readonly ScheduledJob[],
  jobId: string,
  res: {
    ok: boolean;
    cancelled?: boolean;
    errorMessage?: string | null;
    outputSummary?: string | null;
    nextRunAt: string | null;
    finishedAtIso: string;
  },
  upsertedCount: number,
): ScheduledJob[] {
  return jobs.map((j) =>
    j.id === jobId
      ? {
          ...j,
          lastStatus: res.ok ? "success" : res.cancelled ? "idle" : "error",
          lastError: res.ok ? null : res.errorMessage ?? null,
          lastOutputSummary: res.outputSummary ?? j.lastOutputSummary,
          lastItemsUpserted: upsertedCount,
          nextRunAt: res.nextRunAt,
          runCount: res.cancelled ? j.runCount : j.runCount + 1,
          updatedAt: res.finishedAtIso,
        }
      : j,
  );
}

export function resolveScheduledJobCwdOp(
  job: ScheduledJob,
  projects: readonly Project[],
  storeBaseDir: string,
): string {
  if (job.projectId) {
    const proj = projects.find((p) => p.id === job.projectId);
    if (proj?.path && fs.existsSync(proj.path)) {
      return proj.path;
    }
  }
  const dir = path.join(storeBaseDir, "scheduled-jobs");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function resolveScheduledJobExecutionConfig(
  job: ScheduledJob,
  options: {
    workerProvider: AgentProvider;
    workerModel: string | null;
    workerEffort: string | null;
    providers: Record<AgentProvider, ProviderStatus>;
    mcpUrl: string | null;
    mcpToken: string | null;
  },
): {
  chosenProvider: AgentProvider;
  effectiveModel: string | null;
  effectiveEffort: string | null;
  jobScopedMcpUrl: string | null;
} {
  const chosenProvider: AgentProvider = job.provider ?? options.workerProvider;
  const rawEffectiveModel =
    job.model ??
    (chosenProvider === options.workerProvider
      ? options.workerModel
      : chosenProvider === "agy"
        ? strongestAgyModel(options.providers.agy.models)
        : options.providers[chosenProvider].models[0]?.model ?? null);
  const effectiveModel =
    chosenProvider === "agy"
      ? resolveValidAgyModel(rawEffectiveModel, options.providers.agy.models, "strong")
      : rawEffectiveModel;
  const effectiveEffort = chosenProvider === options.workerProvider ? options.workerEffort : null;
  const jobScopedMcpUrl =
    options.mcpUrl && options.mcpToken
      ? appendUrlQueryParam(options.mcpUrl, "jobId", job.id)
      : null;

  return {
    chosenProvider,
    effectiveModel,
    effectiveEffort,
    jobScopedMcpUrl,
  };
}

export function formatScheduledJobsMcpList(jobs: readonly ScheduledJob[]): MCPToolResult {
  return {
    text: JSON.stringify(
      {
        ok: true,
        total: jobs.length,
        jobs: jobs.map((j) => ({
          id: j.id,
          name: j.name,
          enabled: j.enabled,
          schedule_kind: j.scheduleKind,
          interval_minutes: j.intervalMinutes,
          cron_expression: j.cronExpression,
          project_id: j.projectId ?? null,
          provider: j.provider ?? null,
          last_status: j.lastStatus,
          last_run_at: j.lastRunAt,
          next_run_at: j.nextRunAt,
          last_items_upserted: j.lastItemsUpserted,
          last_error: j.lastError,
        })),
      },
      null,
      2,
    ),
  };
}
