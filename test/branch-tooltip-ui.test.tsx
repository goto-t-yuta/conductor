import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AgentTask, Project } from "../src/shared/types.js";
import { BranchTooltip, computeBranchTooltipPosition } from "../src/renderer/components/BranchTooltip.js";
import { ProjectBranchBadge } from "../src/renderer/components/ProjectBranchBadge.js";
import { TaskCard, TaskSidebar } from "../src/renderer/components/TaskSidebar.js";

function makeTask(overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id: overrides.id ?? "task-1",
    taskNumber: overrides.taskNumber ?? 271,
    title: overrides.title ?? "Refine branch badge hover tooltip",
    summary: overrides.summary ?? "",
    projectId: overrides.projectId ?? "proj-1",
    projectName: overrides.projectName ?? "conductor",
    projectPath: overrides.projectPath ?? "/Users/dev/conductor",
    status: overrides.status ?? "running",
    currentStep: overrides.currentStep ?? null,
    workerThreadId: overrides.workerThreadId ?? null,
    activeTurnId: overrides.activeTurnId ?? null,
    previewURL: overrides.previewURL ?? null,
    latestOutput: overrides.latestOutput ?? "",
    createdAt: overrides.createdAt ?? "2026-12-02T00:00:00.000Z",
    updatedAt: overrides.updatedAt ?? "2026-12-02T00:01:00.000Z",
    activities: overrides.activities ?? [],
    ...overrides,
  };
}

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: overrides.id ?? "proj-1",
    name: overrides.name ?? "conductor",
    path: overrides.path ?? "/Users/dev/conductor",
    colorHex: overrides.colorHex ?? "#6366F1",
    gitBranch: overrides.gitBranch ?? "conductor/worker-main",
    addedAt: overrides.addedAt ?? "2026-12-02T00:00:00.000Z",
    ...overrides,
  };
}

function renderCard(
  task: AgentTask,
  options: {
    parentBranch?: string | null;
    effectiveMode?: "feature-branch" | "per-task-pr" | "direct";
    locale?: "ja" | "en";
  } = {},
): string {
  return renderToStaticMarkup(
    <TaskCard
      task={task}
      colorHex="#6366F1"
      parentBranch={options.parentBranch ?? "conductor/worker-main"}
      effectiveMode={options.effectiveMode ?? "feature-branch"}
      locale={options.locale ?? "ja"}
      isSelected={false}
      onSelect={vi.fn()}
      onOpenPreview={vi.fn()}
      onMention={vi.fn()}
      onUpdateStatus={vi.fn()}
      onStop={vi.fn()}
      onDelete={vi.fn()}
      onLand={vi.fn()}
    />,
  );
}

