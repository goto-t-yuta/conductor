package dev.conductor.mobile.ui.components

import android.annotation.SuppressLint
import android.content.Intent
import android.graphics.Color as AndroidColor
import android.net.Uri
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.InsertDriveFile
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Code
import androidx.compose.material.icons.filled.ContentCopy
import androidx.compose.material.icons.filled.Description
import androidx.compose.material.icons.filled.ErrorOutline
import androidx.compose.material.icons.filled.Image
import androidx.compose.material.icons.filled.Language
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Videocam
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import dev.conductor.mobile.data.ConductorApiClient
import dev.conductor.mobile.data.ImageSourceClassifier
import dev.conductor.mobile.data.RemoteRawStreamResult
import dev.conductor.mobile.model.ConnectionConfig
import dev.conductor.mobile.model.FileViewerMode
import dev.conductor.mobile.model.HtmlFilePreviewLogic
import dev.conductor.mobile.model.HtmlPreviewNavigationAction
import dev.conductor.mobile.model.RemoteFileResponse
import dev.conductor.mobile.ui.theme.ConductorColors
import dev.conductor.mobile.ui.theme.ConductorTheme
import java.io.ByteArrayInputStream
import kotlinx.coroutines.delay

data class FileViewerRequest(
    val target: String,
    val basePath: String? = null,
)

private sealed interface FileViewerUiState {
    data object Loading : FileViewerUiState
    data class Loaded(val file: RemoteFileResponse) : FileViewerUiState
    data class Error(val message: String) : FileViewerUiState
}

internal object FileViewerFormatting {
    fun formatFileSize(bytes: Long): String = when {
        bytes < 1024L -> "$bytes B"
        bytes < 1024L * 1024L -> "%.1f KB".format(bytes / 1024.0)
        else -> "%.2f MB".format(bytes / (1024.0 * 1024.0))
    }

    fun formatLineRangeBadge(startLine: Int?, endLine: Int?): String? {
        if (startLine == null || startLine <= 0) return null
        return if (endLine != null && endLine > startLine) {
            "L$startLine-L$endLine"
        } else {
            "L$startLine"
        }
    }
}

internal object CodeSyntaxHighlighter {
    private val tokenRegex = Regex(
        """("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|//.*$|\b(?:import|export|from|default|const|let|var|function|return|if|else|for|while|switch|case|break|continue|try|catch|finally|throw|new|class|interface|type|extends|implements|async|await|public|private|protected|readonly|static|fun|val|data|sealed|object|package|when|override|suspend|companion|internal|def|elif|pass|with|as|yield|lambda|struct|enum|impl|fn|pub|mut|match|true|false|null|undefined|None|True|False)\b|\b\d+(?:\.\d+)?\b|\b[A-Z][A-Za-z0-9_]{2,}\b)""",
    )

    private val hashCommentLangs = setOf(
        "python",
        "shell",
        "bash",
        "zsh",
        "fish",
        "yaml",
        "toml",
        "env",
        "dockerfile",
        "ruby",
        "makefile",
    )

