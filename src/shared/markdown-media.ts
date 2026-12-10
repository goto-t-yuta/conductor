export const IMAGE_OR_VIDEO_EXT_REGEX =
  /\.(?:png|jpe?g|jfif|webp|gif|bmp|svg|ico|avif|mp4|webm|mov)(?:[?#][^\s)]*)?$/i;

const UNWRAPPED_SPACED_MEDIA_RE =
  /!\[([^\]\r\n]*)\]\(((?:\/|\\|~\/|~\\|\.\.?[\\/]|file:\/\/|[a-zA-Z]:[\\/])[^)\r\n<>]*?[ \t][^)\r\n<>]*?)\)/g;
const UNWRAPPED_SPACED_FILE_LINK_RE =
  /(?<!!)\[([^\]\r\n]+)\]\((file:\/\/[^)\r\n<>]*?[ \t][^)\r\n<>]*?)\)/g;

/**
 * Wraps bare local image/video destinations containing spaces (such as macOS
 * `~/Library/Application Support/...` worktree paths) in CommonMark angle brackets
 * (`![alt](</path/with spaces/file.png>)`) outside fenced/inline code so react-markdown
 * parses them as real media elements instead of literal text.
 */
export function normalizeMarkdownSpacedMediaDestinations(markdown: string): string {
  const hasMedia = markdown.includes("![");
  const hasFileLink = /\]\(file:\/\//i.test(markdown);
  if ((!hasMedia && !hasFileLink) || !/[ \t]/.test(markdown)) {
    return markdown;
  }

  const lines = markdown.split(/\r?\n/);
  let activeFence: { char: string; length: number } | null = null;
  let changed = false;

  const transformOutsideInlineCode = (line: string): string => {
    // Split line by backtick inline code spans so code examples stay untouched
    const parts = line.split(/(`+[^`]*`+)/g);
    let lineChanged = false;
    const nextParts = parts.map((part, idx) => {
      if (idx % 2 === 1) return part; // inside inline code
      let current = part;
      if (current.includes("![")) {
        current = current.replace(
          UNWRAPPED_SPACED_MEDIA_RE,
          (fullMatch, alt: string, rawInside: string) => {
            const trimmed = rawInside.trim();
            // Split optional trailing Markdown title ("..." or '...') if present
            const titleMatch = /^(.*?\S)\s+("[^"\r\n]*"|'[^'\r\n]*')$/.exec(trimmed);
            const dest = (titleMatch ? titleMatch[1] : trimmed) ?? trimmed;
            const title = titleMatch ? titleMatch[2] : null;
            if (!/[ \t]/.test(dest)) {
              return fullMatch;
            }
            if (!IMAGE_OR_VIDEO_EXT_REGEX.test(dest)) {
              return fullMatch;
            }
            lineChanged = true;
            return title ? `![${alt}](<${dest}> ${title})` : `![${alt}](<${dest}>)`;
          },
        );
      }
      if (/\]\(file:\/\//i.test(current)) {
        current = current.replace(
          UNWRAPPED_SPACED_FILE_LINK_RE,
          (fullMatch, label: string, rawInside: string) => {
            const trimmed = rawInside.trim();
            const titleMatch = /^(.*?\S)\s+("[^"\r\n]*"|'[^'\r\n]*')$/.exec(trimmed);
            const dest = (titleMatch ? titleMatch[1] : trimmed) ?? trimmed;
            const title = titleMatch ? titleMatch[2] : null;
            if (!/[ \t]/.test(dest)) {
              return fullMatch;
            }
            lineChanged = true;
            return title ? `[${label}](<${dest}> ${title})` : `[${label}](<${dest}>)`;
          },
        );
      }
      return current;
    });
    if (lineChanged) {
      changed = true;
      return nextParts.join("");
    }
    return line;
  };

  const nextLines = lines.map((line) => {
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      const char = marker[0]!;
      if (!activeFence) {
        activeFence = { char, length: marker.length };
        return line;
      }
      if (
        activeFence.char === char &&
        marker.length >= activeFence.length &&
        /^\s{0,3}(`{3,}|~{3,})\s*$/.test(line)
      ) {
        activeFence = null;
        return line;
      }
    }
    if (activeFence) return line;
    return transformOutsideInlineCode(line);
  });

  return changed ? nextLines.join("\n") : markdown;
}
