package dev.conductor.mobile.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import java.net.URI
import java.time.Instant
import java.util.UUID

const val DEFAULT_TAILNET_PORT: Int = 4789
const val MAX_TAILNET_NODES: Int = 64

@Serializable
enum class TailnetEndpointScheme(val wireValue: String) {
    @SerialName("http")
    HTTP("http"),

    @SerialName("https")
    HTTPS("https"),
    ;

    companion object {
        fun normalize(raw: String?, fallback: TailnetEndpointScheme = HTTP): TailnetEndpointScheme {
            val cleaned = raw?.trim()?.lowercase()?.removeSuffix(":").orEmpty()
            return when (cleaned) {
                "https" -> HTTPS
                "http" -> HTTP
                else -> fallback
            }
        }
    }
}

enum class TailnetHostKind(val displayLabel: String) {
    TAILSCALE_IP("Tailscale IP"),
    TAILSCALE_IPV6("Tailscale IPv6"),
    MAGICDNS("MagicDNS"),
    LAN("LAN"),
    LOOPBACK("Loopback"),
    EXTERNAL("外部ホスト"),
    ;

    val isWithinTailnetBoundary: Boolean
        get() = this != EXTERNAL
}

enum class TailnetNodeHealthState(val displayLabel: String) {
    UNKNOWN("未確認"),
    CHECKING("確認中…"),
    ONLINE("オンライン"),
    AUTH_ERROR("認証エラー"),
    OFFLINE("オフライン"),
}

data class TailnetNodeHealth(
    val state: TailnetNodeHealthState = TailnetNodeHealthState.UNKNOWN,
    val checkedAt: String? = null,
    val latencyMs: Long? = null,
    val service: String? = null,
    val version: String? = null,
    val hostname: String? = null,
    val tailscaleIp: String? = null,
    val magicDnsName: String? = null,
    val capabilities: ServerCapabilities? = null,
    val authenticated: Boolean? = null,
    val error: String? = null,
)

/**
 * Persisted Tailnet remote Conductor node entry aligned with desktop `TailnetNodeConfig`
 * (`src/shared/tailnet.ts`).
 */
@Serializable
data class TailnetNode(
    val id: String,
    val label: String,
    val host: String,
    val port: Int = DEFAULT_TAILNET_PORT,
    val scheme: TailnetEndpointScheme = TailnetEndpointScheme.HTTP,
    val token: String,
    val allowNonTailnet: Boolean = false,
    val tailscaleIp: String? = null,
    val magicDnsName: String? = null,
    val hostname: String? = null,
    val os: String? = null,
    val addedAt: String = "",
    val updatedAt: String = "",
    val lastConnectedAt: String? = null,
) {
    val baseUrl: String
        get() = TailnetEndpointLogic.buildBaseUrl(scheme, host, port)

    val hostKind: TailnetHostKind
        get() = TailnetEndpointLogic.classifyHost(host)

    val isTailnetBoundary: Boolean
        get() = hostKind.isWithinTailnetBoundary

    val hasToken: Boolean
        get() = token.trim().isNotEmpty()

    val tokenMasked: String
        get() = TailnetEndpointLogic.maskToken(token)

    fun toConnectionConfig(): ConnectionConfig = ConnectionConfig(
        serverUrl = baseUrl,
        bearerToken = token.trim(),
    )
}

data class TailnetNodeUpsertInput(
    val id: String? = null,
    val label: String? = null,
    val host: String? = null,
    val port: Int? = null,
    val scheme: TailnetEndpointScheme? = null,
    val token: String? = null,
    val connectUri: String? = null,
    val allowNonTailnet: Boolean = false,
    val tailscaleIp: String? = null,
    val magicDnsName: String? = null,
    val hostname: String? = null,
    val os: String? = null,
)

enum class TailnetParseErrorCode {
    INVALID_URI,
    INVALID_SCHEME,
    INVALID_HOST,
    INVALID_PORT,
    MISSING_TOKEN,
    OUTSIDE_TAILNET,
}

