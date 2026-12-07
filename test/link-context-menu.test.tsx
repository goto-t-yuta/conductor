import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  buildBrowserViewContextMenuTemplate,
  extractNormalizedLocalPathFromBrowserUrl,
  type BrowserViewContextMenuActions,
} from "../src/main/browser-context-menu.js";
import {
  normalizePathForOsShell,
  resolveExistingPathWithLineSuffixFallback,
} from "../src/main/platform.js";
import { InAppBrowserPane } from "../src/renderer/components/InAppBrowserPane.js";
import {
  buildLinkContextMenuItems,
  computeLinkContextMenuPosition,
  handleExternalLinkContextMenu,
  handleLinkContextMenu,
  LinkContextMenuPopup,
  LinkContextMenuProvider,
  resolveExternalLinkContextMenuUrl,
  resolveLinkContextMenuTarget,
  shouldIgnoreLinkContextMenuForSelection,
  type SelectionLike,
} from "../src/renderer/components/LinkContextMenu.js";
import {
  handleMarkdownLinkClick,
  MarkdownView,
} from "../src/renderer/components/MarkdownView.js";
import { TaskInspectorModal } from "../src/renderer/components/TaskInspectorModal.js";
import { TaskEventCard } from "../src/renderer/components/UnifiedChat.js";
import { t } from "../src/shared/i18n.js";
import type { AgentTask, BrowserTab, ChatMessage } from "../src/shared/types.js";

const JAPANESE_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;

function makeNoopBrowserMenuActions(): {
  actions: BrowserViewContextMenuActions;
  spies: Record<keyof BrowserViewContextMenuActions, ReturnType<typeof vi.fn>>;
} {
  const spies = {
    onBack: vi.fn(),
    onForward: vi.fn(),
    onReload: vi.fn(),
    onOpenLinkInNewTab: vi.fn(),
    onOpenExternalUrl: vi.fn(),
    onOpenPathInDefaultApp: vi.fn(),
    onRevealInFinder: vi.fn(),
    onCopyText: vi.fn(),
    onCut: vi.fn(),
    onCopy: vi.fn(),
    onPaste: vi.fn(),
    onSelectAll: vi.fn(),
    onInspectElement: vi.fn(),
  };
  return { actions: spies, spies };
}

describe("External link context menu URL eligibility", () => {
  it("accepts http:// and https:// URLs including localhost, ports, query, and hash", () => {
    expect(resolveExternalLinkContextMenuUrl("https://github.com/goto-t-yuta/conductor")).toBe(
      "https://github.com/goto-t-yuta/conductor",
    );
    expect(resolveExternalLinkContextMenuUrl("http://localhost:5173/analytics?tab=1#top")).toBe(
      "http://localhost:5173/analytics?tab=1#top",
    );
    expect(resolveExternalLinkContextMenuUrl("  HTTPS://EXAMPLE.COM/docs  ")).toBe(
      "HTTPS://EXAMPLE.COM/docs",
    );
  });

  it("rejects local files, Markdown/image links, hash anchors, and non-web/unsafe schemes", () => {
    for (const href of [
      undefined,
      "",
      "#section-1",
      "file:///Users/dev/docs/README.md",
      "file:///Users/dev/reports/report.html",
      "file:///Users/dev/shots/ui.png",
      "./notes.md",
      "/Users/dev/README.md",
      "mailto:dev@example.com",
      "tel:+81-3-1234-5678",
      "javascript:alert(1)",
      "data:text/html,<h1>x</h1>",
      "slack://channel?team=T1&id=C1",
    ]) {
      expect(
        resolveExternalLinkContextMenuUrl(href, "/Users/dev/project/README.md"),
        `expected ${String(href)} to be rejected`,
      ).toBeNull();
    }
  });
});

