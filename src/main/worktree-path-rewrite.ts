import fs from "node:fs";
import path from "node:path";
import type { AgentTask, Project } from "../shared/types.js";
import { getGitRepoRoot, slugifyForBranch } from "./git-worktree.js";
import { parseFileUrlToLocalPath, stripLeadingSlashBeforeWindowsDrive } from "./platform.js";

const UNRESERVED_URI_CHAR_RE = /^[A-Za-z0-9._~-]$/;
const WINDOWS_DRIVE_PREFIX_RE = /^[a-zA-Z]:[\\/]/;
const TASK_DIR_RE = /^task-([a-z0-9]+)(?:-[a-z0-9]+)?$/i;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripTrailingSeparators(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return "";
  // Preserve POSIX root "/" or Windows drive root "C:\" / "C:/"
  if (/^\/+$/.test(trimmed)) return "/";
  if (/^[a-zA-Z]:[\\/]+$/.test(trimmed)) {
    return `${trimmed.slice(0, 2)}${trimmed[2]}`;
  }
  return trimmed.replace(/[\\/]+$/, "");
}

function isWindowsAbsolutePath(rawPath: string): boolean {
  return WINDOWS_DRIVE_PREFIX_RE.test(rawPath);
}

/**
 * Encodes a local filesystem path into a `file://` URL pathname
 * (e.g. `/Users/a/My Repo` -> `/Users/a/My%20Repo`, `C:\My Repo` -> `/C:/My%20Repo`).
 */
