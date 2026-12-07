import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  expandHomePath,
  isLeadingSlashWindowsDrivePath,
  isWithinDirectoryCrossPlatform,
  parseFileUrlToLocalPath,
  stripLeadingSlashBeforeWindowsDrive,
} from "./platform.js";

export type LocalFileErrorCode =
  | "invalid"
  | "not_found"
  | "forbidden"
  | "too_large"
  | "io_error";

export type ResolvedLocalPath =
  | { ok: true; filePath: string }
  | { ok: false; error: string };

/**
 * Expands a leading `~`, `~/`, or `~\` to `homeDir` (defaulting to `os.homedir()`).
 */
export function expandLocalHomePath(rawPath: string, homeDir: string = os.homedir()): string {
  return expandHomePath(rawPath, homeDir);
}

/**
 * Resolves symlinks via `fs.realpathSync` and returns `null` if the path does not exist
 * or cannot be accessed.
 */
export function safeRealpath(candidate: string): string | null {
  try {
    return fs.realpathSync(candidate);
  } catch {
    return null;
  }
}

/**
 * Walks upward from `startDir` looking for a `.git` entry and returns the enclosing
 * repository root, or `null` if none is found.
 */
export function findGitRoot(startDir: string): string | null {
  let current = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(current, ".git"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

/**
 * Resolves `baseFilePath` (which may be a `file://` URL, `~`-prefixed path, absolute file path,
 * or existing directory path) to its effective base directory.
 */
export function resolveBaseDirectory(
  baseFilePath?: string,
  homeDir: string = os.homedir(),
): string | null {
  const trimmed = baseFilePath?.trim();
  if (!trimmed || trimmed.includes("\0")) return null;
  let candidate: string;
  if (/^file:\/\//i.test(trimmed)) {
    const parsed = parseFileUrlToLocalPath(trimmed);
    if (!parsed) return null;
    candidate = path.resolve(parsed.filePath);
  } else {
    const expanded = expandLocalHomePath(stripLeadingSlashBeforeWindowsDrive(trimmed), homeDir);
    if (!path.isAbsolute(expanded)) return null;
    candidate = path.resolve(expanded);
  }
  try {
    if (fs.statSync(candidate).isDirectory()) {
      return candidate;
    }
  } catch {
    // Non-existent path (e.g. virtual /repo/__task_report__.md): use parent directory
  }
  return path.dirname(candidate);
}

/**
 * Resolves a raw path (expanding `~` and stripping leading Windows drive slashes)
 * against `baseDir` if it is not already absolute.
 */
export function resolveCandidatePath(
  rawPath: string,
  baseDir: string | null,
  homeDir: string = os.homedir(),
): string | null {
  const expanded = expandLocalHomePath(stripLeadingSlashBeforeWindowsDrive(rawPath), homeDir);
  if (path.isAbsolute(expanded)) {
    return path.resolve(expanded);
  }
  if (baseDir) {
    return path.resolve(baseDir, expanded);
  }
  return null;
}

/**
 * Strips trailing `?query` and `#hash` suffixes unless a literal file with that exact
 * name exists on disk.
 */
export function stripQueryAndHashIfNotLiteral(
  rawPath: string,
  baseDir: string | null,
  homeDir: string = os.homedir(),
): string {
  const normalized = stripLeadingSlashBeforeWindowsDrive(rawPath);
  const queryIdx = normalized.indexOf("?");
  const hashIdx = normalized.indexOf("#");
  const cutIndices = [queryIdx, hashIdx].filter((idx) => idx > 0);
  if (cutIndices.length === 0) {
    return normalized;
  }

  const literalCandidate = resolveCandidatePath(normalized, baseDir, homeDir);
  if (literalCandidate && fs.existsSync(literalCandidate)) {
    return normalized;
  }

  return normalized.slice(0, Math.min(...cutIndices));
}

/**
 * Safely percent-decodes `candidate` if it contains `%`, rejecting NUL bytes and
 * malformed percent sequences.
 */
export function tryDecodePercentPath(candidate: string): string | null {
  if (!candidate.includes("%")) return null;
  try {
    const decoded = decodeURIComponent(candidate);
    if (decoded.includes("\0")) return null;
    return decoded;
  } catch {
    return null;
  }
}

/**
 * Resolves a root-relative path (like `/docs/images/overview.png` or `/src/App.tsx`)
 * against the enclosing git repository root or `baseDir`.
 */
export function resolveRepoRootCandidate(
  pathPart: string,
  baseDir: string,
  options?: {
    decodePercent?: boolean;
    isAllowedPath?: (candidate: string) => boolean;
  },
): string | null {
  const relSegment = pathPart.replace(/^\/+/, "");
  if (!relSegment) return null;

  const candidateRoots: string[] = [];
  const gitRoot = findGitRoot(baseDir);
  if (gitRoot) candidateRoots.push(gitRoot);
  if (!candidateRoots.includes(baseDir)) candidateRoots.push(baseDir);

  const decodePercent = options?.decodePercent ?? true;
  const isAllowedPath = options?.isAllowedPath;

  for (const root of candidateRoots) {
    const literalCandidate = path.resolve(root, relSegment);
    let candidate = literalCandidate;
    if (decodePercent && relSegment.includes("%") && !fs.existsSync(literalCandidate)) {
      const decoded = tryDecodePercentPath(relSegment);
      if (decoded !== null) {
        candidate = path.resolve(root, decoded);
      }
    }
    if (!isWithinDirectoryCrossPlatform(candidate, root)) {
      continue;
    }
    if ((!isAllowedPath || isAllowedPath(candidate)) && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

/**
 * Fallback resolver for GitHub-style repo-root paths (`/assets/demo.png`) when the
 * OS-root path does not exist on disk.
 */
export function resolveRepoRootFallback(
  rawInput: string,
  baseFilePath?: string,
  options?: {
    homeDir?: string;
    isAllowedPath?: (candidate: string) => boolean;
  },
): string | null {
  const trimmed = rawInput.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    /^file:\/\//i.test(trimmed) ||
    isLeadingSlashWindowsDrivePath(trimmed)
  ) {
    return null;
  }
  const homeDir = options?.homeDir ?? os.homedir();
  const baseDir = resolveBaseDirectory(baseFilePath, homeDir);
  if (!baseDir) return null;

  const cleaned = stripQueryAndHashIfNotLiteral(trimmed, baseDir, homeDir);
  return resolveRepoRootCandidate(cleaned, baseDir, {
    decodePercent: true,
    isAllowedPath: options?.isAllowedPath,
  });
}

export interface ResolveLocalTypedPathOptions {
  baseFilePath?: string;
  homeDir?: string;
  emptyPathError: string;
  isAllowedPath: (filePath: string) => boolean;
  unsupportedFormatError: (filePath: string) => string;
}

/**
 * Resolves a local file path or `file://` URL with `~` expansion, `?query`/`#hash` stripping,
 * percent-decoding fallback, and extension allowlist validation.
 */
export function resolveLocalTypedPath(
  input: string,
  options: ResolveLocalTypedPathOptions,
): ResolvedLocalPath {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, error: options.emptyPathError };
  }
  if (trimmed.includes("\0")) {
    return { ok: false, error: "不正なファイルパスです。" };
  }

  const homeDir = options.homeDir ?? os.homedir();
  const baseDir = resolveBaseDirectory(options.baseFilePath, homeDir);
  let resolved: string | null = null;

  if (/^file:\/\//i.test(trimmed)) {
    const parsed = parseFileUrlToLocalPath(trimmed);
    if (!parsed) {
      return { ok: false, error: `file:// URL を解析できません: ${trimmed}` };
    }
    resolved = path.resolve(parsed.filePath);
  } else {
    const cleaned = stripQueryAndHashIfNotLiteral(trimmed, baseDir, homeDir);
    const literalResolved = resolveCandidatePath(cleaned, baseDir, homeDir);
    if (!literalResolved) {
      return { ok: false, error: "絶対パスまたは file:// URL を指定してください。" };
    }

    if (cleaned.includes("%") && !fs.existsSync(literalResolved)) {
      let decoded: string | null = null;
      try {
        decoded = decodeURIComponent(cleaned);
      } catch {
        decoded = null;
      }
      if (decoded !== null) {
        if (decoded.includes("\0")) {
          return { ok: false, error: "不正なファイルパスです。" };
        }
        const decodedResolved = resolveCandidatePath(decoded, baseDir, homeDir);
        resolved = decodedResolved ?? literalResolved;
      } else {
        resolved = literalResolved;
      }
    } else {
      resolved = literalResolved;
    }
  }

  if (!options.isAllowedPath(resolved)) {
    return {
      ok: false,
      error: options.unsupportedFormatError(resolved),
    };
  }

  return { ok: true, filePath: resolved };
}

export interface InspectLocalTypedFileOptions<TMeta extends Record<string, unknown>>
  extends ResolveLocalTypedPathOptions {
  notFoundError: string;
  accessErrorPrefix: string;
  statErrorPrefix: string;
  invalidSymlinkError: string;
  nonRegularFileError?: string;
  extractMeta: (realPath: string) => TMeta | null;
}

export type InspectedLocalTypedFile<TMeta extends Record<string, unknown>> =
  | ({
      ok: true;
      filePath: string;
      realPath: string;
      fileName: string;
      sizeBytes: number;
      mtimeMs: number;
    } & TMeta)
  | {
      ok: false;
      filePath: string;
      error: string;
      errorCode: LocalFileErrorCode;
    };

/**
 * Resolves, symlink-validates (including repo-root fallback), and stats a local media file.
 */
export function inspectLocalTypedFile<TMeta extends Record<string, unknown>>(
  input: string,
  options: InspectLocalTypedFileOptions<TMeta>,
): InspectedLocalTypedFile<TMeta> {
  const resolved = resolveLocalTypedPath(input, options);
  if (!resolved.ok) {
    return { ok: false, filePath: input, error: resolved.error, errorCode: "invalid" };
  }

  let targetPath = resolved.filePath;
  let realPath: string;
  try {
    realPath = fs.realpathSync(targetPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      const repoFallback = resolveRepoRootFallback(input, options.baseFilePath, {
        homeDir: options.homeDir,
        isAllowedPath: options.isAllowedPath,
      });
      if (repoFallback) {
        targetPath = repoFallback;
        try {
          realPath = fs.realpathSync(targetPath);
        } catch (fallbackErr) {
          const fallbackCode = (fallbackErr as NodeJS.ErrnoException)?.code;
          return {
            ok: false,
            filePath: targetPath,
            error: `${options.accessErrorPrefix}: ${(fallbackErr as Error).message}`,
            errorCode: fallbackCode === "EACCES" || fallbackCode === "EPERM" ? "forbidden" : "io_error",
          };
        }
      } else {
        return {
          ok: false,
          filePath: targetPath,
          error: options.notFoundError,
          errorCode: "not_found",
        };
      }
    } else {
      return {
        ok: false,
        filePath: targetPath,
        error: `${options.accessErrorPrefix}: ${(err as Error).message}`,
        errorCode: code === "EACCES" || code === "EPERM" ? "forbidden" : "io_error",
      };
    }
  }

  // Defense in depth: block symlinks pointing to disallowed file types
  const meta = options.extractMeta(realPath);
  if (!meta) {
    return {
      ok: false,
      filePath: targetPath,
      error: options.invalidSymlinkError,
      errorCode: "forbidden",
    };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(realPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return {
      ok: false,
      filePath: targetPath,
      error: `${options.statErrorPrefix}: ${(err as Error).message}`,
      errorCode: code === "EACCES" || code === "EPERM" ? "forbidden" : "io_error",
    };
  }

  if (!stat.isFile()) {
    return {
      ok: false,
      filePath: targetPath,
      error: options.nonRegularFileError ?? "指定されたパスは通常ファイルではありません。",
      errorCode: "invalid",
    };
  }

  return {
    ok: true,
    filePath: targetPath,
    realPath,
    fileName: path.basename(targetPath),
    ...meta,
    sizeBytes: stat.size,
    mtimeMs: stat.mtimeMs,
  };
}

async function pathExistsAsync(candidate: string): Promise<boolean> {
  try {
    await fs.promises.access(candidate);
    return true;
  } catch {
    return false;
  }
}

export async function findGitRootAsync(startDir: string): Promise<string | null> {
  let current = path.resolve(startDir);
  while (true) {
    if (await pathExistsAsync(path.join(current, ".git"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

export async function resolveBaseDirectoryAsync(
  baseFilePath?: string,
  homeDir: string = os.homedir(),
): Promise<string | null> {
  const trimmed = baseFilePath?.trim();
  if (!trimmed || trimmed.includes("\0")) return null;
  let candidate: string;
  if (/^file:\/\//i.test(trimmed)) {
    const parsed = parseFileUrlToLocalPath(trimmed);
    if (!parsed) return null;
    candidate = path.resolve(parsed.filePath);
  } else {
    const expanded = expandLocalHomePath(stripLeadingSlashBeforeWindowsDrive(trimmed), homeDir);
    if (!path.isAbsolute(expanded)) return null;
    candidate = path.resolve(expanded);
  }
  try {
    if ((await fs.promises.stat(candidate)).isDirectory()) {
      return candidate;
    }
  } catch {
    // Non-existent path (e.g. virtual /repo/__task_report__.md): use parent directory
  }
  return path.dirname(candidate);
}

export async function stripQueryAndHashIfNotLiteralAsync(
  rawPath: string,
  baseDir: string | null,
  homeDir: string = os.homedir(),
): Promise<string> {
  const normalized = stripLeadingSlashBeforeWindowsDrive(rawPath);
  const queryIdx = normalized.indexOf("?");
  const hashIdx = normalized.indexOf("#");
  const cutIndices = [queryIdx, hashIdx].filter((idx) => idx > 0);
  if (cutIndices.length === 0) {
    return normalized;
  }

  const literalCandidate = resolveCandidatePath(normalized, baseDir, homeDir);
  if (literalCandidate && (await pathExistsAsync(literalCandidate))) {
    return normalized;
  }

  return normalized.slice(0, Math.min(...cutIndices));
}

export async function resolveRepoRootCandidateAsync(
  pathPart: string,
  baseDir: string,
  options?: {
    decodePercent?: boolean;
    isAllowedPath?: (candidate: string) => boolean;
  },
): Promise<string | null> {
  const relSegment = pathPart.replace(/^\/+/, "");
  if (!relSegment) return null;

  const candidateRoots: string[] = [];
  const gitRoot = await findGitRootAsync(baseDir);
  if (gitRoot) candidateRoots.push(gitRoot);
  if (!candidateRoots.includes(baseDir)) candidateRoots.push(baseDir);

  const decodePercent = options?.decodePercent ?? true;
  const isAllowedPath = options?.isAllowedPath;

  for (const root of candidateRoots) {
    const literalCandidate = path.resolve(root, relSegment);
    let candidate = literalCandidate;
    if (decodePercent && relSegment.includes("%") && !(await pathExistsAsync(literalCandidate))) {
      const decoded = tryDecodePercentPath(relSegment);
      if (decoded !== null) {
        candidate = path.resolve(root, decoded);
      }
    }
    if (!isWithinDirectoryCrossPlatform(candidate, root)) {
      continue;
    }
    if ((!isAllowedPath || isAllowedPath(candidate)) && (await pathExistsAsync(candidate))) {
      return candidate;
    }
  }
  return null;
}

export async function resolveRepoRootFallbackAsync(
  rawInput: string,
  baseFilePath?: string,
  options?: {
    homeDir?: string;
    isAllowedPath?: (candidate: string) => boolean;
  },
): Promise<string | null> {
  const trimmed = rawInput.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    /^file:\/\//i.test(trimmed) ||
    isLeadingSlashWindowsDrivePath(trimmed)
  ) {
    return null;
  }
  const homeDir = options?.homeDir ?? os.homedir();
  const baseDir = await resolveBaseDirectoryAsync(baseFilePath, homeDir);
  if (!baseDir) return null;

  const cleaned = await stripQueryAndHashIfNotLiteralAsync(trimmed, baseDir, homeDir);
  return resolveRepoRootCandidateAsync(cleaned, baseDir, {
    decodePercent: true,
    isAllowedPath: options?.isAllowedPath,
  });
}

export async function resolveLocalTypedPathAsync(
  input: string,
  options: ResolveLocalTypedPathOptions,
): Promise<ResolvedLocalPath> {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, error: options.emptyPathError };
  }
  if (trimmed.includes("\0")) {
    return { ok: false, error: "不正なファイルパスです。" };
  }

  const homeDir = options.homeDir ?? os.homedir();
  const baseDir = await resolveBaseDirectoryAsync(options.baseFilePath, homeDir);
  let resolved: string | null = null;

  if (/^file:\/\//i.test(trimmed)) {
    const parsed = parseFileUrlToLocalPath(trimmed);
    if (!parsed) {
      return { ok: false, error: `file:// URL を解析できません: ${trimmed}` };
    }
    resolved = path.resolve(parsed.filePath);
  } else {
    const cleaned = await stripQueryAndHashIfNotLiteralAsync(trimmed, baseDir, homeDir);
    const literalResolved = resolveCandidatePath(cleaned, baseDir, homeDir);
    if (!literalResolved) {
      return { ok: false, error: "絶対パスまたは file:// URL を指定してください。" };
    }

    if (cleaned.includes("%") && !(await pathExistsAsync(literalResolved))) {
      let decoded: string | null = null;
      try {
        decoded = decodeURIComponent(cleaned);
      } catch {
        decoded = null;
      }
      if (decoded !== null) {
        if (decoded.includes("\0")) {
          return { ok: false, error: "不正なファイルパスです。" };
        }
        const decodedResolved = resolveCandidatePath(decoded, baseDir, homeDir);
        resolved = decodedResolved ?? literalResolved;
      } else {
        resolved = literalResolved;
      }
    } else {
      resolved = literalResolved;
    }
  }

  if (!options.isAllowedPath(resolved)) {
    return {
      ok: false,
      error: options.unsupportedFormatError(resolved),
    };
  }

  return { ok: true, filePath: resolved };
}

/**
 * Async, non-blocking counterpart to `inspectLocalTypedFile`.
 */
export async function inspectLocalTypedFileAsync<TMeta extends Record<string, unknown>>(
  input: string,
  options: InspectLocalTypedFileOptions<TMeta>,
): Promise<InspectedLocalTypedFile<TMeta>> {
  const resolved = await resolveLocalTypedPathAsync(input, options);
  if (!resolved.ok) {
    return { ok: false, filePath: input, error: resolved.error, errorCode: "invalid" };
  }

  let targetPath = resolved.filePath;
  let realPath: string;
  try {
    realPath = await fs.promises.realpath(targetPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      const repoFallback = await resolveRepoRootFallbackAsync(input, options.baseFilePath, {
        homeDir: options.homeDir,
        isAllowedPath: options.isAllowedPath,
      });
      if (repoFallback) {
        targetPath = repoFallback;
        try {
          realPath = await fs.promises.realpath(targetPath);
        } catch (fallbackErr) {
          const fallbackCode = (fallbackErr as NodeJS.ErrnoException)?.code;
          return {
            ok: false,
            filePath: targetPath,
            error: `${options.accessErrorPrefix}: ${(fallbackErr as Error).message}`,
            errorCode: fallbackCode === "EACCES" || fallbackCode === "EPERM" ? "forbidden" : "io_error",
          };
        }
      } else {
        return {
          ok: false,
          filePath: targetPath,
          error: options.notFoundError,
          errorCode: "not_found",
        };
      }
    } else {
      return {
        ok: false,
        filePath: targetPath,
        error: `${options.accessErrorPrefix}: ${(err as Error).message}`,
        errorCode: code === "EACCES" || code === "EPERM" ? "forbidden" : "io_error",
      };
    }
  }

  const meta = options.extractMeta(realPath);
  if (!meta) {
    return {
      ok: false,
      filePath: targetPath,
      error: options.invalidSymlinkError,
      errorCode: "forbidden",
    };
  }

  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(realPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return {
      ok: false,
      filePath: targetPath,
      error: `${options.statErrorPrefix}: ${(err as Error).message}`,
      errorCode: code === "EACCES" || code === "EPERM" ? "forbidden" : "io_error",
    };
  }

  if (!stat.isFile()) {
    return {
      ok: false,
      filePath: targetPath,
      error: options.nonRegularFileError ?? "指定されたパスは通常ファイルではありません。",
      errorCode: "invalid",
    };
  }

  return {
    ok: true,
    filePath: targetPath,
    realPath,
    fileName: path.basename(targetPath),
    ...meta,
    sizeBytes: stat.size,
    mtimeMs: stat.mtimeMs,
  };
}
