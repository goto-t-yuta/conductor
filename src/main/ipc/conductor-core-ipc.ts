import fs from "node:fs";
import { dialog, shell, type BrowserWindow } from "electron";
import type {
  AgentProvider,
  CredentialUpsertInput,
  IntegrationMode,
  PreferredLanguage,
  QuotaDisplayMode,
  SubagentGuardrailConfig,
  TailnetNodeUpsertInput,
  UsageBudgetSettings,
} from "../../shared/types.js";
import type { ConductorController } from "../conductor-controller.js";
import {
  normalizePathForOsShell,
  resolveExistingPathWithLineSuffixFallback,
} from "../platform.js";
import type { IpcMainHandleLike } from "../project-files.js";

export interface ConductorCoreIpcContext {
  getController: () => ConductorController | null;
  getMainWindow: () => BrowserWindow | null;
  resolveFallbackFilePathOrUrl: (pathOrUrl: string) => string;
}

export function registerConductorCoreIpcHandlers(
  ipcMain: IpcMainHandleLike,
  ctx: ConductorCoreIpcContext,
): void {
  const { getController, getMainWindow, resolveFallbackFilePathOrUrl } = ctx;

  ipcMain.handle("conductor:getSnapshot", () => getController()?.getActiveDesktopSnapshot());
  ipcMain.handle("conductor:reconnect", () => {
    const controller = getController();
    if (controller?.isRemoteTailnetActive()) {
      return controller.getTailnetManager().reconnectActiveNode().then(() => undefined);
    }
    return controller?.start();
  });
  ipcMain.handle("conductor:setChatProvider", (_e, provider: AgentProvider) =>
    getController()?.setChatProvider(provider),
  );
  ipcMain.handle("conductor:setWorkerProvider", (_e, provider: AgentProvider) =>
    getController()?.setWorkerProvider(provider),
  );
  ipcMain.handle("conductor:setChatModel", (_e, model: string, effort?: string) =>
    getController()?.setChatModel(model, effort),
  );
  ipcMain.handle("conductor:setWorkerModel", (_e, model: string, effort?: string) =>
    getController()?.setWorkerModel(model, effort),
  );
  ipcMain.handle("conductor:dismissError", () => {
    const controller = getController();
    if (controller?.isRemoteTailnetActive()) {
      controller.getTailnetManager().dismissConnectionError();
    }
    return controller?.dismissError();
  });
  ipcMain.handle(
    "conductor:setLayout",
    (_e, patch: { showTaskSidebar?: boolean; showBrowserPane?: boolean }) =>
      getController()?.setLayout(patch),
  );

  ipcMain.handle("conductor:addProjectDialog", async () => {
    const mainWindow = getMainWindow();
    if (!mainWindow || !getController()) return [];
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "プロジェクトフォルダを追加",
      properties: ["openDirectory", "multiSelections"],
      buttonLabel: "追加",
    });
    if (res.canceled) return [];
    const activeController = getController();
    if (!activeController) return [];
    return res.filePaths
      .map((p) => activeController.registerProject(p))
      .filter((p): p is NonNullable<typeof p> => Boolean(p));
  });

  ipcMain.handle("conductor:scanDirectoryDialog", async () => {
    const mainWindow = getMainWindow();
    if (!mainWindow || !getController()) return [];
    const res = await dialog.showOpenDialog(mainWindow, {
      title: "配下のプロジェクトを一括スキャンする親ディレクトリを選択",
      properties: ["openDirectory", "multiSelections"],
      buttonLabel: "配下を一括追加",
    });
    if (res.canceled) return [];
    const activeController = getController();
    if (!activeController) return [];
    return res.filePaths.flatMap((dir) => activeController.scanDirectoryAndRegisterProjects(dir));
  });

  ipcMain.handle("conductor:rescanProjects", () => getController()?.rescanAllProjects());
  ipcMain.handle("conductor:removeProject", (_e, projectId: string) =>
    getController()?.removeProject(projectId),
  );
  ipcMain.handle("conductor:openPathInFinder", (_e, targetPath: string) => {
    if (typeof targetPath !== "string") return;
    const resolvedTarget = resolveFallbackFilePathOrUrl(targetPath);
    const normalized = resolveExistingPathWithLineSuffixFallback(
      normalizePathForOsShell(resolvedTarget),
    );
    if (normalized) {
      shell.showItemInFolder(normalized);
    }
  });
  ipcMain.handle("conductor:openPathInDefaultApp", async (_e, targetPath: string) => {
    if (typeof targetPath !== "string" || !targetPath.trim()) {
      return { ok: false, error: "File path is empty" };
    }
    const resolvedTarget = resolveFallbackFilePathOrUrl(targetPath);
    const normalized = resolveExistingPathWithLineSuffixFallback(
      normalizePathForOsShell(resolvedTarget),
    );
    if (!normalized) {
      return { ok: false, error: "Invalid file path" };
    }
    if (!fs.existsSync(normalized)) {
      return { ok: false, error: `File not found: ${normalized}` };
    }
    try {
      const errMsg = await shell.openPath(normalized);
      if (errMsg && errMsg.trim()) {
        return { ok: false, error: errMsg.trim() };
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle("conductor:setDefaultIntegrationMode", (_e, mode: IntegrationMode) =>
    getController()?.setDefaultIntegrationMode(mode),
  );
  ipcMain.handle("conductor:setAutoLandOnComplete", (_e, enabled: boolean) =>
    getController()?.setAutoLandOnComplete(Boolean(enabled)),
  );
  ipcMain.handle(
    "conductor:setProjectIntegrationMode",
    (_e, projectId: string, mode: IntegrationMode | null) =>
      getController()?.setProjectIntegrationMode(projectId, mode),
  );
  ipcMain.handle("conductor:setPreferredLanguage", (_e, language: PreferredLanguage) =>
    getController()?.setPreferredLanguage(language),
  );
  ipcMain.handle("conductor:setRemoteAccessEnabled", (_e, enabled: boolean) =>
    getController()?.setRemoteAccessEnabled(Boolean(enabled)),
  );
  ipcMain.handle("conductor:setRemoteAccessPort", (_e, port: number) =>
    getController()?.setRemoteAccessPort(Number(port)),
  );
  ipcMain.handle("conductor:regenerateRemoteAccessToken", () =>
    getController()?.regenerateRemoteAccessToken(),
  );
  ipcMain.handle("conductor:refreshRemoteAccessStatus", () =>
    getController()?.refreshRemoteAccessStatusAsync(),
  );
  ipcMain.handle("conductor:getTailnetState", () => getController()?.getTailnetState());
  ipcMain.handle("conductor:upsertTailnetNode", (_e, input: TailnetNodeUpsertInput) =>
    getController()?.upsertTailnetNode(input),
  );
  ipcMain.handle("conductor:removeTailnetNode", (_e, nodeId: string) =>
    getController()?.removeTailnetNode(nodeId),
  );
  ipcMain.handle("conductor:selectTailnetNode", (_e, nodeId: string) =>
    getController()?.selectTailnetNode(nodeId),
  );
  ipcMain.handle("conductor:checkTailnetNodeHealth", (_e, nodeId: string) =>
    getController()?.checkTailnetNodeHealth(nodeId),
  );
  ipcMain.handle("conductor:checkAllTailnetNodesHealth", () =>
    getController()?.checkAllTailnetNodesHealth(),
  );
  ipcMain.handle("conductor:discoverTailnetPeers", () =>
    getController()?.discoverTailnetPeersAsync(),
  );
  ipcMain.handle("conductor:clearUsageRecords", () => getController()?.clearUsageRecords());
  ipcMain.handle("conductor:setUsageBudgets", (_e, budgets: UsageBudgetSettings) =>
    getController()?.setUsageBudgets(budgets),
  );
  ipcMain.handle("conductor:setQuotaDisplayMode", (_e, mode: QuotaDisplayMode) =>
    getController()?.setQuotaDisplayMode(mode),
  );
  ipcMain.handle(
    "conductor:refreshProviderQuotas",
    () => getController()?.refreshProviderQuotas() ?? {},
  );
  ipcMain.handle(
    "conductor:setSubagentGuardrails",
    (_e, config: Partial<SubagentGuardrailConfig>) =>
      getController()?.setSubagentGuardrails(config),
  );
  ipcMain.handle("conductor:getCredentials", () => getController()?.getCredentials());
  ipcMain.handle("conductor:upsertCredential", (_e, input: CredentialUpsertInput) =>
    getController()?.upsertCredential(input),
  );
  ipcMain.handle("conductor:deleteCredential", (_e, credentialId: string) =>
    getController()?.deleteCredential(credentialId),
  );
}
