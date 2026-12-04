import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserManager } from "../src/main/browser-manager.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import {
  captureParentRepoLandContextAsync,
  evaluateWorktreeLandStateAsync,
} from "../src/main/git-worktree.js";
import { StateStore, compactCompletedTaskForSnapshot } from "../src/main/state-store.js";
import { TaskSidebar } from "../src/renderer/components/TaskSidebar.js";
import { QuestionsSection } from "../src/renderer/components/sidebar/QuestionsSection.js";
import {
  INITIAL_VISIBLE_QUESTIONS,
  deriveQuestionItems,
  paginateQuestions,
  type QuestionItem,
} from "../src/renderer/lib/questions.js";
import type { AgentTask, ChatMessage, Project } from "../src/shared/types.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function initTempGitRepo(name = "focus-perf-repo"): string {
  const dir = path.join(makeTempDir("conductor-focus-git-"), name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.name", "Test"]);
  git(dir, ["config", "user.email", "test@local"]);
  fs.writeFileSync(path.join(dir, "README.md"), "# repo\n", "utf8");
  git(dir, ["add", "README.md"]);
  git(dir, ["commit", "-m", "initial"]);
  return dir;
}

function makeFakeBrowser(): BrowserManager {
  return {
    getTabs: () => [],
    getActiveTabId: () => null,
    getActiveTab: () => null,
    isPickingElement: () => false,
    restore: () => {},
  } as unknown as BrowserManager;
}

function makeTask(id: string, num: number, overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id,
    taskNumber: num,
    title: `Task ${num}`,
    summary: `Summary for task ${num}`,
    projectId: "proj-1",
    projectName: "conductor",
    projectPath: "/tmp/conductor",
    status: "done",
    currentStep: "完了",
    workerThreadId: null,
    activeTurnId: null,
    previewURL: null,
    latestOutput: `Short output ${num}`,
    activities: [],
    createdAt: "2026-12-03T00:00:00.000Z",
    updatedAt: "2026-12-03T01:00:00.000Z",
    ...overrides,
  };
}

