import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserManager } from "../src/main/browser-manager.js";
import {
  ConductorController,
  buildOrchestratorDeveloperInstructions,
} from "../src/main/conductor-controller.js";
import { evaluateWorktreeLandState } from "../src/main/git-worktree.js";
import { conductorMCPTools, type MCPToolResult } from "../src/main/local-mcp-server.js";
import { StateStore } from "../src/main/state-store.js";
import { getFriendlyToolLabel } from "../src/shared/i18n.js";
import { UNLANDED_TASK_DONE_BLOCKED_REASON, requiresLandBeforeDone } from "../src/shared/task-status.js";
import type { AgentTask, AppSnapshot } from "../src/shared/types.js";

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

function initTempGitRepo(): string {
  const dir = makeTempDir("conductor-land-recovery-repo-");
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.name", "Test User"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  fs.writeFileSync(path.join(dir, "README.md"), "# Land Recovery Test\n", "utf8");
  git(dir, ["add", "README.md"]);
  git(dir, ["commit", "-m", "Initial commit"]);
  return dir;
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

function makeTask(overrides: Partial<AgentTask> & { id: string; taskNumber: number }): AgentTask {
  const now = new Date().toISOString();
  return {
    title: `Task ${overrides.taskNumber}`,
    summary: "",
    projectId: null,
    projectName: "test-repo",
    projectPath: null,
    status: "needs_review",
    currentStep: null,
    workerThreadId: null,
    activeTurnId: null,
    previewURL: null,
    latestOutput: "",
    activities: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function createController(options?: { onSnapshot?: (snap: AppSnapshot) => void }) {
  const storeDir = makeTempDir("conductor-land-recovery-store-");
  const store = new StateStore(storeDir);
  const controller = new ConductorController({
    store,
    browser: createFakeBrowserManager(),
    onSnapshot: options?.onSnapshot ?? (() => {}),
  });
  const callTool = (
    controller as unknown as {
      handleMCPToolCall: (name: string, args: Record<string, unknown>) => Promise<MCPToolResult>;
    }
  ).handleMCPToolCall.bind(controller);
  return { controller, store, callTool };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    } catch {
      // ignore cleanup failures
    }
  }
});

