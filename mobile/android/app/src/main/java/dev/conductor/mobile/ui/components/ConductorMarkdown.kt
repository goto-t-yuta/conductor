package dev.conductor.mobile.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CheckBox
import androidx.compose.material.icons.filled.CheckBoxOutlineBlank
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.conductor.mobile.data.ClassifiedMarkdownLink
import dev.conductor.mobile.data.FileLinkClassifier
import dev.conductor.mobile.ui.theme.ConductorColors
import dev.conductor.mobile.ui.theme.ConductorTheme

/**
 * Optional callback provided by the host activity to open Mac loopback URLs
 * (e.g. `http://127.0.0.1:8789/...`) inside the in-app proxied WebView.
 */
val LocalConductorUrlOpener = staticCompositionLocalOf<((String) -> Unit)?> { null }

/**
 * Optional callback provided by the host activity to open local Mac file links
 * (`file:///...`, absolute paths, or relative paths) inside the in-app File Viewer dialog.
 */
val LocalConductorFileOpener = staticCompositionLocalOf<((target: String, basePath: String?) -> Unit)?> { null }

enum class MarkdownVariant {
    DEFAULT,
    USER_BUBBLE,
    COMPACT,
}

@Composable
fun ConductorMarkdown(
    markdown: String,
    modifier: Modifier = Modifier,
    variant: MarkdownVariant = MarkdownVariant.DEFAULT,
    textColor: Color = ConductorTheme.colors.textPrimary,
    basePath: String? = null,
    selectable: Boolean = true,
) {
    val content: @Composable () -> Unit = {
        ConductorMarkdownContent(
            markdown = markdown,
            modifier = modifier,
            variant = variant,
            textColor = textColor,
            basePath = basePath,
        )
    }
    if (selectable) {
        SelectionContainer {
            content()
        }
    } else {
        content()
    }
}