function makeQuestionItem(idx: number, overrides: Partial<QuestionItem> = {}): QuestionItem {
  return {
    id: `q-${idx}`,
    userMessageId: `u-${idx}`,
    replyMessageId: `a-${idx}`,
    targetMessageId: `a-${idx}`,
    questionSnippet: `Question snippet #${idx}`,
    questionText: `Full question text #${idx}`,
    relatedProjects: [],
    relatedTasks: [],
    status: "completed",
    isUnread: false,
    provider: "codex",
    latestToolLabel: null,
    hasRunningTool: false,
    replyPreview: `Reply preview #${idx}`,
    detailLine: `Reply preview #${idx}`,
    createdAt: new Date(Date.parse("2026-12-03T00:00:00.000Z") + idx * 1000).toISOString(),
    updatedAt: new Date(Date.parse("2026-12-03T00:00:00.000Z") + idx * 1000).toISOString(),
    sequenceNumber: idx,
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe("Focus-return non-blocking Git & 350-task scale optimizations", () => {
  it("refreshes project branches asynchronously and avoids blocking on focus reconciliation", async () => {
    const dataDir = makeTempDir("conductor-focus-data-");
    const repo = initTempGitRepo("branch-async-repo");
    const store = new StateStore(dataDir, { writerId: "focus-test" });
    let fakeNow = 100_000;

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      now: () => fakeNow,
    });

    try {
      const project = controller.registerProject(repo, "branch-async-repo")!;
      expect(project.gitBranch).toBe("main");

      // Switch branch externally
      git(repo, ["checkout", "-b", "feat/async-focus"]);
      const changed = await controller.refreshProjectBranchesAsync({ force: true });
      expect(changed).toBe(true);
      expect(controller.getSnapshot().projects.find((p) => p.id === project.id)?.gitBranch).toBe(
        "feat/async-focus",
      );

      // Provision a worktree with overlapping parent dirty change so auto-land stays errored
      const task = makeTask("t-err-1", 1, {
        status: "needs_review",
        projectId: project.id,
        projectName: project.name,
        projectPath: project.path,
        landStatus: "error",
        landError: "親リポジトリに重複変更があります",
      });
      (controller as unknown as { tasks: AgentTask[] }).tasks = [task];
      const prov = controller.provisionWorktreeForTask(task.id, project);
      expect(prov.created).toBe(true);
      fs.writeFileSync(path.join(prov.worktreePath!, "shared.txt"), "wt version\n", "utf8");
      git(prov.worktreePath!, ["add", "shared.txt"]);
      git(prov.worktreePath!, ["commit", "-m", "wt change"]);
      fs.writeFileSync(path.join(repo, "shared.txt"), "parent dirty\n", "utf8");

      // Shared parent context evaluates overlap asynchronously without blocking
      const parentCtx = await captureParentRepoLandContextAsync(repo);
      expect(parentCtx).not.toBeNull();
      expect(parentCtx?.parentDirty).toBe(true);
      const provisionedTask = controller.getSnapshot().tasks.find((t) => t.id === task.id)!;
      const evalRes = await evaluateWorktreeLandStateAsync({
        parentPath: repo,
        worktreePath: prov.worktreePath,
        worktreeBranch: prov.worktreeBranch,
        baseBranch: provisionedTask.baseBranch,
        baseCommit: provisionedTask.baseCommit,
        parentContext: parentCtx,
        skipPatchIdCheck: true,
      });
      expect(evalRes.alreadyMerged).toBe(false);
      expect(evalRes.parentCanLandCleanly).toBe(false);

      // Async inspector helpers return accurate status without blocking
      const [gitStatus, wtStatus] = await Promise.all([
        controller.getTaskGitStatusAsync(task.id),
        controller.getTaskWorktreeStatusAsync(task.id),
      ]);
      expect(gitStatus).toBe("(clean working tree)");
      expect(wtStatus?.worktreeExists).toBe(true);
      expect(wtStatus?.aheadCommits).toBe(1);

      // Focus call returns immediately (debounced async) and respects cooldown
      fakeNow += 20_000;
      const t0 = performance.now();
      controller.reconcileStaleTasksOnFocus();
      controller.reconcileStaleTasksOnFocus(); // second call within debounce window is coalesced
      const syncElapsedMs = performance.now() - t0;
      expect(syncElapsedMs).toBeLessThan(50);
    } finally {
      await controller.shutdown();
    }
  });

  it("compacts large done task latestOutput/finalReport to archive while preserving existing archived activities", async () => {
    const dir = makeTempDir("conductor-archive-output-");
    const store = new StateStore(dir, { writerId: "archive-test" });

    const longReport = "Detailed report line.\n".repeat(120); // > 2500 chars
    expect(longReport.length).toBeGreaterThan(512);

    // Step 1: Save a done task that already has activities + long output
    const initialTask = makeTask("done-large-1", 10, {
      status: "done",
      latestOutput: longReport,
      finalReport: longReport,
      activities: [
        {
          id: "act-1",
          kind: "command",
          title: "$ pnpm check",
          detail: "All checks passed",
          timestamp: "2026-12-03T00:30:00.000Z",
        },
      ],
    });

    const base = store.load();
    const res1 = await store.saveAsync({ ...base, tasks: [initialTask] });
    expect(res1.ok).toBe(true);

    // Snapshot & disk versions must compact both activities and long output
    const diskRaw = JSON.parse(fs.readFileSync(store.stateFile, "utf8")) as { tasks: AgentTask[] };
    expect(diskRaw.tasks[0].hasArchivedDetails).toBe(true);
    expect(diskRaw.tasks[0].activities).toEqual([]);
    expect(diskRaw.tasks[0].latestOutput).toBe("");
    expect(diskRaw.tasks[0].finalReport).toBeUndefined();

    // Compact helper also strips long output while leaving short reports intact
    const shortTask = makeTask("done-short-1", 11, {
      status: "done",
      latestOutput: "Short done text",
      finalReport: "Short done text",
      activities: initialTask.activities,
    });
    const compactedShort = compactCompletedTaskForSnapshot(shortTask);
    expect(compactedShort.finalReport).toBe("Short done text");
    expect(compactedShort.hasArchivedDetails).toBe(true);

    // Step 2: Simulate legacy migration where activities were already archived/emptied on disk,
    // but latestOutput was still inline — re-archiving must preserve previously archived activities!
    const legacyPartiallyCompacted: AgentTask = {
      ...diskRaw.tasks[0],
      activities: [],
      hasArchivedDetails: true,
      latestOutput: `${longReport}\nExtra legacy output`,
    };
    const res2 = await store.saveAsync({ ...res1.state, tasks: [legacyPartiallyCompacted] });
    expect(res2.ok).toBe(true);

    const reloadedStore = new StateStore(dir, { writerId: "archive-reader" });
    const reloaded = reloadedStore.load();
    expect(reloaded.tasks[0].latestOutput).toBe("");
    expect(reloaded.tasks[0].hasArchivedDetails).toBe(true);

    const hydrated = reloadedStore.hydrateTaskWithArchive(reloaded.tasks[0]);
    expect(hydrated.activities).toHaveLength(1);
    expect(hydrated.activities[0].title).toBe("$ pnpm check");
    expect(hydrated.latestOutput).toContain("Extra legacy output");
    expect(hydrated.finalReport).toBe(longReport);
  });

  it("paginates QuestionsSection to initial 30 items and keeps search & derivation accurate at scale", () => {
    const projects: Project[] = [
      {
        id: "proj-1",
        name: "conductor",
        path: "/tmp/conductor",
        colorHex: "#6366F1",
        gitBranch: "main",
        addedAt: "2026-12-01T00:00:00.000Z",
      },
    ];
    const tasks: AgentTask[] = Array.from({ length: 350 }, (_, idx) =>
      makeTask(`task-${idx + 1}`, idx + 1, {
        status: idx < 10 ? "needs_review" : "done",
        title: `Scale task #${idx + 1}`,
      }),
    );

    // Build 120 Q&A pairs and verify derivation cache returns identical results on incremental update
    const messages: ChatMessage[] = [];
    for (let i = 0; i < 120; i += 1) {
      const ts = new Date(Date.parse("2026-12-03T00:00:00.000Z") + i * 2000).toISOString();
      messages.push({
        id: `u-${i}`,
        role: "user",
        text: `Question ${i} about @conductor`,
        attachments: [],
        toolChips: [],
        isStreaming: false,
        createdAt: ts,
      });
      messages.push({
        id: `a-${i}`,
        role: "assistant",
        text: `Answer ${i} for question`,
        replyToMessageId: `u-${i}`,
        attachments: [],
        toolChips: [],
        isStreaming: false,
        createdAt: ts,
      });
    }
    const qFirst = deriveQuestionItems(messages, new Set(), "ja", { projects, tasks });
    expect(qFirst).toHaveLength(120);

    const updatedMessages = [...messages];
    updatedMessages[updatedMessages.length - 1] = {
      ...updatedMessages[updatedMessages.length - 1],
      text: "Updated latest answer",
    };
    const qSecond = deriveQuestionItems(updatedMessages, new Set(), "ja", { projects, tasks });
    expect(qSecond).toHaveLength(120);
    expect(qSecond[0].replyPreview).toBe("Updated latest answer");

    // QuestionsSection renders only INITIAL_VISIBLE_QUESTIONS by default and shows pagination bar
    const questions = Array.from({ length: 85 }, (_, i) => makeQuestionItem(i + 1));
    const paged = paginateQuestions(questions, INITIAL_VISIBLE_QUESTIONS, false);
    expect(paged.items).toHaveLength(INITIAL_VISIBLE_QUESTIONS);
    expect(paged.remainingCount).toBe(85 - INITIAL_VISIBLE_QUESTIONS);

    const htmlDefault = renderToStaticMarkup(
      <QuestionsSection
        questions={questions}
        projects={projects}
        tasks={tasks}
        locale="ja"
        sidebarRef={{ current: null }}
        sidebarHeight={800}
        defaultQuestionsExpanded
      />,
    );
    expect(htmlDefault).toContain('data-testid="questions-pagination-bar"');
    expect(htmlDefault).toContain('data-testid="questions-load-more-btn"');
    expect(htmlDefault).toContain('data-testid="questions-show-all-btn"');
    expect(htmlDefault).toContain("Question snippet #1");
    expect(htmlDefault).not.toContain("Question snippet #85");

    // Search query bypasses pagination so older questions remain directly searchable
    const htmlSearched = renderToStaticMarkup(
      <QuestionsSection
        questions={questions}
        projects={projects}
        tasks={tasks}
        locale="ja"
        sidebarRef={{ current: null }}
        sidebarHeight={800}
        defaultQuestionsExpanded
        defaultQuestionsSearch="snippet #85"
      />,
    );
    expect(htmlSearched).toContain("Question snippet #85");
    expect(htmlSearched).not.toContain('data-testid="questions-pagination-bar"');

    // TaskSidebar with 350 tasks (340 done) renders collapsed completed section cleanly with count badge
    const sidebarHtml = renderToStaticMarkup(
      <TaskSidebar
        projects={projects}
        tasks={tasks}
        questions={questions}
        locale="ja"
        selectedProjectId={null}
        selectedTaskId={null}
        defaultCompletedExpanded={false}
        onSelectProjectFilter={() => {}}
        onAddProject={() => {}}
        onScanDirectory={() => {}}
        onRescanProjects={() => {}}
        onRemoveProject={() => {}}
        onMentionProject={() => {}}
        onSelectTask={() => {}}
        onOpenPreviewUrl={() => {}}
        onMentionTask={() => {}}
        onUpdateTaskStatus={() => {}}
        onStopWorker={() => {}}
        onDeleteTask={() => {}}
      />,
    );
    expect(sidebarHtml).toMatch(/data-testid="completed-count-badge"[^>]*>340</);
    expect(sidebarHtml).toContain('data-testid="questions-pagination-bar"');
  });
});
