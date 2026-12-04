import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../src/shared/types.js";

type CleanupFn = void | (() => void);
interface EffectSlot {
  deps?: readonly unknown[];
  cleanup?: CleanupFn;
}
interface PendingEffect {
  slotIndex: number;
  effect: () => CleanupFn;
}

const hookRuntime = {
  cursor: 0,
  states: [] as unknown[],
  refs: [] as Array<{ current: unknown }>,
  callbacks: [] as Array<{ fn: unknown; deps?: readonly unknown[] }>,
  effects: [] as EffectSlot[],
  pendingLayoutEffects: [] as PendingEffect[],
  pendingEffects: [] as PendingEffect[],
  rerenderScheduled: false,
};

function depsChanged(prev?: readonly unknown[], next?: readonly unknown[]): boolean {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

function resetHookRuntime(): void {
  for (const slot of hookRuntime.effects) {
    if (slot && typeof slot.cleanup === "function") {
      slot.cleanup();
    }
  }
  hookRuntime.cursor = 0;
  hookRuntime.states = [];
  hookRuntime.refs = [];
  hookRuntime.callbacks = [];
  hookRuntime.effects = [];
  hookRuntime.pendingLayoutEffects = [];
  hookRuntime.pendingEffects = [];
  hookRuntime.rerenderScheduled = false;
}

vi.mock("react", () => ({
  useState<T>(initial: T | (() => T)) {
    const idx = hookRuntime.cursor++;
    if (!(idx in hookRuntime.states)) {
      hookRuntime.states[idx] = typeof initial === "function" ? (initial as () => T)() : initial;
    }
    const setState = (next: T | ((prev: T) => T)) => {
      const prev = hookRuntime.states[idx] as T;
      const resolved = typeof next === "function" ? (next as (p: T) => T)(prev) : next;
      if (!Object.is(prev, resolved)) {
        hookRuntime.states[idx] = resolved;
        hookRuntime.rerenderScheduled = true;
      }
    };
    return [hookRuntime.states[idx] as T, setState] as const;
  },
  useRef<T>(initial: T) {
    const idx = hookRuntime.cursor++;
    if (!(idx in hookRuntime.refs)) {
      hookRuntime.refs[idx] = { current: initial };
    }
    return hookRuntime.refs[idx] as { current: T };
  },
  useCallback<T extends (...args: never[]) => unknown>(fn: T, deps?: readonly unknown[]): T {
    const idx = hookRuntime.cursor++;
    const prev = hookRuntime.callbacks[idx];
    if (!prev || depsChanged(prev.deps, deps)) {
      hookRuntime.callbacks[idx] = { fn, deps };
    }
    return hookRuntime.callbacks[idx].fn as T;
  },
  useLayoutEffect(effect: () => CleanupFn, deps?: readonly unknown[]) {
    const idx = hookRuntime.cursor++;
    const prev = hookRuntime.effects[idx];
    if (!prev || depsChanged(prev.deps, deps)) {
      hookRuntime.effects[idx] = { deps, cleanup: prev?.cleanup };
      hookRuntime.pendingLayoutEffects.push({ slotIndex: idx, effect });
    }
  },
  useEffect(effect: () => CleanupFn, deps?: readonly unknown[]) {
    const idx = hookRuntime.cursor++;
    const prev = hookRuntime.effects[idx];
    if (!prev || depsChanged(prev.deps, deps)) {
      hookRuntime.effects[idx] = { deps, cleanup: prev?.cleanup };
      hookRuntime.pendingEffects.push({ slotIndex: idx, effect });
    }
  },
}));

import {
  useChatScroll,
  type UseChatScrollParams,
  type UseChatScrollResult,
} from "../src/renderer/components/chat/useChatScroll.js";

function flushEffects(queue: PendingEffect[]): void {
  const items = queue.splice(0, queue.length);
  for (const item of items) {
    const slot = hookRuntime.effects[item.slotIndex];
    if (typeof slot.cleanup === "function") {
      slot.cleanup();
    }
    slot.cleanup = item.effect();
  }
}

function makeMessage(id: string, role: ChatMessage["role"], text: string): ChatMessage {
  return {
    id,
    role,
    text,
    createdAt: "2026-12-04T00:00:00.000Z",
    isStreaming: false,
    toolChips: [],
    attachments: [],
  };
}

interface FakeScrollContainer {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  scrollToCalls: Array<{ top?: number; behavior?: ScrollBehavior }>;
  scrollTo: (opts: { top?: number; behavior?: ScrollBehavior }) => void;
  getBoundingClientRect: () => DOMRect;
}

function createFakeContainer(initialScrollHeight = 3000, clientHeight = 600): FakeScrollContainer {
  let internalScrollTop = 0;
  const container: FakeScrollContainer = {
    get scrollTop() {
      return internalScrollTop;
    },
    set scrollTop(value: number) {
      const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
      internalScrollTop = Math.min(maxTop, Math.max(0, value));
    },
    scrollHeight: initialScrollHeight,
    clientHeight,
    scrollToCalls: [],
    scrollTo(opts) {
      container.scrollToCalls.push(opts);
      if (typeof opts.top === "number") {
        container.scrollTop = opts.top;
      }
    },
    getBoundingClientRect() {
      return {
        top: 100,
        bottom: 100 + container.clientHeight,
        left: 0,
        right: 800,
        width: 800,
        height: container.clientHeight,
        x: 0,
        y: 100,
        toJSON: () => ({}),
      } as DOMRect;
    },
  };
  return container;
}

function createFakeMessageEl(offsetTop: number, height: number, container: FakeScrollContainer): HTMLDivElement {
  return {
    getBoundingClientRect() {
      const top = 100 + (offsetTop - container.scrollTop);
      return {
        top,
        bottom: top + height,
        left: 0,
        right: 700,
        width: 700,
        height,
        x: 0,
        y: top,
        toJSON: () => ({}),
      } as DOMRect;
    },
  } as unknown as HTMLDivElement;
}

describe("useChatScroll jump lifecycle regression", () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    vi.useFakeTimers();
    resetHookRuntime();
    (globalThis as { window: unknown }).window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    };
  });

  afterEach(() => {
    resetHookRuntime();
    vi.useRealTimers();
    (globalThis as { window: unknown }).window = originalWindow;
  });

  function createHarness(initialParams: UseChatScrollParams) {
    let currentParams = initialParams;
    let latestResult!: UseChatScrollResult;

    const renderOnce = (attach?: (res: UseChatScrollResult) => void) => {
      hookRuntime.cursor = 0;
      hookRuntime.rerenderScheduled = false;
      latestResult = useChatScroll(currentParams);
      attach?.(latestResult);
      flushEffects(hookRuntime.pendingLayoutEffects);
      flushEffects(hookRuntime.pendingEffects);
      // Drain state-triggered follow-up renders (matching React commit loop)
      let guard = 0;
      while (hookRuntime.rerenderScheduled && guard < 8) {
        guard += 1;
        hookRuntime.cursor = 0;
        hookRuntime.rerenderScheduled = false;
        latestResult = useChatScroll(currentParams);
        flushEffects(hookRuntime.pendingLayoutEffects);
        flushEffects(hookRuntime.pendingEffects);
      }
      return latestResult;
    };

    return {
      mount(attach: (res: UseChatScrollResult) => void) {
        return renderOnce(attach);
      },
      rerender(nextParams: Partial<UseChatScrollParams>) {
        currentParams = { ...currentParams, ...nextParams };
        return renderOnce();
      },
      get current() {
        return latestResult;
      },
    };
  }

  it("does not jump back to an older message when sending a new message after clicking Scroll to Bottom", () => {
    const container = createFakeContainer(3000, 600);
    const messages = [
      makeMessage("m-1", "user", "Question 1"),
      makeMessage("m-2", "assistant", "Answer 1"),
      makeMessage("m-3", "user", "Question 2"),
      makeMessage("m-4", "assistant", "Answer 2"),
    ];
    const onClearJumpRequest = vi.fn();

    const harness = createHarness({
      activeChatSessionId: "sess-1",
      messages,
      renderedMessageCount: messages.length,
      jumpRequest: null,
      onClearJumpRequest,
    });

    harness.mount((res) => {
      (res.scrollContainerRef as { current: HTMLDivElement | null }).current =
        container as unknown as HTMLDivElement;
      res.registerMessageEl("m-2", createFakeMessageEl(400, 100, container));
      res.registerMessageEl("m-4", createFakeMessageEl(2700, 100, container));
    });

    // Initial mount scrolls to bottom (max scrollTop = 3000 - 600 = 2400)
    expect(container.scrollTop).toBe(2400);

    // 1. User jumps from Questions sidebar to older message m-2
    const staleJumpReq = { messageId: "m-2", nonce: 1 };
    harness.rerender({ jumpRequest: staleJumpReq });

    // Target m-2 (offset 400, height 100) centered in 600px viewport -> 400 - 250 = 150
    expect(container.scrollTop).toBe(150);
    expect(harness.current.highlightedMessageId).toBe("m-2");
    expect(harness.current.showScrollToBottom).toBe(true);
    expect(onClearJumpRequest).toHaveBeenCalledWith(1);

    // 2. Even if parent clears jumpRequest immediately, highlight remains until cleared or 1800ms elapses
    harness.rerender({ jumpRequest: null });
    expect(harness.current.highlightedMessageId).toBe("m-2");

    // 3. User clicks "Scroll to bottom" button -> smoothly scrolls to bottom and clears highlight immediately
    harness.current.handleScrollToBottomClick();
    harness.rerender({});
    expect(container.scrollToCalls).toEqual([{ top: 3000, behavior: "smooth" }]);
    expect(container.scrollTop).toBe(2400);
    expect(harness.current.highlightedMessageId).toBeNull();
    expect(harness.current.showScrollToBottom).toBe(false);

    // Browser fires scroll event at bottom
    harness.current.handleChatScroll();
    harness.rerender({});

    // 4. User types and sends a new message -> messages grows and renderedMessageCount increases
    container.scrollHeight = 3200;
    const afterUserSend = [...messages, makeMessage("m-5", "user", "Follow-up message")];
    harness.rerender({
      messages: afterUserSend,
      renderedMessageCount: afterUserSend.length,
    });
    expect(container.scrollTop).toBe(2600);

    // 5. Assistant reply appends right after -> renderedMessageCount increases again
    container.scrollHeight = 3400;
    const afterAssistantAppend = [
      ...afterUserSend,
      makeMessage("m-6", "assistant", "Streaming reply..."),
    ];
    harness.rerender({
      messages: afterAssistantAppend,
      renderedMessageCount: afterAssistantAppend.length,
    });
    // Must stay pinned to bottom (3400 - 600 = 2800), NEVER pulled back to 150!
    expect(container.scrollTop).toBe(2800);
    expect(harness.current.highlightedMessageId).toBeNull();
  });

  it("still refuses to re-jump even if a caller never clears jumpRequest prop after jumping", () => {
    const container = createFakeContainer(3000, 600);
    const messages = [
      makeMessage("m-1", "user", "Old Q"),
      makeMessage("m-2", "assistant", "Old A"),
    ];

    const harness = createHarness({
      activeChatSessionId: "sess-1",
      messages,
      renderedMessageCount: messages.length,
      jumpRequest: null,
    });

    harness.mount((res) => {
      (res.scrollContainerRef as { current: HTMLDivElement | null }).current =
        container as unknown as HTMLDivElement;
      res.registerMessageEl("m-2", createFakeMessageEl(350, 100, container));
    });
    expect(container.scrollTop).toBe(2400);

    // Jump once (caller keeps passing the same jumpRequest object forever)
    const persistentJumpReq = { messageId: "m-2", nonce: 1 };
    harness.rerender({ jumpRequest: persistentJumpReq });
    expect(container.scrollTop).toBe(100); // 350 - 250 = 100

    // Click "Scroll to bottom"
    harness.current.handleScrollToBottomClick();
    harness.rerender({ jumpRequest: persistentJumpReq });
    expect(container.scrollTop).toBe(2400);
    harness.current.handleChatScroll();

    // Send user message + append assistant reply (renderedMessageCount changes twice)
    container.scrollHeight = 3200;
    const step1 = [...messages, makeMessage("m-3", "user", "New message")];
    harness.rerender({
      messages: step1,
      renderedMessageCount: step1.length,
      jumpRequest: persistentJumpReq,
    });
    expect(container.scrollTop).toBe(2600);

    container.scrollHeight = 3400;
    const step2 = [...step1, makeMessage("m-4", "assistant", "New reply")];
    harness.rerender({
      messages: step2,
      renderedMessageCount: step2.length,
      jumpRequest: persistentJumpReq,
    });
    expect(container.scrollTop).toBe(2800);

    // Re-clicking the same question issues a NEW nonce (nonce: 2) -> jumps cleanly again
    harness.rerender({ jumpRequest: { messageId: "m-2", nonce: 2 } });
    expect(container.scrollTop).toBe(100);
    expect(harness.current.highlightedMessageId).toBe("m-2");
  });

  it("waits until an unrendered older message mounts, jumps once, then ignores later renderedMessageCount changes", () => {
    const container = createFakeContainer(4000, 600);
    const messages = [
      makeMessage("m-old", "assistant", "Very old answer"),
      makeMessage("m-recent", "assistant", "Recent answer"),
    ];
    const onClearJumpRequest = vi.fn();

    const harness = createHarness({
      activeChatSessionId: "sess-1",
      messages,
      renderedMessageCount: 1,
      jumpRequest: null,
      onClearJumpRequest,
    });

    harness.mount((res) => {
      (res.scrollContainerRef as { current: HTMLDivElement | null }).current =
        container as unknown as HTMLDivElement;
      // Only m-recent is mounted initially; m-old is outside the initial window
      res.registerMessageEl("m-recent", createFakeMessageEl(3700, 100, container));
    });
    expect(container.scrollTop).toBe(3400);

    // 1. Jump requested for unmounted m-old -> does NOT consume or clear yet
    const jumpReq = { messageId: "m-old", nonce: 7 };
    harness.rerender({ jumpRequest: jumpReq });
    expect(container.scrollTop).toBe(3400);
    expect(onClearJumpRequest).not.toHaveBeenCalled();

    // 2. Window expands and m-old mounts -> jumps exactly once and clears request
    harness.current.registerMessageEl("m-old", createFakeMessageEl(500, 100, container));
    harness.rerender({ jumpRequest: jumpReq, renderedMessageCount: 2 });
    expect(container.scrollTop).toBe(250); // 500 - 250 = 250
    expect(onClearJumpRequest).toHaveBeenCalledTimes(1);
    expect(onClearJumpRequest).toHaveBeenCalledWith(7);

    // 3. User clicks Scroll to bottom, then new messages increase renderedMessageCount -> no re-jump
    harness.current.handleScrollToBottomClick();
    harness.current.handleChatScroll();
    container.scrollHeight = 4200;
    const nextMessages = [...messages, makeMessage("m-next", "user", "Hello")];
    harness.rerender({
      messages: nextMessages,
      renderedMessageCount: 3,
      jumpRequest: jumpReq,
    });
    expect(container.scrollTop).toBe(3600);
  });

  it("cancels an unmounted pending jump if the user clicks Scroll to Bottom or sends before it mounts", () => {
    const container = createFakeContainer(4000, 600);
    const messages = [
      makeMessage("m-old", "assistant", "Very old answer"),
      makeMessage("m-recent", "assistant", "Recent answer"),
    ];
    const onClearJumpRequest = vi.fn();

    const harness = createHarness({
      activeChatSessionId: "sess-1",
      messages,
      renderedMessageCount: 1,
      jumpRequest: null,
      onClearJumpRequest,
    });

    harness.mount((res) => {
      (res.scrollContainerRef as { current: HTMLDivElement | null }).current =
        container as unknown as HTMLDivElement;
    });
    container.scrollTop = 3400;

    // Pending jump for unmounted m-old
    const pendingJump = { messageId: "m-old", nonce: 9 };
    harness.rerender({ jumpRequest: pendingJump });
    expect(onClearJumpRequest).not.toHaveBeenCalled();

    // User clicks Scroll to Bottom before m-old finishes expanding
    harness.current.handleScrollToBottomClick();
    expect(onClearJumpRequest).toHaveBeenCalledWith(9);

    // Even if m-old later mounts while stale prop is present, it must NOT jump back
    harness.current.registerMessageEl("m-old", createFakeMessageEl(500, 100, container));
    harness.rerender({ jumpRequest: pendingJump, renderedMessageCount: 2 });
    expect(container.scrollTop).toBe(3400);
  });

  it("clears pending jump & highlight when the user manually scrolls back to bottom", () => {
    const container = createFakeContainer(3000, 600);
    const messages = [
      makeMessage("m-1", "assistant", "Old message"),
      makeMessage("m-2", "assistant", "Latest message"),
    ];
    const onClearJumpRequest = vi.fn();

    const harness = createHarness({
      activeChatSessionId: "sess-1",
      messages,
      renderedMessageCount: 2,
      jumpRequest: null,
      onClearJumpRequest,
    });

    harness.mount((res) => {
      (res.scrollContainerRef as { current: HTMLDivElement | null }).current =
        container as unknown as HTMLDivElement;
      res.registerMessageEl("m-1", createFakeMessageEl(400, 100, container));
    });
    container.scrollTop = 2400;

    // Jump up to m-1
    harness.rerender({ jumpRequest: { messageId: "m-1", nonce: 3 } });
    expect(container.scrollTop).toBe(150);
    expect(harness.current.highlightedMessageId).toBe("m-1");

    // User manually scrolls down to the bottom
    container.scrollTop = 2400;
    harness.current.handleChatScroll();
    harness.rerender({ jumpRequest: null });
    expect(harness.current.highlightedMessageId).toBeNull();
    expect(harness.current.showScrollToBottom).toBe(false);
  });

  it("auto-clears the jump highlight after 1800ms even after parent clears jumpRequest", () => {
    const container = createFakeContainer(3000, 600);
    const messages = [makeMessage("m-1", "assistant", "Old message")];

    const harness = createHarness({
      activeChatSessionId: "sess-1",
      messages,
      renderedMessageCount: 1,
      jumpRequest: null,
    });

    harness.mount((res) => {
      (res.scrollContainerRef as { current: HTMLDivElement | null }).current =
        container as unknown as HTMLDivElement;
      res.registerMessageEl("m-1", createFakeMessageEl(400, 100, container));
    });

    harness.rerender({ jumpRequest: { messageId: "m-1", nonce: 1 } });
    expect(harness.current.highlightedMessageId).toBe("m-1");

    // Parent clears jumpRequest right away -> timer must survive and clear at 1800ms
    harness.rerender({ jumpRequest: null });
    expect(harness.current.highlightedMessageId).toBe("m-1");

    vi.advanceTimersByTime(1799);
    harness.rerender({});
    expect(harness.current.highlightedMessageId).toBe("m-1");

    vi.advanceTimersByTime(1);
    harness.rerender({});
    expect(harness.current.highlightedMessageId).toBeNull();
  });
});
