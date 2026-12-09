import fs from "node:fs";
import path from "node:path";
import type {
  AgentProvider,
  PreferredLanguage,
  Project,
  ProviderStatus,
  ScheduledJob,
  ScheduledJobMutationResult,
  ScheduledJobScheduleKind,
  ScheduledJobUpsertInput,
} from "../../shared/types.js";
import {
  DEFAULT_JOB_CRON_EXPRESSION,
  DEFAULT_JOB_INTERVAL_MINUTES,
  MAX_JOB_INTERVAL_MINUTES,
  MIN_JOB_INTERVAL_MINUTES,
  SCHEDULED_JOB_TEMPLATES,
  clampJobIntervalMinutes,
  computeNextJobRunAt,
  isValidScheduleKind,
  validateCronExpression,
} from "../../shared/inbox.js";
import { resolveUiLocale } from "../../shared/i18n.js";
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

export function formatScheduledJobMcpEntry(
  job: ScheduledJob,
  projects: readonly Project[] = [],
  options?: { includePrompt?: boolean },
): Record<string, unknown> {
  const proj = job.projectId ? projects.find((p) => p.id === job.projectId) ?? null : null;
  return {
    id: job.id,
    name: job.name,
    description: job.description ?? null,
    enabled: job.enabled,
    schedule_kind: job.scheduleKind,
    interval_minutes: job.intervalMinutes,
    cron_expression: job.cronExpression,
    project_id: job.projectId ?? null,
    project_name: proj?.name ?? null,
    provider: job.provider ?? null,
    model: job.model ?? null,
    ...(options?.includePrompt ? { prompt: job.prompt } : {}),
    last_status: job.lastStatus,
    last_run_at: job.lastRunAt,
    next_run_at: job.nextRunAt,
    run_count: job.runCount,
    last_items_upserted: job.lastItemsUpserted,
    last_output_summary: job.lastOutputSummary,
    last_error: job.lastError,
    created_at: job.createdAt,
    updated_at: job.updatedAt,
  };
}

export function formatScheduledJobsMcpList(
  jobs: readonly ScheduledJob[],
  options?: {
    projects?: readonly Project[];
    includePrompts?: boolean;
    includeTemplates?: boolean;
    preferredLanguage?: PreferredLanguage;
  },
): MCPToolResult {
  const projects = options?.projects ?? [];
  const includePrompt = options?.includePrompts === true;
  const locale = resolveUiLocale(options?.preferredLanguage);

  return {
    text: JSON.stringify(
      {
        ok: true,
        total: jobs.length,
        jobs: jobs.map((j) => formatScheduledJobMcpEntry(j, projects, { includePrompt })),
        ...(options?.includeTemplates
          ? {
              templates: SCHEDULED_JOB_TEMPLATES.map((tpl) => ({
                id: tpl.id,
                name: locale === "en" ? tpl.nameEn : tpl.nameJa,
                description: locale === "en" ? tpl.descriptionEn : tpl.descriptionJa,
                schedule_kind: tpl.scheduleKind,
                interval_minutes: tpl.intervalMinutes,
                cron_expression: tpl.cronExpression,
                prompt: locale === "en" ? tpl.promptEn : tpl.promptJa,
              })),
            }
          : {}),
      },
      null,
      2,
    ),
  };
}

export interface ScheduledJobMcpContext {
  getJobs(): readonly ScheduledJob[];
  getProjects(): readonly Project[];
  findProject(query: string): Project | null;
  getProviders(): Record<AgentProvider, ProviderStatus>;
  getPreferredLanguage(): PreferredLanguage;
  upsertScheduledJob(input: ScheduledJobUpsertInput): ScheduledJobMutationResult;
  deleteScheduledJob(jobId: string): { ok: boolean; error?: string };
  cancelScheduledJob(jobId: string): { ok: boolean; error?: string };
}

function resolveScheduledJobProjectArg(
  rawProject: unknown,
  projects: readonly Project[],
  findProject: (query: string) => Project | null,
): { ok: true; projectId: string | null } | { ok: false; error: string } {
  if (rawProject === null || rawProject === "") {
    return { ok: true, projectId: null };
  }
  if (typeof rawProject !== "string") {
    return { ok: false, error: "`project` / `project_id` must be a string or null." };
  }
  const trimmed = rawProject.trim();
  if (!trimmed || trimmed.toLowerCase() === "general") {
    return { ok: true, projectId: null };
  }
  const exactId = projects.find((p) => p.id === trimmed);
  if (exactId) return { ok: true, projectId: exactId.id };
  const lower = trimmed.toLowerCase();
  const exactNameOrPath = projects.find(
    (p) => p.name.toLowerCase() === lower || p.path.toLowerCase() === lower,
  );
  if (exactNameOrPath) return { ok: true, projectId: exactNameOrPath.id };
  const fuzzy = findProject(trimmed);
  if (fuzzy) return { ok: true, projectId: fuzzy.id };
  return { ok: false, error: `Project not found: '${trimmed}'` };
}