export function encodeLocalPathForFileUrlPathname(localPath: string): string {
  const cleaned = stripTrailingSeparators(localPath);
  if (!cleaned) return "";

  if (isWindowsAbsolutePath(cleaned)) {
    const drive = cleaned.slice(0, 2);
    const rest = cleaned.slice(2).replace(/\\/g, "/");
    const encodedRest = rest
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    return `/${drive}${encodedRest}`;
  }

  const forward = cleaned.replace(/\\/g, "/");
  return forward
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

/**
 * Encodes a local filesystem path for percent-encoded non-`file://` Markdown links
 * (e.g. `/Users/a/My Repo` -> `/Users/a/My%20Repo`, `C:/My Repo` -> `C:/My%20Repo`).
 */
function encodeLocalPathForBareUrl(localPath: string): string {
  const cleaned = stripTrailingSeparators(localPath);
  if (!cleaned) return "";

  if (isWindowsAbsolutePath(cleaned)) {
    const drive = cleaned.slice(0, 2);
    const rest = cleaned.slice(2).replace(/\\/g, "/");
    const encodedRest = rest
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    return `${drive}${encodedRest}`;
  }

  const forward = cleaned.replace(/\\/g, "/");
  return forward
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

export function localPathToFileUrl(localPath: string, queryAndHash = ""): string {
  const pathname = encodeLocalPathForFileUrlPathname(localPath);
  if (!pathname) return localPath;
  return `file://${pathname}${queryAndHash}`;
}

function caseInsensitiveHexByte(byte: number): string {
  const hex = byte.toString(16).padStart(2, "0");
  const chars = [...hex].map((ch) =>
    /[a-f]/i.test(ch) ? `[${ch.toLowerCase()}${ch.toUpperCase()}]` : ch,
  );
  return `%${chars.join("")}`;
}

function caseInsensitiveAsciiChar(ch: string): string {
  if (/[a-zA-Z]/.test(ch)) {
    return `[${ch.toLowerCase()}${ch.toUpperCase()}]`;
  }
  return escapeRegExp(ch);
}

/**
 * Builds a regex fragment matching a single path segment in URL-encoded OR raw form
 * (handling `%20`, `%E6%97%A5` with upper/lowercase hex, as well as literal chars).
 */
function buildUrlSegmentPattern(segment: string, caseInsensitiveAscii: boolean): string {
  let pattern = "";
  for (const ch of segment) {
    if (UNRESERVED_URI_CHAR_RE.test(ch)) {
      pattern += caseInsensitiveAscii ? caseInsensitiveAsciiChar(ch) : escapeRegExp(ch);
    } else {
      const encoded = [...Buffer.from(ch, "utf8")].map(caseInsensitiveHexByte).join("");
      const literal = caseInsensitiveAscii ? caseInsensitiveAsciiChar(ch) : escapeRegExp(ch);
      pattern += `(?:${encoded}|${literal})`;
    }
  }
  return pattern;
}

function buildLiteralPathPattern(rawPath: string, caseInsensitiveAscii: boolean): string {
  if (!caseInsensitiveAscii) {
    return escapeRegExp(rawPath);
  }
  let out = "";
  for (const ch of rawPath) {
    out += caseInsensitiveAsciiChar(ch);
  }
  return out;
}

function buildFileUrlPathPattern(worktreePath: string, isWin: boolean): string {
  if (isWin) {
    const driveLetter = worktreePath[0]!;
    const drivePattern = `/*${caseInsensitiveAsciiChar(driveLetter)}(?:%3[aA]|:)`;
    const rest = worktreePath.slice(2).replace(/\\/g, "/");
    const segments = rest.split("/");
    const restPattern = segments
      .map((seg) => buildUrlSegmentPattern(seg, true))
      .join("/");
    return `${drivePattern}${restPattern}`;
  }

  const forward = worktreePath.replace(/\\/g, "/");
  const segments = forward.split("/");
  return segments
    .map((seg) => buildUrlSegmentPattern(seg, false))
    .join("/");
}

function buildEncodedBarePathPattern(worktreePath: string, isWin: boolean): string {
  if (isWin) {
    const driveLetter = worktreePath[0]!;
    const drivePattern = `${caseInsensitiveAsciiChar(driveLetter)}(?:%3[aA]|:)`;
    const rest = worktreePath.slice(2).replace(/\\/g, "/");
    const segments = rest.split("/");
    const restPattern = segments
      .map((seg) => buildUrlSegmentPattern(seg, true))
      .join("/");
    return `${drivePattern}${restPattern}`;
  }

  const forward = worktreePath.replace(/\\/g, "/");
  const segments = forward.split("/");
  return segments
    .map((seg) => buildUrlSegmentPattern(seg, false))
    .join("/");
}

function expandWorktreePathVariants(worktreePath: string): string[] {
  const cleaned = stripTrailingSeparators(worktreePath);
  if (!cleaned) return [];
  const variants = new Set<string>([cleaned]);

  // On macOS, /var -> /private/var and /tmp -> /private/tmp symlinks mean a canonical
  // worktree path under /private/var/... or /private/tmp/... may also appear without /private.
  if (cleaned.startsWith("/private/var/") || cleaned.startsWith("/private/tmp/")) {
    variants.add(cleaned.slice("/private".length));
  }

  // Sort longest first so more specific prefixes always match before shorter aliases
  return [...variants].sort((a, b) => b.length - a.length);
}

// Strict trailing boundary: path separator (raw or encoded), end-of-string, whitespace,
// URL/Markdown/prose delimiter, or a sentence-ending period not followed by a filename char.
// Explicitly rejects `-`, `_`, alphanumeric, or `.ext` continuations (e.g. `task-abc-2`).
const TRAILING_BOUNDARY =
  `(?=$|[/\\\\]|%2[fF]|%5[cC]|[\\s#?)\\]}<>\`"',;:|*。、）」】・]|\\.(?![A-Za-z0-9_-]))`;

const FILE_URL_LEADING_BOUNDARY = `(?<![A-Za-z0-9+.-])`;
const BARE_PATH_LEADING_BOUNDARY = `(?<![A-Za-z0-9_\\\\/.-])`;

interface CompiledWorktreeRewriter {
  regex: RegExp;
  fileUrlTargetPathname: string;
  bareEncodedTarget: string;
  rawForwardTarget: string;
  rawBackslashTarget: string;
  isWin: boolean;
}

function compileWorktreeRewriter(
  worktreePath: string,
  targetRootPath: string,
): CompiledWorktreeRewriter | null {
  const wtClean = stripTrailingSeparators(worktreePath);
  const targetClean = stripTrailingSeparators(targetRootPath);
  if (!wtClean || !targetClean) return null;

  const isWin = isWindowsAbsolutePath(wtClean) || isWindowsAbsolutePath(targetClean);
  const wtCompare = isWin ? wtClean.replace(/\\/g, "/").toLowerCase() : wtClean.replace(/\\/g, "/");
  const targetCompare = isWin
    ? targetClean.replace(/\\/g, "/").toLowerCase()
    : targetClean.replace(/\\/g, "/");
  if (wtCompare === targetCompare) {
    return null;
  }

  const variants = expandWorktreePathVariants(wtClean);
  const rawForwardTarget = targetClean.replace(/\\/g, "/");
  const rawBackslashTarget = targetClean.replace(/\//g, "\\");
  const fileUrlTargetPathname = encodeLocalPathForFileUrlPathname(targetClean);
  const bareEncodedTarget = encodeLocalPathForBareUrl(targetClean);

  const fileUrlBranches = variants.map((v) => buildFileUrlPathPattern(v, isWin));
  const rawWinBranches = isWin
    ? variants.map((v) => buildLiteralPathPattern(v.replace(/\//g, "\\"), true))
    : [];
  const rawForwardBranches = variants.map((v) =>
    buildLiteralPathPattern(v.replace(/\\/g, "/"), isWin),
  );
  const encodedBareBranches = variants
    .filter((v) => encodeLocalPathForBareUrl(v) !== v.replace(/\\/g, "/"))
    .map((v) => buildEncodedBarePathPattern(v, isWin));

  // Single-pass alternation:
  // Group 1: file:// scheme prefix (e.g. "file://" or "file://localhost")
  // Group 2: file:// path match
  // Group 3: Windows backslash raw path match (only when isWin)
  // Group 4: Raw POSIX / forward-slash path match
  // Group 5: Percent-encoded non-file:// path match (when worktree path contains spaces/non-ASCII)
  const parts: string[] = [];

  parts.push(
    `${FILE_URL_LEADING_BOUNDARY}([fF][iI][lL][eE]:\\/\\/(?:[lL][oO][cC][aA][lL][hH][oO][sS][tT])?)(${fileUrlBranches.join("|")})${TRAILING_BOUNDARY}`,
  );

  if (rawWinBranches.length > 0) {
    parts.push(`${BARE_PATH_LEADING_BOUNDARY}(${rawWinBranches.join("|")})${TRAILING_BOUNDARY}`);
  } else {
    // Empty impossible group to keep capture indices stable
    parts.push(`((?!))`);
  }

  parts.push(`${BARE_PATH_LEADING_BOUNDARY}(${rawForwardBranches.join("|")})${TRAILING_BOUNDARY}`);

  if (encodedBareBranches.length > 0) {
    parts.push(
      `${BARE_PATH_LEADING_BOUNDARY}(${encodedBareBranches.join("|")})${TRAILING_BOUNDARY}`,
    );
  } else {
    parts.push(`((?!))`);
  }

  return {
    regex: new RegExp(parts.join("|"), "g"),
    fileUrlTargetPathname,
    bareEncodedTarget,
    rawForwardTarget,
    rawBackslashTarget,
    isWin,
  };
}

/**
 * Rewrites all occurrences of `worktreePath` (both `file://` URL-encoded forms and raw
 * filesystem paths) inside `text` to `targetRootPath`.
 *
 * Strictly enforces path boundaries so sibling worktrees (e.g. `task-<id>-2`), other tasks,
 * and external files (e.g. `~/.gemini/antigravity-cli/brain/...`) are never modified.
 */
export function rewriteWorktreePathsInText(
  text: string,
  worktreePath: string | null | undefined,
  targetRootPath: string | null | undefined,
): string {
  if (!text || !worktreePath || !targetRootPath) {
    return text;
  }

  const compiled = compileWorktreeRewriter(worktreePath, targetRootPath);
  if (!compiled) {
    return text;
  }

  return text.replace(
    compiled.regex,
    (
      fullMatch,
      fileSchemePrefix: string | undefined,
      filePathMatch: string | undefined,
      winBackslashMatch: string | undefined,
      rawForwardMatch: string | undefined,
      encodedBareMatch: string | undefined,
    ) => {
      if (fileSchemePrefix !== undefined && filePathMatch !== undefined) {
        return `${fileSchemePrefix}${compiled.fileUrlTargetPathname}`;
      }
      if (winBackslashMatch !== undefined) {
        return compiled.rawBackslashTarget;
      }
      if (rawForwardMatch !== undefined) {
        return compiled.rawForwardTarget;
      }
      if (encodedBareMatch !== undefined) {
        return compiled.bareEncodedTarget;
      }
      return fullMatch;
    },
  );
}

/**
 * Rewrites worktree paths across user-facing fields of an `AgentTask` in place.
 * Returns `true` if any field changed.
 */
export function rewriteWorktreePathsOnTask(
  task: AgentTask,
  worktreePath: string | null | undefined,
  targetRootPath: string | null | undefined,
): boolean {
  if (!worktreePath || !targetRootPath) return false;
  return rewriteTaskReportPaths(task, (text) =>
    rewriteWorktreePathsInText(text, worktreePath, targetRootPath),
  );
}

export function rewriteTaskReportPaths(
  task: AgentTask,
  rewriteText: (text: string) => string,
  rewritePath: (text: string) => string = rewriteText,
): boolean {
  let changed = false;

  if (typeof task.latestOutput === "string" && task.latestOutput) {
    const next = rewriteText(task.latestOutput);
    if (next !== task.latestOutput) {
      task.latestOutput = next;
      changed = true;
    }
  }

  if (typeof task.finalReport === "string" && task.finalReport) {
    const next = rewriteText(task.finalReport);
    if (next !== task.finalReport) {
      task.finalReport = next;
      changed = true;
    }
  }

  if (typeof task.lastSucceededFinalReport === "string" && task.lastSucceededFinalReport) {
    const next = rewriteText(task.lastSucceededFinalReport);
    if (next !== task.lastSucceededFinalReport) {
      task.lastSucceededFinalReport = next;
      changed = true;
    }
  }

  if (typeof task.previewURL === "string" && task.previewURL) {
    const next = rewritePath(task.previewURL);
    if (next !== task.previewURL) {
      task.previewURL = next;
      changed = true;
    }
  }

  if (Array.isArray(task.progressMessages) && task.progressMessages.length > 0) {
    let progressChanged = false;
    const nextProgress = task.progressMessages.map((entry) => {
      if (typeof entry.text !== "string" || !entry.text) return entry;
      const nextText = rewriteText(entry.text);
      if (nextText === entry.text) return entry;
      progressChanged = true;
      return { ...entry, text: nextText };
    });
    if (progressChanged) {
      task.progressMessages = nextProgress;
      changed = true;
    }
  }

  if (task.pendingUserAction) {
    let actionChanged = false;
    const nextAction = { ...task.pendingUserAction };
    if (typeof nextAction.details === "string" && nextAction.details) {
      const nextDetails = rewriteText(nextAction.details);
      if (nextDetails !== nextAction.details) {
        nextAction.details = nextDetails;
        actionChanged = true;
      }
    }
    if (typeof nextAction.resumeHint === "string" && nextAction.resumeHint) {
      const nextHint = rewriteText(nextAction.resumeHint);
      if (nextHint !== nextAction.resumeHint) {
        nextAction.resumeHint = nextHint;
        actionChanged = true;
      }
    }
    if (actionChanged) {
      task.pendingUserAction = nextAction;
      changed = true;
    }
  }

  if (Array.isArray(task.subagents) && task.subagents.length > 0) {
    let subChanged = false;
    const nextSubagents = task.subagents.map((sub) => {
      if (typeof sub.outputPreview !== "string" || !sub.outputPreview) return sub;
      const nextPreview = rewriteText(sub.outputPreview);
      if (nextPreview === sub.outputPreview) return sub;
      subChanged = true;
      return { ...sub, outputPreview: nextPreview };
    });
    if (subChanged) {
      task.subagents = nextSubagents;
      changed = true;
    }
  }

  return changed;
}

export interface DeletedWorktreeFallbackOptions {
  worktreesBaseDir: string;
  projects: readonly Pick<Project, "id" | "name" | "path">[];
  tasks?: readonly Pick<AgentTask, "id" | "projectId" | "projectPath" | "worktreePath">[];
  resolveRepoRoot?: (projectPath: string) => string | null;
}

function isWithinDir(candidatePath: string, rootDir: string): boolean {
  const rel = path.relative(rootDir, candidatePath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function safeCanonicalPath(dirPath: string): string {
  try {
    return fs.realpathSync(dirPath);
  } catch {
    return path.resolve(dirPath);
  }
}

function normalizeWorktreesBaseCandidates(worktreesBaseDir: string): string[] {
  const candidates = new Set<string>();
  const resolved = path.resolve(worktreesBaseDir);
  candidates.add(resolved);
  const canonical = safeCanonicalPath(resolved);
  candidates.add(canonical);
  if (canonical.startsWith("/private/var/") || canonical.startsWith("/private/tmp/")) {
    candidates.add(canonical.slice("/private".length));
  }
  return [...candidates];
}

function extractRelativeFromWorktreesBase(
  localPath: string,
  worktreesBaseCandidates: readonly string[],
): { baseDir: string; relPath: string } | null {
  const resolvedTarget = path.resolve(localPath);
  const targetVariants = [resolvedTarget];
  if (resolvedTarget.startsWith("/private/var/") || resolvedTarget.startsWith("/private/tmp/")) {
    targetVariants.push(resolvedTarget.slice("/private".length));
  }

  for (const baseDir of worktreesBaseCandidates) {
    for (const candidateTarget of targetVariants) {
      const rel = path.relative(baseDir, candidateTarget);
      if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
        return { baseDir, relPath: rel };
      }
    }
  }
  return null;
}

function splitQueryAndHashFromRawPath(rawPath: string): { pathPart: string; suffix: string } {
  const qIdx = rawPath.indexOf("?");
  const hIdx = rawPath.indexOf("#");
  if (qIdx !== -1 || hIdx !== -1) {
    const cut = qIdx === -1 ? hIdx : hIdx === -1 ? qIdx : Math.min(qIdx, hIdx);
    return {
      pathPart: rawPath.slice(0, cut),
      suffix: rawPath.slice(cut),
    };
  }
  const colonLineMatch = /^(.+?)(:\d+(?::\d+)?)$/.exec(rawPath);
  if (colonLineMatch) {
    return {
      pathPart: colonLineMatch[1]!,
      suffix: colonLineMatch[2]!,
    };
  }
  return { pathPart: rawPath, suffix: "" };
}

/**
 * Safety-net fallback resolver for clicks/reads of already-persisted local paths or `file://` URLs
 * pointing inside a Conductor task worktree that has since been deleted (e.g. after Land).
 *
 * Guarantees:
 * - Returns `input` untouched if the target path already exists on disk.
 * - Returns `input` untouched if the path is outside `worktreesBaseDir` (e.g. brain artifacts).
 * - Returns `input` untouched if the worktree directory itself still exists on disk.
 * - Only redirects to a candidate path inside a matching registered project/repo root that
 *   actually exists on disk and does not escape the root directory.
 */
export function resolveDeletedWorktreeFallback(
  input: string,
  options: DeletedWorktreeFallbackOptions,
): string {
  const trimmed = input.trim();
  if (!trimmed || trimmed.includes("\0") || !options.worktreesBaseDir?.trim()) {
    return input;
  }

  const isFileUrl = /^file:\/\//i.test(trimmed);
  let localPath: string;
  let queryAndHash = "";

  if (isFileUrl) {
    const parsed = parseFileUrlToLocalPath(trimmed);
    if (!parsed?.filePath) {
      return input;
    }
    localPath = parsed.filePath;
    try {
      const urlObj = new URL(trimmed);
      queryAndHash = `${urlObj.search}${urlObj.hash}`;
    } catch {
      queryAndHash = parsed.hash ? `#${parsed.hash}` : "";
    }
  } else {
    const strippedWin = stripLeadingSlashBeforeWindowsDrive(trimmed);
    if (fs.existsSync(strippedWin)) {
      return input;
    }
    const split = splitQueryAndHashFromRawPath(strippedWin);
    let candidate = split.pathPart;
    queryAndHash = split.suffix;
    if (candidate.includes("%") && !fs.existsSync(candidate)) {
      try {
        const decoded = decodeURIComponent(candidate);
        if (!decoded.includes("\0")) {
          candidate = decoded;
        }
      } catch {
        // keep literal candidate
      }
    }
    if (!path.isAbsolute(candidate)) {
      return input;
    }
    localPath = candidate;
  }

  // Fast path: if the target file/dir already exists, never redirect
  if (fs.existsSync(localPath)) {
    return input;
  }

  const baseCandidates = normalizeWorktreesBaseCandidates(options.worktreesBaseDir);
  const extracted = extractRelativeFromWorktreesBase(localPath, baseCandidates);
  if (!extracted) {
    return input;
  }

  const segments = extracted.relPath.split(/[\\/]+/).filter(Boolean);
  if (segments.length < 2) {
    return input;
  }

  const projectSlug = segments[0]!;
  const taskDir = segments[1]!;
  const taskMatch = TASK_DIR_RE.exec(taskDir);
  if (!taskMatch) {
    return input;
  }

  // Never fall back if the worktree root directory itself still exists on disk
  const worktreeRootDir = path.join(extracted.baseDir, projectSlug, taskDir);
  if (fs.existsSync(worktreeRootDir)) {
    return input;
  }

  const shortId = taskMatch[1]!.toLowerCase();
  const subpathSegments = segments.slice(2);
  const resolveRepoRoot = options.resolveRepoRoot ?? getGitRepoRoot;
  const candidateRoots: string[] = [];
  const seenRoots = new Set<string>();

  const addCandidateRoot = (rawRoot: string | null | undefined) => {
    const clean = rawRoot?.trim();
    if (!clean) return;
    const resolved = path.resolve(clean);
    const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    if (seenRoots.has(key)) return;
    seenRoots.add(key);
    candidateRoots.push(resolved);
  };

  // Priority 0: Layer-2 land worktree directory (where feature-branch tasks land)
  addCandidateRoot(safeCanonicalPath(path.join(extracted.baseDir, projectSlug, "land")));

  // Priority 1: Exact task ID prefix match
  for (const task of options.tasks ?? []) {
    if (!task.projectPath) continue;
    const taskShortId = task.id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toLowerCase();
    if (taskShortId === shortId) {
      addCandidateRoot(resolveRepoRoot(task.projectPath));
      addCandidateRoot(task.projectPath);
    }
  }

  // Priority 2: Registered project matching projectSlug
  for (const project of options.projects) {
    if (!project.path) continue;
    const nameSlug = slugifyForBranch(project.name, "project");
    const baseSlug = slugifyForBranch(path.basename(project.path), "project");
    if (nameSlug === projectSlug || baseSlug === projectSlug) {
      addCandidateRoot(resolveRepoRoot(project.path));
      addCandidateRoot(project.path);
    }
  }

  for (const rootDir of candidateRoots) {
    const mapped =
      subpathSegments.length > 0
        ? path.resolve(rootDir, ...subpathSegments)
        : path.resolve(rootDir);
    if (!isWithinDir(mapped, rootDir)) {
      continue;
    }
    if (fs.existsSync(mapped)) {
      return isFileUrl ? localPathToFileUrl(mapped, queryAndHash) : `${mapped}${queryAndHash}`;
    }
  }

  return input;
}
