import React, { useCallback, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Image as ImageIcon,
  Inbox,
  Loader2,
  Sparkles,
  Square,
} from "lucide-react";
import type {
  AgentTask,
  AgentTaskStatus,
  ChatAttachment,
  ChatMessage,
  ExplicitMentionTarget,
  IntegrationMode,
  Project,
} from "../../../shared/types.js";
import { resolveMessageMentionBadges } from "../../../shared/mentions.js";
import { formatAgentProviderLabel } from "../../../shared/provider-labels.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import {
  isViewableImageAttachment,
  resolveAttachmentThumbnailSrc,
} from "../../lib/image-viewer.js";
import {
  handleImageElementContextMenu,
  useImageContextMenu,
} from "../ImageContextMenu.js";
import { MarkdownView, type MarkdownOpenedImage } from "../MarkdownView.js";
import { UserMessageMentionBadges } from "../MentionBadges.js";
import { MessageRenderErrorBoundary } from "./MessageRenderErrorBoundary.js";
import { MessageToolChips } from "./MessageToolChips.js";
import { MemoTaskEventCard } from "./TaskEventCard.js";
import { useThrottledStreamingText } from "./useThrottledStreamingText.js";
import {
  areTaskEventRenderFieldsEqual,
  EMPTY_ATTACHMENTS,
  EMPTY_MENTION_BADGES,
  EMPTY_TOOL_CHIPS,
} from "./chat-helpers.js";

export interface ChatMessageItemProps {
  message: ChatMessage;
  projects: Project[];
  tasks: AgentTask[];
  resolvedTask?: AgentTask | null;
  resolvedProject?: Project | null;
  defaultIntegrationMode?: IntegrationMode;
  locale: UiLocale;
  isHighlighted: boolean;
  registerMessageEl: (messageId: string, el: HTMLDivElement | null) => void;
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
  onStopMessage: (id: string) => void;
}

interface MessageRowProps {
  message: ChatMessage;
  projects: Project[];
  tasks: AgentTask[];
  resolvedTask?: AgentTask | null;
  resolvedProject?: Project | null;
  defaultIntegrationMode?: IntegrationMode;
  locale: UiLocale;
  onOpenUrl: (url: string) => void;
  onOpenUrlNewTab?: (url: string) => void;
  onOpenMarkdownFile: (target: string, baseFilePath?: string) => void;
  onOpenImageAttachment?: (attachment: ChatAttachment) => void;
  onOpenMarkdownImage?: (image: MarkdownOpenedImage) => void;
  onOpenTask: (taskId: string) => void;
  onMentionTask?: (task: AgentTask) => void;
  onUpdateTaskStatus?: (taskId: string, status: AgentTaskStatus) => void;
  onLandTask?: (taskId: string, options?: { createPr?: boolean }) => void;
  onStop: () => void;
}

function areMessageRowPropsEqual(prev: MessageRowProps, next: MessageRowProps): boolean {
  return (
    prev.message === next.message &&
    prev.projects === next.projects &&
    prev.tasks === next.tasks &&
    areTaskEventRenderFieldsEqual(prev.resolvedTask, next.resolvedTask) &&
    prev.resolvedProject === next.resolvedProject &&
    prev.defaultIntegrationMode === next.defaultIntegrationMode &&
    prev.locale === next.locale &&
    prev.onOpenUrl === next.onOpenUrl &&
    prev.onOpenUrlNewTab === next.onOpenUrlNewTab &&
    prev.onOpenMarkdownFile === next.onOpenMarkdownFile &&
    prev.onOpenImageAttachment === next.onOpenImageAttachment &&
    prev.onOpenMarkdownImage === next.onOpenMarkdownImage &&
    prev.onOpenTask === next.onOpenTask &&
    prev.onMentionTask === next.onMentionTask &&
    prev.onUpdateTaskStatus === next.onUpdateTaskStatus &&
    prev.onLandTask === next.onLandTask &&
    prev.onStop === next.onStop
  );
}

