import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  classifyProjectFile,
  detectCodeLanguageLabel,
  extractFileExtension,
  isBufferLikelyBinary,
  isDefaultIgnoredEntry,
  MAX_TEXT_FILE_BYTES,
  PROJECT_FILE_TREE_IPC_CHANNELS,
  sortDirectoryEntries,
  type ListDirectoryResult,
  type ProjectFileEntry,
  type TextFileReadResult,
} from "../shared/file-tree.js";
import {
  isWithinDirectoryCrossPlatform,
  stripLeadingSlashBeforeWindowsDrive,
} from "./platform.js";

export interface IpcMainHandleLike {
  handle: (
    channel: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    listener: (event: any, ...args: any[]) => unknown,
  ) => void;
}

function expandHome(raw: string): string {
  if (raw === "~") return os.homedir();
  if (raw.startsWith("~/") || raw.startsWith("~\\")) {
    return path.join(os.homedir(), raw.slice(2));
  }
  return raw;
}

function isWithinRoot(targetPath: string, rootPath: string): boolean {
  return isWithinDirectoryCrossPlatform(targetPath, rootPath);
}

function resolveSafeAbsolutePath(
  input: string,
  rootPath?: string,
): { ok: true; resolvedPath: string; resolvedRoot: string | null } | { ok: false; error: string } {
  const trimmed = input.trim();
  if (!trimmed) {
    return { ok: false, error: "パスが空です。" };
  }
  if (trimmed.includes("\0")) {
    return { ok: false, error: "不正なパスです。" };
  }

  const expanded = expandHome(stripLeadingSlashBeforeWindowsDrive(trimmed));
  if (!path.isAbsolute(expanded)) {
    return { ok: false, error: "絶対パスを指定してください。" };
  }

  const resolvedPath = path.resolve(expanded);

  let resolvedRoot: string | null = null;
  if (rootPath !== undefined && rootPath !== null && rootPath.trim().length > 0) {
    const trimmedRoot = rootPath.trim();
    if (trimmedRoot.includes("\0")) {
      return { ok: false, error: "不正なルートパスです。" };
    }
    const expandedRoot = expandHome(stripLeadingSlashBeforeWindowsDrive(trimmedRoot));
    if (!path.isAbsolute(expandedRoot)) {
      return { ok: false, error: "ルートパスには絶対パスを指定してください。" };
    }
    resolvedRoot = path.resolve(expandedRoot);
    if (!isWithinRoot(resolvedPath, resolvedRoot)) {
      return { ok: false, error: "プロジェクトフォルダ外のパスにはアクセスできません。" };
    }
  }

  return { ok: true, resolvedPath, resolvedRoot };
}

