import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  detectCodeLanguageLabel,
  isBufferLikelyBinary,
  MAX_TEXT_FILE_BYTES,
} from "../shared/file-tree.js";
import { getMimeTypeForImagePath } from "./image-viewer.js";
import { isAllowedMarkdownExtension } from "./markdown-viewer.js";
import { getMimeTypeForVideoPath } from "./media-viewer.js";
import {
  isLeadingSlashWindowsDrivePath,
  isWithinDirectoryCrossPlatform,
  parseFileUrlToLocalPath,
  stripLeadingSlashBeforeWindowsDrive,
} from "./platform.js";

export const MAX_REMOTE_TEXT_PREVIEW_BYTES = MAX_TEXT_FILE_BYTES; // 512 KB snippet cap for JSON text preview
const BINARY_PROBE_BYTES = 8 * 1024; // 8 KB probe for binary detection without reading huge files

export function isHtmlFilePath(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return ext === ".html" || ext === ".htm";
}

export type RemoteRawAssetResult =
  | {
      ok: true;
      realPath: string;
      filePath: string;
      fileName: string;
      sizeBytes: number;
      mtimeMs: number;
      mimeType: string;
    }
  | {
      ok: false;
      filePath: string;
      error: string;
      errorCode: RemoteFileErrorCode;
    };

const RAW_ASSET_MIME_BY_EXT: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".cjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".eot": "application/vnd.ms-fontobject",
  ".txt": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".wasm": "application/wasm",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
};

function getMimeTypeForRawAsset(filePath: string): string {
  const imageMime = getMimeTypeForImagePath(filePath);
  if (imageMime) return imageMime;
  const videoMime = getMimeTypeForVideoPath(filePath);
  if (videoMime) return videoMime;
  const ext = path.extname(filePath).toLowerCase();
  return RAW_ASSET_MIME_BY_EXT[ext] ?? "application/octet-stream";
}

export type RemoteFileErrorCode =
  | "invalid"
  | "not_found"
  | "forbidden"
  | "too_large"
  | "io_error";

export type RemoteFileKind = "markdown" | "code" | "image" | "video" | "binary";

export interface RemoteFileLineRange {
  startLine: number | null;
  endLine: number | null;
  hash: string | null;
}

export type RemoteFileReadResult =
  | {
      ok: true;
      kind: RemoteFileKind;
      filePath: string;
      fileName: string;
      sizeBytes: number;
      mtimeMs: number;
      mimeType?: string;
      language?: string;
      content?: string;
      lineCount?: number;
      truncated?: boolean;
      startLine?: number | null;
      endLine?: number | null;
      hash?: string | null;
      mediaUrl?: string;
      rawUrl?: string;
    }
  | {
      ok: false;
      filePath: string;
      error: string;
      errorCode: RemoteFileErrorCode;
    };

export type RemoteFileContentMode = "full" | "preview" | "none";

export interface InspectRemoteFileOptions {
  baseFilePath?: string;
  /** Additional explicitly permitted root directories (e.g. registered Conductor project/worktree paths). */
  allowedRoots?: readonly string[];
  /** Override home directory (used in tests). */
  homeDir?: string;
  /** Override temp directory (used in tests). */
  tmpDir?: string;
  /**
   * Controls how text/HTML file content is included in JSON responses:
   * - `"full"` (default): full HTML content (no size cap); non-HTML text capped to 512 KB preview.
   * - `"preview"`: caps JSON `content` to 512 KB even for HTML so large reports stream via `rawUrl`.
   * - `"none"`: omits `content` (metadata + `rawUrl` only).
   */
  contentMode?: RemoteFileContentMode;
}

const SENSITIVE_HOME_SUBDIRS = [
  ".ssh",
  ".gnupg",
  ".aws",
  ".kube",
  path.join("Library", "Keychains"),
  path.join("AppData", "Roaming", "Microsoft", "Credentials"),
  path.join("AppData", "Local", "Microsoft", "Credentials"),
  path.join("AppData", "Roaming", "Microsoft", "Protect"),
  path.join("AppData", "Local", "Microsoft", "Vault"),
];

