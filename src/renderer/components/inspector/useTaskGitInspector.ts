import { useCallback, useEffect, useRef, useState } from "react";
import type {
  IntegrationMode,
  TaskLandStatus,
  TaskWorktreeStatus,
} from "../../../shared/types.js";

export const GIT_REFRESH_DEBOUNCE_MS = 250;
export const TASK_GIT_INSPECTOR_CACHE_TTL_MS = 15_000;
const MAX_TASK_GIT_INSPECTOR_CACHE_ENTRIES = 50;

interface CachedTaskGitInspection {
  cacheKey: string;
  gitStatus: string | null;
  worktreeStatus: TaskWorktreeStatus | null;
  fetchedAt: number;
}

const taskGitInspectorCache = new Map<string, CachedTaskGitInspection>();

function buildTaskGitCacheKey(options: {
  taskId: string;
  taskUpdatedAt: string;
  taskLandStatus?: TaskLandStatus;
  projectGitBranch?: string | null;
  projectIntegrationMode?: IntegrationMode | null;
  defaultIntegrationMode: IntegrationMode;
  hasActiveWorktree?: boolean;
}): string {
  return [
    options.taskId,
    options.taskUpdatedAt,
    options.taskLandStatus ?? "",
    options.projectGitBranch ?? "",
    options.projectIntegrationMode ?? "",
    options.defaultIntegrationMode,
    options.hasActiveWorktree ? "wt" : "no-wt",
  ].join("|");
}

function getFreshCachedGitInspection(
  taskId: string,
  cacheKey: string,
): CachedTaskGitInspection | null {
  const entry = taskGitInspectorCache.get(taskId);
  if (!entry) return null;
  if (entry.cacheKey !== cacheKey) return null;
  if (Date.now() - entry.fetchedAt > TASK_GIT_INSPECTOR_CACHE_TTL_MS) return null;
  return entry;
}

function setCachedGitInspection(
  taskId: string,
  cacheKey: string,
  gitStatus: string | null,
  worktreeStatus: TaskWorktreeStatus | null,
): void {
  if (taskGitInspectorCache.has(taskId)) {
    taskGitInspectorCache.delete(taskId);
  }
  taskGitInspectorCache.set(taskId, {
    cacheKey,
    gitStatus,
    worktreeStatus,
    fetchedAt: Date.now(),
  });
  if (taskGitInspectorCache.size > MAX_TASK_GIT_INSPECTOR_CACHE_ENTRIES) {
    const oldestKey = taskGitInspectorCache.keys().next().value;
    if (oldestKey !== undefined) {
      taskGitInspectorCache.delete(oldestKey);
    }
  }
}

export function clearTaskGitInspectorCache(): void {
  taskGitInspectorCache.clear();
}

export interface UseTaskGitInspectorOptions {
  taskId: string;
  taskUpdatedAt: string;
  taskLandStatus?: TaskLandStatus;
  projectGitBranch?: string | null;
  projectIntegrationMode?: IntegrationMode | null;
  defaultIntegrationMode: IntegrationMode;
  hasActiveWorktree?: boolean;
}

export interface UseTaskGitInspectorResult {
  gitStatus: string | null;
  worktreeStatus: TaskWorktreeStatus | null;
  isRefreshingGit: boolean;
  refreshGitInfo: () => Promise<void>;
}

/**
 * Coordinates git & worktree status IPC refreshes for TaskInspectorModal:
 * - Serves fresh cached git/worktree info synchronously on reopen (zero layout jump / IPC wait).
 * - Skips redundant `getTaskGitStatus` IPC when an active worktree already returns `diffSummary`.
 * - Debounced (250ms) execution on subsequent task/project updates.
 * - In-flight deduplication: coalesces background updates arriving during an active IPC
 *   into a single trailing refresh.
 * - Stale response discard: monotonically increasing request sequence ensures out-of-order
 *   or post-unmount responses never overwrite newer state.
 */
