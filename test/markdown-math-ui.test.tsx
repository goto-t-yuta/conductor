import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AgentTask, AppSnapshot, ChatMessage, Project } from "../src/shared/types.js";
import { hasMarkdownMath, MarkdownView } from "../src/renderer/components/MarkdownView.js";
import { UnifiedChat } from "../src/renderer/components/UnifiedChat.js";

const SAMPLE_PROJECTS: Project[] = [
  {
    id: "proj-1",
    name: "conductor",
    path: "/Users/dev/conductor",
    colorHex: "#6366F1",
    gitBranch: "main",
    addedAt: "2026-11-20T00:00:00.000Z",
  },
];

const SAMPLE_TASKS: AgentTask[] = [
  {
    id: "task-6",
    taskNumber: 6,
    title: "Add KaTeX support",
    summary: "",
    projectId: "proj-1",
    projectName: "conductor",
    projectPath: "/Users/dev/conductor",
    status: "running",
    currentStep: null,
    workerThreadId: null,
    activeTurnId: null,
    previewURL: null,
    latestOutput: "",
    activities: [],
    createdAt: "2026-11-25T00:00:00.000Z",
    updatedAt: "2026-11-25T00:00:00.000Z",
  },
];

function renderChat(messages: ChatMessage[]): string {
  const snapshot: AppSnapshot = {
    projects: SAMPLE_PROJECTS,
    scanRoots: [],
    tasks: SAMPLE_TASKS,
    messages,
    activeChatSessionId: "sess-math",
    chatSessions: [
      {
        id: "sess-math",
        title: "Math Chat",
        preview: "",
        messageCount: messages.length,
        createdAt: "2026-11-26T00:00:00.000Z",
        updatedAt: "2026-11-26T00:00:00.000Z",
      },
    ],
    browserTabs: [],
    activeBrowserTabId: null,
    isPickingElement: false,
    showTaskSidebar: true,
    showBrowserPane: false,
    isConnected: true,
    connectionStatus: "Codex 利用可能",
    activeResponderCount: 0,
    providers: {
      codex: { id: "codex", label: "Codex", available: true, detail: "ok", models: [] },
      agy: { id: "agy", label: "AGY", available: false, detail: "", models: [] },
      claude: { id: "claude", label: "Claude", available: false, detail: "", models: [] },
    },
    chatProvider: "codex",
    workerProvider: "codex",
    models: [],
    chatModel: null,
    chatEffort: null,
    workerModel: null,
    workerEffort: null,
    defaultIntegrationMode: "feature-branch",
    autoLandOnComplete: true,
    preferredLanguage: "ja",
    lastErrorBanner: null,
  };

  return renderToStaticMarkup(
    <UnifiedChat
      snapshot={snapshot}
      composerText=""
      attachments={[]}
      onComposerTextChange={vi.fn()}
      onRemoveAttachment={vi.fn()}
      onAddAttachment={vi.fn()}
      onSend={vi.fn()}
      onStopMessage={vi.fn()}
      onStopAll={vi.fn()}
      onNewChat={vi.fn()}
      onSelectChatSession={vi.fn()}
      onDeleteChatSession={vi.fn()}
      onToggleSidebar={vi.fn()}
      onToggleBrowser={vi.fn()}
      onAddProject={vi.fn()}
      onOpenUrl={vi.fn()}
      onOpenMarkdownFile={vi.fn()}
      onOpenImageAttachment={vi.fn()}
      onOpenTask={vi.fn()}
      onPickLocalImages={vi.fn()}
      onPasteImage={vi.fn()}
      onReconnect={vi.fn()}
      onDismissError={vi.fn()}
      onSetChatProvider={vi.fn()}
      onSetWorkerProvider={vi.fn()}
      onSetChatModel={vi.fn()}
      onSetWorkerModel={vi.fn()}
    />,
  );
}

