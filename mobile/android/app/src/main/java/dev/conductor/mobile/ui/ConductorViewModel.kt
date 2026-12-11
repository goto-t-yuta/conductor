package dev.conductor.mobile.ui

import android.app.Application
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import dev.conductor.mobile.BuildConfig
import dev.conductor.mobile.data.AndroidImageAttachmentProcessor
import dev.conductor.mobile.data.ApiHttpException
import dev.conductor.mobile.data.ApkInstallLaunchResult
import dev.conductor.mobile.data.ApkInstaller
import dev.conductor.mobile.data.AppUpdateClient
import dev.conductor.mobile.data.AttachmentByteCache
import dev.conductor.mobile.data.ConductorApiClient
import dev.conductor.mobile.data.ConnectionStore
import dev.conductor.mobile.data.ConnectionTestResult
import dev.conductor.mobile.data.ImageAttachmentLogic
import dev.conductor.mobile.data.ReleaseFetchResult
import dev.conductor.mobile.data.SseEvent
import dev.conductor.mobile.data.TerminalConnectionHandle
import dev.conductor.mobile.data.TerminalOutputBuffer
import dev.conductor.mobile.data.TerminalWebSocketClient
import dev.conductor.mobile.data.TerminalWsEvent
import dev.conductor.mobile.model.AppSnapshot
import dev.conductor.mobile.model.AppUpdateErrorCode
import dev.conductor.mobile.model.AppUpdateLogic
import dev.conductor.mobile.model.AppUpdateState
import dev.conductor.mobile.model.AppUpdateStatus
import dev.conductor.mobile.model.BrowserPreviewLogic
import dev.conductor.mobile.model.BrowserPreviewState
import dev.conductor.mobile.model.ChatOutboxLogic
import dev.conductor.mobile.model.ConnectUriParser
import dev.conductor.mobile.model.ConnectionConfig
import dev.conductor.mobile.model.CurrentBuildInfo
import dev.conductor.mobile.model.ExplicitMentionTarget
import dev.conductor.mobile.model.GITHUB_LATEST_RELEASE_PAGE_URL
import dev.conductor.mobile.model.MentionAutocomplete
import dev.conductor.mobile.model.OptimisticChatMessage
import dev.conductor.mobile.model.OptimisticSendStatus
import dev.conductor.mobile.model.PendingImageAttachment
import dev.conductor.mobile.model.SnapshotSyncGuard
import dev.conductor.mobile.model.StreamTransportState
import dev.conductor.mobile.model.TailnetEndpointLogic
import dev.conductor.mobile.model.TailnetNode
import dev.conductor.mobile.model.TailnetNodeHealth
import dev.conductor.mobile.model.TailnetNodeHealthState
import dev.conductor.mobile.model.TailnetNodeMutationResult
import dev.conductor.mobile.model.TailnetNodeRegistryLogic
import dev.conductor.mobile.model.TailnetNodeUpsertInput
import dev.conductor.mobile.model.TailnetParseErrorCode
import dev.conductor.mobile.model.TailnetPersistedState
import dev.conductor.mobile.model.TaskDetailRefreshPlan
import dev.conductor.mobile.model.TaskDetailResponse
import dev.conductor.mobile.model.TaskDetailSync
import dev.conductor.mobile.model.TaskStatusActions
import dev.conductor.mobile.model.TerminalConnectionState
import dev.conductor.mobile.model.TerminalUiState
import dev.conductor.mobile.model.ThemeMode
import dev.conductor.mobile.ui.components.ConductorImageLoader
import dev.conductor.mobile.ui.components.ConductorVideoPlaybackCoordinator
import dev.conductor.mobile.ui.components.ConductorVideoPreviewCache
import dev.conductor.mobile.ui.screens.TerminalAuxKey
import dev.conductor.mobile.ui.screens.TerminalAuxKeyKind
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withTimeoutOrNull
import java.io.File

data class UiBanner(
    val id: Long,
    val message: String,
    val actionLabel: String? = null,
    val undoTaskId: String? = null,
    val undoStatus: String? = null,
)

data class ConductorUiState(
    val isLoaded: Boolean = false,
    val config: ConnectionConfig = ConnectionConfig(),
    val tailnetNodes: List<TailnetNode> = emptyList(),
    val activeNodeId: String? = null,
    val nodeHealthById: Map<String, TailnetNodeHealth> = emptyMap(),
    val isCheckingAllNodes: Boolean = false,
    val switchingNodeId: String? = null,
    val themeMode: ThemeMode = ThemeMode.SYSTEM,
    val groupTasksByProject: Boolean = false,
    val transportState: StreamTransportState = StreamTransportState.DISCONNECTED,
    val transportDetail: String = "未接続",
    val snapshot: AppSnapshot? = null,
    val composerText: String = "",
    val selectedMentions: List<ExplicitMentionTarget> = emptyList(),
    val pendingAttachments: List<PendingImageAttachment> = emptyList(),
    val pendingOutbox: List<OptimisticChatMessage> = emptyList(),
    val isProcessingImages: Boolean = false,
    val isSending: Boolean = false,
    val selectedTaskId: String? = null,
    val selectedTaskDetail: TaskDetailResponse? = null,
    val isLoadingTaskDetail: Boolean = false,
    val taskDetailError: String? = null,
    val updatingTaskIds: Set<String> = emptySet(),
    val landingTaskIds: Set<String> = emptySet(),
    val isTestingConnection: Boolean = false,
    val lastTestResult: ConnectionTestResult? = null,
    val pendingDeepLinkConfig: ConnectionConfig? = null,
    val banner: UiBanner? = null,
    val appUpdate: AppUpdateState = AppUpdateState(),
    val browserPreview: BrowserPreviewState = BrowserPreviewState(),
) {
    val activeNode: TailnetNode?
        get() = activeNodeId?.let { id -> tailnetNodes.firstOrNull { it.id == id } }

    fun healthFor(nodeId: String): TailnetNodeHealth =
        nodeHealthById[nodeId] ?: TailnetNodeHealth()
}

class ConductorViewModel(application: Application) : AndroidViewModel(application) {
    private val appContext = application.applicationContext
    private val store = ConnectionStore(appContext)
    val api = ConductorApiClient()
    private val terminalWsClient = TerminalWebSocketClient()
    private val terminalOutputBuffer = TerminalOutputBuffer()
    private val imageProcessor = AndroidImageAttachmentProcessor(appContext)
    private val attachmentImageCache = AttachmentByteCache()
    val imageLoader = ConductorImageLoader(api)
    val videoPreviewCache = ConductorVideoPreviewCache()
    val videoPlaybackCoordinator = ConductorVideoPlaybackCoordinator()

    private val currentBuildInfo = CurrentBuildInfo(
        versionName = BuildConfig.VERSION_NAME,
        versionCode = BuildConfig.VERSION_CODE,
        buildTag = BuildConfig.BUILD_TAG.takeIf { it.isNotBlank() },
        commitSha = BuildConfig.BUILD_COMMIT_SHA.takeIf { it.isNotBlank() },
        runNumber = BuildConfig.BUILD_RUN_NUMBER.takeIf { it > 0 },
    )
    private val updateClient = AppUpdateClient(
        userAgentVersion = BuildConfig.VERSION_NAME,
        supportedAbis = Build.SUPPORTED_ABIS.toList(),
    )

    private val _uiState = MutableStateFlow(
        ConductorUiState(
            appUpdate = AppUpdateState(currentBuild = currentBuildInfo),
        ),
    )
    val uiState: StateFlow<ConductorUiState> = _uiState.asStateFlow()

    private val _terminalUiState = MutableStateFlow(TerminalUiState())
    val terminalUiState: StateFlow<TerminalUiState> = _terminalUiState.asStateFlow()

    private var streamJob: Job? = null
    private var streamingSyncJob: Job? = null
    private var taskDetailRefreshJob: Job? = null
    private var openTaskDetailPollJob: Job? = null
    private var lastTaskDetailFetchedAtMs: Long = 0L
    private var terminalJob: Job? = null
    private var terminalHandle: TerminalConnectionHandle? = null
    private var activeTerminalConfig: ConnectionConfig? = null
    private var activeTerminalSessionId: String? = null
    private var lastTerminalSeq: Long = -1L
    private var terminalOutputVersion: Long = 0L
    private var terminalAutoConnectActive: Boolean = false
    private val terminalReconnectSignal = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    private var updateCheckJob: Job? = null
    private var updateDownloadJob: Job? = null
    private var healthCheckAllJob: Job? = null
    private var activeSyncConfig: ConnectionConfig? = null
    private var lastSnapshotReceivedAtMs: Long = 0L
    private var nextBannerId: Long = 1L
    private val reconnectSignal = MutableSharedFlow<Unit>(extraBufferCapacity = 1)

    init {
        viewModelScope.launch {
            store.themeModeFlow
                .distinctUntilChanged()
                .collect { mode ->
                    _uiState.update { it.copy(themeMode = mode) }
                }
        }
        viewModelScope.launch {
            store.groupTasksByProjectFlow
                .distinctUntilChanged()
                .collect { grouped ->
                    _uiState.update { it.copy(groupTasksByProject = grouped) }
                }
        }
        viewModelScope.launch {
            store.tailnetStateFlow
                .distinctUntilChanged()
                .collect { persisted ->
                    val prevState = _uiState.value
                    val prevConfig = prevState.config
                    val prevActiveId = prevState.activeNodeId
                    val nextConfig = persisted.activeConnectionConfig
                    val nextActiveId = persisted.activeNode?.id
                    val validNodeIds = persisted.nodes.mapTo(HashSet()) { it.id }
                    val targetChanged = nextActiveId != prevActiveId || nextConfig != prevConfig

                    _uiState.update { state ->
                        val prunedHealth = state.nodeHealthById.filterKeys { it in validNodeIds }
                        state.copy(
                            isLoaded = true,
                            config = nextConfig,
                            tailnetNodes = persisted.nodes,
                            activeNodeId = nextActiveId,
                            nodeHealthById = prunedHealth,
                            switchingNodeId = if (state.switchingNodeId == nextActiveId) null else state.switchingNodeId,
                        )
                    }

                    if (nextConfig.isConfigured && nextActiveId != null) {
                        if (targetChanged) {
                            resetSessionStateForTargetSwitch(keepTerminalAutoConnect = true)
                            startRealtimeSync(nextConfig)
                            if (terminalAutoConnectActive) {
                                startTerminalConnection(nextConfig)
                            }
                            if (_uiState.value.healthFor(nextActiveId).state == TailnetNodeHealthState.UNKNOWN) {
                                checkTailnetNodeHealth(nextActiveId, silent = true)
                            }
                        } else if (streamJob?.isActive != true) {
                            startRealtimeSync(nextConfig)
                        }
                    } else {
                        resetSessionStateForTargetSwitch(keepTerminalAutoConnect = false)
                        _uiState.update {
                            it.copy(
                                transportState = StreamTransportState.DISCONNECTED,
                                transportDetail = if (persisted.nodes.isNotEmpty()) "切断済み" else "未接続",
                                snapshot = null,
                                switchingNodeId = null,
                            )
                        }
                    }
                }
        }
        // Lightweight background check on startup (never disturbs user if offline/error)
        viewModelScope.launch {
            delay(1_200L)
            checkForUpdates(silent = true)
        }
    }

