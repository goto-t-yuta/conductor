import fs from "node:fs";
import path from "node:path";
import { isSafeInboxExternalUrl } from "../shared/inbox.js";
import type {
  ImageActionInput,
  ImageCopyResult,
  ImageOpenDefaultAppResult,
  ImageSaveResult,
} from "../shared/types.js";
import {
  ALLOWED_IMAGE_EXTENSIONS,
  getMimeTypeForImagePath,
  inspectLocalImageFile,
  MAX_IMAGE_FILE_BYTES,
} from "./image-viewer.js";
import { CONDUCTOR_MEDIA_HOST, CONDUCTOR_MEDIA_PROTOCOL } from "./media-viewer.js";
import { normalizePathForOsShell } from "./platform.js";

const REMOTE_IMAGE_FETCH_TIMEOUT_MS = 15_000;

const EXTENSION_BY_IMAGE_MIME: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/bmp": ".bmp",
  "image/svg+xml": ".svg",
  "image/x-icon": ".ico",
  "image/vnd.microsoft.icon": ".ico",
  "image/avif": ".avif",
};

const SAVE_FILTER_NAME_BY_EXT: Record<string, { name: string; extensions: string[] }> = {
  ".png": { name: "PNG Image", extensions: ["png"] },
  ".jpg": { name: "JPEG Image", extensions: ["jpg", "jpeg"] },
  ".jpeg": { name: "JPEG Image", extensions: ["jpg", "jpeg"] },
  ".jfif": { name: "JPEG Image", extensions: ["jpg", "jpeg", "jfif"] },
  ".webp": { name: "WebP Image", extensions: ["webp"] },
  ".gif": { name: "GIF Image", extensions: ["gif"] },
  ".svg": { name: "SVG Image", extensions: ["svg"] },
  ".bmp": { name: "BMP Image", extensions: ["bmp"] },
  ".ico": { name: "ICO Image", extensions: ["ico"] },
  ".avif": { name: "AVIF Image", extensions: ["avif"] },
};

export interface NativeImageLike {
  isEmpty(): boolean;
}

export interface NativeImageFactoryLike {
  createFromBuffer(buffer: Buffer): NativeImageLike;
}

export interface ClipboardLike {
  writeImage(image: NativeImageLike): void;
}

export interface SaveDialogOptionsLike {
  title?: string;
  defaultPath?: string;
  filters?: Array<{ name: string; extensions: string[] }>;
}

export interface SaveDialogResultLike {
  canceled: boolean;
  filePath?: string;
}

export type ResolvedImageBytesResult =
  | {
      ok: true;
      buffer: Buffer;
      mimeType: string;
      fileName: string;
      realPath?: string;
      sourceKind: "local" | "data" | "remote";
    }
  | {
      ok: false;
      error: string;
    };

export interface ImageBytesResolveOptions {
  resolvePathFallback?: (pathOrUrl: string) => string;
  fetchImpl?: typeof fetch;
}

export interface CopyImageDeps extends ImageBytesResolveOptions {
  nativeImage: NativeImageFactoryLike;
  clipboard: ClipboardLike;
}

export interface SaveImageDeps extends ImageBytesResolveOptions {
  showSaveDialog: (options: SaveDialogOptionsLike) => Promise<SaveDialogResultLike>;
  defaultDownloadsDir?: string;
  dialogTitle?: string;
  writeFile?: (filePath: string, data: Buffer) => void;
}

export interface OpenImageDefaultAppDeps {
  resolvePathFallback?: (pathOrUrl: string) => string;
  openPath: (filePath: string) => Promise<string>;
  openExternal: (url: string) => Promise<void>;
}

/**
 * Extracts the decoded local file path from a `conductor-media://local/image?path=...` URL.
 */
export function extractConductorMediaImagePath(src?: string | null): string | null {
  const trimmed = src?.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (
    parsed.protocol.toLowerCase() !== `${CONDUCTOR_MEDIA_PROTOCOL}:` ||
    parsed.hostname.toLowerCase() !== CONDUCTOR_MEDIA_HOST ||
    parsed.pathname !== "/image"
  ) {
    return null;
  }
  const rawPath = parsed.searchParams.get("path")?.trim();
  return rawPath ? rawPath : null;
}

