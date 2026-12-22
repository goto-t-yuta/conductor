import { describe, expect, it } from "vitest";
import {
  buildDeterministicGateFixPrompt,
  buildReviewerPrompt,
  buildReviewerSystemInstructions,
  buildReviewFixPrompt,
} from "../src/main/review/review-prompt-builder.js";
import {
  isFixLoopStalled,
  normalizeAndFilterFindings,
  parseAndValidateReviewOutput,
} from "../src/main/review/review-schema.js";
import { resolveReviewerModelSelection } from "../src/main/review/review-manager.js";
import { DEFAULT_CODE_REVIEW_CONFIG } from "../src/shared/review.js";
import type {
  AgentProvider,
  ProviderQuotasMap,
  ProviderStatus,
  ReviewFinding,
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

describe("isFixLoopStalled", () => {
  const mkBlocker = (title: string, line: number): ReviewFinding => ({
    id: "F-r1-01",
    severity: "blocker",
    category: "bug",
    confidence: "high",
    file: "src/core.ts",
    startLine: line,
    endLine: line,
    title,
    description: "desc",
    evidence: "concrete evidence longer than twenty chars",
    verificationMethod: "repro_execution",
    verifiedByExecution: true,
  });

  it("detects stall when blocker count does not decrease", () => {
    expect(isFixLoopStalled([mkBlocker("Null crash", 12)], [mkBlocker("Null crash", 14)])).toBe(
      true,
    );
    expect(
      isFixLoopStalled(
        [mkBlocker("Null crash", 12)],
        [mkBlocker("Null crash", 12), mkBlocker("New crash", 50)],
      ),
    ).toBe(true);
    expect(
      isFixLoopStalled(
        [mkBlocker("Null crash", 12), mkBlocker("Auth bypass", 80)],
        [mkBlocker("Auth bypass", 80)],
      ),
    ).toBe(false);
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
