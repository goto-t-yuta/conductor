import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserManager } from "../src/main/browser-manager.js";
import type { CodexAppServerClient } from "../src/main/codex-client.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import type { MCPToolResult } from "../src/main/local-mcp-server.js";
import { StateStore } from "../src/main/state-store.js";
import {
  compareTasksByCreationOrder,
  sortTasksByCreationOrder,
} from "../src/shared/task-order.js";
import type { AgentTask, AgentTaskStatus } from "../src/shared/types.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

function createTempStore(): StateStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-task-order-"));
  tempDirs.push(dir);
  return new StateStore(dir);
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

function createFakeWorkerClient(): CodexAppServerClient {
  return {
    label: "fake-worker",
    isConnected: () => true,
    onNotification: () => () => {},
    onDisconnect: () => () => {},
    stop: () => {},
    interruptTurn: vi.fn().mockResolvedValue(undefined),
  } as unknown as CodexAppServerClient;
}

function makeTask(
  overrides: Partial<AgentTask> & {
    id: string;
    taskNumber: number;
    title: string;
    status: AgentTaskStatus;
  },
): AgentTask {
  return {
    summary: "",
    projectId: "proj-1",
    projectName: "conductor",
    projectPath: "/tmp/conductor",
    currentStep: null,
    workerThreadId: null,
    activeTurnId: null,
    previewURL: null,
    latestOutput: "",
    activities: [],
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("Task creation-order specification across shared helpers, StateStore, and ConductorController", () => {
  it("sorts tasks strictly by createdAt desc -> taskNumber desc -> id desc regardless of status or updatedAt", () => {
    const tasks: AgentTask[] = [
      makeTask({
        id: "t-old-updated",
        taskNumber: 1,
        title: "Old task updated most recently",
        status: "needs_input",
        createdAt: "2026-12-01T09:00:00.000Z",
        updatedAt: "2026-12-01T23:00:00.000Z",
      }),
      makeTask({
        id: "t-mid-a",
        taskNumber: 2,
        title: "Mid task A",
        status: "running",
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:05:00.000Z",
      }),
      makeTask({
        id: "t-mid-b",
        taskNumber: 3,
        title: "Mid task B (same createdAt, higher taskNumber)",
        status: "done",
        createdAt: "2026-12-01T10:00:00.000Z",
        updatedAt: "2026-12-01T10:00:00.000Z",
      }),
      makeTask({
        id: "t-newest-done",
        taskNumber: 4,
        title: "Newest created done task",
        status: "done",
        createdAt: "2026-12-01T11:00:00.000Z",
        updatedAt: "2026-12-01T11:00:00.000Z",
      }),
    ];

    expect(sortTasksByCreationOrder(tasks).map((t) => t.id)).toEqual([
      "t-newest-done",
      "t-mid-b",
      "t-mid-a",
      "t-old-updated",
    ]);
    expect(compareTasksByCreationOrder(tasks[3]!, tasks[0]!)).toBeLessThan(0);
    expect(compareTasksByCreationOrder(tasks[2]!, tasks[1]!)).toBeLessThan(0);
  });

  it("normalizes out-of-order persisted tasks to creation order on StateStore.load()", () => {
    const store = createTempStore();
    const initial = store.load();
    store.save({
      ...initial,
      tasks: [
        makeTask({
          id: "t-1",
          taskNumber: 1,
          title: "First created",
          status: "needs_review",
          createdAt: "2026-12-01T08:00:00.000Z",
          updatedAt: "2026-12-01T15:00:00.000Z",
        }),
        makeTask({
          id: "t-3",
          taskNumber: 3,
          title: "Third created",
          status: "done",
          createdAt: "2026-12-01T10:00:00.000Z",
          updatedAt: "2026-12-01T10:00:00.000Z",
        }),
        makeTask({
          id: "t-2",
          taskNumber: 2,
          title: "Second created",
          status: "queued",
          createdAt: "2026-12-01T09:00:00.000Z",
          updatedAt: "2026-12-01T12:00:00.000Z",
        }),
      ],
      nextTaskNumber: 4,
    });

    const reloaded = new StateStore(store.baseDir).load();
    expect(reloaded.tasks.map((t) => t.id)).toEqual(["t-3", "t-2", "t-1"]);
  });

  it("keeps snapshot and list_tasks order unchanged across update_task, Done, and Reopen, prepending only when a new task is created", async () => {
    const store = createTempStore();
    const controller = new ConductorController({
      store,
      browser: createFakeBrowserManager(),
      onSnapshot: vi.fn(),
      workerClient: createFakeWorkerClient(),
    });
    const callTool = (
      controller as unknown as {
        handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<MCPToolResult>;
      }
    ).handleMCPToolCall.bind(controller);

    const createAndParse = async (title: string, projectName: string, status: AgentTaskStatus) => {
      const res = await callTool("create_task", {
        title,
        project_name: projectName,
        status,
      });
      expect(res.isError).toBeFalsy();
      return JSON.parse(res.text) as { id: string; taskNumber: number };
    };

    const first = await createAndParse("First task", "alpha", "needs_review");
    const second = await createAndParse("Second task", "beta", "queued");
    const third = await createAndParse("Third task", "alpha", "needs_review");

    const getOrder = async () => {
      const listRes = await callTool("list_tasks", {});
      const listIds = (JSON.parse(listRes.text) as Array<{ id: string }>).map((t) => t.id);
      const snapIds = controller.getSnapshot().tasks.map((t) => t.id);
      return { listIds, snapIds };
    };

    expect(await getOrder()).toEqual({
      listIds: [third.id, second.id, first.id],
      snapIds: [third.id, second.id, first.id],
    });

    // Updating metadata / status on the oldest task must not move it
    const updateRes = await callTool("update_task", {
      task_id: first.id,
      status: "needs_input",
      current_step: "確認待ち",
    });
    expect(updateRes.isError).toBeFalsy();
    expect(await getOrder()).toEqual({
      listIds: [third.id, second.id, first.id],
      snapIds: [third.id, second.id, first.id],
    });

    // Marking the newest task Done and reopening it must not change task order
    expect(controller.updateTaskStatus(third.id, "done").ok).toBe(true);
    expect(await getOrder()).toEqual({
      listIds: [third.id, second.id, first.id],
      snapIds: [third.id, second.id, first.id],
    });

    expect(controller.updateTaskStatus(third.id, "needs_review").ok).toBe(true);
    expect(await getOrder()).toEqual({
      listIds: [third.id, second.id, first.id],
      snapIds: [third.id, second.id, first.id],
    });

    // Only adding a new task changes the list by prepending it at the top
    const fourth = await createAndParse("Fourth task", "gamma", "queued");
    expect(await getOrder()).toEqual({
      listIds: [fourth.id, third.id, second.id, first.id],
      snapIds: [fourth.id, third.id, second.id, first.id],
    });
  });
});