function resolveScheduledJobProviderArg(
  rawProvider: unknown,
): { ok: true; provider: AgentProvider | null } | { ok: false; error: string } {
  if (rawProvider === null || rawProvider === "" || rawProvider === "default") {
    return { ok: true, provider: null };
  }
  if (rawProvider === "codex" || rawProvider === "agy" || rawProvider === "claude") {
    return { ok: true, provider: rawProvider };
  }
  return {
    ok: false,
    error: "`provider` must be 'codex', 'agy', 'claude', 'default', or null.",
  };
}

function validateScheduledJobModelForProvider(
  model: string | null,
  provider: AgentProvider | null,
  providers: Record<AgentProvider, ProviderStatus>,
): { ok: true; model: string | null } | { ok: false; error: string } {
  if (!model || !provider) return { ok: true, model };
  const catalog = providers[provider]?.models ?? [];
  if (catalog.length === 0) return { ok: true, model };
  const lower = model.toLowerCase();
  const matched = catalog.find(
    (m) =>
      m.model === model ||
      m.id === model ||
      m.model.toLowerCase() === lower ||
      m.id.toLowerCase() === lower ||
      m.displayName.toLowerCase() === lower,
  );
  if (!matched) {
    return {
      ok: false,
      error: `Unknown model '${model}' for provider '${provider}'. Available models: ${catalog.map((m) => m.model).join(", ")}.`,
    };
  }
  return { ok: true, model: matched.model };
}

