import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type {
  IntegrationMode,
  LandTaskResult,
  TaskWorktreeStatus,
} from "../shared/types.js";
import { prepareSpawnCommand } from "./platform.js";
import {
  canonicalDirectory,
  canonicalDirectoryAsync,
  enrichedEnvironment,
  resolveGhExecutable,
  resolveGitExecutable,
} from "./shell-env.js";

const VALID_INTEGRATION_MODES: readonly IntegrationMode[] = [
  "feature-branch",
  "per-task-pr",
  "direct",
];

export function isValidIntegrationMode(value: unknown): value is IntegrationMode {
  return typeof value === "string" && VALID_INTEGRATION_MODES.includes(value as IntegrationMode);
}

interface ExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number;
}

function runGitRaw(cwd: string, args: string[], timeoutMs = 30_000): ExecResult {
  try {
    const stdout = execFileSync(resolveGitExecutable(), ["-C", cwd, ...args], {
      encoding: "utf8",
      timeout: timeoutMs,
      env: enrichedEnvironment({ GIT_TERMINAL_PROMPT: "0" }),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, stdout, stderr: "", exitCode: 0 };
  } catch (err: unknown) {
    const e = err as {
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      status?: number;
      message?: string;
    };
    const stdout = typeof e.stdout === "string" ? e.stdout : e.stdout?.toString("utf8") ?? "";
    const stderr =
      typeof e.stderr === "string"
        ? e.stderr
        : e.stderr?.toString("utf8") ?? e.message ?? "git command failed";
    return {
      ok: false,
      stdout,
      stderr: stderr.trim(),
      exitCode: typeof e.status === "number" ? e.status : 1,
    };
  }
}

function runGit(cwd: string, args: string[], timeoutMs = 30_000): ExecResult {
  const res = runGitRaw(cwd, args, timeoutMs);
  return {
    ...res,
    stdout: res.stdout.trimEnd(),
  };
}

function runGh(cwd: string, args: string[], timeoutMs = 30_000): ExecResult {
  const ghPath = resolveGhExecutable();
  if (!ghPath) {
    return { ok: false, stdout: "", stderr: "gh CLI not found", exitCode: 127 };
  }
  const env = enrichedEnvironment({ GH_PROMPT_DISABLED: "1" });
  const prepared = prepareSpawnCommand(ghPath, args, { env });
  try {
    const stdout = execFileSync(prepared.command, prepared.args, {
      cwd,
      encoding: "utf8",
      timeout: timeoutMs,
      env: prepared.envPatch ? { ...env, ...prepared.envPatch } : env,
      shell: prepared.shell,
      windowsHide: prepared.windowsHide,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, stdout: stdout.trim(), stderr: "", exitCode: 0 };
  } catch (err: unknown) {
    const e = err as {
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      status?: number;
      message?: string;
    };
    const stdout = typeof e.stdout === "string" ? e.stdout : e.stdout?.toString("utf8") ?? "";
    const stderr =
      typeof e.stderr === "string"
        ? e.stderr
        : e.stderr?.toString("utf8") ?? e.message ?? "gh command failed";
    return {
      ok: false,
      stdout: stdout.trim(),
      stderr: stderr.trim(),
      exitCode: typeof e.status === "number" ? e.status : 1,
    };
  }
}

export function slugifyForBranch(text: string, fallback: string): string {
  const ascii = text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return ascii || fallback;
}

export function readProjectIntegrationModeConfig(projectPath: string | null | undefined): IntegrationMode | null {
  if (!projectPath) return null;
  const configPath = path.join(projectPath, ".conductor.json");
  try {
    if (!fs.existsSync(configPath)) return null;
    const raw = fs.readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (isValidIntegrationMode(parsed.integrationMode)) {
      return parsed.integrationMode;
    }
    return null;
  } catch {
    return null;
  }
}

export function resolveEffectiveIntegrationMode(options: {
  projectMode?: IntegrationMode | null;
  projectPath?: string | null;
  globalDefault: IntegrationMode;
}): IntegrationMode {
  if (isValidIntegrationMode(options.projectMode)) {
    return options.projectMode;
  }
  const fileConfig = readProjectIntegrationModeConfig(options.projectPath);
  if (fileConfig) {
    return fileConfig;
  }
  return isValidIntegrationMode(options.globalDefault) ? options.globalDefault : "feature-branch";
}

function getRepoRoot(dir: string): string | null {
  const inside = runGit(dir, ["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok || inside.stdout.trim() !== "true") return null;
  const top = runGit(dir, ["rev-parse", "--show-toplevel"]);
  if (!top.ok || !top.stdout.trim()) return null;
  return canonicalDirectory(top.stdout.trim()) ?? top.stdout.trim();
}

function getCurrentBranch(dir: string): string | null {
  const res = runGit(dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (!res.ok) return null;
  const name = res.stdout.trim();
  if (!name || name === "HEAD") return null;
  return name;
}

export function getGitHeadCommit(dir: string): string | null {
  return getHeadCommit(dir);
}

function getHeadCommit(dir: string): string | null {
  const res = runGit(dir, ["rev-parse", "--verify", "HEAD"]);
  if (!res.ok) return null;
  const sha = res.stdout.trim();
  return sha || null;
}

function branchExists(repoRoot: string, branchName: string): boolean {
  return runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${branchName}`]).ok;
}

function remoteBranchExists(repoRoot: string, remote: string, branchName: string): boolean {
  return runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/remotes/${remote}/${branchName}`]).ok;
}

function getPorcelainStatus(dir: string): string[] {
  const res = runGit(dir, ["status", "--porcelain"]);
  if (!res.ok || !res.stdout.trim()) return [];
  return res.stdout.split("\n").filter((line) => line.trim().length > 0);
}

export interface ParentDirtyEntry {
  statusCode: string;
  untracked: boolean;
  unmerged: boolean;
  path: string;
  originalPath?: string;
}

export interface ParentOverlapCheckResult {
  ok: boolean;
  overlappingPaths: string[];
  unmergedPaths: string[];
  error?: string;
}

export function normalizeGitRelPath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "");
}

export function parsePorcelainStatusZ(rawStdout: string): ParentDirtyEntry[] {
  if (!rawStdout) return [];
  const tokens = rawStdout.split("\0");
  const entries: ParentDirtyEntry[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token || token.length < 4) continue;
    const statusCode = token.slice(0, 2);
    const filePath = normalizeGitRelPath(token.slice(3));
    if (!filePath) continue;

    const isRenameOrCopy =
      statusCode[0] === "R" ||
      statusCode[0] === "C" ||
      statusCode[1] === "R" ||
      statusCode[1] === "C";
    let originalPath: string | undefined;
    if (isRenameOrCopy && i + 1 < tokens.length) {
      const nextToken = normalizeGitRelPath(tokens[i + 1] ?? "");
      if (nextToken) {
        originalPath = nextToken;
      }
      i += 1;
    }

    const untracked = statusCode === "??";
    const unmerged = statusCode.includes("U") || statusCode === "AA" || statusCode === "DD";
    entries.push({
      statusCode,
      untracked,
      unmerged,
      path: filePath,
      ...(originalPath ? { originalPath } : {}),
    });
  }

  return entries;
}

