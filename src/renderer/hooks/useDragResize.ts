import { useCallback, useEffect, useRef } from "react";
import type React from "react";

export type UseDragResizeOptions = {
  /** Cursor to apply on document.body while dragging. Defaults to col-resize (x) or row-resize (y). */
  cursor?: string;
  /** Optional callback fired when dragging starts. */
  onStart?: () => void;
  /** Optional callback fired on mouseup or window blur. */
  onEnd?: () => void;
} & (
  | { axis?: "x" | "y"; onResize: (deltaPx: number) => void }
  | { axis: "both"; onResize: (deltaX: number, deltaY: number) => void }
);

/**
 * Shared requestAnimationFrame-throttled drag-resize hook with automatic
 * window listener & body style cleanup on mouseup and component unmount.
 */
export function useDragResize(
  options: UseDragResizeOptions,
): (e: React.MouseEvent, cursorOverride?: string) => void {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  return useCallback((e: React.MouseEvent, cursorOverride?: string) => {
    e.preventDefault();
    cleanupRef.current?.();

    const opts = optionsRef.current;
    const axis = opts.axis ?? "x";
    const startX = e.clientX;
    const startY = e.clientY;
    const cursor = cursorOverride ?? opts.cursor ?? (axis === "y" ? "row-resize" : "col-resize");

    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = cursor;
    document.body.style.userSelect = "none";

    opts.onStart?.();

    let rafId: number | null = null;
    let deltaX = 0;
    let deltaY = 0;

    const applyResize = (): void => {
      const current = optionsRef.current;
      if (current.axis === "both") {
        current.onResize(deltaX, deltaY);
      } else {
        current.onResize(axis === "y" ? deltaY : deltaX);
      }
    };

    const handleMove = (ev: MouseEvent): void => {
      deltaX = ev.clientX - startX;
      deltaY = ev.clientY - startY;
      if (rafId === null) {
        if (typeof window.requestAnimationFrame === "function") {
          rafId = window.requestAnimationFrame(() => {
            rafId = null;
            applyResize();
          });
        } else {
          applyResize();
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
      window.removeEventListener("blur", handleUp);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      cleanupRef.current = null;
    };

    const handleUp = (): void => {
      const hadPending = rafId !== null;
      cleanup();
      if (hadPending) {
        applyResize();
      }
      optionsRef.current.onEnd?.();
    };

    cleanupRef.current = cleanup;
    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleUp);
    window.addEventListener("blur", handleUp);
  }, []);
}
