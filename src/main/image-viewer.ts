import fs from "node:fs";
import path from "node:path";
import type { ImageReadResult } from "../shared/types.js";
import {
  inspectLocalTypedFile,
  inspectLocalTypedFileAsync,
  resolveLocalTypedPath,
  type LocalFileErrorCode,
  type ResolvedLocalPath,
} from "./local-path-resolver.js";

export const IMAGE_MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".jfif": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
};

export const ALLOWED_IMAGE_EXTENSIONS = new Set(Object.keys(IMAGE_MIME_BY_EXTENSION));

export const MAX_IMAGE_FILE_BYTES = 30 * 1024 * 1024; // 30 MB

export function getMimeTypeForImagePath(filePath: string): string | null {
  const ext = path.extname(filePath).toLowerCase();
  return IMAGE_MIME_BY_EXTENSION[ext] ?? null;
}

export function isAllowedImageExtension(filePath: string): boolean {
  return getMimeTypeForImagePath(filePath) !== null;
}

export type ResolvedImagePath = ResolvedLocalPath;

export type LocalImageErrorCode = LocalFileErrorCode;

export type InspectedLocalImage =
  | {
      ok: true;
      filePath: string;
      realPath: string;
      fileName: string;
      mimeType: string;
      sizeBytes: number;
      mtimeMs: number;
    }
  | {
      ok: false;
      filePath: string;
      error: string;
      errorCode: LocalImageErrorCode;
    };

export function resolveLocalImagePath(
  input: string,
  baseFilePath?: string,
): ResolvedImagePath {
  return resolveLocalTypedPath(input, {
    baseFilePath,
    emptyPathError: "画像ファイルパスが空です。",
    isAllowedPath: isAllowedImageExtension,
    unsupportedFormatError: (filePath) =>
      `対応していない画像形式です: ${path.basename(filePath)}`,
  });
}

export function inspectLocalImageFile(
  input: string,
  baseFilePath?: string,
): InspectedLocalImage {
  return inspectLocalTypedFile(input, {
    baseFilePath,
    emptyPathError: "画像ファイルパスが空です。",
    notFoundError: "画像ファイルが見つかりません。",
    accessErrorPrefix: "画像ファイルにアクセスできません",
    statErrorPrefix: "画像情報を取得できません",
    invalidSymlinkError: "リンク先が画像ファイルではないため読み込みを拒否しました。",
    isAllowedPath: isAllowedImageExtension,
    unsupportedFormatError: (filePath) =>
      `対応していない画像形式です: ${path.basename(filePath)}`,
    extractMeta: (realPath) => {
      const mimeType = getMimeTypeForImagePath(realPath);
      return mimeType ? { mimeType } : null;
    },
  });
}

export async function inspectLocalImageFileAsync(
  input: string,
  baseFilePath?: string,
): Promise<InspectedLocalImage> {
  return inspectLocalTypedFileAsync(input, {
    baseFilePath,
    emptyPathError: "画像ファイルパスが空です。",
    notFoundError: "画像ファイルが見つかりません。",
    accessErrorPrefix: "画像ファイルにアクセスできません",
    statErrorPrefix: "画像情報を取得できません",
    invalidSymlinkError: "リンク先が画像ファイルではないため読み込みを拒否しました。",
    isAllowedPath: isAllowedImageExtension,
    unsupportedFormatError: (filePath) =>
      `対応していない画像形式です: ${path.basename(filePath)}`,
    extractMeta: (realPath) => {
      const mimeType = getMimeTypeForImagePath(realPath);
      return mimeType ? { mimeType } : null;
    },
  });
}

export function buildConductorImageUrl(filePath: string, mtimeMs?: number): string {
  const base = `conductor-media://local/image?path=${encodeURIComponent(filePath)}`;
  if (typeof mtimeMs === "number" && Number.isFinite(mtimeMs) && mtimeMs > 0) {
    return `${base}&v=${Math.trunc(mtimeMs)}`;
  }
  return base;
}

/**
 * Validates a local image file and returns a lightweight `conductor-media://local/image` URL
 * without reading the file into memory or base64-encoding it over IPC.
 */
export function resolveLocalImageMediaUrl(
  input: string,
  baseFilePath?: string,
): ImageReadResult {
  const inspected = inspectLocalImageFile(input, baseFilePath);
  if (!inspected.ok) {
    return { ok: false, filePath: inspected.filePath, error: inspected.error };
  }

  const mediaUrl = buildConductorImageUrl(inspected.filePath, inspected.mtimeMs);
  return {
    ok: true,
    filePath: inspected.filePath,
    fileName: inspected.fileName,
    dataUrl: mediaUrl,
    mediaUrl,
    mimeType: inspected.mimeType,
    sizeBytes: inspected.sizeBytes,
  };
}

export async function resolveLocalImageMediaUrlAsync(
  input: string,
  baseFilePath?: string,
): Promise<ImageReadResult> {
  const inspected = await inspectLocalImageFileAsync(input, baseFilePath);
  if (!inspected.ok) {
    return { ok: false, filePath: inspected.filePath, error: inspected.error };
  }

  const mediaUrl = buildConductorImageUrl(inspected.filePath, inspected.mtimeMs);
  return {
    ok: true,
    filePath: inspected.filePath,
    fileName: inspected.fileName,
    dataUrl: mediaUrl,
    mediaUrl,
    mimeType: inspected.mimeType,
    sizeBytes: inspected.sizeBytes,
  };
}

export function readLocalImageFile(
  input: string,
  baseFilePath?: string,
): ImageReadResult {
  const inspected = inspectLocalImageFile(input, baseFilePath);
  if (!inspected.ok) {
    return { ok: false, filePath: inspected.filePath, error: inspected.error };
  }

  try {
    const buf = fs.readFileSync(inspected.realPath);
    const dataUrl = `data:${inspected.mimeType};base64,${buf.toString("base64")}`;
    return {
      ok: true,
      filePath: inspected.filePath,
      fileName: inspected.fileName,
      dataUrl,
      mimeType: inspected.mimeType,
      sizeBytes: inspected.sizeBytes,
    };
  } catch (err) {
    return {
      ok: false,
      filePath: inspected.filePath,
      error: `画像を読み込めませんでした: ${(err as Error).message}`,
    };
  }
}

export async function readLocalImageFileAsync(
  input: string,
  baseFilePath?: string,
): Promise<ImageReadResult> {
  const inspected = await inspectLocalImageFileAsync(input, baseFilePath);
  if (!inspected.ok) {
    return { ok: false, filePath: inspected.filePath, error: inspected.error };
  }

  try {
    const buf = await fs.promises.readFile(inspected.realPath);
    const dataUrl = `data:${inspected.mimeType};base64,${buf.toString("base64")}`;
    return {
      ok: true,
      filePath: inspected.filePath,
      fileName: inspected.fileName,
      dataUrl,
      mimeType: inspected.mimeType,
      sizeBytes: inspected.sizeBytes,
    };
  } catch (err) {
    return {
      ok: false,
      filePath: inspected.filePath,
      error: `画像を読み込めませんでした: ${(err as Error).message}`,
    };
  }
}