describe("Enhanced Git worktree land evaluation (squash-merge, cherry-pick, parent readiness)", { timeout: 20_000 }, () => {
  it("detects squash-merged branches even after subsequent commits touch the same file, without false positives", () => {
    const repo = initTempGitRepo();
    const { controller } = createController();
    const project = controller.registerProject(repo, "squash-repo")!;

    const taskSquashed = makeTask({
      id: "task-squash",
      taskNumber: 1,
      title: "Squash merged task",
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
    });
    const taskCherry = makeTask({
      id: "task-cherry",
      taskNumber: 2,
      title: "Cherry-picked task",
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
    });
    const taskUnmerged = makeTask({
      id: "task-unmerged",
      taskNumber: 3,
      title: "Genuinely unmerged task",
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
    });
    (controller as unknown as { tasks: AgentTask[] }).tasks = [
      taskSquashed,
      taskCherry,
      taskUnmerged,
    ];

    // 1. Multi-commit worktree branch -> squash-merged into main -> later commit edits same file
    const provSquash = controller.provisionWorktreeForTask(taskSquashed.id, project);
    fs.writeFileSync(path.join(provSquash.worktreePath!, "feature.ts"), "export const v = 1;\n", "utf8");
    git(provSquash.worktreePath!, ["add", "feature.ts"]);
    git(provSquash.worktreePath!, ["commit", "-m", "Step 1"]);
    fs.writeFileSync(
      path.join(provSquash.worktreePath!, "feature.ts"),
      "export const v = 1;\nexport const w = 2;\n",
      "utf8",
    );
    git(provSquash.worktreePath!, ["add", "feature.ts"]);
    git(provSquash.worktreePath!, ["commit", "-m", "Step 2"]);

    // Simulate GitHub Squash & Merge on parent main
    git(repo, ["merge", "--squash", provSquash.worktreeBranch!]);
    git(repo, ["commit", "-m", "Squash merge PR #101"]);

    // Subsequent commit on main ALSO touches feature.ts
    fs.writeFileSync(
      path.join(repo, "feature.ts"),
      "export const v = 1;\nexport const w = 2;\nexport const z = 3;\n",
      "utf8",
    );
    git(repo, ["add", "feature.ts"]);
    git(repo, ["commit", "-m", "Follow-up tweak to feature.ts"]);

    const squashEval = evaluateWorktreeLandState({
      parentPath: repo,
      worktreePath: provSquash.worktreePath,
      worktreeBranch: provSquash.worktreeBranch,
      baseBranch: "main",
    });
    expect(squashEval.alreadyMerged).toBe(true);
    expect(squashEval.reason).toBe("merged_into_parent");

    // 2. Cherry-picked worktree branch
    const provCherry = controller.provisionWorktreeForTask(taskCherry.id, project);
    fs.writeFileSync(path.join(provCherry.worktreePath!, "cherry.ts"), "export const c = true;\n", "utf8");
    git(provCherry.worktreePath!, ["add", "cherry.ts"]);
    git(provCherry.worktreePath!, ["commit", "-m", "Add cherry.ts"]);
    const cherrySha = git(provCherry.worktreePath!, ["rev-parse", "HEAD"]);
    git(repo, ["cherry-pick", cherrySha]);

    const cherryEval = evaluateWorktreeLandState({
      parentPath: repo,
      worktreePath: provCherry.worktreePath,
      worktreeBranch: provCherry.worktreeBranch,
      baseBranch: "main",
    });
    expect(cherryEval.alreadyMerged).toBe(true);
    expect(cherryEval.reason).toBe("merged_into_parent");

    // 3. Genuinely unmerged worktree branch MUST NOT be marked alreadyMerged
    const provUnmerged = controller.provisionWorktreeForTask(taskUnmerged.id, project);
    fs.writeFileSync(path.join(provUnmerged.worktreePath!, "only-in-wt.ts"), "export const x = 42;\n", "utf8");
    git(provUnmerged.worktreePath!, ["add", "only-in-wt.ts"]);
    git(provUnmerged.worktreePath!, ["commit", "-m", "Add only-in-wt.ts"]);

    // Overlapping dirty file in parent -> parentCanLandCleanly should be false
    fs.writeFileSync(path.join(repo, "only-in-wt.ts"), "// local wip\n", "utf8");
    const dirtyParentEval = evaluateWorktreeLandState({
      parentPath: repo,
      worktreePath: provUnmerged.worktreePath,
      worktreeBranch: provUnmerged.worktreeBranch,
      baseBranch: "main",
    });
    expect(dirtyParentEval.alreadyMerged).toBe(false);
    expect(dirtyParentEval.parentDirty).toBe(true);
    expect(dirtyParentEval.parentCanLandCleanly).toBe(false);

    // Clean parent -> parentCanLandCleanly flips to true
    fs.unlinkSync(path.join(repo, "only-in-wt.ts"));
    const cleanParentEval = evaluateWorktreeLandState({
      parentPath: repo,
      worktreePath: provUnmerged.worktreePath,
      worktreeBranch: provUnmerged.worktreeBranch,
      baseBranch: "main",
    });
    expect(cleanParentEval.alreadyMerged).toBe(false);
    expect(cleanParentEval.parentDirty).toBe(false);
    expect(cleanParentEval.parentCanLandCleanly).toBe(true);
  });
});

