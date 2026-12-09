import { app, Menu, type BrowserWindow } from "electron";
import type { AppUpdater } from "./app-updater.js";
import type { BrowserManager } from "./browser-manager.js";

export interface AppMenuDeps {
  getMainWindow: () => BrowserWindow | null;
  getBrowserManager: () => BrowserManager | null;
  getAppUpdater: () => AppUpdater;
  sendToRenderer: (channel: string, payload: unknown) => void;
}

export function createApplicationMenu(deps: AppMenuDeps): void {
  const { getMainWindow, getBrowserManager, getAppUpdater, sendToRenderer } = deps;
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
        ...(isMac
          ? [
              {
                label: "デスクトップペット設定を開く...",
                accelerator: "CmdOrCtrl+Shift+D",
                click: () => sendToRenderer("conductor:shortcut", "open-desktop-pet-settings"),
              },
            ]
          : []),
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
          click: () => getBrowserManager()?.toggleDevTools(),
        },
        { type: "separator" },
        {
          label: "Conductor UI DevTools",
          accelerator: "CmdOrCtrl+Shift+Alt+I",
          click: () => getMainWindow()?.webContents.toggleDevTools(),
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