const MessageRow: React.FC<MessageRowProps> = React.memo(({
  message,
  projects,
  tasks,
  resolvedTask,
  resolvedProject,
  defaultIntegrationMode,
  locale,
  onOpenUrl,
  onOpenUrlNewTab,
  onOpenMarkdownFile,
  onOpenImageAttachment,
  onOpenMarkdownImage,
  onOpenTask,
  onMentionTask,
  onUpdateTaskStatus,
  onLandTask,
  onStop,
}) => {
  const [showReasoning, setShowReasoning] = useState(false);
  const throttledAssistantText = useThrottledStreamingText(
    message.text,
    message.role === "assistant" && Boolean(message.isStreaming),
  );
  const imageMenuCtx = useImageContextMenu();
  const mentionBadges = useMemo(
    () =>
      message.role === "user" &&
      (message.text.includes("@") ||
        Boolean(message.mentions?.length) ||
        Boolean(message.inferredMentions?.length))
        ? resolveMessageMentionBadges(
            message.text,
            projects,
            tasks,
            message.mentions,
            message.inferredMentions,
          )
        : EMPTY_MENTION_BADGES,
    [message.role, message.text, message.mentions, message.inferredMentions, projects, tasks],
  );
  const hasInlineAt = message.role === "user" && message.text.includes("@");
  const userMentionContext = useMemo(
    () => (hasInlineAt ? { projects, tasks, onOpenTask } : undefined),
    [hasInlineAt, projects, tasks, onOpenTask],
  );

  const safeAttachments = Array.isArray(message.attachments)
    ? message.attachments
    : EMPTY_ATTACHMENTS;
  const safeToolChips = Array.isArray(message.toolChips)
    ? message.toolChips
    : EMPTY_TOOL_CHIPS;

  if (message.role === "user") {
    const hasMetaChips = mentionBadges.length > 0 || safeAttachments.length > 0;
    return (
      <div className="flex flex-col items-end gap-1.5">
        {hasMetaChips && (
          <div
            data-testid="user-message-meta-chips"
            className="flex flex-wrap justify-end gap-1.5 max-w-[82%]"
          >
            <UserMessageMentionBadges
              badges={mentionBadges}
              locale={locale}
              onOpenTask={onOpenTask}
            />
            {safeAttachments.map((att) => {
              const isImageAtt = isViewableImageAttachment(att);
              const viewableImage = isImageAtt && Boolean(onOpenImageAttachment);
              const thumbSrc = resolveAttachmentThumbnailSrc(att);
              const handleAttachmentContextMenu = isImageAtt
                ? (e: React.MouseEvent<HTMLElement>) => {
                    const openMenu = imageMenuCtx?.openImageContextMenu;
                    if (!openMenu) return;
                    handleImageElementContextMenu(e, {
                      src: thumbSrc ?? att.imageDataUrl,
                      filePath: att.imagePath,
                      sourceUrl: att.url,
                      label: att.label,
                      onImageContextMenu: openMenu,
                    });
                  }
                : undefined;
              if (viewableImage) {
                return (
                  <button
                    key={att.id}
                    type="button"
                    onClick={() => onOpenImageAttachment?.(att)}
                    onContextMenu={handleAttachmentContextMenu}
                    title={t(locale, "chat.openImageTitle", { label: att.label })}
                    aria-label={t(locale, "chat.openImageAria", { label: att.label })}
                    className="group inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200/80 dark:hover:bg-zinc-700/80 border border-transparent hover:border-indigo-500/40 text-[11px] text-zinc-600 dark:text-zinc-300 hover:text-indigo-600 dark:hover:text-indigo-300 transition-all cursor-pointer"
                  >
                    {thumbSrc ? (
                      <img
                        src={thumbSrc}
                        alt={att.label}
                        loading="lazy"
                        decoding="async"
                        onError={(e) => {
                          e.currentTarget.style.display = "none";
                        }}
                        className="w-6 h-6 rounded object-cover ring-1 ring-transparent group-hover:ring-indigo-500/70 group-hover:scale-105 transition-all shrink-0"
                      />
                    ) : (
                      <ImageIcon className="w-4 h-4 text-indigo-500 shrink-0" />
                    )}
                    <span>{att.label}</span>
                  </button>
                );
              }
              if (att.kind === "inboxItem") {
                const sourcePrefix = att.inboxSource ? `[${att.inboxSource}] ` : "";
                const displayTitle =
                  sourcePrefix && att.label.startsWith(sourcePrefix)
                    ? att.label.slice(sourcePrefix.length)
                    : att.label;
                return (
                  <div
                    key={att.id}
                    data-testid="user-message-inbox-attachment"
                    data-attachment-kind="inboxItem"
                    title={att.metadataText || att.label}
                    className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg max-w-full bg-indigo-500/[0.08] dark:bg-indigo-500/[0.15] border border-indigo-500/20 dark:border-indigo-400/25 text-[11.5px] text-zinc-700 dark:text-zinc-200"
                  >
                    <Inbox className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400 shrink-0" />
                    {att.inboxSource && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold leading-none bg-indigo-500/15 dark:bg-indigo-500/25 text-indigo-700 dark:text-indigo-300 shrink-0">
                        {att.inboxSource}
                      </span>
                    )}
                    <span className="max-w-[220px] sm:max-w-[280px] truncate font-medium">
                      {displayTitle}
                    </span>
                  </div>
                );
              }
              return (
                <div
                  key={att.id}
                  onContextMenu={handleAttachmentContextMenu}
                  className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-zinc-100 dark:bg-zinc-800 text-[11px] text-zinc-600 dark:text-zinc-300"
                >
                  {thumbSrc && (
                    <img
                      src={thumbSrc}
                      alt={att.label}
                      loading="lazy"
                      decoding="async"
                      onError={(e) => {
                        e.currentTarget.style.display = "none";
                      }}
                      className="w-6 h-6 rounded object-cover"
                    />
                  )}
                  <span>{att.label}</span>
                </div>
              );
            })}
          </div>
        )}
        <div
          data-testid="user-message-bubble"
          className="max-w-[82%] min-w-0 rounded-2xl px-4 py-2.5 bg-indigo-500/12 dark:bg-indigo-500/20 text-zinc-900 dark:text-zinc-100 select-text"
        >
          <MessageRenderErrorBoundary
            resetKey={`${message.id}:${message.text.length}`}
            fallbackText={message.text}
          >
            <MarkdownView
              content={message.text}
              variant="user"
              locale={locale}
              onOpenUrl={onOpenUrl}
              onOpenUrlNewTab={onOpenUrlNewTab}
              onOpenMarkdownFile={onOpenMarkdownFile}
              onOpenImage={onOpenMarkdownImage}
              mentionContext={userMentionContext}
            />
          </MessageRenderErrorBoundary>
        </div>
      </div>
    );
  }

  if (message.role === "taskEvent") {
    return (
      <MemoTaskEventCard
        message={message}
        tasks={tasks}
        projects={projects}
        resolvedTask={resolvedTask}
        resolvedProject={resolvedProject}
        defaultIntegrationMode={defaultIntegrationMode}
        locale={locale}
        onOpenUrl={onOpenUrl}
        onOpenUrlNewTab={onOpenUrlNewTab}
        onOpenMarkdownFile={onOpenMarkdownFile}
        onOpenImage={onOpenMarkdownImage}
        onOpenTask={onOpenTask}
        onMentionTask={onMentionTask}
        onUpdateTaskStatus={onUpdateTaskStatus}
        onLandTask={onLandTask}
      />
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 min-w-0">
        <div className="w-5 h-5 rounded-md bg-indigo-500/15 flex items-center justify-center shrink-0">
          <Sparkles className="w-3 h-3 text-indigo-500" />
        </div>
        <span className="text-[12px] font-semibold text-zinc-600 dark:text-zinc-400 whitespace-nowrap shrink-0">
          Conductor
          {message.provider && (
            <span className="ml-1 font-normal text-zinc-400">
              · {formatAgentProviderLabel(message.provider)}
            </span>
          )}
        </span>
        {message.replyToSnippet && (
          <span className="px-2 py-0.5 rounded-full text-[10.5px] bg-zinc-100 dark:bg-zinc-800 text-zinc-500 truncate min-w-0 max-w-[260px]">
            ↩ {message.replyToSnippet}
          </span>
        )}
        {message.isStreaming && (
          <>
            <Loader2 className="w-3 h-3 text-indigo-500 animate-spin shrink-0" />
            <div className="flex-1" />
            <button
              type="button"
              onClick={onStop}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] text-rose-500 hover:bg-rose-500/10 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Square className="w-2.5 h-2.5 fill-current shrink-0" />
              {t(locale, "common.stop")}
            </button>
          </>
        )}
      </div>

      {message.reasoningSummary && (
        <div className="pl-7">
          <button
            type="button"
            onClick={() => setShowReasoning((v) => !v)}
            className="inline-flex items-center gap-1 text-[11.5px] text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 cursor-pointer"
          >
            {showReasoning ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
            {t(locale, "chat.reasoningProcess")}
          </button>
          {showReasoning && (
            <div className="mt-1 p-2.5 rounded-lg bg-zinc-100/70 dark:bg-zinc-900/70 text-[12px] text-zinc-500 dark:text-zinc-400 whitespace-pre-wrap select-text">
              {message.reasoningSummary}
            </div>
          )}
        </div>
      )}

      {safeToolChips.length > 0 && (
        <MessageToolChips
          toolChips={safeToolChips}
          isStreaming={message.isStreaming}
          locale={locale}
        />
      )}

      <div className="pl-7">
        {throttledAssistantText ? (
          <MessageRenderErrorBoundary
            resetKey={`${message.id}:${throttledAssistantText.length}`}
            fallbackText={throttledAssistantText}
          >
            <MarkdownView
              content={throttledAssistantText}
              locale={locale}
              onOpenUrl={onOpenUrl}
              onOpenUrlNewTab={onOpenUrlNewTab}
              onOpenMarkdownFile={onOpenMarkdownFile}
              onOpenImage={onOpenMarkdownImage}
            />
          </MessageRenderErrorBoundary>
        ) : message.isStreaming ? (
          <span className="text-[13px] text-zinc-400">{t(locale, "chat.preparingReply")}</span>
        ) : null}
      </div>
    </div>
  );
}, areMessageRowPropsEqual);

