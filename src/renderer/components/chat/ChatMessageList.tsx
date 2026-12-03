import React, { useMemo } from "react";
import type {
  AgentTask,
  AgentTaskStatus,
  ChatAttachment,
  ChatMessage,
  ExplicitMentionTarget,
  IntegrationMode,
  Project,
} from "../../../shared/types.js";
import { findProjectForTask } from "../../../shared/mentions.js";
import type { UiLocale } from "../../../shared/i18n.js";
import type { MarkdownOpenedImage } from "../MarkdownView.js";
import { ChatMessageItem } from "./ChatMessageItem.js";
import {
  buildTaskLookupIndex,
  EMPTY_PROJECTS,
  EMPTY_TASKS,
  resolveTaskForTaskEventIndexed,
} from "./chat-helpers.js";

export interface ChatMessageListProps {
  messages: ChatMessage[];
  projects: Project[];
  tasks: AgentTask[];
  mentionTasks: AgentTask[];
  defaultIntegrationMode?: IntegrationMode;
  locale: UiLocale;
  highlightedMessageId: string | null;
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

export const ChatMessageList: React.FC<ChatMessageListProps> = React.memo(({
  messages,
  projects,
  tasks,
  mentionTasks,
  defaultIntegrationMode,
  locale,
  highlightedMessageId,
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
  // Build O(1) lookup maps (`byId` & `byNumber`) once per stabilized task list change
  // instead of scanning all tasks per taskEvent message (O(M x T) -> O(M + T)).
  const taskLookupIndex = useMemo(() => buildTaskLookupIndex(tasks), [tasks]);

  return (
    <>
      {messages.map((msg) => {
        if (msg.role === "taskEvent") {
          const resolvedTask = resolveTaskForTaskEventIndexed(msg, taskLookupIndex) ?? null;
          const resolvedProject = resolvedTask
            ? (findProjectForTask(projects, resolvedTask) ?? null)
            : null;
          return (
            <ChatMessageItem
              key={msg.id}
              message={msg}
              projects={EMPTY_PROJECTS}
              tasks={EMPTY_TASKS}
              resolvedTask={resolvedTask}
              resolvedProject={resolvedProject}
              defaultIntegrationMode={defaultIntegrationMode}
              locale={locale}
              isHighlighted={highlightedMessageId === msg.id}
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
          );
        }

        const userNeedsMentionRefs =
          msg.role === "user" &&
          (msg.text.includes("@") ||
            Boolean(msg.mentions?.length) ||
            Boolean(msg.inferredMentions?.length));

        return (
          <ChatMessageItem
            key={msg.id}
            message={msg}
            projects={userNeedsMentionRefs ? projects : EMPTY_PROJECTS}
            tasks={userNeedsMentionRefs ? mentionTasks : EMPTY_TASKS}
            defaultIntegrationMode={undefined}
            locale={locale}
            isHighlighted={highlightedMessageId === msg.id}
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
        );
      })}
    </>
  );
});
