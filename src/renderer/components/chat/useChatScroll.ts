import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChatMessage } from "../../../shared/types.js";
import {
  classifyMessagesUpdate,
  clearPendingProgrammaticScroll,
  computeJumpScrollTop,
  createInitialChatScrollState,
  evaluateAutoScrollOnUpdate,
  handleContainerScroll,
  handleUserScrollIntent,
  readScrollMetrics,
  recordProgrammaticScroll,
  recordSmoothScrollToBottom,
  shouldExecuteJumpRequest,
  shouldShowScrollToBottomButton,
  syncScrollStateAfterResize,
  type ChatJumpRequest,
  type ChatScrollState,
  type ScrollMetrics,
} from "../../lib/chat-scroll.js";

export type { ChatJumpRequest } from "../../lib/chat-scroll.js";

export interface UseChatScrollParams {
  activeChatSessionId: string;
  messages: readonly ChatMessage[];
  renderedMessageCount?: number;
  firstVisibleMessageId?: string | null;
  jumpRequest?: ChatJumpRequest | null;
  onClearJumpRequest?: (nonce?: number) => void;
  unreadReplyIds?: ReadonlySet<string>;
  onMarkMessagesRead?: (messageIds: string[]) => void;
  isMessageVisibleRef?: React.MutableRefObject<((messageId: string) => boolean) | null>;
}

export interface UseChatScrollResult {
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  contentContainerRef: React.RefObject<HTMLDivElement | null>;
  highlightedMessageId: string | null;
  showScrollToBottom: boolean;
  registerMessageEl: (messageId: string, el: HTMLDivElement | null) => void;
  clearPendingJump: () => void;
  handleScrollToBottomClick: () => void;
  handleChatScroll: () => void;
  handleChatWheel: (e: React.WheelEvent<HTMLDivElement>) => void;
  handleChatTouchStart: (e: React.TouchEvent<HTMLDivElement>) => void;
  handleChatTouchMove: (e: React.TouchEvent<HTMLDivElement>) => void;
  handleChatTouchEnd: () => void;
  handleChatPointerDown: (e: React.PointerEvent<HTMLDivElement>) => void;
  handleChatKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
}

