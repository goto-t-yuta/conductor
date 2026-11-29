package dev.conductor.mobile.data

import dev.conductor.mobile.model.ApiActionResponse
import dev.conductor.mobile.model.ConnectUriParser
import dev.conductor.mobile.model.ConnectionConfig
import dev.conductor.mobile.model.TerminalClientMessage
import dev.conductor.mobile.model.TerminalServerMessage
import dev.conductor.mobile.model.TerminalSessionInfo
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference
import javax.net.ssl.SSLException

sealed interface TerminalWsEvent {
    data object Opened : TerminalWsEvent
    data class Ready(
        val session: TerminalSessionInfo,
        val replay: String,
        val seq: Long,
        val replayMode: String,
        val recreated: Boolean,
    ) : TerminalWsEvent
    data class Output(
        val sessionId: String,
        val data: String,
        val seq: Long,
    ) : TerminalWsEvent
    data class Exit(
        val sessionId: String,
        val exitCode: Int?,
        val signal: Int?,
    ) : TerminalWsEvent
    data class ServerError(
        val message: String,
        val fatal: Boolean = false,
        val code: String? = null,
    ) : TerminalWsEvent
    data class Disconnected(
        val reason: String,
        val unauthorized: Boolean = false,
        val normalClose: Boolean = false,
        val nonRetryable: Boolean = false,
        val httpStatusCode: Int? = null,
    ) : TerminalWsEvent
}

interface TerminalConnectionHandle {
    val events: Flow<TerminalWsEvent>
    fun sendInput(data: String): Boolean
    fun sendResize(cols: Int, rows: Int): Boolean
    fun sendRestart(projectPath: String?, cols: Int, rows: Int): Boolean
    fun sendClose(): Boolean
    fun disconnect()
}

