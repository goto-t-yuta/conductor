import { useCallback, useEffect, useRef, useState } from "react";
import type {
  IntegrationMode,
  TaskLandStatus,
  TaskWorktreeStatus,
} from "../../../shared/types.js";

export const GIT_REFRESH_DEBOUNCE_MS = 250;

export interface UseTaskGitInspectorOptions {
  taskId: string;
  taskUpdatedAt: string;
  taskLandStatus?: TaskLandStatus;
  projectGitBranch?: string | null;
  projectIntegrationMode?: IntegrationMode | null;
  defaultIntegrationMode: IntegrationMode;
}

export interface UseTaskGitInspectorResult {
  gitStatus: string | null;
  worktreeStatus: TaskWorktreeStatus | null;
  isRefreshingGit: boolean;
  refreshGitInfo: () => Promise<void>;
}

/**
 * Coordinates git & worktree status IPC refreshes for TaskInspectorModal:
 * - Immediate execution on initial open or when switching to a different taskId.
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
}: UseTaskGitInspectorOptions): UseTaskGitInspectorResult {
  const [gitStatus, setGitStatus] = useState<string | null>(null);
  const [worktreeStatus, setWorktreeStatus] = useState<TaskWorktreeStatus | null>(null);
  const [isRefreshingGit, setIsRefreshingGit] = useState(false);

  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const inFlightRef = useRef(false);
  const pendingRerunRef = useRef(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastLoadedTaskIdRef = useRef<string | null>(null);
  const activeTaskIdRef = useRef(taskId);
  activeTaskIdRef.current = taskId;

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
    async (targetTaskId: string, force: boolean): Promise<void> => {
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
        const [status, wt] = await Promise.all([
          window.conductor.getTaskGitStatus(targetTaskId),
          window.conductor.getTaskWorktreeStatus(targetTaskId),
        ]);
        if (!mountedRef.current || requestSeqRef.current !== reqSeq) {
          return;
        }
        setGitStatus(status);
        setWorktreeStatus(wt);
      } finally {
        if (requestSeqRef.current === reqSeq) {
          inFlightRef.current = false;
          if (pendingRerunRef.current && mountedRef.current) {
            pendingRerunRef.current = false;
            void runGitFetch(activeTaskIdRef.current, false);
          } else if (mountedRef.current) {
            setIsRefreshingGit(false);
          }
        }
      }
    },
    [clearDebounceTimer],
  );

  const refreshGitInfo = useCallback(async () => {
    await runGitFetch(taskId, true);
  }, [runGitFetch, taskId]);

  useEffect(() => {
    const isInitialOrTaskSwitch = lastLoadedTaskIdRef.current !== taskId;
    if (isInitialOrTaskSwitch) {
      const hadPreviousTask = lastLoadedTaskIdRef.current !== null;
      lastLoadedTaskIdRef.current = taskId;
      clearDebounceTimer();
      pendingRerunRef.current = false;
      if (hadPreviousTask) {
        setGitStatus(null);
        setWorktreeStatus(null);
      }
      void runGitFetch(taskId, true);
      return;
    }

    clearDebounceTimer();
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      void runGitFetch(taskId, false);
    }, GIT_REFRESH_DEBOUNCE_MS);

    return () => {
      clearDebounceTimer();
    };
  }, [
    taskId,
    taskUpdatedAt,
    taskLandStatus,
    projectGitBranch,
    projectIntegrationMode,
    defaultIntegrationMode,
    clearDebounceTimer,
    runGitFetch,
  ]);

  return {
    gitStatus,
    worktreeStatus,
    isRefreshingGit,
    refreshGitInfo,
  };
}
