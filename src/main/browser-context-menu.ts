import type { MenuItemConstructorOptions } from "electron";
import { t, type UiLocale } from "../shared/i18n.js";
import { isSafeInboxExternalUrl } from "../shared/inbox.js";
import {
  normalizePathForOsShell,
  parseFileUrlToLocalPath,
  resolveExistingPathWithLineSuffixFallback,
} from "./platform.js";

const BROWSER_VIEWABLE_LOCAL_EXT_RE = /\.(?:html|htm|xhtml|pdf)(?:[?#][^\s]*)?$/i;

export interface BrowserViewContextMenuInput {
  x: number;
  y: number;
  pageURL: string;
  linkURL?: string;
  selectionText?: string;
  isEditable?: boolean;
  canGoBack?: boolean;
  canGoForward?: boolean;
  editFlags?: {
    canCut?: boolean;
    canCopy?: boolean;
    canPaste?: boolean;
    canSelectAll?: boolean;
  };
  locale?: UiLocale;
  platform?: NodeJS.Platform;
  resolvePathFallback?: (pathOrUrl: string) => string;
  existsSyncImpl?: (candidate: string) => boolean;
}

export interface BrowserViewContextMenuActions {
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  onOpenLinkInNewTab: (url: string) => void;
  onOpenExternalUrl: (url: string) => void;
  onOpenPathInDefaultApp: (filePath: string) => void;
  onRevealInFinder: (filePath: string) => void;
  onCopyText: (text: string) => void;
  onCut: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onSelectAll: () => void;
  onInspectElement: (x: number, y: number) => void;
}

export function resolveBrowserRevealInFolderLabel(
  locale: UiLocale,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "win32") {
    return t(locale, "browser.revealInExplorer");
  }
  if (platform === "darwin") {
    return t(locale, "browser.revealInFinder");
  }
  return t(locale, "browser.revealInFolder");
}

export function extractNormalizedLocalPathFromBrowserUrl(
  rawUrl: string | null | undefined,
  options?: {
    platform?: NodeJS.Platform;
    resolvePathFallback?: (pathOrUrl: string) => string;
    existsSyncImpl?: (candidate: string) => boolean;
  },
): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || !/^file:\/\//i.test(trimmed)) return null;
  const platform = options?.platform ?? process.platform;
  const resolvedUrl = options?.resolvePathFallback ? options.resolvePathFallback(trimmed) : trimmed;
  const parsed = parseFileUrlToLocalPath(resolvedUrl, platform);
  if (!parsed?.filePath) return null;
  const normalized = normalizePathForOsShell(parsed.filePath, platform);
  if (!normalized) return null;
  return (
    resolveExistingPathWithLineSuffixFallback(normalized, {
      existsSyncImpl: options?.existsSyncImpl,
    }) || null
  );
}

/**
 * Builds the native context menu template for an In-App Chromium Browser `WebContentsView`.
 * Shows "Reveal in Finder" / "Open in Default App" / "Copy File Path" ONLY when the
 * current page (or right-clicked link) is a `file://` local file, keeping `http://` and
 * `https://` pages clean and uncluttered while preserving standard selection/edit items.
 */
