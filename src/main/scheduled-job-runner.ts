import {
  computeNextJobRunAt,
  type ScheduledJob,
} from "../shared/inbox.js";

export interface ScheduledJobExecutionOutcome {
  ok: boolean;
  outputSummary?: string | null;
  errorMessage?: string | null;
  cancelled?: boolean;
}

export interface ScheduledJobExecutionHandle {
  cancel: () => void;
  promise: Promise<ScheduledJobExecutionOutcome>;
}

export type ScheduledJobExecutor = (
  job: ScheduledJob,
  context: {
    systemInstructions: string;
    cwd: string;
    timeoutMs: number;
  },
) => ScheduledJobExecutionHandle;

export interface ScheduledJobSchedulerCallbacks {
  getJobs: () => readonly ScheduledJob[];
  resolveJobCwd: (job: ScheduledJob) => string;
  buildSystemInstructions: (job: ScheduledJob) => string;
  executeJob: ScheduledJobExecutor;
  onJobStarted: (jobId: string, startedAtIso: string) => void;
  onJobFinished: (
    jobId: string,
    result: {
      ok: boolean;
      finishedAtIso: string;
      nextRunAt: string | null;
      outputSummary: string | null;
      errorMessage: string | null;
      cancelled: boolean;
    },
  ) => void;
  now?: () => number;
  tickIntervalMs?: number;
  defaultTimeoutMs?: number;
}

const DEFAULT_TICK_INTERVAL_MS = 30_000;
const DEFAULT_JOB_TIMEOUT_MS = 10 * 60 * 1000; // 10 minutes

export function buildScheduledJobSystemInstructions(options: {
  job: ScheduledJob;
  projectName?: string | null;
  preferredLanguage?: "ja" | "en" | "auto";
}): string {
  const { job, projectName, preferredLanguage } = options;
  const langLine =
    preferredLanguage === "en"
      ? "Write inbox item titles, summaries, and your final report in English."
      : preferredLanguage === "ja"
        ? "Inbox 項目のタイトル・要約・最終報告は日本語で記述してください。"
        : "Match the language of the job prompt and source messages.";

  const lines = [
    `You are executing Conductor Scheduled Job "${job.name}" (job_id: ${job.id}).`,
    projectName
      ? `Target project workspace: "${projectName}".`
      : "This job is not bound to a specific repository; run in read/triage mode using your available local tools, CLIs, skills, and MCP servers.",
    "",
    "Generic Inbox MCP Tools (Conductor MCP server):",
    "- `upsert_inbox_item`: Idempotently register or update an actionable inbox item. Always provide a stable, deterministic `source_key` (e.g. message ID, permalink, or `repo#pr`) so repeated runs update rather than duplicate items.",
    "  Fields: `source_key` (required), `source` (required, e.g. Slack / Teams / Outlook / GitHub / Mail), `title` (required), `summary`, `priority` (`high` | `medium` | `low`), `sender`, `channel`, `due_at` (ISO-8601 if known), `source_url`, `suggested_prompt` (concrete worker prompt for 1-click task conversion), `suggested_project`, `tags`.",
    "- `list_inbox_items`: Inspect existing inbox items to avoid redundant work or check items that may now be resolved.",
    "- `update_inbox_item`: Update priority, summary, or mark resolved items as `done`.",
    "",
    "Operational Rules:",
    "- Only register genuinely actionable items (replies needed, approvals, reviews, deadlines, failures). Skip noise and FYI-only messages.",
    "- Never fabricate messages, URLs, or facts; only report items actually verified via tools/CLIs.",
    "- If an external tool/CLI fails due to expired login or missing permission, report the concrete error concisely without attempting to bypass authentication.",
    `- ${langLine}`,
    "- End with a concise summary listing how many items were created/updated and highlighting any high-priority items.",
  ];
  return lines.join("\n");
}

export class ScheduledJobScheduler {
  private readonly callbacks: ScheduledJobSchedulerCallbacks;
  private readonly now: () => number;
  private readonly tickIntervalMs: number;
  private readonly defaultTimeoutMs: number;
  private timer: NodeJS.Timeout | null = null;
  private started = false;
  private readonly runningHandles = new Map<
    string,
    {
      cancel: () => void;
      timeoutTimer: NodeJS.Timeout | null;
      cancelledByUser: boolean;
    }
  >();

  constructor(callbacks: ScheduledJobSchedulerCallbacks) {
    this.callbacks = callbacks;
    this.now = callbacks.now ?? (() => Date.now());
    this.tickIntervalMs = callbacks.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;
    this.defaultTimeoutMs = callbacks.defaultTimeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;
  }

  public start(): void {
    if (this.started) return;
    this.started = true;
    this.timer = setInterval(() => {
      this.tick();
    }, this.tickIntervalMs);
    this.timer.unref?.();
  }