data class ParsedTailnetEndpoint(
    val scheme: TailnetEndpointScheme,
    val host: String,
    val port: Int,
    val token: String,
    val label: String,
    val hostKind: TailnetHostKind,
    val isTailnetBoundary: Boolean,
    val allowNonTailnet: Boolean,
    val tailscaleIp: String?,
    val magicDnsName: String?,
)

sealed interface TailnetParseResult {
    data class Ok(val value: ParsedTailnetEndpoint) : TailnetParseResult
    data class Error(val code: TailnetParseErrorCode, val message: String) : TailnetParseResult
}

data class TailnetPersistedState(
    val nodes: List<TailnetNode> = emptyList(),
    val activeNodeId: String? = null,
) {
    val activeNode: TailnetNode?
        get() = activeNodeId?.let { id -> nodes.firstOrNull { it.id == id } }

    val activeConnectionConfig: ConnectionConfig
        get() = activeNode?.toConnectionConfig() ?: ConnectionConfig()
}

data class TailnetNodeMutationResult(
    val ok: Boolean,
    val node: TailnetNode? = null,
    val state: TailnetPersistedState,
    val error: String? = null,
    val errorCode: TailnetParseErrorCode? = null,
    val endpointChanged: Boolean = false,
    val wasExistingEndpoint: Boolean = false,
)

/**
 * Pure Kotlin Tailnet host boundary classification, URL/URI parsing, token masking,
 * and secret redaction helpers matching `src/shared/tailnet.ts`.
 */
object TailnetEndpointLogic {
    private val singleLabelHostRegex = Regex("""^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$""", RegexOption.IGNORE_CASE)
    private val validHostnameRegex = Regex(
        """^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$""",
        RegexOption.IGNORE_CASE,
    )
    private val ipv4PartRegex = Regex("""^\d{1,3}$""")
    private val tailscaleIpv6Regex = Regex("""^fd7a:115c:a1e0:""", RegexOption.IGNORE_CASE)
    private val plausibleIpv6Regex = Regex("""^[0-9a-f:.]+$""", RegexOption.IGNORE_CASE)
    private val schemePrefixRegex = Regex("""^[a-z][a-z0-9+.-]*://""", RegexOption.IGNORE_CASE)
    private val forbiddenHostCharsRegex = Regex("""[\s/\\?#@]""")

    private fun parseIpv4Octets(raw: String): IntArray? {
        val parts = raw.trim().split(".")
        if (parts.size != 4) return null
        val octets = IntArray(4)
        for (i in 0 until 4) {
            val part = parts[i]
            if (!ipv4PartRegex.matches(part)) return null
            val num = part.toIntOrNull() ?: return null
            if (num !in 0..255) return null
            octets[i] = num
        }
        return octets
    }

    fun isTailscaleCgnatIpv4(ip: String): Boolean {
        val octets = parseIpv4Octets(ip) ?: return false
        return octets[0] == 100 && octets[1] in 64..127
    }

    fun isPrivateLanIpv4(ip: String): Boolean {
        val octets = parseIpv4Octets(ip) ?: return false
        if (octets[0] == 10) return true
        if (octets[0] == 172 && octets[1] in 16..31) return true
        if (octets[0] == 192 && octets[1] == 168) return true
        return false
    }

    fun isLoopbackIpv4(ip: String): Boolean {
        val octets = parseIpv4Octets(ip) ?: return false
        return octets[0] == 127
    }

