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
import { Check, Copy, ExternalLink, PanelRight, SquarePlus } from "lucide-react";
import { t, type UiLocale } from "../../shared/i18n.js";
import { isSafeInboxExternalUrl } from "../../shared/inbox.js";
import { classifyLinkHref } from "../lib/markdown-utils.js";

export type LinkContextMenuActionId =
  | "open-in-app"
  | "open-in-new-tab"
  | "open-external"
  | "copy-url";

export interface LinkContextMenuItemDescriptor {
  id: LinkContextMenuActionId;
  label: string;
  testId: string;
  separatorBefore?: boolean;
}

export interface OpenLinkContextMenuRequest {
  url: string;
  x: number;
  y: number;
  linkText?: string;
  onOpenInAppBrowser?: (url: string) => void;
  onOpenInAppBrowserNewTab?: (url: string) => void;
  onOpenExternalUrl?: (url: string) => void;
}

export interface LinkContextMenuContextValue {
  openLinkContextMenu: (request: OpenLinkContextMenuRequest) => void;
  closeLinkContextMenu: () => void;
}

export interface SelectionLike {
  isCollapsed: boolean;
  toString(): string;
  containsNode?: (node: Node, allowPartialContainment?: boolean) => boolean;
}

export interface LinkContextMenuEventLike {
  clientX: number;
  clientY: number;
  currentTarget?: Node | null;
  preventDefault(): void;
  stopPropagation?: () => void;
}

export interface HandleExternalLinkContextMenuParams {
  href: string | undefined;
  baseFilePath?: string;
  linkText?: string;
  selection?: SelectionLike | null;
  targetNode?: Node | null;
  onLinkContextMenu?: (request: OpenLinkContextMenuRequest) => void;
  onOpenInAppBrowser?: (url: string) => void;
  onOpenInAppBrowserNewTab?: (url: string) => void;
  onOpenExternalUrl?: (url: string) => void;
}

export interface HandleExternalLinkContextMenuResult {
  handled: boolean;
  url: string | null;
}

/**
 * Returns the normalized external web URL (`http://` / `https://`) if `href` is
 * eligible for the external-link context menu, or `null` for local files,
 * Markdown/image links, hash anchors, and unsafe/non-web schemes.
 */
export function resolveExternalLinkContextMenuUrl(
  href: string | undefined,
  baseFilePath?: string,
): string | null {
  const classified = classifyLinkHref(href, baseFilePath);
  if (classified.kind !== "web") {
    return null;
  }
  return isSafeInboxExternalUrl(classified.url) ? classified.url : null;
}

/**
 * Preserves the normal text-selection context menu when the user has selected
 * non-empty text that overlaps the right-clicked link element.
 */
export function shouldIgnoreLinkContextMenuForSelection(
  selection: SelectionLike | null | undefined,
  targetNode?: Node | null,
): boolean {
  if (!selection || selection.isCollapsed) {
    return false;
  }
  if (selection.toString().trim().length === 0) {
    return false;
  }
  if (targetNode && typeof selection.containsNode === "function") {
    try {
      return selection.containsNode(targetNode, true);
    } catch {
      return true;
    }
  }
  return true;
}

/**
 * Intercepts `contextmenu` on eligible `http://` / `https://` links unless the
 * user is right-clicking an active text selection over the link.
 */
export function handleExternalLinkContextMenu(
  event: LinkContextMenuEventLike,
  params: HandleExternalLinkContextMenuParams,
): HandleExternalLinkContextMenuResult {
  if (!params.onLinkContextMenu) {
    return { handled: false, url: null };
  }
  const url = resolveExternalLinkContextMenuUrl(params.href, params.baseFilePath);
  if (!url) {
    return { handled: false, url: null };
  }

  const activeSelection =
    params.selection !== undefined
      ? params.selection
      : typeof window !== "undefined" && typeof window.getSelection === "function"
        ? window.getSelection()
        : null;
  const targetNode = params.targetNode ?? event.currentTarget ?? null;

  if (shouldIgnoreLinkContextMenuForSelection(activeSelection, targetNode)) {
    return { handled: false, url: null };
  }

  event.preventDefault();
  event.stopPropagation?.();
  params.onLinkContextMenu({
    url,
    x: event.clientX,
    y: event.clientY,
    linkText: params.linkText,
    onOpenInAppBrowser: params.onOpenInAppBrowser,
    onOpenInAppBrowserNewTab: params.onOpenInAppBrowserNewTab,
    onOpenExternalUrl: params.onOpenExternalUrl,
  });

  return { handled: true, url };
}

