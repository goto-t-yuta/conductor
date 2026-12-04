import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { BrowserManager } from "../src/main/browser-manager.js";
import type { CodexAppServerClient, CodexNotification } from "../src/main/codex-client.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import { createTaskWorktree, getGitRepoRoot } from "../src/main/git-worktree.js";
import { StateStore } from "../src/main/state-store.js";
import {
  localPathToFileUrl,
  resolveDeletedWorktreeFallback,
  rewriteWorktreePathsInText,
  rewriteWorktreePathsOnTask,
} from "../src/main/worktree-path-rewrite.js";
import type { AgentTask, Project } from "../src/shared/types.js";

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

function initGitRepo(branch = "main", subdirs: string[] = []): string {
  const dir = makeTempDir("conductor-wt-rewrite-repo-");
  git(dir, ["init", "-b", branch]);
  git(dir, ["config", "user.name", "Test User"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  fs.writeFileSync(path.join(dir, "README.md"), "# Base Repo\n", "utf8");
  for (const rel of subdirs) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, "initial\n", "utf8");
  }
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-m", "initial commit"]);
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

function createFakeWorkerClient() {
  let notificationListener: ((n: CodexNotification) => void) | null = null;
  const client = {
    label: "fake-worker",
    isConnected: () => true,
    onNotification: (listener: (n: CodexNotification) => void) => {
      notificationListener = listener;
      return () => {
        if (notificationListener === listener) notificationListener = null;
      };
    },
    onDisconnect: () => () => {},
    stop: () => {},
    startThread: async () => "thread-1",
    resumeThread: async (opts: Record<string, unknown>) => String(opts.threadId),
    startTurn: async () => "turn-1",
    interruptTurn: async () => {},
  };
  return {
    client: client as unknown as CodexAppServerClient,
    emitNotification: (n: CodexNotification) => notificationListener?.(n),
  };
}

function makeTaskFixture(
  project: Project,
  overrides: Partial<AgentTask> & { id: string; taskNumber: number; title: string },
): AgentTask {
  const now = new Date().toISOString();
  return {
    summary: "",
    projectId: project.id,
    projectName: project.name,
    projectPath: project.path,
    status: "needs_review",
    provider: "agy",
    currentStep: "完了",
    workerThreadId: "session-1",
    activeTurnId: null,
    previewURL: null,
    latestOutput: "",
    finalReport: null,
    activities: [],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe("rewriteWorktreePathsInText", () => {
  const wt =
    "/Users/yutagoto/Library/Application Support/Conductor/conductor-data/worktrees/conductor/task-4859c497";
  const repo = "/Users/yutagoto/Documents/conductor";

  it("rewrites URL-encoded file:// links, raw paths, angle-bracket links, and multiple occurrences", () => {
    const input = [
      "変更ファイル:",
      `- [index.ts](file:///Users/yutagoto/Library/Application%20Support/Conductor/conductor-data/worktrees/conductor/task-4859c497/src/main/index.ts#L10-L20)`,
      `- [report.html](file://localhost/Users/yutagoto/Library/Application%20Support/Conductor/conductor-data/worktrees/conductor/task-4859c497/docs/report.html?v=2#summary)`,
      `- ![UI](</Users/yutagoto/Library/Application Support/Conductor/conductor-data/worktrees/conductor/task-4859c497/screenshots/updated ui.png>)`,
      `- Raw path: \`/Users/yutagoto/Library/Application Support/Conductor/conductor-data/worktrees/conductor/task-4859c497/src/main/git-worktree.ts\``,
      `- Percent-encoded non-file path: [spec](/Users/yutagoto/Library/Application%20Support/Conductor/conductor-data/worktrees/conductor/task-4859c497/docs/spec.md)`,
      `- Worktree root: ${wt}.`,
    ].join("\n");

    const rewritten = rewriteWorktreePathsInText(input, wt, repo);

    expect(rewritten).toBe(
      [
        "変更ファイル:",
        `- [index.ts](file:///Users/yutagoto/Documents/conductor/src/main/index.ts#L10-L20)`,
        `- [report.html](file://localhost/Users/yutagoto/Documents/conductor/docs/report.html?v=2#summary)`,
        `- ![UI](</Users/yutagoto/Documents/conductor/screenshots/updated ui.png>)`,
        `- Raw path: \`/Users/yutagoto/Documents/conductor/src/main/git-worktree.ts\``,
        `- Percent-encoded non-file path: [spec](/Users/yutagoto/Documents/conductor/docs/spec.md)`,
        `- Worktree root: /Users/yutagoto/Documents/conductor.`,
      ].join("\n"),
    );
  });

  it("preserves external paths (brain artifacts, other tasks, sibling prefix tasks, http URLs)", () => {
    const brainImg =
      "/Users/yutagoto/.gemini/antigravity-cli/brain/e4705d58-c476-4959-a785-37d15f276dfe/screenshot.png";
    const otherTask =
      "/Users/yutagoto/Library/Application Support/Conductor/conductor-data/worktrees/conductor/task-deadbeef/src/app.ts";
    const siblingSuffixTask =
      "/Users/yutagoto/Library/Application Support/Conductor/conductor-data/worktrees/conductor/task-4859c497-2/src/app.ts";
    const siblingSuffixEncoded =
      "file:///Users/yutagoto/Library/Application%20Support/Conductor/conductor-data/worktrees/conductor/task-4859c497-2/src/app.ts";
    const nestedPrefix = `/backup${wt}/src/index.ts`;

    const input = [
      `![Screenshot](${brainImg})`,
      `[Brain](file://${brainImg})`,
      `Other task: ${otherTask}`,
      `Sibling suffix raw: ${siblingSuffixTask}`,
      `Sibling suffix file url: ${siblingSuffixEncoded}`,
      `Nested prefix: ${nestedPrefix}`,
      `Preview: http://localhost:5173/dashboard`,
      `Target file: ${wt}/src/target.ts`,
    ].join("\n");

    const rewritten = rewriteWorktreePathsInText(input, wt, repo);

    expect(rewritten).toContain(`![Screenshot](${brainImg})`);
    expect(rewritten).toContain(`[Brain](file://${brainImg})`);
    expect(rewritten).toContain(`Other task: ${otherTask}`);
    expect(rewritten).toContain(`Sibling suffix raw: ${siblingSuffixTask}`);
    expect(rewritten).toContain(`Sibling suffix file url: ${siblingSuffixEncoded}`);
    expect(rewritten).toContain(`Nested prefix: ${nestedPrefix}`);
    expect(rewritten).toContain(`Preview: http://localhost:5173/dashboard`);
    expect(rewritten).toContain(`Target file: ${repo}/src/target.ts`);
  });

  it("encodes spaces and Japanese characters in targetRootPath for file:// and encoded links while keeping raw paths unencoded", () => {
    const spacedRepo = "/Users/alice/My Projects/日本語リポ";
    const input = [
      `[md](file:///Users/yutagoto/Library/Application%20Support/Conductor/conductor-data/worktrees/conductor/task-4859c497/README.md)`,
      `[enc](/Users/yutagoto/Library/Application%20Support/Conductor/conductor-data/worktrees/conductor/task-4859c497/README.md)`,
      `Raw: ${wt}/README.md`,
    ].join("\n");

    const rewritten = rewriteWorktreePathsInText(input, wt, spacedRepo);
    const encodedTarget = "/Users/alice/My%20Projects/%E6%97%A5%E6%9C%AC%E8%AA%9E%E3%83%AA%E3%83%9D";

    expect(rewritten).toBe(
      [
        `[md](file://${encodedTarget}/README.md)`,
        `[enc](${encodedTarget}/README.md)`,
        `Raw: ${spacedRepo}/README.md`,
      ].join("\n"),
    );
  });

  it("handles lowercase hex percent-encoding and unencoded spaces inside file:// URLs", () => {
    const jpWt = "/Users/alice/Application Support/プロジェクト/task-abc12345";
    const input = [
      "file:///Users/alice/Application%20Support/%e3%83%97%e3%83%ad%e3%82%b8%e3%82%a7%e3%82%af%e3%83%88/task-abc12345/a.md",
      "file:///Users/alice/Application Support/プロジェクト/task-abc12345/b.md",
    ].join("\n");

    const rewritten = rewriteWorktreePathsInText(input, jpWt, "/Users/alice/repo");
    expect(rewritten).toBe(
      [
        "file:///Users/alice/repo/a.md",
        "file:///Users/alice/repo/b.md",
      ].join("\n"),
    );
  });

  it("rewrites Windows raw backslash, forward-slash, and file:// drive paths cleanly", () => {
    const winWt = "C:\\Users\\Alice\\AppData\\Roaming\\Conductor\\worktrees\\my app\\task-a1b2c3d4";
    const winRepo = "C:\\Users\\Alice\\My Repos\\app";
    const input = [
      `Backslash: ${winWt}\\src\\index.ts`,
      `Forward: C:/Users/Alice/AppData/Roaming/Conductor/worktrees/my app/task-a1b2c3d4/src/index.ts`,
      `FileURL: file:///C:/Users/Alice/AppData/Roaming/Conductor/worktrees/my%20app/task-a1b2c3d4/src/index.ts#L5`,
      `EncodedDrive: file:///c%3a/Users/Alice/AppData/Roaming/Conductor/worktrees/my%20app/task-a1b2c3d4/README.md`,
      `Sibling: ${winWt}-2\\src\\index.ts`,
    ].join("\n");

    const rewritten = rewriteWorktreePathsInText(input, winWt, winRepo);
    expect(rewritten).toBe(
      [
        `Backslash: C:\\Users\\Alice\\My Repos\\app\\src\\index.ts`,
        `Forward: C:/Users/Alice/My Repos/app/src/index.ts`,
        `FileURL: file:///C:/Users/Alice/My%20Repos/app/src/index.ts#L5`,
        `EncodedDrive: file:///C:/Users/Alice/My%20Repos/app/README.md`,
        `Sibling: ${winWt}-2\\src\\index.ts`,
      ].join("\n"),
    );
  });

  it("handles macOS /private/var symlink alias when worktreePath is canonical", () => {
    const canonicalWt = "/private/var/folders/aa/bb/T/wt/conductor/task-11223344";
    const targetRepo = "/Users/alice/conductor";
    const input = [
      `Canonical: ${canonicalWt}/src/a.ts`,
      `Alias: /var/folders/aa/bb/T/wt/conductor/task-11223344/src/b.ts`,
      `AliasFileUrl: file:///var/folders/aa/bb/T/wt/conductor/task-11223344/src/c.ts`,
    ].join("\n");

    const rewritten = rewriteWorktreePathsInText(input, canonicalWt, targetRepo);
    expect(rewritten).toBe(
      [
        `Canonical: ${targetRepo}/src/a.ts`,
        `Alias: ${targetRepo}/src/b.ts`,
        `AliasFileUrl: file://${targetRepo}/src/c.ts`,
      ].join("\n"),
    );
  });
});

describe("rewriteWorktreePathsOnTask", () => {
  it("rewrites finalReport, latestOutput, file:// previewURL, progressMessages, pendingUserAction, and subagent outputPreview while keeping http previewURL intact", () => {
    const wt =
      "/Users/yutagoto/Library/Application Support/Conductor/conductor-data/worktrees/demo/task-12345678";
    const repo = "/Users/yutagoto/Documents/demo";
    const project: Project = {
      id: "p1",
      name: "demo",
      path: repo,
      colorHex: "#3B82F6",
      gitBranch: "main",
      addedAt: new Date().toISOString(),
    };
    const task = makeTaskFixture(project, {
      id: "12345678-aaaa",
      taskNumber: 1,
      title: "Test task",
      latestOutput: `Updated [README](${localPathToFileUrl(`${wt}/README.md`)})`,
      finalReport: `Final [README](${localPathToFileUrl(`${wt}/README.md`)}) and \`${wt}/src/app.ts\``,
      previewURL: localPathToFileUrl(`${wt}/docs/index.html`, "#top"),
      progressMessages: [
        { id: "pm-1", text: `Checked ${wt}/src/app.ts`, timestamp: new Date().toISOString() },
      ],
      pendingUserAction: {
        summary: "Confirm report",
        details: `Review ${localPathToFileUrl(`${wt}/docs/report.md`)}`,
        resumeHint: `Check ${wt}/docs/report.md`,
        requestedAt: new Date().toISOString(),
      },
      subagents: [
        {
          id: "sub-1",
          parentTaskId: "12345678-aaaa",
          depth: 1,
          role: "Reviewer",
          title: "Review",
          status: "completed",
          provider: "codex",
          model: null,
          modelTier: "inherit",
          workspaceMode: "shared",
          readOnly: true,
          ownedPaths: [],
          currentStep: null,
          outputPreview: `Looked at ${wt}/src/app.ts`,
          changedFiles: [],
          recentActivities: [],
          activityCount: 0,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    });

    const changed = rewriteWorktreePathsOnTask(task, wt, repo);
    expect(changed).toBe(true);
    expect(task.latestOutput).toBe(`Updated [README](file://${repo}/README.md)`);
    expect(task.finalReport).toBe(`Final [README](file://${repo}/README.md) and \`${repo}/src/app.ts\``);
    expect(task.previewURL).toBe(`file://${repo}/docs/index.html#top`);
    expect(task.progressMessages?.[0]?.text).toBe(`Checked ${repo}/src/app.ts`);
    expect(task.pendingUserAction?.details).toBe(`Review file://${repo}/docs/report.md`);
    expect(task.pendingUserAction?.resumeHint).toBe(`Check ${repo}/docs/report.md`);
    expect(task.subagents?.[0]?.outputPreview).toBe(`Looked at ${repo}/src/app.ts`);

    // http:// previewURL should remain unchanged
    const httpTask = makeTaskFixture(project, {
      id: "12345678-bbbb",
      taskNumber: 2,
      title: "HTTP preview",
      previewURL: "http://localhost:3000/preview",
    });
    expect(rewriteWorktreePathsOnTask(httpTask, wt, repo)).toBe(false);
    expect(httpTask.previewURL).toBe("http://localhost:3000/preview");
  });
});

describe("resolveDeletedWorktreeFallback", () => {
  it("resolves deleted worktree file:// URLs and raw paths to existing parent repo files while preserving hash/query/line suffixes", () => {
    const repo = initGitRepo("main", ["docs/report.md", "src/main/app.ts"]);
    const canonicalRepo = getGitRepoRoot(repo)!;
    const worktreesBaseDir = makeTempDir("conductor-wt-fallback-spaced dir-");
    const deletedWt = path.join(worktreesBaseDir, "my-project", "task-aa11bb22");

    const projects: Project[] = [
      {
        id: "proj-1",
        name: "My Project",
        path: canonicalRepo,
        colorHex: "#3B82F6",
        gitBranch: "main",
        addedAt: new Date().toISOString(),
      },
    ];

    const fileUrl = localPathToFileUrl(path.join(deletedWt, "docs", "report.md"), "?v=1#L10-L20");
    const resolvedUrl = resolveDeletedWorktreeFallback(fileUrl, {
      worktreesBaseDir,
      projects,
    });
    expect(resolvedUrl).toBe(
      localPathToFileUrl(path.join(canonicalRepo, "docs", "report.md"), "?v=1#L10-L20"),
    );

    const rawWithLine = `${path.join(deletedWt, "src", "main", "app.ts")}:42:10`;
    const resolvedRaw = resolveDeletedWorktreeFallback(rawWithLine, {
      worktreesBaseDir,
      projects,
    });
    expect(resolvedRaw).toBe(`${path.join(canonicalRepo, "src", "main", "app.ts")}:42:10`);
  });

  it("does NOT fall back when the worktree directory still exists, for external brain paths, or on traversal", () => {
    const repo = initGitRepo("main", ["docs/report.md"]);
    const canonicalRepo = getGitRepoRoot(repo)!;
    const worktreesBaseDir = makeTempDir("conductor-wt-fallback-guard-");
    const activeWt = path.join(worktreesBaseDir, "my-project", "task-live1111");
    fs.mkdirSync(activeWt, { recursive: true });

    const projects: Project[] = [
      {
        id: "proj-1",
        name: "My Project",
        path: canonicalRepo,
        colorHex: "#3B82F6",
        gitBranch: "main",
        addedAt: new Date().toISOString(),
      },
    ];

    // Active worktree still exists -> missing file inside it MUST NOT redirect to parent repo
    const missingInActiveWt = localPathToFileUrl(path.join(activeWt, "docs", "report.md"));
    expect(
      resolveDeletedWorktreeFallback(missingInActiveWt, { worktreesBaseDir, projects }),
    ).toBe(missingInActiveWt);

    // External brain path MUST NOT be touched
    const brainPath = "/Users/yutagoto/.gemini/antigravity-cli/brain/some-id/nonexistent.png";
    expect(
      resolveDeletedWorktreeFallback(brainPath, { worktreesBaseDir, projects }),
    ).toBe(brainPath);

    // Path traversal out of worktree MUST NOT resolve outside repo
    const traversal = path.join(
      worktreesBaseDir,
      "my-project",
      "task-dead9999",
      "..",
      "..",
      "..",
      "etc",
      "passwd",
    );
    expect(
      resolveDeletedWorktreeFallback(traversal, { worktreesBaseDir, projects }),
    ).toBe(traversal);
  });
});

describe("ConductorController worktree path rewrite on auto-land, manual land, and cleanup", () => {
  it("rewrites finalReport, latestOutput, previewURL, newly created TaskEvent, and pre-existing TaskEvents (across sessions) on auto-land success while keeping brain image and other tasks untouched", async () => {
    const repo = initGitRepo("main", ["docs/report.html"]);
    const canonicalRepo = getGitRepoRoot(repo)!;
    // Use a data dir with spaces (mirrors macOS ~/Library/Application Support/Conductor/...)
    const dataRoot = makeTempDir("conductor-app support-");
    const dataDir = path.join(dataRoot, "Application Support", "Conductor", "conductor-data");
    const store = new StateStore(dataDir);
    const fakeWorker = createFakeWorkerClient();

    const project: Project = {
      id: "proj-autoland",
      name: "conductor",
      path: canonicalRepo,
      colorHex: "#3B82F6",
      gitBranch: "main",
      integrationMode: "direct",
      addedAt: new Date().toISOString(),
    };

    const wt = createTaskWorktree({
      projectPath: canonicalRepo,
      projectName: project.name,
      worktreesBaseDir: store.worktreesDir,
      taskId: "4859c497-aaaa-bbbb",
      taskNumber: 1,
    });
    expect(wt.created).toBe(true);
    const wtPath = wt.worktreePath!;
    expect(wtPath).toContain("Application Support");

    // Simulate worker creating a file in the worktree
    const newDocInWt = path.join(wtPath, "docs", "new-guide.md");
    fs.mkdirSync(path.dirname(newDocInWt), { recursive: true });
    fs.writeFileSync(newDocInWt, "# Guide\n", "utf8");

    const brainImage = "/Users/yutagoto/.gemini/antigravity-cli/brain/conv-123/ui.png";
    const otherTaskWtFile = path.join(
      store.worktreesDir,
      "conductor",
      "task-99999999",
      "src",
      "other.ts",
    );
    const reportText = [
      "実装が完了しました。",
      `- [new-guide.md](${localPathToFileUrl(newDocInWt, "#L1-L5")})`,
      `- Raw: \`${newDocInWt}\``,
      `- ![Screenshot](${brainImage})`,
      `- Other task reference: \`${otherTaskWtFile}\``,
    ].join("\n");
    const previewFileUrl = localPathToFileUrl(path.join(wtPath, "docs", "report.html"));

    const task = makeTaskFixture(project, {
      id: "4859c497-aaaa-bbbb",
      taskNumber: 1,
      title: "Rewrite worktree links",
      status: "running",
      provider: "agy",
      worktreePath: wtPath,
      worktreeBranch: wt.worktreeBranch!,
      baseBranch: wt.baseBranch,
      baseCommit: wt.baseCommit,
      landStatus: "unlanded",
      latestOutput: reportText,
      finalReport: reportText,
      previewURL: previewFileUrl,
    });

    // Include pre-existing TaskEvents in BOTH active session and an inactive chat session
    const preExistingActiveEvent = {
      id: "evt-active-1",
      role: "taskEvent" as const,
      text: `**[T1 · conductor · AGY] Rewrite worktree links** — 作業メモ\n途中確認: [new-guide.md](${localPathToFileUrl(newDocInWt)})`,
      attachments: [],
      toolChips: [],
      relatedTaskId: task.id,
      taskEventKind: "worker_message" as const,
      isStreaming: false,
      createdAt: new Date().toISOString(),
    };
    const preExistingOtherSessionEvent = {
      id: "evt-bg-1",
      role: "taskEvent" as const,
      text: `**[T1 · conductor · AGY] Rewrite worktree links** — 要確認\n確認パス: ${newDocInWt}`,
      attachments: [],
      toolChips: [],
      relatedTaskId: task.id,
      taskEventKind: "needs_input" as const,
      isStreaming: false,
      createdAt: new Date().toISOString(),
    };
    const otherTaskEvent = {
      id: "evt-other-task",
      role: "taskEvent" as const,
      text: `**[T2 · conductor] Other** — 完了\n[same-path](${localPathToFileUrl(newDocInWt)})`,
      attachments: [],
      toolChips: [],
      relatedTaskId: "other-task-id",
      taskEventKind: "completed" as const,
      isStreaming: false,
      createdAt: new Date().toISOString(),
    };

    const now = new Date().toISOString();
    store.save({
      projects: [project],
      scanRoots: [],
      tasks: [task],
      nextTaskNumber: 2,
      messages: [preExistingActiveEvent, otherTaskEvent],
      chatSessions: [
        {
          id: "sess-active",
          title: "Active",
          preview: "",
          messages: [preExistingActiveEvent, otherTaskEvent],
          createdAt: now,
          updatedAt: now,
        },
        {
          id: "sess-background",
          title: "Background",
          preview: "",
          messages: [preExistingOtherSessionEvent],
          createdAt: now,
          updatedAt: now,
        },
      ],
      activeChatSessionId: "sess-active",
      browserTabs: [],
      activeBrowserTabId: null,
      showTaskSidebar: true,
      showBrowserPane: true,
      chatModel: null,
      chatEffort: null,
      workerModel: null,
      workerEffort: null,
      defaultIntegrationMode: "direct",
      autoLandOnComplete: true,
    });

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      workerClient: fakeWorker.client,
    });

    // Startup reconciliation transitions persisted "running" tasks to interrupted;
    // restore running state to mirror an active worker right as its turn finishes.
    (
      controller as unknown as {
        updateTask: (id: string, mutate: (t: AgentTask) => void) => void;
      }
    ).updateTask(task.id, (t) => {
      t.status = "running";
    });

    // Trigger auto-land completion directly (as invoked right after worker turn finishes)
    await (
      controller as unknown as {
        runAutoLandForCompletedTask: (
          taskId: string,
          options: { completionExcerpt: string; wasConflictResolveTurn: boolean },
        ) => Promise<void>;
      }
    ).runAutoLandForCompletedTask(task.id, {
      completionExcerpt: reportText,
      wasConflictResolveTurn: false,
    });

    const snap = controller.getSnapshot();
    const landedTask = snap.tasks.find((t) => t.id === task.id)!;
    const expectedDocPath = path.join(canonicalRepo, "docs", "new-guide.md");
    const expectedDocUrl = localPathToFileUrl(expectedDocPath, "#L1-L5");
    const expectedPreviewUrl = localPathToFileUrl(path.join(canonicalRepo, "docs", "report.html"));

    expect(landedTask.landStatus).toBe("landed");
    expect(landedTask.worktreePath).toBeNull();
    expect(fs.existsSync(wtPath)).toBe(false);
    expect(fs.existsSync(expectedDocPath)).toBe(true);

    // 1. Task finalReport, latestOutput, previewURL rewritten
    expect(landedTask.finalReport).toContain(`[new-guide.md](${expectedDocUrl})`);
    expect(landedTask.finalReport).toContain(`Raw: \`${expectedDocPath}\``);
    expect(landedTask.finalReport).not.toContain(wtPath);
    expect(landedTask.finalReport).not.toContain("Application%20Support");
    expect(landedTask.finalReport).toContain(`![Screenshot](${brainImage})`);
    expect(landedTask.finalReport).toContain(`Other task reference: \`${otherTaskWtFile}\``);
    expect(landedTask.latestOutput).toBe(landedTask.finalReport);
    expect(landedTask.previewURL).toBe(expectedPreviewUrl);

    // 2. Newly appended completion TaskEvent rewritten
    const completionEvt = snap.messages.find(
      (m) => m.role === "taskEvent" && m.relatedTaskId === task.id && m.taskEventKind === "completed",
    );
    expect(completionEvt).toBeDefined();
    expect(completionEvt!.text).toContain(`[new-guide.md](${expectedDocUrl})`);
    expect(completionEvt!.text).toContain(`Raw: \`${expectedDocPath}\``);
    expect(completionEvt!.text).not.toContain(wtPath);
    expect(completionEvt!.text).toContain(`![Screenshot](${brainImage})`);

    // 3. Pre-existing TaskEvent in active chat rewritten
    const updatedActiveEvt = snap.messages.find((m) => m.id === "evt-active-1")!;
    expect(updatedActiveEvt.text).toContain(localPathToFileUrl(expectedDocPath));
    expect(updatedActiveEvt.text).not.toContain(wtPath);

    // 4. Unrelated task's TaskEvent NOT rewritten
    const untouchedOtherEvt = snap.messages.find((m) => m.id === "evt-other-task")!;
    expect(untouchedOtherEvt.text).toContain(localPathToFileUrl(newDocInWt));

    // 5. Pre-existing TaskEvent in background chat session rewritten & persisted
    const persisted = store.load();
    const bgSession = persisted.chatSessions?.find((s) => s.id === "sess-background");
    const updatedBgEvt = bgSession?.messages.find((m) => m.id === "evt-bg-1");
    expect(updatedBgEvt?.text).toContain(expectedDocPath);
    expect(updatedBgEvt?.text).not.toContain(wtPath);

    // 6. Runtime deleted-worktree fallback also resolves historical unrewritten file:// URLs
    const fallbackUrl = controller.resolveDeletedWorktreePathOrUrl(
      localPathToFileUrl(newDocInWt, "#L3"),
    );
    expect(fallbackUrl).toBe(localPathToFileUrl(expectedDocPath, "#L3"));
  });

  it("rewrites worktree paths on auto-land no-op (no changes cleanup)", async () => {
    const repo = initGitRepo("main", ["docs/existing.md"]);
    const canonicalRepo = getGitRepoRoot(repo)!;
    const dataDir = path.join(makeTempDir("conductor-noop-"), "Application Support", "data");
    const store = new StateStore(dataDir);
    const fakeWorker = createFakeWorkerClient();

    const project: Project = {
      id: "proj-noop",
      name: "noop-proj",
      path: canonicalRepo,
      colorHex: "#10B981",
      gitBranch: "main",
      integrationMode: "direct",
      addedAt: new Date().toISOString(),
    };

    const wt = createTaskWorktree({
      projectPath: canonicalRepo,
      projectName: project.name,
      worktreesBaseDir: store.worktreesDir,
      taskId: "aa22bb33-1111",
      taskNumber: 1,
    });
    const wtPath = wt.worktreePath!;
    const docInWt = path.join(wtPath, "docs", "existing.md");
    const reportText = `調査結果: [existing.md](${localPathToFileUrl(docInWt)}) (${docInWt})`;

    const task = makeTaskFixture(project, {
      id: "aa22bb33-1111",
      taskNumber: 1,
      title: "Investigation only",
      status: "running",
      worktreePath: wtPath,
      worktreeBranch: wt.worktreeBranch!,
      baseBranch: wt.baseBranch,
      baseCommit: wt.baseCommit,
      landStatus: "unlanded",
      latestOutput: reportText,
      finalReport: reportText,
      previewURL: localPathToFileUrl(docInWt),
    });

    store.save({
      projects: [project],
      scanRoots: [],
      tasks: [task],
      nextTaskNumber: 2,
      messages: [],
      browserTabs: [],
      activeBrowserTabId: null,
      showTaskSidebar: true,
      showBrowserPane: true,
      chatModel: null,
      chatEffort: null,
      workerModel: null,
      workerEffort: null,
      defaultIntegrationMode: "direct",
      autoLandOnComplete: true,
    });

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      workerClient: fakeWorker.client,
    });

    (
      controller as unknown as {
        updateTask: (id: string, mutate: (t: AgentTask) => void) => void;
      }
    ).updateTask(task.id, (t) => {
      t.status = "running";
    });

    await (
      controller as unknown as {
        runAutoLandForCompletedTask: (
          taskId: string,
          options: { completionExcerpt: string; wasConflictResolveTurn: boolean },
        ) => Promise<void>;
      }
    ).runAutoLandForCompletedTask(task.id, {
      completionExcerpt: reportText,
      wasConflictResolveTurn: false,
    });

    const snap = controller.getSnapshot();
    const updated = snap.tasks.find((t) => t.id === task.id)!;
    const expectedDoc = path.join(canonicalRepo, "docs", "existing.md");

    expect(updated.landStatus).toBe("landed");
    expect(updated.worktreePath).toBeNull();
    expect(fs.existsSync(wtPath)).toBe(false);
    expect(updated.finalReport).toBe(
      `調査結果: [existing.md](${localPathToFileUrl(expectedDoc)}) (${expectedDoc})`,
    );
    expect(updated.latestOutput).toBe(updated.finalReport);
    expect(updated.previewURL).toBe(localPathToFileUrl(expectedDoc));

    const completionEvt = snap.messages.find(
      (m) => m.role === "taskEvent" && m.relatedTaskId === task.id,
    );
    expect(completionEvt?.text).toContain(localPathToFileUrl(expectedDoc));
    expect(completionEvt?.text).not.toContain(wtPath);
  });

  it("rewrites paths on manual landTask and cleanupTaskWorktree, and maps monorepo subdirs to repoRoot without duplicating subpath", async () => {
    const repo = initGitRepo("main", ["packages/app/src/index.ts"]);
    const canonicalRepo = getGitRepoRoot(repo)!;
    const monorepoSubdir = path.join(canonicalRepo, "packages", "app");
    const dataDir = path.join(makeTempDir("conductor-manual-"), "Application Support", "data");
    const store = new StateStore(dataDir);
    const fakeWorker = createFakeWorkerClient();

    const project: Project = {
      id: "proj-mono",
      name: "app",
      path: monorepoSubdir,
      colorHex: "#F59E0B",
      gitBranch: "main",
      integrationMode: "direct",
      addedAt: new Date().toISOString(),
    };

    const wt1 = createTaskWorktree({
      projectPath: monorepoSubdir,
      projectName: project.name,
      worktreesBaseDir: store.worktreesDir,
      taskId: "cc33dd44-1111",
      taskNumber: 1,
    });
    const wt2 = createTaskWorktree({
      projectPath: monorepoSubdir,
      projectName: project.name,
      worktreesBaseDir: store.worktreesDir,
      taskId: "ee55ff66-2222",
      taskNumber: 2,
    });

    const editedInWt1 = path.join(wt1.worktreePath!, "packages", "app", "src", "index.ts");
    fs.writeFileSync(editedInWt1, "export const v = 2;\n", "utf8");
    const fileInWt2 = path.join(wt2.worktreePath!, "packages", "app", "src", "index.ts");

    const task1 = makeTaskFixture(project, {
      id: "cc33dd44-1111",
      taskNumber: 1,
      title: "Manual land monorepo",
      status: "needs_review",
      worktreePath: wt1.worktreePath!,
      worktreeBranch: wt1.worktreeBranch!,
      baseBranch: wt1.baseBranch,
      baseCommit: wt1.baseCommit,
      landStatus: "unlanded",
      latestOutput: `Edited [index.ts](${localPathToFileUrl(editedInWt1)})`,
      finalReport: `Edited [index.ts](${localPathToFileUrl(editedInWt1)})`,
      previewURL: localPathToFileUrl(editedInWt1),
    });

    const task2 = makeTaskFixture(project, {
      id: "ee55ff66-2222",
      taskNumber: 2,
      title: "Manual cleanup",
      status: "needs_review",
      worktreePath: wt2.worktreePath!,
      worktreeBranch: wt2.worktreeBranch!,
      baseBranch: wt2.baseBranch,
      baseCommit: wt2.baseCommit,
      landStatus: "unlanded",
      latestOutput: `Checked ${fileInWt2}`,
      finalReport: `Checked ${fileInWt2}`,
    });

    store.save({
      projects: [project],
      scanRoots: [],
      tasks: [task1, task2],
      nextTaskNumber: 3,
      messages: [
        {
          id: "evt-t1",
          role: "taskEvent",
          text: `**[T1 · app] Manual land monorepo** — 完了\n${localPathToFileUrl(editedInWt1)}`,
          attachments: [],
          toolChips: [],
          relatedTaskId: task1.id,
          taskEventKind: "completed",
          isStreaming: false,
          createdAt: new Date().toISOString(),
        },
        {
          id: "evt-t2",
          role: "taskEvent",
          text: `**[T2 · app] Manual cleanup** — 完了\n${fileInWt2}`,
          attachments: [],
          toolChips: [],
          relatedTaskId: task2.id,
          taskEventKind: "completed",
          isStreaming: false,
          createdAt: new Date().toISOString(),
        },
      ],
      browserTabs: [],
      activeBrowserTabId: null,
      showTaskSidebar: true,
      showBrowserPane: true,
      chatModel: null,
      chatEffort: null,
      workerModel: null,
      workerEffort: null,
      defaultIntegrationMode: "direct",
      autoLandOnComplete: false,
    });

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      workerClient: fakeWorker.client,
    });

    const expectedMonorepoFile = path.join(canonicalRepo, "packages", "app", "src", "index.ts");

    // 1. Manual landTask on task1
    const landRes = await controller.landTask(task1.id);
    expect(landRes.ok).toBe(true);
    expect(landRes.action).toBe("landed");

    const snapAfterLand = controller.getSnapshot();
    const t1After = snapAfterLand.tasks.find((t) => t.id === task1.id)!;
    expect(t1After.finalReport).toBe(`Edited [index.ts](${localPathToFileUrl(expectedMonorepoFile)})`);
    expect(t1After.finalReport).not.toContain("packages/app/packages/app");
    expect(t1After.previewURL).toBe(localPathToFileUrl(expectedMonorepoFile));
    expect(snapAfterLand.messages.find((m) => m.id === "evt-t1")?.text).toContain(
      localPathToFileUrl(expectedMonorepoFile),
    );
    // task2 not yet cleaned up -> untouched
    expect(snapAfterLand.tasks.find((t) => t.id === task2.id)?.finalReport).toBe(`Checked ${fileInWt2}`);

    // 2. Manual cleanupTaskWorktree on task2
    const cleanupRes = await controller.cleanupTaskWorktree(task2.id);
    expect(cleanupRes.ok).toBe(true);

    const snapAfterCleanup = controller.getSnapshot();
    const t2After = snapAfterCleanup.tasks.find((t) => t.id === task2.id)!;
    expect(t2After.worktreePath).toBeNull();
    expect(t2After.finalReport).toBe(`Checked ${expectedMonorepoFile}`);
    expect(snapAfterCleanup.messages.find((m) => m.id === "evt-t2")?.text).toContain(
      expectedMonorepoFile,
    );
  });

  it("does NOT rewrite worktree paths when auto-land fails with error and preserves the worktree", async () => {
    const repo = initGitRepo("main", ["shared.txt"]);
    const canonicalRepo = getGitRepoRoot(repo)!;
    const dataDir = path.join(makeTempDir("conductor-err-"), "Application Support", "data");
    const store = new StateStore(dataDir);
    const fakeWorker = createFakeWorkerClient();

    const project: Project = {
      id: "proj-err",
      name: "err-proj",
      path: canonicalRepo,
      colorHex: "#EF4444",
      gitBranch: "main",
      integrationMode: "direct",
      addedAt: new Date().toISOString(),
    };

    const wt = createTaskWorktree({
      projectPath: canonicalRepo,
      projectName: project.name,
      worktreesBaseDir: store.worktreesDir,
      taskId: "77889900-1111",
      taskNumber: 1,
    });
    const wtPath = wt.worktreePath!;
    const wtShared = path.join(wtPath, "shared.txt");
    fs.writeFileSync(wtShared, "worker change\n", "utf8");
    // Dirty parent repo on the exact same overlapping file so auto-land fails with non-conflict error
    fs.writeFileSync(path.join(canonicalRepo, "shared.txt"), "parent uncommitted edit\n", "utf8");

    const reportText = `Edited [shared.txt](${localPathToFileUrl(wtShared)})`;
    const task = makeTaskFixture(project, {
      id: "77889900-1111",
      taskNumber: 1,
      title: "Blocked land",
      status: "running",
      worktreePath: wtPath,
      worktreeBranch: wt.worktreeBranch!,
      baseBranch: wt.baseBranch,
      baseCommit: wt.baseCommit,
      landStatus: "unlanded",
      latestOutput: reportText,
      finalReport: reportText,
      previewURL: localPathToFileUrl(wtShared),
    });

    store.save({
      projects: [project],
      scanRoots: [],
      tasks: [task],
      nextTaskNumber: 2,
      messages: [],
      browserTabs: [],
      activeBrowserTabId: null,
      showTaskSidebar: true,
      showBrowserPane: true,
      chatModel: null,
      chatEffort: null,
      workerModel: null,
      workerEffort: null,
      defaultIntegrationMode: "direct",
      autoLandOnComplete: true,
    });

    const controller = new ConductorController({
      store,
      browser: makeFakeBrowser(),
      onSnapshot: () => {},
      workerClient: fakeWorker.client,
    });

    (
      controller as unknown as {
        updateTask: (id: string, mutate: (t: AgentTask) => void) => void;
      }
    ).updateTask(task.id, (t) => {
      t.status = "running";
    });

    await (
      controller as unknown as {
        runAutoLandForCompletedTask: (
          taskId: string,
          options: { completionExcerpt: string; wasConflictResolveTurn: boolean },
        ) => Promise<void>;
      }
    ).runAutoLandForCompletedTask(task.id, {
      completionExcerpt: reportText,
      wasConflictResolveTurn: false,
    });

    const snap = controller.getSnapshot();
    const erroredTask = snap.tasks.find((t) => t.id === task.id)!;
    expect(erroredTask.landStatus).toBe("error");
    expect(erroredTask.worktreePath).toBe(wtPath);
    expect(fs.existsSync(wtPath)).toBe(true);
    // Links MUST remain pointing to the live worktree because worktree was NOT deleted!
    expect(erroredTask.finalReport).toBe(reportText);
    expect(erroredTask.previewURL).toBe(localPathToFileUrl(wtShared));
  });
});