export function pathsOverlap(pathA: string, pathB: string, caseInsensitive = false): boolean {
  const normA = normalizeGitRelPath(pathA);
  const normB = normalizeGitRelPath(pathB);
  if (!normA || !normB) return false;
  const a = caseInsensitive ? normA.toLowerCase() : normA;
  const b = caseInsensitive ? normB.toLowerCase() : normB;
  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function findOverlappingParentDirtyPaths(
  parentEntries: ParentDirtyEntry[],
  incomingPaths: string[],
  options?: { caseInsensitive?: boolean },
): { overlappingPaths: string[]; unmergedPaths: string[] } {
  const caseInsensitive = options?.caseInsensitive ?? false;
  const normalizedIncoming = incomingPaths.map(normalizeGitRelPath).filter(Boolean);
  const overlappingSet = new Set<string>();
  const unmergedSet = new Set<string>();

  for (const entry of parentEntries) {
    const entryPaths = [entry.path, ...(entry.originalPath ? [entry.originalPath] : [])]
      .map(normalizeGitRelPath)
      .filter(Boolean);

    if (entry.unmerged) {
      for (const ep of entryPaths) {
        unmergedSet.add(ep);
      }
    }

    for (const ep of entryPaths) {
      if (normalizedIncoming.some((inc) => pathsOverlap(ep, inc, caseInsensitive))) {
        overlappingSet.add(ep);
      }
    }
  }

  return {
    overlappingPaths: [...overlappingSet].sort(),
    unmergedPaths: [...unmergedSet].sort(),
  };
}

function getParentDirtyEntries(
  repoRoot: string,
): { ok: boolean; entries: ParentDirtyEntry[]; error?: string } {
  const res = runGitRaw(repoRoot, ["status", "--porcelain=v1", "-uall", "-z"]);
  if (!res.ok) {
    return {
      ok: false,
      entries: [],
      error: res.stderr || "git status の取得に失敗しました。",
    };
  }
  return {
    ok: true,
    entries: parsePorcelainStatusZ(res.stdout),
  };
}

function isRepoCaseInsensitive(repoRoot: string): boolean {
  const res = runGit(repoRoot, ["config", "--bool", "--get", "core.ignorecase"]);
  return res.ok && res.stdout.trim().toLowerCase() === "true";
}

function getChangedFilesBetween(
  dir: string,
  fromRef: string,
  toRef: string,
): { ok: boolean; files: string[]; error?: string } {
  const res = runGitRaw(dir, ["diff", "--name-only", "--no-renames", "-z", fromRef, toRef]);
  if (!res.ok) {
    return {
      ok: false,
      files: [],
      error: res.stderr || "取り込みブランチの変更ファイル一覧の取得に失敗しました。",
    };
  }
  const files = res.stdout.split("\0").map(normalizeGitRelPath).filter(Boolean);
  return { ok: true, files };
}

function getAllTrackedFilesAtRef(
  dir: string,
  ref: string,
): { ok: boolean; files: string[]; error?: string } {
  const res = runGitRaw(dir, ["ls-tree", "-r", "--name-only", "-z", ref]);
  if (!res.ok) {
    return {
      ok: false,
      files: [],
      error: res.stderr || "取り込みブランチのファイル一覧の取得に失敗しました。",
    };
  }
  const files = res.stdout.split("\0").map(normalizeGitRelPath).filter(Boolean);
  return { ok: true, files };
}

function formatOverlapPathList(paths: string[], maxDisplay = 10): string {
  const preview = paths.slice(0, maxDisplay).join(", ");
  if (paths.length <= maxDisplay) return preview;
  return `${preview} ほか ${paths.length - maxDisplay} 件`;
}

function checkParentDirtyOverlap(
  repoRoot: string,
  incomingFiles: string[],
): ParentOverlapCheckResult {
  const dirtyRes = getParentDirtyEntries(repoRoot);
  if (!dirtyRes.ok) {
    return {
      ok: false,
      overlappingPaths: [],
      unmergedPaths: [],
      error: `親リポジトリの状態確認に失敗しました: ${dirtyRes.error}`,
    };
  }
  if (dirtyRes.entries.length === 0) {
    return { ok: true, overlappingPaths: [], unmergedPaths: [] };
  }

  const caseInsensitive = isRepoCaseInsensitive(repoRoot);
  const { overlappingPaths, unmergedPaths } = findOverlappingParentDirtyPaths(
    dirtyRes.entries,
    incomingFiles,
    { caseInsensitive },
  );

  if (unmergedPaths.length > 0) {
    return {
      ok: false,
      overlappingPaths,
      unmergedPaths,
      error: `親リポジトリに未解決のコンフリクト（${unmergedPaths.length}件: ${formatOverlapPathList(unmergedPaths)}）があります。先に解消してから Land してください。`,
    };
  }

  if (overlappingPaths.length > 0) {
    return {
      ok: false,
      overlappingPaths,
      unmergedPaths: [],
      error: `親リポジトリに取り込み対象と重複する未コミット／未追跡の変更（${overlappingPaths.length}件: ${formatOverlapPathList(overlappingPaths)}）があります。先にコミット・スタッシュまたは退避してから Land してください。`,
    };
  }

  return { ok: true, overlappingPaths: [], unmergedPaths: [] };
}

function getIncomingChangedFilesBeforeRebase(
  worktreePath: string,
  parentHead: string,
  baseCommit: string | null | undefined,
): {
  ok: boolean;
  files: string[];
  isParentAlreadyAncestor: boolean;
  hasBaseAncestor: boolean;
  error?: string;
} {
  const isParentAlreadyAncestor = isCommitAncestor(worktreePath, parentHead, "HEAD");
  const hasBaseAncestor =
    Boolean(baseCommit) && isCommitAncestor(worktreePath, baseCommit!, "HEAD");

  let diffBase: string | null = null;
  if (isParentAlreadyAncestor) {
    diffBase = parentHead;
  } else {
    const mergeBaseRes = runGit(worktreePath, ["merge-base", parentHead, "HEAD"]);
    const mergeBase = mergeBaseRes.ok && mergeBaseRes.stdout.trim() ? mergeBaseRes.stdout.trim() : null;
    if (mergeBase && (!hasBaseAncestor || isCommitAncestor(worktreePath, baseCommit!, mergeBase))) {
      diffBase = mergeBase;
    } else if (hasBaseAncestor && baseCommit) {
      diffBase = baseCommit;
    } else if (mergeBase) {
      diffBase = mergeBase;
    }
  }

  const filesRes = diffBase
    ? getChangedFilesBetween(worktreePath, diffBase, "HEAD")
    : getAllTrackedFilesAtRef(worktreePath, "HEAD");

  return {
    ok: filesRes.ok,
    files: filesRes.files,
    isParentAlreadyAncestor,
    hasBaseAncestor,
    error: filesRes.error,
  };
}

function isRepoInProgressOperation(repoRoot: string): string | null {
  const gitDirRes = runGit(repoRoot, ["rev-parse", "--git-dir"]);
  if (!gitDirRes.ok) return null;
  const rawGitDir = gitDirRes.stdout.trim();
  const gitDir = path.isAbsolute(rawGitDir) ? rawGitDir : path.join(repoRoot, rawGitDir);

  if (fs.existsSync(path.join(gitDir, "rebase-merge")) || fs.existsSync(path.join(gitDir, "rebase-apply"))) {
    return "rebase";
  }
  if (fs.existsSync(path.join(gitDir, "MERGE_HEAD"))) {
    return "merge";
  }
  if (fs.existsSync(path.join(gitDir, "CHERRY_PICK_HEAD"))) {
    return "cherry-pick";
  }
  return null;
}

export function isProtectedDefaultBranch(repoRoot: string, branchName: string | null): boolean {
  if (!branchName) return true;
  if (branchName === "main" || branchName === "master") return true;

  const originHead = runGit(repoRoot, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (originHead.ok) {
    const ref = originHead.stdout.trim();
    const defaultName = ref.startsWith("origin/") ? ref.slice("origin/".length) : ref;
    if (defaultName && branchName === defaultName) {
      return true;
    }
  }
  return false;
}

export function computeFeatureBranchName(
  repoRoot: string,
  taskTitle: string,
  taskNumber: number,
  taskId: string,
): string {
  const fallback = `task-${taskNumber > 0 ? taskNumber : taskId.slice(0, 6)}`;
  const slug = slugifyForBranch(taskTitle, fallback);
  const baseName = `conductor/${slug}`;
  if (!branchExists(repoRoot, baseName)) {
    return baseName;
  }
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${baseName}-${i}`;
    if (!branchExists(repoRoot, candidate)) {
      return candidate;
    }
  }
  return `${baseName}-${taskId.slice(0, 6)}`;
}

function pickUniqueTaskBranch(repoRoot: string, shortId: string): string {
  const base = `conductor/task-${shortId}`;
  if (!branchExists(repoRoot, base)) return base;
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${base}-${i}`;
    if (!branchExists(repoRoot, candidate)) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

function pickUniqueWorktreePath(worktreesBaseDir: string, projectName: string, shortId: string): string {
  const projectSlug = slugifyForBranch(projectName, "project");
  const projectDir = path.join(worktreesBaseDir, projectSlug);
  fs.mkdirSync(projectDir, { recursive: true });
  const base = path.join(projectDir, `task-${shortId}`);
  if (!fs.existsSync(base)) return base;
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${base}-${i}`;
    if (!fs.existsSync(candidate)) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

export interface CreateWorktreeResult {
  created: boolean;
  reason?: "not_git_repo" | "no_commits" | "worktree_add_failed";
  error?: string;
  cwd: string;
  repoRoot?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  baseBranch?: string | null;
  baseCommit?: string;
}

export function createTaskWorktree(options: {
  projectPath: string;
  projectName?: string;
  worktreesBaseDir: string;
  taskId: string;
  taskNumber?: number;
}): CreateWorktreeResult {
  const canonicalProject = canonicalDirectory(options.projectPath) ?? options.projectPath;
  const repoRoot = getRepoRoot(canonicalProject);
  if (!repoRoot) {
    return { created: false, reason: "not_git_repo", cwd: canonicalProject };
  }

  const baseCommit = getHeadCommit(repoRoot);
  if (!baseCommit) {
    return { created: false, reason: "no_commits", cwd: canonicalProject };
  }

  const baseBranch = getCurrentBranch(repoRoot);
  const shortId = options.taskId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toLowerCase() || "wt";
  const worktreeBranch = pickUniqueTaskBranch(repoRoot, shortId);
  const projectLabel = options.projectName || path.basename(repoRoot);
  const worktreePath = pickUniqueWorktreePath(options.worktreesBaseDir, projectLabel, shortId);

  const addRes = runGit(repoRoot, ["worktree", "add", "-b", worktreeBranch, worktreePath, baseCommit]);
  if (!addRes.ok) {
    return {
      created: false,
      reason: "worktree_add_failed",
      error: addRes.stderr || "git worktree add failed",
      cwd: canonicalProject,
    };
  }

  const canonicalWt = canonicalDirectory(worktreePath) ?? worktreePath;
  const relSubpath = path.relative(repoRoot, canonicalProject);
  const worktreeCwd =
    relSubpath && !relSubpath.startsWith("..") && !path.isAbsolute(relSubpath)
      ? path.join(canonicalWt, relSubpath)
      : canonicalWt;

  return {
    created: true,
    cwd: fs.existsSync(worktreeCwd) ? worktreeCwd : canonicalWt,
    repoRoot,
    worktreePath: canonicalWt,
    worktreeBranch,
    baseBranch,
    baseCommit,
  };
}

export function removeTaskWorktree(options: {
  parentPath: string | null | undefined;
  worktreePath: string | null | undefined;
  worktreeBranch?: string | null;
  deleteBranch?: boolean;
}): { ok: boolean; error?: string } {
  const { parentPath, worktreePath, worktreeBranch, deleteBranch = true } = options;
  const repoRoot = parentPath ? getRepoRoot(parentPath) : null;

  if (worktreePath) {
    if (repoRoot) {
      runGit(repoRoot, ["worktree", "remove", "--force", worktreePath]);
    }
    if (fs.existsSync(worktreePath)) {
      try {
        fs.rmSync(worktreePath, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
    if (repoRoot) {
      runGit(repoRoot, ["worktree", "prune"]);
    }
  }

  if (deleteBranch && repoRoot && worktreeBranch && branchExists(repoRoot, worktreeBranch)) {
    const current = getCurrentBranch(repoRoot);
    if (current !== worktreeBranch) {
      runGit(repoRoot, ["branch", "-D", worktreeBranch]);
    }
  }

  return { ok: true };
}

function commitWorktreeChangesIfDirty(
  worktreePath: string,
  taskTitle: string,
): { ok: boolean; committed: boolean; commitHash?: string; error?: string } {
  const dirtyLines = getPorcelainStatus(worktreePath);
  if (dirtyLines.length === 0) {
    return { ok: true, committed: false };
  }

  const addRes = runGit(worktreePath, ["add", "-A"]);
  if (!addRes.ok) {
    return { ok: false, committed: false, error: addRes.stderr || "git add -A failed" };
  }

  const diffCached = runGit(worktreePath, ["diff", "--cached", "--quiet"]);
  if (diffCached.ok) {
    // Nothing actually staged
    return { ok: true, committed: false };
  }

  const configArgs: string[] = [];
  if (!runGit(worktreePath, ["config", "--get", "user.name"]).stdout.trim()) {
    configArgs.push("-c", "user.name=Conductor");
  }
  if (!runGit(worktreePath, ["config", "--get", "user.email"]).stdout.trim()) {
    configArgs.push("-c", "user.email=conductor@local");
  }

  const commitMessage = taskTitle.trim() || "Conductor task changes";
  const commitRes = runGit(worktreePath, [...configArgs, "commit", "-m", commitMessage]);
  if (!commitRes.ok) {
    return {
      ok: false,
      committed: false,
      error: commitRes.stderr || commitRes.stdout || "git commit failed",
    };
  }

  const head = getHeadCommit(worktreePath) ?? undefined;
  return { ok: true, committed: true, commitHash: head };
}

function getConflictedFiles(dir: string): string[] {
  const unmerged = runGit(dir, ["diff", "--name-only", "--diff-filter=U"]);
  if (unmerged.ok && unmerged.stdout.trim()) {
    return unmerged.stdout
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  const porcelain = getPorcelainStatus(dir);
  const files: string[] = [];
  for (const line of porcelain) {
    const code = line.slice(0, 2);
    if (code.includes("U") || code === "AA" || code === "DD") {
      files.push(line.slice(3).trim());
    }
  }
  return files;
}

function countCommitsAhead(dir: string, baseRef: string | null | undefined): number {
  if (!baseRef) return 0;
  const res = runGit(dir, ["rev-list", "--count", `${baseRef}..HEAD`]);
  if (!res.ok) return 0;
  const parsed = Number.parseInt(res.stdout.trim(), 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function resolveRefCommit(dir: string, ref: string): string | null {
  const res = runGit(dir, ["rev-parse", "--verify", `${ref}^{commit}`]);
  if (!res.ok) return null;
  const sha = res.stdout.trim();
  return sha || null;
}

function isCommitAncestor(dir: string, ancestorRef: string, descendantRef: string): boolean {
  return runGit(dir, ["merge-base", "--is-ancestor", ancestorRef, descendantRef]).ok;
}

export type WorktreeLandReconcileReason =
  | "merged_into_parent"
  | "merged_into_base"
  | "no_changes"
  | "worktree_removed";

export interface WorktreeLandEvaluation {
  repoRoot: string | null;
  worktreeExists: boolean;
  branchExists: boolean;
  worktreeDirty: boolean;
  inProgressOperation: string | null;
  alreadyMerged: boolean;
  noChanges: boolean;
  worktreeMissingAndBranchGone: boolean;
  reason: WorktreeLandReconcileReason | null;
  targetBranch: string | null;
  commitHash: string | null;
}

/**
 * Inspects a task worktree/branch in a read-only manner to determine whether
 * its changes are already merged into `baseBranch` / the parent repo's current
 * branch (`git merge-base --is-ancestor`), whether the worktree has no commit
 * or uncommitted diff at all, or whether both worktree directory and branch
 * are already gone from a valid Git repository.
 */
export function evaluateWorktreeLandState(options: {
  parentPath: string | null | undefined;
  worktreePath: string | null | undefined;
  worktreeBranch: string | null | undefined;
  baseBranch?: string | null;
  baseCommit?: string | null;
}): WorktreeLandEvaluation {
  const emptyResult: WorktreeLandEvaluation = {
    repoRoot: null,
    worktreeExists: false,
    branchExists: false,
    worktreeDirty: false,
    inProgressOperation: null,
    alreadyMerged: false,
    noChanges: false,
    worktreeMissingAndBranchGone: false,
    reason: null,
    targetBranch: null,
    commitHash: null,
  };

  if (!options.parentPath) {
    return emptyResult;
  }

  const repoRoot = getRepoRoot(options.parentPath);
  if (!repoRoot) {
    return emptyResult;
  }

  const worktreeExists = Boolean(options.worktreePath && fs.existsSync(options.worktreePath));
  const hasBranch = Boolean(options.worktreeBranch && branchExists(repoRoot, options.worktreeBranch));
  const parentBranch = getCurrentBranch(repoRoot);
  const parentHead = getHeadCommit(repoRoot);

  let worktreeDirty = false;
  let inProgressOperation: string | null = null;
  let worktreeHead: string | null = null;

  if (worktreeExists && options.worktreePath) {
    inProgressOperation = isRepoInProgressOperation(options.worktreePath);
    worktreeDirty = getPorcelainStatus(options.worktreePath).length > 0;
    if (inProgressOperation || worktreeDirty) {
      return {
        repoRoot,
        worktreeExists,
        branchExists: hasBranch,
        worktreeDirty,
        inProgressOperation,
        alreadyMerged: false,
        noChanges: false,
        worktreeMissingAndBranchGone: false,
        reason: null,
        targetBranch: parentBranch ?? options.baseBranch ?? null,
        commitHash: parentHead,
      };
    }
    worktreeHead =
      getHeadCommit(options.worktreePath) ??
      (hasBranch && options.worktreeBranch
        ? resolveRefCommit(repoRoot, `refs/heads/${options.worktreeBranch}`)
        : null);
  } else if (hasBranch && options.worktreeBranch) {
    worktreeHead = resolveRefCommit(repoRoot, `refs/heads/${options.worktreeBranch}`);
  } else {
    return {
      repoRoot,
      worktreeExists: false,
      branchExists: false,
      worktreeDirty: false,
      inProgressOperation: null,
      alreadyMerged: false,
      noChanges: false,
      worktreeMissingAndBranchGone: true,
      reason: "worktree_removed",
      targetBranch: parentBranch ?? options.baseBranch ?? null,
      commitHash: parentHead,
    };
  }

  if (!worktreeHead) {
    return {
      repoRoot,
      worktreeExists,
      branchExists: hasBranch,
      worktreeDirty: false,
      inProgressOperation: null,
      alreadyMerged: false,
      noChanges: false,
      worktreeMissingAndBranchGone: false,
      reason: null,
      targetBranch: parentBranch ?? options.baseBranch ?? null,
      commitHash: parentHead,
    };
  }

  const baseCommitResolved = options.baseCommit
    ? resolveRefCommit(repoRoot, options.baseCommit)
    : null;
  const isAtOrBehindBaseCommit = Boolean(
    baseCommitResolved && isCommitAncestor(repoRoot, worktreeHead, baseCommitResolved),
  );
  const baseBranchHead =
    options.baseBranch && branchExists(repoRoot, options.baseBranch)
      ? resolveRefCommit(repoRoot, `refs/heads/${options.baseBranch}`)
      : null;

  if (isAtOrBehindBaseCommit) {
    return {
      repoRoot,
      worktreeExists,
      branchExists: hasBranch,
      worktreeDirty: false,
      inProgressOperation: null,
      alreadyMerged: false,
      noChanges: true,
      worktreeMissingAndBranchGone: false,
      reason: "no_changes",
      targetBranch: parentBranch ?? options.baseBranch ?? null,
      commitHash: parentHead ?? baseBranchHead ?? baseCommitResolved,
    };
  }

  if (parentHead && isCommitAncestor(repoRoot, worktreeHead, parentHead)) {
    return {
      repoRoot,
      worktreeExists,
      branchExists: hasBranch,
      worktreeDirty: false,
      inProgressOperation: null,
      alreadyMerged: true,
      noChanges: false,
      worktreeMissingAndBranchGone: false,
      reason: "merged_into_parent",
      targetBranch: parentBranch ?? options.baseBranch ?? null,
      commitHash: parentHead,
    };
  }

  if (baseBranchHead && isCommitAncestor(repoRoot, worktreeHead, baseBranchHead)) {
    return {
      repoRoot,
      worktreeExists,
      branchExists: hasBranch,
      worktreeDirty: false,
      inProgressOperation: null,
      alreadyMerged: true,
      noChanges: false,
      worktreeMissingAndBranchGone: false,
      reason: "merged_into_base",
      targetBranch: options.baseBranch ?? null,
      commitHash: baseBranchHead,
    };
  }

  return {
    repoRoot,
    worktreeExists,
    branchExists: hasBranch,
    worktreeDirty: false,
    inProgressOperation: null,
    alreadyMerged: false,
    noChanges: false,
    worktreeMissingAndBranchGone: false,
    reason: null,
    targetBranch: parentBranch ?? options.baseBranch ?? null,
    commitHash: parentHead,
  };
}

function getDefaultRemote(dir: string): string | null {
  const res = runGit(dir, ["remote"]);
  if (!res.ok || !res.stdout.trim()) return null;
  const remotes = res.stdout
    .split("\n")
    .map((r) => r.trim())
    .filter(Boolean);
  if (remotes.includes("origin")) return "origin";
  return remotes[0] ?? null;
}

export function inspectTaskWorktree(options: {
  parentPath: string | null;
  worktreePath: string | null | undefined;
  worktreeBranch: string | null | undefined;
  baseCommit: string | null | undefined;
  taskTitle: string;
  taskNumber: number;
  taskId: string;
  effectiveMode: IntegrationMode;
}): TaskWorktreeStatus {
  const hasWorktree = Boolean(options.worktreePath && options.worktreeBranch);
  const worktreeExists = Boolean(options.worktreePath && fs.existsSync(options.worktreePath));
  const repoRoot = options.parentPath ? getRepoRoot(options.parentPath) : null;
  const parentBranch = repoRoot ? getCurrentBranch(repoRoot) : null;
  const parentDirty = repoRoot ? getPorcelainStatus(repoRoot).length > 0 : false;
  const ghAvailable = Boolean(resolveGhExecutable());

  let suggestedTargetBranch: string | null = null;
  if (options.effectiveMode === "per-task-pr") {
    suggestedTargetBranch = options.worktreeBranch ?? null;
  } else if (options.effectiveMode === "direct") {
    suggestedTargetBranch = parentBranch;
  } else if (repoRoot) {
    if (isProtectedDefaultBranch(repoRoot, parentBranch)) {
      suggestedTargetBranch = computeFeatureBranchName(
        repoRoot,
        options.taskTitle,
        options.taskNumber,
        options.taskId,
      );
    } else {
      suggestedTargetBranch = parentBranch;
    }
  }

  if (!worktreeExists || !options.worktreePath) {
    return {
      hasWorktree,
      worktreeExists: false,
      worktreePath: options.worktreePath ?? null,
      worktreeBranch: options.worktreeBranch ?? null,
      parentBranch,
      parentDirty,
      worktreeDirty: false,
      changedFilesCount: 0,
      aheadCommits: 0,
      diffSummary: null,
      effectiveMode: options.effectiveMode,
      suggestedTargetBranch,
      ghAvailable,
    };
  }

  const statusLines = getPorcelainStatus(options.worktreePath);
  const worktreeDirty = statusLines.length > 0;
  const baseRef = options.baseCommit || (repoRoot ? getHeadCommit(repoRoot) : null);
  const aheadCommits = countCommitsAhead(options.worktreePath, baseRef);

  const summaryParts: string[] = [];
  if (aheadCommits > 0 && baseRef) {
    const logRes = runGit(options.worktreePath, ["log", "--oneline", `${baseRef}..HEAD`]);
    if (logRes.ok && logRes.stdout.trim()) {
      summaryParts.push(`Commits (${aheadCommits}):\n${logRes.stdout.trim()}`);
    }
  }
  if (worktreeDirty) {
    summaryParts.push(`Uncommitted (${statusLines.length}):\n${statusLines.join("\n")}`);
  }
  if (summaryParts.length === 0) {
    summaryParts.push("(no changes yet)");
  }

  return {
    hasWorktree,
    worktreeExists: true,
    worktreePath: options.worktreePath,
    worktreeBranch: options.worktreeBranch ?? null,
    parentBranch,
    parentDirty,
    worktreeDirty,
    changedFilesCount: statusLines.length,
    aheadCommits,
    diffSummary: summaryParts.join("\n\n"),
    effectiveMode: options.effectiveMode,
    suggestedTargetBranch,
    ghAvailable,
  };
}

export interface LandTaskWorktreeOptions {
  parentPath: string;
  worktreePath: string;
  worktreeBranch: string;
  baseBranch?: string | null;
  baseCommit?: string | null;
  taskTitle: string;
  taskSummary?: string;
  taskNumber: number;
  taskId: string;
  mode: IntegrationMode;
  createPr?: boolean;
}

export function landTaskWorktree(options: LandTaskWorktreeOptions): LandTaskResult {
  const {
    parentPath,
    worktreePath,
    worktreeBranch,
    baseBranch,
    baseCommit,
    taskTitle,
    taskSummary,
    taskNumber,
    taskId,
    mode,
    createPr = false,
  } = options;

  const repoRoot = getRepoRoot(parentPath);
  if (!repoRoot) {
    return {
      ok: false,
      mode,
      action: "error",
      message: "親ディレクトリが Git リポジトリではありません。",
    };
  }

  const worktreeExists = Boolean(worktreePath && fs.existsSync(worktreePath));

  // 1. If worktree exists, ensure it's not stuck mid-operation and stage/commit any uncommitted changes
  if (worktreeExists) {
    const wtOp = isRepoInProgressOperation(worktreePath);
    if (wtOp) {
      return {
        ok: false,
        mode,
        action: "error",
        message: `Worktree が ${wtOp} の途中状態です。先に解決または中断してください。`,
      };
    }

    const commitStep = commitWorktreeChangesIfDirty(worktreePath, taskTitle);
    if (!commitStep.ok) {
      return {
        ok: false,
        mode,
        action: "error",
        message: `Worktree の変更コミットに失敗しました: ${commitStep.error}`,
      };
    }
  }

  // 2. Reconcile already-merged / no-diff / already-removed worktrees BEFORE touching
  //    or gating on parent repo dirtiness or remote push.
  const landEval = evaluateWorktreeLandState({
    parentPath: repoRoot,
    worktreePath,
    worktreeBranch,
    baseBranch,
    baseCommit,
  });

  if (landEval.alreadyMerged) {
    removeTaskWorktree({
      parentPath: repoRoot,
      worktreePath,
      worktreeBranch,
      deleteBranch: landEval.branchExists,
    });
    return {
      ok: true,
      mode,
      action: "landed",
      targetBranch: landEval.targetBranch,
      commitHash: landEval.commitHash,
      message: landEval.targetBranch
        ? `${worktreeBranch} は既に ${landEval.targetBranch} にマージ済みのため Land 完了として Worktree をクリーンアップしました。`
        : "既に親ブランチへマージ済みのため Land 完了として Worktree をクリーンアップしました。",
    };
  }

  if (landEval.noChanges) {
    removeTaskWorktree({
      parentPath: repoRoot,
      worktreePath,
      worktreeBranch,
      deleteBranch: landEval.branchExists,
    });
    return {
      ok: true,
      mode,
      action: "noop",
      targetBranch: landEval.targetBranch,
      commitHash: landEval.commitHash,
      message: "取り込む新しい変更がありませんでした。Worktree をクリーンアップしました。",
    };
  }

  if (landEval.worktreeMissingAndBranchGone) {
    removeTaskWorktree({
      parentPath: repoRoot,
      worktreePath,
      worktreeBranch,
      deleteBranch: false,
    });
    return {
      ok: true,
      mode,
      action: "noop",
      targetBranch: landEval.targetBranch,
      commitHash: landEval.commitHash,
      message: "Worktree と一時ブランチはすでに存在しないため、Land 済みとして状態を同期しました。",
    };
  }

  if (!worktreeExists) {
    return {
      ok: false,
      mode,
      action: "error",
      message: worktreeBranch
        ? `Worktree が見つかりません（ブランチ ${worktreeBranch} に未マージのコミットが残っています）: ${worktreePath}`
        : `Worktree が見つかりません: ${worktreePath}`,
    };
  }

  // 3. Per-Task PR mode: never touch parent repo; push branch & optionally open PR
  if (mode === "per-task-pr") {

    const remote = getDefaultRemote(worktreePath) ?? getDefaultRemote(repoRoot);
    if (!remote) {
      return {
        ok: false,
        mode,
        action: "error",
        targetBranch: worktreeBranch,
        message:
          "Git remote が設定されていないため Push できません（ブランチと Worktree は保持されています）。",
      };
    }

    const pushRes = runGit(worktreePath, ["push", "-u", remote, worktreeBranch], 60_000);
    if (!pushRes.ok) {
      return {
        ok: false,
        mode,
        action: "error",
        targetBranch: worktreeBranch,
        message: `ブランチの Push に失敗しました: ${pushRes.stderr || pushRes.stdout}`,
      };
    }

    const headCommit = getHeadCommit(worktreePath);
    if (createPr && resolveGhExecutable()) {
      const existingPr = runGh(worktreePath, [
        "pr",
        "view",
        worktreeBranch,
        "--json",
        "url",
        "--jq",
        ".url",
      ]);
      if (existingPr.ok && existingPr.stdout.startsWith("http")) {
        return {
          ok: true,
          mode,
          action: "pr_created",
          targetBranch: worktreeBranch,
          commitHash: headCommit,
          prUrl: existingPr.stdout,
          message: `ブランチ ${worktreeBranch} を Push し、既存の PR を関連付けました。`,
        };
      }

      const prArgs = [
        "pr",
        "create",
        "--head",
        worktreeBranch,
        "--title",
        taskTitle.trim() || worktreeBranch,
        "--body",
        taskSummary?.trim() || `Task #${taskNumber}: ${taskTitle}`,
      ];
      if (baseBranch && remoteBranchExists(repoRoot, remote, baseBranch)) {
        prArgs.push("--base", baseBranch);
      }

      const prRes = runGh(worktreePath, prArgs, 60_000);
      if (prRes.ok) {
        const urlMatch = prRes.stdout.match(/https?:\/\/\S+/);
        const prUrl = urlMatch ? urlMatch[0] : prRes.stdout || null;
        return {
          ok: true,
          mode,
          action: "pr_created",
          targetBranch: worktreeBranch,
          commitHash: headCommit,
          prUrl,
          message: `ブランチ ${worktreeBranch} を Push し、PR を作成しました。`,
        };
      }

      return {
        ok: true,
        mode,
        action: "pushed",
        targetBranch: worktreeBranch,
        commitHash: headCommit,
        message: `ブランチ ${worktreeBranch} を ${remote} へ Push しました（PR 自動作成はスキップ: ${prRes.stderr || "gh error"}）。`,
      };
    }

    return {
      ok: true,
      mode,
      action: "pushed",
      targetBranch: worktreeBranch,
      commitHash: headCommit,
      message: `ブランチ ${worktreeBranch} を ${remote} へ Push しました。`,
    };
  }

  // 3. feature-branch / direct modes: guard parent repo state before touching anything
  const parentOp = isRepoInProgressOperation(repoRoot);
  if (parentOp) {
    return {
      ok: false,
      mode,
      action: "error",
      message: `親リポジトリが ${parentOp} の途中状態です。先に解消してから Land してください。`,
    };
  }

  const parentBranch = getCurrentBranch(repoRoot);
  const parentHead = getHeadCommit(repoRoot);
  if (!parentHead) {
    return {
      ok: false,
      mode,
      action: "error",
      message: "親リポジトリに HEAD コミットがありません。",
    };
  }

  if (mode === "direct" && !parentBranch) {
    return {
      ok: false,
      mode,
      action: "error",
      message: "親リポジトリが detached HEAD 状態です。direct モードで Land する前にブランチをチェックアウトしてください。",
    };
  }

  const needsCreateFeatureBranch =
    mode === "feature-branch" && isProtectedDefaultBranch(repoRoot, parentBranch);
  const targetBranch = needsCreateFeatureBranch
    ? computeFeatureBranchName(repoRoot, taskTitle, taskNumber, taskId)
    : parentBranch!;

  // 4. Detect no-op (no commits on task branch compared to baseCommit or parentHead)
  const aheadOfBase = baseCommit ? countCommitsAhead(worktreePath, baseCommit) : 1;
  const aheadOfParent = countCommitsAhead(worktreePath, parentHead);
  if (aheadOfBase === 0 || aheadOfParent === 0) {
    removeTaskWorktree({
      parentPath: repoRoot,
      worktreePath,
      worktreeBranch,
      deleteBranch: true,
    });
    return {
      ok: true,
      mode,
      action: "noop",
      targetBranch: parentBranch,
      commitHash: parentHead,
      message: "取り込む新しい変更がありませんでした。Worktree をクリーンアップしました。",
    };
  }

  // 4.5. Check parent repo dirty/untracked files ONLY for overlap with incoming branch changes.
  //      Disjoint untracked or uncommitted files in the parent repo are safely preserved.
  const preRebaseIncoming = getIncomingChangedFilesBeforeRebase(
    worktreePath,
    parentHead,
    baseCommit,
  );
  if (!preRebaseIncoming.ok) {
    return {
      ok: false,
      mode,
      action: "error",
      targetBranch,
      message: preRebaseIncoming.error ?? "取り込みブランチの変更ファイル一覧の取得に失敗しました。",
    };
  }

  const preRebaseOverlap = checkParentDirtyOverlap(repoRoot, preRebaseIncoming.files);
  if (!preRebaseOverlap.ok) {
    return {
      ok: false,
      mode,
      action: "error",
      targetBranch,
      message:
        preRebaseOverlap.error ??
        "親リポジトリに取り込み対象と重複する未コミット／未追跡の変更があります。",
    };
  }

  // 5. Rebase task branch inside the isolated worktree onto parentHead BEFORE modifying parent repo.
  //    If parentHead is ALREADY an ancestor of worktree HEAD (e.g. after AI/manual rebase or merge resolution),
  //    skip rebase and proceed straight to fast-forward in Step 6.
  const { isParentAlreadyAncestor, hasBaseAncestor } = preRebaseIncoming;

  if (!isParentAlreadyAncestor) {
    const rebaseArgs = hasBaseAncestor
      ? ["rebase", "--onto", parentHead, baseCommit!]
      : ["rebase", parentHead];

    const rebaseRes = runGit(worktreePath, rebaseArgs);
    if (!rebaseRes.ok) {
      const conflictFiles = getConflictedFiles(worktreePath);
      // Abort cleanly so neither worktree nor parent repo is left in a broken state
      runGit(worktreePath, ["rebase", "--abort"]);
      const fileList = conflictFiles.length > 0 ? ` (${conflictFiles.join(", ")})` : "";
      return {
        ok: false,
        mode,
        action: "conflict",
        targetBranch,
        parentHead,
        conflictFiles,
        message: `${targetBranch} へのリベースでコンフリクトが発生したため安全に中断しました${fileList}。親リポジトリは変更されていません。`,
      };
    }
  }

  // 5.5. Re-verify exact fast-forward file overlap right before touching the parent repo.
  const ffTarget = getHeadCommit(worktreePath) ?? worktreeBranch;
  const postRebaseIncoming = getChangedFilesBetween(repoRoot, parentHead, ffTarget);
  if (!postRebaseIncoming.ok) {
    return {
      ok: false,
      mode,
      action: "error",
      targetBranch,
      message:
        postRebaseIncoming.error ?? "マージ対象の変更ファイル一覧の取得に失敗しました。",
    };
  }

  const postRebaseOverlap = checkParentDirtyOverlap(repoRoot, postRebaseIncoming.files);
  if (!postRebaseOverlap.ok) {
    return {
      ok: false,
      mode,
      action: "error",
      targetBranch,
      message:
        postRebaseOverlap.error ??
        "親リポジトリに取り込み対象と重複する未コミット／未追跡の変更があります。",
    };
  }

  // 6. Now parent repo can cleanly switch/create feature branch and fast-forward
  if (needsCreateFeatureBranch) {
    const checkoutRes = runGit(repoRoot, ["checkout", "-b", targetBranch]);
    if (!checkoutRes.ok) {
      return {
        ok: false,
        mode,
        action: "error",
        targetBranch,
        message: `作業ブランチ ${targetBranch} の作成に失敗しました: ${checkoutRes.stderr}`,
      };
    }
  }

  const ffRes = runGit(repoRoot, ["merge", "--ff-only", ffTarget]);
  if (!ffRes.ok) {
    // Roll back newly created feature branch if ff somehow failed
    if (needsCreateFeatureBranch && parentBranch) {
      runGit(repoRoot, ["checkout", parentBranch]);
      runGit(repoRoot, ["branch", "-D", targetBranch]);
    }
    return {
      ok: false,
      mode,
      action: "error",
      targetBranch,
      message: `親リポジトリへのマージ (fast-forward) に失敗しました: ${ffRes.stderr || ffRes.stdout}`,
    };
  }

  const landedCommit = getHeadCommit(repoRoot);

  // 7. Clean up the task's worktree and temporary task branch
  removeTaskWorktree({
    parentPath: repoRoot,
    worktreePath,
    worktreeBranch,
    deleteBranch: true,
  });

  return {
    ok: true,
    mode,
    action: "landed",
    targetBranch,
    commitHash: landedCommit,
    message: needsCreateFeatureBranch
      ? `新しい作業ブランチ ${targetBranch} を作成し、変更を取り込みました。`
      : `${targetBranch} へ変更を取り込みました。`,
  };
}