export function createScheduledJobMcpOp(
  args: Record<string, unknown>,
  ctx: ScheduledJobMcpContext,
): MCPToolResult {
  const locale = resolveUiLocale(ctx.getPreferredLanguage());
  const templateId =
    typeof args.template_id === "string" && args.template_id.trim()
      ? args.template_id.trim()
      : null;
  const copyFromRef =
    typeof args.copy_from_job_id === "string" && args.copy_from_job_id.trim()
      ? args.copy_from_job_id.trim()
      : null;

  const template = templateId
    ? SCHEDULED_JOB_TEMPLATES.find((t) => t.id === templateId) ?? null
    : null;
  if (templateId && !template) {
    return {
      text: JSON.stringify(
        {
          ok: false,
          error: `Unknown template_id '${templateId}'. Available templates: ${SCHEDULED_JOB_TEMPLATES.map((t) => t.id).join(", ")}.`,
        },
        null,
        2,
      ),
      isError: true,
    };
  }

  const sourceJob = copyFromRef ? findScheduledJobByRef(ctx.getJobs(), copyFromRef) ?? null : null;
  if (copyFromRef && !sourceJob) {
    return {
      text: JSON.stringify(
        { ok: false, error: `Source scheduled job not found: '${copyFromRef}'` },
        null,
        2,
      ),
      isError: true,
    };
  }

  const defaultName =
    sourceJob
      ? `${sourceJob.name} (${locale === "en" ? "Copy" : "コピー"})`
      : template
        ? locale === "en"
          ? template.nameEn
          : template.nameJa
        : "";
  const defaultDesc =
    sourceJob?.description ??
    (template ? (locale === "en" ? template.descriptionEn : template.descriptionJa) : null);
  const defaultPrompt =
    sourceJob?.prompt ??
    (template ? (locale === "en" ? template.promptEn : template.promptJa) : "");
  const defaultScheduleKind: ScheduledJobScheduleKind =
    sourceJob?.scheduleKind ?? template?.scheduleKind ?? "interval";
  const defaultInterval =
    sourceJob?.intervalMinutes ?? template?.intervalMinutes ?? DEFAULT_JOB_INTERVAL_MINUTES;
  const defaultCron =
    sourceJob?.cronExpression ?? template?.cronExpression ?? DEFAULT_JOB_CRON_EXPRESSION;

  const name = typeof args.name === "string" ? args.name.trim() : defaultName;
  const prompt = typeof args.prompt === "string" ? args.prompt.trim() : defaultPrompt;
  if (!name) {
    return {
      text: JSON.stringify({ ok: false, error: "`name` is required." }, null, 2),
      isError: true,
    };
  }
  if (!prompt) {
    return {
      text: JSON.stringify({ ok: false, error: "`prompt` is required." }, null, 2),
      isError: true,
    };
  }

  let scheduleKind: ScheduledJobScheduleKind = defaultScheduleKind;
  const rawKind = args.schedule_kind ?? args.scheduleKind;
  if (rawKind !== undefined && rawKind !== null && rawKind !== "") {
    if (!isValidScheduleKind(rawKind)) {
      return {
        text: JSON.stringify(
          { ok: false, error: "`schedule_kind` must be 'interval' or 'cron'." },
          null,
          2,
        ),
        isError: true,
      };
    }
    scheduleKind = rawKind;
  } else if (args.cron_expression !== undefined && args.interval_minutes === undefined) {
    scheduleKind = "cron";
  }

  let intervalMinutes = defaultInterval;
  const rawInterval = args.interval_minutes ?? args.intervalMinutes;
  if (rawInterval !== undefined && rawInterval !== null) {
    if (
      typeof rawInterval !== "number" ||
      !Number.isFinite(rawInterval) ||
      Math.round(rawInterval) < MIN_JOB_INTERVAL_MINUTES ||
      Math.round(rawInterval) > MAX_JOB_INTERVAL_MINUTES
    ) {
      return {
        text: JSON.stringify(
          {
            ok: false,
            error: `\`interval_minutes\` must be a number between ${MIN_JOB_INTERVAL_MINUTES} and ${MAX_JOB_INTERVAL_MINUTES}.`,
          },
          null,
          2,
        ),
        isError: true,
      };
    }
    intervalMinutes = Math.round(rawInterval);
  }

  const cronExpression =
    typeof args.cron_expression === "string" && args.cron_expression.trim()
      ? args.cron_expression.trim()
      : typeof args.cronExpression === "string" && args.cronExpression.trim()
        ? args.cronExpression.trim()
        : defaultCron;

  if (scheduleKind === "cron") {
    const check = validateCronExpression(cronExpression);
    if (!check.ok) {
      return {
        text: JSON.stringify(
          { ok: false, error: check.error ?? "Invalid cron expression" },
          null,
          2,
        ),
        isError: true,
      };
    }
  }

  let enabled = sourceJob ? sourceJob.enabled : true;
  if (args.enabled !== undefined) {
    if (typeof args.enabled !== "boolean") {
      return {
        text: JSON.stringify({ ok: false, error: "`enabled` must be a boolean." }, null, 2),
        isError: true,
      };
    }
    enabled = args.enabled;
  }

  let projectId: string | null = sourceJob?.projectId ?? null;
  const rawProj =
    args.project !== undefined
      ? args.project
      : args.project_id !== undefined
        ? args.project_id
        : args.project_name !== undefined
          ? args.project_name
          : undefined;
  if (rawProj !== undefined) {
    const resolved = resolveScheduledJobProjectArg(rawProj, ctx.getProjects(), (q) =>
      ctx.findProject(q),
    );
    if (!resolved.ok) {
      return { text: JSON.stringify({ ok: false, error: resolved.error }, null, 2), isError: true };
    }
    projectId = resolved.projectId;
  }

  let provider: AgentProvider | null = sourceJob?.provider ?? null;
  if (args.provider !== undefined) {
    const resolved = resolveScheduledJobProviderArg(args.provider);
    if (!resolved.ok) {
      return { text: JSON.stringify({ ok: false, error: resolved.error }, null, 2), isError: true };
    }
    provider = resolved.provider;
  }

  let model: string | null = sourceJob?.model ?? null;
  if (args.model !== undefined) {
    if (args.model === null || args.model === "" || args.model === "default") {
      model = null;
    } else if (typeof args.model !== "string") {
      return {
        text: JSON.stringify({ ok: false, error: "`model` must be a string or null." }, null, 2),
        isError: true,
      };
    } else {
      model = args.model.trim();
    }
  }

  const validatedCreateModel = validateScheduledJobModelForProvider(
    model,
    provider,
    ctx.getProviders(),
  );
  if (!validatedCreateModel.ok) {
    return {
      text: JSON.stringify({ ok: false, error: validatedCreateModel.error }, null, 2),
      isError: true,
    };
  }
  model = validatedCreateModel.model;

  const description =
    args.description === undefined
      ? defaultDesc
      : args.description === null
        ? null
        : typeof args.description === "string"
          ? args.description.trim() || null
          : defaultDesc;

  const res = ctx.upsertScheduledJob({
    name,
    description,
    enabled,
    scheduleKind,
    intervalMinutes,
    cronExpression,
    prompt,
    projectId,
    provider,
    model,
  });

  if (!res.ok || !res.job) {
    return {
      text: JSON.stringify({ ok: false, error: res.error ?? "Failed to create scheduled job" }, null, 2),
      isError: true,
    };
  }

  return {
    text: JSON.stringify(
      {
        ok: true,
        created: true,
        job: formatScheduledJobMcpEntry(res.job, ctx.getProjects(), { includePrompt: true }),
      },
      null,
      2,
    ),
  };
}

