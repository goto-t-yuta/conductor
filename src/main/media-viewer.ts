import { execFile, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { VideoReadResult } from "../shared/types.js";
import {
  isLeadingSlashWindowsDrivePath,
  parseFileUrlToLocalPath,
  resolveExecutableInPath,
  stripLeadingSlashBeforeWindowsDrive,
} from "./platform.js";

export const CONDUCTOR_MEDIA_PROTOCOL = "conductor-media";
export const CONDUCTOR_MEDIA_HOST = "local";

export const VIDEO_MIME_BY_EXTENSION: Record<string, string> = {
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
};

export const ALLOWED_VIDEO_EXTENSIONS = new Set(Object.keys(VIDEO_MIME_BY_EXTENSION));

export const MAX_VIDEO_FILE_BYTES = 200 * 1024 * 1024; // 200 MB

export function getMimeTypeForVideoPath(filePath: string): string | null {
  const ext = path.extname(filePath).toLowerCase();
  return VIDEO_MIME_BY_EXTENSION[ext] ?? null;
}

/**
 * Returns the HTTP Content-Type used when streaming a local video to Chromium's `<video>` element.
 * Chromium often rejects `video/quicktime` even for H.264/AAC `.mov` files, whereas `video/mp4`
 * allows its ISOBMFF demuxer to play standard macOS `.mov` screen recordings cleanly.
 */
export function getPlaybackContentTypeForVideoPath(filePath: string): string | null {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".mov") return "video/mp4";
  return VIDEO_MIME_BY_EXTENSION[ext] ?? null;
}

export function isAllowedVideoExtension(filePath: string): boolean {
  return getMimeTypeForVideoPath(filePath) !== null;
}

export function buildConductorMediaUrl(filePath: string): string {
  return `${CONDUCTOR_MEDIA_PROTOCOL}://${CONDUCTOR_MEDIA_HOST}/video?path=${encodeURIComponent(filePath)}`;
}

export type ResolvedVideoPath =
  | { ok: true; filePath: string }
  | { ok: false; error: string };

export type LocalVideoErrorCode =
  | "invalid"
  | "not_found"
  | "forbidden"
  | "too_large"
  | "io_error";

export type InspectedLocalVideo =
  | {
      ok: true;
      filePath: string;
      realPath: string;
      fileName: string;
      mimeType: string;
      playbackContentType: string;
      sizeBytes: number;
      mtimeMs: number;
    }
  | {
      ok: false;
      filePath: string;
      error: string;
      errorCode: LocalVideoErrorCode;
    };

export type ValidInspectedLocalVideo = Extract<InspectedLocalVideo, { ok: true }>;

export type CompatMp4Result =
  | {
      ok: true;
      filePath: string;
      sizeBytes: number;
      mtimeMs: number;
      mimeType: "video/mp4";
      cached: boolean;
    }
  | {
      ok: false;
      error: string;
    };

export interface CompatMp4Options {
  cacheDir?: string;
  ffmpegBin?: string | null;
  timeoutMs?: number;
}

const DEFAULT_VIDEO_COMPAT_CACHE_DIR = path.join(os.tmpdir(), "conductor-video-compat-cache");
const MAX_COMPAT_CACHE_FILES = 40;
const DEFAULT_FFMPEG_TIMEOUT_MS = 60_000;
const inFlightCompatTranscodes = new Map<string, Promise<CompatMp4Result>>();
let cachedFfmpegBinary: string | null | undefined;

