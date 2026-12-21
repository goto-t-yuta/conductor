import { shell } from "electron";
import { isSafeInboxExternalUrl } from "../../shared/inbox.js";
import type {
  AgentTaskStatus,
  ApplyReviewFixesOptions,
  ConvertInboxItemToTaskOptions,
  InboxFilterCriteria,
  RunTaskReviewOptions,
  ScheduledJobUpsertInput,
  SyncTaskLandStatusOptions,
  TaskStatusUpdateOptions,
  UpdateInboxItemPatch,
  UpsertInboxItemInput,
} from "../../shared/types.js";
import type { ConductorController } from "../conductor-controller.js";
import type { IpcMainHandleLike } from "../project-files.js";

export interface TaskAndInboxIpcContext {
  getController: () => ConductorController | null;
}

export function registerTaskAndInboxIpcHandlers(
  ipcMain: IpcMainHandleLike,
  ctx: TaskAndInboxIpcContext,
): void {
  const { getController } = ctx;

  ipcMain.handle(
    "conductor:updateTaskStatus",
    (_e, taskId: string, status: AgentTaskStatus, options?: TaskStatusUpdateOptions) => {
      const controller = getController();
      return controller?.isRemoteTailnetActive()
        ? controller.getTailnetManager().updateTaskStatus(taskId, status, options)
        : controller?.updateTaskStatus(taskId, status, options) ?? {
            ok: false,
            error: "Controller not initialized",
          };
    },
  );
  ipcMain.handle("conductor:stopTaskWorker", (_e, taskId: string) => {
    const controller = getController();
    return controller?.isRemoteTailnetActive()
      ? controller.getTailnetManager().stopTaskWorker(taskId)
      : controller?.stopTaskWorker(taskId);
  });
  ipcMain.handle("conductor:deleteTask", (_e, taskId: string) => {
    const controller = getController();
    return controller?.isRemoteTailnetActive()
      ? controller.getTailnetManager().deleteTask(taskId)
      : controller?.deleteTask(taskId);
  });
  ipcMain.handle("conductor:getTaskDetail", async (_e, taskId: string) => {
    const controller = getController();
    if (!controller) return null;
    if (controller.isRemoteTailnetActive()) {
      const detail = await controller.getTailnetManager().getTaskDetail(taskId);
      return detail.task ?? null;
    }
    return controller.getTaskDetailAsync(taskId);
  });
  ipcMain.handle("conductor:getTaskGitStatus", async (_e, taskId: string) => {
    const controller = getController();
    if (controller?.isRemoteTailnetActive()) {
      const detail = await controller.getTailnetManager().getTaskDetail(taskId);
      return detail.gitStatus;
    }
    return (await controller?.getTaskGitStatusAsync(taskId)) ?? null;
  });
  ipcMain.handle("conductor:getTaskWorktreeStatus", async (_e, taskId: string) => {
    const controller = getController();
    if (controller?.isRemoteTailnetActive()) {
      const detail = await controller.getTailnetManager().getTaskDetail(taskId);
      return detail.worktreeStatus;
    }
    return (await controller?.getTaskWorktreeStatusAsync(taskId)) ?? null;
  });
  ipcMain.handle(
    "conductor:landTask",
    (_e, taskId: string, options?: { createPr?: boolean; overrideReviewBlocker?: boolean }) => {
      const controller = getController();
      return controller?.isRemoteTailnetActive()
        ? controller.getTailnetManager().landTask(taskId, options)
        : controller?.landTask(taskId, options) ?? {
            ok: false,
            mode: "feature-branch",
            action: "error",
            message: "Controller not initialized",
          };
    },
  );
  ipcMain.handle(
    "conductor:runTaskReview",
    (_e, taskId: string, options?: RunTaskReviewOptions) =>
      getController()?.runTaskReview(taskId, options) ?? {
        ok: false,
        error: "Controller not initialized",
      },
  );
  ipcMain.handle("conductor:cancelTaskReview", (_e, taskId: string) =>
    getController()?.cancelTaskReview(taskId) ?? {
      ok: false,
      error: "Controller not initialized",
    },
  );
  ipcMain.handle("conductor:getTaskReviewDetail", (_e, taskId: string, round?: number) =>
    getController()?.getTaskReviewDetail(taskId, round) ?? null,
  );
  ipcMain.handle(
    "conductor:applyReviewFixes",
    (_e, taskId: string, options?: ApplyReviewFixesOptions) =>
      getController()?.applyReviewFixes(taskId, options) ?? {
        ok: false,
        error: "Controller not initialized",
      },
  );
  ipcMain.handle(
    "conductor:dismissReviewFinding",
    (_e, taskId: string, findingId: string, reason?: string) =>
      getController()?.dismissReviewFinding(taskId, findingId, reason) ?? {
        ok: false,
        error: "Controller not initialized",
      },
  );
  ipcMain.handle(
    "conductor:syncTaskLandStatus",
    (_e, taskId: string, options?: SyncTaskLandStatusOptions) => {
      const controller = getController();
      return controller?.isRemoteTailnetActive()
        ? controller.getTailnetManager().syncTaskLandStatus(taskId, options)
        : controller?.syncTaskLandStatus(taskId, options) ?? {
            ok: false,
            updated: false,
            reason: "error",
            message: "Controller not initialized",
          };
    },
  );
  ipcMain.handle("conductor:resolveTaskConflictWithAI", (_e, taskId: string) =>
    getController()?.resolveTaskConflictWithAI(taskId) ?? {
      ok: false,
      error: "Controller not initialized",
    },
  );
  ipcMain.handle("conductor:cleanupTaskWorktree", (_e, taskId: string) =>
    getController()?.cleanupTaskWorktree(taskId) ?? {
      ok: false,
      error: "Controller not initialized",
    },
  );
  ipcMain.handle("conductor:getSubagentDetail", (_e, taskId: string, subagentId: string) => {
    const controller = getController();
    return controller?.isRemoteTailnetActive()
      ? controller.getTailnetManager().getSubagentDetail(taskId, subagentId)
      : controller?.getSubagentDetail(taskId, subagentId) ?? null;
  });
  ipcMain.handle(
    "conductor:cancelSubagent",
    (_e, taskId: string, subagentId: string, reason?: string) =>
      getController()?.cancelSubagent(taskId, subagentId, reason) ?? {
        ok: false,
        error: "Controller not initialized",
      },
  );

  // Generic Inbox & Scheduled Agent Jobs IPC
  ipcMain.handle("conductor:openExternalUrl", async (_e, url: string) => {
    const trimmed = typeof url === "string" ? url.trim() : "";
    if (!isSafeInboxExternalUrl(trimmed)) {
      return { ok: false, error: "Unsupported or unsafe URL scheme" };
    }
    try {
      await shell.openExternal(trimmed);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
  ipcMain.handle("conductor:listInboxItems", (_e, filter?: InboxFilterCriteria) =>
    getController()?.listInboxItems(filter) ?? [],
  );
  ipcMain.handle("conductor:upsertInboxItem", (_e, input: UpsertInboxItemInput) =>
    getController()?.upsertInboxItem(input) ?? {
      ok: false,
      created: false,
      updated: false,
      error: "Controller not initialized",
    },
  );
  ipcMain.handle(
    "conductor:updateInboxItem",
    (_e, itemId: string, patch: UpdateInboxItemPatch) =>
      getController()?.updateInboxItem(itemId, patch) ?? {
        ok: false,
        created: false,
        updated: false,
        error: "Controller not initialized",
      },
  );
  ipcMain.handle("conductor:deleteInboxItem", (_e, itemId: string) =>
    getController()?.deleteInboxItem(itemId) ?? {
      ok: false,
      error: "Controller not initialized",
    },
  );
  ipcMain.handle(
    "conductor:convertInboxItemToTask",
    (_e, itemId: string, options?: ConvertInboxItemToTaskOptions) =>
      getController()?.convertInboxItemToTask(itemId, options) ?? {
        ok: false,
        error: "Controller not initialized",
      },
  );
  ipcMain.handle("conductor:listScheduledJobs", () => getController()?.listScheduledJobs() ?? []);
  ipcMain.handle("conductor:upsertScheduledJob", (_e, input: ScheduledJobUpsertInput) =>
    getController()?.upsertScheduledJob(input) ?? {
      ok: false,
      error: "Controller not initialized",
    },
  );
  ipcMain.handle("conductor:deleteScheduledJob", (_e, jobId: string) =>
    getController()?.deleteScheduledJob(jobId) ?? {
      ok: false,
      error: "Controller not initialized",
    },
  );
  ipcMain.handle("conductor:toggleScheduledJob", (_e, jobId: string, enabled: boolean) =>
    getController()?.toggleScheduledJob(jobId, Boolean(enabled)) ?? {
      ok: false,
      error: "Controller not initialized",
    },
  );
  ipcMain.handle("conductor:runScheduledJobNow", (_e, jobId: string) =>
    getController()?.runScheduledJobNow(jobId) ?? {
      ok: false,
      error: "Controller not initialized",
    },
  );
  ipcMain.handle("conductor:cancelScheduledJob", (_e, jobId: string) =>
    getController()?.cancelScheduledJob(jobId) ?? {
      ok: false,
      error: "Controller not initialized",
    },
  );
}
