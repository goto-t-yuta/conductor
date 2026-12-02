import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { BrowserManager } from "../src/main/browser-manager.js";
import {
  createAgyStreamParser,
  createClaudeStreamParser,
  type CliTurnCallbacks,
  type RunningCliTurn,
} from "../src/main/cli-agent-runner.js";
import type { CodexAppServerClient, CodexNotification } from "../src/main/codex-client.js";
import { ConductorController } from "../src/main/conductor-controller.js";
import { buildRemoteSnapshot, renderMobileFallbackHtml } from "../src/main/remote-server.js";
import { StateStore } from "../src/main/state-store.js";
import { TaskInspectorModal } from "../src/renderer/components/TaskInspectorModal.js";
import { areAgentTasksEqual } from "../src/renderer/lib/snapshot-reconcile.js";
import type { AgentTask, AppSnapshot, Project, WorkerProgressEntry } from "../src/shared/types.js";
import {
  WorkerOutputCollector,
  getTaskProgressMessages,
  resolveTaskFinalReport,
  resolveTaskLiveProgressText,
} from "../src/shared/worker-output.js";

const JAPANESE_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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

function createFakeCodexWorkerClient() {
  const listeners = new Set<(n: CodexNotification) => void>();
  let nextTurn = 1;
  const client = {
    label: "fake-worker",
    isConnected: () => true,
    onNotification: (fn: (n: CodexNotification) => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    onDisconnect: () => () => {},
    connect: async () => {},
    stop: () => {},
    listModels: async () => [],
    listRecentThreadCwds: async () => [],
    startThread: async () => "codex-thread-sep-1",
    resumeThread: async (opts: { threadId: string }) => opts.threadId,
    startTurn: async () => `codex-turn-${nextTurn++}`,
    interruptTurn: async () => {},
  } as unknown as CodexAppServerClient;

  return {
    client,
    emit(n: CodexNotification) {
      for (const fn of listeners) fn(n);
    },
  };
}

async function callMcp(
  controller: ConductorController,
  name: string,
  args: Record<string, unknown>,
) {
  return (
    controller as unknown as {
      handleMCPToolCall: (
        n: string,
        a: Record<string, unknown>,
      ) => Promise<{ text: string; isError?: boolean }>;
    }
  ).handleMCPToolCall(name, args);
}

function makeBaseTask(overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id: "task-sep-1",
    taskNumber: 7,
    title: "Separate progress messages from final report",
    summary: "Keep intermediate commentary out of final report",
    projectId: "proj-1",
    projectName: "conductor",
    projectPath: "/workspace/conductor",
    status: "needs_review",
    provider: "agy",
    currentStep: "完了・確認待ち",
    workerThreadId: null,
    activeTurnId: null,
    previewURL: null,
    latestOutput: "",
    activities: [],
    createdAt: "2026-12-02T01:00:00.000Z",
    updatedAt: "2026-12-02T01:05:00.000Z",
    ...overrides,
  };
}

