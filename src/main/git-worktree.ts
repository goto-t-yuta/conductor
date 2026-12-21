import { execFile, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { normalizeProjectReviewConfigPatch } from "../shared/review.js";
import type {
  CodeReviewConfig,
  DefaultBranchSyncResult,
  IntegrationMode,
  LandTaskResult,
  TaskWorktreeStatus,
} from "../shared/types.js";
import { prepareSpawnCommand } from "./platform.js";
import {
  canonicalDirectory,
  enrichedEnvironment,
  getGitBranchFastAsync,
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

export interface ExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number;
  errnoCode?: string;
  timedOut?: boolean;
}

const PERMISSION_DENIED_ERRNO_CODES = new Set(["EPERM", "EACCES"]);
const PERMISSION_DENIED_TEXT_PATTERN =
  /\b(?:EPERM|EACCES)\b|operation not permitted|permission denied|access is denied/i;

/**
 * Returns true when an error object, errno code, or stderr string indicates
 * OS/TCC permission denial (`EPERM` / `EACCES` / `Operation not permitted` / `Permission denied`).
 */
export function isPermissionDeniedError(errorOrMessage: unknown): boolean {
  if (!errorOrMessage) return false;
  if (typeof errorOrMessage === "string") {
    return PERMISSION_DENIED_TEXT_PATTERN.test(errorOrMessage);
  }
  if (typeof errorOrMessage === "object") {
    const rec = errorOrMessage as {
      code?: unknown;
      errnoCode?: unknown;
      stderr?: unknown;
      message?: unknown;
    };
    if (
      typeof rec.code === "string" &&
      PERMISSION_DENIED_ERRNO_CODES.has(rec.code.toUpperCase())
    ) {
      return true;
    }
    if (
      typeof rec.errnoCode === "string" &&
      PERMISSION_DENIED_ERRNO_CODES.has(rec.errnoCode.toUpperCase())
    ) {
      return true;
    }
    if (typeof rec.stderr === "string" && PERMISSION_DENIED_TEXT_PATTERN.test(rec.stderr)) {
      return true;
    }
    if (typeof rec.message === "string" && PERMISSION_DENIED_TEXT_PATTERN.test(rec.message)) {
      return true;
    }
  }
  return false;
}

export type DirectoryReadProbeResult =
  | { ok: true }
  | { ok: false; permissionDenied: boolean; error?: string };

/**
 * Probes whether the current process can open/read a directory.
 * On macOS TCC-protected folders (`~/Documents`, etc.), `opendirSync` triggers the actual
 * folder read check and surfaces `EPERM` even when `statSync` succeeds.
 */
export function probeDirectoryReadableSync(dir: string): DirectoryReadProbeResult {
  try {
    fs.accessSync(dir, fs.constants.R_OK);
    const handle = fs.opendirSync(dir);
    try {
      // Opening and closing the directory handle verifies folder read permission in O(1).
    } finally {
      handle.closeSync();
    }
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      permissionDenied: isPermissionDeniedError(err),
      error: msg,
    };
  }
}

export async function probeDirectoryReadableAsync(dir: string): Promise<DirectoryReadProbeResult> {
  try {
    await fsp.access(dir, fs.constants.R_OK);
    const handle = await fsp.opendir(dir);
    try {
      // Opening and closing verifies folder read permission in O(1).
    } finally {
      await handle.close();
    }
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      permissionDenied: isPermissionDeniedError(err),
      error: msg,
    };
  }
}

function formatPermissionDeniedWorktreeMessage(targetPath: string, detail?: string): string {
  const suffix = detail ? ` (${detail})` : "";
  return `ディレクトリへのアクセス権限エラー (Operation not permitted / macOS TCC 権限拒否の可能性) のため Git Worktree を作成できませんでした: ${targetPath}${suffix}`;
}

function formatPermissionDeniedLandMessage(targetPath: string, detail?: string): string {
  const suffix = detail ? ` (${detail})` : "";
  return `親ディレクトリへのアクセス権限エラー (Operation not permitted / macOS TCC 権限拒否の可能性) のため Land できませんでした: ${targetPath}${suffix}`;
}

