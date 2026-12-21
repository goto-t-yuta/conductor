import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { redactSensitiveToolDetail } from "../controller/settings-ops.js";
import { enrichedEnvironment, resolveGitExecutable } from "../shell-env.js";

export const DEFAULT_DIFF_MAX_CHARS = 40_000;
const MAX_UNTRACKED_DIFF_FILES = 25;
const MAX_SINGLE_UNTRACKED_FILE_BYTES = 16_000;

const LOCKFILE_OR_GENERATED_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|Gemfile\.lock|composer\.lock)$/i,
  /\.min\.(?:js|css)$/i,
  /(?:^|\/)(?:dist|build|\.next|out|coverage)\//i,
  /\.(?:png|jpe?g|gif|webp|ico|pdf|zip|gz|tar|wasm|mp4|webm|mov|woff2?|ttf|eot|otf)$/i,
];

const DOCS_ONLY_EXT_RE =
  /\.(?:md|mdx|txt|rst|adoc|png|jpe?g|gif|webp|svg|ico|pdf|mp4|webm|mov)$/i;

const UI_FILE_EXT_RE = /\.(?:tsx|jsx|css|scss|sass|less|html|vue|svelte)$/i;

const REPO_GUIDELINE_CANDIDATES = [
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
  "REVIEW.md",
] as const;

export interface CollectedReviewDiff {
  hasChanges: boolean;
  docsOnly: boolean;
  hasUiChanges: boolean;
  baseCommit: string | null;
  headCommit: string | null;
  isPostLandCommitDiff: boolean;
  changedFiles: string[];
  deletedFiles: string[];
  untrackedFiles: string[];
  excludedNoisyFiles: string[];
  diffStat: string;
  diffBody: string;
  diffTruncated: boolean;
  guidelineFiles: string[];
  /** Optional incremental diff from the previous round commit (round >= 2) */
  incrementalDiffBody?: string | null;
}

function isNoisyFile(filePath: string): boolean {
  const norm = filePath.replace(/\\/g, "/");
  return LOCKFILE_OR_GENERATED_PATTERNS.some((re) => re.test(norm));
}

export function classifyChangedFiles(files: readonly string[]): {
  docsOnly: boolean;
  hasUiChanges: boolean;
} {
  if (files.length === 0) {
    return { docsOnly: false, hasUiChanges: false };
  }
  let allDocs = true;
  let hasUi = false;
  for (const raw of files) {
    const f = raw.replace(/\\/g, "/");
    if (!DOCS_ONLY_EXT_RE.test(f)) {
      allDocs = false;
    }
    if (UI_FILE_EXT_RE.test(f)) {
      hasUi = true;
    }
  }
  return { docsOnly: allDocs, hasUiChanges: hasUi };
}

function runGitAsync(
  cwd: string,
  args: string[],
  timeoutMs = 15_000,
): Promise<{ ok: boolean; stdout: string }> {
  return new Promise((resolve) => {
    execFile(
      resolveGitExecutable(),
      ["-C", cwd, ...args],
      {
        encoding: "utf8",
        timeout: timeoutMs,
        env: enrichedEnvironment({ GIT_TERMINAL_PROMPT: "0" }),
        windowsHide: true,
        maxBuffer: 12 * 1024 * 1024,
      },
      (err, stdout) => {
        if (err) {
          resolve({ ok: false, stdout: "" });
          return;
        }
        resolve({ ok: true, stdout: stdout ?? "" });
      },
    );
  });
}

function detectGuidelineFiles(cwd: string): string[] {
  const found: string[] = [];
  for (const name of REPO_GUIDELINE_CANDIDATES) {
    const full = path.join(cwd, name);
    try {
      if (fs.existsSync(full) && fs.statSync(full).isFile()) {
        found.push(name);
      }
    } catch {
      // ignore fs access errors
    }
  }
  return found;
}