export function useChatScroll({
  activeChatSessionId,
  messages,
  renderedMessageCount,
  firstVisibleMessageId,
  jumpRequest,
  onClearJumpRequest,
  unreadReplyIds,
  onMarkMessagesRead,
  isMessageVisibleRef,
}: UseChatScrollParams): UseChatScrollResult {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const contentContainerRef = useRef<HTMLDivElement>(null);
  const messageElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const scrollStateRef = useRef<ChatScrollState>(createInitialChatScrollState());
  const prevMessagesRef = useRef<readonly ChatMessage[] | null>(null);
  const prevFirstVisibleMessageIdRef = useRef<string | null>(firstVisibleMessageId ?? null);
  const prevChatSessionIdRef = useRef<string>(activeChatSessionId);
  const lastTouchYRef = useRef<number | null>(null);
  const lastHandledJumpNonceRef = useRef<number | null>(null);
  const latestJumpRequestRef = useRef<ChatJumpRequest | null>(jumpRequest ?? null);
  latestJumpRequestRef.current = jumpRequest ?? null;
  const onClearJumpRequestRef = useRef(onClearJumpRequest);
  onClearJumpRequestRef.current = onClearJumpRequest;
  const highlightTimerRef = useRef<number | null>(null);
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const hasMessagesRef = useRef(messages.length > 0);
  hasMessagesRef.current = messages.length > 0;

  const clearHighlight = useCallback(() => {
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
    setHighlightedMessageId(null);
  }, []);

  const triggerHighlight = useCallback((messageId: string) => {
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    setHighlightedMessageId(messageId);
    highlightTimerRef.current = window.setTimeout(() => {
      highlightTimerRef.current = null;
      setHighlightedMessageId((current) => (current === messageId ? null : current));
    }, 1800);
  }, []);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
    };
  }, []);

  const dismissPendingJump = useCallback(
    (clearHighlightToo: boolean) => {
      const pending = latestJumpRequestRef.current;
      if (pending) {
        lastHandledJumpNonceRef.current = pending.nonce;
        onClearJumpRequestRef.current?.(pending.nonce);
      }
      if (clearHighlightToo) {
        clearHighlight();
      }
    },
    [clearHighlight],
  );

  const clearPendingJump = useCallback(() => {
    dismissPendingJump(true);
  }, [dismissPendingJump]);

  const registerMessageEl = useCallback((messageId: string, el: HTMLDivElement | null) => {
    if (el) {
      messageElementsRef.current.set(messageId, el);
    } else {
      messageElementsRef.current.delete(messageId);
    }
  }, []);

  const checkMessageVisible = useCallback((messageId: string): boolean => {
    const container = scrollContainerRef.current;
    const el = messageElementsRef.current.get(messageId);
    if (!container || !el) return false;
    const containerRect = container.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    if (containerRect.height <= 0 || elRect.height <= 0) return false;
    const margin = Math.min(16, elRect.height / 2);
    return elRect.bottom > containerRect.top + margin && elRect.top < containerRect.bottom - margin;
  }, []);

  useEffect(() => {
    if (!isMessageVisibleRef) return;
    isMessageVisibleRef.current = checkMessageVisible;
    return () => {
      isMessageVisibleRef.current = null;
    };
  }, [isMessageVisibleRef, checkMessageVisible]);

  const flushVisibleUnread = useCallback(() => {
    if (!unreadReplyIds || unreadReplyIds.size === 0 || !onMarkMessagesRead) return;
    const newlyVisible: string[] = [];
    for (const id of unreadReplyIds) {
      if (checkMessageVisible(id)) {
        newlyVisible.push(id);
      }
    }
    if (newlyVisible.length > 0) {
      onMarkMessagesRead(newlyVisible);
    }
  }, [unreadReplyIds, onMarkMessagesRead, checkMessageVisible]);

  const flushVisibleUnreadRef = useRef(flushVisibleUnread);
  flushVisibleUnreadRef.current = flushVisibleUnread;

  useEffect(() => {
    if (!unreadReplyIds || unreadReplyIds.size === 0 || !onMarkMessagesRead) return;
    const container = scrollContainerRef.current;
    if (!container || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        const visibleIds: string[] = [];
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const id = (entry.target as HTMLElement).dataset.messageId;
          if (id && unreadReplyIds.has(id)) {
            visibleIds.push(id);
          }
        }
        if (visibleIds.length > 0) {
          onMarkMessagesRead(visibleIds);
        }
      },
      { root: container, threshold: 0.01 },
    );

    for (const id of unreadReplyIds) {
      const el = messageElementsRef.current.get(id);
      if (el) observer.observe(el);
    }

    return () => observer.disconnect();
  }, [unreadReplyIds, onMarkMessagesRead, messages.length]);

  const syncScrollToBottomVisibility = useCallback(
    (metrics: ScrollMetrics | null, now: number = Date.now()) => {
      setShowScrollToBottom(
        shouldShowScrollToBottomButton(scrollStateRef.current, metrics, {
          hasMessages: hasMessagesRef.current,
          now,
        }),
      );
    },
    [],
  );

  const scrollContainerToBottom = useCallback(
    (container: HTMLDivElement) => {
      const beforeScrollTop = container.scrollTop;
      container.scrollTop = container.scrollHeight;
      const actualMetrics = readScrollMetrics(container);
      const didScroll = Math.abs(actualMetrics.scrollTop - beforeScrollTop) >= 0.5;
      const now = Date.now();
      scrollStateRef.current = recordProgrammaticScroll(
        scrollStateRef.current,
        "bottom",
        actualMetrics,
        didScroll,
        now,
      );
      syncScrollToBottomVisibility(actualMetrics, now);
    },
    [syncScrollToBottomVisibility],
  );

  const handleScrollToBottomClick = useCallback(() => {
    dismissPendingJump(true);
    const container = scrollContainerRef.current;
    if (!container) return;
    if (typeof container.scrollTo === "function") {
      container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
    } else {
      container.scrollTop = container.scrollHeight;
    }
    const now = Date.now();
    const metrics = readScrollMetrics(container);
    scrollStateRef.current = recordSmoothScrollToBottom(scrollStateRef.current, metrics, now);
    syncScrollToBottomVisibility(metrics, now);
    flushVisibleUnread();
  }, [dismissPendingJump, flushVisibleUnread, syncScrollToBottomVisibility]);

  const handleChatScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const now = Date.now();
    const metrics = readScrollMetrics(el);
    const prevSticky = scrollStateRef.current.isStickyBottom;
    scrollStateRef.current = handleContainerScroll(scrollStateRef.current, metrics, now);
    if (!prevSticky && scrollStateRef.current.isStickyBottom) {
      dismissPendingJump(true);
    }
    syncScrollToBottomVisibility(metrics, now);
    flushVisibleUnread();
  }, [dismissPendingJump, flushVisibleUnread, syncScrollToBottomVisibility]);

  const handleChatWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      const el = scrollContainerRef.current;
      if (!el || e.deltaY === 0) return;
      const metrics = readScrollMetrics(el);
      const prevSticky = scrollStateRef.current.isStickyBottom;
      scrollStateRef.current = handleUserScrollIntent(
        scrollStateRef.current,
        e.deltaY < 0 ? "up" : "down",
        metrics,
      );
      dismissPendingJump(!prevSticky && scrollStateRef.current.isStickyBottom);
      syncScrollToBottomVisibility(metrics);
    },
    [dismissPendingJump, syncScrollToBottomVisibility],
  );

  const handleChatTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      lastTouchYRef.current = e.touches[0]?.clientY ?? null;
      scrollStateRef.current = clearPendingProgrammaticScroll(scrollStateRef.current);
      const el = scrollContainerRef.current;
      if (el) {
        syncScrollToBottomVisibility(readScrollMetrics(el));
      }
    },
    [syncScrollToBottomVisibility],
  );

  const handleChatTouchMove = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      const el = scrollContainerRef.current;
      const currentY = e.touches[0]?.clientY;
      const prevY = lastTouchYRef.current;
      if (currentY !== undefined) {
        lastTouchYRef.current = currentY;
      }
      if (!el || currentY === undefined || prevY === null || currentY === prevY) return;
      // Swiping finger downward scrolls chat content upward toward earlier messages.
      const metrics = readScrollMetrics(el);
      const prevSticky = scrollStateRef.current.isStickyBottom;
      scrollStateRef.current = handleUserScrollIntent(
        scrollStateRef.current,
        currentY > prevY ? "up" : "down",
        metrics,
      );
      dismissPendingJump(!prevSticky && scrollStateRef.current.isStickyBottom);
      syncScrollToBottomVisibility(metrics);
    },
    [dismissPendingJump, syncScrollToBottomVisibility],
  );

  const handleChatTouchEnd = useCallback(() => {
    lastTouchYRef.current = null;
  }, []);

  const handleChatPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const el = scrollContainerRef.current;
      if (el && e.target === el) {
        scrollStateRef.current = clearPendingProgrammaticScroll(scrollStateRef.current);
        syncScrollToBottomVisibility(readScrollMetrics(el));
      }
    },
    [syncScrollToBottomVisibility],
  );

  const handleChatKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const el = scrollContainerRef.current;
      if (!el) return;
      if (e.key === "PageUp" || e.key === "ArrowUp" || e.key === "Home") {
        const metrics = readScrollMetrics(el);
        const prevSticky = scrollStateRef.current.isStickyBottom;
        scrollStateRef.current = handleUserScrollIntent(scrollStateRef.current, "up", metrics);
        dismissPendingJump(!prevSticky && scrollStateRef.current.isStickyBottom);
        syncScrollToBottomVisibility(metrics);
      } else if (e.key === "PageDown" || e.key === "ArrowDown" || e.key === "End") {
        const metrics = readScrollMetrics(el);
        const prevSticky = scrollStateRef.current.isStickyBottom;
        scrollStateRef.current = handleUserScrollIntent(scrollStateRef.current, "down", metrics);
        dismissPendingJump(!prevSticky && scrollStateRef.current.isStickyBottom);
        syncScrollToBottomVisibility(metrics);
      }
    },
    [dismissPendingJump, syncScrollToBottomVisibility],
  );

  useEffect(() => {
    const scrollEl = scrollContainerRef.current;
    const contentEl = contentContainerRef.current;
    if (!scrollEl || !contentEl || typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver(() => {
      const now = Date.now();
      const metrics = readScrollMetrics(scrollEl);
      scrollStateRef.current = syncScrollStateAfterResize(scrollStateRef.current, metrics, now);
      syncScrollToBottomVisibility(metrics, now);
    });

    observer.observe(contentEl);
    observer.observe(scrollEl);
    return () => observer.disconnect();
  }, [syncScrollToBottomVisibility]);

  useLayoutEffect(() => {
    if (prevChatSessionIdRef.current !== activeChatSessionId) {
      prevChatSessionIdRef.current = activeChatSessionId;
      scrollStateRef.current = createInitialChatScrollState();
      prevMessagesRef.current = null;
      prevFirstVisibleMessageIdRef.current = null;
      lastHandledJumpNonceRef.current = null;
      clearHighlight();
    }
  }, [activeChatSessionId, clearHighlight]);

  useLayoutEffect(() => {
    if (!shouldExecuteJumpRequest(jumpRequest, lastHandledJumpNonceRef.current)) return;
    const container = scrollContainerRef.current;
    const el = messageElementsRef.current.get(jumpRequest.messageId);
    if (!container || !el) return;

    lastHandledJumpNonceRef.current = jumpRequest.nonce;

    const containerRect = container.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const targetScrollTop = computeJumpScrollTop({
      containerScrollTop: container.scrollTop,
      containerClientHeight: container.clientHeight,
      containerScrollHeight: container.scrollHeight,
      containerTop: containerRect.top,
      targetTop: elRect.top,
      targetHeight: elRect.height,
    });

    const beforeScrollTop = container.scrollTop;
    container.scrollTop = targetScrollTop;
    const actualMetrics = readScrollMetrics(container);
    const didScroll = Math.abs(actualMetrics.scrollTop - beforeScrollTop) >= 0.5;
    const now = Date.now();
    scrollStateRef.current = recordProgrammaticScroll(
      scrollStateRef.current,
      "jump",
      actualMetrics,
      didScroll,
      now,
    );
    syncScrollToBottomVisibility(actualMetrics, now);
    flushVisibleUnreadRef.current();

    triggerHighlight(jumpRequest.messageId);
    onClearJumpRequestRef.current?.(jumpRequest.nonce);
  }, [jumpRequest, renderedMessageCount, syncScrollToBottomVisibility, triggerHighlight]);

  useLayoutEffect(() => {
    const container = scrollContainerRef.current;
    const prevMessages = prevMessagesRef.current;
    const nextMessages = messages;
    const prevFirstVisibleId = prevFirstVisibleMessageIdRef.current;
    const nextFirstVisibleId = firstVisibleMessageId ?? null;
    prevMessagesRef.current = nextMessages;
    prevFirstVisibleMessageIdRef.current = nextFirstVisibleId;

    if (!container) return;

    const updateKind = classifyMessagesUpdate(prevMessages, nextMessages);
    if (updateKind === "user-sent" || updateKind === "cleared") {
      dismissPendingJump(true);
    }
    const didTrimLeadingMessages = Boolean(
      prevFirstVisibleId &&
        nextFirstVisibleId &&
        prevFirstVisibleId !== nextFirstVisibleId &&
        prevMessages &&
        prevMessages.some((m) => m.id === nextFirstVisibleId),
    );
    const now = Date.now();
    const currentMetrics = readScrollMetrics(container);
    const decision = evaluateAutoScrollOnUpdate(scrollStateRef.current, {
      updateKind,
      currentMetrics,
      now,
      didTrimLeadingMessages,
    });
    scrollStateRef.current = decision.nextState;

    if (decision.shouldScrollToBottom) {
      scrollContainerToBottom(container);
      flushVisibleUnreadRef.current();
    } else {
      syncScrollToBottomVisibility(currentMetrics, now);
    }
  }, [
    activeChatSessionId,
    messages,
    firstVisibleMessageId,
    dismissPendingJump,
    scrollContainerToBottom,
    syncScrollToBottomVisibility,
  ]);

  return {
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
  };
}
