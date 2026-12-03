import { stripLeadingSlashBeforeWindowsDrivePath } from "./markdown-utils.js";

const WINDOWS_DRIVE_CACHE_KEY_RE = /^[\\/]*[a-zA-Z]:[\\/]/;

export function normalizeMediaCacheKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (!trimmed) return "";
  if (/^(?:https?|data|blob|conductor-media):/i.test(trimmed)) {
    return trimmed;
  }
  if (WINDOWS_DRIVE_CACHE_KEY_RE.test(trimmed)) {
    return stripLeadingSlashBeforeWindowsDrivePath(trimmed).replace(/\\/g, "/");
  }
  return trimmed;
}

export interface MediaLruCacheConfig<TEntry extends { filePath: string }, TResult> {
  maxEntries: number;
  getDefaultLoader: () => ((target: string, baseFilePath?: string) => Promise<TResult>) | undefined;
  toSuccessResult: (entry: TEntry) => TResult;
  fromLoaderResult: (res: TResult, target: string) => TEntry | null;
  toErrorResult: (target: string, message: string, res?: TResult) => TResult;
  unavailableLoaderError: string;
  defaultLoadError: string;
}

export class MediaLruCache<TEntry extends { filePath: string }, TResult> {
  private readonly maxEntries: number;
  private readonly cache = new Map<string, TEntry>();
  private readonly inFlight = new Map<string, Promise<TResult>>();
  private readonly config: MediaLruCacheConfig<TEntry, TResult>;

  constructor(config: MediaLruCacheConfig<TEntry, TResult>) {
    this.config = config;
    this.maxEntries = Math.max(1, config.maxEntries);
  }

  public get(cacheKey: string): TEntry | null {
    const key = normalizeMediaCacheKey(cacheKey);
    const existing = this.cache.get(key);
    if (!existing) return null;
    // Refresh LRU recency
    this.cache.delete(key);
    this.cache.set(key, existing);
    return existing;
  }

  public set(cacheKey: string, entry: TEntry): void {
    const key = normalizeMediaCacheKey(cacheKey);
    this.cache.delete(key);
    this.cache.set(key, entry);
    while (this.cache.size > this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      this.cache.delete(oldestKey);
    }
  }

  public invalidate(cacheKey?: string): void {
    if (cacheKey === undefined) {
      this.cache.clear();
      this.inFlight.clear();
      return;
    }
    const key = normalizeMediaCacheKey(cacheKey);
    this.cache.delete(key);
    this.inFlight.delete(key);
  }

  public size(): number {
    return this.cache.size;
  }

  public async load(params: {
    target: string;
    baseFilePath?: string;
    cacheKey: string;
    forceReload?: boolean;
    loader?: (target: string, baseFilePath?: string) => Promise<TResult>;
  }): Promise<TResult> {
    const { target, baseFilePath, forceReload = false } = params;
    const cacheKey = normalizeMediaCacheKey(params.cacheKey);

    if (forceReload) {
      this.cache.delete(cacheKey);
    } else {
      const cached = this.get(cacheKey);
      if (cached) {
        return this.config.toSuccessResult(cached);
      }
      const pending = this.inFlight.get(cacheKey);
      if (pending) {
        return pending;
      }
    }

    const loader = params.loader ?? this.config.getDefaultLoader();
    if (!loader) {
      return this.config.toErrorResult(target, this.config.unavailableLoaderError);
    }

    const promise = Promise.resolve()
      .then(() => loader(target, baseFilePath))
      .then((res): TResult => {
        const entry = this.config.fromLoaderResult(res, target);
        if (entry) {
          this.set(cacheKey, entry);
          if (entry.filePath && entry.filePath !== cacheKey) {
            this.set(entry.filePath, entry);
          }
          return res;
        }
        return this.config.toErrorResult(target, this.config.defaultLoadError, res);
      })
      .catch((err): TResult =>
        this.config.toErrorResult(
          target,
          err instanceof Error ? err.message : this.config.defaultLoadError,
        ),
      )
      .finally(() => {
        if (this.inFlight.get(cacheKey) === promise) {
          this.inFlight.delete(cacheKey);
        }
      });

    this.inFlight.set(cacheKey, promise);
    return promise;
  }
}
