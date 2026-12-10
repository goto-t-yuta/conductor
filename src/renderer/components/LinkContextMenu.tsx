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
  ExternalLink,
  FileCode2,
  FileText,
  FolderOpen,
  PanelRight,
  SquarePlus,
} from "lucide-react";
import { classifyProjectFile, extractFileExtension } from "../../shared/file-tree.js";
import { t, type UiLocale } from "../../shared/i18n.js";
import { isSafeInboxExternalUrl } from "../../shared/inbox.js";
import {
  classifyLinkHref,
  extractLocalFilePathFromFileUrl,
  extractQueryAndHash,
  isHtmlPathOrUrl,
  isImagePathOrUrl,
  isMarkdownPathOrUrl,
  isPdfPathOrUrl,
  isWindowsDrivePath,
  localPathToFileUrl,
  normalizeFileHrefUrl,
  resolveMarkdownImagePath,
  stripLeadingSlashBeforeWindowsDrivePath,
  stripTrailingLineColumnSuffix,
} from "../lib/markdown-utils.js";
import { getDesktopPlatform } from "../lib/platform.js";

export type LinkContextMenuActionId =
  | "open-in-app"
  | "open-in-new-tab"
  | "open-in-markdown-viewer"
  | "open-in-code-viewer"
  | "open-external"
  | "open-in-default-app"
  | "reveal-in-finder"
  | "copy-url"
  | "copy-path";

export type LocalLinkSubtype = "html" | "pdf" | "markdown" | "code" | "image" | "file";

export type ResolvedLinkContextMenuTarget =
  | {
      kind: "web";
      url: string;
      displayHeader: string;
    }
  | {
      kind: "local";
      localSubtype: LocalLinkSubtype;
      /** Decoded filesystem path (query/hash and :line:col stripped) for Finder / Default App / Copy Path. */
      filePath: string;
      /** Normalized file:// URL (preserving query/hash when available) for In-App Browser. */
      fileUrl: string | null;
      /** Original target + optional baseFilePath for Markdown Viewer (preserving #heading anchor). */
      rawTarget: string;
      baseFilePath?: string;
      displayHeader: string;
    };

export interface LinkContextMenuItemDescriptor {
  id: LinkContextMenuActionId;
  label: string;
  testId: string;
  separatorBefore?: boolean;
}

export interface OpenLinkContextMenuRequest {
  url: string;
  target?: ResolvedLinkContextMenuTarget;
  x: number;
  y: number;
  linkText?: string;
  showOpenInApp?: boolean;
  showNewTab?: boolean;
  onOpenInAppBrowser?: (url: string) => void;
  onOpenInAppBrowserNewTab?: (url: string) => void;
  onOpenExternalUrl?: (url: string) => void;
  onOpenMarkdownFile?: (target: string, baseFilePath?: string) => void;
  onOpenCodeFile?: (filePath: string) => void;
  onOpenInDefaultApp?: (
    filePath: string,
  ) => Promise<{ ok: boolean; error?: string } | void> | void;
  onRevealInFinder?: (filePath: string) => void;
}

export interface LinkContextMenuContextValue {
  openLinkContextMenu: (request: OpenLinkContextMenuRequest) => void;
  closeLinkContextMenu: () => void;
  openCodeFile?: (filePath: string) => void;
  isOpen?: boolean;
  anchorX?: number | null;
  registerPeerMenuCloser?: (closer: () => void) => () => void;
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
  showOpenInApp?: boolean;
  showNewTab?: boolean;
  onLinkContextMenu?: (request: OpenLinkContextMenuRequest) => void;
  onOpenInAppBrowser?: (url: string) => void;
  onOpenInAppBrowserNewTab?: (url: string) => void;
  onOpenExternalUrl?: (url: string) => void;
}

export interface HandleLinkContextMenuParams extends HandleExternalLinkContextMenuParams {
  onOpenMarkdownFile?: (target: string, baseFilePath?: string) => void;
  onOpenCodeFile?: (filePath: string) => void;
  onOpenInDefaultApp?: (
    filePath: string,
  ) => Promise<{ ok: boolean; error?: string } | void> | void;
  onRevealInFinder?: (filePath: string) => void;
}

