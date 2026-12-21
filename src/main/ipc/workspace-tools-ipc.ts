import { app, clipboard, dialog, nativeImage, shell, type BrowserWindow } from "electron";
import type {
  BrowserAutofillRequest,
  BrowserBounds,
  BrowserCredentialSaveInput,
  DesktopPetControlInput,
  DesktopPetCustomizeInput,
  DesktopPetRoomTheme,
  ImageActionInput,
  TerminalCreateOptions,
} from "../../shared/types.js";
import type { AppUpdater } from "../app-updater.js";
import type { BrowserManager } from "../browser-manager.js";
import type { ConductorController } from "../conductor-controller.js";
import {
  copyImageToClipboard,
  openImageInDefaultApp,
  saveImageAs,
} from "../image-actions.js";
import { resolveLocalImageMediaUrlAsync } from "../image-viewer.js";
import {
  readLocalMarkdownFileAsync,
  writeLocalMarkdownFileAsync,
  type MarkdownFileWatcher,
} from "../markdown-viewer.js";
import { readLocalVideoFileAsync } from "../media-viewer.js";
import type { IpcMainHandleLike } from "../project-files.js";
import type { TerminalManager } from "../terminal-manager.js";

export interface WorkspaceToolsIpcContext {
  getController: () => ConductorController | null;
  getMainWindow: () => BrowserWindow | null;
  getBrowserManager: () => BrowserManager | null;
  getMarkdownWatcher: () => MarkdownFileWatcher | null;
  getOrCreateMarkdownWatcher: () => MarkdownFileWatcher;
  getTerminalManager: () => TerminalManager | null;
  getAppUpdater: () => AppUpdater;
  resolveFallbackFilePathOrUrl: (pathOrUrl: string) => string;
}