export function resolveFfmpegBinary(override?: string | null): string | null {
  if (override !== undefined) {
    return override && override.trim() ? override.trim() : null;
  }
  const envBin = process.env.CONDUCTOR_FFMPEG_PATH?.trim();
  if (envBin) {
    return envBin;
  }
  if (cachedFfmpegBinary !== undefined) {
    return cachedFfmpegBinary;
  }
  const candidates: string[] = [];
  if (process.platform === "win32") {
    const home = process.env.USERPROFILE?.trim() || os.homedir();
    const localAppData = process.env.LOCALAPPDATA?.trim() || path.win32.join(home, "AppData", "Local");
    const programFiles = process.env.ProgramFiles?.trim() || "C:\\Program Files";
    const fromPath = resolveExecutableInPath("ffmpeg");
    if (fromPath) candidates.push(fromPath);
    candidates.push(
      path.win32.join(localAppData, "Microsoft", "WinGet", "Links", "ffmpeg.exe"),
      path.win32.join(home, "scoop", "shims", "ffmpeg.exe"),
      path.win32.join(programFiles, "ffmpeg", "bin", "ffmpeg.exe"),
      "C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe",
      "ffmpeg.exe",
      "ffmpeg",
    );
  } else {
    candidates.push(
      "/opt/homebrew/bin/ffmpeg",
      "/usr/local/bin/ffmpeg",
      "/usr/bin/ffmpeg",
      "ffmpeg",
    );
  }
  for (const bin of candidates) {
    try {
      execFileSync(bin, ["-version"], {
        stdio: ["ignore", "ignore", "ignore"],
        timeout: 2_000,
        windowsHide: true,
      });
      cachedFfmpegBinary = bin;
      return bin;
    } catch {
      // try next candidate
    }
  }
  cachedFfmpegBinary = null;
  return null;
}

/**
 * Returns true when the HTTP client's User-Agent is likely iOS/iPadOS/Safari WebKit,
 * where native `<video>` playback of `.webm` (VP9) fails or lacks reliable support.
 */
export function shouldAutoTranscodeVideoForUserAgent(
  filePath: string,
  userAgent: string | undefined,
): boolean {
  if (path.extname(filePath).toLowerCase() !== ".webm") {
    return false;
  }
  const ua = userAgent?.trim() ?? "";
  if (!ua) return false;
  // All browsers on iPhone/iPad/iPod use WebKit / AVFoundation
  if (/\b(?:iPhone|iPad|iPod)\b/i.test(ua)) {
    return true;
  }
  // macOS / iPadOS desktop-mode Safari (contains Safari/ and AppleWebKit/ without Chrome/Chromium/Edge/Android)
  if (
    /\bSafari\//i.test(ua) &&
    !/\b(?:Chrome|Chromium|Edg|OPR|Android|Firefox)\b/i.test(ua)
  ) {
    return true;
  }
  return false;
}

function pruneCompatCacheDir(cacheDir: string): void {
  try {
    const entries = fs
      .readdirSync(cacheDir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith(".mp4") && !d.name.includes(".tmp."))
      .map((d) => {
        const full = path.join(cacheDir, d.name);
        try {
          const st = fs.statSync(full);
          return { full, mtimeMs: st.mtimeMs };
        } catch {
          return null;
        }
      })
      .filter((e): e is { full: string; mtimeMs: number } => e !== null);

    if (entries.length <= MAX_COMPAT_CACHE_FILES) return;
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const excess = entries.length - MAX_COMPAT_CACHE_FILES;
    for (let i = 0; i < excess; i += 1) {
      try {
        fs.unlinkSync(entries[i].full);
      } catch {
        // ignore concurrent cleanup error
      }
    }
  } catch {
    // ignore prune failure
  }
}

/**
 * Transcodes a local `.webm` (or `.mov`) video on demand into an H.264 Main Profile / AAC
 * `.mp4` (`+faststart`, `yuv420p`, even dimensions) cached on disk for universal mobile playback
 * (iOS Safari, Android ExoPlayer / MediaMetadataRetriever, WebView).
 * Concurrent requests for the same source file share a single ffmpeg invocation.
 */
