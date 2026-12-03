package dev.conductor.mobile.model

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.SequenceInputStream
import java.net.URI
import java.nio.charset.Charset

enum class FileViewerMode {
    PREVIEW,
    SOURCE,
}

sealed interface HtmlPreviewNavigationAction {
    data object AllowInWebView : HtmlPreviewNavigationAction
    data class OpenLocalFile(val target: String) : HtmlPreviewNavigationAction
    data class OpenExternalOrBrowser(val url: String) : HtmlPreviewNavigationAction
    data class OpenExternalScheme(val url: String) : HtmlPreviewNavigationAction
    data class Block(val reason: String) : HtmlPreviewNavigationAction
}

object HtmlFilePreviewLogic {
    const val VIRTUAL_PREVIEW_HOST = "conductor-html-preview.invalid"
    const val VIRTUAL_PREVIEW_PATH_PREFIX = "/__conductor_local__/"
    const val VIRTUAL_PREVIEW_BASE_URL = "https://$VIRTUAL_PREVIEW_HOST$VIRTUAL_PREVIEW_PATH_PREFIX"
    const val DEFAULT_SOURCE_VIEW_MAX_CHARS = 512 * 1024

    private val VIEWPORT_META_REGEX = Regex(
        """<meta\b[^>]*\bname\s*=\s*["']?viewport["']?""",
        RegexOption.IGNORE_CASE,
    )
    private val HEAD_OPEN_REGEX = Regex("""<head\b[^>]*>""", RegexOption.IGNORE_CASE)
    private val HTML_OPEN_REGEX = Regex("""<html\b[^>]*>""", RegexOption.IGNORE_CASE)
    private val SCHEME_REGEX = Regex("""^[a-zA-Z][a-zA-Z0-9+.-]*:""")
    private val WINDOWS_DRIVE_REGEX = Regex("""^[a-zA-Z]:[\\/]""")

    fun isHtmlPath(rawPath: String?): Boolean {
        val cleaned = rawPath?.trim()
            ?.substringBefore('#')
            ?.substringBefore('?')
            ?.lowercase()
            .orEmpty()
        return cleaned.endsWith(".html") || cleaned.endsWith(".htm")
    }

    fun isHtmlFile(file: RemoteFileResponse?): Boolean {
        if (file == null) return false
        if (file.kind != "code" && file.kind != "html") return false
        if (file.language?.trim()?.equals("html", ignoreCase = true) == true) return true
        if (file.mimeType?.trim()?.lowercase()?.startsWith("text/html") == true) return true
        return isHtmlPath(file.fileName) || isHtmlPath(file.filePath)
    }

    fun supportsPreview(file: RemoteFileResponse?): Boolean {
        if (file == null) return false
        return file.kind == "markdown" || isHtmlFile(file)
    }

    fun defaultViewerMode(file: RemoteFileResponse?): FileViewerMode {
        if (file == null) return FileViewerMode.SOURCE
        val hasLineRange = file.startLine != null && file.startLine > 0
        if (hasLineRange) return FileViewerMode.SOURCE
        return if (supportsPreview(file)) FileViewerMode.PREVIEW else FileViewerMode.SOURCE
    }

    /**
     * Ensures standalone HTML documents without an explicit viewport meta tag still
     * render cleanly on mobile screens while preserving zoom and leaving documents
     * with an existing viewport meta untouched.
     */
    fun prepareHtmlForPreview(rawHtml: String): String {
        if (VIEWPORT_META_REGEX.containsMatchIn(rawHtml)) {
            return rawHtml
        }
        val viewportMeta = """<meta name="viewport" content="width=device-width, initial-scale=1.0" />"""
        val headMatch = HEAD_OPEN_REGEX.find(rawHtml)
        if (headMatch != null) {
            return rawHtml.replaceRange(
                headMatch.range,
                "${headMatch.value}\n$viewportMeta",
            )
        }
        val htmlMatch = HTML_OPEN_REGEX.find(rawHtml)
        if (htmlMatch != null) {
            return rawHtml.replaceRange(
                htmlMatch.range,
                "${htmlMatch.value}\n<head>$viewportMeta</head>",
            )
        }
        return """<!DOCTYPE html><html><head><meta charset="utf-8" />$viewportMeta</head><body>$rawHtml</body></html>"""
    }

    /**
     * Checks whether a WebView URL corresponds to the synthetic preview entry document
     * (`https://conductor-html-preview.invalid/__conductor_local__/` with optional query/hash).
     */
    fun isVirtualPreviewEntryUrl(requestUrl: String?): Boolean {
        val raw = requestUrl?.trim().orEmpty()
        if (raw.isEmpty()) return false
        val withoutFragment = raw.substringBefore('#').substringBefore('?')
        return withoutFragment == VIRTUAL_PREVIEW_BASE_URL ||
            withoutFragment == VIRTUAL_PREVIEW_BASE_URL.removeSuffix("/")
    }