    private fun stripIpv6Brackets(raw: String): String {
        val trimmed = raw.trim()
        return if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
            trimmed.substring(1, trimmed.length - 1)
        } else {
            trimmed
        }
    }

    fun isTailscaleIpv6(raw: String): Boolean {
        val stripped = stripIpv6Brackets(raw).lowercase()
        if (!stripped.contains(':')) return false
        return tailscaleIpv6Regex.containsMatchIn(stripped)
    }

    private fun isPlausibleIpv6Literal(raw: String): Boolean {
        val stripped = stripIpv6Brackets(raw)
        if (!stripped.contains(':')) return false
        return plausibleIpv6Regex.matches(stripped)
    }

    fun classifyHost(rawHost: String): TailnetHostKind {
        val cleaned = stripIpv6Brackets(rawHost).trim().trimEnd('.').lowercase()
        if (cleaned.isEmpty()) return TailnetHostKind.EXTERNAL

        if (cleaned == "localhost" || cleaned == "::1" || isLoopbackIpv4(cleaned)) {
            return TailnetHostKind.LOOPBACK
        }

        if (parseIpv4Octets(cleaned) != null) {
            return when {
                isTailscaleCgnatIpv4(cleaned) -> TailnetHostKind.TAILSCALE_IP
                isPrivateLanIpv4(cleaned) -> TailnetHostKind.LAN
                else -> TailnetHostKind.EXTERNAL
            }
        }

        if (isPlausibleIpv6Literal(cleaned)) {
            return when {
                isTailscaleIpv6(cleaned) -> TailnetHostKind.TAILSCALE_IPV6
                cleaned.startsWith("fe80:") || cleaned.startsWith("fc") || cleaned.startsWith("fd") ->
                    TailnetHostKind.LAN
                else -> TailnetHostKind.EXTERNAL
            }
        }

        if (cleaned.endsWith(".ts.net") && cleaned.length > ".ts.net".length) {
            return TailnetHostKind.MAGICDNS
        }
        if (cleaned.endsWith(".local") && cleaned.length > ".local".length) {
            return TailnetHostKind.LAN
        }
        if (singleLabelHostRegex.matches(cleaned)) {
            return TailnetHostKind.MAGICDNS
        }

        return TailnetHostKind.EXTERNAL
    }

    fun classifyDraftHostInput(rawInput: String): TailnetHostKind? {
        val trimmed = rawInput.trim()
        if (trimmed.isEmpty()) return null
        val cleaned = trimmed
            .replace(Regex("""^https?://""", RegexOption.IGNORE_CASE), "")
            .substringBefore('/')
            .let { hostPort ->
                if (hostPort.startsWith("[")) {
                    hostPort.substringBefore(']') + "]"
                } else if (hostPort.count { it == ':' } == 1) {
                    hostPort.substringBefore(':')
                } else {
                    hostPort
                }
            }
            .trim()
        if (cleaned.isEmpty()) return null
        return classifyHost(cleaned)
    }

    fun normalizeHost(rawHost: String): String? {
        val trimmed = rawHost.trim()
        if (trimmed.isEmpty()) return null
        if (forbiddenHostCharsRegex.containsMatchIn(trimmed)) return null

        val unbracketed = stripIpv6Brackets(trimmed).trimEnd('.')
        if (unbracketed.isEmpty()) return null

        if (isPlausibleIpv6Literal(unbracketed)) {
            return unbracketed.lowercase()
        }
        if (parseIpv4Octets(unbracketed) != null) {
            return unbracketed
        }
        if (validHostnameRegex.matches(unbracketed)) {
            return unbracketed.lowercase()
        }
        return null
    }

    fun normalizePort(value: Int?, fallback: Int = DEFAULT_TAILNET_PORT): Int =
        if (value != null && value in 1..65535) value else fallback

    fun buildBaseUrl(scheme: TailnetEndpointScheme, host: String, port: Int): String {
        val hostForUrl = if (host.contains(':') && !host.startsWith("[")) "[$host]" else host
        val isDefaultPort =
            (scheme == TailnetEndpointScheme.HTTP && port == 80) ||
                (scheme == TailnetEndpointScheme.HTTPS && port == 443)
        return if (isDefaultPort) {
            "${scheme.wireValue}://$hostForUrl"
        } else {
            "${scheme.wireValue}://$hostForUrl:$port"
        }
    }

    fun maskToken(token: String?): String {
        val trimmed = token?.trim().orEmpty()
        if (trimmed.isEmpty()) return ""
        if (trimmed.length <= 8) return "••••••••"
        return "${trimmed.take(4)}••••••••${trimmed.takeLast(4)}"
    }

    fun redactSecrets(message: String, tokens: Collection<String>): String {
        var result = message
        for (token in tokens) {
            val trimmed = token.trim()
            if (trimmed.length >= 6) {
                result = result.replace(trimmed, "[REDACTED]")
            }
        }
        return result
    }

    private data class ParsedHttpUrl(
        val scheme: TailnetEndpointScheme,
        val host: String,
        val port: Int,
    )

    private fun parseRawHttpUrl(raw: String): Result<ParsedHttpUrl> {
        val uri = runCatching { URI(raw.trim()) }.getOrNull()
            ?: return Result.failure(ParseException(TailnetParseErrorCode.INVALID_URI, "エンドポイント URL の形式が不正です"))
        val proto = uri.scheme?.lowercase().orEmpty()
        if (proto != "http" && proto != "https") {
            return Result.failure(
                ParseException(TailnetParseErrorCode.INVALID_SCHEME, "http:// または https:// のみ対応しています"),
            )
        }
        if (!uri.rawUserInfo.isNullOrEmpty()) {
            return Result.failure(
                ParseException(TailnetParseErrorCode.INVALID_URI, "URL にユーザー名やパスワードを埋め込むことはできません"),
            )
        }
        val scheme = if (proto == "https") TailnetEndpointScheme.HTTPS else TailnetEndpointScheme.HTTP
        val rawHost = uri.host
            ?: return Result.failure(ParseException(TailnetParseErrorCode.INVALID_HOST, "ホスト名または IP アドレスが不正です"))
        val host = normalizeHost(rawHost)
            ?: return Result.failure(ParseException(TailnetParseErrorCode.INVALID_HOST, "ホスト名または IP アドレスが不正です"))
        val defaultPort = if (scheme == TailnetEndpointScheme.HTTPS) 443 else DEFAULT_TAILNET_PORT
        val rawPort = uri.port
        val port = if (rawPort == -1) defaultPort else rawPort
        if (port !in 1..65535) {
            return Result.failure(
                ParseException(TailnetParseErrorCode.INVALID_PORT, "ポート番号は 1〜65535 の整数で指定してください"),
            )
        }
        return Result.success(ParsedHttpUrl(scheme = scheme, host = host, port = port))
    }

    private class ParseException(
        val code: TailnetParseErrorCode,
        override val message: String,
    ) : Exception(message)

    fun parseEndpointInput(
        input: TailnetNodeUpsertInput,
        existingToken: String? = null,
    ): TailnetParseResult {
        var scheme = input.scheme ?: TailnetEndpointScheme.HTTP
        var rawHost = input.host?.trim().orEmpty()
        var port: Int? = input.port
        var token = input.token?.trim().orEmpty()

        val connectUri = input.connectUri?.trim().orEmpty()
        if (connectUri.isNotEmpty()) {
            val parsedConnect = ConnectUriParser.parse(connectUri)
                ?: return TailnetParseResult.Error(
                    TailnetParseErrorCode.INVALID_URI,
                    "conductor://connect または JSON 形式の接続 URI を入力してください",
                )
            val urlRes = parseRawHttpUrl(parsedConnect.serverUrl)
            if (urlRes.isFailure) {
                val ex = urlRes.exceptionOrNull() as? ParseException
                return TailnetParseResult.Error(
                    ex?.code ?: TailnetParseErrorCode.INVALID_URI,
                    ex?.message ?: "接続 URI の URL が不正です",
                )
            }
            val parsedUrl = urlRes.getOrThrow()
            scheme = parsedUrl.scheme
            rawHost = parsedUrl.host
            port = parsedUrl.port
            if (token.isEmpty()) {
                token = parsedConnect.bearerToken
            }
        } else if (schemePrefixRegex.containsMatchIn(rawHost)) {
            val urlRes = parseRawHttpUrl(rawHost)
            if (urlRes.isFailure) {
                val ex = urlRes.exceptionOrNull() as? ParseException
                return TailnetParseResult.Error(
                    ex?.code ?: TailnetParseErrorCode.INVALID_URI,
                    ex?.message ?: "サーバー URL が不正です",
                )
            }
            val parsedUrl = urlRes.getOrThrow()
            scheme = parsedUrl.scheme
            rawHost = parsedUrl.host
            if (port == null) {
                port = parsedUrl.port
            }
        } else if (rawHost.contains(':') && !rawHost.startsWith("[") && rawHost.count { it == ':' } == 1) {
            val idx = rawHost.indexOf(':')
            val h = rawHost.substring(0, idx).trim()
            val p = rawHost.substring(idx + 1).trim()
            if (h.isNotEmpty() && p.all { it.isDigit() } && p.isNotEmpty()) {
                rawHost = h
                if (port == null) {
                    port = p.toIntOrNull()
                }
            }
        }

        val normalizedHost = normalizeHost(rawHost)
            ?: return TailnetParseResult.Error(
                TailnetParseErrorCode.INVALID_HOST,
                "有効な MagicDNS 名または Tailscale IP アドレスを入力してください",
            )

        val resolvedPort = port ?: DEFAULT_TAILNET_PORT
        if (resolvedPort !in 1..65535) {
            return TailnetParseResult.Error(
                TailnetParseErrorCode.INVALID_PORT,
                "ポート番号は 1〜65535 の整数で指定してください",
            )
        }

        val resolvedToken = token.ifEmpty { existingToken?.trim().orEmpty() }
        if (resolvedToken.isEmpty()) {
            return TailnetParseResult.Error(
                TailnetParseErrorCode.MISSING_TOKEN,
                "接続先端末の Bearer Token を入力してください",
            )
        }

        val hostKind = classifyHost(normalizedHost)
        val withinBoundary = hostKind.isWithinTailnetBoundary
        val allowNonTailnet = input.allowNonTailnet
        if (!withinBoundary && !allowNonTailnet) {
            return TailnetParseResult.Error(
                TailnetParseErrorCode.OUTSIDE_TAILNET,
                "Tailnet 境界外の外部ホストです（100.64.0.0/10・fd7a:115c:a1e0::/48・*.ts.net を使用するか、外部ホスト接続を明示的に許可してください）",
            )
        }

        val rawLabel = input.label?.trim().orEmpty()
        val defaultLabel = if (normalizedHost.endsWith(".ts.net")) {
            normalizedHost.substringBefore('.').ifBlank { normalizedHost }
        } else {
            normalizedHost
        }
        val label = rawLabel.ifEmpty { defaultLabel }

        val tailscaleIp = input.tailscaleIp ?: if (hostKind == TailnetHostKind.TAILSCALE_IP) normalizedHost else null
        val magicDnsName = input.magicDnsName ?: if (hostKind == TailnetHostKind.MAGICDNS) normalizedHost else null

        return TailnetParseResult.Ok(
            ParsedTailnetEndpoint(
                scheme = scheme,
                host = normalizedHost,
                port = resolvedPort,
                token = resolvedToken,
                label = label,
                hostKind = hostKind,
                isTailnetBoundary = withinBoundary,
                allowNonTailnet = allowNonTailnet,
                tailscaleIp = tailscaleIp,
                magicDnsName = magicDnsName,
            ),
        )
    }
}

