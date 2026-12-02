package dev.conductor.mobile.ui.screens

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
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
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Computer
import androidx.compose.material.icons.filled.Language
import androidx.compose.material.icons.filled.Public
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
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
import dev.conductor.mobile.model.AppSnapshot
import dev.conductor.mobile.model.BrowserPreviewLogic
import dev.conductor.mobile.model.BrowserPreviewState
import dev.conductor.mobile.model.BrowserTab
import dev.conductor.mobile.model.ConnectionConfig
import dev.conductor.mobile.model.PreviewLoadTarget
import dev.conductor.mobile.model.StreamTransportState
import dev.conductor.mobile.model.TailnetNode
import dev.conductor.mobile.ui.components.TailnetNodeSwitcherPill
import dev.conductor.mobile.ui.theme.ConductorTheme

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun BrowserScreen(
    snapshot: AppSnapshot?,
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

    val macTabs = remember(snapshot?.browserTabs) {
        snapshot?.browserTabs.orEmpty().filter { it.url.isNotBlank() }
    }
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

    val requestedOriginalUrl = previewState.customPreviewUrl ?: resolvedTab?.url.orEmpty()
    val loadTarget = remember(config, requestedOriginalUrl) {
        if (requestedOriginalUrl.isBlank()) null
        else BrowserPreviewLogic.resolveLoadTarget(config, requestedOriginalUrl)
    }

    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var lastRequestedKey by remember { mutableStateOf("") }
    var canGoBack by remember { mutableStateOf(false) }
    var canGoForward by remember { mutableStateOf(false) }
    var isPageLoading by remember { mutableStateOf(false) }
    var loadProgress by remember { mutableIntStateOf(0) }
    var displayUrl by remember { mutableStateOf("") }
    var urlInputText by remember { mutableStateOf("") }
    var isUrlBarFocused by remember { mutableStateOf(false) }
    var isCurrentProxied by remember { mutableStateOf(false) }
    var pageErrorMessage by remember { mutableStateOf<String?>(null) }

    val latestConfig by rememberUpdatedState(config)
    val latestIsUrlFocused by rememberUpdatedState(isUrlBarFocused)

    // Keep URL bar synced with requested URL when switching tabs
    LaunchedEffect(requestedOriginalUrl, loadTarget) {
        if (requestedOriginalUrl.isBlank()) {
            displayUrl = ""
            if (!isUrlBarFocused) urlInputText = ""
            isCurrentProxied = false
            pageErrorMessage = null
        } else {
            displayUrl = requestedOriginalUrl
            if (!isUrlBarFocused) urlInputText = requestedOriginalUrl
            isCurrentProxied = loadTarget is PreviewLoadTarget.Proxied
        }
    }

    // Load target into WebView whenever target URL or navigationNonce changes
    LaunchedEffect(webViewRef, loadTarget, previewState.navigationNonce) {
        val webView = webViewRef ?: return@LaunchedEffect
        val target = loadTarget ?: return@LaunchedEffect
        when (target) {
            is PreviewLoadTarget.Invalid -> {
                pageErrorMessage = target.reason
            }

            is PreviewLoadTarget.Proxied -> {
                val requestKey = "proxied:${target.loadUrl}:${previewState.navigationNonce}"
                if (lastRequestedKey != requestKey) {
                    lastRequestedKey = requestKey
                    pageErrorMessage = null
                    isCurrentProxied = true
                    webView.loadUrl(target.loadUrl, target.authHeaders)
                }
            }

            is PreviewLoadTarget.Direct -> {
                val requestKey = "direct:${target.loadUrl}:${previewState.navigationNonce}"
                if (lastRequestedKey != requestKey) {
                    lastRequestedKey = requestKey
                    pageErrorMessage = null
                    isCurrentProxied = false
                    webView.loadUrl(target.loadUrl)
                }
            }
        }
    }

    BackHandler(enabled = canGoBack) {
        webViewRef?.goBack()
    }

    DisposableEffect(Unit) {
        onDispose {
            webViewRef?.let { wv ->
                wv.stopLoading()
                wv.destroy()
            }
            webViewRef = null
        }
    }

    fun syncDisplayUrlFromWebView(rawWebViewUrl: String?) {
        val current = rawWebViewUrl?.trim().orEmpty()
        if (current.isEmpty() || current == "about:blank") return
        val extracted = BrowserPreviewLogic.extractOriginalUrlFromProxied(
            serverUrl = latestConfig.serverUrl,
            currentWebViewUrl = current,
        )
        val friendly = extracted ?: current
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

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(colors.canvas),
    ) {
        // Synced Mac right-pane browser tabs bar
        Column(modifier = Modifier.background(colors.surfaceSecondary)) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Icon(
                    imageVector = Icons.Default.Language,
                    contentDescription = null,
                    tint = colors.indigo,
                    modifier = Modifier.size(16.dp),
                )
                Text(
                    text = "Browser",
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = colors.textPrimary,
                )
                if (macTabs.isNotEmpty()) {
                    Surface(
                        color = colors.indigoBg,
                        shape = RoundedCornerShape(99.dp),
                    ) {
                        Text(
                            text = "${macTabs.size}",
                            fontSize = 10.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = colors.indigoText,
                            modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
                        )
                    }
                }
                if (activeNode != null || nodeCount > 0) {
                    TailnetNodeSwitcherPill(
                        activeNode = activeNode,
                        nodeCount = nodeCount,
                        transportState = transportState,
                        onClick = onOpenNodeSwitcher,
                    )
                }
                Spacer(modifier = Modifier.weight(1f))
                if (isCurrentProxied) {
                    Surface(
                        color = colors.emeraldBg,
                        shape = RoundedCornerShape(99.dp),
                        border = BorderStroke(1.dp, colors.emeraldBorder),
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Icon(
                                imageVector = Icons.Default.Computer,
                                contentDescription = null,
                                tint = colors.emeraldText,
                                modifier = Modifier.size(11.dp),
                            )
                            Text(
                                text = "Mac 経由プロキシ",
                                fontSize = 10.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = colors.emeraldText,
                            )
                        }
                    }
                }
            }

            if (macTabs.isNotEmpty() || !previewState.customPreviewUrl.isNullOrBlank()) {
                LazyRow(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(bottom = 8.dp),
                    contentPadding = PaddingValues(horizontal = 12.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (!previewState.customPreviewUrl.isNullOrBlank()) {
                        item(key = "custom-preview-tab") {
                            CustomPreviewTabChip(
                                title = previewState.customPreviewTitle
                                    ?: previewState.customPreviewUrl.removePrefix("http://")
                                        .removePrefix("https://"),
                                isLocal = BrowserPreviewLogic.isLoopbackUrl(previewState.customPreviewUrl),
                                onClose = onClearCustomUrl,
                            )
                        }
                    }
                    items(macTabs, key = { it.id }) { tab ->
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
        }

        // Browser navigation & URL toolbar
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
                    if (wv != null) {
                        if (isPageLoading) {
                            wv.stopLoading()
                            isPageLoading = false
                        } else {
                            pageErrorMessage = null
                            if (wv.url.isNullOrBlank() || wv.url == "about:blank") {
                                when (val t = loadTarget) {
                                    is PreviewLoadTarget.Proxied -> wv.loadUrl(t.loadUrl, t.authHeaders)
                                    is PreviewLoadTarget.Direct -> wv.loadUrl(t.loadUrl)
                                    else -> Unit
                                }
                            } else {
                                wv.reload()
                            }
                        }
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
                        .padding(horizontal = 8.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (displayUrl.isNotBlank() && !isUrlBarFocused) {
                        Surface(
                            color = if (isCurrentProxied) colors.indigoBg else colors.skyBg,
                            shape = RoundedCornerShape(5.dp),
                        ) {
                            Text(
                                text = if (isCurrentProxied) "Mac" else "Web",
                                fontSize = 9.5.sp,
                                fontWeight = FontWeight.Bold,
                                color = if (isCurrentProxied) colors.indigoText else colors.skyText,
                                modifier = Modifier.padding(horizontal = 5.dp, vertical = 1.dp),
                            )
                        }
                    }
                    Box(modifier = Modifier.weight(1f)) {
                        if (urlInputText.isEmpty()) {
                            Text(
                                text = "http://127.0.0.1:8789/",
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
                }
            }

            // Open in external browser button (for non-loopback HTTPS URLs)
            if (displayUrl.isNotBlank() && !BrowserPreviewLogic.isLoopbackUrl(displayUrl)) {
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

        // Main WebView / empty / error stage
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .background(colors.surfaceSecondary),
        ) {
            if (requestedOriginalUrl.isNotBlank()) {
                AndroidView(
                    modifier = Modifier.fillMaxSize(),
                    factory = { ctx ->
                        WebView(ctx).apply {
                            val currentWebView = this
                            layoutParams = ViewGroup.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.MATCH_PARENT,
                            )
                            CookieManager.getInstance().apply {
                                setAcceptCookie(true)
                                setAcceptThirdPartyCookies(currentWebView, true)
                            }
                            settings.apply {
                                javaScriptEnabled = true
                                domStorageEnabled = true
                                useWideViewPort = true
                                loadWithOverviewMode = true
                                builtInZoomControls = true
                                displayZoomControls = false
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
                                override fun shouldOverrideUrlLoading(
                                    view: WebView?,
                                    request: WebResourceRequest?,
                                ): Boolean {
                                    val reqUri = request?.url ?: return false
                                    val scheme = reqUri.scheme?.lowercase().orEmpty()
                                    val urlStr = reqUri.toString()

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
                                        if (code == 401 || code == 403 || code == 502 || code == 504) {
                                            isPageLoading = false
                                            pageErrorMessage = when (code) {
                                                401 -> "認証エラー (401): Conductor の Bearer Token を確認してください"
                                                403 -> "アクセスが拒否されました (403): プロキシは Mac ローカルアドレスのみ許可されます"
                                                502 -> "Mac 上のローカルサーバーに接続できませんでした (502 Bad Gateway)"
                                                504 -> "Mac 上のローカルサーバーがタイムアウトしました (504 Gateway Timeout)"
                                                else -> "HTTP エラー ($code)"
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
            } else {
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
                        text = "Mac 版 Conductor の右ペインブラウザでページを開くか、タスク詳細の「プレビュー」をタップすると、Mac ローカルサーバーもプロキシ経由でここに表示されます。",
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
                            text = "例: 上のアドレスバーに 127.0.0.1:8789 を入力",
                            fontSize = 11.5.sp,
                            fontFamily = FontFamily.Monospace,
                            color = colors.textSecondary,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                        )
                    }
                }
            }

            // Error overlay for main-frame proxy/network failures
            val err = pageErrorMessage
            if (!err.isNullOrBlank() && requestedOriginalUrl.isNotBlank()) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(colors.canvas.copy(alpha = 0.94f))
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
                                onClick = {
                                    pageErrorMessage = null
                                    val wv = webViewRef
                                    when (val t = loadTarget) {
                                        is PreviewLoadTarget.Proxied -> wv?.loadUrl(t.loadUrl, t.authHeaders)
                                        is PreviewLoadTarget.Direct -> wv?.loadUrl(t.loadUrl)
                                        else -> Unit
                                    }
                                },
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
}

@Composable
private fun SyncedBrowserTabChip(
    tab: BrowserTab,
    isSelected: Boolean,
    isMacActive: Boolean,
    onClick: () -> Unit,
) {
    val colors = ConductorTheme.colors
    val isLocal = remember(tab.url) { BrowserPreviewLogic.isLoopbackUrl(tab.url) }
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
                imageVector = if (isLocal) Icons.Default.Computer else Icons.Default.Public,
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
                modifier = Modifier.widthIn(max = 150.dp),
            )
        }
    }
}

@Composable
private fun CustomPreviewTabChip(
    title: String,
    isLocal: Boolean,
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
                imageVector = if (isLocal) Icons.Default.Computer else Icons.Default.Public,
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
                modifier = Modifier.widthIn(max = 140.dp),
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
