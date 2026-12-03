import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export type BranchTooltipTone = "default" | "amber" | "indigo" | "emerald" | "sky" | "rose";

export interface BranchTooltipPositionInput {
  triggerRect: {
    top: number;
    bottom: number;
    left: number;
    right: number;
    width: number;
    height: number;
  };
  tooltipWidth: number;
  tooltipHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  gap?: number;
  margin?: number;
}

export interface BranchTooltipPosition {
  top: number;
  left: number;
  placement: "top" | "bottom";
  arrowLeft: number;
}

/**
 * Pure position calculator for fixed-position tooltips.
 * Prefers placing above the trigger, automatically flips below when space above is tight,
 * and clamps horizontally within the viewport so long branch names are never clipped.
 */
export function computeBranchTooltipPosition({
  triggerRect,
  tooltipWidth,
  tooltipHeight,
  viewportWidth,
  viewportHeight,
  gap = 7,
  margin = 8,
}: BranchTooltipPositionInput): BranchTooltipPosition {
  const safeWidth = Math.max(1, tooltipWidth);
  const safeHeight = Math.max(1, tooltipHeight);

  const spaceAbove = triggerRect.top - margin;
  const spaceBelow = viewportHeight - triggerRect.bottom - margin;
  const preferTop = spaceAbove >= safeHeight + gap || spaceAbove >= spaceBelow;
  const placement: "top" | "bottom" = preferTop ? "top" : "bottom";

  const rawTop =
    placement === "top"
      ? triggerRect.top - safeHeight - gap
      : triggerRect.bottom + gap;
  const maxTop = Math.max(margin, viewportHeight - safeHeight - margin);
  const top = Math.min(Math.max(margin, rawTop), maxTop);

  const triggerCenterX = triggerRect.left + triggerRect.width / 2;
  const rawLeft = triggerRect.left;
  const maxLeft = Math.max(margin, viewportWidth - safeWidth - margin);
  const left = Math.min(Math.max(margin, rawLeft), maxLeft);

  const arrowLeft = Math.min(Math.max(12, triggerCenterX - left), Math.max(12, safeWidth - 12));

  return { top, left, placement, arrowLeft };
}

const TONE_DOT_CLASS: Record<BranchTooltipTone, string> = {
  default: "bg-zinc-400",
  amber: "bg-amber-400",
  indigo: "bg-indigo-400",
  emerald: "bg-emerald-400",
  sky: "bg-sky-400",
  rose: "bg-rose-400",
};

const TONE_TAG_CLASS: Record<BranchTooltipTone, string> = {
  default: "bg-zinc-700/90 text-zinc-200 border-zinc-600/80",
  amber: "bg-amber-500/20 text-amber-300 border-amber-400/35",
  indigo: "bg-indigo-500/25 text-indigo-200 border-indigo-400/35",
  emerald: "bg-emerald-500/20 text-emerald-300 border-emerald-400/35",
  sky: "bg-sky-500/20 text-sky-300 border-sky-400/35",
  rose: "bg-rose-500/25 text-rose-200 border-rose-400/40",
};

export interface BranchTooltipProps {
  /** Human-readable branch role (e.g. "プロジェクトの現在ブランチ"). */
  roleLabel: string;
  /** Full branch name rendered without truncation. */
  branchName: string;
  /** Optional short status pill next to the role label (e.g. "デフォルト以外", "コンフリクト"). */
  statusTag?: string | null;
  /** Optional concise supporting detail line (e.g. parent / source branch or PR URL). */
  detail?: string | null;
  /** Semantic color accent for the role dot & status pill. */
  tone?: BranchTooltipTone;
  /**
   * When true, adds tabIndex={0}, focus/blur open-close, Escape dismiss, and touch tap toggle.
   * Keep false when rendered inside an interactive <button> to avoid nested focusable elements.
   */
  focusable?: boolean;
  /** Accessible label for screen readers & non-visual inspection. */
  ariaLabel?: string;
  /** Classes applied to the trigger span itself. */
  className?: string;
  /** data-testid applied to the trigger element. */
  testId?: string;
  /** Optional data-branch attribute on the trigger element. */
  dataBranch?: string;
  /** Optional data-non-default-branch attribute on the trigger element. */
  dataNonDefaultBranch?: "true" | "false";
  /** data-testid applied to the floating tooltip element. */
  tooltipTestId?: string;
  /** Initial open state (mainly for tests/preview harnesses). */
  defaultOpen?: boolean;
  children: React.ReactNode;
}

