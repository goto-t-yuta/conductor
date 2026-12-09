import crypto from "node:crypto";
import path from "node:path";
import { dialog, systemPreferences, type BrowserWindow } from "electron";
import type {
  ChatAttachment,
  SendMessagePayload,
  VoiceMicPermissionResult,
  VoiceSpeakRequest,
} from "../../shared/types.js";
import type { ConductorController } from "../conductor-controller.js";
import type { IpcMainHandleLike } from "../project-files.js";
import type { StateStore } from "../state-store.js";
import type { VoiceTtsManager } from "../voice-tts.js";

export interface ChatAndVoiceIpcContext {
  getController: () => ConductorController | null;
  getMainWindow: () => BrowserWindow | null;
  getStateStore: () => StateStore | null;
  voiceTts: VoiceTtsManager;
}

export function registerChatAndVoiceIpcHandlers(
  ipcMain: IpcMainHandleLike,
  ctx: ChatAndVoiceIpcContext,
): void {
  const { getController, getMainWindow, getStateStore, voiceTts } = ctx;

  ipcMain.handle("conductor:sendMessage", (_e, payload: SendMessagePayload) => {
    const controller = getController();
    return controller?.isRemoteTailnetActive()
      ? controller.getTailnetManager().sendMessage(payload)
      : controller?.sendMessage(payload);
  });
  ipcMain.handle("conductor:stopMessage", (_e, messageId: string) => {
    const controller = getController();
    return controller?.isRemoteTailnetActive()
      ? controller.getTailnetManager().stopMessage(messageId)
      : controller?.stopMessage(messageId);
  });
  ipcMain.handle("conductor:stopAllResponders", () => {
    const controller = getController();
    return controller?.isRemoteTailnetActive()
      ? controller.getTailnetManager().stopAllResponders()
      : controller?.stopAllResponders();
  });
  ipcMain.handle("conductor:startFreshChat", () => {
    const controller = getController();
    return controller?.isRemoteTailnetActive()
      ? controller.getTailnetManager().startFreshChat()
      : controller?.startFreshChat();
  });
  ipcMain.handle("conductor:selectChatSession", async (_e, sessionId: string) => {
    const controller = getController();
    if (controller?.isRemoteTailnetActive()) {
      await controller.getTailnetManager().selectChatSession(sessionId);
      return;
    }
    await controller?.selectChatSession(sessionId);
  });
  ipcMain.handle("conductor:deleteChatSession", (_e, sessionId: string) => {
    const controller = getController();
    return controller?.isRemoteTailnetActive()
      ? controller.getTailnetManager().deleteChatSession(sessionId)
      : controller?.deleteChatSession(sessionId);
  });

  ipcMain.handle("conductor:pickLocalImages", async (): Promise<ChatAttachment[]> => {
    const mainWindow = getMainWindow();
    if (!mainWindow || !getStateStore()) return [];
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "画像を添付",
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }],
    });
    if (res.canceled) return [];
    const activeStateStore = getStateStore();
    if (!activeStateStore) return [];
    return res.filePaths.map((filePath) => ({
      id: crypto.randomUUID(),
      kind: "image" as const,
      label: path.basename(filePath),
      imagePath: filePath,
    }));
  });

  ipcMain.handle("conductor:savePastedImage", (_e, base64Png: string): ChatAttachment | null => {
    const stateStore = getStateStore();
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
      };
    } catch {
      return null;
    }
  });

  ipcMain.handle("conductor:setVoiceReadbackEnabled", (_e, enabled: boolean) => {
    const next = Boolean(enabled);
    if (!next) {
      voiceTts.stop();
    }
    getController()?.setVoiceReadbackEnabled(next);
  });
  ipcMain.handle("conductor:setVoiceAutoSend", (_e, enabled: boolean) => {
    getController()?.setVoiceAutoSend(Boolean(enabled));
  });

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
}
