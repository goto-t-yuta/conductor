import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { History } from "lucide-react";
import type {
  AgentProvider,
  AgentTask,
  AgentTaskStatus,
  AppSnapshot,
  AppUpdateState,
  ChatAttachment,
  ChatMessage,
  CodeReviewConfig,
  ExplicitMentionTarget,
} from "../../shared/types.js";
import type { MentionChipRemovalTarget } from "../../shared/mentions.js";
import { summarizeChatSessionUsage } from "../../shared/usage.js";
import { resolveUiLocale, t, type UiLocale } from "../../shared/i18n.js";
import { resolveJumpWindowExpansion } from "../lib/chat-scroll.js";
import { stabilizeMentionTasks } from "../lib/composer-perf.js";
import { ChatComposer, type ChatComposerHandle } from "./ChatComposer.js";
import type { MarkdownOpenedImage } from "./MarkdownView.js";
import { ChatBanners } from "./chat/ChatBanners.js";
import { UnifiedChatHeader } from "./chat/ChatHeader.js";
import { ChatMessageList } from "./chat/ChatMessageList.js";
import { EmptyWelcome } from "./chat/EmptyWelcome.js";
import { ScrollToBottomButton } from "./chat/ScrollToBottomButton.js";
import {
  CHAT_HISTORY_PAGE_SIZE,
  computeVisibleChatMessagesWindow,
  countInboxHeaderBadges,
  countRunningScheduledJobs,
  EMPTY_MENTIONS,
  INITIAL_VISIBLE_CHAT_MESSAGES,
  stabilizeTaskEventTasks,
} from "./chat/chat-helpers.js";
import { useChatScroll, type ChatJumpRequest } from "./chat/useChatScroll.js";

export { MessageRenderErrorBoundary } from "./chat/MessageRenderErrorBoundary.js";
export { MessageToolChips, type MessageToolChipsProps } from "./chat/MessageToolChips.js";
export { ScrollToBottomButton, type ScrollToBottomButtonProps } from "./chat/ScrollToBottomButton.js";
export { TaskEventCard, type TaskEventCardProps } from "./chat/TaskEventCard.js";
export {
  DEFAULT_STREAMING_MARKDOWN_THROTTLE_MS,
  useThrottledStreamingText,
} from "./chat/useThrottledStreamingText.js";
export type { ChatJumpRequest } from "./chat/useChatScroll.js";

interface UnifiedChatProps {
  snapshot: AppSnapshot;
  locale?: UiLocale;
  initialVisibleMessageCount?: number;
  composerText?: string;
  composerFocusNonce?: number;
  attachments: ChatAttachment[];
  selectedMentions?: ExplicitMentionTarget[];
  jumpRequest?: ChatJumpRequest | null;
  onClearJumpRequest?: (nonce?: number) => void;
  unreadReplyIds?: ReadonlySet<string>;
  onMarkMessagesRead?: (messageIds: string[]) => void;
  isMessageVisibleRef?: React.MutableRefObject<((messageId: string) => boolean) | null>;
  onComposerTextChange?: (text: string) => void;
  onAddMention?: (target: ExplicitMentionTarget) => void;
  onRemoveMention?: (target: MentionChipRemovalTarget) => void;
  onRemoveAttachment: (id: string) => void;
  onAddAttachment: (att: ChatAttachment) => void;
  onSend: (text?: string) => void;
  onStopMessage: (id: string) => void;
  onStopAll: () => void;
  onNewChat: () => void;
  onSelectChatSession: (sessionId: string) => void;
  onDeleteChatSession: (sessionId: string) => void;
  newChatConfirmTrigger?: number;
  onToggleSidebar: () => void;
  onToggleBrowser: () => void;
  onAddProject: () => void;
  onOpenUrl: (url: string, context?: { message?: ChatMessage }) => void;
  onOpenUrlNewTab?: (url: string, context?: { message?: ChatMessage }) => void;
  onOpenMarkdownFile: (
    target: string,
    baseFilePath?: string,
    context?: { message?: ChatMessage },
  ) => void;
  onOpenImageAttachment?: (
    attachment: ChatAttachment,
    context?: {
      message?: ChatMessage;
      draftText?: string;
      draftMentions?: ExplicitMentionTarget[];
    },
  ) => void;
  onOpenMarkdownImage?: (image: MarkdownOpenedImage, context?: { message?: ChatMessage }) => void;
  onOpenTask: (taskId: string) => void;
  onMentionTask?: (task: AgentTask) => void;
  onUpdateTaskStatus?: (taskId: string, status: AgentTaskStatus) => void;
  onLandTask?: (taskId: string, options?: { createPr?: boolean }) => void;
  onPickLocalImages: () => void;
  onPasteImage: (base64: string) => void;
  onReconnect: () => void;
  onDismissError: () => void;
  onSetChatProvider: (provider: AgentProvider) => void;
  onSetWorkerProvider: (provider: AgentProvider) => void;
  onSetChatModel: (model: string, effort?: string) => void;
  onSetWorkerModel: (model: string, effort?: string) => void;
  onUpdateCodeReviewConfig?: (patch: Partial<CodeReviewConfig>) => void;
  onOpenInbox?: () => void;
  onOpenUsage?: () => void;
  onOpenSettings?: () => void;
  onOpenTailnetSettings?: () => void;
  onSelectTailnetNode?: (nodeId: string) => void;
  onCheckAllTailnetNodesHealth?: () => void;
  isSpeaking?: boolean;
  voiceAutoSend?: boolean;
  onStopSpeaking?: () => void;
  onToggleVoiceAutoSend?: () => void;
  appUpdate?: AppUpdateState | null;
  updateBannerDismissed?: boolean;
  onDismissUpdateBanner?: () => void;
  onDownloadAndOpenUpdate?: () => void;
  onOpenDownloadedUpdate?: () => void;
  onShowDownloadedUpdateInFolder?: () => void;
  onOpenUpdateReleasePage?: (url?: string) => void;
  onInstallAndRestartUpdate?: () => void;
}