    /**
     * Wraps a streamed HTML [InputStream] so that if `<meta name="viewport">` is absent in
     * the leading chunk, it is injected cleanly without buffering multi-MB documents in RAM.
     * Closing the returned stream always closes [source].
     */
    fun wrapHtmlStreamWithViewportMeta(
        source: InputStream,
        charsetName: String? = "UTF-8",
        headScanBytes: Int = 8 * 1024,
    ): InputStream {
        val charset = runCatching {
            if (charsetName.isNullOrBlank()) Charsets.UTF_8 else Charset.forName(charsetName)
        }.getOrDefault(Charsets.UTF_8)

        val headOut = ByteArrayOutputStream(headScanBytes.coerceAtMost(16 * 1024))
        val buf = ByteArray(2048)
        var reachedEof = false
        while (headOut.size() < headScanBytes) {
            val want = (headScanBytes - headOut.size()).coerceAtMost(buf.size)
            val n = source.read(buf, 0, want)
            if (n <= 0) {
                reachedEof = true
                break
            }
            headOut.write(buf, 0, n)
        }
        val headBytes = headOut.toByteArray()
        val headText = String(headBytes, charset)

        if (VIEWPORT_META_REGEX.containsMatchIn(headText)) {
            if (reachedEof) {
                runCatching { source.close() }
                return ByteArrayInputStream(headBytes)
            }
            return ClosingSequenceInputStream(ByteArrayInputStream(headBytes), source)
        }

        val viewportMeta = """<meta name="viewport" content="width=device-width, initial-scale=1.0" />"""
        val headMatch = HEAD_OPEN_REGEX.find(headText)
        if (headMatch != null) {
            val patchedHead = headText.replaceRange(
                headMatch.range,
                "${headMatch.value}\n$viewportMeta",
            ).toByteArray(charset)
            if (reachedEof) {
                runCatching { source.close() }
                return ByteArrayInputStream(patchedHead)
            }
            return ClosingSequenceInputStream(ByteArrayInputStream(patchedHead), source)
        }

        val htmlMatch = HTML_OPEN_REGEX.find(headText)
        if (htmlMatch != null) {
            val patchedHtml = headText.replaceRange(
                htmlMatch.range,
                "${htmlMatch.value}\n<head>$viewportMeta</head>",
            ).toByteArray(charset)
            if (reachedEof) {
                runCatching { source.close() }
                return ByteArrayInputStream(patchedHtml)
            }
            return ClosingSequenceInputStream(ByteArrayInputStream(patchedHtml), source)
        }

        val prefix = """<!DOCTYPE html><html><head><meta charset="utf-8" />$viewportMeta</head><body>"""
            .toByteArray(charset)
        if (reachedEof) {
            runCatching { source.close() }
            val suffix = "</body></html>".toByteArray(charset)
            val combined = ByteArray(prefix.size + headBytes.size + suffix.size)
            System.arraycopy(prefix, 0, combined, 0, prefix.size)
            System.arraycopy(headBytes, 0, combined, prefix.size, headBytes.size)
            System.arraycopy(suffix, 0, combined, prefix.size + headBytes.size, suffix.size)
            return ByteArrayInputStream(combined)
        }
        val lead = ByteArray(prefix.size + headBytes.size)
        System.arraycopy(prefix, 0, lead, 0, prefix.size)
        System.arraycopy(headBytes, 0, lead, prefix.size, headBytes.size)
        return ClosingSequenceInputStream(ByteArrayInputStream(lead), source)
    }

    private class ClosingSequenceInputStream(
        first: InputStream,
        private val underlying: InputStream,
    ) : SequenceInputStream(first, underlying) {
        override fun close() {
            try {
                super.close()
            } finally {
                runCatching { underlying.close() }
            }
        }
    }

    /**
     * Extracts a safe relative path from a WebView request targeting our synthetic
     * local-preview origin (`https://conductor-html-preview.invalid/__conductor_local__/...`).
     * Returns null if the request is for another origin, points to the document root itself,
     * or contains traversal / unsafe segments.
     */
    fun extractVirtualRelativeAssetPath(requestUrl: String?): String? {
        val raw = requestUrl?.trim().orEmpty()
        if (raw.isEmpty() || raw.contains('\u0000')) return null
        val uri = runCatching { URI(raw) }.getOrNull() ?: return null
        if (!uri.scheme.equals("https", ignoreCase = true)) return null
        if (!uri.host.equals(VIRTUAL_PREVIEW_HOST, ignoreCase = true)) return null

        val rawPath = uri.rawPath.orEmpty()
        if (!rawPath.startsWith(VIRTUAL_PREVIEW_PATH_PREFIX)) return null
        val rel = rawPath.removePrefix(VIRTUAL_PREVIEW_PATH_PREFIX).trimStart('/')
        if (rel.isEmpty()) return null
        if (rel.contains('\u0000') || rel.contains('\\')) return null
        if (WINDOWS_DRIVE_REGEX.containsMatchIn(rel) || SCHEME_REGEX.containsMatchIn(rel)) return null

        val decodedPath = runCatching { uri.path.orEmpty() }.getOrDefault(rawPath)
        val decodedRel = decodedPath.removePrefix(VIRTUAL_PREVIEW_PATH_PREFIX).trimStart('/')
        if (decodedRel.isEmpty() || decodedRel.contains('\u0000') || decodedRel.contains('\\')) return null
        val segments = decodedRel.split('/')
        if (segments.any { it == ".." || it == "." || it.isEmpty() }) return null
        return decodedRel
    }