export const BranchTooltip: React.FC<BranchTooltipProps> = ({
  roleLabel,
  branchName,
  statusTag,
  detail,
  tone = "default",
  focusable = false,
  ariaLabel,
  className = "",
  testId,
  dataBranch,
  dataNonDefaultBranch,
  tooltipTestId = "branch-tooltip-popover",
  defaultOpen = false,
  children,
}) => {
  const tooltipId = useId();
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const lastPointerTypeRef = useRef<string>("mouse");

  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [position, setPosition] = useState<BranchTooltipPosition | null>(null);

  const cancelCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null && typeof window !== "undefined") {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const openNow = useCallback(() => {
    cancelCloseTimer();
    setIsOpen(true);
  }, [cancelCloseTimer]);

  const scheduleClose = useCallback(() => {
    cancelCloseTimer();
    if (typeof window === "undefined") {
      setIsOpen(false);
      return;
    }
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setIsOpen(false);
    }, 80);
  }, [cancelCloseTimer]);

  const closeImmediately = useCallback(() => {
    cancelCloseTimer();
    setIsOpen(false);
  }, [cancelCloseTimer]);

  useEffect(() => {
    return () => {
      cancelCloseTimer();
    };
  }, [cancelCloseTimer]);

  const updatePosition = useCallback(() => {
    if (typeof window === "undefined") return;
    const triggerEl = triggerRef.current;
    if (!triggerEl) return;
    const rect = triggerEl.getBoundingClientRect();
    const tooltipRect = tooltipRef.current?.getBoundingClientRect();
    const tooltipWidth = tooltipRect && tooltipRect.width > 0 ? tooltipRect.width : 240;
    const tooltipHeight = tooltipRect && tooltipRect.height > 0 ? tooltipRect.height : 72;

    setPosition(
      computeBranchTooltipPosition({
        triggerRect: rect,
        tooltipWidth,
        tooltipHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      }),
    );
  }, []);

  useIsomorphicLayoutEffect(() => {
    if (!isOpen) {
      setPosition(null);
      return;
    }
    updatePosition();
  }, [isOpen, updatePosition, roleLabel, branchName, statusTag, detail]);

  useEffect(() => {
    if (!isOpen || typeof window === "undefined") return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeImmediately();
      }
    };
    const handleScroll = (e: Event) => {
      if (tooltipRef.current && e.target instanceof Node && tooltipRef.current.contains(e.target)) {
        return;
      }
      closeImmediately();
    };
    const handleResize = () => {
      updatePosition();
    };
    const handleOutsidePointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (triggerRef.current?.contains(target) || tooltipRef.current?.contains(target)) {
        return;
      }
      closeImmediately();
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", handleResize);
    window.addEventListener("pointerdown", handleOutsidePointerDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("pointerdown", handleOutsidePointerDown, true);
    };
  }, [isOpen, closeImmediately, updatePosition]);

  const computedAriaLabel =
    ariaLabel ??
    [roleLabel + `: ${branchName}`, statusTag ? `(${statusTag})` : null, detail || null]
      .filter(Boolean)
      .join(" · ");

  const focusRingClass = focusable
    ? "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-indigo-500/80 focus-visible:ring-offset-1 focus-visible:ring-offset-white dark:focus-visible:ring-offset-[#191d26]"
    : "";

  const tooltipContent = isOpen ? (
    <div
      ref={tooltipRef}
      id={tooltipId}
      role="tooltip"
      data-testid={tooltipTestId}
      data-placement={position?.placement ?? "top"}
      onMouseEnter={openNow}
      onMouseLeave={scheduleClose}
      onClick={(e) => e.stopPropagation()}
      style={
        position
          ? { top: `${position.top}px`, left: `${position.left}px` }
          : { top: "-9999px", left: "-9999px", opacity: 0 }
      }
      className="fixed z-[120] min-w-[180px] max-w-[min(360px,calc(100vw-16px))] rounded-lg bg-zinc-900/96 dark:bg-zinc-950/96 text-zinc-50 border border-zinc-700/85 shadow-xl backdrop-blur-sm px-2.5 py-2 text-left pointer-events-auto"
    >
      <div className="flex items-center gap-1.5 flex-wrap">
        <span
          className={`w-1.5 h-1.5 rounded-full shrink-0 ${TONE_DOT_CLASS[tone]}`}
          aria-hidden="true"
        />
        <span className="text-[10.5px] font-semibold tracking-tight text-zinc-100 leading-snug">
          {roleLabel}
        </span>
        {statusTag && (
          <span
            className={`px-1.5 py-0.25 rounded-full text-[9.5px] font-medium border leading-tight ${TONE_TAG_CLASS[tone]}`}
          >
            {statusTag}
          </span>
        )}
      </div>
      <div
        data-testid={`${tooltipTestId}-branch`}
        className="mt-1 px-1.5 py-1 rounded bg-white/[0.08] border border-white/[0.08] font-mono text-[11px] font-medium text-white leading-snug break-all select-text"
      >
        {branchName}
      </div>
      {detail && (
        <div
          data-testid={`${tooltipTestId}-detail`}
          className="mt-1 text-[10px] leading-snug text-zinc-300 break-all"
        >
          {detail}
        </div>
      )}
      {position && (
        <span
          aria-hidden="true"
          style={{ left: `${position.arrowLeft}px` }}
          className={`pointer-events-none absolute -translate-x-1/2 w-2 h-2 rotate-45 bg-zinc-900 dark:bg-zinc-950 ${
            position.placement === "top"
              ? "-bottom-[4.5px] border-r border-b border-zinc-700/85"
              : "-top-[4.5px] border-l border-t border-zinc-700/85"
          }`}
        />
      )}
    </div>
  ) : null;

  return (
    <>
      <span
        ref={triggerRef}
        data-testid={testId}
        data-branch={dataBranch}
        data-non-default-branch={dataNonDefaultBranch}
        data-tooltip-role={roleLabel}
        data-tooltip-branch={branchName}
        tabIndex={focusable ? 0 : undefined}
        aria-label={computedAriaLabel}
        aria-describedby={isOpen ? tooltipId : undefined}
        onMouseEnter={openNow}
        onMouseLeave={scheduleClose}
        onFocus={focusable ? openNow : undefined}
        onBlur={focusable ? closeImmediately : undefined}
        onKeyDown={
          focusable
            ? (e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  closeImmediately();
                } else if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  e.stopPropagation();
                  setIsOpen((prev) => !prev);
                }
              }
            : undefined
        }
        onPointerDown={
          focusable
            ? (e) => {
                lastPointerTypeRef.current = e.pointerType || "mouse";
              }
            : undefined
        }
        onClick={
          focusable
            ? (e) => {
                if (lastPointerTypeRef.current === "touch" || lastPointerTypeRef.current === "pen") {
                  e.stopPropagation();
                  e.preventDefault();
                  setIsOpen((prev) => !prev);
                }
              }
            : undefined
        }
        className={`${className} ${focusRingClass}`.trim()}
      >
        {children}
      </span>
      {tooltipContent &&
        (typeof document !== "undefined" ? createPortal(tooltipContent, document.body) : tooltipContent)}
    </>
  );
};