@Composable
private fun ConductorMarkdownContent(
    markdown: String,
    modifier: Modifier,
    variant: MarkdownVariant,
    textColor: Color,
    basePath: String?,
) {
    val colors = ConductorTheme.colors
    val blocks = remember(markdown) { MarkdownParser.parseBlocks(markdown) }
    val uriHandler = LocalUriHandler.current
    val inAppUrlOpener = LocalConductorUrlOpener.current
    val inAppFileOpener = LocalConductorFileOpener.current
    val openUrl: (String) -> Unit = remember(uriHandler, inAppUrlOpener, inAppFileOpener, basePath) {
        { url ->
            when (val classified = FileLinkClassifier.classify(url, basePath)) {
                is ClassifiedMarkdownLink.WebUrl -> {
                    if (classified.isLoopback && inAppUrlOpener != null) {
                        inAppUrlOpener(classified.url)
                    } else {
                        runCatching { uriHandler.openUri(classified.url) }
                    }
                }

                is ClassifiedMarkdownLink.LocalFile -> {
                    inAppFileOpener?.invoke(classified.target, classified.basePath)
                }

                is ClassifiedMarkdownLink.ExternalScheme -> {
                    runCatching { uriHandler.openUri(classified.url) }
                }

                ClassifiedMarkdownLink.Unsupported -> Unit
            }
        }
    }

    val baseFontSize = when (variant) {
        MarkdownVariant.COMPACT -> 13.sp
        else -> 14.sp
    }
    val baseLineHeight = when (variant) {
        MarkdownVariant.COMPACT -> 19.sp
        MarkdownVariant.USER_BUBBLE -> 21.sp
        MarkdownVariant.DEFAULT -> 22.sp
    }

    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(if (variant == MarkdownVariant.COMPACT) 6.dp else 8.dp),
    ) {
        blocks.forEach { block ->
            when (block) {
                is MarkdownBlock.Heading -> {
                    val headingSize = when (block.level) {
                        1 -> (baseFontSize.value * 1.24f).sp
                        2 -> (baseFontSize.value * 1.14f).sp
                        3 -> (baseFontSize.value * 1.05f).sp
                        else -> baseFontSize
                    }
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        MarkdownInlineText(
                            text = block.text,
                            colors = colors,
                            variant = variant,
                            style = TextStyle(
                                color = textColor,
                                fontSize = headingSize,
                                lineHeight = (headingSize.value * 1.35f).sp,
                                fontWeight = FontWeight.SemiBold,
                                letterSpacing = (-0.15).sp,
                            ),
                            onOpenUrl = openUrl,
                        )
                        if (block.level <= 2 && variant != MarkdownVariant.USER_BUBBLE) {
                            HorizontalDivider(
                                thickness = 1.dp,
                                color = colors.borderSubtle,
                            )
                        }
                    }
                }

                is MarkdownBlock.Paragraph -> {
                    MarkdownRichText(
                        text = block.text,
                        colors = colors,
                        variant = variant,
                        style = TextStyle(
                            color = textColor,
                            fontSize = baseFontSize,
                            lineHeight = baseLineHeight,
                        ),
                        basePath = basePath,
                        onOpenUrl = openUrl,
                    )
                }

                is MarkdownBlock.Image -> {
                    DisableSelection {
                        MarkdownImageBlock(
                            alt = block.alt,
                            src = block.src,
                            basePath = basePath,
                        )
                    }
                }

                is MarkdownBlock.Video -> {
                    DisableSelection {
                        MarkdownVideoBlock(
                            alt = block.alt,
                            src = block.src,
                            basePath = basePath,
                            poster = block.poster,
                        )
                    }
                }

                is MarkdownBlock.CodeBlock -> {
                    MarkdownCodeBlock(
                        language = block.language,
                        code = block.code,
                        colors = colors,
                    )
                }

                is MarkdownBlock.MathBlock -> {
                    MarkdownMathBlock(
                        latex = block.latex,
                        colors = colors,
                        variant = variant,
                        textColor = textColor,
                        baseFontSize = baseFontSize,
                    )
                }

                is MarkdownBlock.Quote -> {
                    val quoteBg = if (variant == MarkdownVariant.USER_BUBBLE) {
                        colors.userInlineCodeBg
                    } else {
                        colors.blockquoteBg
                    }
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(IntrinsicSize.Min)
                            .clip(RoundedCornerShape(topEnd = 8.dp, bottomEnd = 8.dp, topStart = 2.dp, bottomStart = 2.dp))
                            .background(quoteBg),
                    ) {
                        Box(
                            modifier = Modifier
                                .width(3.dp)
                                .fillMaxHeight()
                                .background(colors.indigo.copy(alpha = 0.65f)),
                        )
                        MarkdownRichText(
                            text = block.text,
                            colors = colors,
                            variant = variant,
                            style = TextStyle(
                                color = textColor.copy(alpha = 0.88f),
                                fontSize = baseFontSize,
                                lineHeight = baseLineHeight,
                            ),
                            basePath = basePath,
                            modifier = Modifier
                                .weight(1f)
                                .padding(horizontal = 10.dp, vertical = 7.dp),
                            onOpenUrl = openUrl,
                        )
                    }
                }

                is MarkdownBlock.BulletList -> {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        block.items.forEach { item ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(start = (item.indentLevel * 14).dp),
                                verticalAlignment = Alignment.Top,
                                horizontalArrangement = Arrangement.spacedBy(7.dp),
                            ) {
                                if (item.checked != null) {
                                    Icon(
                                        imageVector = if (item.checked) {
                                            Icons.Default.CheckBox
                                        } else {
                                            Icons.Default.CheckBoxOutlineBlank
                                        },
                                        contentDescription = null,
                                        tint = if (item.checked) colors.indigo else colors.textMuted,
                                        modifier = Modifier
                                            .padding(top = 3.dp)
                                            .size(15.dp),
                                    )
                                } else {
                                    DisableSelection {
                                        Text(
                                            text = "•",
                                            color = colors.textMuted,
                                            fontSize = baseFontSize,
                                            lineHeight = baseLineHeight,
                                            fontWeight = FontWeight.Bold,
                                            modifier = Modifier.padding(start = 2.dp),
                                        )
                                    }
                                }
                                MarkdownRichText(
                                    text = item.text,
                                    colors = colors,
                                    variant = variant,
                                    style = TextStyle(
                                        color = if (item.checked == true) textColor.copy(alpha = 0.86f) else textColor,
                                        fontSize = baseFontSize,
                                        lineHeight = baseLineHeight,
                                    ),
                                    basePath = basePath,
                                    modifier = Modifier.weight(1f),
                                    onOpenUrl = openUrl,
                                )
                            }
                        }
                    }
                }

                is MarkdownBlock.OrderedList -> {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        block.items.forEach { item ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(start = (item.indentLevel * 14).dp),
                                verticalAlignment = Alignment.Top,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                DisableSelection {
                                    Text(
                                        text = "${item.number}.",
                                        color = colors.textMuted,
                                        fontSize = baseFontSize,
                                        lineHeight = baseLineHeight,
                                        fontWeight = FontWeight.Medium,
                                        modifier = Modifier.widthIn(min = 18.dp),
                                    )
                                }
                                MarkdownRichText(
                                    text = item.text,
                                    colors = colors,
                                    variant = variant,
                                    style = TextStyle(
                                        color = textColor,
                                        fontSize = baseFontSize,
                                        lineHeight = baseLineHeight,
                                    ),
                                    basePath = basePath,
                                    modifier = Modifier.weight(1f),
                                    onOpenUrl = openUrl,
                                )
                            }
                        }
                    }
                }

                is MarkdownBlock.Table -> {
                    MarkdownTable(
                        headers = block.headers,
                        rows = block.rows,
                        colors = colors,
                        variant = variant,
                        textColor = textColor,
                        onOpenUrl = openUrl,
                    )
                }

                is MarkdownBlock.Divider -> {
                    HorizontalDivider(
                        modifier = Modifier.padding(vertical = 2.dp),
                        thickness = 1.dp,
                        color = colors.border,
                    )
                }
            }
        }
    }
}

