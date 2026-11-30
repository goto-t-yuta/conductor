import path from "node:path";
import { normalizeGitRelPath, pathsOverlap } from "../git-worktree.js";

export interface PathLeaseRecord {
  subagentId: string;
  label: string;
  paths: string[];
}

export interface PathLeaseConflict {
  requestedPath: string;
  existingPath: string;
  ownerSubagentId: string;
  ownerLabel: string;
}

export interface PathLeaseAcquireResult {
  ok: boolean;
  leasedPaths: string[];
  conflicts: PathLeaseConflict[];
  error?: string;
}

export function normalizeOwnedPath(rawPath: string): string | null {
  if (typeof rawPath !== "string") return null;
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  // Disallow absolute paths or parent traversal
  if (path.isAbsolute(trimmed) || /^[a-zA-Z]:[\\/]/.test(trimmed)) {
    return null;
  }
  const normalized = normalizeGitRelPath(trimmed);
  if (!normalized || normalized === "." || normalized === "..") return null;
  const segments = normalized.split("/");
  if (segments.some((seg) => seg === ".." || seg === "")) {
    return null;
  }
  return normalized;
}

/**
 * Returns true if `changedFile` is equal to `ownedPath` or nested inside `ownedPath`.
 * Unlike symmetric `pathsOverlap`, a changed file `"src"` is NOT covered by ownedPath `"src/a.ts"`.
 */
export function isPathCoveredByOwned(
  changedFile: string,
  ownedPath: string,
  caseInsensitive = false,
): boolean {
  const normChanged = normalizeGitRelPath(changedFile);
  const normOwned = normalizeGitRelPath(ownedPath);
  if (!normChanged || !normOwned) return false;
  const c = caseInsensitive ? normChanged.toLowerCase() : normChanged;
  const o = caseInsensitive ? normOwned.toLowerCase() : normOwned;
  return c === o || c.startsWith(`${o}/`);
}

/**
 * Tracks exclusive file/directory path leases for active/queued subagents sharing
 * the same parent Git worktree, preventing concurrent write collisions.
 */
export class PathLeaseRegistry {
  private readonly leasesByTask = new Map<string, Map<string, PathLeaseRecord>>();
  private readonly caseInsensitive: boolean;

  constructor(options?: { caseInsensitive?: boolean }) {
    this.caseInsensitive =
      options?.caseInsensitive ??
      (process.platform === "darwin" || process.platform === "win32");
  }

  public acquire(
    taskId: string,
    subagentId: string,
    ownedPaths: readonly string[],
    options?: { readOnly?: boolean; label?: string },
  ): PathLeaseAcquireResult {
    const readOnly = Boolean(options?.readOnly);
    const label = options?.label?.trim() || subagentId;

    if (readOnly) {
      return {
        ok: true,
        leasedPaths: [],
        conflicts: [],
      };
    }

    const normalizedPaths: string[] = [];
    const seen = new Set<string>();
    for (const raw of ownedPaths) {
      const norm = normalizeOwnedPath(raw);
      if (!norm) {
        return {
          ok: false,
          leasedPaths: [],
          conflicts: [],
          error: `Invalid owned_path "${raw}". Owned paths must be relative paths inside the workspace without ".." traversal.`,
        };
      }
      const key = this.caseInsensitive ? norm.toLowerCase() : norm;
      if (!seen.has(key)) {
        seen.add(key);
        normalizedPaths.push(norm);
      }
    }

    if (normalizedPaths.length === 0) {
      return {
        ok: false,
        leasedPaths: [],
        conflicts: [],
        error:
          "Writable subagents in shared workspace mode must declare at least one owned_paths entry (or set read_only: true).",
      };
    }

    const taskLeases = this.leasesByTask.get(taskId);
    const conflicts: PathLeaseConflict[] = [];

    if (taskLeases) {
      for (const [ownerId, record] of taskLeases.entries()) {
        if (ownerId === subagentId) continue;
        for (const reqPath of normalizedPaths) {
          for (const existingPath of record.paths) {
            if (pathsOverlap(reqPath, existingPath, this.caseInsensitive)) {
              conflicts.push({
                requestedPath: reqPath,
                existingPath,
                ownerSubagentId: record.subagentId,
                ownerLabel: record.label,
              });
            }
          }
        }
      }
    }

    if (conflicts.length > 0) {
      const summary = conflicts
        .slice(0, 4)
        .map(
          (c) =>
            `"${c.requestedPath}" overlaps with "${c.existingPath}" (owned by ${c.ownerLabel}/${c.ownerSubagentId})`,
        )
        .join("; ");
      return {
        ok: false,
        leasedPaths: [],
        conflicts,
        error: `Path lease conflict in shared worktree: ${summary}`,
      };
    }

    let nextTaskLeases = taskLeases;
    if (!nextTaskLeases) {
      nextTaskLeases = new Map<string, PathLeaseRecord>();
      this.leasesByTask.set(taskId, nextTaskLeases);
    }
    nextTaskLeases.set(subagentId, {
      subagentId,
      label,
      paths: normalizedPaths,
    });

    return {
      ok: true,
      leasedPaths: normalizedPaths,
      conflicts: [],
    };
  }

  public release(taskId: string, subagentId: string): void {
    const taskLeases = this.leasesByTask.get(taskId);
    if (!taskLeases) return;
    taskLeases.delete(subagentId);
    if (taskLeases.size === 0) {
      this.leasesByTask.delete(taskId);
    }
  }

  public releaseAllForTask(taskId: string): void {
    this.leasesByTask.delete(taskId);
  }

  public getActiveLeases(taskId: string): PathLeaseRecord[] {
    const taskLeases = this.leasesByTask.get(taskId);
    if (!taskLeases) return [];
    return [...taskLeases.values()].map((rec) => ({
      subagentId: rec.subagentId,
      label: rec.label,
      paths: [...rec.paths],
    }));
  }

  /**
   * Checks which changed files fell outside the subagent's declared `ownedPaths`.
   * For `readOnly` subagents, any modified file is flagged as a violation.
   */
  public findViolations(
    ownedPaths: readonly string[],
    changedFiles: readonly string[],
    options?: { readOnly?: boolean },
  ): string[] {
    const violations: string[] = [];
    for (const rawFile of changedFiles) {
      const normFile = normalizeGitRelPath(rawFile);
      if (!normFile) continue;
      if (options?.readOnly) {
        violations.push(normFile);
        continue;
      }
      const covered = ownedPaths.some((owned) =>
        isPathCoveredByOwned(normFile, owned, this.caseInsensitive),
      );
      if (!covered) {
        violations.push(normFile);
      }
    }
    return violations;
  }
}
