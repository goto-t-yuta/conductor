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
  options?: { fetchTimeoutMs?: number },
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

  const fetchRes = runGit(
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
  baseBranch?: string | null;
  baseCommit?: string;
  defaultBranchSync?: DefaultBranchSyncResult;
}

export function createTaskWorktree(options: {
  projectPath: string;
  projectName?: string;
  worktreesBaseDir: string;
  taskId: string;
  taskNumber?: number;
  syncFetchTimeoutMs?: number;
  gitDeps?: GitProbeDeps;
}): CreateWorktreeResult {
  const runGitFn = options.gitDeps?.runGit ?? runGit;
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

  const defaultBranchSync = options.gitDeps
    ? undefined
    : syncDefaultBranchBeforeWorktree(repoRoot, {
        fetchTimeoutMs: options.syncFetchTimeoutMs,
      });

  const baseCommit = (options.gitDeps ? initialHead : getHeadCommit(repoRoot)) ?? initialHead;
  const baseBranch = options.gitDeps
    ? (() => {
        const res = runGitFn(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]);
        if (!res.ok) return null;
        const name = res.stdout.trim();
        return name && name !== "HEAD" ? name : null;
      })()
    : getCurrentBranch(repoRoot);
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
    baseBranch,
    baseCommit,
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
    ["log", "-n", "50", "-p", "--no-merges", `${mergeBase}..${targetHead}`],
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
  commitHash: string | null;
}

/**
 * Inspects a task worktree/branch in a read-only manner to determine whether
 * its changes are already merged/incorporated into `baseBranch` or the parent
 * repo's current branch (including fast-forward, merge commit, rebase,
 * cherry-pick, identical tree/files, or squash-merge), whether the worktree
 * has no commit or uncommitted diff at all, whether both worktree directory
 * and branch are already gone, and whether the parent repository is currently
 * clean/ready for a local Land retry.
 */
