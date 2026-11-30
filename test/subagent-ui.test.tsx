import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SettingsModal } from "../src/renderer/components/SettingsModal.js";
import { TaskInspectorModal } from "../src/renderer/components/TaskInspectorModal.js";
import { TaskSidebar } from "../src/renderer/components/TaskSidebar.js";
import { filterTaskActivitiesBySource } from "../src/renderer/lib/activity-log.js";
import { areAgentTasksEqual, reconcileAppSnapshot } from "../src/renderer/lib/snapshot-reconcile.js";
import {
  buildFallbackRerunPrompt,
  buildSessionResumePrompt,
  markTasksForAutoResumeOnShutdown,
  prepareTasksForStartupAutoResume,
} from "../src/main/task-auto-resume.js";
import { DEFAULT_SUBAGENT_GUARDRAIL_CONFIG } from "../src/main/subagents/subagent-types.js";
import type { AgentTask, AppSnapshot, TaskSubagentRun } from "../src/shared/types.js";

function makeSubagent(overrides: Partial<TaskSubagentRun> & { id: string; role: string }): TaskSubagentRun {
  return {
    parentTaskId: "task-1",
    depth: 1,
    title: `${overrides.role} の実装`,
    status: "running",
    provider: "agy",
    model: "gemini-3.8-flash-low",
    modelTier: "fast",
    workspaceMode: "shared",
    readOnly: false,
    ownedPaths: [`src/objects/${overrides.id}.tsx`],
    currentStep: "edit_file: Tree.tsx",
    outputPreview: "Generating component...",
    changedFiles: [],
    recentActivities: [
      {
        id: `${overrides.id}-act-1`,
        kind: "command",
        title: "read_file",
        detail: "src/scene/types.ts",
        timestamp: "2026-11-30T10:00:01.000Z",
        subagentId: overrides.id,
        subagentLabel: overrides.role,
      },
    ],
    activityCount: 1,
    usage: {
      inputTokens: 12_000,
      cachedInputTokens: 4_000,
      outputTokens: 2_500,
      costUsd: 0.14,
      isEstimated: false,
    },
    errorMessage: null,
    createdAt: "2026-11-30T10:00:00.000Z",
    startedAt: "2026-11-30T10:00:00.000Z",
    finishedAt: null,
    updatedAt: "2026-11-30T10:00:30.000Z",
    ...overrides,
  };
}

function makeTaskWithSubagents(): AgentTask {
  const subagents: TaskSubagentRun[] = [
    makeSubagent({
      id: "sub-tree01",
      role: "木モデル作成",
      title: "Tree3D コンポーネント実装",
      status: "running",
      ownedPaths: ["src/scene/objects/Tree.tsx"],
      currentStep: "編集: Tree.tsx",
    }),
    makeSubagent({
      id: "sub-car002",
      role: "車モデル作成",
      title: "Car3D コンポーネント実装",
      status: "running",
      ownedPaths: ["src/scene/objects/Car.tsx"],
      currentStep: "実行中: vitest",
    }),
    makeSubagent({
      id: "sub-bld003",
      role: "建物モデル作成",
      title: "Building3D コンポーネント実装",
      status: "completed",
      ownedPaths: ["src/scene/objects/Building.tsx"],
      changedFiles: ["src/scene/objects/Building.tsx", "src/scene/objects/Building.test.ts"],
      violationPaths: ["package.json"],
      currentStep: "完了 (2 files)",
      finishedAt: "2026-11-30T10:00:28.000Z",
    }),
  ];

  return {
    id: "task-1",
    taskNumber: 12,
    title: "3Dマップのオブジェクト作り込み",
    summary: "木・車・建物を並列サブエージェントで構築して統合する",
    projectId: "proj-1",
    projectName: "my-3d-app",
    projectPath: "/tmp/my-3d-app",
    status: "running",
    provider: "agy",
    currentStep: "並列実行中 (2/3): 木モデル作成 / 車モデル作成",
    workerThreadId: "thread-1",
    activeTurnId: "turn-1",
    previewURL: null,
    latestOutput: "",
    activities: [
      {
        id: "act-parent-1",
        kind: "system",
        title: "サブエージェント 3 体を起動 (shared)",
        detail: null,
        timestamp: "2026-11-30T10:00:00.000Z",
      },
      {
        id: "act-sub-3",
        kind: "system",
        title: "[Subagent: 建物モデル作成] 完了 (2 files)",
        detail: "changed: src/scene/objects/Building.tsx",
        timestamp: "2026-11-30T10:00:28.000Z",
        subagentId: "sub-bld003",
        subagentLabel: "建物モデル作成",
      },
    ],
    subagents,
    subagentSummary: {
      total: 3,
      queued: 0,
      running: 2,
      completed: 1,
      failed: 0,
      totalCostUsd: 0.42,
      totalTokens: 55_500,
    },
    worktreeBranch: "conductor/task-54675c2a",
    worktreePath: "/tmp/wt/task-54675c2a",
    createdAt: "2026-11-30T09:59:00.000Z",
    updatedAt: "2026-11-30T10:00:30.000Z",
  };
}