    private fun currentPersistedState(): TailnetPersistedState {
        val s = _uiState.value
        return TailnetPersistedState(
            nodes = s.tailnetNodes,
            activeNodeId = s.activeNodeId,
        )
    }

    private fun resetSessionStateForTargetSwitch(keepTerminalAutoConnect: Boolean) {
        stopRealtimeSync()
        stopOpenTaskDetailSync()
        val shouldKeepAutoConnect = keepTerminalAutoConnect && terminalAutoConnectActive
        stopTerminalConnection(resetState = true)
        terminalAutoConnectActive = shouldKeepAutoConnect
        attachmentImageCache.clear()
        imageLoader.clear()
        videoPlaybackCoordinator.pauseAllInline()
        videoPreviewCache.clear()
        lastSnapshotReceivedAtMs = 0L
        _uiState.update {
            it.copy(
                snapshot = null,
                selectedTaskId = null,
                selectedTaskDetail = null,
                isLoadingTaskDetail = false,
                taskDetailError = null,
                updatingTaskIds = emptySet(),
                landingTaskIds = emptySet(),
                selectedMentions = emptyList(),
                pendingAttachments = emptyList(),
                pendingOutbox = emptyList(),
                isProcessingImages = false,
                browserPreview = BrowserPreviewState(),
            )
        }
    }

    fun setThemeMode(mode: ThemeMode) {
        _uiState.update { it.copy(themeMode = mode) }
        viewModelScope.launch {
            store.saveThemeMode(mode)
        }
    }

    fun toggleGroupTasksByProject() {
        val next = !_uiState.value.groupTasksByProject
        _uiState.update { it.copy(groupTasksByProject = next) }
        viewModelScope.launch {
            store.saveGroupTasksByProject(next)
        }
    }

    fun handleIncomingConnectUri(rawUri: String): Boolean {
        val preCheck = TailnetEndpointLogic.parseEndpointInput(
            TailnetNodeUpsertInput(connectUri = rawUri, allowNonTailnet = false),
        )
        if (preCheck is dev.conductor.mobile.model.TailnetParseResult.Error) {
            val fallbackConfig = ConnectUriParser.parse(rawUri)
            if (preCheck.code == TailnetParseErrorCode.OUTSIDE_TAILNET && fallbackConfig != null) {
                _uiState.update { it.copy(pendingDeepLinkConfig = fallbackConfig) }
                showBanner(preCheck.message)
            } else {
                showBanner(preCheck.message)
            }
            return false
        }

        viewModelScope.launch {
            var prevActiveId: String? = null
            val result = store.mutateTailnetState { persisted ->
                prevActiveId = persisted.activeNodeId
                val mutation = TailnetNodeRegistryLogic.upsertFromConnectUri(
                    currentState = persisted,
                    rawUri = rawUri,
                    allowNonTailnet = false,
                )
                (if (mutation.ok) mutation.state else persisted) to mutation
            }
            val savedNode = result.node
            if (!result.ok || savedNode == null) {
                showBanner(result.error ?: "無効なリンク形式です（Step 2 の QR または接続 URI を使用してください）")
                return@launch
            }
            val sameActiveEndpoint = prevActiveId == savedNode.id && !result.endpointChanged
            _uiState.update {
                it.copy(
                    pendingDeepLinkConfig = savedNode.toConnectionConfig(),
                    lastTestResult = null,
                )
            }
            val msg = if (result.wasExistingEndpoint) {
                "${savedNode.label} の接続情報を更新して接続しました"
            } else {
                "${savedNode.label} を追加して接続しました (${savedNode.baseUrl})"
            }
            showBanner(msg)
            if (sameActiveEndpoint) {
                startRealtimeSync(savedNode.toConnectionConfig())
            }
            checkTailnetNodeHealth(savedNode.id, silent = true, nodeOverride = savedNode)
        }
        return true
    }

    fun consumePendingDeepLink() {
        _uiState.update { it.copy(pendingDeepLinkConfig = null) }
    }

    fun showMessage(message: String) {
        showBanner(message)
    }

    fun clearBanner(id: Long? = null) {
        _uiState.update { state ->
            if (id == null || state.banner?.id == id) state.copy(banner = null) else state
        }
    }

    private fun showBanner(
        message: String,
        actionLabel: String? = null,
        undoTaskId: String? = null,
        undoStatus: String? = null,
    ) {
        val id = nextBannerId++
        _uiState.update {
            it.copy(
                banner = UiBanner(
                    id = id,
                    message = message,
                    actionLabel = actionLabel,
                    undoTaskId = undoTaskId,
                    undoStatus = undoStatus,
                ),
            )
        }
    }

    fun clearLastTestResult() {
        _uiState.update { it.copy(lastTestResult = null) }
    }

    fun testConnection(
        serverUrl: String,
        bearerToken: String,
        allowNonTailnet: Boolean = false,
    ) {
        val parsed = TailnetEndpointLogic.parseEndpointInput(
            TailnetNodeUpsertInput(
                host = serverUrl,
                token = bearerToken,
                allowNonTailnet = allowNonTailnet,
            ),
        )
        if (parsed is dev.conductor.mobile.model.TailnetParseResult.Error) {
            _uiState.update {
                it.copy(
                    isTestingConnection = false,
                    lastTestResult = ConnectionTestResult(
                        ok = false,
                        message = parsed.message,
                    ),
                )
            }
            return
        }
        val endpoint = (parsed as dev.conductor.mobile.model.TailnetParseResult.Ok).value
        val normalized = ConnectionConfig(
            serverUrl = TailnetEndpointLogic.buildBaseUrl(endpoint.scheme, endpoint.host, endpoint.port),
            bearerToken = endpoint.token,
        )
        viewModelScope.launch {
            _uiState.update { it.copy(isTestingConnection = true, lastTestResult = null) }
            val result = api.testConnection(normalized)
            _uiState.update {
                it.copy(
                    isTestingConnection = false,
                    lastTestResult = result,
                )
            }
        }
    }

    fun saveAndConnect(
        serverUrl: String,
        bearerToken: String,
        label: String = "",
        allowNonTailnet: Boolean = false,
    ) {
        val current = currentPersistedState()
        val parsedCheck = TailnetEndpointLogic.parseEndpointInput(
            TailnetNodeUpsertInput(
                label = label.takeIf { it.isNotBlank() },
                host = serverUrl,
                token = bearerToken,
                allowNonTailnet = allowNonTailnet,
            ),
        )
        if (parsedCheck is dev.conductor.mobile.model.TailnetParseResult.Error) {
            showBanner(parsedCheck.message)
            return
        }
        val parsedEndpoint = (parsedCheck as dev.conductor.mobile.model.TailnetParseResult.Ok).value
        val matchingExisting = current.nodes.firstOrNull {
            it.scheme == parsedEndpoint.scheme &&
                it.host.equals(parsedEndpoint.host, ignoreCase = true) &&
                it.port == parsedEndpoint.port
        }
        val result = upsertTailnetNode(
            input = TailnetNodeUpsertInput(
                id = matchingExisting?.id,
                label = label.takeIf { it.isNotBlank() } ?: matchingExisting?.label,
                scheme = parsedEndpoint.scheme,
                host = parsedEndpoint.host,
                port = parsedEndpoint.port,
                token = parsedEndpoint.token,
                allowNonTailnet = allowNonTailnet,
                tailscaleIp = parsedEndpoint.tailscaleIp ?: matchingExisting?.tailscaleIp,
                magicDnsName = parsedEndpoint.magicDnsName ?: matchingExisting?.magicDnsName,
                hostname = matchingExisting?.hostname,
                os = matchingExisting?.os,
            ),
            activateAfterSave = true,
        )
        if (!result.ok) {
            showBanner(result.error ?: "接続設定の保存に失敗しました")
        }
    }

    // --- Tailnet Multi-Node Management ---

    fun upsertTailnetNode(
        input: TailnetNodeUpsertInput,
        activateAfterSave: Boolean = false,
    ): TailnetNodeMutationResult {
        val current = currentPersistedState()
        val validation = TailnetNodeRegistryLogic.upsertNode(
            currentState = current,
            input = input,
            activateAfterSave = activateAfterSave,
        )
        if (!validation.ok || validation.node == null) {
            return validation
        }
        val isEditing = !input.id.isNullOrBlank()

        viewModelScope.launch {
            var prevActiveId: String? = null
            val committed = store.mutateTailnetState { persisted ->
                prevActiveId = persisted.activeNodeId
                val mutation = TailnetNodeRegistryLogic.upsertNode(
                    currentState = persisted,
                    input = input,
                    activateAfterSave = activateAfterSave,
                )
                (if (mutation.ok) mutation.state else persisted) to mutation
            }
            val savedNode = committed.node ?: return@launch
            val wasAlreadyActiveSameEndpoint =
                activateAfterSave && prevActiveId == savedNode.id && !committed.endpointChanged
            _uiState.update { it.copy(lastTestResult = null) }
            val feedback = when {
                activateAfterSave && isEditing -> "${savedNode.label} を更新して接続しました"
                activateAfterSave -> "${savedNode.label} を保存して接続しました"
                isEditing -> "${savedNode.label} を更新しました"
                else -> "${savedNode.label} を追加しました"
            }
            showBanner(feedback)
            if (wasAlreadyActiveSameEndpoint) {
                startRealtimeSync(savedNode.toConnectionConfig())
            }
            checkTailnetNodeHealth(savedNode.id, silent = true, nodeOverride = savedNode)
        }
        return validation
    }

    fun selectTailnetNode(nodeId: String) {
        val cleanId = nodeId.trim()
        if (_uiState.value.activeNodeId == cleanId && _uiState.value.config.isConfigured) {
            reconnect()
            return
        }
        _uiState.update { it.copy(switchingNodeId = cleanId) }
        viewModelScope.launch {
            val result = store.mutateTailnetState { persisted ->
                val mutation = TailnetNodeRegistryLogic.selectNode(persisted, cleanId)
                (if (mutation.ok) mutation.state else persisted) to mutation
            }
            val target = result.node
            if (!result.ok || target == null) {
                _uiState.update { it.copy(switchingNodeId = null) }
                showBanner(result.error ?: "接続先端末の切替に失敗しました")
                return@launch
            }
            showBanner("${target.label} に接続を切り替えました")
            checkTailnetNodeHealth(target.id, silent = true, nodeOverride = target)
        }
    }