    fun highlightLine(
        line: String,
        language: String?,
        isDark: Boolean,
        defaultColor: Color,
    ): AnnotatedString {
        if (line.isEmpty()) return AnnotatedString(" ")
        val commentColor = if (isDark) Color(0xFF64748B) else Color(0xFF6B7280)
        val keywordColor = if (isDark) Color(0xFFC084FC) else Color(0xFF7C3AED)
        val stringColor = if (isDark) Color(0xFF86EFAC) else Color(0xFF047857)
        val numberColor = if (isDark) Color(0xFFFDBA74) else Color(0xFFC2410C)
        val typeColor = if (isDark) Color(0xFF7DD3FC) else Color(0xFF0369A1)

        val trimmed = line.trimStart()
        val langLower = language?.lowercase().orEmpty()
        if (trimmed.startsWith("//") ||
            trimmed.startsWith("/*") ||
            trimmed.startsWith("* ") ||
            (langLower in hashCommentLangs && trimmed.startsWith("#"))
        ) {
            return buildAnnotatedString {
                append(line)
                addStyle(
                    SpanStyle(color = commentColor, fontStyle = FontStyle.Italic),
                    0,
                    line.length,
                )
            }
        }

        return buildAnnotatedString {
            var lastIdx = 0
            for (match in tokenRegex.findAll(line)) {
                val start = match.range.first
                val end = match.range.last + 1
                if (start > lastIdx) {
                    append(line.substring(lastIdx, start))
                }
                val token = match.value
                val style = when {
                    token.startsWith("//") -> SpanStyle(color = commentColor, fontStyle = FontStyle.Italic)
                    token.startsWith('"') || token.startsWith('\'') || token.startsWith('`') ->
                        SpanStyle(color = stringColor)
                    token.first().isDigit() -> SpanStyle(color = numberColor)
                    token.first().isUpperCase() && token !in setOf("True", "False", "None") ->
                        SpanStyle(color = typeColor)
                    else -> SpanStyle(color = keywordColor, fontWeight = FontWeight.SemiBold)
                }
                val spanStart = length
                append(token)
                addStyle(style, spanStart, length)
                lastIdx = end
            }
            if (lastIdx < line.length) {
                append(line.substring(lastIdx))
            }
            if (length == 0) {
                append(" ")
            }
            addStyle(SpanStyle(color = defaultColor), 0, 0)
        }
    }
}