@Composable
private fun MarkdownCodeBlock(
    language: String?,
    code: String,
    colors: ConductorColors,
) {
    Surface(
        color = colors.codeBlockBg,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, colors.border),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column {
            DisableSelection {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(colors.codeBlockHeaderBg)
                        .padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = language?.lowercase()?.ifBlank { "code" } ?: "code",
                        fontFamily = FontFamily.Monospace,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Medium,
                        color = colors.textMuted,
                    )
                    CopyTextButton(
                        textToCopy = code,
                        idleLabel = "コピー",
                        copiedLabel = "コピー済み",
                        contentDescriptionText = "コードをコピー",
                        compact = true,
                    )
                }
            }
            HorizontalDivider(thickness = 1.dp, color = colors.borderSubtle)
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 12.dp, vertical = 10.dp),
            ) {
                Text(
                    text = code,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 12.sp,
                    lineHeight = 18.sp,
                    color = colors.textPrimary,
                )
            }
        }
    }
}

@Composable
private fun MarkdownTable(
    headers: List<String>,
    rows: List<List<String>>,
    colors: ConductorColors,
    variant: MarkdownVariant,
    textColor: Color,
    onOpenUrl: (String) -> Unit,
) {
    val colCount = headers.size
    val stretchToWidth = colCount <= 3
    val fixedCellWidth = 116.dp

    Surface(
        color = colors.card,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, colors.border),
        modifier = Modifier.fillMaxWidth(),
    ) {
        val columnModifier = if (stretchToWidth) {
            Modifier.fillMaxWidth()
        } else {
            Modifier.horizontalScroll(rememberScrollState())
        }

        Column(modifier = columnModifier) {
            // Header row
            Row(
                modifier = (if (stretchToWidth) Modifier.fillMaxWidth() else Modifier)
                    .background(colors.codeBlockHeaderBg)
                    .height(IntrinsicSize.Min),
            ) {
                headers.forEachIndexed { colIdx, header ->
                    Box(
                        modifier = (if (stretchToWidth) Modifier.weight(1f) else Modifier.width(fixedCellWidth))
                            .padding(horizontal = 10.dp, vertical = 7.dp),
                    ) {
                        MarkdownInlineText(
                            text = header,
                            colors = colors,
                            variant = variant,
                            style = TextStyle(
                                color = colors.textPrimary,
                                fontSize = 12.sp,
                                lineHeight = 16.sp,
                                fontWeight = FontWeight.SemiBold,
                            ),
                            onOpenUrl = onOpenUrl,
                        )
                    }
                    if (colIdx < headers.lastIndex) {
                        Box(
                            modifier = Modifier
                                .width(1.dp)
                                .fillMaxHeight()
                                .background(colors.borderSubtle),
                        )
                    }
                }
            }

            rows.forEachIndexed { rowIdx, row ->
                HorizontalDivider(thickness = 1.dp, color = colors.borderSubtle)
                Row(
                    modifier = (if (stretchToWidth) Modifier.fillMaxWidth() else Modifier)
                        .background(
                            if (rowIdx % 2 == 1) colors.surfaceSecondary.copy(alpha = 0.55f) else Color.Transparent,
                        )
                        .height(IntrinsicSize.Min),
                ) {
                    row.forEachIndexed { colIdx, cell ->
                        Box(
                            modifier = (if (stretchToWidth) Modifier.weight(1f) else Modifier.width(fixedCellWidth))
                                .padding(horizontal = 10.dp, vertical = 7.dp),
                        ) {
                            MarkdownInlineText(
                                text = cell,
                                colors = colors,
                                variant = variant,
                                style = TextStyle(
                                    color = textColor,
                                    fontSize = 12.sp,
                                    lineHeight = 17.sp,
                                ),
                                onOpenUrl = onOpenUrl,
                            )
                        }
                        if (colIdx < row.lastIndex) {
                            Box(
                                modifier = Modifier
                                    .width(1.dp)
                                    .fillMaxHeight()
                                    .background(colors.borderSubtle),
                            )
                        }
                    }
                }
            }
        }
    }
}