    fun removeTailnetNode(nodeId: String) {
        val cleanId = nodeId.trim()
        viewModelScope.launch {
            var wasActive = false
            val result = store.mutateTailnetState { persisted ->
                wasActive = persisted.activeNodeId == cleanId
                val mutation = TailnetNodeRegistryLogic.removeNode(persisted, cleanId)
                (if (mutation.ok) mutation.state else persisted) to mutation
            }
            val removed = result.node
            if (!result.ok || removed == null) {
                showBanner(result.error ?: "端末の削除に失敗しました")
                return@launch
            }
            val fallbackNode = result.state.activeNode
            val msg = when {
                wasActive && fallbackNode != null ->
                    "${removed.label} を削除し、${fallbackNode.label} に切り替えました"
                else ->
                    "${removed.label} を削除しました"
            }
            showBanner(msg)
        }
    }

    fun checkTailnetNodeHealth(
        nodeId: String,
        silent: Boolean = false,
        nodeOverride: TailnetNode? = null,
    ) {
        val cleanId = nodeId.trim()
        val target = nodeOverride ?: _uiState.value.tailnetNodes.firstOrNull { it.id == cleanId } ?: return
        _uiState.update { state ->
            val currentHealth = state.healthFor(cleanId)
            state.copy(
                nodeHealthById = state.nodeHealthById + (
                    cleanId to currentHealth.copy(
                        state = TailnetNodeHealthState.CHECKING,
                        error = null,
                    )
                ),
            )
        }
        viewModelScope.launch {
            val health = api.checkNodeHealth(target)
            applyNodeHealthResult(cleanId, health)
            if (!silent) {
                val summary = when (health.state) {
                    TailnetNodeHealthState.ONLINE -> {
                        val ms = health.latencyMs?.let { " (${it}ms)" }.orEmpty()
                        "${target.label}: オンライン$ms"
                    }
                    TailnetNodeHealthState.AUTH_ERROR ->
                        "${target.label}: 認証エラー（トークンを確認してください）"
                    else ->
                        "${target.label}: ${health.error ?: "オフライン"}"
                }
                showBanner(summary)
            }
        }
    }

    fun checkAllTailnetNodesHealth(silent: Boolean = false) {
        val nodes = _uiState.value.tailnetNodes
        if (nodes.isEmpty()) return
        if (healthCheckAllJob?.isActive == true) return
        healthCheckAllJob = viewModelScope.launch {
            _uiState.update { state ->
                val marking = nodes.associate { node ->
                    node.id to state.healthFor(node.id).copy(
                        state = TailnetNodeHealthState.CHECKING,
                        error = null,
                    )
                }
                state.copy(
                    isCheckingAllNodes = true,
                    nodeHealthById = state.nodeHealthById + marking,
                )
            }
            try {
                val semaphore = Semaphore(permits = 4)
                val results = coroutineScope {
                    nodes.map { node ->
                        async {
                            semaphore.withPermit {
                                val health = api.checkNodeHealth(node)
                                applyNodeHealthResult(node.id, health)
                                node.id to health
                            }
                        }
                    }.awaitAll()
                }
                if (!silent) {
                    val onlineCount = results.count { it.second.state == TailnetNodeHealthState.ONLINE }
                    showBanner("疎通確認完了: $onlineCount/${results.size} 台オンライン")
                }
            } finally {
                _uiState.update { it.copy(isCheckingAllNodes = false) }
            }
        }
    }

    private suspend fun applyNodeHealthResult(nodeId: String, health: TailnetNodeHealth) {
        _uiState.update { state ->
            if (state.tailnetNodes.none { it.id == nodeId }) return@update state
            state.copy(
                nodeHealthById = state.nodeHealthById + (nodeId to health),
            )
        }
        store.mutateTailnetState { persisted ->
            val idx = persisted.nodes.indexOfFirst { it.id == nodeId }
            if (idx < 0) {
                persisted to false
            } else {
                val (enriched, metaChanged) = TailnetNodeRegistryLogic.mergeHealthMetadata(
                    node = persisted.nodes[idx],
                    health = health,
                )
                if (!metaChanged) {
                    persisted to false
                } else {
                    val nextNodes = persisted.nodes.mapIndexed { i, n -> if (i == idx) enriched else n }
                    persisted.copy(nodes = nextNodes) to true
                }
            }
        }
    }

    fun reconnect() {
        val cfg = _uiState.value.config
        if (!cfg.isConfigured) return
        startRealtimeSync(cfg)
        if (terminalAutoConnectActive) {
            startTerminalConnection(cfg)
        }
        val activeId = _uiState.value.activeNodeId
        if (activeId != null) {
            checkTailnetNodeHealth(activeId, silent = true)
        }
        showBanner("再接続しています...")
    }

    fun onAppForegrounded() {
        resumePendingApkInstallIfPermitted()
        val cfg = _uiState.value.config
        if (!cfg.isConfigured) return
        val transport = _uiState.value.transportState
        val staleMs = System.currentTimeMillis() - lastSnapshotReceivedAtMs
        if (transport != StreamTransportState.CONNECTED_SSE || staleMs > 5_000L) {
            viewModelScope.launch {
                api.fetchSnapshot(cfg).onSuccess { snap ->
                    applyIncomingSnapshot(snap, fromSse = false, expectedConfig = cfg)
                }
            }
            if (transport != StreamTransportState.CONNECTED_SSE) {
                nudgeRealtimeSync(cfg)
            }
        }
        if (terminalAutoConnectActive) {
            val termState = _terminalUiState.value.connectionState
            if (termState != TerminalConnectionState.CONNECTED &&
                termState != TerminalConnectionState.EXITED
            ) {
                nudgeTerminalConnection(cfg)
            }
        }
    }

    fun disconnect() {
        resetSessionStateForTargetSwitch(keepTerminalAutoConnect = false)
        viewModelScope.launch {
            val nextState = store.mutateTailnetState { persisted ->
                val disconnected = TailnetNodeRegistryLogic.disconnectActive(persisted)
                disconnected to disconnected
            }
            _uiState.update {
                it.copy(
                    activeNodeId = null,
                    config = ConnectionConfig(),
                    transportState = StreamTransportState.DISCONNECTED,
                    transportDetail = "切断済み",
                )
            }
            val msg = if (nextState.nodes.isNotEmpty()) {
                "接続を解除しました（登録済み端末は保持されています）"
            } else {
                "接続を解除しました"
            }
            showBanner(msg)
        }
    }

    fun selectBrowserTab(tabId: String) {
        val cleanId = tabId.trim()
        if (cleanId.isEmpty()) return
        _uiState.update { state ->
            state.copy(
                browserPreview = state.browserPreview.copy(
                    selectedTabId = cleanId,
                    userPinnedTab = true,
                    customPreviewUrl = null,
                    customPreviewTitle = null,
                    navigationNonce = state.browserPreview.navigationNonce + 1L,
                ),
            )
        }
    }

    fun openInAppPreview(rawUrl: String, title: String? = null) {
        val normalized = BrowserPreviewLogic.normalizeUserInputUrl(rawUrl)
        if (normalized.isBlank()) return
        _uiState.update { state ->
            val matchingTab = state.snapshot?.browserTabs?.firstOrNull {
                it.url.trim().equals(normalized, ignoreCase = true)
            }
            if (matchingTab != null) {
                state.copy(
                    browserPreview = state.browserPreview.copy(
                        selectedTabId = matchingTab.id,
                        userPinnedTab = true,
                        customPreviewUrl = null,
                        customPreviewTitle = null,
                        navigationNonce = state.browserPreview.navigationNonce + 1L,
                    ),
                )
            } else {
                state.copy(
                    browserPreview = state.browserPreview.copy(
                        customPreviewUrl = normalized,
                        customPreviewTitle = title?.trim()?.takeIf { it.isNotEmpty() },
                        userPinnedTab = true,
                        navigationNonce = state.browserPreview.navigationNonce + 1L,
                    ),
                )
            }
        }
    }

    fun clearCustomPreview() {
        _uiState.update { state ->
            state.copy(
                browserPreview = state.browserPreview.copy(
                    customPreviewUrl = null,
                    customPreviewTitle = null,
                    userPinnedTab = false,
                    navigationNonce = state.browserPreview.navigationNonce + 1L,
                ),
            )
        }
    }

    private fun stopRealtimeSync() {
        streamJob?.cancel()
        streamJob = null
        streamingSyncJob?.cancel()
        streamingSyncJob = null
        activeSyncConfig = null
    }

    private fun nudgeRealtimeSync(config: ConnectionConfig) {
        if (streamJob?.isActive == true && activeSyncConfig == config) {
            reconnectSignal.tryEmit(Unit)
        } else {
            startRealtimeSync(config)
        }
    }

    private fun applyIncomingSnapshot(
        snap: AppSnapshot,
        fromSse: Boolean,
        expectedConfig: ConnectionConfig? = null,
    ) {
        if (expectedConfig != null && activeSyncConfig != expectedConfig) {
            return
        }
        var accepted = false
        var previousSnapshot: AppSnapshot? = null
        var openTaskId: String? = null
        var openTaskDetail: TaskDetailResponse? = null
        _uiState.update { state ->
            if (expectedConfig != null && state.config != expectedConfig) {
                return@update state
            }
            if (!SnapshotSyncGuard.shouldAccept(state.snapshot, snap, fromSse)) {
                return@update state
            }
            accepted = true
            previousSnapshot = state.snapshot
            openTaskId = state.selectedTaskId
            openTaskDetail = state.selectedTaskDetail
            val activeId = state.activeNodeId
            val updatedHealthMap = if (activeId != null) {
                val existingHealth = state.healthFor(activeId)
                if (existingHealth.state != TailnetNodeHealthState.ONLINE) {
                    state.nodeHealthById + (
                        activeId to existingHealth.copy(
                            state = TailnetNodeHealthState.ONLINE,
                            authenticated = true,
                            error = null,
                        )
                    )
                } else {
                    state.nodeHealthById
                }
            } else {
                state.nodeHealthById
            }
            state.copy(
                snapshot = snap,
                pendingOutbox = ChatOutboxLogic.reconcileWithSnapshot(state.pendingOutbox, snap),
                nodeHealthById = updatedHealthMap,
                transportState = if (fromSse) StreamTransportState.CONNECTED_SSE else state.transportState,
                transportDetail = if (fromSse) "SSE リアルタイム接続中" else state.transportDetail,
            )
        }
        if (!accepted) return
        lastSnapshotReceivedAtMs = System.currentTimeMillis()
        val hasActiveWork = snap.activeResponderCount > 0 ||
            snap.messages.any { it.isStreaming } ||
            snap.tasks.any { it.status == TaskStatusActions.STATUS_RUNNING }
        if (hasActiveWork) {
            val cfg = activeSyncConfig ?: _uiState.value.config
            if (cfg.isConfigured) {
                ensureStreamingSync(cfg)
            }
        } else {
            streamingSyncJob?.cancel()
            streamingSyncJob = null
        }

        // Keep the open Task Detail bottom sheet in sync with live activity/output/status updates
        val activeTaskId = openTaskId
        if (activeTaskId != null) {
            val prevTask = previousSnapshot?.tasks?.find { it.id == activeTaskId }
            val nextTask = snap.tasks.find { it.id == activeTaskId }
            val refreshPlan = TaskDetailSync.resolveDetailRefreshPlan(
                previousSnapshotTask = prevTask,
                incomingSnapshotTask = nextTask,
                currentDetailTask = openTaskDetail?.task,
            )
            when (refreshPlan) {
                TaskDetailRefreshPlan.FULL_WITH_GIT -> {
                    taskDetailRefreshJob?.cancel()
                    refreshTaskDetail(activeTaskId, skipGit = false, silent = true)
                }

                TaskDetailRefreshPlan.ACTIVITIES_ONLY -> {
                    scheduleTaskDetailRefresh(activeTaskId, skipGit = true)
                }

                TaskDetailRefreshPlan.NONE -> Unit
            }
        }
    }

