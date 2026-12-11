package dev.conductor.mobile.data

import dev.conductor.mobile.model.ApiActionResponse
import dev.conductor.mobile.model.AppSnapshot
import dev.conductor.mobile.model.BrowserPreviewLogic
import dev.conductor.mobile.model.BrowserTabsResponse
import dev.conductor.mobile.model.ChatAttachment
import dev.conductor.mobile.model.ChatSendRequest
import dev.conductor.mobile.model.ChatSessionSelectRequest
import dev.conductor.mobile.model.ChatStopRequest
import dev.conductor.mobile.model.ConnectUriParser
import dev.conductor.mobile.model.ConnectionConfig
import dev.conductor.mobile.model.ExplicitMentionTarget
import dev.conductor.mobile.model.HealthResponse
import dev.conductor.mobile.model.RemoteFileResponse
import dev.conductor.mobile.model.TailnetEndpointLogic
import dev.conductor.mobile.model.TailnetNode
import dev.conductor.mobile.model.TailnetNodeHealth
import dev.conductor.mobile.model.TailnetNodeHealthState
import dev.conductor.mobile.model.TailnetNodeRegistryLogic
import dev.conductor.mobile.model.TaskDetailResponse
import dev.conductor.mobile.model.TaskLandRequest
import dev.conductor.mobile.model.TaskStatusRequest
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.buffer
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.withContext
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.sse.EventSource
import okhttp3.sse.EventSourceListener
import okhttp3.sse.EventSources
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.net.URLEncoder
import java.util.Base64
import java.util.concurrent.TimeUnit

sealed interface ClassifiedImageSource {
    data class RemoteUrl(val url: String) : ClassifiedImageSource
    data class DataUrl(val mimeType: String, val base64Data: String) : ClassifiedImageSource
    data class LocalPath(val path: String, val basePath: String? = null) : ClassifiedImageSource
    data class VideoMedia(val path: String) : ClassifiedImageSource
    data class Invalid(val reason: String) : ClassifiedImageSource
}

sealed interface ClassifiedVideoSource {
    data class RemoteUrl(val url: String) : ClassifiedVideoSource
    data class DataUrl(val mimeType: String, val base64Data: String) : ClassifiedVideoSource
    data class LocalPath(val path: String, val basePath: String? = null) : ClassifiedVideoSource
    data class Invalid(val reason: String) : ClassifiedVideoSource
}

sealed interface ClassifiedMarkdownLink {
    data class WebUrl(val url: String, val isLoopback: Boolean) : ClassifiedMarkdownLink
    data class LocalFile(val target: String, val basePath: String? = null) : ClassifiedMarkdownLink
    data class ExternalScheme(val url: String) : ClassifiedMarkdownLink
    data object Unsupported : ClassifiedMarkdownLink
}

object FileLinkClassifier {
    private val windowsDriveRegex = Regex("""^[A-Za-z]:[\\/]""")
    private val urlSchemeRegex = Regex("""^[A-Za-z][A-Za-z0-9+.-]*:""")
    private val relativeFileExtRegex = Regex("""\.[A-Za-z0-9_-]{1,12}$""")

    fun classify(rawHref: String?, basePath: String? = null): ClassifiedMarkdownLink {
        val trimmed = rawHref?.trim().orEmpty()
        if (trimmed.isEmpty() || trimmed.startsWith("#")) {
            return ClassifiedMarkdownLink.Unsupported
        }
        if (trimmed.startsWith("http://", ignoreCase = true) ||
            trimmed.startsWith("https://", ignoreCase = true)
        ) {
            return ClassifiedMarkdownLink.WebUrl(
                url = trimmed,
                isLoopback = BrowserPreviewLogic.isLoopbackUrl(trimmed),
            )
        }
        if (trimmed.startsWith("//") && trimmed.length > 2 && trimmed[2] != '/') {
            val normalized = "https:$trimmed"
            return ClassifiedMarkdownLink.WebUrl(
                url = normalized,
                isLoopback = BrowserPreviewLogic.isLoopbackUrl(normalized),
            )
        }
        if (trimmed.startsWith("mailto:", ignoreCase = true) ||
            trimmed.startsWith("tel:", ignoreCase = true)
        ) {
            return ClassifiedMarkdownLink.ExternalScheme(trimmed)
        }
        val cleanBase = basePath?.trim()?.ifBlank { null }
        if (trimmed.startsWith("file://", ignoreCase = true)) {
            return ClassifiedMarkdownLink.LocalFile(target = trimmed, basePath = cleanBase)
        }
        val isWinDrive = windowsDriveRegex.containsMatchIn(trimmed)
        if (!isWinDrive && urlSchemeRegex.containsMatchIn(trimmed)) {
            return ClassifiedMarkdownLink.Unsupported
        }
        if (trimmed.startsWith("/") ||
            trimmed.startsWith("~/") ||
            trimmed.startsWith("~\\") ||
            trimmed.startsWith("./") ||
            trimmed.startsWith("../") ||
            isWinDrive
        ) {
            return ClassifiedMarkdownLink.LocalFile(target = trimmed, basePath = cleanBase)
        }
        val pathWithoutFragment = trimmed.substringBefore('#').substringBefore('?')
        if (pathWithoutFragment.contains('/') || relativeFileExtRegex.containsMatchIn(pathWithoutFragment)) {
            return ClassifiedMarkdownLink.LocalFile(target = trimmed, basePath = cleanBase)
        }
        return ClassifiedMarkdownLink.Unsupported
    }
}

sealed interface VideoPlaybackTarget {
    data class HttpStream(
        val url: String,
        val headers: Map<String, String>,
        val requiresConductorAuth: Boolean,
        val displayFileName: String,
        val formatBadge: String,
        val fallbackUrl: String? = null,
    ) : VideoPlaybackTarget

    data class InlineData(
        val mimeType: String,
        val base64Data: String,
        val displayFileName: String,
        val formatBadge: String,
    ) : VideoPlaybackTarget
}

data class FetchedImageBytes(
    val bytes: ByteArray,
    val contentType: String?,
    val sourceLabel: String,
)