describe("BranchTooltip positioning and accessibility", () => {
  it("prefers top placement, flips to bottom when near top edge, and clamps horizontally within viewport", () => {
    const topPlaced = computeBranchTooltipPosition({
      triggerRect: { top: 240, bottom: 258, left: 40, right: 160, width: 120, height: 18 },
      tooltipWidth: 260,
      tooltipHeight: 76,
      viewportWidth: 1200,
      viewportHeight: 800,
    });
    expect(topPlaced.placement).toBe("top");
    expect(topPlaced.top).toBe(240 - 76 - 7);
    expect(topPlaced.left).toBe(40);
    expect(topPlaced.arrowLeft).toBe(60);

    const flippedBottom = computeBranchTooltipPosition({
      triggerRect: { top: 24, bottom: 42, left: 20, right: 140, width: 120, height: 18 },
      tooltipWidth: 280,
      tooltipHeight: 84,
      viewportWidth: 1200,
      viewportHeight: 800,
    });
    expect(flippedBottom.placement).toBe("bottom");
    expect(flippedBottom.top).toBe(42 + 7);

    const rightClamped = computeBranchTooltipPosition({
      triggerRect: { top: 240, bottom: 258, left: 290, right: 360, width: 70, height: 18 },
      tooltipWidth: 320,
      tooltipHeight: 76,
      viewportWidth: 380,
      viewportHeight: 800,
    });
    expect(rightClamped.left).toBe(380 - 320 - 8);
    expect(rightClamped.arrowLeft).toBeGreaterThanOrEqual(12);
    expect(rightClamped.arrowLeft).toBeLessThanOrEqual(320 - 12);
  });

  it("renders full untruncated branch name, role, status tag, and detail in accessible tooltip without native title", () => {
    const longBranch = "conductor/task-03264620-very-long-worktree-branch-name-without-truncation";
    const html = renderToStaticMarkup(
      <BranchTooltip
        roleLabel="このタスクの作業ブランチ (worktree)"
        branchName={longBranch}
        statusTag="コンフリクト"
        detail="Land 先 / 親ブランチ: conductor/worker-main"
        tone="rose"
        focusable
        defaultOpen
        testId="sample-trigger"
        tooltipTestId="sample-tooltip"
      >
        <span>short</span>
      </BranchTooltip>,
    );

    expect(html).toContain('data-testid="sample-trigger"');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain('aria-describedby=');
    expect(html).not.toContain(" title=");
    expect(html).toContain('role="tooltip"');
    expect(html).toContain('data-testid="sample-tooltip"');
    expect(html).toContain("このタスクの作業ブランチ (worktree)");
    expect(html).toContain("コンフリクト");
    expect(html).toContain(longBranch);
    expect(html).toContain("Land 先 / 親ブランチ: conductor/worker-main");
    expect(html).toContain("break-all");
  });

  it("distinguishes current project branch, task worktree branch, landed branch, PR branch, and pushed branch on TaskCard", () => {
    const longWorktree = "conductor/task-03264620-branch-tooltip-hover-popover-check";

    // 1. Active worktree task: both project current branch and worktree branch appear side by side
    const worktreeHtml = renderCard(
      makeTask({
        worktreeBranch: longWorktree,
        worktreePath: "/tmp/wt/task-03264620",
        landStatus: "unlanded",
      }),
      { parentBranch: "conductor/worker-main" },
    );

    expect(worktreeHtml).toMatch(
      /data-testid="task-card-current-branch"[^>]*data-branch="conductor\/worker-main"[^>]*data-non-default-branch="true"[^>]*data-tooltip-role="プロジェクトの現在ブランチ"[^>]*data-tooltip-branch="conductor\/worker-main"[^>]*tabindex="0"/,
    );
    expect(worktreeHtml).toMatch(
      /data-testid="task-worktree-badge"[^>]*data-tooltip-role="このタスクの作業ブランチ \(worktree\)"[^>]*data-tooltip-branch="conductor\/task-03264620-branch-tooltip-hover-popover-check"[^>]*tabindex="0"/,
    );
    expect(worktreeHtml).toContain("Land 先 / 親ブランチ: conductor/worker-main");

    // 2. Conflict worktree task includes conflict status in aria-label
    const conflictHtml = renderCard(
      makeTask({
        worktreeBranch: "conductor/task-conflict-99",
        worktreePath: "/tmp/wt/conflict",
        landStatus: "conflict",
      }),
      { parentBranch: "main" },
    );
    expect(conflictHtml).toContain("コンフリクト");

    // 3. Landed task identifies the target branch and source worktree branch
    const landedHtml = renderCard(
      makeTask({
        status: "needs_review",
        worktreeBranch: "conductor/task-landed-1",
        landStatus: "landed",
        landedBranch: "conductor/worker-main",
      }),
      { parentBranch: "conductor/worker-main" },
    );
    expect(landedHtml).toMatch(
      /data-testid="task-landed-badge"[^>]*data-tooltip-role="Land 先ブランチ（反映済み）"[^>]*data-tooltip-branch="conductor\/worker-main"[^>]*tabindex="0"/,
    );
    expect(landedHtml).toContain("元の作業ブランチ: conductor/task-landed-1");

    // 4. PR created task identifies the PR branch and PR URL
    const prHtml = renderCard(
      makeTask({
        status: "needs_review",
        worktreeBranch: "conductor/task-pr-42",
        landStatus: "pr_created",
        prUrl: "https://github.com/example/repo/pull/42",
      }),
      { parentBranch: "main", effectiveMode: "per-task-pr" },
    );
    expect(prHtml).toMatch(
      /data-testid="task-pr-badge"[^>]*data-tooltip-role="PR 作成済みブランチ"[^>]*data-tooltip-branch="conductor\/task-pr-42"[^>]*tabindex="0"/,
    );
    expect(prHtml).toContain("https://github.com/example/repo/pull/42");

    // 5. Pushed task identifies the pushed branch
    const pushedHtml = renderCard(
      makeTask({
        status: "needs_review",
        worktreeBranch: "conductor/task-pushed-77",
        landStatus: "pushed",
      }),
      { parentBranch: "main" },
    );
    expect(pushedHtml).toMatch(
      /data-testid="task-pushed-badge"[^>]*data-tooltip-role="Push 済みブランチ"[^>]*data-tooltip-branch="conductor\/task-pushed-77"[^>]*tabindex="0"/,
    );
  });

  it("localizes branch tooltips in English without Japanese characters and avoids nested focusable badges inside buttons", () => {
    const enCardHtml = renderCard(
      makeTask({
        worktreeBranch: "conductor/task-en-1",
        worktreePath: "/tmp/wt/en",
        landStatus: "unlanded",
      }),
      { parentBranch: "feat/new-ui", locale: "en" },
    );
    expect(enCardHtml).toContain("Project current branch");
    expect(enCardHtml).toContain("Task working branch (worktree)");
    expect(enCardHtml).toContain("Land target / base branch: feat/new-ui");
    expect(enCardHtml).not.toMatch(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/);

    // Non-focusable ProjectBranchBadge (used inside <button> rows) omits tabindex
    const nonFocusableBadge = renderToStaticMarkup(
      <ProjectBranchBadge branch="main" locale="ja" testId="inside-button-branch" />,
    );
    expect(nonFocusableBadge).toContain('data-testid="inside-button-branch"');
    expect(nonFocusableBadge).not.toContain('tabindex="0"');

    // Inside TaskSidebar filter popover options (<button role="option">), badge is not focusable
    const sidebarHtml = renderToStaticMarkup(
      <TaskSidebar
        projects={[makeProject()]}
        tasks={[makeTask({ worktreeBranch: "conductor/task-sidebar-1", landStatus: "unlanded" })]}
        questions={[]}
        selectedProjectId={null}
        selectedTaskId={null}
        defaultProjectFilterPopoverOpen
        onSelectProjectFilter={vi.fn()}
        onSelectTask={vi.fn()}
        onSelectQuestion={vi.fn()}
        onAddProject={vi.fn()}
        onScanDirectory={vi.fn()}
        onRescanProjects={vi.fn()}
        onRemoveProject={vi.fn()}
        onMentionProject={vi.fn()}
        onMentionTask={vi.fn()}
        onOpenPreviewUrl={vi.fn()}
        onUpdateTaskStatus={vi.fn()}
        onStopWorker={vi.fn()}
        onDeleteTask={vi.fn()}
      />,
    );
    const filterOptionBadgeMatch = sidebarHtml.match(
      /<span[^>]*data-testid="project-filter-option-branch-proj-1"[^>]*>/,
    );
    expect(filterOptionBadgeMatch).not.toBeNull();
    expect(filterOptionBadgeMatch![0]).not.toContain("tabindex=");
  });
});