function buildUntrackedDiffText(cwd: string, untrackedFiles: readonly string[]): string {
  const parts: string[] = [];
  for (const rel of untrackedFiles.slice(0, MAX_UNTRACKED_DIFF_FILES)) {
    if (isNoisyFile(rel)) continue;
    const full = path.join(cwd, rel);
    try {
      const stat = fs.statSync(full);
      if (!stat.isFile() || stat.size > MAX_SINGLE_UNTRACKED_FILE_BYTES) {
        parts.push(`diff --git a/${rel} b/${rel}\nnew file (${stat.size} bytes, omitted)`);
        continue;
      }
      const buf = fs.readFileSync(full);
      if (buf.includes(0)) {
        parts.push(`diff --git a/${rel} b/${rel}\nBinary file (new)`);
        continue;
      }
      const lines = buf.toString("utf8").split(/\r?\n/);
      const body = lines.map((l) => `+${l}`).join("\n");
      parts.push(
        `diff --git a/${rel} b/${rel}\nnew file mode 100644\n--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${lines.length} @@\n${body}`,
      );
    } catch {
      // ignore unreadable untracked file
    }
  }
  return parts.join("\n\n");
}

function filterNoisyDiffSections(rawDiff: string): {
  filtered: string;
  excluded: string[];
} {
  if (!rawDiff.trim()) return { filtered: "", excluded: [] };
  const chunks = rawDiff.split(/(?=^diff --git )/m);
  const kept: string[] = [];
  const excluded: string[] = [];

  for (const chunk of chunks) {
    if (!chunk.trim()) continue;
    const firstLine = chunk.split(/\r?\n/, 1)[0] ?? "";
    const match = firstLine.match(/^diff --git a\/(.+?)\s+b\/(.+)$/);
    const file = match ? (match[2] !== "/dev/null" ? match[2] : match[1]).trim() : "";
    if (file && isNoisyFile(file)) {
      excluded.push(file);
      continue;
    }
    kept.push(chunk);
  }
  return { filtered: kept.join("\n"), excluded };
}

function trimWithBudget(text: string, maxChars: number): { text: string; truncated: boolean } {
  const redacted = redactSensitiveToolDetail(text) ?? text;
  if (redacted.length <= maxChars) {
    return { text: redacted, truncated: false };
  }
  return {
    text: `${redacted.slice(0, maxChars)}\n... [diff truncated at ${maxChars} chars; use Read/Grep on specific changed files as needed]`,
    truncated: true,
  };
}

/**
 * Collects the bounded, high-signal diff for a task (either active worktree diff
 * from `baseCommit` or post-land commit diff `baseCommit..landedCommit`).
 */