export function updateScheduledJobMcpOp(
  args: Record<string, unknown>,
  ctx: ScheduledJobMcpContext,
): MCPToolResult {
  const jobRef =
    typeof args.job_id === "string"
      ? args.job_id.trim()
      : typeof args.jobId === "string"
        ? args.jobId.trim()
        : "";
  if (!jobRef) {
    return {
      text: JSON.stringify({ ok: false, error: "`job_id` is required." }, null, 2),
      isError: true,
    };
  }
  const existing = findScheduledJobByRef(ctx.getJobs(), jobRef);
  if (!existing) {
    return {
      text: JSON.stringify({ ok: false, error: `Scheduled job not found: '${jobRef}'` }, null, 2),
      isError: true,
    };
  }

  let name = existing.name;
  if (args.name !== undefined) {
    if (typeof args.name !== "string" || !args.name.trim()) {
      return {
        text: JSON.stringify({ ok: false, error: "`name` must be a non-empty string." }, null, 2),
        isError: true,
      };
    }
    name = args.name.trim();
  }

  let description = existing.description ?? null;
  if (args.description !== undefined) {
    if (args.description === null || args.description === "") {
      description = null;
    } else if (typeof args.description !== "string") {
      return {
        text: JSON.stringify(
          { ok: false, error: "`description` must be a string or null." },
          null,
          2,
        ),
        isError: true,
      };
    } else {
      description = args.description.trim() || null;
    }
  }

  let enabled = existing.enabled;
  if (args.enabled !== undefined) {
    if (typeof args.enabled !== "boolean") {
      return {
        text: JSON.stringify({ ok: false, error: "`enabled` must be a boolean." }, null, 2),
        isError: true,
      };
    }
    enabled = args.enabled;
  }

  let scheduleKind: ScheduledJobScheduleKind = existing.scheduleKind;
  const rawKind = args.schedule_kind ?? args.scheduleKind;
  if (rawKind !== undefined) {
    if (!isValidScheduleKind(rawKind)) {
      return {
        text: JSON.stringify(
          { ok: false, error: "`schedule_kind` must be 'interval' or 'cron'." },
          null,
          2,
        ),
        isError: true,
      };
    }
    scheduleKind = rawKind;
  }

  let intervalMinutes = existing.intervalMinutes;
  const rawInterval = args.interval_minutes ?? args.intervalMinutes;
  if (rawInterval !== undefined) {
    if (
      typeof rawInterval !== "number" ||
      !Number.isFinite(rawInterval) ||
      Math.round(rawInterval) < MIN_JOB_INTERVAL_MINUTES ||
      Math.round(rawInterval) > MAX_JOB_INTERVAL_MINUTES
    ) {
      return {
        text: JSON.stringify(
          {
            ok: false,
            error: `\`interval_minutes\` must be a number between ${MIN_JOB_INTERVAL_MINUTES} and ${MAX_JOB_INTERVAL_MINUTES}.`,
          },
          null,
          2,
        ),
        isError: true,
      };
    }
    intervalMinutes = Math.round(rawInterval);
  }

  let cronExpression = existing.cronExpression;
  const rawCron = args.cron_expression ?? args.cronExpression;
  if (rawCron !== undefined) {
    if (typeof rawCron !== "string" || !rawCron.trim()) {
      return {
        text: JSON.stringify(
          { ok: false, error: "`cron_expression` must be a non-empty cron string." },
          null,
          2,
        ),
        isError: true,
      };
    }
    cronExpression = rawCron.trim();
  }

  if (scheduleKind === "cron") {
    const check = validateCronExpression(cronExpression);
    if (!check.ok) {
      return {
        text: JSON.stringify(
          { ok: false, error: check.error ?? "Invalid cron expression" },
          null,
          2,
        ),
        isError: true,
      };
    }
  }

  let prompt = existing.prompt;
  if (args.prompt !== undefined) {
    if (typeof args.prompt !== "string" || !args.prompt.trim()) {
      return {
        text: JSON.stringify(
          { ok: false, error: "`prompt` must be a non-empty string." },
          null,
          2,
        ),
        isError: true,
      };
    }
    prompt = args.prompt.trim();
  }

  let projectId: string | null = existing.projectId ?? null;
  const rawProj =
    args.project !== undefined
      ? args.project
      : args.project_id !== undefined
        ? args.project_id
        : args.project_name !== undefined
          ? args.project_name
          : undefined;
  if (rawProj !== undefined) {
    const resolved = resolveScheduledJobProjectArg(rawProj, ctx.getProjects(), (q) =>
      ctx.findProject(q),
    );
    if (!resolved.ok) {
      return { text: JSON.stringify({ ok: false, error: resolved.error }, null, 2), isError: true };
    }
    projectId = resolved.projectId;
  }

  let provider: AgentProvider | null = existing.provider ?? null;
  if (args.provider !== undefined) {
    const resolved = resolveScheduledJobProviderArg(args.provider);
    if (!resolved.ok) {
      return { text: JSON.stringify({ ok: false, error: resolved.error }, null, 2), isError: true };
    }
    provider = resolved.provider;
  }

  let model: string | null = existing.model ?? null;
  if (args.model !== undefined) {
    if (args.model === null || args.model === "" || args.model === "default") {
      model = null;
    } else if (typeof args.model !== "string") {
      return {
        text: JSON.stringify({ ok: false, error: "`model` must be a string or null." }, null, 2),
        isError: true,
      };
    } else {
      model = args.model.trim();
    }
  }

  const validatedUpdateModel = validateScheduledJobModelForProvider(
    model,
    provider,
    ctx.getProviders(),
  );
  if (!validatedUpdateModel.ok) {
    return {
      text: JSON.stringify({ ok: false, error: validatedUpdateModel.error }, null, 2),
      isError: true,
    };
  }
  model = validatedUpdateModel.model;

  const res = ctx.upsertScheduledJob({
    id: existing.id,
    name,
    description,
    enabled,
    scheduleKind,
    intervalMinutes,
    cronExpression,
    prompt,
    projectId,
    provider,
    model,
  });

  if (!res.ok || !res.job) {
    return {
      text: JSON.stringify({ ok: false, error: res.error ?? "Failed to update scheduled job" }, null, 2),
      isError: true,
    };
  }

  return {
    text: JSON.stringify(
      {
        ok: true,
        updated: true,
        job: formatScheduledJobMcpEntry(res.job, ctx.getProjects(), { includePrompt: true }),
      },
      null,
      2,
    ),
  };
}

