package dev.conductor.mobile

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.LinkAnnotation
import dev.conductor.mobile.ui.components.MarkdownParser
import dev.conductor.mobile.ui.components.URL_TAG
import dev.conductor.mobile.ui.components.buildMarkdownAnnotatedString
import dev.conductor.mobile.ui.theme.ConductorColors
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownSelectionTest {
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
    fun attachesSelectionCompatibleLinkAnnotationsAndInvokesCallback() {
        val openedUrls = mutableListOf<String>()
        val nodes = MarkdownParser.parseInline(
            "確認用: [ローカルプレビュー](http://127.0.0.1:8789/preview) と **太字** と `git status` と https://example.com/docs",
        )

        val annotated = buildMarkdownAnnotatedString(
            nodes = nodes,
            colors = testColors,
            isUserBubble = false,
            onOpenUrl = { openedUrls.add(it) },
        )

        assertTrue(annotated.text.contains("ローカルプレビュー"))
        assertTrue(annotated.text.contains("太字"))
        assertTrue(annotated.text.contains("git status"))
        assertTrue(annotated.text.contains("https://example.com/docs"))

        val linkRanges = annotated.getLinkAnnotations(0, annotated.length)
        assertEquals(2, linkRanges.size)

        val firstLink = linkRanges[0].item as LinkAnnotation.Clickable
        assertEquals(URL_TAG, firstLink.tag)
        firstLink.linkInteractionListener?.onClick(firstLink)

        val secondLink = linkRanges[1].item as LinkAnnotation.Clickable
        assertEquals(URL_TAG, secondLink.tag)
        secondLink.linkInteractionListener?.onClick(secondLink)

        assertEquals(
            listOf("http://127.0.0.1:8789/preview", "https://example.com/docs"),
            openedUrls,
        )

        val urlStrings = annotated.getStringAnnotations(URL_TAG, 0, annotated.length).map { it.item }
        assertEquals(
            listOf("http://127.0.0.1:8789/preview", "https://example.com/docs"),
            urlStrings,
        )
    }

    @Test
    fun buildsAnnotatedStringWithoutLinksCleanly() {
        val nodes = MarkdownParser.parseInline("通常のテキストと `inline_code` のみ")
        val annotated = buildMarkdownAnnotatedString(
            nodes = nodes,
            colors = testColors,
            isUserBubble = true,
        )

        assertTrue(annotated.text.contains("通常のテキストと"))
        assertTrue(annotated.text.contains("inline_code"))
        assertTrue(annotated.getLinkAnnotations(0, annotated.length).isEmpty())
    }

    @Test
    fun makesInlineCodeFileUrlsClickableWhilePreservingCodeFormatting() {
        val openedUrls = mutableListOf<String>()
        val nodes = MarkdownParser.parseInline(
            "レポートは `file:///Users/dev/report.html` です（通常の `npm test` は非リンク）。",
        )
        val annotated = buildMarkdownAnnotatedString(
            nodes = nodes,
            colors = testColors,
            isUserBubble = false,
            onOpenUrl = { openedUrls.add(it) },
        )

        val linkRanges = annotated.getLinkAnnotations(0, annotated.length)
        assertEquals(1, linkRanges.size)
        val clickable = linkRanges[0].item as LinkAnnotation.Clickable
        clickable.linkInteractionListener?.onClick(clickable)
        assertEquals(listOf("file:///Users/dev/report.html"), openedUrls)
    }
}
