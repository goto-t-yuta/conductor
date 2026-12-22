import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AgentTask,
  AgentTaskStatus,
  AppSnapshot,
  AppUpdateState,
  BrowserAutofillPageState,
  BrowserAutofillRequest,
  BrowserCredentialSaveInput,
  BrowserCredentialSavePrompt,
  BrowserTab,
  ChatAttachment,
  ChatMessage,
  ChromeCsvCommitInput,
  ChromeCsvPreviewInput,
  CredentialUpsertInput,
  DesktopPetControlInput,
  DesktopPetCustomizeInput,
  DesktopPetRoomTheme,
  ExplicitMentionTarget,
  InboxItem,
  IntegrationMode,
  MarkdownDocument,
  PreferredLanguage,
  Project,
  ProjectFileEntry,
  QuotaDisplayMode,
  ScheduledJob,
  SubagentGuardrailConfig,
  UsageBudgetSettings,
  UsageRecord,
} from "../shared/types.js";
import {
  buildInboxItemChatAttachment,
  upsertInboxItemAttachment,
  type ConvertInboxItemToTaskOptions,
  type ScheduledJobUpsertInput,
  type UpdateInboxItemPatch,
  type UpsertInboxItemInput,
} from "../shared/inbox.js";
import { classifyProjectFile, formatFileTreeIpcError } from "../shared/file-tree.js";
import { resolveUiLocale, t } from "../shared/i18n.js";
import { buildTerminalTabTitle } from "../shared/terminal.js";
import {
  addExplicitMentionTarget,
  removeExplicitMentionTarget,
  type MentionChipRemovalTarget,
} from "../shared/mentions.js";
import {
  DEFAULT_VOICE_AUTO_SEND,
  collectVoiceReadbackUtterances,
  createInitialVoiceReadbackTracker,
} from "../shared/voice.js";
import { speakTextWithFallback, stopAllVoicePlayback } from "./lib/voice-client.js";
import type { InboxModalTab } from "./components/InboxModal.js";
import { ImageContextMenuProvider } from "./components/ImageContextMenu.js";
import { LinkContextMenuProvider } from "./components/LinkContextMenu.js";
import type { MarkdownOpenedImage } from "./components/MarkdownView.js";
import type { MarkdownViewerTab } from "./components/MarkdownViewerPane.js";
import type { SettingsModalSubView, SettingsModalTab } from "./components/SettingsModal.js";
import { TaskSidebar } from "./components/TaskSidebar.js";
import { UnifiedChat, type ChatJumpRequest } from "./components/UnifiedChat.js";
import { UnifiedRightPane } from "./components/UnifiedRightPane.js";
import { useDragResize } from "./hooks/useDragResize.js";
import {
  stabilizeTaskWorktreeMappings,
  useStableProjectRecentMdFiles,
  useStableQuestions,
} from "./hooks/useRightPaneStabilizers.js";
import { hideBrowserBounds } from "./lib/browser-bounds-client.js";
import {
  buildAttachmentFromMarkdownImage,
  buildImageTabFromAttachment,
  isViewableImageAttachment,
  mergeLoadedImageIntoAttachment,
  upsertImageTab,
  type ImageViewerTab,
} from "./lib/image-viewer.js";
import {
  applyMarkdownDiskDeleted,
  applyMarkdownDiskReload,
  applyMarkdownDraftEdit,
  beginMarkdownSave,
  completeMarkdownSave,
  discardMarkdownDraft,
  dismissMarkdownExternalChange,
  getEffectiveMarkdownContent,
  setMarkdownTabViewMode,
} from "./lib/markdown-editor-state.js";
import { extractHash, isMarkdownPathOrUrl } from "./lib/markdown-utils.js";
import { reconcileUnreadReplies, type QuestionItem } from "./lib/questions.js";
import { saveQuotaDisplayMode } from "./lib/quota-display.js";
import { clearJumpRequestByNonce } from "./lib/chat-scroll.js";
import { stabilizeMentionTasks } from "./lib/composer-perf.js";
import { applyAppSnapshotDelta, reconcileAppSnapshot } from "./lib/snapshot-reconcile.js";
import {
  activateTabInWorkspace,
  buildProjectSwitcherItems,
  closeTabInWorkspace,
  GENERAL_PROJECT_SCOPE,
  getActiveUnifiedTab,
  getProjectUnifiedTabs,
  inferProjectFromFilePath,
  inferProjectFromMessage,
  inferProjectFromTask,
  loadRightPaneWorkspaceFromStorage,
  makeBrowserUnifiedTabId,
  makeCodeUnifiedTabId,
  makeImageUnifiedTabId,
  makeMarkdownUnifiedTabId,
  makeTerminalUnifiedTabId,
  parseUnifiedTabId,
  reconcileWorkspaceState,
  resolveProjectFromChatText,
  saveRightPaneWorkspaceToStorage,
  scopeKeyToBrowserProjectId,
  selectTabInWorkspace,
  switchActiveProjectScope,
  toProjectScopeKey,
  type CodeViewerTab,
  type ProjectScopeKey,
  type RightPaneWorkspaceState,
  type TerminalTab,
  type UnifiedRightPaneTab,
} from "./lib/right-pane-tabs.js";
import { terminalOutputStore } from "./lib/terminal-session-store.js";

const SettingsModal = React.lazy(() =>
  import("./components/SettingsModal.js").then((m) => ({ default: m.SettingsModal })),
);
const InboxModal = React.lazy(() =>
  import("./components/InboxModal.js").then((m) => ({ default: m.InboxModal })),
);
type TaskInspectorModalComponent =
  typeof import("./components/TaskInspectorModal.js").TaskInspectorModal;

let resolvedTaskInspectorModal: TaskInspectorModalComponent | null = null;
let taskInspectorModalModulePromise: Promise<{
  default: TaskInspectorModalComponent;
}> | null = null;

function loadTaskInspectorModalModule() {
  if (!taskInspectorModalModulePromise) {
    taskInspectorModalModulePromise = import("./components/TaskInspectorModal.js").then((m) => {
      resolvedTaskInspectorModal = m.TaskInspectorModal;
      return { default: m.TaskInspectorModal };
    });
  }
  return taskInspectorModalModulePromise;
}

export function preloadTaskInspectorModal(): void {
  void loadTaskInspectorModalModule().catch(() => {
    taskInspectorModalModulePromise = null;
  });
}

const LazyTaskInspectorModal = React.lazy(loadTaskInspectorModalModule);
const ImageLightboxModal = React.lazy(() =>
  import("./components/ImageLightboxModal.js").then((m) => ({ default: m.ImageLightboxModal })),
);

const RECENT_MD_STORAGE_KEY = "conductor:recentMarkdownFiles";
const VOICE_AUTO_SEND_STORAGE_KEY = "conductor:voiceAutoSend";

function loadVoiceAutoSend(): boolean {
  try {
    return window.localStorage.getItem(VOICE_AUTO_SEND_STORAGE_KEY) === "true";
  } catch {
    return DEFAULT_VOICE_AUTO_SEND;
  }
}

function saveVoiceAutoSend(enabled: boolean): void {
  try {
    window.localStorage.setItem(VOICE_AUTO_SEND_STORAGE_KEY, enabled ? "true" : "false");
  } catch {
    // ignore storage errors
  }
}

function loadRecentMarkdownFiles(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_MD_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((p): p is string => typeof p === "string" && p.length > 0).slice(0, 12);
  } catch {
    return [];
  }
}

function saveRecentMarkdownFiles(files: string[]): void {
  try {
    window.localStorage.setItem(RECENT_MD_STORAGE_KEY, JSON.stringify(files.slice(0, 12)));
  } catch {
    // ignore storage quota errors
  }
}

function normalizeUrlForCompare(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
      ? trimmed
      : /^(localhost|127\.0\.0\.1|\d+\.\d+\.\d+\.\d+)(:\d+)?(\/|$)/i.test(trimmed)
        ? `http://${trimmed}`
        : `https://${trimmed}`;
    const u = new URL(withScheme);
    return u.toString().replace(/\/$/, "");
  } catch {
    return trimmed.replace(/\/$/, "");
  }
}

const EMPTY_APP_TASKS: AgentTask[] = [];
const EMPTY_APP_PROJECTS: Project[] = [];
const EMPTY_APP_MESSAGES: ChatMessage[] = [];
const EMPTY_BROWSER_TABS: BrowserTab[] = [];
const EMPTY_USAGE_RECORDS: UsageRecord[] = [];
const EMPTY_INBOX_ITEMS: InboxItem[] = [];
const EMPTY_SCHEDULED_JOBS: ScheduledJob[] = [];

