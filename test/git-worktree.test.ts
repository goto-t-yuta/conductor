import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserManager } from "../src/main/browser-manager.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import {
  createTaskWorktree,
  evaluateWorktreeLandState,
  findOverlappingParentDirtyPaths,
  inspectGitRepoRoot,
  inspectTaskWorktree,
  isPermissionDeniedError,
  landTaskWorktree,
  parsePorcelainStatusZ,
  pathsOverlap,
  removeTaskWorktree,
  resolveEffectiveIntegrationMode,
} from "../src/main/git-worktree.js";
import { StateStore } from "../src/main/state-store.js";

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

function initGitRepo(options?: { withInitialCommit?: boolean; branch?: string }): string {
  const dir = makeTempDir("conductor-repo-");
  const branch = options?.branch ?? "main";
  git(dir, ["init", "-b", branch]);
  git(dir, ["config", "user.name", "Test User"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  if (options?.withInitialCommit !== false) {
    fs.writeFileSync(path.join(dir, "README.md"), "# Initial Repo\n", "utf8");
    git(dir, ["add", "README.md"]);
    git(dir, ["commit", "-m", "initial commit"]);
  }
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

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe("Git Worktree Parallel Execution & Incremental Landing", () => {
  it("runs parallel worktrees A and B in 3-layer mode, keeps parent on main, and stacks A & B onto conductor/land cleanly", () => {
    const repo = initGitRepo();
    const worktreesDir = makeTempDir("conductor-wt-");
    const m0 = git(repo, ["rev-parse", "HEAD"]);

    // Start Task A & Task B in parallel from main (M0) via Layer-2 conductor/land
    const wtA = createTaskWorktree({
      projectPath: repo,
      projectName: "demo-app",
      worktreesBaseDir: worktreesDir,
      taskId: "aaaa1111-0000-0000-0000-000000000001",
      taskNumber: 1,
    });
    const wtB = createTaskWorktree({
      projectPath: repo,
      projectName: "demo-app",
      worktreesBaseDir: worktreesDir,
      taskId: "bbbb2222-0000-0000-0000-000000000002",
      taskNumber: 2,
      hasActiveTasks: true,
    });

    expect(wtA.created).toBe(true);
    expect(wtB.created).toBe(true);
    expect(wtA.worktreePath).not.toBe(wtB.worktreePath);
    expect(wtA.worktreeBranch).toBe("conductor/task-aaaa1111");
    expect(wtB.worktreeBranch).toBe("conductor/task-bbbb2222");
    expect(wtA.baseBranch).toBe("main");
    expect(wtA.landBranch).toBe("conductor/land");
    expect(wtA.landWorktreePath).toBeTruthy();
    expect(wtB.landWorktreePath).toBe(wtA.landWorktreePath);
    expect(wtA.baseCommit).toBe(m0);
    expect(wtB.baseCommit).toBe(m0);

    // Parent repo must stay completely clean on main (no untracked worktree files)
    expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    expect(git(repo, ["status", "--porcelain"])).toBe("");

    // Worker A writes fileA.txt (leave uncommitted to verify auto-stage & commit on land!)
    fs.writeFileSync(path.join(wtA.worktreePath!, "fileA.txt"), "hello from A\n", "utf8");

    // Worker B writes and commits fileB.txt in parallel
    fs.writeFileSync(path.join(wtB.worktreePath!, "fileB.txt"), "hello from B\n", "utf8");
    git(wtB.worktreePath!, ["add", "fileB.txt"]);
    git(wtB.worktreePath!, ["commit", "-m", "Add fileB"]);

    // Verify inspectTaskWorktree reports dirty A and conductor/land target
    const statusA = inspectTaskWorktree({
      parentPath: repo,
      worktreePath: wtA.worktreePath,
      worktreeBranch: wtA.worktreeBranch,
      baseCommit: wtA.baseCommit,
      taskTitle: "Add Auth Flow",
      taskNumber: 1,
      taskId: "aaaa1111",
      effectiveMode: "feature-branch",
    });
    expect(statusA.worktreeDirty).toBe(true);
    expect(statusA.changedFilesCount).toBe(1);
    expect(statusA.suggestedTargetBranch).toBe("conductor/land");
    expect(statusA.landWorktreePath).toBe(wtA.landWorktreePath);

    // Land Task A in feature-branch mode -> lands into Layer-2 conductor/land; parent stays on main!
    const landA = landTaskWorktree({
      parentPath: repo,
      worktreePath: wtA.worktreePath!,
      worktreeBranch: wtA.worktreeBranch!,
      baseBranch: wtA.baseBranch,
      baseCommit: wtA.baseCommit,
      taskTitle: "Add Auth Flow",
      taskNumber: 1,
      taskId: "aaaa1111",
      mode: "feature-branch",
    });

    expect(landA.ok).toBe(true);
    expect(landA.action).toBe("landed");
    expect(landA.targetBranch).toBe("conductor/land");
    expect(landA.targetWorktreePath).toBe(wtA.landWorktreePath);
    // Layer 1 parent repo remains untouched on main at M0
    expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    expect(git(repo, ["rev-parse", "main"])).toBe(m0);
    expect(fs.existsSync(path.join(repo, "fileA.txt"))).toBe(false);
    // Layer 2 land worktree contains Task A's changes
    expect(git(wtA.landWorktreePath!, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("conductor/land");
    expect(fs.readFileSync(path.join(wtA.landWorktreePath!, "fileA.txt"), "utf8")).toBe(
      "hello from A\n",
    );
    expect(fs.existsSync(path.join(wtA.landWorktreePath!, "fileB.txt"))).toBe(false);
    // Worktree A and temporary task branch cleaned up
    expect(fs.existsSync(wtA.worktreePath!)).toBe(false);
    expect(git(repo, ["branch", "--list", wtA.worktreeBranch!])).toBe("");

    // Now Land Task B -> should rebase onto A1 and advance conductor/land while parent stays on main
    const landB = landTaskWorktree({
      parentPath: repo,
      worktreePath: wtB.worktreePath!,
      worktreeBranch: wtB.worktreeBranch!,
      baseBranch: wtB.baseBranch,
      baseCommit: wtB.baseCommit,
      taskTitle: "Add Metrics Panel",
      taskNumber: 2,
      taskId: "bbbb2222",
      mode: "feature-branch",
    });

    expect(landB.ok).toBe(true);
    expect(landB.action).toBe("landed");
    expect(landB.targetBranch).toBe("conductor/land");
    expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    expect(git(repo, ["rev-parse", "main"])).toBe(m0);
    expect(fs.readFileSync(path.join(wtA.landWorktreePath!, "fileA.txt"), "utf8")).toBe(
      "hello from A\n",
    );
    expect(fs.readFileSync(path.join(wtA.landWorktreePath!, "fileB.txt"), "utf8")).toBe(
      "hello from B\n",
    );
    // Linear history: M0 -> A1 -> B1'
    expect(git(repo, ["rev-list", "--count", `main..conductor/land`])).toBe("2");
    expect(fs.existsSync(wtB.worktreePath!)).toBe(false);
    expect(git(repo, ["branch", "--list", wtB.worktreeBranch!])).toBe("");
    expect(git(repo, ["status", "--porcelain"])).toBe("");
    expect(git(wtA.landWorktreePath!, ["status", "--porcelain"])).toBe("");
  });

  it("detects rebase conflict, aborts cleanly without breaking land/parent repo or worktree, and guards dirty land worktree", () => {
    const repo = initGitRepo();
    const worktreesDir = makeTempDir("conductor-wt-");
    fs.writeFileSync(path.join(repo, "shared.txt"), "line 1\n", "utf8");
    git(repo, ["add", "shared.txt"]);
    git(repo, ["commit", "-m", "add shared.txt"]);

    const wtA = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "conf1111",
      taskNumber: 1,
    });
    const wtB = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "conf2222",
      taskNumber: 2,
      hasActiveTasks: true,
    });
    const landWt = wtA.landWorktreePath!;

    // Both A and B edit shared.txt conflictingly
    fs.writeFileSync(path.join(wtA.worktreePath!, "shared.txt"), "from task A\n", "utf8");
    fs.writeFileSync(path.join(wtB.worktreePath!, "shared.txt"), "from task B\n", "utf8");

    // Guard against overlapping dirty file in Layer-2 land worktree first
    fs.writeFileSync(path.join(landWt, "shared.txt"), "local land uncommitted edit\n", "utf8");
    const dirtyRes = landTaskWorktree({
      parentPath: repo,
      worktreePath: wtA.worktreePath!,
      worktreeBranch: wtA.worktreeBranch!,
      baseBranch: wtA.baseBranch,
      baseCommit: wtA.baseCommit,
      taskTitle: "Task A",
      taskNumber: 1,
      taskId: "conf1111",
      mode: "feature-branch",
    });
    expect(dirtyRes.ok).toBe(false);
    expect(dirtyRes.action).toBe("error");
    expect(dirtyRes.message).toContain("未コミット");
    expect(dirtyRes.message).toContain("shared.txt");
    // Parent stays on main, land worktree edit is preserved, and worktree A still exists
    expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    expect(fs.readFileSync(path.join(landWt, "shared.txt"), "utf8")).toBe(
      "local land uncommitted edit\n",
    );
    expect(fs.existsSync(wtA.worktreePath!)).toBe(true);

    // Restore overlapping land edit and land A successfully
    git(landWt, ["checkout", "--", "shared.txt"]);
    const landA = landTaskWorktree({
      parentPath: repo,
      worktreePath: wtA.worktreePath!,
      worktreeBranch: wtA.worktreeBranch!,
      baseBranch: wtA.baseBranch,
      baseCommit: wtA.baseCommit,
      taskTitle: "Task A",
      taskNumber: 1,
      taskId: "conf1111",
      mode: "feature-branch",
    });
    expect(landA.ok).toBe(true);
    const landHeadAfterA = git(landWt, ["rev-parse", "HEAD"]);

    // Land B -> must conflict and abort cleanly
    const landB = landTaskWorktree({
      parentPath: repo,
      worktreePath: wtB.worktreePath!,
      worktreeBranch: wtB.worktreeBranch!,
      baseBranch: wtB.baseBranch,
      baseCommit: wtB.baseCommit,
      taskTitle: "Task B",
      taskNumber: 2,
      taskId: "conf2222",
      mode: "feature-branch",
    });

    expect(landB.ok).toBe(false);
    expect(landB.action).toBe("conflict");
    expect(landB.conflictFiles).toContain("shared.txt");
    expect(landB.parentHead).toBe(landHeadAfterA);
    // Land worktree and parent repo are completely untouched and clean
    expect(git(landWt, ["rev-parse", "HEAD"])).toBe(landHeadAfterA);
    expect(git(landWt, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("conductor/land");
    expect(git(landWt, ["status", "--porcelain"])).toBe("");
    expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    expect(git(repo, ["status", "--porcelain"])).toBe("");
    // Worktree B is also cleanly restored (not stuck mid-rebase)
    expect(fs.existsSync(wtB.worktreePath!)).toBe(true);
    expect(git(wtB.worktreePath!, ["status", "--porcelain"])).toBe("");
    expect(fs.readFileSync(path.join(wtB.worktreePath!, "shared.txt"), "utf8")).toBe(
      "from task B\n",
    );

    // Cleanup B
    removeTaskWorktree({
      parentPath: repo,
      worktreePath: wtB.worktreePath,
      worktreeBranch: wtB.worktreeBranch,
      deleteBranch: true,
    });
  });

  it("lands directly onto main in direct mode and cleans up worktree", () => {
    const repo = initGitRepo();
    const worktreesDir = makeTempDir("conductor-wt-");

    const wt = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "dir12345",
      taskNumber: 1,
    });
    expect(wt.created).toBe(true);

    fs.writeFileSync(path.join(wt.worktreePath!, "direct.txt"), "direct land\n", "utf8");

    const res = landTaskWorktree({
      parentPath: repo,
      worktreePath: wt.worktreePath!,
      worktreeBranch: wt.worktreeBranch!,
      baseBranch: wt.baseBranch,
      baseCommit: wt.baseCommit,
      taskTitle: "Direct hotfix",
      taskNumber: 1,
      taskId: "dir12345",
      mode: "direct",
    });

    expect(res.ok).toBe(true);
    expect(res.action).toBe("landed");
    expect(res.targetBranch).toBe("main");
    expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    expect(fs.readFileSync(path.join(repo, "direct.txt"), "utf8")).toBe("direct land\n");
    expect(fs.existsSync(wt.worktreePath!)).toBe(false);
    expect(git(repo, ["branch", "--list", wt.worktreeBranch!])).toBe("");
  });

  it("pushes task branch to remote without merging into parent repo in per-task-pr mode", () => {
    const bareRemote = makeTempDir("conductor-remote-");
    git(bareRemote, ["init", "--bare"]);

    const repo = initGitRepo();
    git(repo, ["remote", "add", "origin", bareRemote]);
    git(repo, ["push", "-u", "origin", "main"]);
    const m0 = git(repo, ["rev-parse", "HEAD"]);

    const worktreesDir = makeTempDir("conductor-wt-");
    const wt = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "pr123456",
      taskNumber: 3,
    });
    expect(wt.created).toBe(true);

    fs.writeFileSync(path.join(wt.worktreePath!, "pr-feature.txt"), "PR content\n", "utf8");

    const res = landTaskWorktree({
      parentPath: repo,
      worktreePath: wt.worktreePath!,
      worktreeBranch: wt.worktreeBranch!,
      baseBranch: wt.baseBranch,
      baseCommit: wt.baseCommit,
      taskTitle: "PR feature",
      taskNumber: 3,
      taskId: "pr123456",
      mode: "per-task-pr",
      createPr: false,
    });

    expect(res.ok).toBe(true);
    expect(res.action).toBe("pushed");
    expect(res.targetBranch).toBe("conductor/task-pr123456");
    // Parent repo is NOT merged and stays on main at M0
    expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    expect(git(repo, ["rev-parse", "HEAD"])).toBe(m0);
    expect(fs.existsSync(path.join(repo, "pr-feature.txt"))).toBe(false);
    // Remote bare repo received the branch!
    const remoteRef = git(bareRemote, ["rev-parse", `refs/heads/${wt.worktreeBranch!}`]);
    expect(remoteRef).toBe(res.commitHash);
    // Worktree & branch are kept intact in per-task-pr mode
    expect(fs.existsSync(wt.worktreePath!)).toBe(true);
  });

  it("detects no-op worktree cleanly and falls back gracefully for non-git or zero-commit repos", () => {
    const worktreesDir = makeTempDir("conductor-wt-");

    // 1. Non-git directory fallback
    const plainDir = makeTempDir("conductor-plain-");
    const nonGitRes = createTaskWorktree({
      projectPath: plainDir,
      worktreesBaseDir: worktreesDir,
      taskId: "nongit01",
    });
    expect(nonGitRes.created).toBe(false);
    expect(nonGitRes.reason).toBe("not_git_repo");
    expect(nonGitRes.cwd).toBe(fs.realpathSync(plainDir));

    // 2. Git repo with zero commits fallback
    const emptyRepo = initGitRepo({ withInitialCommit: false });
    const emptyRes = createTaskWorktree({
      projectPath: emptyRepo,
      worktreesBaseDir: worktreesDir,
      taskId: "empty001",
    });
    expect(emptyRes.created).toBe(false);
    expect(emptyRes.reason).toBe("no_commits");
    expect(emptyRes.cwd).toBe(fs.realpathSync(emptyRepo));

    // 3. No-op land on valid git repo with no changes
    const validRepo = initGitRepo();
    const wt = createTaskWorktree({
      projectPath: validRepo,
      worktreesBaseDir: worktreesDir,
      taskId: "noop1234",
    });
    expect(wt.created).toBe(true);
    const noopRes = landTaskWorktree({
      parentPath: validRepo,
      worktreePath: wt.worktreePath!,
      worktreeBranch: wt.worktreeBranch!,
      baseBranch: wt.baseBranch,
      baseCommit: wt.baseCommit,
      taskTitle: "No-op task",
      taskNumber: 1,
      taskId: "noop1234",
      mode: "feature-branch",
    });
    expect(noopRes.ok).toBe(true);
    expect(noopRes.action).toBe("noop");
    expect(git(validRepo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    expect(fs.existsSync(wt.worktreePath!)).toBe(false);
  });

  it("resolves integration mode priority (UI override > .conductor.json > global default) and integrates with ConductorController", async () => {
    const repo = initGitRepo();
    fs.writeFileSync(
      path.join(repo, ".conductor.json"),
      JSON.stringify({ integrationMode: "direct" }),
      "utf8",
    );
    git(repo, ["add", ".conductor.json"]);
    git(repo, ["commit", "-m", "add project config"]);

    expect(
      resolveEffectiveIntegrationMode({
        projectMode: undefined,
        projectPath: repo,
        globalDefault: "feature-branch",
      }),
    ).toBe("direct");

    expect(
      resolveEffectiveIntegrationMode({
        projectMode: "per-task-pr",
        projectPath: repo,
        globalDefault: "feature-branch",
      }),
    ).toBe("per-task-pr");

    // End-to-end ConductorController test: settings persistence, provisioning, landing, and deletion cleanup
    const dataDir = makeTempDir("conductor-store-");
    const store = new StateStore(dataDir);
    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
    });

    expect(controller.getSnapshot().defaultIntegrationMode).toBe("feature-branch");
    controller.setDefaultIntegrationMode("per-task-pr");
    expect(controller.getSnapshot().defaultIntegrationMode).toBe("per-task-pr");

    const project = controller.registerProject(repo, "config-repo")!;
    expect(project).not.toBeNull();
    // .conductor.json specifies "direct"
    expect(controller.getEffectiveIntegrationModeForProject(project.id, project.path)).toBe(
      "direct",
    );
    // UI override takes precedence over .conductor.json
    controller.setProjectIntegrationMode(project.id, "feature-branch");
    expect(controller.getEffectiveIntegrationModeForProject(project.id, project.path)).toBe(
      "feature-branch",
    );

    // Reload persisted state in a new controller instance
    const reloadedController = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
    });
    expect(reloadedController.getSnapshot().defaultIntegrationMode).toBe("per-task-pr");
    const reloadedProj = reloadedController.getSnapshot().projects.find((p) => p.id === project.id);
    expect(reloadedProj?.integrationMode).toBe("feature-branch");

    // Create a task via StateStore / controller and test deleteTask cleans up orphaned worktree
    const task = {
      id: "task-del-1",
      taskNumber: 1,
      title: "Temporary Task",
      summary: "",
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      status: "needs_review" as const,
      currentStep: null,
      workerThreadId: null,
      activeTurnId: null,
      previewURL: null,
      latestOutput: "",
      activities: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    store.save({ ...store.load(), tasks: [task] });

    const ctrl2 = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
    });
    const provisioned = ctrl2.provisionWorktreeForTask(task.id, reloadedProj!);
    expect(provisioned.created).toBe(true);
    expect(fs.existsSync(provisioned.worktreePath!)).toBe(true);

    // Delete task should remove the orphaned worktree and temporary task branch
    await ctrl2.deleteTask(task.id);
    expect(fs.existsSync(provisioned.worktreePath!)).toBe(false);
    expect(git(repo, ["branch", "--list", provisioned.worktreeBranch!])).toBe("");
  });

  it("auto-detects worktree branch already merged into parent/base branch (even when parent is dirty) and cleans up safely", () => {
    const repo = initGitRepo();
    const worktreesDir = makeTempDir("conductor-wt-merged-");

    // Case 1: Merged into parent's current branch via --no-ff merge commit, AND parent repo has dirty WIP files
    const wt1 = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "merged01",
      taskNumber: 1,
    });
    expect(wt1.created).toBe(true);
    fs.writeFileSync(path.join(wt1.worktreePath!, "merged-feature.ts"), "export const v = 1;\n", "utf8");
    git(wt1.worktreePath!, ["add", "merged-feature.ts"]);
    git(wt1.worktreePath!, ["commit", "-m", "Implement merged feature"]);

    // Manually merge worktreeBranch into main, then leave unrelated dirty file in parent repo
    git(repo, ["merge", "--no-ff", wt1.worktreeBranch!, "-m", "Merge task branch into main"]);
    fs.writeFileSync(path.join(repo, "unrelated-wip.txt"), "wip\n", "utf8");

    const eval1 = evaluateWorktreeLandState({
      parentPath: repo,
      worktreePath: wt1.worktreePath,
      worktreeBranch: wt1.worktreeBranch,
      baseBranch: wt1.baseBranch,
      baseCommit: wt1.baseCommit,
    });
    expect(eval1.alreadyMerged).toBe(true);
    expect(eval1.reason).toBe("merged_into_parent");

    const land1 = landTaskWorktree({
      parentPath: repo,
      worktreePath: wt1.worktreePath!,
      worktreeBranch: wt1.worktreeBranch!,
      baseBranch: wt1.baseBranch,
      baseCommit: wt1.baseCommit,
      taskTitle: "Merged Feature",
      taskNumber: 1,
      taskId: "merged01",
      mode: "feature-branch",
    });
    expect(land1.ok).toBe(true);
    expect(land1.action).toBe("landed");
    expect(land1.targetBranch).toBe("main");
    expect(fs.existsSync(wt1.worktreePath!)).toBe(false);
    expect(git(repo, ["branch", "--list", wt1.worktreeBranch!])).toBe("");
    // Parent repo dirty file stays untouched
    expect(fs.readFileSync(path.join(repo, "unrelated-wip.txt"), "utf8")).toBe("wip\n");
    fs.rmSync(path.join(repo, "unrelated-wip.txt"));

    // Case 2: Merged into baseBranch (main) while parent repo switched to another branch
    const wt2 = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "merged02",
      taskNumber: 2,
    });
    fs.writeFileSync(path.join(wt2.worktreePath!, "base-merged.ts"), "export const b = 2;\n", "utf8");
    git(wt2.worktreePath!, ["add", "base-merged.ts"]);
    git(wt2.worktreePath!, ["commit", "-m", "Implement base-merged feature"]);
    git(repo, ["merge", "--ff-only", wt2.worktreeBranch!]);
    git(repo, ["checkout", "-b", "other-branch"]);
    fs.writeFileSync(path.join(repo, "other.txt"), "other\n", "utf8");
    git(repo, ["add", "other.txt"]);
    git(repo, ["commit", "-m", "Other branch commit"]);

    const eval2 = evaluateWorktreeLandState({
      parentPath: repo,
      worktreePath: wt2.worktreePath,
      worktreeBranch: wt2.worktreeBranch,
      baseBranch: wt2.baseBranch,
      baseCommit: wt2.baseCommit,
    });
    expect(eval2.alreadyMerged).toBe(true);
    expect(eval2.targetBranch).toBe("other-branch");

    // Also verify when other-branch does NOT contain wt2 (diverged from main before merge)
    git(repo, ["checkout", "-b", "diverged-branch", "HEAD~2"]);
    const eval2Diverged = evaluateWorktreeLandState({
      parentPath: repo,
      worktreePath: wt2.worktreePath,
      worktreeBranch: wt2.worktreeBranch,
      baseBranch: "main",
      baseCommit: wt2.baseCommit,
    });
    expect(eval2Diverged.alreadyMerged).toBe(true);
    expect(eval2Diverged.reason).toBe("merged_into_base");
    expect(eval2Diverged.targetBranch).toBe("main");

    // Land in per-task-pr mode also recognizes already-merged and cleans up!
    const land2 = landTaskWorktree({
      parentPath: repo,
      worktreePath: wt2.worktreePath!,
      worktreeBranch: wt2.worktreeBranch!,
      baseBranch: "main",
      baseCommit: wt2.baseCommit,
      taskTitle: "Base Merged Feature",
      taskNumber: 2,
      taskId: "merged02",
      mode: "per-task-pr",
    });
    expect(land2.ok).toBe(true);
    expect(land2.action).toBe("landed");
    expect(land2.targetBranch).toBe("main");
    expect(fs.existsSync(wt2.worktreePath!)).toBe(false);
    expect(git(repo, ["branch", "--list", wt2.worktreeBranch!])).toBe("");
  });

  it("handles no-diff worktree (worker edited parent repo directly, leaving parent dirty) and missing-dir cases safely", () => {
    const repo = initGitRepo();
    const worktreesDir = makeTempDir("conductor-wt-nodiff-");

    // Case 1: Worker edited parent repo directly -> parent is dirty, worktree has 0 commits & 0 uncommitted changes
    const wtNoDiff = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "nodiff01",
      taskNumber: 1,
    });
    fs.writeFileSync(path.join(repo, "direct-parent-edit.txt"), "edited parent directly\n", "utf8");

    const landNoDiff = landTaskWorktree({
      parentPath: repo,
      worktreePath: wtNoDiff.worktreePath!,
      worktreeBranch: wtNoDiff.worktreeBranch!,
      baseBranch: wtNoDiff.baseBranch,
      baseCommit: wtNoDiff.baseCommit,
      taskTitle: "Direct Parent Edit Task",
      taskNumber: 1,
      taskId: "nodiff01",
      mode: "feature-branch",
    });
    expect(landNoDiff.ok).toBe(true);
    expect(landNoDiff.action).toBe("noop");
    expect(fs.existsSync(wtNoDiff.worktreePath!)).toBe(false);
    expect(git(repo, ["branch", "--list", wtNoDiff.worktreeBranch!])).toBe("");
    // Parent's direct edit is completely preserved
    expect(fs.readFileSync(path.join(repo, "direct-parent-edit.txt"), "utf8")).toBe(
      "edited parent directly\n",
    );
    fs.rmSync(path.join(repo, "direct-parent-edit.txt"));

    // Case 2: Worktree dir deleted externally AFTER branch was merged -> succeeds & cleans up branch
    const wtDeletedMerged = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "delmerg1",
      taskNumber: 2,
    });
    fs.writeFileSync(path.join(wtDeletedMerged.worktreePath!, "gone-wt.txt"), "merged\n", "utf8");
    git(wtDeletedMerged.worktreePath!, ["add", "gone-wt.txt"]);
    git(wtDeletedMerged.worktreePath!, ["commit", "-m", "Commit before external wt removal"]);
    git(repo, ["merge", "--ff-only", wtDeletedMerged.worktreeBranch!]);
    git(repo, ["worktree", "remove", "--force", wtDeletedMerged.worktreePath!]);

    const landDeletedMerged = landTaskWorktree({
      parentPath: repo,
      worktreePath: wtDeletedMerged.worktreePath!,
      worktreeBranch: wtDeletedMerged.worktreeBranch!,
      baseBranch: wtDeletedMerged.baseBranch,
      baseCommit: wtDeletedMerged.baseCommit,
      taskTitle: "Externally removed merged WT",
      taskNumber: 2,
      taskId: "delmerg1",
      mode: "feature-branch",
    });
    expect(landDeletedMerged.ok).toBe(true);
    expect(landDeletedMerged.action).toBe("landed");
    expect(git(repo, ["branch", "--list", wtDeletedMerged.worktreeBranch!])).toBe("");

    // Case 3: Worktree dir deleted externally while branch STILL has unmerged commits -> must NOT falsely mark landed
    const wtDeletedUnmerged = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "delunm01",
      taskNumber: 3,
    });
    fs.writeFileSync(path.join(wtDeletedUnmerged.worktreePath!, "unmerged.txt"), "keep\n", "utf8");
    git(wtDeletedUnmerged.worktreePath!, ["add", "unmerged.txt"]);
    git(wtDeletedUnmerged.worktreePath!, ["commit", "-m", "Unmerged commit"]);
    git(repo, ["worktree", "remove", "--force", wtDeletedUnmerged.worktreePath!]);

    const landDeletedUnmerged = landTaskWorktree({
      parentPath: repo,
      worktreePath: wtDeletedUnmerged.worktreePath!,
      worktreeBranch: wtDeletedUnmerged.worktreeBranch!,
      baseBranch: wtDeletedUnmerged.baseBranch,
      baseCommit: wtDeletedUnmerged.baseCommit,
      taskTitle: "Externally removed unmerged WT",
      taskNumber: 3,
      taskId: "delunm01",
      mode: "feature-branch",
    });
    expect(landDeletedUnmerged.ok).toBe(false);
    expect(landDeletedUnmerged.action).toBe("error");
    expect(git(repo, ["branch", "--list", wtDeletedUnmerged.worktreeBranch!])).not.toBe("");
    git(repo, ["branch", "-D", wtDeletedUnmerged.worktreeBranch!]);
  });

  it("parses porcelain -z status and detects exact, rename, D/F, and case-insensitive path overlaps", () => {
    const raw =
      "?? notes/local draft.txt\0 M src/app.ts\0R  src/renamed.ts\0src/old.ts\0UU conflict.txt\0";
    const entries = parsePorcelainStatusZ(raw);
    expect(entries).toEqual([
      { statusCode: "??", untracked: true, unmerged: false, path: "notes/local draft.txt" },
      { statusCode: " M", untracked: false, unmerged: false, path: "src/app.ts" },
      {
        statusCode: "R ",
        untracked: false,
        unmerged: false,
        path: "src/renamed.ts",
        originalPath: "src/old.ts",
      },
      { statusCode: "UU", untracked: false, unmerged: true, path: "conflict.txt" },
    ]);

    expect(pathsOverlap("src/a.ts", "src/a.ts")).toBe(true);
    expect(pathsOverlap("src/a.ts", "src/b.ts")).toBe(false);
    expect(pathsOverlap("dir/file.txt", "dir")).toBe(true);
    expect(pathsOverlap("dir", "dir/file.txt")).toBe(true);
    expect(pathsOverlap("dir2/file.txt", "dir")).toBe(false);
    expect(pathsOverlap("Src/App.ts", "src/app.ts", false)).toBe(false);
    expect(pathsOverlap("Src/App.ts", "src/app.ts", true)).toBe(true);

    const overlapRenameOld = findOverlappingParentDirtyPaths(entries, ["src/old.ts"]);
    expect(overlapRenameOld.overlappingPaths).toEqual(["src/old.ts"]);
    expect(overlapRenameOld.unmergedPaths).toEqual(["conflict.txt"]);

    const overlapCaseInsensitive = findOverlappingParentDirtyPaths(
      [{ statusCode: "??", untracked: true, unmerged: false, path: "Docs/Guide.md" }],
      ["docs/guide.md"],
      { caseInsensitive: true },
    );
    expect(overlapCaseInsensitive.overlappingPaths).toEqual(["Docs/Guide.md"]);
  });

  it("allows landing when parent repo has disjoint untracked, modified, or staged files without disturbing them", () => {
    const repo = initGitRepo();
    const worktreesDir = makeTempDir("conductor-wt-disjoint-");

    fs.writeFileSync(path.join(repo, "tracked-local.txt"), "original local\n", "utf8");
    fs.writeFileSync(path.join(repo, "staged-local.txt"), "original staged\n", "utf8");
    git(repo, ["add", "tracked-local.txt", "staged-local.txt"]);
    git(repo, ["commit", "-m", "add tracked files"]);

    // Case 1 (feature-branch mode): disjoint untracked (top-level + nested dir), modified, and staged changes in BOTH land worktree and parent repo
    const wt1 = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "disj1111",
      taskNumber: 1,
    });
    expect(wt1.created).toBe(true);
    const landWt = wt1.landWorktreePath!;

    // Worker adds a new file under shared directory `nested/` and modifies README.md (left uncommitted in wt1 to verify worktree auto-commit still works)
    fs.mkdirSync(path.join(wt1.worktreePath!, "nested"), { recursive: true });
    fs.writeFileSync(path.join(wt1.worktreePath!, "nested", "from-task1.txt"), "task1\n", "utf8");
    fs.writeFileSync(path.join(wt1.worktreePath!, "README.md"), "# Updated by Task 1\n", "utf8");

    // Land worktree has disjoint untracked (top-level + sibling inside `nested/`), unstaged modified, staged modified, and staged new file
    fs.writeFileSync(path.join(landWt, "untracked-wip.txt"), "keep untracked\n", "utf8");
    fs.mkdirSync(path.join(landWt, "nested"), { recursive: true });
    fs.writeFileSync(path.join(landWt, "nested", "local-only.txt"), "keep nested untracked\n", "utf8");
    fs.writeFileSync(path.join(landWt, "tracked-local.txt"), "unstaged edit in land\n", "utf8");
    fs.writeFileSync(path.join(landWt, "staged-local.txt"), "staged edit in land\n", "utf8");
    fs.writeFileSync(path.join(landWt, "staged-new.txt"), "brand new staged file\n", "utf8");
    git(landWt, ["add", "staged-local.txt", "staged-new.txt"]);

    // Parent repo also has local WIP that must stay completely untouched on main
    fs.writeFileSync(path.join(repo, "untracked-wip.txt"), "keep untracked\n", "utf8");
    fs.writeFileSync(path.join(repo, "tracked-local.txt"), "unstaged edit in parent\n", "utf8");
    fs.writeFileSync(path.join(repo, "staged-local.txt"), "staged edit in parent\n", "utf8");
    git(repo, ["add", "staged-local.txt"]);

    const land1 = landTaskWorktree({
      parentPath: repo,
      worktreePath: wt1.worktreePath!,
      worktreeBranch: wt1.worktreeBranch!,
      baseBranch: wt1.baseBranch,
      baseCommit: wt1.baseCommit,
      taskTitle: "Disjoint Feature Branch",
      taskNumber: 1,
      taskId: "disj1111",
      mode: "feature-branch",
    });

    expect(land1.ok).toBe(true);
    expect(land1.action).toBe("landed");
    expect(land1.targetBranch).toBe("conductor/land");
    expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    expect(git(landWt, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("conductor/land");
    expect(fs.existsSync(wt1.worktreePath!)).toBe(false);

    // Incoming changes landed cleanly into land worktree
    expect(fs.readFileSync(path.join(landWt, "nested", "from-task1.txt"), "utf8")).toBe("task1\n");
    expect(fs.readFileSync(path.join(landWt, "README.md"), "utf8")).toBe("# Updated by Task 1\n");

    // All land worktree disjoint untracked / modified / staged changes remain 100% intact
    expect(fs.readFileSync(path.join(landWt, "untracked-wip.txt"), "utf8")).toBe("keep untracked\n");
    expect(fs.readFileSync(path.join(landWt, "nested", "local-only.txt"), "utf8")).toBe(
      "keep nested untracked\n",
    );
    expect(fs.readFileSync(path.join(landWt, "tracked-local.txt"), "utf8")).toBe(
      "unstaged edit in land\n",
    );
    expect(fs.readFileSync(path.join(landWt, "staged-local.txt"), "utf8")).toBe(
      "staged edit in land\n",
    );
    expect(fs.readFileSync(path.join(landWt, "staged-new.txt"), "utf8")).toBe(
      "brand new staged file\n",
    );
    const landStatusAfter1 = git(landWt, ["status", "--porcelain=v1", "-uall"]);
    expect(landStatusAfter1).toContain("?? untracked-wip.txt");
    expect(landStatusAfter1).toContain("?? nested/local-only.txt");
    expect(landStatusAfter1).toContain(" M tracked-local.txt");
    expect(landStatusAfter1).toContain("M  staged-local.txt");
    expect(landStatusAfter1).toContain("A  staged-new.txt");

    // Case 2 (direct mode): still lands cleanly onto parent repo preserving parent WIP
    const wt2 = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "disj2222",
      taskNumber: 2,
      mode: "direct",
    });
    fs.writeFileSync(path.join(wt2.worktreePath!, "from-task2.txt"), "task2 direct\n", "utf8");

    const land2 = landTaskWorktree({
      parentPath: repo,
      worktreePath: wt2.worktreePath!,
      worktreeBranch: wt2.worktreeBranch!,
      baseBranch: wt2.baseBranch,
      baseCommit: wt2.baseCommit,
      taskTitle: "Disjoint Direct",
      taskNumber: 2,
      taskId: "disj2222",
      mode: "direct",
    });
    expect(land2.ok).toBe(true);
    expect(land2.action).toBe("landed");
    expect(fs.readFileSync(path.join(repo, "from-task2.txt"), "utf8")).toBe("task2 direct\n");
    expect(fs.readFileSync(path.join(repo, "untracked-wip.txt"), "utf8")).toBe("keep untracked\n");
    expect(fs.readFileSync(path.join(repo, "tracked-local.txt"), "utf8")).toBe(
      "unstaged edit in parent\n",
    );
    expect(fs.readFileSync(path.join(repo, "staged-local.txt"), "utf8")).toBe(
      "staged edit in parent\n",
    );
  });

  it("blocks landing and reports conflicting paths when target worktree/repo has overlapping untracked, modified, staged, or D/F files", () => {
    const repo = initGitRepo();
    const worktreesDir = makeTempDir("conductor-wt-overlap-");

    fs.writeFileSync(path.join(repo, "existing.txt"), "base existing\n", "utf8");
    git(repo, ["add", "existing.txt"]);
    git(repo, ["commit", "-m", "add existing.txt"]);
    const initialHead = git(repo, ["rev-parse", "HEAD"]);

    // Case 1 (feature-branch): Overlapping untracked file inside Layer-2 land worktree
    const wtUntracked = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "ovuntr01",
      taskNumber: 1,
    });
    const landWt = wtUntracked.landWorktreePath!;
    fs.mkdirSync(path.join(wtUntracked.worktreePath!, "sub"), { recursive: true });
    fs.writeFileSync(path.join(wtUntracked.worktreePath!, "sub", "collide.txt"), "from wt\n", "utf8");

    fs.mkdirSync(path.join(landWt, "sub"), { recursive: true });
    fs.writeFileSync(path.join(landWt, "sub", "collide.txt"), "land untracked\n", "utf8");

    const resUntracked = landTaskWorktree({
      parentPath: repo,
      worktreePath: wtUntracked.worktreePath!,
      worktreeBranch: wtUntracked.worktreeBranch!,
      baseBranch: wtUntracked.baseBranch,
      baseCommit: wtUntracked.baseCommit,
      taskTitle: "Overlap Untracked",
      taskNumber: 1,
      taskId: "ovuntr01",
      mode: "feature-branch",
    });
    expect(resUntracked.ok).toBe(false);
    expect(resUntracked.action).toBe("error");
    expect(resUntracked.message).toContain("sub/collide.txt");
    expect(git(repo, ["rev-parse", "HEAD"])).toBe(initialHead);
    expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    expect(git(landWt, ["rev-parse", "HEAD"])).toBe(initialHead);
    expect(fs.readFileSync(path.join(landWt, "sub", "collide.txt"), "utf8")).toBe("land untracked\n");
    expect(fs.existsSync(wtUntracked.worktreePath!)).toBe(true);
    fs.rmSync(path.join(landWt, "sub"), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });

    // Case 2: Directory/file conflict (land worktree has untracked file `sub`, incoming adds `sub/collide.txt`)
    fs.writeFileSync(path.join(landWt, "sub"), "land file blocking dir\n", "utf8");
    const resDf = landTaskWorktree({
      parentPath: repo,
      worktreePath: wtUntracked.worktreePath!,
      worktreeBranch: wtUntracked.worktreeBranch!,
      baseBranch: wtUntracked.baseBranch,
      baseCommit: wtUntracked.baseCommit,
      taskTitle: "Overlap DF",
      taskNumber: 1,
      taskId: "ovuntr01",
      mode: "feature-branch",
    });
    expect(resDf.ok).toBe(false);
    expect(resDf.action).toBe("error");
    expect(resDf.message).toContain("sub");
    expect(fs.readFileSync(path.join(landWt, "sub"), "utf8")).toBe("land file blocking dir\n");
    fs.rmSync(path.join(landWt, "sub"));
    removeTaskWorktree({
      parentPath: repo,
      worktreePath: wtUntracked.worktreePath,
      worktreeBranch: wtUntracked.worktreeBranch,
      deleteBranch: true,
    });

    // Case 3 (direct mode): Overlapping modified (unstaged) and staged tracked file in parent repo
    const wtMod = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "ovmod002",
      taskNumber: 2,
      mode: "direct",
    });
    fs.writeFileSync(path.join(wtMod.worktreePath!, "existing.txt"), "wt edit\n", "utf8");

    // 3a: unstaged modified in parent
    fs.writeFileSync(path.join(repo, "existing.txt"), "parent unstaged edit\n", "utf8");
    const resMod = landTaskWorktree({
      parentPath: repo,
      worktreePath: wtMod.worktreePath!,
      worktreeBranch: wtMod.worktreeBranch!,
      baseBranch: wtMod.baseBranch,
      baseCommit: wtMod.baseCommit,
      taskTitle: "Overlap Modified",
      taskNumber: 2,
      taskId: "ovmod002",
      mode: "direct",
    });
    expect(resMod.ok).toBe(false);
    expect(resMod.action).toBe("error");
    expect(resMod.message).toContain("existing.txt");
    expect(fs.readFileSync(path.join(repo, "existing.txt"), "utf8")).toBe("parent unstaged edit\n");
    expect(git(repo, ["rev-parse", "HEAD"])).toBe(initialHead);

    // 3b: staged modified in parent
    git(repo, ["add", "existing.txt"]);
    const resStaged = landTaskWorktree({
      parentPath: repo,
      worktreePath: wtMod.worktreePath!,
      worktreeBranch: wtMod.worktreeBranch!,
      baseBranch: wtMod.baseBranch,
      baseCommit: wtMod.baseCommit,
      taskTitle: "Overlap Staged",
      taskNumber: 2,
      taskId: "ovmod002",
      mode: "direct",
    });
    expect(resStaged.ok).toBe(false);
    expect(resStaged.action).toBe("error");
    expect(resStaged.message).toContain("existing.txt");
    expect(git(repo, ["diff", "--cached", "--name-only"])).toBe("existing.txt");
    expect(fs.readFileSync(path.join(repo, "existing.txt"), "utf8")).toBe("parent unstaged edit\n");

    // Cleanup
    git(repo, ["reset", "--hard", "HEAD"]);
    removeTaskWorktree({
      parentPath: repo,
      worktreePath: wtMod.worktreePath,
      worktreeBranch: wtMod.worktreeBranch,
      deleteBranch: true,
    });
  });

  it("keeps strict protection for untracked/uncommitted files inside the task worktree itself", () => {
    const repo = initGitRepo();
    const worktreesDir = makeTempDir("conductor-wt-strict-");

    const wt = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "wtprot01",
      taskNumber: 1,
    });
    expect(wt.created).toBe(true);

    // Untracked file only inside worktree (never git-added by worker)
    fs.writeFileSync(path.join(wt.worktreePath!, "artifact.txt"), "important output\n", "utf8");

    // evaluateWorktreeLandState must NOT treat it as no_changes or alreadyMerged
    const evalState = evaluateWorktreeLandState({
      parentPath: repo,
      worktreePath: wt.worktreePath,
      worktreeBranch: wt.worktreeBranch,
      baseBranch: wt.baseBranch,
      baseCommit: wt.baseCommit,
    });
    expect(evalState.worktreeDirty).toBe(true);
    expect(evalState.noChanges).toBe(false);
    expect(evalState.alreadyMerged).toBe(false);

    // Landing must auto-commit and bring the worktree untracked file into parent repo
    const landRes = landTaskWorktree({
      parentPath: repo,
      worktreePath: wt.worktreePath!,
      worktreeBranch: wt.worktreeBranch!,
      baseBranch: wt.baseBranch,
      baseCommit: wt.baseCommit,
      taskTitle: "Preserve Worktree Artifact",
      taskNumber: 1,
      taskId: "wtprot01",
      mode: "direct",
    });
    expect(landRes.ok).toBe(true);
    expect(landRes.action).toBe("landed");
    expect(fs.readFileSync(path.join(repo, "artifact.txt"), "utf8")).toBe("important output\n");
  });
});

