import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { InspectorReviewSection } from "../src/renderer/components/inspector/InspectorReviewSection.js";
import { CodeReviewSettingsSection } from "../src/renderer/components/settings/CodeReviewSettingsSection.js";
import { TaskCard } from "../src/renderer/components/sidebar/TaskCard.js";
import { DEFAULT_CODE_REVIEW_CONFIG } from "../src/shared/review.js";
import type { AgentTask, TaskReviewRound } from "../src/shared/types.js";

function makeReviewRound(overrides: Partial<TaskReviewRound> = {}): TaskReviewRound {
  return {
    round: 1,
    trigger: "auto_post_worker",
    status: "completed",
    executionMode: "verify_only",
    browserVerificationUsed: true,
    ephemeralWorktreeUsed: false,
    verificationReceipt: {
      treeHash: "abc123456789",
      headCommit: "def987",
      source: "conductor_harness",
      cacheHit: true,
      passed: true,
      checks: [
        {
          command: "pnpm test",
          exitCode: 0,
          durationMs: 1500,
          passed: true,
          outputTail: "ok",
        },
      ],
      tamperingSignals: [
        {
          kind: "test_skipped",
          file: "test/auth.test.ts",
          detail: "it.skip が追加されました",
        },
      ],
      executedAt: "2026-12-21T00:00:00.000Z",
    },
    verdict: "request_changes",
    provider: "claude",
    model: "claude-opus-4-6",
    effort: "high",
    crossModel: true,
    baseCommit: "aaa",
    reviewedCommit: "abc123456789",
    summary: "状態遷移の競合バグを再現スクリプトで確認しました。",
    checkedCriteria: ["Concurrency", "Land safety"],
    findings: [
      {
        id: "F-r1-01",
        severity: "blocker",
        category: "concurrency",
        confidence: "high",
        file: "src/main/conductor-controller.ts",
        startLine: 8542,
        endLine: 8555,
        title: "Land 実行中に再レビューが重複起動される可能性",
        description: "排他ロックなしで再レビューが走ります。",
        evidence: "Repro script exited with code 1 showing double start.",
        verificationMethod: "repro_execution",
        verifiedByExecution: true,
        reproCommand: "node /tmp/repro.mjs",
        suggestedFix: "世代ロックで排他制御してください。",
      },
      {
        id: "F-r1-02",
        severity: "warning",
        downgradedFromBlocker: true,
        category: "maintainability",
        confidence: "medium",
        file: "src/shared/review.ts",
        startLine: 40,
        endLine: 40,
        title: "命名の整理候補",
        description: "より明確な名前を検討してください。",
        evidence: "Static review note on naming clarity.",
        verificationMethod: "static_analysis",
        verifiedByExecution: false,
      },
    ],
    counts: {
      blocker: 1,
      warning: 1,
      nit: 0,
      dismissedBlocker: 0,
      verifiedByExecution: 1,
    },
    usage: {
      inputTokens: 12000,
      cachedInputTokens: 4000,
      outputTokens: 1500,
      costUsd: 0.14,
      isEstimated: false,
    },
    startedAt: "2026-12-21T00:00:00.000Z",
    finishedAt: "2026-12-21T00:00:42.000Z",
    ...overrides,
  };
}

function makeTask(overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id: "task-ui-1",
    taskNumber: 894,
    title: "独立コードレビュー機能を実装する",
    summary: "別コンテキストのレビュワーを追加",
    projectId: "proj-1",
    projectName: "conductor",
    projectPath: "/Users/dev/conductor",
    worktreePath: "/Users/dev/worktrees/task-ui-1",
    worktreeBranch: "conductor/task-ui-1",
    status: "needs_review",
    provider: "codex",
    currentStep: null,
    workerThreadId: null,
    activeTurnId: null,
    previewURL: null,
    latestOutput: "",
    activities: [],
    createdAt: "2026-12-21T00:00:00.000Z",
    updatedAt: "2026-12-21T00:01:00.000Z",
    ...overrides,
  };
}

