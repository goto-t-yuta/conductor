import path from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  protocol,
  safeStorage,
  shell,
  systemPreferences,
} from "electron";
import { loadAppIcon } from "./app-icon.js";
import { createApplicationMenu } from "./app-menu.js";
import { AppUpdater } from "./app-updater.js";
import { BrowserManager } from "./browser-manager.js";
import { ConductorController } from "./conductor-controller.js";
import { createElectronSafeStorageAdapter } from "./credential-store.js";
import {
  DataDirectoryLock,
  formatDataDirectoryLockConflictMessage,
  resolveConductorUserDataPath,
} from "./instance-lock.js";
import { registerChatAndVoiceIpcHandlers } from "./ipc/chat-and-voice-ipc.js";
import { registerConductorCoreIpcHandlers } from "./ipc/conductor-core-ipc.js";
import { registerTaskAndInboxIpcHandlers } from "./ipc/task-and-inbox-ipc.js";
import { registerWorkspaceToolsIpcHandlers } from "./ipc/workspace-tools-ipc.js";
import { installMainWindowNavigationGuard } from "./main-window-guard.js";
import { MarkdownFileWatcher } from "./markdown-viewer.js";
import { CONDUCTOR_MEDIA_PROTOCOL, handleConductorMediaRequest } from "./media-viewer.js";
import { normalizePathForOsShell } from "./platform.js";
import { registerProjectFileTreeIpcHandlers } from "./project-files.js";
import { QuitGuard, buildUpdateRestartConfirmationDialog } from "./quit-guard.js";
import { StateStore } from "./state-store.js";
import { TerminalManager } from "./terminal-manager.js";
import { VoiceTtsManager } from "./voice-tts.js";

let mainWindow: BrowserWindow | null = null;
let browserManager: BrowserManager | null = null;
let markdownWatcher: MarkdownFileWatcher | null = null;
let terminalManager: TerminalManager | null = null;
let controller: ConductorController | null = null;
let stateStore: StateStore | null = null;
let dataDirectoryLock: DataDirectoryLock | null = null;
let createWindowPromise: Promise<void> | null = null;
let appUpdater: AppUpdater | null = null;
let startupUpdateTimer: ReturnType<typeof setTimeout> | null = null;
let hasRunStartupUpdateCheck = false;
const voiceTts = new VoiceTtsManager();

function getAppUpdater(): AppUpdater {
  if (appUpdater) return appUpdater;
  const buildVersion = process.env.CONDUCTOR_BUILD_VERSION?.trim() || app.getVersion() || "0.1.0";
  const buildTag = process.env.CONDUCTOR_BUILD_TAG?.trim() || null;
  const buildSha = process.env.CONDUCTOR_BUILD_SHA?.trim() || null;
  const rawRunNumber = process.env.CONDUCTOR_BUILD_RUN_NUMBER?.trim() || "";
  const buildRunNumber = /^\d+$/.test(rawRunNumber) ? Number(rawRunNumber) : null;
  const isDevMode = !app.isPackaged || Boolean(process.env.CONDUCTOR_DEV_SERVER_URL);
  const downloadsDir = path.join(app.getPath("downloads"), "Conductor-Updates");

  appUpdater = new AppUpdater({
    currentVersion: buildVersion,
    currentTag: buildTag,
    currentCommitSha: buildSha,
    currentRunNumber: buildRunNumber,
    isDevMode,
    isPackaged: app.isPackaged,
    execPath: process.execPath,
    downloadsDir,
    openPath: (filePath) => shell.openPath(normalizePathForOsShell(filePath)),
    showItemInFolder: (filePath) => shell.showItemInFolder(normalizePathForOsShell(filePath)),
    openExternal: (url) => shell.openExternal(url),
    onStateChange: (state) => sendToRenderer("updater:stateChanged", state),
    requestRestartForUpdate: async ({ versionTag, onConfirmed }) => {
      const runningTasks = controller?.getRunningTasks() ?? [];
      return quitGuard.requestQuit({
        dialogContent:
          runningTasks.length > 0
            ? buildUpdateRestartConfirmationDialog(runningTasks, versionTag)
            : undefined,
        onConfirmedBeforeShutdown: onConfirmed,
      });
    },
  });
  return appUpdater;
}

const SHUTDOWN_TIMEOUT_MS = 3_000;

const quitGuard = new QuitGuard({
  getRunningTasks: () => controller?.getRunningTasks() ?? [],
  showConfirmationDialog: async (content) => {
    const targetWindow = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const result = targetWindow
      ? await dialog.showMessageBox(targetWindow, content)
      : await dialog.showMessageBox(content);
    return result.response === 1;
  },
  performShutdown: async () => {
    if (startupUpdateTimer) {
      clearTimeout(startupUpdateTimer);
      startupUpdateTimer = null;
    }
    voiceTts.stop();
    markdownWatcher?.dispose();
    markdownWatcher = null;
    terminalManager?.disposeAll();
    browserManager?.destroyAll();
    if (controller) {
      await Promise.race([
        controller.shutdown(),
        new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS)),
      ]);
    }
    // Launch detached macOS apply helper right before exit if a staged update is armed
    // (either via "Restart & Update Now" or "Apply automatically on quit").
    appUpdater?.launchPendingApplyHelperOnShutdown();
    appUpdater?.dispose();
    dataDirectoryLock?.release();
  },
  quitApp: () => {
    app.quit();
  },
});

