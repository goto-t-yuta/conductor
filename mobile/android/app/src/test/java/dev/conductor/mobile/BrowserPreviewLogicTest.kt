package dev.conductor.mobile

import dev.conductor.mobile.model.AgentTask
import dev.conductor.mobile.model.BrowserPreviewLogic
import dev.conductor.mobile.model.BrowserTab
import dev.conductor.mobile.model.ConnectionConfig
import dev.conductor.mobile.model.HtmlFilePreviewLogic
import dev.conductor.mobile.model.PreviewLoadTarget
import dev.conductor.mobile.model.Project
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BrowserPreviewLogicTest {
    private val config = ConnectionConfig(
        serverUrl = "http://100.64.10.5:4789",
        bearerToken = "secret-token-123456",
    )

    @Test
    fun identifiesStrictLoopbackHostsAndRejectsNonLoopback() {
        assertTrue(BrowserPreviewLogic.isStrictLoopbackHost("127.0.0.1"))
        assertTrue(BrowserPreviewLogic.isStrictLoopbackHost("127.0.0.2"))
        assertTrue(BrowserPreviewLogic.isStrictLoopbackHost("localhost"))
        assertTrue(BrowserPreviewLogic.isStrictLoopbackHost("LOCALHOST."))
        assertTrue(BrowserPreviewLogic.isStrictLoopbackHost("::1"))
        assertTrue(BrowserPreviewLogic.isStrictLoopbackHost("[::1]"))

        assertFalse(BrowserPreviewLogic.isStrictLoopbackHost("0.0.0.0"))
        assertFalse(BrowserPreviewLogic.isStrictLoopbackHost("192.168.1.1"))
        assertFalse(BrowserPreviewLogic.isStrictLoopbackHost("100.64.10.5"))
        assertFalse(BrowserPreviewLogic.isStrictLoopbackHost("169.254.169.254"))
        assertFalse(BrowserPreviewLogic.isStrictLoopbackHost("example.com"))
        assertFalse(BrowserPreviewLogic.isStrictLoopbackHost("localhost.evil.com"))
        assertFalse(BrowserPreviewLogic.isStrictLoopbackHost("127.01.0.1"))
        assertFalse(BrowserPreviewLogic.isStrictLoopbackHost(""))
    }

    @Test
    fun buildsAndReversesProxiedUrlsForLoopbackTargets() {
        val proxied = BrowserPreviewLogic.buildProxiedUrl(
            serverUrl = config.serverUrl,
            targetUrl = "http://127.0.0.1:8789/dashboard?tab=live#top",
        )
        assertEquals(
            "http://100.64.10.5:4789/proxy/http/127.0.0.1/8789/dashboard?tab=live#top",
            proxied,
        )

        val restored = BrowserPreviewLogic.extractOriginalUrlFromProxied(
            serverUrl = config.serverUrl,
            currentWebViewUrl = proxied,
        )
        assertEquals("http://127.0.0.1:8789/dashboard?tab=live#top", restored)

        val ipv6Proxied = BrowserPreviewLogic.buildProxiedUrl(
            serverUrl = config.serverUrl,
            targetUrl = "http://[::1]:5173/app",
        )
        assertEquals("http://100.64.10.5:4789/proxy/http/::1/5173/app", ipv6Proxied)
        assertEquals(
            "http://[::1]:5173/app",
            BrowserPreviewLogic.extractOriginalUrlFromProxied(config.serverUrl, ipv6Proxied),
        )

        assertNull(
            BrowserPreviewLogic.buildProxiedUrl(
                serverUrl = config.serverUrl,
                targetUrl = "https://github.com/goto-t-yuta/conductor",
            ),
        )
    }

    @Test
    fun resolvesLoadTargetForLocalExternalAndInvalidUrls() {
        val localTarget = BrowserPreviewLogic.resolveLoadTarget(config, "http://127.0.0.1:8789/")
        assertTrue(localTarget is PreviewLoadTarget.Proxied)
        localTarget as PreviewLoadTarget.Proxied
        assertEquals("http://127.0.0.1:8789/", localTarget.originalUrl)
        assertEquals("http://100.64.10.5:4789/proxy/http/127.0.0.1/8789/", localTarget.loadUrl)
        assertEquals("Bearer secret-token-123456", localTarget.authHeaders["Authorization"])

        val externalTarget = BrowserPreviewLogic.resolveLoadTarget(config, "https://example.com/docs")
        assertTrue(externalTarget is PreviewLoadTarget.Direct)
        externalTarget as PreviewLoadTarget.Direct
        assertEquals("https://example.com/docs", externalTarget.loadUrl)

        val unconfiguredLocal = BrowserPreviewLogic.resolveLoadTarget(null, "http://localhost:3000/")
        assertTrue(unconfiguredLocal is PreviewLoadTarget.Invalid)

        val badScheme = BrowserPreviewLogic.resolveLoadTarget(config, "javascript:alert(1)")
        assertTrue(badScheme is PreviewLoadTarget.Invalid)
    }

    @Test
    fun normalizesBareAddressBarInput() {
        assertEquals("http://127.0.0.1:8789", BrowserPreviewLogic.normalizeUserInputUrl("127.0.0.1:8789"))
        assertEquals("http://localhost:3000/app", BrowserPreviewLogic.normalizeUserInputUrl("localhost:3000/app"))
        assertEquals("https://example.com/page", BrowserPreviewLogic.normalizeUserInputUrl("example.com/page"))
        assertEquals("http://127.0.0.1:8789/", BrowserPreviewLogic.normalizeUserInputUrl("http://127.0.0.1:8789/"))
    }

    @Test
    fun resolvesActiveSyncedTabFollowingMacOrPinnedSelection() {
        val tabs = listOf(
            BrowserTab(id = "t1", title = "Dashboard", url = "http://127.0.0.1:8789/"),
            BrowserTab(id = "t2", title = "Docs", url = "https://example.com/docs"),
            BrowserTab(id = "t3", title = "New Tab", url = ""),
        )

        // Follows Mac active tab when not pinned
        assertEquals(
            "t2",
            BrowserPreviewLogic.resolveActiveTab(
                tabs = tabs,
                macActiveTabId = "t2",
                selectedTabId = "t1",
                userPinned = false,
            )?.id,
        )

        // Respects pinned tab when user explicitly selected one
        assertEquals(
            "t1",
            BrowserPreviewLogic.resolveActiveTab(
                tabs = tabs,
                macActiveTabId = "t2",
                selectedTabId = "t1",
                userPinned = true,
            )?.id,
        )

        // Falls back to Mac active tab if pinned tab was closed
        assertEquals(
            "t2",
            BrowserPreviewLogic.resolveActiveTab(
                tabs = tabs,
                macActiveTabId = "t2",
                selectedTabId = "closed-id",
                userPinned = true,
            )?.id,
        )

        // Formats fallback title cleanly when tab title is blank
        assertEquals(
            "127.0.0.1:8789",
            BrowserPreviewLogic.formatTabDisplayTitle(
                BrowserTab(id = "t4", title = "", url = "http://127.0.0.1:8789/panel"),
            ),
        )
    }

    @Test
    fun resolvesFileUrlsForBrowserTabAndFormatsFileDisplayLabels() {
        val reportUrl =
            "file:///Users/yutagoto/Documents/imbalance-forecast/analysis/mizuho-20261202/reports/mizuho-kyushu-imbalance-risk.html#summary"
        assertTrue(BrowserPreviewLogic.isLocalFileUrl(reportUrl))
        assertEquals(
            "/Users/yutagoto/Documents/imbalance-forecast/analysis/mizuho-20261202/reports/mizuho-kyushu-imbalance-risk.html",
            BrowserPreviewLogic.extractLocalFilePath(reportUrl),
        )

        val target = BrowserPreviewLogic.resolveLoadTarget(config, reportUrl)
        assertTrue(target is PreviewLoadTarget.LocalFile)
        target as PreviewLoadTarget.LocalFile
        assertEquals(reportUrl, target.originalUrl)
        assertEquals(
            "/Users/yutagoto/Documents/imbalance-forecast/analysis/mizuho-20261202/reports/mizuho-kyushu-imbalance-risk.html",
            target.localPath,
        )
        assertTrue(HtmlFilePreviewLogic.isVirtualPreviewEntryUrl(target.virtualLoadUrl))
        assertTrue(target.virtualLoadUrl.endsWith("#summary"))

        // Unconfigured server rejects file:// with helpful message
        val unconfigured = BrowserPreviewLogic.resolveLoadTarget(null, reportUrl)
        assertTrue(unconfigured is PreviewLoadTarget.Invalid)

        // Bare POSIX path normalizes to file://
        assertEquals(
            "file:///Users/dev/report.html",
            BrowserPreviewLogic.normalizeUserInputUrl("/Users/dev/report.html"),
        )

        // Relative navigation from a file:// document resolves cleanly
        assertEquals(
            "file:///Users/yutagoto/Documents/imbalance-forecast/analysis/mizuho-20261202/reports/detail.html#s2",
            BrowserPreviewLogic.resolveRelativeLocalFileUrl(
                currentLocalPath = target.localPath,
                relativePath = "./detail.html",
                fragment = "s2",
            ),
        )

        // Display title extracts filename for file:// tabs when title is empty / New Tab
        assertEquals(
            "mizuho-kyushu-imbalance-risk.html",
            BrowserPreviewLogic.formatTabDisplayTitle(
                BrowserTab(id = "f1", title = "New Tab", url = reportUrl),
            ),
        )
        assertEquals(
            ".../mizuho-20261202/reports/mizuho-kyushu-imbalance-risk.html",
            BrowserPreviewLogic.formatTabSubtitle(
                BrowserTab(id = "f1", title = "", url = reportUrl),
            ),
        )
    }

    @Test
    fun groupsBrowserTabsByProjectWithPathInferenceAndOtherFallback() {
        val projects = listOf(
            Project(id = "p-conductor", name = "conductor", path = "/Users/yutagoto/Documents/conductor", colorHex = "#6366F1"),
            Project(id = "p-imbalance", name = "imbalance-forecast", path = "/Users/yutagoto/Documents/imbalance-forecast", colorHex = "#0EA5E9"),
        )
        val tasks = listOf(
            AgentTask(
                id = "task-1",
                taskNumber = 1,
                title = "Dev server",
                projectId = "p-conductor",
                projectName = "conductor",
                previewURL = "http://127.0.0.1:5173/",
            ),
        )
        val tabs = listOf(
            BrowserTab(id = "t-explicit", title = "Conductor UI", url = "http://127.0.0.1:8789/", projectId = "p-conductor"),
            BrowserTab(
                id = "t-inferred-file",
                title = "Mizuho Report",
                url = "file:///Users/yutagoto/Documents/imbalance-forecast/analysis/mizuho-20261202/reports/mizuho-kyushu-imbalance-risk.html",
                projectId = null,
            ),
            BrowserTab(id = "t-inferred-task", title = "Vite App", url = "http://127.0.0.1:5173/", projectId = null),
            BrowserTab(id = "t-other", title = "GitHub", url = "https://github.com", projectId = null),
        )

        val groups = BrowserPreviewLogic.groupTabsByProject(
            tabs = tabs,
            projects = projects,
            tasks = tasks,
            macActiveTabId = "t-inferred-file",
        )

        assertEquals(3, groups.size)
        // Ordered by projects list, with "その他" last
        assertEquals("p-conductor", groups[0].projectId)
        assertEquals("conductor", groups[0].projectName)
        assertEquals(listOf("t-explicit", "t-inferred-task"), groups[0].tabs.map { it.id })
        assertFalse(groups[0].hasMacActiveTab)

        assertEquals("p-imbalance", groups[1].projectId)
        assertEquals("imbalance-forecast", groups[1].projectName)
        assertEquals(listOf("t-inferred-file"), groups[1].tabs.map { it.id })
        assertTrue(groups[1].hasMacActiveTab)

        assertEquals(BrowserPreviewLogic.OTHER_PROJECT_GROUP_KEY, groups[2].groupKey)
        assertEquals("その他", groups[2].projectName)
        assertEquals(listOf("t-other"), groups[2].tabs.map { it.id })
    }
}
