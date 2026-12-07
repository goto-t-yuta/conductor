import { useEffect, useRef, useState } from "react";

export const DEFAULT_STREAMING_MARKDOWN_THROTTLE_MS = 110;

export interface StreamingTextThrottler {
  push: (text: string, isStreaming: boolean, intervalMs?: number) => void;
  dispose: () => void;
}

/**
 * Stateful leading+trailing throttler used by `useThrottledStreamingText`:
 * - Non-streaming updates commit immediately with zero delay and reset timing state.
 * - While streaming, the first chunk commits immediately, subsequent bursts within
 *   `intervalMs` coalesce into a single trailing commit, and stopping streaming flushes
 *   the latest text immediately.
 */
export function createStreamingTextThrottler(
  initialText: string,
  onCommit: (nextText: string) => void,
  nowFn: () => number = () => Date.now(),
): StreamingTextThrottler {
  let committedText = initialText;
  let latestText = initialText;
  let lastCommittedAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clearPendingTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const commit = (nextText: string, timestamp: number): void => {
    lastCommittedAt = timestamp;
    if (committedText !== nextText) {
      committedText = nextText;
      onCommit(nextText);
    }
  };

  return {
    push(text: string, isStreaming: boolean, intervalMs = DEFAULT_STREAMING_MARKDOWN_THROTTLE_MS) {
      latestText = text;

      if (!isStreaming) {
        clearPendingTimer();
        commit(text, 0);
        return;
      }

      if (committedText === text) {
        return;
      }

      if (intervalMs <= 0) {
        clearPendingTimer();
        commit(text, nowFn());
        return;
      }

      const now = nowFn();
      const elapsed = now - lastCommittedAt;

      if (elapsed >= intervalMs) {
        clearPendingTimer();
        commit(text, now);
        return;
      }

      if (timer === null) {
        const remaining = Math.max(0, intervalMs - elapsed);
        timer = setTimeout(() => {
          timer = null;
          commit(latestText, nowFn());
        }, remaining);
      }
    },
    dispose() {
      clearPendingTimer();
    },
  };
}

/**
 * Throttles streaming text updates for expensive Markdown/KaTeX rendering while
 * always returning the latest text synchronously whenever `isStreaming` is false.
 */
export function useThrottledStreamingText(
  text: string,
  isStreaming: boolean,
  intervalMs = DEFAULT_STREAMING_MARKDOWN_THROTTLE_MS,
): string {
  const [throttledText, setThrottledText] = useState(text);
  const throttlerRef = useRef<StreamingTextThrottler | null>(null);
  if (throttlerRef.current === null) {
    throttlerRef.current = createStreamingTextThrottler(text, setThrottledText);
  }

  useEffect(() => {
    throttlerRef.current?.push(text, isStreaming, intervalMs);
  }, [text, isStreaming, intervalMs]);

  useEffect(() => {
    return () => {
      throttlerRef.current?.dispose();
    };
  }, []);

  return isStreaming ? throttledText : text;
}
