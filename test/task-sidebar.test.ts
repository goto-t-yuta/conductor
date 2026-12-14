import { describe, expect, it } from "vitest";
import type { AgentTask, AgentTaskStatus, Project } from "../src/shared/types.js";
import {
  RUNNING_TASK_DONE_BLOCKED_REASON,
  canMarkTaskDone,
  validateManualTaskStatusTransition,
} from "../src/shared/task-status.js";
import {
  COLLAPSED_PROJECT_GROUPS_STORAGE_KEY,
  DEFAULT_TASK_GROUP_BY_PROJECT,
  MAX_QUICK_FILTER_PROJECTS,
  MAX_QUICK_FILTER_PROJECTS_WITHOUT_OVERFLOW,
  MAX_QUICK_FILTER_PROJECTS_WITH_NEEDS_INPUT,
  QUESTIONS_SECTION_HEIGHT_STORAGE_KEY,
  QUESTIONS_SECTION_MIN_HEIGHT,
  REOPEN_TARGET_STATUS,
  TASK_GROUP_BY_PROJECT_STORAGE_KEY,
  UNASSIGNED_PROJECT_GROUP_KEY,
  buildProjectFilterEntries,
  clampQuestionsSectionHeight,
  compareTaskProjectGroups,
  compareTasksByCreationOrder,
  countTasksByProjectGroup,
  filterCompletedTasks,
  filterProjectFilterEntries,
  formatCompletedCountBadge,
  getQuestionsSectionMaxHeight,
  getQuickStatusTransition,
  getTaskCardSubtitle,
  groupTasksByProject,
  loadCollapsedProjectGroups,
  loadQuestionsSectionHeight,
  loadTaskGroupByProject,
  makeProjectGroupCollapseKey,
  matchesCompletedTaskQuery,
  normalizeProjectGroupKey,
  parseCollapsedProjectGroups,
  parseQuestionsSectionHeight,
  parseTaskGroupByProject,
  partitionQuickFilterProjects,
  partitionSidebarTasks,
  saveCollapsedProjectGroups,
  saveQuestionsSectionHeight,
  saveTaskGroupByProject,
  sortTasksByCreationOrder,
  toggleCollapsedProjectGroup,
  type QuestionsHeightStorageLike,
  type SidebarStorageLike,
  type TaskProjectGroup,
} from "../src/renderer/lib/task-sidebar.js";

function makeTask(
  overrides: Partial<AgentTask> & { id: string; taskNumber: number; title: string; status: AgentTaskStatus },
): AgentTask {
  return {
    summary: "",
    projectId: "proj-1",
    projectName: "agent_terminal_2",
    projectPath: "/tmp/agent_terminal_2",
    currentStep: null,
    workerThreadId: null,
    activeTurnId: null,
    previewURL: null,
    latestOutput: "",
    activities: [],
    createdAt: "2026-11-26T00:00:00.000Z",
    updatedAt: "2026-11-26T00:00:00.000Z",
    ...overrides,
  };
}

