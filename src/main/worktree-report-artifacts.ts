import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parse, postprocess, preprocess } from "micromark";
import { normalizeMarkdownSpacedMediaDestinations } from "../shared/markdown-media.js";
import { isWorktreePathTracked } from "./git-worktree.js";
import { parseFileUrlToLocalPath } from "./platform.js";
import { localPathToFileUrl } from "./worktree-path-rewrite.js";

const REPORT_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".bmp", ".ico", ".jfif",
  ".mp4", ".webm", ".mov", ".pdf", ".md", ".markdown", ".html", ".htm", ".csv", ".tsv", ".txt",
]);
const PRIVATE_PATH_SEGMENT =
  /^(?:\.|node_modules$)|(?:^|[-_. ])(?:credentials?|secrets?|tokens?|keychain|passwords?|(?:api|private)[-_ ]?keys?)(?:$|[-_. ])/i;

function statIfPresent(filePath: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function isInside(relative: string): boolean {
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function privateDirectory(dir: string): string {
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  if (!fs.lstatSync(dir).isDirectory()) throw new Error("添付の保存先がディレクトリではありません。");
  return dir;
}

function sameFileContent(left: string, right: string): boolean {
  const leftBytes = fs.openSync(left, "r");
  try {
    const rightBytes = fs.openSync(right, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const leftBuffer = Buffer.alloc(64 * 1024);
      const rightBuffer = Buffer.alloc(leftBuffer.length);
      while (true) {
        const length = fs.readSync(leftBytes, leftBuffer, 0, leftBuffer.length, null);
        if (length !== fs.readSync(rightBytes, rightBuffer, 0, rightBuffer.length, null)) return false;
        if (!leftBuffer.subarray(0, length).equals(rightBuffer.subarray(0, length))) return false;
        if (length === 0) return true;
      }
    } finally {
      fs.closeSync(rightBytes);
    }
  } finally {
    fs.closeSync(leftBytes);
  }
}

function saveArtifact(
  source: string,
  stat: fs.Stats,
  attachmentsDir: string,
  taskId: string,
  relative: string,
): string {
  const taskKey = createHash("sha256").update(taskId).digest("hex");
  const root = privateDirectory(path.join(fs.realpathSync(attachmentsDir), "landed-worktree"));
  const taskDir = privateDirectory(path.join(root, taskKey));
  const stagingDir = fs.mkdtempSync(path.join(taskDir, ".copy-"));
  const stagingFile = path.join(stagingDir, "artifact");
  try {
    const readFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
    const fd = fs.openSync(source, readFlags);
    const hash = createHash("sha256").update(relative).update("\0");
    try {
      const opened = fs.fstatSync(fd);
      if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== stat.dev || opened.ino !== stat.ino) {
        throw new Error("添付の参照先がコピー前に変更されました。");
      }
      const out = fs.openSync(stagingFile, "wx", 0o600);
      try {
        const buffer = Buffer.alloc(64 * 1024);
        let remaining = opened.size;
        while (remaining > 0) {
          const length = fs.readSync(fd, buffer, 0, Math.min(remaining, buffer.length), null);
          if (length === 0) throw new Error("添付がコピー中に変更されました。");
          remaining -= length;
          const chunk = buffer.subarray(0, length);
          hash.update(chunk);
          fs.writeFileSync(out, chunk);
        }
        const finished = fs.fstatSync(fd);
        if (finished.size !== opened.size || finished.mtimeMs !== opened.mtimeMs || finished.ctimeMs !== opened.ctimeMs) {
          throw new Error("添付がコピー中に変更されました。");
        }
        fs.fsyncSync(out);
      } finally {
        fs.closeSync(out);
      }
    } finally {
      fs.closeSync(fd);
    }

    const destDir = privateDirectory(path.join(taskDir, hash.digest("hex")));
    const dest = path.join(destDir, path.basename(relative));
    try {
      fs.linkSync(stagingFile, dest);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const existing = fs.lstatSync(dest);
      if (!existing.isFile() || existing.size !== stat.size || !sameFileContent(stagingFile, dest)) {
        throw new Error("同じ保存先に異なる添付が存在します。");
      }
    }
    return dest;
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

export function createWorktreeReportArtifactRewriter(options: {
  worktreePath: string;
  projectRelativePath: string;
  taskId: string;
  attachmentsDir: string;
}) {
  const worktreeRoot = fs.realpathSync(options.worktreePath);
  const alias = /^\/private\/(?:var|tmp)\//.test(worktreeRoot) ? worktreeRoot.slice("/private".length) : worktreeRoot;
  const reportRoot = path.join(worktreeRoot, options.projectRelativePath);
  const savedByRelativePath = new Map<string, string | null>();

  function rewriteDestination(raw: string, markdown: boolean): string {
    const isFileUrl = /^file:\/\//i.test(raw);
    const suffixIndex = raw.search(/[?#]|:\d+(?::\d+)?$/);
    const pathname = suffixIndex < 0 ? raw : raw.slice(0, suffixIndex);
    const suffix = suffixIndex < 0 ? "" : raw.slice(suffixIndex);
    if (!pathname || pathname.includes("\0") || /%2f|%5c/i.test(pathname)) return raw;

    let candidate: string;
    try {
      const decoded = decodeURIComponent(markdown ? pathname.replace(/\\([()<> ])/g, "$1") : pathname);
      if (decoded.includes("\0") || decoded.split(/[\\/]/).includes("..")) return raw;
      candidate = isFileUrl ? (parseFileUrlToLocalPath(pathname)?.filePath ?? "") : decoded;
    } catch {
      return raw;
    }
    if (!candidate || (!isFileUrl && /^[a-z][a-z\d+.-]*:/i.test(candidate) && !path.isAbsolute(candidate))) return raw;
    if (!path.isAbsolute(candidate) && (!markdown || candidate.startsWith("~") || candidate.startsWith("\\"))) return raw;
    if (/^[\\/]{2}/.test(candidate)) return raw;

    const absolute = path.resolve(reportRoot, candidate);
    const relative = [worktreeRoot, options.worktreePath, alias]
      .map((root) => path.relative(root, absolute))
      .find(isInside);
    if (!relative || relative.split(path.sep).some((segment) => PRIVATE_PATH_SEGMENT.test(segment))) return raw;
    if (!REPORT_EXTENSIONS.has(path.extname(relative).toLowerCase())) return raw;

    if (!savedByRelativePath.has(relative)) {
      try {
        let source = worktreeRoot;
        const segments = relative.split(path.sep);
        for (const [index, segment] of segments.entries()) {
          source = path.join(source, segment);
          const stat = statIfPresent(source);
          if (index < segments.length - 1) {
            if (!stat?.isDirectory()) break;
          } else if (
            stat?.isFile() && stat.nlink === 1 &&
            path.relative(worktreeRoot, fs.realpathSync(source)) === relative &&
            !isWorktreePathTracked(worktreeRoot, relative.split(path.sep).join("/"))
          ) {
            savedByRelativePath.set(relative, saveArtifact(source, stat, options.attachmentsDir, options.taskId, relative));
          }
        }
        if (!savedByRelativePath.has(relative)) savedByRelativePath.set(relative, null);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`レポート添付の保存に失敗しました (${relative})。${detail}`);
      }
    }

    const saved = savedByRelativePath.get(relative);
    if (!saved) return raw;
    if (!markdown && !isFileUrl) return saved + suffix;
    return localPathToFileUrl(saved, suffix);
  }

  return {
    markdown(markdown: string): string {
      if (!/\]\(|\]:|<file:/i.test(markdown)) return markdown;
      const text = normalizeMarkdownSpacedMediaDestinations(markdown);
      const events = postprocess(parse().document().write(preprocess()(text, undefined, true)));
      let start = 0;
      let rewritten = "";
      for (const [event, token] of events) {
        if (event !== "enter" || (
          token.type !== "resourceDestinationString" && token.type !== "definitionDestinationString" &&
          token.type !== "autolinkProtocol"
        )) continue;
        const raw = text.slice(token.start.offset, token.end.offset);
        const next = rewriteDestination(raw, true);
        if (next === raw) continue;
        rewritten += text.slice(start, token.start.offset) + next;
        start = token.end.offset;
      }
      return start === 0 ? markdown : rewritten + text.slice(start);
    },
    direct(raw: string): string {
      return rewriteDestination(raw, false);
    },
  };
}
