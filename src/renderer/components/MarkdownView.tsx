import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import rehypeKatex from "rehype-katex";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { remarkConductorMath } from "../lib/remark-conductor-math.js";
import { Check, Copy, Film, FileText, FolderOpen, Globe, Image as ImageIcon, ImageOff, RotateCw, VideoOff } from "lucide-react";
import { extractFileExtension } from "../../shared/file-tree.js";
import type { AgentTask, Project } from "../../shared/types.js";
import {
  defaultMarkdownImageCache,
  type LocalMarkdownImageLoader,
  type MarkdownImageCache,
} from "../lib/markdown-image-cache.js";
import {
  defaultMarkdownVideoCache,
  type LocalMarkdownVideoLoader,
  type MarkdownVideoCache,
} from "../lib/markdown-video-cache.js";
import {
  classifyLinkHref,
  classifyMarkdownImageSrc,
  classifyMarkdownVideoSrc,
  createRehypeHighlightMentions,
  isVideoPathOrUrl,
  normalizeMarkdownSpacedMediaDestinations,
  rehypePreserveWindowsDriveUrls,
  remarkSingleLineBreaks,
  transformMarkdownUrl,
  uniqueSlug,
} from "../lib/markdown-utils.js";
import { isMermaidLanguage } from "../lib/mermaid-renderer.js";
import { t, type UiLocale } from "../../shared/i18n.js";
import {
  handleImageElementContextMenu,
  useImageContextMenu,
  type OpenImageContextMenuRequest,
} from "./ImageContextMenu.js";
import {
  handleLinkContextMenu,
  resolveLinkContextMenuTarget,
  shouldIgnoreLinkContextMenuForSelection,
  useLinkContextMenu,
  type OpenLinkContextMenuRequest,
} from "./LinkContextMenu.js";
import { MermaidBlock } from "./MermaidBlock.js";

export interface MarkdownOpenedImage {
  src: string;
  alt?: string;
  filePath?: string;
}

export interface MarkdownInlineMentionConfig {
  projects: Project[];
  tasks: AgentTask[];
  onOpenTask: (taskId: string) => void;
}

interface MarkdownViewProps {
  content: string;
  locale?: UiLocale;
  onOpenUrl: (url: string) => void;
  onOpenUrlNewTab?: (url: string) => void;
  onOpenExternalUrl?: (url: string) => void;
  onLinkContextMenu?: (request: OpenLinkContextMenuRequest) => void;
  onImageContextMenu?: (request: OpenImageContextMenuRequest) => void;
  onOpenMarkdownFile?: (target: string, baseFilePath?: string) => void;
  onOpenCodeFile?: (filePath: string) => void;
  onOpenImage?: (image: MarkdownOpenedImage) => void;
  baseFilePath?: string;
  variant?: "chat" | "user" | "document";
  preserveSingleLineBreaks?: boolean;
  mentionContext?: MarkdownInlineMentionConfig;
  headingIdPrefix?: string;
  onScrollToHeading?: (id: string) => void;
  imageReloadVersion?: number;
  imageCache?: MarkdownImageCache;
  loadLocalImage?: LocalMarkdownImageLoader;
  videoCache?: MarkdownVideoCache;
  loadLocalVideo?: LocalMarkdownVideoLoader;
}

const RAW_HTML_TAG_OR_COMMENT_RE =
  /<(?:[a-zA-Z][a-zA-Z0-9-]*(?:[\s/>]|$)|\/[a-zA-Z][a-zA-Z0-9-]*\s*>|!--)/;
