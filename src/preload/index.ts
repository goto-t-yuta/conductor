import { contextBridge, ipcRenderer, webUtils } from "electron";
import { PROJECT_FILE_TREE_IPC_CHANNELS } from "../shared/file-tree.js";
import type {
  AgentTaskStatus,
  ApplyReviewFixesOptions,
  AppSnapshot,
  AppSnapshotDelta,
  AppUpdateState,
  BrowserAutofillPageState,
  BrowserAutofillRequest,
  BrowserBounds,
  BrowserCredentialSaveInput,
  BrowserCredentialSavePrompt,
  ChatAttachment,
  ChromeCsvCommitInput,
  ChromeCsvPreviewInput,
  CodeReviewConfig,
  ConductorAPI,
  ConvertInboxItemToTaskOptions,
  CredentialUpsertInput,
  DesktopPetControlInput,
  DesktopPetCustomizeInput,
  DesktopPetRoomTheme,
  ImageActionInput,
  InboxFilterCriteria,
  IntegrationMode,
  MarkdownWatchEvent,
  PreferredLanguage,
  QuotaDisplayMode,
  RunTaskReviewOptions,
  ScheduledJobUpsertInput,
  SendMessagePayload,
  SubagentGuardrailConfig,
  SubagentRealtimeEvent,
  TailnetNodeUpsertInput,
  TaskStatusUpdateOptions,
  TerminalCreateOptions,
  TerminalDataEvent,
  TerminalExitEvent,
  UpdateInboxItemPatch,
  UpsertInboxItemInput,
  UsageBudgetSettings,
  VoiceSpeakRequest,
} from "../shared/types.js";

