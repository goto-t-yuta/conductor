import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Image as ImageIcon,
} from "lucide-react";
import { t, type UiLocale } from "../../shared/i18n.js";
import { isSafeInboxExternalUrl } from "../../shared/inbox.js";
import type { ImageActionInput } from "../../shared/types.js";
import {
  extractImageFileName,
  isLocalImagePathOrFileUrl,
} from "../lib/image-viewer.js";
import { getDesktopPlatform } from "../lib/platform.js";
import {
  computeLinkContextMenuPosition,
  copyTextToClipboard,
  getActiveNativeBrowserSafeRightBound,
  useLinkContextMenu,
} from "./LinkContextMenu.js";

export type ImageContextMenuActionId =
  | "copy-image"
  | "save-image-as"
  | "reveal-in-finder"
  | "open-in-default-app"
  | "copy-path-or-url";

export interface ImageContextMenuItemDescriptor {
  id: ImageContextMenuActionId;
  label: string;
  testId: string;
  separatorBefore?: boolean;
}

export interface OpenImageContextMenuRequest {
  x: number;
  y: number;
  /** Rendered image src (`conductor-media://...`, `data:...`, `blob:...`, `http(s)://...`). */
  src?: string | null;
  /** Local filesystem path (or `file://` URL) if the image comes from disk. */
  filePath?: string | null;
  /** Optional web page source URL (e.g. screenshot source page). */
  sourceUrl?: string | null;
  /** Suggested filename. */
  fileName?: string | null;
  /** Alt / caption label. */
  label?: string | null;
  /** Optional per-call override for Reveal in Finder. */
  onRevealInFinder?: (filePath: string) => void;
}

export interface ImageContextMenuContextValue {
  openImageContextMenu: (request: OpenImageContextMenuRequest) => void;
  closeImageContextMenu: () => void;
  isOpen: boolean;
}

export interface ImageContextMenuEventLike {
  clientX: number;
  clientY: number;
  preventDefault(): void;
  stopPropagation?: () => void;
}

export interface NormalizedImageContextMenuTarget {
  src: string | null;
  localFilePath: string | null;
  remoteUrl: string | null;
  copyTarget: { kind: "path" | "url"; value: string } | null;
  hasImageSource: boolean;
  canOpenInDefaultApp: boolean;
  fileName: string | null;
  label: string | null;
  displayHeader: string;
}

/**
 * Extracts the decoded local file path from a `conductor-media://local/image?path=...` URL.
 */
export function extractLocalPathFromConductorMediaUrl(src?: string | null): string | null {
  const trimmed = src?.trim();
  if (!trimmed || !/^conductor-media:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname.toLowerCase() !== "local" || parsed.pathname !== "/image") {
      return null;
    }
    const rawPath = parsed.searchParams.get("path")?.trim();
    return rawPath ? rawPath : null;
  } catch {
    return null;
  }
}

