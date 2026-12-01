package dev.conductor.mobile.ui.components

import android.content.Context
import android.util.LruCache
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.selection.DisableSelection
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.conductor.mobile.ui.theme.ConductorColors
import io.ratex.DisplayList
import io.ratex.RaTeXEngine
import io.ratex.RaTeXFontLoader
import io.ratex.RaTeXRenderer
import kotlin.math.ceil
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext

internal data class MathCacheKey(
    val latex: String,
    val displayMode: Boolean,
    val colorArgb: Int,
)

internal sealed interface MathLayoutOutcome {
    data class Ready(val displayList: DisplayList) : MathLayoutOutcome
    data class Failed(val message: String) : MathLayoutOutcome
}

internal data class InlineMathBoxMetrics(
    val boxWidthPx: Float,
    val boxHeightPx: Float,
    val contentWidthPx: Float,
    val scale: Float,
    val drawOffsetXPx: Float,
    val drawOffsetYPx: Float,
    val scrollable: Boolean,
)

/**
 * Pure-Kotlin layout calculator for inline math placeholders so baseline alignment,
 * gentle fit-scaling, and horizontal-scroll fallback are deterministic and unit-testable.
 */
internal object MathLayoutMetrics {
    fun computeInlineBox(
        rawWidthPx: Float,
        rawHeightPx: Float,
        rawDepthPx: Float,
        fontSizePx: Float,
        maxInlineWidthPx: Float,
        horizontalPaddingPx: Float = 2f,
    ): InlineMathBoxMetrics {
        val safeRawWidth = rawWidthPx.coerceAtLeast(1f)
        val safeRawHeight = rawHeightPx.coerceAtLeast(1f)
        val safeRawDepth = rawDepthPx.coerceAtLeast(0f)
        val safeFontSize = fontSizePx.coerceAtLeast(1f)
        val safeMaxWidth = maxInlineWidthPx.coerceAtLeast(safeFontSize * 2f)
        val innerBudget = (safeMaxWidth - horizontalPaddingPx * 2f).coerceAtLeast(safeFontSize)

        val scale: Float
        val scrollable: Boolean
        val contentWidthPx: Float
        val boxWidthPx: Float

        when {
            safeRawWidth <= innerBudget -> {
                scale = 1f
                scrollable = false
                contentWidthPx = safeRawWidth
                boxWidthPx = safeRawWidth + horizontalPaddingPx * 2f
            }

            safeRawWidth <= innerBudget * 1.28f -> {
                scale = (innerBudget / safeRawWidth).coerceIn(0.78f, 1f)
                scrollable = false
                contentWidthPx = safeRawWidth * scale
                boxWidthPx = (contentWidthPx + horizontalPaddingPx * 2f).coerceAtMost(safeMaxWidth)
            }

            else -> {
                scale = 0.92f
                scrollable = true
                contentWidthPx = safeRawWidth * scale
                boxWidthPx = safeMaxWidth
            }
        }

        val scaledH = safeRawHeight * scale
        val scaledD = safeRawDepth * scale
        val mathAxisFromBaseline = 0.25f * safeFontSize * scale
        val aboveAxis = (scaledH - mathAxisFromBaseline).coerceAtLeast(0f)
        val belowAxis = (scaledD + mathAxisFromBaseline).coerceAtLeast(0f)
        val maxBalancePad = 0.55f * safeFontSize * scale

        val topPad = (belowAxis - aboveAxis).coerceIn(0f, maxBalancePad)
        val bottomPad = (aboveAxis - belowAxis).coerceIn(0f, maxBalancePad)
        val rawBoxHeight = scaledH + scaledD + topPad + bottomPad
        val minBoxHeight = safeFontSize * 0.95f
        val boxHeightPx = rawBoxHeight.coerceAtLeast(minBoxHeight)
        val extraCenterOffset = ((boxHeightPx - rawBoxHeight) / 2f).coerceAtLeast(0f)

        return InlineMathBoxMetrics(
            boxWidthPx = ceil(boxWidthPx),
            boxHeightPx = ceil(boxHeightPx),
            contentWidthPx = ceil(contentWidthPx),
            scale = scale,
            drawOffsetXPx = horizontalPaddingPx,
            drawOffsetYPx = topPad + extraCenterOffset,
            scrollable = scrollable,
        )
    }
}