    /**
     * Safety net while an assistant response or background worker task is actively running:
     * if SSE stalls or is temporarily reconnecting, poll /api/snapshot so progress and outputs appear promptly.
     */
    private fun ensureStreamingSync(config: ConnectionConfig) {
        if (streamingSyncJob?.isActive == true) return
        streamingSyncJob = viewModelScope.launch {
            while (isActive && activeSyncConfig == config) {
                delay(1_500L)
                if (activeSyncConfig != config) break
                val current = _uiState.value.snapshot
                val stillActive = current == null ||
                    current.activeResponderCount > 0 ||
                    current.messages.any { it.isStreaming } ||
                    current.tasks.any { it.status == TaskStatusActions.STATUS_RUNNING }
                if (!stillActive) break

                val sinceLastMs = System.currentTimeMillis() - lastSnapshotReceivedAtMs
                val sseConnected = _uiState.value.transportState == StreamTransportState.CONNECTED_SSE
                if (!sseConnected || sinceLastMs >= 2_500L) {
                    api.fetchSnapshot(config).onSuccess { snap ->
                        applyIncomingSnapshot(snap, fromSse = false, expectedConfig = config)
                    }
                }
            }
            streamingSyncJob = null
        }
    }

    private fun startRealtimeSync(config: ConnectionConfig) {
        stopRealtimeSync()
        activeSyncConfig = config
        streamJob = viewModelScope.launch {
            var backoffMs = 1_000L
            while (isActive && activeSyncConfig == config) {
                _uiState.update {
                    it.copy(
                        transportState = StreamTransportState.CONNECTING,
                        transportDetail = "接続中...",
                    )
                }

                var unauthorized = false
                var receivedSnapshotInSession = false
                // Server immediately pushes the initial snapshot on SSE connect,
                // avoiding a duplicate full /api/snapshot transfer before opening SSE.
                api.openSnapshotSse(config).collect { event ->
                    if (activeSyncConfig != config) return@collect
                    when (event) {
                        is SseEvent.Opened -> {
                            backoffMs = 1_000L
                            _uiState.update {
                                it.copy(
                                    transportState = StreamTransportState.CONNECTED_SSE,
                                    transportDetail = "SSE リアルタイム接続中",
                                )
                            }
                        }

                        is SseEvent.SnapshotReceived -> {
                            backoffMs = 1_000L
                            receivedSnapshotInSession = true
                            applyIncomingSnapshot(event.snapshot, fromSse = true, expectedConfig = config)
                        }

                        is SseEvent.Disconnected -> {
                            unauthorized = event.unauthorized
                            _uiState.update { state ->
                                val activeId = state.activeNodeId
                                val nextHealthMap = if (unauthorized && activeId != null) {
                                    state.nodeHealthById + (
                                        activeId to state.healthFor(activeId).copy(
                                            state = TailnetNodeHealthState.AUTH_ERROR,
                                            authenticated = false,
                                            error = event.reason,
                                        )
                                    )
                                } else {
                                    state.nodeHealthById
                                }
                                state.copy(
                                    nodeHealthById = nextHealthMap,
                                    transportState = if (unauthorized) {
                                        StreamTransportState.ERROR
                                    } else {
                                        StreamTransportState.CONNECTED_POLLING
                                    },
                                    transportDetail = event.reason,
                                )
                            }
                        }
                    }
                }

                if (activeSyncConfig != config) break

                if (unauthorized) {
                    // Do not spin-retry on invalid Bearer token
                    break
                }

                // Fallback poll once before retrying SSE
                api.fetchSnapshot(config)
                    .onSuccess { snap ->
                        if (activeSyncConfig != config) return@onSuccess
                        applyIncomingSnapshot(snap, fromSse = false, expectedConfig = config)
                        _uiState.update {
                            it.copy(
                                transportState = StreamTransportState.CONNECTED_POLLING,
                                transportDetail = "ポーリング同期中（SSE 再接続待機）",
                            )
                        }
                    }
                    .onFailure { err ->
                        if (activeSyncConfig != config) return@onFailure
                        _uiState.update {
                            it.copy(
                                transportState = StreamTransportState.ERROR,
                                transportDetail = err.message ?: "再接続中...",
                            )
                        }
                    }

                val waitMs = if (receivedSnapshotInSession) 1_000L else backoffMs
                withTimeoutOrNull(waitMs) {
                    reconnectSignal.first()
                }
                backoffMs = (backoffMs * 2).coerceAtMost(8_000L)
            }
        }
    }

    // --- Chat Composer & Actions ---

    fun updateComposerText(text: String) {
        _uiState.update { it.copy(composerText = text) }
    }

    fun addMention(target: ExplicitMentionTarget) {
        _uiState.update { state ->
            val updated = MentionAutocomplete.addExplicitMentionTarget(state.selectedMentions, target)
            if (updated === state.selectedMentions) state else state.copy(selectedMentions = updated)
        }
    }

    fun removeMention(target: ExplicitMentionTarget) {
        _uiState.update { state ->
            state.copy(
                selectedMentions = MentionAutocomplete.removeExplicitMentionTarget(
                    state.selectedMentions,
                    target,
                ),
            )
        }
    }

    fun addImageUris(uris: List<Uri>) {
        if (uris.isEmpty()) return
        val existingCount = _uiState.value.pendingAttachments.size
        val remaining = ImageAttachmentLogic.MAX_ATTACHMENTS - existingCount
        if (remaining <= 0) {
            showBanner("画像は最大 ${ImageAttachmentLogic.MAX_ATTACHMENTS} 枚まで添付できます")
            return
        }
        val toProcess = uris.take(remaining)
        val truncated = uris.size > remaining

        viewModelScope.launch {
            _uiState.update { it.copy(isProcessingImages = true) }
            val added = mutableListOf<PendingImageAttachment>()
            var failureCount = 0
            toProcess.forEachIndexed { idx, uri ->
                val result = imageProcessor.processUri(
                    uri = uri,
                    fallbackIndex = existingCount + idx + 1,
                )
                result
                    .onSuccess { attachment ->
                        attachmentImageCache.put(attachment.id, attachment.previewBytes)
                        added.add(attachment)
                    }
                    .onFailure { err ->
                        Log.w("ConductorImage", "Failed to process image URI: $uri", err)
                        failureCount += 1
                    }
            }
            val bannerText = when {
                failureCount > 0 && added.isEmpty() -> "画像の読み込みに失敗しました"
                failureCount > 0 -> "${added.size}枚の画像を添付しました（${failureCount}枚は読み込み失敗）"
                truncated -> "画像は最大 ${ImageAttachmentLogic.MAX_ATTACHMENTS} 枚まで添付できます（先頭${added.size}枚を追加）"
                else -> null
            }
            _uiState.update { state ->
                state.copy(
                    pendingAttachments = state.pendingAttachments + added,
                    isProcessingImages = false,
                )
            }
            if (bannerText != null) {
                showBanner(bannerText)
            }
        }
    }

    fun removePendingAttachment(attachmentId: String) {
        _uiState.update { state ->
            state.copy(
                pendingAttachments = state.pendingAttachments.filterNot { it.id == attachmentId },
            )
        }
    }

    fun getCachedAttachmentImageBytes(attachmentId: String): ByteArray? =
        attachmentImageCache.get(attachmentId)

    suspend fun loadAttachmentImageBytes(attachmentId: String): ByteArray? {
        if (attachmentId.isBlank()) return null
        attachmentImageCache.get(attachmentId)?.let { return it }
        val cfg = _uiState.value.config
        if (!cfg.isConfigured) return null
        return api.fetchAttachmentImage(cfg, attachmentId)
            .onSuccess { bytes ->
                attachmentImageCache.put(attachmentId, bytes)
            }
            .getOrNull()
    }

    fun sendChatMessage() {
        var createdEntry: OptimisticChatMessage? = null
        var targetConfig: ConnectionConfig? = null
        _uiState.update { state ->
            val text = state.composerText.trim()
            val pendingImages = state.pendingAttachments
            if ((text.isBlank() && pendingImages.isEmpty()) ||
                !state.config.isConfigured ||
                state.isProcessingImages
            ) {
                return@update state
            }
            val mentions = state.selectedMentions
            val snap = state.snapshot
            val expectedSessionId = snap?.activeChatSessionId?.trim()?.takeIf { it.isNotEmpty() }
            val clientMessageId = ChatOutboxLogic.generateClientMessageId()
            pendingImages.forEach { att ->
                attachmentImageCache.put(att.id, att.previewBytes)
            }
            val entry = OptimisticChatMessage(
                clientMessageId = clientMessageId,
                chatSessionId = expectedSessionId,
                text = text,
                explicitMentions = mentions,
                resolvedMentions = ChatOutboxLogic.resolveDisplayMentions(
                    explicitMentions = mentions,
                    projects = snap?.projects.orEmpty(),
                    tasks = snap?.tasks.orEmpty(),
                ),
                pendingAttachments = pendingImages,
                status = OptimisticSendStatus.SENDING,
            )
            createdEntry = entry
            targetConfig = state.config
            state.copy(
                composerText = "",
                selectedMentions = emptyList(),
                pendingAttachments = emptyList(),
                pendingOutbox = ChatOutboxLogic.enqueue(state.pendingOutbox, entry),
            )
        }
        val entry = createdEntry ?: return
        val cfg = targetConfig ?: return
        dispatchOutboxMessage(cfg, entry)
    }

    fun retryPendingMessage(clientMessageId: String) {
        var retryEntry: OptimisticChatMessage? = null
        var targetConfig: ConnectionConfig? = null
        _uiState.update { state ->
            if (!state.config.isConfigured) return@update state
            val transition = ChatOutboxLogic.markRetrying(
                outbox = state.pendingOutbox,
                clientMessageId = clientMessageId,
                fallbackSessionId = state.snapshot?.activeChatSessionId,
            )
            val target = transition.target ?: return@update state
            retryEntry = target
            targetConfig = state.config
            state.copy(pendingOutbox = transition.updatedOutbox)
        }
        val entry = retryEntry ?: return
        val cfg = targetConfig ?: return
        clearBanner()
        dispatchOutboxMessage(cfg, entry)
    }