private sealed interface RichSegment {
    data class InlineNodes(val nodes: List<InlineNode>) : RichSegment
    data class ImageSegment(val node: InlineNode.Image) : RichSegment
    data class VideoSegment(val node: InlineNode.Video) : RichSegment
    data class MathBlockSegment(val node: InlineNode.Math) : RichSegment
}

private fun splitInlineSegments(nodes: List<InlineNode>): List<RichSegment> {
    if (nodes.none {
            it is InlineNode.Image ||
                it is InlineNode.Video ||
                (it is InlineNode.Math && it.displayMode)
        }
    ) {
        return emptyList()
    }
    val segments = mutableListOf<RichSegment>()
    val buf = mutableListOf<InlineNode>()
    fun flush() {
        if (buf.isNotEmpty()) {
            val hasNonBlank = buf.any { it !is InlineNode.Plain || it.text.isNotBlank() }
            if (hasNonBlank) {
                segments.add(RichSegment.InlineNodes(buf.toList()))
            }
            buf.clear()
        }
    }
    for (node in nodes) {
        when {
            node is InlineNode.Image -> {
                flush()
                segments.add(RichSegment.ImageSegment(node))
            }

            node is InlineNode.Video -> {
                flush()
                segments.add(RichSegment.VideoSegment(node))
            }

            node is InlineNode.Math && node.displayMode -> {
                flush()
                segments.add(RichSegment.MathBlockSegment(node))
            }

            else -> buf.add(node)
        }
    }
    flush()
    return segments
}