const api: ConductorAPI = {
  platform: process.platform,
  getSnapshot: () => ipcRenderer.invoke("conductor:getSnapshot"),
  onSnapshot: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, snapshot: AppSnapshot) => listener(snapshot);
    ipcRenderer.on("conductor:snapshot", handler);
    return () => ipcRenderer.off("conductor:snapshot", handler);
  },
  onSnapshotDelta: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, delta: AppSnapshotDelta) => listener(delta);
    ipcRenderer.on("conductor:snapshotDelta", handler);
    return () => ipcRenderer.off("conductor:snapshotDelta", handler);
  },
  onAttachmentFromBrowser: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, attachment: ChatAttachment) => listener(attachment);
    ipcRenderer.on("conductor:browserAttachment", handler);
    return () => ipcRenderer.off("conductor:browserAttachment", handler);
  },
  onShortcut: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, action: string) => listener(action);
    ipcRenderer.on("conductor:shortcut", handler);
    return () => ipcRenderer.off("conductor:shortcut", handler);
  },

  reconnect: () => ipcRenderer.invoke("conductor:reconnect"),
  setChatProvider: (provider) => ipcRenderer.invoke("conductor:setChatProvider", provider),
  setWorkerProvider: (provider) => ipcRenderer.invoke("conductor:setWorkerProvider", provider),
  setChatModel: (model, effort) => ipcRenderer.invoke("conductor:setChatModel", model, effort),
  setWorkerModel: (model, effort) => ipcRenderer.invoke("conductor:setWorkerModel", model, effort),
  dismissError: () => ipcRenderer.invoke("conductor:dismissError"),

  setLayout: (patch) => ipcRenderer.invoke("conductor:setLayout", patch),

  addProjectDialog: () => ipcRenderer.invoke("conductor:addProjectDialog"),
  scanDirectoryDialog: () => ipcRenderer.invoke("conductor:scanDirectoryDialog"),
  rescanProjects: () => ipcRenderer.invoke("conductor:rescanProjects"),
  removeProject: (projectId) => ipcRenderer.invoke("conductor:removeProject", projectId),
  openPathInFinder: (p) => ipcRenderer.invoke("conductor:openPathInFinder", p),
  openPathInDefaultApp: (p) => ipcRenderer.invoke("conductor:openPathInDefaultApp", p),

  sendMessage: (payload: SendMessagePayload) => ipcRenderer.invoke("conductor:sendMessage", payload),
  stopMessage: (messageId) => ipcRenderer.invoke("conductor:stopMessage", messageId),
  stopAllResponders: () => ipcRenderer.invoke("conductor:stopAllResponders"),
  startFreshChat: () => ipcRenderer.invoke("conductor:startFreshChat"),
  selectChatSession: (sessionId: string) =>
    ipcRenderer.invoke("conductor:selectChatSession", sessionId),
  deleteChatSession: (sessionId: string) =>
    ipcRenderer.invoke("conductor:deleteChatSession", sessionId),
  pickLocalImages: () => ipcRenderer.invoke("conductor:pickLocalImages"),
  savePastedImage: (base64Png) => ipcRenderer.invoke("conductor:savePastedImage", base64Png),

  setDefaultIntegrationMode: (mode: IntegrationMode) =>
    ipcRenderer.invoke("conductor:setDefaultIntegrationMode", mode),
  setAutoLandOnComplete: (enabled: boolean) =>
    ipcRenderer.invoke("conductor:setAutoLandOnComplete", enabled),
  setProjectIntegrationMode: (projectId: string, mode: IntegrationMode | null) =>
    ipcRenderer.invoke("conductor:setProjectIntegrationMode", projectId, mode),
  setPreferredLanguage: (language: PreferredLanguage) =>
    ipcRenderer.invoke("conductor:setPreferredLanguage", language),
  setVoiceReadbackEnabled: (enabled: boolean) =>
    ipcRenderer.invoke("conductor:setVoiceReadbackEnabled", enabled),
  setVoiceAutoSend: (enabled: boolean) =>
    ipcRenderer.invoke("conductor:setVoiceAutoSend", enabled),
  setRemoteAccessEnabled: (enabled: boolean) =>
    ipcRenderer.invoke("conductor:setRemoteAccessEnabled", enabled),
  setRemoteAccessPort: (port: number) =>
    ipcRenderer.invoke("conductor:setRemoteAccessPort", port),
  regenerateRemoteAccessToken: () =>
    ipcRenderer.invoke("conductor:regenerateRemoteAccessToken"),
  refreshRemoteAccessStatus: () =>
    ipcRenderer.invoke("conductor:refreshRemoteAccessStatus"),
  getTailnetState: () =>
    ipcRenderer.invoke("conductor:getTailnetState"),
  upsertTailnetNode: (input: TailnetNodeUpsertInput) =>
    ipcRenderer.invoke("conductor:upsertTailnetNode", input),
  removeTailnetNode: (nodeId: string) =>
    ipcRenderer.invoke("conductor:removeTailnetNode", nodeId),
  selectTailnetNode: (nodeId: string) =>
    ipcRenderer.invoke("conductor:selectTailnetNode", nodeId),
  checkTailnetNodeHealth: (nodeId: string) =>
    ipcRenderer.invoke("conductor:checkTailnetNodeHealth", nodeId),
  checkAllTailnetNodesHealth: () =>
    ipcRenderer.invoke("conductor:checkAllTailnetNodesHealth"),
  discoverTailnetPeers: () =>
    ipcRenderer.invoke("conductor:discoverTailnetPeers"),
  clearUsageRecords: () => ipcRenderer.invoke("conductor:clearUsageRecords"),
  setUsageBudgets: (budgets: UsageBudgetSettings) =>
    ipcRenderer.invoke("conductor:setUsageBudgets", budgets),
  setQuotaDisplayMode: (mode: QuotaDisplayMode) =>
    ipcRenderer.invoke("conductor:setQuotaDisplayMode", mode),
  refreshProviderQuotas: () => ipcRenderer.invoke("conductor:refreshProviderQuotas"),
  setSubagentGuardrails: (config: Partial<SubagentGuardrailConfig>) =>
    ipcRenderer.invoke("conductor:setSubagentGuardrails", config),
  setCodeReviewConfig: (patch: Partial<CodeReviewConfig>) =>
    ipcRenderer.invoke("conductor:setCodeReviewConfig", patch),
  setProjectReviewConfig: (projectId: string, config: Partial<CodeReviewConfig> | null) =>
    ipcRenderer.invoke("conductor:setProjectReviewConfig", projectId, config),
  getCredentials: () => ipcRenderer.invoke("conductor:getCredentials"),
  upsertCredential: (input: CredentialUpsertInput) =>
    ipcRenderer.invoke("conductor:upsertCredential", input),
  deleteCredential: (credentialId: string) =>
    ipcRenderer.invoke("conductor:deleteCredential", credentialId),
  pickAndPreviewChromeCsv: () => ipcRenderer.invoke("conductor:pickAndPreviewChromeCsv"),
  previewChromeCsv: (input: ChromeCsvPreviewInput) =>
    ipcRenderer.invoke("conductor:previewChromeCsv", input),
  commitChromeCsvImport: (input: ChromeCsvCommitInput) =>
    ipcRenderer.invoke("conductor:commitChromeCsvImport", input),
  cancelChromeCsvImport: (sessionId: string) =>
    ipcRenderer.invoke("conductor:cancelChromeCsvImport", sessionId),
  getPasskeys: () => ipcRenderer.invoke("conductor:getPasskeys"),
  setPasskeyAutoRespond: (enabled: boolean) =>
    ipcRenderer.invoke("conductor:setPasskeyAutoRespond", enabled),
  deletePasskey: (passkeyId: string) =>
    ipcRenderer.invoke("conductor:deletePasskey", passkeyId),

  voiceSpeak: (request: VoiceSpeakRequest) => ipcRenderer.invoke("voice:speak", request),
  voiceStop: () => ipcRenderer.invoke("voice:stop"),
  voiceRequestMicPermission: () => ipcRenderer.invoke("voice:requestMicPermission"),

  updateTaskStatus: (taskId: string, status: AgentTaskStatus, options?: TaskStatusUpdateOptions) =>
    ipcRenderer.invoke("conductor:updateTaskStatus", taskId, status, options),
  stopTaskWorker: (taskId) => ipcRenderer.invoke("conductor:stopTaskWorker", taskId),
  deleteTask: (taskId) => ipcRenderer.invoke("conductor:deleteTask", taskId),
  getTaskDetail: (taskId) => ipcRenderer.invoke("conductor:getTaskDetail", taskId),
  getTaskGitStatus: (taskId) => ipcRenderer.invoke("conductor:getTaskGitStatus", taskId),
  getTaskWorktreeStatus: (taskId) => ipcRenderer.invoke("conductor:getTaskWorktreeStatus", taskId),
  landTask: (taskId, options) => ipcRenderer.invoke("conductor:landTask", taskId, options),
  runTaskReview: (taskId, options?: RunTaskReviewOptions) =>
    ipcRenderer.invoke("conductor:runTaskReview", taskId, options),
  cancelTaskReview: (taskId) => ipcRenderer.invoke("conductor:cancelTaskReview", taskId),
  getTaskReviewDetail: (taskId, round) =>
    ipcRenderer.invoke("conductor:getTaskReviewDetail", taskId, round),
  applyReviewFixes: (taskId, options?: ApplyReviewFixesOptions) =>
    ipcRenderer.invoke("conductor:applyReviewFixes", taskId, options),
  dismissReviewFinding: (taskId, findingId, reason) =>
    ipcRenderer.invoke("conductor:dismissReviewFinding", taskId, findingId, reason),
  syncTaskLandStatus: (taskId, options) =>
    ipcRenderer.invoke("conductor:syncTaskLandStatus", taskId, options),
  resolveTaskConflictWithAI: (taskId) =>
    ipcRenderer.invoke("conductor:resolveTaskConflictWithAI", taskId),
  cleanupTaskWorktree: (taskId) => ipcRenderer.invoke("conductor:cleanupTaskWorktree", taskId),
  getSubagentDetail: (taskId, subagentId) =>
    ipcRenderer.invoke("conductor:getSubagentDetail", taskId, subagentId),
  cancelSubagent: (taskId, subagentId, reason) =>
    ipcRenderer.invoke("conductor:cancelSubagent", taskId, subagentId, reason),
  onSubagentEvent: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, event: SubagentRealtimeEvent) =>
      listener(event);
    ipcRenderer.on("conductor:subagentEvent", handler);
    return () => ipcRenderer.off("conductor:subagentEvent", handler);
  },

  openExternalUrl: (url: string) => ipcRenderer.invoke("conductor:openExternalUrl", url),
  listInboxItems: (filter?: InboxFilterCriteria) =>
    ipcRenderer.invoke("conductor:listInboxItems", filter),
  upsertInboxItem: (input: UpsertInboxItemInput) =>
    ipcRenderer.invoke("conductor:upsertInboxItem", input),
  updateInboxItem: (itemId: string, patch: UpdateInboxItemPatch) =>
    ipcRenderer.invoke("conductor:updateInboxItem", itemId, patch),
  deleteInboxItem: (itemId: string) => ipcRenderer.invoke("conductor:deleteInboxItem", itemId),
  convertInboxItemToTask: (itemId: string, options?: ConvertInboxItemToTaskOptions) =>
    ipcRenderer.invoke("conductor:convertInboxItemToTask", itemId, options),
  listScheduledJobs: () => ipcRenderer.invoke("conductor:listScheduledJobs"),
  upsertScheduledJob: (input: ScheduledJobUpsertInput) =>
    ipcRenderer.invoke("conductor:upsertScheduledJob", input),
  deleteScheduledJob: (jobId: string) => ipcRenderer.invoke("conductor:deleteScheduledJob", jobId),
  toggleScheduledJob: (jobId: string, enabled: boolean) =>
    ipcRenderer.invoke("conductor:toggleScheduledJob", jobId, enabled),
  runScheduledJobNow: (jobId: string) => ipcRenderer.invoke("conductor:runScheduledJobNow", jobId),
  cancelScheduledJob: (jobId: string) => ipcRenderer.invoke("conductor:cancelScheduledJob", jobId),

  browserSetBounds: (bounds: BrowserBounds) => ipcRenderer.invoke("browser:setBounds", bounds),
  browserNavigate: (url, newTab, projectId) =>
    ipcRenderer.invoke("browser:navigate", url, newTab, projectId),
  browserNewTab: (url, projectId) => ipcRenderer.invoke("browser:newTab", url, projectId),
  browserSelectTab: (tabId) => ipcRenderer.invoke("browser:selectTab", tabId),
  browserCloseTab: (tabId) => ipcRenderer.invoke("browser:closeTab", tabId),
  browserBack: () => ipcRenderer.invoke("browser:back"),
  browserForward: () => ipcRenderer.invoke("browser:forward"),
  browserReload: () => ipcRenderer.invoke("browser:reload"),
  browserToggleDevTools: () => ipcRenderer.invoke("browser:toggleDevTools"),
  browserToggleElementPicker: () => ipcRenderer.invoke("browser:toggleElementPicker"),
  browserCaptureScreenshot: () => ipcRenderer.invoke("browser:captureScreenshot"),
  browserGetConsoleAttachment: () => ipcRenderer.invoke("browser:getConsoleAttachment"),
  browserOpenExternal: () => ipcRenderer.invoke("browser:openExternal"),
  browserAutofillCredential: (request: BrowserAutofillRequest) =>
    ipcRenderer.invoke("browser:autofillCredential", request),
  browserGetAutofillState: () => ipcRenderer.invoke("browser:getAutofillState"),
  onBrowserAutofillState: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      state: BrowserAutofillPageState | null,
    ) => listener(state);
    ipcRenderer.on("browser:autofillState", handler);
    return () => ipcRenderer.off("browser:autofillState", handler);
  },
  browserGetCredentialSavePrompt: () => ipcRenderer.invoke("browser:getCredentialSavePrompt"),
  browserSaveCredentialPrompt: (input: BrowserCredentialSaveInput) =>
    ipcRenderer.invoke("browser:saveCredentialPrompt", input),
  browserDismissCredentialSavePrompt: (promptId?: string) =>
    ipcRenderer.invoke("browser:dismissCredentialSavePrompt", promptId),
  browserNeverSaveCredentialSite: (promptId: string) =>
    ipcRenderer.invoke("browser:neverSaveCredentialSite", promptId),
  browserRevealPendingSavePassword: (promptId: string) =>
    ipcRenderer.invoke("browser:revealPendingSavePassword", promptId),
  onBrowserCredentialSavePrompt: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      prompt: BrowserCredentialSavePrompt | null,
    ) => listener(prompt);
    ipcRenderer.on("browser:credentialSavePrompt", handler);
    return () => ipcRenderer.off("browser:credentialSavePrompt", handler);
  },

  markdownOpenDialog: () => ipcRenderer.invoke("markdown:openDialog"),
  markdownReadFile: (filePathOrUrl, baseFilePath) =>
    ipcRenderer.invoke("markdown:readFile", filePathOrUrl, baseFilePath),
  markdownWriteFile: (filePath, content) =>
    ipcRenderer.invoke("markdown:write-file", filePath, content),
  markdownWatchFile: (filePathOrUrl) => ipcRenderer.invoke("markdown:watchFile", filePathOrUrl),
  markdownUnwatch: () => ipcRenderer.invoke("markdown:unwatch"),
  onMarkdownFileChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, event: MarkdownWatchEvent) => listener(event);
    ipcRenderer.on("markdown:fileChanged", handler);
    return () => ipcRenderer.off("markdown:fileChanged", handler);
  },
  imageReadFile: (filePathOrUrl, baseFilePath) =>
    ipcRenderer.invoke("image:readFile", filePathOrUrl, baseFilePath),
  imageCopyToClipboard: (input: ImageActionInput) =>
    ipcRenderer.invoke("image:copyToClipboard", input),
  imageSaveAs: (input: ImageActionInput) =>
    ipcRenderer.invoke("image:saveAs", input),
  imageOpenInDefaultApp: (input: ImageActionInput) =>
    ipcRenderer.invoke("image:openInDefaultApp", input),
  mediaReadVideo: (filePathOrUrl, baseFilePath) =>
    ipcRenderer.invoke("media:readVideo", filePathOrUrl, baseFilePath),
  fsListDir: (dirPath, options) =>
    ipcRenderer.invoke(PROJECT_FILE_TREE_IPC_CHANNELS.listDir, dirPath, options),
  fsReadTextFile: (filePath, options) =>
    ipcRenderer.invoke(PROJECT_FILE_TREE_IPC_CHANNELS.readTextFile, filePath, options),

  terminalCreate: (options?: TerminalCreateOptions) =>
    ipcRenderer.invoke("terminal:create", options),
  terminalWrite: (sessionId: string, data: string) =>
    ipcRenderer.invoke("terminal:write", sessionId, data),
  terminalResize: (sessionId: string, cols: number, rows: number) =>
    ipcRenderer.invoke("terminal:resize", sessionId, cols, rows),
  terminalClose: (sessionId: string) => ipcRenderer.invoke("terminal:close", sessionId),
  onTerminalData: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, event: TerminalDataEvent) => listener(event);
    ipcRenderer.on("terminal:data", handler);
    return () => ipcRenderer.off("terminal:data", handler);
  },
  onTerminalExit: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, event: TerminalExitEvent) => listener(event);
    ipcRenderer.on("terminal:exit", handler);
    return () => ipcRenderer.off("terminal:exit", handler);
  },

  updaterGetState: () => ipcRenderer.invoke("updater:getState"),
  updaterCheckForUpdates: () => ipcRenderer.invoke("updater:check"),
  updaterDownloadAndOpen: () => ipcRenderer.invoke("updater:downloadAndOpen"),
  updaterCancelDownload: () => ipcRenderer.invoke("updater:cancelDownload"),
  updaterOpenDownloaded: () => ipcRenderer.invoke("updater:openDownloaded"),
  updaterShowInFolder: () => ipcRenderer.invoke("updater:showInFolder"),
  updaterOpenReleasePage: (url?: string) => ipcRenderer.invoke("updater:openReleasePage", url),
  updaterInstallAndRestart: () => ipcRenderer.invoke("updater:installAndRestart"),
  updaterSetApplyOnQuit: (enabled: boolean) => ipcRenderer.invoke("updater:setApplyOnQuit", enabled),
  onUpdaterStateChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: AppUpdateState) => listener(state);
    ipcRenderer.on("updater:stateChanged", handler);
    return () => ipcRenderer.off("updater:stateChanged", handler);
  },

  desktopPetGetState: () => ipcRenderer.invoke("desktopPet:getState"),
  desktopPetSetEnabled: (enabled: boolean) =>
    ipcRenderer.invoke("desktopPet:setEnabled", enabled),
  desktopPetSetStopOnQuit: (stopOnQuit: boolean) =>
    ipcRenderer.invoke("desktopPet:setStopOnQuit", stopOnQuit),
  desktopPetControl: (input: DesktopPetControlInput) =>
    ipcRenderer.invoke("desktopPet:control", input),
  desktopPetCustomize: (input: DesktopPetCustomizeInput) =>
    ipcRenderer.invoke("desktopPet:customize", input),
  desktopPetApplyRoomPreset: (theme: DesktopPetRoomTheme) =>
    ipcRenderer.invoke("desktopPet:applyRoomPreset", theme),
  desktopPetOpenFolder: () => ipcRenderer.invoke("desktopPet:openFolder"),

  getPathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
};

contextBridge.exposeInMainWorld("conductor", api);
