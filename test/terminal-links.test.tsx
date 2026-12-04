import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { IBuffer, IBufferCell, IBufferLine, ILink } from "@xterm/xterm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TerminalPane } from "../src/renderer/components/TerminalPane.js";
import type { TerminalTab } from "../src/renderer/lib/right-pane-tabs.js";
import {
  createTerminalOscLinkHandler,
  createTerminalWebLinkProvider,
  extractTerminalWebUrls,
  handleTerminalLinkActivate,
  isSafeTerminalWebUrl,
  normalizeSafeTerminalWebUrl,
  openTerminalExternalUrl,
  type TerminalLinkBufferTerminalLike,
} from "../src/renderer/lib/terminal-links.js";

interface MockCellData {
  chars: string;
  width: number;
}

function makeWideAwareLineCells(text: string, cols: number): MockCellData[] {
  const cells: MockCellData[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    // Treat CJK / full-width characters as 2-cell wide like xterm.js
    const isWide =
      (code >= 0x3000 && code <= 0x9fff) ||
      (code >= 0xff00 && code <= 0xffef);
    if (isWide) {
      if (cells.length + 2 > cols) break;
      cells.push({ chars: ch, width: 2 });
      cells.push({ chars: "", width: 0 });
    } else {
      if (cells.length + 1 > cols) break;
      cells.push({ chars: ch, width: 1 });
    }
  }
  while (cells.length < cols) {
    cells.push({ chars: "", width: 1 });
  }
  return cells;
}

function createMockBufferLine(text: string, cols: number, isWrapped = false): IBufferLine {
  const cells = makeWideAwareLineCells(text, cols);
  return {
    isWrapped,
    length: cells.length,
    getCell(x: number, reusable?: IBufferCell): IBufferCell | undefined {
      const data = cells[x];
      if (!data) return undefined;
      if (reusable && "__set" in reusable) {
        (reusable as unknown as { __set: (d: MockCellData) => void }).__set(data);
        return reusable;
      }
      return {
        getChars: () => data.chars,
        getWidth: () => data.width,
      } as unknown as IBufferCell;
    },
    translateToString(trimRight?: boolean): string {
      const raw = cells
        .filter((c) => c.width > 0)
        .map((c) => (c.chars.length > 0 ? c.chars : " "))
        .join("");
      return trimRight ? raw.trimEnd() : raw;
    },
  };
}

function createMockTerminal(
  linesSpec: Array<{ text: string; isWrapped?: boolean }>,
  cols = 80,
  selectionRef: { hasSelection: boolean } = { hasSelection: false },
): TerminalLinkBufferTerminalLike {
  const lines = linesSpec.map((spec) => createMockBufferLine(spec.text, cols, Boolean(spec.isWrapped)));
  const buffer: IBuffer = {
    type: "normal",
    cursorY: 0,
    cursorX: 0,
    viewportY: 0,
    baseY: 0,
    length: lines.length,
    getLine: (y: number) => lines[y],
    getNullCell: () => {
      let current: MockCellData = { chars: "", width: 1 };
      return {
        __set(next: MockCellData) {
          current = next;
        },
        getChars: () => current.chars,
        getWidth: () => current.width,
      } as unknown as IBufferCell;
    },
  };

  return {
    cols,
    buffer: { active: buffer },
    hasSelection: () => selectionRef.hasSelection,
  };
}