describe("WorkerOutputCollector & helpers", () => {
  it("separates multi-turn intermediate progress messages from the final report", () => {
    const collector = new WorkerOutputCollector();
    collector.appendDelta("まず既存コードを確認します。");
    expect(collector.getActiveText()).toBe("まず既存コードを確認します。");

    const sealed1 = collector.sealCurrentAsProgress("2026-12-02T01:01:00.000Z", () => "p1");
    expect(sealed1).toEqual({
      id: "p1",
      text: "まず既存コードを確認します。",
      timestamp: "2026-12-02T01:01:00.000Z",
    });
    expect(collector.getActiveText()).toBe("");

    collector.appendDelta("次に修正を実装します。");
    const sealed2 = collector.sealCurrentAsProgress("2026-12-02T01:02:00.000Z", () => "p2");
    expect(sealed2?.text).toBe("次に修正を実装します。");

    collector.appendDelta("### 完了レポート\n\n実装とテストが完了しました。");
    const finalized = collector.finalize({ ok: true });

    expect(finalized.finalReport).toBe("### 完了レポート\n\n実装とテストが完了しました。");
    expect(finalized.progressMessages.map((p) => p.text)).toEqual([
      "まず既存コードを確認します。",
      "次に修正を実装します。",
    ]);
  });

  it("promotes the trailing message when a worker finishes cleanly right after a trailing tool call", () => {
    const collector = new WorkerOutputCollector();
    collector.appendDelta("調査を開始します。");
    collector.sealCurrentAsProgress("2026-12-02T01:01:00.000Z", () => "p1");
    collector.appendDelta("### 完了レポート\n修正しました。");
    // e.g., update_steps tool fired after the final text with no text afterward
    collector.sealCurrentAsProgress("2026-12-02T01:02:00.000Z", () => "p2");

    const finalized = collector.finalize({ ok: true, explicitFinalText: "" });
    expect(finalized.finalReport).toBe("### 完了レポート\n修正しました。");
    expect(finalized.progressMessages.map((p) => p.text)).toEqual(["調査を開始します。"]);
  });

  it("does not promote intermediate progress to finalReport on failure", () => {
    const collector = new WorkerOutputCollector();
    collector.appendDelta("テストを実行します。");
    collector.sealCurrentAsProgress("2026-12-02T01:01:00.000Z", () => "p1");

    const finalized = collector.finalize({ ok: false, explicitFinalText: "" });
    expect(finalized.finalReport).toBe("");
    expect(finalized.progressMessages.map((p) => p.text)).toEqual(["テストを実行します。"]);
  });

  it("guards against naive concatenated explicitFinalText when clean segments were tracked", () => {
    const collector = new WorkerOutputCollector();
    collector.appendDelta("Step 1 progress.");
    collector.sealCurrentAsProgress("2026-12-02T01:01:00.000Z", () => "p1");
    collector.appendDelta("Clean final report.");

    const finalized = collector.finalize({
      ok: true,
      explicitFinalText: "Step 1 progress.Clean final report.",
    });
    expect(finalized.finalReport).toBe("Clean final report.");
    expect(finalized.progressMessages.map((p) => p.text)).toEqual(["Step 1 progress."]);
  });

  it("preserves backwards compatibility for legacy tasks without finalReport/progressMessages", () => {
    const legacyCompleted = makeBaseTask({
      status: "needs_review",
      latestOutput: "Legacy final output",
    });
    expect(resolveTaskFinalReport(legacyCompleted)).toBe("Legacy final output");
    expect(resolveTaskLiveProgressText(legacyCompleted)).toBe("");
    expect(getTaskProgressMessages(legacyCompleted)).toEqual([]);

    const runningTask = makeBaseTask({
      status: "running",
      latestOutput: "Live streaming text",
      finalReport: null,
    });
    expect(resolveTaskFinalReport(runningTask)).toBe("");
    expect(resolveTaskLiveProgressText(runningTask)).toBe("Live streaming text");

    const failedNoReport = makeBaseTask({
      status: "failed",
      latestOutput: "",
      finalReport: null,
    });
    expect(resolveTaskFinalReport(failedNoReport)).toBe("");
  });
});

