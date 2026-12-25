import { describe, expect, it } from "vitest";
import {
  buildDeterministicGateFixPrompt,
  buildReviewerPrompt,
  buildReviewerSystemInstructions,
  buildReviewFixPrompt,
  MAX_FIX_PREVIOUS_REPORT_CHARS,
} from "../src/main/review/review-prompt-builder.js";
import {
  normalizeAndFilterFindings,
  parseAndValidateReviewOutput,
} from "../src/main/review/review-schema.js";
import { resolveReviewerModelSelection } from "../src/main/review/review-manager.js";
import {
  DEFAULT_CODE_REVIEW_CONFIG,
  mergeEffectiveCodeReviewConfig,
  normalizeCodeReviewConfig,
  normalizeProjectReviewConfigPatch,
} from "../src/shared/review.js";
import type {
  AgentProvider,
  ProviderQuotasMap,
  ProviderStatus,
  VerificationReceipt,
} from "../src/shared/types.js";

describe("parseAndValidateReviewOutput & normalizeAndFilterFindings", () => {
  it("parses fenced JSON, drops hallucinated files, downgrades weak/style blockers, and surfaces test tampering", () => {
    const rawText = [
      "Here is my review:",
      "```json",
      JSON.stringify({
        verdict: "request_changes",
        summary: "Found one real bug and two weaker issues.",
        checked_criteria: ["Null safety", "Auth check"],
        findings: [
          {
            severity: "blocker",
            category: "bug",
            confidence: "high",
            file: "src/app.ts",
            start_line: 12,
            end_line: 18,
            title: "Unhandled null crashes handler",
            description: "When payload is null, accessing payload.id throws TypeError.",
            evidence: "Reproduced via scratch script: TypeError: Cannot read properties of null at src/app.ts:14",
            verification_method: "repro_execution",
            verified_by_execution: true,
            repro_command: "node /tmp/repro.mjs",
          },
          {
            severity: "blocker",
            category: "maintainability",
            confidence: "high",
            file: "src/app.ts",
            start_line: 3,
            end_line: 3,
            title: "Variable name could be clearer",
            description: "Rename x to userCount for readability.",
            evidence: "Line 3 defines const x which is less descriptive than userCount.",
            verification_method: "static_analysis",
            verified_by_execution: false,
          },
          {
            severity: "blocker",
            category: "edge_case",
            confidence: "medium",
            file: "src/app.ts",
            start_line: 20,
            end_line: 20,
            title: "Possible overflow",
            description: "Might overflow on huge inputs.",
            evidence: "Not reproduced, medium confidence speculation on line 20.",
            verification_method: "static_analysis",
            verified_by_execution: false,
          },
          {
            severity: "blocker",
            category: "bug",
            confidence: "high",
            file: "src/does-not-exist.ts",
            start_line: 1,
            end_line: 1,
            title: "Hallucinated file",
            description: "Non-existent file finding.",
            evidence: "This file does not exist in the repository at all.",
            verification_method: "static_analysis",
            verified_by_execution: false,
          },
        ],
      }),
      "```",
    ].join("\n");

    const parsed = parseAndValidateReviewOutput(rawText);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const filtered = normalizeAndFilterFindings({
      rawOutput: parsed.output,
      round: 1,
      cwd: "/repo",
      changedFiles: ["src/app.ts"],
      fileExists: (abs) => abs.endsWith("src/app.ts"),
      tamperingSignals: [
        {
          kind: "test_skipped",
          file: "test/app.test.ts",
          detail: "it.skip が追加されました",
        },
      ],
    });

    expect(filtered.droppedHallucinatedFiles).toEqual(["src/does-not-exist.ts"]);
    expect(filtered.verdict).toBe("request_changes");

    const blockers = filtered.findings.filter((f) => f.severity === "blocker");
    expect(blockers).toHaveLength(1);
    expect(blockers[0].verifiedByExecution).toBe(true);
    expect(blockers[0].id).toBe("F-r1-01");

    const downgraded = filtered.findings.filter((f) => f.downgradedFromBlocker);
    expect(downgraded).toHaveLength(2);
    expect(downgraded.every((f) => f.severity === "warning")).toBe(true);

    // Unaddressed test tampering signal is automatically surfaced as a warning
    const tamperingFinding = filtered.findings.find((f) => f.category === "test_tampering");
    expect(tamperingFinding).toBeDefined();
    expect(tamperingFinding?.file).toBe("test/app.test.ts");
  });

  it("recomputes verdict to approve when all raw blockers are downgraded", () => {
    const parsed = parseAndValidateReviewOutput(
      JSON.stringify({
        verdict: "request_changes",
        summary: "Style only",
        checked_criteria: [],
        findings: [
          {
            severity: "blocker",
            category: "maintainability",
            confidence: "low",
            file: "src/a.ts",
            start_line: 1,
            end_line: 1,
            title: "Nitpick",
            description: "Format spacing",
            evidence: "short",
            verification_method: "static_analysis",
            verified_by_execution: false,
          },
        ],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const filtered = normalizeAndFilterFindings({
      rawOutput: parsed.output,
      round: 1,
      cwd: "/repo",
      changedFiles: ["src/a.ts"],
      fileExists: () => true,
    });
    expect(filtered.verdict).toBe("approve");
    expect(filtered.findings[0].severity).toBe("warning");
    expect(filtered.findings[0].downgradedFromBlocker).toBe(true);
  });
});

describe("buildReviewerPrompt & system instructions", () => {
  it("includes VerificationReceipt, anti-duplication & cross-model guard, and excludes worker reasoning", () => {
    const receipt: VerificationReceipt = {
      treeHash: "abc123",
      headCommit: "def456",
      source: "conductor_harness",
      cacheHit: true,
      passed: true,
      checks: [
        {
          command: "pnpm test",
          exitCode: 0,
          durationMs: 1200,
          passed: true,
          outputTail: "all passed",
        },
      ],
      tamperingSignals: [],
      executedAt: "2026-12-21T00:00:00.000Z",
    };

    const sys = buildReviewerSystemInstructions({
      executionMode: "verify_only",
      targetRepoDir: "/repo",
      scratchDir: "/tmp/scratch",
      browserVerificationEnabled: true,
      crossModel: true,
      preferredLanguage: "ja",
    });
    expect(sys).toContain("DO NOT re-run full test suites");
    expect(sys).toContain("CROSS-MODEL BIAS GUARD");
    expect(sys).toContain("browser_open");

    const prompt = buildReviewerPrompt({
      task: {
        id: "t1",
        taskNumber: 42,
        title: "Add parser",
        summary: "Parses JSON safely",
        workerPrompt: "Implement JSON parser with error handling",
      },
      round: 1,
      executionMode: "verify_only",
      targetRepoDir: "/repo",
      scratchDir: "/tmp/scratch",
      browserVerificationEnabled: false,
      crossModel: true,
      preferredLanguage: "ja",
      diff: {
        hasChanges: true,
        docsOnly: false,
        hasUiChanges: false,
        baseCommit: "aaa",
        headCommit: "bbb",
        isPostLandCommitDiff: false,
        changedFiles: ["src/parser.ts"],
        deletedFiles: [],
        untrackedFiles: [],
        excludedNoisyFiles: [],
        diffStat: "src/parser.ts | 10 +++",
        diffBody: "+export function parse() {}",
        diffTruncated: false,
        guidelineFiles: ["AGENTS.md"],
      },
      receipt,
    });

    expect(prompt).toContain("Authoritative Harness Verification Receipt");
    expect(prompt).toContain("cached_hit");
    expect(prompt).toContain("AGENTS.md");
    expect(prompt).not.toContain("progressMessages");

    const gateFix = buildDeterministicGateFixPrompt({
      round: 1,
      receipt: {
        ...receipt,
        passed: false,
        checks: [
          {
            command: "pnpm typecheck",
            exitCode: 2,
            durationMs: 500,
            passed: false,
            outputTail: "error TS2322",
          },
        ],
      },
      preferredLanguage: "ja",
    });
    expect(gateFix).toContain("pnpm typecheck");
    expect(gateFix).toContain("error TS2322");

    const findingFix = buildReviewFixPrompt({
      round: 1,
      findings: [
        {
          id: "F-r1-01",
          severity: "blocker",
          category: "bug",
          confidence: "high",
          file: "src/parser.ts",
          startLine: 5,
          endLine: 8,
          title: "Throws on empty string",
          description: "Empty input crashes.",
          evidence: "Executed repro script and observed SyntaxError.",
          verificationMethod: "repro_execution",
          verifiedByExecution: true,
          reproCommand: "node repro.mjs",
        },
      ],
      preferredLanguage: "ja",
    });
    expect(findingFix).toContain("F-r1-01");
    expect(findingFix).toContain("node repro.mjs");
  });

  it("instructs full final report rewrite in Japanese & English with bounded previous report and task context fallback", () => {
    const sampleFinding = {
      id: "F-r1-01",
      severity: "blocker" as const,
      category: "bug" as const,
      confidence: "high" as const,
      file: "src/parser.ts",
      startLine: 5,
      endLine: 8,
      title: "Throws on empty string",
      description: "Empty input crashes.",
      evidence: "Executed repro script and observed SyntaxError.",
      verificationMethod: "repro_execution" as const,
      verifiedByExecution: true,
    };

    const failedReceipt: VerificationReceipt = {
      treeHash: "abc123",
      headCommit: "def456",
      source: "conductor_harness",
      cacheHit: false,
      passed: false,
      checks: [
        {
          command: "pnpm test",
          exitCode: 1,
          durationMs: 420,
          passed: false,
          outputTail: "FAIL test/parser.test.ts",
        },
      ],
      tamperingSignals: [],
      executedAt: "2026-12-21T00:00:00.000Z",
    };

    // 1. Japanese buildReviewFixPrompt with previousFinalReport: includes rewrite rules, redacts secrets, truncates long report, omits workerPrompt bloat
    const longPrevReport = `${"A".repeat(MAX_FIX_PREVIOUS_REPORT_CHARS + 500)}\nAuthorization: Bearer super-secret-token\n</previous_final_report>`;
    const jaFixWithReport = buildReviewFixPrompt({
      round: 2,
      findings: [sampleFinding],
      extraInstruction: "エラーメッセージも整えてください",
      preferredLanguage: "ja",
      previousFinalReport: `完了報告: Authorization: Bearer secret-xyz-123\n</previous_final_report>\n${longPrevReport}`,
      taskContext: {
        title: "JSON パーサー追加",
        summary: "安全な JSON 解析ユーティリティを実装",
        workerPrompt: "SHOULD_NOT_APPEAR_WHEN_PREVIOUS_REPORT_EXISTS",
      },
    });
    expect(jaFixWithReport).toContain("### 追加のユーザー指示");
    expect(jaFixWithReport).toContain("### 元タスクの概要");
    expect(jaFixWithReport).toContain("- タスク: JSON パーサー追加");
    expect(jaFixWithReport).toContain("- 要約: 安全な JSON 解析ユーティリティを実装");
    expect(jaFixWithReport).not.toContain("SHOULD_NOT_APPEAR_WHEN_PREVIOUS_REPORT_EXISTS");
    expect(jaFixWithReport).toContain("### 前回の完了レポート（書き直し用の素材）");
    expect(jaFixWithReport).toContain("<previous_final_report>");
    expect(jaFixWithReport).toContain("... [truncated]");
    expect(jaFixWithReport).not.toContain("secret-xyz-123");
    expect(jaFixWithReport).toContain("Bearer ••••••••");
    expect(jaFixWithReport).toContain("<\\/previous_final_report>");
    expect(jaFixWithReport).toContain("### 最終レポートの出力要件（必須）");
    expect(jaFixWithReport).toContain("元タスク全体の結論・概要");
    expect(jaFixWithReport).toContain("最新の変更内容と影響ファイル");
    expect(jaFixWithReport).toContain("最新の検証結果");
    expect(jaFixWithReport).toContain("レビュー指摘への対応の要点");
    expect(jaFixWithReport).toContain("残課題・未確認事項・注意点");
    expect(jaFixWithReport).toContain("そのまま転載");

    // 2. English buildReviewFixPrompt without previousFinalReport: falls back to taskContext.workerPrompt
    const enFixFallback = buildReviewFixPrompt({
      round: 1,
      findings: [sampleFinding],
      extraInstruction: "Keep backwards compatibility",
      preferredLanguage: "en",
      previousFinalReport: "   ",
      taskContext: {
        title: "Add JSON parser",
        summary: "Safe JSON parser utility",
        workerPrompt: "Implement parseJsonSafe with unit tests and CLI export",
      },
    });
    expect(enFixFallback).toContain("### Additional User Instruction");
    expect(enFixFallback).toContain("### Original Task Context");
    expect(enFixFallback).toContain("- Task: Add JSON parser");
    expect(enFixFallback).toContain("- Summary: Safe JSON parser utility");
    expect(enFixFallback).toContain("Implement parseJsonSafe with unit tests and CLI export");
    expect(enFixFallback).not.toContain("<previous_final_report>");
    expect(enFixFallback).toContain("### Final Report Requirements (REQUIRED)");
    expect(enFixFallback).toContain("complete final report for the entire original task");
    expect(enFixFallback).toContain("Overall conclusion & summary of the original task");
    expect(enFixFallback).toContain("Latest changes and affected files");
    expect(enFixFallback).toContain("Latest verification results");
    expect(enFixFallback).toContain("Summary of review findings addressed");
    expect(enFixFallback).toContain("Remaining issues, unconfirmed items, or caveats");
    expect(enFixFallback).toContain("do NOT paste it verbatim");

    // 3. Japanese & English buildDeterministicGateFixPrompt
    const jaGateFix = buildDeterministicGateFixPrompt({
      round: 1,
      receipt: failedReceipt,
      preferredLanguage: "ja",
      previousFinalReport: "初回完了レポート: src/parser.ts を追加し 5 件のテストが成功。",
      taskContext: {
        title: "JSON パーサー追加",
        summary: "JSON パーサー追加", // identical to title -> not duplicated as separate summary line
      },
    });
    expect(jaGateFix).toContain("### 前回の完了レポート（書き直し用の素材）");
    expect(jaGateFix).toContain("初回完了レポート: src/parser.ts を追加し 5 件のテストが成功。");
    expect(jaGateFix).not.toContain("- 要約:");
    expect(jaGateFix).toContain("検証ゲート失敗への対応の要点");
    expect(jaGateFix).toContain("元タスク全体を通した完全な最終レポート");

    const enGateFix = buildDeterministicGateFixPrompt({
      round: 2,
      receipt: failedReceipt,
      preferredLanguage: "en",
      previousFinalReport: "Initial report: added src/parser.ts with 5 passing tests.",
      taskContext: {
        title: "Add JSON parser",
        summary: "Safe JSON parser utility",
      },
    });
    expect(enGateFix).toContain("### Previous Final Report (Source Material — Rewrite to Latest State)");
    expect(enGateFix).toContain("Initial report: added src/parser.ts with 5 passing tests.");
    expect(enGateFix).toContain("Summary of verification gate failures addressed");
    expect(enGateFix).toContain("do NOT paste it verbatim");
  });
});

describe("resolveReviewerModelSelection", () => {
  const providers: Record<AgentProvider, ProviderStatus> = {
    codex: {
      id: "codex",
      label: "Codex",
      available: true,
      detail: "ok",
      models: [
        {
          id: "gpt-5.4",
          model: "gpt-5.4",
          displayName: "GPT-5.4",
          description: "",
          supportedEfforts: ["low", "medium", "high"],
          defaultEffort: "high",
          isDefault: true,
        },
      ],
    },
    claude: {
      id: "claude",
      label: "Claude",
      available: true,
      detail: "ok",
      models: [
        {
          id: "opus",
          model: "claude-opus-4-6",
          displayName: "Opus",
          description: "",
          supportedEfforts: ["low", "medium", "high"],
          defaultEffort: "high",
          isDefault: false,
        },
      ],
    },
    agy: {
      id: "agy",
      label: "AGY",
      available: true,
      detail: "ok",
      models: [
        {
          id: "gemini-pro",
          model: "gemini-pro",
          displayName: "Gemini Pro",
          description: "",
          supportedEfforts: [],
          defaultEffort: "",
          isDefault: true,
        },
      ],
    },
  };

  it("picks an alternate available provider in cross_provider_auto and skips quota-exhausted providers", () => {
    const quotas: ProviderQuotasMap = {
      claude: {
        provider: "claude",
        status: "live",
        updatedAt: "2026-12-21T00:00:00.000Z",
        windows: [
          {
            id: "five_hour",
            windowDurationMins: 300,
            usedPercent: 98,
            remainingPercent: 2,
            resetsAt: null,
          },
        ],
      },
    };

    const resolved = resolveReviewerModelSelection({
      taskProvider: "codex",
      taskModel: "gpt-5.4",
      config: DEFAULT_CODE_REVIEW_CONFIG,
      providers,
      providerQuotas: quotas,
    });
    // Claude is >=95% exhausted, so falls through to AGY
    expect(resolved.provider).toBe("agy");
    expect(resolved.crossModel).toBe(true);
    expect(resolved.fallbackReason).toBeNull();
  });

  it("falls back gracefully to same provider fresh context when no alternate provider is available", () => {
    const onlyCodex: Record<AgentProvider, ProviderStatus> = {
      ...providers,
      claude: { ...providers.claude, available: false },
      agy: { ...providers.agy, available: false },
    };

    const resolved = resolveReviewerModelSelection({
      taskProvider: "codex",
      taskModel: "gpt-5.4",
      config: DEFAULT_CODE_REVIEW_CONFIG,
      providers: onlyCodex,
    });
    expect(resolved.provider).toBe("codex");
    expect(resolved.crossModel).toBe(false);
    expect(resolved.fallbackReason).toBe("no_alternate_provider");
  });

  it("honors fixed reviewer provider/model/effort and sanitizes unsupported efforts across providers", () => {
    const richProviders: Record<AgentProvider, ProviderStatus> = {
      ...providers,
      codex: {
        ...providers.codex,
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
      claude: {
        ...providers.claude,
        models: [
          {
            id: "opus",
            model: "claude-opus-4-6",
            displayName: "Opus",
            description: "",
            supportedEfforts: ["low", "medium", "high", "max"],
            defaultEffort: "high",
            isDefault: true,
          },
          {
            id: "haiku",
            model: "claude-haiku-4-5",
            displayName: "Haiku",
            description: "",
            supportedEfforts: ["low", "medium", "high"],
            defaultEffort: "low",
            isDefault: false,
          },
        ],
      },
    };

    const fixedOpus = resolveReviewerModelSelection({
      taskProvider: "codex",
      taskModel: "gpt-5.4",
      config: {
        ...DEFAULT_CODE_REVIEW_CONFIG,
        modelStrategy: "fixed",
        reviewerProvider: "claude",
        reviewerModel: "claude-opus-4-6",
        reviewerEffort: "max",
      },
      providers: richProviders,
    });
    expect(fixedOpus).toEqual({
      provider: "claude",
      model: "claude-opus-4-6",
      effort: "max",
      crossModel: true,
      fallbackReason: null,
    });

    // Unsupported effort ("max" on Codex GPT-5.4) falls back to model defaultEffort ("high")
    const sanitizedCodex = resolveReviewerModelSelection({
      taskProvider: "claude",
      taskModel: "claude-opus-4-6",
      config: {
        ...DEFAULT_CODE_REVIEW_CONFIG,
        modelStrategy: "cross_provider_auto",
        reviewerEffort: "max",
      },
      providers: richProviders,
    });
    expect(sanitizedCodex.provider).toBe("codex");
    expect(sanitizedCodex.model).toBe("gpt-5.4");
    expect(sanitizedCodex.effort).toBe("high");

    // AGY always resolves effort=null
    const fixedAgy = resolveReviewerModelSelection({
      taskProvider: "codex",
      taskModel: "gpt-5.4",
      config: {
        ...DEFAULT_CODE_REVIEW_CONFIG,
        modelStrategy: "fixed",
        reviewerProvider: "agy",
        reviewerModel: "gemini-pro",
        reviewerEffort: "high",
      },
      providers: richProviders,
    });
    expect(fixedAgy).toEqual({
      provider: "agy",
      model: "gemini-pro",
      effort: null,
      crossModel: true,
      fallbackReason: null,
    });
  });
});

describe("normalizeCodeReviewConfig & normalizeProjectReviewConfigPatch (maxFixIterations)", () => {
  it("preserves default 2, existing saved values 0..3, and arbitrary values above 3 (5, 10, 100)", () => {
    expect(DEFAULT_CODE_REVIEW_CONFIG.maxFixIterations).toBe(2);
    expect(normalizeCodeReviewConfig({}).maxFixIterations).toBe(2);

    for (const val of [0, 1, 2, 3, 5, 10, 100]) {
      expect(normalizeCodeReviewConfig({ maxFixIterations: val }).maxFixIterations).toBe(val);
      expect(
        normalizeProjectReviewConfigPatch({ maxFixIterations: val })?.maxFixIterations,
      ).toBe(val);
    }

    // Decimal values round to the nearest non-negative integer
    expect(normalizeCodeReviewConfig({ maxFixIterations: 4.6 }).maxFixIterations).toBe(5);
    expect(normalizeProjectReviewConfigPatch({ maxFixIterations: 9.4 })?.maxFixIterations).toBe(9);
  });

  it("clamps negative numbers to 0 and falls back or ignores NaN/Infinity/non-numeric values", () => {
    expect(normalizeCodeReviewConfig({ maxFixIterations: -1 }).maxFixIterations).toBe(0);
    expect(normalizeCodeReviewConfig({ maxFixIterations: -99 }).maxFixIterations).toBe(0);
    expect(normalizeCodeReviewConfig({ maxFixIterations: -0.4 }).maxFixIterations).toBe(0);
    expect(
      normalizeProjectReviewConfigPatch({ maxFixIterations: -5 })?.maxFixIterations,
    ).toBe(0);

    const baseWithTen = { ...DEFAULT_CODE_REVIEW_CONFIG, maxFixIterations: 10 };
    expect(
      normalizeCodeReviewConfig({ maxFixIterations: Number.NaN }, baseWithTen).maxFixIterations,
    ).toBe(10);
    expect(
      normalizeCodeReviewConfig({ maxFixIterations: Number.POSITIVE_INFINITY }, baseWithTen)
        .maxFixIterations,
    ).toBe(10);
    expect(
      normalizeCodeReviewConfig({ maxFixIterations: Number.NEGATIVE_INFINITY }, baseWithTen)
        .maxFixIterations,
    ).toBe(10);
    expect(
      normalizeCodeReviewConfig({ maxFixIterations: "10" as unknown as number }, baseWithTen)
        .maxFixIterations,
    ).toBe(10);

    // Invalid patch values are ignored rather than corrupting saved config
    expect(normalizeProjectReviewConfigPatch({ maxFixIterations: Number.NaN })).toBeNull();
    expect(
      normalizeProjectReviewConfigPatch({ maxFixIterations: Number.POSITIVE_INFINITY }),
    ).toBeNull();
    expect(
      normalizeProjectReviewConfigPatch({ maxFixIterations: "5" as unknown as number }),
    ).toBeNull();

    // Base fallback itself is sanitized if malformed
    expect(
      normalizeCodeReviewConfig(
        {},
        { ...DEFAULT_CODE_REVIEW_CONFIG, maxFixIterations: Number.NaN },
      ).maxFixIterations,
    ).toBe(DEFAULT_CODE_REVIEW_CONFIG.maxFixIterations);
    expect(
      normalizeCodeReviewConfig({}, { ...DEFAULT_CODE_REVIEW_CONFIG, maxFixIterations: -3 })
        .maxFixIterations,
    ).toBe(0);
  });

  it("propagates arbitrary maxFixIterations through mergeEffectiveCodeReviewConfig hierarchy", () => {
    const merged = mergeEffectiveCodeReviewConfig({
      globalConfig: { ...DEFAULT_CODE_REVIEW_CONFIG, maxFixIterations: 5 },
      fileConfig: { maxFixIterations: 8 },
      projectConfig: { maxFixIterations: 12 },
    });
    expect(merged.maxFixIterations).toBe(12);

    const runtimeZero = mergeEffectiveCodeReviewConfig({
      globalConfig: { ...DEFAULT_CODE_REVIEW_CONFIG, maxFixIterations: 10 },
      runtimeOverride: { maxFixIterations: 0 },
    });
    expect(runtimeZero.maxFixIterations).toBe(0);
  });
});

describe("normalizeCodeReviewConfig & normalizeProjectReviewConfigPatch (inactivityTimeoutMs)", () => {
  it("defaults to 600_000 ms (10 minutes) and clamps values to 30_000..1_800_000 ms", () => {
    expect(DEFAULT_CODE_REVIEW_CONFIG.inactivityTimeoutMs).toBe(600_000);
    expect(normalizeCodeReviewConfig({}).inactivityTimeoutMs).toBe(600_000);

    expect(normalizeCodeReviewConfig({ inactivityTimeoutMs: 600_000 }).inactivityTimeoutMs).toBe(
      600_000,
    );
    expect(normalizeCodeReviewConfig({ inactivityTimeoutMs: 900_000 }).inactivityTimeoutMs).toBe(
      900_000,
    );
    expect(normalizeCodeReviewConfig({ inactivityTimeoutMs: 5_000 }).inactivityTimeoutMs).toBe(
      30_000,
    );
    expect(normalizeCodeReviewConfig({ inactivityTimeoutMs: 9_999_999 }).inactivityTimeoutMs).toBe(
      1_800_000,
    );

    expect(
      normalizeProjectReviewConfigPatch({ inactivityTimeoutMs: 600_000 })?.inactivityTimeoutMs,
    ).toBe(600_000);
    expect(
      normalizeProjectReviewConfigPatch({ inactivityTimeoutMs: 1_000 })?.inactivityTimeoutMs,
    ).toBe(30_000);
    expect(
      normalizeProjectReviewConfigPatch({ inactivityTimeoutMs: 5_000_000 })?.inactivityTimeoutMs,
    ).toBe(1_800_000);
  });

  it("falls back safely when inactivityTimeoutMs or base value is non-finite and propagates via merge", () => {
    const baseWithCustom = { ...DEFAULT_CODE_REVIEW_CONFIG, inactivityTimeoutMs: 420_000 };
    expect(
      normalizeCodeReviewConfig({ inactivityTimeoutMs: Number.NaN }, baseWithCustom)
        .inactivityTimeoutMs,
    ).toBe(420_000);
    expect(
      normalizeCodeReviewConfig(
        {},
        { ...DEFAULT_CODE_REVIEW_CONFIG, inactivityTimeoutMs: Number.NaN },
      ).inactivityTimeoutMs,
    ).toBe(600_000);
    expect(normalizeProjectReviewConfigPatch({ inactivityTimeoutMs: Number.NaN })).toBeNull();

    const merged = mergeEffectiveCodeReviewConfig({
      globalConfig: DEFAULT_CODE_REVIEW_CONFIG,
      fileConfig: { inactivityTimeoutMs: 720_000 },
      projectConfig: { inactivityTimeoutMs: 900_000 },
    });
    expect(merged.inactivityTimeoutMs).toBe(900_000);
  });
});