export interface HandleExternalLinkContextMenuResult {
  handled: boolean;
  url: string | null;
}

export interface HandleLinkContextMenuResult {
  handled: boolean;
  url: string | null;
  target: ResolvedLinkContextMenuTarget | null;
}

const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

const EXTENSIONLESS_TEXT_BASENAMES = new Set([
  "dockerfile",
  "makefile",
  "justfile",
  "gemfile",
  "rakefile",
  "procfile",
  "license",
  "readme",
  "changelog",
  ".gitignore",
  ".gitattributes",
  ".editorconfig",
  ".npmrc",
  ".nvmrc",
  ".env",
  ".eslintrc",
  ".prettierrc",
]);

function isLikelyCodeViewerFile(filePath: string): boolean {
  if (classifyProjectFile(filePath) !== "code") {
    return false;
  }
  const base = (filePath.split(/[/\\]/).pop() ?? "").toLowerCase();
  if (!base) return false;
  if (
    EXTENSIONLESS_TEXT_BASENAMES.has(base) ||
    base.startsWith(".env.") ||
    base.startsWith("dockerfile.")
  ) {
    return true;
  }
  return extractFileExtension(base).length > 0;
}

function classifyLocalLinkSubtype(filePath: string): LocalLinkSubtype {
  if (isHtmlPathOrUrl(filePath)) return "html";
  if (isPdfPathOrUrl(filePath)) return "pdf";
  if (isMarkdownPathOrUrl(filePath)) return "markdown";
  if (isImagePathOrUrl(filePath)) return "image";
  if (isLikelyCodeViewerFile(filePath)) return "code";
  return "file";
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
 * Classifies an anchor `href` (web `http://`/`https://` URL, `file://` URL, absolute
 * POSIX/Windows/`~/` path, or relative local path when `baseFilePath` is provided)
 * into a structured target for `LinkContextMenu`, or returns `null` for in-page
 * `#anchors` and non-file/unsafe schemes (`mailto:`, `tel:`, `javascript:`, `data:`, etc.).
 */
export function resolveLinkContextMenuTarget(
  href: string | undefined,
  baseFilePath?: string,
): ResolvedLinkContextMenuTarget | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (!trimmed || trimmed.includes("\0")) return null;

  const webUrl = resolveExternalLinkContextMenuUrl(trimmed, baseFilePath);
  if (webUrl) {
    return {
      kind: "web",
      url: webUrl,
      displayHeader: webUrl,
    };
  }

  const classified = classifyLinkHref(trimmed, baseFilePath);
  if (classified.kind === "anchor") {
    return null;
  }

  if (classified.kind === "localHtml") {
    const filePath = stripTrailingLineColumnSuffix(
      classified.filePath ?? extractLocalFilePathFromFileUrl(classified.url) ?? "",
    );
    if (!filePath) return null;
    return {
      kind: "local",
      localSubtype: "html",
      filePath,
      fileUrl: classified.url,
      rawTarget: trimmed,
      ...(baseFilePath ? { baseFilePath } : {}),
      displayHeader: filePath,
    };
  }

  if (classified.kind === "markdown") {
    const resolved = resolveMarkdownImagePath(classified.target, classified.baseFilePath);
    const filePath = stripTrailingLineColumnSuffix(resolved ?? "");
    if (!filePath) return null;
    const queryAndHash = extractQueryAndHash(classified.target);
    const fileUrl = /^file:\/\//i.test(classified.target)
      ? normalizeFileHrefUrl(classified.target)
      : localPathToFileUrl(filePath, queryAndHash);
    return {
      kind: "local",
      localSubtype: "markdown",
      filePath,
      fileUrl,
      rawTarget: classified.target,
      ...(classified.baseFilePath ? { baseFilePath: classified.baseFilePath } : {}),
      displayHeader: filePath,
    };
  }

  if (classified.kind === "image") {
    const resolved =
      classified.resolvedPath ??
      resolveMarkdownImagePath(classified.target, classified.baseFilePath);
    const filePath = stripTrailingLineColumnSuffix(resolved ?? "");
    if (!filePath) return null;
    const fileUrl = /^file:\/\//i.test(classified.target)
      ? normalizeFileHrefUrl(classified.target)
      : localPathToFileUrl(filePath, extractQueryAndHash(classified.target));
    return {
      kind: "local",
      localSubtype: "image",
      filePath,
      fileUrl,
      rawTarget: classified.target,
      ...(classified.baseFilePath ? { baseFilePath: classified.baseFilePath } : {}),
      displayHeader: filePath,
    };
  }

  if (/^file:\/\//i.test(trimmed)) {
    const filePath = extractLocalFilePathFromFileUrl(trimmed);
    if (!filePath) return null;
    const queryAndHash = extractQueryAndHash(trimmed);
    const fileUrl = localPathToFileUrl(filePath, queryAndHash) ?? normalizeFileHrefUrl(trimmed);
    return {
      kind: "local",
      localSubtype: classifyLocalLinkSubtype(filePath),
      filePath,
      fileUrl,
      rawTarget: trimmed,
      ...(baseFilePath ? { baseFilePath } : {}),
      displayHeader: filePath,
    };
  }

  const normalizedDrive = stripLeadingSlashBeforeWindowsDrivePath(trimmed);
  const isWinDrive = isWindowsDrivePath(trimmed);
  const hasScheme = !isWinDrive && URL_SCHEME_RE.test(trimmed);
  if (hasScheme) {
    return null;
  }

  const effectiveTarget = isWinDrive ? normalizedDrive : trimmed;
  const isAbsoluteOrHome =
    isWinDrive ||
    (trimmed.startsWith("/") && !trimmed.startsWith("//")) ||
    trimmed === "~" ||
    trimmed.startsWith("~/") ||
    trimmed.startsWith("~\\");

  if (!isAbsoluteOrHome && !baseFilePath?.trim()) {
    return null;
  }

  const resolved = resolveMarkdownImagePath(effectiveTarget, baseFilePath);
  const filePath = stripTrailingLineColumnSuffix(resolved ?? "");
  if (!filePath) return null;

  const queryAndHash = extractQueryAndHash(effectiveTarget);
  const fileUrl = localPathToFileUrl(filePath, queryAndHash);
  return {
    kind: "local",
    localSubtype: classifyLocalLinkSubtype(filePath),
    filePath,
    fileUrl,
    rawTarget: effectiveTarget,
    ...(baseFilePath ? { baseFilePath } : {}),
    displayHeader: filePath,
  };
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
    ...(params.showOpenInApp !== undefined ? { showOpenInApp: params.showOpenInApp } : {}),
    ...(params.showNewTab !== undefined ? { showNewTab: params.showNewTab } : {}),
    onOpenInAppBrowser: params.onOpenInAppBrowser,
    onOpenInAppBrowserNewTab: params.onOpenInAppBrowserNewTab,
    onOpenExternalUrl: params.onOpenExternalUrl,
  });

  return { handled: true, url };
}