describe("Reviewer UI Components", () => {
  it("renders review status badges on TaskCard for running, fixing, approved, and escalated states", () => {
    const cases = [
      {
        status: "running" as const,
        reviewStatus: "running" as const,
        expectedText: "AIレビュー中 (R1)",
      },
      {
        status: "running" as const,
        reviewStatus: "fixing" as const,
        expectedText: "指摘修正中 (1/2)",
      },
      {
        status: "needs_review" as const,
        reviewStatus: "approved" as const,
        expectedText: "AIレビュー承認",
      },
      {
        status: "needs_review" as const,
        reviewStatus: "escalated" as const,
        expectedText: "Blocker 2件 · Land保留",
      },
    ];

    for (const c of cases) {
      const task = makeTask({
        status: c.status,
        reviewSummary: {
          status: c.reviewStatus,
          latestRound: 1,
          fixIterationsUsed: 1,
          maxFixIterations: 2,
          activeBlockerCount: c.reviewStatus === "escalated" ? 2 : 0,
          warningCount: 0,
          nitCount: 0,
          lastVerdict: c.reviewStatus === "approved" ? "approve" : "request_changes",
          updatedAt: "2026-12-21T00:01:00.000Z",
        },
      });
      const html = renderToStaticMarkup(
        <TaskCard
          task={task}
          colorHex="#6366F1"
          locale="ja"
          isSelected={false}
          onSelect={vi.fn()}
          onOpenPreview={vi.fn()}
          onMention={vi.fn()}
          onUpdateStatus={vi.fn()}
          onStop={vi.fn()}
          onDelete={vi.fn()}
        />,
      );
      expect(html).toContain('data-testid="task-review-pill"');
      expect(html).toContain(c.expectedText);
    }
  });

  it("renders InspectorReviewSection with receipt gate badge, tampering alert, findings, and actions", () => {
    const round = makeReviewRound();
    const task = makeTask({
      reviewSummary: {
        status: "escalated",
        latestRound: 1,
        latestExecutionMode: "verify_only",
        lastReceiptPassed: true,
        lastReceiptCacheHit: true,
        tamperingSignalCount: 1,
        fixIterationsUsed: 2,
        maxFixIterations: 2,
        activeBlockerCount: 1,
        warningCount: 1,
        nitCount: 0,
        lastVerdict: "request_changes",
        lastReviewerProvider: "claude",
        lastReviewerModel: "claude-opus-4-6",
        updatedAt: "2026-12-21T00:01:00.000Z",
      },
      reviewRounds: [round],
    });

    const html = renderToStaticMarkup(
      <InspectorReviewSection
        task={task}
        locale="ja"
        canRunReview={true}
        onRunReview={vi.fn()}
        onApplyReviewFixes={vi.fn()}
        onDismissFinding={vi.fn()}
        onOpenCodeFile={vi.fn()}
        showOverrideLand={true}
        onOverrideLand={vi.fn()}
      />,
    );

    expect(html).toContain('data-testid="inspector-review-section"');
    expect(html).toContain("Gate ✓ (cached)");
    expect(html).toContain("verify_only");
    expect(html).toContain("Cross");
    expect(html).toContain("再現確認済み");
    expect(html).toContain("テスト変更監査シグナル 1 件を検出");
    expect(html).toContain("src/main/conductor-controller.ts:8542-8555");
    expect(html).toContain("ブロッカーをすべて修正させる");
    expect(html).toContain("ブロッカーを無視して Land");
    expect(html).toContain("降格 (元Blocker)");
  });

  it("renders CodeReviewSettingsSection with all key configuration controls", () => {
    const html = renderToStaticMarkup(
      <CodeReviewSettingsSection
        config={{ ...DEFAULT_CODE_REVIEW_CONFIG, enabled: true, modelStrategy: "fixed" }}
        locale="ja"
        onUpdate={vi.fn()}
      />,
    );

    expect(html).toContain('data-testid="code-review-settings-section"');
    expect(html).toContain('data-testid="code-review-enabled-toggle"');
    expect(html).toContain('data-testid="code-review-execution-mode"');
    expect(html).toContain('data-testid="code-review-model-strategy"');
    expect(html).toContain('data-testid="code-review-fixed-provider"');
    expect(html).toContain('data-testid="code-review-land-gate-policy"');
    expect(html).toContain('data-testid="code-review-browser-verify-toggle"');
  });
});