export function normalizeImageContextMenuTarget(
  input: Pick<OpenImageContextMenuRequest, "src" | "filePath" | "sourceUrl" | "fileName" | "label">,
): NormalizedImageContextMenuTarget {
  const trimmedSrc = input.src?.trim() || null;
  const trimmedFilePath = input.filePath?.trim() || null;
  const trimmedSourceUrl = input.sourceUrl?.trim() || null;

  let localFilePath: string | null = null;
  if (trimmedFilePath) {
    const fromMedia = extractLocalPathFromConductorMediaUrl(trimmedFilePath);
    if (fromMedia) {
      localFilePath = fromMedia;
    } else if (isLocalImagePathOrFileUrl(trimmedFilePath)) {
      localFilePath = trimmedFilePath;
    }
  }
  if (!localFilePath && trimmedSrc) {
    const fromMedia = extractLocalPathFromConductorMediaUrl(trimmedSrc);
    if (fromMedia) {
      localFilePath = fromMedia;
    } else if (isLocalImagePathOrFileUrl(trimmedSrc)) {
      localFilePath = trimmedSrc;
    }
  }

  let remoteUrl: string | null = null;
  if (trimmedSrc && isSafeInboxExternalUrl(trimmedSrc)) {
    remoteUrl = trimmedSrc;
  } else if (trimmedFilePath && isSafeInboxExternalUrl(trimmedFilePath)) {
    remoteUrl = trimmedFilePath;
  }

  const copyTarget: { kind: "path" | "url"; value: string } | null = localFilePath
    ? { kind: "path", value: localFilePath }
    : remoteUrl
      ? { kind: "url", value: remoteUrl }
      : trimmedSourceUrl && isSafeInboxExternalUrl(trimmedSourceUrl)
        ? { kind: "url", value: trimmedSourceUrl }
        : null;

  const fileName =
    input.fileName?.trim() ||
    extractImageFileName(localFilePath ?? undefined) ||
    extractImageFileName(remoteUrl ?? undefined) ||
    null;
  const label = input.label?.trim() || null;
  const hasImageSource = Boolean(localFilePath || trimmedSrc);
  const canOpenInDefaultApp = Boolean(localFilePath || remoteUrl);
  const displayHeader = localFilePath ?? remoteUrl ?? fileName ?? label ?? "Image";

  return {
    src: trimmedSrc,
    localFilePath,
    remoteUrl,
    copyTarget,
    hasImageSource,
    canOpenInDefaultApp,
    fileName,
    label,
    displayHeader,
  };
}

export function resolveRevealInFolderLabel(
  locale: UiLocale,
  platform: string = getDesktopPlatform(),
): string {
  if (platform === "win32") {
    return t(locale, "imageMenu.revealInExplorer");
  }
  if (platform === "darwin") {
    return t(locale, "imageMenu.revealInFinder");
  }
  return t(locale, "imageMenu.revealInFolder");
}

export function buildImageContextMenuItems(
  locale: UiLocale,
  target: Pick<
    NormalizedImageContextMenuTarget,
    "hasImageSource" | "localFilePath" | "canOpenInDefaultApp" | "copyTarget"
  >,
  options?: { platform?: string },
): ImageContextMenuItemDescriptor[] {
  const items: ImageContextMenuItemDescriptor[] = [];

  if (target.hasImageSource) {
    items.push(
      {
        id: "copy-image",
        label: t(locale, "imageMenu.copyImage"),
        testId: "image-context-menu-copy-image",
      },
      {
        id: "save-image-as",
        label: t(locale, "imageMenu.saveAs"),
        testId: "image-context-menu-save-as",
      },
    );
  }

  let addedOsGroup = false;
  if (target.localFilePath) {
    items.push({
      id: "reveal-in-finder",
      label: resolveRevealInFolderLabel(locale, options?.platform),
      testId: "image-context-menu-reveal-in-finder",
      separatorBefore: items.length > 0,
    });
    addedOsGroup = true;
  }

  if (target.canOpenInDefaultApp) {
    items.push({
      id: "open-in-default-app",
      label: t(locale, "imageMenu.openInDefaultApp"),
      testId: "image-context-menu-open-default",
      separatorBefore: items.length > 0 && !addedOsGroup,
    });
  }

  if (target.copyTarget) {
    items.push({
      id: "copy-path-or-url",
      label:
        target.copyTarget.kind === "path"
          ? t(locale, "imageMenu.copyPath")
          : t(locale, "imageMenu.copyUrl"),
      testId: "image-context-menu-copy-path",
      separatorBefore: items.length > 0,
    });
  }

  return items;
}

export interface HandleImageContextMenuParams {
  src?: string | null;
  filePath?: string | null;
  sourceUrl?: string | null;
  fileName?: string | null;
  label?: string | null;
  onImageContextMenu?: (request: OpenImageContextMenuRequest) => void;
  onRevealInFinder?: (filePath: string) => void;
}