/**
 * Pure state-transition helpers for Android's persisted Tailnet multi-node registry.
 */
object TailnetNodeRegistryLogic {
    fun nowIso(): String = Instant.now().toString()

    fun generateNodeId(): String = "node-${UUID.randomUUID().toString().replace("-", "").take(12)}"

    fun normalizePersistedNodes(
        rawNodes: List<TailnetNode>,
        fallbackNow: String = nowIso(),
    ): List<TailnetNode> {
        val seen = HashSet<String>()
        val result = ArrayList<TailnetNode>()
        for (raw in rawNodes) {
            val id = raw.id.trim()
            if (id.isEmpty() || id == "local" || !seen.add(id)) continue
            val host = TailnetEndpointLogic.normalizeHost(raw.host) ?: continue
            val port = TailnetEndpointLogic.normalizePort(raw.port)
            val token = raw.token.trim()
            if (token.isEmpty()) continue
            val label = raw.label.trim().ifEmpty {
                if (host.endsWith(".ts.net")) host.substringBefore('.').ifBlank { host } else host
            }
            val addedAt = raw.addedAt.trim().ifEmpty { fallbackNow }
            val updatedAt = raw.updatedAt.trim().ifEmpty { addedAt }

            result.add(
                TailnetNode(
                    id = id,
                    label = label,
                    host = host,
                    port = port,
                    scheme = raw.scheme,
                    token = token,
                    allowNonTailnet = raw.allowNonTailnet,
                    tailscaleIp = raw.tailscaleIp?.trim()?.takeIf { it.isNotEmpty() },
                    magicDnsName = raw.magicDnsName?.trim()?.takeIf { it.isNotEmpty() },
                    hostname = raw.hostname?.trim()?.takeIf { it.isNotEmpty() },
                    os = raw.os?.trim()?.takeIf { it.isNotEmpty() },
                    addedAt = addedAt,
                    updatedAt = updatedAt,
                    lastConnectedAt = raw.lastConnectedAt?.trim()?.takeIf { it.isNotEmpty() },
                ),
            )
            if (result.size >= MAX_TAILNET_NODES) break
        }
        return result
    }

