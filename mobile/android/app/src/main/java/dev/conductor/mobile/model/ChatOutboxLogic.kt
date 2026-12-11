package dev.conductor.mobile.model

import java.time.Instant
import java.util.UUID

enum class OptimisticSendStatus {
    SENDING,
    FAILED,
}

/**
 * Local outbox entry representing a mobile chat message that has been submitted
 * optimistically and is either in-flight ([OptimisticSendStatus.SENDING]) or
 * awaiting user retry ([OptimisticSendStatus.FAILED]).
 *
 * The [clientMessageId] stays immutable across retries so the desktop server can
 * deduplicate delayed/timed-out requests idempotently.
 */
data class OptimisticChatMessage(
    val clientMessageId: String,
    val chatSessionId: String?,
    val text: String,
    val explicitMentions: List<ExplicitMentionTarget> = emptyList(),
    val resolvedMentions: List<ChatMessageMentionRef> = emptyList(),
    val pendingAttachments: List<PendingImageAttachment> = emptyList(),
    val status: OptimisticSendStatus = OptimisticSendStatus.SENDING,
    val errorMessage: String? = null,
    val createdAt: String = Instant.now().toString(),
) {
    val displayText: String
        get() = text.ifBlank { if (pendingAttachments.isNotEmpty()) "(添付を参照してください)" else "" }

    fun toDisplayChatMessage(): ChatMessage = ChatMessage(
        id = "pending:$clientMessageId",
        clientMessageId = clientMessageId,
        role = "user",
        text = displayText,
        attachments = pendingAttachments.map { it.toChatAttachment() },
        mentions = resolvedMentions,
        isStreaming = false,
        createdAt = createdAt,
    )
}

/**
 * Unified timeline entry rendered in [dev.conductor.mobile.ui.screens.ChatScreen].
 * Authoritative server messages have `optimisticStatus == null`.
 */
data class ChatTimelineEntry(
    val message: ChatMessage,
    val optimisticStatus: OptimisticSendStatus? = null,
    val optimisticError: String? = null,
    val clientMessageId: String? = message.resolvedClientMessageId,
) {
    val key: String
        get() = message.id
}

data class RetryTransitionResult(
    val updatedOutbox: List<OptimisticChatMessage>,
    val target: OptimisticChatMessage?,
)

object ChatOutboxLogic {
    fun generateClientMessageId(): String = UUID.randomUUID().toString()

    fun resolveDisplayMentions(
        explicitMentions: List<ExplicitMentionTarget>,
        projects: List<Project>,
        tasks: List<AgentTask>,
    ): List<ChatMessageMentionRef> {
        if (explicitMentions.isEmpty()) return emptyList()
        val projectsById = projects.associateBy { it.id }
        val tasksById = tasks.associateBy { it.id }
        return explicitMentions.map { target ->
            if (target.kind == "task") {
                val task = target.taskId?.let { tasksById[it] }
                val project = (task?.projectId ?: target.projectId)?.let { projectsById[it] }
                ChatMessageMentionRef(
                    kind = "task",
                    projectId = task?.projectId ?: target.projectId,
                    projectName = project?.name ?: task?.projectName ?: target.projectName.orEmpty(),
                    projectPath = project?.path ?: task?.projectPath ?: target.projectPath,
                    projectColorHex = project?.colorHex ?: target.projectColorHex ?: "#6366F1",
                    taskId = task?.id ?: target.taskId,
                    taskNumber = task?.taskNumber ?: target.taskNumber,
                    taskTitle = task?.title ?: target.taskTitle,
                    taskStatus = task?.status ?: target.taskStatus,
                )
            } else {
                val project = target.projectId?.let { projectsById[it] }
                ChatMessageMentionRef(
                    kind = "project",
                    projectId = project?.id ?: target.projectId,
                    projectName = project?.name ?: target.projectName.orEmpty(),
                    projectPath = project?.path ?: target.projectPath,
                    projectColorHex = project?.colorHex ?: target.projectColorHex ?: "#6366F1",
                )
            }
        }
    }

