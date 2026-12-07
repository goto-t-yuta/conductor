import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { remarkConductorMath } from "../src/renderer/lib/remark-conductor-math.js";
import { describe, expect, it, vi } from "vitest";
import type { AgentTask, AppSnapshot, Project } from "../src/shared/types.js";
import {
  CONDUCTOR_SANITIZE_SCHEMA,
  conductorUrlTransform,
  MarkdownView,
  STABLE_MARKDOWN_COMPONENTS,
} from "../src/renderer/components/MarkdownView.js";
import { TaskInspectorModal } from "../src/renderer/components/TaskInspectorModal.js";
import { reconcileAppSnapshot } from "../src/renderer/lib/snapshot-reconcile.js";

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "proj-1",
    name: "conductor",
    path: "/Users/dev/conductor",
    colorHex: "#6366F1",
    gitBranch: "main",
    addedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeWideCodeBlock(lineCount = 25): string {
  const lines = Array.from(
    { length: lineCount },
    (_, i) =>
      `line-${String(i + 1).padStart(2, "0")}: ${"SEGMENT_ALPHA_BETA_GAMMA_DELTA_EPSILON_".repeat(4)}END_${i + 1}`,
  );
  return ["```text", ...lines, "```"].join("\n");
}

function makeWideMarkdownTable(): string {
  return [
    "| Column A | Column B | Column C | Column D | Column E | Column F |",
    "| --- | --- | --- | --- | --- | --- |",
    "| value-alpha-1234567890 | value-beta-1234567890 | value-gamma-1234567890 | value-delta-1234567890 | value-epsilon-1234567890 | value-zeta-1234567890 |",
  ].join("\n");
}