const MATH_CODE_FENCE_RE = /(?:^|\n)\s{0,3}(?:`{3,}|~{3,})\s*math\b/i;

/**
 * Fast-path check for whether Markdown content may contain raw HTML tags/comments
 * requiring `rehype-raw` (parse5) + `rehype-sanitize`. CommonMark autolinks like
 * `<https://...>` and `<file:///...>` contain `:` after the scheme and do not trigger this.
 */
export function hasMarkdownRawHtml(markdown: string): boolean {
  if (!markdown.includes("<")) return false;
  return RAW_HTML_TAG_OR_COMMENT_RE.test(markdown);
}

/**
 * Fast-path check for whether Markdown content may contain LaTeX math (`$...$`,
 * `$$...$$`, backslash delimiters, or fenced `math` blocks).
 */
export function hasMarkdownMath(markdown: string): boolean {
  if (markdown.includes("$")) return true;
  if (markdown.includes("\\(") || markdown.includes("\\[")) return true;
  if (!markdown.includes("math") && !markdown.includes("MATH")) return false;
  return MATH_CODE_FENCE_RE.test(markdown);
}

const REMARK_PLUGINS_PLAIN = [remarkGfm];
const REMARK_PLUGINS_PLAIN_BR = [remarkGfm, remarkSingleLineBreaks];
const REMARK_PLUGINS_MATH = [remarkGfm, remarkConductorMath];
const REMARK_PLUGINS_MATH_BR = [remarkGfm, remarkConductorMath, remarkSingleLineBreaks];

export const CONDUCTOR_SANITIZE_SCHEMA = {
  ...defaultSchema,
  tagNames: Array.from(new Set([...(defaultSchema.tagNames ?? []), "video"])),
  protocols: {
    ...defaultSchema.protocols,
    href: [...(defaultSchema.protocols?.href ?? []), "file"],
    src: ["http", "https", "file", "data", "blob", "conductor-media"],
  },
  attributes: {
    ...defaultSchema.attributes,
    code: [["className", /^language-./, "math-inline", "math-display"]],
    img: [...(defaultSchema.attributes?.img ?? []), "loading", "decoding"],
    source: [
      ...(defaultSchema.attributes?.source ?? []),
      "src",
      "srcSet",
      "media",
      "type",
      "sizes",
    ],
    video: [
      "src",
      "poster",
      "controls",
      "loop",
      "muted",
      "playsInline",
      "preload",
      "width",
      "height",
      "title",
    ],
  },
};

export function conductorUrlTransform(url: string, key: string): string {
  return transformMarkdownUrl(url, key, defaultUrlTransform);
}

export interface MarkdownLinkClickEventLike {
  preventDefault(): void;
}

export interface HandleMarkdownLinkClickParams {
  href: string | undefined;
  baseFilePath?: string;
  linkText?: string;
  headingIdPrefix?: string;
  onOpenUrl: (url: string) => void;
  onOpenMarkdownFile?: (target: string, baseFilePath?: string) => void;
  onOpenCodeFile?: (filePath: string) => void;
  onOpenImage?: (image: MarkdownOpenedImage) => void;
  onScrollToHeading?: (id: string) => void;
  imageCache?: MarkdownImageCache;
}

/**
 * Handles anchor clicks rendered inside `MarkdownView` so local `file://` links
 * (`.md`, images, `.html`/`.htm`, and other local files) never navigate the main
 * Conductor window away from the app UI.
 */
export function handleMarkdownLinkClick(
  e: MarkdownLinkClickEventLike,
  params: HandleMarkdownLinkClickParams,
) {
  const classified = classifyLinkHref(params.href, params.baseFilePath);

  if (classified.kind === "web" || classified.kind === "localHtml") {
    e.preventDefault();
    params.onOpenUrl(classified.url);
    return classified;
  }

  if (classified.kind === "markdown") {
    e.preventDefault();
    if (params.onOpenMarkdownFile) {
      params.onOpenMarkdownFile(classified.target, classified.baseFilePath);
    }
    return classified;
  }

  if (classified.kind === "image") {
    e.preventDefault();
    if (params.onOpenImage) {
      const cacheKey = classified.resolvedPath ?? classified.target;
      const cached = params.imageCache?.get(cacheKey) ?? null;
      const alt = params.linkText?.trim() || undefined;
      params.onOpenImage({
        src: cached?.dataUrl ?? classified.resolvedPath ?? classified.target,
        alt,
        filePath: cached?.filePath ?? classified.resolvedPath ?? classified.target,
      });
    }
    return classified;
  }

  if (classified.kind === "anchor") {
    e.preventDefault();
    if (params.onScrollToHeading) {
      params.onScrollToHeading(classified.id);
    } else if (params.headingIdPrefix && typeof document !== "undefined") {
      const el = document.getElementById(`${params.headingIdPrefix}${classified.id}`);
      el?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    return classified;
  }

  // Guard: never allow unhandled `file://`, relative paths, or non-mailto/tel links
  // to navigate the main Electron window away from Conductor UI.
  if (!/^(?:mailto|tel):/i.test(classified.href)) {
    e.preventDefault();
    if (params.onOpenCodeFile && !classified.href.startsWith("//")) {
      const target = resolveLinkContextMenuTarget(classified.href, params.baseFilePath);
      if (target?.kind === "local" && extractFileExtension(target.filePath) === ".csv") {
        params.onOpenCodeFile(target.filePath);
      }
    }
  }
  return classified;
}

type LocalImageLoadState =
  | { key: string; status: "loading" }
  | { key: string; status: "loaded"; dataUrl: string; filePath: string }
  | { key: string; status: "error"; error: string; filePath?: string };

interface MarkdownImageProps {
  src?: string;
  alt?: string;
  title?: string;
  width?: number | string;
  height?: number | string;
  className?: string;
  style?: React.CSSProperties;
  baseFilePath?: string;
  onOpenImage?: (image: MarkdownOpenedImage) => void;
  onImageContextMenu?: (request: OpenImageContextMenuRequest) => void;
  imageReloadVersion: number;
  imageCache: MarkdownImageCache;
  loadLocalImage?: LocalMarkdownImageLoader;
  locale: UiLocale;
}

const MarkdownImage: React.FC<MarkdownImageProps> = React.memo(({
  src,
  alt,
  title,
  width,
  height,
  className,
  style,
  baseFilePath,
  onOpenImage,
  onImageContextMenu,
  imageReloadVersion,
  imageCache,
  loadLocalImage,
  locale,
}) => {
  const imageMenuCtx = useImageContextMenu();
  const classified = useMemo(
    () => classifyMarkdownImageSrc(src, baseFilePath),
    [src, baseFilePath],
  );
  const [retryState, setRetryState] = useState<{ cacheKey: string; nonce: number }>({
    cacheKey: "",
    nonce: 0,
  });
  const [directErrorKey, setDirectErrorKey] = useState<string | null>(null);
  const [localState, setLocalState] = useState<LocalImageLoadState | null>(null);

  const activeRetryNonce =
    classified.kind === "local" && retryState.cacheKey === classified.cacheKey
      ? retryState.nonce
      : 0;

  const requestKey =
    classified.kind === "local"
      ? `${classified.cacheKey}::${imageReloadVersion}::${activeRetryNonce}`
      : "";

  const directKey =
    classified.kind === "direct" ? `${classified.src}::${imageReloadVersion}` : "";

  useEffect(() => {
    if (classified.kind !== "local") return;

    const cached = activeRetryNonce === 0 ? imageCache.get(classified.cacheKey) : null;
    if (cached) {
      setLocalState({
        key: requestKey,
        status: "loaded",
        dataUrl: cached.dataUrl,
        filePath: cached.filePath,
      });
      return;
    }

    let cancelled = false;
    setLocalState({ key: requestKey, status: "loading" });

    void imageCache
      .load({
        target: classified.target,
        baseFilePath: classified.baseFilePath,
        cacheKey: classified.cacheKey,
        forceReload: activeRetryNonce > 0,
        loader: loadLocalImage,
      })
      .then((res) => {
        if (cancelled) return;
        const resolvedSrc = res.mediaUrl || res.dataUrl;
        if (res.ok && resolvedSrc) {
          setLocalState({
            key: requestKey,
            status: "loaded",
            dataUrl: resolvedSrc,
            filePath: res.filePath || classified.resolvedPath || classified.target,
          });
        } else {
          setLocalState({
            key: requestKey,
            status: "error",
            error: res.error ?? `${t(locale, "markdown.imageLoadFailed")}。`,
            filePath: res.filePath || classified.resolvedPath || classified.target,
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [classified, imageCache, loadLocalImage, requestKey, activeRetryNonce, locale]);

  const handleOpen = (resolvedSrc: string, filePath?: string) => (e: React.MouseEvent<HTMLImageElement>) => {
    if (!onOpenImage || e.currentTarget.closest("a")) return;
    e.preventDefault();
    onOpenImage({ src: resolvedSrc, alt, filePath });
  };

  const mergedClassName = [
    "max-w-full h-auto rounded-lg",
    onOpenImage ? "cursor-zoom-in transition-opacity hover:opacity-95" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  if (classified.kind === "direct") {
    if (directErrorKey === directKey) {
      return (
        <span
          data-testid="markdown-image-error"
          className="inline-flex items-center gap-2 max-w-full my-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-100/80 dark:bg-zinc-900/70 text-[11.5px] text-zinc-600 dark:text-zinc-400 align-middle"
        >
          <ImageOff className="w-3.5 h-3.5 text-rose-500 shrink-0" />
          <span className="truncate">
            {alt ? `${alt} — ` : ""}
            {t(locale, "markdown.imageLoadFailed")} ({classified.src})
          </span>
        </span>
      );
    }

    return (
      <img
        src={classified.src}
        alt={alt ?? ""}
        title={title ?? (onOpenImage ? t(locale, "markdown.imageZoomTitle") : undefined)}
        width={width}
        height={height}
        style={style}
        loading="lazy"
        decoding="async"
        data-testid="markdown-image"
        onError={() => setDirectErrorKey(directKey)}
        onClick={handleOpen(classified.src)}
        onContextMenu={(e) => {
          const openMenu = onImageContextMenu ?? imageMenuCtx?.openImageContextMenu;
          if (!openMenu) return;
          handleImageElementContextMenu(e, {
            src: classified.src,
            label: alt || title,
            onImageContextMenu: openMenu,
          });
        }}
        className={mergedClassName}
      />
    );
  }

  if (classified.kind === "invalid") {
    return (
      <span
        data-testid="markdown-image-error"
        className="inline-flex items-center gap-2 max-w-full my-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-100/80 dark:bg-zinc-900/70 text-[11.5px] text-zinc-600 dark:text-zinc-400 align-middle"
      >
        <ImageOff className="w-3.5 h-3.5 text-amber-500 shrink-0" />
        <span className="truncate">
          {alt ? `${alt}: ` : ""}
          {classified.error}
          {classified.raw ? ` (${classified.raw})` : ""}
        </span>
      </span>
    );
  }

  // Local image: prefer synchronous cache hit to avoid flicker on re-render
  const syncCached = activeRetryNonce === 0 ? imageCache.get(classified.cacheKey) : null;
  const activeState: LocalImageLoadState =
    localState && localState.key === requestKey
      ? localState
      : syncCached
        ? {
            key: requestKey,
            status: "loaded",
            dataUrl: syncCached.dataUrl,
            filePath: syncCached.filePath,
          }
        : { key: requestKey, status: "loading" };

  if (activeState.status === "loaded") {
    return (
      <img
        src={activeState.dataUrl}
        alt={alt ?? ""}
        title={title ?? (onOpenImage ? t(locale, "markdown.imageZoomTitle") : activeState.filePath)}
        width={width}
        height={height}
        style={style}
        loading="lazy"
        decoding="async"
        data-testid="markdown-image"
        data-markdown-image-path={activeState.filePath}
        onError={() =>
          setLocalState({
            key: requestKey,
            status: "error",
            error: t(locale, "markdown.imageRenderFailed"),
            filePath: activeState.filePath,
          })
        }
        onClick={handleOpen(activeState.dataUrl, activeState.filePath)}
        onContextMenu={(e) => {
          const openMenu = onImageContextMenu ?? imageMenuCtx?.openImageContextMenu;
          if (!openMenu) return;
          handleImageElementContextMenu(e, {
            src: activeState.dataUrl,
            filePath: activeState.filePath,
            label: alt || title,
            onImageContextMenu: openMenu,
          });
        }}
        className={mergedClassName}
      />
    );
  }

  if (activeState.status === "error") {
    const displayPath = activeState.filePath ?? classified.resolvedPath ?? classified.target;
    return (
      <span
        data-testid="markdown-image-error"
        data-markdown-image-path={displayPath}
        className="inline-flex flex-wrap items-center gap-2 max-w-full my-1 px-2.5 py-1.5 rounded-lg border border-rose-500/25 bg-rose-500/5 text-[11.5px] text-zinc-600 dark:text-zinc-300 align-middle"
      >
        <ImageOff className="w-3.5 h-3.5 text-rose-500 shrink-0" />
        <span className="min-w-0 break-all">
          {alt ? <span className="font-medium mr-1">{alt}</span> : null}
          <span className="text-rose-600 dark:text-rose-400">{activeState.error}</span>
          <span className="ml-1.5 font-mono text-[10.5px] text-zinc-400">{displayPath}</span>
        </span>
        <button
          type="button"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            imageCache.invalidate(classified.cacheKey);
            setRetryState((prev) => ({
              cacheKey: classified.cacheKey,
              nonce: prev.cacheKey === classified.cacheKey ? prev.nonce + 1 : 1,
            }));
          }}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-zinc-200/70 dark:bg-zinc-800 hover:bg-zinc-300/70 dark:hover:bg-zinc-700 text-[10.5px] font-medium cursor-pointer shrink-0"
        >
          <RotateCw className="w-2.5 h-2.5" />
          <span>{t(locale, "common.retry")}</span>
        </button>
      </span>
    );
  }

  return (
    <span
      data-testid="markdown-image-loading"
      data-markdown-image-path={classified.resolvedPath ?? classified.target}
      className="inline-flex items-center gap-1.5 max-w-full my-1 px-2.5 py-1.5 rounded-lg border border-zinc-200/80 dark:border-zinc-800 bg-zinc-100/70 dark:bg-zinc-900/60 text-[11.5px] text-zinc-500 dark:text-zinc-400 align-middle"
    >
      <ImageIcon className="w-3.5 h-3.5 text-zinc-400 animate-pulse shrink-0" />
      <span className="truncate">
        {t(locale, "markdown.imageLoading", { name: alt || classified.target })}
      </span>
    </span>
  );
});

type LocalVideoLoadState =
  | { key: string; status: "loading" }
  | { key: string; status: "loaded"; mediaUrl: string; filePath: string; fileName?: string }
  | { key: string; status: "error"; error: string; filePath?: string };

interface MarkdownVideoProps {
  src?: string;
  alt?: string;
  title?: string;
  poster?: string;
  loop?: boolean;
  muted?: boolean;
  width?: number | string;
  height?: number | string;
  className?: string;
  style?: React.CSSProperties;
  baseFilePath?: string;
  imageReloadVersion: number;
  videoCache: MarkdownVideoCache;
  loadLocalVideo?: LocalMarkdownVideoLoader;
  locale: UiLocale;
}

function getBaseFileName(rawPath: string | undefined): string {
  if (!rawPath) return "";
  const cleaned = rawPath.split("#")[0]?.split("?")[0] ?? rawPath;
  const parts = cleaned.split(/[/\\]/);
  return parts[parts.length - 1] || cleaned;
}

function openVideoInFinder(filePath: string): void {
  const g = globalThis as {
    window?: { conductor?: { openPathInFinder?: (targetPath: string) => Promise<void> | void } };
  };
  void g.window?.conductor?.openPathInFinder?.(filePath);
}

const MarkdownVideo: React.FC<MarkdownVideoProps> = React.memo(({
  src,
  alt,
  title,
  poster,
  loop,
  muted,
  width,
  height,
  className,
  style,
  baseFilePath,
  imageReloadVersion,
  videoCache,
  loadLocalVideo,
  locale,
}) => {
  const classified = useMemo(
    () => classifyMarkdownVideoSrc(src, baseFilePath),
    [src, baseFilePath],
  );
  const [retryState, setRetryState] = useState<{ cacheKey: string; nonce: number }>({
    cacheKey: "",
    nonce: 0,
  });
  const [directErrorKey, setDirectErrorKey] = useState<string | null>(null);
  const [localState, setLocalState] = useState<LocalVideoLoadState | null>(null);

  const activeRetryNonce =
    classified.kind === "local" && retryState.cacheKey === classified.cacheKey
      ? retryState.nonce
      : 0;

  const requestKey =
    classified.kind === "local"
      ? `${classified.cacheKey}::${imageReloadVersion}::${activeRetryNonce}`
      : "";

  const directKey =
    classified.kind === "direct" ? `${classified.src}::${imageReloadVersion}` : "";

  useEffect(() => {
    if (classified.kind !== "local") return;

    const cached = activeRetryNonce === 0 ? videoCache.get(classified.cacheKey) : null;
    if (cached) {
      setLocalState({
        key: requestKey,
        status: "loaded",
        mediaUrl: cached.mediaUrl,
        filePath: cached.filePath,
        fileName: cached.fileName,
      });
      return;
    }

    let cancelled = false;
    setLocalState({ key: requestKey, status: "loading" });

    void videoCache
      .load({
        target: classified.target,
        baseFilePath: classified.baseFilePath,
        cacheKey: classified.cacheKey,
        forceReload: activeRetryNonce > 0,
        loader: loadLocalVideo,
      })
      .then((res) => {
        if (cancelled) return;
        if (res.ok && res.mediaUrl) {
          setLocalState({
            key: requestKey,
            status: "loaded",
            mediaUrl: res.mediaUrl,
            filePath: res.filePath || classified.resolvedPath || classified.target,
            fileName: res.fileName,
          });
        } else {
          setLocalState({
            key: requestKey,
            status: "error",
            error: res.error ?? `${t(locale, "markdown.videoLoadFailed")}。`,
            filePath: res.filePath || classified.resolvedPath || classified.target,
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [classified, videoCache, loadLocalVideo, requestKey, activeRetryNonce, locale]);

  const videoClassName = [
    "block max-w-full max-h-[420px] w-full bg-black",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");

  if (classified.kind === "direct") {
    if (directErrorKey === directKey) {
      return (
        <span
          data-testid="markdown-video-error"
          className="inline-flex items-center gap-2 max-w-full my-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-100/80 dark:bg-zinc-900/70 text-[11.5px] text-zinc-600 dark:text-zinc-400 align-middle"
        >
          <VideoOff className="w-3.5 h-3.5 text-rose-500 shrink-0" />
          <span className="truncate">
            {alt ? `${alt} — ` : ""}
            {t(locale, "markdown.videoLoadFailed")} ({classified.src})
          </span>
        </span>
      );
    }

    const label = alt?.trim() || title?.trim() || getBaseFileName(classified.src);

    return (
      <span
        data-testid="markdown-video-container"
        className="block my-2 max-w-full rounded-lg overflow-hidden border border-zinc-200/80 dark:border-zinc-800 bg-zinc-950"
      >
        <video
          src={classified.src}
          controls
          playsInline
          preload="metadata"
          poster={poster}
          loop={loop}
          muted={muted}
          width={width}
          height={height}
          title={title ?? alt}
          aria-label={alt || title || label || undefined}
          style={style}
          data-testid="markdown-video"
          onError={() => setDirectErrorKey(directKey)}
          className={videoClassName}
        />
        {label && (
          <span className="flex items-center gap-1.5 px-2.5 py-1.5 bg-zinc-100/90 dark:bg-zinc-900/90 border-t border-zinc-200/70 dark:border-zinc-800 text-[11px] text-zinc-600 dark:text-zinc-400">
            <Film className="w-3 h-3 text-indigo-500 shrink-0" />
            <span className="truncate">{label}</span>
          </span>
        )}
      </span>
    );
  }

  if (classified.kind === "invalid") {
    return (
      <span
        data-testid="markdown-video-error"
        className="inline-flex items-center gap-2 max-w-full my-1 px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-100/80 dark:bg-zinc-900/70 text-[11.5px] text-zinc-600 dark:text-zinc-400 align-middle"
      >
        <VideoOff className="w-3.5 h-3.5 text-amber-500 shrink-0" />
        <span className="truncate">
          {alt ? `${alt}: ` : ""}
          {classified.error}
          {classified.raw ? ` (${classified.raw})` : ""}
        </span>
      </span>
    );
  }

  // Local video: prefer synchronous cache hit to avoid flicker on re-render
  const syncCached = activeRetryNonce === 0 ? videoCache.get(classified.cacheKey) : null;
  const activeState: LocalVideoLoadState =
    localState && localState.key === requestKey
      ? localState
      : syncCached
        ? {
            key: requestKey,
            status: "loaded",
            mediaUrl: syncCached.mediaUrl,
            filePath: syncCached.filePath,
            fileName: syncCached.fileName,
          }
        : { key: requestKey, status: "loading" };

  if (activeState.status === "loaded") {
    const label =
      alt?.trim() ||
      title?.trim() ||
      activeState.fileName ||
      getBaseFileName(activeState.filePath);

    return (
      <span
        data-testid="markdown-video-container"
        className="block my-2 max-w-full rounded-lg overflow-hidden border border-zinc-200/80 dark:border-zinc-800 bg-zinc-950"
      >
        <video
          src={activeState.mediaUrl}
          controls
          playsInline
          preload="metadata"
          poster={poster}
          loop={loop}
          muted={muted}
          width={width}
          height={height}
          title={title ?? alt ?? activeState.filePath}
          aria-label={alt || title || label || undefined}
          style={style}
          data-testid="markdown-video"
          data-markdown-video-path={activeState.filePath}
          onError={() =>
            setLocalState({
              key: requestKey,
              status: "error",
              error: t(locale, "markdown.videoRenderFailed"),
              filePath: activeState.filePath,
            })
          }
          className={videoClassName}
        />
        <span className="flex items-center justify-between gap-2 px-2.5 py-1.5 bg-zinc-100/90 dark:bg-zinc-900/90 border-t border-zinc-200/70 dark:border-zinc-800 text-[11px] text-zinc-600 dark:text-zinc-400">
          <span className="inline-flex items-center gap-1.5 min-w-0">
            <Film className="w-3 h-3 text-indigo-500 shrink-0" />
            <span className="truncate" title={activeState.filePath}>
              {label}
            </span>
          </span>
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              openVideoInFinder(activeState.filePath);
            }}
            title={t(locale, "markdown.videoOpenInFinderTitle")}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-zinc-200/70 dark:bg-zinc-800 hover:bg-zinc-300/70 dark:hover:bg-zinc-700 text-[10.5px] font-medium text-zinc-700 dark:text-zinc-200 cursor-pointer shrink-0"
          >
            <FolderOpen className="w-2.5 h-2.5" />
            <span>{t(locale, "markdown.videoRevealInFinder")}</span>
          </button>
        </span>
      </span>
    );
  }

  if (activeState.status === "error") {
    const displayPath = activeState.filePath ?? classified.resolvedPath ?? classified.target;
    return (
      <span
        data-testid="markdown-video-error"
        data-markdown-video-path={displayPath}
        className="inline-flex flex-wrap items-center gap-2 max-w-full my-1 px-2.5 py-1.5 rounded-lg border border-rose-500/25 bg-rose-500/5 text-[11.5px] text-zinc-600 dark:text-zinc-300 align-middle"
      >
        <VideoOff className="w-3.5 h-3.5 text-rose-500 shrink-0" />
        <span className="min-w-0 break-all">
          {alt ? <span className="font-medium mr-1">{alt}</span> : null}
          <span className="text-rose-600 dark:text-rose-400">{activeState.error}</span>
          <span className="ml-1.5 font-mono text-[10.5px] text-zinc-400">{displayPath}</span>
        </span>
        {displayPath && (
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              openVideoInFinder(displayPath);
            }}
            title={t(locale, "markdown.videoOpenInFinderTitle")}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-zinc-200/70 dark:bg-zinc-800 hover:bg-zinc-300/70 dark:hover:bg-zinc-700 text-[10.5px] font-medium cursor-pointer shrink-0"
          >
            <FolderOpen className="w-2.5 h-2.5" />
            <span>{t(locale, "markdown.videoRevealInFinder")}</span>
          </button>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            videoCache.invalidate(classified.cacheKey);
            setRetryState((prev) => ({
              cacheKey: classified.cacheKey,
              nonce: prev.cacheKey === classified.cacheKey ? prev.nonce + 1 : 1,
            }));
          }}
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-zinc-200/70 dark:bg-zinc-800 hover:bg-zinc-300/70 dark:hover:bg-zinc-700 text-[10.5px] font-medium cursor-pointer shrink-0"
        >
          <RotateCw className="w-2.5 h-2.5" />
          <span>{t(locale, "common.retry")}</span>
        </button>
      </span>
    );
  }

  return (
    <span
      data-testid="markdown-video-loading"
      data-markdown-video-path={classified.resolvedPath ?? classified.target}
      className="inline-flex items-center gap-1.5 max-w-full my-1 px-2.5 py-1.5 rounded-lg border border-zinc-200/80 dark:border-zinc-800 bg-zinc-100/70 dark:bg-zinc-900/60 text-[11.5px] text-zinc-500 dark:text-zinc-400 align-middle"
    >
      <Film className="w-3.5 h-3.5 text-zinc-400 animate-pulse shrink-0" />
      <span className="truncate">
        {t(locale, "markdown.videoLoading", { name: alt || classified.target })}
      </span>
    </span>
  );
});

function extractVideoSourceFromChildren(children: React.ReactNode): string | undefined {
  for (const child of React.Children.toArray(children)) {
    if (React.isValidElement<{ src?: string; srcSet?: string }>(child)) {
      if (typeof child.props?.src === "string" && child.props.src.trim()) {
        return child.props.src;
      }
      if (typeof child.props?.srcSet === "string" && child.props.srcSet.trim()) {
        return child.props.srcSet.split(",")[0]?.trim().split(/\s+/)[0];
      }
    }
  }
  return undefined;
}

interface MarkdownPictureSourceProps extends React.SourceHTMLAttributes<HTMLSourceElement> {
  baseFilePath?: string;
  imageReloadVersion: number;
  imageCache: MarkdownImageCache;
  loadLocalImage?: LocalMarkdownImageLoader;
}

/**
 * Resolves local <source srcset="..."> entries inside GitHub-style <picture> blocks.
 * Returns null while unresolved so the fallback <img> inside <picture> renders cleanly.
 */
const MarkdownPictureSource: React.FC<MarkdownPictureSourceProps> = React.memo(({
  srcSet,
  baseFilePath,
  imageReloadVersion,
  imageCache,
  loadLocalImage,
  ...rest
}) => {
  const parsed = useMemo(() => {
    if (!srcSet) return null;
    const firstCandidate = srcSet.split(",")[0]?.trim();
    if (!firstCandidate) return null;
    const parts = firstCandidate.split(/\s+/);
    const url = parts[0];
    const descriptor = parts.slice(1).join(" ");
    return { url, descriptor };
  }, [srcSet]);

  const classified = useMemo(
    () => (parsed ? classifyMarkdownImageSrc(parsed.url, baseFilePath) : null),
    [parsed, baseFilePath],
  );

  const requestKey =
    classified?.kind === "local" ? `${classified.cacheKey}::${imageReloadVersion}` : "";

  const [loadedSrc, setLoadedSrc] = useState<{ key: string; dataUrl: string } | null>(null);

  useEffect(() => {
    if (!classified || classified.kind !== "local") return;
    const cached = imageCache.get(classified.cacheKey);
    if (cached) {
      setLoadedSrc({ key: requestKey, dataUrl: cached.dataUrl });
      return;
    }

    let cancelled = false;
    void imageCache
      .load({
        target: classified.target,
        baseFilePath: classified.baseFilePath,
        cacheKey: classified.cacheKey,
        loader: loadLocalImage,
      })
      .then((res) => {
        if (!cancelled && res.ok && res.dataUrl) {
          setLoadedSrc({ key: requestKey, dataUrl: res.dataUrl });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [classified, imageCache, loadLocalImage, requestKey]);

  if (!parsed || !classified || classified.kind === "invalid") {
    return null;
  }

  let resolvedUrl: string | null = null;
  if (classified.kind === "direct") {
    resolvedUrl = classified.src;
  } else {
    const syncCached = imageCache.get(classified.cacheKey);
    if (loadedSrc && loadedSrc.key === requestKey) {
      resolvedUrl = loadedSrc.dataUrl;
    } else if (syncCached) {
      resolvedUrl = syncCached.dataUrl;
    }
  }

  if (!resolvedUrl) {
    return null;
  }

  const finalSrcSet = parsed.descriptor ? `${resolvedUrl} ${parsed.descriptor}` : resolvedUrl;
  return <source {...rest} srcSet={finalSrcSet} />;
});

function extractNodeText(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractNodeText).join("");
  }
  if (React.isValidElement<{ children?: React.ReactNode }>(node)) {
    return extractNodeText(node.props.children);
  }
  return "";
}

const CodeBlock = React.memo(function CodeBlock({
  language,
  code,
  isUserBubble = false,
}: {
  language: string;
  code: string;
  isUserBubble?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const lineCount = code.length === 0 ? 0 : code.split("\n").length;

  return (
    <div
      className={`${
        isUserBubble
          ? "my-2 border-indigo-500/20 dark:border-indigo-400/25 bg-white/85 dark:bg-[#121520]/90 text-zinc-900 dark:text-zinc-100"
          : "my-2.5 border-zinc-200/80 dark:border-zinc-800 bg-zinc-50 dark:bg-[#14171f]"
      } overflow-hidden rounded-lg border`}
    >
      <div
        className={`flex items-center justify-between px-3 py-1.5 text-[11px] border-b ${
          isUserBubble
            ? "text-zinc-600 dark:text-zinc-300 bg-indigo-500/[0.07] dark:bg-indigo-950/60 border-indigo-500/15 dark:border-indigo-400/20"
            : "text-zinc-500 dark:text-zinc-400 bg-zinc-100/80 dark:bg-zinc-900/80 border-zinc-200/70 dark:border-zinc-800"
        }`}
      >
        <div className="flex items-center gap-2">
          <span className="font-mono font-medium">{language || "code"}</span>
          {lineCount > 1 && (
            <span
              className={`text-[10px] ${
                isUserBubble
                  ? "text-zinc-500 dark:text-zinc-400"
                  : "text-zinc-400 dark:text-zinc-500"
              }`}
            >
              {lineCount} lines
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(code);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          }}
          className="inline-flex items-center gap-1 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors cursor-pointer"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-500" /> : <Copy className="w-3 h-3" />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-3 text-[12.5px] leading-relaxed font-mono select-text">
        <code>{code}</code>
      </pre>
    </div>
  );
});

interface MarkdownRenderHandlers {
  onOpenUrl: (url: string) => void;
  onOpenUrlNewTab?: (url: string) => void;
  onOpenExternalUrl?: (url: string) => void;
  onLinkContextMenu?: (request: OpenLinkContextMenuRequest) => void;
  onImageContextMenu?: (request: OpenImageContextMenuRequest) => void;
  onOpenMarkdownFile?: (target: string, baseFilePath?: string) => void;
  onOpenCodeFile?: (filePath: string) => void;
  onOpenImage?: (image: MarkdownOpenedImage) => void;
  onScrollToHeading?: (id: string) => void;
  loadLocalImage?: LocalMarkdownImageLoader;
  loadLocalVideo?: LocalMarkdownVideoLoader;
  onOpenTask?: (taskId: string) => void;
}

interface MarkdownRenderContextValue {
  locale: UiLocale;
  isUserBubble: boolean;
  baseFilePath?: string;
  headingIdPrefix: string;
  imageReloadVersion: number;
  imageCache: MarkdownImageCache;
  videoCache: MarkdownVideoCache;
  hasOnOpenMarkdownFile: boolean;
  hasOnOpenImage: boolean;
  hasMentionContext: boolean;
  handlersRef: React.RefObject<MarkdownRenderHandlers>;
  slugCountsRef: React.RefObject<Map<string, number>>;
  stableOnOpenImage?: (image: MarkdownOpenedImage) => void;
  stableOnImageContextMenu?: (request: OpenImageContextMenuRequest) => void;
  stableLoadLocalImage?: LocalMarkdownImageLoader;
  stableLoadLocalVideo?: LocalMarkdownVideoLoader;
}

const DEFAULT_MARKDOWN_RENDER_CONTEXT: MarkdownRenderContextValue = {
  locale: "ja",
  isUserBubble: false,
  baseFilePath: undefined,
  headingIdPrefix: "",
  imageReloadVersion: 0,
  imageCache: defaultMarkdownImageCache,
  videoCache: defaultMarkdownVideoCache,
  hasOnOpenMarkdownFile: false,
  hasOnOpenImage: false,
  hasMentionContext: false,
  handlersRef: { current: { onOpenUrl: () => {} } },
  slugCountsRef: { current: new Map<string, number>() },
  stableOnOpenImage: undefined,
  stableOnImageContextMenu: undefined,
  stableLoadLocalImage: undefined,
  stableLoadLocalVideo: undefined,
};

const MarkdownRenderContext = createContext<MarkdownRenderContextValue>(
  DEFAULT_MARKDOWN_RENDER_CONTEXT,
);

function createStableHeadingComponent(Tag: "h1" | "h2" | "h3" | "h4" | "h5" | "h6") {
  const MarkdownHeading: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
    const ctx = useContext(MarkdownRenderContext);
    const slug = uniqueSlug(extractNodeText(children), ctx.slugCountsRef.current);
    const id = ctx.headingIdPrefix ? `${ctx.headingIdPrefix}${slug}` : undefined;
    return <Tag id={id}>{children}</Tag>;
  };
  MarkdownHeading.displayName = `MarkdownHeading(${Tag})`;
  return MarkdownHeading;
}

const StableMarkdownImg: React.FC<React.ImgHTMLAttributes<HTMLImageElement>> = ({
  src,
  alt,
  title,
  width,
  height,
  className,
  style,
}) => {
  const ctx = useContext(MarkdownRenderContext);
  const normalizedSrc = typeof src === "string" ? src : undefined;
  if (isVideoPathOrUrl(normalizedSrc)) {
    return (
      <MarkdownVideo
        src={normalizedSrc}
        alt={alt}
        title={title}
        width={width}
        height={height}
        className={className}
        style={style}
        baseFilePath={ctx.baseFilePath}
        imageReloadVersion={ctx.imageReloadVersion}
        videoCache={ctx.videoCache}
        loadLocalVideo={ctx.stableLoadLocalVideo}
        locale={ctx.locale}
      />
    );
  }
  return (
    <MarkdownImage
      src={normalizedSrc}
      alt={alt}
      title={title}
      width={width}
      height={height}
      className={className}
      style={style}
      baseFilePath={ctx.baseFilePath}
      onOpenImage={ctx.stableOnOpenImage}
      onImageContextMenu={ctx.stableOnImageContextMenu}
      imageReloadVersion={ctx.imageReloadVersion}
      imageCache={ctx.imageCache}
      loadLocalImage={ctx.stableLoadLocalImage}
      locale={ctx.locale}
    />
  );
};

const StableMarkdownVideo: React.FC<React.VideoHTMLAttributes<HTMLVideoElement>> = ({
  src,
  title,
  poster,
  loop,
  muted,
  width,
  height,
  className,
  style,
  children,
}) => {
  const ctx = useContext(MarkdownRenderContext);
  const resolvedSrc =
    (typeof src === "string" && src.trim() ? src : undefined) ??
    extractVideoSourceFromChildren(children);
  return (
    <MarkdownVideo
      src={resolvedSrc}
      alt={title}
      title={title}
      poster={poster}
      loop={loop}
      muted={muted}
      width={width}
      height={height}
      className={className}
      style={style}
      baseFilePath={ctx.baseFilePath}
      imageReloadVersion={ctx.imageReloadVersion}
      videoCache={ctx.videoCache}
      loadLocalVideo={ctx.stableLoadLocalVideo}
      locale={ctx.locale}
    />
  );
};

const StableMarkdownSource: React.FC<React.SourceHTMLAttributes<HTMLSourceElement>> = ({
  srcSet,
  media,
  type,
  sizes,
}) => {
  const ctx = useContext(MarkdownRenderContext);
  return (
    <MarkdownPictureSource
      srcSet={srcSet}
      media={media}
      type={type}
      sizes={sizes}
      baseFilePath={ctx.baseFilePath}
      imageReloadVersion={ctx.imageReloadVersion}
      imageCache={ctx.imageCache}
      loadLocalImage={ctx.stableLoadLocalImage}
    />
  );
};

const StableMarkdownSpan: React.FC<
  React.HTMLAttributes<HTMLSpanElement> & {
    node?: unknown;
    "data-conductor-mention-kind"?: string;
    "data-conductor-task-id"?: string;
    "data-conductor-project-color"?: string;
    "data-conductor-mention-title"?: string;
  }
> = (rawProps) => {
  const ctx = useContext(MarkdownRenderContext);
  const mentionKind = rawProps["data-conductor-mention-kind"];
  if (mentionKind === "task" && ctx.hasMentionContext) {
    const taskId = rawProps["data-conductor-task-id"] ?? "";
    const title = rawProps["data-conductor-mention-title"];
    return (
      <button
        type="button"
        onClick={() => ctx.handlersRef.current.onOpenTask?.(taskId)}
        title={title}
        className="inline-flex items-center px-1.5 py-0.2 mx-0.2 rounded-md font-mono text-[12.5px] font-semibold bg-indigo-500/20 text-indigo-700 dark:text-indigo-200 hover:bg-indigo-500/30 transition-colors cursor-pointer align-baseline"
      >
        {rawProps.children}
      </button>
    );
  }
  if (mentionKind === "project") {
    const colorHex = rawProps["data-conductor-project-color"];
    const title = rawProps["data-conductor-mention-title"];
    return (
      <span
        title={title}
        className="inline-flex items-center px-1.5 py-0.2 mx-0.2 rounded-md font-medium text-[13px] align-baseline"
        style={
          colorHex
            ? {
                backgroundColor: `${colorHex}24`,
                color: colorHex,
              }
            : undefined
        }
      >
        {rawProps.children}
      </span>
    );
  }
  if (mentionKind === "unresolved") {
    return (
      <span className="inline-flex items-center px-1.5 py-0.2 mx-0.2 rounded-md font-mono text-[12.5px] bg-zinc-500/15 text-zinc-700 dark:text-zinc-300 align-baseline">
        {rawProps.children}
      </span>
    );
  }
  const { node: _node, ...rest } = rawProps;
  return <span {...rest} />;
};

const StableMarkdownAnchor: React.FC<{ href?: string; children?: React.ReactNode }> = ({
  href,
  children,
}) => {
  const ctx = useContext(MarkdownRenderContext);
  const linkMenuCtx = useLinkContextMenu();
  const imageMenuCtx = useImageContextMenu();
  const classified = classifyLinkHref(href, ctx.baseFilePath);
  const isLocalMd = classified.kind === "markdown" && ctx.hasOnOpenMarkdownFile;
  const isLocalHtml = classified.kind === "localHtml";
  const isLocalImage = classified.kind === "image" && ctx.hasOnOpenImage;
  const linkTitle = isLocalMd
    ? t(ctx.locale, "markdown.openInViewerTitle")
    : isLocalHtml
      ? t(ctx.locale, "markdown.openHtmlInBrowserTitle")
      : isLocalImage
        ? t(ctx.locale, "markdown.imageZoomTitle")
        : undefined;

  return (
    <a
      href={href}
      title={linkTitle}
      onClick={(e) => {
        const handlers = ctx.handlersRef.current;
        handleMarkdownLinkClick(e, {
          href,
          baseFilePath: ctx.baseFilePath,
          linkText: extractNodeText(children),
          headingIdPrefix: ctx.headingIdPrefix,
          onOpenUrl: handlers.onOpenUrl,
          onOpenMarkdownFile: handlers.onOpenMarkdownFile,
          onOpenCodeFile: handlers.onOpenCodeFile ?? linkMenuCtx?.openCodeFile,
          onOpenImage: handlers.onOpenImage,
          onScrollToHeading: handlers.onScrollToHeading,
          imageCache: ctx.imageCache,
        });
      }}
      onContextMenu={(e) => {
        const handlers = ctx.handlersRef.current;
        if (classified.kind === "image") {
          const openImageMenu = handlers.onImageContextMenu ?? imageMenuCtx?.openImageContextMenu;
          if (openImageMenu) {
            const activeSelection =
              typeof window !== "undefined" && typeof window.getSelection === "function"
                ? window.getSelection()
                : null;
            if (!shouldIgnoreLinkContextMenuForSelection(activeSelection, e.currentTarget)) {
              handleImageElementContextMenu(e, {
                filePath: classified.resolvedPath,
                label: extractNodeText(children),
                onImageContextMenu: openImageMenu,
              });
              return;
            }
          }
        }
        const openMenu = handlers.onLinkContextMenu ?? linkMenuCtx?.openLinkContextMenu;
        if (!openMenu) return;
        handleLinkContextMenu(e, {
          href,
          baseFilePath: ctx.baseFilePath,
          linkText: extractNodeText(children),
          onLinkContextMenu: openMenu,
          onOpenInAppBrowser: handlers.onOpenUrl,
          onOpenInAppBrowserNewTab: handlers.onOpenUrlNewTab,
          onOpenExternalUrl: handlers.onOpenExternalUrl,
          onOpenMarkdownFile: handlers.onOpenMarkdownFile,
          onOpenCodeFile: handlers.onOpenCodeFile,
        });
      }}
    >
      {isLocalMd && (
        <FileText
          className={`inline-block w-3.5 h-3.5 mr-1 -mt-0.5 align-middle ${
            ctx.isUserBubble ? "text-current" : "text-indigo-500"
          }`}
        />
      )}
      {isLocalHtml && (
        <Globe
          className={`inline-block w-3.5 h-3.5 mr-1 -mt-0.5 align-middle ${
            ctx.isUserBubble ? "text-current" : "text-indigo-500"
          }`}
        />
      )}
      {isLocalImage && (
        <ImageIcon
          className={`inline-block w-3.5 h-3.5 mr-1 -mt-0.5 align-middle ${
            ctx.isUserBubble ? "text-current" : "text-indigo-500"
          }`}
        />
      )}
      {children}
    </a>
  );
};

const StableMarkdownTable: React.FC<{ children?: React.ReactNode }> = ({ children }) => (
  <div className="conductor-md-table-wrap">
    <table>{children}</table>
  </div>
);

const StableMarkdownPre: React.FC<{ children?: React.ReactNode }> = ({ children }) => {
  const ctx = useContext(MarkdownRenderContext);
  const childArray = React.Children.toArray(children);
  const firstChild =
    childArray.length === 1 &&
    React.isValidElement<{
      className?: string;
      children?: React.ReactNode;
    }>(childArray[0])
      ? childArray[0]
      : null;

  if (!firstChild || firstChild.type !== "code") {
    return (
      <pre
        className={`${
          ctx.isUserBubble
            ? "my-2 border-indigo-500/20 dark:border-indigo-400/25 bg-white/85 dark:bg-[#121520]/90 text-zinc-900 dark:text-zinc-100"
            : "my-2.5 border-zinc-200/80 dark:border-zinc-800 bg-zinc-50 dark:bg-[#14171f]"
        } overflow-x-auto p-3 rounded-lg border text-[12.5px] leading-relaxed font-mono select-text`}
      >
        {children}
      </pre>
    );
  }

  const className = firstChild.props?.className ?? "";
  const match = /language-([^\s]+)/.exec(className);
  const language = match?.[1] ?? "";
  const code = extractNodeText(firstChild.props?.children).replace(/\n$/, "");

  if (isMermaidLanguage(language)) {
    return <MermaidBlock code={code} locale={ctx.locale} />;
  }

  return <CodeBlock language={language} code={code} isUserBubble={ctx.isUserBubble} />;
};

/**
 * Module-scoped stable component map passed to `ReactMarkdown`.
 * Keeping element component references invariant across renders guarantees React
 * never unmounts/remounts `<CodeBlock>`, `<pre>`, `.conductor-md-table-wrap`,
 * `<MermaidBlock>`, or media nodes (preserving horizontal `scrollLeft`, text selection,
 * and local widget state) when parent callbacks or unrelated snapshot fields change,
 * or while streaming appends new blocks.
 */
export const STABLE_MARKDOWN_COMPONENTS: NonNullable<
  React.ComponentProps<typeof ReactMarkdown>["components"]
> = {
  h1: createStableHeadingComponent("h1"),
  h2: createStableHeadingComponent("h2"),
  h3: createStableHeadingComponent("h3"),
  h4: createStableHeadingComponent("h4"),
  h5: createStableHeadingComponent("h5"),
  h6: createStableHeadingComponent("h6"),
  img: StableMarkdownImg,
  video: StableMarkdownVideo,
  source: StableMarkdownSource,
  span: StableMarkdownSpan,
  a: StableMarkdownAnchor,
  table: StableMarkdownTable,
  pre: StableMarkdownPre,
};

export const MarkdownView: React.FC<MarkdownViewProps> = React.memo(({
  content,
  locale = "ja",
  onOpenUrl,
  onOpenUrlNewTab,
  onOpenExternalUrl,
  onLinkContextMenu,
  onImageContextMenu,
  onOpenMarkdownFile,
  onOpenCodeFile,
  onOpenImage,
  baseFilePath,
  variant = "chat",
  preserveSingleLineBreaks,
  mentionContext,
  headingIdPrefix = "",
  onScrollToHeading,
  imageReloadVersion = 0,
  imageCache = defaultMarkdownImageCache,
  loadLocalImage,
  videoCache = defaultMarkdownVideoCache,
  loadLocalVideo,
}) => {
  const isUserBubble = variant === "user";
  const enableSingleLineBreaks = preserveSingleLineBreaks ?? isUserBubble;
  const slugCountsRef = useRef<Map<string, number>>(new Map());
  slugCountsRef.current = new Map();

  const handlersRef = useRef<MarkdownRenderHandlers>({
    onOpenUrl,
    onOpenUrlNewTab,
    onOpenExternalUrl,
    onLinkContextMenu,
    onImageContextMenu,
    onOpenMarkdownFile,
    onOpenCodeFile,
    onOpenImage,
    onScrollToHeading,
    loadLocalImage,
    loadLocalVideo,
    onOpenTask: mentionContext?.onOpenTask,
  });
  handlersRef.current = {
    onOpenUrl,
    onOpenUrlNewTab,
    onOpenExternalUrl,
    onLinkContextMenu,
    onImageContextMenu,
    onOpenMarkdownFile,
    onOpenCodeFile,
    onOpenImage,
    onScrollToHeading,
    loadLocalImage,
    loadLocalVideo,
    onOpenTask: mentionContext?.onOpenTask,
  };

  const hasOnOpenMarkdownFile = Boolean(onOpenMarkdownFile);
  const hasOnOpenImage = Boolean(onOpenImage);
  const hasOnImageContextMenu = Boolean(onImageContextMenu);
  const hasLoadLocalImage = Boolean(loadLocalImage);
  const hasLoadLocalVideo = Boolean(loadLocalVideo);
  const hasMentionContext = Boolean(mentionContext);

  const stableOnOpenImage = useMemo(
    () =>
      hasOnOpenImage
        ? (image: MarkdownOpenedImage) => {
            handlersRef.current.onOpenImage?.(image);
          }
        : undefined,
    [hasOnOpenImage],
  );

  const stableOnImageContextMenu = useMemo(
    () =>
      hasOnImageContextMenu
        ? (request: OpenImageContextMenuRequest) => {
            handlersRef.current.onImageContextMenu?.(request);
          }
        : undefined,
    [hasOnImageContextMenu],
  );

  const stableLoadLocalImage = useMemo<LocalMarkdownImageLoader | undefined>(
    () =>
      hasLoadLocalImage
        ? (target, base) => handlersRef.current.loadLocalImage!(target, base)
        : undefined,
    [hasLoadLocalImage],
  );

  const stableLoadLocalVideo = useMemo<LocalMarkdownVideoLoader | undefined>(
    () =>
      hasLoadLocalVideo
        ? (target, base) => handlersRef.current.loadLocalVideo!(target, base)
        : undefined,
    [hasLoadLocalVideo],
  );

  const normalizedContent = useMemo(
    () => (isUserBubble ? content : normalizeMarkdownSpacedMediaDestinations(content)),
    [content, isUserBubble],
  );

  const needsRawHtml = useMemo(
    () => !isUserBubble && hasMarkdownRawHtml(normalizedContent),
    [isUserBubble, normalizedContent],
  );

  const needsMath = useMemo(() => hasMarkdownMath(normalizedContent), [normalizedContent]);

  const remarkPlugins = useMemo(() => {
    if (needsMath) {
      return enableSingleLineBreaks ? REMARK_PLUGINS_MATH_BR : REMARK_PLUGINS_MATH;
    }
    return enableSingleLineBreaks ? REMARK_PLUGINS_PLAIN_BR : REMARK_PLUGINS_PLAIN;
  }, [enableSingleLineBreaks, needsMath]);

  const rehypePlugins = useMemo(() => {
    const plugins: NonNullable<React.ComponentProps<typeof ReactMarkdown>["rehypePlugins"]> =
      needsRawHtml
        ? [
            rehypeRaw,
            rehypePreserveWindowsDriveUrls,
            [rehypeSanitize, CONDUCTOR_SANITIZE_SCHEMA],
          ]
        : [];
    if (mentionContext) {
      plugins.push(createRehypeHighlightMentions(mentionContext.projects, mentionContext.tasks));
    }
    if (needsMath) {
      plugins.push([rehypeKatex, {
        // Japanese labels in math are intentional in chat. Keep other KaTeX
        // diagnostics and its default trust:false security policy.
        strict: (code: string) => code === "unicodeTextInMathMode" ? "ignore" : "warn",
      }]);
    }
    return plugins;
  }, [needsRawHtml, needsMath, mentionContext]);

  const contextValue = useMemo<MarkdownRenderContextValue>(
    () => ({
      locale,
      isUserBubble,
      baseFilePath,
      headingIdPrefix,
      imageReloadVersion,
      imageCache,
      videoCache,
      hasOnOpenMarkdownFile,
      hasOnOpenImage,
      hasMentionContext,
      handlersRef,
      slugCountsRef,
      stableOnOpenImage,
      stableOnImageContextMenu,
      stableLoadLocalImage,
      stableLoadLocalVideo,
    }),
    [
      locale,
      isUserBubble,
      baseFilePath,
      headingIdPrefix,
      imageReloadVersion,
      imageCache,
      videoCache,
      hasOnOpenMarkdownFile,
      hasOnOpenImage,
      hasMentionContext,
      stableOnOpenImage,
      stableOnImageContextMenu,
      stableLoadLocalImage,
      stableLoadLocalVideo,
    ],
  );

  const variantClass =
    variant === "document"
      ? "conductor-markdown-doc"
      : variant === "user"
        ? "conductor-markdown-user"
        : "";

  const renderedMarkdown = useMemo(
    () => (
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        urlTransform={conductorUrlTransform}
        components={STABLE_MARKDOWN_COMPONENTS}
      >
        {normalizedContent}
      </ReactMarkdown>
    ),
    [normalizedContent, remarkPlugins, rehypePlugins, headingIdPrefix],
  );

  return (
    <div
      className={`conductor-markdown ${variantClass} select-text ${
        isUserBubble ? "text-zinc-900 dark:text-zinc-100" : "text-zinc-800 dark:text-zinc-100"
      }`}
    >
      <MarkdownRenderContext.Provider value={contextValue}>
        {renderedMarkdown}
      </MarkdownRenderContext.Provider>
    </div>
  );
});
