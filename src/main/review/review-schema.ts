import fs from "node:fs";
import path from "node:path";
import type {
  ReviewFinding,
  ReviewFindingCategory,
  ReviewFindingConfidence,
  ReviewFindingSeverity,
  ReviewVerificationMethod,
  TestTamperingSignal,
} from "../../shared/types.js";

export const REVIEW_OUTPUT_JSON_SCHEMA = {
  type: "object",
  required: ["verdict", "summary", "checked_criteria", "findings"],
  additionalProperties: false,
  properties: {
    verdict: { type: "string", enum: ["approve", "request_changes"] },
    summary: { type: "string", maxLength: 1200 },
    checked_criteria: {
      type: "array",
      items: { type: "string" },
    },
    findings: {
      type: "array",
      items: {
        type: "object",
        required: [
          "severity",
          "category",
          "confidence",
          "file",
          "title",
          "description",
          "evidence",
          "verification_method",
          "verified_by_execution",
        ],
        additionalProperties: false,
        properties: {
          severity: { type: "string", enum: ["blocker", "warning", "nit"] },
          category: {
            type: "string",
            enum: [
              "bug",
              "security",
              "spec_gap",
              "edge_case",
              "concurrency",
              "performance",
              "test_gap",
              "test_tampering",
              "ui_regression",
              "maintainability",
            ],
          },
          confidence: { type: "string", enum: ["high", "medium", "low"] },
          file: { type: "string" },
          start_line: { type: ["integer", "null"] },
          end_line: { type: ["integer", "null"] },
          title: { type: "string", maxLength: 140 },
          description: { type: "string" },
          evidence: { type: "string", minLength: 20 },
          verification_method: {
            type: "string",
            enum: [
              "static_analysis",
              "repro_execution",
              "targeted_test",
              "browser_runtime",
            ],
          },
          verified_by_execution: { type: "boolean" },
          repro_command: { type: ["string", "null"] },
          artifact_paths: { type: "array", items: { type: "string" } },
          suggested_fix: { type: ["string", "null"] },
          rule_ref: { type: ["string", "null"] },
        },
      },
    },
  },
} as const;

export const REVIEW_OUTPUT_JSON_SCHEMA_STRING = JSON.stringify(REVIEW_OUTPUT_JSON_SCHEMA);

const VALID_SEVERITIES: ReadonlySet<ReviewFindingSeverity> = new Set([
  "blocker",
  "warning",
  "nit",
]);
const VALID_CONFIDENCES: ReadonlySet<ReviewFindingConfidence> = new Set([
  "high",
  "medium",
  "low",
]);
const VALID_CATEGORIES: ReadonlySet<ReviewFindingCategory> = new Set([
  "bug",
  "security",
  "spec_gap",
  "edge_case",
  "concurrency",
  "performance",
  "test_gap",
  "test_tampering",
  "ui_regression",
  "maintainability",
]);
const VALID_VERIFICATION_METHODS: ReadonlySet<ReviewVerificationMethod> = new Set([
  "static_analysis",
  "repro_execution",
  "targeted_test",
  "browser_runtime",
]);

export interface ParsedRawReviewFinding {
  severity: ReviewFindingSeverity;
  category: ReviewFindingCategory;
  confidence: ReviewFindingConfidence;
  file: string;
  startLine: number | null;
  endLine: number | null;
  title: string;
  description: string;
  evidence: string;
  verificationMethod: ReviewVerificationMethod;
  verifiedByExecution: boolean;
  reproCommand: string | null;
  artifactPaths: string[];
  suggestedFix: string | null;
  ruleRef: string | null;
}

export interface ParsedRawReviewOutput {
  verdict: "approve" | "request_changes";
  summary: string;
  checkedCriteria: string[];
  findings: ParsedRawReviewFinding[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractBalancedJsonObject(raw: string): string | null {
  const start = raw.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return raw.slice(start, i + 1);
      }
    }
  }
  return null;
}

function extractJsonCandidates(rawText: string): string[] {
  const trimmed = rawText.trim();
  const candidates: string[] = [];
  if (!trimmed) return candidates;
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    candidates.push(trimmed);
  }
  // Extract fenced ```json ... ``` or ``` ... ``` blocks (prefer last block)
  const fenceRegex = /```(?:json)?\s*\n([\s\S]*?)```/gi;
  const fenced: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(trimmed)) !== null) {
    if (match[1]?.trim()) {
      fenced.push(match[1].trim());
    }
  }
  for (let i = fenced.length - 1; i >= 0; i -= 1) {
    candidates.push(fenced[i]);
  }
  const balanced = extractBalancedJsonObject(trimmed);
  if (balanced) {
    candidates.push(balanced);
  }
  return candidates;
}

function toPositiveIntOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return value;
  }
  return null;
}

/**
 * Parses raw LLM text into a structured `ParsedRawReviewOutput`, supporting
 * strict JSON, Markdown JSON code fences, and balanced JSON object extraction.
 */
export function parseAndValidateReviewOutput(rawText: string): {
  ok: true;
  output: ParsedRawReviewOutput;
} | {
  ok: false;
  error: string;
} {
  const candidates = extractJsonCandidates(rawText);
  if (candidates.length === 0) {
    return { ok: false, error: "レビュー出力から JSON オブジェクトを抽出できませんでした。" };
  }

  let lastError = "JSON の構文が不正です。";
  for (const candidate of candidates) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(candidate);
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      continue;
    }

    const rec = asRecord(parsed);
    if (!rec) {
      lastError = "ルート要素が JSON オブジェクトではありません。";
      continue;
    }

    const verdict = rec.verdict;
    if (verdict !== "approve" && verdict !== "request_changes") {
      lastError = `verdict の値が不正です: ${String(verdict)}`;
      continue;
    }

    const summary = typeof rec.summary === "string" ? rec.summary.trim().slice(0, 1200) : "";
    if (!summary) {
      lastError = "summary が空です。";
      continue;
    }

    const checkedCriteriaRaw = Array.isArray(rec.checked_criteria)
      ? rec.checked_criteria
      : Array.isArray(rec.checkedCriteria)
        ? rec.checkedCriteria
        : [];
    const checkedCriteria = checkedCriteriaRaw
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .map((item) => item.trim().slice(0, 300));

    if (!Array.isArray(rec.findings)) {
      lastError = "findings が配列ではありません。";
      continue;
    }

    const findings: ParsedRawReviewFinding[] = [];
    let findingError: string | null = null;
    for (const rawFinding of rec.findings) {
      const f = asRecord(rawFinding);
      if (!f) {
        findingError = "findings 内にオブジェクト以外の要素があります。";
        break;
      }
      const severity = f.severity;
      const category = f.category;
      const confidence = f.confidence;
      const file = typeof f.file === "string" ? f.file.trim() : "";
      const title = typeof f.title === "string" ? f.title.trim().slice(0, 140) : "";
      const description = typeof f.description === "string" ? f.description.trim() : "";
      const evidence = typeof f.evidence === "string" ? f.evidence.trim() : "";
      const verificationMethodRaw = f.verification_method ?? f.verificationMethod;
      const verifiedByExecutionRaw = f.verified_by_execution ?? f.verifiedByExecution;

      if (typeof severity !== "string" || !VALID_SEVERITIES.has(severity as ReviewFindingSeverity)) {
        findingError = `不正な severity: ${String(severity)}`;
        break;
      }
      if (typeof category !== "string" || !VALID_CATEGORIES.has(category as ReviewFindingCategory)) {
        findingError = `不正な category: ${String(category)}`;
        break;
      }
      if (
        typeof confidence !== "string" ||
        !VALID_CONFIDENCES.has(confidence as ReviewFindingConfidence)
      ) {
        findingError = `不正な confidence: ${String(confidence)}`;
        break;
      }
      if (!file || !title || !description) {
        findingError = "finding に必須項目 (file/title/description) が不足しています。";
        break;
      }

      const verificationMethod: ReviewVerificationMethod =
        typeof verificationMethodRaw === "string" &&
        VALID_VERIFICATION_METHODS.has(verificationMethodRaw as ReviewVerificationMethod)
          ? (verificationMethodRaw as ReviewVerificationMethod)
          : "static_analysis";
      const verifiedByExecution = Boolean(verifiedByExecutionRaw);

      const startLine = toPositiveIntOrNull(f.start_line ?? f.startLine);
      const endLineRaw = toPositiveIntOrNull(f.end_line ?? f.endLine);
      const endLine =
        endLineRaw !== null && startLine !== null && endLineRaw >= startLine
          ? endLineRaw
          : startLine;

      const reproCommandRaw = f.repro_command ?? f.reproCommand;
      const reproCommand =
        typeof reproCommandRaw === "string" && reproCommandRaw.trim()
          ? reproCommandRaw.trim().slice(0, 600)
          : null;

      const artifactRaw = f.artifact_paths ?? f.artifactPaths;
      const artifactPaths = Array.isArray(artifactRaw)
        ? artifactRaw
            .filter((p): p is string => typeof p === "string" && p.trim().length > 0)
            .map((p) => p.trim())
            .slice(0, 8)
        : [];

      const suggestedFixRaw = f.suggested_fix ?? f.suggestedFix;
      const suggestedFix =
        typeof suggestedFixRaw === "string" && suggestedFixRaw.trim()
          ? suggestedFixRaw.trim().slice(0, 2000)
          : null;

      const ruleRefRaw = f.rule_ref ?? f.ruleRef;
      const ruleRef =
        typeof ruleRefRaw === "string" && ruleRefRaw.trim()
          ? ruleRefRaw.trim().slice(0, 200)
          : null;

      findings.push({
        severity: severity as ReviewFindingSeverity,
        category: category as ReviewFindingCategory,
        confidence: confidence as ReviewFindingConfidence,
        file,
        startLine,
        endLine,
        title,
        description,
        evidence,
        verificationMethod,
        verifiedByExecution,
        reproCommand,
        artifactPaths,
        suggestedFix,
        ruleRef,
      });
    }

    if (findingError) {
      lastError = findingError;
      continue;
    }

    return {
      ok: true,
      output: {
        verdict,
        summary,
        checkedCriteria,
        findings,
      },
    };
  }

  return { ok: false, error: lastError };
}