export function areChatMessageItemPropsEqual(
  prev: ChatMessageItemProps,
  next: ChatMessageItemProps,
): boolean {
  return (
    prev.message === next.message &&
    prev.projects === next.projects &&
    prev.tasks === next.tasks &&
    areTaskEventRenderFieldsEqual(prev.resolvedTask, next.resolvedTask) &&
    prev.resolvedProject === next.resolvedProject &&
    prev.defaultIntegrationMode === next.defaultIntegrationMode &&
    prev.locale === next.locale &&
    prev.isHighlighted === next.isHighlighted &&
    prev.registerMessageEl === next.registerMessageEl &&
    prev.onOpenUrl === next.onOpenUrl &&
    prev.onOpenUrlNewTab === next.onOpenUrlNewTab &&
    prev.onOpenMarkdownFile === next.onOpenMarkdownFile &&
    prev.onOpenImageAttachment === next.onOpenImageAttachment &&
    prev.onOpenMarkdownImage === next.onOpenMarkdownImage &&
    prev.onOpenTask === next.onOpenTask &&
    prev.onMentionTask === next.onMentionTask &&
    prev.onUpdateTaskStatus === next.onUpdateTaskStatus &&
    prev.onLandTask === next.onLandTask &&
    prev.onStopMessage === next.onStopMessage
  );
}

