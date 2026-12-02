import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  buildLinkContextMenuItems,
  computeLinkContextMenuPosition,
  handleExternalLinkContextMenu,
  LinkContextMenuPopup,
  LinkContextMenuProvider,
  resolveExternalLinkContextMenuUrl,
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
import type { AgentTask, ChatMessage } from "../src/shared/types.js";

const JAPANESE_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;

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

describe("handleExternalLinkContextMenu", () => {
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

  it("does NOT prevent default when text over the link is selected", () => {
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const onLinkContextMenu = vi.fn();
    const fakeNode = {} as Node;

    const res = handleExternalLinkContextMenu(
      { clientX: 320, clientY: 240, currentTarget: fakeNode, preventDefault, stopPropagation },
      {
        href: "https://example.com/docs",
        selection: {
          isCollapsed: false,
          toString: () => "Docs",
          containsNode: () => true,
        },
        onLinkContextMenu,
      },
    );

    expect(res).toEqual({ handled: false, url: null });
    expect(preventDefault).not.toHaveBeenCalled();
    expect(stopPropagation).not.toHaveBeenCalled();
    expect(onLinkContextMenu).not.toHaveBeenCalled();
  });

  it("does NOT prevent default for local .md, local .html, or anchor links", () => {
    for (const href of [
      "file:///Users/dev/README.md",
      "file:///Users/dev/report.html",
      "#heading-1",
      "mailto:test@example.com",
    ]) {
      const preventDefault = vi.fn();
      const onLinkContextMenu = vi.fn();
      const res = handleExternalLinkContextMenu(
        { clientX: 100, clientY: 100, preventDefault },
        { href, selection: null, onLinkContextMenu },
      );
      expect(res.handled, `expected unhandled for ${href}`).toBe(false);
      expect(preventDefault, `expected no preventDefault for ${href}`).not.toHaveBeenCalled();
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
    // Suppose the right-pane native browser starts at x=820 (safeRightBound=812)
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

describe("LinkContextMenuPopup & integration rendering", () => {
  it("builds all 4 localized menu actions in ja and en without Japanese leakage in en", () => {
    const jaItems = buildLinkContextMenuItems("ja");
    expect(jaItems.map((i) => i.id)).toEqual([
      "open-in-app",
      "open-in-new-tab",
      "open-external",
      "copy-url",
    ]);
    expect(jaItems.map((i) => i.label)).toEqual([
      t("ja", "linkMenu.openInAppBrowser"),
      t("ja", "linkMenu.openInNewTab"),
      t("ja", "linkMenu.openInDefaultBrowser"),
      t("ja", "linkMenu.copyUrl"),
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
  });

  it("renders LinkContextMenuPopup with all 4 menu items, URL header, and accessible roles", () => {
    const url = "https://github.com/goto-t-yuta/conductor/pull/42";
    const jaHtml = renderToStaticMarkup(
      <LinkContextMenuPopup
        url={url}
        x={240}
        y={200}
        locale="ja"
        onSelectAction={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(jaHtml).toContain('role="menu"');
    expect(jaHtml).toContain('data-testid="link-context-menu"');
    expect(jaHtml).toContain(`data-link-url="${url}"`);
    expect(jaHtml).toContain('data-testid="link-context-menu-open-in-app"');
    expect(jaHtml).toContain('data-testid="link-context-menu-open-in-new-tab"');
    expect(jaHtml).toContain('data-testid="link-context-menu-open-external"');
    expect(jaHtml).toContain('data-testid="link-context-menu-copy-url"');
    expect(jaHtml).toContain(t("ja", "linkMenu.openInAppBrowser"));
    expect(jaHtml).toContain(t("ja", "linkMenu.openInNewTab"));
    expect(jaHtml).toContain(t("ja", "linkMenu.openInDefaultBrowser"));
    expect(jaHtml).toContain(t("ja", "linkMenu.copyUrl"));

    const enHtml = renderToStaticMarkup(
      <LinkContextMenuPopup
        url={url}
        x={240}
        y={200}
        locale="en"
        onSelectAction={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(enHtml).toContain(t("en", "linkMenu.openInAppBrowser"));
    expect(enHtml).toContain(t("en", "linkMenu.openInNewTab"));
    expect(enHtml).toContain(t("en", "linkMenu.openInDefaultBrowser"));
    expect(enHtml).toContain(t("en", "linkMenu.copyUrl"));
    expect(JAPANESE_CHAR_RE.test(enHtml)).toBe(false);
  });

  it("renders external links cleanly inside LinkContextMenuProvider across MarkdownView, TaskEventCard, and TaskInspectorModal", () => {
    const sampleTask: AgentTask = {
      id: "task-link-1",
      taskNumber: 7,
      title: "Verify external link context menu",
      summary: "Summary text",
      projectId: "proj-1",
      projectName: "conductor",
      projectPath: "/Users/dev/conductor",
      status: "needs_review",
      provider: "agy",
      currentStep: null,
      workerThreadId: null,
      activeTurnId: null,
      previewURL: "http://localhost:5173/dashboard",
      prUrl: "https://github.com/goto-t-yuta/conductor/pull/99",
      latestOutput:
        "確認用リンク: [Conductor Repo](https://github.com/goto-t-yuta/conductor) / http://localhost:5173/dashboard",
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
    expect(html).toContain('href="http://localhost:5173/dashboard"');
    expect(html).toContain('data-testid="inspector-pr-url-btn"');
    expect(html).toContain('data-testid="inspector-preview-url-btn"');
  });
});
