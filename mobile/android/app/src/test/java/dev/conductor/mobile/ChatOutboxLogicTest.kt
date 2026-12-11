package dev.conductor.mobile

import dev.conductor.mobile.model.AppSnapshot
import dev.conductor.mobile.model.ChatMessage
import dev.conductor.mobile.model.ChatOutboxLogic
import dev.conductor.mobile.model.ExplicitMentionTarget
import dev.conductor.mobile.model.OptimisticChatMessage
import dev.conductor.mobile.model.OptimisticSendStatus
import dev.conductor.mobile.model.Project
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChatOutboxLogicTest {
    @Test
    fun generatesUniqueClientMessageIds() {
        val id1 = ChatOutboxLogic.generateClientMessageId()
        val id2 = ChatOutboxLogic.generateClientMessageId()
        assertTrue(id1.isNotBlank())
        assertTrue(id2.isNotBlank())
        assertNotEquals(id1, id2)
    }

    @Test
    fun optimisticSendingEntryAppearsInTimelineImmediatelyAndReconcilesOnSnapshot() {
        val cid = "cid-optimistic-001"
        val pending = OptimisticChatMessage(
            clientMessageId = cid,
            chatSessionId = "sess-1",
            text = "モバイルからの指示",
            status = OptimisticSendStatus.SENDING,
        )
        val outbox = ChatOutboxLogic.enqueue(emptyList(), pending)

        val beforeConfirm = ChatOutboxLogic.buildTimelineEntries(
            serverMessages = listOf(
                ChatMessage(id = "m-prev", role = "assistant", text = "前の応答"),
            ),
            outbox = outbox,
            activeChatSessionId = "sess-1",
        )
        assertEquals(2, beforeConfirm.size)
        assertEquals("pending:$cid", beforeConfirm[1].key)
        assertEquals(OptimisticSendStatus.SENDING, beforeConfirm[1].optimisticStatus)
        assertEquals("モバイルからの指示", beforeConfirm[1].message.text)

        // When server snapshot arrives with matching client_message_id (snake_case or camelCase),
        // reconcile drops the local outbox entry and avoids duplicate display.
        val confirmedSnapshot = AppSnapshot(
            activeChatSessionId = "sess-1",
            messages = listOf(
                ChatMessage(id = "m-prev", role = "assistant", text = "前の応答"),
                ChatMessage(
                    id = "m-user-1",
                    clientMessageIdSnake = cid,
                    role = "user",
                    text = "モバイルからの指示",
                ),
            ),
        )
        val reconciled = ChatOutboxLogic.reconcileWithSnapshot(outbox, confirmedSnapshot)
        assertTrue(reconciled.isEmpty())

        // Even if buildTimelineEntries is called before reconcile, confirmed IDs are never duplicated.
        val mergedBeforeCleanup = ChatOutboxLogic.buildTimelineEntries(
            serverMessages = confirmedSnapshot.messages,
            outbox = outbox,
            activeChatSessionId = "sess-1",
        )
        assertEquals(2, mergedBeforeCleanup.size)
        assertNull(mergedBeforeCleanup[1].optimisticStatus)
    }

    @Test
    fun failedMessageTransitionsToRetryPreservingClientMessageIdAndGuardsDoubleTap() {
        val cid = "cid-retry-002"
        val initial = ChatOutboxLogic.enqueue(
            emptyList(),
            OptimisticChatMessage(
                clientMessageId = cid,
                chatSessionId = "sess-1",
                text = "タイムアウトしたメッセージ",
                status = OptimisticSendStatus.SENDING,
            ),
        )

        val failedOutbox = ChatOutboxLogic.markFailed(
            outbox = initial,
            clientMessageId = cid,
            errorMessage = "通信がタイムアウトしました",
        )
        assertEquals(OptimisticSendStatus.FAILED, failedOutbox.single().status)
        assertEquals("通信がタイムアウトしました", failedOutbox.single().errorMessage)

        // First retry transitions back to SENDING with the exact same clientMessageId
        val retry1 = ChatOutboxLogic.markRetrying(failedOutbox, cid)
        assertNotNull(retry1.target)
        assertEquals(cid, retry1.target?.clientMessageId)
        assertEquals(OptimisticSendStatus.SENDING, retry1.target?.status)
        assertNull(retry1.target?.errorMessage)

        // Second rapid tap while already SENDING is blocked (returns null target)
        val retry2 = ChatOutboxLogic.markRetrying(retry1.updatedOutbox, cid)
        assertNull(retry2.target)
        assertEquals(OptimisticSendStatus.SENDING, retry2.updatedOutbox.single().status)
    }

    @Test
    fun sessionScopingAndConflictRebindKeepFailedMessageRecoverable() {
        val cid = "cid-session-conflict"
        val outbox = listOf(
            OptimisticChatMessage(
                clientMessageId = cid,
                chatSessionId = "sess-old",
                text = "古いセッションで送信したメッセージ",
                status = OptimisticSendStatus.SENDING,
            ),
        )

        // While bound to sess-old, it does not leak into sess-new
        val inOtherSession = ChatOutboxLogic.buildTimelineEntries(
            serverMessages = emptyList(),
            outbox = outbox,
            activeChatSessionId = "sess-new",
        )
        assertTrue(inOtherSession.isEmpty())

        // After 409 session_mismatch syncs to sess-new, markFailed rebinds to sess-new
        val failedAfterSync = ChatOutboxLogic.markFailed(
            outbox = outbox,
            clientMessageId = cid,
            errorMessage = "セッション切替のため再試行してください",
            updatedSessionId = "sess-new",
        )
        val visibleInSyncedSession = ChatOutboxLogic.buildTimelineEntries(
            serverMessages = emptyList(),
            outbox = failedAfterSync,
            activeChatSessionId = "sess-new",
        )
        assertEquals(1, visibleInSyncedSession.size)
        assertEquals(OptimisticSendStatus.FAILED, visibleInSyncedSession.single().optimisticStatus)
        assertEquals(cid, visibleInSyncedSession.single().clientMessageId)

        // User can also discard a failed message
        val afterDiscard = ChatOutboxLogic.remove(failedAfterSync, cid)
        assertTrue(afterDiscard.isEmpty())
    }

    @Test
    fun resolvesExplicitMentionsForOptimisticBubbleBadges() {
        val refs = ChatOutboxLogic.resolveDisplayMentions(
            explicitMentions = listOf(
                ExplicitMentionTarget(kind = "project", projectId = "p1", projectName = "conductor"),
            ),
            projects = listOf(
                Project(id = "p1", name = "conductor", path = "/tmp/conductor", colorHex = "#10B981"),
            ),
            tasks = emptyList(),
        )
        assertEquals(1, refs.size)
        assertEquals("@conductor", refs.single().displayLabel())
        assertEquals("#10B981", refs.single().projectColorHex)
    }
}