export function registerWorkspaceToolsIpcHandlers(
  ipcMain: IpcMainHandleLike,
  ctx: WorkspaceToolsIpcContext,
): void {
  const {
    getController,
    getMainWindow,
    getBrowserManager,
    getMarkdownWatcher,
    getOrCreateMarkdownWatcher,
    getTerminalManager,
    getAppUpdater,
    resolveFallbackFilePathOrUrl,
  } = ctx;

  // Browser IPC
  ipcMain.handle("browser:setBounds", (_e, bounds: BrowserBounds) =>
    getBrowserManager()?.setBounds(bounds),
  );
  ipcMain.handle(
    "browser:navigate",
    (_e, url: string, newTab?: boolean, projectId?: string | null) => {
      const targetUrl = /^file:\/\//i.test(url.trim()) ? resolveFallbackFilePathOrUrl(url) : url;
      return getBrowserManager()?.navigate(targetUrl, Boolean(newTab), projectId);
    },
  );
  ipcMain.handle("browser:newTab", (_e, url?: string, projectId?: string | null) => {
    const targetUrl =
      url && /^file:\/\//i.test(url.trim()) ? resolveFallbackFilePathOrUrl(url) : url;
    return getBrowserManager()?.createTab(targetUrl ?? "", undefined, undefined, true, projectId);
  });
  ipcMain.handle("browser:selectTab", (_e, tabId: string) =>
    getBrowserManager()?.selectTab(tabId),
  );
  ipcMain.handle("browser:closeTab", (_e, tabId: string) =>
    getBrowserManager()?.closeTab(tabId),
  );
  ipcMain.handle("browser:back", () => getBrowserManager()?.goBack());
  ipcMain.handle("browser:forward", () => getBrowserManager()?.goForward());
  ipcMain.handle("browser:reload", () => getBrowserManager()?.reloadOrStop());
  ipcMain.handle("browser:toggleDevTools", () => getBrowserManager()?.toggleDevTools());
  ipcMain.handle("browser:toggleElementPicker", () => {
    const browserManager = getBrowserManager();
    return browserManager?.setElementPicker(!browserManager.isPickingElement());
  });
  ipcMain.handle(
    "browser:captureScreenshot",
    () => getBrowserManager()?.captureViewportAttachment() ?? null,
  );
  ipcMain.handle(
    "browser:getConsoleAttachment",
    () => getBrowserManager()?.getConsoleErrorsAttachment() ?? null,
  );
  ipcMain.handle("browser:openExternal", () => getBrowserManager()?.openExternal());
  ipcMain.handle("browser:autofillCredential", (_e, request: BrowserAutofillRequest) =>
    getBrowserManager()?.autofillActiveTab(request ?? {}) ?? {
      ok: false,
      filledFields: [],
      filledRefs: [],
      code: "no_active_page",
      error: "Browser manager is not initialized.",
    },
  );
  ipcMain.handle("browser:getAutofillState", () =>
    getBrowserManager()?.getActiveAutofillState() ?? null,
  );
  ipcMain.handle("browser:getCredentialSavePrompt", () =>
    getBrowserManager()?.getActiveCredentialSavePrompt() ?? null,
  );
  ipcMain.handle("browser:saveCredentialPrompt", (_e, input: BrowserCredentialSaveInput) =>
    getBrowserManager()?.saveCredentialPrompt(input) ?? {
      ok: false,
      code: "storage_error",
      error: "Browser manager is not initialized.",
    },
  );
  ipcMain.handle("browser:dismissCredentialSavePrompt", (_e, promptId?: string) =>
    getBrowserManager()?.dismissCredentialSavePrompt(promptId) ?? { ok: true },
  );
  ipcMain.handle("browser:neverSaveCredentialSite", (_e, promptId: string) =>
    getBrowserManager()?.neverSaveCredentialSite(promptId) ?? {
      ok: false,
      error: "Browser manager is not initialized.",
    },
  );
  ipcMain.handle("browser:revealPendingSavePassword", (_e, promptId: string) =>
    getBrowserManager()?.revealPendingSavePassword(promptId) ?? {
      ok: false,
      error: "Browser manager is not initialized.",
    },
  );

  // Local Markdown Viewer IPC
  ipcMain.handle("markdown:openDialog", async (): Promise<string[]> => {
    const mainWindow = getMainWindow();
    if (!mainWindow) return [];
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "Markdown ファイルを開く",
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "Markdown", extensions: ["md", "markdown", "mdown", "mkd", "mdx"] }],
      buttonLabel: "開く",
    });
    if (res.canceled) return [];
    return res.filePaths;
  });

  ipcMain.handle(
    "markdown:readFile",
    (_e, filePathOrUrl: string, baseFilePath?: string) => {
      const controller = getController();
      return controller?.isRemoteTailnetActive()
        ? controller.getTailnetManager().readRemoteMarkdownFile(filePathOrUrl, baseFilePath)
        : readLocalMarkdownFileAsync(
            resolveFallbackFilePathOrUrl(filePathOrUrl),
            baseFilePath ? resolveFallbackFilePathOrUrl(baseFilePath) : baseFilePath,
          );
    },
  );

  ipcMain.handle("markdown:write-file", async (_e, filePathOrUrl: string, content: string) => {
    const result = await writeLocalMarkdownFileAsync(filePathOrUrl, content);
    if (result.ok && result.document) {
      getMarkdownWatcher()?.recordKnownDocument(result.document);
    }
    return result;
  });

  ipcMain.handle("markdown:watchFile", (_e, filePathOrUrl: string) =>
    getOrCreateMarkdownWatcher().watch(resolveFallbackFilePathOrUrl(filePathOrUrl)),
  );

  ipcMain.handle("markdown:unwatch", () => {
    getMarkdownWatcher()?.unwatch();
  });

  // Local Image & Video Viewer IPC
  ipcMain.handle("image:readFile", (_e, filePathOrUrl: string, baseFilePath?: string) => {
    const controller = getController();
    return controller?.isRemoteTailnetActive()
      ? controller.getTailnetManager().readRemoteImageFile(filePathOrUrl)
      : resolveLocalImageMediaUrlAsync(
          resolveFallbackFilePathOrUrl(filePathOrUrl),
          baseFilePath ? resolveFallbackFilePathOrUrl(baseFilePath) : baseFilePath,
        );
  });
  ipcMain.handle("image:copyToClipboard", (_e, input: ImageActionInput) =>
    copyImageToClipboard(input ?? {}, {
      resolvePathFallback: resolveFallbackFilePathOrUrl,
      nativeImage,
      clipboard,
    }),
  );
  ipcMain.handle("image:saveAs", (_e, input: ImageActionInput) =>
    saveImageAs(input ?? {}, {
      resolvePathFallback: resolveFallbackFilePathOrUrl,
      defaultDownloadsDir: (() => {
        try {
          return app.getPath("downloads");
        } catch {
          return undefined;
        }
      })(),
      showSaveDialog: (options) => {
        const mainWindow = getMainWindow();
        return mainWindow
          ? dialog.showSaveDialog(mainWindow, options)
          : dialog.showSaveDialog(options);
      },
    }),
  );
  ipcMain.handle("image:openInDefaultApp", (_e, input: ImageActionInput) =>
    openImageInDefaultApp(input ?? {}, {
      resolvePathFallback: resolveFallbackFilePathOrUrl,
      openPath: (targetPath) => shell.openPath(targetPath),
      openExternal: (url) => shell.openExternal(url),
    }),
  );
  ipcMain.handle("media:readVideo", (_e, filePathOrUrl: string, baseFilePath?: string) =>
    readLocalVideoFileAsync(
      resolveFallbackFilePathOrUrl(filePathOrUrl),
      baseFilePath ? resolveFallbackFilePathOrUrl(baseFilePath) : baseFilePath,
    ),
  );

  // Interactive Terminal (PTY) IPC
  ipcMain.handle("terminal:create", (_e, options?: TerminalCreateOptions) =>
    getTerminalManager()?.create(options) ?? {
      ok: false,
      error: "Terminal manager not initialized",
    },
  );
  ipcMain.handle("terminal:write", (_e, sessionId: string, data: string) =>
    getTerminalManager()?.write(sessionId, data) ?? {
      ok: false,
      error: "Terminal manager not initialized",
    },
  );
  ipcMain.handle("terminal:resize", (_e, sessionId: string, cols: number, rows: number) =>
    getTerminalManager()?.resize(sessionId, cols, rows) ?? {
      ok: false,
      error: "Terminal manager not initialized",
    },
  );
  ipcMain.handle("terminal:close", (_e, sessionId: string) =>
    getTerminalManager()?.close(sessionId) ?? { ok: false },
  );

  // App Updates (GitHub Releases) IPC
  ipcMain.handle("updater:getState", () => getAppUpdater().getState());
  ipcMain.handle("updater:check", () => getAppUpdater().checkForUpdates({ silent: false }));
  ipcMain.handle("updater:downloadAndOpen", () => getAppUpdater().downloadAndOpen());
  ipcMain.handle("updater:cancelDownload", () => getAppUpdater().cancelDownload());
  ipcMain.handle("updater:openDownloaded", () => getAppUpdater().openDownloaded());
  ipcMain.handle("updater:showInFolder", () => getAppUpdater().showDownloadedInFolder());
  ipcMain.handle("updater:openReleasePage", (_e, url?: string) =>
    getAppUpdater().openReleasePage(url),
  );
  ipcMain.handle("updater:installAndRestart", () => getAppUpdater().installAndRestart());
  ipcMain.handle("updater:setApplyOnQuit", (_e, enabled: boolean) =>
    getAppUpdater().setApplyOnQuit(Boolean(enabled)),
  );

  // Desktop Pet (macOS native companion) IPC
  ipcMain.handle("desktopPet:getState", () => getController()?.getDesktopPetState());
  ipcMain.handle("desktopPet:setEnabled", (_e, enabled: boolean) =>
    getController()?.setDesktopPetEnabled(Boolean(enabled)),
  );
  ipcMain.handle("desktopPet:setStopOnQuit", (_e, stopOnQuit: boolean) =>
    getController()?.setDesktopPetStopOnQuit(Boolean(stopOnQuit)),
  );
  ipcMain.handle("desktopPet:control", (_e, input: DesktopPetControlInput) =>
    getController()?.controlDesktopPet(input),
  );
  ipcMain.handle("desktopPet:customize", (_e, input: DesktopPetCustomizeInput) =>
    getController()?.customizeDesktopPet(input),
  );
  ipcMain.handle("desktopPet:applyRoomPreset", (_e, theme: DesktopPetRoomTheme) =>
    getController()?.applyDesktopPetRoomPreset(theme),
  );
  ipcMain.handle("desktopPet:openFolder", async () => {
    const dir = getController()?.ensureDesktopPetFolderPath();
    if (!dir) {
      return { ok: false, path: "", error: "Controller not initialized" };
    }
    const errMsg = await shell.openPath(dir);
    if (errMsg && errMsg.trim()) {
      return { ok: false, path: dir, error: errMsg.trim() };
    }
    return { ok: true, path: dir };
  });
}
