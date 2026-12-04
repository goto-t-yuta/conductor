import type {
  IBuffer,
  IBufferCell,
  IBufferRange,
  ILink,
  ILinkHandler,
  ILinkProvider,
} from "@xterm/xterm";
import { isSafeInboxExternalUrl } from "../../shared/inbox.js";

export interface ExtractedTerminalUrl {
  url: string;
  startIndex: number;
  endIndex: number;
}

export interface TerminalLinkBufferTerminalLike {
  cols: number;
  buffer: {
    active: IBuffer;
  };
  hasSelection(): boolean;
}

export interface TerminalLinkActivationEventLike {
  button: number;
  preventDefault?: () => void;
}

export interface TerminalLinkCallbacks {
  onOpenExternalUrl?: (url: string) => void;
  onHoverLink?: (url: string) => void;
  onLeaveLink?: () => void;
}

/**
 * Matches ASCII `http://` and `https://` URL candidates while stopping at whitespace,
 * control characters, quotes, angle brackets, CJK characters, and full-width punctuation.
 */
const TERMINAL_WEB_URL_CANDIDATE_RE =
  /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/gi;

const TRAILING_PUNCTUATION_CHARS = new Set([".", ",", ";", ":", "!", "?", "'", '"', "`"]);

const MAX_WRAPPED_LINES_EACH_SIDE = 16;

function countOccurrences(text: string, char: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === char) count += 1;
  }
  return count;
}

/**
 * Validates that a URL is a safe `http://` or `https://` web URL aligned with
 * Conductor's external URL policy (`isSafeInboxExternalUrl` / `shell.openExternal`).
 */
export function normalizeSafeTerminalWebUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!isSafeInboxExternalUrl(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    if (protocol !== "http:" && protocol !== "https:") {
      return null;
    }
    if (!parsed.hostname) {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

export function isSafeTerminalWebUrl(raw: string | null | undefined): boolean {
  return normalizeSafeTerminalWebUrl(raw) !== null;
}

/**
 * Trims surrounding shell/prose trailing punctuation and unmatched closing brackets
 * while preserving balanced parentheses/brackets inside valid URLs (e.g. Wikipedia or IPv6).
 */
function trimTrailingUrlDelimiters(candidate: string): string {
  let end = candidate.length;
  while (end > 0) {
    const ch = candidate[end - 1]!;
    if (TRAILING_PUNCTUATION_CHARS.has(ch)) {
      end -= 1;
      continue;
    }
    if (ch === ")") {
      const slice = candidate.slice(0, end);
      if (countOccurrences(slice, ")") > countOccurrences(slice, "(")) {
        end -= 1;
        continue;
      }
    }
    if (ch === "]") {
      const slice = candidate.slice(0, end);
      if (countOccurrences(slice, "]") > countOccurrences(slice, "[")) {
        end -= 1;
        continue;
      }
    }
    break;
  }
  return candidate.slice(0, end);
}

/**
 * Extracts all valid `http://` and `https://` URLs with exact UTF-16 string offsets
 * from a logical terminal line.
 */
export function extractTerminalWebUrls(text: string): ExtractedTerminalUrl[] {
  if (!text || (!text.includes("http://") && !text.includes("https://") && !/https?:\/\//i.test(text))) {
    return [];
  }

  const results: ExtractedTerminalUrl[] = [];
  TERMINAL_WEB_URL_CANDIDATE_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TERMINAL_WEB_URL_CANDIDATE_RE.exec(text)) !== null) {
    const startIndex = match.index;
    // Avoid false positives when preceded immediately by an ASCII letter (e.g. `foohttp://...`)
    if (startIndex > 0 && /[A-Za-z]/.test(text[startIndex - 1]!)) {
      continue;
    }

    const rawCandidate = match[0];
    const trimmed = trimTrailingUrlDelimiters(rawCandidate);
    const safeUrl = normalizeSafeTerminalWebUrl(trimmed);
    if (!safeUrl) {
      continue;
    }

    results.push({
      url: safeUrl,
      startIndex,
      endIndex: startIndex + safeUrl.length,
    });
  }

  return results;
}

interface CellSpan {
  startX: number;
  endX: number;
  y: number;
}

interface LogicalBufferLine {
  text: string;
  charCells: CellSpan[];
}

/**
 * Reads the full logical line (joining wrapped physical lines around `bufferLineNumber`)
 * along with an exact UTF-16 offset -> 1-based buffer cell coordinate table.
 * Correctly accounts for wide (2-cell) characters such as Japanese/CJK glyphs and emojis.
 */
export function readLogicalBufferLine(
  buffer: IBuffer,
  cols: number,
  bufferLineNumber: number,
): LogicalBufferLine | null {
  const targetIndex = bufferLineNumber - 1;
  if (targetIndex < 0 || targetIndex >= buffer.length) {
    return null;
  }
  if (!buffer.getLine(targetIndex)) {
    return null;
  }

  let startIndex = targetIndex;
  let backSteps = 0;
  while (
    startIndex > 0 &&
    backSteps < MAX_WRAPPED_LINES_EACH_SIDE &&
    buffer.getLine(startIndex)?.isWrapped
  ) {
    startIndex -= 1;
    backSteps += 1;
  }

  let endIndex = targetIndex;
  let forwardSteps = 0;
  while (
    endIndex + 1 < buffer.length &&
    forwardSteps < MAX_WRAPPED_LINES_EACH_SIDE &&
    buffer.getLine(endIndex + 1)?.isWrapped
  ) {
    endIndex += 1;
    forwardSteps += 1;
  }

  const nullCell: IBufferCell = buffer.getNullCell();
  const textParts: string[] = [];
  const charCells: CellSpan[] = [];

  for (let row = startIndex; row <= endIndex; row++) {
    const line = buffer.getLine(row);
    if (!line) break;

    const maxCols = cols > 0 ? Math.min(line.length, cols) : line.length;
    const isLastPhysicalLine = row === endIndex;

    let lastNonEmptyCol = -1;
    for (let col = maxCols - 1; col >= 0; col--) {
      const cell = line.getCell(col, nullCell);
      if (!cell) continue;
      if (cell.getWidth() > 0 && cell.getChars() !== "") {
        lastNonEmptyCol = col;
        break;
      }
    }

    const effectiveCols = isLastPhysicalLine ? lastNonEmptyCol + 1 : maxCols;
    for (let col = 0; col < effectiveCols; col++) {
      const cell = line.getCell(col, nullCell);
      if (!cell) break;
      const width = cell.getWidth();
      if (width === 0) {
        // Trailing placeholder cell of a 2-column wide character
        continue;
      }
      const chars = cell.getChars();
      // On wrapped lines, a trailing empty cell at the last column is typically wide-char wrap padding
      if (!isLastPhysicalLine && chars === "" && col > lastNonEmptyCol && col === maxCols - 1) {
        continue;
      }
      const cellText = chars.length > 0 ? chars : " ";
      const span: CellSpan = {
        startX: col + 1,
        endX: col + width,
        y: row + 1,
      };
      textParts.push(cellText);
      for (let i = 0; i < cellText.length; i++) {
        charCells.push(span);
      }
    }
  }

  return {
    text: textParts.join(""),
    charCells,
  };
}

/**
 * Opens a validated external terminal link via Conductor's safe IPC channel
 * (`window.conductor.openExternalUrl` -> `shell.openExternal`), or via a provided
 * handler, with a safe `window.open` fallback when running outside Electron.
 */
export function openTerminalExternalUrl(
  url: string,
  customHandler?: (url: string) => void,
): boolean {
  const safeUrl = normalizeSafeTerminalWebUrl(url);
  if (!safeUrl) return false;

  if (customHandler) {
    customHandler(safeUrl);
    return true;
  }

  if (typeof window !== "undefined") {
    if (window.conductor?.openExternalUrl) {
      void window.conductor.openExternalUrl(safeUrl);
      return true;
    }
    if (typeof window.open === "function") {
      window.open(safeUrl, "_blank", "noopener,noreferrer");
      return true;
    }
  }
  return false;
}

/**
 * Handles link activation from xterm.js while guarding against non-primary clicks
 * (e.g. right-click context menu) and accidental activation during drag selection.
 */
export function handleTerminalLinkActivate(
  event: TerminalLinkActivationEventLike,
  uri: string,
  options: {
    hasSelection?: () => boolean;
    onOpenExternalUrl?: (url: string) => void;
  } = {},
): boolean {
  if (event.button !== 0) {
    return false;
  }
  if (options.hasSelection?.()) {
    return false;
  }
  const safeUrl = normalizeSafeTerminalWebUrl(uri);
  if (!safeUrl) {
    return false;
  }
  event.preventDefault?.();
  return openTerminalExternalUrl(safeUrl, options.onOpenExternalUrl);
}

/**
 * Creates a custom xterm.js `ILinkProvider` that detects `http://` and `https://`
 * URLs across wrapped lines and wide characters, shows hover underline + pointer
 * cursor decorations, and opens clicked URLs safely.
 */
export function createTerminalWebLinkProvider(
  terminal: TerminalLinkBufferTerminalLike,
  callbacks: TerminalLinkCallbacks = {},
): ILinkProvider {
  return {
    provideLinks(bufferLineNumber: number, callback: (links: ILink[] | undefined) => void): void {
      const logical = readLogicalBufferLine(
        terminal.buffer.active,
        terminal.cols,
        bufferLineNumber,
      );
      if (!logical || !logical.text) {
        callback(undefined);
        return;
      }

      const matches = extractTerminalWebUrls(logical.text);
      if (matches.length === 0) {
        callback(undefined);
        return;
      }

      const links: ILink[] = [];
      for (const match of matches) {
        const startCell = logical.charCells[match.startIndex];
        const endCell = logical.charCells[match.endIndex - 1];
        if (!startCell || !endCell) continue;

        const range: IBufferRange = {
          start: { x: startCell.startX, y: startCell.y },
          end: { x: endCell.endX, y: endCell.y },
        };

        // Only emit links that intersect the queried buffer line
        if (range.start.y > bufferLineNumber || range.end.y < bufferLineNumber) {
          continue;
        }

        links.push({
          range,
          text: match.url,
          decorations: {
            pointerCursor: true,
            underline: true,
          },
          activate: (event: MouseEvent, text: string) => {
            handleTerminalLinkActivate(event, text, {
              hasSelection: () => terminal.hasSelection(),
              onOpenExternalUrl: callbacks.onOpenExternalUrl,
            });
          },
          hover: (_event: MouseEvent, text: string) => {
            const safe = normalizeSafeTerminalWebUrl(text);
            if (safe) {
              callbacks.onHoverLink?.(safe);
            }
          },
          leave: () => {
            callbacks.onLeaveLink?.();
          },
        });
      }

      callback(links.length > 0 ? links : undefined);
    },
  };
}

/**
 * Creates an xterm.js OSC 8 `ILinkHandler` so terminal-emitted OSC 8 hyperlinks
 * follow the exact same safety rules and external URL opening behavior.
 */
export function createTerminalOscLinkHandler(
  getHasSelection: () => boolean,
  callbacks: TerminalLinkCallbacks = {},
): ILinkHandler {
  return {
    allowNonHttpProtocols: false,
    activate: (event: MouseEvent, text: string) => {
      handleTerminalLinkActivate(event, text, {
        hasSelection: getHasSelection,
        onOpenExternalUrl: callbacks.onOpenExternalUrl,
      });
    },
    hover: (_event: MouseEvent, text: string) => {
      const safe = normalizeSafeTerminalWebUrl(text);
      if (safe) {
        callbacks.onHoverLink?.(safe);
      }
    },
    leave: () => {
      callbacks.onLeaveLink?.();
    },
  };
}