function queryLinks(
  provider: ReturnType<typeof createTerminalWebLinkProvider>,
  bufferLineNumber: number,
): ILink[] {
  let resolved: ILink[] | undefined;
  provider.provideLinks(bufferLineNumber, (links) => {
    resolved = links;
  });
  return resolved ?? [];
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Terminal URL validation (normalizeSafeTerminalWebUrl / isSafeTerminalWebUrl)", () => {
  it("accepts safe http:// and https:// URLs including AWS SSO and localhost", () => {
    const validUrls = [
      "https://device.sso.ap-northeast-1.amazonaws.com/?user_code=ABCD-EFGH",
      "https://d-9067123456.awsapps.com/start/#/device?user_code=WXYZ-1234",
      "http://localhost:5173/",
      "http://127.0.0.1:8080/callback?code=123&state=abc",
      "http://[::1]:5179/preview#section",
      "https://example.com/docs/page_(v2)",
    ];
    for (const url of validUrls) {
      expect(isSafeTerminalWebUrl(url)).toBe(true);
      expect(normalizeSafeTerminalWebUrl(`  ${url}  `)).toBe(url);
    }
  });

  it("rejects non-http(s) and dangerous schemes or malformed URLs", () => {
    const invalidUrls = [
      "",
      "   ",
      null,
      undefined,
      "http://",
      "https://",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "vbscript:msgbox(1)",
      "mailto:user@example.com",
      "slack://channel?team=T1&id=C1",
    ];
    for (const url of invalidUrls) {
      expect(isSafeTerminalWebUrl(url)).toBe(false);
      expect(normalizeSafeTerminalWebUrl(url)).toBeNull();
    }
  });
});

describe("Terminal URL extraction (extractTerminalWebUrls)", () => {
  it("extracts AWS SSO, localhost, IPv4, and IPv6 URLs with exact offsets", () => {
    const line =
      "  Local:   http://localhost:5173/  SSO: https://device.sso.ap-northeast-1.amazonaws.com/?user_code=ABCD-EFGH  IPv6: http://[::1]:3000/api";
    const matches = extractTerminalWebUrls(line);
    expect(matches.map((m) => m.url)).toEqual([
      "http://localhost:5173/",
      "https://device.sso.ap-northeast-1.amazonaws.com/?user_code=ABCD-EFGH",
      "http://[::1]:3000/api",
    ]);
    for (const m of matches) {
      expect(line.slice(m.startIndex, m.endIndex)).toBe(m.url);
    }
  });

  it("trims trailing punctuation and unmatched delimiters while keeping balanced parentheses/brackets", () => {
    expect(extractTerminalWebUrls("Visit (https://example.com/docs).").map((m) => m.url)).toEqual([
      "https://example.com/docs",
    ]);
    expect(
      extractTerminalWebUrls('Open "https://example.com/a?x=1", or <https://example.com/b>!').map(
        (m) => m.url,
      ),
    ).toEqual(["https://example.com/a?x=1", "https://example.com/b"]);
    expect(
      extractTerminalWebUrls("curl 'https://api.example.com/v1/items';").map((m) => m.url),
    ).toEqual(["https://api.example.com/v1/items"]);
    expect(
      extractTerminalWebUrls("See (https://en.wikipedia.org/wiki/TypeScript_(language)).").map(
        (m) => m.url,
      ),
    ).toEqual(["https://en.wikipedia.org/wiki/TypeScript_(language)"]);
    expect(
      extractTerminalWebUrls("Endpoint [http://[::1]:8080/health], ok").map((m) => m.url),
    ).toEqual(["http://[::1]:8080/health"]);
  });

  it("stops cleanly before Japanese text and avoids ASCII-letter prefix false positives", () => {
    const jaLine =
      "ブラウザで https://d-9067123456.awsapps.com/start/#/device を開いて認証してください。";
    expect(extractTerminalWebUrls(jaLine).map((m) => m.url)).toEqual([
      "https://d-9067123456.awsapps.com/start/#/device",
    ]);

    const attachedJaLine = "URL:https://example.com/loginを開いてください。";
    expect(extractTerminalWebUrls(attachedJaLine).map((m) => m.url)).toEqual([
      "https://example.com/login",
    ]);

    expect(extractTerminalWebUrls("prefixhttp://example.com/nope")).toEqual([]);
    expect(extractTerminalWebUrls("javascript:alert(1) file:///tmp/test.html")).toEqual([]);
  });
});