function makeTask(id: string, taskNumber: number, overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id,
    taskNumber,
    title: `Task ${taskNumber}`,
    summary: "",
    projectId: "proj-1",
    projectName: "conductor",
    projectPath: "/Users/dev/conductor",
    status: "needs_review",
    currentStep: null,
    workerThreadId: null,
    activeTurnId: null,
    previewURL: null,
    latestOutput: [
      "## Report",
      "",
      makeWideCodeBlock(25),
      "",
      makeWideMarkdownTable(),
      "",
      "## Report",
    ].join("\n"),
    activities: [],
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeSnapshot(tasks: AgentTask[]): AppSnapshot {
  return {
    projects: [makeProject()],
    scanRoots: [],
    tasks,
    messages: [],
    activeChatSessionId: "sess-1",
    chatSessions: [],
    browserTabs: [],
    activeBrowserTabId: null,
    isPickingElement: false,
    showTaskSidebar: true,
    showBrowserPane: false,
    isConnected: true,
    connectionStatus: "ready",
    activeResponderCount: 0,
    providers: {
      codex: { id: "codex", label: "Codex", available: true, detail: "ok", models: [] },
      agy: { id: "agy", label: "AGY", available: false, detail: "", models: [] },
      claude: { id: "claude", label: "Claude", available: false, detail: "", models: [] },
    },
    chatProvider: "codex",
    workerProvider: "codex",
    models: [],
    chatModel: null,
    chatEffort: null,
    workerModel: null,
    workerEffort: null,
    defaultIntegrationMode: "feature-branch",
    autoLandOnComplete: true,
    preferredLanguage: "ja",
    lastErrorBanner: null,
  };
}

interface ElementSummary {
  type: unknown;
  key: React.Key | null;
}

function collectElementsByType(
  node: React.ReactNode,
  targetType: unknown,
  acc: ElementSummary[] = [],
): ElementSummary[] {
  if (Array.isArray(node)) {
    for (const child of node) {
      collectElementsByType(child, targetType, acc);
    }
    return acc;
  }
  if (!React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return acc;
  }
  if (node.type === targetType) {
    acc.push({ type: node.type, key: node.key });
  }
  if (node.props?.children) {
    collectElementsByType(node.props.children, targetType, acc);
  }
  return acc;
}

function renderMarkdownTree(markdown: string): React.ReactElement {
  return ReactMarkdown({
    remarkPlugins: [remarkGfm, remarkConductorMath],
    rehypePlugins: [rehypeRaw, [rehypeSanitize, CONDUCTOR_SANITIZE_SCHEMA], rehypeKatex],
    urlTransform: conductorUrlTransform,
    components: STABLE_MARKDOWN_COMPONENTS,
    children: markdown,
  });
}

describe("TaskInspectorModal & MarkdownView horizontal scroll stability", () => {
  it("wraps both TaskInspectorModal and MarkdownView in React.memo", () => {
    const reactMemoSymbol = Symbol.for("react.memo");
    expect((TaskInspectorModal as unknown as { $$typeof?: symbol }).$$typeof).toBe(reactMemoSymbol);
    expect((MarkdownView as unknown as { $$typeof?: symbol }).$$typeof).toBe(reactMemoSymbol);
  });

  it("keeps ReactMarkdown custom component types invariant across renders and streaming appends", () => {
    const baseMarkdown = [
      "Intro paragraph",
      "",
      makeWideCodeBlock(25),
      "",
      makeWideMarkdownTable(),
    ].join("\n");

    const tree1 = renderMarkdownTree(baseMarkdown);
    const tree2 = renderMarkdownTree(baseMarkdown);

    // Streaming case 1: appending new prose and a second code block after existing blocks
    const streamedAppendBlock = [
      baseMarkdown,
      "",
      "Follow-up paragraph streamed later.",
      "",
      "```ts\nconsole.log('second block');\n```",
    ].join("\n");
    const tree3 = renderMarkdownTree(streamedAppendBlock);

    // Streaming case 2: appending lines into an active code block
    const streamedExtendCode = [
      "Intro paragraph",
      "",
      makeWideCodeBlock(28),
      "",
      makeWideMarkdownTable(),
    ].join("\n");
    const tree4 = renderMarkdownTree(streamedExtendCode);

    const pre1 = collectElementsByType(tree1, STABLE_MARKDOWN_COMPONENTS.pre);
    const pre2 = collectElementsByType(tree2, STABLE_MARKDOWN_COMPONENTS.pre);
    const pre3 = collectElementsByType(tree3, STABLE_MARKDOWN_COMPONENTS.pre);
    const pre4 = collectElementsByType(tree4, STABLE_MARKDOWN_COMPONENTS.pre);

    expect(pre1).toHaveLength(1);
    expect(pre2[0]).toEqual(pre1[0]);
    expect(pre2[0]?.type).toBe(STABLE_MARKDOWN_COMPONENTS.pre);
    expect(pre3).toHaveLength(2);
    // Existing first code block retains exact same key and component type
    expect(pre3[0]).toEqual(pre1[0]);
    expect(pre3[0]?.type).toBe(STABLE_MARKDOWN_COMPONENTS.pre);
    // Extending existing code block keeps exact same key and component type
    expect(pre4).toHaveLength(1);
    expect(pre4[0]).toEqual(pre1[0]);
    expect(pre4[0]?.type).toBe(STABLE_MARKDOWN_COMPONENTS.pre);

    const table1 = collectElementsByType(tree1, STABLE_MARKDOWN_COMPONENTS.table);
    const table2 = collectElementsByType(tree2, STABLE_MARKDOWN_COMPONENTS.table);
    const table3 = collectElementsByType(tree3, STABLE_MARKDOWN_COMPONENTS.table);
    const table4 = collectElementsByType(tree4, STABLE_MARKDOWN_COMPONENTS.table);

    expect(table1).toHaveLength(1);
    expect(table2[0]).toEqual(table1[0]);
    expect(table2[0]?.type).toBe(STABLE_MARKDOWN_COMPONENTS.table);
    expect(table3[0]).toEqual(table1[0]);
    expect(table4[0]).toEqual(table1[0]);
  });

  it("preserves unchanged selected task reference when another task updates in AppSnapshot", () => {
    const task1 = makeTask("task-1", 1);
    const task2 = makeTask("task-2", 2, { status: "running", latestOutput: "Step 1..." });
    const snap1 = makeSnapshot([task1, task2]);

    // Simulate incoming IPC snapshot where task-2 progresses while task-1 is untouched
    const incomingSnap2 = makeSnapshot([
      makeTask("task-1", 1),
      makeTask("task-2", 2, {
        status: "running",
        latestOutput: "Step 1...\nStep 2...",
        updatedAt: "2026-12-01T00:00:05.000Z",
      }),
    ]);

    const reconciled = reconcileAppSnapshot(snap1, incomingSnap2);
    expect(reconciled).not.toBe(snap1);
    expect(reconciled.tasks[0]).toBe(snap1.tasks[0]);
    expect(reconciled.tasks[1]).not.toBe(snap1.tasks[1]);
    expect(reconciled.projects[0]).toBe(snap1.projects[0]);
  });

  it("renders wide code block (with line count), scrollable table wrapper, and unique heading slugs inside TaskInspectorModal", () => {
    const task = makeTask("task-1", 1);
    const html = renderToStaticMarkup(
      <TaskInspectorModal
        task={task}
        project={makeProject()}
        projectColorHex="#6366F1"
        onClose={vi.fn()}
        onUpdateStatus={vi.fn()}
        onOpenPreviewUrl={vi.fn()}
        onOpenMarkdownFile={vi.fn()}
        onOpenImage={vi.fn()}
        onMentionInChat={vi.fn()}
        onStopWorker={vi.fn()}
      />,
    );

    expect(html).toContain('data-testid="inspector-latest-output"');
    expect(html).toContain(">text<");
    expect(html).toContain("25 lines");
    expect(html).toContain("overflow-x-auto");
    expect(html).toContain("conductor-md-table-wrap");

    // Verify duplicate heading slug numbering still works under stable MarkdownHeading components
    const docHtml = renderToStaticMarkup(
      <MarkdownView
        content={"# Overview\n\nBody\n\n# Overview"}
        headingIdPrefix="doc-"
        onOpenUrl={vi.fn()}
      />,
    );
    expect(docHtml).toContain('id="doc-overview"');
    expect(docHtml).toContain('id="doc-overview-1"');
  });
});