export function evaluateWorktreeLandState(options: {
  parentPath: string | null | undefined;
  worktreePath: string | null | undefined;
  worktreeBranch: string | null | undefined;
  baseBranch?: string | null;
  baseCommit?: string | null;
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
  const parentInProgressOperation = skipParentReadiness
    ? null
    : isRepoInProgressOperation(repoRoot);
  const parentDirtyRes = skipParentReadiness
    ? { ok: true, entries: [] as ParentDirtyEntry[] }
    : getParentDirtyEntries(repoRoot);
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
        : evaluateParentCanLandCleanly({
            repoRoot,
            parentHead,
            parentInProgressOperation,
            parentDirtyRes,
            worktreePath: options.worktreePath,
            worktreeExists,
            worktreeDirty,
            inProgressOperation,
            baseCommit: options.baseCommit,
          });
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
      parentDirty,
      parentInProgressOperation,
      parentCanLandCleanly: true,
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
      parentDirty,
      parentInProgressOperation,
      parentCanLandCleanly: false,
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
      parentDirty,
      parentInProgressOperation,
      parentCanLandCleanly: true,
      alreadyMerged: false,
      noChanges: true,
      worktreeMissingAndBranchGone: false,
      reason: "no_changes",
      targetBranch: parentBranch ?? options.baseBranch ?? null,
      commitHash: parentHead ?? baseBranchHead ?? baseCommitResolved,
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
      commitHash: baseBranchHead,
    };
  }

  const parentCanLandCleanly = skipParentReadiness
    ? false
    : evaluateParentCanLandCleanly({
        repoRoot,
        parentHead,
        parentInProgressOperation,
        parentDirtyRes,
        worktreePath: options.worktreePath,
        worktreeExists,
        worktreeDirty: false,
        inProgressOperation: null,
        baseCommit: options.baseCommit,
      });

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
  //    or gating on parent repo dirtiness or remote push.
  const landEval = evaluateWorktreeLandState({
    parentPath: repoRoot,
    worktreePath,
    worktreeBranch,
    baseBranch,
    baseCommit,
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
    const error = cleanup(true);
    if (error) return error;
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
    // 親側で同じパスの追跡が始まると、リベースが ignored ファイルを置き換えることがある。
    try {
      preserveReportArtifacts();
    } catch (err) {
      return { ok: false, mode, action: "error", targetBranch, message: String(err) };
    }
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
  const cleanupError = cleanup(true);
  if (cleanupError) return { ...cleanupError, targetBranch, commitHash: landedCommit };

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
    ["log", "-n", "50", "-p", "--no-merges", `${mergeBase}..${targetHead}`],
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
  /** Compact signature representing parent HEAD + dirty paths (used to skip redundant re-checks) */
  stateSignature: string;
}

export async function captureParentRepoLandContextAsync(
  parentPath: string,
  options?: { skipParentReadinessCheck?: boolean; knownRepoRoot?: string },
): Promise<ParentRepoLandContext | null> {
  if (!parentPath) return null;
  const repoRoot = options?.knownRepoRoot ?? (await getRepoRootAsync(parentPath));
  if (!repoRoot) return null;

  const skipParentReadiness = Boolean(options?.skipParentReadinessCheck);
  const [parentBranch, parentHead, parentInProgressOperation, parentDirtyRes, caseInsensitive] =
    await Promise.all([
      getCurrentBranchAsync(repoRoot),
      getHeadCommitAsync(repoRoot),
      skipParentReadiness ? Promise.resolve(null) : isRepoInProgressOperationAsync(repoRoot),
      skipParentReadiness
        ? Promise.resolve({ ok: true, entries: [] as ParentDirtyEntry[] })
        : getParentDirtyEntriesAsync(repoRoot),
      skipParentReadiness ? Promise.resolve(false) : isRepoCaseInsensitiveAsync(repoRoot),
    ]);

  const parentDirty = parentDirtyRes.ok && parentDirtyRes.entries.length > 0;
  const dirtySig = parentDirtyRes.ok
    ? parentDirtyRes.entries.map((e) => `${e.statusCode}:${e.path}`).join("\0")
    : "err";
  const stateSignature = `${parentBranch ?? ""}|${parentHead ?? ""}|${parentInProgressOperation ?? ""}|${dirtySig}`;

  return {
    repoRoot,
    parentBranch,
    parentHead,
    parentInProgressOperation,
    parentDirtyRes,
    parentDirty,
    caseInsensitive,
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
    });
  }
  if (!parentCtx) {
    return emptyResult;
  }

  const {
    repoRoot,
    parentBranch,
    parentHead,
    parentInProgressOperation,
    parentDirtyRes,
    parentDirty,
    caseInsensitive,
  } = parentCtx;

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
        : await evaluateParentCanLandCleanlyAsync({
            repoRoot,
            parentHead,
            parentInProgressOperation,
            parentDirtyRes,
            caseInsensitive,
            worktreePath: options.worktreePath,
            worktreeExists,
            worktreeDirty,
            inProgressOperation,
            baseCommit: options.baseCommit,
          });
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
      parentDirty,
      parentInProgressOperation,
      parentCanLandCleanly: true,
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
      parentDirty,
      parentInProgressOperation,
      parentCanLandCleanly: false,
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
      parentDirty,
      parentInProgressOperation,
      parentCanLandCleanly: true,
      alreadyMerged: false,
      noChanges: true,
      worktreeMissingAndBranchGone: false,
      reason: "no_changes",
      targetBranch: parentBranch ?? options.baseBranch ?? null,
      commitHash: parentHead ?? baseBranchHead ?? baseCommitResolved,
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
      commitHash: baseBranchHead,
    };
  }

  const parentCanLandCleanly = skipParentReadiness
    ? false
    : await evaluateParentCanLandCleanlyAsync({
        repoRoot,
        parentHead,
        parentInProgressOperation,
        parentDirtyRes,
        caseInsensitive,
        worktreePath: options.worktreePath,
        worktreeExists,
        worktreeDirty: false,
        inProgressOperation: null,
        baseCommit: options.baseCommit,
      });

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
    targetBranch: parentBranch ?? options.baseBranch ?? null,
    commitHash: parentHead,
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
  skipTargetBranchSuggestion?: boolean;
}): Promise<TaskWorktreeStatus> {
  const hasWorktree = Boolean(options.worktreePath && options.worktreeBranch);
  const worktreePath = options.worktreePath ?? null;
  const ghAvailable = Boolean(resolveGhExecutable());

  // Wave 1: inspect worktree existence (+ worktree status/log immediately when baseCommit is known)
  // in parallel with parent repo root/branch/status lookup.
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
          };
        }
        const needFallbackHead = Boolean(worktreePath && !options.baseCommit);
        const [rawBranch, parentPorcelain, parentHead] = await Promise.all([
          getGitBranchFastAsync(repoRoot),
          getPorcelainStatusAsync(repoRoot),
          needFallbackHead ? getHeadCommitAsync(repoRoot) : Promise.resolve(null),
        ]);
        const parentBranch = rawBranch && rawBranch !== "HEAD" ? rawBranch : null;
        return { repoRoot, parentBranch, parentPorcelain, parentHead };
      })
    : Promise.resolve({
        repoRoot: null as string | null,
        parentBranch: null as string | null,
        parentPorcelain: [] as string[],
        parentHead: null as string | null,
      });

  const [wtInfo, parentInfo] = await Promise.all([
    worktreeInspectionPromise,
    parentInspectionPromise,
  ]);

  const { repoRoot, parentBranch, parentPorcelain, parentHead } = parentInfo;
  const parentDirty = parentPorcelain.length > 0;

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
    if (await isProtectedDefaultBranchAsync(repoRoot, parentBranch)) {
      return computeFeatureBranchNameAsync(
        repoRoot,
        options.taskTitle,
        options.taskNumber,
        options.taskId,
      );
    }
    return parentBranch;
  })();

  const aheadPromise =
    wtInfo.exists && worktreePath
      ? wtInfo.prefetchedAhead !== null
        ? Promise.resolve(wtInfo.prefetchedAhead)
        : getCommitsAheadLogAsync(worktreePath, options.baseCommit || parentHead)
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