@Composable
fun ConductorFileViewerDialog(
    request: FileViewerRequest,
    api: ConductorApiClient,
    config: ConnectionConfig?,
    onDismiss: () -> Unit,
    onOpenNestedFile: (FileViewerRequest) -> Unit = {},
    onOpenUrl: (String) -> Unit = {},
) {
    val colors = ConductorTheme.colors
    val clipboard = LocalClipboardManager.current
    var retryNonce by remember(request) { mutableIntStateOf(0) }
    var uiState by remember(request, retryNonce) { mutableStateOf<FileViewerUiState>(FileViewerUiState.Loading) }
    var viewerMode by remember(request, retryNonce) { mutableStateOf(FileViewerMode.PREVIEW) }
    var htmlReloadNonce by remember(request, retryNonce) { mutableIntStateOf(0) }
    var wrapLines by remember(request) { mutableStateOf(false) }
    var copiedContent by remember(request) { mutableStateOf(false) }
    var copiedPath by remember(request) { mutableStateOf(false) }

    LaunchedEffect(copiedContent) {
        if (copiedContent) {
            delay(1_600L)
            copiedContent = false
        }
    }

    LaunchedEffect(copiedPath) {
        if (copiedPath) {
            delay(1_600L)
            copiedPath = false
        }
    }

    LaunchedEffect(request, config, retryNonce) {
        uiState = FileViewerUiState.Loading
        val result = api.fetchRemoteFile(
            config = config,
            rawPath = request.target,
            basePath = request.basePath,
            contentMode = "preview",
        )
        uiState = result.fold(
            onSuccess = { loaded ->
                viewerMode = HtmlFilePreviewLogic.defaultViewerMode(loaded)
                FileViewerUiState.Loaded(loaded)
            },
            onFailure = { err -> FileViewerUiState.Error(err.message ?: "ファイルを読み込めませんでした") },
        )
    }

    val loadedFile = (uiState as? FileViewerUiState.Loaded)?.file
    val isHtmlLoadedFile = HtmlFilePreviewLogic.isHtmlFile(loadedFile)
    val displayTitle = loadedFile?.fileName?.ifBlank { null }
        ?: ImageSourceClassifier.extractDisplayFileName(request.target).ifBlank { "ファイル" }
    val displayPath = loadedFile?.filePath?.ifBlank { null } ?: request.target
    val badgeText = loadedFile?.let { f ->
        f.language?.takeIf { it.isNotBlank() } ?: when {
            isHtmlLoadedFile -> "HTML"
            f.kind == "image" -> "IMAGE"
            f.kind == "video" -> "VIDEO"
            f.kind == "markdown" -> "Markdown"
            f.kind == "binary" -> "BINARY"
            else -> "TEXT"
        }
    }
    val lineRangeBadge = FileViewerFormatting.formatLineRangeBadge(
        loadedFile?.startLine,
        loadedFile?.endLine,
    )
    val headerIcon = when {
        isHtmlLoadedFile -> Icons.Default.Language
        loadedFile?.kind == "image" -> Icons.Default.Image
        loadedFile?.kind == "video" -> Icons.Default.Videocam
        loadedFile?.kind == "markdown" -> Icons.Default.Description
        loadedFile?.kind == "code" -> Icons.Default.Code
        else -> Icons.AutoMirrored.Filled.InsertDriveFile
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false,
        ),
    ) {
        Surface(
            color = colors.canvas,
            modifier = Modifier.fillMaxSize(),
        ) {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .statusBarsPadding()
                    .navigationBarsPadding(),
            ) {
                // Top Header Bar
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(colors.surfaceSecondary)
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        imageVector = headerIcon,
                        contentDescription = null,
                        tint = colors.indigo,
                        modifier = Modifier.size(18.dp),
                    )
                    Column(
                        modifier = Modifier.weight(1f),
                        verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                        Text(
                            text = displayTitle,
                            fontSize = 14.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            color = colors.textPrimary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            if (!badgeText.isNullOrBlank()) {
                                Surface(
                                    color = colors.indigoBg,
                                    shape = RoundedCornerShape(6.dp),
                                ) {
                                    Text(
                                        text = badgeText,
                                        fontSize = 10.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = colors.indigoText,
                                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
                                    )
                                }
                            }
                            if (!lineRangeBadge.isNullOrBlank()) {
                                Surface(
                                    color = colors.amberBg,
                                    shape = RoundedCornerShape(6.dp),
                                ) {
                                    Text(
                                        text = lineRangeBadge,
                                        fontFamily = FontFamily.Monospace,
                                        fontSize = 10.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = colors.amberText,
                                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
                                    )
                                }
                            }
                            if (loadedFile != null && loadedFile.sizeBytes > 0L) {
                                Text(
                                    text = FileViewerFormatting.formatFileSize(loadedFile.sizeBytes),
                                    fontSize = 10.5.sp,
                                    color = colors.textMuted,
                                )
                            }
                        }
                    }

                    if (loadedFile?.content != null) {
                        Surface(
                            color = if (copiedContent) colors.emeraldBg else colors.surfaceSubtle,
                            shape = RoundedCornerShape(8.dp),
                            border = BorderStroke(
                                1.dp,
                                if (copiedContent) colors.emeraldBorder else colors.border,
                            ),
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .clickable {
                                    clipboard.setText(AnnotatedString(loadedFile.content))
                                    copiedContent = true
                                },
                        ) {
                            Row(
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 5.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Icon(
                                    imageVector = if (copiedContent) Icons.Default.Check else Icons.Default.ContentCopy,
                                    contentDescription = "内容をコピー",
                                    tint = if (copiedContent) colors.emerald else colors.textSecondary,
                                    modifier = Modifier.size(13.dp),
                                )
                                Text(
                                    text = if (copiedContent) "Copied" else "コピー",
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.Medium,
                                    color = if (copiedContent) colors.emeraldText else colors.textPrimary,
                                )
                            }
                        }
                    }

                    IconButton(
                        onClick = onDismiss,
                        modifier = Modifier
                            .size(34.dp)
                            .clip(CircleShape)
                            .background(colors.surfaceSubtle),
                    ) {
                        Icon(
                            imageVector = Icons.Default.Close,
                            contentDescription = "閉じる",
                            tint = colors.textPrimary,
                            modifier = Modifier.size(18.dp),
                        )
                    }
                }

                // Path Bar
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(colors.codeBlockBg)
                        .padding(horizontal = 12.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = displayPath,
                        fontFamily = FontFamily.Monospace,
                        fontSize = 11.sp,
                        color = colors.textMuted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    Surface(
                        color = colors.surfaceSubtle,
                        shape = RoundedCornerShape(6.dp),
                        border = BorderStroke(1.dp, colors.border),
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .clickable {
                                clipboard.setText(AnnotatedString(displayPath))
                                copiedPath = true
                            },
                    ) {
                        Text(
                            text = if (copiedPath) "コピー済" else "パス",
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Medium,
                            color = if (copiedPath) colors.emeraldText else colors.textSecondary,
                            modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                        )
                    }
                }

                HorizontalDivider(thickness = 1.dp, color = colors.borderSubtle)

                // Main Content Area
                when (val state = uiState) {
                    is FileViewerUiState.Loading -> {
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxWidth(),
                            contentAlignment = Alignment.Center,
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                CircularProgressIndicator(
                                    modifier = Modifier.size(20.dp),
                                    strokeWidth = 2.2.dp,
                                    color = colors.indigo,
                                )
                                Text(
                                    text = "ファイルを読み込み中...",
                                    fontSize = 13.sp,
                                    color = colors.textMuted,
                                )
                            }
                        }
                    }

                    is FileViewerUiState.Error -> {
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxWidth()
                                .padding(18.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Surface(
                                color = colors.roseBg,
                                shape = RoundedCornerShape(12.dp),
                                border = BorderStroke(1.dp, colors.roseBorder),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Column(
                                    modifier = Modifier.padding(14.dp),
                                    verticalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    Row(
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        Icon(
                                            imageVector = Icons.Default.ErrorOutline,
                                            contentDescription = null,
                                            tint = colors.rose,
                                            modifier = Modifier.size(18.dp),
                                        )
                                        Text(
                                            text = "ファイルを開けませんでした",
                                            fontSize = 13.5.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            color = colors.textPrimary,
                                        )
                                    }
                                    Text(
                                        text = state.message,
                                        fontSize = 12.sp,
                                        lineHeight = 17.sp,
                                        color = colors.roseText,
                                    )
                                    Surface(
                                        color = colors.card,
                                        shape = RoundedCornerShape(8.dp),
                                        border = BorderStroke(1.dp, colors.border),
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(8.dp))
                                            .clickable { retryNonce++ },
                                    ) {
                                        Row(
                                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                                        ) {
                                            Icon(
                                                imageVector = Icons.Default.Refresh,
                                                contentDescription = "再試行",
                                                tint = colors.textSecondary,
                                                modifier = Modifier.size(14.dp),
                                            )
                                            Text(
                                                text = "再試行",
                                                fontSize = 12.sp,
                                                fontWeight = FontWeight.Medium,
                                                color = colors.textPrimary,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }

                    is FileViewerUiState.Loaded -> {
                        val file = state.file
                        val isHtmlFile = HtmlFilePreviewLogic.isHtmlFile(file)
                        val supportsPreview = HtmlFilePreviewLogic.supportsPreview(file)
                        val isSourceVisible = !supportsPreview || viewerMode == FileViewerMode.SOURCE
                        Column(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxWidth(),
                        ) {
                            // Toolbar for Markdown / HTML / Code views
                            if (file.kind == "markdown" || file.kind == "code" || file.kind == "html") {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .background(colors.surfaceSecondary.copy(alpha = 0.65f))
                                        .padding(horizontal = 12.dp, vertical = 7.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    if (supportsPreview) {
                                        ViewerTogglePill(
                                            label = "プレビュー",
                                            selected = viewerMode == FileViewerMode.PREVIEW,
                                            colors = colors,
                                            onClick = { viewerMode = FileViewerMode.PREVIEW },
                                        )
                                        ViewerTogglePill(
                                            label = "ソース",
                                            selected = viewerMode == FileViewerMode.SOURCE,
                                            colors = colors,
                                            onClick = { viewerMode = FileViewerMode.SOURCE },
                                        )
                                    } else {
                                        Text(
                                            text = "${file.lineCount ?: 0} 行",
                                            fontSize = 11.5.sp,
                                            color = colors.textMuted,
                                        )
                                    }
                                    Spacer(modifier = Modifier.weight(1f))
                                    if (isHtmlFile && viewerMode == FileViewerMode.PREVIEW) {
                                        ViewerTogglePill(
                                            label = "再読み込み",
                                            selected = false,
                                            colors = colors,
                                            onClick = { htmlReloadNonce++ },
                                        )
                                    }
                                    if (isSourceVisible) {
                                        if (supportsPreview && (file.lineCount ?: 0) > 0) {
                                            Text(
                                                text = "${file.lineCount} 行",
                                                fontSize = 11.sp,
                                                color = colors.textMuted,
                                            )
                                        }
                                        ViewerTogglePill(
                                            label = "折り返し",
                                            selected = wrapLines,
                                            colors = colors,
                                            onClick = { wrapLines = !wrapLines },
                                        )
                                    }
                                }
                                HorizontalDivider(thickness = 1.dp, color = colors.borderSubtle)
                            }

                            val showGeneralTruncatedNotice = file.truncated &&
                                !(isHtmlFile && viewerMode == FileViewerMode.PREVIEW && !file.rawUrl.isNullOrBlank())
                            if (showGeneralTruncatedNotice) {
                                Surface(
                                    color = colors.amberBg,
                                    modifier = Modifier.fillMaxWidth(),
                                ) {
                                    Text(
                                        text = if (isHtmlFile) {
                                            "ソース表示は高速化のため先頭 512 KB のみ表示しています（全体: ${FileViewerFormatting.formatFileSize(file.sizeBytes)} / プレビューは全量対応）"
                                        } else {
                                            "サイズが大きいため先頭部分のみ表示しています（全体: ${FileViewerFormatting.formatFileSize(file.sizeBytes)}）"
                                        },
                                        fontSize = 11.sp,
                                        color = colors.amberText,
                                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                                    )
                                }
                            }

                            when {
                                file.kind == "image" -> {
                                    Box(
                                        modifier = Modifier
                                            .weight(1f)
                                            .fillMaxWidth()
                                            .verticalScroll(rememberScrollState())
                                            .padding(14.dp),
                                    ) {
                                        MarkdownImageBlock(
                                            alt = file.fileName,
                                            src = file.filePath,
                                            basePath = null,
                                        )
                                    }
                                }

                                file.kind == "video" -> {
                                    Box(
                                        modifier = Modifier
                                            .weight(1f)
                                            .fillMaxWidth()
                                            .verticalScroll(rememberScrollState())
                                            .padding(14.dp),
                                    ) {
                                        MarkdownVideoBlock(
                                            alt = file.fileName,
                                            src = file.filePath,
                                            basePath = null,
                                        )
                                    }
                                }

                                file.kind == "markdown" -> {
                                    if (viewerMode == FileViewerMode.SOURCE) {
                                        SyntaxHighlightedCodeView(
                                            content = file.content.orEmpty(),
                                            language = "Markdown",
                                            startLine = file.startLine,
                                            endLine = file.endLine,
                                            wrapLines = wrapLines,
                                            colors = colors,
                                            modifier = Modifier
                                                .weight(1f)
                                                .fillMaxWidth(),
                                        )
                                    } else {
                                        Box(
                                            modifier = Modifier
                                                .weight(1f)
                                                .fillMaxWidth()
                                                .verticalScroll(rememberScrollState())
                                                .padding(14.dp),
                                        ) {
                                            androidx.compose.runtime.CompositionLocalProvider(
                                                LocalConductorFileOpener provides { nextTarget, nextBase ->
                                                    onOpenNestedFile(FileViewerRequest(nextTarget, nextBase))
                                                },
                                            ) {
                                                ConductorMarkdown(
                                                    markdown = file.content.orEmpty(),
                                                    variant = MarkdownVariant.DEFAULT,
                                                    textColor = colors.textPrimary,
                                                    basePath = file.filePath,
                                                )
                                            }
                                        }
                                    }
                                }

                                isHtmlFile -> {
                                    if (viewerMode == FileViewerMode.PREVIEW) {
                                        HtmlPreviewWebView(
                                            htmlContent = file.content.orEmpty(),
                                            filePath = file.filePath,
                                            useRawStream = !file.rawUrl.isNullOrBlank(),
                                            api = api,
                                            config = config,
                                            reloadNonce = htmlReloadNonce,
                                            colors = colors,
                                            onOpenNestedFile = onOpenNestedFile,
                                            onOpenUrl = onOpenUrl,
                                            modifier = Modifier
                                                .weight(1f)
                                                .fillMaxWidth(),
                                        )
                                    } else {
                                        val (displaySource, sourceTrimmed) = remember(file.content) {
                                            HtmlFilePreviewLogic.truncateSourceForCodeView(file.content.orEmpty())
                                        }
                                        if (sourceTrimmed && !file.truncated) {
                                            Surface(
                                                color = colors.amberBg,
                                                modifier = Modifier.fillMaxWidth(),
                                            ) {
                                                Text(
                                                    text = "ソース表示は高速化のため先頭 512 KB のみ表示しています（プレビューは全量対応）",
                                                    fontSize = 11.sp,
                                                    color = colors.amberText,
                                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                                                )
                                            }
                                        }
                                        SyntaxHighlightedCodeView(
                                            content = displaySource,
                                            language = file.language ?: "HTML",
                                            startLine = file.startLine,
                                            endLine = file.endLine,
                                            wrapLines = wrapLines,
                                            colors = colors,
                                            modifier = Modifier
                                                .weight(1f)
                                                .fillMaxWidth(),
                                        )
                                    }
                                }

                                file.kind == "code" -> {
                                    SyntaxHighlightedCodeView(
                                        content = file.content.orEmpty(),
                                        language = file.language,
                                        startLine = file.startLine,
                                        endLine = file.endLine,
                                        wrapLines = wrapLines,
                                        colors = colors,
                                        modifier = Modifier
                                            .weight(1f)
                                            .fillMaxWidth(),
                                    )
                                }

                                else -> {
                                    Box(
                                        modifier = Modifier
                                            .weight(1f)
                                            .fillMaxWidth()
                                            .padding(18.dp),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        Surface(
                                            color = colors.surfaceSecondary,
                                            shape = RoundedCornerShape(12.dp),
                                            border = BorderStroke(1.dp, colors.border),
                                            modifier = Modifier.fillMaxWidth(),
                                        ) {
                                            Column(
                                                modifier = Modifier.padding(16.dp),
                                                verticalArrangement = Arrangement.spacedBy(8.dp),
                                            ) {
                                                Text(
                                                    text = "バイナリファイルのためテキスト表示できません",
                                                    fontSize = 13.5.sp,
                                                    fontWeight = FontWeight.SemiBold,
                                                    color = colors.textPrimary,
                                                )
                                                Text(
                                                    text = "ファイル名: ${file.fileName} (${FileViewerFormatting.formatFileSize(file.sizeBytes)})",
                                                    fontSize = 12.sp,
                                                    color = colors.textMuted,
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
}

@Composable
private fun ViewerTogglePill(
    label: String,
    selected: Boolean,
    colors: ConductorColors,
    onClick: () -> Unit,
) {
    Surface(
        color = if (selected) colors.indigoBg else colors.surfaceSubtle,
        shape = RoundedCornerShape(8.dp),
        border = BorderStroke(
            1.dp,
            if (selected) colors.indigoBorder else colors.border,
        ),
        modifier = Modifier
            .clip(RoundedCornerShape(8.dp))
            .clickable(onClick = onClick),
    ) {
        Text(
            text = label,
            fontSize = 11.5.sp,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
            color = if (selected) colors.indigoText else colors.textSecondary,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
        )
    }
}

@Composable
private fun SyntaxHighlightedCodeView(
    content: String,
    language: String?,
    startLine: Int?,
    endLine: Int?,
    wrapLines: Boolean,
    colors: ConductorColors,
    modifier: Modifier = Modifier,
) {
    val lines = remember(content) {
        content.replace("\r\n", "\n").replace('\r', '\n').split('\n')
    }
    val listState = rememberLazyListState()
    val horizontalScrollState = rememberScrollState()
    val gutterDigits = lines.size.toString().length.coerceAtLeast(2)
    val gutterWidth = (gutterDigits * 8 + 18).dp

    LaunchedEffect(startLine, lines.size) {
        if (startLine != null && startLine > 1 && startLine <= lines.size) {
            listState.scrollToItem((startLine - 3).coerceAtLeast(0))
        }
    }

    LazyColumn(
        state = listState,
        modifier = modifier
            .background(colors.codeBlockBg)
            .let { mod ->
                if (wrapLines) mod else mod.horizontalScroll(horizontalScrollState)
            }
            .padding(vertical = 8.dp),
    ) {
        itemsIndexed(lines, key = { idx, _ -> idx }) { idx, rawLine ->
            val lineNum = idx + 1
            val isHighlighted = startLine != null &&
                lineNum >= startLine &&
                lineNum <= (endLine ?: startLine)
            val highlightedText = remember(rawLine, language, colors.isDark, colors.textPrimary) {
                CodeSyntaxHighlighter.highlightLine(
                    line = rawLine,
                    language = language,
                    isDark = colors.isDark,
                    defaultColor = colors.textPrimary,
                )
            }
            Row(
                modifier = Modifier
                    .let { if (wrapLines) it.fillMaxWidth() else it.widthIn(min = 360.dp) }
                    .background(if (isHighlighted) colors.indigoBg else Color.Transparent)
                    .padding(horizontal = 8.dp, vertical = 1.dp),
                verticalAlignment = Alignment.Top,
            ) {
                Text(
                    text = lineNum.toString(),
                    fontFamily = FontFamily.Monospace,
                    fontSize = 11.sp,
                    lineHeight = 18.sp,
                    color = if (isHighlighted) colors.indigoText else colors.textSubtle,
                    textAlign = TextAlign.End,
                    modifier = Modifier
                        .width(gutterWidth)
                        .padding(end = 10.dp),
                )
                Text(
                    text = highlightedText,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 12.sp,
                    lineHeight = 18.sp,
                    color = colors.textPrimary,
                    softWrap = wrapLines,
                )
            }
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun HtmlPreviewWebView(
    htmlContent: String,
    filePath: String,
    useRawStream: Boolean,
    api: ConductorApiClient,
    config: ConnectionConfig?,
    reloadNonce: Int,
    colors: ConductorColors,
    onOpenNestedFile: (FileViewerRequest) -> Unit,
    onOpenUrl: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val preparedHtml = remember(htmlContent, useRawStream) {
        if (useRawStream) "" else HtmlFilePreviewLogic.prepareHtmlForPreview(htmlContent)
    }
    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var lastLoadedKey by remember { mutableStateOf("") }
    var loadProgress by remember { mutableIntStateOf(0) }
    var isLoading by remember { mutableStateOf(true) }
    var canGoBack by remember { mutableStateOf(false) }

    val latestConfig by rememberUpdatedState(config)
    val latestFilePath by rememberUpdatedState(filePath)
    val latestUseRawStream by rememberUpdatedState(useRawStream)
    val latestOnOpenNestedFile by rememberUpdatedState(onOpenNestedFile)
    val latestOnOpenUrl by rememberUpdatedState(onOpenUrl)

    BackHandler(enabled = canGoBack) {
        webViewRef?.goBack()
    }

    LaunchedEffect(webViewRef, preparedHtml, filePath, useRawStream, reloadNonce) {
        val wv = webViewRef ?: return@LaunchedEffect
        val key = if (useRawStream) {
            "stream:$filePath:$reloadNonce"
        } else {
            "inline:$filePath:${preparedHtml.hashCode()}:$reloadNonce"
        }
        if (lastLoadedKey != key) {
            lastLoadedKey = key
            isLoading = true
            loadProgress = 15
            if (useRawStream) {
                wv.loadUrl(HtmlFilePreviewLogic.VIRTUAL_PREVIEW_BASE_URL)
            } else {
                wv.loadDataWithBaseURL(
                    HtmlFilePreviewLogic.VIRTUAL_PREVIEW_BASE_URL,
                    preparedHtml,
                    "text/html",
                    "UTF-8",
                    null,
                )
            }
        }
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

    Column(modifier = modifier) {
        if (isLoading && loadProgress in 1..99) {
            LinearProgressIndicator(
                progress = { loadProgress / 100f },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(2.dp),
                color = colors.indigo,
                trackColor = colors.surfaceSubtle,
            )
        }
        AndroidView(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            factory = { ctx ->
                WebView(ctx).apply {
                    val currentWebView = this
                    layoutParams = ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT,
                    )
                    // Default to white canvas so HTML reports without explicit body background remain legible in dark theme
                    setBackgroundColor(AndroidColor.WHITE)
                    CookieManager.getInstance().setAcceptThirdPartyCookies(currentWebView, false)
                    settings.apply {
                        javaScriptEnabled = true
                        domStorageEnabled = false
                        allowFileAccess = false
                        allowContentAccess = false
                        @Suppress("DEPRECATION")
                        allowFileAccessFromFileURLs = false
                        @Suppress("DEPRECATION")
                        allowUniversalAccessFromFileURLs = false
                        @Suppress("DEPRECATION")
                        saveFormData = false
                        setGeolocationEnabled(false)
                        useWideViewPort = true
                        loadWithOverviewMode = true
                        setSupportZoom(true)
                        builtInZoomControls = true
                        displayZoomControls = false
                        layoutAlgorithm = WebSettings.LayoutAlgorithm.TEXT_AUTOSIZING
                        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                    }
                    webChromeClient = object : WebChromeClient() {
                        override fun onProgressChanged(view: WebView?, newProgress: Int) {
                            loadProgress = newProgress
                            isLoading = newProgress in 1..99
                        }
                    }
                    webViewClient = object : WebViewClient() {
                        override fun shouldInterceptRequest(
                            view: WebView?,
                            request: WebResourceRequest?,
                        ): WebResourceResponse? {
                            val reqUrl = request?.url?.toString() ?: return null
                            if (HtmlFilePreviewLogic.isSameOriginAsServer(reqUrl, latestConfig?.serverUrl)) {
                                return WebResourceResponse(
                                    "text/plain",
                                    "UTF-8",
                                    403,
                                    "Forbidden",
                                    emptyMap(),
                                    ByteArrayInputStream(ByteArray(0)),
                                )
                            }
                            if (latestUseRawStream && HtmlFilePreviewLogic.isVirtualPreviewEntryUrl(reqUrl)) {
                                return when (
                                    val streamed = api.openRemoteRawFileStreamBlocking(
                                        config = latestConfig,
                                        localPath = latestFilePath,
                                    )
                                ) {
                                    is RemoteRawStreamResult.Success -> {
                                        val res = streamed.resource
                                        val bodyStream = if (res.mimeType.startsWith("text/html", ignoreCase = true)) {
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
                                        val code = if (streamed.statusCode in 400..599) streamed.statusCode else 502
                                        WebResourceResponse(
                                            "text/plain",
                                            "UTF-8",
                                            code,
                                            "Error",
                                            emptyMap(),
                                            ByteArrayInputStream(streamed.message.toByteArray(Charsets.UTF_8)),
                                        )
                                    }
                                }
                            }
                            val relPath = HtmlFilePreviewLogic.extractVirtualRelativeAssetPath(reqUrl)
                            if (relPath != null) {
                                val streamed = api.openRemoteRawAssetStreamBlocking(
                                    config = latestConfig,
                                    relativePath = relPath,
                                    basePath = latestFilePath,
                                )
                                return if (streamed != null) {
                                    WebResourceResponse(
                                        streamed.mimeType,
                                        streamed.charset,
                                        streamed.inputStream,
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
                            return super.shouldInterceptRequest(view, request)
                        }

                        override fun shouldOverrideUrlLoading(
                            view: WebView?,
                            request: WebResourceRequest?,
                        ): Boolean {
                            val reqUrl = request?.url?.toString() ?: return true
                            return when (
                                val action = HtmlFilePreviewLogic.classifyWebViewNavigation(
                                    requestUrl = reqUrl,
                                    conductorServerUrl = latestConfig?.serverUrl,
                                )
                            ) {
                                HtmlPreviewNavigationAction.AllowInWebView -> false
                                is HtmlPreviewNavigationAction.OpenLocalFile -> {
                                    latestOnOpenNestedFile(
                                        FileViewerRequest(
                                            target = action.target,
                                            basePath = latestFilePath,
                                        ),
                                    )
                                    true
                                }

                                is HtmlPreviewNavigationAction.OpenExternalOrBrowser -> {
                                    latestOnOpenUrl(action.url)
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

                        override fun onPageFinished(view: WebView?, url: String?) {
                            isLoading = false
                            loadProgress = 100
                            canGoBack = view?.canGoBack() == true
                        }

                        override fun doUpdateVisitedHistory(
                            view: WebView?,
                            url: String?,
                            isReload: Boolean,
                        ) {
                            canGoBack = view?.canGoBack() == true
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
    }
}
