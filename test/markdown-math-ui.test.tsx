import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AgentTask, AppSnapshot, ChatMessage, Project } from "../src/shared/types.js";
import { MarkdownView } from "../src/renderer/components/MarkdownView.js";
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
      rightPaneMode="browser"
      onToggleMarkdownViewer={vi.fn()}
      onAddProject={vi.fn()}
      onOpenUrl={vi.fn()}
      onOpenMarkdownFile={vi.fn()}
      onOpenImageAttachment={vi.fn()}
      onOpenTask={vi.fn()}
      onToggleElementPicker={vi.fn()}
      onCaptureScreenshot={vi.fn()}
      onAttachCurrentUrl={vi.fn()}
      onAttachConsoleErrors={vi.fn()}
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

describe("MarkdownView LaTeX math (remark-math + rehype-katex)", () => {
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