@Composable
private fun MarkdownRichText(
    text: String,
    colors: ConductorColors,
    variant: MarkdownVariant,
    style: TextStyle,
    basePath: String?,
    modifier: Modifier = Modifier,
    onOpenUrl: (String) -> Unit,
) {
    val parsedNodes = remember(text) { MarkdownParser.parseInline(text) }
    val segments = remember(parsedNodes) { splitInlineSegments(parsedNodes) }

    if (segments.isEmpty()) {
        MarkdownInlineNodesText(
            nodes = parsedNodes,
            colors = colors,
            variant = variant,
            style = style,
            modifier = modifier,
            onOpenUrl = onOpenUrl,
        )
    } else {
        Column(
            modifier = modifier,
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            segments.forEach { seg ->
                when (seg) {
                    is RichSegment.InlineNodes -> {
                        MarkdownInlineNodesText(
                            nodes = seg.nodes,
                            colors = colors,
                            variant = variant,
                            style = style,
                            onOpenUrl = onOpenUrl,
                        )
                    }

                    is RichSegment.ImageSegment -> {
                        DisableSelection {
                            MarkdownImageBlock(
                                alt = seg.node.alt,
                                src = seg.node.src,
                                basePath = basePath,
                            )
                        }
                    }

                    is RichSegment.VideoSegment -> {
                        DisableSelection {
                            MarkdownVideoBlock(
                                alt = seg.node.alt,
                                src = seg.node.src,
                                basePath = basePath,
                                poster = seg.node.poster,
                            )
                        }
                    }

                    is RichSegment.MathBlockSegment -> {
                        val resolvedColor = if (style.color != Color.Unspecified) style.color else colors.textPrimary
                        val resolvedFontSize = if (style.fontSize != TextUnit.Unspecified) style.fontSize else 14.sp
                        MarkdownMathBlock(
                            latex = seg.node.latex,
                            colors = colors,
                            variant = variant,
                            textColor = resolvedColor,
                            baseFontSize = resolvedFontSize,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun MarkdownInlineText(
    text: String,
    colors: ConductorColors,
    variant: MarkdownVariant,
    style: TextStyle,
    modifier: Modifier = Modifier,
    onOpenUrl: (String) -> Unit,
) {
    val nodes = remember(text) { MarkdownParser.parseInline(text) }
    MarkdownInlineNodesText(
        nodes = nodes,
        colors = colors,
        variant = variant,
        style = style,
        modifier = modifier,
        onOpenUrl = onOpenUrl,
    )
}

@Composable
private fun MarkdownInlineNodesText(
    nodes: List<InlineNode>,
    colors: ConductorColors,
    variant: MarkdownVariant,
    style: TextStyle,
    modifier: Modifier = Modifier,
    onOpenUrl: (String) -> Unit,
) {
    val resolvedColor = if (style.color != Color.Unspecified) style.color else colors.textPrimary
    val resolvedFontSize = if (style.fontSize != TextUnit.Unspecified) style.fontSize else 14.sp
    val mathOutcomes = rememberInlineMathOutcomes(
        nodes = nodes,
        colorArgb = resolvedColor.toArgb(),
    )

    val density = LocalDensity.current
    val screenWidthDp = LocalConfiguration.current.screenWidthDp
    var containerWidthPx by remember { mutableIntStateOf(0) }
    val fallbackWidthDp = when (variant) {
        MarkdownVariant.USER_BUBBLE -> (screenWidthDp - 72).coerceIn(160, 288)
        else -> (screenWidthDp - 48).coerceAtLeast(180)
    }
    val maxInlineWidthPx = if (containerWidthPx > 0) {
        containerWidthPx.toFloat()
    } else {
        with(density) { fallbackWidthDp.dp.toPx() }
    }

    val built = remember(nodes, colors, variant, onOpenUrl, mathOutcomes) {
        buildMarkdownAnnotatedStringWithMath(
            nodes = nodes,
            colors = colors,
            isUserBubble = variant == MarkdownVariant.USER_BUBBLE,
            onOpenUrl = onOpenUrl,
            mathOutcomes = mathOutcomes,
        )
    }

    val inlineContent = buildInlineMathContentMap(
        bindings = built.mathBindings,
        fontSize = resolvedFontSize,
        maxInlineWidthPx = maxInlineWidthPx,
    )

    Text(
        text = built.annotatedString,
        inlineContent = inlineContent,
        style = style,
        modifier = modifier.onSizeChanged { size ->
            if (size.width > 0 && size.width != containerWidthPx) {
                containerWidthPx = size.width
            }
        },
    )
}

internal const val URL_TAG = "URL"

internal data class BuiltMarkdownText(
    val annotatedString: AnnotatedString,
    val mathBindings: List<InlineMathBinding>,
)

internal fun buildMarkdownAnnotatedString(
    nodes: List<InlineNode>,
    colors: ConductorColors,
    isUserBubble: Boolean,
    onOpenUrl: (String) -> Unit = {},
): AnnotatedString = buildMarkdownAnnotatedStringWithMath(
    nodes = nodes,
    colors = colors,
    isUserBubble = isUserBubble,
    onOpenUrl = onOpenUrl,
    mathOutcomes = emptyMap(),
).annotatedString

internal fun buildMarkdownAnnotatedStringWithMath(
    nodes: List<InlineNode>,
    colors: ConductorColors,
    isUserBubble: Boolean,
    onOpenUrl: (String) -> Unit = {},
    mathOutcomes: Map<String, MathLayoutOutcome> = emptyMap(),
): BuiltMarkdownText {
    val mathBindings = mutableListOf<InlineMathBinding>()
    val annotated = buildAnnotatedString {
        fun appendNodes(list: List<InlineNode>) {
            for (node in list) {
                when (node) {
                    is InlineNode.Plain -> append(node.text)
                    is InlineNode.Bold -> {
                        val start = length
                        appendNodes(node.children)
                        addStyle(SpanStyle(fontWeight = FontWeight.SemiBold), start, length)
                    }

                    is InlineNode.Italic -> {
                        val start = length
                        appendNodes(node.children)
                        addStyle(SpanStyle(fontStyle = FontStyle.Italic), start, length)
                    }

                    is InlineNode.BoldItalic -> {
                        val start = length
                        appendNodes(node.children)
                        addStyle(
                            SpanStyle(
                                fontWeight = FontWeight.SemiBold,
                                fontStyle = FontStyle.Italic,
                            ),
                            start,
                            length,
                        )
                    }

                    is InlineNode.Strike -> {
                        val start = length
                        appendNodes(node.children)
                        addStyle(SpanStyle(textDecoration = TextDecoration.LineThrough), start, length)
                    }

                    is InlineNode.Code -> {
                        val trimmedCode = node.code.trim()
                        val isClickableFileUrl = trimmedCode.startsWith("file://", ignoreCase = true) &&
                            trimmedCode.length > 8 &&
                            !trimmedCode.contains('\n') &&
                            !trimmedCode.contains('\r')
                        val start = length
                        if (isClickableFileUrl) {
                            val codeLinkStyle = SpanStyle(
                                fontFamily = FontFamily.Monospace,
                                fontSize = 12.5.sp,
                                background = if (isUserBubble) colors.userInlineCodeBg else colors.inlineCodeBg,
                                color = colors.indigoText,
                                textDecoration = TextDecoration.Underline,
                                fontWeight = FontWeight.Medium,
                            )
                            withLink(
                                LinkAnnotation.Clickable(
                                    tag = URL_TAG,
                                    styles = TextLinkStyles(style = codeLinkStyle),
                                    linkInteractionListener = { onOpenUrl(trimmedCode) },
                                ),
                            ) {
                                append("\u00A0${node.code}\u00A0")
                            }
                            addStringAnnotation(
                                tag = URL_TAG,
                                annotation = trimmedCode,
                                start = start,
                                end = length,
                            )
                        } else {
                            append("\u00A0${node.code}\u00A0")
                            addStyle(
                                SpanStyle(
                                    fontFamily = FontFamily.Monospace,
                                    fontSize = 12.5.sp,
                                    background = if (isUserBubble) colors.userInlineCodeBg else colors.inlineCodeBg,
                                    color = if (isUserBubble) colors.userInlineCodeText else colors.textPrimary,
                                ),
                                start,
                                length,
                            )
                        }
                    }

                    is InlineNode.Math -> {
                        val outcome = mathOutcomes[node.latex]
                        if (outcome is MathLayoutOutcome.Ready) {
                            val id = "math_${mathBindings.size}"
                            mathBindings.add(
                                InlineMathBinding(
                                    id = id,
                                    latex = node.latex,
                                    displayList = outcome.displayList,
                                ),
                            )
                            val altText = if (node.displayMode) "$$${node.latex}$$" else "$${node.latex}$"
                            appendInlineContent(id = id, alternateText = altText)
                        } else {
                            // Graceful fallback for invalid LaTeX, initial loading frame, or JVM tests
                            val start = length
                            append(node.latex)
                            addStyle(
                                SpanStyle(
                                    fontFamily = FontFamily.Monospace,
                                    fontSize = 12.5.sp,
                                    fontStyle = FontStyle.Italic,
                                ),
                                start,
                                length,
                            )
                        }
                    }

                    is InlineNode.Link -> {
                        val trimmedLabel = node.label.trim()
                        val isCodeWrapped = trimmedLabel.length >= 2 &&
                            trimmedLabel.startsWith("`") &&
                            trimmedLabel.endsWith("`") &&
                            trimmedLabel.indexOf('`', 1) == trimmedLabel.lastIndex
                        val displayLabel = if (isCodeWrapped) {
                            trimmedLabel.substring(1, trimmedLabel.length - 1)
                        } else {
                            node.label
                        }
                        val linkStyle = SpanStyle(
                            color = colors.indigoText,
                            textDecoration = TextDecoration.Underline,
                            fontWeight = FontWeight.Medium,
                            fontFamily = if (isCodeWrapped) FontFamily.Monospace else null,
                        )
                        val start = length
                        withLink(
                            LinkAnnotation.Clickable(
                                tag = URL_TAG,
                                styles = TextLinkStyles(style = linkStyle),
                                linkInteractionListener = { onOpenUrl(node.url) },
                            ),
                        ) {
                            append(displayLabel)
                        }
                        addStringAnnotation(
                            tag = URL_TAG,
                            annotation = node.url,
                            start = start,
                            end = length,
                        )
                    }

                    is InlineNode.Image -> {
                        val label = node.alt.ifBlank { node.src }
                        append("[$label]")
                    }

                    is InlineNode.Video -> {
                        val label = node.alt.ifBlank { node.src }
                        append("[$label]")
                    }
                }
            }
        }

        appendNodes(nodes)
    }
    return BuiltMarkdownText(annotatedString = annotated, mathBindings = mathBindings)
}