describe("createTerminalWebLinkProvider (wrapped lines, wide chars, decorations, activation)", () => {
  it("detects a wrapped multi-line AWS SSO URL from any of its physical lines with hover decorations", () => {
    const cols = 40;
    const part1 = "Open: https://device.sso.ap-northeast-1.";
    const part2 = "amazonaws.com/?user_code=ABCD-EFGH&src=1";
    const part3 = "2345 done";
    const expectedUrl =
      "https://device.sso.ap-northeast-1.amazonaws.com/?user_code=ABCD-EFGH&src=12345";

    const onOpenExternalUrl = vi.fn();
    const onHoverLink = vi.fn();
    const onLeaveLink = vi.fn();
    const term = createMockTerminal(
      [
        { text: part1, isWrapped: false },
        { text: part2, isWrapped: true },
        { text: part3, isWrapped: true },
      ],
      cols,
    );

    const provider = createTerminalWebLinkProvider(term, {
      onOpenExternalUrl,
      onHoverLink,
      onLeaveLink,
    });

    for (const lineNum of [1, 2, 3]) {
      const links = queryLinks(provider, lineNum);
      expect(links).toHaveLength(1);
      expect(links[0]!.text).toBe(expectedUrl);
      expect(links[0]!.range).toEqual({
        start: { x: 7, y: 1 },
        end: { x: 4, y: 3 },
      });
      expect(links[0]!.decorations).toEqual({
        pointerCursor: true,
        underline: true,
      });
    }

    const link = queryLinks(provider, 1)[0]!;
    link.hover?.({} as MouseEvent, link.text);
    expect(onHoverLink).toHaveBeenCalledWith(expectedUrl);
    link.leave?.({} as MouseEvent, link.text);
    expect(onLeaveLink).toHaveBeenCalledTimes(1);

    const preventDefault = vi.fn();
    link.activate({ button: 0, preventDefault } as unknown as MouseEvent, link.text);
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(onOpenExternalUrl).toHaveBeenCalledWith(expectedUrl);
  });

  it("computes accurate 1-based cell ranges after wide (2-cell) Japanese characters", () => {
    // "認証: " -> 認(1-2), 証(3-4), :(5), space(6), then URL starts at col 7
    const lineText = "認証: http://localhost:5173";
    const term = createMockTerminal([{ text: lineText }], 80);
    const provider = createTerminalWebLinkProvider(term);

    const links = queryLinks(provider, 1);
    expect(links).toHaveLength(1);
    expect(links[0]!.text).toBe("http://localhost:5173");
    expect(links[0]!.range).toEqual({
      start: { x: 7, y: 1 },
      end: { x: 27, y: 1 },
    });
  });

  it("ignores non-primary clicks and clicks while text is selected", () => {
    const selectionState = { hasSelection: false };
    const onOpenExternalUrl = vi.fn();
    const term = createMockTerminal([{ text: "https://example.com/auth" }], 80, selectionState);
    const provider = createTerminalWebLinkProvider(term, { onOpenExternalUrl });
    const link = queryLinks(provider, 1)[0]!;

    // Right click should not open
    link.activate({ button: 2 } as MouseEvent, link.text);
    expect(onOpenExternalUrl).not.toHaveBeenCalled();

    // Middle click should not open
    link.activate({ button: 1 } as MouseEvent, link.text);
    expect(onOpenExternalUrl).not.toHaveBeenCalled();

    // Left click while text is selected (drag selection) should not open
    selectionState.hasSelection = true;
    link.activate({ button: 0 } as MouseEvent, link.text);
    expect(onOpenExternalUrl).not.toHaveBeenCalled();

    // Normal left click without selection opens safely
    selectionState.hasSelection = false;
    link.activate({ button: 0 } as MouseEvent, link.text);
    expect(onOpenExternalUrl).toHaveBeenCalledWith("https://example.com/auth");
  });
});