/**
 * In-memory LRU cache of parsed RaTeX DisplayLists keyed by (latex, displayMode, colorArgb).
 * Keeps LazyColumn scrolling and recompositions instant with zero layout flicker.
 */
internal object ConductorMathCache {
    private val cache = object : LruCache<MathCacheKey, MathLayoutOutcome>(256) {}

    fun get(key: MathCacheKey): MathLayoutOutcome? = synchronized(cache) {
        cache.get(key)
    }

    suspend fun resolve(
        context: Context,
        latex: String,
        displayMode: Boolean,
        colorArgb: Int,
    ): MathLayoutOutcome {
        val trimmed = latex.trim()
        if (trimmed.isEmpty()) return MathLayoutOutcome.Failed("Empty formula")
        val key = MathCacheKey(trimmed, displayMode, colorArgb)
        get(key)?.let { return it }

        val appContext = context.applicationContext
        val outcome = withContext(Dispatchers.Default) {
            try {
                RaTeXFontLoader.ensureLoaded(appContext)
                val dl = RaTeXEngine.parseBlocking(
                    latex = trimmed,
                    displayMode = displayMode,
                    color = colorArgb,
                )
                MathLayoutOutcome.Ready(dl)
            } catch (t: Throwable) {
                MathLayoutOutcome.Failed(t.message ?: "LaTeX parse error")
            }
        }

        // Cache valid layouts and deterministic parse failures; avoid caching unexpected linkage errors
        synchronized(cache) {
            cache.put(key, outcome)
        }
        return outcome
    }
}

@Composable
internal fun rememberInlineMathOutcomes(
    nodes: List<InlineNode>,
    colorArgb: Int,
): Map<String, MathLayoutOutcome> {
    val inlineFormulas = remember(nodes) { collectInlineMathFormulas(nodes) }
    if (inlineFormulas.isEmpty()) return emptyMap()

    val context = LocalContext.current
    var outcomes by remember(inlineFormulas, colorArgb) {
        mutableStateOf(
            buildMap {
                for (latex in inlineFormulas) {
                    val cached = ConductorMathCache.get(
                        MathCacheKey(latex = latex.trim(), displayMode = false, colorArgb = colorArgb),
                    )
                    if (cached != null) {
                        put(latex, cached)
                    }
                }
            },
        )
    }

    LaunchedEffect(inlineFormulas, colorArgb) {
        val missing = inlineFormulas.filter { it !in outcomes }
        if (missing.isEmpty()) return@LaunchedEffect

        val resolved = coroutineScope {
            missing.map { latex ->
                async {
                    latex to ConductorMathCache.resolve(
                        context = context,
                        latex = latex,
                        displayMode = false,
                        colorArgb = colorArgb,
                    )
                }
            }.awaitAll()
        }
        outcomes = outcomes + resolved
    }

    return outcomes
}

internal fun collectInlineMathFormulas(nodes: List<InlineNode>): List<String> {
    if (nodes.isEmpty()) return emptyList()
    val unique = LinkedHashSet<String>()
    fun walk(list: List<InlineNode>) {
        for (node in list) {
            when (node) {
                is InlineNode.Math -> unique.add(node.latex)
                is InlineNode.Bold -> walk(node.children)
                is InlineNode.Italic -> walk(node.children)
                is InlineNode.BoldItalic -> walk(node.children)
                is InlineNode.Strike -> walk(node.children)
                else -> Unit
            }
        }
    }
    walk(nodes)
    return unique.toList()
}