export function listProjectDirectory(
  dirPath: string,
  options?: { rootPath?: string; includeIgnored?: boolean },
): ListDirectoryResult {
  const safe = resolveSafeAbsolutePath(dirPath, options?.rootPath);
  if (!safe.ok) {
    return { ok: false, dirPath, error: safe.error };
  }

  const targetDir = safe.resolvedPath;
  const includeIgnored = Boolean(options?.includeIgnored);

  let realDir: string;
  try {
    realDir = fs.realpathSync(targetDir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return { ok: false, dirPath: targetDir, error: "ディレクトリが見つかりません。" };
    }
    return {
      ok: false,
      dirPath: targetDir,
      error: `ディレクトリにアクセスできません: ${(err as Error).message}`,
    };
  }

  if (safe.resolvedRoot) {
    try {
      const realRoot = fs.realpathSync(safe.resolvedRoot);
      if (!isWithinRoot(realDir, realRoot)) {
        return {
          ok: false,
          dirPath: targetDir,
          error: "プロジェクトフォルダ外のリンク先ディレクトリにはアクセスできません。",
        };
      }
    } catch {
      return {
        ok: false,
        dirPath: targetDir,
        error: "プロジェクトルートディレクトリにアクセスできません。",
      };
    }
  }

  let dirStat: fs.Stats;
  try {
    dirStat = fs.statSync(realDir);
  } catch (err) {
    return {
      ok: false,
      dirPath: targetDir,
      error: `ディレクトリ情報を取得できません: ${(err as Error).message}`,
    };
  }

  if (!dirStat.isDirectory()) {
    return { ok: false, dirPath: targetDir, error: "指定されたパスはディレクトリではありません。" };
  }

  let dirents: fs.Dirent[];
  try {
    dirents = fs.readdirSync(realDir, { withFileTypes: true });
  } catch (err) {
    return {
      ok: false,
      dirPath: targetDir,
      error: `ディレクトリ一覧の読み込みに失敗しました: ${(err as Error).message}`,
    };
  }

  const entries: ProjectFileEntry[] = [];

  for (const dirent of dirents) {
    const name = dirent.name;
    if (!includeIgnored && isDefaultIgnoredEntry(name)) {
      continue;
    }

    const entryPath = path.join(targetDir, name);
    let isDirectory = dirent.isDirectory();
    let isFile = dirent.isFile();
    let sizeBytes: number | undefined;

    if (dirent.isSymbolicLink()) {
      try {
        const linkedStat = fs.statSync(entryPath);
        isDirectory = linkedStat.isDirectory();
        isFile = linkedStat.isFile();
        if (isFile) {
          sizeBytes = linkedStat.size;
        }
      } catch {
        // Broken symlink: skip gracefully
        continue;
      }
    } else if (isFile) {
      try {
        sizeBytes = fs.statSync(entryPath).size;
      } catch {
        sizeBytes = undefined;
      }
    }

    if (!isDirectory && !isFile) {
      // Skip sockets, FIFOs, block/char devices
      continue;
    }

    entries.push({
      name,
      path: entryPath,
      isDirectory,
      extension: isDirectory ? "" : extractFileExtension(name),
      fileKind: isDirectory ? null : classifyProjectFile(name),
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
    });
  }

  return {
    ok: true,
    dirPath: targetDir,
    entries: sortDirectoryEntries(entries),
  };
}

