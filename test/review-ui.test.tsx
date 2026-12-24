import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ProviderModelMenu } from "../src/renderer/components/chat/ChatHeaderMenus.js";
import { InspectorReviewSection } from "../src/renderer/components/inspector/InspectorReviewSection.js";
import {
  CodeReviewSettingsSection,
  parseMaxFixIterationsInput,
} from "../src/renderer/components/settings/CodeReviewSettingsSection.js";
import { TaskCard } from "../src/renderer/components/sidebar/TaskCard.js";
import {
  buildFixedReviewerModelPatch,
  buildFixedReviewerProviderPatch,
  buildSwitchReviewStrategyPatch,
} from "../src/renderer/lib/reviewer-model-selection.js";
import { DEFAULT_CODE_REVIEW_CONFIG } from "../src/shared/review.js";
import type {
  AgentProvider,
  AgentTask,
  ProviderStatus,
  TaskReviewRound,
} from "../src/shared/types.js";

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
  it("omits AI review badges on TaskCard across all review states while preserving the violet search icon while reviewing", () => {
    const cases = [
      {
        status: "running" as const,
        reviewStatus: "running" as const,
        omittedText: "AIレビュー中 (R1)",
        expectVioletSearchIcon: true,
      },
      {
        status: "running" as const,
        reviewStatus: "fixing" as const,
        omittedText: "指摘修正中 (1/2)",
        expectVioletSearchIcon: false,
      },
      {
        status: "needs_review" as const,
        reviewStatus: "approved" as const,
        omittedText: "AIレビュー承認",
        expectVioletSearchIcon: false,
      },
      {
        status: "needs_review" as const,
        reviewStatus: "escalated" as const,
        omittedText: "Blocker 2件 · Land保留",
        expectVioletSearchIcon: false,
      },
      {
        status: "needs_review" as const,
        reviewStatus: "changes_requested" as const,
        omittedText: "Blocker 2件 · Land保留",
        expectVioletSearchIcon: false,
      },
      {
        status: "needs_review" as const,
        reviewStatus: "error" as const,
        omittedText: "AIレビューエラー",
        expectVioletSearchIcon: false,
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
          activeBlockerCount:
            c.reviewStatus === "escalated" || c.reviewStatus === "changes_requested" ? 2 : 0,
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
      expect(html).not.toContain('data-testid="task-review-pill"');
      expect(html).not.toContain(c.omittedText);
      if (c.expectVioletSearchIcon) {
        const searchIconMatch = html.match(/<svg[^>]*lucide-search[^>]*>/);
        expect(searchIconMatch).not.toBeNull();
        expect(searchIconMatch![0]).toContain("text-violet-500");
        expect(searchIconMatch![0]).toContain("animate-spin");
        expect(searchIconMatch![0]).not.toContain("animate-pulse");
      } else {
        expect(html).not.toContain("text-violet-500");
      }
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

  it("renders legacy escalated tasks with escalationReason='stalled' cleanly on TaskCard and InspectorReviewSection", () => {
    const round = makeReviewRound({ round: 2 });
    const legacyTask = makeTask({
      reviewSummary: {
        status: "escalated",
        latestRound: 2,
        latestExecutionMode: "verify_only",
        fixIterationsUsed: 1,
        maxFixIterations: 2,
        activeBlockerCount: 1,
        warningCount: 1,
        nitCount: 0,
        lastVerdict: "request_changes",
        lastReviewerProvider: "claude",
        lastReviewerModel: "claude-opus-4-6",
        escalationReason: "stalled",
        updatedAt: "2026-12-21T00:01:00.000Z",
      },
      reviewRounds: [round],
    });

    const cardHtml = renderToStaticMarkup(
      <TaskCard
        task={legacyTask}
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
    expect(cardHtml).toContain(legacyTask.title);
    expect(cardHtml).not.toContain('data-testid="task-review-pill"');
    expect(cardHtml).not.toContain("Blocker 1件 · Land保留");

    const inspectorHtml = renderToStaticMarkup(
      <InspectorReviewSection
        task={legacyTask}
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
    expect(inspectorHtml).toContain('data-testid="inspector-review-section"');
    expect(inspectorHtml).toContain("Blocker 1件 · Land保留");
    expect(inspectorHtml).toContain("ブロッカーをすべて修正させる");
  });

  it("renders non-holding blocker badge when task already landed with unresolved blockers under warn policy", () => {
    const round = makeReviewRound({ round: 2 });
    const landedWithBlocker = makeTask({
      landStatus: "landed",
      reviewSummary: {
        status: "escalated",
        latestRound: 2,
        latestExecutionMode: "verify_only",
        fixIterationsUsed: 2,
        maxFixIterations: 2,
        activeBlockerCount: 1,
        warningCount: 0,
        nitCount: 0,
        lastVerdict: "request_changes",
        lastReviewerProvider: "claude",
        lastReviewerModel: "claude-opus-4-6",
        escalationReason: "max_iterations",
        updatedAt: "2026-12-22T00:01:00.000Z",
      },
      reviewRounds: [round],
    });

    const cardHtml = renderToStaticMarkup(
      <TaskCard
        task={landedWithBlocker}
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
    expect(cardHtml).toContain(landedWithBlocker.title);
    expect(cardHtml).not.toContain('data-testid="task-review-pill"');
    expect(cardHtml).not.toContain("Blocker 1件");
    expect(cardHtml).not.toContain("Land保留");

    const inspectorHtml = renderToStaticMarkup(
      <InspectorReviewSection
        task={landedWithBlocker}
        locale="ja"
        canRunReview={true}
        onRunReview={vi.fn()}
        onApplyReviewFixes={vi.fn()}
        onDismissFinding={vi.fn()}
        onOpenCodeFile={vi.fn()}
      />,
    );
    expect(inspectorHtml).toContain("Blocker 1件");
    expect(inspectorHtml).not.toContain("Land保留");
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
    expect(html).toContain('data-testid="code-review-max-iterations"');
    expect(html).toContain('data-testid="code-review-browser-verify-toggle"');
  });

  it("renders uncapped numeric input for maxFixIterations and parses/normalizes values safely", () => {
    for (const count of [0, 2, 5, 10]) {
      const html = renderToStaticMarkup(
        <CodeReviewSettingsSection
          config={{ ...DEFAULT_CODE_REVIEW_CONFIG, maxFixIterations: count }}
          locale="ja"
          onUpdate={vi.fn()}
        />,
      );
      const inputMatch = html.match(/<input[^>]*data-testid="code-review-max-iterations"[^>]*>/);
      expect(inputMatch).not.toBeNull();
      const inputTag = inputMatch![0];
      expect(inputTag).toContain('type="number"');
      expect(inputTag).toContain('min="0"');
      expect(inputTag).toContain(`value="${count}"`);
      expect(inputTag).not.toMatch(/\bmax="/);
      expect(html).toContain("最大自動修正ループ回数（0 = 自動修正なし）");
    }

    const htmlEn = renderToStaticMarkup(
      <CodeReviewSettingsSection
        config={{ ...DEFAULT_CODE_REVIEW_CONFIG, maxFixIterations: 7 }}
        locale="en"
        onUpdate={vi.fn()}
      />,
    );
    expect(htmlEn).toContain("Max auto-fix iterations (0 = off)");
    expect(htmlEn).toContain('value="7"');

    expect(parseMaxFixIterationsInput("0")).toBe(0);
    expect(parseMaxFixIterationsInput("2")).toBe(2);
    expect(parseMaxFixIterationsInput("5")).toBe(5);
    expect(parseMaxFixIterationsInput("10")).toBe(10);
    expect(parseMaxFixIterationsInput(" 12.6 ")).toBe(13);
    expect(parseMaxFixIterationsInput("-3")).toBe(0);
    expect(parseMaxFixIterationsInput("")).toBeNull();
    expect(parseMaxFixIterationsInput("   ")).toBeNull();
    expect(parseMaxFixIterationsInput("abc")).toBeNull();
    expect(parseMaxFixIterationsInput("Infinity")).toBeNull();
  });

  it("renders shared ProviderModelSelector in CodeReviewSettingsSection and ProviderModelMenu for fixed reviewer models", () => {
    const sampleProviders: Record<AgentProvider, ProviderStatus> = {
      codex: {
        id: "codex",
        label: "Codex",
        available: true,
        detail: "Codex available",
        models: [
          {
            id: "gpt-5.4",
            model: "gpt-5.4",
            displayName: "GPT-5.4",
            description: "",
            supportedEfforts: ["low", "medium", "high", "xhigh"],
            defaultEffort: "high",
            isDefault: true,
          },
        ],
      },
      agy: {
        id: "agy",
        label: "AGY",
        available: true,
        detail: "AGY available",
        models: [
          {
            id: "gemini-neon-high",
            model: "Gemini Neon (High)",
            displayName: "Gemini Neon (High)",
            description: "",
            supportedEfforts: [],
            defaultEffort: "",
            isDefault: true,
          },
        ],
      },
      claude: {
        id: "claude",
        label: "Claude",
        available: true,
        detail: "Claude available",
        models: [
          {
            id: "opus",
            model: "claude-opus-4-6",
            displayName: "Claude Opus 4.6",
            description: "",
            supportedEfforts: ["low", "medium", "high", "max"],
            defaultEffort: "high",
            isDefault: true,
          },
          {
            id: "haiku",
            model: "claude-haiku-4-5",
            displayName: "Claude Haiku 4.5",
            description: "",
            supportedEfforts: ["low", "medium", "high"],
            defaultEffort: "low",
            isDefault: false,
          },
        ],
      },
    };

    const fixedClaudeConfig = {
      ...DEFAULT_CODE_REVIEW_CONFIG,
      enabled: true,
      modelStrategy: "fixed" as const,
      reviewerProvider: "claude" as const,
      reviewerModel: "claude-opus-4-6",
      reviewerEffort: "max",
    };

    const settingsHtmlJa = renderToStaticMarkup(
      <CodeReviewSettingsSection
        config={fixedClaudeConfig}
        providers={sampleProviders}
        locale="ja"
        onUpdate={vi.fn()}
      />,
    );
    expect(settingsHtmlJa).toContain('data-testid="code-review-fixed-model-picker"');
    expect(settingsHtmlJa).toContain('data-testid="code-review-fixed-provider-claude"');
    expect(settingsHtmlJa).toContain('data-testid="code-review-fixed-model"');
    expect(settingsHtmlJa).toContain("Claude Opus 4.6");
    expect(settingsHtmlJa).toContain('data-testid="code-review-fixed-effort-max"');
    expect(settingsHtmlJa).toContain("Claude · Claude Opus 4.6 · max");

    // AGY hides effort chips because supportedEfforts is empty
    const settingsHtmlAgy = renderToStaticMarkup(
      <CodeReviewSettingsSection
        config={{
          ...DEFAULT_CODE_REVIEW_CONFIG,
          enabled: true,
          modelStrategy: "fixed",
          reviewerProvider: "agy",
          reviewerModel: "Gemini Neon (High)",
          reviewerEffort: null,
        }}
        providers={sampleProviders}
        locale="en"
        onUpdate={vi.fn()}
      />,
    );
    expect(settingsHtmlAgy).toContain("Gemini Neon (High)");
    expect(settingsHtmlAgy).not.toContain('data-testid="code-review-fixed-effort"');
    expect(settingsHtmlAgy).not.toMatch(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/);

    // Unavailable fixed provider surfaces fallback warning
    const settingsHtmlUnavailable = renderToStaticMarkup(
      <CodeReviewSettingsSection
        config={fixedClaudeConfig}
        providers={{
          ...sampleProviders,
          claude: { ...sampleProviders.claude, available: false },
        }}
        locale="ja"
        onUpdate={vi.fn()}
      />,
    );
    expect(settingsHtmlUnavailable).toContain('data-testid="code-review-fixed-provider-unavailable"');

    // Top-header ProviderModelMenu also exposes the Reviewer section with the same picker
    const menuHtml = renderToStaticMarkup(
      <ProviderModelMenu
        providers={sampleProviders}
        chatProvider="codex"
        workerProvider="codex"
        chatModel="gpt-5.4"
        chatEffort="medium"
        workerModel="gpt-5.4"
        workerEffort="high"
        codeReviewConfig={fixedClaudeConfig}
        locale="ja"
        isOpen={true}
        onToggle={vi.fn()}
        onClose={vi.fn()}
        onSetChatProvider={vi.fn()}
        onSetWorkerProvider={vi.fn()}
        onSetChatModel={vi.fn()}
        onSetWorkerModel={vi.fn()}
        onUpdateCodeReviewConfig={vi.fn()}
      />,
    );
    expect(menuHtml).toContain('data-testid="header-review-model-section"');
    expect(menuHtml).toContain('data-testid="header-review-model-strategy"');
    expect(menuHtml).toContain('data-testid="header-review-fixed-provider-claude"');
    expect(menuHtml).toContain('data-testid="header-review-fixed-model"');
    expect(menuHtml).toContain('data-testid="header-review-fixed-effort-max"');

    // Selection helpers initialize and sanitize provider/model/effort patches consistently
    expect(
      buildSwitchReviewStrategyPatch("fixed", DEFAULT_CODE_REVIEW_CONFIG, sampleProviders),
    ).toEqual({
      modelStrategy: "fixed",
      reviewerProvider: "claude",
      reviewerModel: "claude-opus-4-6",
      reviewerEffort: "high",
    });

    expect(
      buildFixedReviewerProviderPatch("agy", fixedClaudeConfig, sampleProviders),
    ).toEqual({
      modelStrategy: "fixed",
      reviewerProvider: "agy",
      reviewerModel: "Gemini Neon (High)",
      reviewerEffort: null,
    });

    // Switching from Opus (effort=max) to Haiku (efforts=low/medium/high) falls back to Haiku's defaultEffort
    expect(
      buildFixedReviewerModelPatch(
        "claude",
        "claude-haiku-4-5",
        undefined,
        fixedClaudeConfig,
        sampleProviders,
      ),
    ).toEqual({
      modelStrategy: "fixed",
      reviewerProvider: "claude",
      reviewerModel: "claude-haiku-4-5",
      reviewerEffort: "low",
    });
  });
});