    fun discardPendingMessage(clientMessageId: String) {
        _uiState.update { state ->
            state.copy(pendingOutbox = ChatOutboxLogic.remove(state.pendingOutbox, clientMessageId))
        }
    }

    private fun dispatchOutboxMessage(cfg: ConnectionConfig, entry: OptimisticChatMessage) {
        val chatAttachments = entry.pendingAttachments.map { att ->
            attachmentImageCache.put(att.id, att.previewBytes)
            att.toChatAttachment()
        }
        viewModelScope.launch {
            api.sendMessage(
                config = cfg,
                text = entry.text,
                mentions = entry.explicitMentions,
                attachments = chatAttachments,
                chatSessionId = entry.chatSessionId,
                clientMessageId = entry.clientMessageId,
            )
                .onSuccess { res ->
                    if (_uiState.value.config != cfg) return@onSuccess
                    clearBanner()
                    _uiState.update { state ->
                        state.copy(
                            pendingOutbox = ChatOutboxLogic.remove(
                                state.pendingOutbox,
                                entry.clientMessageId,
                            ),
                        )
                    }
                    if (res.snapshot != null) {
                        applyIncomingSnapshot(res.snapshot, fromSse = false, expectedConfig = cfg)
                    } else {
                        api.fetchSnapshot(cfg).onSuccess { snap ->
                            applyIncomingSnapshot(snap, fromSse = false, expectedConfig = cfg)
                        }
                    }
                    ensureStreamingSync(cfg)
                    if (_uiState.value.transportState != StreamTransportState.CONNECTED_SSE) {
                        nudgeRealtimeSync(cfg)
                    }
                }
                .onFailure { err ->
                    if (_uiState.value.config != cfg) return@onFailure
                    var syncedSessionId: String? = null
                    var isSessionConflict = false
                    if (err is ApiHttpException) {
                        val serverSnap = err.response?.snapshot
                        val reason = err.response?.reason
                        isSessionConflict = reason == "session_not_found" || reason == "session_mismatch"
                        if (serverSnap != null) {
                            applyIncomingSnapshot(serverSnap, fromSse = false, expectedConfig = cfg)
                            syncedSessionId = serverSnap.activeChatSessionId
                        } else if (isSessionConflict) {
                            api.fetchSnapshot(cfg).onSuccess { snap ->
                                applyIncomingSnapshot(snap, fromSse = false, expectedConfig = cfg)
                                syncedSessionId = snap.activeChatSessionId
                            }
                        }
                    }
                    // If SSE or the synced snapshot already confirmed delivery of this clientMessageId,
                    // do not re-mark it as failed.
                    val stillPending = _uiState.value.pendingOutbox.any {
                        it.clientMessageId == entry.clientMessageId
                    }
                    if (!stillPending) return@onFailure

                    val failureDetail = formatChatSendFailureMessage(err, isSessionConflict)
                    _uiState.update { state ->
                        state.copy(
                            pendingOutbox = ChatOutboxLogic.markFailed(
                                outbox = state.pendingOutbox,
                                clientMessageId = entry.clientMessageId,
                                errorMessage = failureDetail,
                                updatedSessionId = if (isSessionConflict) {
                                    syncedSessionId ?: state.snapshot?.activeChatSessionId
                                } else {
                                    null
                                },
                            ),
                        )
                    }
                    if (isSessionConflict) {
                        showBanner("チャットセッションが更新されました。失敗したメッセージの「再試行」から再送信できます。")
                        if (_uiState.value.transportState != StreamTransportState.CONNECTED_SSE) {
                            nudgeRealtimeSync(cfg)
                        }
                    } else {
                        showBanner("送信失敗: $failureDetail")
                    }
                }
        }
    }

    private fun formatChatSendFailureMessage(err: Throwable, isSessionConflict: Boolean): String {
        if (isSessionConflict) {
            return "セッション切替のため再試行してください"
        }
        val raw = err.message?.trim().orEmpty()
        return when {
            err is java.net.SocketTimeoutException || raw.contains("timeout", ignoreCase = true) ->
                "通信がタイムアウトしました"
            err is java.net.UnknownHostException ||
                err is java.net.ConnectException ||
                err is java.net.NoRouteToHostException ->
                "ネットワークに接続できません"
            raw.isNotEmpty() -> raw
            else -> "ネットワークエラー"
        }
    }

    fun stopChat(messageId: String? = null) {
        val cfg = _uiState.value.config
        if (!cfg.isConfigured) return
        viewModelScope.launch {
            api.stopChat(cfg, messageId)
                .onSuccess { res ->
                    res.snapshot?.let { applyIncomingSnapshot(it, fromSse = false) }
                }
                .onFailure { err ->
                    showBanner("停止エラー: ${err.message}")
                }
        }
    }

    fun startNewChat() {
        val cfg = _uiState.value.config
        if (!cfg.isConfigured) return
        viewModelScope.launch {
            api.newChat(cfg)
                .onSuccess { res ->
                    res.snapshot?.let { applyIncomingSnapshot(it, fromSse = false) }
                    _uiState.update {
                        it.copy(
                            selectedMentions = emptyList(),
                            pendingAttachments = emptyList(),
                        )
                    }
                    showBanner("新しいチャットを開始しました")
                }
                .onFailure { err ->
                    showBanner("新規チャット作成エラー: ${err.message}")
                }
        }
    }

    fun selectChatSession(sessionId: String) {
        val cfg = _uiState.value.config
        val cleanId = sessionId.trim()
        if (!cfg.isConfigured || cleanId.isEmpty()) return
        viewModelScope.launch {
            api.selectChatSession(cfg, cleanId)
                .onSuccess { res ->
                    if (res.snapshot != null) {
                        applyIncomingSnapshot(res.snapshot, fromSse = false)
                    } else {
                        api.fetchSnapshot(cfg).onSuccess { snap ->
                            applyIncomingSnapshot(snap, fromSse = false)
                        }
                    }
                }
                .onFailure { err ->
                    if (err is ApiHttpException) {
                        val serverSnap = err.response?.snapshot
                        if (serverSnap != null) {
                            applyIncomingSnapshot(serverSnap, fromSse = false)
                        } else {
                            api.fetchSnapshot(cfg).onSuccess { snap ->
                                applyIncomingSnapshot(snap, fromSse = false)
                            }
                        }
                        if (err.response?.reason == "session_not_found") {
                            showBanner("選択したチャットセッションは既に存在しないため、最新セッションに同期しました")
                        } else {
                            showBanner("セッション切替エラー: ${err.message}")
                        }
                    } else {
                        showBanner("セッション切替エラー: ${err.message}")
                    }
                }
        }
    }

    // --- Task Actions ---

    fun openTaskDetail(taskId: String) {
        stopOpenTaskDetailSync()
        _uiState.update {
            it.copy(
                selectedTaskId = taskId,
                selectedTaskDetail = null,
                isLoadingTaskDetail = true,
                taskDetailError = null,
            )
        }
        refreshTaskDetail(taskId, skipGit = false, silent = false)
        startOpenTaskDetailPolling(taskId)
    }

    fun closeTaskDetail() {
        stopOpenTaskDetailSync()
        _uiState.update {
            it.copy(
                selectedTaskId = null,
                selectedTaskDetail = null,
                isLoadingTaskDetail = false,
                taskDetailError = null,
            )
        }
    }

    fun refreshSelectedTaskDetail() {
        val taskId = _uiState.value.selectedTaskId ?: return
        _uiState.update { it.copy(isLoadingTaskDetail = true) }
        refreshTaskDetail(taskId, skipGit = false, silent = false)
    }

    fun clearTaskDetailError() {
        _uiState.update { it.copy(taskDetailError = null) }
    }

    private fun stopOpenTaskDetailSync() {
        taskDetailRefreshJob?.cancel()
        taskDetailRefreshJob = null
        openTaskDetailPollJob?.cancel()
        openTaskDetailPollJob = null
    }

    private fun scheduleTaskDetailRefresh(taskId: String, skipGit: Boolean) {
        if (taskDetailRefreshJob?.isActive == true) return
        taskDetailRefreshJob = viewModelScope.launch {
            delay(700L)
            if (_uiState.value.selectedTaskId == taskId) {
                refreshTaskDetail(taskId, skipGit = skipGit, silent = true)
            }
            taskDetailRefreshJob = null
        }
    }

    private fun startOpenTaskDetailPolling(taskId: String) {
        openTaskDetailPollJob?.cancel()
        openTaskDetailPollJob = viewModelScope.launch {
            while (isActive) {
                delay(2_500L)
                val state = _uiState.value
                if (state.selectedTaskId != taskId) break
                val merged = TaskDetailSync.mergeLiveTask(
                    snapshotTask = state.snapshot?.tasks?.find { it.id == taskId },
                    detailTask = state.selectedTaskDetail?.task,
                )
                if (merged?.status == TaskStatusActions.STATUS_RUNNING) {
                    val sinceFetch = System.currentTimeMillis() - lastTaskDetailFetchedAtMs
                    if (sinceFetch >= 2_200L) {
                        refreshTaskDetail(taskId, skipGit = true, silent = true)
                    }
                }
            }
            openTaskDetailPollJob = null
        }
    }

    fun refreshTaskDetail(
        taskId: String,
        skipGit: Boolean = false,
        silent: Boolean = false,
    ) {
        val cfg = _uiState.value.config
        if (!cfg.isConfigured) return
        if (!silent && _uiState.value.selectedTaskId == taskId) {
            _uiState.update { it.copy(isLoadingTaskDetail = true) }
        }
        viewModelScope.launch {
            api.getTaskDetail(cfg, taskId, skipGit = skipGit)
                .onSuccess { detail ->
                    lastTaskDetailFetchedAtMs = System.currentTimeMillis()
                    if (_uiState.value.selectedTaskId == taskId) {
                        _uiState.update { current ->
                            val mergedDetail = TaskDetailSync.mergeDetailResponse(
                                previous = current.selectedTaskDetail,
                                incoming = detail,
                                skipGit = skipGit,
                            )
                            current.copy(selectedTaskDetail = mergedDetail, isLoadingTaskDetail = false)
                        }
                    }
                }
                .onFailure {
                    if (_uiState.value.selectedTaskId == taskId) {
                        _uiState.update { it.copy(isLoadingTaskDetail = false) }
                    }
                }
        }
    }

