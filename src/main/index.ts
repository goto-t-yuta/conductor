import crypto from "node:crypto";
import path from "node:path";
import { app, BrowserWindow, Menu, dialog, ipcMain, protocol, shell, systemPreferences } from "electron";
import type {
  AgentProvider,
  AgentTaskStatus,
  BrowserBounds,
  ChatAttachment,
  ConvertInboxItemToTaskOptions,
  InboxFilterCriteria,
  IntegrationMode,
  PreferredLanguage,
  ScheduledJobUpsertInput,
  SendMessagePayload,
  SubagentGuardrailConfig,
  SyncTaskLandStatusOptions,
  TailnetNodeUpsertInput,
  TaskStatusUpdateOptions,
  TerminalCreateOptions,
  UpdateInboxItemPatch,
  UpsertInboxItemInput,
  UsageBudgetSettings,
  VoiceMicPermissionResult,
  VoiceSpeakRequest,
} from "../shared/types.js";
import { isSafeInboxExternalUrl } from "../shared/inbox.js";
import { AppUpdater } from "./app-updater.js";
import { loadAppIcon } from "./app-icon.js";
import { BrowserManager } from "./browser-manager.js";
import { ConductorController } from "./conductor-controller.js";
import { readLocalImageFile } from "./image-viewer.js";
import {
  CONDUCTOR_MEDIA_PROTOCOL,
  handleConductorMediaRequest,
  readLocalVideoFile,
} from "./media-viewer.js";
import {
  MarkdownFileWatcher,
  readLocalMarkdownFile,
  writeLocalMarkdownFile,
} from "./markdown-viewer.js";
import { installMainWindowNavigationGuard } from "./main-window-guard.js";
import {
  DataDirectoryLock,
  formatDataDirectoryLockConflictMessage,
  resolveConductorUserDataPath,
} from "./instance-lock.js";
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