    /**
     * Migrates legacy single-connection settings (`server_url` + `bearer_token`) into
     * the multi-node registry without losing existing user credentials.
     */
    fun resolveInitialState(
        storedNodes: List<TailnetNode>,
        storedActiveId: String?,
        legacyConfig: ConnectionConfig,
        hasPersistedNodesKey: Boolean,
        idGenerator: () -> String = { "node-legacy-primary" },
        nowProvider: () -> String = ::nowIso,
    ): TailnetPersistedState {
        val normalized = normalizePersistedNodes(storedNodes, fallbackNow = nowProvider())
        if (hasPersistedNodesKey || normalized.isNotEmpty()) {
            val validActive = storedActiveId?.trim()?.takeIf { id -> normalized.any { it.id == id } }
            return TailnetPersistedState(nodes = normalized, activeNodeId = validActive)
        }
        if (!legacyConfig.isConfigured) {
            return TailnetPersistedState()
        }
        val parsed = TailnetEndpointLogic.parseEndpointInput(
            TailnetNodeUpsertInput(
                host = legacyConfig.serverUrl,
                token = legacyConfig.bearerToken,
                // Existing legacy connections may already point to custom domains; preserve them seamlessly
                allowNonTailnet = true,
            ),
        )
        if (parsed !is TailnetParseResult.Ok) {
            return TailnetPersistedState()
        }
        val now = nowProvider()
        val migratedId = idGenerator()
        val node = TailnetNode(
            id = migratedId,
            label = parsed.value.label,
            host = parsed.value.host,
            port = parsed.value.port,
            scheme = parsed.value.scheme,
            token = parsed.value.token,
            allowNonTailnet = !parsed.value.isTailnetBoundary,
            tailscaleIp = parsed.value.tailscaleIp,
            magicDnsName = parsed.value.magicDnsName,
            addedAt = now,
            updatedAt = now,
            lastConnectedAt = now,
        )
        return TailnetPersistedState(
            nodes = listOf(node),
            activeNodeId = migratedId,
        )
    }