    fun updateTaskStatus(
        taskId: String,
        nextStatus: String,
        isUndo: Boolean = false,
        force: Boolean = false,
    ) {
        val state = _uiState.value
        val cfg = state.config
        if (!cfg.isConfigured || taskId in state.updatingTaskIds || taskId in state.landingTaskIds) {
            return
        }
        val currentTask = state.snapshot?.tasks?.find { it.id == taskId }
            ?: state.selectedTaskDetail?.task?.takeIf { it.id == taskId }
        if (nextStatus == TaskStatusActions.STATUS_DONE && currentTask != null) {
            val blockedReason = if (force) {
                if (currentTask.status == TaskStatusActions.STATUS_RUNNING) {
                    TaskStatusActions.RUNNING_DONE_BLOCKED_REASON
                } else {
                    null
                }
            } else {
                TaskStatusActions.getMarkDoneBlockedReason(currentTask)
            }
            if (blockedReason != null) {
                _uiState.update { current ->
                    if (current.selectedTaskId == taskId) {
                        current.copy(taskDetailError = blockedReason)
                    } else {
                        current
                    }
                }
                showBanner(blockedReason)
                return
            }
        }
        val previousStatus = currentTask?.status

        viewModelScope.launch {
            _uiState.update { current ->
                current.copy(
                    updatingTaskIds = current.updatingTaskIds + taskId,
                    taskDetailError = if (current.selectedTaskId == taskId) null else current.taskDetailError,
                )
            }
            try {
                api.updateTaskStatus(cfg, taskId, nextStatus, force = force)
                    .onSuccess { res ->
                        if (!res.ok) {
                            val errorMessage = res.error ?: res.message ?: "ステータス更新に失敗しました"
                            _uiState.update { current ->
                                if (current.selectedTaskId == taskId) {
                                    current.copy(taskDetailError = errorMessage)
                                } else {
                                    current
                                }
                            }
                            showBanner(errorMessage)
                            return@onSuccess
                        }
                        val updatedTask = res.task
                        var shouldRefreshDetail = false
                        _uiState.update { current ->
                            val outcome = TaskStatusActions.applyStatusUpdateSuccess(
                                snapshot = current.snapshot,
                                selectedTaskId = current.selectedTaskId,
                                selectedTaskDetail = current.selectedTaskDetail,
                                isLoadingTaskDetail = current.isLoadingTaskDetail,
                                taskId = taskId,
                                nextStatus = nextStatus,
                                updatedTask = updatedTask,
                                isUndo = isUndo,
                            )
                            shouldRefreshDetail = outcome.shouldRefreshDetail
                            current.copy(
                                snapshot = outcome.snapshot,
                                selectedTaskId = outcome.selectedTaskId,
                                selectedTaskDetail = outcome.selectedTaskDetail,
                                isLoadingTaskDetail = outcome.isLoadingTaskDetail,
                                taskDetailError = if (outcome.shouldCloseDetail || current.selectedTaskId == taskId) {
                                    null
                                } else {
                                    current.taskDetailError
                                },
                            )
                        }
                        val feedback = TaskStatusActions.formatStatusFeedback(
                            task = updatedTask ?: currentTask,
                            nextStatus = nextStatus,
                            isUndo = isUndo,
                        )
                        if (!isUndo &&
                            nextStatus == TaskStatusActions.STATUS_DONE &&
                            previousStatus != null &&
                            previousStatus != TaskStatusActions.STATUS_DONE
                        ) {
                            showBanner(
                                message = feedback,
                                actionLabel = "元に戻す",
                                undoTaskId = taskId,
                                undoStatus = previousStatus,
                            )
                        } else {
                            showBanner(feedback)
                        }
                        if (shouldRefreshDetail) {
                            refreshTaskDetail(taskId)
                        }
                        if (_uiState.value.transportState != StreamTransportState.CONNECTED_SSE) {
                            api.fetchSnapshot(cfg).onSuccess { snap ->
                                applyIncomingSnapshot(snap, fromSse = false)
                            }
                        }
                    }
                    .onFailure { err ->
                        val errorMessage = err.message ?: "ステータス更新に失敗しました"
                        _uiState.update { current ->
                            if (current.selectedTaskId == taskId) {
                                current.copy(taskDetailError = errorMessage)
                            } else {
                                current
                            }
                        }
                        showBanner(errorMessage)
                    }
            } finally {
                _uiState.update { it.copy(updatingTaskIds = it.updatingTaskIds - taskId) }
            }
        }
    }

    fun stopTask(taskId: String) {
        val state = _uiState.value
        val cfg = state.config
        if (!cfg.isConfigured || taskId in state.updatingTaskIds || taskId in state.landingTaskIds) {
            return
        }
        viewModelScope.launch {
            _uiState.update { it.copy(updatingTaskIds = it.updatingTaskIds + taskId) }
            try {
                api.stopTask(cfg, taskId)
                    .onSuccess { res ->
                        _uiState.update { current ->
                            current.copy(
                                snapshot = TaskStatusActions.applyTaskUpdate(
                                    snapshot = current.snapshot,
                                    taskId = taskId,
                                    updatedTask = res.task,
                                    fallbackStatus = TaskStatusActions.REOPEN_TARGET_STATUS,
                                ),
                            )
                        }
                        showBanner("ワーカーを停止しました")
                        if (_uiState.value.selectedTaskId == taskId) {
                            refreshTaskDetail(taskId)
                        }
                    }
                    .onFailure { err ->
                        showBanner(err.message ?: "停止に失敗しました")
                    }
            } finally {
                _uiState.update { it.copy(updatingTaskIds = it.updatingTaskIds - taskId) }
            }
        }
    }

    fun landTask(taskId: String, createPr: Boolean = false) {
        val state = _uiState.value
        val cfg = state.config
        if (!cfg.isConfigured || taskId in state.updatingTaskIds || taskId in state.landingTaskIds) {
            return
        }
        viewModelScope.launch {
            _uiState.update { it.copy(landingTaskIds = it.landingTaskIds + taskId) }
            try {
                api.landTask(cfg, taskId, createPr)
                    .onSuccess { res ->
                        showBanner(res.message ?: "Land が完了しました")
                        api.fetchSnapshot(cfg).onSuccess { snap ->
                            applyIncomingSnapshot(snap, fromSse = false)
                        }
                        if (_uiState.value.selectedTaskId == taskId) {
                            refreshTaskDetail(taskId)
                        }
                    }
                    .onFailure { err ->
                        showBanner(err.message ?: "Land に失敗しました")
                    }
            } finally {
                _uiState.update { it.copy(landingTaskIds = it.landingTaskIds - taskId) }
            }
        }
    }

    fun syncTaskLandStatus(taskId: String) {
        val state = _uiState.value
        val cfg = state.config
        if (!cfg.isConfigured || taskId in state.updatingTaskIds || taskId in state.landingTaskIds) {
            return
        }
        viewModelScope.launch {
            _uiState.update { it.copy(landingTaskIds = it.landingTaskIds + taskId) }
            try {
                api.syncTaskLandStatus(cfg, taskId)
                    .onSuccess { res ->
                        res.task?.let { updatedTask ->
                            _uiState.update { current ->
                                current.copy(
                                    snapshot = TaskStatusActions.applyTaskUpdate(
                                        snapshot = current.snapshot,
                                        taskId = taskId,
                                        updatedTask = updatedTask,
                                    ),
                                    selectedTaskDetail = if (current.selectedTaskId == taskId && current.selectedTaskDetail != null) {
                                        current.selectedTaskDetail.copy(task = updatedTask)
                                    } else {
                                        current.selectedTaskDetail
                                    },
                                    taskDetailError = if (res.updated && current.selectedTaskId == taskId) null else current.taskDetailError,
                                )
                            }
                        }
                        showBanner(res.message ?: "Land 状態を再確認しました")
                        api.fetchSnapshot(cfg).onSuccess { snap ->
                            applyIncomingSnapshot(snap, fromSse = false)
                        }
                        if (_uiState.value.selectedTaskId == taskId) {
                            refreshTaskDetail(taskId)
                        }
                    }
                    .onFailure { err ->
                        showBanner(err.message ?: "Land 状態の再確認に失敗しました")
                    }
            } finally {
                _uiState.update { it.copy(landingTaskIds = it.landingTaskIds - taskId) }
            }
        }
    }

    // --- App Update (GitHub Releases standalone check + in-app APK install) ---

    fun checkForUpdates(silent: Boolean = false) {
        val currentUpdate = _uiState.value.appUpdate
        if (currentUpdate.status == AppUpdateStatus.DOWNLOADING) return
        if (updateCheckJob?.isActive == true) return

        updateCheckJob = viewModelScope.launch {
            if (!silent) {
                _uiState.update { state ->
                    state.copy(
                        appUpdate = state.appUpdate.copy(
                            status = AppUpdateStatus.CHECKING,
                            errorMessage = null,
                            errorCode = null,
                        ),
                    )
                }
            }

            when (val result = updateClient.fetchLatestRelease()) {
                is ReleaseFetchResult.Success -> {
                    val release = result.release
                    val hasUpdate = AppUpdateLogic.isUpdateAvailable(
                        current = currentBuildInfo,
                        latestTag = release.tagName,
                        latestTargetCommitish = result.targetCommitish,
                    )
                    val checkedAtMs = System.currentTimeMillis()
                    _uiState.update { state ->
                        val prev = state.appUpdate
                        val downloadedFile = prev.downloadedApkPath?.let(::File)
                        val keepDownloaded = downloadedFile != null &&
                            downloadedFile.isFile &&
                            prev.latestRelease?.tagName == release.tagName

                        state.copy(
                            appUpdate = prev.copy(
                                status = when {
                                    keepDownloaded -> AppUpdateStatus.DOWNLOADED
                                    hasUpdate -> AppUpdateStatus.AVAILABLE
                                    else -> AppUpdateStatus.UP_TO_DATE
                                },
                                lastCheckedAtMs = checkedAtMs,
                                latestRelease = release,
                                updateAvailable = hasUpdate,
                                downloadProgress = if (keepDownloaded) prev.downloadProgress else null,
                                downloadedApkPath = if (keepDownloaded) prev.downloadedApkPath else null,
                                needsUnknownSourcesPermission = if (keepDownloaded) {
                                    prev.needsUnknownSourcesPermission
                                } else {
                                    false
                                },
                                errorMessage = null,
                                errorCode = null,
                                bannerDismissedForTag = if (prev.bannerDismissedForTag == release.tagName) {
                                    prev.bannerDismissedForTag
                                } else {
                                    null
                                },
                            ),
                        )
                    }
                }

                is ReleaseFetchResult.Failure -> {
                    if (silent) return@launch
                    val checkedAtMs = System.currentTimeMillis()
                    _uiState.update { state ->
                        state.copy(
                            appUpdate = state.appUpdate.copy(
                                status = AppUpdateStatus.ERROR,
                                lastCheckedAtMs = checkedAtMs,
                                errorMessage = result.message,
                                errorCode = result.errorCode,
                            ),
                        )
                    }
                }
            }
        }
    }