describe("Provider stream-json parsers (AGY & Claude)", () => {
  it("AGY stream-json parser separates intermediate steps from final result.response", () => {
    let boundaries = 0;
    let outcome: Parameters<NonNullable<CliTurnCallbacks["onComplete"]>>[0] | null = null;
    const parser = createAgyStreamParser({
      onTurnBoundary: () => {
        boundaries += 1;
      },
      onComplete: (res) => {
        outcome = res;
      },
    });

    parser.handleLine(
      JSON.stringify({
        event: "step_update",
        conversation_id: "agy-conv-1",
        step_update: { step_type: "agent_response", step_index: 1, text_delta: "現状を調査します。" },
      }),
    );
    parser.handleLine(
      JSON.stringify({
        event: "step_update",
        step_update: { step_type: "tool", step_index: 2, tool_name: "read_file", state: "DONE" },
      }),
    );
    parser.handleLine(
      JSON.stringify({
        event: "step_update",
        step_update: { step_type: "agent_response", step_index: 3, text_delta: "テストを実行します。" },
      }),
    );
    parser.handleLine(
      JSON.stringify({
        event: "step_update",
        step_update: { step_type: "tool", step_index: 4, tool_name: "run_command", state: "DONE" },
      }),
    );
    parser.handleLine(
      JSON.stringify({
        event: "step_update",
        step_update: {
          step_type: "agent_response",
          step_index: 5,
          text_delta: "### 完了レポート\nすべての修正が完了しました。",
        },
      }),
    );
    parser.handleLine(
      JSON.stringify({
        event: "result",
        result: {
          status: "SUCCESS",
          response: "### 完了レポート\nすべての修正が完了しました。",
        },
      }),
    );

    expect(boundaries).toBe(2);
    expect(outcome).not.toBeNull();
    expect(outcome!.ok).toBe(true);
    expect(outcome!.finalText).toBe("### 完了レポート\nすべての修正が完了しました。");
    expect(outcome!.progressMessages).toEqual(["現状を調査します。", "テストを実行します。"]);
  });

  it("Claude stream-json parser separates pre-tool commentary from final result", () => {
    let boundaries = 0;
    let outcome: Parameters<NonNullable<CliTurnCallbacks["onComplete"]>>[0] | null = null;
    const parser = createClaudeStreamParser({
      onTurnBoundary: () => {
        boundaries += 1;
      },
      onComplete: (res) => {
        outcome = res;
      },
    });

    parser.handleLine(
      JSON.stringify({
        type: "stream_event",
        event: { type: "message_start" },
      }),
    );
    parser.handleLine(
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text: "Checking repository layout..." },
        },
      }),
    );
    parser.handleLine(
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            { type: "text", text: "Checking repository layout..." },
            { type: "tool_use", id: "tool_1", name: "Read", input: { file_path: "src/app.ts" } },
          ],
        },
      }),
    );
    parser.handleLine(
      JSON.stringify({
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: "tool_1", is_error: false }],
        },
      }),
    );
    parser.handleLine(
      JSON.stringify({
        type: "stream_event",
        event: { type: "message_start" },
      }),
    );
    parser.handleLine(
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text: "## Final Report\nUpdated parser cleanly." },
        },
      }),
    );
    parser.handleLine(
      JSON.stringify({
        type: "result",
        is_error: false,
        result: "## Final Report\nUpdated parser cleanly.",
      }),
    );

    expect(boundaries).toBe(1);
    expect(outcome).not.toBeNull();
    expect(outcome!.ok).toBe(true);
    expect(outcome!.finalText).toBe("## Final Report\nUpdated parser cleanly.");
    expect(outcome!.progressMessages).toEqual(["Checking repository layout..."]);
  });
});