export async function collectReviewDiff(options: {
  cwd: string;
  baseCommit?: string | null;
  landedCommit?: string | null;
  isPostLand?: boolean;
  previousReviewedCommit?: string | null;
  maxDiffChars?: number;
}): Promise<CollectedReviewDiff> {
  const { cwd } = options;
  const maxDiffChars = options.maxDiffChars ?? DEFAULT_DIFF_MAX_CHARS;
  const guidelineFiles = detectGuidelineFiles(cwd);

  const inside = await runGitAsync(cwd, ["rev-parse", "--is-inside-work-tree"], 5_000);
  if (!inside.ok || inside.stdout.trim() !== "true") {
    return {
      hasChanges: false,
      docsOnly: false,
      hasUiChanges: false,
      baseCommit: options.baseCommit ?? null,
      headCommit: null,
      isPostLandCommitDiff: Boolean(options.isPostLand),
      changedFiles: [],
      deletedFiles: [],
      untrackedFiles: [],
      excludedNoisyFiles: [],
      diffStat: "",
      diffBody: "",
      diffTruncated: false,
      guidelineFiles,
    };
  }

  const headRes = await runGitAsync(cwd, ["rev-parse", "HEAD"], 5_000);
  const headCommit = headRes.ok && headRes.stdout.trim() ? headRes.stdout.trim() : null;

  // Post-land commit diff mode (worktree already deleted, inspect landedCommit vs baseCommit/parent)
  if (options.isPostLand && options.landedCommit) {
    const baseRef = options.baseCommit?.trim() || `${options.landedCommit}^`;
    const range = `${baseRef}..${options.landedCommit}`;
    const [statRes, nameStatusRes, diffRes] = await Promise.all([
      runGitAsync(cwd, ["diff", "--stat", range]),
      runGitAsync(cwd, ["diff", "--name-status", range]),
      runGitAsync(cwd, ["diff", range]),
    ]);

    const changedFiles: string[] = [];
    const deletedFiles: string[] = [];
    for (const line of nameStatusRes.stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parts = trimmed.split("\t");
      const code = parts[0] ?? "";
      const file = parts[parts.length - 1] ?? "";
      if (!file) continue;
      changedFiles.push(file);
      if (code.startsWith("D")) deletedFiles.push(file);
    }

    const { filtered, excluded } = filterNoisyDiffSections(diffRes.stdout);
    const { text: diffBody, truncated } = trimWithBudget(filtered, maxDiffChars);
    const { docsOnly, hasUiChanges } = classifyChangedFiles(changedFiles);

    return {
      hasChanges: changedFiles.length > 0,
      docsOnly,
      hasUiChanges,
      baseCommit: options.baseCommit ?? null,
      headCommit: options.landedCommit,
      isPostLandCommitDiff: true,
      changedFiles,
      deletedFiles,
      untrackedFiles: [],
      excludedNoisyFiles: excluded,
      diffStat: statRes.stdout.trim(),
      diffBody,
      diffTruncated: truncated,
      guidelineFiles,
    };
  }

  // Active worktree mode: diff from baseCommit (if valid) or HEAD
  let effectiveBase: string | null = null;
  if (options.baseCommit?.trim()) {
    const verify = await runGitAsync(
      cwd,
      ["rev-parse", "--verify", `${options.baseCommit.trim()}^{commit}`],
      5_000,
    );
    if (verify.ok && verify.stdout.trim()) {
      effectiveBase = verify.stdout.trim();
    }
  }
  const diffTarget = effectiveBase ?? "HEAD";

  const [statRes, nameStatusRes, diffRes, untrackedRes] = await Promise.all([
    runGitAsync(cwd, ["diff", "--stat", diffTarget]),
    runGitAsync(cwd, ["diff", "--name-status", diffTarget]),
    runGitAsync(cwd, ["diff", diffTarget]),
    runGitAsync(cwd, ["ls-files", "--others", "--exclude-standard"]),
  ]);

  const changedSet = new Set<string>();
  const deletedFiles: string[] = [];
  for (const line of nameStatusRes.stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split("\t");
    const code = parts[0] ?? "";
    const file = parts[parts.length - 1] ?? "";
    if (!file) continue;
    changedSet.add(file);
    if (code.startsWith("D")) deletedFiles.push(file);
  }

  const untrackedFiles = untrackedRes.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (const uf of untrackedFiles) {
    changedSet.add(uf);
  }

  const changedFiles = [...changedSet].sort();
  const { filtered, excluded } = filterNoisyDiffSections(diffRes.stdout);
  const untrackedDiff = buildUntrackedDiffText(cwd, untrackedFiles);
  const combinedRaw = [filtered.trim(), untrackedDiff.trim()].filter(Boolean).join("\n\n");
  const { text: diffBody, truncated } = trimWithBudget(combinedRaw, maxDiffChars);

  let statText = statRes.stdout.trim();
  if (untrackedFiles.length > 0) {
    const untrackedStat = untrackedFiles
      .slice(0, 30)
      .map((f) => ` ?? ${f} (untracked)`)
      .join("\n");
    statText = statText ? `${statText}\n${untrackedStat}` : untrackedStat;
  }

  let incrementalDiffBody: string | null = null;
  if (options.previousReviewedCommit?.trim()) {
    const prevCheck = await runGitAsync(
      cwd,
      ["rev-parse", "--verify", `${options.previousReviewedCommit.trim()}^{commit}`],
      5_000,
    );
    if (prevCheck.ok && prevCheck.stdout.trim()) {
      const incRes = await runGitAsync(cwd, ["diff", prevCheck.stdout.trim()]);
      if (incRes.ok && incRes.stdout.trim()) {
        const incFiltered = filterNoisyDiffSections(incRes.stdout).filtered;
        incrementalDiffBody = trimWithBudget(incFiltered, Math.floor(maxDiffChars / 2)).text;
      }
    }
  }

  const { docsOnly, hasUiChanges } = classifyChangedFiles(changedFiles);

  return {
    hasChanges: changedFiles.length > 0,
    docsOnly,
    hasUiChanges,
    baseCommit: effectiveBase ?? headCommit,
    headCommit,
    isPostLandCommitDiff: false,
    changedFiles,
    deletedFiles,
    untrackedFiles,
    excludedNoisyFiles: excluded,
    diffStat: statText,
    diffBody,
    diffTruncated: truncated,
    guidelineFiles,
    incrementalDiffBody,
  };
}