// ---------------------------------------------------------------------------
// Non-blocking async git & worktree operations
// ---------------------------------------------------------------------------

function runGitRawAsync(cwd: string, args: string[], timeoutMs = 30_000): Promise<ExecResult> {
  return new Promise((resolve) => {
    try {
      execFile(
        resolveGitExecutable(),
        ["-C", cwd, ...args],
        {
          encoding: "utf8",
          timeout: timeoutMs,
          env: enrichedEnvironment({ GIT_TERMINAL_PROMPT: "0" }),
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024,
        },
        (err, stdout, stderr) => {
          const outStr =
            typeof stdout === "string"
              ? stdout
              : (stdout as Buffer | undefined)?.toString("utf8") ?? "";
          const errStr =
            typeof stderr === "string"
              ? stderr
              : (stderr as Buffer | undefined)?.toString("utf8") ?? "";
          if (!err) {
            resolve({ ok: true, stdout: outStr, stderr: "", exitCode: 0 });
            return;
          }
          const e = err as { code?: number | string; status?: number; message?: string };
          const exitCode =
            typeof e.status === "number"
              ? e.status
              : typeof e.code === "number"
                ? e.code
                : 1;
          const stderrText =
            errStr || (typeof e.code === "number" ? "" : e.message ?? "git command failed");
          resolve({
            ok: false,
            stdout: outStr,
            stderr: stderrText.trim(),
            exitCode,
          });
        },
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      resolve({
        ok: false,
        stdout: "",
        stderr: (msg || "git command failed").trim(),
        exitCode: 1,
      });
    }
  });
}

async function runGitAsync(cwd: string, args: string[], timeoutMs = 30_000): Promise<ExecResult> {
  const res = await runGitRawAsync(cwd, args, timeoutMs);
  return {
    ...res,
    stdout: res.stdout.trimEnd(),
  };
}

function runGhAsync(cwd: string, args: string[], timeoutMs = 30_000): Promise<ExecResult> {
  const ghPath = resolveGhExecutable();
  if (!ghPath) {
    return Promise.resolve({ ok: false, stdout: "", stderr: "gh CLI not found", exitCode: 127 });
  }
  const env = enrichedEnvironment({ GH_PROMPT_DISABLED: "1" });
  const prepared = prepareSpawnCommand(ghPath, args, { env });
  return new Promise((resolve) => {
    try {
      execFile(
        prepared.command,
        prepared.args,
        {
          cwd,
          encoding: "utf8",
          timeout: timeoutMs,
          env: prepared.envPatch ? { ...env, ...prepared.envPatch } : env,
          shell: prepared.shell,
          windowsHide: prepared.windowsHide,
          maxBuffer: 8 * 1024 * 1024,
        },
        (err, stdout, stderr) => {
          const outStr =
            typeof stdout === "string"
              ? stdout
              : (stdout as Buffer | undefined)?.toString("utf8") ?? "";
          const errStr =
            typeof stderr === "string"
              ? stderr
              : (stderr as Buffer | undefined)?.toString("utf8") ?? "";
          if (!err) {
            resolve({ ok: true, stdout: outStr.trim(), stderr: "", exitCode: 0 });
            return;
          }
          const e = err as { code?: number | string; status?: number; message?: string };
          const exitCode =
            typeof e.status === "number"
              ? e.status
              : typeof e.code === "number"
                ? e.code
                : 1;
          const stderrText =
            errStr || (typeof e.code === "number" ? "" : e.message ?? "gh command failed");
          resolve({
            ok: false,
            stdout: outStr.trim(),
            stderr: stderrText.trim(),
            exitCode,
          });
        },
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      resolve({
        ok: false,
        stdout: "",
        stderr: (msg || "gh command failed").trim(),
        exitCode: 1,
      });
    }
  });
}

async function pathExistsAsync(targetPath: string): Promise<boolean> {
  try {
    await fs.promises.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function readProjectIntegrationModeConfigAsync(
  projectPath: string | null | undefined,
): Promise<IntegrationMode | null> {
  if (!projectPath) return null;
  const configPath = path.join(projectPath, ".conductor.json");
  try {
    const raw = await fs.promises.readFile(configPath, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (isValidIntegrationMode(parsed.integrationMode)) {
      return parsed.integrationMode;
    }
    return null;
  } catch {
    return null;
  }
}

async function getRepoRootAsync(dir: string): Promise<string | null> {
  const inside = await runGitAsync(dir, ["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok || inside.stdout.trim() !== "true") return null;
  const top = await runGitAsync(dir, ["rev-parse", "--show-toplevel"]);
  if (!top.ok || !top.stdout.trim()) return null;
  const trimmed = top.stdout.trim();
  return (await canonicalDirectoryAsync(trimmed)) ?? trimmed;
}

async function getCurrentBranchAsync(dir: string): Promise<string | null> {
  const res = await runGitAsync(dir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (!res.ok) return null;
  const name = res.stdout.trim();
  if (!name || name === "HEAD") return null;
  return name;
}

async function getHeadCommitAsync(dir: string): Promise<string | null> {
  const res = await runGitAsync(dir, ["rev-parse", "--verify", "HEAD"]);
  if (!res.ok) return null;
  const sha = res.stdout.trim();
  return sha || null;
}

async function branchExistsAsync(repoRoot: string, branchName: string): Promise<boolean> {
  const res = await runGitAsync(repoRoot, [
    "show-ref",
    "--verify",
    "--quiet",
    `refs/heads/${branchName}`,
  ]);
  return res.ok;
}

async function remoteBranchExistsAsync(
  repoRoot: string,
  remote: string,
  branchName: string,
): Promise<boolean> {
  const res = await runGitAsync(repoRoot, [
    "show-ref",
    "--verify",
    "--quiet",
    `refs/remotes/${remote}/${branchName}`,
  ]);
  return res.ok;
}

async function getPorcelainStatusAsync(dir: string): Promise<string[]> {
  const res = await runGitAsync(dir, ["status", "--porcelain"]);
  if (!res.ok || !res.stdout.trim()) return [];
  return res.stdout.split("\n").filter((line) => line.trim().length > 0);
}

async function getParentDirtyEntriesAsync(
  repoRoot: string,
): Promise<{ ok: boolean; entries: ParentDirtyEntry[]; error?: string }> {
  const res = await runGitRawAsync(repoRoot, ["status", "--porcelain=v1", "-uall", "-z"]);
  if (!res.ok) {
    return {
      ok: false,
      entries: [],
      error: res.stderr || "git status の取得に失敗しました。",
    };
  }
  return {
    ok: true,
    entries: parsePorcelainStatusZ(res.stdout),
  };
}

async function isRepoCaseInsensitiveAsync(repoRoot: string): Promise<boolean> {
  const res = await runGitAsync(repoRoot, ["config", "--bool", "--get", "core.ignorecase"]);
  return res.ok && res.stdout.trim().toLowerCase() === "true";
}

async function getChangedFilesBetweenAsync(
  dir: string,
  fromRef: string,
  toRef: string,
): Promise<{ ok: boolean; files: string[]; error?: string }> {
  const res = await runGitRawAsync(dir, [
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    fromRef,
    toRef,
  ]);
  if (!res.ok) {
    return {
      ok: false,
      files: [],
      error: res.stderr || "取り込みブランチの変更ファイル一覧の取得に失敗しました。",
    };
  }
  const files = res.stdout.split("\0").map(normalizeGitRelPath).filter(Boolean);
  return { ok: true, files };
}

async function getAllTrackedFilesAtRefAsync(
  dir: string,
  ref: string,
): Promise<{ ok: boolean; files: string[]; error?: string }> {
  const res = await runGitRawAsync(dir, ["ls-tree", "-r", "--name-only", "-z", ref]);
  if (!res.ok) {
    return {
      ok: false,
      files: [],
      error: res.stderr || "取り込みブランチのファイル一覧の取得に失敗しました。",
    };
  }
  const files = res.stdout.split("\0").map(normalizeGitRelPath).filter(Boolean);
  return { ok: true, files };
}

async function checkParentDirtyOverlapAsync(
  repoRoot: string,
  incomingFiles: string[],
): Promise<ParentOverlapCheckResult> {
  const dirtyRes = await getParentDirtyEntriesAsync(repoRoot);
  if (!dirtyRes.ok) {
    return {
      ok: false,
      overlappingPaths: [],
      unmergedPaths: [],
      error: `親リポジトリの状態確認に失敗しました: ${dirtyRes.error}`,
    };
  }
  if (dirtyRes.entries.length === 0) {
    return { ok: true, overlappingPaths: [], unmergedPaths: [] };
  }

  const caseInsensitive = await isRepoCaseInsensitiveAsync(repoRoot);
  const { overlappingPaths, unmergedPaths } = findOverlappingParentDirtyPaths(
    dirtyRes.entries,
    incomingFiles,
    { caseInsensitive },
  );

  if (unmergedPaths.length > 0) {
    return {
      ok: false,
      overlappingPaths,
      unmergedPaths,
      error: `親リポジトリに未解決のコンフリクト（${unmergedPaths.length}件: ${formatOverlapPathList(unmergedPaths)}）があります。先に解消してから Land してください。`,
    };
  }

  if (overlappingPaths.length > 0) {
    return {
      ok: false,
      overlappingPaths,
      unmergedPaths: [],
      error: `親リポジトリに取り込み対象と重複する未コミット／未追跡の変更（${overlappingPaths.length}件: ${formatOverlapPathList(overlappingPaths)}）があります。先にコミット・スタッシュまたは退避してから Land してください。`,
    };
  }

  return { ok: true, overlappingPaths: [], unmergedPaths: [] };
}

async function isCommitAncestorAsync(
  dir: string,
  ancestorRef: string,
  descendantRef: string,
): Promise<boolean> {
  const res = await runGitAsync(dir, ["merge-base", "--is-ancestor", ancestorRef, descendantRef]);
  return res.ok;
}

async function getIncomingChangedFilesBeforeRebaseAsync(
  worktreePath: string,
  parentHead: string,
  baseCommit: string | null | undefined,
): Promise<{
  ok: boolean;
  files: string[];
  isParentAlreadyAncestor: boolean;
  hasBaseAncestor: boolean;
  error?: string;
}> {
  const [isParentAlreadyAncestor, hasBaseAncestor] = await Promise.all([
    isCommitAncestorAsync(worktreePath, parentHead, "HEAD"),
    baseCommit ? isCommitAncestorAsync(worktreePath, baseCommit, "HEAD") : Promise.resolve(false),
  ]);

  let diffBase: string | null = null;
  if (isParentAlreadyAncestor) {
    diffBase = parentHead;
  } else {
    const mergeBaseRes = await runGitAsync(worktreePath, ["merge-base", parentHead, "HEAD"]);
    const mergeBase =
      mergeBaseRes.ok && mergeBaseRes.stdout.trim() ? mergeBaseRes.stdout.trim() : null;
    if (
      mergeBase &&
      (!hasBaseAncestor || (await isCommitAncestorAsync(worktreePath, baseCommit!, mergeBase)))
    ) {
      diffBase = mergeBase;
    } else if (hasBaseAncestor && baseCommit) {
      diffBase = baseCommit;
    } else if (mergeBase) {
      diffBase = mergeBase;
    }
  }

  const filesRes = diffBase
    ? await getChangedFilesBetweenAsync(worktreePath, diffBase, "HEAD")
    : await getAllTrackedFilesAtRefAsync(worktreePath, "HEAD");

  return {
    ok: filesRes.ok,
    files: filesRes.files,
    isParentAlreadyAncestor,
    hasBaseAncestor,
    error: filesRes.error,
  };
}

async function isRepoInProgressOperationAsync(repoRoot: string): Promise<string | null> {
  const gitDirRes = await runGitAsync(repoRoot, ["rev-parse", "--git-dir"]);
  if (!gitDirRes.ok) return null;
  const rawGitDir = gitDirRes.stdout.trim();
  const gitDir = path.isAbsolute(rawGitDir) ? rawGitDir : path.join(repoRoot, rawGitDir);

  const [hasRebaseMerge, hasRebaseApply, hasMergeHead, hasCherryPickHead] = await Promise.all([
    pathExistsAsync(path.join(gitDir, "rebase-merge")),
    pathExistsAsync(path.join(gitDir, "rebase-apply")),
    pathExistsAsync(path.join(gitDir, "MERGE_HEAD")),
    pathExistsAsync(path.join(gitDir, "CHERRY_PICK_HEAD")),
  ]);

  if (hasRebaseMerge || hasRebaseApply) {
    return "rebase";
  }
  if (hasMergeHead) {
    return "merge";
  }
  if (hasCherryPickHead) {
    return "cherry-pick";
  }
  return null;
}

async function isProtectedDefaultBranchAsync(
  repoRoot: string,
  branchName: string | null,
): Promise<boolean> {
  if (!branchName) return true;
  if (branchName === "main" || branchName === "master") return true;

  const originHead = await runGitAsync(repoRoot, [
    "symbolic-ref",
    "--short",
    "refs/remotes/origin/HEAD",
  ]);
  if (originHead.ok) {
    const ref = originHead.stdout.trim();
    const defaultName = ref.startsWith("origin/") ? ref.slice("origin/".length) : ref;
    if (defaultName && branchName === defaultName) {
      return true;
    }
  }
  return false;
}

async function computeFeatureBranchNameAsync(
  repoRoot: string,
  taskTitle: string,
  taskNumber: number,
  taskId: string,
): Promise<string> {
  const fallback = `task-${taskNumber > 0 ? taskNumber : taskId.slice(0, 6)}`;
  const slug = slugifyForBranch(taskTitle, fallback);
  const baseName = `conductor/${slug}`;
  if (!(await branchExistsAsync(repoRoot, baseName))) {
    return baseName;
  }
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${baseName}-${i}`;
    if (!(await branchExistsAsync(repoRoot, candidate))) {
      return candidate;
    }
  }
  return `${baseName}-${taskId.slice(0, 6)}`;
}

async function pickUniqueTaskBranchAsync(repoRoot: string, shortId: string): Promise<string> {
  const base = `conductor/task-${shortId}`;
  if (!(await branchExistsAsync(repoRoot, base))) return base;
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${base}-${i}`;
    if (!(await branchExistsAsync(repoRoot, candidate))) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

async function pickUniqueWorktreePathAsync(
  worktreesBaseDir: string,
  projectName: string,
  shortId: string,
): Promise<string> {
  const projectSlug = slugifyForBranch(projectName, "project");
  const projectDir = path.join(worktreesBaseDir, projectSlug);
  await fs.promises.mkdir(projectDir, { recursive: true });
  const base = path.join(projectDir, `task-${shortId}`);
  if (!(await pathExistsAsync(base))) return base;
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${base}-${i}`;
    if (!(await pathExistsAsync(candidate))) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

async function commitWorktreeChangesIfDirtyAsync(
  worktreePath: string,
  taskTitle: string,
): Promise<{ ok: boolean; committed: boolean; commitHash?: string; error?: string }> {
  const dirtyLines = await getPorcelainStatusAsync(worktreePath);
  if (dirtyLines.length === 0) {
    return { ok: true, committed: false };
  }

  const addRes = await runGitAsync(worktreePath, ["add", "-A"]);
  if (!addRes.ok) {
    return { ok: false, committed: false, error: addRes.stderr || "git add -A failed" };
  }

  const diffCached = await runGitAsync(worktreePath, ["diff", "--cached", "--quiet"]);
  if (diffCached.ok) {
    // Nothing actually staged
    return { ok: true, committed: false };
  }

  const [userNameRes, userEmailRes] = await Promise.all([
    runGitAsync(worktreePath, ["config", "--get", "user.name"]),
    runGitAsync(worktreePath, ["config", "--get", "user.email"]),
  ]);
  const configArgs: string[] = [];
  if (!userNameRes.stdout.trim()) {
    configArgs.push("-c", "user.name=Conductor");
  }
  if (!userEmailRes.stdout.trim()) {
    configArgs.push("-c", "user.email=conductor@local");
  }

  const commitMessage = taskTitle.trim() || "Conductor task changes";
  const commitRes = await runGitAsync(worktreePath, [...configArgs, "commit", "-m", commitMessage]);
  if (!commitRes.ok) {
    return {
      ok: false,
      committed: false,
      error: commitRes.stderr || commitRes.stdout || "git commit failed",
    };
  }

  const head = (await getHeadCommitAsync(worktreePath)) ?? undefined;
  return { ok: true, committed: true, commitHash: head };
}

async function getConflictedFilesAsync(dir: string): Promise<string[]> {
  const unmerged = await runGitAsync(dir, ["diff", "--name-only", "--diff-filter=U"]);
  if (unmerged.ok && unmerged.stdout.trim()) {
    return unmerged.stdout
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  const porcelain = await getPorcelainStatusAsync(dir);
  const files: string[] = [];
  for (const line of porcelain) {
    const code = line.slice(0, 2);
    if (code.includes("U") || code === "AA" || code === "DD") {
      files.push(line.slice(3).trim());
    }
  }
  return files;
}

async function countCommitsAheadAsync(
  dir: string,
  baseRef: string | null | undefined,
): Promise<number> {
  if (!baseRef) return 0;
  const res = await runGitAsync(dir, ["rev-list", "--count", `${baseRef}..HEAD`]);
  if (!res.ok) return 0;
  const parsed = Number.parseInt(res.stdout.trim(), 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function resolveRefCommitAsync(dir: string, ref: string): Promise<string | null> {
  const res = await runGitAsync(dir, ["rev-parse", "--verify", `${ref}^{commit}`]);
  if (!res.ok) return null;
  const sha = res.stdout.trim();
  return sha || null;
}

async function getDefaultRemoteAsync(dir: string): Promise<string | null> {
  const res = await runGitAsync(dir, ["remote"]);
  if (!res.ok || !res.stdout.trim()) return null;
  const remotes = res.stdout
    .split("\n")
    .map((r) => r.trim())
    .filter(Boolean);
  if (remotes.includes("origin")) return "origin";
  return remotes[0] ?? null;
}

export async function createTaskWorktreeAsync(
  options: Parameters<typeof createTaskWorktree>[0],
): Promise<ReturnType<typeof createTaskWorktree>> {
  const canonicalProject = (await canonicalDirectoryAsync(options.projectPath)) ?? options.projectPath;
  const repoRoot = await getRepoRootAsync(canonicalProject);
  if (!repoRoot) {
    return { created: false, reason: "not_git_repo", cwd: canonicalProject };
  }

  const [baseCommit, baseBranch] = await Promise.all([
    getHeadCommitAsync(repoRoot),
    getCurrentBranchAsync(repoRoot),
  ]);
  if (!baseCommit) {
    return { created: false, reason: "no_commits", cwd: canonicalProject };
  }

  const shortId = options.taskId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toLowerCase() || "wt";
  const projectLabel = options.projectName || path.basename(repoRoot);
  const [worktreeBranch, worktreePath] = await Promise.all([
    pickUniqueTaskBranchAsync(repoRoot, shortId),
    pickUniqueWorktreePathAsync(options.worktreesBaseDir, projectLabel, shortId),
  ]);

  const addRes = await runGitAsync(repoRoot, [
    "worktree",
    "add",
    "-b",
    worktreeBranch,
    worktreePath,
    baseCommit,
  ]);
  if (!addRes.ok) {
    return {
      created: false,
      reason: "worktree_add_failed",
      error: addRes.stderr || "git worktree add failed",
      cwd: canonicalProject,
    };
  }

  const canonicalWt = (await canonicalDirectoryAsync(worktreePath)) ?? worktreePath;
  const relSubpath = path.relative(repoRoot, canonicalProject);
  const worktreeCwd =
    relSubpath && !relSubpath.startsWith("..") && !path.isAbsolute(relSubpath)
      ? path.join(canonicalWt, relSubpath)
      : canonicalWt;

  return {
    created: true,
    cwd: (await pathExistsAsync(worktreeCwd)) ? worktreeCwd : canonicalWt,
    repoRoot,
    worktreePath: canonicalWt,
    worktreeBranch,
    baseBranch,
    baseCommit,
  };
}

export async function removeTaskWorktreeAsync(
  options: Parameters<typeof removeTaskWorktree>[0],
): Promise<ReturnType<typeof removeTaskWorktree>> {
  const { parentPath, worktreePath, worktreeBranch, deleteBranch = true } = options;
  const repoRoot = parentPath ? await getRepoRootAsync(parentPath) : null;

  if (worktreePath) {
    if (repoRoot) {
      await runGitAsync(repoRoot, ["worktree", "remove", "--force", worktreePath]);
    }
    if (await pathExistsAsync(worktreePath)) {
      try {
        await fs.promises.rm(worktreePath, {
          recursive: true,
          force: true,
          maxRetries: 3,
          retryDelay: 100,
        });
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
    if (repoRoot) {
      await runGitAsync(repoRoot, ["worktree", "prune"]);
    }
  }

  if (deleteBranch && repoRoot && worktreeBranch && (await branchExistsAsync(repoRoot, worktreeBranch))) {
    const current = await getCurrentBranchAsync(repoRoot);
    if (current !== worktreeBranch) {
      await runGitAsync(repoRoot, ["branch", "-D", worktreeBranch]);
    }
  }

  return { ok: true };
}

export async function evaluateWorktreeLandStateAsync(
  options: Parameters<typeof evaluateWorktreeLandState>[0],
): Promise<WorktreeLandEvaluation> {
  const emptyResult: WorktreeLandEvaluation = {
    repoRoot: null,
    worktreeExists: false,
    branchExists: false,
    worktreeDirty: false,
    inProgressOperation: null,
    alreadyMerged: false,
    noChanges: false,
    worktreeMissingAndBranchGone: false,
    reason: null,
    targetBranch: null,
    commitHash: null,
  };

  if (!options.parentPath) {
    return emptyResult;
  }

  const repoRoot = await getRepoRootAsync(options.parentPath);
  if (!repoRoot) {
    return emptyResult;
  }

  const [worktreeExists, hasBranch, parentBranch, parentHead] = await Promise.all([
    options.worktreePath ? pathExistsAsync(options.worktreePath) : Promise.resolve(false),
    options.worktreeBranch ? branchExistsAsync(repoRoot, options.worktreeBranch) : Promise.resolve(false),
    getCurrentBranchAsync(repoRoot),
    getHeadCommitAsync(repoRoot),
  ]);

  let worktreeDirty = false;
  let inProgressOperation: string | null = null;
  let worktreeHead: string | null = null;

  if (worktreeExists && options.worktreePath) {
    const [op, statusLines] = await Promise.all([
      isRepoInProgressOperationAsync(options.worktreePath),
      getPorcelainStatusAsync(options.worktreePath),
    ]);
    inProgressOperation = op;
    worktreeDirty = statusLines.length > 0;
    if (inProgressOperation || worktreeDirty) {
      return {
        repoRoot,
        worktreeExists,
        branchExists: hasBranch,
        worktreeDirty,
        inProgressOperation,
        alreadyMerged: false,
        noChanges: false,
        worktreeMissingAndBranchGone: false,
        reason: null,
        targetBranch: parentBranch ?? options.baseBranch ?? null,
        commitHash: parentHead,
      };
    }
    worktreeHead =
      (await getHeadCommitAsync(options.worktreePath)) ??
      (hasBranch && options.worktreeBranch
        ? await resolveRefCommitAsync(repoRoot, `refs/heads/${options.worktreeBranch}`)
        : null);
  } else if (hasBranch && options.worktreeBranch) {
    worktreeHead = await resolveRefCommitAsync(repoRoot, `refs/heads/${options.worktreeBranch}`);
  } else {
    return {
      repoRoot,
      worktreeExists: false,
      branchExists: false,
      worktreeDirty: false,
      inProgressOperation: null,
      alreadyMerged: false,
      noChanges: false,
      worktreeMissingAndBranchGone: true,
      reason: "worktree_removed",
      targetBranch: parentBranch ?? options.baseBranch ?? null,
      commitHash: parentHead,
    };
  }

  if (!worktreeHead) {
    return {
      repoRoot,
      worktreeExists,
      branchExists: hasBranch,
      worktreeDirty: false,
      inProgressOperation: null,
      alreadyMerged: false,
      noChanges: false,
      worktreeMissingAndBranchGone: false,
      reason: null,
      targetBranch: parentBranch ?? options.baseBranch ?? null,
      commitHash: parentHead,
    };
  }

  const [baseCommitResolved, hasBaseBranch] = await Promise.all([
    options.baseCommit ? resolveRefCommitAsync(repoRoot, options.baseCommit) : Promise.resolve(null),
    options.baseBranch ? branchExistsAsync(repoRoot, options.baseBranch) : Promise.resolve(false),
  ]);

  const [isAtOrBehindBaseCommit, baseBranchHead] = await Promise.all([
    baseCommitResolved
      ? isCommitAncestorAsync(repoRoot, worktreeHead, baseCommitResolved)
      : Promise.resolve(false),
    hasBaseBranch && options.baseBranch
      ? resolveRefCommitAsync(repoRoot, `refs/heads/${options.baseBranch}`)
      : Promise.resolve(null),
  ]);

  if (isAtOrBehindBaseCommit) {
    return {
      repoRoot,
      worktreeExists,
      branchExists: hasBranch,
      worktreeDirty: false,
      inProgressOperation: null,
      alreadyMerged: false,
      noChanges: true,
      worktreeMissingAndBranchGone: false,
      reason: "no_changes",
      targetBranch: parentBranch ?? options.baseBranch ?? null,
      commitHash: parentHead ?? baseBranchHead ?? baseCommitResolved,
    };
  }

  const [mergedIntoParent, mergedIntoBase] = await Promise.all([
    parentHead ? isCommitAncestorAsync(repoRoot, worktreeHead, parentHead) : Promise.resolve(false),
    baseBranchHead
      ? isCommitAncestorAsync(repoRoot, worktreeHead, baseBranchHead)
      : Promise.resolve(false),
  ]);

  if (mergedIntoParent) {
    return {
      repoRoot,
      worktreeExists,
      branchExists: hasBranch,
      worktreeDirty: false,
      inProgressOperation: null,
      alreadyMerged: true,
      noChanges: false,
      worktreeMissingAndBranchGone: false,
      reason: "merged_into_parent",
      targetBranch: parentBranch ?? options.baseBranch ?? null,
      commitHash: parentHead,
    };
  }

  if (mergedIntoBase) {
    return {
      repoRoot,
      worktreeExists,
      branchExists: hasBranch,
      worktreeDirty: false,
      inProgressOperation: null,
      alreadyMerged: true,
      noChanges: false,
      worktreeMissingAndBranchGone: false,
      reason: "merged_into_base",
      targetBranch: options.baseBranch ?? null,
      commitHash: baseBranchHead,
    };
  }

  return {
    repoRoot,
    worktreeExists,
    branchExists: hasBranch,
    worktreeDirty: false,
    inProgressOperation: null,
    alreadyMerged: false,
    noChanges: false,
    worktreeMissingAndBranchGone: false,
    reason: null,
    targetBranch: parentBranch ?? options.baseBranch ?? null,
    commitHash: parentHead,
  };
}

export async function inspectTaskWorktreeAsync(
  options: Parameters<typeof inspectTaskWorktree>[0],
): Promise<TaskWorktreeStatus> {
  const hasWorktree = Boolean(options.worktreePath && options.worktreeBranch);
  const ghAvailable = Boolean(resolveGhExecutable());

  const [worktreeExists, repoRoot] = await Promise.all([
    options.worktreePath ? pathExistsAsync(options.worktreePath) : Promise.resolve(false),
    options.parentPath ? getRepoRootAsync(options.parentPath) : Promise.resolve(null),
  ]);

  const [parentBranch, parentDirty, statusLines, fallbackParentHead] = await Promise.all([
    repoRoot ? getCurrentBranchAsync(repoRoot) : Promise.resolve(null),
    repoRoot ? getPorcelainStatusAsync(repoRoot).then((lines) => lines.length > 0) : Promise.resolve(false),
    worktreeExists && options.worktreePath
      ? getPorcelainStatusAsync(options.worktreePath)
      : Promise.resolve<string[]>([]),
    worktreeExists && options.worktreePath && !options.baseCommit && repoRoot
      ? getHeadCommitAsync(repoRoot)
      : Promise.resolve(null),
  ]);

  const computeSuggestedTargetBranch = async (): Promise<string | null> => {
    if (options.effectiveMode === "per-task-pr") {
      return options.worktreeBranch ?? null;
    }
    if (options.effectiveMode === "direct") {
      return parentBranch;
    }
    if (repoRoot) {
      if (await isProtectedDefaultBranchAsync(repoRoot, parentBranch)) {
        return computeFeatureBranchNameAsync(
          repoRoot,
          options.taskTitle,
          options.taskNumber,
          options.taskId,
        );
      }
      return parentBranch;
    }
    return null;
  };

  if (!worktreeExists || !options.worktreePath) {
    const suggestedTargetBranch = await computeSuggestedTargetBranch();
    return {
      hasWorktree,
      worktreeExists: false,
      worktreePath: options.worktreePath ?? null,
      worktreeBranch: options.worktreeBranch ?? null,
      parentBranch,
      parentDirty,
      worktreeDirty: false,
      changedFilesCount: 0,
      aheadCommits: 0,
      diffSummary: null,
      effectiveMode: options.effectiveMode,
      suggestedTargetBranch,
      ghAvailable,
    };
  }

  const baseRef = options.baseCommit || fallbackParentHead;
  const [suggestedTargetBranch, aheadCommits, logRes] = await Promise.all([
    computeSuggestedTargetBranch(),
    countCommitsAheadAsync(options.worktreePath, baseRef),
    baseRef
      ? runGitAsync(options.worktreePath, ["log", "--oneline", `${baseRef}..HEAD`])
      : Promise.resolve<ExecResult | null>(null),
  ]);

  const worktreeDirty = statusLines.length > 0;
  const summaryParts: string[] = [];
  if (aheadCommits > 0 && baseRef && logRes && logRes.ok && logRes.stdout.trim()) {
    summaryParts.push(`Commits (${aheadCommits}):\n${logRes.stdout.trim()}`);
  }
  if (worktreeDirty) {
    summaryParts.push(`Uncommitted (${statusLines.length}):\n${statusLines.join("\n")}`);
  }
  if (summaryParts.length === 0) {
    summaryParts.push("(no changes yet)");
  }

  return {
    hasWorktree,
    worktreeExists: true,
    worktreePath: options.worktreePath,
    worktreeBranch: options.worktreeBranch ?? null,
    parentBranch,
    parentDirty,
    worktreeDirty,
    changedFilesCount: statusLines.length,
    aheadCommits,
    diffSummary: summaryParts.join("\n\n"),
    effectiveMode: options.effectiveMode,
    suggestedTargetBranch,
    ghAvailable,
  };
}

export async function landTaskWorktreeAsync(
  options: Parameters<typeof landTaskWorktree>[0],
): Promise<LandTaskResult> {
  const {
    parentPath,
    worktreePath,
    worktreeBranch,
    baseBranch,
    baseCommit,
    taskTitle,
    taskSummary,
    taskNumber,
    taskId,
    mode,
    createPr = false,
  } = options;

  const repoRoot = await getRepoRootAsync(parentPath);
  if (!repoRoot) {
    return {
      ok: false,
      mode,
      action: "error",
      message: "親ディレクトリが Git リポジトリではありません。",
    };
  }

  const worktreeExists = Boolean(worktreePath && (await pathExistsAsync(worktreePath)));

  // 1. If worktree exists, ensure it's not stuck mid-operation and stage/commit any uncommitted changes
  if (worktreeExists) {
    const wtOp = await isRepoInProgressOperationAsync(worktreePath);
    if (wtOp) {
      return {
        ok: false,
        mode,
        action: "error",
        message: `Worktree が ${wtOp} の途中状態です。先に解決または中断してください。`,
      };
    }

    const commitStep = await commitWorktreeChangesIfDirtyAsync(worktreePath, taskTitle);
    if (!commitStep.ok) {
      return {
        ok: false,
        mode,
        action: "error",
        message: `Worktree の変更コミットに失敗しました: ${commitStep.error}`,
      };
    }
  }

  // 2. Reconcile already-merged / no-diff / already-removed worktrees BEFORE touching
  //    or gating on parent repo dirtiness or remote push.
  const landEval = await evaluateWorktreeLandStateAsync({
    parentPath: repoRoot,
    worktreePath,
    worktreeBranch,
    baseBranch,
    baseCommit,
  });

  if (landEval.alreadyMerged) {
    await removeTaskWorktreeAsync({
      parentPath: repoRoot,
      worktreePath,
      worktreeBranch,
      deleteBranch: landEval.branchExists,
    });
    return {
      ok: true,
      mode,
      action: "landed",
      targetBranch: landEval.targetBranch,
      commitHash: landEval.commitHash,
      message: landEval.targetBranch
        ? `${worktreeBranch} は既に ${landEval.targetBranch} にマージ済みのため Land 完了として Worktree をクリーンアップしました。`
        : "既に親ブランチへマージ済みのため Land 完了として Worktree をクリーンアップしました。",
    };
  }

  if (landEval.noChanges) {
    await removeTaskWorktreeAsync({
      parentPath: repoRoot,
      worktreePath,
      worktreeBranch,
      deleteBranch: landEval.branchExists,
    });
    return {
      ok: true,
      mode,
      action: "noop",
      targetBranch: landEval.targetBranch,
      commitHash: landEval.commitHash,
      message: "取り込む新しい変更がありませんでした。Worktree をクリーンアップしました。",
    };
  }

  if (landEval.worktreeMissingAndBranchGone) {
    await removeTaskWorktreeAsync({
      parentPath: repoRoot,
      worktreePath,
      worktreeBranch,
      deleteBranch: false,
    });
    return {
      ok: true,
      mode,
      action: "noop",
      targetBranch: landEval.targetBranch,
      commitHash: landEval.commitHash,
      message: "Worktree と一時ブランチはすでに存在しないため、Land 済みとして状態を同期しました。",
    };
  }

  if (!worktreeExists) {
    return {
      ok: false,
      mode,
      action: "error",
      message: worktreeBranch
        ? `Worktree が見つかりません（ブランチ ${worktreeBranch} に未マージのコミットが残っています）: ${worktreePath}`
        : `Worktree が見つかりません: ${worktreePath}`,
    };
  }

  // 3. Per-Task PR mode: never touch parent repo; push branch & optionally open PR
  if (mode === "per-task-pr") {
    const remote =
      (await getDefaultRemoteAsync(worktreePath)) ?? (await getDefaultRemoteAsync(repoRoot));
    if (!remote) {
      return {
        ok: false,
        mode,
        action: "error",
        targetBranch: worktreeBranch,
        message:
          "Git remote が設定されていないため Push できません（ブランチと Worktree は保持されています）。",
      };
    }

    const pushRes = await runGitAsync(worktreePath, ["push", "-u", remote, worktreeBranch], 60_000);
    if (!pushRes.ok) {
      return {
        ok: false,
        mode,
        action: "error",
        targetBranch: worktreeBranch,
        message: `ブランチの Push に失敗しました: ${pushRes.stderr || pushRes.stdout}`,
      };
    }

    const headCommit = await getHeadCommitAsync(worktreePath);
    if (createPr && resolveGhExecutable()) {
      const existingPr = await runGhAsync(worktreePath, [
        "pr",
        "view",
        worktreeBranch,
        "--json",
        "url",
        "--jq",
        ".url",
      ]);
      if (existingPr.ok && existingPr.stdout.startsWith("http")) {
        return {
          ok: true,
          mode,
          action: "pr_created",
          targetBranch: worktreeBranch,
          commitHash: headCommit,
          prUrl: existingPr.stdout,
          message: `ブランチ ${worktreeBranch} を Push し、既存の PR を関連付けました。`,
        };
      }

      const prArgs = [
        "pr",
        "create",
        "--head",
        worktreeBranch,
        "--title",
        taskTitle.trim() || worktreeBranch,
        "--body",
        taskSummary?.trim() || `Task #${taskNumber}: ${taskTitle}`,
      ];
      if (baseBranch && (await remoteBranchExistsAsync(repoRoot, remote, baseBranch))) {
        prArgs.push("--base", baseBranch);
      }

      const prRes = await runGhAsync(worktreePath, prArgs, 60_000);
      if (prRes.ok) {
        const urlMatch = prRes.stdout.match(/https?:\/\/\S+/);
        const prUrl = urlMatch ? urlMatch[0] : prRes.stdout || null;
        return {
          ok: true,
          mode,
          action: "pr_created",
          targetBranch: worktreeBranch,
          commitHash: headCommit,
          prUrl,
          message: `ブランチ ${worktreeBranch} を Push し、PR を作成しました。`,
        };
      }

      return {
        ok: true,
        mode,
        action: "pushed",
        targetBranch: worktreeBranch,
        commitHash: headCommit,
        message: `ブランチ ${worktreeBranch} を ${remote} へ Push しました（PR 自動作成はスキップ: ${prRes.stderr || "gh error"}）。`,
      };
    }

    return {
      ok: true,
      mode,
      action: "pushed",
      targetBranch: worktreeBranch,
      commitHash: headCommit,
      message: `ブランチ ${worktreeBranch} を ${remote} へ Push しました。`,
    };
  }

  // 3. feature-branch / direct modes: guard parent repo state before touching anything
  const [parentOp, parentBranch, parentHead] = await Promise.all([
    isRepoInProgressOperationAsync(repoRoot),
    getCurrentBranchAsync(repoRoot),
    getHeadCommitAsync(repoRoot),
  ]);

  if (parentOp) {
    return {
      ok: false,
      mode,
      action: "error",
      message: `親リポジトリが ${parentOp} の途中状態です。先に解消してから Land してください。`,
    };
  }

  if (!parentHead) {
    return {
      ok: false,
      mode,
      action: "error",
      message: "親リポジトリに HEAD コミットがありません。",
    };
  }

  if (mode === "direct" && !parentBranch) {
    return {
      ok: false,
      mode,
      action: "error",
      message:
        "親リポジトリが detached HEAD 状態です。direct モードで Land する前にブランチをチェックアウトしてください。",
    };
  }

  const needsCreateFeatureBranch =
    mode === "feature-branch" && (await isProtectedDefaultBranchAsync(repoRoot, parentBranch));
  const targetBranch = needsCreateFeatureBranch
    ? await computeFeatureBranchNameAsync(repoRoot, taskTitle, taskNumber, taskId)
    : parentBranch!;

  // 4. Detect no-op (no commits on task branch compared to baseCommit or parentHead)
  const [aheadOfBase, aheadOfParent] = await Promise.all([
    baseCommit ? countCommitsAheadAsync(worktreePath, baseCommit) : Promise.resolve(1),
    countCommitsAheadAsync(worktreePath, parentHead),
  ]);
  if (aheadOfBase === 0 || aheadOfParent === 0) {
    await removeTaskWorktreeAsync({
      parentPath: repoRoot,
      worktreePath,
      worktreeBranch,
      deleteBranch: true,
    });
    return {
      ok: true,
      mode,
      action: "noop",
      targetBranch: parentBranch,
      commitHash: parentHead,
      message: "取り込む新しい変更がありませんでした。Worktree をクリーンアップしました。",
    };
  }

  // 4.5. Check parent repo dirty/untracked files ONLY for overlap with incoming branch changes.
  //      Disjoint untracked or uncommitted files in the parent repo are safely preserved.
  const preRebaseIncoming = await getIncomingChangedFilesBeforeRebaseAsync(
    worktreePath,
    parentHead,
    baseCommit,
  );
  if (!preRebaseIncoming.ok) {
    return {
      ok: false,
      mode,
      action: "error",
      targetBranch,
      message:
        preRebaseIncoming.error ?? "取り込みブランチの変更ファイル一覧の取得に失敗しました。",
    };
  }

  const preRebaseOverlap = await checkParentDirtyOverlapAsync(repoRoot, preRebaseIncoming.files);
  if (!preRebaseOverlap.ok) {
    return {
      ok: false,
      mode,
      action: "error",
      targetBranch,
      message:
        preRebaseOverlap.error ??
        "親リポジトリに取り込み対象と重複する未コミット／未追跡の変更があります。",
    };
  }

  // 5. Rebase task branch inside the isolated worktree onto parentHead BEFORE modifying parent repo.
  const { isParentAlreadyAncestor, hasBaseAncestor } = preRebaseIncoming;

  if (!isParentAlreadyAncestor) {
    const rebaseArgs = hasBaseAncestor
      ? ["rebase", "--onto", parentHead, baseCommit!]
      : ["rebase", parentHead];

    const rebaseRes = await runGitAsync(worktreePath, rebaseArgs);
    if (!rebaseRes.ok) {
      const conflictFiles = await getConflictedFilesAsync(worktreePath);
      // Abort cleanly so neither worktree nor parent repo is left in a broken state
      await runGitAsync(worktreePath, ["rebase", "--abort"]);
      const fileList = conflictFiles.length > 0 ? ` (${conflictFiles.join(", ")})` : "";
      return {
        ok: false,
        mode,
        action: "conflict",
        targetBranch,
        parentHead,
        conflictFiles,
        message: `${targetBranch} へのリベースでコンフリクトが発生したため安全に中断しました${fileList}。親リポジトリは変更されていません。`,
      };
    }
  }

  // 5.5. Re-verify exact fast-forward file overlap right before touching the parent repo.
  const ffTarget = (await getHeadCommitAsync(worktreePath)) ?? worktreeBranch;
  const postRebaseIncoming = await getChangedFilesBetweenAsync(repoRoot, parentHead, ffTarget);
  if (!postRebaseIncoming.ok) {
    return {
      ok: false,
      mode,
      action: "error",
      targetBranch,
      message:
        postRebaseIncoming.error ?? "マージ対象の変更ファイル一覧の取得に失敗しました。",
    };
  }

  const postRebaseOverlap = await checkParentDirtyOverlapAsync(repoRoot, postRebaseIncoming.files);
  if (!postRebaseOverlap.ok) {
    return {
      ok: false,
      mode,
      action: "error",
      targetBranch,
      message:
        postRebaseOverlap.error ??
        "親リポジトリに取り込み対象と重複する未コミット／未追跡の変更があります。",
    };
  }

  // 6. Now parent repo can cleanly switch/create feature branch and fast-forward
  if (needsCreateFeatureBranch) {
    const checkoutRes = await runGitAsync(repoRoot, ["checkout", "-b", targetBranch]);
    if (!checkoutRes.ok) {
      return {
        ok: false,
        mode,
        action: "error",
        targetBranch,
        message: `作業ブランチ ${targetBranch} の作成に失敗しました: ${checkoutRes.stderr}`,
      };
    }
  }

  const ffRes = await runGitAsync(repoRoot, ["merge", "--ff-only", ffTarget]);
  if (!ffRes.ok) {
    // Roll back newly created feature branch if ff somehow failed
    if (needsCreateFeatureBranch && parentBranch) {
      await runGitAsync(repoRoot, ["checkout", parentBranch]);
      await runGitAsync(repoRoot, ["branch", "-D", targetBranch]);
    }
    return {
      ok: false,
      mode,
      action: "error",
      targetBranch,
      message: `親リポジトリへのマージ (fast-forward) に失敗しました: ${ffRes.stderr || ffRes.stdout}`,
    };
  }

  const landedCommit = await getHeadCommitAsync(repoRoot);

  // 7. Clean up the task's worktree and temporary task branch
  await removeTaskWorktreeAsync({
    parentPath: repoRoot,
    worktreePath,
    worktreeBranch,
    deleteBranch: true,
  });

  return {
    ok: true,
    mode,
    action: "landed",
    targetBranch,
    commitHash: landedCommit,
    message: needsCreateFeatureBranch
      ? `新しい作業ブランチ ${targetBranch} を作成し、変更を取り込みました。`
      : `${targetBranch} へ変更を取り込みました。`,
  };
}
