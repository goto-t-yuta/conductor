import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  MarkdownDocument,
  MarkdownReadResult,
  MarkdownWatchEvent,
  MarkdownWriteResult,
} from "../shared/types.js";
import { parseFileUrlToLocalPath, stripLeadingSlashBeforeWindowsDrive } from "./platform.js";

export const ALLOWED_MARKDOWN_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".mdown",
  ".mkd",
  ".mdx",
]);

export const MAX_MARKDOWN_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

export function isAllowedMarkdownExtension(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return ALLOWED_MARKDOWN_EXTENSIONS.has(ext);
}

export type ResolvedMarkdownPath =
  | { ok: true; filePath: string; hash: string | null }
  | { ok: false; error: string };

export function resolveLocalMarkdownPath(
  input: string,
  baseFilePath?: string,
): ResolvedMarkdownPath {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, error: "ファイルパスが空です。" };
  }
  if (trimmed.includes("\0")) {
    return { ok: false, error: "不正なファイルパスです。" };
  }

  let rawPath = trimmed;
  let hash: string | null = null;

  if (/^file:\/\//i.test(trimmed)) {
    const parsed = parseFileUrlToLocalPath(trimmed);
    if (!parsed) {
      return { ok: false, error: `file:// URL を解析できません: ${trimmed}` };
    }
    rawPath = parsed.filePath;
    hash = parsed.hash;
  } else {
    const normalizedInput = stripLeadingSlashBeforeWindowsDrive(trimmed);
    rawPath = normalizedInput;
    // Strip #fragment (e.g. /path/doc.md#L10-L20) unless the literal path with '#' exists on disk
    const hashIdx = normalizedInput.indexOf("#");
    if (hashIdx > 0 && !fs.existsSync(normalizedInput)) {
      hash = normalizedInput.slice(hashIdx + 1) || null;
      rawPath = normalizedInput.slice(0, hashIdx);
    }
    if (rawPath === "~") {
      rawPath = os.homedir();
    } else if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
      rawPath = path.join(os.homedir(), rawPath.slice(2));
    }
  }

  let resolved: string;
  if (path.isAbsolute(rawPath)) {
    resolved = path.resolve(rawPath);
  } else if (baseFilePath) {
    const trimmedBase = baseFilePath.trim();
    const normalizedBase = /^file:\/\//i.test(trimmedBase)
      ? (parseFileUrlToLocalPath(trimmedBase)?.filePath ?? trimmedBase)
      : stripLeadingSlashBeforeWindowsDrive(trimmedBase);
    resolved = path.resolve(path.dirname(normalizedBase), rawPath);
  } else {
    return { ok: false, error: "絶対パスまたは file:// URL を指定してください。" };
  }

  if (!isAllowedMarkdownExtension(resolved)) {
    return {
      ok: false,
      error: `Markdown ファイル (.md / .markdown) のみ開けます: ${path.basename(resolved)}`,
    };
  }

  return { ok: true, filePath: resolved, hash };
}