describe("Auto-recovery for errored land_status tasks on Done, Sync, Sibling Land, and Focus", { timeout: 20_000 }, () => {
  it("retries local Land automatically when marking an errored task done after parent becomes clean", async () => {
    const repo = initTempGitRepo();
    const { controller } = createController();
    const project = controller.registerProject(repo, "retry-on-done-repo")!;
    controller.setProjectIntegrationMode(project.id, "direct");

    const task = makeTask({
      id: "task-err-retry",
      taskNumber: 10,
      title: "Feature blocked by dirty parent",
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      status: "needs_review",
    });
    (controller as unknown as { tasks: AgentTask[] }).tasks = [task];
    const prov = controller.provisionWorktreeForTask(task.id, project);

    fs.writeFileSync(path.join(prov.worktreePath!, "shared.ts"), "export const a = 1;\n", "utf8");
    // Block initial Land with overlapping untracked file in parent repo
    const parentOverlap = path.join(repo, "shared.ts");
    fs.writeFileSync(parentOverlap, "// uncommitted wip\n", "utf8");

    const initialLand = await controller.landTask(task.id);
    expect(initialLand.ok).toBe(false);
    expect(initialLand.action).toBe("error");
    expect(controller.getSnapshot().tasks[0]!.landStatus).toBe("error");
    expect(fs.existsSync(prov.worktreePath!)).toBe(true);

    // While parent is STILL dirty, Done remains blocked
    expect(controller.updateTaskStatus(task.id, "done")).toEqual({
      ok: false,
      error: UNLANDED_TASK_DONE_BLOCKED_REASON,
    });

    // Now parent repo is cleaned up manually
    fs.unlinkSync(parentOverlap);

    // Clicking Done automatically retries Land, cleans up worktree, and marks Done!
    expect(controller.updateTaskStatus(task.id, "done")).toEqual({ ok: true });

    const finalTask = controller.getSnapshot().tasks.find((t) => t.id === task.id)!;
    expect(finalTask.status).toBe("done");
    expect(finalTask.landStatus).toBe("landed");
    expect(finalTask.worktreePath).toBeNull();
    expect(finalTask.worktreeBranch).toBeNull();
    expect(finalTask.landError).toBeNull();
    expect(requiresLandBeforeDone(finalTask)).toBe(false);
    expect(fs.existsSync(prov.worktreePath!)).toBe(false);
    expect(fs.readFileSync(path.join(repo, "shared.ts"), "utf8")).toBe("export const a = 1;\n");
  });

  it("auto-reconciles no-diff errored task on normal Done (force=false) and surfaces conflict cleanly if retry conflicts", async () => {
    const repo = initTempGitRepo();
    const { controller } = createController();
    const project = controller.registerProject(repo, "nodiff-and-conflict-repo")!;
    controller.setProjectIntegrationMode(project.id, "direct");

    const noDiffErrTask = makeTask({
      id: "task-nodiff-error",
      taskNumber: 11,
      title: "No diff stuck in error",
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      status: "needs_review",
    });
    const conflictRetryTask = makeTask({
      id: "task-conflict-retry",
      taskNumber: 12,
      title: "Task that conflicts when retried",
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      status: "needs_review",
    });
    (controller as unknown as { tasks: AgentTask[] }).tasks = [noDiffErrTask, conflictRetryTask];

    const provNoDiff = controller.provisionWorktreeForTask(noDiffErrTask.id, project);
    const provConflict = controller.provisionWorktreeForTask(conflictRetryTask.id, project);

    fs.writeFileSync(path.join(provConflict.worktreePath!, "README.md"), "# Worktree version\n", "utf8");
    git(provConflict.worktreePath!, ["add", "README.md"]);
    git(provConflict.worktreePath!, ["commit", "-m", "Worktree edit README"]);

    // Parent commits a conflicting edit to README.md
    fs.writeFileSync(path.join(repo, "README.md"), "# Parent conflicting version\n", "utf8");
    git(repo, ["add", "README.md"]);
    git(repo, ["commit", "-m", "Parent edit README"]);

    const tasksRef = (controller as unknown as { tasks: AgentTask[] }).tasks;
    tasksRef[0]!.landStatus = "error";
    tasksRef[0]!.landError = "親リポジトリに未コミットの変更があります";
    tasksRef[1]!.landStatus = "error";
    tasksRef[1]!.landError = "親リポジトリに未コミットの変更があります";

    // 1. No-diff errored task succeeds on normal Done
    expect(controller.updateTaskStatus(noDiffErrTask.id, "done")).toEqual({ ok: true });
    const afterNoDiff = controller.getSnapshot().tasks.find((t) => t.id === noDiffErrTask.id)!;
    expect(afterNoDiff.status).toBe("done");
    expect(afterNoDiff.landStatus).toBe("landed");
    expect(afterNoDiff.worktreePath).toBeNull();
    expect(fs.existsSync(provNoDiff.worktreePath!)).toBe(false);

    // 2. Conflicting errored task aborts rebase safely, transitions landStatus -> conflict, and blocks Done
    const conflictRes = controller.updateTaskStatus(conflictRetryTask.id, "done");
    expect(conflictRes.ok).toBe(false);
    expect(conflictRes.error).toContain("コンフリクト");
    const afterConflict = controller.getSnapshot().tasks.find((t) => t.id === conflictRetryTask.id)!;
    expect(afterConflict.status).toBe("needs_review");
    expect(afterConflict.landStatus).toBe("conflict");
    expect(afterConflict.conflictFiles).toContain("README.md");
    expect(fs.existsSync(provConflict.worktreePath!)).toBe(true);
  });

  it("auto-reconciles and auto-retries sibling errored tasks when another task in the same project lands", async () => {
    const repo = initTempGitRepo();
    const { controller } = createController();
    const project = controller.registerProject(repo, "sibling-cascade-repo")!;
    controller.setProjectIntegrationMode(project.id, "direct");

    const taskA = makeTask({
      id: "task-a-errored",
      taskNumber: 20,
      title: "Earlier errored task A",
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      status: "needs_review",
      createdAt: "2026-12-01T10:00:00.000Z",
    });
    const taskB = makeTask({
      id: "task-b-landing",
      taskNumber: 21,
      title: "Later task B",
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      status: "needs_review",
      createdAt: "2026-12-01T10:05:00.000Z",
    });
    (controller as unknown as { tasks: AgentTask[] }).tasks = [taskA, taskB];

    const provA = controller.provisionWorktreeForTask(taskA.id, project);
    fs.writeFileSync(path.join(provA.worktreePath!, "alpha.ts"), "export const alpha = 1;\n", "utf8");

    // Simulate overlapping dirty file in parent causing Task A's Land to fail
    const dirtyAlpha = path.join(repo, "alpha.ts");
    fs.writeFileSync(dirtyAlpha, "// temp dirty\n", "utf8");
    const errRes = await controller.landTask(taskA.id);
    expect(errRes.ok).toBe(false);
    expect(controller.getSnapshot().tasks.find((t) => t.id === taskA.id)?.landStatus).toBe("error");

    // Parent is cleaned up, then Task B does work and lands
    fs.unlinkSync(dirtyAlpha);
    const provB = controller.provisionWorktreeForTask(taskB.id, project);
    fs.writeFileSync(path.join(provB.worktreePath!, "beta.ts"), "export const beta = 2;\n", "utf8");

    const landB = await controller.landTask(taskB.id);
    expect(landB.ok).toBe(true);
    expect(landB.action).toBe("landed");

    // Sibling Task A was automatically retried & landed, worktree removed, ready for Done!
    const afterA = controller.getSnapshot().tasks.find((t) => t.id === taskA.id)!;
    expect(afterA.landStatus).toBe("landed");
    expect(afterA.status).toBe("needs_review");
    expect(afterA.worktreePath).toBeNull();
    expect(afterA.worktreeBranch).toBeNull();
    expect(afterA.landError).toBeNull();
    expect(fs.existsSync(provA.worktreePath!)).toBe(false);
    expect(fs.readFileSync(path.join(repo, "alpha.ts"), "utf8")).toBe("export const alpha = 1;\n");
    expect(fs.readFileSync(path.join(repo, "beta.ts"), "utf8")).toBe("export const beta = 2;\n");

    // Task A can now be marked Done directly without any guard error
    expect(controller.updateTaskStatus(taskA.id, "done")).toEqual({ ok: true });
  });

  it("never silently pushes or creates PRs in per-task-pr mode during sync or Done guard", () => {
    const repo = initTempGitRepo();
    const { controller } = createController();
    const project = controller.registerProject(repo, "pr-mode-repo")!;
    controller.setProjectIntegrationMode(project.id, "per-task-pr");

    const task = makeTask({
      id: "task-pr-err",
      taskNumber: 25,
      title: "PR mode errored task",
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      status: "needs_review",
    });
    (controller as unknown as { tasks: AgentTask[] }).tasks = [task];
    const prov = controller.provisionWorktreeForTask(task.id, project);
    fs.writeFileSync(path.join(prov.worktreePath!, "pr-only.ts"), "export const pr = 1;\n", "utf8");
    git(prov.worktreePath!, ["add", "pr-only.ts"]);
    git(prov.worktreePath!, ["commit", "-m", "Add pr-only.ts"]);

    (controller as unknown as { tasks: AgentTask[] }).tasks[0]!.landStatus = "error";
    (controller as unknown as { tasks: AgentTask[] }).tasks[0]!.landError = "Push failed";

    const syncRes = controller.syncTaskLandStatus(task.id);
    expect(syncRes.ok).toBe(true);
    expect(syncRes.updated).toBe(false);
    expect(syncRes.reason).toBe("unlanded");

    // Done remains blocked since it wasn't pushed or merged
    expect(controller.updateTaskStatus(task.id, "done")).toEqual({
      ok: false,
      error: UNLANDED_TASK_DONE_BLOCKED_REASON,
    });
    expect(fs.existsSync(prov.worktreePath!)).toBe(true);
  });
});