describe("Default Branch Safe Auto-Sync on createTaskWorktree", () => {
  function initRepoWithBareRemote(options?: { branch?: string; setOriginHead?: boolean }): {
    bareRemote: string;
    repo: string;
    peer: string;
    initialCommit: string;
  } {
    const branch = options?.branch ?? "main";
    const bareRemote = makeTempDir("conductor-bare-");
    git(bareRemote, ["init", "--bare"]);
    git(bareRemote, ["symbolic-ref", "HEAD", `refs/heads/${branch}`]);

    const repo = initGitRepo({ branch });
    git(repo, ["remote", "add", "origin", bareRemote]);
    git(repo, ["push", "-u", "origin", branch]);
    if (options?.setOriginHead !== false) {
      git(repo, ["remote", "set-head", "origin", branch]);
    }
    const initialCommit = git(repo, ["rev-parse", "HEAD"]);

    // Second clone ("peer") to push new commits to the bare remote
    const peer = makeTempDir("conductor-peer-");
    execFileSync("git", ["clone", bareRemote, peer], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    git(peer, ["config", "user.name", "Peer User"]);
    git(peer, ["config", "user.email", "peer@example.com"]);
    git(peer, ["checkout", branch]);

    return { bareRemote, repo, peer, initialCommit };
  }

  function pushPeerCommit(peer: string, fileName: string, content: string, message: string): string {
    fs.writeFileSync(path.join(peer, fileName), content, "utf8");
    git(peer, ["add", fileName]);
    git(peer, ["commit", "-m", message]);
    const branch = git(peer, ["rev-parse", "--abbrev-ref", "HEAD"]);
    git(peer, ["push", "origin", branch]);
    return git(peer, ["rev-parse", "HEAD"]);
  }

  it("fast-forwards clean default branch from remote before creating worktree, then reports up_to_date when already synced", () => {
    const { repo, peer, initialCommit } = initRepoWithBareRemote();
    const remoteCommit = pushPeerCommit(peer, "remote-update.txt", "from remote\n", "remote update");
    expect(remoteCommit).not.toBe(initialCommit);

    const worktreesDir = makeTempDir("conductor-wt-sync-ff-");
    const wt1 = createTaskWorktree({
      projectPath: repo,
      projectName: "sync-demo",
      worktreesBaseDir: worktreesDir,
      taskId: "syncff01",
      taskNumber: 1,
    });

    expect(wt1.created).toBe(true);
    expect(wt1.baseBranch).toBe("main");
    expect(wt1.baseCommit).toBe(remoteCommit);
    expect(wt1.defaultBranchSync?.status).toBe("updated");
    expect(wt1.defaultBranchSync?.reason).toBe("fast_forwarded");
    expect(wt1.defaultBranchSync?.beforeCommit).toBe(initialCommit);
    expect(wt1.defaultBranchSync?.afterCommit).toBe(remoteCommit);
    expect(wt1.defaultBranchSync?.remoteRef).toBe("origin/main");

    // Parent repo and new worktree both have the remote commit
    expect(git(repo, ["rev-parse", "HEAD"])).toBe(remoteCommit);
    expect(fs.readFileSync(path.join(repo, "remote-update.txt"), "utf8")).toBe("from remote\n");
    expect(fs.readFileSync(path.join(wt1.worktreePath!, "remote-update.txt"), "utf8")).toBe(
      "from remote\n",
    );

    // Second task when already up to date reports up_to_date cleanly
    const wt2 = createTaskWorktree({
      projectPath: repo,
      projectName: "sync-demo",
      worktreesBaseDir: worktreesDir,
      taskId: "syncff02",
      taskNumber: 2,
    });
    expect(wt2.created).toBe(true);
    expect(wt2.baseCommit).toBe(remoteCommit);
    expect(wt2.defaultBranchSync?.status).toBe("up_to_date");
    expect(wt2.defaultBranchSync?.reason).toBe("already_up_to_date");
  });

  it("respects custom origin/HEAD default branch (e.g. develop) and skips non-default branches", () => {
    const { repo, peer, initialCommit } = initRepoWithBareRemote({
      branch: "develop",
      setOriginHead: true,
    });
    const remoteCommit = pushPeerCommit(peer, "dev-file.txt", "develop update\n", "dev update");

    const worktreesDir = makeTempDir("conductor-wt-sync-dev-");
    const wt = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "syncdev1",
      taskNumber: 1,
    });

    expect(wt.created).toBe(true);
    expect(wt.baseBranch).toBe("develop");
    expect(wt.baseCommit).toBe(remoteCommit);
    expect(wt.defaultBranchSync?.status).toBe("updated");
    expect(wt.defaultBranchSync?.reason).toBe("fast_forwarded");
    expect(wt.defaultBranchSync?.beforeCommit).toBe(initialCommit);
    expect(wt.defaultBranchSync?.afterCommit).toBe(remoteCommit);
  });

  it("skips auto-sync when parent working tree is dirty (modified or untracked) and preserves local changes", () => {
    const { repo, peer, initialCommit } = initRepoWithBareRemote();
    const remoteCommit = pushPeerCommit(peer, "remote-only.txt", "remote\n", "remote commit");
    expect(remoteCommit).not.toBe(initialCommit);

    // Dirty parent with an untracked file
    fs.writeFileSync(path.join(repo, "wip.txt"), "uncommitted wip\n", "utf8");

    const worktreesDir = makeTempDir("conductor-wt-sync-dirty-");
    const wt = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "syncdir1",
      taskNumber: 1,
    });

    expect(wt.created).toBe(true);
    expect(wt.baseCommit).toBe(initialCommit);
    expect(wt.defaultBranchSync?.status).toBe("skipped");
    expect(wt.defaultBranchSync?.reason).toBe("dirty_working_tree");
    // Parent stays on initialCommit and preserves uncommitted file
    expect(git(repo, ["rev-parse", "HEAD"])).toBe(initialCommit);
    expect(fs.readFileSync(path.join(repo, "wip.txt"), "utf8")).toBe("uncommitted wip\n");
    expect(fs.existsSync(path.join(repo, "remote-only.txt"))).toBe(false);
  });

  it("skips auto-sync when parent is checked out on a non-default working branch", () => {
    const { repo, peer, initialCommit } = initRepoWithBareRemote();
    pushPeerCommit(peer, "remote-main.txt", "new on main\n", "remote main");

    git(repo, ["checkout", "-b", "feat/custom-work"]);
    const worktreesDir = makeTempDir("conductor-wt-sync-branch-");
    const wt = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "syncbr01",
      taskNumber: 1,
    });

    expect(wt.created).toBe(true);
    expect(wt.baseBranch).toBe("feat/custom-work");
    expect(wt.baseCommit).toBe(initialCommit);
    expect(wt.defaultBranchSync?.status).toBe("skipped");
    expect(wt.defaultBranchSync?.reason).toBe("not_default_branch");
    expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("feat/custom-work");
    expect(git(repo, ["rev-parse", "HEAD"])).toBe(initialCommit);
  });

  it("skips auto-sync cleanly when default branch has diverged or is locally ahead without merging", () => {
    const { repo, peer } = initRepoWithBareRemote();
    // Create a local-only commit on main first (local_ahead)
    fs.writeFileSync(path.join(repo, "local-only.txt"), "local commit\n", "utf8");
    git(repo, ["add", "local-only.txt"]);
    git(repo, ["commit", "-m", "local commit on main"]);
    const localHead = git(repo, ["rev-parse", "HEAD"]);

    const worktreesDir = makeTempDir("conductor-wt-sync-div-");
    const wtAhead = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "syncah01",
      taskNumber: 1,
    });
    expect(wtAhead.created).toBe(true);
    expect(wtAhead.baseCommit).toBe(localHead);
    expect(wtAhead.defaultBranchSync?.status).toBe("skipped");
    expect(wtAhead.defaultBranchSync?.reason).toBe("local_ahead");

    // Now push an independent commit from peer so local & remote diverge
    pushPeerCommit(peer, "remote-div.txt", "remote diverged\n", "remote diverged");
    const wtDiverged = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "syncdv01",
      taskNumber: 2,
    });

    expect(wtDiverged.created).toBe(true);
    expect(wtDiverged.baseCommit).toBe(localHead);
    expect(wtDiverged.defaultBranchSync?.status).toBe("skipped");
    expect(wtDiverged.defaultBranchSync?.reason).toBe("diverged");
    expect(git(repo, ["rev-parse", "HEAD"])).toBe(localHead);
    expect(git(repo, ["status", "--porcelain"])).toBe("");
  });

  it("proceeds without blocking when git fetch fails (broken remote) or times out", () => {
    const repo = initGitRepo();
    const initialCommit = git(repo, ["rev-parse", "HEAD"]);
    const missingRemote = path.join(makeTempDir("conductor-missing-"), "does-not-exist.git");
    git(repo, ["remote", "add", "origin", missingRemote]);

    const worktreesDir = makeTempDir("conductor-wt-sync-fail-");
    const wtFail = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "syncfl01",
      taskNumber: 1,
    });

    expect(wtFail.created).toBe(true);
    expect(wtFail.baseCommit).toBe(initialCommit);
    expect(wtFail.defaultBranchSync?.status).toBe("skipped");
    expect(wtFail.defaultBranchSync?.reason).toBe("fetch_failed");

    // Test timeout handling with a slow local upload-pack wrapper script
    if (process.platform !== "win32") {
      const { repo: slowRepo, initialCommit: slowHead } = initRepoWithBareRemote();
      const slowUploadPack = path.join(makeTempDir("conductor-slow-bin-"), "slow-upload-pack.sh");
      fs.writeFileSync(slowUploadPack, "#!/bin/sh\nsleep 2\nexec git-upload-pack \"$@\"\n", {
        mode: 0o755,
      });
      git(slowRepo, ["config", "remote.origin.uploadpack", slowUploadPack]);

      const wtTimeout = createTaskWorktree({
        projectPath: slowRepo,
        worktreesBaseDir: worktreesDir,
        taskId: "syncto01",
        taskNumber: 2,
        syncFetchTimeoutMs: 250,
      });

      expect(wtTimeout.created).toBe(true);
      expect(wtTimeout.baseCommit).toBe(slowHead);
      expect(wtTimeout.defaultBranchSync?.status).toBe("skipped");
      expect(wtTimeout.defaultBranchSync?.reason).toBe("fetch_timeout");
    }
  });

  it("tracks defaultBranchSync metadata and activity in ConductorController and refreshes project branches on focus", () => {
    const { repo, peer, initialCommit } = initRepoWithBareRemote();
    const remoteCommit = pushPeerCommit(peer, "synced-ctrl.txt", "hello\n", "ctrl sync");

    const dataDir = makeTempDir("conductor-ctrl-sync-");
    const store = new StateStore(dataDir);
    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
    });
    const project = controller.registerProject(repo, "sync-ctrl-proj")!;
    expect(project.gitBranch).toBe("main");

    // Seed a task and provision worktree through controller
    const taskId = "task-sync-ctrl-1";
    (controller as unknown as { tasks: Array<Record<string, unknown>> }).tasks = [
      {
        id: taskId,
        taskNumber: 1,
        title: "Verify sync metadata",
        summary: "",
        projectId: project.id,
        projectName: project.name,
        projectPath: project.path,
        status: "running",
        currentStep: null,
        workerThreadId: null,
        activeTurnId: null,
        previewURL: null,
        latestOutput: "",
        activities: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];

    const wt = controller.provisionWorktreeForTask(taskId, project);
    expect(wt.created).toBe(true);
    expect(wt.defaultBranchSync?.status).toBe("updated");
    expect(wt.defaultBranchSync?.beforeCommit).toBe(initialCommit);
    expect(wt.defaultBranchSync?.afterCommit).toBe(remoteCommit);

    const snapshot = controller.getSnapshot();
    const savedTask = snapshot.tasks.find((t) => t.id === taskId)!;
    expect(savedTask.defaultBranchSync?.status).toBe("updated");
    expect(savedTask.defaultBranchSync?.reason).toBe("fast_forwarded");
    expect(savedTask.baseCommit).toBe(remoteCommit);
    expect(
      savedTask.activities.some(
        (a) => a.kind === "system" && a.title.includes("デフォルトブランチ自動同期"),
      ),
    ).toBe(true);

    // Switch parent repo branch externally and verify refreshProjectBranches reflects it
    git(repo, ["checkout", "-b", "feat/external-switch"]);
    const changed = controller.refreshProjectBranches({ force: true });
    expect(changed).toBe(true);
    const updatedProject = controller.getSnapshot().projects.find((p) => p.id === project.id)!;
    expect(updatedProject.gitBranch).toBe("feat/external-switch");
  });
});

