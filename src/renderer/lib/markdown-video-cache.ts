import type { VideoReadResult } from "../../shared/types.js";
import { MediaLruCache } from "./media-lru-cache.js";

export interface CachedMarkdownVideo {
  mediaUrl: string;
  filePath: string;
  fileName?: string;
  mimeType?: string;
  sizeBytes?: number;
}

export type LocalMarkdownVideoLoader = (
  filePathOrUrl: string,
  baseFilePath?: string,
) => Promise<VideoReadResult>;

export const MAX_MARKDOWN_VIDEO_CACHE_ENTRIES = 60;

function getDefaultLocalVideoLoader(): LocalMarkdownVideoLoader | undefined {
  const g = globalThis as {
    window?: { conductor?: { mediaReadVideo?: LocalMarkdownVideoLoader } };
  };
  return g.window?.conductor?.mediaReadVideo;
}

export class MarkdownVideoCache extends MediaLruCache<CachedMarkdownVideo, VideoReadResult> {
  constructor(maxEntries = MAX_MARKDOWN_VIDEO_CACHE_ENTRIES) {
    super({
      maxEntries,
      getDefaultLoader: getDefaultLocalVideoLoader,
      toSuccessResult: (cached) => ({
        ok: true,
        filePath: cached.filePath,
        fileName: cached.fileName,
        mediaUrl: cached.mediaUrl,
        mimeType: cached.mimeType,
        sizeBytes: cached.sizeBytes,
      }),
      fromLoaderResult: (res, target) =>
        res.ok && res.mediaUrl
          ? {
              mediaUrl: res.mediaUrl,
              filePath: res.filePath || target,
              fileName: res.fileName,
              mimeType: res.mimeType,
              sizeBytes: res.sizeBytes,
            }
          : null,
      toErrorResult: (target, message, res) => ({
        ok: false,
        filePath: res?.filePath || target,
        error: res?.error ?? message,
      }),
      unavailableLoaderError: "ローカル動画ローダーを利用できません。",
      defaultLoadError: "動画を読み込めませんでした。",
    });
  }
}

export const defaultMarkdownVideoCache = new MarkdownVideoCache();