describe("ConductorController worker output separation (AGY & Codex)", () => {
  it("keeps AGY multi-turn progress out of completed latestOutput and chat TaskEvent preview", async () => {
    const storeDir = makeTempDir("conductor-sep-agy-store-");
    const projectDir = makeTempDir("conductor-sep-agy-proj-");
    const project: Project = {
      id: "proj-agy-sep",
      name: "conductor",
      path: projectDir,
      colorHex: "#3B82F6",
      gitBranch: null,
      addedAt: "2026-12-02T00:00:00.000Z",
    };

    let activeCallbacks: CliTurnCallbacks | null = null;
    const controller = new ConductorController({
      store: new StateStore(storeDir),
      browser: createFakeBrowserManager(),
      onSnapshot: () => {},
      workerClient: createFakeCodexWorkerClient().client,
      cliWorkerRunner: {
        runAgyTurn: (_opts, callbacks): RunningCliTurn => {
          activeCallbacks = callbacks;
          return { cancel: () => {} };
        },
      },
    });
    (controller as unknown as { projects: Project[] }).projects = [project];

    const startRes = await callMcp(controller, "start_worker", {
      project_name: "conductor",
      title: "Separate progress & final report",
      prompt: "Implement output separation",
      provider: "agy",
    });
    expect(startRes.isError).toBeFalsy();
    const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;
    expect(activeCallbacks).not.toBeNull();

    // Turn 1: progress message before tool call
    activeCallbacks!.onTextDelta?.("まず現状のパーサを確認します。");
    expect(controller.getSnapshot().tasks.find((t) => t.id === taskId)?.latestOutput).toBe(
      "まず現状のパーサを確認します。",
    );

    activeCallbacks!.onToolEvent?.({
      id: "t1",
      name: "read_file",
      detail: "src/main/cli-agent-runner.ts",
      completed: true,
    });
    const afterTool1 = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(afterTool1.latestOutput).toBe("");
    expect(afterTool1.progressMessages?.map((p) => p.text)).toEqual([
      "まず現状のパーサを確認します。",
    ]);

    // Turn 2: second progress message before second tool call
    activeCallbacks!.onTextDelta?.("修正を適用してテストを実行します。");
    expect(controller.getSnapshot().tasks.find((t) => t.id === taskId)?.latestOutput).toBe(
      "修正を適用してテストを実行します。",
    );

    activeCallbacks!.onToolEvent?.({
      id: "t2",
      name: "run_command",
      detail: "pnpm test",
      completed: true,
    });

    // Turn 3: clean final report
    activeCallbacks!.onTextDelta?.("### 完了レポート\n\n進捗と最終レポートを分離しました。");
    activeCallbacks!.onComplete?.({
      ok: true,
      finalText: "### 完了レポート\n\n進捗と最終レポートを分離しました。",
    });

    const finished = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(finished.status).toBe("needs_review");
    expect(finished.finalReport).toBe("### 完了レポート\n\n進捗と最終レポートを分離しました。");
    expect(finished.latestOutput).toBe("### 完了レポート\n\n進捗と最終レポートを分離しました。");
    expect(finished.latestOutput).not.toContain("まず現状のパーサを確認します。");
    expect(finished.latestOutput).not.toContain("修正を適用してテストを実行します。");
    expect(finished.progressMessages?.map((p) => p.text)).toEqual([
      "まず現状のパーサを確認します。",
      "修正を適用してテストを実行します。",
    ]);

    // Chat TaskEvent preview contains ONLY the final report
    const taskEventMsg = controller
      .getSnapshot()
      .messages.find((m) => m.role === "taskEvent" && m.relatedTaskId === taskId);
    expect(taskEventMsg).toBeDefined();
    expect(taskEventMsg!.text).toContain("進捗と最終レポートを分離しました。");
    expect(taskEventMsg!.text).not.toContain("まず現状のパーサを確認します。");
    expect(taskEventMsg!.text).not.toContain("修正を適用してテストを実行します。");

    // get_task_detail exposes separated final_report and progress_messages
    const detailRes = await callMcp(controller, "get_task_detail", { task_id: taskId });
    const detail = JSON.parse(detailRes.text) as {
      latest_output: string;
      final_report: string | null;
      progress_messages: Array<{ text: string }>;
    };
    expect(detail.latest_output).toBe("### 完了レポート\n\n進捗と最終レポートを分離しました。");
    expect(detail.final_report).toBe("### 完了レポート\n\n進捗と最終レポートを分離しました。");
    expect(detail.progress_messages.map((p) => p.text)).toEqual([
      "まず現状のパーサを確認します。",
      "修正を適用してテストを実行します。",
    ]);
  });

  it("separates Codex multi-item agentMessage commentary from the final report", async () => {
    const storeDir = makeTempDir("conductor-sep-codex-store-");
    const projectDir = makeTempDir("conductor-sep-codex-proj-");
    const project: Project = {
      id: "proj-codex-sep",
      name: "conductor",
      path: projectDir,
      colorHex: "#10B981",
      gitBranch: null,
      addedAt: "2026-12-02T00:00:00.000Z",
    };

    const fakeCodex = createFakeCodexWorkerClient();
    const controller = new ConductorController({
      store: new StateStore(storeDir),
      browser: createFakeBrowserManager(),
      onSnapshot: () => {},
      workerClient: fakeCodex.client,
    });
    (controller as unknown as { projects: Project[] }).projects = [project];

    const startRes = await callMcp(controller, "start_worker", {
      project_name: "conductor",
      title: "Codex separated output",
      prompt: "Run codex task",
      provider: "codex",
    });
    const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

    fakeCodex.emit({
      method: "turn/started",
      threadId: "codex-thread-sep-1",
      turnId: "codex-turn-1",
      itemId: null,
      params: {},
    });
    fakeCodex.emit({
      method: "item/agentMessage/delta",
      threadId: "codex-thread-sep-1",
      turnId: "codex-turn-1",
      itemId: "msg-1",
      params: { delta: "Investigating test failures..." },
    });
    fakeCodex.emit({
      method: "item/completed",
      threadId: "codex-thread-sep-1",
      turnId: "codex-turn-1",
      itemId: "msg-1",
      params: { item: { type: "agentMessage", id: "msg-1", text: "Investigating test failures..." } },
    });
    fakeCodex.emit({
      method: "item/started",
      threadId: "codex-thread-sep-1",
      turnId: "codex-turn-1",
      itemId: "cmd-1",
      params: { item: { type: "commandExecution", command: "pnpm test" } },
    });
    fakeCodex.emit({
      method: "item/completed",
      threadId: "codex-thread-sep-1",
      turnId: "codex-turn-1",
      itemId: "cmd-1",
      params: { item: { type: "commandExecution", command: "pnpm test", aggregatedOutput: "ok" } },
    });
    fakeCodex.emit({
      method: "item/agentMessage/delta",
      threadId: "codex-thread-sep-1",
      turnId: "codex-turn-1",
      itemId: "msg-2",
      params: { delta: "## Summary\nFixed all tests." },
    });

    // While streaming msg-2, latestOutput must contain ONLY msg-2 (never msg-1 + msg-2)
    const streamingTask = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(streamingTask.latestOutput).toBe("## Summary\nFixed all tests.");
    expect(streamingTask.progressMessages?.map((p) => p.text)).toEqual([
      "Investigating test failures...",
    ]);

    fakeCodex.emit({
      method: "turn/completed",
      threadId: "codex-thread-sep-1",
      turnId: "codex-turn-1",
      itemId: null,
      params: { turn: { status: "completed" } },
    });

    const completed = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(completed.status).toBe("needs_review");
    expect(completed.finalReport).toBe("## Summary\nFixed all tests.");
    expect(completed.latestOutput).toBe("## Summary\nFixed all tests.");
    expect(completed.progressMessages?.map((p) => p.text)).toEqual([
      "Investigating test failures...",
    ]);

    const taskEventMsg = controller
      .getSnapshot()
      .messages.find((m) => m.role === "taskEvent" && m.relatedTaskId === taskId);
    expect(taskEventMsg?.text).toContain("Fixed all tests.");
    expect(taskEventMsg?.text).not.toContain("Investigating test failures...");
  });

  it("preserves progressMessages and shows error in TaskEvent when worker fails mid-work", async () => {
    const storeDir = makeTempDir("conductor-sep-fail-store-");
    const projectDir = makeTempDir("conductor-sep-fail-proj-");
    const project: Project = {
      id: "proj-fail-sep",
      name: "conductor",
      path: projectDir,
      colorHex: "#EF4444",
      gitBranch: null,
      addedAt: "2026-12-02T00:00:00.000Z",
    };

    let activeCallbacks: CliTurnCallbacks | null = null;
    const controller = new ConductorController({
      store: new StateStore(storeDir),
      browser: createFakeBrowserManager(),
      onSnapshot: () => {},
      workerClient: createFakeCodexWorkerClient().client,
      cliWorkerRunner: {
        runAgyTurn: (_opts, callbacks): RunningCliTurn => {
          activeCallbacks = callbacks;
          return { cancel: () => {} };
        },
      },
    });
    (controller as unknown as { projects: Project[] }).projects = [project];

    const startRes = await callMcp(controller, "start_worker", {
      project_name: "conductor",
      title: "Failing task",
      prompt: "Run failing build",
      provider: "agy",
    });
    const taskId = (JSON.parse(startRes.text) as { task: { id: string } }).task.id;

    activeCallbacks!.onTextDelta?.("ビルドを実行中です...");
    activeCallbacks!.onToolEvent?.({
      id: "t1",
      name: "run_command",
      detail: "pnpm build",
      completed: true,
      isError: true,
    });
    activeCallbacks!.onComplete?.({
      ok: false,
      finalText: "",
      errorMessage: "Process exited with code 1",
    });

    const failed = controller.getSnapshot().tasks.find((t) => t.id === taskId)!;
    expect(failed.status).toBe("failed");
    expect(failed.finalReport).toBeNull();
    expect(failed.latestOutput).toBe("");
    expect(failed.progressMessages?.map((p) => p.text)).toEqual(["ビルドを実行中です..."]);

    const taskEventMsg = controller
      .getSnapshot()
      .messages.find((m) => m.role === "taskEvent" && m.relatedTaskId === taskId);
    expect(taskEventMsg?.text).toContain("Process exited with code 1");
    expect(taskEventMsg?.text).not.toContain("ビルドを実行中です...");
  });
});