  public stop(): void {
    this.started = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    for (const [jobId, entry] of this.runningHandles.entries()) {
      entry.cancelledByUser = true;
      if (entry.timeoutTimer) {
        clearTimeout(entry.timeoutTimer);
        entry.timeoutTimer = null;
      }
      try {
        entry.cancel();
      } catch {
        // ignore cancel errors during shutdown
      }
      this.runningHandles.delete(jobId);
    }
  }

  public isJobRunning(jobId: string): boolean {
    return this.runningHandles.has(jobId);
  }

  public getRunningJobIds(): string[] {
    return [...this.runningHandles.keys()];
  }

  /**
   * Evaluates all enabled jobs and launches any job whose `nextRunAt` is due (<= now).
   * Returns the list of job IDs triggered during this tick.
   */
  public tick(): string[] {
    const nowMs = this.now();
    const triggered: string[] = [];
    const jobs = this.callbacks.getJobs();

    for (const job of jobs) {
      if (!job.enabled) continue;
      if (this.runningHandles.has(job.id)) continue;
      if (!job.nextRunAt) continue;
      const nextMs = Date.parse(job.nextRunAt);
      if (Number.isNaN(nextMs) || nextMs > nowMs) continue;
      const started = this.triggerJob(job);
      if (started.started) {
        triggered.push(job.id);
      }
    }

    return triggered;
  }

  public runJobNow(job: ScheduledJob): { started: boolean; error?: string } {
    return this.triggerJob(job);
  }

  public cancelJob(jobId: string): boolean {
    const entry = this.runningHandles.get(jobId);
    if (!entry) return false;
    entry.cancelledByUser = true;
    if (entry.timeoutTimer) {
      clearTimeout(entry.timeoutTimer);
      entry.timeoutTimer = null;
    }
    try {
      entry.cancel();
    } catch {
      // ignore cancel errors
    }
    return true;
  }

  private triggerJob(job: ScheduledJob): { started: boolean; error?: string } {
    if (this.runningHandles.has(job.id)) {
      return { started: false, error: "Job is already running" };
    }

    const startedAtIso = new Date(this.now()).toISOString();
    const cwd = this.callbacks.resolveJobCwd(job);
    const systemInstructions = this.callbacks.buildSystemInstructions(job);

    let settled = false;
    let timedOut = false;

    const entry: {
      cancel: () => void;
      timeoutTimer: NodeJS.Timeout | null;
      cancelledByUser: boolean;
    } = {
      cancel: () => {},
      timeoutTimer: null,
      cancelledByUser: false,
    };

    this.runningHandles.set(job.id, entry);
    this.callbacks.onJobStarted(job.id, startedAtIso);

    const finalize = (outcome: ScheduledJobExecutionOutcome) => {
      if (settled) return;
      settled = true;
      if (entry.timeoutTimer) {
        clearTimeout(entry.timeoutTimer);
        entry.timeoutTimer = null;
      }
      this.runningHandles.delete(job.id);

      const finishedAtMs = this.now();
      const finishedAtIso = new Date(finishedAtMs).toISOString();
      const latestJob = this.callbacks.getJobs().find((j) => j.id === job.id) ?? job;
      const nextRunAt = latestJob.enabled
        ? computeNextJobRunAt(latestJob, new Date(finishedAtMs))
        : null;

      const wasCancelled = Boolean(outcome.cancelled || entry.cancelledByUser);
      const effectiveError = timedOut
        ? `Job timed out after ${Math.round(this.defaultTimeoutMs / 1000)}s`
        : wasCancelled
          ? outcome.errorMessage ?? "Cancelled by user"
          : outcome.ok
            ? null
            : outcome.errorMessage ?? "Scheduled job execution failed";

      const trimmedSummary = outcome.outputSummary?.trim()
        ? outcome.outputSummary.trim().slice(0, 1500)
        : null;

      this.callbacks.onJobFinished(job.id, {
        ok: Boolean(outcome.ok && !timedOut && !wasCancelled),
        finishedAtIso,
        nextRunAt,
        outputSummary: trimmedSummary,
        errorMessage: effectiveError,
        cancelled: wasCancelled,
      });
    };

    try {
      const handle = this.callbacks.executeJob(job, {
        systemInstructions,
        cwd,
        timeoutMs: this.defaultTimeoutMs,
      });
      entry.cancel = handle.cancel;

      if (this.defaultTimeoutMs > 0) {
        entry.timeoutTimer = setTimeout(() => {
          timedOut = true;
          try {
            handle.cancel();
          } catch {
            // ignore
          }
          finalize({
            ok: false,
            errorMessage: `Job timed out after ${Math.round(this.defaultTimeoutMs / 1000)}s`,
          });
        }, this.defaultTimeoutMs);
        entry.timeoutTimer.unref?.();
      }

      handle.promise.then(
        (outcome) => finalize(outcome),
        (err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          finalize({ ok: false, errorMessage: msg });
        },
      );
      return { started: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      finalize({ ok: false, errorMessage: msg });
      return { started: false, error: msg };
    }
  }
}