    /**
     * Drops any local outbox entry that has already been confirmed in [snapshot]
     * via matching `client_message_id`.
     */
    fun reconcileWithSnapshot(
        outbox: List<OptimisticChatMessage>,
        snapshot: AppSnapshot?,
    ): List<OptimisticChatMessage> {
        if (outbox.isEmpty() || snapshot == null) return outbox
        val confirmedIds = snapshot.messages
            .asSequence()
            .filter { it.role == "user" }
            .mapNotNull { it.resolvedClientMessageId }
            .toHashSet()
        if (confirmedIds.isEmpty()) return outbox
        val filtered = outbox.filterNot { it.clientMessageId in confirmedIds }
        return if (filtered.size == outbox.size) outbox else filtered
    }

    /**
     * Merges authoritative server messages with unreconciled local outbox entries
     * belonging to the currently active chat session.
     */
    fun buildTimelineEntries(
        serverMessages: List<ChatMessage>,
        outbox: List<OptimisticChatMessage>,
        activeChatSessionId: String?,
    ): List<ChatTimelineEntry> {
        val base = serverMessages.map { ChatTimelineEntry(message = it) }
        if (outbox.isEmpty()) return base

        val confirmedIds = serverMessages
            .asSequence()
            .filter { it.role == "user" }
            .mapNotNull { it.resolvedClientMessageId }
            .toHashSet()
        val normalizedActiveSession = activeChatSessionId?.trim().orEmpty()

        val pendingEntries = outbox
            .asSequence()
            .filter { item ->
                if (item.clientMessageId in confirmedIds) return@filter false
                val itemSession = item.chatSessionId?.trim().orEmpty()
                normalizedActiveSession.isEmpty() ||
                    itemSession.isEmpty() ||
                    itemSession == normalizedActiveSession
            }
            .map { item ->
                ChatTimelineEntry(
                    message = item.toDisplayChatMessage(),
                    optimisticStatus = item.status,
                    optimisticError = item.errorMessage,
                    clientMessageId = item.clientMessageId,
                )
            }
            .toList()

        return if (pendingEntries.isEmpty()) base else base + pendingEntries
    }

    fun enqueue(
        outbox: List<OptimisticChatMessage>,
        entry: OptimisticChatMessage,
    ): List<OptimisticChatMessage> {
        if (outbox.any { it.clientMessageId == entry.clientMessageId }) {
            return outbox
        }
        return outbox + entry
    }

    fun markFailed(
        outbox: List<OptimisticChatMessage>,
        clientMessageId: String,
        errorMessage: String,
        updatedSessionId: String? = null,
    ): List<OptimisticChatMessage> {
        var changed = false
        val next = outbox.map { item ->
            if (item.clientMessageId != clientMessageId) {
                item
            } else {
                changed = true
                item.copy(
                    status = OptimisticSendStatus.FAILED,
                    errorMessage = errorMessage.trim().ifEmpty { "送信に失敗しました" },
                    chatSessionId = updatedSessionId?.trim()?.takeIf { it.isNotEmpty() } ?: item.chatSessionId,
                )
            }
        }
        return if (changed) next else outbox
    }

    /**
     * Atomically transitions a [OptimisticSendStatus.FAILED] outbox item back to
     * [OptimisticSendStatus.SENDING] while preserving its exact [OptimisticChatMessage.clientMessageId].
     * Returns `target = null` if the item does not exist or is already in flight (preventing double-tap retries).
     */
    fun markRetrying(
        outbox: List<OptimisticChatMessage>,
        clientMessageId: String,
        fallbackSessionId: String? = null,
    ): RetryTransitionResult {
        var target: OptimisticChatMessage? = null
        val updated = outbox.map { item ->
            if (item.clientMessageId == clientMessageId && item.status == OptimisticSendStatus.FAILED) {
                val nextItem = item.copy(
                    status = OptimisticSendStatus.SENDING,
                    errorMessage = null,
                    chatSessionId = item.chatSessionId?.trim()?.takeIf { it.isNotEmpty() }
                        ?: fallbackSessionId?.trim()?.takeIf { it.isNotEmpty() },
                )
                target = nextItem
                nextItem
            } else {
                item
            }
        }
        return RetryTransitionResult(
            updatedOutbox = if (target != null) updated else outbox,
            target = target,
        )
    }

    fun remove(
        outbox: List<OptimisticChatMessage>,
        clientMessageId: String,
    ): List<OptimisticChatMessage> {
        val next = outbox.filterNot { it.clientMessageId == clientMessageId }
        return if (next.size == outbox.size) outbox else next
    }
}