class TerminalWebSocketClient(
    connectTimeoutMs: Long = 10_000L,
    pingIntervalSeconds: Long = 20L,
) {
    @OptIn(ExperimentalSerializationApi::class)
    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
        coerceInputValues = true
        encodeDefaults = false
        explicitNulls = false
    }

    private val wsClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(connectTimeoutMs, TimeUnit.MILLISECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .writeTimeout(15_000L, TimeUnit.MILLISECONDS)
        .pingInterval(pingIntervalSeconds, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .protocols(listOf(Protocol.HTTP_1_1))
        .build()

    fun buildTerminalWsUrl(
        config: ConnectionConfig,
        sessionId: String? = null,
        projectPath: String? = null,
        cols: Int? = null,
        rows: Int? = null,
        afterSeq: Long? = null,
        includeQueryToken: Boolean = false,
    ): String {
        val base = ConnectUriParser.normalizeServerUrl(config.serverUrl)
        val parsedBase = base.toHttpUrlOrNull()
            ?: throw IllegalArgumentException("サーバー URL が不正です: $base")
        val builder = parsedBase.newBuilder()
            .query(null)
            .fragment(null)
            .addPathSegments("api/terminal/ws")
        if (includeQueryToken && config.bearerToken.isNotBlank()) {
            builder.addQueryParameter("token", config.bearerToken.trim())
        }
        if (!sessionId.isNullOrBlank()) {
            builder.addQueryParameter("sessionId", sessionId.trim())
        }
        if (!projectPath.isNullOrBlank()) {
            builder.addQueryParameter("projectPath", projectPath.trim())
        }
        if (cols != null && cols > 0) {
            builder.addQueryParameter("cols", cols.toString())
        }
        if (rows != null && rows > 0) {
            builder.addQueryParameter("rows", rows.toString())
        }
        if (afterSeq != null && afterSeq >= 0L) {
            builder.addQueryParameter("afterSeq", afterSeq.toString())
        }
        val built = builder.build().toString()
        return when {
            built.startsWith("https://", ignoreCase = true) -> "wss://" + built.substring(8)
            built.startsWith("http://", ignoreCase = true) -> "ws://" + built.substring(7)
            else -> built
        }
    }

    fun connect(
        config: ConnectionConfig,
        sessionId: String? = null,
        projectPath: String? = null,
        cols: Int? = null,
        rows: Int? = null,
        afterSeq: Long? = null,
        includeQueryToken: Boolean = false,
    ): TerminalConnectionHandle {
        val trimmedToken = config.bearerToken.trim()
        require(trimmedToken.isNotEmpty()) { "Bearer Token が設定されていません" }

        val wsUrl = buildTerminalWsUrl(
            config = config,
            sessionId = sessionId,
            projectPath = projectPath,
            cols = cols,
            rows = rows,
            afterSeq = afterSeq,
            includeQueryToken = includeQueryToken,
        )
        val request = Request.Builder()
            .url(wsUrl)
            .header("Authorization", "Bearer $trimmedToken")
            .build()

        val eventsChannel = Channel<TerminalWsEvent>(capacity = Channel.UNLIMITED)

        val webSocketRef = AtomicReference<WebSocket?>(null)
        val opened = AtomicBoolean(false)
        val disconnectedEmitted = AtomicBoolean(false)

        fun emitDisconnect(
            reason: String,
            unauthorized: Boolean = false,
            normalClose: Boolean = false,
            nonRetryable: Boolean = false,
            httpStatusCode: Int? = null,
        ) {
            if (!disconnectedEmitted.compareAndSet(false, true)) return
            eventsChannel.trySend(
                TerminalWsEvent.Disconnected(
                    reason = reason,
                    unauthorized = unauthorized,
                    normalClose = normalClose,
                    nonRetryable = nonRetryable,
                    httpStatusCode = httpStatusCode,
                ),
            )
            eventsChannel.close()
        }

        val listener = object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                opened.set(true)
                eventsChannel.trySend(TerminalWsEvent.Opened)
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val parsedResult = runCatching { json.decodeFromString<TerminalServerMessage>(text) }
                val msg = parsedResult.getOrElse { err ->
                    eventsChannel.trySend(
                        TerminalWsEvent.ServerError(
                            message = "サーバーメッセージの解析に失敗しました: ${err.message ?: "不明な形式"}",
                        ),
                    )
                    return
                }
                when (msg.type) {
                    "ready" -> {
                        val session = msg.session ?: run {
                            eventsChannel.trySend(
                                TerminalWsEvent.ServerError(
                                    message = "サーバーから無効なセッション情報が返されました",
                                    fatal = true,
                                ),
                            )
                            return
                        }
                        eventsChannel.trySend(
                            TerminalWsEvent.Ready(
                                session = session,
                                replay = msg.replay,
                                seq = msg.seq,
                                replayMode = msg.replayMode,
                                recreated = msg.recreated,
                            ),
                        )
                    }
                    "output" -> {
                        eventsChannel.trySend(
                            TerminalWsEvent.Output(
                                sessionId = msg.sessionId.orEmpty(),
                                data = msg.data,
                                seq = msg.seq,
                            ),
                        )
                    }
                    "exit" -> {
                        eventsChannel.trySend(
                            TerminalWsEvent.Exit(
                                sessionId = msg.sessionId.orEmpty(),
                                exitCode = msg.exitCode,
                                signal = msg.signal,
                            ),
                        )
                    }
                    "error" -> {
                        eventsChannel.trySend(
                            TerminalWsEvent.ServerError(
                                message = msg.message ?: "ターミナルエラーが発生しました",
                                fatal = msg.fatal,
                                code = msg.code,
                            ),
                        )
                    }
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(code, reason)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                val unauthorized = code == 4001
                val displayReason = when {
                    unauthorized -> "認証トークンが更新されました。再設定してください。"
                    reason.isNotBlank() -> reason
                    code == 1000 -> "接続を終了しました"
                    else -> "接続が切断されました (code $code)"
                }
                emitDisconnect(
                    reason = displayReason,
                    unauthorized = unauthorized,
                    normalClose = code == 1000,
                    nonRetryable = unauthorized,
                )
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                val code = response?.code
                val serverErrorDetail = response?.let { res ->
                    runCatching {
                        val body = res.body?.string().orEmpty().trim()
                        if (body.isNotEmpty()) {
                            runCatching { json.decodeFromString<ApiActionResponse>(body) }
                                .getOrNull()
                                ?.let { it.error ?: it.message }
                                ?: body.take(160)
                        } else {
                            null
                        }
                    }.getOrNull()
                }
                runCatching { response?.close() }

                val unauthorized = code == 401 || code == 403
                val nonRetryable = unauthorized || code == 400 || code == 404 || code == 426
                val reason = formatFailureReason(
                    httpCode = code,
                    serverErrorDetail = serverErrorDetail,
                    throwable = t,
                )
                emitDisconnect(
                    reason = reason,
                    unauthorized = unauthorized,
                    nonRetryable = nonRetryable,
                    httpStatusCode = code,
                )
            }
        }

        val socket = wsClient.newWebSocket(request, listener)
        webSocketRef.set(socket)

        return object : TerminalConnectionHandle {
            override val events: Flow<TerminalWsEvent> = eventsChannel.receiveAsFlow()

            override fun sendInput(data: String): Boolean {
                val payload = json.encodeToString(TerminalClientMessage(type = "input", data = data))
                return webSocketRef.get()?.send(payload) == true
            }

            override fun sendResize(cols: Int, rows: Int): Boolean {
                val payload = json.encodeToString(
                    TerminalClientMessage(type = "resize", cols = cols, rows = rows),
                )
                return webSocketRef.get()?.send(payload) == true
            }

            override fun sendRestart(projectPath: String?, cols: Int, rows: Int): Boolean {
                // Explicit empty string tells server to reset cwd to Home directory
                val payload = json.encodeToString(
                    TerminalClientMessage(
                        type = "restart",
                        projectPath = projectPath?.trim() ?: "",
                        cols = cols,
                        rows = rows,
                    ),
                )
                return webSocketRef.get()?.send(payload) == true
            }

            override fun sendClose(): Boolean {
                val payload = json.encodeToString(TerminalClientMessage(type = "close"))
                return webSocketRef.get()?.send(payload) == true
            }

            override fun disconnect() {
                disconnectedEmitted.set(true)
                val ws = webSocketRef.getAndSet(null)
                if (ws != null) {
                    if (opened.get()) {
                        runCatching { ws.close(1000, "Client disconnect") }
                    } else {
                        // Cancel in-flight handshake immediately so hung TCP connects do not leak
                        runCatching { ws.cancel() }
                    }
                }
                eventsChannel.close()
            }
        }
    }

    internal fun formatFailureReason(
        httpCode: Int?,
        serverErrorDetail: String?,
        throwable: Throwable,
    ): String {
        val detailSuffix = serverErrorDetail?.takeIf { it.isNotBlank() }?.let { " ($it)" }.orEmpty()
        return when (httpCode) {
            401 -> "認証エラー (401): Bearer Token を確認してください"
            403 -> "アクセスが拒否されました (403)$detailSuffix"
            404 -> "サーバーがターミナル機能に対応していません (HTTP 404)。デスクトップ版 Conductor を最新版に更新してください。"
            426 -> "WebSocket アップグレードが拒否されました (HTTP 426)。プロキシやネットワーク設定を確認してください。"
            in 400..499 -> "リクエストエラー (HTTP $httpCode)$detailSuffix"
            in 500..599 -> "サーバーエラー (HTTP $httpCode)$detailSuffix"
            else -> when (throwable) {
                is SocketTimeoutException -> "接続がタイムアウトしました。Tailscale とデスクトップ版 Conductor の起動状態を確認してください。"
                is UnknownHostException -> "ホスト名を解決できませんでした。Tailscale 接続またはサーバー URL を確認してください。"
                is ConnectException -> "サーバーに接続できませんでした。デスクトップ版 Conductor のリモートアクセスが ON か確認してください。"
                is SSLException -> "TLS/SSL ハンドシェイクに失敗しました (${throwable.message ?: "SSL error"})。URL の http / https を確認してください。"
                else -> throwable.message?.takeIf { it.isNotBlank() }?.let { "WebSocket 接続エラー: $it" }
                    ?: "WebSocket 接続が切断されました"
            }
        }
    }

    fun close() {
        wsClient.dispatcher.executorService.shutdown()
        wsClient.connectionPool.evictAll()
    }
}