describe("Persistence, snapshot reconcile, remote projection, and TaskInspectorModal UI", () => {
  it("persists finalReport and progressMessages in StateStore and detects changes in areAgentTasksEqual", () => {
    const storeDir = makeTempDir("conductor-sep-persist-");
    const store = new StateStore(storeDir);
    const progress: WorkerProgressEntry[] = [
      { id: "p1", text: "Step 1 done", timestamp: "2026-12-02T01:01:00.000Z" },
      { id: "p2", text: "Step 2 done", timestamp: "2026-12-02T01:02:00.000Z" },
    ];
    const task = makeBaseTask({
      latestOutput: "### Final Report\nAll done.",
      finalReport: "### Final Report\nAll done.",
      progressMessages: progress,
    });

    store.save({ ...store.load(), tasks: [task] });
    const reloaded = store.load().tasks.find((t) => t.id === task.id)!;
    expect(reloaded.finalReport).toBe("### Final Report\nAll done.");
    expect(reloaded.progressMessages).toEqual(progress);

    expect(areAgentTasksEqual(task, reloaded)).toBe(true);
    expect(
      areAgentTasksEqual(task, {
        ...reloaded,
        progressMessages: [
          ...progress,
          { id: "p3", text: "Step 3", timestamp: "2026-12-02T01:03:00.000Z" },
        ],
      }),
    ).toBe(false);
    expect(areAgentTasksEqual(task, { ...reloaded, finalReport: "Updated report" })).toBe(false);
  });

  it("projects finalReport and progressMessages cleanly for remote/mobile clients", () => {
    const task = makeBaseTask({
      latestOutput: "### 最終レポート\n完了しました。",
      finalReport: "### 最終レポート\n完了しました。",
      progressMessages: [
        { id: "p1", text: "ファイルを読み込み中", timestamp: "2026-12-02T01:01:00.000Z" },
        { id: "p2", text: "テストを実行中", timestamp: "2026-12-02T01:02:00.000Z" },
      ],
    });
    const snapshot = {
      tasks: [task],
      projects: [],
      messages: [],
      browserTabs: [],
    } as unknown as AppSnapshot;

    const projected = buildRemoteSnapshot(snapshot);
    const projTask = (
      projected.tasks as Array<{
        finalReport?: string | null;
        progressMessages?: WorkerProgressEntry[];
        progressCount?: number;
      }>
    )[0]!;
    expect(projTask.finalReport).toBe("### 最終レポート\n完了しました。");
    expect(projTask.progressCount).toBe(2);
    expect(projTask.progressMessages?.map((p) => p.text)).toEqual([
      "ファイルを読み込み中",
      "テストを実行中",
    ]);

    const mobileHtml = renderMobileFallbackHtml();
    expect(mobileHtml).toContain("mobile-progress-log-section");
    expect(mobileHtml).toContain("toggleTaskProgressLog");
    expect(mobileHtml).toContain("最終レポート");
    expect(mobileHtml).toContain("実行中の進捗");
  });

  it("renders Final Report prominently and collapses Progress Log by default for completed tasks", () => {
    const task = makeBaseTask({
      status: "needs_review",
      latestOutput: "### 完了レポート\n\n最終結果のみをここへ表示します。",
      finalReport: "### 完了レポート\n\n最終結果のみをここへ表示します。",
      progressMessages: [
        { id: "p1", text: "既存コードを確認中です。", timestamp: "2026-12-02T01:01:00.000Z" },
        { id: "p2", text: "テストを実行中です。", timestamp: "2026-12-02T01:02:00.000Z" },
      ],
    });

    const collapsedHtml = renderToStaticMarkup(
      <TaskInspectorModal
        task={task}
        projectColorHex="#3B82F6"
        locale="ja"
        onClose={vi.fn()}
        onUpdateStatus={vi.fn()}
        onOpenPreviewUrl={vi.fn()}
        onMentionInChat={vi.fn()}
        onStopWorker={vi.fn()}
      />,
    );

    expect(collapsedHtml).toContain('data-testid="inspector-latest-output"');
    expect(collapsedHtml).toContain("最終レポート");
    expect(collapsedHtml).toContain("最終結果のみをここへ表示します。");
    expect(collapsedHtml).toContain('data-testid="inspector-progress-log-toggle"');
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).toContain("途中の進捗ログ（2件）");
    expect(collapsedHtml).not.toContain('data-testid="inspector-progress-log-list"');
    expect(collapsedHtml).not.toContain("既存コードを確認中です。");

    const expandedHtml = renderToStaticMarkup(
      <TaskInspectorModal
        task={task}
        projectColorHex="#3B82F6"
        locale="ja"
        defaultProgressLogExpanded={true}
        onClose={vi.fn()}
        onUpdateStatus={vi.fn()}
        onOpenPreviewUrl={vi.fn()}
        onMentionInChat={vi.fn()}
        onStopWorker={vi.fn()}
      />,
    );

    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain('data-testid="inspector-progress-log-list"');
    expect(expandedHtml).toContain("既存コードを確認中です。");
    expect(expandedHtml).toContain("テストを実行中です。");
    expect(expandedHtml.indexOf("既存コードを確認中です。")).toBeLessThan(
      expandedHtml.indexOf("テストを実行中です。"),
    );
  });

  it("renders Live Progress with intermediate history and active streaming output while running", () => {
    const runningTask = makeBaseTask({
      status: "running",
      currentStep: "AGY が報告を生成中...",
      latestOutput: "変更内容の検証を進めています...",
      finalReport: null,
      progressMessages: [
        { id: "p1", text: "まずコード構成を調査します。", timestamp: "2026-12-02T01:01:00.000Z" },
      ],
    });

    const html = renderToStaticMarkup(
      <TaskInspectorModal
        task={runningTask}
        projectColorHex="#3B82F6"
        locale="ja"
        onClose={vi.fn()}
        onUpdateStatus={vi.fn()}
        onOpenPreviewUrl={vi.fn()}
        onMentionInChat={vi.fn()}
        onStopWorker={vi.fn()}
      />,
    );

    expect(html).toContain('data-testid="inspector-live-progress"');
    expect(html).toContain("実行中の進捗");
    expect(html).toContain('data-testid="inspector-live-progress-history"');
    expect(html).toContain("まずコード構成を調査します。");
    expect(html).toContain('data-testid="inspector-live-output"');
    expect(html).toContain("変更内容の検証を進めています...");
    expect(html).not.toContain('data-testid="inspector-latest-output"');
  });

  it("auto-expands Progress Log when a failed task has no final report and supports clean English locale", () => {
    const failedEnTask = makeBaseTask({
      status: "failed",
      currentStep: "Failed",
      latestOutput: "",
      finalReport: null,
      progressMessages: [
        { id: "p1", text: "Started running build check.", timestamp: "2026-12-02T01:01:00.000Z" },
      ],
    });

    const html = renderToStaticMarkup(
      <TaskInspectorModal
        task={failedEnTask}
        projectColorHex="#EF4444"
        locale="en"
        onClose={vi.fn()}
        onUpdateStatus={vi.fn()}
        onOpenPreviewUrl={vi.fn()}
        onMentionInChat={vi.fn()}
        onStopWorker={vi.fn()}
      />,
    );

    expect(html).not.toContain('data-testid="inspector-latest-output"');
    expect(html).toContain('data-testid="inspector-progress-log-toggle"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("Progress log (1)");
    expect(html).toContain("Started running build check.");
    expect(html).not.toMatch(JAPANESE_CHAR_RE);
  });
});