describe("Unified link context menu target resolution (web + local file://)", () => {
  it("resolves web links to kind='web'", () => {
    expect(resolveLinkContextMenuTarget("https://github.com/goto-t-yuta/conductor")).toEqual({
      kind: "web",
      url: "https://github.com/goto-t-yuta/conductor",
      displayHeader: "https://github.com/goto-t-yuta/conductor",
    });
  });

  it("resolves file:// HTML, PDF, Markdown, code (#L / :line:col), and binary file links", () => {
    const htmlTarget = resolveLinkContextMenuTarget(
      "file:///Users/dev/Application%20Support/%E3%83%AC%E3%83%9D%E3%83%BC%E3%83%88.html?tab=2#summary",
    );
    expect(htmlTarget).toEqual({
      kind: "local",
      localSubtype: "html",
      filePath: "/Users/dev/Application Support/レポート.html",
      fileUrl:
        "file:///Users/dev/Application%20Support/%E3%83%AC%E3%83%9D%E3%83%BC%E3%83%88.html?tab=2#summary",
      rawTarget:
        "file:///Users/dev/Application%20Support/%E3%83%AC%E3%83%9D%E3%83%BC%E3%83%88.html?tab=2#summary",
      displayHeader: "/Users/dev/Application Support/レポート.html",
    });

    const pdfTarget = resolveLinkContextMenuTarget("file:///Users/dev/docs/invoice.pdf#page=2");
    expect(pdfTarget).toMatchObject({
      kind: "local",
      localSubtype: "pdf",
      filePath: "/Users/dev/docs/invoice.pdf",
      fileUrl: "file:///Users/dev/docs/invoice.pdf#page=2",
    });

    const mdTarget = resolveLinkContextMenuTarget("file:///Users/dev/docs/README.md#architecture");
    expect(mdTarget).toMatchObject({
      kind: "local",
      localSubtype: "markdown",
      filePath: "/Users/dev/docs/README.md",
      rawTarget: "file:///Users/dev/docs/README.md#architecture",
    });

    const codeHashTarget = resolveLinkContextMenuTarget(
      "file:///Users/dev/conductor/src/App.tsx#L120-L145",
    );
    expect(codeHashTarget).toMatchObject({
      kind: "local",
      localSubtype: "code",
      filePath: "/Users/dev/conductor/src/App.tsx",
      displayHeader: "/Users/dev/conductor/src/App.tsx",
    });

    const codeLineColTarget = resolveLinkContextMenuTarget(
      "file:///Users/dev/conductor/src/App.tsx:42:10",
    );
    expect(codeLineColTarget).toMatchObject({
      kind: "local",
      localSubtype: "code",
      filePath: "/Users/dev/conductor/src/App.tsx",
    });

    const zipTarget = resolveLinkContextMenuTarget("file:///Users/dev/releases/conductor.dmg");
    expect(zipTarget).toMatchObject({
      kind: "local",
      localSubtype: "file",
      filePath: "/Users/dev/releases/conductor.dmg",
    });

    const dirTarget = resolveLinkContextMenuTarget("file:///Users/dev/conductor/src");
    expect(dirTarget).toMatchObject({
      kind: "local",
      localSubtype: "file",
      filePath: "/Users/dev/conductor/src",
    });
  });

  it("resolves absolute POSIX/Windows/home paths and relative paths with baseFilePath", () => {
    expect(resolveLinkContextMenuTarget("/Users/dev/project/Makefile")).toMatchObject({
      kind: "local",
      localSubtype: "code",
      filePath: "/Users/dev/project/Makefile",
    });

    expect(resolveLinkContextMenuTarget("/C:/Users/dev/reports/out.html")).toMatchObject({
      kind: "local",
      localSubtype: "html",
      filePath: "C:/Users/dev/reports/out.html",
      fileUrl: "file:///C:/Users/dev/reports/out.html",
    });

    expect(
      resolveLinkContextMenuTarget("./sub/guide.md#intro", "/Users/dev/docs/index.md"),
    ).toMatchObject({
      kind: "local",
      localSubtype: "markdown",
      filePath: "/Users/dev/docs/sub/guide.md",
      baseFilePath: "/Users/dev/docs/index.md",
    });

    expect(
      resolveLinkContextMenuTarget("../src/helper.ts#L5", "/Users/dev/repo/docs/README.md"),
    ).toMatchObject({
      kind: "local",
      localSubtype: "code",
      filePath: "/Users/dev/repo/src/helper.ts",
    });
  });

  it("rejects hash anchors, unsafe/non-file schemes, and relative paths without baseFilePath", () => {
    for (const href of [
      undefined,
      "",
      "   ",
      "#section-1",
      "mailto:dev@example.com",
      "tel:+81-3-1234-5678",
      "javascript:alert(1)",
      "data:text/html,<h1>x</h1>",
      "blob:http://localhost:5173/abc",
      "slack://channel?team=T1&id=C1",
      "./relative-without-base.md",
      "src/index.ts",
    ]) {
      expect(
        resolveLinkContextMenuTarget(href),
        `expected ${String(href)} to be rejected`,
      ).toBeNull();
    }
  });
});

