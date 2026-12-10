import React, { useRef, useState } from "react";
import { useDragResize } from "../../hooks/useDragResize.js";

const MIN_WIDTH = 520;
const MIN_HEIGHT = 300;
const SIZE_STORAGE_KEY = "conductor.taskInspectorSize";

interface InspectorSize {
  width: number;
  height: number;
}

const handles = [
  { edge: "n", x: 0, y: -1, cursor: "ns-resize", position: "inset-x-2 -top-[7px] h-2" },
  { edge: "s", x: 0, y: 1, cursor: "ns-resize", position: "inset-x-2 -bottom-[7px] h-2" },
  { edge: "w", x: -1, y: 0, cursor: "ew-resize", position: "inset-y-2 -left-[7px] w-2" },
  { edge: "e", x: 1, y: 0, cursor: "ew-resize", position: "inset-y-2 -right-[7px] w-2" },
  { edge: "nw", x: -1, y: -1, cursor: "nwse-resize", position: "-left-1 -top-1 size-3" },
  { edge: "ne", x: 1, y: -1, cursor: "nesw-resize", position: "-right-1 -top-1 size-3" },
  { edge: "sw", x: -1, y: 1, cursor: "nesw-resize", position: "-left-1 -bottom-1 size-3" },
  { edge: "se", x: 1, y: 1, cursor: "nwse-resize", position: "-right-1 -bottom-1 size-3" },
] as const;

interface ResizeSession {
  handle: (typeof handles)[number];
  start: InspectorSize;
  latest?: InspectorSize;
}

function loadSize(): InspectorSize | undefined {
  try {
    const saved = JSON.parse(window.localStorage.getItem(SIZE_STORAGE_KEY) ?? "null");
    if (
      Number.isFinite(saved?.width) &&
      saved.width >= MIN_WIDTH &&
      Number.isFinite(saved?.height) &&
      saved.height >= MIN_HEIGHT
    ) {
      return { width: saved.width, height: saved.height };
    }
  } catch {
    // The inspector can still be resized when local storage is unavailable.
  }
  return undefined;
}

function saveSize(size: InspectorSize) {
  try {
    window.localStorage.setItem(
      SIZE_STORAGE_KEY,
      JSON.stringify({
        width: Math.max(MIN_WIDTH, size.width),
        height: Math.max(MIN_HEIGHT, size.height),
      }),
    );
  } catch {
    // Keep the current layout even if persistence fails.
  }
}

export function resizeInspectorDimension(
  size: number,
  outwardDelta: number,
  available: number,
  minimum: number,
): number {
  return Math.min(available, Math.max(minimum, size + 2 * outwardDelta));
}

interface TaskInspectorFrameProps {
  title: string;
  wide: boolean;
  onClose: () => void;
  children: React.ReactNode;
}

export function TaskInspectorFrame({ title, wide, onClose, children }: TaskInspectorFrameProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<ResizeSession | null>(null);
  const [size, setSize] = useState(loadSize);
  const [activeCursor, setActiveCursor] = useState<string | null>(null);
  const defaultMaxWidth = wide ? "max-w-3xl" : "max-w-2xl";

  const startDrag = useDragResize({
    axis: "both",
    onResize: (deltaX, deltaY) => {
      const stage = stageRef.current;
      const session = sessionRef.current;
      if (!stage || !session) return;
      const { start, handle } = session;
      const dx = handle.x * deltaX;
      const dy = handle.y * deltaY;
      if (!session.latest && dx === 0 && dy === 0) return;

      const next = {
        width: handle.x
          ? resizeInspectorDimension(start.width, dx, stage.clientWidth, MIN_WIDTH)
          : size?.width ?? start.width,
        height: handle.y
          ? resizeInspectorDimension(start.height, dy, stage.clientHeight, MIN_HEIGHT)
          : size?.height ?? start.height,
      };
      session.latest = next;
      setSize(next);
    },
    onEnd: () => {
      const latest = sessionRef.current?.latest;
      if (latest) saveSize(latest);
      sessionRef.current = null;
      setActiveCursor(null);
    },
  });

  const startResize = (e: React.MouseEvent, handle: ResizeSession["handle"]) => {
    const frame = frameRef.current;
    if (e.button !== 0 || !frame || sessionRef.current) return;

    const { width, height } = frame.getBoundingClientRect();
    sessionRef.current = { handle, start: { width, height } };
    setActiveCursor(handle.cursor);
    startDrag(e, handle.cursor);
  };

  return (
    <div className="no-drag fixed inset-0 z-50">
      <div className="absolute inset-0 bg-black/55" onClick={onClose} aria-hidden="true" />
      <div ref={stageRef} className="pointer-events-none absolute inset-6 flex items-center justify-center">
        <div
          ref={frameRef}
          role="dialog"
          aria-modal="true"
          aria-label={title}
          className={`pointer-events-auto absolute flex w-full flex-col ${size ? "max-w-full" : defaultMaxWidth}`}
          style={{
            width: size?.width,
            height: size?.height,
            minWidth: `min(${MIN_WIDTH}px, 100%)`,
            minHeight: `min(${MIN_HEIGHT}px, 100%)`,
            maxHeight: size ? "100%" : "min(86vh, 100%)",
          }}
        >
          {children}
          {handles.map((handle) => (
            <div
              key={handle.edge}
              aria-hidden="true"
              data-resize-edge={handle.edge}
              className={`absolute ${handle.position}`}
              style={{ cursor: handle.cursor }}
              onMouseDown={(e) => startResize(e, handle)}
            />
          ))}
        </div>
      </div>
      {activeCursor && (
        <div aria-hidden="true" className="absolute inset-0 z-10" style={{ cursor: activeCursor }} />
      )}
    </div>
  );
}