describe("TCC / EPERM permission error separation & silent worktree fallback prevention", () => {
  it("classifies EPERM / Operation not permitted / Permission denied separately from not_git_repo in inspectGitRepoRoot, createTaskWorktree, and landTaskWorktree", () => {
    const repo = initGitRepo();
    const worktreesDir = makeTempDir("conductor-eperm-wt-");

    // 1. Direct helper checks
    expect(isPermissionDeniedError("fatal: cannot change to '/Users/x/Documents/repo': Operation not permitted")).toBe(true);
    expect(isPermissionDeniedError("fatal: failed to stat '.git': Permission denied")).toBe(true);
    expect(isPermissionDeniedError({ code: "EPERM", message: "operation not permitted" })).toBe(true);
    expect(isPermissionDeniedError({ errnoCode: "EACCES", stderr: "" })).toBe(true);
    expect(isPermissionDeniedError("fatal: not a git repository (or any of the parent directories): .git")).toBe(false);

    // 2. Directory access probe returns EPERM (macOS TCC denial on ~/Documents)
    const dirDeniedDeps = {
      probeDirectoryReadable: () => ({
        ok: false as const,
        permissionDenied: true,
        error: "EPERM: operation not permitted, scandir '/Users/me/Documents/repo'",
      }),
    };
    const probeDirDenied = inspectGitRepoRoot(repo, dirDeniedDeps);
    expect(probeDirDenied).toMatchObject({ ok: false, reason: "permission_denied" });

    const createDirDenied = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "eperm-dir-1",
      gitDeps: dirDeniedDeps,
    });
    expect(createDirDenied.created).toBe(false);
    expect(createDirDenied.reason).toBe("permission_denied");
    expect(createDirDenied.error).toContain("アクセス権限エラー");

    const landDirDenied = landTaskWorktree({
      parentPath: repo,
      worktreePath: path.join(worktreesDir, "wt-1"),
      worktreeBranch: "conductor/task-eperm",
      taskTitle: "Test",
      taskNumber: 1,
      taskId: "eperm-dir-1",
      mode: "feature-branch",
      gitDeps: dirDeniedDeps,
    });
    expect(landDirDenied.ok).toBe(false);
    expect(landDirDenied.action).toBe("error");
    expect(landDirDenied.errorCode).toBe("permission_denied");
    expect(landDirDenied.message).toContain("アクセス権限エラー");
    expect(landDirDenied.message).not.toContain("Git リポジトリではありません");

    // 3. git rev-parse stderr reports Operation not permitted / Permission denied
    for (const stderr of [
      "fatal: cannot change to '/Users/me/Documents/repo': Operation not permitted",
      "fatal: Unable to read current working directory: Operation not permitted",
      "fatal: failed to stat '/Users/me/Documents/repo/.git': Permission denied",
    ]) {
      const gitDeniedDeps = {
        probeDirectoryReadable: () => ({ ok: true as const }),
        runGit: () => ({ ok: false, stdout: "", stderr, exitCode: 128 }),
      };
      expect(inspectGitRepoRoot(repo, gitDeniedDeps)).toMatchObject({
        ok: false,
        reason: "permission_denied",
      });
      const wtRes = createTaskWorktree({
        projectPath: repo,
        worktreesBaseDir: worktreesDir,
        taskId: "eperm-git-1",
        gitDeps: gitDeniedDeps,
      });
      expect(wtRes.created).toBe(false);
      expect(wtRes.reason).toBe("permission_denied");

      const landRes = landTaskWorktree({
        parentPath: repo,
        worktreePath: path.join(worktreesDir, "wt-1"),
        worktreeBranch: "conductor/task-eperm",
        taskTitle: "Test",
        taskNumber: 1,
        taskId: "eperm-git-1",
        mode: "feature-branch",
        gitDeps: gitDeniedDeps,
      });
      expect(landRes.errorCode).toBe("permission_denied");
      expect(landRes.message).not.toContain("Git リポジトリではありません");
    }

    // 4. git worktree add itself fails with Operation not permitted -> classified as permission_denied
    const wtAddDeniedDeps = {
      probeDirectoryReadable: () => ({ ok: true as const }),
      runGit: (_cwd: string, args: string[]) => {
        if (args[0] === "rev-parse" && args[1] === "--is-inside-work-tree") {
          return { ok: true, stdout: "true", stderr: "", exitCode: 0 };
        }
        if (args[0] === "rev-parse" && args[1] === "--show-toplevel") {
          return { ok: true, stdout: repo, stderr: "", exitCode: 0 };
        }
        if (args[0] === "rev-parse" && args[1] === "--verify") {
          return { ok: true, stdout: "abcdef1234567890", stderr: "", exitCode: 0 };
        }
        if (args[0] === "rev-parse" && args[1] === "--abbrev-ref") {
          return { ok: true, stdout: "main", stderr: "", exitCode: 0 };
        }
        if (args[0] === "worktree" && args[1] === "add") {
          return {
            ok: false,
            stdout: "",
            stderr: "fatal: could not create worktree dir: Operation not permitted",
            exitCode: 128,
          };
        }
        return { ok: true, stdout: "", stderr: "", exitCode: 0 };
      },
    };
    const wtAddDenied = createTaskWorktree({
      projectPath: repo,
      worktreesBaseDir: worktreesDir,
      taskId: "eperm-add-1",
      gitDeps: wtAddDeniedDeps,
    });
    expect(wtAddDenied.created).toBe(false);
    expect(wtAddDenied.reason).toBe("permission_denied");

    // 5. Genuine non-git directory still returns not_git_repo cleanly
    const plainDir = makeTempDir("conductor-non-git-");
    expect(inspectGitRepoRoot(plainDir)).toMatchObject({ ok: false, reason: "not_git_repo" });
    const plainLand = landTaskWorktree({
      parentPath: plainDir,
      worktreePath: path.join(worktreesDir, "wt-1"),
      worktreeBranch: "conductor/task-plain",
      taskTitle: "Plain",
      taskNumber: 1,
      taskId: "plain-1",
      mode: "feature-branch",
    });
    expect(plainLand.ok).toBe(false);
    expect(plainLand.errorCode).toBe("not_git_repo");
    expect(plainLand.message).toBe("親ディレクトリが Git リポジトリではありません。");
  });

  it("classifies an OS-level unreadable git repo (chmod 000 on non-root POSIX) as permission_denied", () => {
    if (process.platform === "win32" || (typeof process.getuid === "function" && process.getuid() === 0)) {
      return;
    }
    const repo = initGitRepo();
    const worktreesDir = makeTempDir("conductor-chmod-wt-");
    fs.chmodSync(repo, 0o000);
    try {
      const probe = inspectGitRepoRoot(repo);
      expect(probe).toMatchObject({ ok: false, reason: "permission_denied" });

      const createRes = createTaskWorktree({
        projectPath: repo,
        worktreesBaseDir: worktreesDir,
        taskId: "chmod000",
      });
      expect(createRes.created).toBe(false);
      expect(createRes.reason).toBe("permission_denied");

      const landRes = landTaskWorktree({
        parentPath: repo,
        worktreePath: path.join(worktreesDir, "wt-chmod"),
        worktreeBranch: "conductor/task-chmod",
        taskTitle: "Chmod test",
        taskNumber: 1,
        taskId: "chmod000",
        mode: "feature-branch",
      });
      expect(landRes.ok).toBe(false);
      expect(landRes.errorCode).toBe("permission_denied");
      expect(landRes.message).not.toContain("Git リポジトリではありません");

      const evalRes = evaluateWorktreeLandState({
        parentPath: repo,
        worktreePath: path.join(worktreesDir, "wt-chmod"),
        worktreeBranch: "conductor/task-chmod",
      });
      expect(evalRes.repoRoot).toBeNull();
      expect(evalRes.permissionDenied).toBe(true);
    } finally {
      fs.chmodSync(repo, 0o755);
    }
  });

  it("blocks silent fallback to parent directory in provisionWorktreeForTask, start_worker, and convertInboxItemToTask when permission_denied or worktree_add_failed occurs, and safely retries once on transient permission_denied", async () => {
    const repo = initGitRepo();
    const dataDir = makeTempDir("conductor-fallback-guard-");
    let workerStartCount = 0;

    const fakeWorkerClient = {
      isConnected: () => true,
      onNotification: () => () => {},
      onDisconnect: () => () => {},
      stop: () => {},
      startThread: async () => {
        workerStartCount += 1;
        return "thr-should-not-start";
      },
      startTurn: async () => "turn-should-not-start",
    } as unknown as import("../src/main/codex-client.js").CodexAppServerClient;

    // --- Scenario A: persistent permission_denied -> abort cleanly, NEVER launch worker ---
    const storeA = new StateStore(path.join(dataDir, "a"));
    const ctrlA = new ConductorController({
      store: storeA,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      workerClient: fakeWorkerClient,
      createTaskWorktree: () => ({
        created: false,
        reason: "permission_denied",
        error: "ディレクトリへのアクセス権限エラー (EPERM: operation not permitted)",
        cwd: repo,
      }),
      probeProjectDirectoryReadable: () => ({
        ok: false,
        permissionDenied: true,
        error: "EPERM: operation not permitted",
      }),
      cliBinaryCheckIntervalMs: 0,
      enableCliBinaryFsWatch: false,
    });

    const projectA = ctrlA.registerProject(repo, "tcc-guarded-repo")!;
    const internalsA = ctrlA as unknown as {
      isConnected: boolean;
      providers: Record<string, { available: boolean; label: string; id: string; detail: string; models: unknown[] }>;
      handleMCPToolCall: (
        name: string,
        args: Record<string, unknown>,
      ) => Promise<{ text: string; isError?: boolean }>;
    };
    internalsA.isConnected = true;
    internalsA.providers.codex = {
      id: "codex",
      label: "Codex",
      available: true,
      detail: "ready",
      models: [],
    };

    const startRes = await internalsA.handleMCPToolCall("start_worker", {
      project_name: "tcc-guarded-repo",
      title: "Must not fallback on EPERM",
      prompt: "Do work",
      provider: "codex",
    });
    expect(startRes.isError).toBe(true);
    const parsedStart = JSON.parse(startRes.text) as { ok: boolean; code: string; error: string };
    expect(parsedStart.ok).toBe(false);
    expect(parsedStart.code).toBe("permission_denied");
    expect(parsedStart.error).toContain("アクセス権限エラー");
    expect(workerStartCount).toBe(0);

    const snapA = ctrlA.getSnapshot();
    expect(snapA.lastErrorBanner).toContain("アクセス権限エラー");
    const failedTask = snapA.tasks[0]!;
    expect(failedTask.status).toBe("failed");
    expect(failedTask.worktreePath).toBeNull();
    expect(failedTask.activities.some((a) => a.kind === "error" && a.title.includes("TCC"))).toBe(true);
    expect(
      snapA.messages.some(
        (m) => m.role === "taskEvent" && m.text.includes("アクセス権限エラーのためワーカー起動を中止"),
      ),
    ).toBe(true);

    // Inbox conversion also refuses silent fallback and keeps inbox item unconverted
    const inboxUpsert = ctrlA.upsertInboxItem({
      source: "Teams",
      sourceKey: "teams:tcc-eperm-guard",
      title: "Fix bug",
      summary: "Investigate issue",
      suggestedProjectId: projectA.id,
    });
    expect(inboxUpsert.ok).toBe(true);
    const convertRes = await ctrlA.convertInboxItemToTask(inboxUpsert.item!.id, {
      projectId: projectA.id,
    });
    expect(convertRes.ok).toBe(false);
    expect(convertRes.error).toContain("アクセス権限エラー");
    expect(workerStartCount).toBe(0);
    expect(
      ctrlA.getSnapshot().inboxItems?.find((i) => i.id === inboxUpsert.item!.id)?.status,
    ).toBe("open");
    await ctrlA.dispose();

    // --- Scenario B: worktree_add_failed on Git repo -> block without silent fallback ---
    const storeB = new StateStore(path.join(dataDir, "b"));
    const ctrlB = new ConductorController({
      store: storeB,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      workerClient: fakeWorkerClient,
      createTaskWorktree: () => ({
        created: false,
        reason: "worktree_add_failed",
        error: "fatal: invalid reference",
        cwd: repo,
        repoRoot: repo,
      }),
      cliBinaryCheckIntervalMs: 0,
      enableCliBinaryFsWatch: false,
    });
    const projectB = ctrlB.registerProject(repo, "wt-add-fail-repo")!;
    const internalsB = ctrlB as unknown as typeof internalsA;
    internalsB.isConnected = true;
    internalsB.providers.codex = {
      id: "codex",
      label: "Codex",
      available: true,
      detail: "ready",
      models: [],
    };
    const startResB = await internalsB.handleMCPToolCall("start_worker", {
      project_name: projectB.name,
      title: "Must not fallback on worktree_add_failed",
      prompt: "Do work",
      provider: "codex",
    });
    expect(startResB.isError).toBe(true);
    expect(JSON.parse(startResB.text).code).toBe("worktree_add_failed");
    expect(workerStartCount).toBe(0);
    await ctrlB.dispose();

    // --- Scenario C: transient permission_denied recovers via single safe retry when direct probe succeeds ---
    const storeC = new StateStore(path.join(dataDir, "c"));
    let attempts = 0;
    const ctrlC = new ConductorController({
      store: storeC,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      createTaskWorktree: (opts) => {
        attempts += 1;
        if (attempts === 1) {
          return {
            created: false,
            reason: "permission_denied",
            error: "transient EPERM",
            cwd: opts.projectPath,
          };
        }
        return createTaskWorktree(opts);
      },
      probeProjectDirectoryReadable: () => ({ ok: true }),
      cliBinaryCheckIntervalMs: 0,
      enableCliBinaryFsWatch: false,
    });
    const projectC = ctrlC.registerProject(repo, "transient-eperm-repo")!;
    (ctrlC as unknown as { tasks: Array<Record<string, unknown>> }).tasks = [
      {
        id: "task-retry-ok",
        taskNumber: 1,
        title: "Transient EPERM retry",
        summary: "",
        projectId: projectC.id,
        projectName: projectC.name,
        projectPath: projectC.path,
        status: "running",
        currentStep: null,
        workerThreadId: null,
        activeTurnId: null,
        previewURL: null,
        latestOutput: "",
        activities: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    const retriedWt = ctrlC.provisionWorktreeForTask("task-retry-ok", projectC);
    expect(attempts).toBe(2);
    expect(retriedWt.ok).toBe(true);
    expect(retriedWt.created).toBe(true);
    expect(retriedWt.worktreePath).toBeTruthy();
    await ctrlC.dispose();

    // --- Scenario D: not_git_repo on a Git project that HAS .git still blocks (git_repo_unavailable), while plain non-Git dir succeeds ---
    const storeD = new StateStore(path.join(dataDir, "d"));
    const ctrlD = new ConductorController({
      store: storeD,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      createTaskWorktree: (opts) => ({
        created: false,
        reason: "not_git_repo",
        cwd: opts.projectPath,
      }),
      cliBinaryCheckIntervalMs: 0,
      enableCliBinaryFsWatch: false,
    });
    const gitProjD = ctrlD.registerProject(repo, "has-dotgit-repo")!;
    const plainDir = makeTempDir("conductor-genuinely-plain-");
    const plainProjD = ctrlD.registerProject(plainDir, "genuinely-plain")!;
    (ctrlD as unknown as { tasks: Array<Record<string, unknown>> }).tasks = [
      {
        id: "task-dotgit-blocked",
        taskNumber: 1,
        title: "Git dir blocked",
        summary: "",
        projectId: gitProjD.id,
        projectName: gitProjD.name,
        projectPath: gitProjD.path,
        status: "running",
        currentStep: null,
        workerThreadId: null,
        activeTurnId: null,
        previewURL: null,
        latestOutput: "",
        activities: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
      {
        id: "task-plain-allowed",
        taskNumber: 2,
        title: "Plain dir allowed",
        summary: "",
        projectId: plainProjD.id,
        projectName: plainProjD.name,
        projectPath: plainProjD.path,
        status: "running",
        currentStep: null,
        workerThreadId: null,
        activeTurnId: null,
        previewURL: null,
        latestOutput: "",
        activities: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    const blockedDotGit = ctrlD.provisionWorktreeForTask("task-dotgit-blocked", gitProjD);
    expect(blockedDotGit.ok).toBe(false);
    expect(blockedDotGit.reason).toBe("git_repo_unavailable");

    const allowedPlain = ctrlD.provisionWorktreeForTask("task-plain-allowed", plainProjD);
    expect(allowedPlain.ok).toBe(true);
    expect(allowedPlain.created).toBe(false);
    expect(allowedPlain.worktreePath).toBeNull();
    expect(allowedPlain.cwd).toBe(plainProjD.path);
    await ctrlD.dispose();
  });
});