export function readLocalTextFile(
  filePath: string,
  options?: { rootPath?: string; maxBytes?: number },
): TextFileReadResult {
  const safe = resolveSafeAbsolutePath(filePath, options?.rootPath);
  if (!safe.ok) {
    return { ok: false, filePath, error: safe.error };
  }

  const targetPath = safe.resolvedPath;
  const maxBytes =
    typeof options?.maxBytes === "number" && Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? options.maxBytes
      : null;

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

  if (safe.resolvedRoot) {
    try {
      const realRoot = fs.realpathSync(safe.resolvedRoot);
      if (!isWithinRoot(realPath, realRoot)) {
        return {
          ok: false,
          filePath: targetPath,
          error: "プロジェクトフォルダ外のリンク先ファイルにはアクセスできません。",
        };
      }
    } catch {
      return {
        ok: false,
        filePath: targetPath,
        error: "プロジェクトルートディレクトリにアクセスできません。",
      };
    }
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

  if (maxBytes !== null && stat.size > maxBytes) {
    const kb = Math.round(stat.size / 1024);
    const limitKb = Math.round(maxBytes / 1024);
    return {
      ok: false,
      filePath: targetPath,
      isTooLarge: true,
      sizeBytes: stat.size,
      error: `ファイルサイズが大きすぎます (${kb} KB / 上限 ${limitKb} KB)。`,
    };
  }

  try {
    const probeLen = Math.min(stat.size, 8 * 1024);
    const probeBuf = Buffer.alloc(probeLen);
    if (probeLen > 0) {
      const fd = fs.openSync(realPath, "r");
      try {
        fs.readSync(fd, probeBuf, 0, probeLen, 0);
      } finally {
        fs.closeSync(fd);
      }
    }
    if (isBufferLikelyBinary(probeBuf)) {
      return {
        ok: false,
        filePath: targetPath,
        isBinary: true,
        sizeBytes: stat.size,
        error: "バイナリファイルのためテキストとして表示できません。",
      };
    }

    const buf = stat.size <= probeLen ? probeBuf : fs.readFileSync(realPath);
    const fileName = path.basename(targetPath);
    const content = buf.toString("utf8");
  return {
    ok: true,
    filePath: targetPath,
    document: {
      filePath: targetPath,
      fileName,
      content,
      mtimeMs: stat.mtimeMs,
      sizeBytes: stat.size,
      language: detectCodeLanguageLabel(fileName),
    },
  };
  } catch (err) {
    return {
      ok: false,
      filePath: targetPath,
      error: `ファイルの読み込みに失敗しました: ${(err as Error).message}`,
    };
  }
}

export async function listProjectDirectoryAsync(
  dirPath: string,
  options?: { rootPath?: string; includeIgnored?: boolean },
): Promise<ListDirectoryResult> {
  const safe = resolveSafeAbsolutePath(dirPath, options?.rootPath);
  if (!safe.ok) {
    return { ok: false, dirPath, error: safe.error };
  }

  const targetDir = safe.resolvedPath;
  const includeIgnored = Boolean(options?.includeIgnored);

  let realDir: string;
  try {
    realDir = await fs.promises.realpath(targetDir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return { ok: false, dirPath: targetDir, error: "ディレクトリが見つかりません。" };
    }
    return {
      ok: false,
      dirPath: targetDir,
      error: `ディレクトリにアクセスできません: ${(err as Error).message}`,
    };
  }

  if (safe.resolvedRoot) {
    try {
      const realRoot = await fs.promises.realpath(safe.resolvedRoot);
      if (!isWithinRoot(realDir, realRoot)) {
        return {
          ok: false,
          dirPath: targetDir,
          error: "プロジェクトフォルダ外のリンク先ディレクトリにはアクセスできません。",
        };
      }
    } catch {
      return {
        ok: false,
        dirPath: targetDir,
        error: "プロジェクトルートディレクトリにアクセスできません。",
      };
    }
  }

  let dirStat: fs.Stats;
  try {
    dirStat = await fs.promises.stat(realDir);
  } catch (err) {
    return {
      ok: false,
      dirPath: targetDir,
      error: `ディレクトリ情報を取得できません: ${(err as Error).message}`,
    };
  }

  if (!dirStat.isDirectory()) {
    return { ok: false, dirPath: targetDir, error: "指定されたパスはディレクトリではありません。" };
  }

  let dirents: fs.Dirent[];
  try {
    dirents = await fs.promises.readdir(realDir, { withFileTypes: true });
  } catch (err) {
    return {
      ok: false,
      dirPath: targetDir,
      error: `ディレクトリ一覧の読み込みに失敗しました: ${(err as Error).message}`,
    };
  }

  const filteredDirents = dirents.filter(
    (dirent) => includeIgnored || !isDefaultIgnoredEntry(dirent.name),
  );

  const entries: ProjectFileEntry[] = [];
  const STAT_CONCURRENCY = 16;
  let nextIdx = 0;

  const workers = Array.from(
    { length: Math.min(STAT_CONCURRENCY, filteredDirents.length) },
    async () => {
      while (nextIdx < filteredDirents.length) {
        const dirent = filteredDirents[nextIdx++];
        const name = dirent.name;
        const entryPath = path.join(targetDir, name);
        let isDirectory = dirent.isDirectory();
        let isFile = dirent.isFile();
        let sizeBytes: number | undefined;

        if (dirent.isSymbolicLink()) {
          try {
            const linkedStat = await fs.promises.stat(entryPath);
            isDirectory = linkedStat.isDirectory();
            isFile = linkedStat.isFile();
            if (isFile) {
              sizeBytes = linkedStat.size;
            }
          } catch {
            // Broken symlink: skip gracefully
            continue;
          }
        } else if (isFile) {
          try {
            sizeBytes = (await fs.promises.stat(entryPath)).size;
          } catch {
            sizeBytes = undefined;
          }
        }

        if (!isDirectory && !isFile) {
          // Skip sockets, FIFOs, block/char devices
          continue;
        }

        entries.push({
          name,
          path: entryPath,
          isDirectory,
          extension: isDirectory ? "" : extractFileExtension(name),
          fileKind: isDirectory ? null : classifyProjectFile(name),
          ...(sizeBytes !== undefined ? { sizeBytes } : {}),
        });
      }
    },
  );
  await Promise.all(workers);

  return {
    ok: true,
    dirPath: targetDir,
    entries: sortDirectoryEntries(entries),
  };
}

export async function readLocalTextFileAsync(
  filePath: string,
  options?: { rootPath?: string; maxBytes?: number },
): Promise<TextFileReadResult> {
  const safe = resolveSafeAbsolutePath(filePath, options?.rootPath);
  if (!safe.ok) {
    return { ok: false, filePath, error: safe.error };
  }

  const targetPath = safe.resolvedPath;
  const maxBytes =
    typeof options?.maxBytes === "number" && Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? options.maxBytes
      : null;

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

  if (safe.resolvedRoot) {
    try {
      const realRoot = await fs.promises.realpath(safe.resolvedRoot);
      if (!isWithinRoot(realPath, realRoot)) {
        return {
          ok: false,
          filePath: targetPath,
          error: "プロジェクトフォルダ外のリンク先ファイルにはアクセスできません。",
        };
      }
    } catch {
      return {
        ok: false,
        filePath: targetPath,
        error: "プロジェクトルートディレクトリにアクセスできません。",
      };
    }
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

  if (maxBytes !== null && stat.size > maxBytes) {
    const kb = Math.round(stat.size / 1024);
    const limitKb = Math.round(maxBytes / 1024);
    return {
      ok: false,
      filePath: targetPath,
      isTooLarge: true,
      sizeBytes: stat.size,
      error: `ファイルサイズが大きすぎます (${kb} KB / 上限 ${limitKb} KB)。`,
    };
  }

  try {
    const probeLen = Math.min(stat.size, 8 * 1024);
    const probeBuf = Buffer.alloc(probeLen);
    if (probeLen > 0) {
      const fh = await fs.promises.open(realPath, "r");
      try {
        await fh.read(probeBuf, 0, probeLen, 0);
      } finally {
        await fh.close();
      }
    }
    if (isBufferLikelyBinary(probeBuf)) {
      return {
        ok: false,
        filePath: targetPath,
        isBinary: true,
        sizeBytes: stat.size,
        error: "バイナリファイルのためテキストとして表示できません。",
      };
    }

    const buf = stat.size <= probeLen ? probeBuf : await fs.promises.readFile(realPath);
    const fileName = path.basename(targetPath);
    const content = buf.toString("utf8");
    return {
      ok: true,
      filePath: targetPath,
      document: {
        filePath: targetPath,
        fileName,
        content,
        mtimeMs: stat.mtimeMs,
        sizeBytes: stat.size,
        language: detectCodeLanguageLabel(fileName),
      },
    };
  } catch (err) {
    return {
      ok: false,
      filePath: targetPath,
      error: `ファイルの読み込みに失敗しました: ${(err as Error).message}`,
    };
  }
}

export function registerProjectFileTreeIpcHandlers(ipc: IpcMainHandleLike): void {
  ipc.handle(
    PROJECT_FILE_TREE_IPC_CHANNELS.listDir,
    (_e, dirPath: string, options?: { rootPath?: string; includeIgnored?: boolean }) =>
      listProjectDirectoryAsync(dirPath, options),
  );
  ipc.handle(
    PROJECT_FILE_TREE_IPC_CHANNELS.readTextFile,
    (_e, filePath: string, options?: { rootPath?: string }) =>
      readLocalTextFileAsync(filePath, options),
  );
}