function normalizeRelFilePath(rawFile: string, cwd: string): string {
  let normalized = rawFile.trim().replace(/\\/g, "/");
  if (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  const normalizedCwd = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
  if (normalizedCwd && normalized.startsWith(`${normalizedCwd}/`)) {
    normalized = normalized.slice(normalizedCwd.length + 1);
  }
  return normalized;
}

/**
 * Deterministic host-side validation & false-positive suppression pipeline:
 * 1. Drops findings referencing non-existent files (not in worktree & not in diff).
 * 2. Enforces strict Blocker criteria (high confidence, >=20 chars evidence, not maintainability);
 *    downgrades weak blockers to `warning` with `downgradedFromBlocker: true`.
 * 3. Surfaces unaddressed `TestTamperingSignal` entries from the harness receipt.
 * 4. Ranks execution-verified blockers first and recomputes the authoritative verdict.
 */
export function normalizeAndFilterFindings(options: {
  rawOutput: ParsedRawReviewOutput;
  round: number;
  cwd: string;
  changedFiles: readonly string[];
  tamperingSignals?: readonly TestTamperingSignal[];
  /** Optional file-existence checker for unit tests */
  fileExists?: (absPath: string) => boolean;
}): {
  verdict: "approve" | "request_changes";
  findings: ReviewFinding[];
  droppedHallucinatedFiles: string[];
} {
  const { rawOutput, round, cwd } = options;
  const checkExists = options.fileExists ?? ((p: string) => fs.existsSync(p));
  const changedSet = new Set(options.changedFiles.map((f) => f.replace(/\\/g, "/")));

  const droppedHallucinatedFiles: string[] = [];
  const normalizedFindings: ReviewFinding[] = [];

  for (const raw of rawOutput.findings) {
    const relFile = normalizeRelFilePath(raw.file, cwd);
    if (!relFile || relFile.includes("..")) {
      droppedHallucinatedFiles.push(raw.file);
      continue;
    }
    const absPath = path.resolve(cwd, relFile);
    const existsInRepo = changedSet.has(relFile) || checkExists(absPath);
    if (!existsInRepo) {
      droppedHallucinatedFiles.push(raw.file);
      continue;
    }

    let severity: ReviewFindingSeverity = raw.severity;
    let downgradedFromBlocker = false;
    if (severity === "blocker") {
      const hasStrongEvidence = raw.evidence.trim().length >= 20;
      const isStyleOnly = raw.category === "maintainability";
      const isHighConfidence = raw.confidence === "high";
      if (!isHighConfidence || !hasStrongEvidence || isStyleOnly) {
        severity = "warning";
        downgradedFromBlocker = true;
      }
    }

    normalizedFindings.push({
      id: "", // assigned after sorting
      severity,
      ...(downgradedFromBlocker ? { downgradedFromBlocker: true } : {}),
      category: raw.category,
      confidence: raw.confidence,
      file: relFile,
      startLine: raw.startLine,
      endLine: raw.endLine,
      title: raw.title,
      description: raw.description,
      evidence: raw.evidence,
      verificationMethod: raw.verificationMethod,
      verifiedByExecution: raw.verifiedByExecution,
      ...(raw.reproCommand ? { reproCommand: raw.reproCommand } : {}),
      ...(raw.artifactPaths.length > 0 ? { artifactPaths: raw.artifactPaths } : {}),
      ...(raw.suggestedFix ? { suggestedFix: raw.suggestedFix } : {}),
      ...(raw.ruleRef ? { ruleRef: raw.ruleRef } : {}),
    });
  }

  // Ensure any harness-detected test-tampering signal not already covered by the reviewer
  // is surfaced deterministically as a warning finding.
  const signals = options.tamperingSignals ?? [];
  for (const sig of signals) {
    const normSigFile = sig.file.replace(/\\/g, "/");
    const alreadyAddressed =
      normalizedFindings.some(
        (f) => f.file === normSigFile && (f.category === "test_tampering" || f.category === "test_gap"),
      ) || rawOutput.summary.includes(normSigFile);
    if (!alreadyAddressed) {
      normalizedFindings.push({
        id: "",
        severity: "warning",
        category: "test_tampering",
        confidence: "high",
        file: normSigFile,
        startLine: null,
        endLine: null,
        title: `テスト変更監査シグナル (${sig.kind})`,
        description: `${sig.detail} 仕様変更に伴う正当なテスト修正か、あるいは検証の弱体化でないかを確認してください。`,
        evidence: `Conductor ハーネス静的監査により検出: [${sig.kind}] ${sig.file} — ${sig.detail}`,
        verificationMethod: "static_analysis",
        verifiedByExecution: false,
      });
    }
  }

  // Prioritize: blocker > warning > nit, then verifiedByExecution true > false
  const severityOrder: Record<ReviewFindingSeverity, number> = {
    blocker: 0,
    warning: 1,
    nit: 2,
  };
  normalizedFindings.sort((a, b) => {
    const sevDiff = severityOrder[a.severity] - severityOrder[b.severity];
    if (sevDiff !== 0) return sevDiff;
    if (a.verifiedByExecution !== b.verifiedByExecution) {
      return a.verifiedByExecution ? -1 : 1;
    }
    return a.file.localeCompare(b.file);
  });

  normalizedFindings.forEach((f, idx) => {
    f.id = `F-r${round}-${String(idx + 1).padStart(2, "0")}`;
  });

  const activeBlockers = normalizedFindings.filter(
    (f) => f.severity === "blocker" && !f.dismissed,
  ).length;
  const verdict: "approve" | "request_changes" =
    activeBlockers > 0 ? "request_changes" : "approve";

  return {
    verdict,
    findings: normalizedFindings,
    droppedHallucinatedFiles,
  };
}

/**
 * Computes a stable fingerprint for a blocker finding to detect non-convergence (stalls)
 * across consecutive review rounds.
 */
export function computeFindingFingerprint(finding: Pick<ReviewFinding, "file" | "category" | "title" | "startLine">): string {
  const normFile = finding.file.replace(/\\/g, "/").toLowerCase();
  const normTitle = finding.title
    .toLowerCase()
    .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9faf]+/g, " ")
    .trim()
    .slice(0, 60);
  const lineBucket =
    typeof finding.startLine === "number" && finding.startLine > 0
      ? Math.floor(finding.startLine / 10)
      : -1;
  return `${normFile}::${finding.category}::${lineBucket}::${normTitle}`;
}

export function isFixLoopStalled(
  previousBlockers: readonly ReviewFinding[],
  currentBlockers: readonly ReviewFinding[],
): boolean {
  if (previousBlockers.length === 0 || currentBlockers.length === 0) return false;
  if (currentBlockers.length > previousBlockers.length) return true;
  if (currentBlockers.length === previousBlockers.length) {
    const prevSet = new Set(previousBlockers.map((f) => computeFindingFingerprint(f)));
    const curSet = new Set(currentBlockers.map((f) => computeFindingFingerprint(f)));
    let remainingOverlap = 0;
    for (const fp of curSet) {
      if (prevSet.has(fp)) remainingOverlap += 1;
    }
    // Same count and at least one identical blocker unresolved (or zero reduction in count)
    return remainingOverlap > 0 || curSet.size >= prevSet.size;
  }
  return false;
}