function expandHomePath(rawPath: string, homeDir: string): string {
  if (rawPath === "~") return homeDir;
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return path.join(homeDir, rawPath.slice(2));
  }
  return rawPath;
}

function isWithinDirectory(targetPath: string, rootDir: string): boolean {
  return isWithinDirectoryCrossPlatform(targetPath, rootDir);
}

function safeRealpath(candidate: string): string | null {
  try {
    return fs.realpathSync(candidate);
  } catch {
    return null;
  }
}

function findGitRoot(startDir: string): string | null {
  let current = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(current, ".git"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function resolveBaseDirectory(baseFilePath: string | undefined, homeDir: string): string | null {
  const trimmed = baseFilePath?.trim();
  if (!trimmed || trimmed.includes("\0")) return null;
  let candidate: string;
  if (/^file:\/\//i.test(trimmed)) {
    const parsed = parseFileUrlToLocalPath(trimmed);
    if (!parsed) return null;
    candidate = path.resolve(parsed.filePath);
  } else {
    const expanded = expandHomePath(stripLeadingSlashBeforeWindowsDrive(trimmed), homeDir);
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

export function parseLineRangeHash(hash: string | null | undefined): RemoteFileLineRange {
  const raw = hash?.trim() ?? "";
  if (!raw) {
    return { startLine: null, endLine: null, hash: null };
  }
  const cleaned = raw.startsWith("#") ? raw.slice(1).trim() : raw;
  if (!cleaned) {
    return { startLine: null, endLine: null, hash: null };
  }
  // Supports #L10, #L10-L25, #L10-25, #10-25
  const match = /^L?(\d+)(?:-L?(\d+))?$/i.exec(cleaned);
  if (match) {
    const start = Number.parseInt(match[1], 10);
    const end = match[2] ? Number.parseInt(match[2], 10) : start;
    if (Number.isFinite(start) && start > 0) {
      const normalizedEnd = Number.isFinite(end) && end >= start ? end : start;
      return { startLine: start, endLine: normalizedEnd, hash: cleaned };
    }
  }
  return { startLine: null, endLine: null, hash: cleaned };
}

function extractPathAndFragment(
  rawInput: string,
  baseDir: string | null,
  homeDir: string,
): { ok: true; pathPart: string; isFileUrl: boolean; lineRange: RemoteFileLineRange } | { ok: false; error: string } {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: "ファイルパスが空です。" };
  }
  if (trimmed.includes("\0")) {
    return { ok: false, error: "不正なファイルパスです。" };
  }

  if (/^file:\/\//i.test(trimmed)) {
    const parsed = parseFileUrlToLocalPath(trimmed);
    if (!parsed) {
      return { ok: false, error: `file:// URL を解析できません: ${trimmed}` };
    }
    const lineRange = parseLineRangeHash(parsed.hash);
    return { ok: true, pathPart: parsed.filePath, isFileUrl: true, lineRange };
  }

  const normalizedInput = stripLeadingSlashBeforeWindowsDrive(trimmed);
  const isWinDrive = /^[a-zA-Z]:[\\/]/.test(normalizedInput);
  if (!isWinDrive && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(normalizedInput)) {
    return { ok: false, error: "未対応の URI スキームです。" };
  }

  // Strip ?query / #fragment unless a literal file with that exact name exists on disk
  let pathPart = normalizedInput;
  let lineRange: RemoteFileLineRange = { startLine: null, endLine: null, hash: null };

  const hashIdx = normalizedInput.indexOf("#");
  const queryIdx = normalizedInput.indexOf("?");
  if (hashIdx > 0 || queryIdx > 0) {
    const expandedLiteral = expandHomePath(normalizedInput, homeDir);
    const literalCandidate = path.isAbsolute(expandedLiteral)
      ? path.resolve(expandedLiteral)
      : baseDir
        ? path.resolve(baseDir, expandedLiteral)
        : null;
    if (!literalCandidate || !fs.existsSync(literalCandidate)) {
      if (hashIdx > 0) {
        lineRange = parseLineRangeHash(normalizedInput.slice(hashIdx + 1));
        pathPart = normalizedInput.slice(0, hashIdx);
      }
      const qIdx = pathPart.indexOf("?");
      if (qIdx > 0) {
        pathPart = pathPart.slice(0, qIdx);
      }
    }
  }

  // Also support trailing :line or :line:col syntax (e.g. src/App.tsx:42:10) when not a literal file
  const colonLineMatch = /^(.+?):(\d+)(?::(\d+))?$/.exec(pathPart);
  if (colonLineMatch && lineRange.startLine === null) {
    const withoutColon = colonLineMatch[1];
    const expandedLiteral = expandHomePath(pathPart, homeDir);
    const literalCandidate = path.isAbsolute(expandedLiteral)
      ? path.resolve(expandedLiteral)
      : baseDir
        ? path.resolve(baseDir, expandedLiteral)
        : null;
    if (!literalCandidate || !fs.existsSync(literalCandidate)) {
      const lineNum = Number.parseInt(colonLineMatch[2], 10);
      if (Number.isFinite(lineNum) && lineNum > 0) {
        pathPart = withoutColon;
        lineRange = { startLine: lineNum, endLine: lineNum, hash: `L${lineNum}` };
      }
    }
  }

  return { ok: true, pathPart, isFileUrl: false, lineRange };
}

function isInsideSensitiveHomeDir(realPath: string, realHomeDir: string | null): boolean {
  if (!realHomeDir) return false;
  for (const rel of SENSITIVE_HOME_SUBDIRS) {
    const blocked = path.resolve(realHomeDir, rel);
    const realBlocked = safeRealpath(blocked) ?? blocked;
    if (isWithinDirectory(realPath, realBlocked)) {
      return true;
    }
  }
  return false;
}

function collectAllowedRealRoots(options: InspectRemoteFileOptions, homeDir: string, tmpDir: string): string[] {
  const roots = new Set<string>();
  const addRoot = (raw: string | undefined | null) => {
    const trimmed = raw?.trim();
    if (!trimmed) return;
    const expanded = expandHomePath(trimmed, homeDir);
    if (!path.isAbsolute(expanded)) return;
    const resolved = path.resolve(expanded);
    const real = safeRealpath(resolved) ?? resolved;
    roots.add(real);
  };

  addRoot(homeDir);
  addRoot(tmpDir);
  if (process.platform === "darwin") {
    addRoot("/tmp");
    addRoot("/private/tmp");
  }
  for (const r of options.allowedRoots ?? []) {
    addRoot(r);
  }
  return Array.from(roots);
}

function tryDecodePercentPath(candidate: string): string | null {
  if (!candidate.includes("%")) return null;
  try {
    const decoded = decodeURIComponent(candidate);
    if (decoded.includes("\0")) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function inspectAndReadRemoteFile(
  rawInput: string,
  options: InspectRemoteFileOptions = {},
): RemoteFileReadResult {
  const homeDir = path.resolve(options.homeDir ?? os.homedir());
  const tmpDir = path.resolve(options.tmpDir ?? os.tmpdir());
  const baseDir = resolveBaseDirectory(options.baseFilePath, homeDir);

  const parsed = extractPathAndFragment(rawInput, baseDir, homeDir);
  if (!parsed.ok) {
    return { ok: false, filePath: rawInput, error: parsed.error, errorCode: "invalid" };
  }

  const { pathPart, isFileUrl, lineRange } = parsed;
  const expanded = expandHomePath(pathPart, homeDir);
  const isAbsoluteInput = isFileUrl || path.isAbsolute(expanded);

  let targetPath: string;
  let relativeBoundaryRoots: string[] | null = null;

  if (isAbsoluteInput) {
    let candidate = path.resolve(expanded);
    if (!isFileUrl && !fs.existsSync(candidate)) {
      const decodedRaw = tryDecodePercentPath(expanded);
      const decoded = decodedRaw ? stripLeadingSlashBeforeWindowsDrive(decodedRaw) : null;
      if (decoded && path.isAbsolute(decoded)) {
        const decodedCandidate = path.resolve(decoded);
        if (fs.existsSync(decodedCandidate)) {
          candidate = decodedCandidate;
        }
      }
    }
    // Repo-root fallback for root-relative markdown links like `/src/App.tsx` when baseDir exists
    if (
      !isFileUrl &&
      !fs.existsSync(candidate) &&
      pathPart.startsWith("/") &&
      !pathPart.startsWith("//") &&
      !isLeadingSlashWindowsDrivePath(pathPart) &&
      baseDir
    ) {
      const relSegment = pathPart.replace(/^\/+/, "");
      const candidateRoots: string[] = [];
      const gitRoot = findGitRoot(baseDir);
      if (gitRoot) candidateRoots.push(gitRoot);
      if (!candidateRoots.includes(baseDir)) candidateRoots.push(baseDir);
      for (const root of candidateRoots) {
        const repoCandidate = path.resolve(root, relSegment);
        if (isWithinDirectory(repoCandidate, root) && fs.existsSync(repoCandidate)) {
          candidate = repoCandidate;
          break;
        }
      }
    }
    targetPath = candidate;
  } else {
    if (!baseDir) {
      return {
        ok: false,
        filePath: rawInput,
        error: "相対ファイルパスを解決するための基準ディレクトリがありません。",
        errorCode: "invalid",
      };
    }

    const gitRoot = findGitRoot(baseDir);
    const boundaryRoots: string[] = [];
    if (gitRoot) boundaryRoots.push(safeRealpath(gitRoot) ?? gitRoot);
    const realBaseDir = safeRealpath(baseDir) ?? baseDir;
    if (!boundaryRoots.includes(realBaseDir)) boundaryRoots.push(realBaseDir);
    relativeBoundaryRoots = boundaryRoots;

    let candidate = path.resolve(baseDir, expanded);
    if (!fs.existsSync(candidate)) {
      const decoded = tryDecodePercentPath(expanded);
      if (decoded) {
        const decodedCandidate = path.resolve(baseDir, decoded);
        if (fs.existsSync(decodedCandidate)) {
          candidate = decodedCandidate;
        }
      }
    }
    // Also check relative to gitRoot if baseDir is a subdirectory inside the same repo
    if (!fs.existsSync(candidate) && gitRoot && gitRoot !== baseDir) {
      const gitCandidate = path.resolve(gitRoot, expanded);
      if (isWithinDirectory(gitCandidate, gitRoot) && fs.existsSync(gitCandidate)) {
        candidate = gitCandidate;
      }
    }

    // Immediate lexical traversal guard for relative paths before touching disk
    const lexicalWithinBoundary =
      isWithinDirectory(candidate, baseDir) ||
      (gitRoot !== null && isWithinDirectory(candidate, gitRoot));
    if (!lexicalWithinBoundary) {
      return {
        ok: false,
        filePath: candidate,
        error: "基準ディレクトリ外のパスにはアクセスできません。",
        errorCode: "forbidden",
      };
    }

    targetPath = candidate;
  }

  let realPath: string;
  try {
    realPath = fs.realpathSync(targetPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return {
        ok: false,
        filePath: targetPath,
        error: "ファイルが見つかりません。",
        errorCode: "not_found",
      };
    }
    return {
      ok: false,
      filePath: targetPath,
      error: `ファイルにアクセスできません: ${(err as Error).message}`,
      errorCode: code === "EACCES" || code === "EPERM" ? "forbidden" : "io_error",
    };
  }

  // Symlink-safe boundary check for relative paths
  if (relativeBoundaryRoots) {
    const withinRelativeBoundary = relativeBoundaryRoots.some((root) =>
      isWithinDirectory(realPath, root),
    );
    if (!withinRelativeBoundary) {
      return {
        ok: false,
        filePath: targetPath,
        error: "基準ディレクトリ外のリンク先ファイルにはアクセスできません。",
        errorCode: "forbidden",
      };
    }
  }

  // Global allowed-root & sensitive-path guard (symlink-safe)
  const realHomeDir = safeRealpath(homeDir) ?? homeDir;
  if (isInsideSensitiveHomeDir(realPath, realHomeDir)) {
    return {
      ok: false,
      filePath: targetPath,
      error: "セキュリティ保護対象ディレクトリのファイルは閲覧できません。",
      errorCode: "forbidden",
    };
  }

  const allowedRealRoots = collectAllowedRealRoots(options, homeDir, tmpDir);
  const withinAllowedRoot = allowedRealRoots.some((root) => isWithinDirectory(realPath, root));
  if (!withinAllowedRoot) {
    return {
      ok: false,
      filePath: targetPath,
      error: "許可されたディレクトリ外のファイルにはアクセスできません。",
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
      error: `ファイル情報を取得できません: ${(err as Error).message}`,
      errorCode: code === "EACCES" || code === "EPERM" ? "forbidden" : "io_error",
    };
  }

  if (!stat.isFile()) {
    return {
      ok: false,
      filePath: targetPath,
      error: "指定されたパスは通常のファイルではありません。",
      errorCode: "invalid",
    };
  }

  const fileName = path.basename(targetPath);

  // 1. Image files
  const imageMime = getMimeTypeForImagePath(realPath);
  if (imageMime) {
    const mediaParams = new URLSearchParams({ path: realPath });
    return {
      ok: true,
      kind: "image",
      filePath: targetPath,
      fileName,
      sizeBytes: stat.size,
      mtimeMs: stat.mtimeMs,
      mimeType: imageMime,
      mediaUrl: `/api/media/image?${mediaParams.toString()}`,
    };
  }

  // 2. Video files
  const videoMime = getMimeTypeForVideoPath(realPath);
  if (videoMime) {
    const mediaParams = new URLSearchParams({ path: realPath });
    return {
      ok: true,
      kind: "video",
      filePath: targetPath,
      fileName,
      sizeBytes: stat.size,
      mtimeMs: stat.mtimeMs,
      mimeType: videoMime,
      mediaUrl: `/api/media/video?${mediaParams.toString()}`,
    };
  }

  const rawParams = new URLSearchParams({ path: realPath });
  const rawUrl = `/api/media/file-raw?${rawParams.toString()}`;

  // 3. Text / Markdown / HTML / Code / Binary files (no file size upper limit)
  try {
    const isHtml = isHtmlFilePath(realPath);
    const contentMode = options.contentMode ?? "full";
    const probeLen = Math.min(stat.size, BINARY_PROBE_BYTES);
    const probeBuf = Buffer.alloc(probeLen);
    if (probeLen > 0) {
      const fd = fs.openSync(realPath, "r");
      try {
        fs.readSync(fd, probeBuf, 0, probeLen, 0);
      } finally {
        fs.closeSync(fd);
      }
    }

    if (isBufferLikelyBinary(probeBuf)) {
      return {
        ok: true,
        kind: "binary",
        filePath: targetPath,
        fileName,
        sizeBytes: stat.size,
        mtimeMs: stat.mtimeMs,
        mimeType: getMimeTypeForRawAsset(realPath),
        rawUrl,
      };
    }

    const isMd = isAllowedMarkdownExtension(realPath);
    if (contentMode === "none") {
      return {
        ok: true,
        kind: isMd ? "markdown" : "code",
        filePath: targetPath,
        fileName,
        sizeBytes: stat.size,
        mtimeMs: stat.mtimeMs,
        ...(isHtml ? { mimeType: "text/html; charset=utf-8" } : {}),
        language: isMd ? "Markdown" : detectCodeLanguageLabel(fileName),
        truncated: false,
        startLine: lineRange.startLine,
        endLine: lineRange.endLine,
        hash: lineRange.hash,
        rawUrl,
      };
    }

    const shouldCapJsonContent = contentMode === "preview" || !isHtml;
    const readBytes = shouldCapJsonContent
      ? Math.min(stat.size, MAX_REMOTE_TEXT_PREVIEW_BYTES)
      : stat.size;
    let buf: Buffer;
    if (readBytes <= probeLen) {
      buf = probeBuf.subarray(0, readBytes);
    } else if (readBytes === stat.size) {
      buf = fs.readFileSync(realPath);
    } else {
      buf = Buffer.alloc(readBytes);
      const fd = fs.openSync(realPath, "r");
      try {
        fs.readSync(fd, buf, 0, readBytes, 0);
      } finally {
        fs.closeSync(fd);
      }
    }

    const truncated = shouldCapJsonContent && stat.size > MAX_REMOTE_TEXT_PREVIEW_BYTES;
    const content = buf.toString("utf8");
    const lineCount = content.length === 0 ? 0 : content.split(/\r?\n/).length;

    return {
      ok: true,
      kind: isMd ? "markdown" : "code",
      filePath: targetPath,
      fileName,
      sizeBytes: stat.size,
      mtimeMs: stat.mtimeMs,
      ...(isHtml ? { mimeType: "text/html; charset=utf-8" } : {}),
      language: isMd ? "Markdown" : detectCodeLanguageLabel(fileName),
      content,
      lineCount,
      truncated,
      startLine: lineRange.startLine,
      endLine: lineRange.endLine,
      hash: lineRange.hash,
      rawUrl,
    };
  } catch (err) {
    return {
      ok: false,
      filePath: targetPath,
      error: `ファイルの読み込みに失敗しました: ${(err as Error).message}`,
      errorCode: "io_error",
    };
  }
}

/**
 * Safely resolves an arbitrary local file (or `file://` URL) for raw streaming delivery
 * via `/api/media/file-raw`, applying the exact same allowed-root, symlink-safe boundary,
 * and sensitive-home-directory guards as `inspectAndReadRemoteFile` with NO file size limit.
 */
export function inspectRemoteRawFile(
  rawInput: string,
  options: InspectRemoteFileOptions = {},
): RemoteRawAssetResult {
  const homeDir = path.resolve(options.homeDir ?? os.homedir());
  const tmpDir = path.resolve(options.tmpDir ?? os.tmpdir());
  const baseDir = resolveBaseDirectory(options.baseFilePath, homeDir);

  const parsed = extractPathAndFragment(rawInput, baseDir, homeDir);
  if (!parsed.ok) {
    return { ok: false, filePath: rawInput, error: parsed.error, errorCode: "invalid" };
  }

  const { pathPart, isFileUrl } = parsed;
  const expanded = expandHomePath(pathPart, homeDir);
  const isAbsoluteInput = isFileUrl || path.isAbsolute(expanded);

  let targetPath: string;
  let relativeBoundaryRoots: string[] | null = null;

  if (isAbsoluteInput) {
    let candidate = path.resolve(expanded);
    if (!isFileUrl && !fs.existsSync(candidate)) {
      const decodedRaw = tryDecodePercentPath(expanded);
      const decoded = decodedRaw ? stripLeadingSlashBeforeWindowsDrive(decodedRaw) : null;
      if (decoded && path.isAbsolute(decoded)) {
        const decodedCandidate = path.resolve(decoded);
        if (fs.existsSync(decodedCandidate)) {
          candidate = decodedCandidate;
        }
      }
    }
    if (
      !isFileUrl &&
      !fs.existsSync(candidate) &&
      pathPart.startsWith("/") &&
      !pathPart.startsWith("//") &&
      !isLeadingSlashWindowsDrivePath(pathPart) &&
      baseDir
    ) {
      const relSegment = pathPart.replace(/^\/+/, "");
      const candidateRoots: string[] = [];
      const gitRoot = findGitRoot(baseDir);
      if (gitRoot) candidateRoots.push(gitRoot);
      if (!candidateRoots.includes(baseDir)) candidateRoots.push(baseDir);
      for (const root of candidateRoots) {
        const repoCandidate = path.resolve(root, relSegment);
        if (isWithinDirectory(repoCandidate, root) && fs.existsSync(repoCandidate)) {
          candidate = repoCandidate;
          break;
        }
      }
    }
    targetPath = candidate;
  } else {
    if (!baseDir) {
      return {
        ok: false,
        filePath: rawInput,
        error: "相対ファイルパスを解決するための基準ディレクトリがありません。",
        errorCode: "invalid",
      };
    }

    const gitRoot = findGitRoot(baseDir);
    const boundaryRoots: string[] = [];
    if (gitRoot) boundaryRoots.push(safeRealpath(gitRoot) ?? gitRoot);
    const realBaseDir = safeRealpath(baseDir) ?? baseDir;
    if (!boundaryRoots.includes(realBaseDir)) boundaryRoots.push(realBaseDir);
    relativeBoundaryRoots = boundaryRoots;

    let candidate = path.resolve(baseDir, expanded);
    if (!fs.existsSync(candidate)) {
      const decoded = tryDecodePercentPath(expanded);
      if (decoded) {
        const decodedCandidate = path.resolve(baseDir, decoded);
        if (fs.existsSync(decodedCandidate)) {
          candidate = decodedCandidate;
        }
      }
    }
    if (!fs.existsSync(candidate) && gitRoot && gitRoot !== baseDir) {
      const gitCandidate = path.resolve(gitRoot, expanded);
      if (isWithinDirectory(gitCandidate, gitRoot) && fs.existsSync(gitCandidate)) {
        candidate = gitCandidate;
      }
    }

    const lexicalWithinBoundary =
      isWithinDirectory(candidate, baseDir) ||
      (gitRoot !== null && isWithinDirectory(candidate, gitRoot));
    if (!lexicalWithinBoundary) {
      return {
        ok: false,
        filePath: candidate,
        error: "基準ディレクトリ外のパスにはアクセスできません。",
        errorCode: "forbidden",
      };
    }

    targetPath = candidate;
  }

  let realPath: string;
  try {
    realPath = fs.realpathSync(targetPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return {
        ok: false,
        filePath: targetPath,
        error: "ファイルが見つかりません。",
        errorCode: "not_found",
      };
    }
    return {
      ok: false,
      filePath: targetPath,
      error: `ファイルにアクセスできません: ${(err as Error).message}`,
      errorCode: code === "EACCES" || code === "EPERM" ? "forbidden" : "io_error",
    };
  }

  if (relativeBoundaryRoots) {
    const withinRelativeBoundary = relativeBoundaryRoots.some((root) =>
      isWithinDirectory(realPath, root),
    );
    if (!withinRelativeBoundary) {
      return {
        ok: false,
        filePath: targetPath,
        error: "基準ディレクトリ外のリンク先ファイルにはアクセスできません。",
        errorCode: "forbidden",
      };
    }
  }

  const realHomeDir = safeRealpath(homeDir) ?? homeDir;
  if (isInsideSensitiveHomeDir(realPath, realHomeDir)) {
    return {
      ok: false,
      filePath: targetPath,
      error: "セキュリティ保護対象ディレクトリのファイルは閲覧できません。",
      errorCode: "forbidden",
    };
  }

  const allowedRealRoots = collectAllowedRealRoots(options, homeDir, tmpDir);
  if (!allowedRealRoots.some((root) => isWithinDirectory(realPath, root))) {
    return {
      ok: false,
      filePath: targetPath,
      error: "許可されたディレクトリ外のファイルにはアクセスできません。",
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
      error: `ファイル情報を取得できません: ${(err as Error).message}`,
      errorCode: code === "EACCES" || code === "EPERM" ? "forbidden" : "io_error",
    };
  }

  if (!stat.isFile()) {
    return {
      ok: false,
      filePath: targetPath,
      error: "指定されたパスは通常のファイルではありません。",
      errorCode: "invalid",
    };
  }

  return {
    ok: true,
    realPath,
    filePath: targetPath,
    fileName: path.basename(targetPath),
    sizeBytes: stat.size,
    mtimeMs: stat.mtimeMs,
    mimeType: getMimeTypeForRawAsset(realPath),
  };
}

/**
 * Safely resolves a relative subresource path referenced from a previewed HTML document.
 * Restricts resolution strictly to files within `baseFilePath`'s directory (no traversal,
 * no absolute paths, no symlink escapes, no sensitive home subdirectories).
 */
export function inspectRemoteRawAsset(
  rawRelativePath: string,
  options: InspectRemoteFileOptions = {},
): RemoteRawAssetResult {
  const homeDir = path.resolve(options.homeDir ?? os.homedir());
  const tmpDir = path.resolve(options.tmpDir ?? os.tmpdir());
  const baseDir = resolveBaseDirectory(options.baseFilePath, homeDir);

  if (!baseDir) {
    return {
      ok: false,
      filePath: rawRelativePath,
      error: "相対アセットを解決するための基準ファイルパスが必要です。",
      errorCode: "invalid",
    };
  }

  const trimmed = rawRelativePath.trim();
  if (!trimmed || trimmed.includes("\0")) {
    return {
      ok: false,
      filePath: rawRelativePath,
      error: "不正なアセットパスです。",
      errorCode: "invalid",
    };
  }

  const stripped = trimmed.split("#")[0]!.split("?")[0]!.trim();
  if (
    !stripped ||
    stripped.startsWith("/") ||
    stripped.startsWith("\\") ||
    stripped.startsWith("~") ||
    /^[a-zA-Z]:[\\/]/.test(stripped) ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(stripped)
  ) {
    return {
      ok: false,
      filePath: rawRelativePath,
      error: "アセットパスは基準ディレクトリ配下の相対パスのみ許可されます。",
      errorCode: "forbidden",
    };
  }

  const realBaseDir = safeRealpath(baseDir) ?? baseDir;
  let candidate = path.resolve(baseDir, stripped);
  if (!fs.existsSync(candidate)) {
    const decoded = tryDecodePercentPath(stripped);
    if (decoded && !decoded.startsWith("/") && !decoded.startsWith("\\") && !/^[a-zA-Z]:[\\/]/.test(decoded)) {
      const decodedCandidate = path.resolve(baseDir, decoded);
      if (fs.existsSync(decodedCandidate)) {
        candidate = decodedCandidate;
      }
    }
  }

  if (!isWithinDirectory(candidate, baseDir)) {
    return {
      ok: false,
      filePath: candidate,
      error: "基準ディレクトリ外のパスにはアクセスできません。",
      errorCode: "forbidden",
    };
  }

  let realPath: string;
  try {
    realPath = fs.realpathSync(candidate);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return {
        ok: false,
        filePath: candidate,
        error: "ファイルが見つかりません。",
        errorCode: "not_found",
      };
    }
    return {
      ok: false,
      filePath: candidate,
      error: `ファイルにアクセスできません: ${(err as Error).message}`,
      errorCode: code === "EACCES" || code === "EPERM" ? "forbidden" : "io_error",
    };
  }

  if (!isWithinDirectory(realPath, realBaseDir)) {
    return {
      ok: false,
      filePath: candidate,
      error: "基準ディレクトリ外のリンク先ファイルにはアクセスできません。",
      errorCode: "forbidden",
    };
  }

  const realHomeDir = safeRealpath(homeDir) ?? homeDir;
  if (isInsideSensitiveHomeDir(realPath, realHomeDir)) {
    return {
      ok: false,
      filePath: candidate,
      error: "セキュリティ保護対象ディレクトリのファイルは閲覧できません。",
      errorCode: "forbidden",
    };
  }

  const allowedRealRoots = collectAllowedRealRoots(options, homeDir, tmpDir);
  if (!allowedRealRoots.some((root) => isWithinDirectory(realPath, root))) {
    return {
      ok: false,
      filePath: candidate,
      error: "許可されたディレクトリ外のファイルにはアクセスできません。",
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
      filePath: candidate,
      error: `ファイル情報を取得できません: ${(err as Error).message}`,
      errorCode: code === "EACCES" || code === "EPERM" ? "forbidden" : "io_error",
    };
  }

  if (!stat.isFile()) {
    return {
      ok: false,
      filePath: candidate,
      error: "指定されたパスは通常のファイルではありません。",
      errorCode: "invalid",
    };
  }

  return {
    ok: true,
    realPath,
    filePath: candidate,
    fileName: path.basename(candidate),
    sizeBytes: stat.size,
    mtimeMs: stat.mtimeMs,
    mimeType: getMimeTypeForRawAsset(realPath),
  };
}