describe("Selection preservation on right-click", () => {
  const fakeAnchor = {} as Node;

  it("does not ignore context menu when there is no selection or collapsed selection", () => {
    expect(shouldIgnoreLinkContextMenuForSelection(null, fakeAnchor)).toBe(false);
    expect(shouldIgnoreLinkContextMenuForSelection(undefined, fakeAnchor)).toBe(false);
    expect(
      shouldIgnoreLinkContextMenuForSelection(
        { isCollapsed: true, toString: () => "" },
        fakeAnchor,
      ),
    ).toBe(false);
    expect(
      shouldIgnoreLinkContextMenuForSelection(
        { isCollapsed: false, toString: () => "   " },
        fakeAnchor,
      ),
    ).toBe(false);
  });

  it("ignores custom link menu when active selection overlaps the right-clicked link", () => {
    const overlappingSelection: SelectionLike = {
      isCollapsed: false,
      toString: () => "selected link text",
      containsNode: vi.fn().mockReturnValue(true),
    };
    expect(shouldIgnoreLinkContextMenuForSelection(overlappingSelection, fakeAnchor)).toBe(true);
    expect(overlappingSelection.containsNode).toHaveBeenCalledWith(fakeAnchor, true);
  });

  it("still shows custom link menu when active selection is elsewhere and does not overlap the link", () => {
    const distantSelection: SelectionLike = {
      isCollapsed: false,
      toString: () => "some other paragraph",
      containsNode: vi.fn().mockReturnValue(false),
    };
    expect(shouldIgnoreLinkContextMenuForSelection(distantSelection, fakeAnchor)).toBe(false);
    expect(distantSelection.containsNode).toHaveBeenCalledWith(fakeAnchor, true);
  });
});

describe("handleExternalLinkContextMenu & handleLinkContextMenu", () => {
  it("prevents default and opens menu for eligible external links when no overlapping selection exists", () => {
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const onLinkContextMenu = vi.fn();
    const onOpenInAppBrowser = vi.fn();
    const onOpenInAppBrowserNewTab = vi.fn();
    const onOpenExternalUrl = vi.fn();

    const res = handleExternalLinkContextMenu(
      { clientX: 320, clientY: 240, preventDefault, stopPropagation },
      {
        href: "https://example.com/docs",
        linkText: "Docs",
        selection: null,
        onLinkContextMenu,
        onOpenInAppBrowser,
        onOpenInAppBrowserNewTab,
        onOpenExternalUrl,
      },
    );

    expect(res).toEqual({ handled: true, url: "https://example.com/docs" });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(onLinkContextMenu).toHaveBeenCalledWith({
      url: "https://example.com/docs",
      x: 320,
      y: 240,
      linkText: "Docs",
      onOpenInAppBrowser,
      onOpenInAppBrowserNewTab,
      onOpenExternalUrl,
    });
  });

  it("handleLinkContextMenu intercepts both web and local file:// links while respecting text selection", () => {
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const onLinkContextMenu = vi.fn();

    const localRes = handleLinkContextMenu(
      { clientX: 410, clientY: 310, preventDefault, stopPropagation },
      {
        href: "file:///Users/dev/reports/summary.html#top",
        linkText: "summary.html",
        selection: null,
        onLinkContextMenu,
      },
    );
    expect(localRes.handled).toBe(true);
    expect(localRes.target).toMatchObject({
      kind: "local",
      localSubtype: "html",
      filePath: "/Users/dev/reports/summary.html",
    });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);

    // Selected text overlapping a file:// link preserves default selection behavior
    preventDefault.mockClear();
    stopPropagation.mockClear();
    onLinkContextMenu.mockClear();
    const selectedRes = handleLinkContextMenu(
      {
        clientX: 410,
        clientY: 310,
        currentTarget: {} as Node,
        preventDefault,
        stopPropagation,
      },
      {
        href: "file:///Users/dev/reports/summary.html",
        selection: {
          isCollapsed: false,
          toString: () => "summary.html",
          containsNode: () => true,
        },
        onLinkContextMenu,
      },
    );
    expect(selectedRes).toEqual({ handled: false, url: null, target: null });
    expect(preventDefault).not.toHaveBeenCalled();
    expect(onLinkContextMenu).not.toHaveBeenCalled();
  });

  it("does NOT prevent default for anchor, mailto, or unsafe schemes in handleLinkContextMenu", () => {
    for (const href of ["#heading-1", "mailto:test@example.com", "javascript:void(0)"]) {
      const preventDefault = vi.fn();
      const onLinkContextMenu = vi.fn();
      const res = handleLinkContextMenu(
        { clientX: 100, clientY: 100, preventDefault },
        { href, selection: null, onLinkContextMenu },
      );
      expect(res.handled, `expected unhandled for ${href}`).toBe(false);
      expect(preventDefault).not.toHaveBeenCalled();
      expect(onLinkContextMenu).not.toHaveBeenCalled();
    }
  });

  it("keeps standard left-click behavior unchanged for external links", () => {
    const preventDefault = vi.fn();
    const onOpenUrl = vi.fn();
    const res = handleMarkdownLinkClick(
      { preventDefault },
      { href: "https://example.com/guide", onOpenUrl },
    );
    expect(res).toEqual({ kind: "web", url: "https://example.com/guide" });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(onOpenUrl).toHaveBeenCalledWith("https://example.com/guide");
  });
});

