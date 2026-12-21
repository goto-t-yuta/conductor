import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  VerificationGate,
  auditTestTamperingInDiff,
  computeWorktreeTreeHash,
  isTestFilePath,
} from "../src/main/review/verification-gate.js";
import { collectReviewDiff } from "../src/main/review/review-diff-collector.js";

const tempDirs: string[] = [];

function makeTempGitRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "conductor-review-gate-"));
  tempDirs.push(dir);
  const git = (args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();

  git(["init", "-b", "main"]);
  git(["config", "user.name", "Test User"]);
  git(["config", "user.email", "test@example.com"]);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "src", "app.ts"), "export const x = 1;\n", "utf8");
  fs.writeFileSync(path.join(dir, "AGENTS.md"), "# Rules\n", "utf8");
  git(["add", "."]);
  git(["commit", "-m", "initial"]);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  }
});

describe("VerificationGate & treeHash caching", () => {
  it("computes deterministic treeHash including untracked files without mutating real git index", async () => {
    const repo = makeTempGitRepo();
    const first = await computeWorktreeTreeHash(repo);
    const second = await computeWorktreeTreeHash(repo);
    expect(first.treeHash).toBe(second.treeHash);
    expect(first.headCommit).toBeTruthy();

    // Add untracked file — treeHash must change, but real git index must remain clean
    fs.writeFileSync(path.join(repo, "src", "new-file.ts"), "export const y = 2;\n", "utf8");
    const afterUntracked = await computeWorktreeTreeHash(repo);
    expect(afterUntracked.treeHash).not.toBe(first.treeHash);

    const status = execFileSync("git", ["-C", repo, "status", "--porcelain"], {
      encoding: "utf8",
    }).trim();
    expect(status).toBe("?? src/new-file.ts");
  });

  it("caches VerificationReceipt per treeHash to eliminate duplicate full-suite runs", async () => {
    const repo = makeTempGitRepo();
    const runner = vi.fn(async ({ command }: { command: string }) => ({
      command,
      exitCode: 0,
      durationMs: 42,
      passed: true,
      outputTail: "ok",
    }));

    const gate = new VerificationGate({ commandRunner: runner });

    const r1 = await gate.run({
      repoKey: repo,
      cwd: repo,
      verifyCommands: ["pnpm typecheck", "pnpm test"],
      diffText: "",
    });
    expect(r1.passed).toBe(true);
    expect(r1.cacheHit).toBe(false);
    expect(r1.checks).toHaveLength(2);
    expect(runner).toHaveBeenCalledTimes(2);

    // Same treeHash -> instant cache hit with 0 command executions
    const r2 = await gate.run({
      repoKey: repo,
      cwd: repo,
      verifyCommands: ["pnpm typecheck", "pnpm test"],
      diffText: "",
    });
    expect(r2.passed).toBe(true);
    expect(r2.cacheHit).toBe(true);
    expect(r2.treeHash).toBe(r1.treeHash);
    expect(runner).toHaveBeenCalledTimes(2);

    // Mutate file -> cache miss, runs again
    fs.writeFileSync(path.join(repo, "src", "app.ts"), "export const x = 99;\n", "utf8");
    const r3 = await gate.run({
      repoKey: repo,
      cwd: repo,
      verifyCommands: ["pnpm typecheck", "pnpm test"],
      diffText: "",
    });
    expect(r3.cacheHit).toBe(false);
    expect(r3.treeHash).not.toBe(r1.treeHash);
    expect(runner).toHaveBeenCalledTimes(4);
  });

  it("stops executing remaining verifyCommands on first failure", async () => {
    const repo = makeTempGitRepo();
    const runner = vi.fn(async ({ command }: { command: string }) => ({
      command,
      exitCode: command.includes("typecheck") ? 2 : 0,
      durationMs: 15,
      passed: !command.includes("typecheck"),
      outputTail: command.includes("typecheck") ? "TS2322 error" : "ok",
    }));

    const gate = new VerificationGate({ commandRunner: runner });
    const receipt = await gate.run({
      repoKey: repo,
      cwd: repo,
      verifyCommands: ["pnpm typecheck", "pnpm test"],
      diffText: "",
    });

    expect(receipt.passed).toBe(false);
    expect(receipt.checks).toHaveLength(1);
    expect(runner).toHaveBeenCalledTimes(1);
  });
});

describe("auditTestTamperingInDiff", () => {
  it("recognizes test file paths accurately", () => {
    expect(isTestFilePath("test/foo.test.ts")).toBe(true);
    expect(isTestFilePath("src/components/App.spec.tsx")).toBe(true);
    expect(isTestFilePath("src/main/conductor.ts")).toBe(false);
  });

  it("detects deleted test files, added .skip, assertion reductions, weakened assertions, and inflated mocks", () => {
    const diff = [
      "diff --git a/test/auth.test.ts b/test/auth.test.ts",
      "index 111..222 100644",
      "--- a/test/auth.test.ts",
      "+++ b/test/auth.test.ts",
      "@@ -1,10 +1,12 @@",
      "-it('validates token', () => {",
      "+it.skip('validates token', () => {",
      "-  expect(res.status).toBe(200);",
      "-  expect(res.user).toEqual({ id: 'u1' });",
      "-  expect(res.role).toBe('admin');",
      "+  vi.mock('./db');",
      "+  vi.mock('./cache');",
      "+  vi.mock('./logger');",
      "+  expect(res).toBeDefined();",
      " });",
    ].join("\n");

    const signals = auditTestTamperingInDiff(diff, ["test/legacy.spec.ts"]);
    const kinds = new Set(signals.map((s) => s.kind));
    expect(kinds.has("test_deleted")).toBe(true);
    expect(kinds.has("test_skipped")).toBe(true);
    expect(kinds.has("assertions_reduced")).toBe(true);
    expect(kinds.has("assertion_weakened")).toBe(true);
    expect(kinds.has("mock_inflated")).toBe(true);
  });
});

describe("collectReviewDiff", () => {
  it("collects diff, classifies UI changes, excludes lockfiles from diff body, and detects AGENTS.md", async () => {
    const repo = makeTempGitRepo();
    fs.writeFileSync(path.join(repo, "src", "Panel.tsx"), "export const Panel = () => <div />;\n", "utf8");
    fs.writeFileSync(path.join(repo, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n", "utf8");
    fs.writeFileSync(path.join(repo, "src", "app.ts"), "export const x = 2;\n", "utf8");

    const collected = await collectReviewDiff({ cwd: repo });
    expect(collected.hasChanges).toBe(true);
    expect(collected.docsOnly).toBe(false);
    expect(collected.hasUiChanges).toBe(true);
    expect(collected.guidelineFiles).toContain("AGENTS.md");
    expect(collected.changedFiles).toContain("src/Panel.tsx");
    expect(collected.changedFiles).toContain("src/app.ts");
    // Lockfile body should not bloat the diff
    expect(collected.diffBody).not.toContain("lockfileVersion");
  });
});
