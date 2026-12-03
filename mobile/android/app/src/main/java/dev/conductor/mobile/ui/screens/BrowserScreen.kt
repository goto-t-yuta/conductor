package dev.conductor.mobile.ui.screens

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color as AndroidColor
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.automirrored.filled.OpenInNew
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Computer
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.Language
import androidx.compose.material.icons.filled.Layers
import androidx.compose.material.icons.filled.Public
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.zIndex
import dev.conductor.mobile.data.ConductorApiClient
import dev.conductor.mobile.data.RemoteRawStreamResult
import dev.conductor.mobile.model.AppSnapshot
import dev.conductor.mobile.model.BrowserPreviewLogic
import dev.conductor.mobile.model.BrowserPreviewState
import dev.conductor.mobile.model.BrowserTab
import dev.conductor.mobile.model.BrowserTabProjectGroup
import dev.conductor.mobile.model.ConnectionConfig
import dev.conductor.mobile.model.HtmlFilePreviewLogic
import dev.conductor.mobile.model.HtmlPreviewNavigationAction
import dev.conductor.mobile.model.PreviewLoadTarget
import dev.conductor.mobile.model.StreamTransportState
import dev.conductor.mobile.model.TailnetNode
import dev.conductor.mobile.ui.components.TailnetNodeSwitcherPill
import dev.conductor.mobile.ui.components.parseConductorHexColor
import dev.conductor.mobile.ui.theme.ConductorTheme
import java.io.ByteArrayInputStream

