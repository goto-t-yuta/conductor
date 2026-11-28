package dev.conductor.mobile.model

import java.net.URI

sealed interface PreviewLoadTarget {
    data class Proxied(
        val originalUrl: String,
        val loadUrl: String,
        val authHeaders: Map<String, String>,
    ) : PreviewLoadTarget

    data class Direct(
        val originalUrl: String,
        val loadUrl: String,
    ) : PreviewLoadTarget

    data class Invalid(
        val reason: String,
    ) : PreviewLoadTarget
}

data class BrowserPreviewState(
    val selectedTabId: String? = null,
    val userPinnedTab: Boolean = false,
    val customPreviewUrl: String? = null,
    val customPreviewTitle: String? = null,
    val navigationNonce: Long = 0L,
)

object BrowserPreviewLogic {
    private const val PROXY_PATH_PREFIX = "/proxy/"
    private val IPV4_PART_REGEX = Regex("""^(0|[1-9]\d{0,2})$""")
    private val SCHEME_PREFIX_REGEX = Regex("""^[a-zA-Z][a-zA-Z0-9+.-]*://""")

    fun isStrictLoopbackHost(rawHost: String?): Boolean {
        val trimmed = rawHost?.trim()?.lowercase().orEmpty()
        if (trimmed.isEmpty()) return false
        if (trimmed.any { it.isWhitespace() || it in "@\\/?#" }) return false

        val unbracketed = if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
            trimmed.substring(1, trimmed.length - 1)
        } else {
            trimmed
        }
        if (unbracketed.isEmpty()) return false

        val normalizedName = unbracketed.trimEnd('.')
        if (normalizedName == "localhost") return true
        if (unbracketed == "::1" || unbracketed == "0:0:0:0:0:0:0:1") return true