export async function resolveLocalMarkdownPathAsync(
  input: string,
  baseFilePath?: string,
): Promise<ResolvedMarkdownPath> {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, error: "ファイルパスが空です。" };
  }
  if (trimmed.includes("\0")) {
    return { ok: false, error: "不正なファイルパスです。" };
  }

  let rawPath = trimmed;
  let hash: string | null = null;

  if (/^file:\/\//i.test(trimmed)) {
    const parsed = parseFileUrlToLocalPath(trimmed);
    if (!parsed) {
      return { ok: false, error: `file:// URL を解析できません: ${trimmed}` };
    }
    rawPath = parsed.filePath;
    hash = parsed.hash;
  } else {
    const normalizedInput = stripLeadingSlashBeforeWindowsDrive(trimmed);
    rawPath = normalizedInput;
    const hashIdx = normalizedInput.indexOf("#");
    if (hashIdx > 0) {
      let literalExists = false;
      try {
        await fs.promises.access(normalizedInput);
        literalExists = true;
      } catch {
        literalExists = false;
      }
      if (!literalExists) {
        hash = normalizedInput.slice(hashIdx + 1) || null;
        rawPath = normalizedInput.slice(0, hashIdx);
      }
    }
    if (rawPath === "~") {
      rawPath = os.homedir();
    } else if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
      rawPath = path.join(os.homedir(), rawPath.slice(2));
    }
  }

  let resolved: string;
  if (path.isAbsolute(rawPath)) {
    resolved = path.resolve(rawPath);
  } else if (baseFilePath) {
    const trimmedBase = baseFilePath.trim();
    const normalizedBase = /^file:\/\//i.test(trimmedBase)
      ? (parseFileUrlToLocalPath(trimmedBase)?.filePath ?? trimmedBase)
      : stripLeadingSlashBeforeWindowsDrive(trimmedBase);
    resolved = path.resolve(path.dirname(normalizedBase), rawPath);
  } else {
    return { ok: false, error: "絶対パスまたは file:// URL を指定してください。" };
  }

  if (!isAllowedMarkdownExtension(resolved)) {
    return {
      ok: false,
      error: `Markdown ファイル (.md / .markdown) のみ開けます: ${path.basename(resolved)}`,
    };
  }

  return { ok: true, filePath: resolved, hash };
}

export function readLocalMarkdownFile(
  input: string,
  baseFilePath?: string,
): MarkdownReadResult {
  const resolved = resolveLocalMarkdownPath(input, baseFilePath);
  if (!resolved.ok) {
    return { ok: false, filePath: input, error: resolved.error };
  }

  const targetPath = resolved.filePath;

  let realPath: string;
  try {
    realPath = fs.realpathSync(targetPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return { ok: false, filePath: targetPath, error: "ファイルが見つかりません。" };
    }
    return {
      ok: false,
      filePath: targetPath,
      error: `ファイルにアクセスできません: ${(err as Error).message}`,
    };
  }

  // Defense in depth: prevent symlinks pointing to non-markdown files (e.g. .md -> /etc/passwd)
  if (!isAllowedMarkdownExtension(realPath)) {
    return {
      ok: false,
      filePath: targetPath,
      error: "リンク先が Markdown ファイルではないため読み込みを拒否しました。",
    };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(realPath);
  } catch (err) {
    return {
      ok: false,
      filePath: targetPath,
      error: `ファイル情報の取得に失敗しました: ${(err as Error).message}`,
    };
  }

  if (!stat.isFile()) {
    return { ok: false, filePath: targetPath, error: "指定されたパスは通常のファイルではありません。" };
  }

  try {
    const content = fs.readFileSync(realPath, "utf8");
    const document: MarkdownDocument = {
      filePath: targetPath,
      fileName: path.basename(targetPath),
      content,
      mtimeMs: stat.mtimeMs,
      sizeBytes: stat.size,
    };
    return { ok: true, filePath: targetPath, document };
  } catch (err) {
    return {
      ok: false,
      filePath: targetPath,
      error: `ファイルの読み込みに失敗しました: ${(err as Error).message}`,
    };
  }
}