export function extensionForImageMimeType(mimeType?: string | null): string {
  if (!mimeType) return ".png";
  const normalized = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  return EXTENSION_BY_IMAGE_MIME[normalized] ?? ".png";
}

export function parseDataUrlToBuffer(
  dataUrl: string,
): { ok: true; buffer: Buffer; mimeType: string } | { ok: false; error: string } {
  const trimmed = dataUrl.trim();
  if (!/^data:/i.test(trimmed)) {
    return { ok: false, error: "有効な data URL ではありません。" };
  }
  const commaIdx = trimmed.indexOf(",");
  if (commaIdx === -1) {
    return { ok: false, error: "data URL の形式が不正です。" };
  }
  const header = trimmed.slice(5, commaIdx);
  const payload = trimmed.slice(commaIdx + 1);
  const parts = header.split(";").map((part) => part.trim()).filter(Boolean);
  const isBase64 = parts.some((part) => part.toLowerCase() === "base64");
  const rawMime =
    parts[0] && !parts[0].includes("=") && parts[0].toLowerCase() !== "base64"
      ? parts[0].toLowerCase()
      : "";

  if (!rawMime.startsWith("image/")) {
    return { ok: false, error: "画像ではない data URL です。" };
  }

  let buffer: Buffer;
  try {
    if (isBase64) {
      buffer = Buffer.from(payload, "base64");
    } else {
      buffer = Buffer.from(decodeURIComponent(payload), "utf8");
    }
  } catch (err) {
    return { ok: false, error: `画像データのデコードに失敗しました: ${(err as Error).message}` };
  }

  if (buffer.length === 0) {
    return { ok: false, error: "画像データが空です。" };
  }
  if (buffer.length > MAX_IMAGE_FILE_BYTES) {
    return { ok: false, error: "画像サイズが上限を超えています。" };
  }

  return { ok: true, buffer, mimeType: rawMime };
}

