package dev.conductor.mobile

import dev.conductor.mobile.model.FileViewerMode
import dev.conductor.mobile.model.HtmlFilePreviewLogic
import dev.conductor.mobile.model.HtmlPreviewNavigationAction
import dev.conductor.mobile.model.RemoteFileResponse
import java.io.ByteArrayInputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HtmlFilePreviewLogicTest {
    @Test
    fun detectsHtmlAndHtmFilesByExtensionLanguageOrMimeType() {
        assertTrue(HtmlFilePreviewLogic.isHtmlPath("/Users/dev/report.html"))
        assertTrue(HtmlFilePreviewLogic.isHtmlPath("file:///Users/dev/REPORT.HTM?v=1#chart"))
        assertFalse(HtmlFilePreviewLogic.isHtmlPath("/Users/dev/README.md"))
        assertFalse(HtmlFilePreviewLogic.isHtmlPath("/Users/dev/report.html.bak"))

        val htmlByExt = RemoteFileResponse(
            ok = true,
            kind = "code",
            filePath = "/tmp/index.htm",
            fileName = "index.htm",
            language = "Plain Text",
            content = "<h1>Hi</h1>",
        )
        assertTrue(HtmlFilePreviewLogic.isHtmlFile(htmlByExt))
        assertTrue(HtmlFilePreviewLogic.supportsPreview(htmlByExt))
        assertEquals(FileViewerMode.PREVIEW, HtmlFilePreviewLogic.defaultViewerMode(htmlByExt))

        val htmlWithLineRange = htmlByExt.copy(startLine = 12, endLine = 20)
        assertEquals(FileViewerMode.SOURCE, HtmlFilePreviewLogic.defaultViewerMode(htmlWithLineRange))

        val htmlByMime = RemoteFileResponse(
            ok = true,
            kind = "code",
            filePath = "/tmp/report",
            fileName = "report",
            mimeType = "text/html; charset=utf-8",
            content = "<p>ok</p>",
        )
        assertTrue(HtmlFilePreviewLogic.isHtmlFile(htmlByMime))

        val tsFile = RemoteFileResponse(
            ok = true,
            kind = "code",
            filePath = "/tmp/App.tsx",
            fileName = "App.tsx",
            language = "TSX",
            content = "export const App = () => null;",
        )
        assertFalse(HtmlFilePreviewLogic.isHtmlFile(tsFile))
        assertFalse(HtmlFilePreviewLogic.supportsPreview(tsFile))
        assertEquals(FileViewerMode.SOURCE, HtmlFilePreviewLogic.defaultViewerMode(tsFile))

        val mdFile = RemoteFileResponse(
            ok = true,
            kind = "markdown",
            filePath = "/tmp/README.md",
            fileName = "README.md",
            language = "Markdown",
            content = "# Title",
        )
        assertFalse(HtmlFilePreviewLogic.isHtmlFile(mdFile))
        assertTrue(HtmlFilePreviewLogic.supportsPreview(mdFile))
        assertEquals(FileViewerMode.PREVIEW, HtmlFilePreviewLogic.defaultViewerMode(mdFile))
    }

    @Test
    fun injectsViewportMetaOnlyWhenMissing() {
        val withViewport = """<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>Hi</body></html>"""
        assertEquals(withViewport, HtmlFilePreviewLogic.prepareHtmlForPreview(withViewport))

        val withoutViewportHead = """<!DOCTYPE html><html><head><title>Report</title></head><body><h1>Chart</h1></body></html>"""
        val preparedHead = HtmlFilePreviewLogic.prepareHtmlForPreview(withoutViewportHead)
        assertTrue(preparedHead.contains("""<meta name="viewport" content="width=device-width, initial-scale=1.0" />"""))
        assertTrue(preparedHead.contains("<title>Report</title>"))

        val fragment = "<div><h1>Inline Report</h1></div>"
        val preparedFrag = HtmlFilePreviewLogic.prepareHtmlForPreview(fragment)
        assertTrue(preparedFrag.contains("""<meta name="viewport" content="width=device-width, initial-scale=1.0" />"""))
        assertTrue(preparedFrag.contains("<h1>Inline Report</h1>"))
    }

    @Test
    fun extractsSafeVirtualRelativePathsAndRejectsTraversal() {
        assertEquals(
            "styles.css",
            HtmlFilePreviewLogic.extractVirtualRelativeAssetPath(
                "https://conductor-html-preview.invalid/__conductor_local__/styles.css?v=2",
            ),
        )
        assertEquals(
            "assets/chart 1.png",
            HtmlFilePreviewLogic.extractVirtualRelativeAssetPath(
                "https://conductor-html-preview.invalid/__conductor_local__/assets/chart%201.png",
            ),
        )
        assertNull(
            HtmlFilePreviewLogic.extractVirtualRelativeAssetPath(
                "https://conductor-html-preview.invalid/__conductor_local__/",
            ),
        )
        assertNull(
            HtmlFilePreviewLogic.extractVirtualRelativeAssetPath(
                "https://conductor-html-preview.invalid/__conductor_local__/../secret.txt",
            ),
        )
        assertNull(
            HtmlFilePreviewLogic.extractVirtualRelativeAssetPath(
                "https://conductor-html-preview.invalid/__conductor_local__/%2e%2e/secret.txt",
            ),
        )
        assertNull(
            HtmlFilePreviewLogic.extractVirtualRelativeAssetPath(
                "https://example.com/__conductor_local__/styles.css",
            ),
        )
    }

    @Test
    fun classifiesWebViewNavigationSafely() {
        val serverUrl = "http://100.64.0.1:4789"

        assertEquals(
            HtmlPreviewNavigationAction.AllowInWebView,
            HtmlFilePreviewLogic.classifyWebViewNavigation(
                "https://conductor-html-preview.invalid/__conductor_local__/#section-2",
                serverUrl,
            ),
        )
        assertEquals(
            HtmlPreviewNavigationAction.AllowInWebView,
            HtmlFilePreviewLogic.classifyWebViewNavigation("about:blank", serverUrl),
        )
        assertEquals(
            HtmlPreviewNavigationAction.OpenLocalFile("./detail.html#top"),
            HtmlFilePreviewLogic.classifyWebViewNavigation(
                "https://conductor-html-preview.invalid/__conductor_local__/detail.html#top",
                serverUrl,
            ),
        )
        assertEquals(
            HtmlPreviewNavigationAction.OpenLocalFile("file:///Users/dev/other.html"),
            HtmlFilePreviewLogic.classifyWebViewNavigation(
                "file:///Users/dev/other.html",
                serverUrl,
            ),
        )
        assertEquals(
            HtmlPreviewNavigationAction.OpenExternalOrBrowser("https://example.com/docs"),
            HtmlFilePreviewLogic.classifyWebViewNavigation(
                "https://example.com/docs",
                serverUrl,
            ),
        )
        assertEquals(
            HtmlPreviewNavigationAction.OpenExternalScheme("mailto:dev@example.com"),
            HtmlFilePreviewLogic.classifyWebViewNavigation(
                "mailto:dev@example.com",
                serverUrl,
            ),
        )
        assertTrue(
            HtmlFilePreviewLogic.classifyWebViewNavigation(
                "http://100.64.0.1:4789/api/snapshot",
                serverUrl,
            ) is HtmlPreviewNavigationAction.Block,
        )
        assertTrue(
            HtmlFilePreviewLogic.classifyWebViewNavigation(
                "javascript:alert(1)",
                serverUrl,
            ) is HtmlPreviewNavigationAction.Block,
        )
        assertTrue(
            HtmlFilePreviewLogic.classifyWebViewNavigation(
                "intent://evil#Intent;end",
                serverUrl,
            ) is HtmlPreviewNavigationAction.Block,
        )
    }

    @Test
    fun truncatesOversizedSourceForCodeViewSafely() {
        val small = "<html>ok</html>"
        assertEquals(small to false, HtmlFilePreviewLogic.truncateSourceForCodeView(small, maxChars = 100))

        val large = "a".repeat(250)
        val (clipped, wasTrimmed) = HtmlFilePreviewLogic.truncateSourceForCodeView(large, maxChars = 100)
        assertTrue(wasTrimmed)
        assertEquals(100, clipped.length)
    }

    @Test
    fun streamsLargeHtmlWithViewportInjectionWithoutTruncatingPayload() {
        assertTrue(HtmlFilePreviewLogic.isVirtualPreviewEntryUrl("https://conductor-html-preview.invalid/__conductor_local__/"))
        assertTrue(HtmlFilePreviewLogic.isVirtualPreviewEntryUrl("https://conductor-html-preview.invalid/__conductor_local__/?doc=abc123#top"))
        assertFalse(HtmlFilePreviewLogic.isVirtualPreviewEntryUrl("https://conductor-html-preview.invalid/__conductor_local__/assets/app.js"))

        // 8.5 MB HTML report without viewport meta
        val head = "<!DOCTYPE html><html><head><title>Big Report</title></head><body><!-- "
        val tail = " --><p>END_MARKER</p></body></html>"
        val bodyBytes = (head + "X".repeat(8_500_000 - head.length - tail.length) + tail).toByteArray(Charsets.UTF_8)

        val wrapped = HtmlFilePreviewLogic.wrapHtmlStreamWithViewportMeta(
            source = ByteArrayInputStream(bodyBytes),
            charsetName = "UTF-8",
        )
        val output = wrapped.use { it.readBytes().toString(Charsets.UTF_8) }
        assertTrue(output.contains("""<meta name="viewport" content="width=device-width, initial-scale=1.0" />"""))
        assertTrue(output.endsWith(tail))
        assertTrue(output.length > bodyBytes.size)
    }
}