    fun isSameOriginAsServer(requestUrl: String?, conductorServerUrl: String?): Boolean {
        val reqRaw = requestUrl?.trim().orEmpty()
        val srvRaw = conductorServerUrl?.trim().orEmpty()
        if (reqRaw.isEmpty() || srvRaw.isEmpty()) return false
        val reqUri = runCatching { URI(reqRaw) }.getOrNull() ?: return false
        val srvUri = runCatching { URI(ConnectUriParser.normalizeServerUrl(srvRaw)) }.getOrNull()
            ?: return false
        val reqScheme = reqUri.scheme?.lowercase() ?: return false
        val srvScheme = srvUri.scheme?.lowercase() ?: return false
        if (reqScheme != srvScheme) return false
        val reqHost = reqUri.host?.lowercase() ?: return false
        val srvHost = srvUri.host?.lowercase() ?: return false
        if (reqHost != srvHost) return false
        val reqPort = if (reqUri.port > 0) reqUri.port else if (reqScheme == "https") 443 else 80
        val srvPort = if (srvUri.port > 0) srvUri.port else if (srvScheme == "https") 443 else 80
        return reqPort == srvPort
    }

    fun classifyWebViewNavigation(
        requestUrl: String?,
        conductorServerUrl: String? = null,
    ): HtmlPreviewNavigationAction {
        val raw = requestUrl?.trim().orEmpty()
        if (raw.isEmpty()) return HtmlPreviewNavigationAction.Block("empty url")
        if (raw.equals("about:blank", ignoreCase = true)) {
            return HtmlPreviewNavigationAction.AllowInWebView
        }
        if (raw.startsWith("#")) {
            return HtmlPreviewNavigationAction.AllowInWebView
        }

        val lower = raw.lowercase()
        if (lower.startsWith("javascript:") ||
            lower.startsWith("data:") ||
            lower.startsWith("content:") ||
            lower.startsWith("intent:")
        ) {
            return HtmlPreviewNavigationAction.Block("blocked scheme")
        }

        if (lower.startsWith("mailto:") || lower.startsWith("tel:")) {
            return HtmlPreviewNavigationAction.OpenExternalScheme(raw)
        }

        if (lower.startsWith("file://")) {
            return HtmlPreviewNavigationAction.OpenLocalFile(raw)
        }

        val uri = runCatching { URI(raw) }.getOrNull()
            ?: return HtmlPreviewNavigationAction.Block("invalid uri")
        val scheme = uri.scheme?.lowercase().orEmpty()

        // Same synthetic preview origin: either same-document anchor or relative local file link
        if (scheme == "https" && uri.host.equals(VIRTUAL_PREVIEW_HOST, ignoreCase = true)) {
            val baseWithoutFragment = raw.substringBefore('#')
            if (baseWithoutFragment == VIRTUAL_PREVIEW_BASE_URL ||
                baseWithoutFragment == VIRTUAL_PREVIEW_BASE_URL.removeSuffix("/")
            ) {
                return HtmlPreviewNavigationAction.AllowInWebView
            }
            val rel = extractVirtualRelativeAssetPath(raw)
            return if (rel != null) {
                val fragment = uri.rawFragment?.takeIf { it.isNotEmpty() }?.let { "#$it" }.orEmpty()
                HtmlPreviewNavigationAction.OpenLocalFile("./$rel$fragment")
            } else {
                HtmlPreviewNavigationAction.Block("unsafe relative preview path")
            }
        }

        if (scheme == "http" || scheme == "https") {
            if (isSameOriginAsServer(raw, conductorServerUrl)) {
                return HtmlPreviewNavigationAction.Block("blocked conductor server navigation")
            }
            return HtmlPreviewNavigationAction.OpenExternalOrBrowser(raw)
        }

        return HtmlPreviewNavigationAction.Block("unsupported scheme: $scheme")
    }

    fun truncateSourceForCodeView(
        content: String,
        maxChars: Int = DEFAULT_SOURCE_VIEW_MAX_CHARS,
    ): Pair<String, Boolean> {
        if (content.length <= maxChars) return content to false
        return content.substring(0, maxChars) to true
    }
}