export const App: React.FC = () => {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [selectedMentions, setSelectedMentions] = useState<ExplicitMentionTarget[]>([]);
  const attachmentsRef = useRef<ChatAttachment[]>([]);
  const selectedMentionsRef = useRef<ExplicitMentionTarget[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [settingsModalTab, setSettingsModalTab] = useState<SettingsModalTab | null>(null);
  const [settingsModalSubView, setSettingsModalSubView] = useState<SettingsModalSubView>(null);
  const [browserAutofillPageState, setBrowserAutofillPageState] =
    useState<BrowserAutofillPageState | null>(null);
  const [browserCredentialSavePrompt, setBrowserCredentialSavePrompt] =
    useState<BrowserCredentialSavePrompt | null>(null);
  const [inboxModalTab, setInboxModalTab] = useState<InboxModalTab | null>(null);
  const [appUpdate, setAppUpdate] = useState<AppUpdateState | null>(null);
  const [dismissedUpdateTag, setDismissedUpdateTag] = useState<string | null>(null);
  const [voiceAutoSend, setVoiceAutoSend] = useState<boolean>(() => loadVoiceAutoSend());
  const [isSpeaking, setIsSpeaking] = useState(false);
  const voiceTrackerRef = useRef(createInitialVoiceReadbackTracker());
  const voiceQueueRef = useRef<Array<{ text: string; language: "ja" | "en" }>>([]);
  const voiceDrainingRef = useRef(false);
  const voiceEpochRef = useRef(0);

  const updateVoiceAutoSend = useCallback((enabled: boolean) => {
    setVoiceAutoSend(enabled);
    saveVoiceAutoSend(enabled);
    void window.conductor.setVoiceAutoSend?.(enabled);
  }, []);

  useEffect(() => {
    if (typeof snapshot?.voiceAutoSend === "boolean") {
      setVoiceAutoSend(snapshot.voiceAutoSend);
      saveVoiceAutoSend(snapshot.voiceAutoSend);
    }
  }, [snapshot?.voiceAutoSend]);

  useEffect(() => {
    if (snapshot?.quotaDisplayMode) {
      saveQuotaDisplayMode(snapshot.quotaDisplayMode);
    }
  }, [snapshot?.quotaDisplayMode]);

  const handleStopSpeaking = useCallback(() => {
    voiceEpochRef.current += 1;
    voiceQueueRef.current = [];
    voiceDrainingRef.current = false;
    setIsSpeaking(false);
    void stopAllVoicePlayback();
  }, []);

  const drainVoiceQueue = useCallback(async () => {
    if (voiceDrainingRef.current) return;
    voiceDrainingRef.current = true;
    const epoch = voiceEpochRef.current;

    try {
      while (voiceQueueRef.current.length > 0 && voiceEpochRef.current === epoch) {
        const next = voiceQueueRef.current.shift();
        if (!next) break;
        setIsSpeaking(true);
        await speakTextWithFallback(next, () => voiceEpochRef.current !== epoch);
      }
    } finally {
      if (voiceEpochRef.current === epoch) {
        voiceDrainingRef.current = false;
        setIsSpeaking(false);
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      voiceEpochRef.current += 1;
      voiceQueueRef.current = [];
      void stopAllVoicePlayback();
    };
  }, []);

  const updateAttachments = useCallback(
    (updater: ChatAttachment[] | ((prev: ChatAttachment[]) => ChatAttachment[])) => {
      const next =
        typeof updater === "function" ? updater(attachmentsRef.current) : updater;
      attachmentsRef.current = next;
      setAttachments(next);
    },
    [],
  );

  const updateSelectedMentions = useCallback(
    (
      updater:
        | ExplicitMentionTarget[]
        | ((prev: ExplicitMentionTarget[]) => ExplicitMentionTarget[]),
    ) => {
      const next =
        typeof updater === "function" ? updater(selectedMentionsRef.current) : updater;
      selectedMentionsRef.current = next;
      setSelectedMentions(next);
    },
    [],
  );

  // Unified project-scoped right-pane workspace state
  const initialPersistedWorkspaceRef = useRef<ReturnType<
    typeof loadRightPaneWorkspaceFromStorage
  > | null>(null);
  if (!initialPersistedWorkspaceRef.current) {
    initialPersistedWorkspaceRef.current = loadRightPaneWorkspaceFromStorage();
  }

  const [workspaceState, setWorkspaceState] = useState<RightPaneWorkspaceState>(
    () => initialPersistedWorkspaceRef.current!.state,
  );
  const workspaceStateRef = useRef<RightPaneWorkspaceState>(workspaceState);
  workspaceStateRef.current = workspaceState;

  const pendingRestoreMdPathsRef = useRef<Set<string>>(
    new Set(initialPersistedWorkspaceRef.current!.openMarkdownFiles.map((f) => f.filePath)),
  );
  const hasStartedMdRestoreRef = useRef(false);
  const [mdRestoreTick, setMdRestoreTick] = useState(0);
  const seenBrowserTabIdsRef = useRef<Set<string> | null>(null);

  // Local Markdown Viewer state
  const [mdTabs, setMdTabs] = useState<MarkdownViewerTab[]>([]);
  const mdTabsRef = useRef<MarkdownViewerTab[]>(mdTabs);
  mdTabsRef.current = mdTabs;
  const lastSelfSavedMdDocsRef = useRef<Map<string, MarkdownDocument>>(new Map());
  const [recentMdFiles, setRecentMdFiles] = useState<string[]>(() => loadRecentMarkdownFiles());
  const [mdAutoReload, setMdAutoReload] = useState(true);
  const [mdIsWatching, setMdIsWatching] = useState(false);
  const [mdJustReloadedAt, setMdJustReloadedAt] = useState<number | null>(null);
  const [mdPendingAnchor, setMdPendingAnchor] = useState<string | null>(null);

  // Right-pane Image Viewer state
  const [imageTabs, setImageTabs] = useState<ImageViewerTab[]>([]);
  const imageTabsRef = useRef<ImageViewerTab[]>([]);
  const imageDiskFallbackAttemptedRef = useRef<Set<string>>(new Set());
  imageTabsRef.current = imageTabs;

  // Center-screen Image Lightbox modal state (default destination on image click)
  const [lightboxImage, setLightboxImage] = useState<{
    requestId: number;
    attachment: ChatAttachment;
    context?: {
      message?: ChatMessage;
      draftText?: string;
      draftMentions?: ExplicitMentionTarget[];
      projectId?: string | null;
    };
    tab: ImageViewerTab;
    diskFallbackAttempted: boolean;
  } | null>(null);
  const lightboxRequestIdRef = useRef(0);

  // Right-pane Code/Text Viewer state (opened from Project File Tree)
  const [codeTabs, setCodeTabs] = useState<CodeViewerTab[]>([]);

  // Right-pane Interactive Terminal tabs
  const [terminalTabs, setTerminalTabs] = useState<TerminalTab[]>([]);
  const terminalTabsRef = useRef<TerminalTab[]>(terminalTabs);
  terminalTabsRef.current = terminalTabs;
  const terminalSeqByScopeRef = useRef<Map<ProjectScopeKey, number>>(new Map());

  const snapshotRef = useRef<AppSnapshot | null>(null);
  snapshotRef.current = snapshot;

  const [leftWidth, setLeftWidth] = useState(268);
  const leftWidthRef = useRef(leftWidth);
  leftWidthRef.current = leftWidth;
  const leftResizeStartWidthRef = useRef(leftWidth);
  const [rightWidth, setRightWidth] = useState(520);
  const rightWidthRef = useRef(rightWidth);
  rightWidthRef.current = rightWidth;
  const rightResizeStartWidthRef = useRef(rightWidth);

  // Questions sidebar unread tracking & chat jump state
  const [unreadReplyIds, setUnreadReplyIds] = useState<Set<string>>(() => new Set());
  const [jumpRequest, setJumpRequest] = useState<ChatJumpRequest | null>(null);
  const [composerFocusNonce, setComposerFocusNonce] = useState(0);
  const [newChatConfirmTrigger, setNewChatConfirmTrigger] = useState(0);
  const unreadReplyIdsRef = useRef<Set<string>>(new Set());
  const prevStreamingIdsRef = useRef<Set<string>>(new Set());
  const isMessageVisibleRef = useRef<((messageId: string) => boolean) | null>(null);
  const jumpNonceRef = useRef(0);

  // Preload TaskInspectorModal chunk during idle time so the first click opens immediately
  useEffect(() => {
    if (!snapshot || typeof window === "undefined") return;
    const idleApi = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof idleApi.requestIdleCallback === "function") {
      const idleId = idleApi.requestIdleCallback(
        () => {
          preloadTaskInspectorModal();
        },
        { timeout: 1500 },
      );
      return () => {
        idleApi.cancelIdleCallback?.(idleId);
      };
    }
    const timer = window.setTimeout(() => {
      preloadTaskInspectorModal();
    }, 600);
    return () => {
      window.clearTimeout(timer);
    };
  }, [Boolean(snapshot)]);

  // Reset unread reply tracking cleanly when switching between chat sessions
  useEffect(() => {
    prevStreamingIdsRef.current = new Set();
    unreadReplyIdsRef.current = new Set();
    setUnreadReplyIds(new Set());
    setJumpRequest(null);
  }, [snapshot?.activeChatSessionId]);

  // Automatic OS-standard TTS readback for completed replies and concise TaskEvent notices
  useEffect(() => {
    if (!snapshot) return;
    const readbackEnabled = Boolean(snapshot.voiceReadbackEnabled);
    if (!readbackEnabled) {
      if (voiceTrackerRef.current.initialized) {
        voiceTrackerRef.current = createInitialVoiceReadbackTracker();
      }
      return;
    }
    const { nextState, utterances } = collectVoiceReadbackUtterances(voiceTrackerRef.current, {
      sessionId: snapshot.activeChatSessionId,
      messages: snapshot.messages,
      tasks: snapshotRef.current?.tasks ?? EMPTY_APP_TASKS,
      preferredLanguage: snapshot.preferredLanguage,
      readbackEnabled,
    });
    voiceTrackerRef.current = nextState;

    if (utterances.length > 0) {
      voiceQueueRef.current.push(...utterances);
      void drainVoiceQueue();
    }
  }, [
    snapshot?.activeChatSessionId,
    snapshot?.messages,
    snapshot?.preferredLanguage,
    snapshot?.voiceReadbackEnabled,
    drainVoiceQueue,
  ]);

  // Immediately stop any active readback if user disables voiceReadbackEnabled
  useEffect(() => {
    if (snapshot && !snapshot.voiceReadbackEnabled && isSpeaking) {
      handleStopSpeaking();
    }
  }, [snapshot?.voiceReadbackEnabled, isSpeaking, handleStopSpeaking]);

  useEffect(() => {
    const messages = snapshot?.messages ?? EMPTY_APP_MESSAGES;
    const result = reconcileUnreadReplies({
      messages,
      prevStreamingIds: prevStreamingIdsRef.current,
      prevUnreadIds: unreadReplyIdsRef.current,
      isMessageVisible: (id) => isMessageVisibleRef.current?.(id) ?? false,
    });
    prevStreamingIdsRef.current = result.nextStreamingIds;

    const prev = unreadReplyIdsRef.current;
    const changed =
      prev.size !== result.nextUnreadIds.size ||
      Array.from(result.nextUnreadIds).some((id) => !prev.has(id));
    if (changed) {
      unreadReplyIdsRef.current = result.nextUnreadIds;
      setUnreadReplyIds(result.nextUnreadIds);
    }
  }, [snapshot?.messages]);

  const handleMarkMessagesRead = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    const prev = unreadReplyIdsRef.current;
    let changed = false;
    const next = new Set(prev);
    for (const id of ids) {
      if (next.delete(id)) changed = true;
    }
    if (changed) {
      unreadReplyIdsRef.current = next;
      setUnreadReplyIds(next);
    }
  }, []);

  const handleSelectQuestion = useCallback(
    (question: QuestionItem) => {
      const idsToClear = [question.replyMessageId, question.targetMessageId].filter(
        (id): id is string => Boolean(id),
      );
      handleMarkMessagesRead(idsToClear);
      jumpNonceRef.current += 1;
      setJumpRequest({
        messageId: question.targetMessageId,
        nonce: jumpNonceRef.current,
      });
    },
    [handleMarkMessagesRead],
  );

  const handleClearJumpRequest = useCallback((nonce?: number) => {
    setJumpRequest((prev) => clearJumpRequestByNonce(prev, nonce));
  }, []);

  const uiLocale = useMemo(
    () => resolveUiLocale(snapshot?.preferredLanguage),
    [snapshot?.preferredLanguage],
  );
  const uiLocaleRef = useRef(uiLocale);
  uiLocaleRef.current = uiLocale;

  const stableMentionTasksRef = useRef<AgentTask[]>(EMPTY_APP_TASKS);
  const stableMentionTasks = stabilizeMentionTasks(
    stableMentionTasksRef.current,
    snapshot?.tasks ?? EMPTY_APP_TASKS,
  );
  stableMentionTasksRef.current = stableMentionTasks;

  const questions = useStableQuestions({
    messages: snapshot?.messages ?? EMPTY_APP_MESSAGES,
    unreadReplyIds,
    locale: uiLocale,
    projects: snapshot?.projects ?? EMPTY_APP_PROJECTS,
    tasks: stableMentionTasks,
  });

  useEffect(() => {
    const applyIncomingSnapshot = (incoming: AppSnapshot | null | undefined) => {
      if (!incoming) return;
      setSnapshot((prev) => reconcileAppSnapshot(prev, incoming));
    };
    const unsubSnap = window.conductor.onSnapshot(applyIncomingSnapshot);
    const unsubSnapDelta = window.conductor.onSnapshotDelta?.((delta) => {
      let needsRefresh = false;
      setSnapshot((prev) => {
        const applied = applyAppSnapshotDelta(prev, delta);
        needsRefresh = applied.needsFullRefresh;
        return applied.snapshot;
      });
      if (needsRefresh) {
        void window.conductor.getSnapshot().then(applyIncomingSnapshot);
      }
    });
    void window.conductor.getSnapshot().then(applyIncomingSnapshot);
    const unsubAtt = window.conductor.onAttachmentFromBrowser((att) => {
      updateAttachments((prev) => [...prev, att]);
    });
    void window.conductor.browserGetAutofillState?.().then((state) => {
      setBrowserAutofillPageState(state ?? null);
    });
    const unsubAutofillState = window.conductor.onBrowserAutofillState?.((state) => {
      setBrowserAutofillPageState(state ?? null);
    });
    void window.conductor.browserGetCredentialSavePrompt?.().then((prompt) => {
      setBrowserCredentialSavePrompt(prompt ?? null);
    });
    const unsubCredentialSavePrompt = window.conductor.onBrowserCredentialSavePrompt?.((prompt) => {
      setBrowserCredentialSavePrompt(prompt ?? null);
    });
    const unsubTermData = window.conductor.onTerminalData?.((event) => {
      terminalOutputStore.append(event.sessionId, event.data);
    });
    const unsubTermExit = window.conductor.onTerminalExit?.((event) => {
      setTerminalTabs((prev) =>
        prev.map((tab) =>
          tab.id === event.sessionId
            ? { ...tab, status: "exited", exitCode: event.exitCode ?? null }
            : tab,
        ),
      );
    });
    void window.conductor.updaterGetState?.().then((state) => {
      if (state) setAppUpdate(state);
    });
    const unsubUpdater = window.conductor.onUpdaterStateChanged?.((state) => {
      setAppUpdate(state);
    });

    const closeAllTerminals = () => {
      for (const tab of terminalTabsRef.current) {
        void window.conductor.terminalClose?.(tab.id);
      }
      terminalOutputStore.clearAll();
    };
    window.addEventListener("beforeunload", closeAllTerminals);

    return () => {
      window.removeEventListener("beforeunload", closeAllTerminals);
      unsubSnap();
      unsubSnapDelta?.();
      unsubAtt();
      unsubAutofillState?.();
      unsubCredentialSavePrompt?.();
      unsubTermData?.();
      unsubTermExit?.();
      unsubUpdater?.();
    };
  }, [updateAttachments]);

  const recordRecentMarkdownFile = useCallback((filePath: string) => {
    setRecentMdFiles((prev) => {
      const next = [filePath, ...prev.filter((p) => p !== filePath)].slice(0, 12);
      saveRecentMarkdownFiles(next);
      return next;
    });
  }, []);

  // Restore persisted open Markdown files once after initial snapshot loads
  useEffect(() => {
    if (!snapshot || hasStartedMdRestoreRef.current) return;
    hasStartedMdRestoreRef.current = true;
    const toRestore = initialPersistedWorkspaceRef.current?.openMarkdownFiles ?? [];
    if (toRestore.length === 0) return;

    void (async () => {
      for (const item of toRestore) {
        try {
          const result = await window.conductor.markdownReadFile(item.filePath);
          const now = Date.now();
          if (result.ok && result.document) {
            const doc = result.document;
            setMdTabs((prev) => {
              if (prev.some((t) => t.filePath === doc.filePath)) return prev;
              return [
                ...prev,
                {
                  filePath: doc.filePath,
                  fileName: doc.fileName,
                  document: doc,
                  error: null,
                  deletedOnDisk: false,
                  isLoading: false,
                  lastReloadedAt: now,
                },
              ];
            });
          }
        } catch {
          // ignore unreadable restored file
        } finally {
          pendingRestoreMdPathsRef.current.delete(item.filePath);
          setMdRestoreTick((n) => n + 1);
        }
      }
    })();
  }, [snapshot]);

  const stableWorktreeTasksRef = useRef<readonly AgentTask[]>(EMPTY_APP_TASKS);
  const stableWorktreeTasks = stabilizeTaskWorktreeMappings(
    stableWorktreeTasksRef.current,
    snapshot?.tasks ?? EMPTY_APP_TASKS,
  );
  stableWorktreeTasksRef.current = stableWorktreeTasks;

  // Reconcile unified right-pane workspace state with live browser/markdown/image tabs & projects
  useEffect(() => {
    if (!snapshot) return;

    const currentBrowserIds = new Set(snapshot.browserTabs.map((t) => t.id));
    let newlyAddedBrowserTabs: typeof snapshot.browserTabs = [];
    if (seenBrowserTabIdsRef.current === null) {
      seenBrowserTabIdsRef.current = currentBrowserIds;
    } else {
      newlyAddedBrowserTabs = snapshot.browserTabs.filter(
        (t) => !seenBrowserTabIdsRef.current!.has(t.id),
      );
      seenBrowserTabIdsRef.current = currentBrowserIds;
    }

    setWorkspaceState((prev) => {
      let next = reconcileWorkspaceState(prev, {
        browserTabs: snapshot.browserTabs,
        mdTabs,
        imageTabs,
        codeTabs,
        terminalTabs,
        projects: snapshot.projects,
        tasks: stableWorktreeTasks,
        pendingMarkdownPaths: pendingRestoreMdPathsRef.current,
      });

      // If main process opened a new browser tab (e.g. popup link or MCP browser_open),
      // make it active in its owning project scope without stealing focus from another active project.
      for (const bt of newlyAddedBrowserTabs) {
        const unifiedId = makeBrowserUnifiedTabId(bt.id);
        const btScope = toProjectScopeKey(bt.projectId, snapshot.projects);
        const isCurrentProjectEmpty =
          (next.workspaces[next.activeProjectScope]?.tabOrder.length ?? 0) === 0;
        const shouldSwitchProject =
          btScope === next.activeProjectScope || isCurrentProjectEmpty;
        next = activateTabInWorkspace(next, unifiedId, btScope, {
          switchProject: shouldSwitchProject,
        });
      }

      return next;
    });
  }, [
    snapshot?.browserTabs,
    snapshot?.projects,
    stableWorktreeTasks,
    mdTabs,
    imageTabs,
    codeTabs,
    terminalTabs,
    mdRestoreTick,
  ]);

  const hasSnapshot = snapshot !== null;

  // Persist right-pane workspace state (active project, tab order, open markdown files)
  useEffect(() => {
    if (!hasSnapshot || pendingRestoreMdPathsRef.current.size > 0) return;
    saveRightPaneWorkspaceToStorage(workspaceState, mdTabs);
  }, [hasSnapshot, workspaceState, mdTabs]);

  // Derived unified right-pane selectors
  const activeProjectScope = workspaceState.activeProjectScope;
  const tabSources = useMemo(
    () => ({
      browserTabs: snapshot?.browserTabs ?? EMPTY_BROWSER_TABS,
      mdTabs,
      imageTabs,
      codeTabs,
      terminalTabs,
      projects: snapshot?.projects ?? EMPTY_APP_PROJECTS,
    }),
    [snapshot?.browserTabs, snapshot?.projects, mdTabs, imageTabs, codeTabs, terminalTabs],
  );

  const activeProjectTabs = useMemo(
    () => getProjectUnifiedTabs(workspaceState, activeProjectScope, tabSources),
    [workspaceState, activeProjectScope, tabSources],
  );

  const activeUnifiedTab = useMemo(
    () => getActiveUnifiedTab(workspaceState, tabSources),
    [workspaceState, tabSources],
  );

  const switcherData = useMemo(
    () => buildProjectSwitcherItems(workspaceState, tabSources),
    [workspaceState, tabSources],
  );

  const activeProjectItem = useMemo(
    () =>
      switcherData.all.find((item) => item.scopeKey === activeProjectScope) ?? {
        scopeKey: GENERAL_PROJECT_SCOPE,
        project: null,
        name: "General",
        path: null,
        colorHex: "#71717A",
        tabCount: activeProjectTabs.length,
        browserCount: 0,
        markdownCount: 0,
        imageCount: 0,
        isActive: true,
        isGeneral: true,
      },
    [switcherData.all, activeProjectScope, activeProjectTabs.length],
  );

  const activeProjectIdRef = useRef<string | null>(null);
  activeProjectIdRef.current = activeProjectItem.project?.id ?? null;

  const projectRecentMdFiles = useStableProjectRecentMdFiles({
    recentMdFiles,
    activeProjectScope,
    projects: snapshot?.projects ?? EMPTY_APP_PROJECTS,
    tasks: snapshot?.tasks ?? EMPTY_APP_TASKS,
  });

  const activeMdPath =
    activeUnifiedTab?.kind === "markdown" ? activeUnifiedTab.markdownTab.filePath : null;
  const activeCodePath =
    activeUnifiedTab?.kind === "code" ? activeUnifiedTab.codeTab.filePath : null;
  const activeCodeRootPath =
    activeUnifiedTab?.kind === "code" ? activeUnifiedTab.codeTab.rootPath : undefined;
  const isMarkdownPaneVisible =
    Boolean(snapshot?.showBrowserPane) && activeUnifiedTab?.kind === "markdown";

  // Keep native Electron BrowserManager active tab & WebContentsView visibility in sync
  useEffect(() => {
    if (!hasSnapshot) return;
    if (!snapshot?.showBrowserPane || activeUnifiedTab?.kind !== "browser") {
      hideBrowserBounds();
      return;
    }
    if (snapshot.activeBrowserTabId !== activeUnifiedTab.browserTab.id) {
      void window.conductor.browserSelectTab(activeUnifiedTab.browserTab.id);
    }
  }, [
    hasSnapshot,
    snapshot?.showBrowserPane,
    snapshot?.activeBrowserTabId,
    activeUnifiedTab?.kind,
    activeUnifiedTab?.id,
  ]);

  const loadMarkdownIntoTab = useCallback(
    async (
      pathOrUrl: string,
      options?: {
        baseFilePath?: string;
        switchToViewer?: boolean;
        activateTab?: boolean;
        anchor?: string | null;
        fallbackProjectId?: string | null;
        message?: ChatMessage | null;
        forceDiscardDraft?: boolean;
      },
    ) => {
      const anchor = options?.anchor !== undefined ? options.anchor : extractHash(pathOrUrl);
      const shouldSwitch = options?.switchToViewer !== false;
      const shouldActivate = options?.activateTab !== false;

      if (shouldSwitch) {
        void window.conductor.setLayout({ showBrowserPane: true });
      }

      const result = await window.conductor.markdownReadFile(pathOrUrl, options?.baseFilePath);
      const now = Date.now();
      const snap = snapshotRef.current;
      const projects = snap?.projects ?? [];
      const tasks = snap?.tasks ?? [];

      const canonicalPath = result.ok && result.document ? result.document.filePath : result.filePath || pathOrUrl;

      // Resolve owning project: longest project.path prefix > explicit fallback > message mention > active project
      const pathProject = inferProjectFromFilePath(canonicalPath, projects, tasks);
      const fallbackProject = options?.fallbackProjectId
        ? toProjectScopeKey(options.fallbackProjectId, projects)
        : null;
      const messageProject = options?.message
        ? inferProjectFromMessage(options.message, projects, tasks)
        : null;
      const targetScope: ProjectScopeKey =
        pathProject?.id ??
        (fallbackProject && fallbackProject !== GENERAL_PROJECT_SCOPE ? fallbackProject : null) ??
        messageProject?.id ??
        workspaceStateRef.current.activeProjectScope;

      if (result.ok && result.document) {
        const doc = result.document;
        setMdTabs((prev) => {
          const existingIdx = prev.findIndex((t) => t.filePath === doc.filePath);
          if (existingIdx >= 0) {
            const copy = [...prev];
            copy[existingIdx] = applyMarkdownDiskReload(copy[existingIdx], doc, now, {
              force: options?.forceDiscardDraft,
              lastSelfSavedDoc: lastSelfSavedMdDocsRef.current.get(doc.filePath) ?? null,
            }).tab;
            return copy;
          }
          const nextTab: MarkdownViewerTab = {
            filePath: doc.filePath,
            fileName: doc.fileName,
            document: doc,
            error: null,
            deletedOnDisk: false,
            isLoading: false,
            lastReloadedAt: now,
          };
          return [...prev, nextTab];
        });
        recordRecentMarkdownFile(doc.filePath);
        if (shouldActivate) {
          setWorkspaceState((prev) =>
            activateTabInWorkspace(prev, makeMarkdownUnifiedTabId(doc.filePath), targetScope, {
              switchProject: shouldSwitch,
            }),
          );
        }
        if (anchor) {
          setMdPendingAnchor(anchor);
        }
      } else {
        const targetPath = result.filePath || pathOrUrl;
        const baseName = targetPath.split(/[/\\]/).pop() || targetPath;
        setMdTabs((prev) => {
          const existingIdx = prev.findIndex((t) => t.filePath === targetPath);
          if (existingIdx >= 0) {
            const copy = [...prev];
            copy[existingIdx] = {
              ...copy[existingIdx],
              error: result.error ?? t(uiLocaleRef.current, "markdown.readFailed"),
              isLoading: false,
            };
            return copy;
          }
          return [
            ...prev,
            {
              filePath: targetPath,
              fileName: baseName,
              document: null,
              error: result.error ?? t(uiLocaleRef.current, "markdown.readFailed"),
              isLoading: false,
              lastReloadedAt: now,
            },
          ];
        });
        if (shouldActivate) {
          setWorkspaceState((prev) =>
            activateTabInWorkspace(prev, makeMarkdownUnifiedTabId(targetPath), targetScope, {
              switchProject: shouldSwitch,
            }),
          );
        }
      }
    },
    [recordRecentMarkdownFile],
  );

  const handleOpenMarkdownFile = useCallback(
    (
      pathOrUrl: string,
      baseFilePath?: string,
      context?: { message?: ChatMessage; fallbackProjectId?: string | null },
    ) => {
      void loadMarkdownIntoTab(pathOrUrl, {
        baseFilePath,
        switchToViewer: true,
        activateTab: true,
        message: context?.message,
        fallbackProjectId: context?.fallbackProjectId,
      });
    },
    [loadMarkdownIntoTab],
  );

  const handleOpenMarkdownDialog = useCallback(async () => {
    const filePaths = await window.conductor.markdownOpenDialog();
    if (filePaths.length === 0) return;
    void window.conductor.setLayout({ showBrowserPane: true });
    for (const filePath of filePaths) {
      await loadMarkdownIntoTab(filePath, { switchToViewer: true, activateTab: true });
    }
  }, [loadMarkdownIntoTab]);

  const handleRefreshActiveMd = useCallback(() => {
    if (!activeMdPath) return;
    const currentTab = mdTabsRef.current.find((t) => t.filePath === activeMdPath);
    const wasDirty = Boolean(currentTab?.isDirty);
    setMdTabs((prev) =>
      prev.map((t) => (t.filePath === activeMdPath ? { ...t, isLoading: true } : t)),
    );
    void loadMarkdownIntoTab(activeMdPath, {
      switchToViewer: false,
      activateTab: false,
      anchor: null,
    }).then(() => {
      if (!wasDirty) {
        setMdJustReloadedAt(Date.now());
      }
    });
  }, [activeMdPath, loadMarkdownIntoTab]);

  const handleMarkdownDraftChange = useCallback((filePath: string, nextContent: string) => {
    setMdTabs((prev) =>
      prev.map((t) => (t.filePath === filePath ? applyMarkdownDraftEdit(t, nextContent) : t)),
    );
  }, []);

  const handleChangeMarkdownViewMode = useCallback(
    (filePath: string, mode: "rendered" | "raw") => {
      setMdTabs((prev) =>
        prev.map((t) => (t.filePath === filePath ? setMarkdownTabViewMode(t, mode) : t)),
      );
    },
    [],
  );

  const handleSaveActiveMarkdown = useCallback(async () => {
    if (!activeMdPath) return;
    const tab = mdTabsRef.current.find((t) => t.filePath === activeMdPath);
    if (!tab || tab.isSaving || (!tab.isDirty && !tab.deletedOnDisk)) return;

    const targetPath = tab.filePath;
    const contentToSave = getEffectiveMarkdownContent(tab);

    setMdTabs((prev) =>
      prev.map((t) => (t.filePath === targetPath ? beginMarkdownSave(t) : t)),
    );

    try {
      const result = await window.conductor.markdownWriteFile(targetPath, contentToSave);
      if (result.ok && result.document) {
        lastSelfSavedMdDocsRef.current.set(result.document.filePath, result.document);
      }
      const savedAt = Date.now();
      setMdTabs((prev) =>
        prev.map((t) => (t.filePath === targetPath ? completeMarkdownSave(t, result, savedAt) : t)),
      );
    } catch (err) {
      const savedAt = Date.now();
      const message =
        err instanceof Error ? err.message : t(uiLocaleRef.current, "markdown.saveFailed");
      setMdTabs((prev) =>
        prev.map((t) =>
          t.filePath === targetPath
            ? completeMarkdownSave(t, { ok: false, filePath: targetPath, error: message }, savedAt)
            : t,
        ),
      );
    }
  }, [activeMdPath]);

  const handleDiscardActiveMarkdown = useCallback(async () => {
    if (!activeMdPath) return;
    const targetPath = activeMdPath;
    setMdTabs((prev) =>
      prev.map((t) => (t.filePath === targetPath ? { ...t, isLoading: true } : t)),
    );
    try {
      const result = await window.conductor.markdownReadFile(targetPath);
      const now = Date.now();
      if (result.ok && result.document) {
        setMdTabs((prev) =>
          prev.map((t) =>
            t.filePath === targetPath
              ? { ...discardMarkdownDraft(t, result.document, now), isLoading: false }
              : t,
          ),
        );
        setMdJustReloadedAt(now);
      } else {
        setMdTabs((prev) =>
          prev.map((t) =>
            t.filePath === targetPath
              ? {
                  ...discardMarkdownDraft(t),
                  error: result.error ?? t.error,
                  isLoading: false,
                }
              : t,
          ),
        );
      }
    } catch {
      setMdTabs((prev) =>
        prev.map((t) =>
          t.filePath === targetPath ? { ...discardMarkdownDraft(t), isLoading: false } : t,
        ),
      );
    }
  }, [activeMdPath]);

  const handleReloadExternalMarkdownChange = useCallback(async () => {
    if (!activeMdPath) return;
    const targetPath = activeMdPath;
    setMdTabs((prev) =>
      prev.map((t) => (t.filePath === targetPath ? { ...t, isLoading: true } : t)),
    );
    await loadMarkdownIntoTab(targetPath, {
      switchToViewer: false,
      activateTab: false,
      anchor: null,
      forceDiscardDraft: true,
    });
    setMdJustReloadedAt(Date.now());
  }, [activeMdPath, loadMarkdownIntoTab]);

  const handleDismissExternalMarkdownChange = useCallback(() => {
    if (!activeMdPath) return;
    setMdTabs((prev) =>
      prev.map((t) => (t.filePath === activeMdPath ? dismissMarkdownExternalChange(t) : t)),
    );
  }, [activeMdPath]);

  // Subscribe to main-process file watcher live-reload events
  useEffect(() => {
    return window.conductor.onMarkdownFileChanged((event) => {
      if (event.kind === "changed" && event.document) {
        const doc = event.document;
        const now = Date.now();
        const lastSelfSavedDoc = lastSelfSavedMdDocsRef.current.get(event.filePath) ?? null;
        const existing = mdTabsRef.current.find((t) => t.filePath === event.filePath);
        if (existing) {
          const preview = applyMarkdownDiskReload(existing, doc, now, { lastSelfSavedDoc });
          if (preview.didReload) {
            setMdJustReloadedAt(now);
          }
        }
        setMdTabs((prev) =>
          prev.map((t) =>
            t.filePath === event.filePath
              ? applyMarkdownDiskReload(t, doc, now, { lastSelfSavedDoc }).tab
              : t,
          ),
        );
      } else if (event.kind === "deleted") {
        const now = Date.now();
        setMdTabs((prev) =>
          prev.map((t) =>
            t.filePath === event.filePath ? applyMarkdownDiskDeleted(t, event.error, now) : t,
          ),
        );
      } else if (event.kind === "error") {
        setMdTabs((prev) =>
          prev.map((tab) =>
            tab.filePath === event.filePath
              ? {
                  ...tab,
                  error: event.error ?? t(uiLocaleRef.current, "markdown.reloadFailed"),
                  isLoading: false,
                }
              : tab,
          ),
        );
      }
    });
  }, []);

  // Manage active watcher lifecycle cleanly when switching tabs or closing pane
  useEffect(() => {
    let cancelled = false;
    if (isMarkdownPaneVisible && activeMdPath && mdAutoReload) {
      void window.conductor.markdownWatchFile(activeMdPath).then((res) => {
        if (!cancelled) {
          setMdIsWatching(Boolean(res?.ok));
        }
      });
    } else {
      setMdIsWatching(false);
      void window.conductor.markdownUnwatch();
    }

    return () => {
      cancelled = true;
      void window.conductor.markdownUnwatch();
    };
  }, [isMarkdownPaneVisible, activeMdPath, mdAutoReload]);

  const loadImageTabFromDisk = useCallback(async (tabId: string, pathOrUrl: string) => {
    imageDiskFallbackAttemptedRef.current.add(tabId);
    setImageTabs((prev) =>
      prev.map((t) => (t.id === tabId ? { ...t, isLoading: true, error: null } : t)),
    );
    try {
      const res = await window.conductor.imageReadFile(pathOrUrl);
      if (res.ok && res.dataUrl) {
        setImageTabs((prev) =>
          prev.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  src: res.dataUrl!,
                  fileName: res.fileName ?? t.fileName,
                  imagePath: res.filePath || t.imagePath,
                  isLoading: false,
                  error: null,
                }
              : t,
          ),
        );
      } else {
        setImageTabs((prev) =>
          prev.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  isLoading: false,
                  error: res.error ?? "画像を読み込めませんでした。",
                }
              : t,
          ),
        );
      }
    } catch (err) {
      setImageTabs((prev) =>
        prev.map((t) =>
          t.id === tabId
            ? {
                ...t,
                isLoading: false,
                error: err instanceof Error ? err.message : "画像を読み込めませんでした。",
              }
            : t,
        ),
      );
    }
  }, []);

  const openImageAttachmentInRightPane = useCallback(
    (
      attachment: ChatAttachment,
      context?: {
        message?: ChatMessage;
        draftText?: string;
        draftMentions?: ExplicitMentionTarget[];
        projectId?: string | null;
      },
    ) => {
      if (!isViewableImageAttachment(attachment)) return;
      const { tab, localPathToLoad } = buildImageTabFromAttachment(attachment);
      const upserted = upsertImageTab(imageTabsRef.current, tab);
      imageTabsRef.current = upserted.tabs;

      const active = upserted.tabs.find((t) => t.id === upserted.activeTabId);
      const needsDiskLoad = Boolean(!active?.src && localPathToLoad);

      const snap = snapshotRef.current;
      const projects = snap?.projects ?? [];
      const tasks = snap?.tasks ?? [];
      const pathProject = attachment.imagePath
        ? inferProjectFromFilePath(attachment.imagePath, projects, tasks)
        : null;
      const explicitProject = context?.projectId
        ? toProjectScopeKey(context.projectId, projects)
        : null;
      const messageProject = context?.message
        ? inferProjectFromMessage(context.message, projects, tasks)
        : null;
      const draftProject =
        context?.draftText || (context?.draftMentions && context.draftMentions.length > 0)
          ? resolveProjectFromChatText(
              context?.draftText ?? "",
              projects,
              tasks,
              context?.draftMentions,
            )
          : null;
      const targetScope: ProjectScopeKey =
        pathProject?.id ??
        (explicitProject && explicitProject !== GENERAL_PROJECT_SCOPE ? explicitProject : null) ??
        messageProject?.id ??
        draftProject?.id ??
        workspaceStateRef.current.activeProjectScope;

      setImageTabs(upserted.tabs);
      setWorkspaceState((prev) =>
        activateTabInWorkspace(prev, makeImageUnifiedTabId(upserted.activeTabId), targetScope, {
          switchProject: true,
        }),
      );
      void window.conductor.setLayout({ showBrowserPane: true });

      if (needsDiskLoad && localPathToLoad) {
        void loadImageTabFromDisk(upserted.activeTabId, localPathToLoad);
      }
    },
    [loadImageTabFromDisk],
  );

  const loadLightboxImageFromDisk = useCallback(async (requestId: number, pathOrUrl: string) => {
    setLightboxImage((prev) =>
      prev && prev.requestId === requestId
        ? {
            ...prev,
            diskFallbackAttempted: true,
            tab: { ...prev.tab, isLoading: true, error: null },
          }
        : prev,
    );
    try {
      const res = await window.conductor.imageReadFile(pathOrUrl);
      if (res.ok && res.dataUrl) {
        setLightboxImage((prev) =>
          prev && prev.requestId === requestId
            ? {
                ...prev,
                tab: {
                  ...prev.tab,
                  src: res.dataUrl!,
                  fileName: res.fileName ?? prev.tab.fileName,
                  imagePath: res.filePath || prev.tab.imagePath,
                  isLoading: false,
                  error: null,
                },
              }
            : prev,
        );
      } else {
        setLightboxImage((prev) =>
          prev && prev.requestId === requestId
            ? {
                ...prev,
                tab: {
                  ...prev.tab,
                  isLoading: false,
                  error: res.error ?? "画像を読み込めませんでした。",
                },
              }
            : prev,
        );
      }
    } catch (err) {
      setLightboxImage((prev) =>
        prev && prev.requestId === requestId
          ? {
              ...prev,
              tab: {
                ...prev.tab,
                isLoading: false,
                error: err instanceof Error ? err.message : "画像を読み込めませんでした。",
              },
            }
          : prev,
      );
    }
  }, []);

  const handleOpenImageAttachment = useCallback(
    (
      attachment: ChatAttachment,
      context?: {
        message?: ChatMessage;
        draftText?: string;
        draftMentions?: ExplicitMentionTarget[];
        projectId?: string | null;
      },
    ) => {
      if (!isViewableImageAttachment(attachment)) return;
      const { tab, localPathToLoad } = buildImageTabFromAttachment(attachment);
      const requestId = lightboxRequestIdRef.current + 1;
      lightboxRequestIdRef.current = requestId;
      const needsDiskLoad = Boolean(!tab.src && localPathToLoad);

      setLightboxImage({
        requestId,
        attachment,
        context,
        tab,
        diskFallbackAttempted: needsDiskLoad,
      });

      if (needsDiskLoad && localPathToLoad) {
        void loadLightboxImageFromDisk(requestId, localPathToLoad);
      }
    },
    [loadLightboxImageFromDisk],
  );

  const handleCloseLightbox = useCallback(() => {
    lightboxRequestIdRef.current += 1;
    setLightboxImage(null);
  }, []);

  const handleOpenLightboxInRightPane = useCallback(() => {
    if (!lightboxImage) return;
    const mergedAttachment = mergeLoadedImageIntoAttachment(
      lightboxImage.attachment,
      lightboxImage.tab,
    );
    const context = lightboxImage.context;
    lightboxRequestIdRef.current += 1;
    setLightboxImage(null);
    setSelectedTaskId(null);
    openImageAttachmentInRightPane(mergedAttachment, context);
  }, [lightboxImage, openImageAttachmentInRightPane]);

  const handleRetryLightboxImage = useCallback(() => {
    if (!lightboxImage?.tab.imagePath) return;
    void loadLightboxImageFromDisk(lightboxImage.requestId, lightboxImage.tab.imagePath);
  }, [lightboxImage, loadLightboxImageFromDisk]);

  const handleLightboxImageLoadError = useCallback(() => {
    if (!lightboxImage) return;
    if (lightboxImage.tab.imagePath && !lightboxImage.diskFallbackAttempted) {
      void loadLightboxImageFromDisk(lightboxImage.requestId, lightboxImage.tab.imagePath);
      return;
    }
    setLightboxImage((prev) =>
      prev && prev.requestId === lightboxImage.requestId
        ? {
            ...prev,
            tab: { ...prev.tab, isLoading: false, error: "画像データの読み込みに失敗しました。" },
          }
        : prev,
    );
  }, [lightboxImage, loadLightboxImageFromDisk]);

  const handleRetryImageTab = useCallback(
    (tabId: string) => {
      const target = imageTabsRef.current.find((t) => t.id === tabId);
      if (!target?.imagePath) return;
      void loadImageTabFromDisk(tabId, target.imagePath);
    },
    [loadImageTabFromDisk],
  );

  const handleOpenMarkdownImage = useCallback(
    (
      image: MarkdownOpenedImage,
      context?: { message?: ChatMessage; projectId?: string | null },
    ) => {
      const fallbackProjectId = context?.projectId ?? activeProjectIdRef.current ?? null;
      handleOpenImageAttachment(buildAttachmentFromMarkdownImage(image), {
        message: context?.message,
        projectId: fallbackProjectId,
      });
    },
    [handleOpenImageAttachment],
  );

  const handleImageLoadError = useCallback(
    (tabId: string) => {
      const target = imageTabsRef.current.find((t) => t.id === tabId);
      if (target?.imagePath && !imageDiskFallbackAttemptedRef.current.has(tabId)) {
        void loadImageTabFromDisk(tabId, target.imagePath);
        return;
      }
      setImageTabs((prev) =>
        prev.map((t) =>
          t.id === tabId
            ? { ...t, isLoading: false, error: "画像データの読み込みに失敗しました。" }
            : t,
        ),
      );
    },
    [loadImageTabFromDisk],
  );

  const loadCodeFileIntoTab = useCallback(
    async (
      filePath: string,
      options?: {
        rootPath?: string;
        switchToViewer?: boolean;
        activateTab?: boolean;
        fallbackProjectId?: string | null;
        highlightLine?: number | null;
        highlightEndLine?: number | null;
      },
    ) => {
      const shouldSwitch = options?.switchToViewer !== false;
      const shouldActivate = options?.activateTab !== false;

      if (shouldSwitch) {
        void window.conductor.setLayout({ showBrowserPane: true });
      }

      const baseName = filePath.split(/[/\\]/).pop() || filePath;
      const snap = snapshotRef.current;
      const projects = snap?.projects ?? [];
      const tasks = snap?.tasks ?? [];

      const pathProject = inferProjectFromFilePath(filePath, projects, tasks);
      const fallbackProject = options?.fallbackProjectId
        ? toProjectScopeKey(options.fallbackProjectId, projects)
        : null;
      const targetScope: ProjectScopeKey =
        pathProject?.id ??
        (fallbackProject && fallbackProject !== GENERAL_PROJECT_SCOPE ? fallbackProject : null) ??
        workspaceStateRef.current.activeProjectScope;

      // Insert/mark tab loading immediately for snappy feedback
      setCodeTabs((prev) => {
        const existingIdx = prev.findIndex((t) => t.filePath === filePath);
        if (existingIdx >= 0) {
          const copy = [...prev];
          copy[existingIdx] = {
            ...copy[existingIdx],
            rootPath: options?.rootPath,
            isLoading: true,
            highlightLine: options?.highlightLine ?? null,
            highlightEndLine: options?.highlightEndLine ?? options?.highlightLine ?? null,
          };
          return copy;
        }
        return [
          ...prev,
          {
            filePath,
            fileName: baseName,
            rootPath: options?.rootPath,
            document: null,
            error: null,
            isLoading: true,
            lastReloadedAt: null,
            highlightLine: options?.highlightLine ?? null,
            highlightEndLine: options?.highlightEndLine ?? options?.highlightLine ?? null,
          },
        ];
      });

      if (shouldActivate) {
        setWorkspaceState((prev) =>
          activateTabInWorkspace(prev, makeCodeUnifiedTabId(filePath), targetScope, {
            switchProject: shouldSwitch,
          }),
        );
      }

      try {
        const result = await window.conductor.fsReadTextFile(
          filePath,
          options?.rootPath ? { rootPath: options.rootPath } : undefined,
        );
        const now = Date.now();
        if (result.ok && result.document) {
          const doc = result.document;
          setCodeTabs((prev) =>
            prev.map((t) =>
              t.filePath === filePath
                ? {
                    ...t,
                    fileName: doc.fileName,
                    document: doc,
                    error: null,
                    isBinary: false,
                    isTooLarge: false,
                    isLoading: false,
                    lastReloadedAt: now,
                  }
                : t,
            ),
          );
        } else {
          setCodeTabs((prev) =>
            prev.map((t) =>
              t.filePath === filePath
                ? {
                    ...t,
                    error: result.error ?? "ファイルを読み込めませんでした。",
                    isBinary: Boolean(result.isBinary),
                    isTooLarge: Boolean(result.isTooLarge),
                    isLoading: false,
                    lastReloadedAt: now,
                  }
                : t,
            ),
          );
        }
      } catch (err) {
        const msg = formatFileTreeIpcError(err, "ファイルを読み込めませんでした。");
        setCodeTabs((prev) =>
          prev.map((t) =>
            t.filePath === filePath
              ? {
                  ...t,
                  error: msg,
                  isLoading: false,
                  lastReloadedAt: Date.now(),
                }
              : t,
          ),
        );
      }
    },
    [],
  );

  const handleOpenProjectFile = useCallback(
    (entry: ProjectFileEntry) => {
      if (entry.isDirectory) return;
      const kind = entry.fileKind ?? classifyProjectFile(entry.path);
      const fallbackProjectId = activeProjectItem.project?.id ?? null;

      if (kind === "markdown") {
        handleOpenMarkdownFile(entry.path, undefined, { fallbackProjectId });
        return;
      }
      if (kind === "image") {
        openImageAttachmentInRightPane(
          {
            id: `file-image:${entry.path}`,
            kind: "image",
            label: entry.name,
            imagePath: entry.path,
          },
          { projectId: fallbackProjectId },
        );
        return;
      }
      void loadCodeFileIntoTab(entry.path, {
        rootPath: activeProjectItem.path ?? undefined,
        switchToViewer: true,
        activateTab: true,
        fallbackProjectId,
      });
    },
    [
      activeProjectItem.path,
      activeProjectItem.project?.id,
      handleOpenMarkdownFile,
      openImageAttachmentInRightPane,
      loadCodeFileIntoTab,
    ],
  );

  const handleRefreshActiveCode = useCallback(() => {
    if (!activeCodePath) return;
    void loadCodeFileIntoTab(activeCodePath, {
      rootPath: activeCodeRootPath,
      switchToViewer: false,
      activateTab: false,
    });
  }, [activeCodePath, activeCodeRootPath, loadCodeFileIntoTab]);

  const handleCloseRightPane = useCallback(() => {
    hideBrowserBounds();
    void window.conductor.setLayout({ showBrowserPane: false });
  }, []);

  const handleNewBrowserTab = useCallback(async () => {
    const scope = workspaceStateRef.current.activeProjectScope;
    const browserProjectId = scopeKeyToBrowserProjectId(scope);
    void window.conductor.setLayout({ showBrowserPane: true });
    const newTabId = await window.conductor.browserNewTab("", browserProjectId);
    if (typeof newTabId === "string" && newTabId) {
      seenBrowserTabIdsRef.current?.add(newTabId);
      setWorkspaceState((prev) =>
        activateTabInWorkspace(prev, makeBrowserUnifiedTabId(newTabId), scope, {
          switchProject: true,
        }),
      );
    }
  }, []);

  const handleNewTerminalTab = useCallback(async () => {
    const scope = workspaceStateRef.current.activeProjectScope;
    const projects = snapshotRef.current?.projects ?? [];
    const activeProject =
      scope !== GENERAL_PROJECT_SCOPE ? (projects.find((p) => p.id === scope) ?? null) : null;
    const initialCwd = activeProject?.path ?? null;
    const projectId = activeProject?.id ?? null;

    const nextSeq = (terminalSeqByScopeRef.current.get(scope) ?? 0) + 1;
    terminalSeqByScopeRef.current.set(scope, nextSeq);

    const sessionId = `term-${crypto.randomUUID()}`;
    const defaultLabel = t(uiLocaleRef.current, "terminal.defaultTitle");
    const placeholderTab: TerminalTab = {
      id: sessionId,
      title: buildTerminalTabTitle(null, nextSeq, defaultLabel),
      cwd: initialCwd ?? "",
      shell: null,
      shellName: null,
      pid: null,
      backend: null,
      projectId,
      status: "starting",
      exitCode: null,
      error: null,
      sequenceNumber: nextSeq,
    };

    hideBrowserBounds();
    void window.conductor.setLayout({ showBrowserPane: true });
    setTerminalTabs((prev) => [...prev, placeholderTab]);
    setWorkspaceState((prev) =>
      activateTabInWorkspace(prev, makeTerminalUnifiedTabId(sessionId), scope, {
        switchProject: true,
      }),
    );

    try {
      const result = await window.conductor.terminalCreate({
        id: sessionId,
        cwd: initialCwd,
        projectId,
      });

      // If user closed the tab while the shell was starting, kill the newly created PTY immediately
      if (!terminalTabsRef.current.some((tab) => tab.id === sessionId)) {
        if (result.ok && result.session) {
          void window.conductor.terminalClose(result.session.id);
        }
        terminalOutputStore.delete(sessionId);
        return;
      }

      if (result.ok && result.session) {
        const session = result.session;
        setTerminalTabs((prev) =>
          prev.map((tab) =>
            tab.id === sessionId
              ? {
                  ...tab,
                  title: buildTerminalTabTitle(session.shellName, tab.sequenceNumber, defaultLabel),
                  cwd: session.cwd,
                  shell: session.shell,
                  shellName: session.shellName,
                  pid: session.pid,
                  backend: session.backend,
                  status: "running",
                  exitCode: null,
                  error: null,
                }
              : tab,
          ),
        );
      } else {
        setTerminalTabs((prev) =>
          prev.map((tab) =>
            tab.id === sessionId
              ? {
                  ...tab,
                  status: "error",
                  error: result.error ?? t(uiLocaleRef.current, "terminal.startFailed"),
                }
              : tab,
          ),
        );
      }
    } catch (err) {
      setTerminalTabs((prev) =>
        prev.map((tab) =>
          tab.id === sessionId
            ? {
                ...tab,
                status: "error",
                error:
                  err instanceof Error
                    ? err.message
                    : t(uiLocaleRef.current, "terminal.startFailed"),
              }
            : tab,
        ),
      );
    }
  }, []);

  const handleRestartTerminalTab = useCallback(async (tabId: string) => {
    const existing = terminalTabsRef.current.find((tab) => tab.id === tabId);
    if (!existing) return;

    await window.conductor.terminalClose(tabId);
    terminalOutputStore.clearBuffer(tabId);

    setTerminalTabs((prev) =>
      prev.map((tab) =>
        tab.id === tabId
          ? { ...tab, status: "starting", exitCode: null, error: null, pid: null }
          : tab,
      ),
    );

    const defaultLabel = t(uiLocaleRef.current, "terminal.defaultTitle");
    try {
      const result = await window.conductor.terminalCreate({
        id: tabId,
        cwd: existing.cwd || null,
        projectId: existing.projectId,
      });

      if (!terminalTabsRef.current.some((tab) => tab.id === tabId)) {
        if (result.ok && result.session) {
          void window.conductor.terminalClose(result.session.id);
        }
        terminalOutputStore.delete(tabId);
        return;
      }

      if (result.ok && result.session) {
        const session = result.session;
        setTerminalTabs((prev) =>
          prev.map((tab) =>
            tab.id === tabId
              ? {
                  ...tab,
                  title: buildTerminalTabTitle(session.shellName, tab.sequenceNumber, defaultLabel),
                  cwd: session.cwd,
                  shell: session.shell,
                  shellName: session.shellName,
                  pid: session.pid,
                  backend: session.backend,
                  status: "running",
                  exitCode: null,
                  error: null,
                }
              : tab,
          ),
        );
      } else {
        setTerminalTabs((prev) =>
          prev.map((tab) =>
            tab.id === tabId
              ? {
                  ...tab,
                  status: "error",
                  error: result.error ?? t(uiLocaleRef.current, "terminal.startFailed"),
                }
              : tab,
          ),
        );
      }
    } catch (err) {
      setTerminalTabs((prev) =>
        prev.map((tab) =>
          tab.id === tabId
            ? {
                ...tab,
                status: "error",
                error:
                  err instanceof Error
                    ? err.message
                    : t(uiLocaleRef.current, "terminal.startFailed"),
              }
            : tab,
        ),
      );
    }
  }, []);

  const handleOpenUrlInBrowser = useCallback(
    async (
      url: string,
      options?: {
        task?: AgentTask | null;
        message?: ChatMessage | null;
        projectId?: string | null;
        newTab?: boolean;
      },
    ) => {
      const snap = snapshotRef.current;
      const projects = snap?.projects ?? [];
      const tasks = snap?.tasks ?? [];

      const explicitScope = options?.projectId
        ? toProjectScopeKey(options.projectId, projects)
        : null;
      const filePathProject = /^file:\/\//i.test(url.trim())
        ? inferProjectFromFilePath(url, projects, tasks)
        : null;
      const taskProject = inferProjectFromTask(options?.task, projects);
      const messageProject = inferProjectFromMessage(options?.message, projects, tasks);

      const targetScope: ProjectScopeKey =
        (explicitScope && explicitScope !== GENERAL_PROJECT_SCOPE ? explicitScope : null) ??
        filePathProject?.id ??
        taskProject?.id ??
        messageProject?.id ??
        workspaceStateRef.current.activeProjectScope;

      const browserProjectId = scopeKeyToBrowserProjectId(targetScope);
      void window.conductor.setLayout({ showBrowserPane: true });

      const normalizedTarget = normalizeUrlForCompare(url);
      const projectBrowserTabs = (snap?.browserTabs ?? []).filter(
        (bt) => toProjectScopeKey(bt.projectId, projects) === targetScope,
      );

      if (!options?.newTab) {
        const exactMatch = projectBrowserTabs.find(
          (bt) => bt.url && normalizeUrlForCompare(bt.url) === normalizedTarget,
        );
        if (exactMatch) {
          void window.conductor.browserSelectTab(exactMatch.id);
          setWorkspaceState((prev) =>
            activateTabInWorkspace(prev, makeBrowserUnifiedTabId(exactMatch.id), targetScope, {
              switchProject: true,
            }),
          );
          return;
        }

        const blankTab = projectBrowserTabs.find((bt) => !bt.url);
        if (blankTab) {
          await window.conductor.browserSelectTab(blankTab.id);
          await window.conductor.browserNavigate(url, false, browserProjectId);
          setWorkspaceState((prev) =>
            activateTabInWorkspace(prev, makeBrowserUnifiedTabId(blankTab.id), targetScope, {
              switchProject: true,
            }),
          );
          return;
        }
      }

      const newTabId = await window.conductor.browserNewTab(url, browserProjectId);
      if (typeof newTabId === "string" && newTabId) {
        seenBrowserTabIdsRef.current?.add(newTabId);
        setWorkspaceState((prev) =>
          activateTabInWorkspace(prev, makeBrowserUnifiedTabId(newTabId), targetScope, {
            switchProject: true,
          }),
        );
      } else {
        setWorkspaceState((prev) => switchActiveProjectScope(prev, targetScope));
      }
    },
    [],
  );

  const handleNavigateActiveBrowser = useCallback(async (url: string, newTab = false) => {
    const scope = workspaceStateRef.current.activeProjectScope;
    const browserProjectId = scopeKeyToBrowserProjectId(scope);
    if (newTab) {
      const newTabId = await window.conductor.browserNewTab(url, browserProjectId);
      if (typeof newTabId === "string" && newTabId) {
        seenBrowserTabIdsRef.current?.add(newTabId);
        setWorkspaceState((prev) =>
          activateTabInWorkspace(prev, makeBrowserUnifiedTabId(newTabId), scope, {
            switchProject: true,
          }),
        );
      }
      return;
    }
    await window.conductor.browserNavigate(url, false, browserProjectId);
  }, []);

  const handleSelectUnifiedTab = useCallback(
    (tab: UnifiedRightPaneTab) => {
      setWorkspaceState((prev) => selectTabInWorkspace(prev, tab.id));
      if (tab.kind === "browser") {
        void window.conductor.browserSelectTab(tab.browserTab.id);
      } else if (tab.kind === "markdown") {
        // Re-read on tab focus so edits made while tab was inactive are reflected immediately
        void loadMarkdownIntoTab(tab.markdownTab.filePath, {
          switchToViewer: false,
          activateTab: false,
          anchor: null,
        });
      }
    },
    [loadMarkdownIntoTab],
  );

  const handleCloseUnifiedTab = useCallback((tab: UnifiedRightPaneTab) => {
    const { nextState, nextActiveTabId } = closeTabInWorkspace(workspaceStateRef.current, tab.id);
    setWorkspaceState(nextState);

    if (tab.kind === "browser") {
      void window.conductor.browserCloseTab(tab.browserTab.id);
    } else if (tab.kind === "markdown") {
      lastSelfSavedMdDocsRef.current.delete(tab.markdownTab.filePath);
      setMdTabs((prev) => prev.filter((t) => t.filePath !== tab.markdownTab.filePath));
    } else if (tab.kind === "code") {
      setCodeTabs((prev) => prev.filter((t) => t.filePath !== tab.codeTab.filePath));
    } else if (tab.kind === "terminal") {
      void window.conductor.terminalClose(tab.terminalTab.id);
      terminalOutputStore.delete(tab.terminalTab.id);
      setTerminalTabs((prev) => prev.filter((t) => t.id !== tab.terminalTab.id));
    } else if (tab.kind === "image") {
      imageDiskFallbackAttemptedRef.current.delete(tab.imageTab.id);
      setImageTabs((prev) => {
        const next = prev.filter((t) => t.id !== tab.imageTab.id);
        imageTabsRef.current = next;
        return next;
      });
    }

    const parsedNext = nextActiveTabId ? parseUnifiedTabId(nextActiveTabId) : null;
    if (parsedNext?.kind === "browser") {
      void window.conductor.browserSelectTab(parsedNext.rawId);
    } else {
      hideBrowserBounds();
    }
  }, []);

  const handleSelectProjectScope = useCallback((scopeKey: ProjectScopeKey) => {
    setWorkspaceState((prev) => switchActiveProjectScope(prev, scopeKey));
  }, []);

  const captureScreenshot = useCallback(async () => {
    const att = await window.conductor.browserCaptureScreenshot();
    if (att) {
      updateAttachments((prev) => [...prev, att]);
    }
  }, [updateAttachments]);

  const attachConsoleErrors = useCallback(async () => {
    const att = await window.conductor.browserGetConsoleAttachment();
    if (att) {
      updateAttachments((prev) => [...prev, att]);
    }
  }, [updateAttachments]);

  const handleToggleElementPicker = useCallback(() => {
    void window.conductor.setLayout({ showBrowserPane: true });
    if (activeUnifiedTab?.kind !== "browser") {
      const firstBrowserTab = activeProjectTabs.find((t) => t.kind === "browser");
      if (firstBrowserTab && firstBrowserTab.kind === "browser") {
        setWorkspaceState((prev) => selectTabInWorkspace(prev, firstBrowserTab.id));
        void window.conductor.browserSelectTab(firstBrowserTab.browserTab.id).then(() => {
          void window.conductor.browserToggleElementPicker();
        });
        return;
      }
    }
    void window.conductor.browserToggleElementPicker();
  }, [activeUnifiedTab, activeProjectTabs]);

  const handleToggleMarkdownViewer = useCallback(() => {
    const snap = snapshotRef.current;
    if (!snap) return;
    if (!snap.showBrowserPane) {
      void window.conductor.setLayout({ showBrowserPane: true });
    }
    const existingMdTab = activeProjectTabs.find((t) => t.kind === "markdown");
    if (existingMdTab && activeUnifiedTab?.kind !== "markdown") {
      handleSelectUnifiedTab(existingMdTab);
      return;
    }
    void handleOpenMarkdownDialog();
  }, [activeProjectTabs, activeUnifiedTab?.kind, handleSelectUnifiedTab, handleOpenMarkdownDialog]);

  // Global keyboard shortcuts from macOS menu
  useEffect(() => {
    return window.conductor.onShortcut((action) => {
      const snap = snapshotRef.current;
      if (!snap) return;
      switch (action) {
        case "toggle-sidebar":
          void window.conductor.setLayout({ showTaskSidebar: !snap.showTaskSidebar });
          break;
        case "toggle-browser":
          if (snap.showBrowserPane) {
            handleCloseRightPane();
          } else {
            void window.conductor.setLayout({ showBrowserPane: true });
          }
          break;
        case "toggle-markdown-viewer":
          handleToggleMarkdownViewer();
          break;
        case "new-terminal":
          void handleNewTerminalTab();
          break;
        case "open-markdown-file":
          void handleOpenMarkdownDialog();
          break;
        case "new-chat":
          setNewChatConfirmTrigger((n) => n + 1);
          break;
        case "add-project":
          void window.conductor.addProjectDialog();
          break;
        case "scan-directory":
          void window.conductor.scanDirectoryDialog();
          break;
        case "toggle-picker":
          handleToggleElementPicker();
          break;
        case "capture-screenshot":
          void captureScreenshot();
          break;
        case "check-updates":
          setDismissedUpdateTag(null);
          setSettingsModalTab("general");
          break;
        case "open-inbox":
          setInboxModalTab((prev) => (prev === null ? "inbox" : null));
          break;
        case "open-desktop-pet-settings":
          setSettingsModalTab((prev) => (prev === "pet" ? null : "pet"));
          break;
      }
    });
  }, [
    captureScreenshot,
    handleToggleMarkdownViewer,
    handleOpenMarkdownDialog,
    handleNewTerminalTab,
    handleToggleElementPicker,
    handleCloseRightPane,
  ]);

  const handleStartLeftResize = useDragResize({
    axis: "x",
    onStart: () => {
      leftResizeStartWidthRef.current = leftWidthRef.current;
    },
    onResize: (dx) => {
      setLeftWidth(Math.min(420, Math.max(210, leftResizeStartWidthRef.current + dx)));
    },
  });

  const handleStartRightResize = useDragResize({
    axis: "x",
    onStart: () => {
      rightResizeStartWidthRef.current = rightWidthRef.current;
    },
    onResize: (dx) => {
      const maxRight = Math.max(420, window.innerWidth * 0.62);
      setRightWidth(Math.min(maxRight, Math.max(320, rightResizeStartWidthRef.current - dx)));
    },
  });

  const handleSend = useCallback(
    (submittedText?: string) => {
      const snap = snapshotRef.current;
      if (!snap) return;
      const text = submittedText ?? "";
      const atts = [...attachmentsRef.current];
      const mentions = [...selectedMentionsRef.current];
      if (!text.trim() && atts.length === 0) return;

      updateAttachments([]);
      updateSelectedMentions([]);
      setJumpRequest(null);

      // Automatically switch the right-pane project scope when the user mentions a project or task
      const mentionedProject = resolveProjectFromChatText(
        text,
        snap.projects,
        snap.tasks,
        mentions,
      );
      if (mentionedProject) {
        setWorkspaceState((prev) => switchActiveProjectScope(prev, mentionedProject.id));
      }

      void window.conductor.sendMessage({
        text,
        attachments: atts,
        ...(mentions.length > 0 ? { mentions } : {}),
      });
    },
    [updateAttachments, updateSelectedMentions],
  );

  const handleAttachCurrentUrl = useCallback(() => {
    const snap = snapshotRef.current;
    if (!snap) return;
    const firstBrowserWithUrl = activeProjectTabs.find(
      (t): t is Extract<UnifiedRightPaneTab, { kind: "browser" }> =>
        t.kind === "browser" && Boolean(t.browserTab.url),
    );
    const activeBrowser =
      (activeUnifiedTab?.kind === "browser" ? activeUnifiedTab.browserTab : null) ??
      firstBrowserWithUrl?.browserTab ??
      snap.browserTabs.find((t) => t.id === snap.activeBrowserTabId) ??
      null;
    if (!activeBrowser?.url) return;
    updateAttachments((prev) => [
      ...prev,
      {
        id: crypto.randomUUID(),
        kind: "browserURL",
        label: activeBrowser.title || activeBrowser.url,
        url: activeBrowser.url,
        metadataText: `[Current In-App Browser URL: ${activeBrowser.url} (${activeBrowser.title})]`,
      },
    ]);
  }, [activeProjectTabs, activeUnifiedTab, updateAttachments]);

  const handleAttachMarkdownFile = useCallback(
    (filePath: string, fileName: string) => {
      updateAttachments((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          kind: "taskRef",
          label: `MD: ${fileName}`,
          metadataText: `[Referenced Local Markdown File path="${filePath}"]`,
        },
      ]);
    },
    [updateAttachments],
  );

  const handleAttachCodeFile = useCallback(
    (filePath: string, fileName: string) => {
      updateAttachments((prev) => [
        ...prev,
        {
          id: crypto.randomUUID(),
          kind: "taskRef",
          label: `File: ${fileName}`,
          metadataText: `[Referenced Local File path="${filePath}"]`,
        },
      ]);
    },
    [updateAttachments],
  );

  const handleAddMention = useCallback(
    (target: ExplicitMentionTarget) => {
      updateSelectedMentions((prev) => addExplicitMentionTarget(prev, target));
    },
    [updateSelectedMentions],
  );

  const handleRemoveMention = useCallback(
    (target: MentionChipRemovalTarget) => {
      updateSelectedMentions((prev) => removeExplicitMentionTarget(prev, target));
    },
    [updateSelectedMentions],
  );

  const handleMentionProject = useCallback(
    (proj: Project) => {
      handleAddMention({
        kind: "project",
        projectId: proj.id,
        projectName: proj.name,
        projectPath: proj.path,
        projectColorHex: proj.colorHex,
      });
    },
    [handleAddMention],
  );

  const handleMentionTask = useCallback(
    (task: AgentTask) => {
      const projects = snapshotRef.current?.projects ?? [];
      const taskProject = projects.find(
        (p) =>
          (task.projectId && p.id === task.projectId) ||
          p.name.toLowerCase() === task.projectName.toLowerCase(),
      );
      handleAddMention({
        kind: "task",
        taskId: task.id,
        taskNumber: task.taskNumber,
        taskTitle: task.title,
        taskStatus: task.status,
        projectId: taskProject?.id ?? task.projectId,
        projectName: task.projectName || taskProject?.name || "",
        projectPath: task.projectPath ?? taskProject?.path ?? null,
        projectColorHex: taskProject?.colorHex ?? "#6366F1",
      });
    },
    [handleAddMention],
  );

  const handleUpdateTaskStatus = useCallback(
    (taskId: string, status: AgentTaskStatus, options?: { force?: boolean }) =>
      window.conductor.updateTaskStatus(taskId, status, options),
    [],
  );

  const handleAddProjectDialog = useCallback(() => {
    void window.conductor.addProjectDialog();
  }, []);

  const handleScanDirectoryDialog = useCallback(() => {
    void window.conductor.scanDirectoryDialog();
  }, []);

  const handleRescanProjects = useCallback(() => {
    void window.conductor.rescanProjects();
  }, []);

  const handleRemoveProject = useCallback((id: string) => {
    setSelectedProjectId((prev) => (prev === id ? null : prev));
    void window.conductor.removeProject(id);
  }, []);

  const handleOpenPreviewUrl = useCallback(
    (url: string, task?: AgentTask) => {
      void handleOpenUrlInBrowser(url, { task });
    },
    [handleOpenUrlInBrowser],
  );

  const handleStopWorker = useCallback((id: string) => {
    void window.conductor.stopTaskWorker(id);
  }, []);

  const handleDeleteTask = useCallback((id: string) => {
    setSelectedTaskId((prev) => (prev === id ? null : prev));
    void window.conductor.deleteTask(id);
  }, []);

  const handleLandTask = useCallback((id: string, opts?: { createPr?: boolean }) => {
    void window.conductor.landTask(id, opts);
  }, []);

  const handleRemoveAttachment = useCallback(
    (id: string) => {
      updateAttachments((prev) => prev.filter((a) => a.id !== id));
    },
    [updateAttachments],
  );

  const handleAddAttachment = useCallback(
    (att: ChatAttachment) => {
      updateAttachments((prev) => [...prev, att]);
    },
    [updateAttachments],
  );

  const handleStopMessage = useCallback((id: string) => {
    void window.conductor.stopMessage(id);
  }, []);

  const handleStopAllResponders = useCallback(() => {
    void window.conductor.stopAllResponders();
  }, []);

  const handleNewChat = useCallback(() => {
    updateSelectedMentions([]);
    void window.conductor.startFreshChat();
  }, [updateSelectedMentions]);

  const handleSelectChatSession = useCallback((id: string) => {
    void window.conductor.selectChatSession(id);
  }, []);

  const handleDeleteChatSession = useCallback((id: string) => {
    void window.conductor.deleteChatSession(id);
  }, []);

  const handleToggleSidebar = useCallback(() => {
    const snap = snapshotRef.current;
    if (!snap) return;
    void window.conductor.setLayout({ showTaskSidebar: !snap.showTaskSidebar });
  }, []);

  const handleToggleBrowserPane = useCallback(() => {
    const snap = snapshotRef.current;
    if (!snap) return;
    if (snap.showBrowserPane) {
      handleCloseRightPane();
    } else {
      void window.conductor.setLayout({ showBrowserPane: true });
    }
  }, [handleCloseRightPane]);

  const handleOpenChatUrl = useCallback(
    (url: string, ctx?: { message?: ChatMessage }) => {
      void handleOpenUrlInBrowser(url, { message: ctx?.message });
    },
    [handleOpenUrlInBrowser],
  );

  const handleOpenChatUrlNewTab = useCallback(
    (url: string, ctx?: { message?: ChatMessage }) => {
      void handleOpenUrlInBrowser(url, { message: ctx?.message, newTab: true });
    },
    [handleOpenUrlInBrowser],
  );

  const handleOpenExternalUrl = useCallback((url: string) => {
    if (window.conductor?.openExternalUrl) {
      void window.conductor.openExternalUrl(url);
    } else if (typeof window !== "undefined") {
      window.open(url, "_blank", "noopener,noreferrer");
    }
  }, []);

  const handleCaptureScreenshotClick = useCallback(() => {
    void captureScreenshot();
  }, [captureScreenshot]);

  const handleAttachConsoleErrorsClick = useCallback(() => {
    void attachConsoleErrors();
  }, [attachConsoleErrors]);

  const handlePickLocalImages = useCallback(async () => {
    const imgs = await window.conductor.pickLocalImages();
    if (imgs.length > 0) updateAttachments((prev) => [...prev, ...imgs]);
  }, [updateAttachments]);

  const handlePasteImage = useCallback(
    async (base64: string) => {
      const att = await window.conductor.savePastedImage(base64);
      if (att) updateAttachments((prev) => [...prev, att]);
    },
    [updateAttachments],
  );

  const handleReconnect = useCallback(() => {
    void window.conductor.reconnect();
  }, []);

  const handleDismissError = useCallback(() => {
    void window.conductor.dismissError();
  }, []);

  const handleSetChatProvider = useCallback((p: AppSnapshot["chatProvider"]) => {
    void window.conductor.setChatProvider(p);
  }, []);

  const handleSetWorkerProvider = useCallback((p: AppSnapshot["workerProvider"]) => {
    void window.conductor.setWorkerProvider(p);
  }, []);

  const handleSetChatModel = useCallback((m: string, e?: string) => {
    void window.conductor.setChatModel(m, e);
  }, []);

  const handleSetWorkerModel = useCallback((m: string, e?: string) => {
    void window.conductor.setWorkerModel(m, e);
  }, []);

  const handleOpenUsage = useCallback(() => {
    setSettingsModalTab("usage");
  }, []);

  const handleOpenInbox = useCallback(() => {
    setInboxModalTab("inbox");
  }, []);

  const handleOpenSettings = useCallback(() => {
    setSettingsModalTab("general");
  }, []);

  const handleOpenTailnetSettings = useCallback(() => {
    setSettingsModalTab("tailnet");
    void window.conductor.discoverTailnetPeers?.();
  }, []);

  const handleSelectTailnetNode = useCallback(async (nodeId: string) => {
    setSelectedTaskId(null);
    setSelectedProjectId(null);
    return window.conductor.selectTailnetNode?.(nodeId);
  }, []);

  const handleUpsertTailnetNode = useCallback(
    async (input: Parameters<typeof window.conductor.upsertTailnetNode>[0]) =>
      window.conductor.upsertTailnetNode?.(input),
    [],
  );

  const handleRemoveTailnetNode = useCallback(
    async (nodeId: string) => window.conductor.removeTailnetNode?.(nodeId),
    [],
  );

  const handleCheckTailnetNodeHealth = useCallback(
    async (nodeId: string) => window.conductor.checkTailnetNodeHealth?.(nodeId),
    [],
  );

  const handleCheckAllTailnetNodesHealth = useCallback(
    async () => window.conductor.checkAllTailnetNodesHealth?.(),
    [],
  );

  const handleDiscoverTailnetPeers = useCallback(
    async () => window.conductor.discoverTailnetPeers?.(),
    [],
  );

  const handleToggleVoiceAutoSend = useCallback(() => {
    setVoiceAutoSend((prev) => {
      const next = !prev;
      saveVoiceAutoSend(next);
      void window.conductor.setVoiceAutoSend?.(next);
      return next;
    });
  }, []);

  const handleNavigateBrowserProp = useCallback(
    (url: string, newTab?: boolean) => {
      void handleNavigateActiveBrowser(url, newTab);
    },
    [handleNavigateActiveBrowser],
  );

  const handleNewBrowserTabClick = useCallback(() => {
    void handleNewBrowserTab();
  }, [handleNewBrowserTab]);

  const handleNewTerminalTabClick = useCallback(() => {
    void handleNewTerminalTab();
  }, [handleNewTerminalTab]);

  const handleRestartTerminalTabClick = useCallback(
    (tabId: string) => {
      void handleRestartTerminalTab(tabId);
    },
    [handleRestartTerminalTab],
  );

  const handleBrowserBack = useCallback(() => {
    void window.conductor.browserBack();
  }, []);

  const handleBrowserForward = useCallback(() => {
    void window.conductor.browserForward();
  }, []);

  const handleBrowserReload = useCallback(() => {
    void window.conductor.browserReload();
  }, []);

  const handleBrowserToggleDevTools = useCallback(() => {
    void window.conductor.browserToggleDevTools();
  }, []);

  const handleBrowserOpenExternal = useCallback(() => {
    void window.conductor.browserOpenExternal();
  }, []);

  const handleBrowserAutofillCredential = useCallback((request: BrowserAutofillRequest) => {
    return window.conductor.browserAutofillCredential(request);
  }, []);

  const handleBrowserSaveCredentialPrompt = useCallback((input: BrowserCredentialSaveInput) => {
    return window.conductor.browserSaveCredentialPrompt(input);
  }, []);

  const handleBrowserDismissCredentialSavePrompt = useCallback((promptId?: string) => {
    setBrowserCredentialSavePrompt((prev) =>
      !promptId || prev?.promptId === promptId ? null : prev,
    );
    return window.conductor.browserDismissCredentialSavePrompt(promptId);
  }, []);

  const handleBrowserNeverSaveCredentialSite = useCallback((promptId: string) => {
    return window.conductor.browserNeverSaveCredentialSite(promptId);
  }, []);

  const handleBrowserRevealPendingSavePassword = useCallback((promptId: string) => {
    return window.conductor.browserRevealPendingSavePassword(promptId);
  }, []);

  const handleOpenCredentialsSettings = useCallback(() => {
    setSettingsModalSubView("credentials");
    setSettingsModalTab("general");
  }, []);

  const handleClearMdPendingAnchor = useCallback(() => {
    setMdPendingAnchor(null);
  }, []);

  const handleToggleMdAutoReload = useCallback(() => {
    setMdAutoReload((v) => !v);
  }, []);

  const handleOpenMarkdownDialogClick = useCallback(() => {
    void handleOpenMarkdownDialog();
  }, [handleOpenMarkdownDialog]);

  const handleRemoveRecentMd = useCallback((fp: string) => {
    setRecentMdFiles((prev) => {
      const next = prev.filter((p) => p !== fp);
      saveRecentMarkdownFiles(next);
      return next;
    });
  }, []);

  const handleOpenRightPaneUrl = useCallback(
    (url: string) => {
      void handleOpenUrlInBrowser(url);
    },
    [handleOpenUrlInBrowser],
  );

  const handleOpenRightPaneUrlNewTab = useCallback(
    (url: string) => {
      void handleOpenUrlInBrowser(url, { newTab: true });
    },
    [handleOpenUrlInBrowser],
  );

  const handleRevealInFinder = useCallback((fp: string) => {
    void window.conductor.openPathInFinder(fp);
  }, []);

  const handleOpenPathInDefaultApp = useCallback(
    (fp: string) => window.conductor.openPathInDefaultApp?.(fp),
    [],
  );

  const handleOpenCodeFileFromLink = useCallback(
    (fp: string) => {
      void loadCodeFileIntoTab(fp, {
        switchToViewer: true,
        activateTab: true,
      });
    },
    [loadCodeFileIntoTab],
  );

  const handleCheckForUpdates = useCallback(() => {
    void window.conductor.updaterCheckForUpdates?.().then((state) => {
      if (state) setAppUpdate(state);
    });
  }, []);

  const handleDownloadAndOpenUpdate = useCallback(() => {
    setDismissedUpdateTag(null);
    void window.conductor.updaterDownloadAndOpen?.().then((state) => {
      if (state) setAppUpdate(state);
    });
  }, []);

  const handleCancelUpdateDownload = useCallback(() => {
    void window.conductor.updaterCancelDownload?.().then((state) => {
      if (state) setAppUpdate(state);
    });
  }, []);

  const handleOpenDownloadedUpdate = useCallback(() => {
    void window.conductor.updaterOpenDownloaded?.();
  }, []);

  const handleShowDownloadedUpdateInFolder = useCallback(() => {
    void window.conductor.updaterShowInFolder?.();
  }, []);

  const handleOpenUpdateReleasePage = useCallback((url?: string) => {
    void window.conductor.updaterOpenReleasePage?.(url);
  }, []);

  const handleInstallAndRestartUpdate = useCallback(() => {
    void window.conductor.updaterInstallAndRestart?.();
  }, []);

  const handleSetApplyUpdateOnQuit = useCallback((enabled: boolean) => {
    void window.conductor.updaterSetApplyOnQuit?.(enabled).then((state) => {
      if (state) setAppUpdate(state);
    });
  }, []);

  const handleDismissUpdateBanner = useCallback(() => {
    if (appUpdate?.latestRelease?.tagName) {
      setDismissedUpdateTag(appUpdate.latestRelease.tagName);
    }
  }, [appUpdate?.latestRelease?.tagName]);

  const selectedTask = useMemo(
    () =>
      selectedTaskId && snapshot
        ? snapshot.tasks.find((t) => t.id === selectedTaskId) ?? null
        : null,
    [selectedTaskId, snapshot?.tasks],
  );

  const selectedTaskProject = useMemo(
    () =>
      selectedTask && snapshot
        ? snapshot.projects.find(
            (p) =>
              p.id === selectedTask.projectId ||
              p.name.toLowerCase() === selectedTask.projectName.toLowerCase(),
          ) ?? null
        : null,
    [selectedTask, snapshot?.projects],
  );

  const selectedTaskRef = useRef<AgentTask | null>(null);
  selectedTaskRef.current = selectedTask;
  const selectedTaskProjectRef = useRef<Project | null>(null);
  selectedTaskProjectRef.current = selectedTaskProject;

  const handleCloseTaskInspector = useCallback(() => {
    setSelectedTaskId(null);
  }, []);

  const handleInspectorUpdateStatus = useCallback(
    (st: AgentTaskStatus) => {
      const task = selectedTaskRef.current;
      if (!task) return;
      return handleUpdateTaskStatus(task.id, st);
    },
    [handleUpdateTaskStatus],
  );

  const handleInspectorOpenPreviewUrl = useCallback(
    (url: string) => {
      const task = selectedTaskRef.current;
      if (!task) return;
      void handleOpenUrlInBrowser(url, { task });
    },
    [handleOpenUrlInBrowser],
  );

  const handleInspectorOpenPreviewUrlNewTab = useCallback(
    (url: string) => {
      const task = selectedTaskRef.current;
      if (!task) return;
      void handleOpenUrlInBrowser(url, { task, newTab: true });
    },
    [handleOpenUrlInBrowser],
  );

  const handleInspectorOpenMarkdownFile = useCallback(
    (target: string, base?: string) => {
      handleOpenMarkdownFile(target, base, {
        fallbackProjectId: selectedTaskProjectRef.current?.id ?? null,
      });
    },
    [handleOpenMarkdownFile],
  );

  const handleInspectorOpenCodeFile = useCallback(
    (filePath: string, line?: number | null, endLine?: number | null) => {
      void loadCodeFileIntoTab(filePath, {
        switchToViewer: true,
        activateTab: true,
        fallbackProjectId: selectedTaskProjectRef.current?.id ?? null,
        highlightLine: line ?? null,
        highlightEndLine: endLine ?? line ?? null,
      });
    },
    [loadCodeFileIntoTab],
  );

  const handleInspectorOpenImage = useCallback(
    (image: MarkdownOpenedImage) => {
      handleOpenMarkdownImage(image, {
        projectId: selectedTaskProjectRef.current?.id ?? null,
      });
    },
    [handleOpenMarkdownImage],
  );

  const handleInspectorMentionInChat = useCallback(() => {
    const task = selectedTaskRef.current;
    if (!task) return;
    handleMentionTask(task);
  }, [handleMentionTask]);

  const handleInspectorStopWorker = useCallback(() => {
    const task = selectedTaskRef.current;
    if (!task) return;
    void window.conductor.stopTaskWorker(task.id);
  }, []);

  const handleInspectorLandTask = useCallback(
    (opts?: { createPr?: boolean; overrideReviewBlocker?: boolean }) => {
      const task = selectedTaskRef.current;
      if (!task) return;
      return window.conductor.landTask(task.id, opts);
    },
    [],
  );

  const handleInspectorRunTaskReview = useCallback(
    (opts?: Parameters<typeof window.conductor.runTaskReview>[1]) => {
      const task = selectedTaskRef.current;
      if (!task) return;
      return window.conductor.runTaskReview(task.id, opts);
    },
    [],
  );

  const handleInspectorCancelTaskReview = useCallback(() => {
    const task = selectedTaskRef.current;
    if (!task) return;
    return window.conductor.cancelTaskReview(task.id);
  }, []);

  const handleInspectorApplyReviewFixes = useCallback(
    (opts?: Parameters<typeof window.conductor.applyReviewFixes>[1]) => {
      const task = selectedTaskRef.current;
      if (!task) return;
      return window.conductor.applyReviewFixes(task.id, opts);
    },
    [],
  );

  const handleInspectorDismissReviewFinding = useCallback(
    (findingId: string, reason?: string) => {
      const task = selectedTaskRef.current;
      if (!task) return;
      return window.conductor.dismissReviewFinding(task.id, findingId, reason);
    },
    [],
  );

  const handleInspectorSyncLandStatus = useCallback(() => {
    const task = selectedTaskRef.current;
    if (!task) return;
    return window.conductor.syncTaskLandStatus(task.id);
  }, []);

  const handleInspectorForceMarkDone = useCallback(() => {
    const task = selectedTaskRef.current;
    if (!task) return;
    return handleUpdateTaskStatus(task.id, "done", { force: true });
  }, [handleUpdateTaskStatus]);

  const handleInspectorResolveConflictWithAI = useCallback(() => {
    const task = selectedTaskRef.current;
    if (!task) return;
    return window.conductor.resolveTaskConflictWithAI(task.id);
  }, []);

  const handleInspectorCleanupWorktree = useCallback(async () => {
    const task = selectedTaskRef.current;
    if (!task) return;
    await window.conductor.cleanupTaskWorktree(task.id);
  }, []);

  const handleInspectorGetSubagentDetail = useCallback((subagentId: string) => {
    const task = selectedTaskRef.current;
    if (!task) return Promise.resolve(null);
    return window.conductor.getSubagentDetail(task.id, subagentId);
  }, []);

  const handleInspectorCancelSubagent = useCallback((subagentId: string) => {
    const task = selectedTaskRef.current;
    if (!task) return;
    return window.conductor.cancelSubagent(task.id, subagentId);
  }, []);

  const handleCloseSettingsModal = useCallback(() => {
    setSettingsModalTab(null);
    setSettingsModalSubView(null);
  }, []);

  const handleClearUsage = useCallback(() => {
    void window.conductor.clearUsageRecords();
  }, []);

  const handleUpdateUsageBudgets = useCallback((budgets: UsageBudgetSettings) => {
    void window.conductor.setUsageBudgets(budgets);
  }, []);

  const handleUpdateQuotaDisplayMode = useCallback((mode: QuotaDisplayMode) => {
    saveQuotaDisplayMode(mode);
    void window.conductor.setQuotaDisplayMode?.(mode);
  }, []);

  const handleUpdateSubagentGuardrails = useCallback(
    (patch: Partial<SubagentGuardrailConfig>) => {
      void window.conductor.setSubagentGuardrails(patch);
    },
    [],
  );

  const handleUpdateCodeReviewConfig = useCallback(
    (patch: Parameters<typeof window.conductor.setCodeReviewConfig>[0]) => {
      void window.conductor.setCodeReviewConfig(patch);
    },
    [],
  );

  const handleSetProjectReviewConfig = useCallback(
    (
      projectId: string,
      config: Parameters<typeof window.conductor.setProjectReviewConfig>[1],
    ) => {
      void window.conductor.setProjectReviewConfig(projectId, config);
    },
    [],
  );

  const handleUpsertCredential = useCallback(
    (input: CredentialUpsertInput) => window.conductor.upsertCredential(input),
    [],
  );

  const handleDeleteCredential = useCallback(
    (credentialId: string) => window.conductor.deleteCredential(credentialId),
    [],
  );

  const handlePickAndPreviewChromeCsv = useCallback(
    () => window.conductor.pickAndPreviewChromeCsv(),
    [],
  );

  const handlePreviewChromeCsv = useCallback(
    (input: ChromeCsvPreviewInput) => window.conductor.previewChromeCsv(input),
    [],
  );

  const handleCommitChromeCsvImport = useCallback(
    (input: ChromeCsvCommitInput) => window.conductor.commitChromeCsvImport(input),
    [],
  );

  const handleCancelChromeCsvImport = useCallback(
    (sessionId: string) => window.conductor.cancelChromeCsvImport(sessionId),
    [],
  );

  const handleSetPasskeyAutoRespond = useCallback(
    (enabled: boolean) => window.conductor.setPasskeyAutoRespond(enabled),
    [],
  );

  const handleDeletePasskey = useCallback(
    (passkeyId: string) => window.conductor.deletePasskey(passkeyId),
    [],
  );

  const handleRefreshProviderQuotas = useCallback(
    () => window.conductor.refreshProviderQuotas(),
    [],
  );

  const handleSetDefaultIntegrationMode = useCallback((mode: IntegrationMode) => {
    void window.conductor.setDefaultIntegrationMode(mode);
  }, []);

  const handleSetAutoLandOnComplete = useCallback((enabled: boolean) => {
    void window.conductor.setAutoLandOnComplete(enabled);
  }, []);

  const handleSetProjectIntegrationMode = useCallback(
    (projectId: string, mode: IntegrationMode | null) => {
      void window.conductor.setProjectIntegrationMode(projectId, mode);
    },
    [],
  );

  const handleChangePreferredLanguage = useCallback((lang: PreferredLanguage) => {
    void window.conductor.setPreferredLanguage(lang);
  }, []);

  const handleSetVoiceReadbackEnabled = useCallback(
    (enabled: boolean) => {
      if (!enabled) {
        handleStopSpeaking();
      }
      void window.conductor.setVoiceReadbackEnabled(enabled);
    },
    [handleStopSpeaking],
  );

  const handleSetRemoteAccessEnabled = useCallback((enabled: boolean) => {
    void window.conductor.setRemoteAccessEnabled(enabled);
  }, []);

  const handleSetRemoteAccessPort = useCallback((port: number) => {
    void window.conductor.setRemoteAccessPort(port);
  }, []);

  const handleRegenerateRemoteAccessToken = useCallback(() => {
    void window.conductor.regenerateRemoteAccessToken();
  }, []);

  const handleRefreshRemoteAccessStatus = useCallback(() => {
    void window.conductor.refreshRemoteAccessStatus();
  }, []);

  const handleSetDesktopPetEnabled = useCallback((enabled: boolean) => {
    return window.conductor.desktopPetSetEnabled(enabled);
  }, []);

  const handleSetDesktopPetStopOnQuit = useCallback((stopOnQuit: boolean) => {
    return window.conductor.desktopPetSetStopOnQuit(stopOnQuit);
  }, []);

  const handleControlDesktopPet = useCallback((input: DesktopPetControlInput) => {
    return window.conductor.desktopPetControl(input);
  }, []);

  const handleCustomizeDesktopPet = useCallback((input: DesktopPetCustomizeInput) => {
    return window.conductor.desktopPetCustomize(input);
  }, []);

  const handleApplyDesktopPetRoomPreset = useCallback((theme: DesktopPetRoomTheme) => {
    return window.conductor.desktopPetApplyRoomPreset(theme);
  }, []);

  const handleOpenDesktopPetFolder = useCallback(() => {
    return window.conductor.desktopPetOpenFolder();
  }, []);

  const handleCloseInboxModal = useCallback(() => {
    setInboxModalTab(null);
  }, []);

  const requestComposerFocus = useCallback(() => {
    setComposerFocusNonce((prev) => prev + 1);
  }, []);

  const handleQuoteInboxItemInChat = useCallback(
    (
      item: InboxItem,
      options?: { projectId?: string | null; linkedTask?: AgentTask | null },
    ) => {
      const snap = snapshotRef.current;
      const projects = snap?.projects ?? [];
      const tasks = snap?.tasks ?? [];
      const linkedTask =
        options?.linkedTask ??
        (item.relatedTaskId ? tasks.find((task) => task.id === item.relatedTaskId) ?? null : null);

      const explicitProjectId =
        options && "projectId" in options ? options.projectId ?? null : undefined;
      let selectedProject: Project | null = null;
      if (explicitProjectId) {
        selectedProject = projects.find((p) => p.id === explicitProjectId) ?? null;
      } else if (explicitProjectId === undefined) {
        if (item.suggestedProjectId) {
          selectedProject = projects.find((p) => p.id === item.suggestedProjectId) ?? null;
        }
        if (!selectedProject && item.suggestedProjectName) {
          const normalized = item.suggestedProjectName.trim().toLowerCase();
          if (normalized) {
            selectedProject =
              projects.find((p) => p.name.trim().toLowerCase() === normalized) ?? null;
          }
        }
      }
      if (!selectedProject && linkedTask?.projectId) {
        selectedProject = projects.find((p) => p.id === linkedTask.projectId) ?? null;
      }

      const attachment = buildInboxItemChatAttachment(item, {
        selectedProject,
        linkedTask,
      });
      updateAttachments((prev) => upsertInboxItemAttachment(prev, attachment));

      if (linkedTask) {
        handleMentionTask(linkedTask);
      } else if (selectedProject) {
        handleMentionProject(selectedProject);
      }

      setInboxModalTab(null);
      requestComposerFocus();
    },
    [updateAttachments, handleMentionTask, handleMentionProject, requestComposerFocus],
  );

  const handleUpsertInboxItem = useCallback(
    (input: UpsertInboxItemInput) => window.conductor.upsertInboxItem?.(input),
    [],
  );

  const handleUpdateInboxItem = useCallback(
    (itemId: string, patch: UpdateInboxItemPatch) =>
      window.conductor.updateInboxItem?.(itemId, patch),
    [],
  );

  const handleDeleteInboxItem = useCallback(
    (itemId: string) => window.conductor.deleteInboxItem?.(itemId),
    [],
  );

  const handleConvertInboxItemToTask = useCallback(
    (itemId: string, options?: ConvertInboxItemToTaskOptions) =>
      window.conductor.convertInboxItemToTask?.(itemId, options),
    [],
  );

  const handleInboxOpenExternalUrl = useCallback(
    (url: string) => window.conductor.openExternalUrl?.(url),
    [],
  );

  const handleInboxOpenInAppBrowser = useCallback(
    (url: string) => {
      setInboxModalTab(null);
      void handleOpenUrlInBrowser(url);
    },
    [handleOpenUrlInBrowser],
  );

  const handleInboxOpenTask = useCallback((taskId: string) => {
    setInboxModalTab(null);
    setSelectedTaskId(taskId);
  }, []);

  const handleUpsertScheduledJob = useCallback(
    (input: ScheduledJobUpsertInput) => window.conductor.upsertScheduledJob?.(input),
    [],
  );

  const handleDeleteScheduledJob = useCallback(
    (jobId: string) => window.conductor.deleteScheduledJob?.(jobId),
    [],
  );

  const handleToggleScheduledJob = useCallback(
    (jobId: string, enabled: boolean) => window.conductor.toggleScheduledJob?.(jobId, enabled),
    [],
  );

  const handleRunScheduledJobNow = useCallback(
    (jobId: string) => window.conductor.runScheduledJobNow?.(jobId),
    [],
  );

  const handleCancelScheduledJob = useCallback(
    (jobId: string) => window.conductor.cancelScheduledJob?.(jobId),
    [],
  );

  if (!snapshot) {
    return (
      <div className="h-full w-full flex items-center justify-center text-[13px] text-zinc-400">
        {t(uiLocale, "app.starting")}
      </div>
    );
  }

  const selectedTaskColor = selectedTaskProject?.colorHex ?? "#6366F1";

  const handleWindowDragOver = (e: React.DragEvent) => {
    if (e.dataTransfer?.types?.includes("Files")) {
      e.preventDefault();
    }
  };

  const handleWindowDrop = (e: React.DragEvent) => {
    const files = Array.from(e.dataTransfer?.files ?? []);
    const mdPaths = files
      .map(
        (file) =>
          window.conductor.getPathForFile(file) ||
          (file as File & { path?: string }).path ||
          "",
      )
      .filter((p) => p && isMarkdownPathOrUrl(p));

    if (mdPaths.length > 0) {
      e.preventDefault();
      for (const p of mdPaths) {
        handleOpenMarkdownFile(p);
      }
    }
  };

  return (
    <LinkContextMenuProvider
      locale={uiLocale}
      onOpenInAppBrowser={handleOpenRightPaneUrl}
      onOpenInAppBrowserNewTab={handleOpenRightPaneUrlNewTab}
      onOpenExternalUrl={handleOpenExternalUrl}
      onOpenMarkdownFile={handleOpenMarkdownFile}
      onOpenCodeFile={handleOpenCodeFileFromLink}
      onOpenInDefaultApp={handleOpenPathInDefaultApp}
      onRevealInFinder={handleRevealInFinder}
    >
      <ImageContextMenuProvider locale={uiLocale} onRevealInFinder={handleRevealInFinder}>
      <div
        onDragOver={handleWindowDragOver}
        onDrop={handleWindowDrop}
        className="flex h-screen w-screen overflow-hidden"
      >
      {/* Left Pane: Agent Tasks */}
      {snapshot.showTaskSidebar && (
        <>
          <div style={{ width: leftWidth }} className="shrink-0 h-full">
            <TaskSidebar
              projects={snapshot.projects}
              tasks={snapshot.tasks}
              questions={questions}
              defaultIntegrationMode={snapshot.defaultIntegrationMode}
              locale={uiLocale}
              selectedProjectId={selectedProjectId}
              selectedTaskId={selectedTaskId}
              onSelectProjectFilter={setSelectedProjectId}
              onAddProject={handleAddProjectDialog}
              onScanDirectory={handleScanDirectoryDialog}
              onRescanProjects={handleRescanProjects}
              onRemoveProject={handleRemoveProject}
              onMentionProject={handleMentionProject}
              onSelectTask={setSelectedTaskId}
              onSelectQuestion={handleSelectQuestion}
              onOpenPreviewUrl={handleOpenPreviewUrl}
              onMentionTask={handleMentionTask}
              onUpdateTaskStatus={handleUpdateTaskStatus}
              onStopWorker={handleStopWorker}
              onDeleteTask={handleDeleteTask}
              onLandTask={handleLandTask}
            />
          </div>
          <div
            onMouseDown={handleStartLeftResize}
            className="w-1 hover:bg-indigo-500/40 cursor-col-resize transition-colors shrink-0"
          />
        </>
      )}

      {/* Center Pane: Single Unified Non-Blocking Chat */}
      <div className="flex-1 min-w-[360px] h-full">
        <UnifiedChat
          snapshot={snapshot}
          locale={uiLocale}
          composerFocusNonce={composerFocusNonce}
          attachments={attachments}
          selectedMentions={selectedMentions}
          jumpRequest={jumpRequest}
          onClearJumpRequest={handleClearJumpRequest}
          unreadReplyIds={unreadReplyIds}
          onMarkMessagesRead={handleMarkMessagesRead}
          isMessageVisibleRef={isMessageVisibleRef}
          onAddMention={handleAddMention}
          onRemoveMention={handleRemoveMention}
          onRemoveAttachment={handleRemoveAttachment}
          onAddAttachment={handleAddAttachment}
          onSend={handleSend}
          onStopMessage={handleStopMessage}
          onStopAll={handleStopAllResponders}
          onNewChat={handleNewChat}
          onSelectChatSession={handleSelectChatSession}
          onDeleteChatSession={handleDeleteChatSession}
          newChatConfirmTrigger={newChatConfirmTrigger}
          onToggleSidebar={handleToggleSidebar}
          onToggleBrowser={handleToggleBrowserPane}
          onAddProject={handleAddProjectDialog}
          onOpenUrl={handleOpenChatUrl}
          onOpenUrlNewTab={handleOpenChatUrlNewTab}
          onOpenMarkdownFile={handleOpenMarkdownFile}
          onOpenImageAttachment={handleOpenImageAttachment}
          onOpenMarkdownImage={handleOpenMarkdownImage}
          onOpenTask={setSelectedTaskId}
          onMentionTask={handleMentionTask}
          onUpdateTaskStatus={handleUpdateTaskStatus}
          onLandTask={handleLandTask}
          onPickLocalImages={handlePickLocalImages}
          onPasteImage={handlePasteImage}
          onReconnect={handleReconnect}
          onDismissError={handleDismissError}
          onSetChatProvider={handleSetChatProvider}
          onSetWorkerProvider={handleSetWorkerProvider}
          onSetChatModel={handleSetChatModel}
          onSetWorkerModel={handleSetWorkerModel}
          onUpdateCodeReviewConfig={handleUpdateCodeReviewConfig}
          onOpenInbox={handleOpenInbox}
          onOpenUsage={handleOpenUsage}
          onOpenSettings={handleOpenSettings}
          onOpenTailnetSettings={handleOpenTailnetSettings}
          onSelectTailnetNode={handleSelectTailnetNode}
          onCheckAllTailnetNodesHealth={handleCheckAllTailnetNodesHealth}
          isSpeaking={isSpeaking}
          voiceAutoSend={voiceAutoSend}
          onStopSpeaking={handleStopSpeaking}
          onToggleVoiceAutoSend={handleToggleVoiceAutoSend}
          appUpdate={appUpdate}
          updateBannerDismissed={
            Boolean(dismissedUpdateTag) &&
            dismissedUpdateTag === appUpdate?.latestRelease?.tagName
          }
          onDismissUpdateBanner={handleDismissUpdateBanner}
          onDownloadAndOpenUpdate={handleDownloadAndOpenUpdate}
          onOpenDownloadedUpdate={handleOpenDownloadedUpdate}
          onShowDownloadedUpdateInFolder={handleShowDownloadedUpdateInFolder}
          onOpenUpdateReleasePage={handleOpenUpdateReleasePage}
          onInstallAndRestartUpdate={handleInstallAndRestartUpdate}
        />
      </div>

      {/* Right Pane: Unified Project-Scoped Browser / Markdown / Image Tabs */}
      {snapshot.showBrowserPane && (
        <>
          <div
            onMouseDown={handleStartRightResize}
            className="w-1 hover:bg-indigo-500/40 cursor-col-resize transition-colors shrink-0"
          />
          <div style={{ width: rightWidth }} className="shrink-0 h-full">
            <UnifiedRightPane
              activeProjectItem={activeProjectItem}
              switcherWithTabs={switcherData.withTabs}
              switcherOthers={switcherData.others}
              tabs={activeProjectTabs}
              activeTab={activeUnifiedTab}
              projectRecentMdFiles={projectRecentMdFiles}
              locale={uiLocale}
              isPickingElement={snapshot.isPickingElement}
              hideNativeView={Boolean(
                activeUnifiedTab?.kind === "browser" &&
                  (selectedTask ||
                    settingsModalTab !== null ||
                    inboxModalTab !== null ||
                    lightboxImage !== null),
              )}
              onNavigateBrowser={handleNavigateBrowserProp}
              onNewBrowserTab={handleNewBrowserTabClick}
              onBrowserBack={handleBrowserBack}
              onBrowserForward={handleBrowserForward}
              onBrowserReload={handleBrowserReload}
              onBrowserToggleDevTools={handleBrowserToggleDevTools}
              onBrowserTogglePicker={handleToggleElementPicker}
              onBrowserCaptureScreenshot={handleCaptureScreenshotClick}
              onBrowserAttachUrl={handleAttachCurrentUrl}
              onBrowserAttachErrors={handleAttachConsoleErrorsClick}
              onBrowserOpenExternal={handleBrowserOpenExternal}
              credentials={snapshot.credentials}
              browserAutofillPageState={browserAutofillPageState}
              onBrowserAutofillCredential={handleBrowserAutofillCredential}
              browserCredentialSavePrompt={browserCredentialSavePrompt}
              onBrowserSaveCredentialPrompt={handleBrowserSaveCredentialPrompt}
              onBrowserDismissCredentialSavePrompt={handleBrowserDismissCredentialSavePrompt}
              onBrowserNeverSaveCredentialSite={handleBrowserNeverSaveCredentialSite}
              onBrowserRevealPendingSavePassword={handleBrowserRevealPendingSavePassword}
              onOpenCredentialsSettings={handleOpenCredentialsSettings}
              mdAutoReload={mdAutoReload}
              mdIsWatching={mdIsWatching}
              mdJustReloadedAt={mdJustReloadedAt}
              mdPendingAnchor={mdPendingAnchor}
              onClearMdPendingAnchor={handleClearMdPendingAnchor}
              onToggleMdAutoReload={handleToggleMdAutoReload}
              onOpenMarkdownDialog={handleOpenMarkdownDialogClick}
              onOpenMarkdownFile={handleOpenMarkdownFile}
              onRefreshActiveMd={handleRefreshActiveMd}
              onRemoveRecentMd={handleRemoveRecentMd}
              onAttachMdFileToChat={handleAttachMarkdownFile}
              onOpenMarkdownImage={handleOpenMarkdownImage}
              onMarkdownDraftChange={handleMarkdownDraftChange}
              onSaveActiveMd={handleSaveActiveMarkdown}
              onDiscardActiveMd={handleDiscardActiveMarkdown}
              onReloadExternalMdChange={handleReloadExternalMarkdownChange}
              onDismissExternalMdChange={handleDismissExternalMarkdownChange}
              onChangeMdViewMode={handleChangeMarkdownViewMode}
              onRetryImageTab={handleRetryImageTab}
              onImageLoadError={handleImageLoadError}
              onOpenProjectFile={handleOpenProjectFile}
              onRefreshActiveCode={handleRefreshActiveCode}
              onAttachCodeFileToChat={handleAttachCodeFile}
              onNewTerminalTab={handleNewTerminalTabClick}
              onRestartTerminalTab={handleRestartTerminalTabClick}
              onCloseRightPane={handleCloseRightPane}
              onSelectProjectScope={handleSelectProjectScope}
              onSelectTab={handleSelectUnifiedTab}
              onCloseTab={handleCloseUnifiedTab}
              onOpenUrl={handleOpenRightPaneUrl}
              onOpenUrlNewTab={handleOpenRightPaneUrlNewTab}
              onOpenExternalUrl={handleOpenExternalUrl}
              onRevealInFinder={handleRevealInFinder}
            />
          </div>
        </>
      )}

      {/* Task Inspector Modal (automatically hides WebContentsView while open) */}
      {selectedTask && (() => {
        const ActiveTaskInspectorModal = resolvedTaskInspectorModal ?? LazyTaskInspectorModal;
        const modal = (
          <ActiveTaskInspectorModal
            task={selectedTask}
            project={selectedTaskProject}
            projectColorHex={selectedTaskColor}
            defaultIntegrationMode={snapshot.defaultIntegrationMode}
            locale={uiLocale}
            onClose={handleCloseTaskInspector}
            onUpdateStatus={handleInspectorUpdateStatus}
            onOpenPreviewUrl={handleInspectorOpenPreviewUrl}
            onOpenPreviewUrlNewTab={handleInspectorOpenPreviewUrlNewTab}
            onOpenMarkdownFile={handleInspectorOpenMarkdownFile}
            onOpenCodeFile={handleInspectorOpenCodeFile}
            onOpenImage={handleInspectorOpenImage}
            onMentionInChat={handleInspectorMentionInChat}
            onStopWorker={handleInspectorStopWorker}
            onLandTask={handleInspectorLandTask}
            onRunTaskReview={handleInspectorRunTaskReview}
            onCancelTaskReview={handleInspectorCancelTaskReview}
            onApplyReviewFixes={handleInspectorApplyReviewFixes}
            onDismissReviewFinding={handleInspectorDismissReviewFinding}
            onSyncLandStatus={handleInspectorSyncLandStatus}
            onForceMarkDone={handleInspectorForceMarkDone}
            onResolveConflictWithAI={handleInspectorResolveConflictWithAI}
            onCleanupWorktree={handleInspectorCleanupWorktree}
            onGetSubagentDetail={handleInspectorGetSubagentDetail}
            onCancelSubagent={handleInspectorCancelSubagent}
          />
        );
        return resolvedTaskInspectorModal ? modal : <Suspense fallback={null}>{modal}</Suspense>;
      })()}

      {/* Conductor Settings & Usage Modal */}
      {settingsModalTab !== null && (
        <Suspense fallback={null}>
          <SettingsModal
            defaultIntegrationMode={snapshot.defaultIntegrationMode}
            autoLandOnComplete={snapshot.autoLandOnComplete}
            preferredLanguage={snapshot.preferredLanguage}
            voiceReadbackEnabled={Boolean(snapshot.voiceReadbackEnabled)}
            voiceAutoSend={voiceAutoSend}
            remoteAccess={snapshot.remoteAccess}
            tailnet={snapshot.tailnet}
            locale={uiLocale}
            projects={snapshot.projects}
            initialTab={settingsModalTab}
            initialSubView={settingsModalSubView}
            usageRecords={snapshot.usageRecords ?? EMPTY_USAGE_RECORDS}
            usageBudgets={snapshot.usageBudgets}
            quotaDisplayMode={snapshot.quotaDisplayMode}
            providerQuotas={snapshot.providerQuotas}
            providers={snapshot.providers}
            subagentGuardrails={snapshot.subagentGuardrails}
            codeReviewConfig={snapshot.codeReviewConfig}
            onClearUsage={handleClearUsage}
            onUpdateUsageBudgets={handleUpdateUsageBudgets}
            onUpdateQuotaDisplayMode={handleUpdateQuotaDisplayMode}
            onUpdateSubagentGuardrails={handleUpdateSubagentGuardrails}
            onUpdateCodeReviewConfig={handleUpdateCodeReviewConfig}
            onSetProjectReviewConfig={handleSetProjectReviewConfig}
            onRefreshProviderQuotas={handleRefreshProviderQuotas}
            onClose={handleCloseSettingsModal}
            onSetDefaultIntegrationMode={handleSetDefaultIntegrationMode}
            onSetAutoLandOnComplete={handleSetAutoLandOnComplete}
            onSetProjectIntegrationMode={handleSetProjectIntegrationMode}
            onChangePreferredLanguage={handleChangePreferredLanguage}
            onSetVoiceReadbackEnabled={handleSetVoiceReadbackEnabled}
            onSetVoiceAutoSend={updateVoiceAutoSend}
            onSetRemoteAccessEnabled={handleSetRemoteAccessEnabled}
            onSetRemoteAccessPort={handleSetRemoteAccessPort}
            onRegenerateRemoteAccessToken={handleRegenerateRemoteAccessToken}
            onRefreshRemoteAccessStatus={handleRefreshRemoteAccessStatus}
            onSelectTailnetNode={handleSelectTailnetNode}
            onUpsertTailnetNode={handleUpsertTailnetNode}
            onRemoveTailnetNode={handleRemoveTailnetNode}
            onCheckTailnetNodeHealth={handleCheckTailnetNodeHealth}
            onCheckAllTailnetNodesHealth={handleCheckAllTailnetNodesHealth}
            onDiscoverTailnetPeers={handleDiscoverTailnetPeers}
            appUpdate={appUpdate}
            onCheckForUpdates={handleCheckForUpdates}
            onDownloadAndOpenUpdate={handleDownloadAndOpenUpdate}
            onCancelUpdateDownload={handleCancelUpdateDownload}
            onOpenDownloadedUpdate={handleOpenDownloadedUpdate}
            onShowDownloadedUpdateInFolder={handleShowDownloadedUpdateInFolder}
            onOpenUpdateReleasePage={handleOpenUpdateReleasePage}
            onInstallAndRestartUpdate={handleInstallAndRestartUpdate}
            onSetApplyUpdateOnQuit={handleSetApplyUpdateOnQuit}
            desktopPet={snapshot.desktopPet}
            onSetDesktopPetEnabled={handleSetDesktopPetEnabled}
            onSetDesktopPetStopOnQuit={handleSetDesktopPetStopOnQuit}
            onControlDesktopPet={handleControlDesktopPet}
            onCustomizeDesktopPet={handleCustomizeDesktopPet}
            onApplyDesktopPetRoomPreset={handleApplyDesktopPetRoomPreset}
            onOpenDesktopPetFolder={handleOpenDesktopPetFolder}
            credentials={snapshot.credentials}
            onUpsertCredential={handleUpsertCredential}
            onDeleteCredential={handleDeleteCredential}
            onPickAndPreviewChromeCsv={handlePickAndPreviewChromeCsv}
            onPreviewChromeCsv={handlePreviewChromeCsv}
            onCommitChromeCsvImport={handleCommitChromeCsvImport}
            onCancelChromeCsvImport={handleCancelChromeCsvImport}
            passkeys={snapshot.passkeys}
            onSetPasskeyAutoRespond={handleSetPasskeyAutoRespond}
            onDeletePasskey={handleDeletePasskey}
          />
        </Suspense>
      )}
      {/* Generic Inbox & Scheduled Agent Jobs Modal (automatically hides WebContentsView while open) */}
      {inboxModalTab !== null && (
        <Suspense fallback={null}>
          <InboxModal
            items={snapshot.inboxItems ?? EMPTY_INBOX_ITEMS}
            jobs={snapshot.scheduledJobs ?? EMPTY_SCHEDULED_JOBS}
            projects={snapshot.projects}
            tasks={snapshot.tasks}
            providers={snapshot.providers}
            locale={uiLocale}
            initialTab={inboxModalTab}
            onClose={handleCloseInboxModal}
            onUpsertInboxItem={handleUpsertInboxItem}
            onUpdateInboxItem={handleUpdateInboxItem}
            onDeleteInboxItem={handleDeleteInboxItem}
            onConvertInboxItemToTask={handleConvertInboxItemToTask}
            onQuoteInboxItemInChat={handleQuoteInboxItemInChat}
            onOpenExternalUrl={handleInboxOpenExternalUrl}
            onOpenInAppBrowser={handleInboxOpenInAppBrowser}
            onOpenTask={handleInboxOpenTask}
            onUpsertScheduledJob={handleUpsertScheduledJob}
            onDeleteScheduledJob={handleDeleteScheduledJob}
            onToggleScheduledJob={handleToggleScheduledJob}
            onRunScheduledJobNow={handleRunScheduledJobNow}
            onCancelScheduledJob={handleCancelScheduledJob}
          />
        </Suspense>
      )}
      {/* Center Image Lightbox Modal (automatically hides WebContentsView while open) */}
      {lightboxImage && (
        <Suspense fallback={null}>
          <ImageLightboxModal
            image={lightboxImage.tab}
            locale={uiLocale}
            onClose={handleCloseLightbox}
            onOpenInRightPane={handleOpenLightboxInRightPane}
            onRetryLoad={handleRetryLightboxImage}
            onImageLoadError={handleLightboxImageLoadError}
            onOpenUrl={handleOpenRightPaneUrl}
            onRevealInFinder={handleRevealInFinder}
          />
        </Suspense>
      )}
      </div>
      </ImageContextMenuProvider>
    </LinkContextMenuProvider>
  );
};
