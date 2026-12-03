import { useCallback, useEffect, useRef } from "react";
import type React from "react";

export interface UseDragResizeOptions {
  /** Axis of drag movement. */
  axis?: "x" | "y";
  /** Cursor to apply on document.body while dragging. Defaults to col-resize (x) or row-resize (y). */
  cursor?: string;
  /** Called once per animation frame with the latest pointer delta from drag start. */
  onResize: (deltaPx: number) => void;
  /** Optional callback fired when dragging starts. */
  onStart?: () => void;
  /** Optional callback fired when dragging ends (or unmounts while active). */
  onEnd?: () => void;
}

/**
 * Shared requestAnimationFrame-throttled drag-resize hook with automatic
 * window listener & body style cleanup on mouseup and component unmount.
 */
export function useDragResize(options: UseDragResizeOptions): (e: React.MouseEvent) => void {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  return useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    cleanupRef.current?.();

    const opts = optionsRef.current;
    const axis = opts.axis ?? "x";
    const startPos = axis === "x" ? e.clientX : e.clientY;
    const cursor = opts.cursor ?? (axis === "x" ? "col-resize" : "row-resize");

    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = cursor;
    document.body.style.userSelect = "none";

    opts.onStart?.();

    let rafId: number | null = null;
    let latestDelta = 0;

    const flush = (): void => {
      rafId = null;
      optionsRef.current.onResize(latestDelta);
    };

    const handleMove = (ev: MouseEvent): void => {
      const currentPos = axis === "x" ? ev.clientX : ev.clientY;
      latestDelta = currentPos - startPos;
      if (rafId === null) {
        if (typeof window.requestAnimationFrame === "function") {
          rafId = window.requestAnimationFrame(flush);
        } else {
          flush();
        }
      }
    };

    const cleanup = (): void => {
      if (rafId !== null && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleUp);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      cleanupRef.current = null;
    };

    const handleUp = (): void => {
      const hadPending = rafId !== null;
      cleanup();
      if (hadPending) {
        optionsRef.current.onResize(latestDelta);
      }
      optionsRef.current.onEnd?.();
    };

    cleanupRef.current = cleanup;
    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
  }, []);
}