describe("task-sidebar helpers", () => {
  it("partitions non-done tasks (including failed) into activeTasks and done tasks into completedTasks in creation order", () => {
    const tasks: AgentTask[] = [
      makeTask({
        id: "t1",
        taskNumber: 1,
        title: "Running task",
        status: "running",
        projectId: "p1",
        createdAt: "2026-11-26T01:00:00.000Z",
        updatedAt: "2026-11-26T10:00:00.000Z",
      }),
      makeTask({
        id: "t2",
        taskNumber: 2,
        title: "Queued task",
        status: "queued",
        projectId: "p1",
        createdAt: "2026-11-26T02:00:00.000Z",
        updatedAt: "2026-11-26T02:00:00.000Z",
      }),
      makeTask({
        id: "t3",
        taskNumber: 3,
        title: "Review task",
        status: "needs_review",
        projectId: "p2",
        createdAt: "2026-11-26T03:00:00.000Z",
        updatedAt: "2026-11-26T03:00:00.000Z",
      }),
      makeTask({
        id: "t4",
        taskNumber: 4,
        title: "Failed task",
        status: "failed",
        projectId: "p1",
        createdAt: "2026-11-26T04:00:00.000Z",
        updatedAt: "2026-11-26T04:00:00.000Z",
      }),
      makeTask({
        id: "t5",
        taskNumber: 5,
        title: "Done task A",
        status: "done",
        projectId: "p1",
        createdAt: "2026-11-26T05:00:00.000Z",
        updatedAt: "2026-11-26T12:00:00.000Z",
      }),
      makeTask({
        id: "t6",
        taskNumber: 6,
        title: "Done task B",
        status: "done",
        projectId: "p2",
        createdAt: "2026-11-26T06:00:00.000Z",
        updatedAt: "2026-11-26T06:00:00.000Z",
      }),
    ];

    // Newest created tasks always appear first regardless of input order, status, or updatedAt
    const all = partitionSidebarTasks(tasks, null);
    expect(all.activeTasks.map((t) => t.id)).toEqual(["t4", "t3", "t2", "t1"]);
    expect(all.completedTasks.map((t) => t.id)).toEqual(["t6", "t5"]);

    const projectOne = partitionSidebarTasks(tasks, "p1");
    expect(projectOne.filteredTasks.map((t) => t.id)).toEqual(["t5", "t4", "t2", "t1"]);
    expect(projectOne.activeTasks.map((t) => t.id)).toEqual(["t4", "t2", "t1"]);
    expect(projectOne.completedTasks.map((t) => t.id)).toEqual(["t5"]);

    // Marking an older active task done with a newer updatedAt places it by creation order in completedTasks
    // without disturbing the relative order of existing active or completed tasks
    const afterDone = partitionSidebarTasks(
      tasks.map((t) =>
        t.id === "t2" ? { ...t, status: "done", updatedAt: "2026-11-26T23:59:59.000Z" } : t,
      ),
      null,
    );
    expect(afterDone.activeTasks.map((t) => t.id)).toEqual(["t4", "t3", "t1"]);
    expect(afterDone.completedTasks.map((t) => t.id)).toEqual(["t6", "t5", "t2"]);

    // Reopening a done task restores its original creation-order position
    const afterReopen = partitionSidebarTasks(
      afterDone.filteredTasks.map((t) =>
        t.id === "t2" ? { ...t, status: "needs_review", updatedAt: "2026-11-27T00:00:00.000Z" } : t,
      ),
      null,
    );
    expect(afterReopen.activeTasks.map((t) => t.id)).toEqual(["t4", "t3", "t2", "t1"]);
    expect(afterReopen.completedTasks.map((t) => t.id)).toEqual(["t6", "t5"]);

    // Helper comparator & sorter match creation order (createdAt desc, then taskNumber desc)
    const sameTimeTasks = [
      makeTask({ id: "a", taskNumber: 10, title: "A", status: "running", updatedAt: "2026-11-26T20:00:00.000Z" }),
      makeTask({ id: "b", taskNumber: 12, title: "B", status: "done", updatedAt: "2026-11-26T00:00:00.000Z" }),
      makeTask({ id: "c", taskNumber: 11, title: "C", status: "needs_input", updatedAt: "2026-11-26T15:00:00.000Z" }),
    ];
    expect(sortTasksByCreationOrder(sameTimeTasks).map((t) => t.id)).toEqual(["b", "c", "a"]);
    expect(compareTasksByCreationOrder(sameTimeTasks[1]!, sameTimeTasks[0]!)).toBeLessThan(0);
  });

  it("omits quick Done transition for running tasks while returning Done for other non-done statuses and Reopen for done", () => {
    expect(getQuickStatusTransition("running")).toBeNull();

    for (const status of ["queued", "needs_review", "failed"] as const) {
      expect(getQuickStatusTransition(status)).toMatchObject({
        action: "done",
        label: "Done",
        nextStatus: "done",
      });
    }

    expect(getQuickStatusTransition("done")).toMatchObject({
      action: "reopen",
      label: "Reopen",
      nextStatus: REOPEN_TARGET_STATUS,
    });
  });

  it("blocks marking running or active-worker tasks as done while allowing normal transitions", () => {
    expect(canMarkTaskDone("running")).toBe(false);
    expect(canMarkTaskDone("needs_review", true)).toBe(false);
    expect(canMarkTaskDone("queued", false)).toBe(true);
    expect(canMarkTaskDone("needs_review", false)).toBe(true);
    expect(canMarkTaskDone("failed", false)).toBe(true);

    expect(
      validateManualTaskStatusTransition({ currentStatus: "running", nextStatus: "done" }),
    ).toEqual({
      ok: false,
      error: RUNNING_TASK_DONE_BLOCKED_REASON,
    });

    expect(
      validateManualTaskStatusTransition({
        currentStatus: "needs_review",
        nextStatus: "done",
        hasActiveWorker: true,
      }),
    ).toEqual({
      ok: false,
      error: RUNNING_TASK_DONE_BLOCKED_REASON,
    });

    // Normal completion / stop / reopen / resume transitions remain valid
    expect(
      validateManualTaskStatusTransition({ currentStatus: "running", nextStatus: "needs_review" }),
    ).toEqual({ ok: true });
    expect(
      validateManualTaskStatusTransition({ currentStatus: "running", nextStatus: "failed" }),
    ).toEqual({ ok: true });
    expect(
      validateManualTaskStatusTransition({ currentStatus: "done", nextStatus: "needs_review" }),
    ).toEqual({ ok: true });
    expect(
      validateManualTaskStatusTransition({ currentStatus: "done", nextStatus: "running" }),
    ).toEqual({ ok: true });
    expect(
      validateManualTaskStatusTransition({ currentStatus: "needs_review", nextStatus: "done" }),
    ).toEqual({ ok: true });
  });

  it("filters completed tasks by title, projectName, or summary (case-insensitive & multi-token)", () => {
    const completed: AgentTask[] = [
      makeTask({
        id: "c1",
        taskNumber: 10,
        title: "Add sidebar Done button",
        projectName: "agent_terminal_2",
        summary: "Implemented one-click Done and Reopen buttons",
        status: "done",
      }),
      makeTask({
        id: "c2",
        taskNumber: 11,
        title: "Fix OAuth redirect",
        projectName: "billing-portal",
        summary: "コールバックURLの検証を修正",
        status: "done",
      }),
      makeTask({
        id: "c3",
        taskNumber: 12,
        title: "Upgrade Vite",
        projectName: "docs-site",
        summary: "Bundler migration complete",
        status: "done",
      }),
    ];

    expect(filterCompletedTasks(completed, "")).toHaveLength(3);
    expect(filterCompletedTasks(completed, "   ")).toHaveLength(3);

    // Match by title
    expect(filterCompletedTasks(completed, "OAUTH").map((t) => t.id)).toEqual(["c2"]);
    // Match by projectName
    expect(filterCompletedTasks(completed, "docs-site").map((t) => t.id)).toEqual(["c3"]);
    // Match by summary (Japanese)
    expect(filterCompletedTasks(completed, "コールバック").map((t) => t.id)).toEqual(["c2"]);
    // Multi-token across projectName + summary
    expect(filterCompletedTasks(completed, "agent_terminal reopen").map((t) => t.id)).toEqual(["c1"]);
    // No match
    expect(filterCompletedTasks(completed, "nonexistent-keyword")).toEqual([]);
    expect(matchesCompletedTaskQuery(completed[0]!, "sidebar done")).toBe(true);
  });

  it("formats count badges and chooses appropriate subtitles for active vs done cards", () => {
    expect(formatCompletedCountBadge(4, 4, false)).toBe("4");
    expect(formatCompletedCountBadge(2, 4, true)).toBe("2/4");
    expect(formatCompletedCountBadge(0, 4, true)).toBe("0/4");

    const doneTask = makeTask({
      id: "d1",
      taskNumber: 1,
      title: "Completed",
      status: "done",
      currentStep: "完了・確認待ち",
      summary: "UIを改善しました",
    });
    const reviewTask = makeTask({
      id: "r1",
      taskNumber: 2,
      title: "Review",
      status: "needs_review",
      currentStep: "完了・確認待ち",
      summary: "UIを改善しました",
    });

    expect(getTaskCardSubtitle(doneTask)).toBe("UIを改善しました");
    expect(getTaskCardSubtitle(reviewTask)).toBe("完了・確認待ち");
  });

  it("clamps Questions section height between min height and 65% of sidebar height", () => {
    expect(getQuestionsSectionMaxHeight(800)).toBe(520);
    expect(getQuestionsSectionMaxHeight(120)).toBe(QUESTIONS_SECTION_MIN_HEIGHT);
    expect(getQuestionsSectionMaxHeight(0)).toBe(QUESTIONS_SECTION_MIN_HEIGHT);
    expect(getQuestionsSectionMaxHeight(Number.NaN)).toBe(QUESTIONS_SECTION_MIN_HEIGHT);

    expect(clampQuestionsSectionHeight(40, 800)).toBe(QUESTIONS_SECTION_MIN_HEIGHT);
    expect(clampQuestionsSectionHeight(240, 800)).toBe(240);
    expect(clampQuestionsSectionHeight(249.6, 800)).toBe(250);
    expect(clampQuestionsSectionHeight(700, 800)).toBe(520);
    expect(clampQuestionsSectionHeight(300, 120)).toBe(QUESTIONS_SECTION_MIN_HEIGHT);
    expect(clampQuestionsSectionHeight(Number.NaN, 800)).toBe(QUESTIONS_SECTION_MIN_HEIGHT);

    // Without known sidebar height, still enforces minimum and rounds
    expect(clampQuestionsSectionHeight(50)).toBe(QUESTIONS_SECTION_MIN_HEIGHT);
    expect(clampQuestionsSectionHeight(360.4)).toBe(360);
  });

  it("parses, persists, restores, and resets Questions section height in storage", () => {
    expect(parseQuestionsSectionHeight(null)).toBeNull();
    expect(parseQuestionsSectionHeight("")).toBeNull();
    expect(parseQuestionsSectionHeight("   ")).toBeNull();
    expect(parseQuestionsSectionHeight("abc")).toBeNull();
    expect(parseQuestionsSectionHeight("0")).toBeNull();
    expect(parseQuestionsSectionHeight("-120")).toBeNull();
    expect(parseQuestionsSectionHeight("Infinity")).toBeNull();
    expect(parseQuestionsSectionHeight(" 280.6 ", 800)).toBe(281);
    expect(parseQuestionsSectionHeight("900", 800)).toBe(520);
    expect(parseQuestionsSectionHeight("40", 800)).toBe(QUESTIONS_SECTION_MIN_HEIGHT);

    const store = new Map<string, string>();
    const memoryStorage: QuestionsHeightStorageLike = {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => {
        store.set(key, value);
      },
      removeItem: (key) => {
        store.delete(key);
      },
    };

    expect(loadQuestionsSectionHeight(memoryStorage, 800)).toBeNull();

    saveQuestionsSectionHeight(310.4, memoryStorage, 800);
    expect(store.get(QUESTIONS_SECTION_HEIGHT_STORAGE_KEY)).toBe("310");
    expect(loadQuestionsSectionHeight(memoryStorage, 800)).toBe(310);
    // Re-clamps dynamically if the sidebar later becomes shorter
    expect(loadQuestionsSectionHeight(memoryStorage, 400)).toBe(260);

    // Clamps on save as well
    saveQuestionsSectionHeight(900, memoryStorage, 800);
    expect(store.get(QUESTIONS_SECTION_HEIGHT_STORAGE_KEY)).toBe("520");

    // Reset removes the persisted key
    saveQuestionsSectionHeight(null, memoryStorage);
    expect(store.has(QUESTIONS_SECTION_HEIGHT_STORAGE_KEY)).toBe(false);
    expect(loadQuestionsSectionHeight(memoryStorage, 800)).toBeNull();

    // Works even if storage omits removeItem
    const minimalStore = new Map<string, string>();
    const minimalStorage: QuestionsHeightStorageLike = {
      getItem: (key) => minimalStore.get(key) ?? null,
      setItem: (key, value) => {
        minimalStore.set(key, value);
      },
    };
    saveQuestionsSectionHeight(240, minimalStorage, 800);
    expect(loadQuestionsSectionHeight(minimalStorage, 800)).toBe(240);
    saveQuestionsSectionHeight(null, minimalStorage);
    expect(loadQuestionsSectionHeight(minimalStorage, 800)).toBeNull();

    // Handles null or throwing storage gracefully
    expect(loadQuestionsSectionHeight(null)).toBeNull();
    const throwingStorage: QuestionsHeightStorageLike = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(() => saveQuestionsSectionHeight(200, throwingStorage)).not.toThrow();
    expect(() => saveQuestionsSectionHeight(null, throwingStorage)).not.toThrow();
    expect(loadQuestionsSectionHeight(throwingStorage)).toBeNull();
  });

  it("groups tasks by projectName (case-insensitive), counts statuses, and sorts strictly by latest createdAt", () => {
    const projects: Project[] = [
      {
        id: "p-alpha",
        name: "Alpha",
        path: "/tmp/alpha",
        colorHex: "#3B82F6",
        gitBranch: "main",
        addedAt: "2026-11-26T00:00:00.000Z",
      },
      {
        id: "p-beta",
        name: "Beta",
        path: "/tmp/beta",
        colorHex: "#10B981",
        gitBranch: "main",
        addedAt: "2026-11-26T00:00:00.000Z",
      },
      {
        id: "p-gamma",
        name: "Gamma",
        path: "/tmp/gamma",
        colorHex: "#F59E0B",
        gitBranch: "main",
        addedAt: "2026-11-26T00:00:00.000Z",
      },
      {
        id: "p-delta",
        name: "Delta",
        path: "/tmp/delta",
        colorHex: "#EC4899",
        gitBranch: "main",
        addedAt: "2026-11-26T00:00:00.000Z",
      },
    ];

    const tasks: AgentTask[] = [
      // Delta: queued only, newest createdAt -> must appear first regardless of status
      makeTask({
        id: "t-delta",
        taskNumber: 1,
        title: "Queued task",
        status: "queued",
        projectId: "p-delta",
        projectName: "Delta",
        createdAt: "2026-11-26T12:00:00.000Z",
        updatedAt: "2026-11-26T12:00:00.000Z",
      }),
      // Alpha: running, created earlier than Beta's running task (even though updated later)
      makeTask({
        id: "t-alpha-1",
        taskNumber: 2,
        title: "Alpha running",
        status: "running",
        projectId: "p-alpha",
        projectName: "Alpha",
        createdAt: "2026-11-26T09:00:00.000Z",
        updatedAt: "2026-11-26T11:30:00.000Z",
      }),
      // Alpha second task with different casing/spacing -> merges into same group, newer createdAt comes first inside group
      makeTask({
        id: "t-alpha-2",
        taskNumber: 3,
        title: "Alpha review",
        status: "needs_review",
        projectId: "p-alpha",
        projectName: "  alpha ",
        createdAt: "2026-11-26T09:30:00.000Z",
        updatedAt: "2026-11-26T09:30:00.000Z",
      }),
      // Beta: running and created more recently than Alpha
      makeTask({
        id: "t-beta-1",
        taskNumber: 4,
        title: "Beta running",
        status: "running",
        projectId: "p-beta",
        projectName: "Beta",
        createdAt: "2026-11-26T10:00:00.000Z",
        updatedAt: "2026-11-26T10:00:00.000Z",
      }),
      // Gamma: needs_review only, created at 11:00
      makeTask({
        id: "t-gamma-1",
        taskNumber: 5,
        title: "Gamma review",
        status: "needs_review",
        projectId: "p-gamma",
        projectName: "Gamma",
        createdAt: "2026-11-26T11:00:00.000Z",
        updatedAt: "2026-11-26T11:00:00.000Z",
      }),
      // Unassigned: blank projectName and no projectId, oldest createdAt
      makeTask({
        id: "t-unassigned",
        taskNumber: 6,
        title: "Orphan failed task",
        status: "failed",
        projectId: null,
        projectName: "   ",
        createdAt: "2026-11-26T08:00:00.000Z",
        updatedAt: "2026-11-26T08:00:00.000Z",
      }),
    ];

    const groups = groupTasksByProject(tasks, projects, "ja");
    expect(groups.map((g) => g.groupKey)).toEqual([
      "delta",
      "gamma",
      "beta",
      "alpha",
      UNASSIGNED_PROJECT_GROUP_KEY,
    ]);

    const alphaGroup = groups.find((g) => g.groupKey === "alpha")!;
    expect(alphaGroup.projectName).toBe("Alpha");
    expect(alphaGroup.colorHex).toBe("#3B82F6");
    expect(alphaGroup.tasks.map((t) => t.id)).toEqual(["t-alpha-2", "t-alpha-1"]);
    expect(alphaGroup.runningCount).toBe(1);
    expect(alphaGroup.needsReviewCount).toBe(1);
    expect(alphaGroup.latestCreatedAtMs).toBe(Date.parse("2026-11-26T09:30:00.000Z"));
    expect(alphaGroup.latestTaskNumber).toBe(3);
    expect(alphaGroup.latestUpdatedAtMs).toBe(Date.parse("2026-11-26T11:30:00.000Z"));

    const unassignedJa = groups.find((g) => g.groupKey === UNASSIGNED_PROJECT_GROUP_KEY)!;
    expect(unassignedJa.projectName).toBe("未分類");
    expect(unassignedJa.failedCount).toBe(1);

    const unassignedEn = groupTasksByProject([tasks[5]!], projects, "en")[0]!;
    expect(unassignedEn.projectName).toBe("Unassigned");

    const counts = countTasksByProjectGroup(tasks, projects);
    expect(counts.get("alpha")).toBe(2);
    expect(counts.get("beta")).toBe(1);
    expect(counts.get(UNASSIGNED_PROJECT_GROUP_KEY)).toBe(1);
    expect(normalizeProjectGroupKey("  Conductor ")).toBe("conductor");
    expect(normalizeProjectGroupKey("")).toBe(UNASSIGNED_PROJECT_GROUP_KEY);
  });

  it("keeps project group order strictly by creation order across status changes, updatedAt updates, and Done/Reopen actions, only changing when a new task is added", () => {
    const initialTasks: AgentTask[] = [
      makeTask({
        id: "t-input",
        taskNumber: 1,
        title: "Needs input",
        status: "needs_input",
        projectId: "p-input",
        projectName: "InputProj",
        createdAt: "2026-11-26T08:00:00.000Z",
        updatedAt: "2026-11-26T08:00:00.000Z",
      }),
      makeTask({
        id: "t-run-old",
        taskNumber: 2,
        title: "Older running task",
        status: "running",
        projectId: "p-run-old",
        projectName: "RunOld",
        createdAt: "2026-11-26T09:00:00.000Z",
        updatedAt: "2026-11-26T09:05:00.000Z",
      }),
      makeTask({
        id: "t-run-new",
        taskNumber: 3,
        title: "Newer running task",
        status: "running",
        projectId: "p-run-new",
        projectName: "RunNew",
        createdAt: "2026-11-26T10:00:00.000Z",
        updatedAt: "2026-11-26T10:00:00.000Z",
      }),
      makeTask({
        id: "t-review-old",
        taskNumber: 4,
        title: "Review older task",
        status: "needs_review",
        projectId: "p-review",
        projectName: "ReviewProj",
        createdAt: "2026-11-26T08:30:00.000Z",
        updatedAt: "2026-11-26T08:30:00.000Z",
      }),
      makeTask({
        id: "t-review-latest",
        taskNumber: 5,
        title: "Review latest task",
        status: "needs_review",
        projectId: "p-review",
        projectName: "ReviewProj",
        createdAt: "2026-11-26T11:00:00.000Z",
        updatedAt: "2026-11-26T11:00:00.000Z",
      }),
      makeTask({
        id: "t-queued",
        taskNumber: 6,
        title: "Queued task",
        status: "queued",
        projectId: "p-queued",
        projectName: "QueuedProj",
        createdAt: "2026-11-26T12:00:00.000Z",
        updatedAt: "2026-11-26T12:00:00.000Z",
      }),
    ];

    const activeBefore = partitionSidebarTasks(initialTasks, null).activeTasks;
    const beforeGroups = groupTasksByProject(activeBefore, [], "ja", initialTasks);
    expect(beforeGroups.map((g) => g.groupKey)).toEqual([
      "queuedproj",
      "reviewproj",
      "runnew",
      "runold",
      "inputproj",
    ]);

    // 1. Progress / updatedAt updates never change project order
    const afterProgressUpdate = initialTasks.map((task) =>
      task.id === "t-run-old"
        ? {
            ...task,
            currentStep: "テスト実行中...",
            updatedAt: "2026-11-26T15:00:00.000Z",
          }
        : task,
    );
    expect(
      groupTasksByProject(
        partitionSidebarTasks(afterProgressUpdate, null).activeTasks,
        [],
        "ja",
        afterProgressUpdate,
      ).map((g) => g.groupKey),
    ).toEqual(["queuedproj", "reviewproj", "runnew", "runold", "inputproj"]);

    // 2. Status transitions (running -> needs_review, needs_input -> running, queued -> needs_input) never reorder groups
    const afterStatusChanges = afterProgressUpdate.map((task) => {
      if (task.id === "t-run-new") {
        return { ...task, status: "needs_review" as const, updatedAt: "2026-11-26T15:05:00.000Z" };
      }
      if (task.id === "t-input") {
        return { ...task, status: "running" as const, updatedAt: "2026-11-26T15:06:00.000Z" };
      }
      if (task.id === "t-run-old") {
        return { ...task, status: "needs_input" as const, updatedAt: "2026-11-26T15:07:00.000Z" };
      }
      return task;
    });
    expect(
      groupTasksByProject(
        partitionSidebarTasks(afterStatusChanges, null).activeTasks,
        [],
        "ja",
        afterStatusChanges,
      ).map((g) => g.groupKey),
    ).toEqual(["queuedproj", "reviewproj", "runnew", "runold", "inputproj"]);

    // 3. Marking ReviewProj's newest task (t-review-latest) as done leaves ReviewProj's remaining
    //    older task (t-review-old, 08:30) in the exact same group slot instead of dropping below RunNew/RunOld!
    const afterDone = afterStatusChanges.map((task) =>
      task.id === "t-review-latest"
        ? { ...task, status: "done" as const, updatedAt: "2026-11-26T16:00:00.000Z" }
        : task,
    );
    const partitionedAfterDone = partitionSidebarTasks(afterDone, null);
    const activeAfterDoneGroups = groupTasksByProject(
      partitionedAfterDone.activeTasks,
      [],
      "ja",
      afterDone,
    );
    expect(activeAfterDoneGroups.map((g) => g.groupKey)).toEqual([
      "queuedproj",
      "reviewproj",
      "runnew",
      "runold",
      "inputproj",
    ]);
    expect(activeAfterDoneGroups.find((g) => g.groupKey === "reviewproj")?.tasks.map((t) => t.id)).toEqual([
      "t-review-old",
    ]);

    // 4. Adding a brand-new task to RunOld moves RunOld to the top (the ONLY time order changes)
    const afterNewTaskCreated: AgentTask[] = [
      makeTask({
        id: "t-run-old-2",
        taskNumber: 7,
        title: "Brand new task in RunOld",
        status: "queued",
        projectId: "p-run-old",
        projectName: "RunOld",
        createdAt: "2026-11-26T14:00:00.000Z",
        updatedAt: "2026-11-26T14:00:00.000Z",
      }),
      ...afterDone,
    ];
    const reorderedAfterCreate = groupTasksByProject(
      partitionSidebarTasks(afterNewTaskCreated, null).activeTasks,
      [],
      "ja",
      afterNewTaskCreated,
    );
    expect(reorderedAfterCreate.map((g) => g.groupKey)).toEqual([
      "runold",
      "queuedproj",
      "reviewproj",
      "runnew",
      "inputproj",
    ]);
    expect(reorderedAfterCreate[0]?.tasks.map((t) => t.id)).toEqual(["t-run-old-2", "t-run-old"]);
  });

  it("preserves creation-order tie-breakers (latestTaskNumber desc, unassigned last, projectName) and ignores status counts and updatedAt", () => {
    const sameCreatedAt = Date.parse("2026-11-26T10:00:00.000Z");
    const makeGroup = (overrides: Partial<TaskProjectGroup> & { groupKey: string; projectName: string }): TaskProjectGroup => ({
      projectId: overrides.groupKey,
      colorHex: "#6366F1",
      tasks: [],
      needsInputCount: 0,
      runningCount: 1,
      needsReviewCount: 0,
      queuedCount: 0,
      failedCount: 0,
      doneCount: 0,
      latestCreatedAtMs: sameCreatedAt,
      latestTaskNumber: 10,
      latestUpdatedAtMs: sameCreatedAt,
      ...overrides,
    });

    const groups: TaskProjectGroup[] = [
      makeGroup({
        groupKey: UNASSIGNED_PROJECT_GROUP_KEY,
        projectName: "AAA Unassigned",
        latestUpdatedAtMs: Date.parse("2026-11-26T20:00:00.000Z"),
      }),
      makeGroup({
        groupKey: "zeta",
        projectName: "Zeta",
        needsInputCount: 3,
        latestUpdatedAtMs: Date.parse("2026-11-26T19:00:00.000Z"),
      }),
      makeGroup({
        groupKey: "alpha",
        projectName: "alpha",
        runningCount: 0,
        doneCount: 1,
        latestUpdatedAtMs: Date.parse("2026-11-26T11:00:00.000Z"),
      }),
      makeGroup({
        groupKey: "newer-task-num",
        projectName: "NewerTaskNum",
        runningCount: 0,
        doneCount: 1,
        latestTaskNumber: 12,
        latestUpdatedAtMs: Date.parse("2026-11-26T10:00:00.000Z"),
      }),
      makeGroup({
        groupKey: "middle-task-num",
        projectName: "MiddleTaskNum",
        needsReviewCount: 2,
        latestTaskNumber: 11,
        latestUpdatedAtMs: Date.parse("2026-11-26T10:00:00.000Z"),
      }),
    ];

    const sorted = [...groups].sort(compareTaskProjectGroups);
    expect(sorted.map((g) => g.groupKey)).toEqual([
      "newer-task-num",
      "middle-task-num",
      "alpha",
      "zeta",
      UNASSIGNED_PROJECT_GROUP_KEY,
    ]);
  });

  it("persists and restores project grouping toggle and collapsed project groups safely", () => {
    const store = new Map<string, string>();
    const memoryStorage: SidebarStorageLike = {
      getItem: (key) => store.get(key) ?? null,
      setItem: (key, value) => {
        store.set(key, value);
      },
      removeItem: (key) => {
        store.delete(key);
      },
    };

    // Grouping toggle defaults to true
    expect(DEFAULT_TASK_GROUP_BY_PROJECT).toBe(true);
    expect(parseTaskGroupByProject(null)).toBe(true);
    expect(parseTaskGroupByProject("invalid")).toBe(true);
    expect(parseTaskGroupByProject("false")).toBe(false);
    expect(parseTaskGroupByProject("0")).toBe(false);
    expect(parseTaskGroupByProject("true")).toBe(true);
    expect(loadTaskGroupByProject(memoryStorage)).toBe(true);

    saveTaskGroupByProject(false, memoryStorage);
    expect(store.get(TASK_GROUP_BY_PROJECT_STORAGE_KEY)).toBe("false");
    expect(loadTaskGroupByProject(memoryStorage)).toBe(false);

    saveTaskGroupByProject(true, memoryStorage);
    expect(store.get(TASK_GROUP_BY_PROJECT_STORAGE_KEY)).toBe("true");
    expect(loadTaskGroupByProject(memoryStorage)).toBe(true);

    // Collapsed project groups
    expect(parseCollapsedProjectGroups(null).size).toBe(0);
    expect(parseCollapsedProjectGroups("not-json").size).toBe(0);
    expect(parseCollapsedProjectGroups('{"a":1}').size).toBe(0);
    expect(loadCollapsedProjectGroups(memoryStorage).size).toBe(0);

    const k1 = makeProjectGroupCollapseKey("active", "conductor");
    const k2 = makeProjectGroupCollapseKey("completed", "conductor");
    let collapsed = toggleCollapsedProjectGroup(new Set(), k1);
    collapsed = toggleCollapsedProjectGroup(collapsed, k2);
    saveCollapsedProjectGroups(collapsed, memoryStorage);

    expect(store.get(COLLAPSED_PROJECT_GROUPS_STORAGE_KEY)).toBe(
      JSON.stringify(["active:conductor", "completed:conductor"]),
    );
    const restored = loadCollapsedProjectGroups(memoryStorage);
    expect(Array.from(restored).sort()).toEqual(["active:conductor", "completed:conductor"]);

    // Toggling off and saving empty set clears the key
    collapsed = toggleCollapsedProjectGroup(restored, k1);
    collapsed = toggleCollapsedProjectGroup(collapsed, k2);
    saveCollapsedProjectGroups(collapsed, memoryStorage);
    expect(store.has(COLLAPSED_PROJECT_GROUPS_STORAGE_KEY)).toBe(false);
    expect(loadCollapsedProjectGroups(memoryStorage).size).toBe(0);

    // Handles throwing or null storage gracefully
    const throwingStorage: SidebarStorageLike = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(loadTaskGroupByProject(null)).toBe(true);
    expect(loadTaskGroupByProject(throwingStorage)).toBe(true);
    expect(() => saveTaskGroupByProject(false, throwingStorage)).not.toThrow();
    expect(loadCollapsedProjectGroups(null).size).toBe(0);
    expect(loadCollapsedProjectGroups(throwingStorage).size).toBe(0);
    expect(() => saveCollapsedProjectGroups(new Set([k1]), throwingStorage)).not.toThrow();
  });

  it("ranks project filter entries strictly by latest task creation order, stays stable across status/done/updatedAt changes, caps visible pills for 75+ projects, pins selected project, and supports search", () => {
    const projects: Project[] = Array.from({ length: 76 }, (_, idx) => {
      const n = idx + 1;
      const padded = String(n).padStart(2, "0");
      return {
        id: `proj-${padded}`,
        name: n === 1 ? "work-admin" : n === 2 ? "omouke" : n === 3 ? "conductor" : `repo-${padded}`,
        path: `/Users/dev/workspaces/repo-${padded}`,
        colorHex: "#3B82F6",
        gitBranch: "main",
        addedAt: "2026-11-01T00:00:00.000Z",
        lastActiveAt: `2026-11-${String((idx % 28) + 1).padStart(2, "0")}T00:00:00.000Z`,
      };
    });

    // Give 75 projects tasks (leaving proj-76 without tasks), with proj-02, proj-03, proj-01 having the newest createdAt
    const tasks: AgentTask[] = projects.slice(0, 75).map((project, idx) => {
      let status: AgentTaskStatus = "done";
      let createdAt = `2026-11-20T00:${String(idx % 60).padStart(2, "0")}:00.000Z`;
      let updatedAt = createdAt;
      if (project.id === "proj-02") {
        status = "needs_input";
        createdAt = "2026-12-01T12:00:00.000Z";
        updatedAt = "2026-12-01T12:00:00.000Z";
      } else if (project.id === "proj-03") {
        status = "running";
        createdAt = "2026-12-01T11:00:00.000Z";
        updatedAt = "2026-12-01T11:00:00.000Z";
      } else if (project.id === "proj-01") {
        status = "needs_review";
        createdAt = "2026-12-01T10:00:00.000Z";
        updatedAt = "2026-12-01T10:00:00.000Z";
      }
      return makeTask({
        id: `task-${idx + 1}`,
        taskNumber: idx + 1,
        title: `Task for ${project.name}`,
        status,
        projectId: project.id,
        projectName: project.name,
        projectPath: project.path,
        createdAt,
        updatedAt,
      });
    });

    const catalog = buildProjectFilterEntries(projects, tasks, null);
    expect(catalog.withTasks).toHaveLength(75);
    expect(catalog.withoutTasks.map((e) => e.project.id)).toEqual(["proj-76"]);

    // Order matches latest task creation order: proj-02 (12:00) -> proj-03 (11:00) -> proj-01 (10:00)
    expect(catalog.withTasks.slice(0, 3).map((e) => e.project.id)).toEqual([
      "proj-02",
      "proj-03",
      "proj-01",
    ]);

    // Marking proj-02 done and advancing updatedAt on proj-01 must NOT reorder project filter pills
    const afterStatusAndUpdate = tasks.map((task) => {
      if (task.projectId === "proj-02") {
        return { ...task, status: "done" as const, updatedAt: "2026-12-01T15:00:00.000Z" };
      }
      if (task.projectId === "proj-01") {
        return { ...task, status: "needs_input" as const, updatedAt: "2026-12-01T16:00:00.000Z" };
      }
      return task;
    });
    const catalogAfterUpdate = buildProjectFilterEntries(projects, afterStatusAndUpdate, null);
    expect(catalogAfterUpdate.withTasks.slice(0, 3).map((e) => e.project.id)).toEqual([
      "proj-02",
      "proj-03",
      "proj-01",
    ]);

    // Adding a brand-new task to proj-10 moves proj-10 to the front
    const afterAdd = [
      makeTask({
        id: "task-76",
        taskNumber: 76,
        title: "Brand new task for proj-10",
        status: "queued",
        projectId: "proj-10",
        projectName: "repo-10",
        projectPath: "/Users/dev/workspaces/repo-10",
        createdAt: "2026-12-02T00:00:00.000Z",
        updatedAt: "2026-12-02T00:00:00.000Z",
      }),
      ...afterStatusAndUpdate,
    ];
    expect(buildProjectFilterEntries(projects, afterAdd, null).withTasks.slice(0, 4).map((e) => e.project.id)).toEqual([
      "proj-10",
      "proj-02",
      "proj-03",
      "proj-01",
    ]);

    // Caps visible pills strictly even with 75 projects
    const defaultPartition = partitionQuickFilterProjects(catalog.withTasks, null, {
      hasNeedsInputPill: false,
    });
    expect(defaultPartition.visible).toHaveLength(MAX_QUICK_FILTER_PROJECTS);
    expect(defaultPartition.visible.map((e) => e.project.id)).toEqual([
      "proj-02",
      "proj-03",
      "proj-01",
    ]);
    expect(defaultPartition.overflowCount).toBe(75 - MAX_QUICK_FILTER_PROJECTS);
    expect(defaultPartition.selectedEntry).toBeNull();

    // When needs_input pill is also rendered, reserves space by capping project pills to 2
    const withNeedsInputPartition = partitionQuickFilterProjects(catalog.withTasks, null, {
      hasNeedsInputPill: true,
    });
    expect(withNeedsInputPartition.visible).toHaveLength(
      MAX_QUICK_FILTER_PROJECTS_WITH_NEEDS_INPUT,
    );
    expect(withNeedsInputPartition.overflowCount).toBe(
      75 - MAX_QUICK_FILTER_PROJECTS_WITH_NEEDS_INPUT,
    );

    // Selecting an overflow project (#65) pins it first while keeping total visible capped at 3
    const selectedPartition = partitionQuickFilterProjects(catalog.withTasks, "proj-65", {
      hasNeedsInputPill: false,
    });
    expect(selectedPartition.visible.map((e) => e.project.id)).toEqual([
      "proj-65",
      "proj-02",
      "proj-03",
    ]);
    expect(selectedPartition.overflowCount).toBe(72);
    expect(selectedPartition.selectedEntry?.project.id).toBe("proj-65");

    // Small lists (<= 4) show all without overflow
    const smallPartition = partitionQuickFilterProjects(
      catalog.withTasks.slice(0, MAX_QUICK_FILTER_PROJECTS_WITHOUT_OVERFLOW),
      null,
      { hasNeedsInputPill: false },
    );
    expect(smallPartition.visible).toHaveLength(MAX_QUICK_FILTER_PROJECTS_WITHOUT_OVERFLOW);
    expect(smallPartition.overflowCount).toBe(0);

    // Selecting a project with 0 tasks promotes it into withTasks so the active pill is visible
    const selectedZeroTaskCatalog = buildProjectFilterEntries(projects, tasks, "proj-76");
    expect(selectedZeroTaskCatalog.withTasks.some((e) => e.project.id === "proj-76")).toBe(true);
    expect(selectedZeroTaskCatalog.withoutTasks).toHaveLength(0);

    // Search filters both withTasks and withoutTasks by name and path tokens
    const searched = filterProjectFilterEntries(
      catalog.withTasks,
      catalog.withoutTasks,
      "workspaces repo-76",
    );
    expect(searched.withTasks).toHaveLength(0);
    expect(searched.withoutTasks.map((e) => e.project.id)).toEqual(["proj-76"]);

    const searchedActive = filterProjectFilterEntries(
      catalog.withTasks,
      catalog.withoutTasks,
      "omouke",
    );
    expect(searchedActive.withTasks.map((e) => e.project.id)).toEqual(["proj-02"]);
    expect(searchedActive.withoutTasks).toHaveLength(0);
  });
});
