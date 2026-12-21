import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserManager } from "../src/main/browser-manager.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import {
  DEFAULT_LAND_BRANCH,
  createTaskWorktree,
  evaluateWorktreeLandState,
  evaluateWorktreeLandStateAsync,
  findLandWorktree,
  inspectTaskWorktree,
  inspectTaskWorktreeAsync,
  landTaskWorktree,
} from "../src/main/git-worktree.js";
import { StateStore } from "../src/main/state-store.js";
import { localPathToFileUrl } from "../src/main/worktree-path-rewrite.js";
import type { AgentTask } from "../src/shared/types.js";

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

function initGitRepo(branch = "main"): string {
  const dir = makeTempDir("conductor-3l-repo-");
  git(dir, ["init", "-b", branch]);
  git(dir, ["config", "user.name", "Test User"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  fs.writeFileSync(path.join(dir, "README.md"), "# 3-Layer Test Repo\n", "utf8");
  git(dir, ["add", "README.md"]);
  git(dir, ["commit", "-m", "initial commit"]);
  return dir;
}

function initRepoWithBareRemote(branch = "main"): {
  bareRemote: string;
  repo: string;
  peer: string;
  initialCommit: string;
} {
  const bareRemote = makeTempDir("conductor-3l-bare-");
  git(bareRemote, ["init", "--bare"]);
  git(bareRemote, ["symbolic-ref", "HEAD", `refs/heads/${branch}`]);

  const repo = initGitRepo(branch);
  git(repo, ["remote", "add", "origin", bareRemote]);
  git(repo, ["push", "-u", "origin", branch]);
  git(repo, ["remote", "set-head", "origin", branch]);
  const initialCommit = git(repo, ["rev-parse", "HEAD"]);

  const peer = makeTempDir("conductor-3l-peer-");
  execFileSync("git", ["clone", bareRemote, peer], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  git(peer, ["config", "user.name", "Peer User"]);
  git(peer, ["config", "user.email", "peer@example.com"]);
  git(peer, ["checkout", branch]);

  return { bareRemote, repo, peer, initialCommit };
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

describe("3-Layer Git Worktree & Auto-Land Model", { timeout: 30_000 }, () => {
  it("keeps parent on main and stacks sequential unmerged tasks onto conductor/land", () => {
    const repo = initGitRepo();
    const worktreesDir = makeTempDir("conductor-3l-wt-");
    const m0 = git(repo, ["rev-parse", "HEAD"]);

    // Task 1: creates Layer-2 land worktree + Layer-3 task worktree
    const wt1 = createTaskWorktree({
      projectPath: repo,
      projectName: "stack-app",
      worktreesBaseDir: worktreesDir,
      taskId: "stack111",
      taskNumber: 1,
      mode: "feature-branch",
    });
    expect(wt1.created).toBe(true);
    expect(wt1.landBranch).toBe(DEFAULT_LAND_BRANCH);
    expect(wt1.landWorktreeAction).toBe("created");
    expect(wt1.baseCommit).toBe(m0);

    fs.writeFileSync(path.join(wt1.worktreePath!, "step1.txt"), "step 1\n", "utf8");
    const land1 = landTaskWorktree({
      parentPath: repo,
      worktreePath: wt1.worktreePath!,
      worktreeBranch: wt1.worktreeBranch!,
      baseBranch: wt1.baseBranch,
      baseCommit: wt1.baseCommit,
      taskTitle: "Step 1",
      taskNumber: 1,
      taskId: "stack111",
      mode: "feature-branch",
    });
    expect(land1.ok).toBe(true);
    expect(land1.targetBranch).toBe(DEFAULT_LAND_BRANCH);
    const landAfter1 = land1.commitHash!;

    // Layer 1 parent repo is untouched on main at M0
    expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    expect(git(repo, ["rev-parse", "HEAD"])).toBe(m0);
    expect(fs.existsSync(path.join(repo, "step1.txt"))).toBe(false);

    // Task 2: land has unmerged commit -> MUST reuse land and branch from Task 1's landed commit!
    const wt2 = createTaskWorktree({
      projectPath: repo,
      projectName: "stack-app",
      worktreesBaseDir: worktreesDir,
      taskId: "stack222",
      taskNumber: 2,
      mode: "feature-branch",
    });
    expect(wt2.created).toBe(true);
    expect(wt2.landWorktreeAction).toBe("reused");
    expect(wt2.landWorktreeReason).toBe("unmerged_commits");
    expect(wt2.defaultBranchSync?.reason).toBe("land_has_unmerged_changes");
    expect(wt2.baseCommit).toBe(landAfter1);
    // Task 2 sees Task 1's file immediately!
    expect(fs.readFileSync(path.join(wt2.worktreePath!, "step1.txt"), "utf8")).toBe("step 1\n");

    fs.writeFileSync(path.join(wt2.worktreePath!, "step2.txt"), "step 2\n", "utf8");
    const land2 = landTaskWorktree({
      parentPath: repo,
      worktreePath: wt2.worktreePath!,
      worktreeBranch: wt2.worktreeBranch!,
      baseBranch: wt2.baseBranch,
      baseCommit: wt2.baseCommit,
      taskTitle: "Step 2",
      taskNumber: 2,
      taskId: "stack222",
      mode: "feature-branch",
    });
    expect(land2.ok).toBe(true);
    expect(land2.targetBranch).toBe(DEFAULT_LAND_BRANCH);
    expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
    expect(git(repo, ["rev-parse", "HEAD"])).toBe(m0);
    expect(git(repo, ["rev-list", "--count", `main..${DEFAULT_LAND_BRANCH}`])).toBe("2");
    expect(fs.readFileSync(path.join(wt1.landWorktreePath!, "step1.txt"), "utf8")).toBe("step 1\n");
    expect(fs.readFileSync(path.join(wt1.landWorktreePath!, "step2.txt"), "utf8")).toBe("step 2\n");
  });

  it("resets conductor/land and ff-only syncs main after fast-forward, merge-commit, rebase-merge, and squash-merge", () => {
    // --- Case A: Squash & Merge (multi-commit land + subsequent commit on origin/main touching same file) ---
    {
      const { repo, peer } = initRepoWithBareRemote();
      const worktreesDir = makeTempDir("conductor-3l-squash-");

      const wt1 = createTaskWorktree({
        projectPath: repo,
        projectName: "sq-app",
        worktreesBaseDir: worktreesDir,
        taskId: "sq111111",
        taskNumber: 1,
      });
      fs.writeFileSync(path.join(wt1.worktreePath!, "feat.ts"), "export const a = 1;\n", "utf8");
      git(wt1.worktreePath!, ["add", "feat.ts"]);
      git(wt1.worktreePath!, ["commit", "-m", "Part 1"]);
      fs.writeFileSync(
        path.join(wt1.worktreePath!, "feat.ts"),
        "export const a = 1;\nexport const b = 2;\n",
        "utf8",
      );
      git(wt1.worktreePath!, ["add", "feat.ts"]);
      git(wt1.worktreePath!, ["commit", "-m", "Part 2"]);
      const land1 = landTaskWorktree({
        parentPath: repo,
        worktreePath: wt1.worktreePath!,
        worktreeBranch: wt1.worktreeBranch!,
        baseBranch: wt1.baseBranch,
        baseCommit: wt1.baseCommit,
        taskTitle: "Squash feature",
        taskNumber: 1,
        taskId: "sq111111",
        mode: "feature-branch",
      });
      expect(land1.ok).toBe(true);

      // Push conductor/land to origin, squash-merge into main on peer, add a follow-up commit touching feat.ts, and delete remote branch
      git(wt1.landWorktreePath!, ["push", "-u", "origin", DEFAULT_LAND_BRANCH]);
      git(peer, ["fetch", "origin"]);
      git(peer, ["merge", "--squash", `origin/${DEFAULT_LAND_BRANCH}`]);
      git(peer, ["commit", "-m", "Squash merge PR #1"]);
      fs.writeFileSync(
        path.join(peer, "feat.ts"),
        "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n",
        "utf8",
      );
      git(peer, ["add", "feat.ts"]);
      git(peer, ["commit", "-m", "Follow-up on main"]);
      git(peer, ["push", "origin", "main"]);
      git(peer, ["push", "origin", "--delete", DEFAULT_LAND_BRANCH]);
      const remoteMainHead = git(peer, ["rev-parse", "HEAD"]);

      // Next task should detect squash merge, ff-only sync local main, reset conductor/land to remoteMainHead, and clear stale upstream!
      const wt2 = createTaskWorktree({
        projectPath: repo,
        projectName: "sq-app",
        worktreesBaseDir: worktreesDir,
        taskId: "sq222222",
        taskNumber: 2,
      });
      expect(wt2.created).toBe(true);
      expect(wt2.landWorktreeAction).toBe("reset");
      expect(wt2.defaultBranchSync?.status).toBe("updated");
      expect(wt2.defaultBranchSync?.reason).toBe("fast_forwarded");
      expect(wt2.baseCommit).toBe(remoteMainHead);
      expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
      expect(git(repo, ["rev-parse", "HEAD"])).toBe(remoteMainHead);
      expect(git(wt1.landWorktreePath!, ["rev-parse", "HEAD"])).toBe(remoteMainHead);
      expect(fs.readFileSync(path.join(wt2.worktreePath!, "feat.ts"), "utf8")).toContain(
        "export const c = 3;",
      );
      // Stale upstream tracking must be cleared
      expect(() => git(repo, ["config", "--get", `branch.${DEFAULT_LAND_BRANCH}.remote`])).toThrow();
    }

    // --- Case B: Rebase & Merge (even when origin/main advances before & after rebase) ---
    {
      const { repo, peer } = initRepoWithBareRemote();
      const worktreesDir = makeTempDir("conductor-3l-rebase-");

      const wt1 = createTaskWorktree({
        projectPath: repo,
        projectName: "rb-app",
        worktreesBaseDir: worktreesDir,
        taskId: "rb111111",
        taskNumber: 1,
      });
      fs.writeFileSync(path.join(wt1.worktreePath!, "rebased.txt"), "from land\n", "utf8");
      expect(
        landTaskWorktree({
          parentPath: repo,
          worktreePath: wt1.worktreePath!,
          worktreeBranch: wt1.worktreeBranch!,
          baseBranch: wt1.baseBranch,
          baseCommit: wt1.baseCommit,
          taskTitle: "Rebase feature",
          taskNumber: 1,
          taskId: "rb111111",
          mode: "feature-branch",
        }).ok,
      ).toBe(true);

      git(wt1.landWorktreePath!, ["push", "-u", "origin", DEFAULT_LAND_BRANCH]);

      // Peer advances main first, then rebases conductor/land onto main (new SHA!) and pushes
      fs.writeFileSync(path.join(peer, "other.txt"), "other main commit\n", "utf8");
      git(peer, ["add", "other.txt"]);
      git(peer, ["commit", "-m", "Other commit on main"]);
      git(peer, ["fetch", "origin"]);
      git(peer, ["checkout", "-b", "tmp-rebase", `origin/${DEFAULT_LAND_BRANCH}`]);
      git(peer, ["rebase", "main"]);
      git(peer, ["checkout", "main"]);
      git(peer, ["merge", "--ff-only", "tmp-rebase"]);
      git(peer, ["push", "origin", "main"]);
      const remoteMainHead = git(peer, ["rev-parse", "HEAD"]);

      const wt2 = createTaskWorktree({
        projectPath: repo,
        projectName: "rb-app",
        worktreesBaseDir: worktreesDir,
        taskId: "rb222222",
        taskNumber: 2,
      });
      expect(wt2.created).toBe(true);
      expect(wt2.landWorktreeAction).toBe("reset");
      expect(wt2.landWorktreeReason).toBe("merged_incorporated");
      expect(wt2.baseCommit).toBe(remoteMainHead);
      expect(git(repo, ["rev-parse", "HEAD"])).toBe(remoteMainHead);
      expect(git(wt1.landWorktreePath!, ["rev-parse", "HEAD"])).toBe(remoteMainHead);
    }

    // --- Case C: Regular Merge Commit (--no-ff) ---
    {
      const { repo, peer } = initRepoWithBareRemote();
      const worktreesDir = makeTempDir("conductor-3l-merge-");

      const wt1 = createTaskWorktree({
        projectPath: repo,
        projectName: "mg-app",
        worktreesBaseDir: worktreesDir,
        taskId: "mg111111",
        taskNumber: 1,
      });
      fs.writeFileSync(path.join(wt1.worktreePath!, "merged.txt"), "merged\n", "utf8");
      expect(
        landTaskWorktree({
          parentPath: repo,
          worktreePath: wt1.worktreePath!,
          worktreeBranch: wt1.worktreeBranch!,
          baseBranch: wt1.baseBranch,
          baseCommit: wt1.baseCommit,
          taskTitle: "Merge commit feature",
          taskNumber: 1,
          taskId: "mg111111",
          mode: "feature-branch",
        }).ok,
      ).toBe(true);

      git(wt1.landWorktreePath!, ["push", "-u", "origin", DEFAULT_LAND_BRANCH]);
      git(peer, ["fetch", "origin"]);
      git(peer, ["merge", "--no-ff", `origin/${DEFAULT_LAND_BRANCH}`, "-m", "Merge PR #2"]);
      git(peer, ["push", "origin", "main"]);
      const remoteMainHead = git(peer, ["rev-parse", "HEAD"]);

      const wt2 = createTaskWorktree({
        projectPath: repo,
        projectName: "mg-app",
        worktreesBaseDir: worktreesDir,
        taskId: "mg222222",
        taskNumber: 2,
      });
      expect(wt2.created).toBe(true);
      expect(wt2.landWorktreeAction).toBe("reset");
      expect(wt2.landWorktreeReason).toBe("merged_ancestor");
      expect(wt2.baseCommit).toBe(remoteMainHead);
      expect(git(repo, ["rev-parse", "HEAD"])).toBe(remoteMainHead);
    }
  });

  it("handles remote [gone] safely: resets when zero unpushed local commits exist, but preserves unpushed local commits", () => {
    // Subcase A: Pushed land branch deleted on remote with zero unpushed local commits -> resets cleanly
    {
      const { repo, peer } = initRepoWithBareRemote();
      const worktreesDir = makeTempDir("conductor-3l-gone-ok-");

      const wt1 = createTaskWorktree({
        projectPath: repo,
        projectName: "gone-app",
        worktreesBaseDir: worktreesDir,
        taskId: "gone1111",
        taskNumber: 1,
      });
      fs.writeFileSync(path.join(wt1.worktreePath!, "draft.txt"), "v1\n", "utf8");
      expect(
        landTaskWorktree({
          parentPath: repo,
          worktreePath: wt1.worktreePath!,
          worktreeBranch: wt1.worktreeBranch!,
          baseBranch: wt1.baseBranch,
          baseCommit: wt1.baseCommit,
          taskTitle: "Pushed draft",
          taskNumber: 1,
          taskId: "gone1111",
          mode: "feature-branch",
        }).ok,
      ).toBe(true);

      git(wt1.landWorktreePath!, ["push", "-u", "origin", DEFAULT_LAND_BRANCH]);

      // Simulate GitHub squash-merge with manual conflict edit (different content) + branch deletion
      fs.writeFileSync(path.join(peer, "draft.txt"), "v1-edited-on-github\n", "utf8");
      git(peer, ["add", "draft.txt"]);
      git(peer, ["commit", "-m", "Squash with conflict edit"]);
      git(peer, ["push", "origin", "main"]);
      git(peer, ["push", "origin", "--delete", DEFAULT_LAND_BRANCH]);
      const remoteMainHead = git(peer, ["rev-parse", "HEAD"]);

      const wt2 = createTaskWorktree({
        projectPath: repo,
        projectName: "gone-app",
        worktreesBaseDir: worktreesDir,
        taskId: "gone2222",
        taskNumber: 2,
      });
      expect(wt2.created).toBe(true);
      expect(wt2.landWorktreeAction).toBe("reset");
      expect(wt2.landWorktreeReason).toBe("remote_gone");
      expect(wt2.baseCommit).toBe(remoteMainHead);
      expect(git(repo, ["rev-parse", "HEAD"])).toBe(remoteMainHead);
    }

    // Subcase B: Pushed L1, remote branch deleted, AND local L2 landed AFTER push -> MUST preserve L2!
    {
      const { repo, peer } = initRepoWithBareRemote();
      const worktreesDir = makeTempDir("conductor-3l-gone-keep-");

      const wt1 = createTaskWorktree({
        projectPath: repo,
        projectName: "gone-keep",
        worktreesBaseDir: worktreesDir,
        taskId: "gk111111",
        taskNumber: 1,
      });
      fs.writeFileSync(path.join(wt1.worktreePath!, "first.txt"), "first\n", "utf8");
      expect(
        landTaskWorktree({
          parentPath: repo,
          worktreePath: wt1.worktreePath!,
          worktreeBranch: wt1.worktreeBranch!,
          baseBranch: wt1.baseBranch,
          baseCommit: wt1.baseCommit,
          taskTitle: "First",
          taskNumber: 1,
          taskId: "gk111111",
          mode: "feature-branch",
        }).ok,
      ).toBe(true);

      // Push L1 to remote, then remote deletes branch
      git(wt1.landWorktreePath!, ["push", "-u", "origin", DEFAULT_LAND_BRANCH]);
      git(peer, ["push", "origin", "--delete", DEFAULT_LAND_BRANCH]);

      // Meanwhile, Task 2 lands locally onto conductor/land (L2 is NOT pushed and NOT merged!)
      const wt2 = createTaskWorktree({
        projectPath: repo,
        projectName: "gone-keep",
        worktreesBaseDir: worktreesDir,
        taskId: "gk222222",
        taskNumber: 2,
        hasActiveTasks: true,
      });
      fs.writeFileSync(path.join(wt2.worktreePath!, "unpushed-l2.txt"), "precious L2\n", "utf8");
      const land2 = landTaskWorktree({
        parentPath: repo,
        worktreePath: wt2.worktreePath!,
        worktreeBranch: wt2.worktreeBranch!,
        baseBranch: wt2.baseBranch,
        baseCommit: wt2.baseCommit,
        taskTitle: "Unpushed L2",
        taskNumber: 2,
        taskId: "gk222222",
        mode: "feature-branch",
      });
      expect(land2.ok).toBe(true);
      const l2Commit = land2.commitHash!;

      // Task 3 starts -> MUST NOT reset conductor/land despite remote [gone]!
      const wt3 = createTaskWorktree({
        projectPath: repo,
        projectName: "gone-keep",
        worktreesBaseDir: worktreesDir,
        taskId: "gk333333",
        taskNumber: 3,
      });
      expect(wt3.created).toBe(true);
      expect(wt3.landWorktreeAction).toBe("reused");
      expect(wt3.landWorktreeReason).toBe("unmerged_commits");
      expect(wt3.baseCommit).toBe(l2Commit);
      expect(fs.readFileSync(path.join(wt3.worktreePath!, "unpushed-l2.txt"), "utf8")).toBe(
        "precious L2\n",
      );
    }
  });

  it("never resets conductor/land while another task is active, or when land worktree is dirty or mid-rebase/merge, and guards protected default branches", () => {
    const { repo, peer, initialCommit } = initRepoWithBareRemote();
    const worktreesDir = makeTempDir("conductor-3l-guards-");

    // Initial task creates land at initialCommit
    const wt1 = createTaskWorktree({
      projectPath: repo,
      projectName: "guard-app",
      worktreesBaseDir: worktreesDir,
      taskId: "grd11111",
      taskNumber: 1,
    });
    const landWt = wt1.landWorktreePath!;

    // Peer pushes a new commit to origin/main
    fs.writeFileSync(path.join(peer, "upstream.txt"), "new upstream\n", "utf8");
    git(peer, ["add", "upstream.txt"]);
    git(peer, ["commit", "-m", "Upstream update"]);
    git(peer, ["push", "origin", "main"]);

    // 1. Active task running -> MUST NOT reset land or advance main
    const wt2 = createTaskWorktree({
      projectPath: repo,
      projectName: "guard-app",
      worktreesBaseDir: worktreesDir,
      taskId: "grd22222",
      taskNumber: 2,
      hasActiveTasks: true,
    });
    expect(wt2.created).toBe(true);
    expect(wt2.landWorktreeAction).toBe("reused");
    expect(wt2.landWorktreeReason).toBe("active_tasks_running");
    expect(wt2.defaultBranchSync?.reason).toBe("active_tasks_running");
    expect(wt2.baseCommit).toBe(initialCommit);
    expect(git(repo, ["rev-parse", "HEAD"])).toBe(initialCommit);

    // 2. Dirty land worktree -> MUST NOT force-reset or lose dirty file
    fs.writeFileSync(path.join(landWt, "land-wip.txt"), "do not wipe me\n", "utf8");
    const wt3 = createTaskWorktree({
      projectPath: repo,
      projectName: "guard-app",
      worktreesBaseDir: worktreesDir,
      taskId: "grd33333",
      taskNumber: 3,
      hasActiveTasks: false,
    });
    expect(wt3.created).toBe(true);
    expect(wt3.landWorktreeAction).toBe("reused");
    expect(wt3.landWorktreeReason).toBe("land_dirty");
    expect(wt3.defaultBranchSync?.reason).toBe("land_dirty");
    expect(fs.readFileSync(path.join(landWt, "land-wip.txt"), "utf8")).toBe("do not wipe me\n");
    fs.rmSync(path.join(landWt, "land-wip.txt"));

    // 3. In-progress merge in land worktree -> never force-reset AND landTaskWorktree blocks cleanly
    const landGitDir = git(landWt, ["rev-parse", "--git-dir"]);
    const resolvedLandGitDir = path.isAbsolute(landGitDir)
      ? landGitDir
      : path.join(landWt, landGitDir);
    fs.writeFileSync(path.join(resolvedLandGitDir, "MERGE_HEAD"), `${initialCommit}\n`, "utf8");
    const wt4 = createTaskWorktree({
      projectPath: repo,
      projectName: "guard-app",
      worktreesBaseDir: worktreesDir,
      taskId: "grd44444",
      taskNumber: 4,
    });
    expect(wt4.landWorktreeAction).toBe("reused");
    expect(wt4.landWorktreeReason).toBe("land_operation_in_progress");

    fs.writeFileSync(path.join(wt1.worktreePath!, "blocked.txt"), "blocked\n", "utf8");
    const blockedLand = landTaskWorktree({
      parentPath: repo,
      worktreePath: wt1.worktreePath!,
      worktreeBranch: wt1.worktreeBranch!,
      baseBranch: wt1.baseBranch,
      baseCommit: wt1.baseCommit,
      taskTitle: "Blocked by merge",
      taskNumber: 1,
      taskId: "grd11111",
      mode: "feature-branch",
    });
    expect(blockedLand.ok).toBe(false);
    expect(blockedLand.action).toBe("error");
    expect(blockedLand.message).toContain("merge");
    fs.rmSync(path.join(resolvedLandGitDir, "MERGE_HEAD"));

    // 4. Protected default branch / detached HEAD guard on land worktree
    git(landWt, ["checkout", "--detach", "HEAD"]);
    const detachedLand = landTaskWorktree({
      parentPath: repo,
      worktreePath: wt1.worktreePath!,
      worktreeBranch: wt1.worktreeBranch!,
      baseBranch: wt1.baseBranch,
      baseCommit: wt1.baseCommit,
      taskTitle: "Blocked by detached",
      taskNumber: 1,
      taskId: "grd11111",
      mode: "feature-branch",
    });
    expect(detachedLand.ok).toBe(false);
    expect(detachedLand.message).toContain("detached HEAD");

    // Checkout a protected branch name (`master`) inside land worktree -> MUST refuse!
    git(landWt, ["checkout", "-b", "master"]);
    const protectedLand = landTaskWorktree({
      parentPath: repo,
      worktreePath: wt1.worktreePath!,
      worktreeBranch: wt1.worktreeBranch!,
      baseBranch: wt1.baseBranch,
      baseCommit: wt1.baseCommit,
      taskTitle: "Blocked by protected branch",
      taskNumber: 1,
      taskId: "grd11111",
      mode: "feature-branch",
    });
    expect(protectedLand.ok).toBe(false);
    expect(protectedLand.message).toContain("保護されたデフォルトブランチ");
    expect(protectedLand.message).toContain("master");
    // Ensure main & master were NOT modified
    expect(git(repo, ["rev-parse", "main"])).toBe(initialCommit);
    expect(git(landWt, ["rev-parse", "master"])).toBe(initialCommit);
  });

  it("migrates legacy parent repos safely: returns clean merged conductor/* parent to main, preserves unmerged/dirty/custom parent branches, and handles parent on conductor/land", () => {
    // Subcase A: Parent repo left on clean, ALREADY-MERGED legacy `conductor/worker-main` -> returns parent to main & ff-syncs!
    {
      const { repo, peer } = initRepoWithBareRemote();
      const worktreesDir = makeTempDir("conductor-3l-mig-merged-");

      git(repo, ["checkout", "-b", "conductor/worker-main"]);
      fs.writeFileSync(path.join(repo, "legacy.txt"), "legacy feature\n", "utf8");
      git(repo, ["add", "legacy.txt"]);
      git(repo, ["commit", "-m", "Legacy feature"]);
      git(repo, ["push", "-u", "origin", "conductor/worker-main"]);

      // PR merged via squash on remote & branch deleted
      git(peer, ["fetch", "origin"]);
      git(peer, ["merge", "--squash", "origin/conductor/worker-main"]);
      git(peer, ["commit", "-m", "Squash legacy PR"]);
      git(peer, ["push", "origin", "main"]);
      git(peer, ["push", "origin", "--delete", "conductor/worker-main"]);
      const remoteMainHead = git(peer, ["rev-parse", "HEAD"]);

      const wt = createTaskWorktree({
        projectPath: repo,
        projectName: "mig-merged",
        worktreesBaseDir: worktreesDir,
        taskId: "mig11111",
        taskNumber: 1,
      });
      expect(wt.created).toBe(true);
      expect(wt.parentBranch).toBe("main");
      expect(wt.baseCommit).toBe(remoteMainHead);
      expect(wt.defaultBranchSync?.status).toBe("updated");
      expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
      expect(git(repo, ["rev-parse", "HEAD"])).toBe(remoteMainHead);
      expect(wt.landBranch).toBe(DEFAULT_LAND_BRANCH);
    }

    // Subcase B: Parent repo cleanly on UNMERGED legacy `conductor/worker-main` -> does NOT switch parent; seeds land from legacy HEAD!
    {
      const repo = initGitRepo();
      const worktreesDir = makeTempDir("conductor-3l-mig-unmerged-");

      git(repo, ["checkout", "-b", "conductor/worker-main"]);
      fs.writeFileSync(path.join(repo, "unmerged-legacy.txt"), "keep me\n", "utf8");
      git(repo, ["add", "unmerged-legacy.txt"]);
      git(repo, ["commit", "-m", "Unmerged legacy work"]);
      const legacyHead = git(repo, ["rev-parse", "HEAD"]);

      const wt = createTaskWorktree({
        projectPath: repo,
        projectName: "mig-unmerged",
        worktreesBaseDir: worktreesDir,
        taskId: "mig22222",
        taskNumber: 1,
      });
      expect(wt.created).toBe(true);
      expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("conductor/worker-main");
      expect(wt.baseCommit).toBe(legacyHead);
      expect(fs.readFileSync(path.join(wt.worktreePath!, "unmerged-legacy.txt"), "utf8")).toBe(
        "keep me\n",
      );
    }

    // Subcase C: Parent repo DIRTY on merged legacy `conductor/worker-main` -> NEVER switches parent!
    {
      const repo = initGitRepo();
      const worktreesDir = makeTempDir("conductor-3l-mig-dirty-");

      git(repo, ["checkout", "-b", "conductor/worker-main"]);
      fs.writeFileSync(path.join(repo, "dirty-wip.txt"), "local wip\n", "utf8");

      const wt = createTaskWorktree({
        projectPath: repo,
        projectName: "mig-dirty",
        worktreesBaseDir: worktreesDir,
        taskId: "mig33333",
        taskNumber: 1,
      });
      expect(wt.created).toBe(true);
      expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("conductor/worker-main");
      expect(fs.readFileSync(path.join(repo, "dirty-wip.txt"), "utf8")).toBe("local wip\n");
    }

    // Subcase D: Parent repo manually checked out on `conductor/land` -> picks `conductor/land-2` cleanly!
    {
      const repo = initGitRepo();
      const worktreesDir = makeTempDir("conductor-3l-parent-land-");
      git(repo, ["checkout", "-b", DEFAULT_LAND_BRANCH]);

      const wt = createTaskWorktree({
        projectPath: repo,
        projectName: "parent-on-land",
        worktreesBaseDir: worktreesDir,
        taskId: "mig44444",
        taskNumber: 1,
      });
      expect(wt.created).toBe(true);
      expect(wt.landBranch).toBe("conductor/land-2");
      expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe(DEFAULT_LAND_BRANCH);
    }

    // Subcase E: Pre-existing in-flight task worktree created without a Layer-2 land worktree lands lazily into conductor/land without switching parent
    {
      const repo = initGitRepo();
      const worktreesDir = makeTempDir("conductor-3l-lazy-");
      const m0 = git(repo, ["rev-parse", "HEAD"]);

      // Create task worktree directly in direct mode (no land worktree created yet)
      const wt = createTaskWorktree({
        projectPath: repo,
        projectName: "lazy-app",
        worktreesBaseDir: worktreesDir,
        taskId: "lazy1111",
        taskNumber: 1,
        mode: "direct",
      });
      expect(findLandWorktree(repo)).toBeNull();

      fs.writeFileSync(path.join(wt.worktreePath!, "lazy.txt"), "lazy land\n", "utf8");
      const landRes = landTaskWorktree({
        parentPath: repo,
        worktreePath: wt.worktreePath!,
        worktreeBranch: wt.worktreeBranch!,
        baseBranch: wt.baseBranch,
        baseCommit: wt.baseCommit,
        worktreesBaseDir: worktreesDir,
        projectName: "lazy-app",
        taskTitle: "Lazy Land",
        taskNumber: 1,
        taskId: "lazy1111",
        mode: "feature-branch",
      });
      expect(landRes.ok).toBe(true);
      expect(landRes.targetBranch).toBe(DEFAULT_LAND_BRANCH);
      expect(landRes.targetWorktreePath).toBeTruthy();
      expect(git(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main");
      expect(git(repo, ["rev-parse", "HEAD"])).toBe(m0);
      expect(fs.readFileSync(path.join(landRes.targetWorktreePath!, "lazy.txt"), "utf8")).toBe(
        "lazy land\n",
      );
    }
  });

  it("integrates 3-layer worktrees end-to-end in ConductorController (provisioning, path rewrite, fallback, sync, and inspection)", async () => {
    const repo = initGitRepo();
    const dataDir = makeTempDir("conductor-3l-ctrl-");
    const store = new StateStore(dataDir);
    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
    });

    const project = controller.registerProject(repo, "ctrl-3l")!;
    expect(project.gitBranch).toBe("main");

    const now = new Date().toISOString();
    const task1: AgentTask = {
      id: "ctrl3l-task-1",
      taskNumber: 1,
      title: "First 3-layer task",
      summary: "",
      projectId: project.id,
      projectName: project.name,
      projectPath: project.path,
      status: "needs_review",
      currentStep: null,
      workerThreadId: null,
      activeTurnId: null,
      previewURL: null,
      latestOutput: "",
      activities: [],
      createdAt: now,
      updatedAt: now,
    };
    const task2: AgentTask = {
      ...task1,
      id: "ctrl3l-task-2",
      taskNumber: 2,
      title: "Second 3-layer task (merged externally into land)",
    };
    (controller as unknown as { tasks: AgentTask[] }).tasks = [task1, task2];

    const prov1 = controller.provisionWorktreeForTask(task1.id, project);
    expect(prov1.ok).toBe(true);
    expect(prov1.landBranch).toBe(DEFAULT_LAND_BRANCH);
    expect(prov1.landWorktreePath).toBeTruthy();

    // Project gitBranch stays on "main" (never overwritten by conductor/land)
    expect(controller.getSnapshot().projects.find((p) => p.id === project.id)?.gitBranch).toBe(
      "main",
    );

    // Sync & async inspectTaskWorktree both report conductor/land and landWorktreePath
    const syncInspect = inspectTaskWorktree({
      parentPath: repo,
      worktreePath: prov1.worktreePath,
      worktreeBranch: prov1.worktreeBranch,
      baseCommit: controller.getSnapshot().tasks.find((t) => t.id === task1.id)?.baseCommit,
      taskTitle: task1.title,
      taskNumber: 1,
      taskId: task1.id,
      effectiveMode: "feature-branch",
    });
    const asyncInspect = await inspectTaskWorktreeAsync({
      parentPath: repo,
      worktreePath: prov1.worktreePath,
      worktreeBranch: prov1.worktreeBranch,
      baseCommit: controller.getSnapshot().tasks.find((t) => t.id === task1.id)?.baseCommit,
      taskTitle: task1.title,
      taskNumber: 1,
      taskId: task1.id,
      effectiveMode: "feature-branch",
    });
    expect(syncInspect.suggestedTargetBranch).toBe(DEFAULT_LAND_BRANCH);
    expect(syncInspect.landWorktreePath).toBe(prov1.landWorktreePath);
    expect(asyncInspect.suggestedTargetBranch).toBe(DEFAULT_LAND_BRANCH);
    expect(asyncInspect.landWorktreePath).toBe(prov1.landWorktreePath);

    // Write a new file + report referencing the worktree path
    const newDocInWt = path.join(prov1.worktreePath!, "docs", "three-layer.md");
    fs.mkdirSync(path.dirname(newDocInWt), { recursive: true });
    fs.writeFileSync(newDocInWt, "# 3-layer doc\n", "utf8");
    const report = `Created [three-layer.md](${localPathToFileUrl(newDocInWt)})`;
    (controller as unknown as { tasks: AgentTask[] }).tasks[0]!.finalReport = report;
    (controller as unknown as { tasks: AgentTask[] }).tasks[0]!.latestOutput = report;

    const landRes = await controller.landTask(task1.id);
    expect(landRes.ok).toBe(true);
    expect(landRes.targetBranch).toBe(DEFAULT_LAND_BRANCH);
    expect(landRes.targetWorktreePath).toBe(prov1.landWorktreePath);

    // Report link was rewritten to the Layer-2 land worktree where the file ACTUALLY exists!
    const expectedLandDoc = path.join(prov1.landWorktreePath!, "docs", "three-layer.md");
    expect(fs.existsSync(expectedLandDoc)).toBe(true);
    expect(fs.existsSync(path.join(repo, "docs", "three-layer.md"))).toBe(false);
    const landedTask1 = controller.getSnapshot().tasks.find((t) => t.id === task1.id)!;
    expect(landedTask1.finalReport).toBe(
      `Created [three-layer.md](${localPathToFileUrl(expectedLandDoc)})`,
    );
    expect(controller.resolveDeletedWorktreePathOrUrl(localPathToFileUrl(newDocInWt))).toBe(
      localPathToFileUrl(expectedLandDoc),
    );

    // Task 2: manually merged into conductor/land -> evaluateWorktreeLandState (sync & async) and syncTaskLandStatus detect it!
    const prov2 = controller.provisionWorktreeForTask(task2.id, project);
    fs.writeFileSync(path.join(prov2.worktreePath!, "ext.txt"), "merged into land\n", "utf8");
    git(prov2.worktreePath!, ["add", "ext.txt"]);
    git(prov2.worktreePath!, ["commit", "-m", "External merge into land"]);
    git(prov1.landWorktreePath!, ["merge", "--ff-only", prov2.worktreeBranch!]);

    const evalSync = evaluateWorktreeLandState({
      parentPath: repo,
      worktreePath: prov2.worktreePath,
      worktreeBranch: prov2.worktreeBranch,
      baseBranch: "main",
      mode: "feature-branch",
    });
    const evalAsync = await evaluateWorktreeLandStateAsync({
      parentPath: repo,
      worktreePath: prov2.worktreePath,
      worktreeBranch: prov2.worktreeBranch,
      baseBranch: "main",
      mode: "feature-branch",
    });
    expect(evalSync.alreadyMerged).toBe(true);
    expect(evalSync.targetBranch).toBe(DEFAULT_LAND_BRANCH);
    expect(evalAsync.alreadyMerged).toBe(true);
    expect(evalAsync.targetBranch).toBe(DEFAULT_LAND_BRANCH);

    const syncRes = controller.syncTaskLandStatus(task2.id);
    expect(syncRes.ok).toBe(true);
    expect(syncRes.updated).toBe(true);
    expect(syncRes.landStatus).toBe("landed");
    expect(fs.existsSync(prov2.worktreePath!)).toBe(false);
    expect(controller.getSnapshot().projects.find((p) => p.id === project.id)?.gitBranch).toBe(
      "main",
    );

    await controller.dispose();
  });
});