describe("OS local path normalization with line/column suffix fallback", () => {
  it("strips :line and :line:col suffixes when literal file does not exist while preserving Windows drives", () => {
    const existing = new Set(["/Users/dev/src/App.tsx", "/Users/dev/literal:10.txt"]);
    const existsSyncImpl = (p: string) => existing.has(p);

    expect(
      resolveExistingPathWithLineSuffixFallback(
        normalizePathForOsShell("file:///Users/dev/src/App.tsx:128:4", "darwin"),
        { existsSyncImpl },
      ),
    ).toBe("/Users/dev/src/App.tsx");

    expect(
      resolveExistingPathWithLineSuffixFallback("/Users/dev/literal:10.txt", { existsSyncImpl }),
    ).toBe("/Users/dev/literal:10.txt");

    expect(
      resolveExistingPathWithLineSuffixFallback("C:\\Users\\dev\\src\\App.tsx:42", {
        existsSyncImpl: () => false,
      }),
    ).toBe("C:\\Users\\dev\\src\\App.tsx");
  });
});

describe("computeLinkContextMenuPosition", () => {
  it("places menu at cursor when there is ample space", () => {
    expect(
      computeLinkContextMenuPosition({
        x: 200,
        y: 180,
        menuWidth: 250,
        menuHeight: 180,
        viewportWidth: 1440,
        viewportHeight: 900,
      }),
    ).toEqual({ left: 200, top: 180 });
  });

  it("flips menu left and upward near bottom-right viewport edges", () => {
    expect(
      computeLinkContextMenuPosition({
        x: 1400,
        y: 860,
        menuWidth: 250,
        menuHeight: 180,
        viewportWidth: 1440,
        viewportHeight: 900,
      }),
    ).toEqual({ left: 1150, top: 680 });
  });

  it("flips menu left before safeRightBound so it never overlaps native WebContentsView", () => {
    expect(
      computeLinkContextMenuPosition({
        x: 760,
        y: 300,
        menuWidth: 250,
        menuHeight: 180,
        viewportWidth: 1440,
        viewportHeight: 900,
        safeRightBound: 812,
      }),
    ).toEqual({ left: 510, top: 300 });
  });
});

