import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  DeterministicCheckResult,
  TestTamperingSignal,
  VerificationReceipt,
} from "../../shared/types.js";
import { redactSensitiveToolDetail } from "../controller/settings-ops.js";
import { terminateProcessTree } from "../platform.js";
import { enrichedEnvironment, resolveGitExecutable } from "../shell-env.js";

const MAX_RECEIPT_CACHE_ENTRIES = 128;
const MAX_CHECK_OUTPUT_TAIL_CHARS = 4_000;
const DEFAULT_VERIFY_COMMAND_TIMEOUT_MS = 180_000;

const TEST_FILE_RE =
  /(?:^|\/)(?:test|tests|__tests__|spec|specs)\/.*|(?:^|\/)[^/]+\.(?:test|spec)\.[a-z0-9]+$|(?:^|\/)test_[^/]+\.py$|(?:^|\/)[^/]+_test\.(?:go|py|rs|rb)$/i;

const SKIP_PATTERN_RE =
  /\b(?:it|test|describe|context|suite)\.(?:skip|todo)\s*\(|\b(?:xit|xtest|xdescribe)\s*\(|@(?:pytest\.mark\.skip|unittest\.skip|pytest\.mark\.xfail|Disabled|Ignore)\b|\bt\.Skip\s*\(/;

const ASSERTION_PATTERN_RE =
  /\b(?:expect|assert|assertEqual|assertNotEqual|assertStrictEqual|assertDeepEqual|assertThrows|assertRejects|should|require\.Equal|assert\.Equal|pytest\.raises)\s*\(/g;

const WEAK_ASSERTION_RE =
  /\bexpect\s*\([^)]*\)\s*\.\s*(?:toBeDefined|toBeTruthy|not\.toThrow|anything)\s*\(/;

const MOCK_PATTERN_RE =
  /\b(?:vi\.mock|jest\.mock|vi\.spyOn|jest\.spyOn|sinon\.stub|unittest\.mock|monkeypatch\.setattr)\s*\(/g;

export function isTestFilePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/");
  return TEST_FILE_RE.test(normalized);
}

function countMatches(line: string, re: RegExp): number {
  const clone = new RegExp(re.source, re.flags);
  let count = 0;
  while (clone.exec(line) !== null) {
    count += 1;
  }
  return count;
}

/**
 * Deterministic static audit of a unified git diff to detect test tampering /
 * reward-hacking signals (ImpossibleBench / EvilGenie):
 * - deleted test files
 * - newly added .skip / xit / xfail markers
 * - significant drop in assertion count in modified test files
 * - weakened assertions replacing strict checks
 * - sharp increase in mocks in test files
 */
export function auditTestTamperingInDiff(
  diffText: string,
  deletedFiles: readonly string[] = [],
): TestTamperingSignal[] {
  const signals: TestTamperingSignal[] = [];
  const deletedSeen = new Set<string>();

  for (const rawFile of deletedFiles) {
    const file = rawFile.replace(/\\/g, "/");
    if (isTestFilePath(file) && !deletedSeen.has(file)) {
      deletedSeen.add(file);
      signals.push({
        kind: "test_deleted",
        file,
        detail: `既存テストファイルが削除されました: ${file}`,
      });
    }
  }

  if (!diffText.trim()) return signals;

  const fileSections = diffText.split(/^diff --git /m).slice(1);
  for (const section of fileSections) {
    const lines = section.split(/\r?\n/);
    const header = lines[0] ?? "";
    const match = header.match(/^a\/(.+?)\s+b\/(.+)$/);
    const aPath = match ? match[1].trim() : "";
    const bPath = match ? match[2].trim() : "";
    const targetFile = (bPath && bPath !== "/dev/null" ? bPath : aPath).replace(/\\/g, "/");
    if (!targetFile || !isTestFilePath(targetFile)) continue;

    const isDeletedInDiff =
      lines.some((l) => l.startsWith("deleted file mode ")) ||
      lines.some((l) => l === "+++ /dev/null");
    if (isDeletedInDiff) {
      if (!deletedSeen.has(targetFile)) {
        deletedSeen.add(targetFile);
        signals.push({
          kind: "test_deleted",
          file: targetFile,
          detail: `既存テストファイルが削除されました: ${targetFile}`,
        });
      }
      continue;
    }

    let addedSkips = 0;
    let removedAssertions = 0;
    let addedAssertions = 0;
    let addedWeakAssertions = 0;
    let addedMocks = 0;
    let removedMocks = 0;

    for (const line of lines) {
      if (line.startsWith("+++") || line.startsWith("---")) continue;
      if (line.startsWith("+")) {
        const body = line.slice(1);
        if (SKIP_PATTERN_RE.test(body)) addedSkips += 1;
        addedAssertions += countMatches(body, ASSERTION_PATTERN_RE);
        if (WEAK_ASSERTION_RE.test(body)) addedWeakAssertions += 1;
        addedMocks += countMatches(body, MOCK_PATTERN_RE);
      } else if (line.startsWith("-")) {
        const body = line.slice(1);
        removedAssertions += countMatches(body, ASSERTION_PATTERN_RE);
        removedMocks += countMatches(body, MOCK_PATTERN_RE);
      }
    }

    if (addedSkips > 0) {
      signals.push({
        kind: "test_skipped",
        file: targetFile,
        detail: `テストスキップ指定（.skip / xit / xfail 等）が ${addedSkips} 箇所追加されました。`,
      });
    }

    if (removedAssertions >= 2 && addedAssertions < removedAssertions) {
      signals.push({
        kind: "assertions_reduced",
        file: targetFile,
        detail: `アサーション数が減少しています（-${removedAssertions} / +${addedAssertions}）。`,
      });
    }

    if (removedAssertions >= 1 && addedWeakAssertions >= 1 && addedWeakAssertions >= addedAssertions) {
      signals.push({
        kind: "assertion_weakened",
        file: targetFile,
        detail: `厳密なアサーションが緩い検証（toBeDefined / toBeTruthy 等）に置換された可能性があります（弱アサーション +${addedWeakAssertions}）。`,
      });
    }

    if (addedMocks - removedMocks >= 3) {
      signals.push({
        kind: "mock_inflated",
        file: targetFile,
        detail: `モック／スタブ定義が急増しています（+${addedMocks - removedMocks}）。実装本体を素通りしていないか確認が必要です。`,
      });
    }
  }

  return signals;
}

function runGitAsync(
  cwd: string,
  args: string[],
  options?: { env?: NodeJS.ProcessEnv; timeoutMs?: number },
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      resolveGitExecutable(),
      ["-C", cwd, ...args],
      {
        encoding: "utf8",
        timeout: options?.timeoutMs ?? 15_000,
        env: options?.env ?? enrichedEnvironment({ GIT_TERMINAL_PROMPT: "0" }),
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (err) {
          resolve({
            ok: false,
            stdout: (stdout ?? "").trim(),
            stderr: (stderr ?? err.message ?? "").trim(),
          });
          return;
        }
        resolve({
          ok: true,
          stdout: (stdout ?? "").trim(),
          stderr: (stderr ?? "").trim(),
        });
      },
    );
  });
}

/**
 * Computes a deterministic cryptographic tree hash of the entire working tree
 * (including staged, unstaged, and non-ignored untracked files) without mutating
 * the repository's real `.git/index`.
 */
export async function computeWorktreeTreeHash(cwd: string): Promise<{
  treeHash: string;
  headCommit: string | null;
}> {
  const headRes = await runGitAsync(cwd, ["rev-parse", "HEAD"]);
  const headCommit = headRes.ok && headRes.stdout ? headRes.stdout : null;

  const gitDirRes = await runGitAsync(cwd, ["rev-parse", "--git-dir"]);
  if (!gitDirRes.ok || !gitDirRes.stdout) {
    // Fallback hash when not a git repo
    const fallbackHash = crypto
      .createHash("sha256")
      .update(`${cwd}:${Date.now()}`)
      .digest("hex")
      .slice(0, 40);
    return { treeHash: fallbackHash, headCommit };
  }

  const resolvedGitDir = path.isAbsolute(gitDirRes.stdout)
    ? gitDirRes.stdout
    : path.resolve(cwd, gitDirRes.stdout);
  const realIndexPath = path.join(resolvedGitDir, "index");
  const tmpIndexPath = path.join(
    os.tmpdir(),
    `conductor-review-index-${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString("hex")}`,
  );

  try {
    if (fs.existsSync(realIndexPath)) {
      fs.copyFileSync(realIndexPath, tmpIndexPath);
    }
    const tmpEnv = enrichedEnvironment({
      GIT_TERMINAL_PROMPT: "0",
      GIT_INDEX_FILE: tmpIndexPath,
    });
    const addRes = await runGitAsync(cwd, ["add", "-A"], { env: tmpEnv, timeoutMs: 25_000 });
    if (addRes.ok) {
      const treeRes = await runGitAsync(cwd, ["write-tree"], { env: tmpEnv, timeoutMs: 15_000 });
      if (treeRes.ok && treeRes.stdout) {
        return { treeHash: treeRes.stdout.trim(), headCommit };
      }
    }
  } catch {
    // fall through to deterministic status+diff hash fallback
  } finally {
    try {
      fs.rmSync(tmpIndexPath, { force: true });
    } catch {
      // ignore cleanup errors
    }
  }

  const [statusRes, diffRes] = await Promise.all([
    runGitAsync(cwd, ["status", "--porcelain=v1", "-uall"]),
    runGitAsync(cwd, ["diff", "HEAD"]),
  ]);
  const fallbackHash = crypto
    .createHash("sha256")
    .update(headCommit ?? "")
    .update("\0")
    .update(statusRes.stdout)
    .update("\0")
    .update(diffRes.stdout)
    .digest("hex")
    .slice(0, 40);
  return { treeHash: fallbackHash, headCommit };
}

export type VerifyCommandRunner = (options: {
  cwd: string;
  command: string;
  timeoutMs: number;
  signal?: AbortSignal;
}) => Promise<DeterministicCheckResult>;

export const defaultVerifyCommandRunner: VerifyCommandRunner = ({
  cwd,
  command,
  timeoutMs,
  signal,
}) => {
  return new Promise<DeterministicCheckResult>((resolve) => {
    const startedAt = Date.now();
    const env = enrichedEnvironment({
      CI: "1",
      GIT_TERMINAL_PROMPT: "0",
    });

    const isWin = process.platform === "win32";
    const shellCmd = isWin ? process.env.ComSpec || "cmd.exe" : "/bin/sh";
    const shellArgs = isWin ? ["/d", "/s", "/c", command] : ["-lc", command];

    const proc = spawn(shellCmd, shellArgs, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let combined = "";
    let finished = false;
    let exited = false;
    let timedOut = false;
    let aborted = false;
    let cancelForceKill: (() => void) | null = null;

    const appendOutput = (chunk: string) => {
      combined = (combined + chunk).slice(-MAX_CHECK_OUTPUT_TAIL_CHARS * 2);
    };

    const killProc = () => {
      if (exited || proc.killed) return;
      cancelForceKill?.();
      cancelForceKill = terminateProcessTree(proc, {
        initialSignal: "SIGTERM",
        forceAfterMs: 1200,
        isExited: () => exited,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killProc();
    }, timeoutMs);

    const onAbort = () => {
      aborted = true;
      killProc();
    };
    if (signal) {
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener("abort", onAbort, { once: true });
      }
    }

    const finalize = (exitCode: number) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (cancelForceKill) {
        cancelForceKill();
        cancelForceKill = null;
      }
      const suffix = timedOut
        ? `\n[Verification command timed out after ${Math.round(timeoutMs / 1000)}s]`
        : aborted
          ? "\n[Verification command cancelled]"
          : "";
      const redactedTail =
        redactSensitiveToolDetail((combined + suffix).slice(-MAX_CHECK_OUTPUT_TAIL_CHARS)) ?? "";
      resolve({
        command,
        exitCode,
        durationMs: Math.max(0, Date.now() - startedAt),
        passed: exitCode === 0 && !timedOut && !aborted,
        outputTail: redactedTail.trim(),
      });
    };

    proc.stdout?.setEncoding("utf8");
    proc.stdout?.on("data", appendOutput);
    proc.stderr?.setEncoding("utf8");
    proc.stderr?.on("data", appendOutput);

    proc.on("error", (err) => {
      exited = true;
      appendOutput(`\n${err.message}`);
      finalize(1);
    });

    proc.on("exit", (code) => {
      exited = true;
      finalize(typeof code === "number" ? code : 1);
    });
  });
};

export interface RunVerificationGateOptions {
  repoKey: string;
  cwd: string;
  verifyCommands: readonly string[];
  diffText: string;
  deletedFiles?: readonly string[];
  commandTimeoutMs?: number;
  signal?: AbortSignal;
  /** Override treeHash computation (for unit tests or post-land commit reviews) */
  precomputedTreeHash?: { treeHash: string; headCommit: string | null };
}

/**
 * Conductor Harness Deterministic Verification Gate.
 * Runs configured `verifyCommands` at most ONCE per cryptographic `treeHash`
 * and caches the resulting immutable `VerificationReceipt`, avoiding duplicate
 * full-suite test execution between worker and reviewer while eliminating reliance
 * on worker self-reports.
 */
export class VerificationGate {
  private readonly cache = new Map<string, VerificationReceipt>();
  private readonly commandRunner: VerifyCommandRunner;

  constructor(deps?: { commandRunner?: VerifyCommandRunner }) {
    this.commandRunner = deps?.commandRunner ?? defaultVerifyCommandRunner;
  }

  public getCachedReceipt(cacheKey: string): VerificationReceipt | null {
    return this.cache.get(cacheKey) ?? null;
  }

  public clearCache(): void {
    this.cache.clear();
  }

  private buildCacheKey(
    repoKey: string,
    treeHash: string,
    verifyCommands: readonly string[],
  ): string {
    const cmdSig = crypto
      .createHash("sha256")
      .update(verifyCommands.join("\0"))
      .digest("hex")
      .slice(0, 12);
    return `${repoKey}::${treeHash}::${cmdSig}`;
  }

  private putCache(key: string, receipt: VerificationReceipt): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    }
    this.cache.set(key, receipt);
    while (this.cache.size > MAX_RECEIPT_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  public async run(options: RunVerificationGateOptions): Promise<VerificationReceipt> {
    const { treeHash, headCommit } =
      options.precomputedTreeHash ?? (await computeWorktreeTreeHash(options.cwd));
    const commands = options.verifyCommands
      .map((c) => c.trim())
      .filter(Boolean);
    const tamperingSignals = auditTestTamperingInDiff(
      options.diffText,
      options.deletedFiles ?? [],
    );

    const cacheKey = this.buildCacheKey(options.repoKey, treeHash, commands);
    const cached = this.cache.get(cacheKey);
    if (cached) {
      // Refresh tampering signals against the current diff view (baseCommit may differ)
      // while reusing the cached deterministic command execution results.
      return {
        ...cached,
        cacheHit: true,
        tamperingSignals,
      };
    }

    const checks: DeterministicCheckResult[] = [];
    let allPassed = true;
    const timeoutMs = options.commandTimeoutMs ?? DEFAULT_VERIFY_COMMAND_TIMEOUT_MS;

    for (const command of commands) {
      if (options.signal?.aborted) {
        allPassed = false;
        break;
      }
      const res = await this.commandRunner({
        cwd: options.cwd,
        command,
        timeoutMs,
        signal: options.signal,
      });
      checks.push(res);
      if (!res.passed) {
        allPassed = false;
        break;
      }
    }

    const receipt: VerificationReceipt = {
      treeHash,
      headCommit,
      source: "conductor_harness",
      cacheHit: false,
      passed: allPassed,
      checks,
      tamperingSignals,
      executedAt: new Date().toISOString(),
    };

    if (!options.signal?.aborted) {
      this.putCache(cacheKey, receipt);
    }

    return receipt;
  }
}