export const UnifiedChat: React.FC<UnifiedChatProps> = React.memo(({
  snapshot,
  locale,
  initialVisibleMessageCount = INITIAL_VISIBLE_CHAT_MESSAGES,
  composerText,
  composerFocusNonce,
  attachments,
  selectedMentions = EMPTY_MENTIONS,
  jumpRequest,
  onClearJumpRequest,
  unreadReplyIds,
  onMarkMessagesRead,
  isMessageVisibleRef,
  onComposerTextChange,
  onAddMention,
  onRemoveMention,
  onRemoveAttachment,
  onSend,
  onStopMessage,
  onStopAll,
  onNewChat,
  onSelectChatSession,
  onDeleteChatSession,
  newChatConfirmTrigger,
  onToggleSidebar,
  onToggleBrowser,
  onAddProject,
  onOpenUrl,
  onOpenUrlNewTab,
  onOpenMarkdownFile,
  onOpenImageAttachment,
  onOpenMarkdownImage,
  onOpenTask,
  onMentionTask,
  onUpdateTaskStatus,
  onLandTask,
  onPickLocalImages,
  onPasteImage,
  onReconnect,
  onDismissError,
  onSetChatProvider,
  onSetWorkerProvider,
  onSetChatModel,
  onSetWorkerModel,
  onUpdateCodeReviewConfig,
  onOpenInbox,
  onOpenUsage,
  onOpenSettings,
  onOpenTailnetSettings,
  onSelectTailnetNode,
  onCheckAllTailnetNodesHealth,
  isSpeaking = false,
  voiceAutoSend = false,
  onStopSpeaking,
  onToggleVoiceAutoSend,
  appUpdate = null,
  updateBannerDismissed = false,
  onDismissUpdateBanner,
  onDownloadAndOpenUpdate,
  onOpenDownloadedUpdate,
  onShowDownloadedUpdateInFolder,
  onOpenUpdateReleasePage,
  onInstallAndRestartUpdate,
}) => {
  const composerHandleRef = useRef<ChatComposerHandle | null>(null);
  const activeLocale = locale ?? resolveUiLocale(snapshot.preferredLanguage);

  const [visibleMessageCount, setVisibleMessageCount] = useState<number>(initialVisibleMessageCount);
  const visibleMessageCountRef = useRef(visibleMessageCount);
  visibleMessageCountRef.current = visibleMessageCount;
  const prependScrollAnchorRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
  const lastExpandedJumpNonceRef = useRef<number | null>(null);

  useEffect(() => {
    setVisibleMessageCount(initialVisibleMessageCount);
    prependScrollAnchorRef.current = null;
    lastExpandedJumpNonceRef.current = null;
  }, [snapshot.activeChatSessionId, initialVisibleMessageCount]);

  useEffect(() => {
    if (!composerFocusNonce) return;
    composerHandleRef.current?.focus();
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      const rafId = window.requestAnimationFrame(() => {
        composerHandleRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(rafId);
    }
  }, [composerFocusNonce]);

  // If the user jumps to an older message (e.g. from Questions sidebar), automatically expand the window once per jump nonce
  useEffect(() => {
    const expansion = resolveJumpWindowExpansion({
      jumpRequest,
      lastExpandedNonce: lastExpandedJumpNonceRef.current,
      messages: snapshot.messages,
      currentVisibleCount: visibleMessageCountRef.current,
    });
    if (expansion.nextLastExpandedNonce !== lastExpandedJumpNonceRef.current) {
      lastExpandedJumpNonceRef.current = expansion.nextLastExpandedNonce;
    }
    if (expansion.nextVisibleCount > visibleMessageCountRef.current) {
      setVisibleMessageCount(expansion.nextVisibleCount);
    }
  }, [jumpRequest, snapshot.messages]);

  const { visibleMessages, hiddenCount } = useMemo(
    () => computeVisibleChatMessagesWindow(snapshot.messages, visibleMessageCount),
    [snapshot.messages, visibleMessageCount],
  );

  // Stabilize task references for mention badges / autocomplete so high-frequency
  // background worker log ticks never force user messages or the composer to re-render.
  const stableMentionTasksRef = useRef<AgentTask[]>(snapshot.tasks);
  const mentionTasks = stabilizeMentionTasks(stableMentionTasksRef.current, snapshot.tasks);
  stableMentionTasksRef.current = mentionTasks;

  // Stabilize task references for TaskEventCard rendering so worker activity/step ticks
  // never force ChatMessageList or TaskEventCard to re-render.
  const stableTaskEventTasksRef = useRef<AgentTask[]>(snapshot.tasks);
  const taskEventTasks = stabilizeTaskEventTasks(stableTaskEventTasksRef.current, snapshot.tasks);
  stableTaskEventTasksRef.current = taskEventTasks;

  const {
    scrollContainerRef,
    contentContainerRef,
    highlightedMessageId,
    showScrollToBottom,
    registerMessageEl,
    clearPendingJump,
    handleScrollToBottomClick,
    handleChatScroll,
    handleChatWheel,
    handleChatTouchStart,
    handleChatTouchMove,
    handleChatTouchEnd,
    handleChatPointerDown,
    handleChatKeyDown,
  } = useChatScroll({
    activeChatSessionId: snapshot.activeChatSessionId,
    messages: snapshot.messages,
    renderedMessageCount: visibleMessages.length,
    firstVisibleMessageId: visibleMessages[0]?.id ?? null,
    jumpRequest,
    onClearJumpRequest,
    unreadReplyIds,
    onMarkMessagesRead,
    isMessageVisibleRef,
  });

  const handleComposerSend = useCallback(
    (text?: string) => {
      clearPendingJump();
      onSend(text);
    },
    [clearPendingJump, onSend],
  );

  // Preserve reading position cleanly when prepending older messages
  useLayoutEffect(() => {
    const anchor = prependScrollAnchorRef.current;
    const container = scrollContainerRef.current;
    if (!anchor || !container) return;
    prependScrollAnchorRef.current = null;
    const heightDelta = container.scrollHeight - anchor.scrollHeight;
    if (heightDelta > 0) {
      container.scrollTop = anchor.scrollTop + heightDelta;
    }
  }, [visibleMessages.length, scrollContainerRef]);

  const handleLoadOlderMessages = useCallback(() => {
    const container = scrollContainerRef.current;
    if (container) {
      prependScrollAnchorRef.current = {
        scrollHeight: container.scrollHeight,
        scrollTop: container.scrollTop,
      };
    }
    setVisibleMessageCount((prev) => prev + CHAT_HISTORY_PAGE_SIZE);
  }, [scrollContainerRef]);

  const handleShowAllMessages = useCallback(() => {
    const container = scrollContainerRef.current;
    if (container) {
      prependScrollAnchorRef.current = {
        scrollHeight: container.scrollHeight,
        scrollTop: container.scrollTop,
      };
    }
    setVisibleMessageCount(snapshot.messages.length);
  }, [scrollContainerRef, snapshot.messages.length]);

  const handlePickWelcomePrompt = useCallback(
    (prompt: string) => {
      if (composerHandleRef.current) {
        composerHandleRef.current.setDraftText(prompt);
      } else {
        onComposerTextChange?.(prompt);
      }
    },
    [onComposerTextChange],
  );

  const recentProjectNames = useMemo(
    () => snapshot.projects.slice(0, 4).map((p) => p.name),
    [snapshot.projects],
  );

  const activeChatUsage = useMemo(
    () => snapshot.activeChatUsage ?? summarizeChatSessionUsage(snapshot.messages),
    [snapshot.activeChatUsage, snapshot.messages],
  );

  const inboxCounts = useMemo(
    () => countInboxHeaderBadges(snapshot.inboxItems),
    [snapshot.inboxItems],
  );

  const runningJobCount = useMemo(
    () => countRunningScheduledJobs(snapshot.scheduledJobs),
    [snapshot.scheduledJobs],
  );

  return (
    <section className="@container flex flex-col h-full min-w-0 bg-white dark:bg-[#0f1115]">
      {/* Top Bar (memoized so typing, scrolling, and message streaming never re-render the header) */}
      <UnifiedChatHeader
        showTaskSidebar={snapshot.showTaskSidebar}
        isConnected={snapshot.isConnected}
        connectionStatus={snapshot.connectionStatus}
        activeResponderCount={snapshot.activeResponderCount}
        providers={snapshot.providers}
        chatProvider={snapshot.chatProvider}
        workerProvider={snapshot.workerProvider}
        chatModel={snapshot.chatModel}
        chatEffort={snapshot.chatEffort}
        workerModel={snapshot.workerModel}
        workerEffort={snapshot.workerEffort}
        codeReviewConfig={snapshot.codeReviewConfig}
        chatSessions={snapshot.chatSessions}
        activeChatSessionId={snapshot.activeChatSessionId}
        activeMessageCount={snapshot.messages.length}
        showBrowserPane={snapshot.showBrowserPane}
        locale={activeLocale}
        newChatConfirmTrigger={newChatConfirmTrigger}
        isSpeaking={isSpeaking}
        appUpdate={appUpdate}
        tailnet={snapshot.tailnet}
        inboxOpenCount={inboxCounts.openCount}
        inboxHighOpenCount={inboxCounts.highOpenCount}
        runningJobCount={runningJobCount}
        onToggleSidebar={onToggleSidebar}
        onReconnect={onReconnect}
        onStopAll={onStopAll}
        onStopSpeaking={onStopSpeaking}
        onSetChatProvider={onSetChatProvider}
        onSetWorkerProvider={onSetWorkerProvider}
        onSetChatModel={onSetChatModel}
        onSetWorkerModel={onSetWorkerModel}
        onUpdateCodeReviewConfig={onUpdateCodeReviewConfig}
        onOpenInbox={onOpenInbox}
        onOpenSettings={onOpenSettings}
        onOpenTailnetSettings={onOpenTailnetSettings}
        onSelectTailnetNode={onSelectTailnetNode}
        onCheckAllTailnetNodesHealth={onCheckAllTailnetNodesHealth}
        onSelectChatSession={onSelectChatSession}
        onNewChat={onNewChat}
        onDeleteChatSession={onDeleteChatSession}
        onToggleBrowser={onToggleBrowser}
      />

      {/* App Update, Remote Tailnet, and Error Banners */}
      <ChatBanners
        locale={activeLocale}
        appUpdate={appUpdate}
        updateBannerDismissed={updateBannerDismissed}
        tailnet={snapshot.tailnet}
        lastErrorBanner={snapshot.lastErrorBanner}
        onDismissUpdateBanner={onDismissUpdateBanner}
        onDownloadAndOpenUpdate={onDownloadAndOpenUpdate}
        onOpenDownloadedUpdate={onOpenDownloadedUpdate}
        onShowDownloadedUpdateInFolder={onShowDownloadedUpdateInFolder}
        onOpenUpdateReleasePage={onOpenUpdateReleasePage}
        onInstallAndRestartUpdate={onInstallAndRestartUpdate}
        onOpenSettings={onOpenSettings}
        onReconnect={onReconnect}
        onOpenTailnetSettings={onOpenTailnetSettings}
        onSelectTailnetNode={onSelectTailnetNode}
        onDismissError={onDismissError}
      />

      {/* Unified Chat Stream */}
      <div className="relative flex-1 min-h-0 flex flex-col">
        <div
          ref={scrollContainerRef}
          onScroll={handleChatScroll}
          onWheel={handleChatWheel}
          onTouchStart={handleChatTouchStart}
          onTouchMove={handleChatTouchMove}
          onTouchEnd={handleChatTouchEnd}
          onTouchCancel={handleChatTouchEnd}
          onPointerDown={handleChatPointerDown}
          onKeyDown={handleChatKeyDown}
          className="flex-1 overflow-y-auto px-5 py-6"
        >
          <div ref={contentContainerRef} className="max-w-[740px] mx-auto space-y-5">
            {snapshot.messages.length === 0 ? (
              <EmptyWelcome
                projectCount={snapshot.projects.length}
                recentProjectNames={recentProjectNames}
                locale={activeLocale}
                onAddProject={onAddProject}
                onPickPrompt={handlePickWelcomePrompt}
              />
            ) : (
              <>
                {hiddenCount > 0 && (
                  <div
                    data-testid="older-messages-bar"
                    className="flex items-center justify-center gap-2 pb-1"
                  >
                    <button
                      type="button"
                      data-testid="load-older-messages-btn"
                      onClick={handleLoadOlderMessages}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11.5px] font-medium bg-zinc-100 dark:bg-zinc-800/80 hover:bg-zinc-200/80 dark:hover:bg-zinc-700/80 text-zinc-600 dark:text-zinc-300 border border-zinc-200/80 dark:border-zinc-700/70 transition-colors cursor-pointer"
                    >
                      <History className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                      <span>{t(activeLocale, "chat.loadOlderMessages", { count: hiddenCount })}</span>
                    </button>
                    {hiddenCount > CHAT_HISTORY_PAGE_SIZE && (
                      <button
                        type="button"
                        data-testid="show-all-messages-btn"
                        onClick={handleShowAllMessages}
                        className="px-2.5 py-1.5 rounded-full text-[11px] font-medium text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800/70 transition-colors cursor-pointer"
                      >
                        {t(activeLocale, "chat.showAllMessages")}
                      </button>
                    )}
                  </div>
                )}
                <ChatMessageList
                  messages={visibleMessages as ChatMessage[]}
                  projects={snapshot.projects}
                  tasks={taskEventTasks}
                  mentionTasks={mentionTasks}
                  defaultIntegrationMode={snapshot.defaultIntegrationMode}
                  locale={activeLocale}
                  highlightedMessageId={highlightedMessageId}
                  registerMessageEl={registerMessageEl}
                  onOpenUrl={onOpenUrl}
                  onOpenUrlNewTab={onOpenUrlNewTab}
                  onOpenMarkdownFile={onOpenMarkdownFile}
                  onOpenImageAttachment={onOpenImageAttachment}
                  onOpenMarkdownImage={onOpenMarkdownImage}
                  onOpenTask={onOpenTask}
                  onMentionTask={onMentionTask}
                  onUpdateTaskStatus={onUpdateTaskStatus}
                  onLandTask={onLandTask}
                  onStopMessage={onStopMessage}
                />
              </>
            )}
          </div>
        </div>

        <ScrollToBottomButton
          visible={showScrollToBottom}
          locale={activeLocale}
          onClick={handleScrollToBottomClick}
        />
      </div>

      {/* Non-Blocking Isolated Composer */}
      <ChatComposer
        composerText={composerText}
        onComposerTextChange={onComposerTextChange}
        attachments={attachments}
        selectedMentions={selectedMentions}
        projects={snapshot.projects}
        tasks={mentionTasks}
        locale={activeLocale}
        preferredLanguage={snapshot.preferredLanguage}
        voiceAutoSend={voiceAutoSend}
        chatUsage={activeChatUsage}
        onOpenUsage={onOpenUsage}
        composerHandleRef={composerHandleRef}
        onAddMention={onAddMention}
        onRemoveMention={onRemoveMention}
        onRemoveAttachment={onRemoveAttachment}
        onSend={handleComposerSend}
        onOpenImageAttachment={onOpenImageAttachment}
        onPickLocalImages={onPickLocalImages}
        onPasteImage={onPasteImage}
        onStopSpeaking={onStopSpeaking}
        onToggleVoiceAutoSend={onToggleVoiceAutoSend}
      />
    </section>
  );
});