export function sanitizeSaveFileName(rawName: string | undefined, fallbackExt: string): string {
  const safeExt =
    fallbackExt && ALLOWED_IMAGE_EXTENSIONS.has(fallbackExt.toLowerCase())
      ? fallbackExt.toLowerCase()
      : ".png";

  const trimmed = (rawName ?? "").trim();
  if (!trimmed) {
    return `image${safeExt}`;
  }

  // Extract basename if a full path or URL was provided
  const withoutQuery = trimmed.split(/[?#]/)[0] ?? trimmed;
  const segments = withoutQuery.split(/[/\\]/).filter(Boolean);
  let candidate = segments[segments.length - 1] ?? trimmed;
  try {
    candidate = decodeURIComponent(candidate);
  } catch {
    // keep raw candidate
  }

  // Strip control chars and forbidden filename characters across macOS/Windows/Linux
  candidate = candidate
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "");

  if (!candidate) {
    return `image${safeExt}`;
  }

  const ext = path.extname(candidate).toLowerCase();
  if (ext && ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
    const stem = candidate.slice(0, -ext.length).trim();
    return `${stem || "image"}${ext}`;
  }

  const maxStemLen = 120;
  const stem = candidate.length > maxStemLen ? candidate.slice(0, maxStemLen).trim() : candidate;
  return `${stem || "image"}${safeExt}`;
}

function buildSaveDialogFilters(ext: string): Array<{ name: string; extensions: string[] }> {
  const normalizedExt = ext.toLowerCase();
  const primary = SAVE_FILTER_NAME_BY_EXT[normalizedExt];
  const filters: Array<{ name: string; extensions: string[] }> = [];
  if (primary) {
    filters.push(primary);
  }
  filters.push({
    name: "All Images",
    extensions: ["png", "jpg", "jpeg", "webp", "gif", "svg", "bmp", "ico", "avif"],
  });
  return filters;
}

function extractLocalPathCandidate(input: ImageActionInput): string | null {
  const explicit = input.filePath?.trim();
  if (explicit) {
    const fromMediaUrl = extractConductorMediaImagePath(explicit);
    return fromMediaUrl ?? explicit;
  }
  const src = input.src?.trim();
  if (!src) return null;
  const fromMediaUrl = extractConductorMediaImagePath(src);
  if (fromMediaUrl) return fromMediaUrl;
  if (/^file:\/\//i.test(src)) return src;
  return null;
}

async function fetchRemoteImageBytes(
  url: string,
  fetchImpl: typeof fetch,
  suggestedName?: string,
): Promise<ResolvedImageBytesResult> {
  if (!isSafeInboxExternalUrl(url)) {
    return { ok: false, error: "安全でない画像 URL は取得できません。" };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REMOTE_IMAGE_FETCH_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) {
      return { ok: false, error: `画像を取得できませんでした (HTTP ${response.status})。` };
    }

    const contentLengthHeader = response.headers.get("content-length");
    if (contentLengthHeader) {
      const declaredBytes = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(declaredBytes) && declaredBytes > MAX_IMAGE_FILE_BYTES) {
        return { ok: false, error: "画像サイズが上限を超えています。" };
      }
    }

    const headerMime = (response.headers.get("content-type") ?? "")
      .split(";")[0]
      ?.trim()
      .toLowerCase();
    const urlPathMime = getMimeTypeForImagePath(url.split(/[?#]/)[0] ?? "");
    const mimeType =
      headerMime && headerMime.startsWith("image/")
        ? headerMime
        : urlPathMime;

    if (!mimeType) {
      return { ok: false, error: "取得したデータが画像形式ではありません。" };
    }

    const arrayBuf = await response.arrayBuffer();
    if (arrayBuf.byteLength === 0) {
      return { ok: false, error: "取得した画像データが空です。" };
    }
    if (arrayBuf.byteLength > MAX_IMAGE_FILE_BYTES) {
      return { ok: false, error: "画像サイズが上限を超えています。" };
    }

    const buffer = Buffer.from(arrayBuf);
    const ext = extensionForImageMimeType(mimeType);
    const fileName = sanitizeSaveFileName(suggestedName ?? url, ext);
    return {
      ok: true,
      buffer,
      mimeType,
      fileName,
      sourceKind: "remote",
    };
  } catch (err) {
    const message = (err as Error)?.name === "AbortError"
      ? "画像の取得がタイムアウトしました。"
      : `画像の取得に失敗しました: ${(err as Error).message}`;
    return { ok: false, error: message };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolves raw image bytes from a validated local file, inline `data:` URL, or safe `http(s):` URL.
 */
export async function resolveImageBytesForAction(
  input: ImageActionInput,
  options: ImageBytesResolveOptions = {},
): Promise<ResolvedImageBytesResult> {
  const localCandidate = extractLocalPathCandidate(input);
  let localFailureError: string | null = null;

  if (localCandidate) {
    const effectivePath = options.resolvePathFallback
      ? options.resolvePathFallback(localCandidate)
      : localCandidate;
    const inspected = inspectLocalImageFile(effectivePath);
    if (inspected.ok) {
      if (inspected.sizeBytes > MAX_IMAGE_FILE_BYTES) {
        return { ok: false, error: "画像サイズが上限を超えています。" };
      }
      try {
        const buffer = fs.readFileSync(inspected.realPath);
        return {
          ok: true,
          buffer,
          mimeType: inspected.mimeType,
          fileName: inspected.fileName,
          realPath: inspected.realPath,
          sourceKind: "local",
        };
      } catch (err) {
        localFailureError = `画像を読み込めませんでした: ${(err as Error).message}`;
      }
    } else {
      localFailureError = inspected.error;
    }
  }

  const src = input.src?.trim();
  if (src) {
    if (/^data:/i.test(src)) {
      const parsed = parseDataUrlToBuffer(src);
      if (!parsed.ok) return parsed;
      const ext = extensionForImageMimeType(parsed.mimeType);
      return {
        ok: true,
        buffer: parsed.buffer,
        mimeType: parsed.mimeType,
        fileName: sanitizeSaveFileName(input.fileName ?? input.label, ext),
        sourceKind: "data",
      };
    }

    if (isSafeInboxExternalUrl(src)) {
      return fetchRemoteImageBytes(
        src,
        options.fetchImpl ?? fetch,
        input.fileName ?? input.label,
      );
    }
  }

  return {
    ok: false,
    error: localFailureError ?? "操作できる画像ソースが見つかりません。",
  };
}

export async function copyImageToClipboard(
  input: ImageActionInput,
  deps: CopyImageDeps,
): Promise<ImageCopyResult> {
  const resolved = await resolveImageBytesForAction(input, {
    resolvePathFallback: deps.resolvePathFallback,
    fetchImpl: deps.fetchImpl,
  });
  if (!resolved.ok) {
    return { ok: false, error: resolved.error };
  }

  const nativeImg = deps.nativeImage.createFromBuffer(resolved.buffer);
  if (!nativeImg.isEmpty()) {
    deps.clipboard.writeImage(nativeImg);
    return { ok: true };
  }

  // Electron's nativeImage.createFromBuffer only decodes PNG/JPEG directly;
  // return a same-origin data URL so the renderer can rasterize WebP/SVG/GIF/AVIF via canvas.
  const dataUrl = `data:${resolved.mimeType};base64,${resolved.buffer.toString("base64")}`;
  return {
    ok: false,
    needsRasterize: true,
    dataUrl,
  };
}

export async function saveImageAs(
  input: ImageActionInput,
  deps: SaveImageDeps,
): Promise<ImageSaveResult> {
  const resolved = await resolveImageBytesForAction(input, {
    resolvePathFallback: deps.resolvePathFallback,
    fetchImpl: deps.fetchImpl,
  });
  if (!resolved.ok) {
    return { ok: false, error: resolved.error };
  }

  const fallbackExt = extensionForImageMimeType(resolved.mimeType);
  const suggestedFileName = sanitizeSaveFileName(
    input.fileName ?? resolved.fileName ?? input.label,
    fallbackExt,
  );
  const finalExt = path.extname(suggestedFileName).toLowerCase() || fallbackExt;
  const defaultPath = deps.defaultDownloadsDir
    ? path.join(deps.defaultDownloadsDir, suggestedFileName)
    : suggestedFileName;

  const dialogResult = await deps.showSaveDialog({
    title: deps.dialogTitle ?? "名前を付けて画像を保存",
    defaultPath,
    filters: buildSaveDialogFilters(finalExt),
  });

  if (dialogResult.canceled || !dialogResult.filePath) {
    return { ok: false, canceled: true };
  }

  try {
    const writeFile = deps.writeFile ?? ((p, buf) => fs.writeFileSync(p, buf));
    writeFile(dialogResult.filePath, resolved.buffer);
    return { ok: true, savedPath: dialogResult.filePath };
  } catch (err) {
    return {
      ok: false,
      error: `画像を保存できませんでした: ${(err as Error).message}`,
    };
  }
}

export async function openImageInDefaultApp(
  input: ImageActionInput,
  deps: OpenImageDefaultAppDeps,
): Promise<ImageOpenDefaultAppResult> {
  const localCandidate = extractLocalPathCandidate(input);
  let localFailureError: string | null = null;

  if (localCandidate) {
    const effectivePath = deps.resolvePathFallback
      ? deps.resolvePathFallback(localCandidate)
      : localCandidate;
    const inspected = inspectLocalImageFile(effectivePath);
    if (inspected.ok) {
      const errMsg = await deps.openPath(normalizePathForOsShell(inspected.realPath));
      if (errMsg && errMsg.trim()) {
        return { ok: false, error: errMsg.trim() };
      }
      return { ok: true };
    }
    localFailureError = inspected.error;
  }

  const src = input.src?.trim();
  if (src && isSafeInboxExternalUrl(src)) {
    try {
      await deps.openExternal(src);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: `URL を開けませんでした: ${(err as Error).message}`,
      };
    }
  }

  return {
    ok: false,
    error: localFailureError ?? "既定のアプリで開ける画像ファイルまたは URL がありません。",
  };
}
