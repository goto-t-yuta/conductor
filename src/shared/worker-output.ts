import type { AgentTask, WorkerProgressEntry } from "./types.js";

export const MAX_PERSISTED_PROGRESS_MESSAGES = 50;
export const MAX_PROGRESS_MESSAGE_CHARS = 4_000;

export interface FinalizedWorkerOutput {
  /** Authoritative final completion report (clean; never concatenated with earlier progress). */
  finalReport: string;
  /** Intermediate progress messages emitted before subsequent turns/tool calls (chronological). */
  progressMessages: WorkerProgressEntry[];
}

function clampProgressText(text: string, maxChars = MAX_PROGRESS_MESSAGE_CHARS): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars)}…`;
}

/**
 * Tracks a single worker turn's text output and separates intermediate progress/commentary
 * segments (emitted before tool calls or subsequent assistant steps) from the final report.
 */
export class WorkerOutputCollector {
  private activeSegment = "";
  private progressEntries: WorkerProgressEntry[] = [];
  private seq = 0;

  constructor(initialProgress?: readonly WorkerProgressEntry[]) {
    if (Array.isArray(initialProgress) && initialProgress.length > 0) {
      this.progressEntries = initialProgress.map((entry) => ({ ...entry }));
    }
  }

  /** Appends a streaming text delta to the currently active model turn. */
  public appendDelta(delta: string): string {
    if (!delta) return this.activeSegment;
    this.activeSegment += delta;
    return this.activeSegment;
  }

  /** Replaces the currently active turn's text (e.g. Codex `item/completed` `agentMessage`). */
  public replaceActiveText(text: string): string {
    this.activeSegment = text;
    return this.activeSegment;
  }

  /** Returns the currently active model turn's live streaming text. */
  public getActiveText(): string {
    return this.activeSegment;
  }

  /** Returns a shallow snapshot of accumulated intermediate progress entries. */
  public getProgressMessages(): WorkerProgressEntry[] {
    return this.progressEntries.map((entry) => ({ ...entry }));
  }

  /**
   * Seals the current active text segment as an intermediate progress entry
   * (called when a tool call starts or a new assistant turn/step begins).
   * Returns the newly created entry, or `null` if the active segment was blank.
   */
  public sealCurrentAsProgress(
    timestamp: string = new Date().toISOString(),
    idFactory?: () => string,
  ): WorkerProgressEntry | null {
    const trimmed = this.activeSegment.trim();
    this.activeSegment = "";
    if (!trimmed) {
      return null;
    }
    this.seq += 1;
    const entry: WorkerProgressEntry = {
      id: idFactory ? idFactory() : `prog-${Date.now()}-${this.seq}`,
      text: clampProgressText(trimmed),
      timestamp,
    };
    this.progressEntries.push(entry);
    if (this.progressEntries.length > MAX_PERSISTED_PROGRESS_MESSAGES) {
      this.progressEntries = this.progressEntries.slice(-MAX_PERSISTED_PROGRESS_MESSAGES);
    }
    return entry;
  }

  /**
   * Finalizes worker output at turn completion, strictly separating intermediate
   * progress messages from the final report.
   */
  public finalize(options: {
    ok: boolean;
    interrupted?: boolean;
    allowPromoteLastProgress?: boolean;
    explicitFinalText?: string | null;
    explicitProgressMessages?: readonly string[];
    timestamp?: string;
    idFactory?: () => string;
  }): FinalizedWorkerOutput {
    const now = options.timestamp ?? new Date().toISOString();
    const progress = this.progressEntries.map((entry) => ({ ...entry }));

    // If the runner supplied explicit progress messages (e.g., from stream-json parser)
    // and our local collector missed them (e.g., non-streamed path), adopt them.
    if (
      progress.length === 0 &&
      Array.isArray(options.explicitProgressMessages) &&
      options.explicitProgressMessages.length > 0
    ) {
      for (const rawMsg of options.explicitProgressMessages) {
        const trimmed = rawMsg.trim();
        if (!trimmed) continue;
        this.seq += 1;
        progress.push({
          id: options.idFactory ? options.idFactory() : `prog-${Date.now()}-${this.seq}`,
          text: clampProgressText(trimmed),
          timestamp: now,
        });
      }
    }

    const activeTrimmed = this.activeSegment.trim();
    const explicitRaw =
      typeof options.explicitFinalText === "string" ? options.explicitFinalText : "";
    const explicitTrimmed = explicitRaw.trim();
    const allowPromote = options.allowPromoteLastProgress ?? (options.ok && !options.interrupted);

    let finalReport = "";

    if (activeTrimmed) {
      if (!explicitTrimmed) {
        finalReport = activeTrimmed;
      } else if (
        progress.length > 0 &&
        explicitTrimmed !== activeTrimmed &&
        explicitTrimmed.startsWith(progress[0]!.text) &&
        explicitTrimmed.endsWith(activeTrimmed)
      ) {
        // Guard against legacy/mock runners that concatenated progress + finalText
        finalReport = activeTrimmed;
      } else {
        finalReport = explicitTrimmed;
      }
    } else if (explicitTrimmed) {
      if (progress.length >= 2) {
        const lastProg = progress[progress.length - 1]!.text;
        const firstProg = progress[0]!.text;
        if (
          explicitTrimmed !== lastProg &&
          explicitTrimmed.startsWith(firstProg) &&
          explicitTrimmed.endsWith(lastProg)
        ) {
          finalReport = lastProg;
        } else {
          finalReport = explicitTrimmed;
        }
      } else {
        finalReport = explicitTrimmed;
      }
    } else if (allowPromote && progress.length > 0) {
      // Worker completed cleanly right after a trailing tool call (e.g. update_steps)
      // with no extra text afterward: promote the last message to finalReport.
      const promoted = progress.pop()!;
      finalReport = promoted.text;
    }

    // Deduplicate: if the trailing progress entry is identical to finalReport, drop the duplicate
    if (finalReport && progress.length > 0) {
      const last = progress[progress.length - 1]!;
      if (last.text.trim() === finalReport.trim()) {
        progress.pop();
      }
    }

    this.activeSegment = "";
    this.progressEntries = progress.slice(-MAX_PERSISTED_PROGRESS_MESSAGES);

    return {
      finalReport,
      progressMessages: this.progressEntries.map((entry) => ({ ...entry })),
    };
  }
}

export function getTaskProgressMessages(
  task: Pick<AgentTask, "progressMessages">,
): WorkerProgressEntry[] {
  if (!Array.isArray(task.progressMessages)) return [];
  return task.progressMessages.filter(
    (entry): entry is WorkerProgressEntry =>
      Boolean(entry && typeof entry.text === "string" && entry.text.trim().length > 0),
  );
}

/**
 * Resolves the authoritative final report for a non-running task.
 * - While `status === "running"`, returns `""` (output is still in progress).
 * - If `finalReport` is explicitly a string, returns it.
 * - If `finalReport === null` (explicitly finalized without a final report, e.g. failed mid-work),
 *   returns `""`.
 * - For legacy persisted tasks where `finalReport === undefined`, falls back to `latestOutput`.
 */
export function resolveTaskFinalReport(
  task: Pick<AgentTask, "status" | "latestOutput" | "finalReport">,
): string {
  if (task.status === "running") return "";
  if (typeof task.finalReport === "string") {
    return task.finalReport;
  }
  if (task.finalReport === null) {
    return "";
  }
  return typeof task.latestOutput === "string" ? task.latestOutput : "";
}

/**
 * Resolves the currently active live streaming text while a task is running.
 */
export function resolveTaskLiveProgressText(
  task: Pick<AgentTask, "status" | "latestOutput">,
): string {
  if (task.status !== "running") return "";
  return typeof task.latestOutput === "string" ? task.latestOutput : "";
}

/**
 * Sanitizes `progressMessages` for persistence or lightweight remote snapshots.
 */
export function sanitizeProgressMessages(
  entries: readonly WorkerProgressEntry[] | undefined,
  maxItems = MAX_PERSISTED_PROGRESS_MESSAGES,
  maxCharsPerItem = MAX_PROGRESS_MESSAGE_CHARS,
): WorkerProgressEntry[] | undefined {
  if (!Array.isArray(entries)) return undefined;
  const cleaned: WorkerProgressEntry[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry.text !== "string") continue;
    const trimmed = entry.text.trim();
    if (!trimmed) continue;
    cleaned.push({
      id: typeof entry.id === "string" && entry.id ? entry.id : `prog-${cleaned.length + 1}`,
      text: clampProgressText(trimmed, maxCharsPerItem),
      timestamp: typeof entry.timestamp === "string" ? entry.timestamp : "",
    });
  }
  return cleaned.slice(-maxItems);
}
