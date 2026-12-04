import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { InboxModal } from "../src/renderer/components/InboxModal.js";
import { InboxItemCard } from "../src/renderer/components/inbox/InboxItemCard.js";
import { UnifiedChat } from "../src/renderer/components/UnifiedChat.js";
import { buildInboxItemChatAttachment } from "../src/shared/inbox.js";
import type { AgentTask, AppSnapshot, InboxItem, Project, ScheduledJob } from "../src/shared/types.js";

const JAPANESE_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;

const SAMPLE_PROJECTS: Project[] = [
  {
    id: "proj-api",
    name: "billing-api",
    path: "/workspace/billing-api",
    colorHex: "#3B82F6",
    gitBranch: "main",
    addedAt: "2026-12-01T00:00:00.000Z",
  },
];

const SAMPLE_TASKS: AgentTask[] = [
  {
    id: "task-12",
    taskNumber: 12,
    title: "Fix invoice webhook retry",
    summary: "Working on exponential backoff",
    projectId: "proj-api",
    projectName: "billing-api",
    projectPath: "/workspace/billing-api",
    status: "running",
    currentStep: "Running tests",
    workerThreadId: null,
    activeTurnId: null,
    previewURL: null,
    latestOutput: "",
    activities: [],
    createdAt: "2026-12-02T01:00:00.000Z",
    updatedAt: "2026-12-02T01:05:00.000Z",
  },
];

const SAMPLE_ITEMS: InboxItem[] = [
  {
    id: "item-low",
    sourceKey: "github:org/repo#88",
    source: "GitHub",
    title: "Update dependency lockfile",
    summary: "Dependabot PR for minor patch",
    priority: "low",
    status: "open",
    channel: "org/repo",
    sourceUrl: "https://github.com/org/repo/pull/88",
    createdAt: "2026-12-02T00:10:00.000Z",
    updatedAt: "2026-12-02T00:10:00.000Z",
    lastSeenAt: "2026-12-02T00:10:00.000Z",
  },
  {
    id: "item-high",
    sourceKey: "teams:msg-101",
    source: "Teams",
    title: "Confirm production cutover schedule",
    summary: "Release team needs confirmation before 18:00.",
    priority: "high",
    status: "open",
    sender: "Alex Kim",
    channel: "Release Ops",
    dueAt: "2026-12-02T09:00:00.000Z",
    sourceUrl: "https://teams.microsoft.com/l/message/101",
    suggestedProjectId: "proj-api",
    tags: ["release", "urgent"],
    createdAt: "2026-12-02T01:00:00.000Z",
    updatedAt: "2026-12-02T01:00:00.000Z",
    lastSeenAt: "2026-12-02T01:00:00.000Z",
  },
  {
    id: "item-converted",
    sourceKey: "outlook:mail-202",
    source: "Outlook",
    title: "Fix invoice webhook retry",
    summary: "Customer escalated 504 timeout.",
    priority: "high",
    status: "converted",
    sender: "Support Desk",
    relatedTaskId: "task-12",
    createdAt: "2026-12-01T23:00:00.000Z",
    updatedAt: "2026-12-02T01:02:00.000Z",
    lastSeenAt: "2026-12-02T01:02:00.000Z",
  },
];

const SAMPLE_JOBS: ScheduledJob[] = [
  {
    id: "job-triage",
    name: "Weekday Message Triage",
    description: "Collects urgent requests via local CLI/skills",
    enabled: true,
    scheduleKind: "cron",
    intervalMinutes: 30,
    cronExpression: "*/30 9-19 * * 1-5",
    prompt: "Check local skills and upsert actionable items.",
    projectId: "proj-api",
    provider: "claude",
    model: null,
    lastRunAt: "2026-12-02T01:00:00.000Z",
    nextRunAt: "2026-12-02T01:30:00.000Z",
    lastStatus: "success",
    lastError: null,
    lastOutputSummary: "Processed 3 sources, upserted 2 items.",
    lastItemsUpserted: 2,
    runCount: 14,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-02T01:00:00.000Z",
  },
  {
    id: "job-error",
    name: "PR Review Watch",
    description: "Checks PRs awaiting review",
    enabled: false,
    scheduleKind: "interval",
    intervalMinutes: 60,
    cronExpression: "0 * * * *",
    prompt: "Check gh pr status",
    projectId: null,
    provider: null,
    model: null,
    lastRunAt: "2026-12-02T00:00:00.000Z",
    nextRunAt: null,
    lastStatus: "error",
    lastError: "Auth session expired",
    lastOutputSummary: null,
    lastItemsUpserted: 0,
    runCount: 3,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
  },
];