describe("OSC 8 link handler & external URL opening policy", () => {
  it("routes safe OSC 8 links through Conductor external URL policy and blocks unsafe schemes", () => {
    const onOpenExternalUrl = vi.fn();
    const onHoverLink = vi.fn();
    const onLeaveLink = vi.fn();
    let hasSelection = false;

    const handler = createTerminalOscLinkHandler(() => hasSelection, {
      onOpenExternalUrl,
      onHoverLink,
      onLeaveLink,
    });

    expect(handler.allowNonHttpProtocols).toBe(false);

    handler.hover?.({} as MouseEvent, "https://github.com/goto-t-yuta/conductor", {
      start: { x: 1, y: 1 },
      end: { x: 10, y: 1 },
    });
    expect(onHoverLink).toHaveBeenCalledWith("https://github.com/goto-t-yuta/conductor");

    handler.hover?.({} as MouseEvent, "javascript:alert(1)", {
      start: { x: 1, y: 1 },
      end: { x: 10, y: 1 },
    });
    expect(onHoverLink).toHaveBeenCalledTimes(1);

    handler.activate({ button: 0 } as MouseEvent, "file:///etc/passwd", {
      start: { x: 1, y: 1 },
      end: { x: 10, y: 1 },
    });
    expect(onOpenExternalUrl).not.toHaveBeenCalled();

    hasSelection = true;
    handler.activate({ button: 0 } as MouseEvent, "https://github.com/goto-t-yuta/conductor", {
      start: { x: 1, y: 1 },
      end: { x: 10, y: 1 },
    });
    expect(onOpenExternalUrl).not.toHaveBeenCalled();

    hasSelection = false;
    handler.activate({ button: 0 } as MouseEvent, "https://github.com/goto-t-yuta/conductor", {
      start: { x: 1, y: 1 },
      end: { x: 10, y: 1 },
    });
    expect(onOpenExternalUrl).toHaveBeenCalledWith("https://github.com/goto-t-yuta/conductor");

    handler.leave?.({} as MouseEvent, "https://github.com/goto-t-yuta/conductor", {
      start: { x: 1, y: 1 },
      end: { x: 10, y: 1 },
    });
    expect(onLeaveLink).toHaveBeenCalledTimes(1);
  });

  it("falls back to window.conductor.openExternalUrl when no custom handler is passed", () => {
    const openExternalUrl = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("window", {
      conductor: { openExternalUrl },
    });

    expect(
      handleTerminalLinkActivate(
        { button: 0 },
        "https://device.sso.ap-northeast-1.amazonaws.com/?user_code=TEST-1234",
      ),
    ).toBe(true);
    expect(openExternalUrl).toHaveBeenCalledWith(
      "https://device.sso.ap-northeast-1.amazonaws.com/?user_code=TEST-1234",
    );

    expect(openTerminalExternalUrl("javascript:alert(1)")).toBe(false);
    expect(openExternalUrl).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });
});

describe("TerminalPane SSR compatibility with external link props", () => {
  it("renders cleanly when onOpenExternalUrl and context-menu URL callbacks are provided", () => {
    const tab: TerminalTab = {
      id: "term-links-1",
      title: "zsh",
      cwd: "/Users/dev/project",
      shell: "/bin/zsh",
      shellName: "zsh",
      pid: 9999,
      backend: "node-pty",
      projectId: "proj-a",
      status: "running",
      exitCode: null,
      error: null,
      sequenceNumber: 1,
    };

    const html = renderToStaticMarkup(
      <TerminalPane
        tab={tab}
        isVisible={true}
        locale="ja"
        onOpenExternalUrl={vi.fn()}
        onOpenUrl={vi.fn()}
        onOpenUrlNewTab={vi.fn()}
      />,
    );

    expect(html).toContain('data-testid="terminal-pane"');
    expect(html).toContain('data-testid="terminal-xterm-host"');
    // Hover URL preview is only shown while actively hovering a link
    expect(html).not.toContain('data-testid="terminal-hovered-link-preview"');
  });
});