export async function ensureCompatMp4ForVideo(
  inspected: ValidInspectedLocalVideo,
  options: CompatMp4Options = {},
): Promise<CompatMp4Result> {
  const ext = path.extname(inspected.realPath).toLowerCase();
  if (ext === ".mp4") {
    return {
      ok: true,
      filePath: inspected.realPath,
      sizeBytes: inspected.sizeBytes,
      mtimeMs: inspected.mtimeMs,
      mimeType: "video/mp4",
      cached: true,
    };
  }

  const cacheDir = options.cacheDir ?? DEFAULT_VIDEO_COMPAT_CACHE_DIR;
  const cacheKey = crypto
    .createHash("sha256")
    .update(`${inspected.realPath}|${inspected.sizeBytes}|${Math.trunc(inspected.mtimeMs)}|h264-main-v1`)
    .digest("hex")
    .slice(0, 32);
  const outPath = path.join(cacheDir, `${cacheKey}.mp4`);

  // Fast path: reuse valid cached MP4
  try {
    const existing = fs.statSync(outPath);
    if (existing.isFile() && existing.size > 0) {
      return {
        ok: true,
        filePath: outPath,
        sizeBytes: existing.size,
        mtimeMs: existing.mtimeMs,
        mimeType: "video/mp4",
        cached: true,
      };
    }
  } catch {
    // cache miss
  }

  const inFlightKey = `${cacheDir}::${cacheKey}`;
  const existingJob = inFlightCompatTranscodes.get(inFlightKey);
  if (existingJob) {
    return existingJob;
  }

  const job = (async (): Promise<CompatMp4Result> => {
    const ffmpegBin = resolveFfmpegBinary(options.ffmpegBin);
    if (!ffmpegBin) {
      return { ok: false, error: "ffmpeg is not available on this host" };
    }

    try {
      fs.mkdirSync(cacheDir, { recursive: true });
    } catch (err) {
      return {
        ok: false,
        error: `Failed to prepare video cache directory: ${(err as Error).message}`,
      };
    }

    const tmpPath = path.join(
      cacheDir,
      `${cacheKey}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp.mp4`,
    );

    const args = [
      "-y",
      "-v",
      "error",
      "-i",
      inspected.realPath,
      "-map",
      "0:v:0",
      "-map",
      "0:a:0?",
      "-c:v",
      "libx264",
      "-profile:v",
      "main",
      "-level:v",
      "4.1",
      "-preset",
      "veryfast",
      "-crf",
      "23",
      "-pix_fmt",
      "yuv420p",
      "-vf",
      "scale=trunc(iw/2)*2:trunc(ih/2)*2",
      "-c:a",
      "aac",
      "-b:a",
      "128k",
      "-ac",
      "2",
      "-movflags",
      "+faststart",
      tmpPath,
    ];

    try {
      await new Promise<void>((resolve, reject) => {
        execFile(
          ffmpegBin,
          args,
          {
            timeout: options.timeoutMs ?? DEFAULT_FFMPEG_TIMEOUT_MS,
            maxBuffer: 4 * 1024 * 1024,
            windowsHide: true,
          },
          (err, _stdout, stderr) => {
            if (err) {
              reject(new Error(stderr?.trim() || err.message));
              return;
            }
            resolve();
          },
        );
      });

      const tmpStat = fs.statSync(tmpPath);
      if (!tmpStat.isFile() || tmpStat.size === 0) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // ignore
        }
        return { ok: false, error: "ffmpeg produced an empty output file" };
      }

      fs.renameSync(tmpPath, outPath);
      const finalStat = fs.statSync(outPath);
      pruneCompatCacheDir(cacheDir);
      return {
        ok: true,
        filePath: outPath,
        sizeBytes: finalStat.size,
        mtimeMs: finalStat.mtimeMs,
        mimeType: "video/mp4",
        cached: false,
      };
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) {
          fs.unlinkSync(tmpPath);
        }
      } catch {
        // ignore cleanup error
      }
      return {
        ok: false,
        error: `ffmpeg transcode failed: ${(err as Error).message}`,
      };
    }
  })();

  inFlightCompatTranscodes.set(inFlightKey, job);
  try {
    return await job;
  } finally {
    if (inFlightCompatTranscodes.get(inFlightKey) === job) {
      inFlightCompatTranscodes.delete(inFlightKey);
    }
  }
}