export function deleteScheduledJobMcpOp(
  args: Record<string, unknown>,
  ctx: ScheduledJobMcpContext,
): MCPToolResult {
  const jobRef =
    typeof args.job_id === "string"
      ? args.job_id.trim()
      : typeof args.jobId === "string"
        ? args.jobId.trim()
        : "";
  if (!jobRef) {
    return {
      text: JSON.stringify({ ok: false, error: "`job_id` is required." }, null, 2),
      isError: true,
    };
  }
  const existing = findScheduledJobByRef(ctx.getJobs(), jobRef);
  if (!existing) {
    return {
      text: JSON.stringify({ ok: false, error: `Scheduled job not found: '${jobRef}'` }, null, 2),
      isError: true,
    };
  }
  const res = ctx.deleteScheduledJob(existing.id);
  return {
    text: JSON.stringify(
      {
        ok: res.ok,
        ...(res.ok ? { deleted_job_id: existing.id, deleted_job_name: existing.name } : {}),
        ...(res.error ? { error: res.error } : {}),
      },
      null,
      2,
    ),
    isError: !res.ok,
  };
}

export function cancelScheduledJobMcpOp(
  args: Record<string, unknown>,
  ctx: ScheduledJobMcpContext,
): MCPToolResult {
  const jobRef =
    typeof args.job_id === "string"
      ? args.job_id.trim()
      : typeof args.jobId === "string"
        ? args.jobId.trim()
        : "";
  if (!jobRef) {
    return {
      text: JSON.stringify({ ok: false, error: "`job_id` is required." }, null, 2),
      isError: true,
    };
  }
  const existing = findScheduledJobByRef(ctx.getJobs(), jobRef);
  if (!existing) {
    return {
      text: JSON.stringify({ ok: false, error: `Scheduled job not found: '${jobRef}'` }, null, 2),
      isError: true,
    };
  }
  const res = ctx.cancelScheduledJob(existing.id);
  const latest = ctx.getJobs().find((j) => j.id === existing.id) ?? existing;
  return {
    text: JSON.stringify(
      {
        ok: res.ok,
        job_id: existing.id,
        job_name: existing.name,
        last_status: latest.lastStatus,
        ...(res.error ? { error: res.error } : {}),
      },
      null,
      2,
    ),
    isError: !res.ok,
  };
}