function sendToRenderer(channel: string, payload: unknown): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(channel, payload);
}

function resolveFallbackFilePathOrUrl(pathOrUrl: string): string {
  return controller?.resolveDeletedWorktreePathOrUrl(pathOrUrl) ?? pathOrUrl;
}

function getOrCreateMarkdownWatcher(): MarkdownFileWatcher {
  if (!markdownWatcher) {
    markdownWatcher = new MarkdownFileWatcher((event) =>
      sendToRenderer("markdown:fileChanged", event),
    );
  }
  return markdownWatcher;
}

function registerIpcHandlers(): void {
  terminalManager = new TerminalManager({
    onData: (event) => sendToRenderer("terminal:data", event),
    onExit: (event) => sendToRenderer("terminal:exit", event),
  });

  registerConductorCoreIpcHandlers(ipcMain, {
    getController: () => controller,
    getMainWindow: () => mainWindow,
    resolveFallbackFilePathOrUrl,
  });

  registerChatAndVoiceIpcHandlers(ipcMain, {
    getController: () => controller,
    getMainWindow: () => mainWindow,
    getStateStore: () => stateStore,
    voiceTts,
  });

  registerTaskAndInboxIpcHandlers(ipcMain, {
    getController: () => controller,
  });

  registerWorkspaceToolsIpcHandlers(ipcMain, {
    getController: () => controller,
    getMainWindow: () => mainWindow,
    getBrowserManager: () => browserManager,
    getMarkdownWatcher: () => markdownWatcher,
    getOrCreateMarkdownWatcher,
    getTerminalManager: () => terminalManager,
    getAppUpdater,
    resolveFallbackFilePathOrUrl,
  });

  // Project File Tree read-only IPC (fs:list-dir, fs:read-text-file)
  registerProjectFileTreeIpcHandlers(ipcMain);
}

async function createWindow(): Promise<void> {
  if (createWindowPromise) {
    return createWindowPromise;
  }
  const run = (async () => {
    const previousController = controller;
    if (previousController) {
      controller = null;
      await Promise.race([
        previousController.shutdown().catch(() => {}),
        new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS)),
      ]);
    }
    browserManager?.destroyAll();
    browserManager = null;

    stateStore = new StateStore(path.join(app.getPath("userData"), "conductor-data"));
    const windowIcon = loadAppIcon();

    const isMac = process.platform === "darwin";
    mainWindow = new BrowserWindow({
      width: 1520,
      height: 920,
      minWidth: 960,
      minHeight: 620,
      title: "Conductor",
      ...(windowIcon ? { icon: windowIcon } : {}),
      ...(isMac
        ? {
            titleBarStyle: "hiddenInset" as const,
            trafficLightPosition: { x: 14, y: 12 },
          }
        : {}),
      backgroundColor: "#0f1115",
      webPreferences: {
        preload: path.join(__dirname, "../preload/index.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });

    const nextBrowserManager = new BrowserManager({
      window: mainWindow,
      store: stateStore,
      resolvePathFallback: resolveFallbackFilePathOrUrl,
      getPreferredLanguage: () => controller?.getActiveDesktopSnapshot()?.preferredLanguage,
      onTabsChanged: (reason) => {
        if (browserManager !== nextBrowserManager) return;
        controller?.notifyBrowserChanged({ persist: reason !== "transient" });
      },
      onElementPicked: (attachment) => {
        if (browserManager !== nextBrowserManager) return;
        sendToRenderer("conductor:browserAttachment", attachment);
      },
      onAutofillStateChanged: (state) => {
        if (browserManager !== nextBrowserManager) return;
        sendToRenderer("browser:autofillState", state);
      },
      onCredentialSavePromptChanged: (prompt) => {
        if (browserManager !== nextBrowserManager) return;
        sendToRenderer("browser:credentialSavePrompt", prompt);
      },
    });
    browserManager = nextBrowserManager;

    const nextController = new ConductorController({
      store: stateStore,
      browser: nextBrowserManager,
      safeStorage: createElectronSafeStorageAdapter(safeStorage, process.platform),
      appUpdater: () => getAppUpdater(),
      desktopPetOptions: {
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
      },
      onVoiceReadbackDisabled: () => voiceTts.stop(),
      onSnapshot: (snapshot) => {
        if (controller !== nextController) return;
        sendToRenderer("conductor:snapshot", snapshot);
      },
      onSnapshotDelta: (delta) => {
        if (controller !== nextController) return;
        sendToRenderer("conductor:snapshotDelta", delta);
      },
      onSubagentEvent: (event) => {
        if (controller !== nextController) return;
        sendToRenderer("conductor:subagentEvent", event);
      },
    });
    controller = nextController;

    const devUrl = process.env.CONDUCTOR_DEV_SERVER_URL;
    const rendererHtmlPath = path.join(__dirname, "../renderer/index.html");

    installMainWindowNavigationGuard(mainWindow.webContents, {
      devServerUrl: devUrl,
      rendererHtmlPath,
      onOpenInAppBrowser: (url) => {
        if (controller !== nextController || browserManager !== nextBrowserManager) return;
        nextController.setLayout({ showBrowserPane: true });
        void nextBrowserManager.navigate(url, true);
      },
    });

    mainWindow.webContents.session.setPermissionRequestHandler(
      (_webContents, permission, callback) => {
        if (permission === "clipboard-sanitized-write") {
          callback(true);
          return;
        }
        if (permission === "media") {
          if (process.platform === "darwin") {
            const status = systemPreferences.getMediaAccessStatus("microphone");
            if (status === "granted") {
              callback(true);
              return;
            }
            if (status === "not-determined") {
              void systemPreferences
                .askForMediaAccess("microphone")
                .then((granted) => callback(granted))
                .catch(() => callback(false));
              return;
            }
            callback(false);
            return;
          }
          callback(true);
          return;
        }
        callback(false);
      },
    );
    if (devUrl) {
      await mainWindow.loadURL(devUrl);
    } else {
      await mainWindow.loadFile(rendererHtmlPath);
    }

    mainWindow.on("focus", () => {
      if (controller !== nextController) return;
      nextController.reconcileStaleTasksOnFocus();
    });

    mainWindow.on("closed", () => {
      voiceTts.stop();
      markdownWatcher?.dispose();
      markdownWatcher = null;
      terminalManager?.disposeAll();
      browserManager?.destroyAll();
      mainWindow = null;
    });

    void nextController.start();

    // Check for updates once in the background shortly after startup (silently ignores network failures)
    if (!hasRunStartupUpdateCheck) {
      hasRunStartupUpdateCheck = true;
      startupUpdateTimer = setTimeout(() => {
        startupUpdateTimer = null;
        void getAppUpdater().checkForUpdates({ silent: true });
      }, 3_000);
      startupUpdateTimer.unref?.();
    }
  })();

  createWindowPromise = run;
  try {
    await run;
  } finally {
    if (createWindowPromise === run) {
      createWindowPromise = null;
    }
  }
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: CONDUCTOR_MEDIA_PROTOCOL,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
    },
  },
]);

