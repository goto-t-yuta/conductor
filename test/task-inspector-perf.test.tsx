import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inspectTaskWorktreeAsync } from "../src/main/git-worktree.js";
import { StateStore } from "../src/main/state-store.js";
import { TailnetConnectionManager } from "../src/main/tailnet-manager.js";
import { CodeViewerPane } from "../src/renderer/components/CodeViewerPane.js";
import { ImageViewerPane } from "../src/renderer/components/ImageViewerPane.js";
import {
  MarkdownView,
  hasMarkdownMath,
  hasMarkdownRawHtml,
} from "../src/renderer/components/MarkdownView.js";
import {
  TaskInspectorModal,
  clearTaskDetailHydrationCache,
} from "../src/renderer/components/TaskInspectorModal.js";
import {
  INITIAL_VISIBLE_HIGH_SIGNAL_ACTIVITIES,
  INITIAL_VISIBLE_TOOL_LOG_ITEMS,
  InspectorActivitySection,
} from "../src/renderer/components/inspector/InspectorActivitySection.js";
import {
  INITIAL_VISIBLE_PROGRESS_LOG_ITEMS,
  InspectorOutputSection,
} from "../src/renderer/components/inspector/InspectorOutputSection.js";
import { clearTaskGitInspectorCache } from "../src/renderer/components/inspector/useTaskGitInspector.js";
import type {
  AgentTask,
  WorkerActivityEntry,
  WorkerProgressEntry,
} from "../src/shared/types.js";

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

function makeTask(overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id: "task-perf-1",
    taskNumber: 101,
    title: "Perf test task",
    summary: "Summary",
    projectId: "proj-1",
    projectName: "conductor",
    projectPath: "/tmp/conductor",
    status: "needs_review",
    currentStep: "完了",
    workerThreadId: null,
    activeTurnId: null,
    previewURL: null,
    latestOutput: "## Report\n\nAll tests passed.",
    finalReport: "## Report\n\nAll tests passed.",
    activities: [],
    createdAt: "2026-12-04T00:00:00.000Z",
    updatedAt: "2026-12-04T01:00:00.000Z",
    ...overrides,
  };
}