export const ChatMessageItem: React.FC<ChatMessageItemProps> = React.memo(({
  message,
  projects,
  tasks,
  resolvedTask,
  resolvedProject,
  defaultIntegrationMode,
  locale,
  isHighlighted,
  registerMessageEl,
  onOpenUrl,
  onOpenUrlNewTab,
  onOpenMarkdownFile,
  onOpenImageAttachment,
  onOpenMarkdownImage,
  onOpenTask,
  onMentionTask,
  onUpdateTaskStatus,
  onLandTask,
  onStopMessage,
}) => {
  const setRef = useCallback(
    (el: HTMLDivElement | null) => {
      registerMessageEl(message.id, el);
    },
    [registerMessageEl, message.id],
  );

  const handleOpenUrl = useCallback(
    (url: string) => onOpenUrl(url, { message }),
    [onOpenUrl, message],
  );

  const handleOpenUrlNewTab = useMemo(
    () => (onOpenUrlNewTab ? (url: string) => onOpenUrlNewTab(url, { message }) : undefined),
    [onOpenUrlNewTab, message],
  );

  const handleOpenMarkdownFile = useCallback(
    (target: string, base?: string) => onOpenMarkdownFile(target, base, { message }),
    [onOpenMarkdownFile, message],
  );

  const handleOpenImage = useCallback(
    (att: ChatAttachment) => onOpenImageAttachment?.(att, { message }),
    [onOpenImageAttachment, message],
  );

  const handleOpenMarkdownImg = useCallback(
    (image: MarkdownOpenedImage) => onOpenMarkdownImage?.(image, { message }),
    [onOpenMarkdownImage, message],
  );

  const handleStop = useCallback(
    () => onStopMessage(message.id),
    [onStopMessage, message.id],
  );

  return (
    <div
      ref={setRef}
      data-message-id={message.id}
      className={`scroll-mt-6 -mx-2.5 px-2.5 py-2 rounded-2xl transition-colors duration-300 ${
        isHighlighted
          ? "bg-indigo-500/[0.09] dark:bg-indigo-500/[0.16] ring-2 ring-indigo-500/60 shadow-sm"
          : "ring-0 ring-transparent"
      }`}
    >
      <MessageRow
        message={message}
        projects={projects}
        tasks={tasks}
        resolvedTask={resolvedTask}
        resolvedProject={resolvedProject}
        defaultIntegrationMode={defaultIntegrationMode}
        locale={locale}
        onOpenUrl={handleOpenUrl}
        onOpenUrlNewTab={handleOpenUrlNewTab}
        onOpenMarkdownFile={handleOpenMarkdownFile}
        onOpenImageAttachment={onOpenImageAttachment ? handleOpenImage : undefined}
        onOpenMarkdownImage={onOpenMarkdownImage ? handleOpenMarkdownImg : undefined}
        onOpenTask={onOpenTask}
        onMentionTask={onMentionTask}
        onUpdateTaskStatus={onUpdateTaskStatus}
        onLandTask={onLandTask}
        onStop={handleStop}
      />
    </div>
  );
}, areChatMessageItemPropsEqual);