describe("MarkdownView LaTeX math (remarkConductorMath + rehype-katex)", () => {
  const socMarkdown = fs.readFileSync(path.resolve(__dirname, "fixtures/soc-math.md"), "utf8");
  const renderMath = (content: string) => renderToStaticMarkup(
    <MarkdownView content={content} onOpenUrl={vi.fn()} />,
  );
  const countMath = (html: string) => (html.match(/class="katex"/g) ?? []).length;

  it("detects backslash math before CommonMark consumes its delimiters", () => {
    expect(hasMarkdownMath(String.raw`前\(x\)後`)).toBe(true);
    expect(hasMarkdownMath(String.raw`\[x\]`)).toBe(true);
  });

  it("renders the reported Japanese SOC formulas, including strong text and table cells", () => {
    for (const variant of ["chat", "user", "document"] as const) {
      const html = renderToStaticMarkup(<MarkdownView content={socMarkdown} variant={variant} onOpenUrl={vi.fn()} />);
      expect(countMath(html)).toBe(6);
      expect((html.match(/class="katex-display"/g) ?? []).length).toBe(2);
      expect(html).toMatch(/<strong><span class="katex"/);
      expect(html).toMatch(/<td><span class="katex"/);
      expect(html).toContain("翌朝の通常FCR予約");
      expect(html).toContain("SOC_{24時}+不足量\\ge E_{\\mathrm{reserve}}");
      expect(html).not.toContain("katex-error");
    }
  });

  it.each([
    "$100 と $200", "US$100–US$200", "$1,200.50 / $2,400", "10$ と 20$",
    String.raw`\$100 と \$200`, "$ 100 と $ 200",
  ])("keeps ordinary currency literal: %s", (content) => {
    const html = renderMath(content);
    expect(countMath(html)).toBe(0);
    expect(html).toContain(content.replace(/\\\$/g, "$"));
  });

  it("keeps currency and Markdown structure next to valid dollar math", () => {
    const html = renderMath("価格 $100 と **$200**。式 $x^2$、$2$ と $2x + 1$。");
    expect(countMath(html)).toBe(3);
    expect(html).toContain("価格 $100 と <strong>$200</strong>");
    for (const prefix of ["$100、式", "$100の料金、式", "US$1,000（税込）、式"]) {
      const rendered = renderMath(`${prefix}$x$です。`);
      expect(countMath(rendered)).toBe(1);
      expect(rendered).toContain(prefix);
      expect(rendered).toContain('encoding="application/x-tex">x</annotation>');
    }
  });

  it.each([
    String.raw`\(x\)`, String.raw`\[x\]`, "$x$", "$$x$$", "$$\nx\n$$", "```math\nx\n```",
  ])("renders each supported delimiter separately: %s", (content) => {
    expect(countMath(renderMath(content))).toBe(1);
  });

  it("uses display mode for brackets and dollar blocks and retains upstream inline dollar behavior", () => {
    for (const content of [String.raw`\[x\]`, "$$\nx\n$$", "```math\nx\n```"] ) {
      expect(renderMath(content)).toContain('class="katex-display"');
    }
    for (const content of [String.raw`\(x\)`, "$x$", "$$x$$"] ) {
      expect(renderMath(content)).not.toContain('class="katex-display"');
    }
  });

  it.each([
    String.raw`\(x\)`, String.raw`\[x\]`, "$x$", "$$x$$",
  ])("does not parse math inside code or link destinations: %s", (formula) => {
    for (const content of [
      `\`${formula}\``, `\`\` ${formula} \`\``, `\`\`\`text\n${formula}\n\`\`\``,
      `~~~text\n${formula}\n~~~`, `    ${formula}`, `\`\`\`text\n${formula}`,
      `[link](https://example.com/${formula.replace(/ /g, "")})`,
    ]) {
      expect(countMath(renderMath(content))).toBe(0);
    }
  });

  it("preserves escaped delimiters, LaTeX line breaks and nested Markdown containers", () => {
    expect(countMath(renderMath(String.raw`\\(x\\) \\[x\\]`))).toBe(0);
    const html = renderMath(String.raw`> **前\(a_1 + b_2\)後**

- \[\begin{aligned}x&=1\\y&=2\end{aligned}\]

| 値 |
|---|
| \(\lvert x\rvert\) |`);
    expect(countMath(html)).toBe(3);
    expect(html).not.toContain("katex-error");
  });

  it.each(["\n", "\r\n", "\r"])("supports multiline math inside quotes and lists (%j)", (eol) => {
    for (const lines of [
      ["> \\[", "> x = 1", "> \\]"],
      ["- \\[", "  x = 1", "  \\]"],
    ]) {
      const html = renderMath(lines.join(eol));
      expect(countMath(html)).toBe(1);
      expect(html).toContain('encoding="application/x-tex">x = 1</annotation>');
      expect(html).not.toContain("katex-error");
    }
  });

  it("preserves HTML sanitization and math content with backslash delimiters", () => {
    const html = renderMath(String.raw`<b>条件</b> \(a < b\) と \(\text{日本語}\)

\(\href{javascript:alert(1)}{click}\)

<img src="https://example.com/x.png" onerror="alert(1)">
<script>alert(1)</script>`);
    expect(html).toContain("a &lt; b");
    expect(html).toContain("日本語");
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("<script>");
  });

  it("does not let incomplete math consume later paragraphs, code or complete expressions", () => {
    const html = renderMath(String.raw`\(incomplete

**後続** \(y\)

\[
unfinished

~~~text
\(code\)
~~~

\[z\]`);
    expect(countMath(html)).toBe(2);
    expect(html).toContain("<strong>後続</strong>");
    expect(html).toContain(String.raw`\(code\)`);
    expect(renderMath(String.raw`\(未完 \(x\)`)).toContain('class="katex"');
    expect(countMath(renderMath(String.raw`\(unfinished ` + "`code \\)`"))).toBe(0);
    expect(countMath(renderMath(String.raw`\(unfinished [link](https://example.com/\))`))).toBe(0);
    expect(countMath(renderMath(String.raw`\([a,b]\)`))).toBe(1);
  });

  it("safely renders streaming prefixes, then the complete and JSON-restored chat", () => {
    const content = String.raw`前 **\(SOC_{24時}+不足量\ge E_{\mathrm{reserve}}\)** 後`;
    for (let length = 0; length < content.indexOf(String.raw`\)`) + 2; length++) {
      expect(countMath(renderMath(content.slice(0, length)))).toBe(0);
    }
    const message: ChatMessage = {
      id: "soc", role: "assistant", text: socMarkdown, attachments: [], toolChips: [],
      isStreaming: true, createdAt: "2026-12-07T06:43:49.984Z",
    };
    for (const stored of [message, { ...message, isStreaming: false }, JSON.parse(JSON.stringify({ ...message, isStreaming: false }))]) {
      expect(countMath(renderChat([stored]))).toBe(6);
    }
    expect(renderMath(String.raw`未完了 \(x_`)).toContain(String.raw`\(x_`);
    expect(renderMath(String.raw`未完了 \[
x_`)).toContain(String.raw`\[`);
  });

  it("renders inline and display math across chat, document, and user variants including angle brackets", () => {
    const md = [
      "インライン数式 $x$ とエネルギー式 $E = mc^2$、さらに不等式 $a < b \\le c$ を確認します。",
      "",
      "$$dx_t = \\mu dt + \\sigma dW_t$$",
      "",
      "$$",
      "dx_t = \\mu x_t \\, dt + \\sigma x_t \\, dW_t",
      "$$",
      "",
      "```math",
      "\\int_{-\\infty}^{\\infty} e^{-x^2} \\, dx = \\sqrt{\\pi}",
      "```",
    ].join("\n");

    for (const variant of ["chat", "document", "user"] as const) {
      const html = renderToStaticMarkup(
        <MarkdownView content={md} variant={variant} onOpenUrl={vi.fn()} />,
      );

      // KaTeX wrappers and MathML annotations are emitted
      expect(html).toContain('class="katex"');
      expect(html).toContain('class="katex-display"');
      expect(html).toContain('class="katex-html"');
      expect(html).toContain("<math");
      expect(html).toContain('encoding="application/x-tex"');

      // Angle brackets inside math are preserved through rehype-raw + rehype-sanitize
      expect(html).toContain("a &lt; b \\le c");

      // Single-line $$...$$, block math, and ```math fences render via KaTeX rather than CodeBlock
      expect(html).toContain("dx_t = \\mu dt + \\sigma dW_t");
      expect(html).toContain("dx_t = \\mu x_t \\, dt + \\sigma x_t \\, dW_t");
      expect(html).toContain("\\int_{-\\infty}^{\\infty} e^{-x^2} \\, dx = \\sqrt{\\pi}");
      expect(html).not.toContain(">Copy<");
      expect(html).not.toContain("language-math");
    }
  });

  it("does not interfere with inline code, fenced code blocks, file links, or mentions", () => {
    const md = [
      "コード `$x + y$` と `$$dx_t = \\mu dt$$` はそのまま表示しつつ、数式 $f(x) = x^2$ は変換します。",
      "",
      "リンク: [設計書](file:///Users/dev/conductor/docs/spec.md) / [公式](https://example.com) / @T6",
      "",
      "```ts",
      "const price = `$x`;",
      "const block = `$$dx_t = a dt$$`;",
      "```",
    ].join("\n");

    const html = renderToStaticMarkup(
      <MarkdownView
        content={md}
        variant="chat"
        onOpenUrl={vi.fn()}
        onOpenMarkdownFile={vi.fn()}
        mentionContext={{
          projects: SAMPLE_PROJECTS,
          tasks: SAMPLE_TASKS,
          onOpenTask: vi.fn(),
        }}
      />,
    );

    // Inline math is rendered with KaTeX
    expect(html).toContain('class="katex"');
    expect(html).toContain("f(x) = x^2");

    // Inline code and fenced code blocks remain untouched
    expect(html).toContain("<code>$x + y$</code>");
    expect(html).toContain("<code>$$dx_t = \\mu dt$$</code>");
    expect(html).toContain(">ts<");
    expect(html).toContain("const price = `$x`;");
    expect(html).toContain("const block = `$$dx_t = a dt$$`;");

    // File links, web links, and task mentions remain functional
    expect(html).toContain('href="file:///Users/dev/conductor/docs/spec.md"');
    expect(html).toContain('title="Markdown Viewer で開く"');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain(">@T6</button>");
  });

  it("renders math in UnifiedChat for both user and assistant messages", () => {
    const messages: ChatMessage[] = [
      {
        id: "msg-u",
        role: "user",
        text: "確率微分方程式 $dx_t = \\mu dt + \\sigma dW_t$ を解いてください。",
        attachments: [],
        toolChips: [],
        isStreaming: false,
        createdAt: "2026-11-26T01:00:00.000Z",
      },
      {
        id: "msg-a",
        role: "assistant",
        text: [
          "解は次の通りです：",
          "",
          "$$",
          "x_t = x_0 + \\mu t + \\sigma W_t",
          "$$",
        ].join("\n"),
        attachments: [],
        toolChips: [],
        isStreaming: false,
        createdAt: "2026-11-26T01:00:05.000Z",
      },
    ];

    const html = renderChat(messages);
    expect(html).toContain("dx_t = \\mu dt + \\sigma dW_t");
    expect(html).toContain("x_t = x_0 + \\mu t + \\sigma W_t");
    expect(html).toContain('class="katex"');
    expect(html).toContain('class="katex-display"');
  });

  it("handles invalid LaTeX gracefully and maintains XSS sanitization", () => {
    const md = [
      "不正構文: $\\definitelyUnknownMacro{1}$",
      "",
      "危険なリンク: $\\href{javascript:alert(1)}{click}$",
      "",
      "<script>window.__xss = true;</script>",
      '<img src="https://example.com/ok.png" onerror="alert(1)" alt="safe" />',
    ].join("\n");

    const html = renderToStaticMarkup(
      <MarkdownView content={md} variant="document" onOpenUrl={vi.fn()} />,
    );

    // Invalid LaTeX falls back cleanly without throwing
    expect(html).toContain("\\definitelyUnknownMacro");
    // KaTeX default trust:false blocks javascript: hrefs and rehype-sanitize blocks XSS
    expect(html).not.toContain('href="javascript:alert(1)"');
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("window.__xss");
    expect(html).not.toContain("onerror=");
  });

  it("imports KaTeX stylesheet and defines display-math overflow styles in index.css", () => {
    const cssPath = path.resolve(__dirname, "../src/renderer/index.css");
    const css = fs.readFileSync(cssPath, "utf8");

    expect(css).toContain('@import "katex/dist/katex.min.css";');
    expect(css).toContain(".conductor-markdown .katex-display");
    expect(css).toContain("overflow-x: auto");
  });
});