function expandHomePath(rawPath: string): string {
  if (rawPath === "~") {
    return os.homedir();
  }
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return rawPath;
}

function resolveBaseDirectory(baseFilePath?: string): string | null {
  const trimmed = baseFilePath?.trim();
  if (!trimmed || trimmed.includes("\0")) return null;
  let candidate: string;
  if (/^file:\/\//i.test(trimmed)) {
    const parsed = parseFileUrlToLocalPath(trimmed);
    if (!parsed) return null;
    candidate = path.resolve(parsed.filePath);
  } else {
    const expanded = expandHomePath(stripLeadingSlashBeforeWindowsDrive(trimmed));
    if (!path.isAbsolute(expanded)) return null;
    candidate = path.resolve(expanded);
  }
  try {
    if (fs.statSync(candidate).isDirectory()) {
      return candidate;
    }
  } catch {
    // Non-existent path: treat as a file path and use its parent directory
  }
  return path.dirname(candidate);
}

function stripQueryAndHashIfNotLiteral(rawPath: string, baseDir: string | null): string {
  const normalized = stripLeadingSlashBeforeWindowsDrive(rawPath);
  const queryIdx = normalized.indexOf("?");
  const hashIdx = normalized.indexOf("#");
  const cutIndices = [queryIdx, hashIdx].filter((idx) => idx > 0);
  if (cutIndices.length === 0) {
    return normalized;
  }

  const expanded = expandHomePath(normalized);
  const literalCandidate = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : baseDir
      ? path.resolve(baseDir, expanded)
      : null;

  if (literalCandidate && fs.existsSync(literalCandidate)) {
    return normalized;
  }

  return normalized.slice(0, Math.min(...cutIndices));
}

function resolveCandidatePath(rawPath: string, baseDir: string | null): string | null {
  const expanded = expandHomePath(stripLeadingSlashBeforeWindowsDrive(rawPath));
  if (path.isAbsolute(expanded)) {
    return path.resolve(expanded);
  }
  if (baseDir) {
    return path.resolve(baseDir, expanded);
  }
  return null;
}

function findGitRoot(startDir: string): string | null {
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

function resolveRepoRootFallback(rawInput: string, baseFilePath?: string): string | null {
  const trimmed = rawInput.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    /^file:\/\//i.test(trimmed) ||
    isLeadingSlashWindowsDrivePath(trimmed)
  ) {
    return null;
  }
  const baseDir = resolveBaseDirectory(baseFilePath);
  if (!baseDir) return null;

  const cleaned = stripQueryAndHashIfNotLiteral(trimmed, baseDir);
  const relSegment = cleaned.replace(/^\/+/, "");
  if (!relSegment) return null;

  const candidateRoots: string[] = [];
  const gitRoot = findGitRoot(baseDir);
  if (gitRoot) candidateRoots.push(gitRoot);
  if (!candidateRoots.includes(baseDir)) candidateRoots.push(baseDir);

  for (const root of candidateRoots) {
    const literalCandidate = path.resolve(root, relSegment);
    let candidate = literalCandidate;
    if (relSegment.includes("%") && !fs.existsSync(literalCandidate)) {
      try {
        const decoded = decodeURIComponent(relSegment);
        if (!decoded.includes("\0")) {
          candidate = path.resolve(root, decoded);
        }
      } catch {
        // keep literal candidate
      }
    }
    const relFromRoot = path.relative(root, candidate);
    if (relFromRoot.startsWith("..") || path.isAbsolute(relFromRoot)) {
      continue;
    }
    if (isAllowedVideoExtension(candidate) && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function resolveLocalVideoPath(
  input: string,
  baseFilePath?: string,
): ResolvedVideoPath {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, error: "動画ファイルパスが空です。" };
  }
  if (trimmed.includes("\0")) {
    return { ok: false, error: "不正なファイルパスです。" };
  }

  const baseDir = resolveBaseDirectory(baseFilePath);
  let resolved: string | null = null;

  if (/^file:\/\//i.test(trimmed)) {
    const parsed = parseFileUrlToLocalPath(trimmed);
    if (!parsed) {
      return { ok: false, error: `file:// URL を解析できません: ${trimmed}` };
    }
    resolved = path.resolve(parsed.filePath);
  } else {
    const cleaned = stripQueryAndHashIfNotLiteral(trimmed, baseDir);
    const literalResolved = resolveCandidatePath(cleaned, baseDir);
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
        const decodedResolved = resolveCandidatePath(decoded, baseDir);
        resolved = decodedResolved ?? literalResolved;
      } else {
        resolved = literalResolved;
      }
    } else {
      resolved = literalResolved;
    }
  }

  if (!isAllowedVideoExtension(resolved)) {
    return {
      ok: false,
      error: `対応していない動画形式です: ${path.basename(resolved)}`,
    };
  }

  return { ok: true, filePath: resolved };
}

