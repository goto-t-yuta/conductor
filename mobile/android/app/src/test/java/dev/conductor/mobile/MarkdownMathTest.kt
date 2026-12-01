package dev.conductor.mobile

import androidx.compose.ui.graphics.Color
import dev.conductor.mobile.ui.components.InlineNode
import dev.conductor.mobile.ui.components.MarkdownBlock
import dev.conductor.mobile.ui.components.MarkdownParser
import dev.conductor.mobile.ui.components.MathLayoutMetrics
import dev.conductor.mobile.ui.components.MathLayoutOutcome
import dev.conductor.mobile.ui.components.buildMarkdownAnnotatedStringWithMath
import dev.conductor.mobile.ui.components.collectInlineMathFormulas
import dev.conductor.mobile.ui.theme.ConductorColors
import io.ratex.DisplayList
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownMathTest {
    private val testColors = ConductorColors(
        isDark = false,
        canvas = Color.White,
        surfaceSecondary = Color.White,
        card = Color.White,
        cardMuted = Color.White,
        composer = Color.White,
        surfaceSubtle = Color.LightGray,
        border = Color.Gray,
        borderSubtle = Color.LightGray,
        borderStrong = Color.DarkGray,
        textPrimary = Color.Black,
        textSecondary = Color.DarkGray,
        textMuted = Color.Gray,
        textSubtle = Color.LightGray,
        indigo = Color.Blue,
        indigoAction = Color.Blue,
        indigoText = Color.Blue,
        indigoBg = Color.Cyan,
        indigoBorder = Color.Blue,
        userBubbleBg = Color.Cyan,
        userBubbleBorder = Color.Blue,
        userInlineCodeBg = Color.White,
        userInlineCodeText = Color.Blue,
        emerald = Color.Green,
        emeraldText = Color.Green,
        emeraldBg = Color.Green,
        emeraldBorder = Color.Green,
        amber = Color.Yellow,
        amberText = Color.Yellow,
        amberBg = Color.Yellow,
        amberBorder = Color.Yellow,
        rose = Color.Red,
        roseText = Color.Red,
        roseBg = Color.Red,
        roseBorder = Color.Red,
        sky = Color.Cyan,
        skyText = Color.Cyan,
        skyBg = Color.Cyan,
        codeBlockBg = Color.LightGray,
        codeBlockHeaderBg = Color.Gray,
        inlineCodeBg = Color.LightGray,
        blockquoteBg = Color.LightGray,
    )

    @Test
    fun parsesDisplayMathBlocksSingleLineMultiLineAndFencedMath() {
        val md = """
            インライン数式 ${"$"}x${"$"} と ${"$"}E = mc^2${"$"} を確認します。

            ${"$$"}dx_t = \mu dt + \sigma dW_t${"$$"}

            ${"$$"}
            dx_t = \mu x_t \, dt + \sigma x_t \, dW_t
            ${"$$"}

            ```math
            \int_{-\infty}^{\infty} e^{-x^2} \, dx = \sqrt{\pi}
            ```
        """.trimIndent()

        val blocks = MarkdownParser.parseBlocks(md)
        assertEquals(4, blocks.size)
        assertTrue(blocks[0] is MarkdownBlock.Paragraph)
        assertEquals(
            MarkdownBlock.MathBlock("""dx_t = \mu dt + \sigma dW_t"""),
            blocks[1],
        )
        assertEquals(
            MarkdownBlock.MathBlock("""dx_t = \mu x_t \, dt + \sigma x_t \, dW_t"""),
            blocks[2],
        )
        assertEquals(
            MarkdownBlock.MathBlock("""\int_{-\infty}^{\infty} e^{-x^2} \, dx = \sqrt{\pi}"""),
            blocks[3],
        )
    }

    @Test
    fun breaksParagraphAroundDisplayMathWithoutBlankLines() {
        val md = """
            解は次の通りです：
            ${"$$"}
            x_t = x_0 + \mu t + \sigma W_t
            ${"$$"}
            ここで ${"$"}W_t${"$"} はブラウン運動です。
        """.trimIndent()

        val blocks = MarkdownParser.parseBlocks(md)
        assertEquals(3, blocks.size)
        assertEquals(MarkdownBlock.Paragraph("解は次の通りです："), blocks[0])
        assertEquals(MarkdownBlock.MathBlock("""x_t = x_0 + \mu t + \sigma W_t"""), blocks[1])
        assertEquals(MarkdownBlock.Paragraph("ここで \$W_t\$ はブラウン運動です。"), blocks[2])
    }

    @Test
    fun doesNotSwallowDocumentWhenDisplayMathIsUnclosedWhileStreaming() {
        val md = """
            途中までストリーミング中:
            ${"$$"}
            \sum_{i=1}^{n} x_i
        """.trimIndent()

        val blocks = MarkdownParser.parseBlocks(md)
        assertTrue(blocks.none { it is MarkdownBlock.MathBlock })
        assertTrue(blocks.any { it is MarkdownBlock.Paragraph })
    }

    @Test
    fun parsesInlineMathPreservingUnderscoresAsterisksAngleBracketsAndBoldWrapping() {
        val nodes = MarkdownParser.parseInline(
            "式 ${"$"}a_1 * b_2 + c_3${"$"} と不等式 ${"$"}a < b \\le c${"$"}、太字 **${"$"}E = mc^2${"$"}**、隣接数式${"$"}x^2${"$"}を確認。",
        )

        val directMath = nodes.filterIsInstance<InlineNode.Math>()
        assertEquals(3, directMath.size)
        assertEquals("a_1 * b_2 + c_3", directMath[0].latex)
        assertEquals("""a < b \le c""", directMath[1].latex)
        assertEquals("x^2", directMath[2].latex)
        assertTrue(nodes.none { it is InlineNode.Italic })

        val boldNode = nodes.filterIsInstance<InlineNode.Bold>().single()
        assertEquals(listOf(InlineNode.Math("E = mc^2", displayMode = false)), boldNode.children)

        assertEquals(
            listOf("a_1 * b_2 + c_3", """a < b \le c""", "E = mc^2", "x^2"),
            collectInlineMathFormulas(nodes),
        )
    }

    @Test
    fun ignoresMathInsideInlineCodeAndNonMathCodeBlocks() {
        val md = """
            コード `${"$"}x + y${"$"}` と `${"$$"}dx_t = \mu dt${"$$"}` はそのまま表示しつつ、数式 ${"$"}f(x) = x^2${"$"} は変換します。

            ```ts
            const price = `${"$"}x`;
            const block = `${"$$"}dx_t = a dt${"$$"}`;
            ```
        """.trimIndent()

        val blocks = MarkdownParser.parseBlocks(md)
        assertEquals(2, blocks.size)

        val para = blocks[0] as MarkdownBlock.Paragraph
        val inline = MarkdownParser.parseInline(para.text)
        assertTrue(inline.any { it == InlineNode.Code("\$x + y\$") })
        assertTrue(inline.any { it == InlineNode.Code("\$\$dx_t = \\mu dt\$\$") })
        assertEquals(listOf(InlineNode.Math("f(x) = x^2")), inline.filterIsInstance<InlineNode.Math>())

        val codeBlock = blocks[1] as MarkdownBlock.CodeBlock
        assertEquals("ts", codeBlock.language)
        assertTrue(codeBlock.code.contains("\$x"))
        assertTrue(codeBlock.code.contains("\$\$dx_t = a dt\$\$"))
    }

    @Test
    fun preventsCurrencyAndEscapedDollarFalsePositives() {
        val nonMathSamples = listOf(
            "The price is \$10,000.",
            "It costs \$10,000 to \$20,000 per year.",
            "費用は\$10,000から\$20,000です。",
            "Range: \$10,000〜\$20,000 or \$5-\$10 or \$100/\$200.",
            "Compare \$ 5 + \$ 10 with spacing.",
            "Escaped \\\$x + y\\\$ and \\\$100 stay literal.",
            "Prefixed USD\$100 and JPY\$200 stay literal.",
            "Pure formatted currency \$10,000\$ stays literal.",
        )

        for (sample in nonMathSamples) {
            val nodes = MarkdownParser.parseInline(sample)
            assertTrue(
                "Expected no math nodes for currency sample: $sample, got $nodes",
                nodes.none { it is InlineNode.Math },
            )
        }

        // Mixed currency + genuine inline math in the same sentence (with and without spaces)
        val mixedSpaced = MarkdownParser.parseInline("予算は \$10,000 です。式は \$x^2 + y^2 = r^2\$ です。")
        assertEquals(
            listOf(InlineNode.Math("x^2 + y^2 = r^2")),
            mixedSpaced.filterIsInstance<InlineNode.Math>(),
        )
        assertTrue(
            mixedSpaced.filterIsInstance<InlineNode.Plain>().joinToString("") { it.text }.contains("\$10,000"),
        )

        val mixedCompact = MarkdownParser.parseInline("予算は\$10,000です。式は\$x^2\$です。")
        assertEquals(
            listOf(InlineNode.Math("x^2")),
            mixedCompact.filterIsInstance<InlineNode.Math>(),
        )
        assertTrue(
            mixedCompact.filterIsInstance<InlineNode.Plain>().joinToString("") { it.text }.contains("\$10,000"),
        )

        // Escaped dollar inside legitimate math expression stays inside math
        val escapedInsideMath = MarkdownParser.parseInline("""金額式 ${"$"} \$5 + \$3 = \$8 ${"$"} は空白ありなので非数式、${"$"}\$5 + \$3 = \$8${"$"} は数式""")
        assertEquals(
            listOf(InlineNode.Math("""\$5 + \$3 = \$8""")),
            escapedInsideMath.filterIsInstance<InlineNode.Math>(),
        )
    }

    @Test
    fun handlesTablesContainingMathPipesAndCurrencySafely() {
        val md = """
            | 項目 | 表現 | 金額 |
            | --- | --- | --- |
            | ノルム | ${"$"}|x|${"$"} | ${"$"}10,000 |
            | 条件付確率 | ${"$"}P(A \mid B)${"$"} | ${"$"}20,000 |
        """.trimIndent()

        val blocks = MarkdownParser.parseBlocks(md)
        assertEquals(1, blocks.size)
        val table = blocks[0] as MarkdownBlock.Table
        assertEquals(listOf("項目", "表現", "金額"), table.headers)
        assertEquals(2, table.rows.size)
        assertEquals(listOf("ノルム", "\$|x|\$", "\$10,000"), table.rows[0])
        assertEquals(listOf("条件付確率", """${"$"}P(A \mid B)${"$"}""", "\$20,000"), table.rows[1])

        // Verify cell contents parse as math vs currency properly
        val normNodes = MarkdownParser.parseInline(table.rows[0][1])
        assertEquals(listOf(InlineNode.Math("|x|")), normNodes)
        val currencyNodes = MarkdownParser.parseInline(table.rows[0][2])
        assertTrue(currencyNodes.none { it is InlineNode.Math })
    }

    @Test
    fun parsesMultipleDoubleDollarSpansOnSingleLineAsInlineAndQuoteDisplayMathAsDisplay() {
        val singleLineDual = MarkdownParser.parseBlocks("Compare ${"$$"}a^2${"$$"} and ${"$$"}b^2${"$$"} inline.")
        assertEquals(1, singleLineDual.size)
        val para = singleLineDual[0] as MarkdownBlock.Paragraph
        val inline = MarkdownParser.parseInline(para.text)
        val mathNodes = inline.filterIsInstance<InlineNode.Math>()
        assertEquals(2, mathNodes.size)
        assertEquals("a^2", mathNodes[0].latex)
        assertFalse(mathNodes[0].displayMode)
        assertEquals("b^2", mathNodes[1].latex)
        assertFalse(mathNodes[1].displayMode)

        val quoteBlocks = MarkdownParser.parseBlocks(
            """
            > ${"$$"}
            > x_t = x_0 + \mu t
            > ${"$$"}
            """.trimIndent(),
        )
        assertEquals(1, quoteBlocks.size)
        val quote = quoteBlocks[0] as MarkdownBlock.Quote
        val quoteInline = MarkdownParser.parseInline(quote.text)
        assertEquals(
            listOf(InlineNode.Math("""x_t = x_0 + \mu t""", displayMode = true)),
            quoteInline,
        )
    }

    @Test
    fun buildsAnnotatedStringWithInlineBindingsAndGracefulErrorFallback() {
        val nodes = MarkdownParser.parseInline(
            "正常: ${"$"}E = mc^2${"$"}、不正: ${"$"}\\definitelyUnknownMacro{1}${"$"}、[Link](https://example.com)",
        )
        val readyDisplayList = DisplayList(width = 3.2, height = 0.85, depth = 0.0, items = emptyList())
        val outcomes = mapOf(
            "E = mc^2" to MathLayoutOutcome.Ready(readyDisplayList),
            "\\definitelyUnknownMacro{1}" to MathLayoutOutcome.Failed("Unknown macro"),
        )

        val built = buildMarkdownAnnotatedStringWithMath(
            nodes = nodes,
            colors = testColors,
            isUserBubble = false,
            mathOutcomes = outcomes,
        )

        assertEquals(1, built.mathBindings.size)
        assertEquals("E = mc^2", built.mathBindings[0].latex)
        // Alternate text preserves raw LaTeX for selection/copy, and failed LaTeX falls back visibly
        assertTrue(built.annotatedString.text.contains("\$E = mc^2\$"))
        assertTrue(built.annotatedString.text.contains("\\definitelyUnknownMacro{1}"))
        assertEquals(1, built.annotatedString.getLinkAnnotations(0, built.annotatedString.length).size)
    }

    @Test
    fun computesInlineMathBoxMetricsForNormalScaledAndScrollableFormulas() {
        val fontSizePx = 40f
        val maxWidthPx = 400f

        // Normal formula fits without scaling or scrolling
        val normal = MathLayoutMetrics.computeInlineBox(
            rawWidthPx = 120f,
            rawHeightPx = 34f,
            rawDepthPx = 0f,
            fontSizePx = fontSizePx,
            maxInlineWidthPx = maxWidthPx,
        )
        assertEquals(1f, normal.scale, 0.001f)
        assertFalse(normal.scrollable)
        assertTrue(normal.boxWidthPx < maxWidthPx)

        // Moderately wide formula gently scales down to fit without scrolling
        val moderate = MathLayoutMetrics.computeInlineBox(
            rawWidthPx = 460f,
            rawHeightPx = 36f,
            rawDepthPx = 8f,
            fontSizePx = fontSizePx,
            maxInlineWidthPx = maxWidthPx,
        )
        assertTrue(moderate.scale in 0.78f..0.99f)
        assertFalse(moderate.scrollable)
        assertTrue(moderate.boxWidthPx <= maxWidthPx)

        // Very wide formula clamps placeholder to maxWidthPx and enables horizontal scrolling
        val veryWide = MathLayoutMetrics.computeInlineBox(
            rawWidthPx = 900f,
            rawHeightPx = 44f,
            rawDepthPx = 12f,
            fontSizePx = fontSizePx,
            maxInlineWidthPx = maxWidthPx,
        )
        assertTrue(veryWide.scrollable)
        assertEquals(maxWidthPx, veryWide.boxWidthPx, 1f)
        assertTrue(veryWide.contentWidthPx > maxWidthPx)
    }
}