    fun downloadAndInstallUpdate() {
        val currentUpdate = _uiState.value.appUpdate
        if (currentUpdate.status == AppUpdateStatus.DOWNLOADING) return

        val release = currentUpdate.latestRelease
        val asset = release?.apkAsset
        if (release == null || asset == null) {
            _uiState.update { state ->
                state.copy(
                    appUpdate = state.appUpdate.copy(
                        status = AppUpdateStatus.ERROR,
                        errorCode = AppUpdateErrorCode.NO_ASSET,
                        errorMessage = "このリリースにはインストール可能な Android APK が含まれていません。",
                    ),
                )
            }
            return
        }

        // Reuse already downloaded APK for the exact same release tag if present
        val existingPath = currentUpdate.downloadedApkPath
        if (existingPath != null && File(existingPath).isFile) {
            installDownloadedApk()
            return
        }

        updateDownloadJob?.cancel()
        updateDownloadJob = viewModelScope.launch {
            val initialTotal = asset.size.takeIf { it > 0L }
            _uiState.update { state ->
                state.copy(
                    appUpdate = state.appUpdate.copy(
                        status = AppUpdateStatus.DOWNLOADING,
                        downloadProgress = dev.conductor.mobile.model.AppUpdateDownloadProgress(
                            downloadedBytes = 0L,
                            totalBytes = initialTotal,
                            percent = if (initialTotal != null) 0 else null,
                        ),
                        downloadedApkPath = null,
                        needsUnknownSourcesPermission = false,
                        errorMessage = null,
                        errorCode = null,
                    ),
                )
            }

            try {
                val downloadResult = updateClient.downloadApk(
                    asset = asset,
                    updatesDir = ApkInstaller.updatesDirectory(appContext),
                    onProgress = { progress ->
                        _uiState.update { state ->
                            if (state.appUpdate.status != AppUpdateStatus.DOWNLOADING) {
                                state
                            } else {
                                state.copy(
                                    appUpdate = state.appUpdate.copy(downloadProgress = progress),
                                )
                            }
                        }
                    },
                )

                downloadResult
                    .onSuccess { apkFile ->
                        _uiState.update { state ->
                            state.copy(
                                appUpdate = state.appUpdate.copy(
                                    status = AppUpdateStatus.DOWNLOADED,
                                    downloadedApkPath = apkFile.absolutePath,
                                    errorMessage = null,
                                    errorCode = null,
                                ),
                            )
                        }
                        launchApkInstaller(apkFile)
                    }
                    .onFailure { err ->
                        _uiState.update { state ->
                            state.copy(
                                appUpdate = state.appUpdate.copy(
                                    status = AppUpdateStatus.ERROR,
                                    downloadProgress = null,
                                    errorCode = AppUpdateErrorCode.DOWNLOAD_FAILED,
                                    errorMessage = err.message ?: "APK のダウンロードに失敗しました。",
                                ),
                            )
                        }
                    }
            } catch (_: CancellationException) {
                _uiState.update { state ->
                    val nextStatus = if (state.appUpdate.updateAvailable) {
                        AppUpdateStatus.AVAILABLE
                    } else {
                        AppUpdateStatus.UP_TO_DATE
                    }
                    state.copy(
                        appUpdate = state.appUpdate.copy(
                            status = nextStatus,
                            downloadProgress = null,
                            errorMessage = null,
                            errorCode = null,
                        ),
                    )
                }
            }
        }
    }

    fun cancelUpdateDownload() {
        updateClient.cancelDownload()
        updateDownloadJob?.cancel()
        updateDownloadJob = null
    }

    fun installDownloadedApk() {
        val path = _uiState.value.appUpdate.downloadedApkPath
        val file = path?.let(::File)
        if (file == null || !file.isFile) {
            _uiState.update { state ->
                state.copy(
                    appUpdate = state.appUpdate.copy(
                        status = if (state.appUpdate.updateAvailable) {
                            AppUpdateStatus.AVAILABLE
                        } else {
                            AppUpdateStatus.IDLE
                        },
                        downloadedApkPath = null,
                        needsUnknownSourcesPermission = false,
                        errorCode = AppUpdateErrorCode.INSTALL_FAILED,
                        errorMessage = "ダウンロード済みの APK が見つかりませんでした。もう一度ダウンロードしてください。",
                    ),
                )
            }
            return
        }
        launchApkInstaller(file)
    }

    fun openUnknownAppSourcesSettings() {
        ApkInstaller.openUnknownAppSourcesSettings(appContext)
            .onFailure { err ->
                showBanner("設定画面を開けませんでした: ${err.message ?: "不明なエラー"}")
            }
    }

    fun openReleasePage(url: String? = null) {
        val target = url?.takeIf { it.startsWith("https://github.com/", ignoreCase = true) }
            ?: _uiState.value.appUpdate.latestRelease?.htmlUrl
            ?: GITHUB_LATEST_RELEASE_PAGE_URL
        ApkInstaller.openReleasePage(appContext, target)
            .onFailure { err ->
                showBanner("リリースページを開けませんでした: ${err.message ?: "不明なエラー"}")
            }
    }

    fun dismissUpdateBanner() {
        val tag = _uiState.value.appUpdate.latestRelease?.tagName ?: return
        _uiState.update { state ->
            state.copy(
                appUpdate = state.appUpdate.copy(bannerDismissedForTag = tag),
            )
        }
    }

    private fun launchApkInstaller(apkFile: File) {
        when (val result = ApkInstaller.launchInstaller(appContext, apkFile)) {
            is ApkInstallLaunchResult.Launched -> {
                _uiState.update { state ->
                    state.copy(
                        appUpdate = state.appUpdate.copy(
                            status = AppUpdateStatus.DOWNLOADED,
                            needsUnknownSourcesPermission = false,
                            errorMessage = null,
                            errorCode = null,
                        ),
                    )
                }
            }

            is ApkInstallLaunchResult.PermissionRequired -> {
                _uiState.update { state ->
                    state.copy(
                        appUpdate = state.appUpdate.copy(
                            status = AppUpdateStatus.DOWNLOADED,
                            needsUnknownSourcesPermission = true,
                            errorCode = AppUpdateErrorCode.INSTALL_PERMISSION_REQUIRED,
                            errorMessage = "APK をインストールするには「不明なアプリのインストール」を許可してください。",
                        ),
                    )
                }
                showBanner("「不明なアプリのインストール」を許可してからインストールしてください")
                ApkInstaller.openUnknownAppSourcesSettings(appContext)
            }

            is ApkInstallLaunchResult.Failed -> {
                _uiState.update { state ->
                    state.copy(
                        appUpdate = state.appUpdate.copy(
                            status = AppUpdateStatus.DOWNLOADED,
                            needsUnknownSourcesPermission = false,
                            errorCode = AppUpdateErrorCode.INSTALL_FAILED,
                            errorMessage = result.message,
                        ),
                    )
                }
            }
        }
    }

    private fun resumePendingApkInstallIfPermitted() {
        val update = _uiState.value.appUpdate
        if (!update.needsUnknownSourcesPermission) return
        if (!ApkInstaller.canRequestPackageInstalls(appContext)) return
        val file = update.downloadedApkPath?.let(::File) ?: return
        if (!file.isFile) return
        launchApkInstaller(file)
    }

    // --- Remote Terminal (WebSocket PTY) ---

    fun ensureTerminalConnected() {
        terminalAutoConnectActive = true
        val cfg = _uiState.value.config
        if (!cfg.isConfigured) return
        val currentState = _terminalUiState.value.connectionState
        if (terminalJob?.isActive != true || activeTerminalConfig != cfg) {
            startTerminalConnection(cfg)
        } else if (currentState == TerminalConnectionState.ERROR ||
            currentState == TerminalConnectionState.DISCONNECTED
        ) {
            nudgeTerminalConnection(cfg)
        }
    }

    fun reconnectTerminal() {
        terminalAutoConnectActive = true
        val cfg = _uiState.value.config
        if (!cfg.isConfigured) return
        startTerminalConnection(cfg)
    }

    fun updateTerminalCommandInput(text: String) {
        _terminalUiState.update { it.copy(commandInput = text) }
    }

    fun submitTerminalCommand() {
        val current = _terminalUiState.value
        val command = current.commandInput
        val sent = terminalHandle?.sendInput("$command\r") == true
        if (sent) {
            _terminalUiState.update { it.copy(commandInput = "") }
        } else {
            showBanner("ターミナルが未接続です。再接続してください。")
            reconnectTerminal()
        }
    }

    fun sendTerminalAuxKey(key: TerminalAuxKey) {
        when (key.kind) {
            TerminalAuxKeyKind.INSERT -> {
                _terminalUiState.update { it.copy(commandInput = it.commandInput + key.payload) }
            }

            TerminalAuxKeyKind.CONTROL -> {
                val handle = terminalHandle
                if (handle == null || _terminalUiState.value.connectionState != TerminalConnectionState.CONNECTED) {
                    return
                }
                if (key.payload == "\t" && _terminalUiState.value.commandInput.isNotEmpty()) {
                    val typed = _terminalUiState.value.commandInput
                    if (handle.sendInput(typed + "\t")) {
                        _terminalUiState.update { it.copy(commandInput = "") }
                    }
                } else {
                    handle.sendInput(key.payload)
                }
            }
        }
    }

    fun selectTerminalProject(projectPath: String?, projectName: String?) {
        val cleanPath = projectPath?.trim()?.takeIf { it.isNotEmpty() }
        val cleanName = projectName?.trim()?.takeIf { it.isNotEmpty() }
        terminalOutputBuffer.clear()
        lastTerminalSeq = -1L
        terminalOutputVersion += 1L
        _terminalUiState.update {
            it.copy(
                selectedProjectPath = cleanPath,
                selectedProjectName = cleanName,
                lines = emptyList(),
                outputVersion = terminalOutputVersion,
                lastError = null,
            )
        }
        val handle = terminalHandle
        val dims = _terminalUiState.value
        if (handle != null &&
            (dims.connectionState == TerminalConnectionState.CONNECTED ||
                dims.connectionState == TerminalConnectionState.EXITED)
        ) {
            activeTerminalSessionId = null
            _terminalUiState.update {
                it.copy(
                    connectionState = TerminalConnectionState.CONNECTING,
                    statusDetail = "ディレクトリを切り替え中...",
                )
            }
            if (!handle.sendRestart(cleanPath, dims.cols, dims.rows)) {
                reconnectTerminal()
            }
        } else {
            activeTerminalSessionId = null
            reconnectTerminal()
        }
    }

    fun clearTerminalOutput() {
        terminalOutputBuffer.clear()
        terminalOutputVersion += 1L
        _terminalUiState.update {
            it.copy(
                lines = emptyList(),
                outputVersion = terminalOutputVersion,
            )
        }
    }

    fun restartTerminalSession() {
        terminalOutputBuffer.clear()
        lastTerminalSeq = -1L
        terminalOutputVersion += 1L
        val current = _terminalUiState.value
        _terminalUiState.update {
            it.copy(
                lines = emptyList(),
                outputVersion = terminalOutputVersion,
                lastError = null,
            )
        }
        val handle = terminalHandle
        if (handle != null &&
            (current.connectionState == TerminalConnectionState.CONNECTED ||
                current.connectionState == TerminalConnectionState.EXITED)
        ) {
            activeTerminalSessionId = null
            _terminalUiState.update {
                it.copy(
                    connectionState = TerminalConnectionState.CONNECTING,
                    statusDetail = "シェルを再起動中...",
                )
            }
            if (!handle.sendRestart(current.selectedProjectPath, current.cols, current.rows)) {
                reconnectTerminal()
            }
        } else {
            activeTerminalSessionId = null
            reconnectTerminal()
        }
    }