export function inspectLocalVideoFile(
  input: string,
  baseFilePath?: string,
): InspectedLocalVideo {
  const resolved = resolveLocalVideoPath(input, baseFilePath);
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
      const repoFallback = resolveRepoRootFallback(input, baseFilePath);
      if (repoFallback) {
        targetPath = repoFallback;
        try {
          realPath = fs.realpathSync(targetPath);
        } catch (fallbackErr) {
          const fallbackCode = (fallbackErr as NodeJS.ErrnoException)?.code;
          return {
            ok: false,
            filePath: targetPath,
            error: `動画ファイルにアクセスできません: ${(fallbackErr as Error).message}`,
            errorCode: fallbackCode === "EACCES" || fallbackCode === "EPERM" ? "forbidden" : "io_error",
          };
        }
      } else {
        return {
          ok: false,
          filePath: targetPath,
          error: "動画ファイルが見つかりません。",
          errorCode: "not_found",
        };
      }
    } else {
      return {
        ok: false,
        filePath: targetPath,
        error: `動画ファイルにアクセスできません: ${(err as Error).message}`,
        errorCode: code === "EACCES" || code === "EPERM" ? "forbidden" : "io_error",
      };
    }
  }

  // Defense in depth: block symlinks pointing to non-video files
  const mimeType = getMimeTypeForVideoPath(realPath);
  const playbackContentType = getPlaybackContentTypeForVideoPath(realPath);
  if (!mimeType || !playbackContentType) {
    return {
      ok: false,
      filePath: targetPath,
      error: "リンク先が動画ファイルではないため読み込みを拒否しました。",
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
      error: `動画情報を取得できません: ${(err as Error).message}`,
      errorCode: code === "EACCES" || code === "EPERM" ? "forbidden" : "io_error",
    };
  }

  if (!stat.isFile()) {
    return {
      ok: false,
      filePath: targetPath,
      error: "指定されたパスは通常ファイルではありません。",
      errorCode: "invalid",
    };
  }

  if (stat.size > MAX_VIDEO_FILE_BYTES) {
    return {
      ok: false,
      filePath: targetPath,
      error: `動画サイズが大きすぎます (上限 ${(MAX_VIDEO_FILE_BYTES / (1024 * 1024)).toFixed(0)}MB)。`,
      errorCode: "too_large",
    };
  }

  return {
    ok: true,
    filePath: targetPath,
    realPath,
    fileName: path.basename(targetPath),
    mimeType,
    playbackContentType,
    sizeBytes: stat.size,
    mtimeMs: stat.mtimeMs,
  };
}

export function readLocalVideoFile(
  input: string,
  baseFilePath?: string,
): VideoReadResult {
  const inspected = inspectLocalVideoFile(input, baseFilePath);
  if (!inspected.ok) {
    return { ok: false, filePath: inspected.filePath, error: inspected.error };
  }

  return {
    ok: true,
    filePath: inspected.filePath,
    fileName: inspected.fileName,
    mediaUrl: buildConductorMediaUrl(inspected.realPath),
    mimeType: inspected.mimeType,
    sizeBytes: inspected.sizeBytes,
  };
}