export function writeLocalMarkdownFile(
  input: string,
  content: string,
  baseFilePath?: string,
): MarkdownWriteResult {
  if (typeof content !== "string") {
    return {
      ok: false,
      filePath: input,
      error: "書き込み内容が不正です。",
    };
  }

  const resolved = resolveLocalMarkdownPath(input, baseFilePath);
  if (!resolved.ok) {
    return { ok: false, filePath: input, error: resolved.error };
  }

  const targetPath = resolved.filePath;
  let writeTarget = targetPath;

  try {
    const lstat = fs.lstatSync(targetPath);
    if (lstat.isSymbolicLink()) {
      let realPath: string;
      try {
        realPath = fs.realpathSync(targetPath);
      } catch {
        return {
          ok: false,
          filePath: targetPath,
          error: "リンク先が見つからないため書き込みを拒否しました。",
        };
      }
      if (!isAllowedMarkdownExtension(realPath)) {
        return {
          ok: false,
          filePath: targetPath,
          error: "リンク先が Markdown ファイルではないため書き込みを拒否しました。",
        };
      }
      const targetStat = fs.statSync(realPath);
      if (!targetStat.isFile()) {
        return {
          ok: false,
          filePath: targetPath,
          error: "指定されたパスは通常のファイルではありません。",
        };
      }
      writeTarget = realPath;
    } else if (!lstat.isFile()) {
      return {
        ok: false,
        filePath: targetPath,
        error: "指定されたパスは通常のファイルではありません。",
      };
    } else {
      const realPath = fs.realpathSync(targetPath);
      if (!isAllowedMarkdownExtension(realPath)) {
        return {
          ok: false,
          filePath: targetPath,
          error: "リンク先が Markdown ファイルではないため書き込みを拒否しました。",
        };
      }
      writeTarget = realPath;
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      const parentDir = path.dirname(targetPath);
      try {
        const parentStat = fs.statSync(parentDir);
        if (!parentStat.isDirectory()) {
          return {
            ok: false,
            filePath: targetPath,
            error: "親ディレクトリが見つかりません。",
          };
        }
      } catch {
        return {
          ok: false,
          filePath: targetPath,
          error: "親ディレクトリが見つかりません。",
        };
      }
      writeTarget = targetPath;
    } else {
      return {
        ok: false,
        filePath: targetPath,
        error: `ファイルにアクセスできません: ${(err as Error).message}`,
      };
    }
  }

  try {
    fs.writeFileSync(writeTarget, content, "utf8");
    const stat = fs.statSync(writeTarget);
    const document: MarkdownDocument = {
      filePath: targetPath,
      fileName: path.basename(targetPath),
      content,
      mtimeMs: stat.mtimeMs,
      sizeBytes: stat.size,
    };
    return { ok: true, filePath: targetPath, document };
  } catch (err) {
    return {
      ok: false,
      filePath: targetPath,
      error: `ファイルの保存に失敗しました: ${(err as Error).message}`,
    };
  }
}

export async function readLocalMarkdownFileAsync(
  input: string,
  baseFilePath?: string,
): Promise<MarkdownReadResult> {
  const resolved = await resolveLocalMarkdownPathAsync(input, baseFilePath);
  if (!resolved.ok) {
    return { ok: false, filePath: input, error: resolved.error };
  }

  const targetPath = resolved.filePath;

  let realPath: string;
  try {
    realPath = await fs.promises.realpath(targetPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return { ok: false, filePath: targetPath, error: "ファイルが見つかりません。" };
    }
    return {
      ok: false,
      filePath: targetPath,
      error: `ファイルにアクセスできません: ${(err as Error).message}`,
    };
  }

  // Defense in depth: prevent symlinks pointing to non-markdown files (e.g. .md -> /etc/passwd)
  if (!isAllowedMarkdownExtension(realPath)) {
    return {
      ok: false,
      filePath: targetPath,
      error: "リンク先が Markdown ファイルではないため読み込みを拒否しました。",
    };
  }

  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(realPath);
  } catch (err) {
    return {
      ok: false,
      filePath: targetPath,
      error: `ファイル情報の取得に失敗しました: ${(err as Error).message}`,
    };
  }

  if (!stat.isFile()) {
    return { ok: false, filePath: targetPath, error: "指定されたパスは通常のファイルではありません。" };
  }

  try {
    const content = await fs.promises.readFile(realPath, "utf8");
    const document: MarkdownDocument = {
      filePath: targetPath,
      fileName: path.basename(targetPath),
      content,
      mtimeMs: stat.mtimeMs,
      sizeBytes: stat.size,
    };
    return { ok: true, filePath: targetPath, document };
  } catch (err) {
    return {
      ok: false,
      filePath: targetPath,
      error: `ファイルの読み込みに失敗しました: ${(err as Error).message}`,
    };
  }
}