describe("MCP tools for Land retry & worktree synchronization", { timeout: 20_000 }, () => {
  it("exposes sync_task_land_status and land_task in conductorMCPTools, orchestrator prompt, and i18n labels", () => {
    const toolNames = conductorMCPTools().map((t) => t.name);
    expect(toolNames).toContain("sync_task_land_status");
    expect(toolNames).toContain("land_task");

    const prompt = buildOrchestratorDeveloperInstructions("ja");
    expect(prompt).toContain("sync_task_land_status");
    expect(prompt).toContain("land_task");

    expect(getFriendlyToolLabel("sync_task_land_status", "ja")).toBe("Land状態を再確認・同期");
    expect(getFriendlyToolLabel("land_task", "ja")).toBe("Worktree を Land");
    expect(getFriendlyToolLabel("sync_task_land_status", "en")).toBe("Sync task land status");
    expect(getFriendlyToolLabel("land_task", "en")).toBe("Land task worktree");
  });

  it("supports MCP sync_task_land_status (single task & project-wide) and land_task safely", async () => {
    const repo = initTempGitRepo();
    const { controller, callTool } = createController();
    const project = controller.registerProject(repo, "mcp-land-repo")!;
    controller.setProjectIntegrationMode(project.id, "direct");

    const taskSingle = makeTask({
      id: "mcp-t1",
      taskNumber: 30,
      title: "Errored task for single sync",
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      status: "needs_review",
    });
    const taskBatch = makeTask({
      id: "mcp-t2",
      taskNumber: 31,
      title: "Squash-merged task for project sync",
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      status: "needs_review",
    });
    const taskExplicitLand = makeTask({
      id: "mcp-t3",
      taskNumber: 32,
      title: "Unlanded task for land_task tool",
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      status: "needs_review",
    });
    const taskRunning = makeTask({
      id: "mcp-t4",
      taskNumber: 33,
      title: "Running task must be protected",
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      status: "running",
      landStatus: "error",
    });
    (controller as unknown as { tasks: AgentTask[] }).tasks = [
      taskSingle,
      taskBatch,
      taskExplicitLand,
      taskRunning,
    ];

    const provSingle = controller.provisionWorktreeForTask(taskSingle.id, project);
    fs.writeFileSync(path.join(provSingle.worktreePath!, "single.ts"), "export const s = 1;\n", "utf8");
    git(provSingle.worktreePath!, ["add", "single.ts"]);
    git(provSingle.worktreePath!, ["commit", "-m", "Add single.ts"]);

    const provBatch = controller.provisionWorktreeForTask(taskBatch.id, project);
    fs.writeFileSync(path.join(provBatch.worktreePath!, "batch-sq.ts"), "export const b = 2;\n", "utf8");
    git(provBatch.worktreePath!, ["add", "batch-sq.ts"]);
    git(provBatch.worktreePath!, ["commit", "-m", "Add batch-sq.ts"]);
    // Squash merge taskBatch onto main
    git(repo, ["merge", "--squash", provBatch.worktreeBranch!]);
    git(repo, ["commit", "-m", "Squash batch-sq"]);

    const provLand = controller.provisionWorktreeForTask(taskExplicitLand.id, project);
    fs.writeFileSync(path.join(provLand.worktreePath!, "explicit.ts"), "export const e = 3;\n", "utf8");

    const tasksRef = (controller as unknown as { tasks: AgentTask[] }).tasks;
    tasksRef[0]!.landStatus = "error";
    tasksRef[0]!.landError = "親リポジトリに未コミットの変更があります";
    tasksRef[1]!.landStatus = "error";
    tasksRef[1]!.landError = "親リポジトリに未コミットの変更があります";

    // 1. Running task is safely rejected by both tools
    const runningSync = await callTool("sync_task_land_status", { task_id: "T33" });
    expect(runningSync.isError).toBe(true);
    const runningLand = await callTool("land_task", { task_id: "T33" });
    expect(runningLand.isError).toBe(true);

    // 2. Single-task sync_task_land_status retries local Land for T30 (land_status: error) once parent is clean
    const syncSingle = await callTool("sync_task_land_status", { task_id: "T30" });
    expect(syncSingle.isError).toBeFalsy();
    const singleJson = JSON.parse(syncSingle.text) as {
      ok: boolean;
      updated: boolean;
      reason: string;
      task: { land_status: string; worktree_path: string | null; land_error: string | null };
    };
    expect(singleJson.ok).toBe(true);
    expect(singleJson.updated).toBe(true);
    expect(singleJson.reason).toBe("retried_land");
    expect(singleJson.task.land_status).toBe("landed");
    expect(singleJson.task.worktree_path).toBeNull();
    expect(singleJson.task.land_error).toBeNull();
    expect(fs.readFileSync(path.join(repo, "single.ts"), "utf8")).toBe("export const s = 1;\n");

    // 3. Project-wide sync_task_land_status works cleanly (T31 may already have been reconciled by T30's sibling cascade)
    const afterT31 = controller.getSnapshot().tasks.find((t) => t.id === taskBatch.id)!;
    expect(afterT31.landStatus).toBe("landed");
    expect(afterT31.worktreePath).toBeNull();
    expect(fs.existsSync(provBatch.worktreePath!)).toBe(false);

    // 4. Explicit MCP land_task on T32 lands & marks it done
    const landExplicit = await callTool("land_task", { task_id: "T32" });
    expect(landExplicit.isError).toBeFalsy();
    const landJson = JSON.parse(landExplicit.text) as {
      ok: boolean;
      action: string;
      task: { status: string; land_status: string; worktree_path: string | null };
    };
    expect(landJson.ok).toBe(true);
    expect(landJson.action).toBe("landed");
    expect(landJson.task.status).toBe("done");
    expect(landJson.task.land_status).toBe("landed");
    expect(landJson.task.worktree_path).toBeNull();
    expect(fs.readFileSync(path.join(repo, "explicit.ts"), "utf8")).toBe("export const e = 3;\n");

    // 5. Project-wide sync_task_land_status with project_name filter returns clean structured JSON
    const sweepRes = await callTool("sync_task_land_status", { project_name: "mcp-land-repo" });
    expect(sweepRes.isError).toBeFalsy();
    const sweepJson = JSON.parse(sweepRes.text) as {
      ok: boolean;
      scope: string;
      reconciled_count: number;
      retried_land_count: number;
    };
    expect(sweepJson.ok).toBe(true);
    expect(sweepJson.scope).toBe("mcp-land-repo");

    // 6. MCP update_task -> done also works cleanly on errored task
    const taskUpdateDone = makeTask({
      id: "mcp-t5",
      taskNumber: 34,
      title: "Errored task completed via MCP update_task",
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      status: "needs_review",
    });
    (controller as unknown as { tasks: AgentTask[] }).tasks.push(taskUpdateDone);
    const provDone = controller.provisionWorktreeForTask(taskUpdateDone.id, project);
    fs.writeFileSync(path.join(provDone.worktreePath!, "via-mcp-done.ts"), "export const d = 4;\n", "utf8");
    const t5Ref = (controller as unknown as { tasks: AgentTask[] }).tasks.find(
      (t) => t.id === taskUpdateDone.id,
    )!;
    t5Ref.landStatus = "error";
    t5Ref.landError = "親リポジトリに未コミットの変更があります";

    const mcpDoneRes = await callTool("update_task", { task_id: "T34", status: "done" });
    expect(mcpDoneRes.isError).toBeFalsy();
    const mcpDoneJson = JSON.parse(mcpDoneRes.text) as {
      status: string;
      land_status: string;
      worktree_path: string | null;
      land_error: string | null;
    };
    expect(mcpDoneJson.status).toBe("done");
    expect(mcpDoneJson.land_status).toBe("landed");
    expect(mcpDoneJson.worktree_path).toBeNull();
    expect(mcpDoneJson.land_error).toBeNull();
    expect(fs.readFileSync(path.join(repo, "via-mcp-done.ts"), "utf8")).toBe("export const d = 4;\n");
  });
});