export function parseHttpByteRange(
  rangeHeader: string,
  fileSize: number,
): { start: number; end: number } | "invalid" | null {
  const trimmed = rangeHeader.trim();
  if (!trimmed) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(trimmed);
  if (!match) return "invalid";

  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return "invalid";
  if (fileSize <= 0) return "invalid";

  if (!rawStart && rawEnd) {
    // Suffix byte range: bytes=-500
    const suffixLength = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return "invalid";
    const start = Math.max(0, fileSize - suffixLength);
    return { start, end: fileSize - 1 };
  }

  const start = Number.parseInt(rawStart!, 10);
  if (!Number.isFinite(start) || start < 0 || start >= fileSize) {
    return "invalid";
  }

  const end = rawEnd ? Math.min(Number.parseInt(rawEnd, 10), fileSize - 1) : fileSize - 1;
  if (!Number.isFinite(end) || end < start) {
    return "invalid";
  }

  return { start, end };
}

/**
 * Electron `protocol.handle("conductor-media", ...)` handler that streams validated local video
 * files with HTTP `Range` (`206 Partial Content`) support so `<video controls>` can seek smoothly.
 */
export async function handleConductorMediaRequest(
  request: Request,
  options?: { resolvePathFallback?: (rawPath: string) => string },
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(request.url);
  } catch {
    return new Response("Bad Request", { status: 400 });
  }

  if (
    parsedUrl.protocol.toLowerCase() !== `${CONDUCTOR_MEDIA_PROTOCOL}:` ||
    parsedUrl.hostname.toLowerCase() !== CONDUCTOR_MEDIA_HOST ||
    parsedUrl.pathname !== "/video"
  ) {
    return new Response("Not Found", { status: 404 });
  }

  const rawPath = parsedUrl.searchParams.get("path");
  if (!rawPath) {
    return new Response("Missing path", { status: 400 });
  }

  const effectivePath = options?.resolvePathFallback
    ? options.resolvePathFallback(rawPath)
    : rawPath;

  const resolved = resolveLocalVideoPath(effectivePath);
  if (!resolved.ok) {
    return new Response(resolved.error, { status: 403 });
  }

  let realPath: string;
  try {
    realPath = fs.realpathSync(resolved.filePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return new Response("Not Found", { status: code === "ENOENT" ? 404 : 403 });
  }

  const contentType = getPlaybackContentTypeForVideoPath(realPath);
  if (!contentType) {
    return new Response("Forbidden", { status: 403 });
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(realPath);
  } catch {
    return new Response("Not Found", { status: 404 });
  }

  if (!stat.isFile() || stat.size > MAX_VIDEO_FILE_BYTES) {
    return new Response("Forbidden", { status: 403 });
  }

  const fileSize = stat.size;
  const rangeHeader = request.headers.get("range");
  const parsedRange = rangeHeader ? parseHttpByteRange(rangeHeader, fileSize) : null;

  if (parsedRange === "invalid") {
    return new Response("Range Not Satisfiable", {
      status: 416,
      headers: {
        "Content-Range": `bytes */${fileSize}`,
        "Accept-Ranges": "bytes",
      },
    });
  }

  if (parsedRange) {
    const { start, end } = parsedRange;
    const chunkSize = end - start + 1;
    const headers: Record<string, string> = {
      "Content-Type": contentType,
      "Content-Length": String(chunkSize),
      "Content-Range": `bytes ${start}-${end}/${fileSize}`,
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
    };
    if (request.method === "HEAD") {
      return new Response(null, { status: 206, headers });
    }
    const stream = fs.createReadStream(realPath, { start, end });
    return new Response(
      Readable.toWeb(stream) as unknown as ConstructorParameters<typeof Response>[0],
      {
        status: 206,
        headers,
      },
    );
  }

  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Content-Length": String(fileSize),
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  };
  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers });
  }
  const stream = fs.createReadStream(realPath);
  return new Response(
    Readable.toWeb(stream) as unknown as ConstructorParameters<typeof Response>[0],
    {
      status: 200,
      headers,
    },
  );
}
