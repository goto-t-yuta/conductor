import type { ImageReadResult } from "../../shared/types.js";
import { MediaLruCache } from "./media-lru-cache.js";

export interface CachedMarkdownImage {
  dataUrl: string;
  filePath: string;
  fileName?: string;
  mimeType?: string;
  sizeBytes?: number;
}

export type LocalMarkdownImageLoader = (
  filePathOrUrl: string,
  baseFilePath?: string,
) => Promise<ImageReadResult>;

export const MAX_MARKDOWN_IMAGE_CACHE_ENTRIES = 120;

function getDefaultLocalImageLoader(): LocalMarkdownImageLoader | undefined {
  const g = globalThis as {
    window?: { conductor?: { imageReadFile?: LocalMarkdownImageLoader } };
  };
  return g.window?.conductor?.imageReadFile;
}

export class MarkdownImageCache extends MediaLruCache<CachedMarkdownImage, ImageReadResult> {
  constructor(maxEntries = MAX_MARKDOWN_IMAGE_CACHE_ENTRIES) {
    super({
      maxEntries,
      getDefaultLoader: getDefaultLocalImageLoader,
      toSuccessResult: (cached) => ({
        ok: true,
        filePath: cached.filePath,
        fileName: cached.fileName,
        dataUrl: cached.dataUrl,
        mimeType: cached.mimeType,
        sizeBytes: cached.sizeBytes,
      }),
      fromLoaderResult: (res, target) => {
        const resolvedUrl = res.mediaUrl || res.dataUrl;
        return res.ok && resolvedUrl
          ? {
              dataUrl: resolvedUrl,
              filePath: res.filePath || target,
              fileName: res.fileName,
              mimeType: res.mimeType,
              sizeBytes: res.sizeBytes,
            }
          : null;
      },
      toErrorResult: (target, message, res) => ({
        ok: false,
        filePath: res?.filePath || target,
        error: res?.error ?? message,
      }),
      unavailableLoaderError: "ローカル画像ローダーを利用できません。",
      defaultLoadError: "画像を読み込めませんでした。",
    });
  }
}

export const defaultMarkdownImageCache = new MarkdownImageCache();

export function getCachedMarkdownImage(cacheKey: string): CachedMarkdownImage | null {
  return defaultMarkdownImageCache.get(cacheKey);
}

export function loadLocalMarkdownImage(params: {
  target: string;
  baseFilePath?: string;
  cacheKey: string;
  forceReload?: boolean;
  loader?: LocalMarkdownImageLoader;
}): Promise<ImageReadResult> {
  return defaultMarkdownImageCache.load(params);
}

export function invalidateMarkdownImageCache(cacheKey?: string): void {
  defaultMarkdownImageCache.invalidate(cacheKey);
}