    fun upsertNode(
        currentState: TailnetPersistedState,
        input: TailnetNodeUpsertInput,
        activateAfterSave: Boolean = false,
        idGenerator: () -> String = ::generateNodeId,
        nowProvider: () -> String = ::nowIso,
    ): TailnetNodeMutationResult {
        val targetId = input.id?.trim()?.takeIf { it.isNotEmpty() }
        val existing = targetId?.let { id -> currentState.nodes.firstOrNull { it.id == id } }
        if (targetId != null && existing == null) {
            return TailnetNodeMutationResult(
                ok = false,
                state = currentState,
                error = "対象の Tailnet 端末が見つかりません",
            )
        }
        if (existing == null && currentState.nodes.size >= MAX_TAILNET_NODES) {
            return TailnetNodeMutationResult(
                ok = false,
                state = currentState,
                error = "登録できる Tailnet 端末は最大 $MAX_TAILNET_NODES 台までです",
            )
        }

        val parsed = TailnetEndpointLogic.parseEndpointInput(
            input = input,
            existingToken = existing?.token,
        )
        if (parsed is TailnetParseResult.Error) {
            return TailnetNodeMutationResult(
                ok = false,
                state = currentState,
                error = parsed.message,
                errorCode = parsed.code,
            )
        }
        val value = (parsed as TailnetParseResult.Ok).value
        val now = nowProvider()

        return if (existing != null) {
            val endpointChanged =
                existing.scheme != value.scheme ||
                    existing.host != value.host ||
                    existing.port != value.port ||
                    existing.token != value.token ||
                    existing.allowNonTailnet != value.allowNonTailnet
            val updated = existing.copy(
                label = value.label,
                host = value.host,
                port = value.port,
                scheme = value.scheme,
                token = value.token,
                allowNonTailnet = value.allowNonTailnet,
                tailscaleIp = input.tailscaleIp ?: value.tailscaleIp ?: existing.tailscaleIp,
                magicDnsName = input.magicDnsName ?: value.magicDnsName ?: existing.magicDnsName,
                hostname = input.hostname ?: existing.hostname,
                os = input.os ?: existing.os,
                updatedAt = now,
                lastConnectedAt = if (activateAfterSave) now else existing.lastConnectedAt,
            )
            val nextNodes = currentState.nodes.map { if (it.id == existing.id) updated else it }
            val nextActive = if (activateAfterSave) existing.id else currentState.activeNodeId
            TailnetNodeMutationResult(
                ok = true,
                node = updated,
                state = TailnetPersistedState(nodes = nextNodes, activeNodeId = nextActive),
                endpointChanged = endpointChanged,
            )
        } else {
            val newId = idGenerator()
            val created = TailnetNode(
                id = newId,
                label = value.label,
                host = value.host,
                port = value.port,
                scheme = value.scheme,
                token = value.token,
                allowNonTailnet = value.allowNonTailnet,
                tailscaleIp = value.tailscaleIp,
                magicDnsName = value.magicDnsName,
                hostname = input.hostname?.trim()?.takeIf { it.isNotEmpty() },
                os = input.os?.trim()?.takeIf { it.isNotEmpty() },
                addedAt = now,
                updatedAt = now,
                lastConnectedAt = if (activateAfterSave) now else null,
            )
            val nextNodes = currentState.nodes + created
            val nextActive = if (activateAfterSave) newId else currentState.activeNodeId
            TailnetNodeMutationResult(
                ok = true,
                node = created,
                state = TailnetPersistedState(nodes = nextNodes, activeNodeId = nextActive),
                endpointChanged = true,
            )
        }
    }