export async function writeLocalMarkdownFileAsync(
  input: string,
  content: string,
  baseFilePath?: string,
): Promise<MarkdownWriteResult> {
  if (typeof content !== "string") {
    return {
      ok: false,
      filePath: input,
      error: "書き込み内容が不正です。",
    };
  }

  const resolved = await resolveLocalMarkdownPathAsync(input, baseFilePath);
  if (!resolved.ok) {
    return { ok: false, filePath: input, error: resolved.error };
  }

  const targetPath = resolved.filePath;
  let writeTarget = targetPath;

  try {
    const lstat = await fs.promises.lstat(targetPath);
    if (lstat.isSymbolicLink()) {
      let realPath: string;
      try {
        realPath = await fs.promises.realpath(targetPath);
      } catch {
        return {
          ok: false,
          filePath: targetPath,
          error: "リンク先が見つからないため書き込みを拒否しました。",
        };
      }
      if (!isAllowedMarkdownExtension(realPath)) {
        return {
          ok: false,
          filePath: targetPath,
          error: "リンク先が Markdown ファイルではないため書き込みを拒否しました。",
        };
      }
      const targetStat = await fs.promises.stat(realPath);
      if (!targetStat.isFile()) {
        return {
          ok: false,
          filePath: targetPath,
          error: "指定されたパスは通常のファイルではありません。",
        };
      }
      writeTarget = realPath;
    } else if (!lstat.isFile()) {
      return {
        ok: false,
        filePath: targetPath,
        error: "指定されたパスは通常のファイルではありません。",
      };
    } else {
      const realPath = await fs.promises.realpath(targetPath);
      if (!isAllowedMarkdownExtension(realPath)) {
        return {
          ok: false,
          filePath: targetPath,
          error: "リンク先が Markdown ファイルではないため書き込みを拒否しました。",
        };
      }
      writeTarget = realPath;
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      const parentDir = path.dirname(targetPath);
      try {
        const parentStat = await fs.promises.stat(parentDir);
        if (!parentStat.isDirectory()) {
          return {
            ok: false,
            filePath: targetPath,
            error: "親ディレクトリが見つかりません。",
          };
        }
      } catch {
        return {
          ok: false,
          filePath: targetPath,
          error: "親ディレクトリが見つかりません。",
        };
      }
      writeTarget = targetPath;
    } else {
      return {
        ok: false,
        filePath: targetPath,
        error: `ファイルにアクセスできません: ${(err as Error).message}`,
      };
    }
  }

  try {
    await fs.promises.writeFile(writeTarget, content, "utf8");
    const stat = await fs.promises.stat(writeTarget);
    const document: MarkdownDocument = {
      filePath: targetPath,
      fileName: path.basename(targetPath),
      content,
      mtimeMs: stat.mtimeMs,
      sizeBytes: stat.size,
    };
    return { ok: true, filePath: targetPath, document };
  } catch (err) {
    return {
      ok: false,
      filePath: targetPath,
      error: `ファイルの保存に失敗しました: ${(err as Error).message}`,
    };
  }
}

export class MarkdownFileWatcher {
  private readonly onEvent: (event: MarkdownWatchEvent) => void;
  private readonly debounceMs: number;
  private watcher: fs.FSWatcher | null = null;
  private debounceTimer: NodeJS.Timeout | null = null;
  private watchedFilePath: string | null = null;
  private lastMtimeMs: number | null = null;
  private lastSizeBytes: number | null = null;
  private lastContent: string | null = null;
  private reloadSeq = 0;

  constructor(onEvent: (event: MarkdownWatchEvent) => void, debounceMs = 120) {
    this.onEvent = onEvent;
    this.debounceMs = debounceMs;
  }

  public getWatchedFilePath(): string | null {
    return this.watchedFilePath;
  }