@Composable
internal fun buildInlineMathContentMap(
    bindings: List<InlineMathBinding>,
    fontSize: TextUnit,
    maxInlineWidthPx: Float,
): Map<String, InlineTextContent> {
    if (bindings.isEmpty()) return emptyMap()
    val density = LocalDensity.current
    val mathFontSizePx = with(density) { (fontSize * 1.08f).toPx() }
    val horizontalPadPx = with(density) { 1.5.dp.toPx() }

    return remember(bindings, mathFontSizePx, maxInlineWidthPx, density) {
        buildMap {
            for (binding in bindings) {
                val renderer = RaTeXRenderer(
                    displayList = binding.displayList,
                    fontSize = mathFontSizePx,
                    typefaceLoader = RaTeXFontLoader::getTypeface,
                )
                val metrics = MathLayoutMetrics.computeInlineBox(
                    rawWidthPx = renderer.widthPx,
                    rawHeightPx = renderer.heightPx,
                    rawDepthPx = renderer.depthPx,
                    fontSizePx = mathFontSizePx,
                    maxInlineWidthPx = maxInlineWidthPx,
                    horizontalPaddingPx = horizontalPadPx,
                )
                val placeholderWidthSp = with(density) { metrics.boxWidthPx.toSp() }
                val placeholderHeightSp = with(density) { metrics.boxHeightPx.toSp() }

                put(
                    binding.id,
                    InlineTextContent(
                        placeholder = Placeholder(
                            width = placeholderWidthSp,
                            height = placeholderHeightSp,
                            placeholderVerticalAlign = PlaceholderVerticalAlign.TextCenter,
                        ),
                    ) {
                        InlineMathSlot(
                            latex = binding.latex,
                            renderer = renderer,
                            metrics = metrics,
                        )
                    },
                )
            }
        }
    }
}

@Composable
private fun InlineMathSlot(
    latex: String,
    renderer: RaTeXRenderer,
    metrics: InlineMathBoxMetrics,
) {
    val density = LocalDensity.current
    if (metrics.scrollable) {
        val contentTotalWidthDp = with(density) {
            (metrics.contentWidthPx + metrics.drawOffsetXPx * 2f).toDp()
        }
        val boxHeightDp = with(density) { metrics.boxHeightPx.toDp() }
        Box(
            modifier = Modifier
                .fillMaxSize()
                .horizontalScroll(rememberScrollState())
                .semantics { contentDescription = latex },
        ) {
            Canvas(
                modifier = Modifier
                    .width(contentTotalWidthDp)
                    .height(boxHeightDp),
            ) {
                drawIntoCanvas { composeCanvas ->
                    val native = composeCanvas.nativeCanvas
                    native.save()
                    native.translate(metrics.drawOffsetXPx, metrics.drawOffsetYPx)
                    if (metrics.scale != 1f) {
                        native.scale(metrics.scale, metrics.scale)
                    }
                    renderer.draw(native)
                    native.restore()
                }
            }
        }
    } else {
        Canvas(
            modifier = Modifier
                .fillMaxSize()
                .semantics { contentDescription = latex },
        ) {
            drawIntoCanvas { composeCanvas ->
                val native = composeCanvas.nativeCanvas
                native.save()
                native.translate(metrics.drawOffsetXPx, metrics.drawOffsetYPx)
                if (metrics.scale != 1f) {
                    native.scale(metrics.scale, metrics.scale)
                }
                renderer.draw(native)
                native.restore()
            }
        }
    }
}

internal data class InlineMathBinding(
    val id: String,
    val latex: String,
    val displayList: DisplayList,
)