afterEach(() => {
  clearTaskDetailHydrationCache();
  clearTaskGitInspectorCache();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

describe("TaskInspectorModal performance optimizations", () => {
  it("detects raw HTML and LaTeX math accurately for MarkdownView fast-path plugins", () => {
    expect(hasMarkdownRawHtml("## Title\n\nPlain **bold** and `code`")).toBe(false);
    expect(hasMarkdownRawHtml("Visit <https://example.com> or <mailto:dev@example.com>")).toBe(false);
    expect(hasMarkdownRawHtml("Compare a < b and c > d")).toBe(false);
    expect(hasMarkdownRawHtml("Image: ![a](</path/with spaces/pic.png>)")).toBe(false);

    expect(hasMarkdownRawHtml("Line 1<br>Line 2")).toBe(true);
    expect(hasMarkdownRawHtml('<img src="https://example.com/a.png" width="200" />')).toBe(true);
    expect(hasMarkdownRawHtml("<details><summary>More</summary>Hi</details>")).toBe(true);
    expect(hasMarkdownRawHtml("<!-- hidden -->")).toBe(true);
    expect(hasMarkdownRawHtml("<script>alert(1)</script>")).toBe(true);

    expect(hasMarkdownMath("Plain text with no math")).toBe(false);
    expect(hasMarkdownMath("Inline $E = mc^2$ formula")).toBe(true);
    expect(hasMarkdownMath("Block:\n$$\nx^2 + y^2 = z^2\n$$")).toBe(true);
    expect(hasMarkdownMath("```math\n\\sum_{i=1}^n i\n```")).toBe(true);

    // Security & rendering parity check: raw HTML with <script> is still sanitized and safe HTML renders
    const htmlWithRaw = renderToStaticMarkup(
      <MarkdownView
        content={'Hello <br/> <details><summary>Open</summary>Safe</details> <script>alert(1)</script>'}
        onOpenUrl={vi.fn()}
      />,
    );
    expect(htmlWithRaw).toContain("<details>");
    expect(htmlWithRaw).not.toContain("<script>");

    // Fast-path plain markdown renders CommonMark + GFM tables cleanly
    const htmlPlain = renderToStaticMarkup(
      <MarkdownView
        content={"## Fast Path\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n<https://example.com>"}
        onOpenUrl={vi.fn()}
      />,
    );
    expect(htmlPlain).toContain("Fast Path");
    expect(htmlPlain).toContain("<table>");
    expect(htmlPlain).toContain('href="https://example.com"');

    // Math fast-path still triggers KaTeX when math is present
    const htmlMath = renderToStaticMarkup(
      <MarkdownView content={"Formula $a^2 + b^2 = c^2$"} onOpenUrl={vi.fn()} />,
    );
    expect(htmlMath).toContain("katex");
  });

  it("hydrates archived task details asynchronously with LRU caching and invalidation", async () => {
    const dir = makeTempDir("conductor-async-archive-");
    const store = new StateStore(dir, { writerId: "perf-test" });

    const longReport = "Detailed report line.\n".repeat(120);
    const task = makeTask({
      id: "done-async-1",
      status: "done",
      finalReport: longReport,
      latestOutput: longReport,
      activities: [
        {
          id: "a1",
          kind: "command",
          title: "$ pnpm test",
          detail: "ok",
          timestamp: "2026-12-04T00:30:00.000Z",
        },
      ],
    });

    const base = store.load();
    await store.saveAsync({ ...base, tasks: [task] });

    const compacted = store.load().tasks[0]!;
    expect(compacted.hasArchivedDetails).toBe(true);
    expect(compacted.activities).toEqual([]);

    const hydrated1 = await store.hydrateTaskWithArchiveAsync(compacted);
    expect(hydrated1.activities).toHaveLength(1);
    expect(hydrated1.finalReport).toBe(longReport);

    // Second call hits the in-memory archive cache and returns identical data
    const hydrated2 = await store.hydrateTaskWithArchiveAsync(compacted);
    expect(hydrated2.activities).toEqual(hydrated1.activities);
    expect(hydrated2.finalReport).toBe(longReport);

    // Deleting archive invalidates cache cleanly
    store.deleteTaskArchive("done-async-1");
    const afterDelete = await store.loadTaskArchiveAsync("done-async-1");
    expect(afterDelete).toBeNull();
  });

  it("inspects worktrees asynchronously with merged commit-log count and optional target skip", async () => {
    const repo = path.join(makeTempDir("conductor-wt-perf-"), "repo");
    fs.mkdirSync(repo, { recursive: true });
    git(repo, ["init", "-b", "main"]);
    git(repo, ["config", "user.name", "Test"]);
    git(repo, ["config", "user.email", "test@local"]);
    fs.writeFileSync(path.join(repo, "README.md"), "# init\n", "utf8");
    git(repo, ["add", "README.md"]);
    git(repo, ["commit", "-m", "initial"]);
    const baseCommit = git(repo, ["rev-parse", "HEAD"]);

    const wtDir = path.join(makeTempDir("conductor-wt-perf-child-"), "wt");
    git(repo, ["worktree", "add", "-b", "conductor/perf-wt", wtDir, "HEAD"]);
    fs.writeFileSync(path.join(wtDir, "feature.ts"), "export const x = 1;\n", "utf8");
    git(wtDir, ["add", "feature.ts"]);
    git(wtDir, ["commit", "-m", "feat: add x"]);
    fs.writeFileSync(path.join(wtDir, "dirty.txt"), "wip\n", "utf8");

    const status = await inspectTaskWorktreeAsync({
      parentPath: repo,
      worktreePath: wtDir,
      worktreeBranch: "conductor/perf-wt",
      baseCommit,
      taskTitle: "Perf test",
      taskNumber: 1,
      taskId: "task-1",
      effectiveMode: "feature-branch",
    });

    expect(status.worktreeExists).toBe(true);
    expect(status.parentBranch).toBe("main");
    expect(status.aheadCommits).toBe(1);
    expect(status.changedFilesCount).toBe(1);
    expect(status.diffSummary).toContain("Commits (1):");
    expect(status.diffSummary).toContain("feat: add x");
    expect(status.diffSummary).toContain("Uncommitted (1):");
    expect(status.suggestedTargetBranch).toMatch(/^conductor\//);

    // Skipping target branch suggestion for already-landed tasks omits suggestedTargetBranch
    const landedStatus = await inspectTaskWorktreeAsync({
      parentPath: repo,
      worktreePath: null,
      worktreeBranch: null,
      baseCommit,
      taskTitle: "Perf test",
      taskNumber: 1,
      taskId: "task-1",
      effectiveMode: "feature-branch",
      skipTargetBranchSuggestion: true,
    });
    expect(landedStatus.worktreeExists).toBe(false);
    expect(landedStatus.parentBranch).toBe("main");
    expect(landedStatus.suggestedTargetBranch).toBeNull();
  });

  it("paginates large activity logs and progress logs to keep initial modal DOM bounded", () => {
    const manyActivities: WorkerActivityEntry[] = [
      ...Array.from({ length: INITIAL_VISIBLE_HIGH_SIGNAL_ACTIVITIES + 12 }, (_, i) => ({
        id: `hs-${i}`,
        kind: "file" as const,
        title: `Edited file-${i}.ts`,
        detail: `detail ${i}`,
        timestamp: "2026-12-04T00:00:00.000Z",
      })),
      ...Array.from({ length: INITIAL_VISIBLE_TOOL_LOG_ITEMS + 35 }, (_, i) => ({
        id: `tool-${i}`,
        kind: "command" as const,
        title: `$ echo step-${i}`,
        detail: `output ${i}`,
        timestamp: "2026-12-04T00:00:00.000Z",
      })),
    ];

    const actHtml = renderToStaticMarkup(
      <InspectorActivitySection
        taskId="task-big-act"
        activities={manyActivities}
        subagents={[]}
        locale="ja"
        defaultToolLogExpanded={true}
      />,
    );

    const renderedHighSignal = (actHtml.match(/data-testid="inspector-activity-file"/g) ?? []).length;
    const renderedToolItems = (actHtml.match(/data-testid="inspector-tool-log-item"/g) ?? []).length;
    expect(renderedHighSignal).toBe(INITIAL_VISIBLE_HIGH_SIGNAL_ACTIVITIES);
    expect(renderedToolItems).toBe(INITIAL_VISIBLE_TOOL_LOG_ITEMS);
    expect(actHtml).toContain('data-testid="inspector-high-signal-load-more"');
    expect(actHtml).toContain('data-testid="inspector-tool-log-load-more"');

    const manyProgress: WorkerProgressEntry[] = Array.from(
      { length: INITIAL_VISIBLE_PROGRESS_LOG_ITEMS + 10 },
      (_, i) => ({
        id: `prog-${i}`,
        text: `Progress entry #${i + 1}`,
        timestamp: "2026-12-04T00:00:00.000Z",
      }),
    );

    const liveProgressHtml = renderToStaticMarkup(
      <InspectorOutputSection
        taskId="task-big-prog"
        isRunning={true}
        currentStep="Working"
        finalReportText=""
        liveProgressText="Streaming now"
        progressMessages={manyProgress}
        locale="ja"
        onOpenUrl={vi.fn()}
        onOpenUrlNewTab={vi.fn()}
      />,
    );
    const renderedLiveProgress = (
      liveProgressHtml.match(/data-testid="inspector-progress-log-item"/g) ?? []
    ).length;
    expect(renderedLiveProgress).toBe(INITIAL_VISIBLE_PROGRESS_LOG_ITEMS);
    expect(liveProgressHtml).toContain('data-testid="inspector-progress-log-load-more"');
    // Live running view keeps the most recent entry visible
    expect(liveProgressHtml).toContain(`Progress entry #${manyProgress.length}`);
    expect(liveProgressHtml).not.toContain("Progress entry #1<");

    // Hydrating archived details shows subtle loading indicator while empty
    const hydratingHtml = renderToStaticMarkup(
      <InspectorOutputSection
        taskId="task-hydrating"
        isRunning={false}
        currentStep={null}
        finalReportText=""
        liveProgressText=""
        progressMessages={[]}
        isHydratingDetails={true}
        locale="ja"
        onOpenUrl={vi.fn()}
        onOpenUrlNewTab={vi.fn()}
      />,
    );
    expect(hydratingHtml).toContain('data-testid="inspector-hydrating-details"');
  });

  it("avoids full-viewport backdrop-blur on TaskInspectorModal and memoizes right-pane viewers", () => {
    const html = renderToStaticMarkup(
      <TaskInspectorModal
        task={makeTask()}
        projectColorHex="#6366F1"
        onClose={vi.fn()}
        onUpdateStatus={vi.fn()}
        onOpenPreviewUrl={vi.fn()}
        onMentionInChat={vi.fn()}
        onStopWorker={vi.fn()}
      />,
    );
    expect(html).not.toContain("backdrop-blur");
    expect(html).toContain("[contain:layout_paint]");

    const reactMemoSymbol = Symbol.for("react.memo");
    expect((CodeViewerPane as unknown as { $$typeof?: symbol }).$$typeof).toBe(reactMemoSymbol);
    expect((ImageViewerPane as unknown as { $$typeof?: symbol }).$$typeof).toBe(reactMemoSymbol);
  });

  it("coalesces concurrent Tailnet getTaskDetail HTTP requests for the same task", async () => {
    let requestCount = 0;
    const server = http.createServer((req, res) => {
      if (req.url === "/api/tasks/task-remote-1") {
        requestCount += 1;
        setTimeout(() => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              ok: true,
              task: makeTask({ id: "task-remote-1" }),
              worktreeStatus: null,
              gitStatus: "(clean working tree)",
            }),
          );
        }, 25);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    const manager = new TailnetConnectionManager({
      initialNodes: [
        {
          id: "node-1",
          label: "Remote Mac",
          host: "127.0.0.1",
          port,
          scheme: "http",
          token: "tok",
          allowNonTailnet: true,
          addedAt: "2026-12-04T00:00:00.000Z",
          updatedAt: "2026-12-04T00:00:00.000Z",
        },
      ],
    });
    // Point manager at remote node directly without starting SSE
    (manager as unknown as { activeNodeId: string }).activeNodeId = "node-1";

    try {
      const [r1, r2, r3] = await Promise.all([
        manager.getTaskDetail("task-remote-1"),
        manager.getTaskDetail("task-remote-1"),
        manager.getTaskDetail("task-remote-1"),
      ]);
      expect(requestCount).toBe(1);
      expect(r1.gitStatus).toBe("(clean working tree)");
      expect(r2.task?.id).toBe("task-remote-1");
      expect(r3.gitStatus).toBe("(clean working tree)");
    } finally {
      manager.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