  public recordKnownDocument(doc: MarkdownDocument): void {
    if (this.watchedFilePath !== doc.filePath) return;
    this.lastMtimeMs = doc.mtimeMs;
    this.lastSizeBytes = doc.sizeBytes;
    this.lastContent = doc.content;
  }

  public watch(filePathOrUrl: string): { ok: boolean; filePath?: string; error?: string } {
    this.unwatch();

    const resolved = resolveLocalMarkdownPath(filePathOrUrl);
    if (!resolved.ok) {
      return { ok: false, error: resolved.error };
    }

    const targetPath = resolved.filePath;
    const parentDir = path.dirname(targetPath);
    const targetBase = path.basename(targetPath);

    if (!fs.existsSync(parentDir)) {
      return { ok: false, error: "親ディレクトリが見つかりません。" };
    }

    // Seed baseline state so we don't fire spurious duplicate events
    const initial = readLocalMarkdownFile(targetPath);
    if (initial.ok && initial.document) {
      this.lastMtimeMs = initial.document.mtimeMs;
      this.lastSizeBytes = initial.document.sizeBytes;
      this.lastContent = initial.document.content;
    }

    try {
      // Watch parent directory so atomic editor saves (temp file + rename) keep working reliably
      const caseInsensitiveFs = process.platform === "win32" || process.platform === "darwin";
      const expectedBase = caseInsensitiveFs ? targetBase.toLowerCase() : targetBase;
      this.watcher = fs.watch(parentDir, { persistent: false }, (_eventType, filename) => {
        if (filename) {
          const changedName = caseInsensitiveFs
            ? filename.toString().toLowerCase()
            : filename.toString();
          if (changedName !== expectedBase) {
            return;
          }
        }
        this.scheduleReload(targetPath);
      });

      this.watcher.on("error", (err) => {
        this.onEvent({
          filePath: targetPath,
          kind: "error",
          error: `ファイル監視エラー: ${err.message}`,
        });
      });

      this.watchedFilePath = targetPath;
      return { ok: true, filePath: targetPath };
    } catch (err) {
      this.unwatch();
      return {
        ok: false,
        error: `ファイル監視を開始できませんでした: ${(err as Error).message}`,
      };
    }
  }

  public unwatch(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.watcher) {
      try {
        this.watcher.close();
      } catch {
        // ignore close errors
      }
      this.watcher = null;
    }
    this.reloadSeq += 1;
    this.watchedFilePath = null;
    this.lastMtimeMs = null;
    this.lastSizeBytes = null;
    this.lastContent = null;
  }

  public dispose(): void {
    this.unwatch();
  }

  private scheduleReload(targetPath: string): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }
    const seq = ++this.reloadSeq;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      if (this.watchedFilePath !== targetPath || this.reloadSeq !== seq) return;

      void (async () => {
        try {
          await fs.promises.access(targetPath);
        } catch {
          if (this.watchedFilePath !== targetPath || this.reloadSeq !== seq) return;
          this.lastMtimeMs = null;
          this.lastSizeBytes = null;
          this.lastContent = null;
          this.onEvent({
            filePath: targetPath,
            kind: "deleted",
            error: "ファイルが削除または移動されました。",
          });
          return;
        }

        const result = await readLocalMarkdownFileAsync(targetPath);
        if (this.watchedFilePath !== targetPath || this.reloadSeq !== seq) return;

        if (!result.ok || !result.document) {
          this.onEvent({
            filePath: targetPath,
            kind: "error",
            error: result.error ?? "ファイルの再読み込みに失敗しました。",
          });
          return;
        }

        const doc = result.document;
        if (
          this.lastMtimeMs === doc.mtimeMs &&
          this.lastSizeBytes === doc.sizeBytes &&
          this.lastContent === doc.content
        ) {
          return;
        }

        this.lastMtimeMs = doc.mtimeMs;
        this.lastSizeBytes = doc.sizeBytes;
        this.lastContent = doc.content;

        this.onEvent({
          filePath: targetPath,
          kind: "changed",
          document: doc,
        });
      })();
    }, this.debounceMs);
  }
}