app.setName("Conductor");

const resolvedUserData = resolveConductorUserDataPath({
  appDataDir: app.getPath("appData"),
  isPackaged: app.isPackaged,
  env: process.env,
});
app.setPath("userData", resolvedUserData.userDataDir);

function focusOrRecreateMainWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  if (app.isReady()) {
    void createWindow();
  }
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  console.error(
    `[Conductor] Another instance is already running for userData=${resolvedUserData.userDataDir} (mode=${resolvedUserData.mode}). Exiting secondary instance.`,
  );
  app.quit();
} else {
  app.on("second-instance", () => {
    focusOrRecreateMainWindow();
  });

  app.whenReady().then(async () => {
    const conductorDataDir = path.join(app.getPath("userData"), "conductor-data");
    const lock = new DataDirectoryLock(conductorDataDir, {
      isPackaged: app.isPackaged,
      execPath: process.execPath,
      appVersion: app.getVersion(),
      mode: resolvedUserData.mode,
    });
    const lockResult = lock.acquire({ retryMs: 800, retryIntervalMs: 80 });
    if (!lockResult.ok) {
      const conflictMessage = formatDataDirectoryLockConflictMessage(
        conductorDataDir,
        lockResult.existingOwner,
      );
      console.error(`[Conductor] Data directory lock conflict:\n${conflictMessage}`);
      try {
        dialog.showErrorBox("Conductor の多重起動を検出しました", conflictMessage);
      } catch {
        // best-effort dialog in headless environments
      }
      app.exit(0);
      return;
    }
    if (lockResult.reclaimedStale) {
      console.info(
        `[Conductor] Reclaimed stale data directory lock at ${lockResult.lockPath}${lockResult.reclaimedReason ? ` (${lockResult.reclaimedReason})` : ""}.`,
      );
    }
    dataDirectoryLock = lock;

    if (process.platform === "darwin" && app.dock) {
      const dockIcon = loadAppIcon();
      if (dockIcon) {
        app.dock.setIcon(dockIcon);
      }
    }
    protocol.handle(CONDUCTOR_MEDIA_PROTOCOL, (request) =>
      handleConductorMediaRequest(request, {
        resolvePathFallback: resolveFallbackFilePathOrUrl,
      }),
    );
    createApplicationMenu({
      getMainWindow: () => mainWindow,
      getBrowserManager: () => browserManager,
      getAppUpdater,
      sendToRenderer,
    });
    registerIpcHandlers();
    await createWindow();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        void createWindow();
      } else {
        focusOrRecreateMainWindow();
      }
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  app.on("before-quit", (event) => {
    void quitGuard.handleBeforeQuit(event);
  });

  app.on("will-quit", () => {
    dataDirectoryLock?.release();
  });

  process.on("exit", () => {
    dataDirectoryLock?.release();
  });
}