function createApplicationMenu(): void {
  const isMac = process.platform === "darwin";
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" as const },
              {
                label: "アップデートを確認...",
                click: () => {
                  sendToRenderer("conductor:shortcut", "check-updates");
                  void getAppUpdater().checkForUpdates({ silent: false });
                },
              },
              { type: "separator" as const },
              { role: "services" as const },
              { type: "separator" as const },
              { role: "hide" as const },
              { role: "hideOthers" as const },
              { role: "unhide" as const },
              { type: "separator" as const },
              { role: "quit" as const },
            ],
          },
        ]
      : []),
    {
      label: "File",
      submenu: [
        {
          label: "新しいチャット",
          accelerator: "CmdOrCtrl+N",
          click: () => sendToRenderer("conductor:shortcut", "new-chat"),
        },
        {
          label: "プロジェクトフォルダを追加...",
          accelerator: "CmdOrCtrl+O",
          click: () => sendToRenderer("conductor:shortcut", "add-project"),
        },
        {
          label: "ディレクトリ配下のプロジェクトを一括追加...",
          accelerator: "CmdOrCtrl+Shift+O",
          click: () => sendToRenderer("conductor:shortcut", "scan-directory"),
        },
        {
          label: "Markdown ファイルを開く...",
          accelerator: "CmdOrCtrl+Alt+O",
          click: () => sendToRenderer("conductor:shortcut", "open-markdown-file"),
        },
        { type: "separator" },
        isMac ? { role: "close" } : { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "Workspace",
      submenu: [
        {
          label: "タスク一覧を表示/非表示",
          accelerator: "CmdOrCtrl+B",
          click: () => sendToRenderer("conductor:shortcut", "toggle-sidebar"),
        },
        {
          label: "In-App Browser を表示/非表示",
          accelerator: "CmdOrCtrl+\\",
          click: () => sendToRenderer("conductor:shortcut", "toggle-browser"),
        },
        {
          label: "Markdown Viewer に切替",
          accelerator: "CmdOrCtrl+Shift+M",
          click: () => sendToRenderer("conductor:shortcut", "toggle-markdown-viewer"),
        },
        {
          label: "新しいターミナルタブを開く",
          accelerator: "CmdOrCtrl+Shift+T",
          click: () => sendToRenderer("conductor:shortcut", "new-terminal"),
        },
        {
          label: "Inbox & 定期巡回ジョブを開く",
          accelerator: "CmdOrCtrl+Shift+I",
          click: () => sendToRenderer("conductor:shortcut", "open-inbox"),
        },
        { type: "separator" },
        {
          label: "ブラウザ要素選択モード",
          accelerator: "CmdOrCtrl+Shift+P",
          click: () => sendToRenderer("conductor:shortcut", "toggle-picker"),
        },
        {
          label: "ブラウザ画面スクショを添付",
          accelerator: "CmdOrCtrl+Shift+S",
          click: () => sendToRenderer("conductor:shortcut", "capture-screenshot"),
        },
        {
          label: "ブラウザ DevTools を開閉",
          accelerator: "CmdOrCtrl+Alt+I",
          click: () => browserManager?.toggleDevTools(),
        },
        { type: "separator" },
        {
          label: "Conductor UI DevTools",
          accelerator: "CmdOrCtrl+Shift+Alt+I",
          click: () => mainWindow?.webContents.toggleDevTools(),
        },
      ],
    },
    {
      label: "Window",
      submenu: isMac
        ? [{ role: "minimize" }, { role: "zoom" }, { role: "front" }]
        : [{ role: "minimize" }, { role: "close" }],
    },
    ...(!isMac
      ? [
          {
            label: "Help",
            submenu: [
              {
                label: "アップデートを確認...",
                click: () => {
                  sendToRenderer("conductor:shortcut", "check-updates");
                  void getAppUpdater().checkForUpdates({ silent: false });
                },
              },
            ],
          },
        ]
      : []),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function registerIpcHandlers(): void {
  ipcMain.handle("conductor:getSnapshot", () => controller?.getActiveDesktopSnapshot());
  ipcMain.handle("conductor:reconnect", () => {
    if (controller?.isRemoteTailnetActive()) {
      return controller.getTailnetManager().reconnectActiveNode().then(() => undefined);
    }
    return controller?.start();
  });
  ipcMain.handle("conductor:setChatProvider", (_e, provider: AgentProvider) =>
    controller?.setChatProvider(provider),
  );
  ipcMain.handle("conductor:setWorkerProvider", (_e, provider: AgentProvider) =>
    controller?.setWorkerProvider(provider),
  );
  ipcMain.handle("conductor:setChatModel", (_e, model: string, effort?: string) =>
    controller?.setChatModel(model, effort),
  );
  ipcMain.handle("conductor:setWorkerModel", (_e, model: string, effort?: string) =>
    controller?.setWorkerModel(model, effort),
  );
  ipcMain.handle("conductor:dismissError", () => {
    if (controller?.isRemoteTailnetActive()) {
      controller.getTailnetManager().dismissConnectionError();
    }
    return controller?.dismissError();
  });
  ipcMain.handle("conductor:setLayout", (_e, patch: { showTaskSidebar?: boolean; showBrowserPane?: boolean }) =>
    controller?.setLayout(patch),
  );

  ipcMain.handle("conductor:addProjectDialog", async () => {
    if (!mainWindow || !controller) return [];
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "プロジェクトフォルダを追加",
      properties: ["openDirectory", "multiSelections"],
      buttonLabel: "追加",
    });
    if (res.canceled) return [];
    return res.filePaths
      .map((p) => controller!.registerProject(p))
      .filter((p): p is NonNullable<typeof p> => Boolean(p));
  });

  ipcMain.handle("conductor:scanDirectoryDialog", async () => {
    if (!mainWindow || !controller) return [];
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "配下のプロジェクトを一括スキャンする親ディレクトリを選択",
      properties: ["openDirectory", "multiSelections"],
      buttonLabel: "配下を一括追加",
    });
    if (res.canceled) return [];
    return res.filePaths.flatMap((dir) => controller!.scanDirectoryAndRegisterProjects(dir));
  });

  ipcMain.handle("conductor:rescanProjects", () => controller?.rescanAllProjects());

  ipcMain.handle("conductor:removeProject", (_e, projectId: string) => controller?.removeProject(projectId));
  ipcMain.handle("conductor:openPathInFinder", (_e, targetPath: string) => {
    const resolvedTarget = resolveFallbackFilePathOrUrl(targetPath);
    const normalized = normalizePathForOsShell(resolvedTarget);
    if (normalized) {
      shell.showItemInFolder(normalized);
    }
  });

  ipcMain.handle("conductor:sendMessage", (_e, payload: SendMessagePayload) =>
    controller?.isRemoteTailnetActive()
      ? controller.getTailnetManager().sendMessage(payload)
      : controller?.sendMessage(payload),
  );
  ipcMain.handle("conductor:stopMessage", (_e, messageId: string) =>
    controller?.isRemoteTailnetActive()
      ? controller.getTailnetManager().stopMessage(messageId)
      : controller?.stopMessage(messageId),
  );
  ipcMain.handle("conductor:stopAllResponders", () =>
    controller?.isRemoteTailnetActive()
      ? controller.getTailnetManager().stopAllResponders()
      : controller?.stopAllResponders(),
  );
  ipcMain.handle("conductor:startFreshChat", () =>
    controller?.isRemoteTailnetActive()
      ? controller.getTailnetManager().startFreshChat()
      : controller?.startFreshChat(),
  );
  ipcMain.handle("conductor:selectChatSession", async (_e, sessionId: string) => {
    if (controller?.isRemoteTailnetActive()) {
      await controller.getTailnetManager().selectChatSession(sessionId);
      return;
    }
    await controller?.selectChatSession(sessionId);
  });
  ipcMain.handle("conductor:deleteChatSession", (_e, sessionId: string) =>
    controller?.isRemoteTailnetActive()
      ? controller.getTailnetManager().deleteChatSession(sessionId)
      : controller?.deleteChatSession(sessionId),
  );

  ipcMain.handle("conductor:pickLocalImages", async (): Promise<ChatAttachment[]> => {
    if (!mainWindow || !stateStore) return [];
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "画像を添付",
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }],
    });
    if (res.canceled) return [];
    return res.filePaths.map((filePath) => ({
      id: crypto.randomUUID(),
      kind: "image" as const,
      label: path.basename(filePath),
      imagePath: filePath,
      imageDataUrl: stateStore!.imageFileToDataUrl(filePath),
    }));
  });

  ipcMain.handle("conductor:savePastedImage", (_e, base64Png: string): ChatAttachment | null => {
    if (!stateStore) return null;
    try {
      const cleaned = base64Png.replace(/^data:image\/\w+;base64,/, "");
      const buf = Buffer.from(cleaned, "base64");
      const saved = stateStore.savePngBuffer(buf, "paste");
      return {
        id: crypto.randomUUID(),
        kind: "image",
        label: "Pasted Image",
        imagePath: saved.imagePath,
        imageDataUrl: saved.imageDataUrl,
      };
    } catch {
      return null;
    }
  });

  ipcMain.handle("conductor:setDefaultIntegrationMode", (_e, mode: IntegrationMode) =>
    controller?.setDefaultIntegrationMode(mode),
  );
  ipcMain.handle("conductor:setAutoLandOnComplete", (_e, enabled: boolean) =>
    controller?.setAutoLandOnComplete(Boolean(enabled)),
  );
  ipcMain.handle(
    "conductor:setProjectIntegrationMode",
    (_e, projectId: string, mode: IntegrationMode | null) =>
      controller?.setProjectIntegrationMode(projectId, mode),
  );
  ipcMain.handle("conductor:setPreferredLanguage", (_e, language: PreferredLanguage) =>
    controller?.setPreferredLanguage(language),
  );
  ipcMain.handle("conductor:setVoiceReadbackEnabled", (_e, enabled: boolean) => {
    const next = Boolean(enabled);
    if (!next) {
      voiceTts.stop();
    }
    controller?.setVoiceReadbackEnabled(next);
  });
  ipcMain.handle("conductor:setRemoteAccessEnabled", (_e, enabled: boolean) =>
    controller?.setRemoteAccessEnabled(Boolean(enabled)),
  );
  ipcMain.handle("conductor:setRemoteAccessPort", (_e, port: number) =>
    controller?.setRemoteAccessPort(Number(port)),
  );
  ipcMain.handle("conductor:regenerateRemoteAccessToken", () =>
    controller?.regenerateRemoteAccessToken(),
  );
  ipcMain.handle("conductor:refreshRemoteAccessStatus", () =>
    controller?.refreshRemoteAccessStatus(),
  );
  ipcMain.handle("conductor:getTailnetState", () => controller?.getTailnetState());
  ipcMain.handle("conductor:upsertTailnetNode", (_e, input: TailnetNodeUpsertInput) =>
    controller?.upsertTailnetNode(input),
  );
  ipcMain.handle("conductor:removeTailnetNode", (_e, nodeId: string) =>
    controller?.removeTailnetNode(nodeId),
  );
  ipcMain.handle("conductor:selectTailnetNode", (_e, nodeId: string) =>
    controller?.selectTailnetNode(nodeId),
  );
  ipcMain.handle("conductor:checkTailnetNodeHealth", (_e, nodeId: string) =>
    controller?.checkTailnetNodeHealth(nodeId),
  );
  ipcMain.handle("conductor:checkAllTailnetNodesHealth", () =>
    controller?.checkAllTailnetNodesHealth(),
  );
  ipcMain.handle("conductor:discoverTailnetPeers", () =>
    controller?.discoverTailnetPeers(),
  );
  ipcMain.handle("conductor:clearUsageRecords", () => controller?.clearUsageRecords());
  ipcMain.handle("conductor:setUsageBudgets", (_e, budgets: UsageBudgetSettings) =>
    controller?.setUsageBudgets(budgets),
  );
  ipcMain.handle(
    "conductor:refreshProviderQuotas",
    () => controller?.refreshProviderQuotas() ?? {},
  );
  ipcMain.handle(
    "conductor:setSubagentGuardrails",
    (_e, config: Partial<SubagentGuardrailConfig>) => controller?.setSubagentGuardrails(config),
  );

  // Voice IPC (OS-standard TTS & macOS Microphone permission)
  ipcMain.handle("voice:speak", (_e, request: VoiceSpeakRequest) =>
    voiceTts.speak(request ?? { text: "" }),
  );
  ipcMain.handle("voice:stop", () => {
    voiceTts.stop();
  });
  ipcMain.handle("voice:requestMicPermission", async (): Promise<VoiceMicPermissionResult> => {
    if (process.platform !== "darwin") {
      return { granted: true, status: "granted", platform: process.platform };
    }
    try {
      const currentStatus = systemPreferences.getMediaAccessStatus("microphone");
      if (currentStatus === "granted") {
        return { granted: true, status: "granted", platform: "darwin" };
      }
      if (currentStatus === "not-determined") {
        const granted = await systemPreferences.askForMediaAccess("microphone");
        return {
          granted,
          status: granted ? "granted" : "denied",
          platform: "darwin",
        };
      }
      return { granted: false, status: currentStatus, platform: "darwin" };
    } catch {
      return { granted: false, status: "error", platform: "darwin" };
    }
  });

  ipcMain.handle(
    "conductor:updateTaskStatus",
    (_e, taskId: string, status: AgentTaskStatus, options?: TaskStatusUpdateOptions) =>
      controller?.isRemoteTailnetActive()
        ? controller.getTailnetManager().updateTaskStatus(taskId, status, options)
        : controller?.updateTaskStatus(taskId, status, options) ?? {
            ok: false,
            error: "Controller not initialized",
          },
  );
  ipcMain.handle("conductor:stopTaskWorker", (_e, taskId: string) =>
    controller?.isRemoteTailnetActive()
      ? controller.getTailnetManager().stopTaskWorker(taskId)
      : controller?.stopTaskWorker(taskId),
  );
  ipcMain.handle("conductor:deleteTask", (_e, taskId: string) =>
    controller?.isRemoteTailnetActive()
      ? controller.getTailnetManager().deleteTask(taskId)
      : controller?.deleteTask(taskId),
  );
  ipcMain.handle("conductor:getTaskGitStatus", async (_e, taskId: string) => {
    if (controller?.isRemoteTailnetActive()) {
      const detail = await controller.getTailnetManager().getTaskDetail(taskId);
      return detail.gitStatus;
    }
    return controller?.getTaskGitStatus(taskId) ?? null;
  });
  ipcMain.handle("conductor:getTaskWorktreeStatus", async (_e, taskId: string) => {
    if (controller?.isRemoteTailnetActive()) {
      const detail = await controller.getTailnetManager().getTaskDetail(taskId);
      return detail.worktreeStatus;
    }
    return controller?.getTaskWorktreeStatus(taskId) ?? null;
  });
  ipcMain.handle(
    "conductor:landTask",
    (_e, taskId: string, options?: { createPr?: boolean }) =>
      controller?.isRemoteTailnetActive()
        ? controller.getTailnetManager().landTask(taskId, options)
        : controller?.landTask(taskId, options) ?? {
            ok: false,
            mode: "feature-branch",
            action: "error",
            message: "Controller not initialized",
          },
  );
  ipcMain.handle(
    "conductor:syncTaskLandStatus",
    (_e, taskId: string, options?: SyncTaskLandStatusOptions) =>
      controller?.isRemoteTailnetActive()
        ? controller.getTailnetManager().syncTaskLandStatus(taskId, options)
        : controller?.syncTaskLandStatus(taskId, options) ?? {
            ok: false,
            updated: false,
            reason: "error",
            message: "Controller not initialized",
          },
  );
  ipcMain.handle("conductor:resolveTaskConflictWithAI", (_e, taskId: string) =>
    controller?.resolveTaskConflictWithAI(taskId) ?? {
      ok: false,
      error: "Controller not initialized",
    },
  );
  ipcMain.handle("conductor:cleanupTaskWorktree", (_e, taskId: string) =>
    controller?.cleanupTaskWorktree(taskId) ?? { ok: false, error: "Controller not initialized" },
  );
  ipcMain.handle("conductor:getSubagentDetail", (_e, taskId: string, subagentId: string) =>
    controller?.isRemoteTailnetActive()
      ? controller.getTailnetManager().getSubagentDetail(taskId, subagentId)
      : controller?.getSubagentDetail(taskId, subagentId) ?? null,
  );
  ipcMain.handle(
    "conductor:cancelSubagent",
    (_e, taskId: string, subagentId: string, reason?: string) =>
      controller?.cancelSubagent(taskId, subagentId, reason) ?? {
        ok: false,
        error: "Controller not initialized",
      },
  );

  // Generic Inbox & Scheduled Agent Jobs IPC
  ipcMain.handle("conductor:openExternalUrl", async (_e, url: string) => {
    const trimmed = typeof url === "string" ? url.trim() : "";
    if (!isSafeInboxExternalUrl(trimmed)) {
      return { ok: false, error: "Unsupported or unsafe URL scheme" };
    }
    try {
      await shell.openExternal(trimmed);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });
  ipcMain.handle("conductor:listInboxItems", (_e, filter?: InboxFilterCriteria) =>
    controller?.listInboxItems(filter) ?? [],
  );
  ipcMain.handle("conductor:upsertInboxItem", (_e, input: UpsertInboxItemInput) =>
    controller?.upsertInboxItem(input) ?? {
      ok: false,
      created: false,
      updated: false,
      error: "Controller not initialized",
    },
  );
  ipcMain.handle(
    "conductor:updateInboxItem",
    (_e, itemId: string, patch: UpdateInboxItemPatch) =>
      controller?.updateInboxItem(itemId, patch) ?? {
        ok: false,
        created: false,
        updated: false,
        error: "Controller not initialized",
      },
  );
  ipcMain.handle("conductor:deleteInboxItem", (_e, itemId: string) =>
    controller?.deleteInboxItem(itemId) ?? {
      ok: false,
      error: "Controller not initialized",
    },
  );
  ipcMain.handle(
    "conductor:convertInboxItemToTask",
    (_e, itemId: string, options?: ConvertInboxItemToTaskOptions) =>
      controller?.convertInboxItemToTask(itemId, options) ?? {
        ok: false,
        error: "Controller not initialized",
      },
  );
  ipcMain.handle("conductor:listScheduledJobs", () => controller?.listScheduledJobs() ?? []);
  ipcMain.handle("conductor:upsertScheduledJob", (_e, input: ScheduledJobUpsertInput) =>
    controller?.upsertScheduledJob(input) ?? {
      ok: false,
      error: "Controller not initialized",
    },
  );
  ipcMain.handle("conductor:deleteScheduledJob", (_e, jobId: string) =>
    controller?.deleteScheduledJob(jobId) ?? {
      ok: false,
      error: "Controller not initialized",
    },
  );
  ipcMain.handle("conductor:toggleScheduledJob", (_e, jobId: string, enabled: boolean) =>
    controller?.toggleScheduledJob(jobId, Boolean(enabled)) ?? {
      ok: false,
      error: "Controller not initialized",
    },
  );
  ipcMain.handle("conductor:runScheduledJobNow", (_e, jobId: string) =>
    controller?.runScheduledJobNow(jobId) ?? {
      ok: false,
      error: "Controller not initialized",
    },
  );
  ipcMain.handle("conductor:cancelScheduledJob", (_e, jobId: string) =>
    controller?.cancelScheduledJob(jobId) ?? {
      ok: false,
      error: "Controller not initialized",
    },
  );

  // Browser IPC
  ipcMain.handle("browser:setBounds", (_e, bounds: BrowserBounds) => browserManager?.setBounds(bounds));
  ipcMain.handle(
    "browser:navigate",
    (_e, url: string, newTab?: boolean, projectId?: string | null) => {
      const targetUrl = /^file:\/\//i.test(url.trim()) ? resolveFallbackFilePathOrUrl(url) : url;
      return browserManager?.navigate(targetUrl, Boolean(newTab), projectId);
    },
  );
  ipcMain.handle("browser:newTab", (_e, url?: string, projectId?: string | null) => {
    const targetUrl = url && /^file:\/\//i.test(url.trim()) ? resolveFallbackFilePathOrUrl(url) : url;
    return browserManager?.createTab(targetUrl ?? "", undefined, undefined, true, projectId);
  });
  ipcMain.handle("browser:selectTab", (_e, tabId: string) => browserManager?.selectTab(tabId));
  ipcMain.handle("browser:closeTab", (_e, tabId: string) => browserManager?.closeTab(tabId));
  ipcMain.handle("browser:back", () => browserManager?.goBack());
  ipcMain.handle("browser:forward", () => browserManager?.goForward());
  ipcMain.handle("browser:reload", () => browserManager?.reloadOrStop());
  ipcMain.handle("browser:toggleDevTools", () => browserManager?.toggleDevTools());
  ipcMain.handle("browser:toggleElementPicker", () =>
    browserManager?.setElementPicker(!browserManager.isPickingElement()),
  );
  ipcMain.handle("browser:captureScreenshot", () => browserManager?.captureViewportAttachment() ?? null);
  ipcMain.handle("browser:getConsoleAttachment", () => browserManager?.getConsoleErrorsAttachment() ?? null);
  ipcMain.handle("browser:openExternal", () => browserManager?.openExternal());

  // Local Markdown Viewer IPC
  ipcMain.handle("markdown:openDialog", async (): Promise<string[]> => {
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
    (_e, filePathOrUrl: string, baseFilePath?: string) =>
      controller?.isRemoteTailnetActive()
        ? controller.getTailnetManager().readRemoteMarkdownFile(filePathOrUrl, baseFilePath)
        : readLocalMarkdownFile(
            resolveFallbackFilePathOrUrl(filePathOrUrl),
            baseFilePath ? resolveFallbackFilePathOrUrl(baseFilePath) : baseFilePath,
          ),
  );

  ipcMain.handle(
    "markdown:write-file",
    (_e, filePathOrUrl: string, content: string) => {
      const result = writeLocalMarkdownFile(filePathOrUrl, content);
      if (result.ok && result.document) {
        markdownWatcher?.recordKnownDocument(result.document);
      }
      return result;
    },
  );

  ipcMain.handle("markdown:watchFile", (_e, filePathOrUrl: string) => {
    if (!markdownWatcher) {
      markdownWatcher = new MarkdownFileWatcher((event) =>
        sendToRenderer("markdown:fileChanged", event),
      );
    }
    return markdownWatcher.watch(resolveFallbackFilePathOrUrl(filePathOrUrl));
  });

  ipcMain.handle("markdown:unwatch", () => {
    markdownWatcher?.unwatch();
  });

  // Local Image & Video Viewer IPC
  ipcMain.handle("image:readFile", (_e, filePathOrUrl: string, baseFilePath?: string) =>
    controller?.isRemoteTailnetActive()
      ? controller.getTailnetManager().readRemoteImageFile(filePathOrUrl)
      : readLocalImageFile(
          resolveFallbackFilePathOrUrl(filePathOrUrl),
          baseFilePath ? resolveFallbackFilePathOrUrl(baseFilePath) : baseFilePath,
        ),
  );
  ipcMain.handle("media:readVideo", (_e, filePathOrUrl: string, baseFilePath?: string) =>
    readLocalVideoFile(
      resolveFallbackFilePathOrUrl(filePathOrUrl),
      baseFilePath ? resolveFallbackFilePathOrUrl(baseFilePath) : baseFilePath,
    ),
  );

  // Project File Tree read-only IPC (fs:list-dir, fs:read-text-file)
  registerProjectFileTreeIpcHandlers(ipcMain);

  // Interactive Terminal (PTY) IPC
  terminalManager = new TerminalManager({
    onData: (event) => sendToRenderer("terminal:data", event),
    onExit: (event) => sendToRenderer("terminal:exit", event),
  });

  ipcMain.handle("terminal:create", (_e, options?: TerminalCreateOptions) =>
    terminalManager?.create(options) ?? { ok: false, error: "Terminal manager not initialized" },
  );
  ipcMain.handle("terminal:write", (_e, sessionId: string, data: string) =>
    terminalManager?.write(sessionId, data) ?? { ok: false, error: "Terminal manager not initialized" },
  );
  ipcMain.handle("terminal:resize", (_e, sessionId: string, cols: number, rows: number) =>
    terminalManager?.resize(sessionId, cols, rows) ?? {
      ok: false,
      error: "Terminal manager not initialized",
    },
  );
  ipcMain.handle("terminal:close", (_e, sessionId: string) =>
    terminalManager?.close(sessionId) ?? { ok: false },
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
      onTabsChanged: (reason) => {
        if (browserManager !== nextBrowserManager) return;
        controller?.notifyBrowserChanged({ persist: reason !== "transient" });
      },
      onElementPicked: (attachment) => {
        if (browserManager !== nextBrowserManager) return;
        sendToRenderer("conductor:browserAttachment", attachment);
      },
    });
    browserManager = nextBrowserManager;

    const nextController = new ConductorController({
      store: stateStore,
      browser: nextBrowserManager,
      onSnapshot: (snapshot) => {
        if (controller !== nextController) return;
        sendToRenderer("conductor:snapshot", snapshot);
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
    createApplicationMenu();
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