export function handleImageElementContextMenu(
  event: ImageContextMenuEventLike,
  params: HandleImageContextMenuParams,
): { handled: boolean; target: NormalizedImageContextMenuTarget | null } {
  if (!params.onImageContextMenu) {
    return { handled: false, target: null };
  }
  const target = normalizeImageContextMenuTarget(params);
  if (!target.hasImageSource) {
    return { handled: false, target: null };
  }

  event.preventDefault();
  event.stopPropagation?.();
  params.onImageContextMenu({
    x: event.clientX,
    y: event.clientY,
    src: target.src,
    filePath: target.localFilePath,
    sourceUrl: params.sourceUrl,
    fileName: target.fileName,
    label: target.label,
    onRevealInFinder: params.onRevealInFinder,
  });

  return { handled: true, target };
}

/**
 * Rasterizes a same-origin `data:` or `blob:` image URL to a PNG `data:` URL using an offscreen canvas.
 * Used when copying formats Electron's `nativeImage.createFromBuffer` cannot decode directly
 * (such as WebP, SVG, AVIF, or GIF).
 */
export async function rasterizeImageUrlToPngDataUrl(src: string): Promise<string | null> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return null;
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => {
      try {
        const width = img.naturalWidth || img.width || 800;
        const height = img.naturalHeight || img.height || 600;
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(width));
        canvas.height = Math.max(1, Math.round(height));
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/png"));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function blobUrlToDataUrl(blobUrl: string): Promise<string | null> {
  if (typeof fetch !== "function" || typeof FileReader === "undefined") {
    return null;
  }
  try {
    const res = await fetch(blobUrl);
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        resolve(typeof reader.result === "string" ? reader.result : null);
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

const ImageContextMenuContext = createContext<ImageContextMenuContextValue | null>(null);

export function useImageContextMenu(): ImageContextMenuContextValue | null {
  return useContext(ImageContextMenuContext);
}

export interface ImageContextMenuPopupProps {
  target: NormalizedImageContextMenuTarget;
  x: number;
  y: number;
  locale?: UiLocale;
  platform?: string;
  onSelectAction: (action: ImageContextMenuActionId) => void;
  onClose: () => void;
}

const DEFAULT_MENU_WIDTH = 248;
const DEFAULT_MENU_HEIGHT = 228;

export const ImageContextMenuPopup: React.FC<ImageContextMenuPopupProps> = ({
  target,
  x,
  y,
  locale = "ja",
  platform,
  onSelectAction,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const items = useMemo(
    () => buildImageContextMenuItems(locale, target, { platform }),
    [locale, target, platform],
  );

  const [position, setPosition] = useState<{ left: number; top: number }>(() => {
    const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1280;
    const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 800;
    return computeLinkContextMenuPosition({
      x,
      y,
      menuWidth: DEFAULT_MENU_WIDTH,
      menuHeight: DEFAULT_MENU_HEIGHT,
      viewportWidth,
      viewportHeight,
      safeRightBound: getActiveNativeBrowserSafeRightBound(x),
    });
  });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el || typeof window === "undefined") return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    setPosition(
      computeLinkContextMenuPosition({
        x,
        y,
        menuWidth: rect.width,
        menuHeight: rect.height,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        safeRightBound: getActiveNativeBrowserSafeRightBound(x),
      }),
    );
  }, [x, y, target, locale]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }

      const buttons = itemRefs.current.filter((btn): btn is HTMLButtonElement => Boolean(btn));
      if (buttons.length === 0) return;
      const activeIdx = buttons.findIndex((btn) => btn === document.activeElement);

      if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        const nextIdx = activeIdx < 0 ? 0 : (activeIdx + 1) % buttons.length;
        buttons[nextIdx]?.focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        const prevIdx =
          activeIdx < 0 ? buttons.length - 1 : (activeIdx - 1 + buttons.length) % buttons.length;
        buttons[prevIdx]?.focus();
      } else if (e.key === "Home") {
        e.preventDefault();
        e.stopPropagation();
        buttons[0]?.focus();
      } else if (e.key === "End") {
        e.preventDefault();
        e.stopPropagation();
        buttons[buttons.length - 1]?.focus();
      }
    };

    const handleDismiss = () => onClose();

    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("resize", handleDismiss);
    window.addEventListener("blur", handleDismiss);
    window.addEventListener("scroll", handleDismiss, true);

    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("resize", handleDismiss);
      window.removeEventListener("blur", handleDismiss);
      window.removeEventListener("scroll", handleDismiss, true);
    };
  }, [onClose]);

  const renderIcon = (id: ImageContextMenuActionId) => {
    switch (id) {
      case "copy-image":
        return <ImageIcon className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400 shrink-0" />;
      case "save-image-as":
        return <Download className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400 shrink-0" />;
      case "reveal-in-finder":
        return <FolderOpen className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />;
      case "open-in-default-app":
        return <ExternalLink className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />;
      case "copy-path-or-url":
        return <Copy className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />;
    }
  };

  return (
    <>
      <div
        data-testid="image-context-menu-backdrop"
        className="fixed inset-0 z-[80]"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }}
      />
      <div
        ref={menuRef}
        role="menu"
        aria-label={t(locale, "imageMenu.ariaLabel")}
        data-testid="image-context-menu"
        data-image-path={target.localFilePath ?? undefined}
        data-image-url={target.remoteUrl ?? undefined}
        style={{ left: `${position.left}px`, top: `${position.top}px` }}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        className="fixed z-[81] min-w-[232px] max-w-[304px] rounded-xl bg-white dark:bg-[#191d26] border border-zinc-200/90 dark:border-zinc-700/90 shadow-2xl py-1.5 text-zinc-800 dark:text-zinc-100 select-none"
      >
        <div
          data-testid="image-context-menu-header"
          title={target.displayHeader}
          className="px-3 pt-1 pb-1.5 mb-1 border-b border-zinc-200/75 dark:border-zinc-800 text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500 truncate"
        >
          {target.displayHeader}
        </div>
        {items.map((item, idx) => (
          <React.Fragment key={item.id}>
            {item.separatorBefore && (
              <div
                role="separator"
                className="my-1 border-t border-zinc-200/75 dark:border-zinc-800"
              />
            )}
            <button
              ref={(el) => {
                itemRefs.current[idx] = el;
              }}
              type="button"
              role="menuitem"
              data-testid={item.testId}
              onClick={(e) => {
                e.stopPropagation();
                onSelectAction(item.id);
              }}
              className="w-full flex items-center gap-2.5 px-3 py-1.5 text-left text-[12.5px] font-medium text-zinc-700 dark:text-zinc-200 hover:bg-indigo-500/10 hover:text-indigo-600 dark:hover:text-indigo-300 focus:outline-none focus:bg-indigo-500/12 focus:text-indigo-600 dark:focus:text-indigo-300 transition-colors cursor-pointer"
            >
              {renderIcon(item.id)}
              <span className="truncate">{item.label}</span>
            </button>
          </React.Fragment>
        ))}
      </div>
    </>
  );
};