data class FetchedRawAsset(
    val bytes: ByteArray,
    val mimeType: String,
    val charset: String?,
)

object VideoSourceClassifier {
    private val windowsDriveRegex = Regex("""^[A-Za-z]:[\\/]""")
    private val urlSchemeRegex = Regex("""^[A-Za-z][A-Za-z0-9+.-]*:""")
    private val dataVideoBase64Regex = Regex(
        """^data:(video/[a-zA-Z0-9.+-]+)(?:;[^,]*)?;base64,(.+)$""",
        setOf(RegexOption.IGNORE_CASE, RegexOption.DOT_MATCHES_ALL),
    )

    fun extractFormatBadge(rawSrc: String): String {
        val cleaned = rawSrc.trim().substringBefore('#').substringBefore('?').lowercase()
        return when {
            cleaned.endsWith(".mp4") || cleaned.startsWith("data:video/mp4") -> "MP4"
            cleaned.endsWith(".webm") || cleaned.startsWith("data:video/webm") -> "WEBM"
            cleaned.endsWith(".mov") || cleaned.startsWith("data:video/quicktime") -> "MOV"
            else -> "VIDEO"
        }
    }

    fun classify(rawSrc: String?, basePath: String? = null): ClassifiedVideoSource {
        val trimmed = rawSrc?.trim().orEmpty()
        if (trimmed.isEmpty()) {
            return ClassifiedVideoSource.Invalid("動画パスが空です")
        }
        if (trimmed.startsWith("http://", ignoreCase = true) ||
            trimmed.startsWith("https://", ignoreCase = true)
        ) {
            return ClassifiedVideoSource.RemoteUrl(trimmed)
        }
        if (trimmed.startsWith("//") && trimmed.length > 2 && trimmed[2] != '/') {
            return ClassifiedVideoSource.RemoteUrl("https:$trimmed")
        }
        val dataMatch = dataVideoBase64Regex.matchEntire(trimmed)
        if (dataMatch != null) {
            return ClassifiedVideoSource.DataUrl(
                mimeType = dataMatch.groupValues[1].lowercase(),
                base64Data = dataMatch.groupValues[2].replace(Regex("\\s+"), ""),
            )
        }
        if (trimmed.startsWith("file://", ignoreCase = true)) {
            return ClassifiedVideoSource.LocalPath(
                path = trimmed,
                basePath = basePath?.trim()?.ifBlank { null },
            )
        }
        val isWinDrive = windowsDriveRegex.containsMatchIn(trimmed)
        if (!isWinDrive && urlSchemeRegex.containsMatchIn(trimmed)) {
            return ClassifiedVideoSource.Invalid("未対応の動画 URL スキームです")
        }
        if (trimmed.startsWith("/") ||
            trimmed.startsWith("~/") ||
            trimmed.startsWith("~\\") ||
            isWinDrive
        ) {
            return ClassifiedVideoSource.LocalPath(
                path = trimmed,
                basePath = basePath?.trim()?.ifBlank { null },
            )
        }
        val cleanBase = basePath?.trim()?.ifBlank { null }
        if (cleanBase != null) {
            return ClassifiedVideoSource.LocalPath(path = trimmed, basePath = cleanBase)
        }
        return ClassifiedVideoSource.Invalid("相対パスの動画を解決できません")
    }
}

object ImageSourceClassifier {
    private val windowsDriveRegex = Regex("""^[A-Za-z]:[\\/]""")
    private val urlSchemeRegex = Regex("""^[A-Za-z][A-Za-z0-9+.-]*:""")
    private val dataImageBase64Regex = Regex("""^data:(image/[a-zA-Z0-9.+-]+);base64,(.+)$""", RegexOption.DOT_MATCHES_ALL)
    private val videoExtRegex = Regex("""\.(?:mp4|webm|mov)(?:[?#].*)?$""", RegexOption.IGNORE_CASE)

    fun isVideoPathOrUrl(raw: String?): Boolean {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty()) return false
        if (trimmed.startsWith("data:video/", ignoreCase = true)) return true
        return videoExtRegex.containsMatchIn(trimmed)
    }

    fun classify(rawSrc: String?, basePath: String? = null): ClassifiedImageSource {
        val trimmed = rawSrc?.trim().orEmpty()
        if (trimmed.isEmpty()) {
            return ClassifiedImageSource.Invalid("画像パスが空です")
        }
        if (isVideoPathOrUrl(trimmed)) {
            return ClassifiedImageSource.VideoMedia(trimmed)
        }
        if (trimmed.startsWith("http://", ignoreCase = true) ||
            trimmed.startsWith("https://", ignoreCase = true)
        ) {
            return ClassifiedImageSource.RemoteUrl(trimmed)
        }
        if (trimmed.startsWith("//") && trimmed.length > 2 && trimmed[2] != '/') {
            return ClassifiedImageSource.RemoteUrl("https:$trimmed")
        }
        val dataMatch = dataImageBase64Regex.matchEntire(trimmed)
        if (dataMatch != null) {
            return ClassifiedImageSource.DataUrl(
                mimeType = dataMatch.groupValues[1].lowercase(),
                base64Data = dataMatch.groupValues[2].replace(Regex("\\s+"), ""),
            )
        }
        if (trimmed.startsWith("file://", ignoreCase = true)) {
            return ClassifiedImageSource.LocalPath(path = trimmed, basePath = basePath?.trim()?.ifBlank { null })
        }
        val isWinDrive = windowsDriveRegex.containsMatchIn(trimmed)
        if (!isWinDrive && urlSchemeRegex.containsMatchIn(trimmed)) {
            return ClassifiedImageSource.Invalid("未対応の画像 URL スキームです")
        }
        if (trimmed.startsWith("/") ||
            trimmed.startsWith("~/") ||
            trimmed.startsWith("~\\") ||
            isWinDrive
        ) {
            return ClassifiedImageSource.LocalPath(path = trimmed, basePath = basePath?.trim()?.ifBlank { null })
        }
        val cleanBase = basePath?.trim()?.ifBlank { null }
        if (cleanBase != null) {
            return ClassifiedImageSource.LocalPath(path = trimmed, basePath = cleanBase)
        }
        return ClassifiedImageSource.Invalid("相対パスの画像を解決できません")
    }

    fun extractDisplayFileName(rawSrc: String): String {
        val cleaned = rawSrc.trim().substringBefore('#').substringBefore('?')
        val last = cleaned.substringAfterLast('/').substringAfterLast('\\')
        return last.ifBlank { cleaned }
    }
}