@Composable
internal fun MarkdownMathBlock(
    latex: String,
    colors: ConductorColors,
    variant: MarkdownVariant,
    textColor: Color,
    baseFontSize: TextUnit,
    modifier: Modifier = Modifier,
) {
    val context = LocalContext.current
    val density = LocalDensity.current
    val colorArgb = textColor.toArgb()
    val trimmed = remember(latex) { latex.trim() }
    val cacheKey = remember(trimmed, colorArgb) {
        MathCacheKey(latex = trimmed, displayMode = true, colorArgb = colorArgb)
    }

    var outcome by remember(cacheKey) {
        mutableStateOf(ConductorMathCache.get(cacheKey))
    }

    LaunchedEffect(cacheKey) {
        if (outcome == null) {
            outcome = ConductorMathCache.resolve(
                context = context,
                latex = trimmed,
                displayMode = true,
                colorArgb = colorArgb,
            )
        }
    }

    // Track container width via onSizeChanged (never BoxWithConstraints) so this composable
    // remains 100% compatible with IntrinsicSize.Min parents such as Quote blocks.
    var containerWidthPx by remember { mutableIntStateOf(0) }
    val minInnerWidth = if (containerWidthPx > 0) {
        with(density) { containerWidthPx.toDp() }
    } else {
        0.dp
    }

    val containerBg = when (variant) {
        MarkdownVariant.USER_BUBBLE -> colors.userInlineCodeBg.copy(alpha = 0.45f)
        else -> colors.surfaceSecondary.copy(alpha = 0.65f)
    }
    val containerBorder = when (variant) {
        MarkdownVariant.USER_BUBBLE -> colors.userBubbleBorder.copy(alpha = 0.6f)
        else -> colors.borderSubtle
    }
    val displayFontSizePx = with(density) {
        val multiplier = when (variant) {
            MarkdownVariant.COMPACT -> 1.12f
            MarkdownVariant.USER_BUBBLE -> 1.14f
            MarkdownVariant.DEFAULT -> 1.18f
        }
        (baseFontSize * multiplier).toPx()
    }

    Surface(
        color = containerBg,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, containerBorder),
        modifier = modifier
            .fillMaxWidth()
            .onSizeChanged { containerWidthPx = it.width },
    ) {
        when (val current = outcome) {
            is MathLayoutOutcome.Ready -> {
                val renderer = remember(current.displayList, displayFontSizePx) {
                    RaTeXRenderer(
                        displayList = current.displayList,
                        fontSize = displayFontSizePx,
                        typefaceLoader = RaTeXFontLoader::getTypeface,
                    )
                }
                val eqWidthDp = with(density) { ceil(renderer.widthPx).coerceAtLeast(1f).toDp() }
                val eqHeightDp = with(density) { ceil(renderer.totalHeightPx).coerceAtLeast(1f).toDp() }

                DisableSelection {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                    ) {
                        Box(
                            modifier = Modifier
                                .widthIn(min = minInnerWidth)
                                .padding(
                                    horizontal = 12.dp,
                                    vertical = if (variant == MarkdownVariant.COMPACT) 8.dp else 11.dp,
                                ),
                            contentAlignment = Alignment.Center,
                        ) {
                            Canvas(
                                modifier = Modifier
                                    .width(eqWidthDp)
                                    .height(eqHeightDp)
                                    .semantics { contentDescription = trimmed },
                            ) {
                                drawIntoCanvas { composeCanvas ->
                                    renderer.draw(composeCanvas.nativeCanvas)
                                }
                            }
                        }
                    }
                }
            }

            is MathLayoutOutcome.Failed, null -> {
                // Graceful fallback on parse failure or brief first-frame load: show raw LaTeX cleanly
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .padding(horizontal = 12.dp, vertical = 9.dp),
                ) {
                    Text(
                        text = trimmed,
                        fontFamily = FontFamily.Monospace,
                        fontSize = 12.5.sp,
                        lineHeight = 18.sp,
                        color = if (current is MathLayoutOutcome.Failed) {
                            textColor.copy(alpha = 0.85f)
                        } else {
                            colors.textMuted
                        },
                    )
                }
            }
        }
    }
}