export interface LinkContextMenuPositionInput {
  x: number;
  y: number;
  menuWidth: number;
  menuHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  /** Optional right-edge ceiling (e.g. left edge of a native WebContentsView). */
  safeRightBound?: number | null;
  padding?: number;
}

export function computeLinkContextMenuPosition(
  input: LinkContextMenuPositionInput,
): { left: number; top: number } {
  const padding = input.padding ?? 8;
  const effectiveRightBound =
    typeof input.safeRightBound === "number" &&
    Number.isFinite(input.safeRightBound) &&
    input.safeRightBound > padding + input.menuWidth
      ? Math.min(input.viewportWidth - padding, input.safeRightBound)
      : input.viewportWidth - padding;

  let left = input.x;
  if (left + input.menuWidth > effectiveRightBound) {
    left = input.x - input.menuWidth;
  }
  const maxLeft = Math.max(padding, effectiveRightBound - input.menuWidth);
  left = Math.max(padding, Math.min(left, maxLeft));

  const effectiveBottomBound = input.viewportHeight - padding;
  let top = input.y;
  if (top + input.menuHeight > effectiveBottomBound) {
    top = input.y - input.menuHeight;
  }
  const maxTop = Math.max(padding, effectiveBottomBound - input.menuHeight);
  top = Math.max(padding, Math.min(top, maxTop));

  return {
    left: Math.round(left),
    top: Math.round(top),
  };
}

export function buildLinkContextMenuItems(
  locale: UiLocale,
  options?: {
    showNewTab?: boolean;
  },
): LinkContextMenuItemDescriptor[] {
  const items: LinkContextMenuItemDescriptor[] = [
    {
      id: "open-in-app",
      label: t(locale, "linkMenu.openInAppBrowser"),
      testId: "link-context-menu-open-in-app",
    },
  ];
  if (options?.showNewTab !== false) {
    items.push({
      id: "open-in-new-tab",
      label: t(locale, "linkMenu.openInNewTab"),
      testId: "link-context-menu-open-in-new-tab",
    });
  }
  items.push(
    {
      id: "open-external",
      label: t(locale, "linkMenu.openInDefaultBrowser"),
      testId: "link-context-menu-open-external",
    },
    {
      id: "copy-url",
      label: t(locale, "linkMenu.copyUrl"),
      testId: "link-context-menu-copy-url",
      separatorBefore: true,
    },
  );
  return items;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }
  if (typeof document === "undefined") {
    return false;
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export function getActiveNativeBrowserSafeRightBound(clickX: number): number | null {
  if (typeof document === "undefined") return null;
  const canvas = document.querySelector<HTMLElement>(
    '[data-testid="in-app-browser-canvas"][data-native-view-visible="true"]',
  );
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 10 || rect.height <= 10) return null;
  // Keep menus triggered to the left of the native Chromium WebContentsView out of its bounds
  if (clickX < rect.left) {
    return rect.left - 8;
  }
  return null;
}

const LinkContextMenuContext = createContext<LinkContextMenuContextValue | null>(null);

export function useLinkContextMenu(): LinkContextMenuContextValue | null {
  return useContext(LinkContextMenuContext);
}

export interface LinkContextMenuPopupProps {
  url: string;
  x: number;
  y: number;
  locale?: UiLocale;
  showNewTab?: boolean;
  onSelectAction: (action: LinkContextMenuActionId) => void;
  onClose: () => void;
}

const DEFAULT_MENU_WIDTH = 256;
const DEFAULT_MENU_HEIGHT = 188;