@OptIn(ExperimentalMaterial3Api::class)
@SuppressLint("SetJavaScriptEnabled")
@Composable
fun BrowserScreen(
    snapshot: AppSnapshot?,
    api: ConductorApiClient,
    config: ConnectionConfig,
    activeNode: TailnetNode? = null,
    nodeCount: Int = 0,
    transportState: StreamTransportState = StreamTransportState.DISCONNECTED,
    onOpenNodeSwitcher: () -> Unit = {},
    previewState: BrowserPreviewState,
    onSelectMacTab: (String) -> Unit,
    onOpenCustomUrl: (String, String?) -> Unit,
    onClearCustomUrl: () -> Unit,
    onShowFeedback: (String) -> Unit,
) {
    val colors = ConductorTheme.colors
    val context = LocalContext.current
    val focusManager = LocalFocusManager.current
    val uriHandler = LocalUriHandler.current
    val mainHandler = remember { Handler(Looper.getMainLooper()) }

    val macTabs = remember(snapshot?.browserTabs) {
        snapshot?.browserTabs.orEmpty().filter { it.url.isNotBlank() }
    }
    val projects = remember(snapshot?.projects) { snapshot?.projects.orEmpty() }
    val tasks = remember(snapshot?.tasks) { snapshot?.tasks.orEmpty() }
    val macActiveTabId = snapshot?.activeBrowserTabId
    val resolvedTab = remember(
        macTabs,
        macActiveTabId,
        previewState.selectedTabId,
        previewState.userPinnedTab,
    ) {
        BrowserPreviewLogic.resolveActiveTab(
            tabs = macTabs,
            macActiveTabId = macActiveTabId,
            selectedTabId = previewState.selectedTabId,
            userPinned = previewState.userPinnedTab,
        )
    }

    val tabGroups = remember(macTabs, projects, tasks, macActiveTabId) {
        BrowserPreviewLogic.groupTabsByProject(
            tabs = macTabs,
            projects = projects,
            tasks = tasks,
            macActiveTabId = macActiveTabId,
        )
    }

    var selectedGroupKey by remember { mutableStateOf<String?>(null) }
    var showTabSwitcherSheet by remember { mutableStateOf(false) }

    // Keep active project group synced when the active tab switches
    LaunchedEffect(resolvedTab?.id, tabGroups) {
        val activeGroup = BrowserPreviewLogic.findGroupKeyForTab(tabGroups, resolvedTab?.id)
        if (activeGroup != null) {
            selectedGroupKey = activeGroup
        } else {
            selectedGroupKey = BrowserPreviewLogic.resolveSelectedGroupKey(
                groups = tabGroups,
                selectedGroupKey = selectedGroupKey,
                activeTabId = resolvedTab?.id,
            )
        }
    }

    val effectiveGroupKey = remember(tabGroups, selectedGroupKey, resolvedTab?.id) {
        BrowserPreviewLogic.resolveSelectedGroupKey(
            groups = tabGroups,
            selectedGroupKey = selectedGroupKey,
            activeTabId = resolvedTab?.id,
        )
    }
    val visibleGroupTabs = remember(tabGroups, effectiveGroupKey) {
        tabGroups.firstOrNull { it.groupKey == effectiveGroupKey }?.tabs.orEmpty()
    }

    val requestedOriginalUrl = previewState.customPreviewUrl ?: resolvedTab?.url.orEmpty()
    val loadTarget = remember(config, requestedOriginalUrl) {
        if (requestedOriginalUrl.isBlank()) null
        else BrowserPreviewLogic.resolveLoadTarget(config, requestedOriginalUrl)
    }

    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var lastRequestedKey by remember { mutableStateOf("") }
    var manualReloadNonce by remember { mutableIntStateOf(0) }
    var canGoBack by remember { mutableStateOf(false) }
    var canGoForward by remember { mutableStateOf(false) }
    var isPageLoading by remember { mutableStateOf(false) }
    var loadProgress by remember { mutableIntStateOf(0) }
    var displayUrl by remember { mutableStateOf("") }
    var urlInputText by remember { mutableStateOf("") }
    var isUrlBarFocused by remember { mutableStateOf(false) }
    var isCurrentProxied by remember { mutableStateOf(false) }
    var isCurrentLocalFile by remember { mutableStateOf(false) }
    var pageErrorMessage by remember { mutableStateOf<String?>(null) }

    val latestConfig by rememberUpdatedState(config)
    val latestIsUrlFocused by rememberUpdatedState(isUrlBarFocused)
    val latestLoadTarget by rememberUpdatedState(loadTarget)
    val latestOnOpenCustomUrl by rememberUpdatedState(onOpenCustomUrl)

    // Keep URL bar & mode badges synced whenever requested URL or loadTarget changes
    LaunchedEffect(requestedOriginalUrl, loadTarget) {
        if (requestedOriginalUrl.isBlank()) {
            displayUrl = ""
            if (!isUrlBarFocused) urlInputText = ""
            isCurrentProxied = false
            isCurrentLocalFile = false
            pageErrorMessage = null
            lastRequestedKey = ""
        } else {
            displayUrl = requestedOriginalUrl
            if (!isUrlBarFocused) urlInputText = requestedOriginalUrl
            isCurrentProxied = loadTarget is PreviewLoadTarget.Proxied
            isCurrentLocalFile = loadTarget is PreviewLoadTarget.LocalFile
            if (loadTarget is PreviewLoadTarget.Invalid) {
                pageErrorMessage = loadTarget.reason
                isPageLoading = false
                lastRequestedKey = ""
            } else {
                pageErrorMessage = null
            }
        }
    }

    // Load target into WebView whenever target URL or reload/navigation nonce changes
    LaunchedEffect(webViewRef, loadTarget, previewState.navigationNonce, manualReloadNonce) {
        val target = loadTarget ?: return@LaunchedEffect
        if (target is PreviewLoadTarget.Invalid) {
            pageErrorMessage = target.reason
            isPageLoading = false
            lastRequestedKey = ""
            return@LaunchedEffect
        }
        val webView = webViewRef ?: return@LaunchedEffect
        when (target) {
            is PreviewLoadTarget.LocalFile -> {
                val requestKey = "file:${target.virtualLoadUrl}:${previewState.navigationNonce}:$manualReloadNonce"
                if (lastRequestedKey != requestKey) {
                    lastRequestedKey = requestKey
                    pageErrorMessage = null
                    isCurrentProxied = false
                    isCurrentLocalFile = true
                    isPageLoading = true
                    loadProgress = 15
                    webView.setBackgroundColor(AndroidColor.WHITE)
                    webView.loadUrl(target.virtualLoadUrl)
                }
            }

            is PreviewLoadTarget.Proxied -> {
                val requestKey = "proxied:${target.loadUrl}:${previewState.navigationNonce}:$manualReloadNonce"
                if (lastRequestedKey != requestKey) {
                    lastRequestedKey = requestKey
                    pageErrorMessage = null
                    isCurrentProxied = true
                    isCurrentLocalFile = false
                    isPageLoading = true
                    loadProgress = 15
                    webView.setBackgroundColor(if (colors.isDark) 0xFF0F1115.toInt() else AndroidColor.WHITE)
                    webView.loadUrl(target.loadUrl, target.authHeaders)
                }
            }

            is PreviewLoadTarget.Direct -> {
                val requestKey = "direct:${target.loadUrl}:${previewState.navigationNonce}:$manualReloadNonce"
                if (lastRequestedKey != requestKey) {
                    lastRequestedKey = requestKey
                    pageErrorMessage = null
                    isCurrentProxied = false
                    isCurrentLocalFile = false
                    isPageLoading = true
                    loadProgress = 15
                    webView.setBackgroundColor(if (colors.isDark) 0xFF0F1115.toInt() else AndroidColor.WHITE)
                    webView.loadUrl(target.loadUrl)
                }
            }

            is PreviewLoadTarget.Invalid -> Unit
        }
    }

    BackHandler(enabled = canGoBack) {
        webViewRef?.goBack()
    }

    DisposableEffect(Unit) {
        onDispose {
            webViewRef?.let { wv ->
                wv.stopLoading()
                wv.loadUrl("about:blank")
                wv.clearHistory()
                wv.destroy()
            }
            webViewRef = null
        }
    }

    fun syncDisplayUrlFromWebView(rawWebViewUrl: String?) {
        val current = rawWebViewUrl?.trim().orEmpty()
        if (current.isEmpty() || current == "about:blank") return
        val currentTarget = latestLoadTarget
        if (currentTarget is PreviewLoadTarget.LocalFile &&
            HtmlFilePreviewLogic.isVirtualPreviewEntryUrl(current)
        ) {
            val hashIdx = current.indexOf('#')
            val hashPart = if (hashIdx >= 0) current.substring(hashIdx) else ""
            val friendly = currentTarget.originalUrl.substringBefore('#') + hashPart
            isCurrentLocalFile = true
            isCurrentProxied = false
            displayUrl = friendly
            if (!latestIsUrlFocused) {
                urlInputText = friendly
            }
            return
        }
        val extracted = BrowserPreviewLogic.extractOriginalUrlFromProxied(
            serverUrl = latestConfig.serverUrl,
            currentWebViewUrl = current,
        )
        val friendly = extracted ?: current
        isCurrentLocalFile = BrowserPreviewLogic.isLocalFileUrl(friendly)
        isCurrentProxied = extracted != null ||
            BrowserPreviewLogic.isConductorProxyUrl(latestConfig.serverUrl, current)
        displayUrl = friendly
        if (!latestIsUrlFocused) {
            urlInputText = friendly
        }
    }

    fun submitUrlBar() {
        val normalized = BrowserPreviewLogic.normalizeUserInputUrl(urlInputText)
        focusManager.clearFocus()
        if (normalized.isBlank()) return
        onOpenCustomUrl(normalized, null)
    }

    fun triggerReload() {
        pageErrorMessage = null
        val target = loadTarget
        if (target is PreviewLoadTarget.LocalFile) {
            manualReloadNonce++
            return
        }
        val wv = webViewRef
        if (wv != null && !wv.url.isNullOrBlank() && wv.url != "about:blank") {
            wv.reload()
        } else {
            manualReloadNonce++
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.canvas),
    ) {
        // Opaque, top-layered browser chrome (seamlessly matches Scaffold status bar background)
        Surface(
            color = colors.canvas,
            tonalElevation = 0.dp,
            shadowElevation = 0.dp,
            modifier = Modifier
                .fillMaxWidth()
                .zIndex(2f),
        ) {
            Column(modifier = Modifier.fillMaxWidth()) {
                // Row 1: Compact Browser header + node switcher + mode badge + Tab Switcher button
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        imageVector = Icons.Default.Language,
                        contentDescription = null,
                        tint = colors.indigo,
                        modifier = Modifier.size(18.dp),
                    )
                    Text(
                        text = "Browser",
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = colors.textPrimary,
                        maxLines = 1,
                    )
                    if (activeNode != null || nodeCount > 0) {
                        Box(
                            modifier = Modifier.weight(1f),
                            contentAlignment = Alignment.CenterStart,
                        ) {
                            TailnetNodeSwitcherPill(
                                activeNode = activeNode,
                                nodeCount = nodeCount,
                                transportState = transportState,
                                onClick = onOpenNodeSwitcher,
                            )
                        }
                    } else {
                        Spacer(modifier = Modifier.weight(1f))
                    }

                    if (isCurrentLocalFile || isCurrentProxied) {
                        val badgeColorBg = if (isCurrentLocalFile) colors.indigoBg else colors.emeraldBg
                        val badgeColorBorder = if (isCurrentLocalFile) colors.indigoBorder else colors.emeraldBorder
                        val badgeColorText = if (isCurrentLocalFile) colors.indigoText else colors.emeraldText
                        Surface(
                            color = badgeColorBg,
                            shape = RoundedCornerShape(99.dp),
                            border = BorderStroke(1.dp, badgeColorBorder),
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 7.dp, vertical = 3.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Icon(
                                    imageVector = if (isCurrentLocalFile) Icons.Default.Description else Icons.Default.Computer,
                                    contentDescription = null,
                                    tint = badgeColorText,
                                    modifier = Modifier.size(11.dp),
                                )
                                Text(
                                    text = if (isCurrentLocalFile) "Mac File" else "Mac 経由",
                                    fontSize = 10.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = badgeColorText,
                                    maxLines = 1,
                                )
                            }
                        }
                    }

                    // Tab Switcher pill button (opens project-grouped tab list sheet)
                    if (macTabs.isNotEmpty()) {
                        Surface(
                            color = if (showTabSwitcherSheet) colors.indigoBg else colors.surfaceSubtle,
                            shape = RoundedCornerShape(8.dp),
                            border = BorderStroke(
                                1.dp,
                                if (showTabSwitcherSheet) colors.indigoBorder else colors.border,
                            ),
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .clickable { showTabSwitcherSheet = true },
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Icon(
                                    imageVector = Icons.Default.Layers,
                                    contentDescription = "プロジェクト別タブ一覧",
                                    tint = if (showTabSwitcherSheet) colors.indigoText else colors.textSecondary,
                                    modifier = Modifier.size(13.dp),
                                )
                                Text(
                                    text = "${macTabs.size}",
                                    fontSize = 11.5.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = if (showTabSwitcherSheet) colors.indigoText else colors.textPrimary,
                                    maxLines = 1,
                                )
                            }
                        }
                    }
                }

                // Row 2: Project Group selector strip (groups synced tabs by project)
                if (tabGroups.isNotEmpty()) {
                    LazyRow(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(bottom = 6.dp),
                        contentPadding = PaddingValues(horizontal = 12.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        items(tabGroups, key = { it.groupKey }) { group ->
                            val isSelectedGroup = group.groupKey == effectiveGroupKey
                            ProjectTabGroupPill(
                                group = group,
                                isSelected = isSelectedGroup,
                                onClick = {
                                    selectedGroupKey = group.groupKey
                                    // If user taps a different project group that doesn't hold the active tab,
                                    // leave current page or switch to its first tab only if already selected once
                                    if (!isSelectedGroup && group.tabs.size == 1) {
                                        onSelectMacTab(group.tabs.first().id)
                                    }
                                },
                            )
                        }
                    }
                }

                // Row 3: Tabs inside the selected project group (plus custom preview chip if active)
                if (visibleGroupTabs.isNotEmpty() || !previewState.customPreviewUrl.isNullOrBlank()) {
                    LazyRow(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(bottom = 7.dp),
                        contentPadding = PaddingValues(horizontal = 12.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        if (!previewState.customPreviewUrl.isNullOrBlank()) {
                            item(key = "custom-preview-tab") {
                                CustomPreviewTabChip(
                                    title = previewState.customPreviewTitle
                                        ?: formatCustomPreviewTitle(previewState.customPreviewUrl),
                                    isLocalFile = BrowserPreviewLogic.isLocalFileUrl(previewState.customPreviewUrl),
                                    isLocalServer = BrowserPreviewLogic.isLoopbackUrl(previewState.customPreviewUrl),
                                    onClose = onClearCustomUrl,
                                )
                            }
                        }
                        items(visibleGroupTabs, key = { it.id }) { tab ->
                            val isSelected = previewState.customPreviewUrl.isNullOrBlank() &&
                                resolvedTab?.id == tab.id
                            val isMacActive = macActiveTabId == tab.id
                            SyncedBrowserTabChip(
                                tab = tab,
                                isSelected = isSelected,
                                isMacActive = isMacActive,
                                onClick = { onSelectMacTab(tab.id) },
                            )
                        }
                    }
                }

                HorizontalDivider(thickness = 1.dp, color = colors.borderSubtle)

                // Row 4: Navigation & URL toolbar
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(colors.canvas)
                        .padding(horizontal = 6.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    IconButton(
                        onClick = { webViewRef?.goBack() },
                        enabled = canGoBack,
                        modifier = Modifier.size(34.dp),
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                            contentDescription = "戻る",
                            tint = if (canGoBack) colors.textPrimary else colors.textSubtle,
                            modifier = Modifier.size(18.dp),
                        )
                    }
                    IconButton(
                        onClick = { webViewRef?.goForward() },
                        enabled = canGoForward,
                        modifier = Modifier.size(34.dp),
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Filled.ArrowForward,
                            contentDescription = "進む",
                            tint = if (canGoForward) colors.textPrimary else colors.textSubtle,
                            modifier = Modifier.size(18.dp),
                        )
                    }
                    IconButton(
                        onClick = {
                            val wv = webViewRef
                            if (isPageLoading && wv != null) {
                                wv.stopLoading()
                                isPageLoading = false
                            } else {
                                triggerReload()
                            }
                        },
                        enabled = requestedOriginalUrl.isNotBlank(),
                        modifier = Modifier.size(34.dp),
                    ) {
                        Icon(
                            imageVector = if (isPageLoading) Icons.Default.Close else Icons.Default.Refresh,
                            contentDescription = if (isPageLoading) "読み込み停止" else "再読み込み",
                            tint = if (requestedOriginalUrl.isNotBlank()) colors.textPrimary else colors.textSubtle,
                            modifier = Modifier.size(18.dp),
                        )
                    }

                    // Address bar
                    Surface(
                        color = colors.surfaceSubtle,
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(
                            1.dp,
                            if (isUrlBarFocused) colors.indigo else colors.borderSubtle,
                        ),
                        modifier = Modifier.weight(1f),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = 34.dp)
                                .padding(horizontal = 8.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            if (displayUrl.isNotBlank() && !isUrlBarFocused) {
                                val badgeLabel = when {
                                    isCurrentLocalFile -> "File"
                                    isCurrentProxied -> "Mac"
                                    else -> "Web"
                                }
                                Surface(
                                    color = if (isCurrentLocalFile || isCurrentProxied) colors.indigoBg else colors.skyBg,
                                    shape = RoundedCornerShape(5.dp),
                                ) {
                                    Text(
                                        text = badgeLabel,
                                        fontSize = 9.5.sp,
                                        fontWeight = FontWeight.Bold,
                                        color = if (isCurrentLocalFile || isCurrentProxied) colors.indigoText else colors.skyText,
                                        modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp),
                                    )
                                }
                            }
                            Box(
                                modifier = Modifier.weight(1f),
                                contentAlignment = Alignment.CenterStart,
                            ) {
                                if (urlInputText.isEmpty()) {
                                    Text(
                                        text = "127.0.0.1:8789 または file:///...",
                                        fontSize = 12.sp,
                                        fontFamily = FontFamily.Monospace,
                                        color = colors.textSubtle,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                BasicTextField(
                                    value = urlInputText,
                                    onValueChange = { urlInputText = it },
                                    singleLine = true,
                                    textStyle = TextStyle(
                                        color = colors.textPrimary,
                                        fontSize = 12.sp,
                                        fontFamily = FontFamily.Monospace,
                                    ),
                                    cursorBrush = SolidColor(colors.indigo),
                                    keyboardOptions = KeyboardOptions(
                                        keyboardType = KeyboardType.Uri,
                                        imeAction = ImeAction.Go,
                                    ),
                                    keyboardActions = KeyboardActions(
                                        onGo = { submitUrlBar() },
                                        onDone = { submitUrlBar() },
                                    ),
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .onFocusChanged { focusState ->
                                            isUrlBarFocused = focusState.isFocused
                                            if (!focusState.isFocused && displayUrl.isNotBlank()) {
                                                urlInputText = displayUrl
                                            }
                                        },
                                )
                            }
                            if (isUrlBarFocused && urlInputText.isNotEmpty()) {
                                Icon(
                                    imageVector = Icons.Default.Close,
                                    contentDescription = "クリア",
                                    tint = colors.textMuted,
                                    modifier = Modifier
                                        .size(16.dp)
                                        .clip(CircleShape)
                                        .clickable { urlInputText = "" },
                                )
                            }
                        }
                    }

                    // Open in external browser button (only for non-loopback, non-file http/https URLs)
                    val canOpenExternal = displayUrl.isNotBlank() &&
                        !BrowserPreviewLogic.isLoopbackUrl(displayUrl) &&
                        !BrowserPreviewLogic.isLocalFileUrl(displayUrl)
                    if (canOpenExternal) {
                        IconButton(
                            onClick = {
                                runCatching { uriHandler.openUri(displayUrl) }
                                    .onFailure { onShowFeedback("外部ブラウザで開けませんでした") }
                            },
                            modifier = Modifier.size(34.dp),
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Filled.OpenInNew,
                                contentDescription = "外部ブラウザで開く",
                                tint = colors.textMuted,
                                modifier = Modifier.size(17.dp),
                            )
                        }
                    }
                }

                if (isPageLoading && loadProgress in 1..99) {
                    LinearProgressIndicator(
                        progress = { loadProgress / 100f },
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(2.dp),
                        color = colors.indigo,
                        trackColor = colors.surfaceSubtle,
                    )
                } else {
                    HorizontalDivider(thickness = 1.dp, color = colors.borderSubtle)
                }
            }
        }

        // Main WebView / empty / error stage (clipToBounds ensures WebView never overdraws top/bottom bars)
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .clipToBounds()
                .background(colors.surfaceSecondary),
        ) {
            val shouldMountWebView = requestedOriginalUrl.isNotBlank() &&
                loadTarget != null &&
                loadTarget !is PreviewLoadTarget.Invalid

            if (shouldMountWebView) {
                AndroidView(
                    modifier = Modifier.fillMaxSize(),
                    factory = { ctx ->
                        WebView(ctx).apply {
                            val currentWebView = this
                            layoutParams = ViewGroup.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.MATCH_PARENT,
                            )
                            setBackgroundColor(
                                if (latestLoadTarget is PreviewLoadTarget.LocalFile) {
                                    AndroidColor.WHITE
                                } else if (colors.isDark) {
                                    0xFF0F1115.toInt()
                                } else {
                                    AndroidColor.WHITE
                                },
                            )
                            CookieManager.getInstance().apply {
                                setAcceptCookie(true)
                                setAcceptThirdPartyCookies(currentWebView, true)
                            }
                            settings.apply {
                                javaScriptEnabled = true
                                domStorageEnabled = true
                                allowFileAccess = false
                                allowContentAccess = false
                                @Suppress("DEPRECATION")
                                allowFileAccessFromFileURLs = false
                                @Suppress("DEPRECATION")
                                allowUniversalAccessFromFileURLs = false
                                useWideViewPort = true
                                loadWithOverviewMode = true
                                setSupportZoom(true)
                                builtInZoomControls = true
                                displayZoomControls = false
                                layoutAlgorithm = WebSettings.LayoutAlgorithm.TEXT_AUTOSIZING
                                mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                                mediaPlaybackRequiresUserGesture = false
                            }
                            webChromeClient = object : WebChromeClient() {
                                override fun onProgressChanged(view: WebView?, newProgress: Int) {
                                    loadProgress = newProgress
                                    isPageLoading = newProgress in 1..99
                                }
                            }
                            webViewClient = object : WebViewClient() {
                                override fun shouldInterceptRequest(
                                    view: WebView?,
                                    request: WebResourceRequest?,
                                ): WebResourceResponse? {
                                    val reqUrl = request?.url?.toString() ?: return null
                                    val activeTarget = latestLoadTarget
                                    if (activeTarget is PreviewLoadTarget.LocalFile) {
                                        // Isolate local HTML reports from Conductor server origin
                                        if (HtmlFilePreviewLogic.isSameOriginAsServer(reqUrl, latestConfig.serverUrl)) {
                                            return WebResourceResponse(
                                                "text/plain",
                                                "UTF-8",
                                                403,
                                                "Forbidden",
                                                emptyMap(),
                                                ByteArrayInputStream(ByteArray(0)),
                                            )
                                        }
                                        // Stream main local file directly from /api/media/file-raw (no size limit)
                                        if (HtmlFilePreviewLogic.isVirtualPreviewEntryUrl(reqUrl)) {
                                            return when (
                                                val streamed = api.openRemoteRawFileStreamBlocking(
                                                    config = latestConfig,
                                                    localPath = activeTarget.localPath,
                                                )
                                            ) {
                                                is RemoteRawStreamResult.Success -> {
                                                    val res = streamed.resource
                                                    val isHtml = res.mimeType.startsWith("text/html", ignoreCase = true) ||
                                                        HtmlFilePreviewLogic.isHtmlPath(activeTarget.localPath)
                                                    val bodyStream = if (isHtml) {
                                                        HtmlFilePreviewLogic.wrapHtmlStreamWithViewportMeta(
                                                            source = res.inputStream,
                                                            charsetName = res.charset,
                                                        )
                                                    } else {
                                                        res.inputStream
                                                    }
                                                    WebResourceResponse(
                                                        res.mimeType,
                                                        res.charset ?: "UTF-8",
                                                        bodyStream,
                                                    )
                                                }

                                                is RemoteRawStreamResult.Error -> {
                                                    val errCode = if (streamed.statusCode in 400..599) streamed.statusCode else 502
                                                    mainHandler.post {
                                                        isPageLoading = false
                                                        pageErrorMessage = streamed.message
                                                    }
                                                    WebResourceResponse(
                                                        "text/plain",
                                                        "UTF-8",
                                                        errCode,
                                                        "Error",
                                                        emptyMap(),
                                                        ByteArrayInputStream(streamed.message.toByteArray(Charsets.UTF_8)),
                                                    )
                                                }
                                            }
                                        }
                                        // Stream relative assets from /api/media/raw
                                        val relPath = HtmlFilePreviewLogic.extractVirtualRelativeAssetPath(reqUrl)
                                        if (relPath != null) {
                                            val asset = api.openRemoteRawAssetStreamBlocking(
                                                config = latestConfig,
                                                relativePath = relPath,
                                                basePath = activeTarget.localPath,
                                            )
                                            return if (asset != null) {
                                                WebResourceResponse(
                                                    asset.mimeType,
                                                    asset.charset,
                                                    asset.inputStream,
                                                )
                                            } else {
                                                WebResourceResponse(
                                                    "text/plain",
                                                    "UTF-8",
                                                    404,
                                                    "Not Found",
                                                    emptyMap(),
                                                    ByteArrayInputStream(ByteArray(0)),
                                                )
                                            }
                                        }
                                    }
                                    return super.shouldInterceptRequest(view, request)
                                }

                                override fun shouldOverrideUrlLoading(
                                    view: WebView?,
                                    request: WebResourceRequest?,
                                ): Boolean {
                                    val reqUri = request?.url ?: return false
                                    val scheme = reqUri.scheme?.lowercase().orEmpty()
                                    val urlStr = reqUri.toString()

                                    // Handle links inside a streamed Mac local file (file://)
                                    val activeTarget = latestLoadTarget
                                    if (activeTarget is PreviewLoadTarget.LocalFile) {
                                        return when (
                                            val action = HtmlFilePreviewLogic.classifyWebViewNavigation(
                                                requestUrl = urlStr,
                                                conductorServerUrl = latestConfig.serverUrl,
                                            )
                                        ) {
                                            HtmlPreviewNavigationAction.AllowInWebView -> false
                                            is HtmlPreviewNavigationAction.OpenLocalFile -> {
                                                val nextUrl = if (BrowserPreviewLogic.isLocalFileUrl(action.target)) {
                                                    action.target
                                                } else {
                                                    val hashIdx = action.target.indexOf('#')
                                                    val relPart = if (hashIdx >= 0) action.target.substring(0, hashIdx) else action.target
                                                    val fragPart = if (hashIdx >= 0) action.target.substring(hashIdx + 1) else null
                                                    BrowserPreviewLogic.resolveRelativeLocalFileUrl(
                                                        currentLocalPath = activeTarget.localPath,
                                                        relativePath = relPart,
                                                        fragment = fragPart,
                                                    )
                                                }
                                                if (!nextUrl.isNullOrBlank()) {
                                                    latestOnOpenCustomUrl(nextUrl, null)
                                                }
                                                true
                                            }

                                            is HtmlPreviewNavigationAction.OpenExternalOrBrowser -> {
                                                latestOnOpenCustomUrl(action.url, null)
                                                true
                                            }

                                            is HtmlPreviewNavigationAction.OpenExternalScheme -> {
                                                runCatching {
                                                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(action.url)))
                                                }
                                                true
                                            }

                                            is HtmlPreviewNavigationAction.Block -> true
                                        }
                                    }

                                    if (scheme == "file") {
                                        latestOnOpenCustomUrl(urlStr, null)
                                        return true
                                    }

                                    if (scheme != "http" && scheme != "https") {
                                        runCatching {
                                            context.startActivity(Intent(Intent.ACTION_VIEW, reqUri))
                                        }
                                        return true
                                    }

                                    // Intercept direct loopback navigations and route through Mac proxy
                                    if (BrowserPreviewLogic.isLoopbackUrl(urlStr)) {
                                        val proxiedTarget = BrowserPreviewLogic.resolveLoadTarget(
                                            config = latestConfig,
                                            rawUrl = urlStr,
                                        )
                                        if (proxiedTarget is PreviewLoadTarget.Proxied) {
                                            view?.loadUrl(
                                                proxiedTarget.loadUrl,
                                                proxiedTarget.authHeaders,
                                            )
                                            return true
                                        }
                                    }
                                    return false
                                }

                                override fun onPageStarted(
                                    view: WebView?,
                                    url: String?,
                                    favicon: Bitmap?,
                                ) {
                                    isPageLoading = true
                                    pageErrorMessage = null
                                    syncDisplayUrlFromWebView(url)
                                    canGoBack = view?.canGoBack() == true
                                    canGoForward = view?.canGoForward() == true
                                }

                                override fun onPageFinished(view: WebView?, url: String?) {
                                    isPageLoading = false
                                    loadProgress = 100
                                    syncDisplayUrlFromWebView(url)
                                    canGoBack = view?.canGoBack() == true
                                    canGoForward = view?.canGoForward() == true
                                }

                                override fun doUpdateVisitedHistory(
                                    view: WebView?,
                                    url: String?,
                                    isReload: Boolean,
                                ) {
                                    syncDisplayUrlFromWebView(url)
                                    canGoBack = view?.canGoBack() == true
                                    canGoForward = view?.canGoForward() == true
                                }

                                override fun onReceivedError(
                                    view: WebView?,
                                    request: WebResourceRequest?,
                                    error: WebResourceError?,
                                ) {
                                    if (request?.isForMainFrame == true) {
                                        isPageLoading = false
                                        val desc = error?.description?.toString().orEmpty()
                                        pageErrorMessage = if (desc.isNotBlank()) {
                                            "ページを読み込めませんでした: $desc"
                                        } else {
                                            "ページを読み込めませんでした"
                                        }
                                    }
                                }

                                override fun onReceivedHttpError(
                                    view: WebView?,
                                    request: WebResourceRequest?,
                                    errorResponse: WebResourceResponse?,
                                ) {
                                    if (request?.isForMainFrame == true) {
                                        val code = errorResponse?.statusCode ?: 0
                                        if (code == 401 || code == 403 || code == 404 || code == 502 || code == 504) {
                                            isPageLoading = false
                                            if (pageErrorMessage.isNullOrBlank()) {
                                                pageErrorMessage = when (code) {
                                                    401 -> "認証エラー (401): Conductor の Bearer Token を確認してください"
                                                    403 -> "アクセスが拒否されました (403)"
                                                    404 -> "ページまたはファイルが見つかりません (404)"
                                                    502 -> "Mac 上のローカルサーバーに接続できませんでした (502 Bad Gateway)"
                                                    504 -> "Mac 上のローカルサーバーがタイムアウトしました (504 Gateway Timeout)"
                                                    else -> "HTTP エラー ($code)"
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            webViewRef = this
                        }
                    },
                    update = { wv ->
                        if (webViewRef !== wv) {
                            webViewRef = wv
                        }
                    },
                )
            } else if (requestedOriginalUrl.isBlank()) {
                // Empty state when no Mac browser tabs are open
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(horizontal = 28.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    Surface(
                        color = colors.indigoBg,
                        shape = CircleShape,
                        modifier = Modifier.size(52.dp),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(
                                imageVector = Icons.Default.Language,
                                contentDescription = null,
                                tint = colors.indigoText,
                                modifier = Modifier.size(26.dp),
                            )
                        }
                    }
                    Spacer(modifier = Modifier.height(14.dp))
                    Text(
                        text = "Mac のプレビュータブはありません",
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = colors.textPrimary,
                        textAlign = TextAlign.Center,
                    )
                    Spacer(modifier = Modifier.height(6.dp))
                    Text(
                        text = "Mac 版 Conductor の右ペインブラウザでページや HTML レポートを開くと、ローカルサーバーや file:// もここに表示されます。",
                        fontSize = 12.5.sp,
                        lineHeight = 19.sp,
                        color = colors.textMuted,
                        textAlign = TextAlign.Center,
                    )
                    Spacer(modifier = Modifier.height(12.dp))
                    Surface(
                        color = colors.card,
                        shape = RoundedCornerShape(10.dp),
                        border = BorderStroke(1.dp, colors.borderSubtle),
                    ) {
                        Text(
                            text = "例: 127.0.0.1:8789 または file:///Users/.../report.html",
                            fontSize = 11.5.sp,
                            fontFamily = FontFamily.Monospace,
                            color = colors.textSecondary,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                        )
                    }
                }
            }

            // Error overlay for invalid URL / proxy / network / file failures
            val err = pageErrorMessage
            if (!err.isNullOrBlank() && requestedOriginalUrl.isNotBlank()) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(colors.surfaceSecondary)
                        .padding(24.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Surface(
                        color = colors.card,
                        shape = RoundedCornerShape(14.dp),
                        border = BorderStroke(1.dp, colors.roseBorder),
                        modifier = Modifier.widthIn(max = 360.dp),
                    ) {
                        Column(
                            modifier = Modifier.padding(18.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Default.WarningAmber,
                                contentDescription = null,
                                tint = colors.rose,
                                modifier = Modifier.size(28.dp),
                            )
                            Text(
                                text = "ページを表示できませんでした",
                                fontSize = 14.5.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = colors.textPrimary,
                                textAlign = TextAlign.Center,
                            )
                            Text(
                                text = err,
                                fontSize = 12.sp,
                                lineHeight = 18.sp,
                                color = colors.textSecondary,
                                textAlign = TextAlign.Center,
                            )
                            Button(
                                onClick = { triggerReload() },
                                shape = RoundedCornerShape(10.dp),
                                colors = ButtonDefaults.buttonColors(
                                    containerColor = colors.indigoAction,
                                    contentColor = Color.White,
                                ),
                            ) {
                                Icon(
                                    imageVector = Icons.Default.Refresh,
                                    contentDescription = null,
                                    modifier = Modifier.size(16.dp),
                                )
                                Spacer(modifier = Modifier.width(6.dp))
                                Text("再試行", fontSize = 13.sp)
                            }
                        }
                    }
                }
            }
        }
    }

    // Project-Grouped Browser Tab Switcher Bottom Sheet
    if (showTabSwitcherSheet) {
        val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(
            onDismissRequest = { showTabSwitcherSheet = false },
            sheetState = sheetState,
            containerColor = colors.card,
            contentColor = colors.textPrimary,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 16.dp)
                    .padding(bottom = 16.dp),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(bottom = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Default.Layers,
                            contentDescription = null,
                            tint = colors.indigo,
                            modifier = Modifier.size(18.dp),
                        )
                        Text(
                            text = "プロジェクト別タブ (${macTabs.size})",
                            fontSize = 15.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = colors.textPrimary,
                        )
                    }
                    IconButton(
                        onClick = { showTabSwitcherSheet = false },
                        modifier = Modifier.size(32.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Default.Close,
                            contentDescription = "閉じる",
                            tint = colors.textMuted,
                            modifier = Modifier.size(18.dp),
                        )
                    }
                }

                LazyColumn(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 480.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    items(tabGroups, key = { it.groupKey }) { group ->
                        val groupAccent = parseConductorHexColor(group.colorHex)
                        Column(
                            modifier = Modifier.fillMaxWidth(),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            // Project section header
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 2.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(8.dp)
                                        .clip(CircleShape)
                                        .background(groupAccent),
                                )
                                Text(
                                    text = group.projectName,
                                    fontSize = 12.5.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    color = colors.textPrimary,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f, fill = false),
                                )
                                Surface(
                                    color = colors.surfaceSubtle,
                                    shape = RoundedCornerShape(99.dp),
                                ) {
                                    Text(
                                        text = "${group.tabs.size}",
                                        fontSize = 10.5.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = colors.textMuted,
                                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
                                    )
                                }
                            }

                            // Tabs in this project group
                            group.tabs.forEach { tab ->
                                val isSelected = previewState.customPreviewUrl.isNullOrBlank() &&
                                    resolvedTab?.id == tab.id
                                val isMacActive = macActiveTabId == tab.id
                                val isFile = BrowserPreviewLogic.isLocalFileUrl(tab.url)
                                val isLocal = BrowserPreviewLogic.isLoopbackUrl(tab.url)
                                Surface(
                                    color = if (isSelected) colors.indigoBg else colors.surfaceSecondary,
                                    shape = RoundedCornerShape(10.dp),
                                    border = BorderStroke(
                                        1.dp,
                                        if (isSelected) colors.indigoBorder else colors.borderSubtle,
                                    ),
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(10.dp))
                                        .clickable {
                                            selectedGroupKey = group.groupKey
                                            onSelectMacTab(tab.id)
                                            showTabSwitcherSheet = false
                                        },
                                ) {
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(horizontal = 12.dp, vertical = 10.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                                    ) {
                                        Icon(
                                            imageVector = when {
                                                isFile -> Icons.Default.Description
                                                isLocal -> Icons.Default.Computer
                                                else -> Icons.Default.Public
                                            },
                                            contentDescription = null,
                                            tint = if (isSelected) colors.indigoText else colors.textMuted,
                                            modifier = Modifier.size(16.dp),
                                        )
                                        Column(
                                            modifier = Modifier.weight(1f),
                                            verticalArrangement = Arrangement.spacedBy(2.dp),
                                        ) {
                                            Row(
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                                            ) {
                                                if (isMacActive) {
                                                    Box(
                                                        modifier = Modifier
                                                            .size(6.dp)
                                                            .clip(CircleShape)
                                                            .background(colors.emerald),
                                                    )
                                                }
                                                Text(
                                                    text = BrowserPreviewLogic.formatTabDisplayTitle(tab),
                                                    fontSize = 13.sp,
                                                    fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                                                    color = if (isSelected) colors.indigoText else colors.textPrimary,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                            }
                                            Text(
                                                text = BrowserPreviewLogic.formatTabSubtitle(tab),
                                                fontSize = 11.sp,
                                                fontFamily = FontFamily.Monospace,
                                                color = colors.textMuted,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        }
                                        if (isSelected) {
                                            Icon(
                                                imageVector = Icons.Default.Check,
                                                contentDescription = "選択中",
                                                tint = colors.indigoText,
                                                modifier = Modifier.size(16.dp),
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

private fun formatCustomPreviewTitle(rawUrl: String): String {
    if (BrowserPreviewLogic.isLocalFileUrl(rawUrl)) {
        val localPath = BrowserPreviewLogic.extractLocalFilePath(rawUrl)
        val base = localPath?.substringAfterLast('/')?.substringAfterLast('\\')
        if (!base.isNullOrBlank()) return base
    }
    return rawUrl.removePrefix("http://").removePrefix("https://")
}

@Composable
private fun ProjectTabGroupPill(
    group: BrowserTabProjectGroup,
    isSelected: Boolean,
    onClick: () -> Unit,
) {
    val colors = ConductorTheme.colors
    val dotColor = parseConductorHexColor(group.colorHex)
    Surface(
        color = if (isSelected) colors.indigoBg else colors.surfaceSubtle,
        shape = RoundedCornerShape(8.dp),
        border = BorderStroke(
            1.dp,
            if (isSelected) colors.indigoBorder else colors.borderSubtle,
        ),
        modifier = Modifier
            .clip(RoundedCornerShape(8.dp))
            .clickable(onClick = onClick),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 9.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(7.dp)
                    .clip(CircleShape)
                    .background(dotColor),
            )
            Text(
                text = group.projectName,
                fontSize = 11.5.sp,
                fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                color = if (isSelected) colors.indigoText else colors.textPrimary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 140.dp),
            )
            Text(
                text = "${group.tabs.size}",
                fontSize = 10.5.sp,
                fontWeight = FontWeight.SemiBold,
                color = if (isSelected) colors.indigoText else colors.textMuted,
            )
            if (group.hasMacActiveTab) {
                Box(
                    modifier = Modifier
                        .size(5.dp)
                        .clip(CircleShape)
                        .background(colors.emerald),
                )
            }
        }
    }
}

@Composable
private fun SyncedBrowserTabChip(
    tab: BrowserTab,
    isSelected: Boolean,
    isMacActive: Boolean,
    onClick: () -> Unit,
) {
    val colors = ConductorTheme.colors
    val isLocalFile = remember(tab.url) { BrowserPreviewLogic.isLocalFileUrl(tab.url) }
    val isLocalServer = remember(tab.url) { BrowserPreviewLogic.isLoopbackUrl(tab.url) }
    val label = remember(tab) { BrowserPreviewLogic.formatTabDisplayTitle(tab) }

    Surface(
        color = if (isSelected) colors.indigoBg else colors.card,
        shape = RoundedCornerShape(99.dp),
        border = BorderStroke(
            1.dp,
            if (isSelected) colors.indigoBorder else colors.borderSubtle,
        ),
        modifier = Modifier
            .clip(RoundedCornerShape(99.dp))
            .clickable(onClick = onClick),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            if (isMacActive) {
                Box(
                    modifier = Modifier
                        .size(6.dp)
                        .clip(CircleShape)
                        .background(colors.emerald),
                )
            }
            Icon(
                imageVector = when {
                    isLocalFile -> Icons.Default.Description
                    isLocalServer -> Icons.Default.Computer
                    else -> Icons.Default.Public
                },
                contentDescription = null,
                tint = if (isSelected) colors.indigoText else colors.textMuted,
                modifier = Modifier.size(12.dp),
            )
            Text(
                text = label,
                fontSize = 11.5.sp,
                fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                color = if (isSelected) colors.indigoText else colors.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 160.dp),
            )
        }
    }
}

@Composable
private fun CustomPreviewTabChip(
    title: String,
    isLocalFile: Boolean,
    isLocalServer: Boolean,
    onClose: () -> Unit,
) {
    val colors = ConductorTheme.colors
    Surface(
        color = colors.indigoBg,
        shape = RoundedCornerShape(99.dp),
        border = BorderStroke(1.dp, colors.indigo),
    ) {
        Row(
            modifier = Modifier.padding(start = 10.dp, end = 6.dp, top = 5.dp, bottom = 5.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Icon(
                imageVector = when {
                    isLocalFile -> Icons.Default.Description
                    isLocalServer -> Icons.Default.Computer
                    else -> Icons.Default.Public
                },
                contentDescription = null,
                tint = colors.indigoText,
                modifier = Modifier.size(12.dp),
            )
            Text(
                text = title,
                fontSize = 11.5.sp,
                fontWeight = FontWeight.SemiBold,
                color = colors.indigoText,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.widthIn(max = 150.dp),
            )
            Icon(
                imageVector = Icons.Default.Close,
                contentDescription = "プレビューを閉じる",
                tint = colors.indigoText,
                modifier = Modifier
                    .size(14.dp)
                    .clip(CircleShape)
                    .clickable(onClick = onClose),
            )
        }
    }
}