describe("Subagent UI & State Integration", () => {
  it("keeps TaskSidebar at strictly 1 task card with a compact progress pill and dynamic subtitle", () => {
    const task = makeTaskWithSubagents();
    const html = renderToStaticMarkup(
      <TaskSidebar
        projects={[
          {
            id: "proj-1",
            name: "my-3d-app",
            path: "/tmp/my-3d-app",
            colorHex: "#3B82F6",
            gitBranch: "main",
            addedAt: "2026-11-30T00:00:00.000Z",
          },
        ]}
        tasks={[task]}
        selectedTaskId={null}
        selectedProjectId={null}
        onSelectProjectFilter={() => {}}
        locale="ja"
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

    // Strictly 1 task card ("T12"), never proliferating subagents into sidebar cards
    expect(html.match(/data-testid="task-subagents-pill"/g)).toHaveLength(1);
    expect(html).toContain("並行ワーカー 2稼働 · 1完了 / 計3");
    expect(html).toContain("並列実行中 (2/3): 木モデル作成 / 車モデル作成");
    expect(html).toContain("T12");
    expect(html).not.toContain("T13");
  });

  it("renders ParallelSubagentsPanel inside TaskInspectorModal with lane cards, violation badge, and activity source filters", () => {
    const task = makeTaskWithSubagents();
    const html = renderToStaticMarkup(
      <TaskInspectorModal
        task={task}
        projectColorHex="#3B82F6"
        locale="ja"
        onClose={() => {}}
        onUpdateStatus={() => {}}
        onOpenPreviewUrl={() => {}}
        onMentionInChat={() => {}}
        onStopWorker={() => {}}
      />,
    );

    expect(html).toContain('data-testid="inspector-subagents-panel"');
    expect(html).toContain("並行サブエージェント");
    expect(html).toContain("2 稼働中 · 1 完了 · 0 失敗");
    expect(html).toContain("$0.42");
    expect(html).toContain('data-testid="subagent-card-sub-tree01"');
    expect(html).toContain('data-testid="subagent-card-sub-car002"');
    expect(html).toContain('data-testid="subagent-card-sub-bld003"');
    expect(html).toContain("sub-tree01");
    expect(html).toContain("Tree3D コンポーネント実装");
    expect(html).toContain('data-testid="subagent-violation-sub-bld003"');
    expect(html).toContain("package.json");
    expect(html).toContain('data-testid="subagent-cancel-sub-tree01"');
    expect(html).not.toContain('data-testid="subagent-cancel-sub-bld003"');
    expect(html).toContain('data-testid="inspector-activity-filters"');
    expect(html).toContain('data-testid="inspector-activity-filter-parent"');
  });

  it("filters task activities cleanly by all / parent / subagent source", () => {
    const task = makeTaskWithSubagents();
    expect(filterTaskActivitiesBySource(task.activities, "all")).toHaveLength(2);
    expect(filterTaskActivitiesBySource(task.activities, "parent").map((a) => a.id)).toEqual([
      "act-parent-1",
    ]);
    expect(
      filterTaskActivitiesBySource(task.activities, "subagent:sub-bld003").map((a) => a.id),
    ).toEqual(["act-sub-3"]);
  });

  it("renders SettingsModal subagent section showing unlimited by default", () => {
    const html = renderToStaticMarkup(
      <SettingsModal
        defaultIntegrationMode="feature-branch"
        projects={[]}
        locale="ja"
        subagentGuardrails={DEFAULT_SUBAGENT_GUARDRAIL_CONFIG}
        onClose={() => {}}
        onSetDefaultIntegrationMode={() => {}}
        onSetProjectIntegrationMode={() => {}}
      />,
    );

    expect(html).toContain('data-testid="settings-subagents-section"');
    expect(html).toContain('data-testid="settings-subagents-unlimited-badge"');
    expect(html).toContain("無制限");
    expect(html).toContain('data-testid="settings-subagents-max-per-task"');
    expect(html).toContain('data-testid="settings-subagents-max-global"');
    expect(html).toContain('data-testid="settings-subagents-max-total-spawns"');
    expect(html).toContain('data-testid="settings-subagents-budget-soft-warn"');
    expect(html).toContain('data-testid="settings-subagents-budget-hard-cap"');
    expect(html).toContain('data-testid="settings-subagents-token-hard-cap"');
    // Reset button is hidden when all limits are already unlimited
    expect(html).not.toContain('data-testid="settings-subagents-reset-unlimited"');
  });

  it("detects subagent changes in areAgentTasksEqual and preserves identity for unchanged tasks", () => {
    const task1 = makeTaskWithSubagents();
    const task1Clone = structuredClone(task1);
    expect(areAgentTasksEqual(task1, task1Clone)).toBe(true);

    task1Clone.subagents![0]!.currentStep = "完了: Tree.tsx";
    expect(areAgentTasksEqual(task1, task1Clone)).toBe(false);

    const untouchedTask: AgentTask = {
      ...makeTaskWithSubagents(),
      id: "task-2",
      taskNumber: 13,
      subagents: [],
      subagentSummary: undefined,
    };

    const baseSnap = {
      projects: [],
      scanRoots: [],
      tasks: [task1, untouchedTask],
      messages: [],
      activeChatSessionId: "s1",
      chatSessions: [],
      browserTabs: [],
      activeBrowserTabId: null,
      isPickingElement: false,
      showTaskSidebar: true,
      showBrowserPane: true,
      isConnected: true,
      connectionStatus: "ready",
      activeResponderCount: 0,
      providers: {
        codex: { id: "codex", label: "Codex", available: true, detail: "", models: [] },
        agy: { id: "agy", label: "AGY", available: true, detail: "", models: [] },
        claude: { id: "claude", label: "Claude", available: true, detail: "", models: [] },
      },
      chatProvider: "agy",
      workerProvider: "agy",
      models: [],
      chatModel: null,
      chatEffort: null,
      workerModel: null,
      workerEffort: null,
      defaultIntegrationMode: "feature-branch",
      autoLandOnComplete: true,
      preferredLanguage: "ja",
      subagentGuardrails: DEFAULT_SUBAGENT_GUARDRAIL_CONFIG,
      lastErrorBanner: null,
    } satisfies AppSnapshot;

    const nextSnap: AppSnapshot = {
      ...structuredClone(baseSnap),
      tasks: [task1Clone, structuredClone(untouchedTask)],
    };

    const reconciled = reconcileAppSnapshot(baseSnap, nextSnap);
    expect(reconciled.tasks[0]).not.toBe(baseSnap.tasks[0]);
    expect(reconciled.tasks[1]).toBe(baseSnap.tasks[1]);
    expect(reconciled.subagentGuardrails).toBe(baseSnap.subagentGuardrails);
  });

  it("marks active subagents interrupted on shutdown/startup and injects progress into resume prompts", () => {
    const task = makeTaskWithSubagents();
    const shutdown = markTasksForAutoResumeOnShutdown([task], [], "2026-11-30T10:05:00.000Z");
    const afterShutdown = shutdown.tasks[0]!;
    expect(afterShutdown.subagents!.find((s) => s.id === "sub-tree01")!.status).toBe("interrupted");
    expect(afterShutdown.subagents!.find((s) => s.id === "sub-bld003")!.status).toBe("completed");

    // Startup crash recovery also interrupts lingering running subagents
    const startup = prepareTasksForStartupAutoResume([task]);
    expect(startup.changed).toBe(true);
    expect(startup.tasks[0]!.subagents!.find((s) => s.id === "sub-car002")!.status).toBe(
      "interrupted",
    );

    const sessionPrompt = buildSessionResumePrompt(afterShutdown);
    expect(sessionPrompt).toContain("[Previous Subagent Progress Before Restart]");
    expect(sessionPrompt).toContain("建物モデル作成 (sub-bld003): completed");
    expect(sessionPrompt).toContain("木モデル作成 (sub-tree01): interrupted");

    const fallbackPrompt = buildFallbackRerunPrompt(afterShutdown);
    expect(fallbackPrompt).toContain("[Previous Subagent Progress Before Restart]");
  });
});