interface ToastState {
  message: string;
  tone: "success" | "error";
}

export interface ImageContextMenuProviderProps {
  locale: UiLocale;
  onRevealInFinder?: (filePath: string) => void;
  children: React.ReactNode;
}

export const ImageContextMenuProvider: React.FC<ImageContextMenuProviderProps> = ({
  locale,
  onRevealInFinder,
  children,
}) => {
  const linkMenuCtx = useLinkContextMenu();
  const [activeMenu, setActiveMenu] = useState<{
    request: OpenImageContextMenuRequest;
    target: NormalizedImageContextMenuTarget;
  } | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const handlersRef = useRef({ onRevealInFinder, linkMenuCtx });
  handlersRef.current = { onRevealInFinder, linkMenuCtx };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showToast = useCallback((message: string, tone: "success" | "error" = "success") => {
    setToast({ message, tone });
    if (typeof window !== "undefined") {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        toastTimerRef.current = null;
        setToast(null);
      }, tone === "error" ? 2600 : 1800);
    }
  }, []);

  const closeImageContextMenu = useCallback(() => {
    setActiveMenu(null);
  }, []);

  useEffect(() => {
    return linkMenuCtx?.registerPeerMenuCloser?.(closeImageContextMenu);
  }, [linkMenuCtx, closeImageContextMenu]);

  const openImageContextMenu = useCallback((request: OpenImageContextMenuRequest) => {
    const target = normalizeImageContextMenuTarget(request);
    if (!target.hasImageSource) return;
    handlersRef.current.linkMenuCtx?.closeLinkContextMenu();
    setActiveMenu({ request, target });
  }, []);

  const buildIpcInput = useCallback(
    async (
      target: NormalizedImageContextMenuTarget,
      convertBlobMode: "none" | "raw-data-url" | "png-data-url",
    ): Promise<ImageActionInput> => {
      let effectiveSrc = target.src ?? undefined;
      if (effectiveSrc && /^blob:/i.test(effectiveSrc)) {
        if (convertBlobMode === "png-data-url") {
          effectiveSrc = (await rasterizeImageUrlToPngDataUrl(effectiveSrc)) ?? effectiveSrc;
        } else if (convertBlobMode === "raw-data-url") {
          effectiveSrc = (await blobUrlToDataUrl(effectiveSrc)) ?? effectiveSrc;
        }
      }
      return {
        filePath: target.localFilePath ?? undefined,
        src: effectiveSrc,
        fileName: target.fileName ?? undefined,
        label: target.label ?? undefined,
      };
    },
    [],
  );

  const handleSelectAction = useCallback(
    (action: ImageContextMenuActionId) => {
      if (!activeMenu) return;
      const { request, target } = activeMenu;
      setActiveMenu(null);

      if (action === "copy-image") {
        void (async () => {
          const conductor = typeof window !== "undefined" ? window.conductor : undefined;
          if (conductor?.imageCopyToClipboard) {
            const payload = await buildIpcInput(target, "png-data-url");
            const res = await conductor.imageCopyToClipboard(payload);
            if (res.ok) {
              showToast(t(locale, "imageMenu.copiedImageToast"), "success");
              return;
            }
            if (res.needsRasterize && res.dataUrl) {
              const pngDataUrl = await rasterizeImageUrlToPngDataUrl(res.dataUrl);
              if (pngDataUrl) {
                const retry = await conductor.imageCopyToClipboard({ src: pngDataUrl });
                if (retry.ok) {
                  showToast(t(locale, "imageMenu.copiedImageToast"), "success");
                  return;
                }
              }
            }
            showToast(res.error || t(locale, "imageMenu.copyFailedToast"), "error");
            return;
          }

          // Web/non-Electron fallback using Clipboard API
          try {
            if (
              target.src &&
              typeof navigator !== "undefined" &&
              navigator.clipboard?.write &&
              typeof ClipboardItem !== "undefined"
            ) {
              const pngDataUrl = await rasterizeImageUrlToPngDataUrl(target.src);
              if (pngDataUrl) {
                const blob = await (await fetch(pngDataUrl)).blob();
                await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
                showToast(t(locale, "imageMenu.copiedImageToast"), "success");
                return;
              }
            }
          } catch {
            // fall through to error toast
          }
          showToast(t(locale, "imageMenu.copyFailedToast"), "error");
        })();
        return;
      }

      if (action === "save-image-as") {
        void (async () => {
          const conductor = typeof window !== "undefined" ? window.conductor : undefined;
          if (conductor?.imageSaveAs) {
            const payload = await buildIpcInput(target, "raw-data-url");
            const res = await conductor.imageSaveAs(payload);
            if (res.ok) {
              showToast(t(locale, "imageMenu.savedToast"), "success");
            } else if (!res.canceled) {
              showToast(res.error || t(locale, "imageMenu.saveFailedToast"), "error");
            }
            return;
          }

          // Web/non-Electron fallback download link
          if (target.src && typeof document !== "undefined") {
            const link = document.createElement("a");
            link.href = target.src;
            link.download = target.fileName ?? "image.png";
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            showToast(t(locale, "imageMenu.savedToast"), "success");
            return;
          }
          showToast(t(locale, "imageMenu.saveFailedToast"), "error");
        })();
        return;
      }

      if (action === "reveal-in-finder") {
        if (!target.localFilePath) return;
        const fn = request.onRevealInFinder ?? handlersRef.current.onRevealInFinder;
        if (fn) {
          fn(target.localFilePath);
        } else if (typeof window !== "undefined" && window.conductor?.openPathInFinder) {
          void window.conductor.openPathInFinder(target.localFilePath);
        }
        return;
      }

      if (action === "open-in-default-app") {
        void (async () => {
          const conductor = typeof window !== "undefined" ? window.conductor : undefined;
          if (conductor?.imageOpenInDefaultApp) {
            const res = await conductor.imageOpenInDefaultApp({
              filePath: target.localFilePath ?? undefined,
              src: target.remoteUrl ?? target.src ?? undefined,
            });
            if (!res.ok) {
              showToast(res.error || t(locale, "imageMenu.openFailedToast"), "error");
            }
            return;
          }
          if (target.remoteUrl && typeof window !== "undefined") {
            window.open(target.remoteUrl, "_blank", "noopener,noreferrer");
            return;
          }
          showToast(t(locale, "imageMenu.openFailedToast"), "error");
        })();
        return;
      }

      if (action === "copy-path-or-url" && target.copyTarget) {
        const copyKind = target.copyTarget.kind;
        void copyTextToClipboard(target.copyTarget.value).then((ok) => {
          if (ok) {
            showToast(
              t(
                locale,
                copyKind === "path" ? "imageMenu.copiedPathToast" : "imageMenu.copiedUrlToast",
              ),
              "success",
            );
          }
        });
      }
    },
    [activeMenu, buildIpcInput, locale, showToast],
  );

  const contextValue = useMemo<ImageContextMenuContextValue>(
    () => ({
      openImageContextMenu,
      closeImageContextMenu,
      isOpen: activeMenu !== null,
    }),
    [openImageContextMenu, closeImageContextMenu, activeMenu],
  );

  const overlay = (
    <>
      {activeMenu && (
        <ImageContextMenuPopup
          target={activeMenu.target}
          x={activeMenu.request.x}
          y={activeMenu.request.y}
          locale={locale}
          onSelectAction={handleSelectAction}
          onClose={closeImageContextMenu}
        />
      )}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          data-testid="image-context-menu-toast"
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[82] pointer-events-none inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-zinc-900/95 dark:bg-zinc-100 text-white dark:text-zinc-900 text-[12px] font-medium shadow-lg border border-zinc-700/60 dark:border-zinc-300/60"
        >
          {toast.tone === "error" ? (
            <AlertTriangle className="w-3.5 h-3.5 text-rose-400 dark:text-rose-600 shrink-0" />
          ) : (
            <Check className="w-3.5 h-3.5 text-emerald-400 dark:text-emerald-600 shrink-0" />
          )}
          <span>{toast.message}</span>
        </div>
      )}
    </>
  );

  return (
    <ImageContextMenuContext.Provider value={contextValue}>
      {children}
      {typeof document !== "undefined" ? createPortal(overlay, document.body) : overlay}
    </ImageContextMenuContext.Provider>
  );
};