export const LinkContextMenuPopup: React.FC<LinkContextMenuPopupProps> = ({
  url,
  x,
  y,
  locale = "ja",
  showNewTab = true,
  onSelectAction,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const items = useMemo(
    () => buildLinkContextMenuItems(locale, { showNewTab }),
    [locale, showNewTab],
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
  }, [x, y, url, locale, showNewTab]);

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

  const renderIcon = (id: LinkContextMenuActionId) => {
    switch (id) {
      case "open-in-app":
        return <PanelRight className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400 shrink-0" />;
      case "open-in-new-tab":
        return <SquarePlus className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400 shrink-0" />;
      case "open-external":
        return <ExternalLink className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />;
      case "copy-url":
        return <Copy className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />;
    }
  };

  return (
    <>
      <div
        data-testid="link-context-menu-backdrop"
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
        aria-label={t(locale, "linkMenu.ariaLabel")}
        data-testid="link-context-menu"
        data-link-url={url}
        style={{ left: `${position.left}px`, top: `${position.top}px` }}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        className="fixed z-[81] min-w-[236px] max-w-[300px] rounded-xl bg-white dark:bg-[#191d26] border border-zinc-200/90 dark:border-zinc-700/90 shadow-2xl py-1.5 text-zinc-800 dark:text-zinc-100 select-none"
      >
        <div
          data-testid="link-context-menu-url"
          title={url}
          className="px-3 pt-1 pb-1.5 mb-1 border-b border-zinc-200/75 dark:border-zinc-800 text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500 truncate"
        >
          {url}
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

export interface LinkContextMenuProviderProps {
  locale: UiLocale;
  onOpenInAppBrowser: (url: string) => void;
  onOpenInAppBrowserNewTab?: (url: string) => void;
  onOpenExternalUrl: (url: string) => void;
  children: React.ReactNode;
}

export const LinkContextMenuProvider: React.FC<LinkContextMenuProviderProps> = ({
  locale,
  onOpenInAppBrowser,
  onOpenInAppBrowserNewTab,
  onOpenExternalUrl,
  children,
}) => {
  const [activeMenu, setActiveMenu] = useState<OpenLinkContextMenuRequest | null>(null);
  const [copiedToastVisible, setCopiedToastVisible] = useState(false);
  const toastTimerRef = useRef<number | null>(null);

  const handlersRef = useRef({
    onOpenInAppBrowser,
    onOpenInAppBrowserNewTab,
    onOpenExternalUrl,
  });
  handlersRef.current = {
    onOpenInAppBrowser,
    onOpenInAppBrowserNewTab,
    onOpenExternalUrl,
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const closeLinkContextMenu = useCallback(() => {
    setActiveMenu(null);
  }, []);

  const openLinkContextMenu = useCallback((request: OpenLinkContextMenuRequest) => {
    setActiveMenu(request);
  }, []);

  const showCopiedToast = useCallback(() => {
    setCopiedToastVisible(true);
    if (typeof window !== "undefined") {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        toastTimerRef.current = null;
        setCopiedToastVisible(false);
      }, 1600);
    }
  }, []);

  const handleSelectAction = useCallback(
    (action: LinkContextMenuActionId) => {
      if (!activeMenu) return;
      const target = activeMenu;
      setActiveMenu(null);

      if (action === "open-in-app") {
        const fn = target.onOpenInAppBrowser ?? handlersRef.current.onOpenInAppBrowser;
        fn(target.url);
      } else if (action === "open-in-new-tab") {
        const fn =
          target.onOpenInAppBrowserNewTab ??
          handlersRef.current.onOpenInAppBrowserNewTab ??
          target.onOpenInAppBrowser ??
          handlersRef.current.onOpenInAppBrowser;
        fn(target.url);
      } else if (action === "open-external") {
        const fn = target.onOpenExternalUrl ?? handlersRef.current.onOpenExternalUrl;
        fn(target.url);
      } else if (action === "copy-url") {
        void copyTextToClipboard(target.url).then((ok) => {
          if (ok) {
            showCopiedToast();
          }
        });
      }
    },
    [activeMenu, showCopiedToast],
  );

  const contextValue = useMemo<LinkContextMenuContextValue>(
    () => ({
      openLinkContextMenu,
      closeLinkContextMenu,
    }),
    [openLinkContextMenu, closeLinkContextMenu],
  );

  const showNewTab = Boolean(
    activeMenu?.onOpenInAppBrowserNewTab || handlersRef.current.onOpenInAppBrowserNewTab,
  );

  const overlay = (
    <>
      {activeMenu && (
        <LinkContextMenuPopup
          url={activeMenu.url}
          x={activeMenu.x}
          y={activeMenu.y}
          locale={locale}
          showNewTab={showNewTab}
          onSelectAction={handleSelectAction}
          onClose={closeLinkContextMenu}
        />
      )}
      {copiedToastVisible && (
        <div
          role="status"
          aria-live="polite"
          data-testid="link-context-menu-toast"
          className="fixed bottom-5 left-1/2 -translate-x-1/2 z-[82] pointer-events-none inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-zinc-900/95 dark:bg-zinc-100 text-white dark:text-zinc-900 text-[12px] font-medium shadow-lg border border-zinc-700/60 dark:border-zinc-300/60"
        >
          <Check className="w-3.5 h-3.5 text-emerald-400 dark:text-emerald-600 shrink-0" />
          <span>{t(locale, "linkMenu.copiedToast")}</span>
        </div>
      )}
    </>
  );

  return (
    <LinkContextMenuContext.Provider value={contextValue}>
      {children}
      {typeof document !== "undefined" ? createPortal(overlay, document.body) : overlay}
    </LinkContextMenuContext.Provider>
  );
};