describe("InboxModal & UnifiedChat Inbox UI rendering", () => {
  it("renders Inbox tab in priority order in English with zero leaked Japanese", () => {
    const html = renderToStaticMarkup(
      <InboxModal
        items={SAMPLE_ITEMS}
        jobs={SAMPLE_JOBS}
        projects={SAMPLE_PROJECTS}
        tasks={SAMPLE_TASKS}
        locale="en"
        initialTab="inbox"
        onClose={vi.fn()}
        onUpsertInboxItem={vi.fn()}
        onUpdateInboxItem={vi.fn()}
        onDeleteInboxItem={vi.fn()}
        onConvertInboxItemToTask={vi.fn()}
        onQuoteInboxItemInChat={vi.fn()}
        onOpenExternalUrl={vi.fn()}
        onOpenInAppBrowser={vi.fn()}
        onOpenTask={vi.fn()}
        onUpsertScheduledJob={vi.fn()}
        onDeleteScheduledJob={vi.fn()}
        onToggleScheduledJob={vi.fn()}
        onRunScheduledJobNow={vi.fn()}
        onCancelScheduledJob={vi.fn()}
      />,
    );

    expect(html).toContain('data-testid="inbox-modal"');
    expect(html).toContain("Confirm production cutover schedule");
    expect(html).toContain("Update dependency lockfile");
    // High priority item appears BEFORE low priority item
    expect(html.indexOf("Confirm production cutover schedule")).toBeLessThan(
      html.indexOf("Update dependency lockfile"),
    );
    expect(html).toContain("Start Agent Task");
    expect(html).toContain("Quote in chat");
    expect(html).toContain('data-testid="inbox-quote-chat-item-high"');
    expect(html).toContain('data-testid="inbox-quote-chat-item-low"');
    expect(html).toContain("Open Source URL");
    expect(html).not.toMatch(JAPANESE_CHAR_RE);
  });

  it("renders Quote in chat button in Japanese and invokes onQuoteInChat for both open and converted items", () => {
    const projectsById = new Map(SAMPLE_PROJECTS.map((p) => [p.id, p]));
    const onQuoteOpen = vi.fn();
    const openItem = SAMPLE_ITEMS[1]!;
    const convertedItem = SAMPLE_ITEMS[2]!;

    const jaHtml = renderToStaticMarkup(
      <InboxModal
        items={SAMPLE_ITEMS}
        jobs={SAMPLE_JOBS}
        projects={SAMPLE_PROJECTS}
        tasks={SAMPLE_TASKS}
        locale="ja"
        initialTab="inbox"
        onClose={vi.fn()}
        onUpsertInboxItem={vi.fn()}
        onUpdateInboxItem={vi.fn()}
        onDeleteInboxItem={vi.fn()}
        onConvertInboxItemToTask={vi.fn()}
        onQuoteInboxItemInChat={vi.fn()}
        onOpenExternalUrl={vi.fn()}
        onOpenInAppBrowser={vi.fn()}
        onOpenTask={vi.fn()}
        onUpsertScheduledJob={vi.fn()}
        onDeleteScheduledJob={vi.fn()}
        onToggleScheduledJob={vi.fn()}
        onRunScheduledJobNow={vi.fn()}
      />,
    );
    expect(jaHtml).toContain("チャットで引用");
    expect(jaHtml).toContain('data-testid="inbox-quote-chat-item-high"');

    const findByTestId = (
      node: unknown,
      testId: string,
    ): React.ReactElement<Record<string, unknown>> | null => {
      if (!node || typeof node !== "object") return null;
      if (Array.isArray(node)) {
        for (const child of node) {
          const found = findByTestId(child, testId);
          if (found) return found;
        }
        return null;
      }
      if (!React.isValidElement(node)) return null;
      const props = node.props as Record<string, unknown>;
      if (props["data-testid"] === testId) {
        return node as React.ReactElement<Record<string, unknown>>;
      }
      return findByTestId(props.children, testId);
    };

    const openTree = InboxItemCard({
      item: openItem,
      locale: "ja",
      projects: SAMPLE_PROJECTS,
      projectsById,
      linkedTask: null,
      chosenProjectId: "proj-api",
      isConverting: false,
      itemError: null,
      onSelectProject: vi.fn(),
      onConvert: vi.fn(),
      onQuoteInChat: onQuoteOpen,
      onUpdateItem: vi.fn(),
      onDeleteItem: vi.fn(),
      onOpenExternalUrl: vi.fn(),
      onOpenTask: vi.fn(),
    });
    const openBtn = findByTestId(openTree, "inbox-quote-chat-item-high");
    expect(openBtn).not.toBeNull();
    (openBtn!.props.onClick as () => void)();
    expect(onQuoteOpen).toHaveBeenCalledWith(openItem);

    const onQuoteConverted = vi.fn();
    const convertedTree = InboxItemCard({
      item: convertedItem,
      locale: "en",
      projects: SAMPLE_PROJECTS,
      projectsById,
      linkedTask: SAMPLE_TASKS[0]!,
      chosenProjectId: "proj-api",
      isConverting: false,
      itemError: null,
      onSelectProject: vi.fn(),
      onConvert: vi.fn(),
      onQuoteInChat: onQuoteConverted,
      onUpdateItem: vi.fn(),
      onDeleteItem: vi.fn(),
      onOpenExternalUrl: vi.fn(),
      onOpenTask: vi.fn(),
    });
    const convertedBtn = findByTestId(convertedTree, "inbox-quote-chat-item-converted");
    expect(convertedBtn).not.toBeNull();
    (convertedBtn!.props.onClick as () => void)();
    expect(onQuoteConverted).toHaveBeenCalledWith(convertedItem);
  });

  it("renders quoted Inbox item chips in ChatComposer and sent user messages in UnifiedChat", () => {
    const quotedItem = SAMPLE_ITEMS[1]!;
    const attachment = buildInboxItemChatAttachment(quotedItem, {
      selectedProject: SAMPLE_PROJECTS[0]!,
    });

    const snapshot: AppSnapshot = {
      projects: SAMPLE_PROJECTS,
      scanRoots: [],
      tasks: SAMPLE_TASKS,
      messages: [
        {
          id: "msg-user-1",
          role: "user",
          text: "Could you draft a reply for this?",
          attachments: [attachment],
          mentions: [
            {
              kind: "project",
              projectId: SAMPLE_PROJECTS[0]!.id,
              projectName: SAMPLE_PROJECTS[0]!.name,
              projectPath: SAMPLE_PROJECTS[0]!.path,
              projectColorHex: SAMPLE_PROJECTS[0]!.colorHex,
            },
          ],
          toolChips: [],
          isStreaming: false,
          createdAt: "2026-12-02T01:10:00.000Z",
        },
      ],
      activeChatSessionId: "sess-1",
      chatSessions: [],
      browserTabs: [],
      activeBrowserTabId: null,
      isPickingElement: false,
      showTaskSidebar: true,
      showBrowserPane: false,
      isConnected: true,
      connectionStatus: "Ready",
      activeResponderCount: 0,
      providers: {
        codex: { id: "codex", label: "Codex", available: true, detail: "", models: [] },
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
      preferredLanguage: "en",
      inboxItems: SAMPLE_ITEMS,
      scheduledJobs: SAMPLE_JOBS,
      lastErrorBanner: null,
    };

    const html = renderToStaticMarkup(
      <UnifiedChat
        snapshot={snapshot}
        locale="en"
        attachments={[attachment]}
        selectedMentions={[
          {
            kind: "project",
            projectId: SAMPLE_PROJECTS[0]!.id,
            projectName: SAMPLE_PROJECTS[0]!.name,
            projectPath: SAMPLE_PROJECTS[0]!.path,
            projectColorHex: SAMPLE_PROJECTS[0]!.colorHex,
          },
        ]}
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
        onToggleMarkdownViewer={vi.fn()}
        onAddProject={vi.fn()}
        onOpenUrl={vi.fn()}
        onOpenMarkdownFile={vi.fn()}
        onOpenTask={vi.fn()}
        onPickLocalImages={vi.fn()}
        onPasteImage={vi.fn()}
        onReconnect={vi.fn()}
        onDismissError={vi.fn()}
        onSetChatProvider={vi.fn()}
        onSetWorkerProvider={vi.fn()}
        onSetChatModel={vi.fn()}
        onSetWorkerModel={vi.fn()}
        onOpenInbox={vi.fn()}
      />,
    );

    // Composer shows quoted Inbox chip with source pill, title, remove button, and project mention chip
    expect(html).toContain('data-testid="composer-inbox-quote-item-high"');
    expect(html).toContain('data-testid="composer-inbox-quote-remove-item-high"');
    expect(html).toContain('data-testid="draft-mention-chip-project-proj-api"');
    expect(html).toContain("Teams");
    expect(html).toContain("Confirm production cutover schedule");
    // Sent user message shows quoted Inbox badge alongside project badge
    expect(html).toContain('data-testid="user-message-inbox-attachment"');
    expect(html).toContain('data-testid="user-message-mention-badge"');
    expect(html).not.toMatch(JAPANESE_CHAR_RE);
  });

  it("renders Scheduled Jobs tab with generic starter templates, cron schedule, and error banners in both en and ja", () => {
    const enHtml = renderToStaticMarkup(
      <InboxModal
        items={SAMPLE_ITEMS}
        jobs={SAMPLE_JOBS}
        projects={SAMPLE_PROJECTS}
        tasks={SAMPLE_TASKS}
        locale="en"
        initialTab="jobs"
        onClose={vi.fn()}
        onUpsertInboxItem={vi.fn()}
        onUpdateInboxItem={vi.fn()}
        onDeleteInboxItem={vi.fn()}
        onConvertInboxItemToTask={vi.fn()}
        onQuoteInboxItemInChat={vi.fn()}
        onOpenExternalUrl={vi.fn()}
        onOpenTask={vi.fn()}
        onUpsertScheduledJob={vi.fn()}
        onDeleteScheduledJob={vi.fn()}
        onToggleScheduledJob={vi.fn()}
        onRunScheduledJobNow={vi.fn()}
      />,
    );
    expect(enHtml).toContain("Weekday Message Triage");
    expect(enHtml).toContain("*/30 9-19 * * 1-5");
    expect(enHtml).toContain("Auth session expired");
    expect(enHtml).toContain("External Messages Triage (Generic)");
    expect(enHtml).toContain("Run Now");
    expect(enHtml).not.toMatch(JAPANESE_CHAR_RE);

    const jaHtml = renderToStaticMarkup(
      <InboxModal
        items={SAMPLE_ITEMS}
        jobs={SAMPLE_JOBS}
        projects={SAMPLE_PROJECTS}
        tasks={SAMPLE_TASKS}
        locale="ja"
        initialTab="jobs"
        onClose={vi.fn()}
        onUpsertInboxItem={vi.fn()}
        onUpdateInboxItem={vi.fn()}
        onDeleteInboxItem={vi.fn()}
        onConvertInboxItemToTask={vi.fn()}
        onQuoteInboxItemInChat={vi.fn()}
        onOpenExternalUrl={vi.fn()}
        onOpenTask={vi.fn()}
        onUpsertScheduledJob={vi.fn()}
        onDeleteScheduledJob={vi.fn()}
        onToggleScheduledJob={vi.fn()}
        onRunScheduledJobNow={vi.fn()}
      />,
    );
    expect(jaHtml).toContain("定期巡回ジョブ");
    expect(jaHtml).toContain("外部メッセージ巡回（汎用テンプレート）");
    expect(jaHtml).toContain("今すぐ実行");
  });

  it("renders Inbox header pill with open count badge inside UnifiedChat", () => {
    const snapshot: AppSnapshot = {
      projects: SAMPLE_PROJECTS,
      scanRoots: [],
      tasks: SAMPLE_TASKS,
      messages: [],
      activeChatSessionId: "sess-1",
      chatSessions: [],
      browserTabs: [],
      activeBrowserTabId: null,
      isPickingElement: false,
      showTaskSidebar: true,
      showBrowserPane: false,
      isConnected: true,
      connectionStatus: "Ready",
      activeResponderCount: 0,
      providers: {
        codex: { id: "codex", label: "Codex", available: true, detail: "", models: [] },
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
      preferredLanguage: "en",
      inboxItems: SAMPLE_ITEMS,
      scheduledJobs: SAMPLE_JOBS,
      lastErrorBanner: null,
    };

    const html = renderToStaticMarkup(
      <UnifiedChat
        snapshot={snapshot}
        locale="en"
        attachments={[]}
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
        onToggleMarkdownViewer={vi.fn()}
        onAddProject={vi.fn()}
        onOpenUrl={vi.fn()}
        onOpenMarkdownFile={vi.fn()}
        onOpenTask={vi.fn()}
        onPickLocalImages={vi.fn()}
        onPasteImage={vi.fn()}
        onReconnect={vi.fn()}
        onDismissError={vi.fn()}
        onSetChatProvider={vi.fn()}
        onSetWorkerProvider={vi.fn()}
        onSetChatModel={vi.fn()}
        onSetWorkerModel={vi.fn()}
        onOpenInbox={vi.fn()}
      />,
    );

    expect(html).toContain('data-testid="open-inbox-btn"');
    expect(html).toContain('data-testid="inbox-open-count-badge"');
    // 2 open items (item-high and item-low; item-converted is converted)
    expect(html).toContain(">2<");
  });
});