/**
 * Intercepts `contextmenu` on both web (`http://` / `https://`) and local file
 * (`file://`, `/...`, `~/...`, Windows drive, or relative with `baseFilePath`) links
 * unless the user has selected non-empty text overlapping the link.
 */
export function handleLinkContextMenu(
  event: LinkContextMenuEventLike,
  params: HandleLinkContextMenuParams,
): HandleLinkContextMenuResult {
  if (!params.onLinkContextMenu) {
    return { handled: false, url: null, target: null };
  }
  const target = resolveLinkContextMenuTarget(params.href, params.baseFilePath);
  if (!target) {
    return { handled: false, url: null, target: null };
  }

  const activeSelection =
    params.selection !== undefined
      ? params.selection
      : typeof window !== "undefined" && typeof window.getSelection === "function"
        ? window.getSelection()
        : null;
  const targetNode = params.targetNode ?? event.currentTarget ?? null;

  if (shouldIgnoreLinkContextMenuForSelection(activeSelection, targetNode)) {
    return { handled: false, url: null, target: null };
  }

  const effectiveUrl = target.kind === "web" ? target.url : (target.fileUrl ?? target.filePath);

  event.preventDefault();
  event.stopPropagation?.();
  params.onLinkContextMenu({
    url: effectiveUrl,
    target,
    x: event.clientX,
    y: event.clientY,
    linkText: params.linkText,
    ...(params.showOpenInApp !== undefined ? { showOpenInApp: params.showOpenInApp } : {}),
    ...(params.showNewTab !== undefined ? { showNewTab: params.showNewTab } : {}),
    onOpenInAppBrowser: params.onOpenInAppBrowser,
    onOpenInAppBrowserNewTab: params.onOpenInAppBrowserNewTab,
    onOpenExternalUrl: params.onOpenExternalUrl,
    onOpenMarkdownFile: params.onOpenMarkdownFile,
    onOpenCodeFile: params.onOpenCodeFile,
    onOpenInDefaultApp: params.onOpenInDefaultApp,
    onRevealInFinder: params.onRevealInFinder,
  });

  return { handled: true, url: effectiveUrl, target };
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

export function resolveLinkRevealInFolderLabel(
  locale: UiLocale,
  platform: string = getDesktopPlatform(),
): string {
  if (platform === "win32") {
    return t(locale, "linkMenu.revealInExplorer");
  }
  if (platform === "darwin") {
    return t(locale, "linkMenu.revealInFinder");
  }
  return t(locale, "linkMenu.revealInFolder");
}

export interface BuildLinkContextMenuItemsOptions {
  target?: ResolvedLinkContextMenuTarget;
  showOpenInApp?: boolean;
  showNewTab?: boolean;
  canOpenMarkdownViewer?: boolean;
  canOpenCodeViewer?: boolean;
  platform?: string;
}

export function buildLinkContextMenuItems(
  locale: UiLocale,
  options?: BuildLinkContextMenuItemsOptions,
): LinkContextMenuItemDescriptor[] {
  const target = options?.target;

  if (target?.kind === "local") {
    const items: LinkContextMenuItemDescriptor[] = [];
    const canOpenInBrowser =
      (target.localSubtype === "html" || target.localSubtype === "pdf") && Boolean(target.fileUrl);

    if (canOpenInBrowser) {
      if (options?.showOpenInApp !== false) {
        items.push({
          id: "open-in-app",
          label: t(locale, "linkMenu.openInAppBrowser"),
          testId: "link-context-menu-open-in-app",
        });
      }
      if (options?.showNewTab !== false) {
        items.push({
          id: "open-in-new-tab",
          label: t(locale, "linkMenu.openInNewTab"),
          testId: "link-context-menu-open-in-new-tab",
        });
      }
    } else if (target.localSubtype === "markdown" && options?.canOpenMarkdownViewer) {
      items.push({
        id: "open-in-markdown-viewer",
        label: t(locale, "linkMenu.openInMarkdownViewer"),
        testId: "link-context-menu-open-markdown",
      });
    } else if (target.localSubtype === "code" && options?.canOpenCodeViewer) {
      items.push({
        id: "open-in-code-viewer",
        label: t(locale, extractFileExtension(target.filePath) === ".csv"
          ? "linkMenu.openCsvInRightPane"
          : "linkMenu.openInCodeViewer"),
        testId: "link-context-menu-open-code",
      });
    }

    items.push(
      {
        id: "open-in-default-app",
        label: t(locale, "linkMenu.openInDefaultApp"),
        testId: "link-context-menu-open-default-app",
        separatorBefore: items.length > 0,
      },
      {
        id: "reveal-in-finder",
        label: resolveLinkRevealInFolderLabel(locale, options?.platform),
        testId: "link-context-menu-reveal-in-finder",
      },
      {
        id: "copy-path",
        label: t(locale, "linkMenu.copyPath"),
        testId: "link-context-menu-copy-path",
        separatorBefore: true,
      },
    );
    return items;
  }

  const items: LinkContextMenuItemDescriptor[] = [];
  if (options?.showOpenInApp !== false) {
    items.push({
      id: "open-in-app",
      label: t(locale, "linkMenu.openInAppBrowser"),
      testId: "link-context-menu-open-in-app",
    });
  }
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
let activeGlobalLinkContextMenu: LinkContextMenuContextValue | null = null;

export function useLinkContextMenu(): LinkContextMenuContextValue | null {
  return useContext(LinkContextMenuContext);
}

export function getGlobalLinkContextMenu(): LinkContextMenuContextValue | null {
  return activeGlobalLinkContextMenu;
}

export interface LinkContextMenuPopupProps {
  url: string;
  target?: ResolvedLinkContextMenuTarget;
  x: number;
  y: number;
  locale?: UiLocale;
  platform?: string;
  showOpenInApp?: boolean;
  showNewTab?: boolean;
  canOpenMarkdownViewer?: boolean;
  canOpenCodeViewer?: boolean;
  onSelectAction: (action: LinkContextMenuActionId) => void;
  onClose: () => void;
}

const DEFAULT_MENU_WIDTH = 256;
const DEFAULT_MENU_HEIGHT = 216;

export const LinkContextMenuPopup: React.FC<LinkContextMenuPopupProps> = ({
  url,
  target,
  x,
  y,
  locale = "ja",
  platform,
  showOpenInApp = true,
  showNewTab = true,
  canOpenMarkdownViewer = false,
  canOpenCodeViewer = false,
  onSelectAction,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const effectiveTarget = useMemo<ResolvedLinkContextMenuTarget>(
    () => target ?? resolveLinkContextMenuTarget(url) ?? { kind: "web", url, displayHeader: url },
    [target, url],
  );
  const items = useMemo(
    () =>
      buildLinkContextMenuItems(locale, {
        target: effectiveTarget,
        showOpenInApp,
        showNewTab,
        canOpenMarkdownViewer,
        canOpenCodeViewer,
        platform,
      }),
    [
      locale,
      effectiveTarget,
      showOpenInApp,
      showNewTab,
      canOpenMarkdownViewer,
      canOpenCodeViewer,
      platform,
    ],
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
  }, [x, y, url, effectiveTarget, locale, showOpenInApp, showNewTab, items.length]);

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
      case "open-in-markdown-viewer":
        return <FileText className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400 shrink-0" />;
      case "open-in-code-viewer":
        return <FileCode2 className="w-3.5 h-3.5 text-sky-500 dark:text-sky-400 shrink-0" />;
      case "open-external":
      case "open-in-default-app":
        return <ExternalLink className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />;
      case "reveal-in-finder":
        return <FolderOpen className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />;
      case "copy-url":
      case "copy-path":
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
        data-link-kind={effectiveTarget.kind}
        data-link-path={effectiveTarget.kind === "local" ? effectiveTarget.filePath : undefined}
        style={{ left: `${position.left}px`, top: `${position.top}px` }}
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        className="fixed z-[81] min-w-[236px] max-w-[316px] rounded-xl bg-white dark:bg-[#191d26] border border-zinc-200/90 dark:border-zinc-700/90 shadow-2xl py-1.5 text-zinc-800 dark:text-zinc-100 select-none"
      >
        <div
          data-testid="link-context-menu-url"
          title={effectiveTarget.displayHeader}
          className="px-3 pt-1 pb-1.5 mb-1 border-b border-zinc-200/75 dark:border-zinc-800 text-[10.5px] font-mono text-zinc-400 dark:text-zinc-500 truncate"
        >
          {effectiveTarget.displayHeader}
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

interface LinkToastState {
  message: string;
  tone: "success" | "error";
}

export interface LinkContextMenuProviderProps {
  locale: UiLocale;
  onOpenInAppBrowser: (url: string) => void;
  onOpenInAppBrowserNewTab?: (url: string) => void;
  onOpenExternalUrl: (url: string) => void;
  onOpenMarkdownFile?: (target: string, baseFilePath?: string) => void;
  onOpenCodeFile?: (filePath: string) => void;
  onOpenInDefaultApp?: (
    filePath: string,
  ) => Promise<{ ok: boolean; error?: string } | void> | void;
  onRevealInFinder?: (filePath: string) => void;
  children: React.ReactNode;
}

export const LinkContextMenuProvider: React.FC<LinkContextMenuProviderProps> = ({
  locale,
  onOpenInAppBrowser,
  onOpenInAppBrowserNewTab,
  onOpenExternalUrl,
  onOpenMarkdownFile,
  onOpenCodeFile,
  onOpenInDefaultApp,
  onRevealInFinder,
  children,
}) => {
  const [activeMenu, setActiveMenu] = useState<OpenLinkContextMenuRequest | null>(null);
  const [toast, setToast] = useState<LinkToastState | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const peerClosersRef = useRef<Set<() => void>>(new Set());

  const handlersRef = useRef({
    onOpenInAppBrowser,
    onOpenInAppBrowserNewTab,
    onOpenExternalUrl,
    onOpenMarkdownFile,
    onOpenCodeFile,
    onOpenInDefaultApp,
    onRevealInFinder,
  });
  handlersRef.current = {
    onOpenInAppBrowser,
    onOpenInAppBrowserNewTab,
    onOpenExternalUrl,
    onOpenMarkdownFile,
    onOpenCodeFile,
    onOpenInDefaultApp,
    onRevealInFinder,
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

  const registerPeerMenuCloser = useCallback((closer: () => void) => {
    peerClosersRef.current.add(closer);
    return () => {
      peerClosersRef.current.delete(closer);
    };
  }, []);

  const openLinkContextMenu = useCallback((request: OpenLinkContextMenuRequest) => {
    for (const closePeer of peerClosersRef.current) {
      closePeer();
    }
    setActiveMenu(request);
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
      }, tone === "error" ? 2400 : 1600);
    }
  }, []);

  const activeTarget = useMemo<ResolvedLinkContextMenuTarget | null>(() => {
    if (!activeMenu) return null;
    return (
      activeMenu.target ??
      resolveLinkContextMenuTarget(activeMenu.url) ?? {
        kind: "web",
        url: activeMenu.url,
        displayHeader: activeMenu.url,
      }
    );
  }, [activeMenu]);

  const handleSelectAction = useCallback(
    (action: LinkContextMenuActionId) => {
      if (!activeMenu || !activeTarget) return;
      const req = activeMenu;
      const resolved = activeTarget;
      setActiveMenu(null);

      const browserUrl =
        resolved.kind === "web" ? resolved.url : (resolved.fileUrl ?? req.url);

      if (action === "open-in-app") {
        const fn = req.onOpenInAppBrowser ?? handlersRef.current.onOpenInAppBrowser;
        fn(browserUrl);
        return;
      }

      if (action === "open-in-new-tab") {
        const fn =
          req.onOpenInAppBrowserNewTab ??
          handlersRef.current.onOpenInAppBrowserNewTab ??
          req.onOpenInAppBrowser ??
          handlersRef.current.onOpenInAppBrowser;
        fn(browserUrl);
        return;
      }

      if (action === "open-in-markdown-viewer" && resolved.kind === "local") {
        const fn = req.onOpenMarkdownFile ?? handlersRef.current.onOpenMarkdownFile;
        fn?.(resolved.rawTarget, resolved.baseFilePath);
        return;
      }

      if (action === "open-in-code-viewer" && resolved.kind === "local") {
        const fn = req.onOpenCodeFile ?? handlersRef.current.onOpenCodeFile;
        fn?.(resolved.filePath);
        return;
      }

      if (action === "open-external") {
        const fn = req.onOpenExternalUrl ?? handlersRef.current.onOpenExternalUrl;
        fn(resolved.kind === "web" ? resolved.url : req.url);
        return;
      }

      if (action === "open-in-default-app" && resolved.kind === "local") {
        const customFn = req.onOpenInDefaultApp ?? handlersRef.current.onOpenInDefaultApp;
        void (async () => {
          try {
            if (customFn) {
              const res = await customFn(resolved.filePath);
              if (res && typeof res === "object" && "ok" in res && !res.ok) {
                showToast(res.error || t(locale, "linkMenu.openFailedToast"), "error");
              }
              return;
            }
            const conductor = typeof window !== "undefined" ? window.conductor : undefined;
            if (conductor?.openPathInDefaultApp) {
              const res = await conductor.openPathInDefaultApp(resolved.filePath);
              if (!res.ok) {
                showToast(res.error || t(locale, "linkMenu.openFailedToast"), "error");
              }
              return;
            }
            showToast(t(locale, "linkMenu.openFailedToast"), "error");
          } catch (err) {
            showToast(
              err instanceof Error && err.message
                ? err.message
                : t(locale, "linkMenu.openFailedToast"),
              "error",
            );
          }
        })();
        return;
      }

      if (action === "reveal-in-finder" && resolved.kind === "local") {
        const fn = req.onRevealInFinder ?? handlersRef.current.onRevealInFinder;
        if (fn) {
          fn(resolved.filePath);
        } else if (typeof window !== "undefined" && window.conductor?.openPathInFinder) {
          void window.conductor.openPathInFinder(resolved.filePath);
        }
        return;
      }

      if (action === "copy-url") {
        const valueToCopy = resolved.kind === "web" ? resolved.url : req.url;
        void copyTextToClipboard(valueToCopy).then((ok) => {
          if (ok) {
            showToast(t(locale, "linkMenu.copiedToast"), "success");
          }
        });
        return;
      }

      if (action === "copy-path" && resolved.kind === "local") {
        void copyTextToClipboard(resolved.filePath).then((ok) => {
          if (ok) {
            showToast(t(locale, "linkMenu.copiedPathToast"), "success");
          }
        });
      }
    },
    [activeMenu, activeTarget, locale, showToast],
  );

  const activeIsOpen = activeMenu !== null;
  const activeAnchorX = activeMenu?.x ?? null;

  const contextValue = useMemo<LinkContextMenuContextValue>(
    () => ({
      openLinkContextMenu,
      closeLinkContextMenu,
      openCodeFile: onOpenCodeFile,
      isOpen: activeIsOpen,
      anchorX: activeAnchorX,
      registerPeerMenuCloser,
    }),
    [openLinkContextMenu, closeLinkContextMenu, onOpenCodeFile, activeIsOpen, activeAnchorX, registerPeerMenuCloser],
  );

  useEffect(() => {
    activeGlobalLinkContextMenu = contextValue;
    return () => {
      if (activeGlobalLinkContextMenu === contextValue) {
        activeGlobalLinkContextMenu = null;
      }
    };
  }, [contextValue]);

  const showOpenInApp = activeMenu?.showOpenInApp ?? true;
  const showNewTab =
    activeMenu?.showNewTab ??
    Boolean(activeMenu?.onOpenInAppBrowserNewTab || handlersRef.current.onOpenInAppBrowserNewTab);
  const canOpenMarkdownViewer = Boolean(
    activeMenu?.onOpenMarkdownFile || handlersRef.current.onOpenMarkdownFile,
  );
  const canOpenCodeViewer = Boolean(
    activeMenu?.onOpenCodeFile || handlersRef.current.onOpenCodeFile,
  );

  const overlay = (
    <>
      {activeMenu && activeTarget && (
        <LinkContextMenuPopup
          url={activeMenu.url}
          target={activeTarget}
          x={activeMenu.x}
          y={activeMenu.y}
          locale={locale}
          showOpenInApp={showOpenInApp}
          showNewTab={showNewTab}
          canOpenMarkdownViewer={canOpenMarkdownViewer}
          canOpenCodeViewer={canOpenCodeViewer}
          onSelectAction={handleSelectAction}
          onClose={closeLinkContextMenu}
        />
      )}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          data-testid="link-context-menu-toast"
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
    <LinkContextMenuContext.Provider value={contextValue}>
      {children}
      {typeof document !== "undefined" ? createPortal(overlay, document.body) : overlay}
    </LinkContextMenuContext.Provider>
  );
};