        val parts = unbracketed.split('.')
        if (parts.size == 4) {
            val nums = parts.map { part ->
                if (!IPV4_PART_REGEX.matches(part)) return false
                val n = part.toIntOrNull() ?: return false
                if (n < 0 || n > 255) return false
                n
            }
            return nums[0] == 127
        }
        return false
    }

    fun normalizeLoopbackHost(rawHost: String?): String? {
        if (!isStrictLoopbackHost(rawHost)) return null
        val trimmed = rawHost!!.trim().lowercase()
        val unbracketed = if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
            trimmed.substring(1, trimmed.length - 1)
        } else {
            trimmed
        }
        return when {
            unbracketed == "::1" || unbracketed == "0:0:0:0:0:0:0:1" -> "::1"
            unbracketed.trimEnd('.') == "localhost" -> "localhost"
            else -> unbracketed
        }
    }

    fun isLoopbackUrl(rawUrl: String?): Boolean {
        val parsed = parseHttpUri(rawUrl) ?: return false
        return isStrictLoopbackHost(parsed.host)
    }

    fun normalizeUserInputUrl(rawInput: String?): String {
        val trimmed = rawInput?.trim().orEmpty()
        if (trimmed.isEmpty()) return ""
        if (SCHEME_PREFIX_REGEX.containsMatchIn(trimmed)) return trimmed
        if (trimmed.startsWith("about:", ignoreCase = true) ||
            trimmed.startsWith("javascript:", ignoreCase = true) ||
            trimmed.startsWith("data:", ignoreCase = true) ||
            trimmed.startsWith("file:", ignoreCase = true)
        ) {
            return trimmed
        }
        val authority = trimmed.substringBefore('/').substringBefore('?').substringBefore('#')
        val hostPart = if (authority.startsWith("[")) {
            authority.substringBefore(']') + "]"
        } else {
            authority.substringBefore(':')
        }
        val scheme = if (isStrictLoopbackHost(hostPart)) "http://" else "https://"
        return scheme + trimmed
    }

    /**
     * Builds the Conductor proxy URL for a Mac loopback URL, e.g.
     * `http://100.64.0.1:4789/proxy/http/127.0.0.1/8789/dashboard?a=1#top`.
     * Returns null if [targetUrl] is not a loopback HTTP/HTTPS URL or [serverUrl] is blank.
     */
    fun buildProxiedUrl(serverUrl: String, targetUrl: String): String? {
        val base = ConnectUriParser.normalizeServerUrl(serverUrl)
        if (base.isBlank()) return null
        val parsed = parseHttpUri(targetUrl) ?: return null
        val scheme = parsed.scheme?.lowercase() ?: return null
        if (scheme != "http" && scheme != "https") return null
        val host = normalizeLoopbackHost(parsed.host) ?: return null
        val port = when {
            parsed.port in 1..65535 -> parsed.port
            parsed.port == -1 -> if (scheme == "https") 443 else 80
            else -> return null
        }
        val rawPath = parsed.rawPath?.takeIf { it.isNotEmpty() }?.let {
            if (it.startsWith("/")) it else "/$it"
        } ?: "/"
        val query = parsed.rawQuery?.let { "?$it" }.orEmpty()
        val fragment = parsed.rawFragment?.let { "#$it" }.orEmpty()
        return "$base/proxy/$scheme/$host/$port$rawPath$query$fragment"
    }

    /**
     * Reverse-maps a Conductor proxy URL back to its friendly Mac loopback URL for display
     * in the mobile URL bar (e.g. `http://127.0.0.1:8789/dashboard?a=1`).
     */
    fun extractOriginalUrlFromProxied(serverUrl: String, currentWebViewUrl: String?): String? {
        val base = ConnectUriParser.normalizeServerUrl(serverUrl)
        val raw = currentWebViewUrl?.trim().orEmpty()
        if (base.isBlank() || raw.isBlank()) return null

        val serverUri = parseHttpUri(base) ?: return null
        val currentUri = parseHttpUri(raw) ?: return null
        if (!sameOrigin(serverUri, currentUri)) return null

        val rawPath = currentUri.rawPath.orEmpty()
        if (!rawPath.startsWith(PROXY_PATH_PREFIX)) return null
        val rest = rawPath.removePrefix(PROXY_PATH_PREFIX)
        val firstSlash = rest.indexOf('/')
        if (firstSlash <= 0) return null
        val scheme = rest.substring(0, firstSlash).lowercase()
        if (scheme != "http" && scheme != "https") return null

        val afterScheme = rest.substring(firstSlash + 1)
        val secondSlash = afterScheme.indexOf('/')
        if (secondSlash <= 0) return null
        val rawHost = afterScheme.substring(0, secondSlash)
            .replace("%5B", "[", ignoreCase = true)
            .replace("%5D", "]", ignoreCase = true)
            .replace("%3A", ":", ignoreCase = true)
        val host = normalizeLoopbackHost(rawHost) ?: return null

        val afterHost = afterScheme.substring(secondSlash + 1)
        val thirdSlash = afterHost.indexOf('/')
        val portStr = if (thirdSlash >= 0) afterHost.substring(0, thirdSlash) else afterHost
        val port = portStr.toIntOrNull()?.takeIf { it in 1..65535 } ?: return null
        val upstreamPath = if (thirdSlash >= 0) afterHost.substring(thirdSlash) else "/"

        val authorityHost = if (host == "::1") "[::1]" else host
        val isDefaultPort = (scheme == "http" && port == 80) || (scheme == "https" && port == 443)
        val authority = if (isDefaultPort) authorityHost else "$authorityHost:$port"
        val query = currentUri.rawQuery?.let { "?$it" }.orEmpty()
        val fragment = currentUri.rawFragment?.let { "#$it" }.orEmpty()
        return "$scheme://$authority$upstreamPath$query$fragment"
    }

    fun isConductorProxyUrl(serverUrl: String, candidateUrl: String?): Boolean {
        val base = ConnectUriParser.normalizeServerUrl(serverUrl)
        if (base.isBlank() || candidateUrl.isNullOrBlank()) return false
        val serverUri = parseHttpUri(base) ?: return false
        val currentUri = parseHttpUri(candidateUrl) ?: return false
        if (!sameOrigin(serverUri, currentUri)) return false
        val path = currentUri.rawPath.orEmpty()
        return path == "/proxy" || path.startsWith(PROXY_PATH_PREFIX)
    }

    fun resolveLoadTarget(config: ConnectionConfig?, rawUrl: String?): PreviewLoadTarget {
        val normalized = normalizeUserInputUrl(rawUrl)
        if (normalized.isBlank()) {
            return PreviewLoadTarget.Invalid("URL が空です")
        }
        val parsed = parseHttpUri(normalized)
            ?: return PreviewLoadTarget.Invalid("対応していない URL です: $normalized")
        val scheme = parsed.scheme?.lowercase().orEmpty()
        if (scheme != "http" && scheme != "https") {
            return PreviewLoadTarget.Invalid("http / https のみ表示できます")
        }

        if (isStrictLoopbackHost(parsed.host)) {
            if (config == null || !config.isConfigured) {
                return PreviewLoadTarget.Invalid("Mac サーバー未接続のためローカル URL を表示できません")
            }
            val proxied = buildProxiedUrl(config.serverUrl, normalized)
                ?: return PreviewLoadTarget.Invalid("プロキシ URL を生成できませんでした")
            return PreviewLoadTarget.Proxied(
                originalUrl = normalized,
                loadUrl = proxied,
                authHeaders = mapOf("Authorization" to "Bearer ${config.bearerToken.trim()}"),
            )
        }

        return PreviewLoadTarget.Direct(
            originalUrl = normalized,
            loadUrl = normalized,
        )
    }

    /**
     * Resolves which synced Mac right-pane tab should currently be selected on mobile.
     */
    fun resolveActiveTab(
        tabs: List<BrowserTab>,
        macActiveTabId: String?,
        selectedTabId: String?,
        userPinned: Boolean,
    ): BrowserTab? {
        val navigableTabs = tabs.filter { it.url.isNotBlank() }
        if (navigableTabs.isEmpty()) return null

        if (userPinned && !selectedTabId.isNullOrBlank()) {
            navigableTabs.firstOrNull { it.id == selectedTabId }?.let { return it }
        }
        if (!macActiveTabId.isNullOrBlank()) {
            navigableTabs.firstOrNull { it.id == macActiveTabId }?.let { return it }
        }
        if (!selectedTabId.isNullOrBlank()) {
            navigableTabs.firstOrNull { it.id == selectedTabId }?.let { return it }
        }
        return navigableTabs.first()
    }

    fun formatTabDisplayTitle(tab: BrowserTab): String {
        val title = tab.title.trim()
        if (title.isNotEmpty() && !title.equals("New Tab", ignoreCase = true)) {
            return title
        }
        val parsed = parseHttpUri(tab.url)
        if (parsed != null) {
            val host = parsed.host.orEmpty()
            val portSuffix = if (parsed.port in 1..65535) ":${parsed.port}" else ""
            if (host.isNotEmpty()) return "$host$portSuffix"
        }
        return tab.url.trim().ifEmpty { "Tab" }
    }

    private fun parseHttpUri(raw: String?): URI? {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty()) return null
        return runCatching {
            val uri = URI(trimmed)
            val scheme = uri.scheme?.lowercase()
            if ((scheme == "http" || scheme == "https") && !uri.host.isNullOrBlank()) {
                uri
            } else {
                null
            }
        }.getOrNull()
    }

    private fun sameOrigin(a: URI, b: URI): Boolean {
        val aScheme = a.scheme?.lowercase() ?: return false
        val bScheme = b.scheme?.lowercase() ?: return false
        if (aScheme != bScheme) return false
        val aHost = a.host?.lowercase() ?: return false
        val bHost = b.host?.lowercase() ?: return false
        if (aHost != bHost) return false
        val aPort = if (a.port > 0) a.port else if (aScheme == "https") 443 else 80
        val bPort = if (b.port > 0) b.port else if (bScheme == "https") 443 else 80
        return aPort == bPort
    }
}