export function useTaskGitInspector({
  taskId,
  taskUpdatedAt,
  taskLandStatus,
  projectGitBranch,
  projectIntegrationMode,
  defaultIntegrationMode,
  hasActiveWorktree = false,
}: UseTaskGitInspectorOptions): UseTaskGitInspectorResult {
  const cacheKey = buildTaskGitCacheKey({
    taskId,
    taskUpdatedAt,
    taskLandStatus,
    projectGitBranch,
    projectIntegrationMode,
    defaultIntegrationMode,
    hasActiveWorktree,
  });

  const initialCached = getFreshCachedGitInspection(taskId, cacheKey);
  const [gitStatus, setGitStatus] = useState<string | null>(initialCached?.gitStatus ?? null);
  const [worktreeStatus, setWorktreeStatus] = useState<TaskWorktreeStatus | null>(
    initialCached?.worktreeStatus ?? null,
  );
  const [isRefreshingGit, setIsRefreshingGit] = useState(false);

  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const inFlightRef = useRef(false);
  const pendingRerunRef = useRef(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastLoadedTaskIdRef = useRef<string | null>(null);
  const activeTaskIdRef = useRef(taskId);
  const activeCacheKeyRef = useRef(cacheKey);
  const activeHasWorktreeRef = useRef(hasActiveWorktree);
  activeTaskIdRef.current = taskId;
  activeCacheKeyRef.current = cacheKey;
  activeHasWorktreeRef.current = hasActiveWorktree;

  const clearDebounceTimer = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearDebounceTimer();
      requestSeqRef.current += 1;
      inFlightRef.current = false;
      pendingRerunRef.current = false;
    };
  }, [clearDebounceTimer]);

  const runGitFetch = useCallback(
    async (
      targetTaskId: string,
      targetCacheKey: string,
      targetHasWorktree: boolean,
      force: boolean,
    ): Promise<void> => {
      if (typeof window === "undefined" || !window.conductor) return;

      if (!force && inFlightRef.current) {
        pendingRerunRef.current = true;
        return;
      }

      clearDebounceTimer();
      pendingRerunRef.current = false;
      inFlightRef.current = true;
      const reqSeq = ++requestSeqRef.current;

      if (mountedRef.current) {
        setIsRefreshingGit(true);
      }

      try {
        let status: string | null = null;
        let wt: TaskWorktreeStatus | null = null;

        if (targetHasWorktree) {
          // Active worktree tasks display `worktreeStatus.diffSummary` and hide `gitStatus`
          // whenever `diffSummary` is non-empty. Fetch worktree status first and only fall
          // back to `getTaskGitStatus` when `diffSummary` is absent.
          wt = await window.conductor.getTaskWorktreeStatus(targetTaskId);
          if (!mountedRef.current || requestSeqRef.current !== reqSeq) {
            return;
          }
          if (!wt?.diffSummary) {
            status = await window.conductor.getTaskGitStatus(targetTaskId);
          }
        } else {
          const [fetchedStatus, fetchedWt] = await Promise.all([
            window.conductor.getTaskGitStatus(targetTaskId),
            window.conductor.getTaskWorktreeStatus(targetTaskId),
          ]);
          status = fetchedStatus;
          wt = fetchedWt;
        }

        if (!mountedRef.current || requestSeqRef.current !== reqSeq) {
          return;
        }
        setCachedGitInspection(targetTaskId, targetCacheKey, status, wt);
        setGitStatus(status);
        setWorktreeStatus(wt);
      } finally {
        if (requestSeqRef.current === reqSeq) {
          inFlightRef.current = false;
          if (pendingRerunRef.current && mountedRef.current) {
            pendingRerunRef.current = false;
            void runGitFetch(
              activeTaskIdRef.current,
              activeCacheKeyRef.current,
              activeHasWorktreeRef.current,
              false,
            );
          } else if (mountedRef.current) {
            setIsRefreshingGit(false);
          }
        }
      }
    },
    [clearDebounceTimer],
  );

  const refreshGitInfo = useCallback(async () => {
    await runGitFetch(taskId, cacheKey, hasActiveWorktree, true);
  }, [runGitFetch, taskId, cacheKey, hasActiveWorktree]);

  useEffect(() => {
    const isInitialOrTaskSwitch = lastLoadedTaskIdRef.current !== taskId;
    if (isInitialOrTaskSwitch) {
      const hadPreviousTask = lastLoadedTaskIdRef.current !== null;
      lastLoadedTaskIdRef.current = taskId;
      clearDebounceTimer();
      pendingRerunRef.current = false;

      const freshCached = getFreshCachedGitInspection(taskId, cacheKey);
      if (freshCached) {
        setGitStatus(freshCached.gitStatus);
        setWorktreeStatus(freshCached.worktreeStatus);
        setIsRefreshingGit(false);
        return;
      }

      if (hadPreviousTask) {
        setGitStatus(null);
        setWorktreeStatus(null);
      }
      void runGitFetch(taskId, cacheKey, hasActiveWorktree, true);
      return;
    }

    clearDebounceTimer();
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      void runGitFetch(taskId, cacheKey, hasActiveWorktree, false);
    }, GIT_REFRESH_DEBOUNCE_MS);

    return () => {
      clearDebounceTimer();
    };
  }, [taskId, cacheKey, hasActiveWorktree, clearDebounceTimer, runGitFetch]);

  return {
    gitStatus,
    worktreeStatus,
    isRefreshingGit,
    refreshGitInfo,
  };
}