    fun updateTerminalDimensions(cols: Int, rows: Int) {
        val current = _terminalUiState.value
        if (current.cols == cols && current.rows == rows) return
        _terminalUiState.update { it.copy(cols = cols, rows = rows) }
        if (current.connectionState == TerminalConnectionState.CONNECTED) {
            terminalHandle?.sendResize(cols, rows)
        }
    }

    private fun stopTerminalConnection(resetState: Boolean) {
        terminalJob?.cancel()
        terminalJob = null
        terminalHandle?.disconnect()
        terminalHandle = null
        activeTerminalConfig = null
        if (resetState) {
            terminalAutoConnectActive = false
            activeTerminalSessionId = null
            lastTerminalSeq = -1L
            terminalOutputBuffer.clear()
            terminalOutputVersion += 1L
            _terminalUiState.value = TerminalUiState(outputVersion = terminalOutputVersion)
        }
    }

    private fun nudgeTerminalConnection(config: ConnectionConfig) {
        if (terminalJob?.isActive == true && activeTerminalConfig == config) {
            terminalReconnectSignal.tryEmit(Unit)
        } else {
            startTerminalConnection(config)
        }
    }

    private fun startTerminalConnection(config: ConnectionConfig) {
        stopTerminalConnection(resetState = false)
        activeTerminalConfig = config
        terminalJob = viewModelScope.launch {
            var backoffMs = 1_000L
            var retryAttempt = 0
            var useQueryTokenFallback = false
            while (isActive) {
                val snapState = _terminalUiState.value
                val isReconnecting = activeTerminalSessionId != null || retryAttempt > 0
                _terminalUiState.update {
                    it.copy(
                        connectionState = if (isReconnecting) {
                            TerminalConnectionState.RECONNECTING
                        } else {
                            TerminalConnectionState.CONNECTING
                        },
                        statusDetail = if (retryAttempt > 0) {
                            "再接続中 (${retryAttempt}/${TERMINAL_MAX_AUTO_RETRIES})..."
                        } else if (isReconnecting) {
                            "再接続中..."
                        } else {
                            "シェルに接続中..."
                        },
                        retryAttempt = retryAttempt,
                        maxRetryAttempts = TERMINAL_MAX_AUTO_RETRIES,
                        // Preserve previous error context during auto-retry so user sees why it's reconnecting
                        lastError = if (retryAttempt > 0) it.lastError else null,
                    )
                }

                val handleResult = runCatching {
                    terminalWsClient.connect(
                        config = config,
                        sessionId = activeTerminalSessionId,
                        projectPath = snapState.selectedProjectPath,
                        cols = snapState.cols,
                        rows = snapState.rows,
                        afterSeq = if (activeTerminalSessionId != null && lastTerminalSeq >= 0L) {
                            lastTerminalSeq
                        } else {
                            null
                        },
                        includeQueryToken = useQueryTokenFallback,
                    )
                }
                if (handleResult.isFailure) {
                    val err = handleResult.exceptionOrNull()
                    val msg = err?.message ?: "ターミナル URL が不正です"
                    _terminalUiState.update {
                        it.copy(
                            connectionState = TerminalConnectionState.ERROR,
                            statusDetail = msg,
                            lastError = msg,
                            retryAttempt = retryAttempt,
                        )
                    }
                    break
                }
                val handle = handleResult.getOrThrow()
                terminalHandle = handle

                var receivedOpenedInAttempt = false
                var receivedReadyInAttempt = false
                var stopLoop = false
                var immediateRetry = false
                var failureReason: String? = null
                var nonRetryableFailure = false

                val readyTimeoutJob = launch {
                    delay(TERMINAL_READY_TIMEOUT_MS)
                    if (!receivedReadyInAttempt) {
                        failureReason = if (receivedOpenedInAttempt) {
                            "ターミナルセッションの起動がタイムアウトしました（${TERMINAL_READY_TIMEOUT_MS / 1000}秒）"
                        } else {
                            "WebSocket 接続がタイムアウトしました（${TERMINAL_READY_TIMEOUT_MS / 1000}秒）。Tailscale とデスクトップ版 Conductor を確認してください。"
                        }
                        handle.disconnect()
                    }
                }

                try {
                    handle.events.collect { event ->
                        when (event) {
                            is TerminalWsEvent.Opened -> {
                                receivedOpenedInAttempt = true
                                backoffMs = 1_000L
                            }

                            is TerminalWsEvent.Ready -> {
                                readyTimeoutJob.cancel()
                                backoffMs = 1_000L
                                retryAttempt = 0
                                receivedReadyInAttempt = true
                                activeTerminalSessionId = event.session.id
                                lastTerminalSeq = event.seq
                                if (event.replayMode == "full" || event.recreated) {
                                    terminalOutputBuffer.replaceAll(event.replay)
                                } else if (event.replay.isNotEmpty()) {
                                    terminalOutputBuffer.append(event.replay)
                                }
                                terminalOutputVersion += 1L
                                val isExited = event.session.status == "exited"
                                _terminalUiState.update {
                                    it.copy(
                                        connectionState = if (isExited) {
                                            TerminalConnectionState.EXITED
                                        } else {
                                            TerminalConnectionState.CONNECTED
                                        },
                                        statusDetail = if (isExited) {
                                            "プロセス終了"
                                        } else {
                                            "${event.session.shellName} 接続中"
                                        },
                                        session = event.session,
                                        lines = terminalOutputBuffer.snapshotLines(),
                                        outputVersion = terminalOutputVersion,
                                        lastError = null,
                                        retryAttempt = 0,
                                    )
                                }
                                // Sync actual measured viewport dimensions if layout completed while connecting
                                val measured = _terminalUiState.value
                                if (!isExited &&
                                    (measured.cols != event.session.cols || measured.rows != event.session.rows)
                                ) {
                                    handle.sendResize(measured.cols, measured.rows)
                                }
                            }

                            is TerminalWsEvent.Output -> {
                                if (event.seq > lastTerminalSeq) {
                                    lastTerminalSeq = event.seq
                                }
                                terminalOutputBuffer.append(event.data)
                                terminalOutputVersion += 1L
                                _terminalUiState.update {
                                    it.copy(
                                        lines = terminalOutputBuffer.snapshotLines(),
                                        outputVersion = terminalOutputVersion,
                                    )
                                }
                            }

                            is TerminalWsEvent.Exit -> {
                                _terminalUiState.update { state ->
                                    state.copy(
                                        connectionState = TerminalConnectionState.EXITED,
                                        statusDetail = "プロセス終了",
                                        session = state.session?.copy(
                                            status = "exited",
                                            exitCode = event.exitCode,
                                            signal = event.signal,
                                        ),
                                    )
                                }
                            }

                            is TerminalWsEvent.ServerError -> {
                                if (!receivedReadyInAttempt || event.fatal) {
                                    readyTimeoutJob.cancel()
                                    stopLoop = true
                                    _terminalUiState.update {
                                        it.copy(
                                            connectionState = TerminalConnectionState.ERROR,
                                            statusDetail = event.message,
                                            lastError = event.message,
                                        )
                                    }
                                    handle.disconnect()
                                    throw CancellationException("Fatal terminal server error")
                                } else {
                                    _terminalUiState.update {
                                        it.copy(lastError = event.message)
                                    }
                                    showBanner("ターミナル: ${event.message}")
                                }
                            }

                            is TerminalWsEvent.Disconnected -> {
                                readyTimeoutJob.cancel()
                                // If proxy stripped Authorization header on WS upgrade, retry once with query token
                                if (event.httpStatusCode == 401 && !useQueryTokenFallback) {
                                    useQueryTokenFallback = true
                                    immediateRetry = true
                                    throw CancellationException("Retry terminal with query token")
                                }
                                if (event.normalClose) {
                                    stopLoop = true
                                    _terminalUiState.update { state ->
                                        if (state.connectionState == TerminalConnectionState.EXITED) {
                                            state
                                        } else {
                                            state.copy(
                                                connectionState = TerminalConnectionState.DISCONNECTED,
                                                statusDetail = event.reason,
                                            )
                                        }
                                    }
                                    throw CancellationException("Terminal socket closed normally")
                                }
                                failureReason = event.reason
                                nonRetryableFailure = event.nonRetryable || event.unauthorized
                                throw CancellationException("Terminal socket disconnected")
                            }
                        }
                    }
                } catch (_: CancellationException) {
                    if (!isActive) {
                        readyTimeoutJob.cancel()
                        handle.disconnect()
                        throw CancellationException("Terminal coroutine cancelled")
                    }
                } finally {
                    readyTimeoutJob.cancel()
                    if (terminalHandle === handle) {
                        terminalHandle = null
                    }
                }

                if (stopLoop) {
                    break
                }

                if (immediateRetry) {
                    continue
                }

                val reason = failureReason ?: "WebSocket 接続が切断されました"
                val reachedMaxRetries = !receivedReadyInAttempt && retryAttempt >= TERMINAL_MAX_AUTO_RETRIES
                if (nonRetryableFailure || reachedMaxRetries) {
                    val finalReason = if (reachedMaxRetries && !nonRetryableFailure) {
                        "$reason（自動再接続の上限に達しました）"
                    } else {
                        reason
                    }
                    _terminalUiState.update {
                        it.copy(
                            connectionState = TerminalConnectionState.ERROR,
                            statusDetail = finalReason,
                            lastError = finalReason,
                            retryAttempt = retryAttempt,
                        )
                    }
                    break
                }

                val waitMs = if (receivedReadyInAttempt) {
                    retryAttempt = 1
                    1_000L
                } else {
                    retryAttempt += 1
                    backoffMs
                }
                val waitSec = (waitMs / 1_000L).coerceAtLeast(1L)
                _terminalUiState.update {
                    it.copy(
                        connectionState = TerminalConnectionState.RECONNECTING,
                        statusDetail = "$reason（${waitSec}秒後に自動再接続 ${retryAttempt}/${TERMINAL_MAX_AUTO_RETRIES}）",
                        lastError = reason,
                        retryAttempt = retryAttempt,
                    )
                }

                withTimeoutOrNull(waitMs) {
                    terminalReconnectSignal.first()
                }
                backoffMs = (backoffMs * 2).coerceAtMost(8_000L)
            }
        }
    }

    companion object {
        private const val TERMINAL_READY_TIMEOUT_MS = 12_000L
        private const val TERMINAL_MAX_AUTO_RETRIES = 5
    }

    override fun onCleared() {
        stopRealtimeSync()
        stopTerminalConnection(resetState = false)
        healthCheckAllJob?.cancel()
        terminalWsClient.close()
        updateCheckJob?.cancel()
        updateDownloadJob?.cancel()
        updateClient.close()
        imageLoader.clear()
        videoPlaybackCoordinator.pauseAllInline()
        videoPreviewCache.clear()
        api.close()
        super.onCleared()
    }
}