function runGitRaw(
  cwd: string,
  args: string[],
  timeoutMs = 30_000,
  input?: string,
): ExecResult {
  try {
    const stdout = execFileSync(resolveGitExecutable(), ["-C", cwd, ...args], {
      encoding: "utf8",
      timeout: timeoutMs,
      env: enrichedEnvironment({
        GIT_TERMINAL_PROMPT: "0",
        GCM_INTERACTIVE: "never",
      }),
      windowsHide: true,
      ...(input !== undefined ? { input } : {}),
      stdio: [input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
    });
    return { ok: true, stdout, stderr: "", exitCode: 0, timedOut: false };
  } catch (err: unknown) {
    const e = err as {
      stdout?: string | Buffer;
      stderr?: string | Buffer;
      status?: number;
      code?: string;
      killed?: boolean;
      signal?: string | null;
      message?: string;
    };
    const stdout = typeof e.stdout === "string" ? e.stdout : e.stdout?.toString("utf8") ?? "";
    const stderr =
      typeof e.stderr === "string"
        ? e.stderr
        : e.stderr?.toString("utf8") ?? e.message ?? "git command failed";
    const timedOut = e.code === "ETIMEDOUT" || Boolean(e.killed && e.signal === "SIGTERM");
    const errnoCode = typeof e.code === "string" ? e.code : undefined;
    return {
      ok: false,
      stdout,
      stderr: stderr.trim(),
      exitCode: typeof e.status === "number" ? e.status : 1,
      ...(errnoCode ? { errnoCode } : {}),
      timedOut,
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

const ASYNC_GIT_MAX_BUFFER = 16 * 1024 * 1024;

function runGitRawAsync(
  cwd: string,
  args: string[],
  timeoutMs = 30_000,
  input?: string,
): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = execFile(
      resolveGitExecutable(),
      ["-C", cwd, ...args],
      {
        encoding: "utf8",
        timeout: timeoutMs,
        maxBuffer: ASYNC_GIT_MAX_BUFFER,
        env: enrichedEnvironment({
          GIT_TERMINAL_PROMPT: "0",
          GCM_INTERACTIVE: "never",
        }),
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({
            ok: true,
            stdout: typeof stdout === "string" ? stdout : String(stdout ?? ""),
            stderr: "",
            exitCode: 0,
            timedOut: false,
          });
          return;
        }
        const e = err as NodeJS.ErrnoException & {
          status?: number;
          code?: string | number;
          killed?: boolean;
          signal?: string | null;
        };
        const outStr = typeof stdout === "string" ? stdout : String(stdout ?? "");
        const errStr =
          typeof stderr === "string" && stderr.length > 0
            ? stderr
            : e.message ?? "git command failed";
        const timedOut = e.code === "ETIMEDOUT" || Boolean(e.killed && e.signal === "SIGTERM");
        const errnoCode = typeof e.code === "string" ? e.code : undefined;
        resolve({
          ok: false,
          stdout: outStr,
          stderr: errStr.trim(),
          exitCode: typeof e.code === "number" ? e.code : typeof e.status === "number" ? e.status : 1,
          ...(errnoCode ? { errnoCode } : {}),
          timedOut,
        });
      },
    );
    if (input !== undefined && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.end(input, "utf8");
    } else if (child.stdin) {
      child.stdin.end();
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

async function pathExistsAsync(targetPath: string): Promise<boolean> {
  try {
    await fsp.access(targetPath);
    return true;
  } catch {
    return false;
  }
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

export function readProjectReviewConfig(
  projectPath: string | null | undefined,
): Partial<CodeReviewConfig> | null {
  if (!projectPath) return null;
  const configPath = path.join(projectPath, ".conductor.json");
  try {
    if (!fs.existsSync(configPath)) return null;
    const raw = fs.readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return normalizeProjectReviewConfigPatch(parsed.review);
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

export type RepoRootProbeResult =
  | { ok: true; repoRoot: string }
  | { ok: false; reason: "permission_denied"; error: string }
  | { ok: false; reason: "not_git_repo"; error?: string };

export interface GitProbeDeps {
  probeDirectoryReadable?: (dir: string) => DirectoryReadProbeResult;
  runGit?: (cwd: string, args: string[], timeoutMs?: number) => ExecResult;
}

export function inspectGitRepoRoot(dir: string, deps?: GitProbeDeps): RepoRootProbeResult {
  const probeDir = deps?.probeDirectoryReadable ?? probeDirectoryReadableSync;
  const runGitFn = deps?.runGit ?? runGit;

  const access = probeDir(dir);
  if (!access.ok && access.permissionDenied) {
    return {
      ok: false,
      reason: "permission_denied",
      error: access.error || "Operation not permitted",
    };
  }

  const inside = runGitFn(dir, ["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok) {
    if (isPermissionDeniedError(inside)) {
      return {
        ok: false,
        reason: "permission_denied",
        error: inside.stderr || inside.errnoCode || "Operation not permitted",
      };
    }
    return {
      ok: false,
      reason: "not_git_repo",
      ...(inside.stderr ? { error: inside.stderr } : {}),
    };
  }
  if (inside.stdout.trim() !== "true") {
    return { ok: false, reason: "not_git_repo" };
  }

  const top = runGitFn(dir, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) {
    if (isPermissionDeniedError(top)) {
      return {
        ok: false,
        reason: "permission_denied",
        error: top.stderr || top.errnoCode || "Operation not permitted",
      };
    }
    return {
      ok: false,
      reason: "not_git_repo",
      ...(top.stderr ? { error: top.stderr } : {}),
    };
  }
  if (!top.stdout.trim()) {
    return { ok: false, reason: "not_git_repo" };
  }
  return {
    ok: true,
    repoRoot: canonicalDirectory(top.stdout.trim()) ?? top.stdout.trim(),
  };
}

export function getGitRepoRoot(dir: string): string | null {
  return getRepoRoot(dir);
}

function getRepoRoot(dir: string, deps?: GitProbeDeps): string | null {
  const probed = inspectGitRepoRoot(dir, deps);
  return probed.ok ? probed.repoRoot : null;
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
  targetLabel = "親リポジトリ",
): ParentOverlapCheckResult {
  const dirtyRes = getParentDirtyEntries(repoRoot);
  if (!dirtyRes.ok) {
    return {
      ok: false,
      overlappingPaths: [],
      unmergedPaths: [],
      error: `${targetLabel}の状態確認に失敗しました: ${dirtyRes.error}`,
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
      error: `${targetLabel}に未解決のコンフリクト（${unmergedPaths.length}件: ${formatOverlapPathList(unmergedPaths)}）があります。先に解消してから Land してください。`,
    };
  }

  if (overlappingPaths.length > 0) {
    return {
      ok: false,
      overlappingPaths,
      unmergedPaths: [],
      error: `${targetLabel}に取り込み対象と重複する未コミット／未追跡の変更（${overlappingPaths.length}件: ${formatOverlapPathList(overlappingPaths)}）があります。先にコミット・スタッシュまたは退避してから Land してください。`,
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

export const DEFAULT_LAND_BRANCH = "conductor/land";
const LAND_BRANCH_PATTERN = /^conductor\/land(?:-\d+)?$/;
const LAND_WORKTREE_DIR_PATTERN = /^land(?:-[0-9a-f]{8})?$/i;

export interface GitWorktreeEntry {
  worktreePath: string;
  head: string | null;
  branch: string | null;
  bare: boolean;
  prunable: boolean;
}

export function parseWorktreeListPorcelain(stdout: string): GitWorktreeEntry[] {
  if (!stdout.trim()) return [];
  const blocks = stdout.split(/\r?\n\r?\n+/);
  const entries: GitWorktreeEntry[] = [];

  for (const block of blocks) {
    const lines = block
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    let rawPath: string | null = null;
    let head: string | null = null;
    let branch: string | null = null;
    let bare = false;
    let prunable = false;

    for (const line of lines) {
      if (line.startsWith("worktree ")) {
        rawPath = line.slice("worktree ".length).trim();
      } else if (line.startsWith("HEAD ")) {
        const sha = line.slice("HEAD ".length).trim();
        head = sha && !/^0+$/.test(sha) ? sha : null;
      } else if (line.startsWith("branch ")) {
        const ref = line.slice("branch ".length).trim();
        branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref || null;
      } else if (line === "bare") {
        bare = true;
      } else if (line === "prunable" || line.startsWith("prunable ")) {
        prunable = true;
      }
    }

    if (rawPath) {
      entries.push({
        worktreePath: canonicalDirectory(rawPath) ?? path.resolve(rawPath),
        head,
        branch,
        bare,
        prunable,
      });
    }
  }

  return entries;
}

export function listGitWorktrees(repoRoot: string): GitWorktreeEntry[] {
  const res = runGit(repoRoot, ["worktree", "list", "--porcelain"], 10_000);
  if (!res.ok) return [];
  return parseWorktreeListPorcelain(res.stdout);
}

function sameDirPath(a: string, b: string): boolean {
  const ca = canonicalDirectory(a) ?? path.resolve(a);
  const cb = canonicalDirectory(b) ?? path.resolve(b);
  return process.platform === "win32" ? ca.toLowerCase() === cb.toLowerCase() : ca === cb;
}

function isWithinDirectory(candidate: string, baseDir: string): boolean {
  const ca = canonicalDirectory(candidate) ?? path.resolve(candidate);
  const cb = canonicalDirectory(baseDir) ?? path.resolve(baseDir);
  const rel = path.relative(cb, ca);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function isLegacyConductorBranch(
  branchName: string | null | undefined,
  landBranch?: string | null,
): boolean {
  if (!branchName) return false;
  if (!branchName.startsWith("conductor/")) return false;
  if (branchName.startsWith("conductor/task-")) return false;
  if (LAND_BRANCH_PATTERN.test(branchName)) return false;
  if (landBranch && branchName === landBranch) return false;
  return true;
}

function selectLandWorktreeFromList(
  repoRoot: string,
  entries: GitWorktreeEntry[],
  options?: { worktreesBaseDir?: string; preferredPath?: string | null; checkExists?: (p: string) => boolean },
): GitWorktreeEntry | null {
  const existsFn = options?.checkExists ?? fs.existsSync;
  const linked = entries.filter((entry) => !sameDirPath(entry.worktreePath, repoRoot));
  if (linked.length === 0) return null;

  const isLive = (entry: GitWorktreeEntry): boolean =>
    !entry.prunable && existsFn(entry.worktreePath);

  if (options?.preferredPath) {
    const preferred = linked.find(
      (entry) => sameDirPath(entry.worktreePath, options.preferredPath!) && isLive(entry),
    );
    if (preferred) return preferred;
  }

  const byBranchLive = linked.find(
    (entry) => Boolean(entry.branch && LAND_BRANCH_PATTERN.test(entry.branch)) && isLive(entry),
  );
  if (byBranchLive) return byBranchLive;

  const byDirLive = linked.find((entry) => {
    const baseName = path.basename(entry.worktreePath);
    if (!LAND_WORKTREE_DIR_PATTERN.test(baseName)) return false;
    if (options?.worktreesBaseDir && !isWithinDirectory(entry.worktreePath, options.worktreesBaseDir)) {
      return false;
    }
    return isLive(entry);
  });
  if (byDirLive) return byDirLive;

  const byBranchAny = linked.find((entry) =>
    Boolean(entry.branch && LAND_BRANCH_PATTERN.test(entry.branch)),
  );
  if (byBranchAny) return byBranchAny;

  const byDirAny = linked.find((entry) => {
    const baseName = path.basename(entry.worktreePath);
    if (!LAND_WORKTREE_DIR_PATTERN.test(baseName)) return false;
    if (options?.worktreesBaseDir && !isWithinDirectory(entry.worktreePath, options.worktreesBaseDir)) {
      return false;
    }
    return true;
  });
  return byDirAny ?? null;
}

export function findLandWorktree(
  repoRoot: string,
  options?: { worktreesBaseDir?: string; preferredPath?: string | null },
): GitWorktreeEntry | null {
  const entries = listGitWorktrees(repoRoot);
  return selectLandWorktreeFromList(repoRoot, entries, options);
}

function getGitCommonDir(dir: string): string | null {
  const res = runGit(dir, ["rev-parse", "--git-common-dir"], 5_000);
  if (!res.ok || !res.stdout.trim()) return null;
  const raw = res.stdout.trim();
  const abs = path.isAbsolute(raw) ? raw : path.resolve(dir, raw);
  return canonicalDirectory(abs) ?? abs;
}

function pickLandWorktreePath(
  repoRoot: string,
  worktreesBaseDir: string,
  projectName?: string,
): string {
  const projectSlug = slugifyForBranch(projectName || path.basename(repoRoot), "project");
  const projectDir = path.join(worktreesBaseDir, projectSlug);
  fs.mkdirSync(projectDir, { recursive: true });
  const base = path.join(projectDir, "land");
  if (!fs.existsSync(base)) {
    return base;
  }
  const repoCommonDir = getGitCommonDir(repoRoot);
  const existingCommonDir = getGitCommonDir(base);
  if (repoCommonDir && existingCommonDir && sameDirPath(repoCommonDir, existingCommonDir)) {
    return base;
  }
  const canonicalRepo = canonicalDirectory(repoRoot) ?? path.resolve(repoRoot);
  const shortHash = crypto.createHash("sha256").update(canonicalRepo).digest("hex").slice(0, 8);
  return path.join(projectDir, `land-${shortHash}`);
}

function pickLandBranchName(repoRoot: string, worktrees?: GitWorktreeEntry[]): string {
  const entries = worktrees ?? listGitWorktrees(repoRoot);
  const checkedOut = new Set<string>();
  for (const entry of entries) {
    if (entry.branch && !entry.prunable) {
      checkedOut.add(entry.branch);
    }
  }
  if (!checkedOut.has(DEFAULT_LAND_BRANCH)) {
    return DEFAULT_LAND_BRANCH;
  }
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${DEFAULT_LAND_BRANCH}-${i}`;
    if (!checkedOut.has(candidate)) {
      return candidate;
    }
  }
  return `${DEFAULT_LAND_BRANCH}-${Date.now().toString(36)}`;
}

export function resolveDefaultBranch(repoRoot: string): string | null {
  const remotes = getGitRemotes(repoRoot);
  if (remotes.length > 0) {
    const preferredRemote = remotes.includes("origin") ? "origin" : remotes[0]!;
    const remoteDefault = resolveRemoteHeadBranch(repoRoot, preferredRemote);
    if (remoteDefault) {
      return remoteDefault;
    }
  }
  if (branchExists(repoRoot, "main")) return "main";
  if (branchExists(repoRoot, "master")) return "master";
  const current = getCurrentBranch(repoRoot);
  if (current && isProtectedDefaultBranch(repoRoot, current)) {
    return current;
  }
  return null;
}

export interface BranchUpstreamSnapshot {
  remote: string;
  upstreamBranch: string;
  remoteRefFull: string;
  commitBeforeFetch: string | null;
}

export type BranchResetSafetyReason =
  | "empty"
  | "merged_ancestor"
  | "merged_incorporated"
  | "remote_gone"
  | "unmerged_commits"
  | "branch_missing";

export interface BranchResetSafetyResult {
  safeToReset: boolean;
  reason: BranchResetSafetyReason;
  branchHead: string | null;
  matchedDefaultTarget: "local" | "remote" | null;
}

function captureBranchUpstreamSnapshot(
  repoRoot: string,
  branchName: string,
): BranchUpstreamSnapshot | null {
  const remoteRes = runGit(repoRoot, ["config", "--get", `branch.${branchName}.remote`], 5_000);
  const remote = remoteRes.ok ? remoteRes.stdout.trim() : "";
  if (!remote || remote === ".") return null;

  const mergeRes = runGit(repoRoot, ["config", "--get", `branch.${branchName}.merge`], 5_000);
  const rawMerge = mergeRes.ok ? mergeRes.stdout.trim() : "";
  const upstreamBranch = rawMerge.startsWith("refs/heads/")
    ? rawMerge.slice("refs/heads/".length).trim()
    : rawMerge;
  if (!upstreamBranch) return null;

  const remoteRefFull = `refs/remotes/${remote}/${upstreamBranch}`;
  const commitBeforeFetch = resolveRefCommit(repoRoot, remoteRefFull);
  return {
    remote,
    upstreamBranch,
    remoteRefFull,
    commitBeforeFetch,
  };
}

function evaluateBranchSafeToReset(
  repoRoot: string,
  branchName: string,
  options: {
    localDefaultCommit: string | null;
    remoteDefaultCommit: string | null;
    upstreamBeforeFetch: BranchUpstreamSnapshot | null;
    fetchSucceeded: boolean;
  },
): BranchResetSafetyResult {
  const branchHead = resolveRefCommit(repoRoot, `refs/heads/${branchName}`);
  if (!branchHead) {
    return {
      safeToReset: true,
      reason: "branch_missing",
      branchHead: null,
      matchedDefaultTarget: null,
    };
  }

  const { localDefaultCommit, remoteDefaultCommit, upstreamBeforeFetch, fetchSucceeded } = options;

  // 1. Exact equality (no commits ahead of default branch)
  if (remoteDefaultCommit && branchHead === remoteDefaultCommit) {
    return {
      safeToReset: true,
      reason: "empty",
      branchHead,
      matchedDefaultTarget: "remote",
    };
  }
  if (localDefaultCommit && branchHead === localDefaultCommit) {
    return {
      safeToReset: true,
      reason: "empty",
      branchHead,
      matchedDefaultTarget: "local",
    };
  }

  // 2. Commit ancestry (fast-forward merge or regular merge commit into default branch)
  if (remoteDefaultCommit && isCommitAncestor(repoRoot, branchHead, remoteDefaultCommit)) {
    return {
      safeToReset: true,
      reason: "merged_ancestor",
      branchHead,
      matchedDefaultTarget: "remote",
    };
  }
  if (localDefaultCommit && isCommitAncestor(repoRoot, branchHead, localDefaultCommit)) {
    return {
      safeToReset: true,
      reason: "merged_ancestor",
      branchHead,
      matchedDefaultTarget: "local",
    };
  }

  // 3. Patch/tree incorporation (squash merge, rebase merge, cherry-pick, or identical touched files)
  if (
    remoteDefaultCommit &&
    isBranchIncorporatedIntoTarget(repoRoot, branchHead, remoteDefaultCommit)
  ) {
    return {
      safeToReset: true,
      reason: "merged_incorporated",
      branchHead,
      matchedDefaultTarget: "remote",
    };
  }
  if (
    localDefaultCommit &&
    localDefaultCommit !== remoteDefaultCommit &&
    isBranchIncorporatedIntoTarget(repoRoot, branchHead, localDefaultCommit)
  ) {
    return {
      safeToReset: true,
      reason: "merged_incorporated",
      branchHead,
      matchedDefaultTarget: "local",
    };
  }

  // 4. Remote branch deleted ([gone]) with proof that ZERO unpushed local commits exist
  //    (the local HEAD exactly matched the remote tracking ref right before fetch --prune deleted it).
  if (
    fetchSucceeded &&
    upstreamBeforeFetch &&
    upstreamBeforeFetch.commitBeforeFetch &&
    upstreamBeforeFetch.commitBeforeFetch === branchHead
  ) {
    const commitAfterFetch = resolveRefCommit(repoRoot, upstreamBeforeFetch.remoteRefFull);
    if (!commitAfterFetch) {
      return {
        safeToReset: true,
        reason: "remote_gone",
        branchHead,
        matchedDefaultTarget: remoteDefaultCommit
          ? "remote"
          : localDefaultCommit
            ? "local"
            : null,
      };
    }
  }

  return {
    safeToReset: false,
    reason: "unmerged_commits",
    branchHead,
    matchedDefaultTarget: null,
  };
}

function fetchRemoteForSync(
  repoRoot: string,
  remote: string,
  upstreamDefaultBranch: string,
  fetchTimeoutMs: number,
  prune: boolean,
): ExecResult {
  const remoteRefFull = `refs/remotes/${remote}/${upstreamDefaultBranch}`;
  if (prune) {
    const pruneRes = runGit(repoRoot, ["fetch", "--no-tags", "--prune", remote], fetchTimeoutMs);
    if (!pruneRes.ok) {
      return pruneRes;
    }
    if (resolveRefCommit(repoRoot, remoteRefFull)) {
      return pruneRes;
    }
  }
  return runGit(
    repoRoot,
    ["fetch", "--no-tags", remote, `+refs/heads/${upstreamDefaultBranch}:${remoteRefFull}`],
    fetchTimeoutMs,
  );
}

export const DEFAULT_BRANCH_SYNC_FETCH_TIMEOUT_MS = 4_000;

function getGitRemotes(repoRoot: string): string[] {
  const res = runGit(repoRoot, ["remote"], 5_000);
  if (!res.ok || !res.stdout.trim()) return [];
  return res.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function resolveSyncRemote(repoRoot: string, currentBranch: string, remotes: string[]): string {
  const configured = runGit(repoRoot, ["config", "--get", `branch.${currentBranch}.remote`], 5_000);
  const configuredRemote = configured.ok ? configured.stdout.trim() : "";
  if (configuredRemote && remotes.includes(configuredRemote)) {
    return configuredRemote;
  }
  if (remotes.includes("origin")) {
    return "origin";
  }
  return remotes[0]!;
}

function resolveRemoteHeadBranch(repoRoot: string, remote: string): string | null {
  const primary = runGit(
    repoRoot,
    ["symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`],
    5_000,
  );
  if (primary.ok) {
    const ref = primary.stdout.trim();
    const prefix = `${remote}/`;
    const name = ref.startsWith(prefix) ? ref.slice(prefix.length) : ref;
    if (name) return name;
  }
  if (remote !== "origin") {
    const fallback = runGit(
      repoRoot,
      ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
      5_000,
    );
    if (fallback.ok) {
      const ref = fallback.stdout.trim();
      const name = ref.startsWith("origin/") ? ref.slice("origin/".length) : ref;
      if (name) return name;
    }
  }
  return null;
}

function isDefaultBranchForSync(
  repoRoot: string,
  remote: string,
  currentBranch: string,
): boolean {
  const remoteDefault = resolveRemoteHeadBranch(repoRoot, remote);
  if (remoteDefault) {
    return currentBranch === remoteDefault;
  }
  return currentBranch === "main" || currentBranch === "master";
}

function resolveUpstreamBranchName(repoRoot: string, currentBranch: string): string {
  const mergeConfig = runGit(
    repoRoot,
    ["config", "--get", `branch.${currentBranch}.merge`],
    5_000,
  );
  if (mergeConfig.ok) {
    const raw = mergeConfig.stdout.trim();
    if (raw.startsWith("refs/heads/")) {
      const stripped = raw.slice("refs/heads/".length).trim();
      if (stripped) return stripped;
    } else if (raw) {
      return raw;
    }
  }
  return currentBranch;
}

/**
 * Safely fast-forwards the parent repository's default branch from its remote
 * right before creating a task worktree. Only mutates HEAD when ALL conditions hold:
 * 1. A remote exists and `git fetch` completes within a short timeout.
 * 2. The currently checked-out branch is the default branch (`origin/HEAD` or `main` / `master`).
 * 3. The parent working tree is completely clean with no in-progress git operation.
 * 4. `git merge --ff-only` can advance cleanly without diverging commits.
 *
 * Never throws and never blocks worktree creation on offline/error/skip conditions.
 */
export function syncDefaultBranchBeforeWorktree(
  repoRoot: string,
  options?: {
    fetchTimeoutMs?: number;
    prefetchedRemote?: {
      remote: string;
      upstreamBranch: string;
      fetchRes: ExecResult;
    };
  },
): DefaultBranchSyncResult {
  const syncedAt = new Date().toISOString();
  const beforeCommit = getHeadCommit(repoRoot);
  const currentBranch = getCurrentBranch(repoRoot);

  if (!currentBranch) {
    return {
      status: "skipped",
      reason: "detached_head",
      branch: null,
      remote: null,
      remoteRef: null,
      beforeCommit,
      afterCommit: beforeCommit,
      syncedAt,
    };
  }

  const remotes = getGitRemotes(repoRoot);
  if (remotes.length === 0) {
    return {
      status: "skipped",
      reason: "no_remote",
      branch: currentBranch,
      remote: null,
      remoteRef: null,
      beforeCommit,
      afterCommit: beforeCommit,
      syncedAt,
    };
  }

  const remote = resolveSyncRemote(repoRoot, currentBranch, remotes);
  if (!isDefaultBranchForSync(repoRoot, remote, currentBranch)) {
    return {
      status: "skipped",
      reason: "not_default_branch",
      branch: currentBranch,
      remote,
      remoteRef: null,
      beforeCommit,
      afterCommit: beforeCommit,
      syncedAt,
    };
  }

  const inProgress = isRepoInProgressOperation(repoRoot);
  if (inProgress) {
    return {
      status: "skipped",
      reason: "operation_in_progress",
      branch: currentBranch,
      remote,
      remoteRef: null,
      beforeCommit,
      afterCommit: beforeCommit,
      detail: inProgress,
      syncedAt,
    };
  }

  const dirty = getParentDirtyEntries(repoRoot);
  if (!dirty.ok || dirty.entries.length > 0) {
    return {
      status: "skipped",
      reason: "dirty_working_tree",
      branch: currentBranch,
      remote,
      remoteRef: null,
      beforeCommit,
      afterCommit: beforeCommit,
      detail: dirty.ok
        ? `${dirty.entries.length} uncommitted change(s)`
        : dirty.error ?? "git status failed",
      syncedAt,
    };
  }

  const upstreamBranch = resolveUpstreamBranchName(repoRoot, currentBranch);
  const remoteRefShort = `${remote}/${upstreamBranch}`;
  const remoteRefFull = `refs/remotes/${remote}/${upstreamBranch}`;
  const fetchTimeoutMs = Math.max(
    100,
    options?.fetchTimeoutMs ?? DEFAULT_BRANCH_SYNC_FETCH_TIMEOUT_MS,
  );

  const canReusePrefetch =
    options?.prefetchedRemote &&
    options.prefetchedRemote.remote === remote &&
    options.prefetchedRemote.upstreamBranch === upstreamBranch;
  const fetchRes = canReusePrefetch
    ? options!.prefetchedRemote!.fetchRes
    : runGit(
        repoRoot,
        [
          "fetch",
          "--no-tags",
          remote,
          `+refs/heads/${upstreamBranch}:${remoteRefFull}`,
        ],
        fetchTimeoutMs,
      );
  if (!fetchRes.ok) {
    return {
      status: "skipped",
      reason: fetchRes.timedOut ? "fetch_timeout" : "fetch_failed",
      branch: currentBranch,
      remote,
      remoteRef: remoteRefShort,
      beforeCommit,
      afterCommit: beforeCommit,
      detail:
        fetchRes.stderr ||
        (fetchRes.timedOut ? `git fetch timed out after ${fetchTimeoutMs}ms` : "git fetch failed"),
      syncedAt,
    };
  }

  const remoteHead = resolveRefCommit(repoRoot, remoteRefFull);
  if (!remoteHead) {
    return {
      status: "skipped",
      reason: "remote_ref_missing",
      branch: currentBranch,
      remote,
      remoteRef: remoteRefShort,
      beforeCommit,
      afterCommit: beforeCommit,
      syncedAt,
    };
  }

  if (beforeCommit && remoteHead === beforeCommit) {
    return {
      status: "up_to_date",
      reason: "already_up_to_date",
      branch: currentBranch,
      remote,
      remoteRef: remoteRefShort,
      beforeCommit,
      afterCommit: beforeCommit,
      syncedAt,
    };
  }

  if (beforeCommit && isCommitAncestor(repoRoot, remoteHead, beforeCommit)) {
    return {
      status: "skipped",
      reason: "local_ahead",
      branch: currentBranch,
      remote,
      remoteRef: remoteRefShort,
      beforeCommit,
      afterCommit: beforeCommit,
      syncedAt,
    };
  }

  if (!beforeCommit || !isCommitAncestor(repoRoot, beforeCommit, remoteHead)) {
    return {
      status: "skipped",
      reason: "diverged",
      branch: currentBranch,
      remote,
      remoteRef: remoteRefShort,
      beforeCommit,
      afterCommit: beforeCommit,
      syncedAt,
    };
  }

  const mergeRes = runGit(repoRoot, ["merge", "--ff-only", "--quiet", remoteRefFull], 10_000);
  if (!mergeRes.ok) {
    return {
      status: "skipped",
      reason: "ff_merge_failed",
      branch: currentBranch,
      remote,
      remoteRef: remoteRefShort,
      beforeCommit,
      afterCommit: getHeadCommit(repoRoot) ?? beforeCommit,
      detail: mergeRes.stderr || "git merge --ff-only failed",
      syncedAt,
    };
  }

  const afterCommit = getHeadCommit(repoRoot) ?? remoteHead;
  return {
    status: "updated",
    reason: "fast_forwarded",
    branch: currentBranch,
    remote,
    remoteRef: remoteRefShort,
    beforeCommit,
    afterCommit,
    syncedAt,
  };
}

export interface CreateWorktreeResult {
  created: boolean;
  reason?: "not_git_repo" | "no_commits" | "worktree_add_failed" | "permission_denied";
  error?: string;
  cwd: string;
  repoRoot?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  parentBranch?: string | null;
  baseBranch?: string | null;
  baseCommit?: string;
  landWorktreePath?: string | null;
  landBranch?: string | null;
  landWorktreeAction?: "created" | "reset" | "reused";
  landWorktreeReason?: string;
  defaultBranchSync?: DefaultBranchSyncResult;
}

interface PrepareLandWorktreeResult {
  ok: boolean;
  permissionDenied?: boolean;
  error?: string;
  landWorktreePath?: string;
  landBranch?: string;
  landHead?: string;
  action?: "created" | "reset" | "reused";
  reason?: string;
  parentBranch: string | null;
  defaultBranchSync?: DefaultBranchSyncResult;
}

function unsetBranchUpstreamIfConfigured(dir: string, branchName: string): void {
  const hasRemote = runGit(dir, ["config", "--get", `branch.${branchName}.remote`], 5_000);
  if (hasRemote.ok && hasRemote.stdout.trim()) {
    runGit(dir, ["branch", "--unset-upstream", branchName], 5_000);
  }
}

/**
 * Prepares Layer 2 (the dedicated `land` integration worktree & branch) for a new
 * `feature-branch` task in the 3-layer worktree model:
 *
 * - Layer 1 (parent repo): stays on default branch (`main`/`master`); never switched via `checkout -b`.
 *   If a legacy parent repo is sitting cleanly on an already-merged `conductor/*` branch, safely
 *   returns parent to the default branch before syncing.
 * - Layer 2 (`land` worktree): reset to the ff-synced default branch ONLY when it is clean, has no
 *   in-progress git op, has no unmerged commits (empty / merged / safely remote `[gone]`), and no
 *   other tasks are active; otherwise reused so sequential/parallel tasks stack cleanly.
 */
function prepareLandWorktreeForNewTask(options: {
  repoRoot: string;
  projectName?: string;
  worktreesBaseDir: string;
  hasActiveTasks?: boolean;
  syncFetchTimeoutMs?: number;
}): PrepareLandWorktreeResult {
  const { repoRoot, projectName, worktreesBaseDir, hasActiveTasks = false } = options;
  const syncedAt = new Date().toISOString();
  const fetchTimeoutMs = Math.max(
    100,
    options.syncFetchTimeoutMs ?? DEFAULT_BRANCH_SYNC_FETCH_TIMEOUT_MS,
  );

  const defaultBranch = resolveDefaultBranch(repoRoot);
  let parentBranch = getCurrentBranch(repoRoot);
  let worktrees = listGitWorktrees(repoRoot);
  let existingLandWt = findLandWorktree(repoRoot, { worktreesBaseDir });

  // Prune stale/deleted land worktree registration if its directory is gone
  if (existingLandWt && (existingLandWt.prunable || !fs.existsSync(existingLandWt.worktreePath))) {
    runGit(repoRoot, ["worktree", "prune"], 10_000);
    worktrees = listGitWorktrees(repoRoot);
    existingLandWt = null;
  }

  const checkedOutElsewhere = new Set<string>();
  for (const wt of worktrees) {
    if (!wt.prunable && wt.branch) {
      checkedOutElsewhere.add(wt.branch);
    }
  }

  const existingLandBranch =
    existingLandWt?.branch ??
    (branchExists(repoRoot, DEFAULT_LAND_BRANCH) && !checkedOutElsewhere.has(DEFAULT_LAND_BRANCH)
      ? DEFAULT_LAND_BRANCH
      : null);

  // Guard 1: If other tasks are actively running/landing and a usable land worktree exists,
  // reuse it directly without resetting or mutating the default branch.
  if (
    hasActiveTasks &&
    existingLandWt &&
    existingLandWt.branch &&
    !isProtectedDefaultBranch(repoRoot, existingLandWt.branch)
  ) {
    const landHead = getHeadCommit(existingLandWt.worktreePath) ?? existingLandWt.head;
    if (landHead) {
      return {
        ok: true,
        landWorktreePath: existingLandWt.worktreePath,
        landBranch: existingLandWt.branch,
        landHead,
        action: "reused",
        reason: "active_tasks_running",
        parentBranch,
        defaultBranchSync: {
          status: "skipped",
          reason: "active_tasks_running",
          branch: parentBranch,
          remote: null,
          remoteRef: null,
          beforeCommit: landHead,
          afterCommit: landHead,
          detail: `Reusing ${existingLandWt.branch} while another task is active`,
          syncedAt,
        },
      };
    }
  }

  // Guard 2: If existing land worktree has an in-progress operation or uncommitted changes,
  // NEVER force-reset or force-checkout; reuse it as-is.
  if (existingLandWt) {
    const landHead = getHeadCommit(existingLandWt.worktreePath) ?? existingLandWt.head;
    const landOp = isRepoInProgressOperation(existingLandWt.worktreePath);
    if (landOp && landHead) {
      return {
        ok: true,
        landWorktreePath: existingLandWt.worktreePath,
        landBranch: existingLandWt.branch ?? DEFAULT_LAND_BRANCH,
        landHead,
        action: "reused",
        reason: "land_operation_in_progress",
        parentBranch,
        defaultBranchSync: {
          status: "skipped",
          reason: "land_operation_in_progress",
          branch: existingLandWt.branch ?? parentBranch,
          remote: null,
          remoteRef: null,
          beforeCommit: landHead,
          afterCommit: landHead,
          detail: landOp,
          syncedAt,
        },
      };
    }

    const landDirty = getParentDirtyEntries(existingLandWt.worktreePath);
    if ((!landDirty.ok || landDirty.entries.length > 0) && landHead) {
      return {
        ok: true,
        landWorktreePath: existingLandWt.worktreePath,
        landBranch: existingLandWt.branch ?? DEFAULT_LAND_BRANCH,
        landHead,
        action: "reused",
        reason: "land_dirty",
        parentBranch,
        defaultBranchSync: {
          status: "skipped",
          reason: "land_dirty",
          branch: existingLandWt.branch ?? parentBranch,
          remote: null,
          remoteRef: null,
          beforeCommit: landHead,
          afterCommit: landHead,
          detail: landDirty.ok
            ? `${landDirty.entries.length} uncommitted change(s) in land worktree`
            : landDirty.error ?? "git status failed",
          syncedAt,
        },
      };
    }
  }

  // Capture upstream tracking refs BEFORE fetch --prune so we can safely distinguish
  // zero-unpushed-commit `[gone]` from local unpushed commits added after a remote deletion.
  const landUpstreamBeforeFetch = existingLandBranch
    ? captureBranchUpstreamSnapshot(repoRoot, existingLandBranch)
    : null;
  const legacyParentCandidate =
    parentBranch &&
    defaultBranch &&
    parentBranch !== defaultBranch &&
    isLegacyConductorBranch(parentBranch, existingLandBranch) &&
    branchExists(repoRoot, defaultBranch);
  const parentUpstreamBeforeFetch =
    legacyParentCandidate && parentBranch
      ? captureBranchUpstreamSnapshot(repoRoot, parentBranch)
      : null;

  // Fetch remote (with --prune when checking existing land or legacy parent branch)
  const remotes = getGitRemotes(repoRoot);
  let prefetchedRemote:
    | { remote: string; upstreamBranch: string; fetchRes: ExecResult }
    | undefined;
  let remoteDefaultCommit: string | null = null;
  let fetchSucceeded = false;

  const shouldPrefetch =
    remotes.length > 0 &&
    Boolean(defaultBranch) &&
    (Boolean(existingLandBranch) || Boolean(legacyParentCandidate));

  if (shouldPrefetch && defaultBranch) {
    const syncRemote = resolveSyncRemote(repoRoot, defaultBranch, remotes);
    const upstreamDefault = resolveUpstreamBranchName(repoRoot, defaultBranch);
    const fetchRes = fetchRemoteForSync(
      repoRoot,
      syncRemote,
      upstreamDefault,
      fetchTimeoutMs,
      true,
    );
    prefetchedRemote = { remote: syncRemote, upstreamBranch: upstreamDefault, fetchRes };
    fetchSucceeded = fetchRes.ok;
    if (fetchRes.ok) {
      remoteDefaultCommit = resolveRefCommit(
        repoRoot,
        `refs/remotes/${syncRemote}/${upstreamDefault}`,
      );
    }
  }

  // Legacy migration: if parent repo was left on an old `conductor/*` branch from the
  // pre-3-layer model, AND parent is completely clean with no in-progress op, AND that
  // branch has NO unmerged work relative to defaultBranch / remoteDefaultCommit, safely
  // switch parent back to defaultBranch so Layer 1 returns to main cleanly.
  if (legacyParentCandidate && parentBranch && defaultBranch) {
    const parentOp = isRepoInProgressOperation(repoRoot);
    const parentDirty = getParentDirtyEntries(repoRoot);
    if (!parentOp && parentDirty.ok && parentDirty.entries.length === 0) {
      const localDefaultCommit = resolveRefCommit(repoRoot, `refs/heads/${defaultBranch}`);
      const parentSafety = evaluateBranchSafeToReset(repoRoot, parentBranch, {
        localDefaultCommit,
        remoteDefaultCommit,
        upstreamBeforeFetch: parentUpstreamBeforeFetch,
        fetchSucceeded,
      });
      if (parentSafety.safeToReset) {
        const checkoutRes = runGit(repoRoot, ["checkout", "--quiet", defaultBranch], 10_000);
        if (checkoutRes.ok) {
          parentBranch = defaultBranch;
          worktrees = listGitWorktrees(repoRoot);
        }
      }
    }
  }

  // Case 1: An existing land worktree or land branch already exists
  if (existingLandWt || existingLandBranch) {
    const localDefaultCommit =
      defaultBranch && branchExists(repoRoot, defaultBranch)
        ? resolveRefCommit(repoRoot, `refs/heads/${defaultBranch}`)
        : getHeadCommit(repoRoot);

    // Also respect hasActiveTasks when only the branch existed (no worktree dir yet)
    const landSafety: BranchResetSafetyResult = hasActiveTasks
      ? {
          safeToReset: false,
          reason: "unmerged_commits",
          branchHead: existingLandBranch
            ? resolveRefCommit(repoRoot, `refs/heads/${existingLandBranch}`)
            : null,
          matchedDefaultTarget: null,
        }
      : existingLandBranch
        ? evaluateBranchSafeToReset(repoRoot, existingLandBranch, {
            localDefaultCommit,
            remoteDefaultCommit,
            upstreamBeforeFetch: landUpstreamBeforeFetch,
            fetchSucceeded,
          })
        : {
            safeToReset: true,
            reason: "branch_missing",
            branchHead: null,
            matchedDefaultTarget: null,
          };

    // Subcase 1A: Unmerged work remains (or active tasks) -> keep existing land branch & stack!
    if (!landSafety.safeToReset && existingLandBranch) {
      let landPath = existingLandWt?.worktreePath;
      if (!landPath) {
        const targetPath = pickLandWorktreePath(repoRoot, worktreesBaseDir, projectName);
        const reattachRes = runGit(repoRoot, ["worktree", "add", targetPath, existingLandBranch]);
        if (!reattachRes.ok) {
          return {
            ok: false,
            permissionDenied: isPermissionDeniedError(reattachRes),
            error: reattachRes.stderr || "Land 用 Worktree の復元に失敗しました。",
            parentBranch,
          };
        }
        landPath = canonicalDirectory(targetPath) ?? targetPath;
      }
      const landHead = getHeadCommit(landPath) ?? landSafety.branchHead;
      if (!landHead) {
        return {
          ok: false,
          error: "Land 用 Worktree の HEAD コミットを取得できませんでした。",
          parentBranch,
        };
      }
      return {
        ok: true,
        landWorktreePath: landPath,
        landBranch: existingLandBranch,
        landHead,
        action: "reused",
        reason: hasActiveTasks ? "active_tasks_running" : "unmerged_commits",
        parentBranch,
        defaultBranchSync: {
          status: "skipped",
          reason: hasActiveTasks ? "active_tasks_running" : "land_has_unmerged_changes",
          branch: defaultBranch ?? parentBranch,
          remote: prefetchedRemote?.remote ?? null,
          remoteRef: prefetchedRemote
            ? `${prefetchedRemote.remote}/${prefetchedRemote.upstreamBranch}`
            : null,
          beforeCommit: landHead,
          afterCommit: landHead,
          detail: hasActiveTasks
            ? `Reusing ${existingLandBranch} while another task is active`
            : `Preserving unmerged changes on ${existingLandBranch}`,
          syncedAt,
        },
      };
    }

    // Subcase 1B: Safe to reset! Sync Layer 1 default branch (ff-only), then reset Layer 2 land.
    const defaultBranchSync = syncDefaultBranchBeforeWorktree(repoRoot, {
      fetchTimeoutMs,
      prefetchedRemote,
    });
    parentBranch = getCurrentBranch(repoRoot);

    const updatedLocalDefault =
      defaultBranch && branchExists(repoRoot, defaultBranch)
        ? resolveRefCommit(repoRoot, `refs/heads/${defaultBranch}`)
        : getHeadCommit(repoRoot);

    // If land was merged into remoteDefaultCommit but local default branch could not ff-only
    // (e.g. parent repo had dirty WIP), advance land to remoteDefaultCommit rather than regressing
    // backward to the older local default commit.
    const resetTargetCommit =
      landSafety.matchedDefaultTarget === "remote" &&
      remoteDefaultCommit &&
      (!updatedLocalDefault || !isCommitAncestor(repoRoot, remoteDefaultCommit, updatedLocalDefault))
        ? remoteDefaultCommit
        : (updatedLocalDefault ?? getHeadCommit(repoRoot));

    if (!resetTargetCommit) {
      return {
        ok: false,
        error: "Land 用ブランチのリセット先コミットを解決できませんでした。",
        parentBranch,
        defaultBranchSync,
      };
    }

    const targetLandBranch =
      existingLandBranch && LAND_BRANCH_PATTERN.test(existingLandBranch)
        ? existingLandBranch
        : pickLandBranchName(repoRoot, worktrees);

    if (existingLandWt) {
      const needsBranchSwitch = existingLandWt.branch !== targetLandBranch;
      const currentLandHead = getHeadCommit(existingLandWt.worktreePath) ?? existingLandWt.head;
      if (needsBranchSwitch) {
        const swRes = runGit(existingLandWt.worktreePath, [
          "checkout",
          "--quiet",
          "-B",
          targetLandBranch,
          resetTargetCommit,
        ]);
        if (!swRes.ok) {
          return {
            ok: false,
            permissionDenied: isPermissionDeniedError(swRes),
            error: swRes.stderr || `Land 用ブランチ ${targetLandBranch} の切り替えに失敗しました。`,
            parentBranch,
            defaultBranchSync,
          };
        }
      } else if (currentLandHead !== resetTargetCommit) {
        const resetRes = runGit(existingLandWt.worktreePath, [
          "reset",
          "--hard",
          "--quiet",
          resetTargetCommit,
        ]);
        if (!resetRes.ok) {
          return {
            ok: false,
            permissionDenied: isPermissionDeniedError(resetRes),
            error: resetRes.stderr || `Land 用ブランチ ${targetLandBranch} のリセットに失敗しました。`,
            parentBranch,
            defaultBranchSync,
          };
        }
      }
      unsetBranchUpstreamIfConfigured(existingLandWt.worktreePath, targetLandBranch);

      return {
        ok: true,
        landWorktreePath: existingLandWt.worktreePath,
        landBranch: targetLandBranch,
        landHead: getHeadCommit(existingLandWt.worktreePath) ?? resetTargetCommit,
        action: "reset",
        reason: landSafety.reason,
        parentBranch,
        defaultBranchSync,
      };
    }

    // Only branch existed (no worktree dir on disk) -> create land worktree at resetTargetCommit
    const landPath = pickLandWorktreePath(repoRoot, worktreesBaseDir, projectName);
    const addRes = runGit(repoRoot, [
      "worktree",
      "add",
      "-B",
      targetLandBranch,
      landPath,
      resetTargetCommit,
    ]);
    if (!addRes.ok) {
      return {
        ok: false,
        permissionDenied: isPermissionDeniedError(addRes),
        error: addRes.stderr || "Land 用 Worktree の作成に失敗しました。",
        parentBranch,
        defaultBranchSync,
      };
    }
    const canonicalLand = canonicalDirectory(landPath) ?? landPath;
    unsetBranchUpstreamIfConfigured(canonicalLand, targetLandBranch);

    return {
      ok: true,
      landWorktreePath: canonicalLand,
      landBranch: targetLandBranch,
      landHead: getHeadCommit(canonicalLand) ?? resetTargetCommit,
      action: "reset",
      reason: landSafety.reason,
      parentBranch,
      defaultBranchSync,
    };
  }

  // Case 2: First time creating Layer 2 land worktree for this repository
  const defaultBranchSync = syncDefaultBranchBeforeWorktree(repoRoot, {
    fetchTimeoutMs,
    prefetchedRemote,
  });
  parentBranch = getCurrentBranch(repoRoot);
  const initialCommit = getHeadCommit(repoRoot);
  if (!initialCommit) {
    return {
      ok: false,
      error: "親リポジトリに HEAD コミットがありません。",
      parentBranch,
      defaultBranchSync,
    };
  }

  const landBranchName = pickLandBranchName(repoRoot, worktrees);
  const landPath = pickLandWorktreePath(repoRoot, worktreesBaseDir, projectName);
  const addLandRes = runGit(repoRoot, [
    "worktree",
    "add",
    "-B",
    landBranchName,
    landPath,
    initialCommit,
  ]);
  if (!addLandRes.ok) {
    return {
      ok: false,
      permissionDenied: isPermissionDeniedError(addLandRes),
      error: addLandRes.stderr || "Land 用 Worktree の作成に失敗しました。",
      parentBranch,
      defaultBranchSync,
    };
  }
  const canonicalLand = canonicalDirectory(landPath) ?? landPath;

  return {
    ok: true,
    landWorktreePath: canonicalLand,
    landBranch: landBranchName,
    landHead: getHeadCommit(canonicalLand) ?? initialCommit,
    action: "created",
    reason: "initial_setup",
    parentBranch,
    defaultBranchSync,
  };
}

function ensureLandWorktreeForLand(options: {
  repoRoot: string;
  worktreePath?: string | null;
  worktreesBaseDir?: string | null;
  preferredLandWorktreePath?: string | null;
  projectName?: string;
}): {
  ok: boolean;
  permissionDenied?: boolean;
  error?: string;
  landWorktreePath?: string;
  landBranch?: string;
  landHead?: string;
} {
  const { repoRoot, worktreePath, worktreesBaseDir, preferredLandWorktreePath, projectName } =
    options;
  const inferredBaseDir =
    worktreesBaseDir ||
    (worktreePath ? path.dirname(path.dirname(worktreePath)) : null);

  let existing = findLandWorktree(repoRoot, {
    worktreesBaseDir: inferredBaseDir ?? undefined,
    preferredPath: preferredLandWorktreePath,
  });
  if (existing && (existing.prunable || !fs.existsSync(existing.worktreePath))) {
    runGit(repoRoot, ["worktree", "prune"], 10_000);
    existing = null;
  }

  if (existing) {
    const liveBranch = getCurrentBranch(existing.worktreePath);
    const liveHead = getHeadCommit(existing.worktreePath);
    return {
      ok: true,
      landWorktreePath: existing.worktreePath,
      landBranch: liveBranch ?? undefined,
      landHead: liveHead ?? undefined,
    };
  }

  if (!inferredBaseDir) {
    return {
      ok: false,
      error: "Land 用 Worktree の配置先ディレクトリを特定できませんでした。",
    };
  }

  const worktrees = listGitWorktrees(repoRoot);
  const checkedOut = new Set(
    worktrees.filter((w) => !w.prunable && w.branch).map((w) => w.branch!),
  );
  const landPath = pickLandWorktreePath(repoRoot, inferredBaseDir, projectName);

  // If `conductor/land` branch already exists locally (and isn't checked out elsewhere), attach to it
  if (branchExists(repoRoot, DEFAULT_LAND_BRANCH) && !checkedOut.has(DEFAULT_LAND_BRANCH)) {
    const attachRes = runGit(repoRoot, ["worktree", "add", landPath, DEFAULT_LAND_BRANCH]);
    if (!attachRes.ok) {
      return {
        ok: false,
        permissionDenied: isPermissionDeniedError(attachRes),
        error: attachRes.stderr || "既存の Land 用ブランチの Worktree 復元に失敗しました。",
      };
    }
    const canonicalLand = canonicalDirectory(landPath) ?? landPath;
    return {
      ok: true,
      landWorktreePath: canonicalLand,
      landBranch: DEFAULT_LAND_BRANCH,
      landHead: getHeadCommit(canonicalLand) ?? undefined,
    };
  }

  const parentHead = getHeadCommit(repoRoot);
  if (!parentHead) {
    return {
      ok: false,
      error: "親リポジトリに HEAD コミットがありません。",
    };
  }

  const landBranchName = pickLandBranchName(repoRoot, worktrees);
  const addRes = runGit(repoRoot, [
    "worktree",
    "add",
    "-B",
    landBranchName,
    landPath,
    parentHead,
  ]);
  if (!addRes.ok) {
    return {
      ok: false,
      permissionDenied: isPermissionDeniedError(addRes),
      error: addRes.stderr || "Land 用 Worktree の作成に失敗しました。",
    };
  }
  const canonicalLand = canonicalDirectory(landPath) ?? landPath;
  return {
    ok: true,
    landWorktreePath: canonicalLand,
    landBranch: landBranchName,
    landHead: getHeadCommit(canonicalLand) ?? parentHead,
  };
}

export function getLandTargetInfo(options: {
  parentPath: string | null | undefined;
  mode: IntegrationMode;
  landWorktreePath?: string | null;
}): {
  repoRoot: string | null;
  targetWorktreePath: string | null;
  targetBranch: string | null;
  targetHead: string | null;
} {
  if (!options.parentPath) {
    return { repoRoot: null, targetWorktreePath: null, targetBranch: null, targetHead: null };
  }
  const repoRoot = getRepoRoot(options.parentPath);
  if (!repoRoot) {
    return { repoRoot: null, targetWorktreePath: null, targetBranch: null, targetHead: null };
  }

  if (options.mode === "feature-branch") {
    const landWt = findLandWorktree(repoRoot, { preferredPath: options.landWorktreePath });
    if (landWt && !landWt.prunable && fs.existsSync(landWt.worktreePath)) {
      return {
        repoRoot,
        targetWorktreePath: landWt.worktreePath,
        targetBranch: getCurrentBranch(landWt.worktreePath) ?? landWt.branch,
        targetHead: getHeadCommit(landWt.worktreePath) ?? landWt.head,
      };
    }
    return {
      repoRoot,
      targetWorktreePath: null,
      targetBranch: pickLandBranchName(repoRoot),
      targetHead: getHeadCommit(repoRoot),
    };
  }

  return {
    repoRoot,
    targetWorktreePath: repoRoot,
    targetBranch: getCurrentBranch(repoRoot),
    targetHead: getHeadCommit(repoRoot),
  };
}

export function createTaskWorktree(options: {
  projectPath: string;
  projectName?: string;
  worktreesBaseDir: string;
  taskId: string;
  taskNumber?: number;
  mode?: IntegrationMode;
  hasActiveTasks?: boolean;
  syncFetchTimeoutMs?: number;
  gitDeps?: GitProbeDeps;
}): CreateWorktreeResult {
  const runGitFn = options.gitDeps?.runGit ?? runGit;
  const effectiveMode: IntegrationMode = options.mode ?? "feature-branch";
  const canonicalProject = canonicalDirectory(options.projectPath) ?? options.projectPath;
  const repoProbe = inspectGitRepoRoot(canonicalProject, options.gitDeps);
  if (!repoProbe.ok) {
    if (repoProbe.reason === "permission_denied") {
      return {
        created: false,
        reason: "permission_denied",
        error: formatPermissionDeniedWorktreeMessage(canonicalProject, repoProbe.error),
        cwd: canonicalProject,
      };
    }
    return { created: false, reason: "not_git_repo", cwd: canonicalProject };
  }
  const repoRoot = repoProbe.repoRoot;

  const headRes = runGitFn(repoRoot, ["rev-parse", "--verify", "HEAD"]);
  if (!headRes.ok) {
    if (isPermissionDeniedError(headRes)) {
      return {
        created: false,
        reason: "permission_denied",
        error: formatPermissionDeniedWorktreeMessage(repoRoot, headRes.stderr || headRes.errnoCode),
        cwd: canonicalProject,
        repoRoot,
      };
    }
    return { created: false, reason: "no_commits", cwd: canonicalProject, repoRoot };
  }
  const initialHead = headRes.stdout.trim();
  if (!initialHead) {
    return { created: false, reason: "no_commits", cwd: canonicalProject, repoRoot };
  }

  let defaultBranchSync: DefaultBranchSyncResult | undefined;
  let baseCommit: string;
  let parentBranch: string | null;
  let baseBranch: string | null;
  let landWorktreePath: string | null = null;
  let landBranch: string | null = null;
  let landWorktreeAction: "created" | "reset" | "reused" | undefined;
  let landWorktreeReason: string | undefined;

  if (options.gitDeps) {
    baseCommit = initialHead;
    parentBranch = (() => {
      const res = runGitFn(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
      if (!res.ok) return null;
      const name = res.stdout.trim();
      return name && name !== "HEAD" ? name : null;
    })();
    baseBranch = parentBranch;
  } else if (effectiveMode === "feature-branch") {
    const landPrep = prepareLandWorktreeForNewTask({
      repoRoot,
      projectName: options.projectName,
      worktreesBaseDir: options.worktreesBaseDir,
      hasActiveTasks: options.hasActiveTasks,
      syncFetchTimeoutMs: options.syncFetchTimeoutMs,
    });
    defaultBranchSync = landPrep.defaultBranchSync;
    if (!landPrep.ok || !landPrep.landWorktreePath || !landPrep.landBranch || !landPrep.landHead) {
      if (landPrep.permissionDenied) {
        return {
          created: false,
          reason: "permission_denied",
          error: formatPermissionDeniedWorktreeMessage(repoRoot, landPrep.error),
          cwd: canonicalProject,
          repoRoot,
          defaultBranchSync,
        };
      }
      return {
        created: false,
        reason: "worktree_add_failed",
        error: landPrep.error || "Land 用 Worktree の準備に失敗しました。",
        cwd: canonicalProject,
        repoRoot,
        defaultBranchSync,
      };
    }
    landWorktreePath = landPrep.landWorktreePath;
    landBranch = landPrep.landBranch;
    landWorktreeAction = landPrep.action;
    landWorktreeReason = landPrep.reason;
    baseCommit = landPrep.landHead;
    parentBranch = landPrep.parentBranch;
    baseBranch = parentBranch;
  } else {
    defaultBranchSync = syncDefaultBranchBeforeWorktree(repoRoot, {
      fetchTimeoutMs: options.syncFetchTimeoutMs,
    });
    baseCommit = getHeadCommit(repoRoot) ?? initialHead;
    parentBranch = getCurrentBranch(repoRoot);
    baseBranch = parentBranch;
  }

  const shortId = options.taskId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toLowerCase() || "wt";
  const worktreeBranch = options.gitDeps
    ? `conductor/task-${shortId}`
    : pickUniqueTaskBranch(repoRoot, shortId);
  const projectLabel = options.projectName || path.basename(repoRoot);
  const worktreePath = pickUniqueWorktreePath(options.worktreesBaseDir, projectLabel, shortId);

  const addRes = runGitFn(repoRoot, ["worktree", "add", "-b", worktreeBranch, worktreePath, baseCommit]);
  if (!addRes.ok) {
    if (isPermissionDeniedError(addRes)) {
      return {
        created: false,
        reason: "permission_denied",
        error: formatPermissionDeniedWorktreeMessage(repoRoot, addRes.stderr || addRes.errnoCode),
        cwd: canonicalProject,
        repoRoot,
        defaultBranchSync,
      };
    }
    return {
      created: false,
      reason: "worktree_add_failed",
      error: addRes.stderr || "git worktree add failed",
      cwd: canonicalProject,
      repoRoot,
      defaultBranchSync,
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
    parentBranch,
    baseBranch,
    baseCommit,
    ...(landWorktreePath ? { landWorktreePath } : {}),
    ...(landBranch ? { landBranch } : {}),
    ...(landWorktreeAction ? { landWorktreeAction } : {}),
    ...(landWorktreeReason ? { landWorktreeReason } : {}),
    defaultBranchSync,
  };
}

export function removeTaskWorktree(options: {
  parentPath: string | null | undefined;
  worktreePath: string | null | undefined;
  worktreeBranch?: string | null;
  deleteBranch?: boolean;
  beforeRemove?: () => void;
}): { ok: boolean; error?: string } {
  const { parentPath, worktreePath, worktreeBranch, deleteBranch = true, beforeRemove } = options;
  const repoRoot = parentPath ? getRepoRoot(parentPath) : null;

  if (worktreePath) {
    try {
      beforeRemove?.();
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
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

export function isWorktreePathTracked(worktreePath: string, relativePath: string): boolean {
  const result = runGitRaw(worktreePath, ["--literal-pathspecs", "ls-files", "-z", "--", relativePath]);
  if (!result.ok) throw new Error(result.stderr || "Git の追跡状態を確認できませんでした。");
  return result.stdout.length > 0;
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

const ZERO_PATCH_ID = "0000000000000000000000000000000000000000";

function computeStablePatchIds(repoRoot: string, diffText: string): string[] {
  if (!diffText.trim()) return [];
  const res = runGitRaw(repoRoot, ["patch-id", "--stable"], 15_000, diffText);
  if (!res.ok || !res.stdout.trim()) return [];
  return res.stdout
    .split("\n")
    .map((line) => line.trim().split(/\s+/)[0] ?? "")
    .filter((id) => id.length >= 16 && id !== ZERO_PATCH_ID);
}

/**
 * Purely read-only check for whether a clean task branch commit (`worktreeHead`)
 * is already incorporated into `targetHead` via:
 * 1. Exact commit ancestry (fast-forward or merge commit)
 * 2. Identical full tree (`git diff --quiet targetHead worktreeHead`)
 * 3. Patch-equivalent commits (rebase / cherry-pick via `git cherry`)
 * 4. Every changed file in `mergeBase..worktreeHead` matching `targetHead` identically,
 *    OR the squashed `mergeBase..worktreeHead` patch-id matching a commit in `mergeBase..targetHead`
 *    (GitHub Squash & Merge even after subsequent commits touched the same files).
 */
function isBranchIncorporatedIntoTarget(
  repoRoot: string,
  worktreeHead: string,
  targetHead: string,
  baseCommit?: string | null,
  options?: { skipPatchIdCheck?: boolean },
): boolean {
  if (isCommitAncestor(repoRoot, worktreeHead, targetHead)) {
    return true;
  }

  // Fast path: if targetHead is an ancestor of worktreeHead, targetHead has NO commits
  // beyond the merge-base (so no squash-merge / cherry-pick / rebase could exist on targetHead).
  // Only check exact tree equality (e.g. branch added then reverted its own change).
  if (isCommitAncestor(repoRoot, targetHead, worktreeHead)) {
    return runGit(repoRoot, ["diff", "--quiet", targetHead, worktreeHead]).ok;
  }

  const mergeBaseRes = runGit(repoRoot, ["merge-base", targetHead, worktreeHead]);
  let mergeBase =
    mergeBaseRes.ok && mergeBaseRes.stdout.trim() ? mergeBaseRes.stdout.trim() : null;
  if (!mergeBase && baseCommit && isCommitAncestor(repoRoot, baseCommit, worktreeHead)) {
    mergeBase = baseCommit;
  }
  if (!mergeBase || mergeBase === targetHead) {
    return runGit(repoRoot, ["diff", "--quiet", targetHead, worktreeHead]).ok;
  }

  const changedRes = getChangedFilesBetween(repoRoot, mergeBase, worktreeHead);
  if (!changedRes.ok) {
    return false;
  }
  if (changedRes.files.length === 0) {
    return true;
  }

  if (changedRes.files.length <= 200) {
    // Fast disjoint short-circuit: if targetHead has NOT modified any of the files touched
    // by worktreeHead since mergeBase, none of worktreeHead's changes can be in targetHead.
    if (runGit(repoRoot, ["diff", "--quiet", mergeBase, targetHead, "--", ...changedRes.files]).ok) {
      return false;
    }

    // Exact touched-files match: every file changed by worktreeHead already matches targetHead.
    if (runGit(repoRoot, ["diff", "--quiet", targetHead, worktreeHead, "--", ...changedRes.files]).ok) {
      return true;
    }
  } else if (runGit(repoRoot, ["diff", "--quiet", targetHead, worktreeHead]).ok) {
    return true;
  }

  if (options?.skipPatchIdCheck) {
    return false;
  }

  // Patch-equivalent commits (handles rebase & cherry-pick)
  const cherryRes = runGit(repoRoot, ["cherry", targetHead, worktreeHead]);
  if (cherryRes.ok) {
    const cherryLines = cherryRes.stdout
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (cherryLines.length > 0 && cherryLines.every((l) => l.startsWith("- "))) {
      return true;
    }
  }

  // Fallback: compare squashed patch-id against recent commits on targetHead
  const squashedDiff = runGitRaw(repoRoot, ["diff", mergeBase, worktreeHead], 15_000);
  if (!squashedDiff.ok || !squashedDiff.stdout.trim()) {
    return false;
  }
  const branchPatchIds = computeStablePatchIds(repoRoot, squashedDiff.stdout);
  if (branchPatchIds.length === 0) {
    return false;
  }
  const targetLog = runGitRaw(
    repoRoot,
    ["log", "-n", "100", "-p", "--no-merges", `${mergeBase}..${targetHead}`],
    15_000,
  );
  if (!targetLog.ok || !targetLog.stdout.trim()) {
    return false;
  }
  const targetPatchIdSet = new Set(computeStablePatchIds(repoRoot, targetLog.stdout));
  return branchPatchIds.some((id) => targetPatchIdSet.has(id));
}

function evaluateParentCanLandCleanly(params: {
  repoRoot: string;
  parentHead: string | null;
  parentInProgressOperation: string | null;
  parentDirtyRes: { ok: boolean; entries: ParentDirtyEntry[] };
  worktreePath: string | null | undefined;
  worktreeExists: boolean;
  worktreeDirty: boolean;
  inProgressOperation: string | null;
  baseCommit?: string | null;
}): boolean {
  const {
    repoRoot,
    parentHead,
    parentInProgressOperation,
    parentDirtyRes,
    worktreePath,
    worktreeExists,
    worktreeDirty,
    inProgressOperation,
    baseCommit,
  } = params;

  if (
    parentInProgressOperation ||
    !parentHead ||
    !parentDirtyRes.ok ||
    !worktreeExists ||
    !worktreePath ||
    inProgressOperation
  ) {
    return false;
  }

  if (parentDirtyRes.entries.length === 0) {
    return true;
  }

  const incomingFiles = new Set<string>();
  const committedIncoming = getIncomingChangedFilesBeforeRebase(
    worktreePath,
    parentHead,
    baseCommit,
  );
  if (!committedIncoming.ok) {
    return false;
  }
  for (const f of committedIncoming.files) {
    incomingFiles.add(f);
  }

  if (worktreeDirty) {
    const wtDirty = getParentDirtyEntries(worktreePath);
    if (!wtDirty.ok) {
      return false;
    }
    for (const entry of wtDirty.entries) {
      incomingFiles.add(entry.path);
      if (entry.originalPath) {
        incomingFiles.add(entry.originalPath);
      }
    }
  }

  const caseInsensitive = isRepoCaseInsensitive(repoRoot);
  const { overlappingPaths, unmergedPaths } = findOverlappingParentDirtyPaths(
    parentDirtyRes.entries,
    [...incomingFiles],
    { caseInsensitive },
  );
  return unmergedPaths.length === 0 && overlappingPaths.length === 0;
}

export type WorktreeLandReconcileReason =
  | "merged_into_parent"
  | "merged_into_base"
  | "no_changes"
  | "worktree_removed";

export interface WorktreeLandEvaluation {
  repoRoot: string | null;
  permissionDenied?: boolean;
  permissionError?: string | null;
  worktreeExists: boolean;
  branchExists: boolean;
  worktreeDirty: boolean;
  inProgressOperation: string | null;
  parentDirty: boolean;
  parentInProgressOperation: string | null;
  parentCanLandCleanly: boolean;
  alreadyMerged: boolean;
  noChanges: boolean;
  worktreeMissingAndBranchGone: boolean;
  reason: WorktreeLandReconcileReason | null;
  targetBranch: string | null;
  targetWorktreePath?: string | null;
  commitHash: string | null;
}

/**
 * Inspects a task worktree/branch in a read-only manner to determine whether
 * its changes are already merged/incorporated into the Layer-2 `land` branch,
 * `baseBranch`, or the parent repo's current branch (including fast-forward,
 * merge commit, rebase, cherry-pick, identical tree/files, or squash-merge),
 * whether the worktree has no commit or uncommitted diff at all, whether both
 * worktree directory and branch are already gone, and whether the target
 * repository/worktree is currently clean/ready for a local Land retry.
 */
export function evaluateWorktreeLandState(options: {
  parentPath: string | null | undefined;
  worktreePath: string | null | undefined;
  worktreeBranch: string | null | undefined;
  baseBranch?: string | null;
  baseCommit?: string | null;
  mode?: IntegrationMode;
  landWorktreePath?: string | null;
  skipParentReadinessCheck?: boolean;
  skipPatchIdCheck?: boolean;
}): WorktreeLandEvaluation {
  const emptyResult: WorktreeLandEvaluation = {
    repoRoot: null,
    worktreeExists: false,
    branchExists: false,
    worktreeDirty: false,
    inProgressOperation: null,
    parentDirty: false,
    parentInProgressOperation: null,
    parentCanLandCleanly: false,
    alreadyMerged: false,
    noChanges: false,
    worktreeMissingAndBranchGone: false,
    reason: null,
    targetBranch: null,
    targetWorktreePath: null,
    commitHash: null,
  };

  if (!options.parentPath) {
    return emptyResult;
  }

  const repoProbe = inspectGitRepoRoot(options.parentPath);
  if (!repoProbe.ok) {
    if (repoProbe.reason === "permission_denied") {
      return {
        ...emptyResult,
        permissionDenied: true,
        permissionError: repoProbe.error,
      };
    }
    return emptyResult;
  }
  const repoRoot = repoProbe.repoRoot;

  const worktreeExists = Boolean(options.worktreePath && fs.existsSync(options.worktreePath));
  const hasBranch = Boolean(options.worktreeBranch && branchExists(repoRoot, options.worktreeBranch));
  const parentBranch = getCurrentBranch(repoRoot);
  const parentHead = getHeadCommit(repoRoot);
  const skipParentReadiness = Boolean(options.skipParentReadinessCheck);

  // Discover Layer 2 land worktree (if any) so alreadyMerged checks recognize commits
  // landed into `conductor/land` as well as `main`, and readiness in `feature-branch`
  // mode evaluates the `land` worktree rather than Layer 1 parent repo.
  const landWt = findLandWorktree(repoRoot, { preferredPath: options.landWorktreePath });
  const liveLandWt =
    landWt && !landWt.prunable && fs.existsSync(landWt.worktreePath) ? landWt : null;
  const landWorktreePath = liveLandWt?.worktreePath ?? null;
  const landBranch = liveLandWt
    ? (getCurrentBranch(liveLandWt.worktreePath) ?? liveLandWt.branch)
    : null;
  const landHead = liveLandWt
    ? (getHeadCommit(liveLandWt.worktreePath) ?? liveLandWt.head)
    : null;

  const isThreeLayerTarget = options.mode === "feature-branch";
  const readinessDir = isThreeLayerTarget ? landWorktreePath : repoRoot;
  const readinessHead = isThreeLayerTarget ? (landHead ?? parentHead) : parentHead;
  const defaultTargetBranch = isThreeLayerTarget
    ? (landBranch ?? pickLandBranchName(repoRoot))
    : (parentBranch ?? options.baseBranch ?? null);
  const defaultTargetWorktreePath = isThreeLayerTarget ? landWorktreePath : repoRoot;

  const parentInProgressOperation =
    skipParentReadiness || !readinessDir ? null : isRepoInProgressOperation(readinessDir);
  const parentDirtyRes =
    skipParentReadiness || !readinessDir
      ? { ok: true, entries: [] as ParentDirtyEntry[] }
      : getParentDirtyEntries(readinessDir);
  const parentDirty = parentDirtyRes.ok && parentDirtyRes.entries.length > 0;

  let worktreeDirty = false;
  let inProgressOperation: string | null = null;
  let worktreeHead: string | null = null;

  if (worktreeExists && options.worktreePath) {
    inProgressOperation = isRepoInProgressOperation(options.worktreePath);
    worktreeDirty = getPorcelainStatus(options.worktreePath).length > 0;
    if (inProgressOperation || worktreeDirty) {
      const parentCanLandCleanly = skipParentReadiness
        ? false
        : readinessDir
          ? evaluateParentCanLandCleanly({
              repoRoot: readinessDir,
              parentHead: readinessHead,
              parentInProgressOperation,
              parentDirtyRes,
              worktreePath: options.worktreePath,
              worktreeExists,
              worktreeDirty,
              inProgressOperation,
              baseCommit: options.baseCommit,
            })
          : Boolean(readinessHead && worktreeExists && !inProgressOperation);
      return {
        repoRoot,
        worktreeExists,
        branchExists: hasBranch,
        worktreeDirty,
        inProgressOperation,
        parentDirty,
        parentInProgressOperation,
        parentCanLandCleanly,
        alreadyMerged: false,
        noChanges: false,
        worktreeMissingAndBranchGone: false,
        reason: null,
        targetBranch: defaultTargetBranch,
        targetWorktreePath: defaultTargetWorktreePath,
        commitHash: readinessHead,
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
      parentDirty,
      parentInProgressOperation,
      parentCanLandCleanly: true,
      alreadyMerged: false,
      noChanges: false,
      worktreeMissingAndBranchGone: true,
      reason: "worktree_removed",
      targetBranch: defaultTargetBranch,
      targetWorktreePath: defaultTargetWorktreePath,
      commitHash: readinessHead,
    };
  }

  if (!worktreeHead) {
    return {
      repoRoot,
      worktreeExists,
      branchExists: hasBranch,
      worktreeDirty: false,
      inProgressOperation: null,
      parentDirty,
      parentInProgressOperation,
      parentCanLandCleanly: false,
      alreadyMerged: false,
      noChanges: false,
      worktreeMissingAndBranchGone: false,
      reason: null,
      targetBranch: defaultTargetBranch,
      targetWorktreePath: defaultTargetWorktreePath,
      commitHash: readinessHead,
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
      parentDirty,
      parentInProgressOperation,
      parentCanLandCleanly: true,
      alreadyMerged: false,
      noChanges: true,
      worktreeMissingAndBranchGone: false,
      reason: "no_changes",
      targetBranch: defaultTargetBranch,
      targetWorktreePath: defaultTargetWorktreePath,
      commitHash: readinessHead ?? baseBranchHead ?? baseCommitResolved,
    };
  }

  if (
    landHead &&
    landHead !== parentHead &&
    isBranchIncorporatedIntoTarget(repoRoot, worktreeHead, landHead, baseCommitResolved, {
      skipPatchIdCheck: options.skipPatchIdCheck,
    })
  ) {
    return {
      repoRoot,
      worktreeExists,
      branchExists: hasBranch,
      worktreeDirty: false,
      inProgressOperation: null,
      parentDirty,
      parentInProgressOperation,
      parentCanLandCleanly: true,
      alreadyMerged: true,
      noChanges: false,
      worktreeMissingAndBranchGone: false,
      reason: "merged_into_parent",
      targetBranch: landBranch ?? defaultTargetBranch,
      targetWorktreePath: landWorktreePath,
      commitHash: landHead,
    };
  }

  if (
    parentHead &&
    isBranchIncorporatedIntoTarget(repoRoot, worktreeHead, parentHead, baseCommitResolved, {
      skipPatchIdCheck: options.skipPatchIdCheck,
    })
  ) {
    return {
      repoRoot,
      worktreeExists,
      branchExists: hasBranch,
      worktreeDirty: false,
      inProgressOperation: null,
      parentDirty,
      parentInProgressOperation,
      parentCanLandCleanly: true,
      alreadyMerged: true,
      noChanges: false,
      worktreeMissingAndBranchGone: false,
      reason: "merged_into_parent",
      targetBranch: parentBranch ?? options.baseBranch ?? null,
      targetWorktreePath: repoRoot,
      commitHash: parentHead,
    };
  }

  if (
    baseBranchHead &&
    baseBranchHead !== parentHead &&
    !(parentHead && isCommitAncestor(repoRoot, baseBranchHead, parentHead)) &&
    isBranchIncorporatedIntoTarget(repoRoot, worktreeHead, baseBranchHead, baseCommitResolved, {
      skipPatchIdCheck: options.skipPatchIdCheck,
    })
  ) {
    return {
      repoRoot,
      worktreeExists,
      branchExists: hasBranch,
      worktreeDirty: false,
      inProgressOperation: null,
      parentDirty,
      parentInProgressOperation,
      parentCanLandCleanly: true,
      alreadyMerged: true,
      noChanges: false,
      worktreeMissingAndBranchGone: false,
      reason: "merged_into_base",
      targetBranch: options.baseBranch ?? null,
      targetWorktreePath: repoRoot,
      commitHash: baseBranchHead,
    };
  }

  const parentCanLandCleanly = skipParentReadiness
    ? false
    : readinessDir
      ? evaluateParentCanLandCleanly({
          repoRoot: readinessDir,
          parentHead: readinessHead,
          parentInProgressOperation,
          parentDirtyRes,
          worktreePath: options.worktreePath,
          worktreeExists,
          worktreeDirty: false,
          inProgressOperation: null,
          baseCommit: options.baseCommit,
        })
      : Boolean(readinessHead && worktreeExists);

  return {
    repoRoot,
    worktreeExists,
    branchExists: hasBranch,
    worktreeDirty: false,
    inProgressOperation: null,
    parentDirty,
    parentInProgressOperation,
    parentCanLandCleanly,
    alreadyMerged: false,
    noChanges: false,
    worktreeMissingAndBranchGone: false,
    reason: null,
    targetBranch: defaultTargetBranch,
    targetWorktreePath: defaultTargetWorktreePath,
    commitHash: readinessHead,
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
  worktreesBaseDir?: string;
  landWorktreePath?: string | null;
}): TaskWorktreeStatus {
  const hasWorktree = Boolean(options.worktreePath && options.worktreeBranch);
  const worktreeExists = Boolean(options.worktreePath && fs.existsSync(options.worktreePath));
  const repoRoot = options.parentPath ? getRepoRoot(options.parentPath) : null;
  const parentBranch = repoRoot ? getCurrentBranch(repoRoot) : null;
  const ghAvailable = Boolean(resolveGhExecutable());

  const landWt =
    repoRoot && options.effectiveMode === "feature-branch"
      ? findLandWorktree(repoRoot, {
          worktreesBaseDir: options.worktreesBaseDir,
          preferredPath: options.landWorktreePath,
        })
      : null;
  const liveLandWt =
    landWt && !landWt.prunable && fs.existsSync(landWt.worktreePath) ? landWt : null;
  const landWorktreePath = liveLandWt?.worktreePath ?? null;
  const landBranch = liveLandWt
    ? (getCurrentBranch(liveLandWt.worktreePath) ?? liveLandWt.branch)
    : null;

  const parentDirty =
    options.effectiveMode === "feature-branch"
      ? Boolean(landWorktreePath && getPorcelainStatus(landWorktreePath).length > 0)
      : repoRoot
        ? getPorcelainStatus(repoRoot).length > 0
        : false;

  let suggestedTargetBranch: string | null = null;
  if (options.effectiveMode === "per-task-pr") {
    suggestedTargetBranch = options.worktreeBranch ?? null;
  } else if (options.effectiveMode === "direct") {
    suggestedTargetBranch = parentBranch;
  } else if (repoRoot) {
    if (landBranch && !isProtectedDefaultBranch(repoRoot, landBranch)) {
      suggestedTargetBranch = landBranch;
    } else {
      suggestedTargetBranch = pickLandBranchName(repoRoot);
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
      landBranch: landBranch ?? (options.effectiveMode === "feature-branch" ? suggestedTargetBranch : null),
      landWorktreePath,
      ghAvailable,
    };
  }

  const statusLines = getPorcelainStatus(options.worktreePath);
  const worktreeDirty = statusLines.length > 0;
  const baseRef =
    options.baseCommit ||
    (landWorktreePath ? getHeadCommit(landWorktreePath) : null) ||
    (repoRoot ? getHeadCommit(repoRoot) : null);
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
    landBranch: landBranch ?? (options.effectiveMode === "feature-branch" ? suggestedTargetBranch : null),
    landWorktreePath,
    ghAvailable,
  };
}

export interface LandTaskWorktreeOptions {
  parentPath: string;
  worktreePath: string;
  worktreeBranch: string;
  baseBranch?: string | null;
  baseCommit?: string | null;
  worktreesBaseDir?: string | null;
  landWorktreePath?: string | null;
  projectName?: string;
  taskTitle: string;
  taskSummary?: string;
  taskNumber: number;
  taskId: string;
  mode: IntegrationMode;
  createPr?: boolean;
  preserveReportArtifacts?: () => void;
  gitDeps?: GitProbeDeps;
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

  const repoProbe = inspectGitRepoRoot(parentPath, options.gitDeps);
  if (!repoProbe.ok) {
    if (repoProbe.reason === "permission_denied") {
      return {
        ok: false,
        mode,
        action: "error",
        errorCode: "permission_denied",
        message: formatPermissionDeniedLandMessage(parentPath, repoProbe.error),
      };
    }
    return {
      ok: false,
      mode,
      action: "error",
      errorCode: "not_git_repo",
      message: "親ディレクトリが Git リポジトリではありません。",
    };
  }
  const repoRoot = repoProbe.repoRoot;

  const worktreeExists = Boolean(worktreePath && fs.existsSync(worktreePath));
  let artifactsPreserved = false;
  const preserveReportArtifacts = () => {
    if (artifactsPreserved) return;
    options.preserveReportArtifacts?.();
    artifactsPreserved = true;
  };
  const cleanup = (deleteBranch: boolean): LandTaskResult | null => {
    const removal = removeTaskWorktree({
      parentPath: repoRoot,
      worktreePath,
      worktreeBranch,
      deleteBranch,
      beforeRemove: preserveReportArtifacts,
    });
    return removal.ok
      ? null
      : { ok: false, mode, action: "error", message: removal.error ?? "Worktree の削除に失敗しました。" };
  };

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
  //    or gating on target repo dirtiness or remote push.
  const landEval = evaluateWorktreeLandState({
    parentPath: repoRoot,
    worktreePath,
    worktreeBranch,
    baseBranch,
    baseCommit,
    mode,
    landWorktreePath: options.landWorktreePath,
    skipParentReadinessCheck: true,
    skipPatchIdCheck: true,
  });

  if (landEval.alreadyMerged) {
    const error = cleanup(landEval.branchExists);
    if (error) return error;
    return {
      ok: true,
      mode,
      action: "landed",
      targetBranch: landEval.targetBranch,
      targetWorktreePath: landEval.targetWorktreePath ?? null,
      commitHash: landEval.commitHash,
      message: landEval.targetBranch
        ? `${worktreeBranch} は既に ${landEval.targetBranch} にマージ済みのため Land 完了として Worktree をクリーンアップしました。`
        : "既に親ブランチへマージ済みのため Land 完了として Worktree をクリーンアップしました。",
    };
  }

  if (landEval.noChanges) {
    const error = cleanup(landEval.branchExists);
    if (error) return error;
    return {
      ok: true,
      mode,
      action: "noop",
      targetBranch: landEval.targetBranch,
      targetWorktreePath: landEval.targetWorktreePath ?? null,
      commitHash: landEval.commitHash,
      message: "取り込む新しい変更がありませんでした。Worktree をクリーンアップしました。",
    };
  }

  if (landEval.worktreeMissingAndBranchGone) {
    const error = cleanup(false);
    if (error) return error;
    return {
      ok: true,
      mode,
      action: "noop",
      targetBranch: landEval.targetBranch,
      targetWorktreePath: landEval.targetWorktreePath ?? null,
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

  // 3. feature-branch (3-layer model) vs direct mode:
  //    - feature-branch: NEVER mutates parent repo (Layer 1). Integrates into the dedicated
  //      Layer 2 `land` worktree & non-protected `conductor/land` branch.
  //    - direct: integrates directly onto the active parent repo branch (Layer 1).
  let targetDir = repoRoot;
  let targetLabel = "親リポジトリ";
  let targetBranch: string;
  let targetHead: string;

  if (mode === "feature-branch") {
    const ensured = ensureLandWorktreeForLand({
      repoRoot,
      worktreePath,
      worktreesBaseDir: options.worktreesBaseDir,
      preferredLandWorktreePath: options.landWorktreePath,
      projectName: options.projectName,
    });
    if (!ensured.ok || !ensured.landWorktreePath) {
      return {
        ok: false,
        mode,
        action: "error",
        ...(ensured.permissionDenied ? { errorCode: "permission_denied" as const } : {}),
        message: ensured.permissionDenied
          ? formatPermissionDeniedLandMessage(parentPath, ensured.error)
          : (ensured.error ?? "Land 用 Worktree の準備に失敗しました。"),
      };
    }

    if (sameDirPath(ensured.landWorktreePath, repoRoot)) {
      return {
        ok: false,
        mode,
        action: "error",
        message:
          "Land 用 Worktree が親リポジトリと同一パスになっているため、安全のため Land を中止しました。",
      };
    }

    const landOp = isRepoInProgressOperation(ensured.landWorktreePath);
    if (landOp) {
      return {
        ok: false,
        mode,
        action: "error",
        targetWorktreePath: ensured.landWorktreePath,
        message: `Land 用 Worktree が ${landOp} の途中状態です。先に解消してから Land してください。`,
      };
    }

    const liveLandBranch = getCurrentBranch(ensured.landWorktreePath);
    const liveLandHead = getHeadCommit(ensured.landWorktreePath);
    if (!liveLandHead) {
      return {
        ok: false,
        mode,
        action: "error",
        targetWorktreePath: ensured.landWorktreePath,
        message: "Land 用 Worktree に HEAD コミットがありません。",
      };
    }
    if (!liveLandBranch) {
      return {
        ok: false,
        mode,
        action: "error",
        targetWorktreePath: ensured.landWorktreePath,
        message:
          "Land 用 Worktree が detached HEAD 状態のため Land できません。Land 用ブランチをチェックアウトしてから再試行してください。",
      };
    }
    if (isProtectedDefaultBranch(repoRoot, liveLandBranch)) {
      return {
        ok: false,
        mode,
        action: "error",
        targetBranch: liveLandBranch,
        targetWorktreePath: ensured.landWorktreePath,
        message: `保護されたデフォルトブランチ（${liveLandBranch}）へは feature-branch モードで直接 Land できません。`,
      };
    }

    targetDir = ensured.landWorktreePath;
    targetLabel = "Land 用 Worktree";
    targetBranch = liveLandBranch;
    targetHead = liveLandHead;
  } else {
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

    if (!parentBranch) {
      return {
        ok: false,
        mode,
        action: "error",
        message:
          "親リポジトリが detached HEAD 状態です。direct モードで Land する前にブランチをチェックアウトしてください。",
      };
    }

    targetDir = repoRoot;
    targetLabel = "親リポジトリ";
    targetBranch = parentBranch;
    targetHead = parentHead;
  }

  // 4. Detect no-op (no commits on task branch compared to baseCommit or targetHead)
  const aheadOfBase = baseCommit ? countCommitsAhead(worktreePath, baseCommit) : 1;
  const aheadOfTarget = countCommitsAhead(worktreePath, targetHead);
  if (aheadOfBase === 0 || aheadOfTarget === 0) {
    const error = cleanup(true);
    if (error) return error;
    return {
      ok: true,
      mode,
      action: "noop",
      targetBranch,
      targetWorktreePath: targetDir,
      commitHash: targetHead,
      message: "取り込む新しい変更がありませんでした。Worktree をクリーンアップしました。",
    };
  }

  // 4.5. Check target worktree/repo dirty/untracked files ONLY for overlap with incoming branch changes.
  //      Disjoint untracked or uncommitted files are safely preserved.
  const preRebaseIncoming = getIncomingChangedFilesBeforeRebase(
    worktreePath,
    targetHead,
    baseCommit,
  );
  if (!preRebaseIncoming.ok) {
    return {
      ok: false,
      mode,
      action: "error",
      targetBranch,
      targetWorktreePath: targetDir,
      message: preRebaseIncoming.error ?? "取り込みブランチの変更ファイル一覧の取得に失敗しました。",
    };
  }

  const preRebaseOverlap = checkParentDirtyOverlap(targetDir, preRebaseIncoming.files, targetLabel);
  if (!preRebaseOverlap.ok) {
    return {
      ok: false,
      mode,
      action: "error",
      targetBranch,
      targetWorktreePath: targetDir,
      message:
        preRebaseOverlap.error ??
        `${targetLabel}に取り込み対象と重複する未コミット／未追跡の変更があります。`,
    };
  }

  // 5. Rebase task branch inside the isolated worktree onto targetHead BEFORE modifying targetDir.
  //    If targetHead is ALREADY an ancestor of worktree HEAD (e.g. after AI/manual rebase or merge resolution),
  //    skip rebase and proceed straight to fast-forward in Step 6.
  const { isParentAlreadyAncestor, hasBaseAncestor } = preRebaseIncoming;

  if (!isParentAlreadyAncestor) {
    // 取り込み先側で同じパスの追跡が始まると、リベースが ignored ファイルを置き換えることがある。
    try {
      preserveReportArtifacts();
    } catch (err) {
      return {
        ok: false,
        mode,
        action: "error",
        targetBranch,
        targetWorktreePath: targetDir,
        message: String(err),
      };
    }
    const rebaseArgs = hasBaseAncestor
      ? ["rebase", "--onto", targetHead, baseCommit!]
      : ["rebase", targetHead];

    const rebaseRes = runGit(worktreePath, rebaseArgs);
    if (!rebaseRes.ok) {
      const conflictFiles = getConflictedFiles(worktreePath);
      // Abort cleanly so neither worktree nor target worktree/repo is left in a broken state
      runGit(worktreePath, ["rebase", "--abort"]);
      const fileList = conflictFiles.length > 0 ? ` (${conflictFiles.join(", ")})` : "";
      return {
        ok: false,
        mode,
        action: "conflict",
        targetBranch,
        targetWorktreePath: targetDir,
        parentHead: targetHead,
        conflictFiles,
        message: `${targetBranch} へのリベースでコンフリクトが発生したため安全に中断しました${fileList}。${targetLabel}は変更されていません。`,
      };
    }
  }

  // 5.5. Re-verify exact fast-forward file overlap right before touching targetDir.
  const ffTarget = getHeadCommit(worktreePath) ?? worktreeBranch;
  const postRebaseIncoming = getChangedFilesBetween(repoRoot, targetHead, ffTarget);
  if (!postRebaseIncoming.ok) {
    return {
      ok: false,
      mode,
      action: "error",
      targetBranch,
      targetWorktreePath: targetDir,
      message:
        postRebaseIncoming.error ?? "マージ対象の変更ファイル一覧の取得に失敗しました。",
    };
  }

  const postRebaseOverlap = checkParentDirtyOverlap(targetDir, postRebaseIncoming.files, targetLabel);
  if (!postRebaseOverlap.ok) {
    return {
      ok: false,
      mode,
      action: "error",
      targetBranch,
      targetWorktreePath: targetDir,
      message:
        postRebaseOverlap.error ??
        `${targetLabel}に取り込み対象と重複する未コミット／未追跡の変更があります。`,
    };
  }

  // 6. Fast-forward targetDir (Layer 2 land worktree in feature-branch mode, or Layer 1 repo in direct mode)
  const ffRes = runGit(targetDir, ["merge", "--ff-only", ffTarget]);
  if (!ffRes.ok) {
    return {
      ok: false,
      mode,
      action: "error",
      targetBranch,
      targetWorktreePath: targetDir,
      message: `${targetLabel}へのマージ (fast-forward) に失敗しました: ${ffRes.stderr || ffRes.stdout}`,
    };
  }

  const landedCommit = getHeadCommit(targetDir);

  // 7. Clean up the task's worktree and temporary task branch
  const cleanupError = cleanup(true);
  if (cleanupError) {
    return {
      ...cleanupError,
      targetBranch,
      targetWorktreePath: targetDir,
      commitHash: landedCommit,
    };
  }

  return {
    ok: true,
    mode,
    action: "landed",
    targetBranch,
    targetWorktreePath: targetDir,
    commitHash: landedCommit,
    message: `${targetBranch} へ変更を取り込みました。`,
  };
}

// ============================================================================
// Non-blocking async Git inspection / land evaluation helpers
// (Prevents main-thread UI stalls / macOS beachball on focus & inspector open)
// ============================================================================

export async function inspectGitRepoRootAsync(dir: string): Promise<RepoRootProbeResult> {
  const access = await probeDirectoryReadableAsync(dir);
  if (!access.ok && access.permissionDenied) {
    return {
      ok: false,
      reason: "permission_denied",
      error: access.error || "Operation not permitted",
    };
  }
  const inside = await runGitAsync(dir, ["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok) {
    if (isPermissionDeniedError(inside)) {
      return {
        ok: false,
        reason: "permission_denied",
        error: inside.stderr || inside.errnoCode || "Operation not permitted",
      };
    }
    return {
      ok: false,
      reason: "not_git_repo",
      ...(inside.stderr ? { error: inside.stderr } : {}),
    };
  }
  if (inside.stdout.trim() !== "true") {
    return { ok: false, reason: "not_git_repo" };
  }
  const top = await runGitAsync(dir, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) {
    if (isPermissionDeniedError(top)) {
      return {
        ok: false,
        reason: "permission_denied",
        error: top.stderr || top.errnoCode || "Operation not permitted",
      };
    }
    return {
      ok: false,
      reason: "not_git_repo",
      ...(top.stderr ? { error: top.stderr } : {}),
    };
  }
  if (!top.stdout.trim()) {
    return { ok: false, reason: "not_git_repo" };
  }
  const rawTop = top.stdout.trim();
  try {
    return { ok: true, repoRoot: await fsp.realpath(rawTop) };
  } catch {
    return { ok: true, repoRoot: rawTop };
  }
}

async function getRepoRootAsync(dir: string): Promise<string | null> {
  const probed = await inspectGitRepoRootAsync(dir);
  return probed.ok ? probed.repoRoot : null;
}

export async function getGitRepoRootAsync(dir: string): Promise<string | null> {
  return getRepoRootAsync(dir);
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
  return (await runGitAsync(repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${branchName}`])).ok;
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

async function isRepoInProgressOperationAsync(repoRoot: string): Promise<string | null> {
  const gitDirRes = await runGitAsync(repoRoot, ["rev-parse", "--git-dir"]);
  if (!gitDirRes.ok) return null;
  const rawGitDir = gitDirRes.stdout.trim();
  const gitDir = path.isAbsolute(rawGitDir) ? rawGitDir : path.join(repoRoot, rawGitDir);

  const [hasRebaseMerge, hasRebaseApply, hasMergeHead, hasCherryPick] = await Promise.all([
    pathExistsAsync(path.join(gitDir, "rebase-merge")),
    pathExistsAsync(path.join(gitDir, "rebase-apply")),
    pathExistsAsync(path.join(gitDir, "MERGE_HEAD")),
    pathExistsAsync(path.join(gitDir, "CHERRY_PICK_HEAD")),
  ]);
  if (hasRebaseMerge || hasRebaseApply) return "rebase";
  if (hasMergeHead) return "merge";
  if (hasCherryPick) return "cherry-pick";
  return null;
}

async function resolveRefCommitAsync(dir: string, ref: string): Promise<string | null> {
  const res = await runGitAsync(dir, ["rev-parse", "--verify", `${ref}^{commit}`]);
  if (!res.ok) return null;
  const sha = res.stdout.trim();
  return sha || null;
}

async function isCommitAncestorAsync(
  dir: string,
  ancestorRef: string,
  descendantRef: string,
): Promise<boolean> {
  return (await runGitAsync(dir, ["merge-base", "--is-ancestor", ancestorRef, descendantRef])).ok;
}

async function getChangedFilesBetweenAsync(
  dir: string,
  fromRef: string,
  toRef: string,
): Promise<{ ok: boolean; files: string[]; error?: string }> {
  const res = await runGitRawAsync(dir, ["diff", "--name-only", "--no-renames", "-z", fromRef, toRef]);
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

async function computeStablePatchIdsAsync(repoRoot: string, diffText: string): Promise<string[]> {
  if (!diffText.trim()) return [];
  const res = await runGitRawAsync(repoRoot, ["patch-id", "--stable"], 15_000, diffText);
  if (!res.ok || !res.stdout.trim()) return [];
  return res.stdout
    .split("\n")
    .map((line) => line.trim().split(/\s+/)[0] ?? "")
    .filter((id) => id.length >= 16 && id !== ZERO_PATCH_ID);
}

async function isBranchIncorporatedIntoTargetAsync(
  repoRoot: string,
  worktreeHead: string,
  targetHead: string,
  baseCommit?: string | null,
  options?: { skipPatchIdCheck?: boolean },
): Promise<boolean> {
  if (await isCommitAncestorAsync(repoRoot, worktreeHead, targetHead)) {
    return true;
  }

  if (await isCommitAncestorAsync(repoRoot, targetHead, worktreeHead)) {
    return (await runGitAsync(repoRoot, ["diff", "--quiet", targetHead, worktreeHead])).ok;
  }

  const mergeBaseRes = await runGitAsync(repoRoot, ["merge-base", targetHead, worktreeHead]);
  let mergeBase =
    mergeBaseRes.ok && mergeBaseRes.stdout.trim() ? mergeBaseRes.stdout.trim() : null;
  if (!mergeBase && baseCommit && (await isCommitAncestorAsync(repoRoot, baseCommit, worktreeHead))) {
    mergeBase = baseCommit;
  }
  if (!mergeBase || mergeBase === targetHead) {
    return (await runGitAsync(repoRoot, ["diff", "--quiet", targetHead, worktreeHead])).ok;
  }

  const changedRes = await getChangedFilesBetweenAsync(repoRoot, mergeBase, worktreeHead);
  if (!changedRes.ok) {
    return false;
  }
  if (changedRes.files.length === 0) {
    return true;
  }

  if (changedRes.files.length <= 200) {
    if (
      (await runGitAsync(repoRoot, ["diff", "--quiet", mergeBase, targetHead, "--", ...changedRes.files]))
        .ok
    ) {
      return false;
    }
    if (
      (
        await runGitAsync(repoRoot, [
          "diff",
          "--quiet",
          targetHead,
          worktreeHead,
          "--",
          ...changedRes.files,
        ])
      ).ok
    ) {
      return true;
    }
  } else if ((await runGitAsync(repoRoot, ["diff", "--quiet", targetHead, worktreeHead])).ok) {
    return true;
  }

  if (options?.skipPatchIdCheck) {
    return false;
  }

  const cherryRes = await runGitAsync(repoRoot, ["cherry", targetHead, worktreeHead]);
  if (cherryRes.ok) {
    const cherryLines = cherryRes.stdout
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    if (cherryLines.length > 0 && cherryLines.every((l) => l.startsWith("- "))) {
      return true;
    }
  }

  const squashedDiff = await runGitRawAsync(repoRoot, ["diff", mergeBase, worktreeHead], 15_000);
  if (!squashedDiff.ok || !squashedDiff.stdout.trim()) {
    return false;
  }
  const branchPatchIds = await computeStablePatchIdsAsync(repoRoot, squashedDiff.stdout);
  if (branchPatchIds.length === 0) {
    return false;
  }
  const targetLog = await runGitRawAsync(
    repoRoot,
    ["log", "-n", "100", "-p", "--no-merges", `${mergeBase}..${targetHead}`],
    15_000,
  );
  if (!targetLog.ok || !targetLog.stdout.trim()) {
    return false;
  }
  const targetPatchIdSet = new Set(await computeStablePatchIdsAsync(repoRoot, targetLog.stdout));
  return branchPatchIds.some((id) => targetPatchIdSet.has(id));
}

async function evaluateParentCanLandCleanlyAsync(params: {
  repoRoot: string;
  parentHead: string | null;
  parentInProgressOperation: string | null;
  parentDirtyRes: { ok: boolean; entries: ParentDirtyEntry[] };
  caseInsensitive: boolean;
  worktreePath: string | null | undefined;
  worktreeExists: boolean;
  worktreeDirty: boolean;
  inProgressOperation: string | null;
  baseCommit?: string | null;
}): Promise<boolean> {
  const {
    parentHead,
    parentInProgressOperation,
    parentDirtyRes,
    caseInsensitive,
    worktreePath,
    worktreeExists,
    worktreeDirty,
    inProgressOperation,
    baseCommit,
  } = params;

  if (
    parentInProgressOperation ||
    !parentHead ||
    !parentDirtyRes.ok ||
    !worktreeExists ||
    !worktreePath ||
    inProgressOperation
  ) {
    return false;
  }

  if (parentDirtyRes.entries.length === 0) {
    return true;
  }

  const incomingFiles = new Set<string>();
  const committedIncoming = await getIncomingChangedFilesBeforeRebaseAsync(
    worktreePath,
    parentHead,
    baseCommit,
  );
  if (!committedIncoming.ok) {
    return false;
  }
  for (const f of committedIncoming.files) {
    incomingFiles.add(f);
  }

  if (worktreeDirty) {
    const wtDirty = await getParentDirtyEntriesAsync(worktreePath);
    if (!wtDirty.ok) {
      return false;
    }
    for (const entry of wtDirty.entries) {
      incomingFiles.add(entry.path);
      if (entry.originalPath) {
        incomingFiles.add(entry.originalPath);
      }
    }
  }

  const { overlappingPaths, unmergedPaths } = findOverlappingParentDirtyPaths(
    parentDirtyRes.entries,
    [...incomingFiles],
    { caseInsensitive },
  );
  return unmergedPaths.length === 0 && overlappingPaths.length === 0;
}

async function listGitWorktreesAsync(repoRoot: string): Promise<GitWorktreeEntry[]> {
  const res = await runGitAsync(repoRoot, ["worktree", "list", "--porcelain"], 10_000);
  if (!res.ok) return [];
  return parseWorktreeListPorcelain(res.stdout);
}

async function findLandWorktreeAsync(
  repoRoot: string,
  options?: { worktreesBaseDir?: string; preferredPath?: string | null },
): Promise<GitWorktreeEntry | null> {
  const entries = await listGitWorktreesAsync(repoRoot);
  return selectLandWorktreeFromList(repoRoot, entries, options);
}

async function pickLandBranchNameAsync(repoRoot: string): Promise<string> {
  const entries = await listGitWorktreesAsync(repoRoot);
  return pickLandBranchName(repoRoot, entries);
}

/**
 * Reusable snapshot of a parent repository's current Git state so evaluating
 * N unlanded tasks in the same repository executes `git status --porcelain -z -uall`,
 * `rev-parse`, and `config core.ignorecase` only ONCE instead of N times.
 */
export interface ParentRepoLandContext {
  repoRoot: string;
  parentBranch: string | null;
  parentHead: string | null;
  parentInProgressOperation: string | null;
  parentDirtyRes: { ok: boolean; entries: ParentDirtyEntry[]; error?: string };
  parentDirty: boolean;
  caseInsensitive: boolean;
  landWorktreePath: string | null;
  landBranch: string | null;
  landHead: string | null;
  landInProgressOperation: string | null;
  landDirtyRes: { ok: boolean; entries: ParentDirtyEntry[]; error?: string };
  landDirty: boolean;
  /** Compact signature representing parent + land HEAD + dirty paths (used to skip redundant re-checks) */
  stateSignature: string;
}

export async function captureParentRepoLandContextAsync(
  parentPath: string,
  options?: {
    skipParentReadinessCheck?: boolean;
    knownRepoRoot?: string;
    landWorktreePath?: string | null;
  },
): Promise<ParentRepoLandContext | null> {
  if (!parentPath) return null;
  const repoRoot = options?.knownRepoRoot ?? (await getRepoRootAsync(parentPath));
  if (!repoRoot) return null;

  const skipParentReadiness = Boolean(options?.skipParentReadinessCheck);
  const [
    parentBranch,
    parentHead,
    parentInProgressOperation,
    parentDirtyRes,
    caseInsensitive,
    rawLandWt,
  ] = await Promise.all([
    getCurrentBranchAsync(repoRoot),
    getHeadCommitAsync(repoRoot),
    skipParentReadiness ? Promise.resolve(null) : isRepoInProgressOperationAsync(repoRoot),
    skipParentReadiness
      ? Promise.resolve({ ok: true, entries: [] as ParentDirtyEntry[] })
      : getParentDirtyEntriesAsync(repoRoot),
    skipParentReadiness ? Promise.resolve(false) : isRepoCaseInsensitiveAsync(repoRoot),
    findLandWorktreeAsync(repoRoot, { preferredPath: options?.landWorktreePath }),
  ]);

  const liveLandWt =
    rawLandWt && !rawLandWt.prunable && (await pathExistsAsync(rawLandWt.worktreePath))
      ? rawLandWt
      : null;
  const landWorktreePath = liveLandWt?.worktreePath ?? null;

  const [landBranch, landHead, landInProgressOperation, landDirtyRes] = liveLandWt
    ? await Promise.all([
        getCurrentBranchAsync(liveLandWt.worktreePath).then((b) => b ?? liveLandWt.branch),
        getHeadCommitAsync(liveLandWt.worktreePath).then((h) => h ?? liveLandWt.head),
        skipParentReadiness
          ? Promise.resolve(null)
          : isRepoInProgressOperationAsync(liveLandWt.worktreePath),
        skipParentReadiness
          ? Promise.resolve({ ok: true, entries: [] as ParentDirtyEntry[] })
          : getParentDirtyEntriesAsync(liveLandWt.worktreePath),
      ])
    : [
        null,
        null,
        null,
        { ok: true, entries: [] as ParentDirtyEntry[] },
      ];

  const parentDirty = parentDirtyRes.ok && parentDirtyRes.entries.length > 0;
  const landDirty = landDirtyRes.ok && landDirtyRes.entries.length > 0;
  const dirtySig = parentDirtyRes.ok
    ? parentDirtyRes.entries.map((e) => `${e.statusCode}:${e.path}`).join("\0")
    : "err";
  const landDirtySig = landDirtyRes.ok
    ? landDirtyRes.entries.map((e) => `${e.statusCode}:${e.path}`).join("\0")
    : "err";
  const stateSignature = `${parentBranch ?? ""}|${parentHead ?? ""}|${parentInProgressOperation ?? ""}|${dirtySig}||${landBranch ?? ""}|${landHead ?? ""}|${landInProgressOperation ?? ""}|${landDirtySig}`;

  return {
    repoRoot,
    parentBranch,
    parentHead,
    parentInProgressOperation,
    parentDirtyRes,
    parentDirty,
    caseInsensitive,
    landWorktreePath,
    landBranch,
    landHead,
    landInProgressOperation,
    landDirtyRes,
    landDirty,
    stateSignature,
  };
}

/**
 * Non-blocking async equivalent of `evaluateWorktreeLandState`.
 * Accepts an optional pre-captured `parentContext` to avoid redundant parent repo
 * `git status` calls when inspecting multiple tasks belonging to the same repository.
 */
export async function evaluateWorktreeLandStateAsync(options: {
  parentPath: string | null | undefined;
  worktreePath: string | null | undefined;
  worktreeBranch: string | null | undefined;
  baseBranch?: string | null;
  baseCommit?: string | null;
  mode?: IntegrationMode;
  landWorktreePath?: string | null;
  skipParentReadinessCheck?: boolean;
  skipPatchIdCheck?: boolean;
  parentContext?: ParentRepoLandContext | null;
}): Promise<WorktreeLandEvaluation> {
  const emptyResult: WorktreeLandEvaluation = {
    repoRoot: null,
    worktreeExists: false,
    branchExists: false,
    worktreeDirty: false,
    inProgressOperation: null,
    parentDirty: false,
    parentInProgressOperation: null,
    parentCanLandCleanly: false,
    alreadyMerged: false,
    noChanges: false,
    worktreeMissingAndBranchGone: false,
    reason: null,
    targetBranch: null,
    targetWorktreePath: null,
    commitHash: null,
  };

  if (!options.parentPath) {
    return emptyResult;
  }

  const skipParentReadiness = Boolean(options.skipParentReadinessCheck);
  let parentCtx = options.parentContext ?? null;
  if (!parentCtx) {
    const repoProbe = await inspectGitRepoRootAsync(options.parentPath);
    if (!repoProbe.ok) {
      if (repoProbe.reason === "permission_denied") {
        return {
          ...emptyResult,
          permissionDenied: true,
          permissionError: repoProbe.error,
        };
      }
      return emptyResult;
    }
    parentCtx = await captureParentRepoLandContextAsync(repoProbe.repoRoot, {
      skipParentReadinessCheck: skipParentReadiness,
      knownRepoRoot: repoProbe.repoRoot,
      landWorktreePath: options.landWorktreePath,
    });
  }
  if (!parentCtx) {
    return emptyResult;
  }

  const {
    repoRoot,
    parentBranch,
    parentHead,
    parentInProgressOperation: repoInProgressOperation,
    parentDirtyRes: repoDirtyRes,
    parentDirty: repoDirty,
    caseInsensitive,
    landWorktreePath,
    landBranch,
    landHead,
    landInProgressOperation,
    landDirtyRes,
    landDirty,
  } = parentCtx;

  const isThreeLayerTarget = options.mode === "feature-branch";
  const readinessDir = isThreeLayerTarget ? landWorktreePath : repoRoot;
  const readinessHead = isThreeLayerTarget ? (landHead ?? parentHead) : parentHead;
  const parentInProgressOperation = isThreeLayerTarget
    ? (landWorktreePath ? landInProgressOperation : null)
    : repoInProgressOperation;
  const parentDirtyRes = isThreeLayerTarget
    ? (landWorktreePath ? landDirtyRes : { ok: true, entries: [] as ParentDirtyEntry[] })
    : repoDirtyRes;
  const parentDirty = isThreeLayerTarget ? (landWorktreePath ? landDirty : false) : repoDirty;
  const defaultTargetBranch = isThreeLayerTarget
    ? (landBranch ?? DEFAULT_LAND_BRANCH)
    : (parentBranch ?? options.baseBranch ?? null);
  const defaultTargetWorktreePath = isThreeLayerTarget ? landWorktreePath : repoRoot;

  const [worktreeExists, hasBranch] = await Promise.all([
    options.worktreePath ? pathExistsAsync(options.worktreePath) : Promise.resolve(false),
    options.worktreeBranch ? branchExistsAsync(repoRoot, options.worktreeBranch) : Promise.resolve(false),
  ]);

  let worktreeDirty = false;
  let inProgressOperation: string | null = null;
  let worktreeHead: string | null = null;

  if (worktreeExists && options.worktreePath) {
    const [op, porcelain] = await Promise.all([
      isRepoInProgressOperationAsync(options.worktreePath),
      getPorcelainStatusAsync(options.worktreePath),
    ]);
    inProgressOperation = op;
    worktreeDirty = porcelain.length > 0;
    if (inProgressOperation || worktreeDirty) {
      const parentCanLandCleanly = skipParentReadiness
        ? false
        : readinessDir
          ? await evaluateParentCanLandCleanlyAsync({
              repoRoot: readinessDir,
              parentHead: readinessHead,
              parentInProgressOperation,
              parentDirtyRes,
              caseInsensitive,
              worktreePath: options.worktreePath,
              worktreeExists,
              worktreeDirty,
              inProgressOperation,
              baseCommit: options.baseCommit,
            })
          : Boolean(readinessHead && worktreeExists && !inProgressOperation);
      return {
        repoRoot,
        worktreeExists,
        branchExists: hasBranch,
        worktreeDirty,
        inProgressOperation,
        parentDirty,
        parentInProgressOperation,
        parentCanLandCleanly,
        alreadyMerged: false,
        noChanges: false,
        worktreeMissingAndBranchGone: false,
        reason: null,
        targetBranch: defaultTargetBranch,
        targetWorktreePath: defaultTargetWorktreePath,
        commitHash: readinessHead,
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
      parentDirty,
      parentInProgressOperation,
      parentCanLandCleanly: true,
      alreadyMerged: false,
      noChanges: false,
      worktreeMissingAndBranchGone: true,
      reason: "worktree_removed",
      targetBranch: defaultTargetBranch,
      targetWorktreePath: defaultTargetWorktreePath,
      commitHash: readinessHead,
    };
  }

  if (!worktreeHead) {
    return {
      repoRoot,
      worktreeExists,
      branchExists: hasBranch,
      worktreeDirty: false,
      inProgressOperation: null,
      parentDirty,
      parentInProgressOperation,
      parentCanLandCleanly: false,
      alreadyMerged: false,
      noChanges: false,
      worktreeMissingAndBranchGone: false,
      reason: null,
      targetBranch: defaultTargetBranch,
      targetWorktreePath: defaultTargetWorktreePath,
      commitHash: readinessHead,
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
      parentDirty,
      parentInProgressOperation,
      parentCanLandCleanly: true,
      alreadyMerged: false,
      noChanges: true,
      worktreeMissingAndBranchGone: false,
      reason: "no_changes",
      targetBranch: defaultTargetBranch,
      targetWorktreePath: defaultTargetWorktreePath,
      commitHash: readinessHead ?? baseBranchHead ?? baseCommitResolved,
    };
  }

  if (
    landHead &&
    landHead !== parentHead &&
    (await isBranchIncorporatedIntoTargetAsync(repoRoot, worktreeHead, landHead, baseCommitResolved, {
      skipPatchIdCheck: options.skipPatchIdCheck,
    }))
  ) {
    return {
      repoRoot,
      worktreeExists,
      branchExists: hasBranch,
      worktreeDirty: false,
      inProgressOperation: null,
      parentDirty,
      parentInProgressOperation,
      parentCanLandCleanly: true,
      alreadyMerged: true,
      noChanges: false,
      worktreeMissingAndBranchGone: false,
      reason: "merged_into_parent",
      targetBranch: landBranch ?? defaultTargetBranch,
      targetWorktreePath: landWorktreePath,
      commitHash: landHead,
    };
  }

  if (
    parentHead &&
    (await isBranchIncorporatedIntoTargetAsync(repoRoot, worktreeHead, parentHead, baseCommitResolved, {
      skipPatchIdCheck: options.skipPatchIdCheck,
    }))
  ) {
    return {
      repoRoot,
      worktreeExists,
      branchExists: hasBranch,
      worktreeDirty: false,
      inProgressOperation: null,
      parentDirty,
      parentInProgressOperation,
      parentCanLandCleanly: true,
      alreadyMerged: true,
      noChanges: false,
      worktreeMissingAndBranchGone: false,
      reason: "merged_into_parent",
      targetBranch: parentBranch ?? options.baseBranch ?? null,
      targetWorktreePath: repoRoot,
      commitHash: parentHead,
    };
  }

  if (
    baseBranchHead &&
    baseBranchHead !== parentHead &&
    !(parentHead && (await isCommitAncestorAsync(repoRoot, baseBranchHead, parentHead))) &&
    (await isBranchIncorporatedIntoTargetAsync(
      repoRoot,
      worktreeHead,
      baseBranchHead,
      baseCommitResolved,
      { skipPatchIdCheck: options.skipPatchIdCheck },
    ))
  ) {
    return {
      repoRoot,
      worktreeExists,
      branchExists: hasBranch,
      worktreeDirty: false,
      inProgressOperation: null,
      parentDirty,
      parentInProgressOperation,
      parentCanLandCleanly: true,
      alreadyMerged: true,
      noChanges: false,
      worktreeMissingAndBranchGone: false,
      reason: "merged_into_base",
      targetBranch: options.baseBranch ?? null,
      targetWorktreePath: repoRoot,
      commitHash: baseBranchHead,
    };
  }

  const parentCanLandCleanly = skipParentReadiness
    ? false
    : readinessDir
      ? await evaluateParentCanLandCleanlyAsync({
          repoRoot: readinessDir,
          parentHead: readinessHead,
          parentInProgressOperation,
          parentDirtyRes,
          caseInsensitive,
          worktreePath: options.worktreePath,
          worktreeExists,
          worktreeDirty: false,
          inProgressOperation: null,
          baseCommit: options.baseCommit,
        })
      : Boolean(readinessHead && worktreeExists);

  return {
    repoRoot,
    worktreeExists,
    branchExists: hasBranch,
    worktreeDirty: false,
    inProgressOperation: null,
    parentDirty,
    parentInProgressOperation,
    parentCanLandCleanly,
    alreadyMerged: false,
    noChanges: false,
    worktreeMissingAndBranchGone: false,
    reason: null,
    targetBranch: defaultTargetBranch,
    targetWorktreePath: defaultTargetWorktreePath,
    commitHash: readinessHead,
  };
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

async function getCommitsAheadLogAsync(
  dir: string,
  baseRef: string | null | undefined,
): Promise<{ count: number; logText: string }> {
  if (!baseRef) return { count: 0, logText: "" };
  const res = await runGitAsync(dir, ["log", "--oneline", `${baseRef}..HEAD`]);
  if (!res.ok) return { count: 0, logText: "" };
  const trimmed = res.stdout.trim();
  if (!trimmed) return { count: 0, logText: "" };
  const lines = trimmed.split(/\r?\n/).filter((l) => l.length > 0);
  return { count: lines.length, logText: trimmed };
}

export async function inspectTaskWorktreeAsync(options: {
  parentPath: string | null;
  worktreePath: string | null | undefined;
  worktreeBranch: string | null | undefined;
  baseCommit: string | null | undefined;
  taskTitle: string;
  taskNumber: number;
  taskId: string;
  effectiveMode: IntegrationMode;
  worktreesBaseDir?: string;
  landWorktreePath?: string | null;
  skipTargetBranchSuggestion?: boolean;
}): Promise<TaskWorktreeStatus> {
  const hasWorktree = Boolean(options.worktreePath && options.worktreeBranch);
  const worktreePath = options.worktreePath ?? null;
  const ghAvailable = Boolean(resolveGhExecutable());

  // Wave 1: inspect worktree existence (+ worktree status/log immediately when baseCommit is known)
  // in parallel with parent repo root/branch/status + Layer 2 land worktree lookup.
  const worktreeInspectionPromise = worktreePath
    ? pathExistsAsync(worktreePath).then(async (exists) => {
        if (!exists) {
          return {
            exists: false as const,
            statusLines: [] as string[],
            prefetchedAhead: null as { count: number; logText: string } | null,
          };
        }
        const [statusLines, prefetchedAhead] = await Promise.all([
          getPorcelainStatusAsync(worktreePath),
          options.baseCommit
            ? getCommitsAheadLogAsync(worktreePath, options.baseCommit)
            : Promise.resolve(null),
        ]);
        return { exists: true as const, statusLines, prefetchedAhead };
      })
    : Promise.resolve({
        exists: false as const,
        statusLines: [] as string[],
        prefetchedAhead: null as { count: number; logText: string } | null,
      });

  const parentInspectionPromise = options.parentPath
    ? getRepoRootAsync(options.parentPath).then(async (repoRoot) => {
        if (!repoRoot) {
          return {
            repoRoot: null as string | null,
            parentBranch: null as string | null,
            parentPorcelain: [] as string[],
            parentHead: null as string | null,
            landWorktreePath: null as string | null,
            landBranch: null as string | null,
            landPorcelain: [] as string[],
            landHead: null as string | null,
          };
        }
        const needFallbackHead = Boolean(worktreePath && !options.baseCommit);
        const isThreeLayer = options.effectiveMode === "feature-branch";
        const [rawBranch, parentPorcelain, parentHead, rawLandWt] = await Promise.all([
          getGitBranchFastAsync(repoRoot),
          isThreeLayer ? Promise.resolve([] as string[]) : getPorcelainStatusAsync(repoRoot),
          needFallbackHead ? getHeadCommitAsync(repoRoot) : Promise.resolve(null),
          isThreeLayer
            ? findLandWorktreeAsync(repoRoot, {
                worktreesBaseDir: options.worktreesBaseDir,
                preferredPath: options.landWorktreePath,
              })
            : Promise.resolve(null),
        ]);
        const parentBranch = rawBranch && rawBranch !== "HEAD" ? rawBranch : null;

        let landWorktreePath: string | null = null;
        let landBranch: string | null = null;
        let landPorcelain: string[] = [];
        let landHead: string | null = null;
        if (rawLandWt && !rawLandWt.prunable && (await pathExistsAsync(rawLandWt.worktreePath))) {
          landWorktreePath = rawLandWt.worktreePath;
          const [liveBranch, livePorcelain, liveHead] = await Promise.all([
            getGitBranchFastAsync(landWorktreePath),
            getPorcelainStatusAsync(landWorktreePath),
            needFallbackHead ? getHeadCommitAsync(landWorktreePath) : Promise.resolve(null),
          ]);
          landBranch =
            liveBranch && liveBranch !== "HEAD" ? liveBranch : rawLandWt.branch;
          landPorcelain = livePorcelain;
          landHead = liveHead ?? rawLandWt.head;
        }

        return {
          repoRoot,
          parentBranch,
          parentPorcelain,
          parentHead,
          landWorktreePath,
          landBranch,
          landPorcelain,
          landHead,
        };
      })
    : Promise.resolve({
        repoRoot: null as string | null,
        parentBranch: null as string | null,
        parentPorcelain: [] as string[],
        parentHead: null as string | null,
        landWorktreePath: null as string | null,
        landBranch: null as string | null,
        landPorcelain: [] as string[],
        landHead: null as string | null,
      });

  const [wtInfo, parentInfo] = await Promise.all([
    worktreeInspectionPromise,
    parentInspectionPromise,
  ]);

  const {
    repoRoot,
    parentBranch,
    parentPorcelain,
    parentHead,
    landWorktreePath,
    landBranch,
    landPorcelain,
    landHead,
  } = parentInfo;
  const parentDirty =
    options.effectiveMode === "feature-branch"
      ? landPorcelain.length > 0
      : parentPorcelain.length > 0;

  // Wave 2 (parallel if needed): target branch suggestion + fallback ahead-log (when baseCommit was absent)
  const suggestedTargetBranchPromise = (async (): Promise<string | null> => {
    if (options.skipTargetBranchSuggestion) {
      return null;
    }
    if (options.effectiveMode === "per-task-pr") {
      return options.worktreeBranch ?? null;
    }
    if (options.effectiveMode === "direct") {
      return parentBranch;
    }
    if (!repoRoot) {
      return null;
    }
    if (landBranch && !(await isProtectedDefaultBranchAsync(repoRoot, landBranch))) {
      return landBranch;
    }
    return pickLandBranchNameAsync(repoRoot);
  })();

  const aheadPromise =
    wtInfo.exists && worktreePath
      ? wtInfo.prefetchedAhead !== null
        ? Promise.resolve(wtInfo.prefetchedAhead)
        : getCommitsAheadLogAsync(worktreePath, options.baseCommit || landHead || parentHead)
      : Promise.resolve({ count: 0, logText: "" });

  const [suggestedTargetBranch, ahead] = await Promise.all([
    suggestedTargetBranchPromise,
    aheadPromise,
  ]);

  if (!wtInfo.exists || !worktreePath) {
    return {
      hasWorktree,
      worktreeExists: false,
      worktreePath,
      worktreeBranch: options.worktreeBranch ?? null,
      parentBranch,
      parentDirty,
      worktreeDirty: false,
      changedFilesCount: 0,
      aheadCommits: 0,
      diffSummary: null,
      effectiveMode: options.effectiveMode,
      suggestedTargetBranch,
      landBranch: landBranch ?? (options.effectiveMode === "feature-branch" ? suggestedTargetBranch : null),
      landWorktreePath,
      ghAvailable,
    };
  }

  const worktreeDirty = wtInfo.statusLines.length > 0;
  const summaryParts: string[] = [];
  if (ahead.count > 0 && ahead.logText) {
    summaryParts.push(`Commits (${ahead.count}):\n${ahead.logText}`);
  }
  if (worktreeDirty) {
    summaryParts.push(`Uncommitted (${wtInfo.statusLines.length}):\n${wtInfo.statusLines.join("\n")}`);
  }
  if (summaryParts.length === 0) {
    summaryParts.push("(no changes yet)");
  }

  return {
    hasWorktree,
    worktreeExists: true,
    worktreePath,
    worktreeBranch: options.worktreeBranch ?? null,
    parentBranch,
    parentDirty,
    worktreeDirty,
    changedFilesCount: wtInfo.statusLines.length,
    aheadCommits: ahead.count,
    diffSummary: summaryParts.join("\n\n"),
    effectiveMode: options.effectiveMode,
    suggestedTargetBranch,
    landBranch: landBranch ?? (options.effectiveMode === "feature-branch" ? suggestedTargetBranch : null),
    landWorktreePath,
    ghAvailable,
  };
}

/**
 * Creates a disposable detached verification worktree mirroring the source worktree's
 * HEAD commit plus uncommitted tracked/untracked changes, so dynamic `verify-only`
 * runs that need local build/test caches never touch the production task worktree.
 */
export function createEphemeralVerifyWorktree(options: {
  sourceWorktreePath: string;
  parentRepoPath?: string | null;
}): { worktreePath: string; cleanup: () => void } | null {
  const { sourceWorktreePath } = options;
  if (!sourceWorktreePath || !fs.existsSync(sourceWorktreePath)) return null;

  const headRes = runGit(sourceWorktreePath, ["rev-parse", "HEAD"]);
  if (!headRes.ok || !headRes.stdout) return null;
  const headCommit = headRes.stdout.trim();

  const repoForWorktree =
    options.parentRepoPath && fs.existsSync(options.parentRepoPath)
      ? options.parentRepoPath
      : sourceWorktreePath;

  const ephemeralPath = path.join(
    os.tmpdir(),
    `conductor-verify-wt-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
  );

  const addRes = runGit(repoForWorktree, [
    "worktree",
    "add",
    "--detach",
    ephemeralPath,
    headCommit,
  ]);
  if (!addRes.ok) {
    try {
      fs.rmSync(ephemeralPath, { recursive: true, force: true });
    } catch {
      // ignore
    }
    return null;
  }

  // Replicate uncommitted tracked diff (staged + unstaged) into the ephemeral worktree
  try {
    const diffRaw = execFileSync(
      resolveGitExecutable(),
      ["-C", sourceWorktreePath, "diff", "--binary", "HEAD"],
      {
        encoding: "buffer",
        timeout: 20_000,
        env: enrichedEnvironment({ GIT_TERMINAL_PROMPT: "0" }),
        windowsHide: true,
        maxBuffer: 25 * 1024 * 1024,
      },
    );
    if (diffRaw.length > 0) {
      const patchFile = path.join(
        os.tmpdir(),
        `conductor-verify-patch-${process.pid}-${crypto.randomBytes(4).toString("hex")}.patch`,
      );
      try {
        fs.writeFileSync(patchFile, diffRaw);
        runGit(ephemeralPath, ["apply", "--binary", "--whitespace=nowarn", patchFile]);
      } finally {
        try {
          fs.rmSync(patchFile, { force: true });
        } catch {
          // ignore
        }
      }
    }

    // Copy untracked non-ignored files
    const untrackedRes = runGit(sourceWorktreePath, [
      "ls-files",
      "--others",
      "--exclude-standard",
    ]);
    if (untrackedRes.ok && untrackedRes.stdout) {
      for (const rel of untrackedRes.stdout.split(/\r?\n/)) {
        const trimmed = rel.trim();
        if (!trimmed || trimmed.includes("..")) continue;
        const src = path.join(sourceWorktreePath, trimmed);
        const dst = path.join(ephemeralPath, trimmed);
        try {
          if (fs.existsSync(src) && fs.statSync(src).isFile()) {
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            fs.copyFileSync(src, dst);
          }
        } catch {
          // best-effort copy
        }
      }
    }
  } catch {
    // best-effort dirty state replication
  }

  let removed = false;
  const cleanup = () => {
    if (removed) return;
    removed = true;
    runGit(repoForWorktree, ["worktree", "remove", "--force", ephemeralPath]);
    try {
      fs.rmSync(ephemeralPath, { recursive: true, force: true });
    } catch {
      // ignore
    }
  };

  return { worktreePath: ephemeralPath, cleanup };
}