    /**
     * Imports a `conductor://connect?...`, `conductor://link?...`, or JSON QR payload:
     * - If an existing node matches the same `(scheme, host, port)`, updates its token and activates it.
     * - Otherwise appends a new node and activates it while preserving all other saved nodes.
     */
    fun upsertFromConnectUri(
        currentState: TailnetPersistedState,
        rawUri: String,
        allowNonTailnet: Boolean = false,
        idGenerator: () -> String = ::generateNodeId,
        nowProvider: () -> String = ::nowIso,
    ): TailnetNodeMutationResult {
        val parsed = TailnetEndpointLogic.parseEndpointInput(
            TailnetNodeUpsertInput(
                connectUri = rawUri,
                allowNonTailnet = allowNonTailnet,
            ),
        )
        if (parsed is TailnetParseResult.Error) {
            return TailnetNodeMutationResult(
                ok = false,
                state = currentState,
                error = parsed.message,
                errorCode = parsed.code,
            )
        }
        val value = (parsed as TailnetParseResult.Ok).value
        val existingMatch = currentState.nodes.firstOrNull {
            it.scheme == value.scheme &&
                it.host.equals(value.host, ignoreCase = true) &&
                it.port == value.port
        }
        if (existingMatch != null) {
            val res = upsertNode(
                currentState = currentState,
                input = TailnetNodeUpsertInput(
                    id = existingMatch.id,
                    label = existingMatch.label,
                    scheme = value.scheme,
                    host = value.host,
                    port = value.port,
                    token = value.token,
                    allowNonTailnet = existingMatch.allowNonTailnet || value.allowNonTailnet,
                    tailscaleIp = value.tailscaleIp ?: existingMatch.tailscaleIp,
                    magicDnsName = value.magicDnsName ?: existingMatch.magicDnsName,
                    hostname = existingMatch.hostname,
                    os = existingMatch.os,
                ),
                activateAfterSave = true,
                idGenerator = idGenerator,
                nowProvider = nowProvider,
            )
            return res.copy(wasExistingEndpoint = true)
        }
        return upsertNode(
            currentState = currentState,
            input = TailnetNodeUpsertInput(
                label = value.label,
                scheme = value.scheme,
                host = value.host,
                port = value.port,
                token = value.token,
                allowNonTailnet = value.allowNonTailnet,
                tailscaleIp = value.tailscaleIp,
                magicDnsName = value.magicDnsName,
            ),
            activateAfterSave = true,
            idGenerator = idGenerator,
            nowProvider = nowProvider,
        )
    }