describe("LinkContextMenuPopup & local/web item builders", () => {
  it("builds all 4 localized web menu actions in ja and en without Japanese leakage in en", () => {
    const jaItems = buildLinkContextMenuItems("ja");
    expect(jaItems.map((i) => i.id)).toEqual([
      "open-in-app",
      "open-in-new-tab",
      "open-external",
      "copy-url",
    ]);

    const enItems = buildLinkContextMenuItems("en");
    expect(enItems.map((i) => i.id)).toEqual([
      "open-in-app",
      "open-in-new-tab",
      "open-external",
      "copy-url",
    ]);
    for (const item of enItems) {
      expect(JAPANESE_CHAR_RE.test(item.label), `unexpected Japanese in ${item.label}`).toBe(false);
    }
    expect(JAPANESE_CHAR_RE.test(t("en", "linkMenu.ariaLabel"))).toBe(false);
    expect(JAPANESE_CHAR_RE.test(t("en", "linkMenu.copiedToast"))).toBe(false);
    expect(JAPANESE_CHAR_RE.test(t("en", "linkMenu.copiedPathToast"))).toBe(false);
  });

  it("builds tailored local file actions for HTML, Markdown, Code, and binary files across platforms", () => {
    const htmlTarget = resolveLinkContextMenuTarget("file:///Users/dev/report.html")!;
    const htmlItems = buildLinkContextMenuItems("ja", {
      target: htmlTarget,
      platform: "darwin",
    });
    expect(htmlItems.map((i) => i.id)).toEqual([
      "open-in-app",
      "open-in-new-tab",
      "open-in-default-app",
      "reveal-in-finder",
      "copy-path",
    ]);

    const mdTarget = resolveLinkContextMenuTarget("file:///Users/dev/README.md")!;
    const mdItems = buildLinkContextMenuItems("ja", {
      target: mdTarget,
      canOpenMarkdownViewer: true,
      platform: "darwin",
    });
    expect(mdItems.map((i) => i.id)).toEqual([
      "open-in-markdown-viewer",
      "open-in-default-app",
      "reveal-in-finder",
      "copy-path",
    ]);

    const codeTarget = resolveLinkContextMenuTarget("file:///Users/dev/src/App.tsx#L10-L20")!;
    const codeItemsEnWin = buildLinkContextMenuItems("en", {
      target: codeTarget,
      canOpenCodeViewer: true,
      platform: "win32",
    });
    expect(codeItemsEnWin.map((i) => i.id)).toEqual([
      "open-in-code-viewer",
      "open-in-default-app",
      "reveal-in-finder",
      "copy-path",
    ]);
    expect(codeItemsEnWin.find((i) => i.id === "reveal-in-finder")?.label).toBe("Show in Explorer");
    for (const item of codeItemsEnWin) {
      expect(JAPANESE_CHAR_RE.test(item.label)).toBe(false);
    }

    const binTarget = resolveLinkContextMenuTarget("file:///Users/dev/archive.zip")!;
    const binItemsLinux = buildLinkContextMenuItems("ja", {
      target: binTarget,
      platform: "linux",
    });
    expect(binItemsLinux.map((i) => i.id)).toEqual([
      "open-in-default-app",
      "reveal-in-finder",
      "copy-path",
    ]);
    expect(binItemsLinux.find((i) => i.id === "reveal-in-finder")?.label).toBe("フォルダで表示");
  });

  it("renders LinkContextMenuPopup for both web URLs and local file:// paths with accessible roles", () => {
    const webUrl = "https://github.com/goto-t-yuta/conductor/pull/42";
    const jaWebHtml = renderToStaticMarkup(
      <LinkContextMenuPopup
        url={webUrl}
        x={240}
        y={200}
        locale="ja"
        onSelectAction={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(jaWebHtml).toContain('role="menu"');
    expect(jaWebHtml).toContain('data-testid="link-context-menu"');
    expect(jaWebHtml).toContain(`data-link-url="${webUrl}"`);
    expect(jaWebHtml).toContain('data-link-kind="web"');
    expect(jaWebHtml).toContain('data-testid="link-context-menu-open-in-app"');
    expect(jaWebHtml).toContain('data-testid="link-context-menu-open-in-new-tab"');
    expect(jaWebHtml).toContain('data-testid="link-context-menu-open-external"');
    expect(jaWebHtml).toContain('data-testid="link-context-menu-copy-url"');

    const localTarget = resolveLinkContextMenuTarget(
      "file:///Users/dev/Application%20Support/report.html",
    )!;
    const jaLocalHtml = renderToStaticMarkup(
      <LinkContextMenuPopup
        url={localTarget.kind === "local" ? (localTarget.fileUrl ?? localTarget.filePath) : ""}
        target={localTarget}
        x={240}
        y={200}
        locale="ja"
        platform="darwin"
        onSelectAction={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(jaLocalHtml).toContain('data-link-kind="local"');
    expect(jaLocalHtml).toContain('data-link-path="/Users/dev/Application Support/report.html"');
    expect(jaLocalHtml).toContain("/Users/dev/Application Support/report.html");
    expect(jaLocalHtml).toContain('data-testid="link-context-menu-open-in-app"');
    expect(jaLocalHtml).toContain('data-testid="link-context-menu-open-default-app"');
    expect(jaLocalHtml).toContain('data-testid="link-context-menu-reveal-in-finder"');
    expect(jaLocalHtml).toContain('data-testid="link-context-menu-copy-path"');
  });

  it("renders external and spaced local file:// links cleanly inside LinkContextMenuProvider across MarkdownView, TaskEventCard, and TaskInspectorModal", () => {
    const sampleTask: AgentTask = {
      id: "task-link-1",
      taskNumber: 7,
      title: "Verify external & local link context menu",
      summary: "Summary text",
      projectId: "proj-1",
      projectName: "conductor",
      projectPath: "/Users/dev/conductor",
      status: "needs_review",
      provider: "agy",
      currentStep: null,
      workerThreadId: null,
      activeTurnId: null,
      previewURL: "file:///Users/dev/conductor/dist/report.html",
      prUrl: "https://github.com/goto-t-yuta/conductor/pull/99",
      latestOutput:
        "確認用リンク: [Conductor Repo](https://github.com/goto-t-yuta/conductor) / [LinkContextMenu.tsx](file:///Users/dev/Library/Application Support/Conductor/src/LinkContextMenu.tsx#L20-L40)",
      activities: [],
      createdAt: "2026-12-02T00:00:00.000Z",
      updatedAt: "2026-12-02T00:05:00.000Z",
    };

    const taskMsg: ChatMessage = {
      id: "msg-link-1",
      role: "taskEvent",
      relatedTaskId: sampleTask.id,
      text: sampleTask.latestOutput,
      attachments: [],
      toolChips: [],
      isStreaming: false,
      createdAt: "2026-12-02T00:05:00.000Z",
    };

    const html = renderToStaticMarkup(
      <LinkContextMenuProvider
        locale="ja"
        onOpenInAppBrowser={vi.fn()}
        onOpenInAppBrowserNewTab={vi.fn()}
        onOpenExternalUrl={vi.fn()}
        onOpenMarkdownFile={vi.fn()}
        onOpenCodeFile={vi.fn()}
        onRevealInFinder={vi.fn()}
      >
        <MarkdownView
          content="[公式ドキュメント](https://example.com/docs)"
          locale="ja"
          onOpenUrl={vi.fn()}
          onOpenUrlNewTab={vi.fn()}
        />
        <TaskEventCard
          message={taskMsg}
          tasks={[sampleTask]}
          locale="ja"
          onOpenUrl={vi.fn()}
          onOpenUrlNewTab={vi.fn()}
          onOpenMarkdownFile={vi.fn()}
          onOpenTask={vi.fn()}
        />
        <TaskInspectorModal
          task={sampleTask}
          projectColorHex="#6366F1"
          locale="ja"
          onClose={vi.fn()}
          onUpdateStatus={vi.fn()}
          onOpenPreviewUrl={vi.fn()}
          onOpenPreviewUrlNewTab={vi.fn()}
          onMentionInChat={vi.fn()}
          onStopWorker={vi.fn()}
        />
      </LinkContextMenuProvider>,
    );

    expect(html).toContain('href="https://example.com/docs"');
    expect(html).toContain('href="https://github.com/goto-t-yuta/conductor"');
    expect(html).toContain(
      'href="file:///Users/dev/Library/Application%20Support/Conductor/src/LinkContextMenu.tsx#L20-L40"',
    );
    expect(html).toContain('data-testid="inspector-pr-url-btn"');
    expect(html).toContain('data-testid="inspector-preview-url-btn"');
  });
});

describe("In-App Chromium Browser local file:// Reveal in Finder (toolbar & WebContentsView menu)", () => {
  const baseTab: BrowserTab = {
    id: "bt-1",
    title: "Report",
    url: "file:///Users/dev/Application%20Support/pv-report.html#summary",
    projectId: null,
    isLoading: false,
    canGoBack: false,
    canGoForward: false,
    consoleErrorCount: 0,
    networkErrorCount: 0,
  };

  it("shows Reveal in Finder button in InAppBrowserPane toolbar ONLY for file:// pages and hides it for http/https/empty tabs", () => {
    const localHtml = renderToStaticMarkup(
      <InAppBrowserPane
        activeTab={baseTab}
        isPickingElement={false}
        hideNativeView={false}
        locale="ja"
        platform="darwin"
        onNavigate={vi.fn()}
        onBack={vi.fn()}
        onForward={vi.fn()}
        onReload={vi.fn()}
        onToggleDevTools={vi.fn()}
        onTogglePicker={vi.fn()}
        onCaptureScreenshot={vi.fn()}
        onAttachErrors={vi.fn()}
        onOpenExternal={vi.fn()}
        onRevealInFinder={vi.fn()}
      />,
    );
    expect(localHtml).toContain('data-testid="browser-reveal-in-finder-btn"');
    expect(localHtml).toContain('data-local-path="/Users/dev/Application Support/pv-report.html"');
    expect(localHtml).toContain(`title="${t("ja", "browser.revealInFinder")}"`);

    for (const nonLocalUrl of ["https://github.com/goto-t-yuta/conductor", "http://localhost:5173", ""]) {
      const webHtml = renderToStaticMarkup(
        <InAppBrowserPane
          activeTab={{ ...baseTab, url: nonLocalUrl }}
          isPickingElement={false}
          hideNativeView={false}
          locale="ja"
          platform="darwin"
          onNavigate={vi.fn()}
          onBack={vi.fn()}
          onForward={vi.fn()}
          onReload={vi.fn()}
          onToggleDevTools={vi.fn()}
          onTogglePicker={vi.fn()}
          onCaptureScreenshot={vi.fn()}
          onAttachErrors={vi.fn()}
          onOpenExternal={vi.fn()}
          onRevealInFinder={vi.fn()}
        />,
      );
      expect(webHtml).not.toContain('data-testid="browser-reveal-in-finder-btn"');
    }
  });

  it("builds WebContentsView page context menu with Reveal in Finder ONLY on file:// pages and omits it on http/https pages", () => {
    expect(
      extractNormalizedLocalPathFromBrowserUrl("https://example.com/report.html", {
        platform: "darwin",
      }),
    ).toBeNull();

    const { actions: filePageActions, spies: filePageSpies } = makeNoopBrowserMenuActions();
    const filePageMenu = buildBrowserViewContextMenuTemplate(
      {
        x: 120,
        y: 160,
        pageURL: "file:///Users/dev/worktrees/task-1/report.html#chart",
        locale: "ja",
        platform: "darwin",
        resolvePathFallback: (u) =>
          u.replace("/worktrees/task-1/", "/main-repo/"),
      },
      filePageActions,
    );

    const fileMenuIds = filePageMenu.map((item) => item.id).filter(Boolean);
    expect(fileMenuIds).toContain("page-reveal-in-finder");
    expect(fileMenuIds).toContain("page-open-default-app");
    expect(fileMenuIds).toContain("page-copy-path");

    const revealItem = filePageMenu.find((item) => item.id === "page-reveal-in-finder");
    revealItem?.click?.({} as never, undefined, {} as never);
    expect(filePageSpies.onRevealInFinder).toHaveBeenCalledWith(
      "/Users/dev/main-repo/report.html",
    );

    // On an https:// page, local-file actions are completely absent
    const { actions: webPageActions } = makeNoopBrowserMenuActions();
    const webPageMenu = buildBrowserViewContextMenuTemplate(
      {
        x: 120,
        y: 160,
        pageURL: "https://example.com/dashboard",
        locale: "en",
        platform: "darwin",
      },
      webPageActions,
    );
    const webMenuIds = webPageMenu.map((item) => item.id).filter(Boolean);
    expect(webMenuIds).not.toContain("page-reveal-in-finder");
    expect(webMenuIds).not.toContain("page-open-default-app");
    expect(webMenuIds).not.toContain("page-copy-path");
    for (const item of webPageMenu) {
      if (item.label) {
        expect(JAPANESE_CHAR_RE.test(item.label)).toBe(false);
      }
    }

    // Preserves Copy when text is selected and link actions when right-clicking a link inside the page
    const { actions: linkAndSelActions, spies: linkAndSelSpies } = makeNoopBrowserMenuActions();
    const linkMenu = buildBrowserViewContextMenuTemplate(
      {
        x: 50,
        y: 60,
        pageURL: "file:///Users/dev/index.html",
        linkURL: "file:///Users/dev/detail.html",
        selectionText: "detail",
        locale: "ja",
        platform: "darwin",
      },
      linkAndSelActions,
    );
    const linkMenuIds = linkMenu.map((item) => item.id).filter(Boolean);
    expect(linkMenuIds).toContain("link-open-new-tab");
    expect(linkMenuIds).toContain("link-reveal-in-finder");
    expect(linkMenuIds).toContain("selection-copy");

    linkMenu.find((i) => i.id === "link-reveal-in-finder")?.click?.({} as never, undefined, {} as never);
    expect(linkAndSelSpies.onRevealInFinder).toHaveBeenCalledWith("/Users/dev/detail.html");
  });
});