sealed interface SseEvent {
    data object Opened : SseEvent
    data class SnapshotReceived(val snapshot: AppSnapshot) : SseEvent
    data class Disconnected(val reason: String, val unauthorized: Boolean = false) : SseEvent
}

data class ConnectionTestResult(
    val ok: Boolean,
    val health: HealthResponse? = null,
    val snapshot: AppSnapshot? = null,
    val message: String,
)

data class StreamedRemoteResource(
    val inputStream: InputStream,
    val mimeType: String,
    val charset: String?,
    val contentLength: Long = -1L,
)

sealed interface RemoteRawStreamResult {
    data class Success(val resource: StreamedRemoteResource) : RemoteRawStreamResult
    data class Error(val statusCode: Int, val message: String) : RemoteRawStreamResult
}

class ApiHttpException(
    val statusCode: Int,
    val response: ApiActionResponse?,
    message: String,
) : IOException(message)

class ConductorApiClient(
    restConnectTimeoutMs: Long = 8_000L,
    restReadTimeoutMs: Long = 25_000L,
    restWriteTimeoutMs: Long = 15_000L,
    landReadTimeoutMs: Long = 60_000L,
    sseReadTimeoutMs: Long = 40_000L,
    healthTimeoutMs: Long = 4_000L,
) {
    @OptIn(ExperimentalSerializationApi::class)
    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
        coerceInputValues = true
        encodeDefaults = true
        explicitNulls = false
    }

    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()

    private val restClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(restConnectTimeoutMs, TimeUnit.MILLISECONDS)
        .readTimeout(restReadTimeoutMs, TimeUnit.MILLISECONDS)
        .writeTimeout(restWriteTimeoutMs, TimeUnit.MILLISECONDS)
        .callTimeout(restReadTimeoutMs + restConnectTimeoutMs, TimeUnit.MILLISECONDS)
        .retryOnConnectionFailure(true)
        .protocols(listOf(Protocol.HTTP_1_1))
        .build()

    private val uploadClient: OkHttpClient = restClient.newBuilder()
        .writeTimeout(60_000L, TimeUnit.MILLISECONDS)
        .readTimeout(45_000L, TimeUnit.MILLISECONDS)
        .callTimeout(110_000L, TimeUnit.MILLISECONDS)
        .build()

    private val landClient: OkHttpClient = restClient.newBuilder()
        .readTimeout(landReadTimeoutMs, TimeUnit.MILLISECONDS)
        .callTimeout(landReadTimeoutMs + restConnectTimeoutMs, TimeUnit.MILLISECONDS)
        .build()

    // Dedicated client for fetching remote & companion-server media images (no total callTimeout for large images).
    private val mediaClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(restConnectTimeoutMs, TimeUnit.MILLISECONDS)
        .readTimeout(60_000L, TimeUnit.MILLISECONDS)
        .retryOnConnectionFailure(true)
        .followRedirects(true)
        .build()

    // Dedicated streaming client for raw local files & HTML preview subresources (no size cap, no total callTimeout).
    private val fileStreamClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(restConnectTimeoutMs, TimeUnit.MILLISECONDS)
        .readTimeout(60_000L, TimeUnit.MILLISECONDS)
        .retryOnConnectionFailure(true)
        .followRedirects(false)
        .followSslRedirects(false)
        .protocols(listOf(Protocol.HTTP_1_1))
        .build()

    // Streaming client for ExoPlayer video Range playback (no total callTimeout so long videos stream cleanly).
    private val videoStreamClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(restConnectTimeoutMs, TimeUnit.MILLISECONDS)
        .readTimeout(30_000L, TimeUnit.MILLISECONDS)
        .retryOnConnectionFailure(true)
        .followRedirects(true)
        .protocols(listOf(Protocol.HTTP_1_1))
        .build()

    // Server sends `: ping\n\n` every 15s; a finite readTimeout detects half-open/stalled sockets
    // after network switches or sleep instead of hanging indefinitely.
    private val sseClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(restConnectTimeoutMs, TimeUnit.MILLISECONDS)
        .readTimeout(sseReadTimeoutMs, TimeUnit.MILLISECONDS)
        .retryOnConnectionFailure(true)
        .protocols(listOf(Protocol.HTTP_1_1))
        .build()

    // Dedicated short-timeout client for Tailnet multi-node health & auth probes.
    // Redirects are disabled to prevent Bearer token leakage or SSRF to unintended hosts.
    private val healthClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(healthTimeoutMs, TimeUnit.MILLISECONDS)
        .readTimeout(healthTimeoutMs, TimeUnit.MILLISECONDS)
        .writeTimeout(healthTimeoutMs, TimeUnit.MILLISECONDS)
        .callTimeout(healthTimeoutMs + 1_000L, TimeUnit.MILLISECONDS)
        .retryOnConnectionFailure(false)
        .followRedirects(false)
        .followSslRedirects(false)
        .protocols(listOf(Protocol.HTTP_1_1))
        .build()

    fun close() {
        restClient.connectionPool.evictAll()
        healthClient.connectionPool.evictAll()
        mediaClient.connectionPool.evictAll()
        fileStreamClient.connectionPool.evictAll()
        videoStreamClient.connectionPool.evictAll()
        sseClient.connectionPool.evictAll()
    }

    fun getVideoStreamClient(): OkHttpClient = videoStreamClient

    fun buildMediaImageUrl(
        config: ConnectionConfig,
        localPath: String,
        basePath: String? = null,
    ): String {
        val base = baseUrl(config)
        val parsed = "$base/api/media/image".toHttpUrlOrNull()
            ?: throw IllegalArgumentException("サーバー URL が不正です: $base")
        val builder = parsed.newBuilder()
            .addQueryParameter("path", localPath)
        if (!basePath.isNullOrBlank()) {
            builder.addQueryParameter("base", basePath)
        }
        return builder.build().toString()
    }

    fun buildMediaVideoUrl(
        config: ConnectionConfig,
        localPath: String,
        basePath: String? = null,
        format: String? = null,
    ): String {
        val base = baseUrl(config)
        val parsed = "$base/api/media/video".toHttpUrlOrNull()
            ?: throw IllegalArgumentException("サーバー URL が不正です: $base")
        val builder = parsed.newBuilder()
            .addQueryParameter("path", localPath)
        if (!basePath.isNullOrBlank()) {
            builder.addQueryParameter("base", basePath)
        }
        if (!format.isNullOrBlank()) {
            builder.addQueryParameter("format", format)
        }
        return builder.build().toString()
    }

    fun buildMediaFileUrl(
        config: ConnectionConfig,
        localPath: String,
        basePath: String? = null,
        contentMode: String? = null,
    ): String {
        val base = baseUrl(config)
        val parsed = "$base/api/media/file".toHttpUrlOrNull()
            ?: throw IllegalArgumentException("サーバー URL が不正です: $base")
        val builder = parsed.newBuilder()
            .addQueryParameter("path", localPath)
        if (!basePath.isNullOrBlank()) {
            builder.addQueryParameter("base", basePath)
        }
        if (!contentMode.isNullOrBlank()) {
            builder.addQueryParameter("content", contentMode)
        }
        return builder.build().toString()
    }

    fun buildMediaRawFileUrl(
        config: ConnectionConfig,
        localPath: String,
        basePath: String? = null,
    ): String {
        val base = baseUrl(config)
        val parsed = "$base/api/media/file-raw".toHttpUrlOrNull()
            ?: throw IllegalArgumentException("サーバー URL が不正です: $base")
        val builder = parsed.newBuilder()
            .addQueryParameter("path", localPath)
        if (!basePath.isNullOrBlank()) {
            builder.addQueryParameter("base", basePath)
        }
        return builder.build().toString()
    }

    fun buildMediaRawAssetUrl(
        config: ConnectionConfig,
        relativePath: String,
        basePath: String,
    ): String {
        val base = baseUrl(config)
        val parsed = "$base/api/media/raw".toHttpUrlOrNull()
            ?: throw IllegalArgumentException("サーバー URL が不正です: $base")
        return parsed.newBuilder()
            .addQueryParameter("path", relativePath)
            .addQueryParameter("base", basePath)
            .build()
            .toString()
    }

    private fun parseMimeAndCharset(rawContentType: String?): Pair<String, String?> {
        val rawCt = rawContentType?.trim().orEmpty()
        val mimeType = rawCt.substringBefore(';').trim().ifEmpty { "application/octet-stream" }
        val charset = rawCt.split(';')
            .drop(1)
            .map { it.trim() }
            .firstOrNull { it.startsWith("charset=", ignoreCase = true) }
            ?.substringAfter('=')
            ?.trim()
            ?.trim('"', '\'')
            ?.ifEmpty { null }
        return mimeType to charset
    }

    /**
     * Opens a streaming HTTP connection to `/api/media/file-raw` without buffering the
     * response body into memory. Intended for WebView `shouldInterceptRequest` so multi-MB
     * standalone HTML reports (8MB-100MB+) stream directly into Chromium.
     */
    fun openRemoteRawFileStreamBlocking(
        config: ConnectionConfig?,
        localPath: String,
        basePath: String? = null,
    ): RemoteRawStreamResult {
        if (config == null || !config.isConfigured) {
            return RemoteRawStreamResult.Error(0, "サーバー未接続のためローカルファイルを開けません")
        }
        val cleanPath = localPath.trim()
        if (cleanPath.isEmpty()) {
            return RemoteRawStreamResult.Error(400, "ファイルパスが空です")
        }
        return try {
            val url = buildMediaRawFileUrl(
                config = config,
                localPath = cleanPath,
                basePath = basePath?.trim()?.ifBlank { null },
            )
            val req = Request.Builder()
                .url(url)
                .header("Authorization", "Bearer ${config.bearerToken.trim()}")
                .get()
                .build()
            val res = fileStreamClient.newCall(req).execute()
            if (!res.isSuccessful) {
                val errBody = res.use { it.body?.string().orEmpty() }
                val msg = when (res.code) {
                    401 -> "認証エラー (401): 再接続してください"
                    403 -> extractError(errBody, "ファイルへのアクセスが拒否されました (403)")
                    404 -> extractError(errBody, "ファイルが見つかりません (404)")
                    else -> extractError(errBody, "HTTP ${res.code}")
                }
                return RemoteRawStreamResult.Error(res.code, msg)
            }
            val body = res.body
            if (body == null) {
                res.close()
                return RemoteRawStreamResult.Error(500, "ファイルレスポンスが空です")
            }
            val (mimeType, charset) = parseMimeAndCharset(res.header("Content-Type"))
            val responseBoundStream = object : FilterInputStream(body.byteStream()) {
                override fun close() {
                    try {
                        super.close()
                    } finally {
                        res.close()
                    }
                }
            }
            RemoteRawStreamResult.Success(
                StreamedRemoteResource(
                    inputStream = responseBoundStream,
                    mimeType = mimeType,
                    charset = charset,
                    contentLength = body.contentLength(),
                ),
            )
        } catch (err: Throwable) {
            RemoteRawStreamResult.Error(0, err.message ?: "ローカルファイルの取得に失敗しました")
        }
    }

    /**
     * Opens a streaming HTTP connection to `/api/media/raw` for relative HTML subresources
     * without buffering the entire asset in memory.
     */
    fun openRemoteRawAssetStreamBlocking(
        config: ConnectionConfig?,
        relativePath: String,
        basePath: String,
    ): StreamedRemoteResource? {
        if (config == null || !config.isConfigured) return null
        val cleanRel = relativePath.trim()
        val cleanBase = basePath.trim()
        if (cleanRel.isEmpty() || cleanBase.isEmpty()) return null
        return runCatching {
            val url = buildMediaRawAssetUrl(config, cleanRel, cleanBase)
            val req = Request.Builder()
                .url(url)
                .header("Authorization", "Bearer ${config.bearerToken.trim()}")
                .get()
                .build()
            val res = fileStreamClient.newCall(req).execute()
            if (!res.isSuccessful) {
                res.close()
                return@runCatching null
            }
            val body = res.body
            if (body == null) {
                res.close()
                return@runCatching null
            }
            val (mimeType, charset) = parseMimeAndCharset(res.header("Content-Type"))
            val responseBoundStream = object : FilterInputStream(body.byteStream()) {
                override fun close() {
                    try {
                        super.close()
                    } finally {
                        res.close()
                    }
                }
            }
            StreamedRemoteResource(
                inputStream = responseBoundStream,
                mimeType = mimeType,
                charset = charset,
                contentLength = body.contentLength(),
            )
        }.getOrNull()
    }

    /**
     * Synchronously fetches a relative subresource referenced by an HTML preview document
     * over authenticated `/api/media/raw`. Intended to be called from WebView's background
     * `shouldInterceptRequest` thread.
     */
    fun fetchRemoteRawAssetBlocking(
        config: ConnectionConfig?,
        relativePath: String,
        basePath: String,
    ): FetchedRawAsset? {
        val streamed = openRemoteRawAssetStreamBlocking(config, relativePath, basePath) ?: return null
        return runCatching {
            streamed.inputStream.use { stream ->
                FetchedRawAsset(
                    bytes = stream.readBytes(),
                    mimeType = streamed.mimeType,
                    charset = streamed.charset,
                )
            }
        }.getOrNull()
    }

    suspend fun fetchRemoteFile(
        config: ConnectionConfig?,
        rawPath: String,
        basePath: String? = null,
        contentMode: String? = null,
    ): Result<RemoteFileResponse> = withContext(Dispatchers.IO) {
        runCatching {
            if (config == null || !config.isConfigured) {
                throw IOException("サーバー未接続のためローカルファイルを開けません")
            }
            val url = buildMediaFileUrl(
                config = config,
                localPath = rawPath.trim(),
                basePath = basePath?.trim()?.ifBlank { null },
                contentMode = contentMode?.trim()?.ifBlank { null },
            )
            val req = Request.Builder()
                .url(url)
                .header("Authorization", "Bearer ${config.bearerToken.trim()}")
                .get()
                .build()
            fileStreamClient.newCall(req).execute().use { res ->
                val body = res.body?.string().orEmpty()
                if (!res.isSuccessful) {
                    val msg = when (res.code) {
                        401 -> "認証エラー (401): 再接続してください"
                        403 -> extractError(body, "ファイルへのアクセスが拒否されました (403)")
                        404 -> extractError(body, "ファイルが見つかりません (404)")
                        else -> extractError(body, "HTTP ${res.code}")
                    }
                    throw IOException(msg)
                }
                val parsed = json.decodeFromString<RemoteFileResponse>(body)
                if (!parsed.ok) {
                    throw IOException(parsed.error ?: "ファイルを読み込めませんでした")
                }
                parsed
            }
        }
    }

    fun resolveVideoPlaybackTarget(
        config: ConnectionConfig?,
        rawSrc: String,
        basePath: String? = null,
    ): Result<VideoPlaybackTarget> = runCatching {
        val displayFileName = ImageSourceClassifier.extractDisplayFileName(rawSrc)
        val formatBadge = VideoSourceClassifier.extractFormatBadge(rawSrc)
        when (val classified = VideoSourceClassifier.classify(rawSrc, basePath)) {
            is ClassifiedVideoSource.Invalid -> throw IOException(classified.reason)
            is ClassifiedVideoSource.DataUrl -> VideoPlaybackTarget.InlineData(
                mimeType = classified.mimeType,
                base64Data = classified.base64Data,
                displayFileName = displayFileName.ifBlank { "video.${formatBadge.lowercase()}" },
                formatBadge = formatBadge,
            )

            is ClassifiedVideoSource.RemoteUrl -> VideoPlaybackTarget.HttpStream(
                url = classified.url,
                headers = emptyMap(),
                requiresConductorAuth = false,
                displayFileName = displayFileName,
                formatBadge = formatBadge,
            )

            is ClassifiedVideoSource.LocalPath -> {
                if (config == null || !config.isConfigured) {
                    throw IOException("サーバー未接続のためローカル動画を再生できません")
                }
                // Request H.264 MP4 compatibility stream for .webm so MediaMetadataRetriever thumbnails,
                // duration, seeking, and hardware decoding work reliably across all Android devices.
                val preferMp4Compat = formatBadge == "WEBM"
                val url = buildMediaVideoUrl(
                    config = config,
                    localPath = classified.path,
                    basePath = classified.basePath,
                    format = if (preferMp4Compat) "mp4" else null,
                )
                val fallbackUrl = when (formatBadge) {
                    "WEBM" -> buildMediaVideoUrl(
                        config = config,
                        localPath = classified.path,
                        basePath = classified.basePath,
                        format = "raw",
                    )
                    "MOV" -> buildMediaVideoUrl(
                        config = config,
                        localPath = classified.path,
                        basePath = classified.basePath,
                        format = "mp4",
                    )
                    else -> null
                }
                VideoPlaybackTarget.HttpStream(
                    url = url,
                    headers = mapOf("Authorization" to "Bearer ${config.bearerToken.trim()}"),
                    requiresConductorAuth = true,
                    displayFileName = displayFileName,
                    formatBadge = formatBadge,
                    fallbackUrl = fallbackUrl,
                )
            }
        }
    }

    suspend fun fetchImageBytes(
        config: ConnectionConfig?,
        rawSrc: String,
        basePath: String? = null,
    ): Result<FetchedImageBytes> = withContext(Dispatchers.IO) {
        runCatching {
            when (val classified = ImageSourceClassifier.classify(rawSrc, basePath)) {
                is ClassifiedImageSource.Invalid -> throw IOException(classified.reason)
                is ClassifiedImageSource.VideoMedia -> throw IOException("動画ファイルは画像として表示できません")
                is ClassifiedImageSource.DataUrl -> {
                    val bytes = Base64.getDecoder().decode(classified.base64Data)
                    if (bytes.isEmpty()) throw IOException("画像データが空です")
                    FetchedImageBytes(
                        bytes = bytes,
                        contentType = classified.mimeType,
                        sourceLabel = "inline-image",
                    )
                }

                is ClassifiedImageSource.RemoteUrl -> {
                    val req = Request.Builder()
                        .url(classified.url)
                        .get()
                        .build()
                    executeImageRequest(req, classified.url)
                }

                is ClassifiedImageSource.LocalPath -> {
                    if (config == null || !config.isConfigured) {
                        throw IOException("サーバー未接続のためローカル画像を読み込めません")
                    }
                    val url = buildMediaImageUrl(
                        config = config,
                        localPath = classified.path,
                        basePath = classified.basePath,
                    )
                    val req = Request.Builder()
                        .url(url)
                        .header("Authorization", "Bearer ${config.bearerToken.trim()}")
                        .get()
                        .build()
                    executeImageRequest(req, classified.path)
                }
            }
        }
    }

    private fun executeImageRequest(req: Request, sourceLabel: String): FetchedImageBytes {
        mediaClient.newCall(req).execute().use { res ->
            val contentType = res.header("Content-Type")?.substringBefore(';')?.trim()?.lowercase()
            if (!res.isSuccessful) {
                val errBody = res.body?.string().orEmpty()
                val msg = when (res.code) {
                    401 -> "認証エラー (401)"
                    403 -> extractError(errBody, "アクセスが拒否されました (403)")
                    404 -> extractError(errBody, "画像ファイルが見つかりません (404)")
                    else -> extractError(errBody, "HTTP ${res.code}")
                }
                throw IOException(msg)
            }
            val bytes = res.body?.bytes() ?: throw IOException("画像データが空です")
            if (bytes.isEmpty()) {
                throw IOException("画像データが空です")
            }
            return FetchedImageBytes(
                bytes = bytes,
                contentType = contentType,
                sourceLabel = sourceLabel,
            )
        }
    }

    private fun baseUrl(config: ConnectionConfig): String =
        ConnectUriParser.normalizeServerUrl(config.serverUrl)

    private fun authRequestBuilder(config: ConnectionConfig, path: String): Request.Builder =
        Request.Builder()
            .url("${baseUrl(config)}$path")
            .header("Authorization", "Bearer ${config.bearerToken.trim()}")

    suspend fun checkHealth(serverUrl: String): Result<HealthResponse> = withContext(Dispatchers.IO) {
        runCatching {
            val normalized = ConnectUriParser.normalizeServerUrl(serverUrl)
            require(normalized.isNotBlank()) { "サーバー URL を入力してください" }
            val req = Request.Builder().url("$normalized/api/health").get().build()
            restClient.newCall(req).execute().use { res ->
                val body = res.body?.string().orEmpty()
                if (!res.isSuccessful) {
                    throw IOException("HTTP ${res.code}: $body")
                }
                json.decodeFromString<HealthResponse>(body)
            }
        }
    }

    suspend fun fetchSnapshot(config: ConnectionConfig): Result<AppSnapshot> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = authRequestBuilder(config, "/api/snapshot").get().build()
                restClient.newCall(req).execute().use { res ->
                    val body = res.body?.string().orEmpty()
                    if (res.code == 401) {
                        throw SecurityException("認証エラー (401): Bearer Token を確認してください")
                    }
                    if (!res.isSuccessful) {
                        throw IOException(extractError(body, "HTTP ${res.code}"))
                    }
                    json.decodeFromString<AppSnapshot>(body)
                }
            }
        }

    suspend fun fetchBrowserTabs(config: ConnectionConfig): Result<BrowserTabsResponse> =
        withContext(Dispatchers.IO) {
            runCatching {
                val req = authRequestBuilder(config, "/api/browser/tabs").get().build()
                restClient.newCall(req).execute().use { res ->
                    val body = res.body?.string().orEmpty()
                    if (res.code == 401) {
                        throw SecurityException("認証エラー (401): Bearer Token を確認してください")
                    }
                    if (!res.isSuccessful) {
                        throw IOException(extractError(body, "HTTP ${res.code}"))
                    }
                    json.decodeFromString<BrowserTabsResponse>(body)
                }
            }
        }

    suspend fun testConnection(config: ConnectionConfig): ConnectionTestResult {
        val healthResult = checkHealth(config.serverUrl)
        val health = healthResult.getOrElse { err ->
            return ConnectionTestResult(
                ok = false,
                message = "サーバーに到達できません: ${err.message ?: "ネットワークエラー"}",
            )
        }
        val snapResult = fetchSnapshot(config)
        val snap = snapResult.getOrElse { err ->
            return ConnectionTestResult(
                ok = false,
                health = health,
                message = err.message ?: "スナップショット取得に失敗しました",
            )
        }
        val hostLabel = health.hostname.ifBlank { health.tailscaleIp ?: config.serverUrl }
        return ConnectionTestResult(
            ok = true,
            health = health,
            snapshot = snap,
            message = "接続成功 ($hostLabel · Projects: ${snap.projects.size}, Tasks: ${snap.tasks.size})",
        )
    }

    /**
     * Probes a registered Tailnet node matching desktop `TailnetConnectionManager.checkNodeHealth`:
     * 1. Enforces Tailnet host boundary unless `allowNonTailnet` is explicitly enabled.
     * 2. Calls unauthenticated `GET /api/health` (no redirects) and measures latency.
     * 3. Verifies Bearer authentication via `GET /api/snapshot` (distinguishing `ONLINE`, `AUTH_ERROR`, `OFFLINE`).
     */
    suspend fun checkNodeHealth(node: TailnetNode): TailnetNodeHealth = withContext(Dispatchers.IO) {
        val checkedAt = TailnetNodeRegistryLogic.nowIso()
        if (!node.isTailnetBoundary && !node.allowNonTailnet) {
            return@withContext TailnetNodeHealth(
                state = TailnetNodeHealthState.OFFLINE,
                checkedAt = checkedAt,
                authenticated = false,
                error = "Tailnet 境界外のホスト \"${node.host}\" への接続がブロックされました（外部ホスト許可が必要です）",
            )
        }

        val base = node.baseUrl
        val startMs = System.currentTimeMillis()
        val healthParsed: HealthResponse
        val latencyMs: Long

        try {
            val healthReq = Request.Builder()
                .url("$base/api/health")
                .header("Accept", "application/json, */*")
                .get()
                .build()
            healthClient.newCall(healthReq).execute().use { res ->
                latencyMs = (System.currentTimeMillis() - startMs).coerceAtLeast(1L)
                if (res.code in 300..399) {
                    return@withContext TailnetNodeHealth(
                        state = TailnetNodeHealthState.OFFLINE,
                        checkedAt = checkedAt,
                        latencyMs = latencyMs,
                        authenticated = null,
                        error = "リダイレクト応答 (HTTP ${res.code}) はセキュリティのため拒否されました",
                    )
                }
                val body = res.body?.string().orEmpty()
                val decoded = runCatching { json.decodeFromString<HealthResponse>(body) }.getOrNull()
                if (res.code != 200 || decoded == null || !decoded.ok) {
                    return@withContext TailnetNodeHealth(
                        state = TailnetNodeHealthState.OFFLINE,
                        checkedAt = checkedAt,
                        latencyMs = latencyMs,
                        service = decoded?.service?.takeIf { it.isNotBlank() },
                        version = decoded?.version?.takeIf { it.isNotBlank() },
                        hostname = decoded?.hostname?.takeIf { it.isNotBlank() },
                        tailscaleIp = decoded?.tailscaleIp?.takeIf { it.isNotBlank() },
                        magicDnsName = decoded?.magicDnsName?.takeIf { it.isNotBlank() },
                        capabilities = decoded?.capabilities,
                        authenticated = null,
                        error = "ヘルスチェック応答が不正です (HTTP ${res.code})",
                    )
                }
                healthParsed = decoded
            }
        } catch (err: Exception) {
            val elapsed = (System.currentTimeMillis() - startMs).coerceAtLeast(1L)
            return@withContext TailnetNodeHealth(
                state = TailnetNodeHealthState.OFFLINE,
                checkedAt = checkedAt,
                latencyMs = elapsed,
                authenticated = false,
                error = TailnetEndpointLogic.redactSecrets(
                    err.message ?: "サーバーに到達できません",
                    listOf(node.token),
                ),
            )
        }

        var authenticated = false
        var finalState = TailnetNodeHealthState.ONLINE
        var authError: String? = null

        try {
            val snapReq = Request.Builder()
                .url("$base/api/snapshot")
                .header("Accept", "application/json, */*")
                .header("Authorization", "Bearer ${node.token.trim()}")
                .get()
                .build()
            healthClient.newCall(snapReq).execute().use { res ->
                if (res.code in 300..399) {
                    authenticated = false
                    finalState = TailnetNodeHealthState.OFFLINE
                    authError = "リダイレクト応答 (HTTP ${res.code}) は拒否されました"
                } else if (res.code == 200) {
                    val body = res.body?.string().orEmpty()
                    val decodedSnap = runCatching { json.decodeFromString<AppSnapshot>(body) }.getOrNull()
                    if (decodedSnap != null) {
                        authenticated = true
                        finalState = TailnetNodeHealthState.ONLINE
                    } else {
                        authenticated = false
                        finalState = TailnetNodeHealthState.OFFLINE
                        authError = "スナップショット応答を解析できませんでした"
                    }
                } else if (res.code == 401 || res.code == 403) {
                    authenticated = false
                    finalState = TailnetNodeHealthState.AUTH_ERROR
                    authError = "認証エラー (HTTP ${res.code}): Bearer Token を確認してください"
                } else {
                    authenticated = false
                    finalState = TailnetNodeHealthState.OFFLINE
                    authError = "スナップショット確認に失敗しました (HTTP ${res.code})"
                }
            }
        } catch (err: Exception) {
            authenticated = false
            finalState = TailnetNodeHealthState.OFFLINE
            authError = TailnetEndpointLogic.redactSecrets(
                err.message ?: "スナップショット確認に失敗しました",
                listOf(node.token),
            )
        }

        TailnetNodeHealth(
            state = finalState,
            checkedAt = checkedAt,
            latencyMs = latencyMs,
            service = healthParsed.service.takeIf { it.isNotBlank() },
            version = healthParsed.version.takeIf { it.isNotBlank() },
            hostname = healthParsed.hostname.takeIf { it.isNotBlank() },
            tailscaleIp = healthParsed.tailscaleIp?.takeIf { it.isNotBlank() },
            magicDnsName = healthParsed.magicDnsName?.takeIf { it.isNotBlank() },
            capabilities = healthParsed.capabilities,
            authenticated = authenticated,
            error = authError,
        )
    }

    fun openSnapshotSse(config: ConnectionConfig): Flow<SseEvent> = callbackFlow {
        val request = authRequestBuilder(config, "/api/events")
            .header("Accept", "text/event-stream")
            .header("Cache-Control", "no-cache")
            .get()
            .build()

        val listener = object : EventSourceListener() {
            override fun onOpen(eventSource: EventSource, response: Response) {
                trySend(SseEvent.Opened)
            }

            override fun onEvent(
                eventSource: EventSource,
                id: String?,
                type: String?,
                data: String,
            ) {
                if (type == null || type == "snapshot") {
                    runCatching { json.decodeFromString<AppSnapshot>(data) }
                        .onSuccess { trySend(SseEvent.SnapshotReceived(it)) }
                        .onFailure { err ->
                            trySend(
                                SseEvent.Disconnected(
                                    reason = "スナップショット解析エラー: ${err.message ?: "不明な形式"}",
                                ),
                            )
                            eventSource.cancel()
                            close()
                        }
                }
            }

            override fun onClosed(eventSource: EventSource) {
                trySend(SseEvent.Disconnected("SSE ストリームが終了しました"))
                close()
            }

            override fun onFailure(eventSource: EventSource, t: Throwable?, response: Response?) {
                val unauthorized = response?.code == 401
                val reason = when {
                    unauthorized -> "認証エラー (401): Bearer Token が無効です"
                    response != null -> "HTTP ${response.code}"
                    else -> t?.message ?: "SSE 接続が切断されました"
                }
                trySend(SseEvent.Disconnected(reason, unauthorized = unauthorized))
                close()
            }
        }

        val source = EventSources.createFactory(sseClient).newEventSource(request, listener)
        awaitClose {
            source.cancel()
        }
    }.buffer(capacity = 4, onBufferOverflow = BufferOverflow.DROP_OLDEST)

    suspend fun sendMessage(
        config: ConnectionConfig,
        text: String,
        mentions: List<ExplicitMentionTarget>,
        attachments: List<ChatAttachment> = emptyList(),
        chatSessionId: String? = null,
        clientMessageId: String? = null,
    ): Result<ApiActionResponse> = postAction(
        config = config,
        path = "/api/chat/send",
        payload = json.encodeToString(
            ChatSendRequest(
                text = text,
                explicitMentions = mentions,
                attachments = attachments,
                chatSessionId = chatSessionId?.trim()?.takeIf { it.isNotEmpty() },
                clientMessageId = clientMessageId?.trim()?.takeIf { it.isNotEmpty() },
            ),
        ),
        client = if (attachments.isNotEmpty()) uploadClient else restClient,
    )

    suspend fun fetchAttachmentImage(
        config: ConnectionConfig,
        attachmentId: String,
    ): Result<ByteArray> = withContext(Dispatchers.IO) {
        runCatching {
            val encodedId = URLEncoder.encode(attachmentId.trim(), "UTF-8").replace("+", "%20")
            val req = authRequestBuilder(config, "/api/attachments/$encodedId")
                .header("Accept", "image/*")
                .get()
                .build()
            restClient.newCall(req).execute().use { res ->
                if (!res.isSuccessful) {
                    val errBody = res.body?.string().orEmpty()
                    throw IOException(extractError(errBody, "HTTP ${res.code}"))
                }
                val bytes = res.body?.bytes() ?: throw IOException("画像データが空です")
                if (bytes.isEmpty()) {
                    throw IOException("画像データが空です")
                }
                bytes
            }
        }
    }

    suspend fun stopChat(config: ConnectionConfig, messageId: String? = null): Result<ApiActionResponse> =
        postAction(
            config = config,
            path = "/api/chat/stop",
            payload = json.encodeToString(ChatStopRequest(messageId = messageId)),
        )

    suspend fun newChat(config: ConnectionConfig): Result<ApiActionResponse> =
        postAction(config = config, path = "/api/chat/new", payload = "{}")

    suspend fun selectChatSession(
        config: ConnectionConfig,
        sessionId: String,
    ): Result<ApiActionResponse> = postAction(
        config = config,
        path = "/api/chat/session",
        payload = json.encodeToString(ChatSessionSelectRequest(sessionId = sessionId.trim())),
    )

    suspend fun getTaskDetail(
        config: ConnectionConfig,
        taskId: String,
        skipGit: Boolean = false,
    ): Result<TaskDetailResponse> =
        withContext(Dispatchers.IO) {
            runCatching {
                val encodedId = encodePathSegment(taskId)
                val suffix = if (skipGit) "?skipGit=1" else ""
                val req = authRequestBuilder(config, "/api/tasks/$encodedId$suffix").get().build()
                restClient.newCall(req).execute().use { res ->
                    val body = res.body?.string().orEmpty()
                    if (!res.isSuccessful) {
                        throw IOException(extractError(body, "HTTP ${res.code}"))
                    }
                    json.decodeFromString<TaskDetailResponse>(body)
                }
            }
        }

    suspend fun updateTaskStatus(
        config: ConnectionConfig,
        taskId: String,
        status: String,
        force: Boolean = false,
    ): Result<ApiActionResponse> = postAction(
        config = config,
        path = "/api/tasks/${encodePathSegment(taskId)}/status",
        payload = json.encodeToString(TaskStatusRequest(status = status, force = force)),
    )

    suspend fun stopTask(config: ConnectionConfig, taskId: String): Result<ApiActionResponse> =
        postAction(config = config, path = "/api/tasks/${encodePathSegment(taskId)}/stop", payload = "{}")

    suspend fun landTask(
        config: ConnectionConfig,
        taskId: String,
        createPr: Boolean = false,
    ): Result<ApiActionResponse> = postAction(
        config = config,
        path = "/api/tasks/${encodePathSegment(taskId)}/land",
        payload = json.encodeToString(TaskLandRequest(createPr = createPr)),
        client = landClient,
    )

    suspend fun syncTaskLandStatus(
        config: ConnectionConfig,
        taskId: String,
    ): Result<ApiActionResponse> = postAction(
        config = config,
        path = "/api/tasks/${encodePathSegment(taskId)}/sync-land",
        payload = "{}",
    )

    private fun encodePathSegment(raw: String): String =
        URLEncoder.encode(raw.trim(), "UTF-8").replace("+", "%20")

    private suspend fun postAction(
        config: ConnectionConfig,
        path: String,
        payload: String,
        client: OkHttpClient = restClient,
    ): Result<ApiActionResponse> = withContext(Dispatchers.IO) {
        runCatching {
            val req = authRequestBuilder(config, path)
                .post(payload.toRequestBody(jsonMediaType))
                .build()
            client.newCall(req).execute().use { res ->
                val body = res.body?.string().orEmpty()
                val parsed = runCatching { json.decodeFromString<ApiActionResponse>(body) }.getOrNull()
                if (!res.isSuccessful) {
                    val errMsg = parsed?.error ?: parsed?.message ?: "HTTP ${res.code}"
                    throw ApiHttpException(statusCode = res.code, response = parsed, message = errMsg)
                }
                parsed ?: ApiActionResponse(ok = true)
            }
        }
    }

    private fun extractError(body: String, fallback: String): String {
        val parsed = runCatching { json.decodeFromString<ApiActionResponse>(body) }.getOrNull()
        return parsed?.error ?: parsed?.message ?: fallback
    }
}