export function buildBrowserViewContextMenuTemplate(
  input: BrowserViewContextMenuInput,
  actions: BrowserViewContextMenuActions,
): MenuItemConstructorOptions[] {
  const locale: UiLocale = input.locale ?? "ja";
  const platform: NodeJS.Platform = input.platform ?? process.platform;
  const revealLabel = resolveBrowserRevealInFolderLabel(locale, platform);

  const linkUrl = input.linkURL?.trim() ?? "";
  const isSafeWebLink = Boolean(
    linkUrl && /^https?:\/\//i.test(linkUrl) && isSafeInboxExternalUrl(linkUrl),
  );
  const linkLocalPath = linkUrl
    ? extractNormalizedLocalPathFromBrowserUrl(linkUrl, {
        platform,
        resolvePathFallback: input.resolvePathFallback,
        existsSyncImpl: input.existsSyncImpl,
      })
    : null;

  const pageLocalPath = extractNormalizedLocalPathFromBrowserUrl(input.pageURL, {
    platform,
    resolvePathFallback: input.resolvePathFallback,
    existsSyncImpl: input.existsSyncImpl,
  });

  const hasSelection = Boolean(input.selectionText && input.selectionText.trim().length > 0);
  const isEditable = Boolean(input.isEditable);
  const template: MenuItemConstructorOptions[] = [];

  const pushSeparatorIfNeeded = () => {
    if (template.length > 0 && template[template.length - 1]?.type !== "separator") {
      template.push({ type: "separator" });
    }
  };

  // 1. Right-clicked Link actions (Web or Local file://)
  if (!isEditable && isSafeWebLink) {
    template.push(
      {
        id: "link-open-new-tab",
        label: t(locale, "browser.openLinkInNewTab"),
        click: () => actions.onOpenLinkInNewTab(linkUrl),
      },
      {
        id: "link-open-external",
        label: t(locale, "linkMenu.openInDefaultBrowser"),
        click: () => actions.onOpenExternalUrl(linkUrl),
      },
      {
        id: "link-copy-url",
        label: t(locale, "linkMenu.copyUrl"),
        click: () => actions.onCopyText(linkUrl),
      },
    );
  } else if (!isEditable && linkLocalPath) {
    const resolvedLinkUrl = input.resolvePathFallback ? input.resolvePathFallback(linkUrl) : linkUrl;
    if (BROWSER_VIEWABLE_LOCAL_EXT_RE.test(linkLocalPath)) {
      template.push({
        id: "link-open-new-tab",
        label: t(locale, "browser.openLinkInNewTab"),
        click: () => actions.onOpenLinkInNewTab(resolvedLinkUrl),
      });
    }
    template.push(
      {
        id: "link-open-default-app",
        label: t(locale, "browser.openInDefaultApp"),
        click: () => actions.onOpenPathInDefaultApp(linkLocalPath),
      },
      {
        id: "link-reveal-in-finder",
        label: revealLabel,
        click: () => actions.onRevealInFinder(linkLocalPath),
      },
      {
        id: "link-copy-path",
        label: t(locale, "browser.copyFilePath"),
        click: () => actions.onCopyText(linkLocalPath),
      },
    );
  }

  // 2. Editable field or text-selection actions
  if (isEditable) {
    pushSeparatorIfNeeded();
    template.push(
      {
        id: "edit-cut",
        label: locale === "ja" ? "切り取り" : "Cut",
        enabled: input.editFlags?.canCut !== false,
        click: () => actions.onCut(),
      },
      {
        id: "edit-copy",
        label: locale === "ja" ? "コピー" : "Copy",
        enabled: input.editFlags?.canCopy !== false,
        click: () => actions.onCopy(),
      },
      {
        id: "edit-paste",
        label: locale === "ja" ? "貼り付け" : "Paste",
        enabled: input.editFlags?.canPaste !== false,
        click: () => actions.onPaste(),
      },
      {
        id: "edit-select-all",
        label: locale === "ja" ? "すべてを選択" : "Select All",
        enabled: input.editFlags?.canSelectAll !== false,
        click: () => actions.onSelectAll(),
      },
    );
  } else if (hasSelection) {
    pushSeparatorIfNeeded();
    template.push({
      id: "selection-copy",
      label: locale === "ja" ? "コピー" : "Copy",
      enabled: input.editFlags?.canCopy !== false,
      click: () => actions.onCopy(),
    });
  }

  // 3. Page navigation (when not right-clicking a link, selection, or input)
  if (!isEditable && !hasSelection && !isSafeWebLink && !linkLocalPath) {
    template.push(
      {
        id: "page-back",
        label: t(locale, "browser.back"),
        enabled: Boolean(input.canGoBack),
        click: () => actions.onBack(),
      },
      {
        id: "page-forward",
        label: t(locale, "browser.forward"),
        enabled: Boolean(input.canGoForward),
        click: () => actions.onForward(),
      },
      {
        id: "page-reload",
        label: t(locale, "browser.reload"),
        click: () => actions.onReload(),
      },
    );
  }

  // 4. Active page local file actions (ONLY when current page is file://, omitted on http/https!)
  if (!isEditable && pageLocalPath && (!linkLocalPath || linkLocalPath !== pageLocalPath)) {
    pushSeparatorIfNeeded();
    template.push(
      {
        id: "page-reveal-in-finder",
        label: revealLabel,
        click: () => actions.onRevealInFinder(pageLocalPath),
      },
      {
        id: "page-open-default-app",
        label: t(locale, "browser.openInDefaultApp"),
        click: () => actions.onOpenPathInDefaultApp(pageLocalPath),
      },
      {
        id: "page-copy-path",
        label: t(locale, "browser.copyFilePath"),
        click: () => actions.onCopyText(pageLocalPath),
      },
    );
  }

  // 5. Inspect Element
  pushSeparatorIfNeeded();
  template.push({
    id: "inspect-element",
    label: t(locale, "browser.inspectElement"),
    click: () => actions.onInspectElement(input.x, input.y),
  });

  return template;
}