    fun selectNode(
        currentState: TailnetPersistedState,
        nodeId: String,
        nowProvider: () -> String = ::nowIso,
    ): TailnetNodeMutationResult {
        val cleanId = nodeId.trim()
        val target = currentState.nodes.firstOrNull { it.id == cleanId }
            ?: return TailnetNodeMutationResult(
                ok = false,
                state = currentState,
                error = "対象の Tailnet 端末が見つかりません",
            )
        val now = nowProvider()
        val updated = target.copy(lastConnectedAt = now)
        val nextNodes = currentState.nodes.map { if (it.id == cleanId) updated else it }
        return TailnetNodeMutationResult(
            ok = true,
            node = updated,
            state = TailnetPersistedState(nodes = nextNodes, activeNodeId = cleanId),
            endpointChanged = currentState.activeNodeId != cleanId,
        )
    }

    fun removeNode(
        currentState: TailnetPersistedState,
        nodeId: String,
    ): TailnetNodeMutationResult {
        val cleanId = nodeId.trim()
        val existing = currentState.nodes.firstOrNull { it.id == cleanId }
            ?: return TailnetNodeMutationResult(
                ok = false,
                state = currentState,
                error = "対象の Tailnet 端末が見つかりません",
            )
        val nextNodes = currentState.nodes.filterNot { it.id == cleanId }
        val nextActive = if (currentState.activeNodeId == cleanId) {
            // Fall back to another saved node if one remains, otherwise disconnect cleanly
            nextNodes.firstOrNull()?.id
        } else {
            currentState.activeNodeId
        }
        return TailnetNodeMutationResult(
            ok = true,
            node = existing,
            state = TailnetPersistedState(nodes = nextNodes, activeNodeId = nextActive),
            endpointChanged = currentState.activeNodeId == cleanId,
        )
    }

    fun disconnectActive(currentState: TailnetPersistedState): TailnetPersistedState =
        currentState.copy(activeNodeId = null)

    /**
     * Enriches persisted metadata (`hostname`, `tailscaleIp`, `magicDnsName`) when discovered
     * from a remote `/api/health` response. If the node's label was auto-derived from a raw IP
     * and a friendly hostname arrives, upgrades the label only when appropriate.
     */
    fun mergeHealthMetadata(
        node: TailnetNode,
        health: TailnetNodeHealth,
    ): Pair<TailnetNode, Boolean> {
        val nextHostname = health.hostname?.trim()?.takeIf { it.isNotEmpty() } ?: node.hostname
        val nextTsIp = health.tailscaleIp?.trim()?.takeIf { it.isNotEmpty() } ?: node.tailscaleIp
        val nextMagicDns = health.magicDnsName?.trim()?.takeIf { it.isNotEmpty() } ?: node.magicDnsName
        val shouldUpgradeDefaultLabel =
            nextHostname != null &&
                node.hostname == null &&
                node.label.equals(node.host, ignoreCase = true) &&
                (
                    node.hostKind == TailnetHostKind.TAILSCALE_IP ||
                        node.hostKind == TailnetHostKind.LAN ||
                        node.hostKind == TailnetHostKind.LOOPBACK
                )
        val nextLabel = if (shouldUpgradeDefaultLabel) nextHostname else node.label
        val changed =
            nextHostname != node.hostname ||
                nextTsIp != node.tailscaleIp ||
                nextMagicDns != node.magicDnsName ||
                nextLabel != node.label
        if (!changed) return node to false
        return node.copy(
            label = nextLabel,
            hostname = nextHostname,
            tailscaleIp = nextTsIp,
            magicDnsName = nextMagicDns,
        ) to true
    }
}
