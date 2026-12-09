import Foundation

public enum PetAnimationState: String, CaseIterable, Equatable, Hashable, Sendable {
    case idle
    case walk
    case working
    case notify
    case sleep
    case pickedUp = "picked_up"
    case falling
    case landing

    public var labelJA: String {
        switch self {
        case .idle: return "待機中"
        case .walk: return "お散歩中"
        case .working: return "作業中"
        case .notify: return "お知らせ"
        case .sleep: return "居眠り中"
        case .pickedUp: return "つまみ中"
        case .falling: return "落下中"
        case .landing: return "着地"
        }
    }
}

public enum PetBubbleTone: String, Equatable, Sendable {
    case working
    case notify
    case urgent
    case calm
    case sleep
}

public struct PetSpeechMessage: Equatable, Sendable {
    public let text: String
    public let tone: PetBubbleTone

    public init(text: String, tone: PetBubbleTone) {
        self.text = text
        self.tone = tone
    }
}

public struct PetBehaviorDirective: Equatable, Sendable {
    public let animation: PetAnimationState
    public let messages: [PetSpeechMessage]
    public let selectedMessage: PetSpeechMessage

    public init(
        animation: PetAnimationState,
        messages: [PetSpeechMessage],
        selectedMessage: PetSpeechMessage
    ) {
        self.animation = animation
        self.messages = messages
        self.selectedMessage = selectedMessage
    }
}

public struct PetMoodResolver: Sendable {
    public let sleepThresholdSeconds: TimeInterval

    public init(sleepThresholdSeconds: TimeInterval = 45.0) {
        self.sleepThresholdSeconds = sleepThresholdSeconds
    }

    public func resolve(
        snapshot: ConductorSnapshot,
        hasFreshAlertBurst: Bool = false,
        walkEnabled: Bool = true,
        isWalkingPhase: Bool = false,
        quietIdleDuration: TimeInterval = 0,
        rotationIndex: Int = 0
    ) -> PetBehaviorDirective {
        // 1. Urgent user action (`needs_input` / `failed`) or fresh notification burst
        if !snapshot.needsInputTasks.isEmpty || !snapshot.failedTasks.isEmpty || hasFreshAlertBurst {
            let messages = buildUrgentOrBurstMessages(snapshot: snapshot)
            return makeDirective(animation: .notify, messages: messages, rotationIndex: rotationIndex)
        }

        // 2. Active running tasks -> `working` motion + periodic task count/title bubble
        if !snapshot.runningTasks.isEmpty {
            let messages = buildWorkingMessages(snapshot: snapshot)
            return makeDirective(animation: .working, messages: messages, rotationIndex: rotationIndex)
        }

        // 3. Pending review tasks or open Inbox items -> `notify` motion + count summary
        if !snapshot.needsReviewTasks.isEmpty || !snapshot.openInboxItems.isEmpty {
            let messages = buildNotifyMessages(snapshot: snapshot)
            return makeDirective(animation: .notify, messages: messages, rotationIndex: rotationIndex)
        }

        // 4. All quiet -> walk / idle / sleep
        if quietIdleDuration >= sleepThresholdSeconds {
            let messages = [
                PetSpeechMessage(text: "すやすや…💤", tone: .sleep),
                PetSpeechMessage(text: "タスク待機中…むにゃ🌙", tone: .sleep)
            ]
            return makeDirective(animation: .sleep, messages: messages, rotationIndex: rotationIndex)
        }

        if walkEnabled && isWalkingPhase {
            let messages = [
                PetSpeechMessage(text: "とことこ…パトロール中🐾", tone: .calm),
                PetSpeechMessage(text: "異常なしっ♪ のんびりお散歩中", tone: .calm)
            ]
            return makeDirective(animation: .walk, messages: messages, rotationIndex: rotationIndex)
        }

        let idleMessages: [PetSpeechMessage]
        if !snapshot.queuedTasks.isEmpty {
            idleMessages = [
                PetSpeechMessage(text: "キュー待機 \(snapshot.queuedTasks.count)件 ⏳\n順番待ちだよ〜", tone: .calm)
            ]
        } else {
            idleMessages = [
                PetSpeechMessage(text: "待機中〜✨ いつでも呼んでね", tone: .calm),
                PetSpeechMessage(text: "ぜんぶ片付いて平和だね🍵", tone: .calm)
            ]
        }
        return makeDirective(animation: .idle, messages: idleMessages, rotationIndex: rotationIndex)
    }

    /// Detects whether new actionable task or inbox IDs appeared since the previous snapshot.
    public static func hasNewAttentionItems(previous: ConductorSnapshot?, current: ConductorSnapshot) -> Bool {
        guard let previous else { return false }
        let prevTaskIDs = Set(previous.attentionTasks.map { "\($0.id):\($0.status.rawValue)" })
        let currTaskIDs = Set(current.attentionTasks.map { "\($0.id):\($0.status.rawValue)" })
        if !currTaskIDs.subtracting(prevTaskIDs).isEmpty {
            return true
        }

        let prevInboxIDs = Set(previous.openInboxItems.map(\.id))
        let currInboxIDs = Set(current.openInboxItems.map(\.id))
        return !currInboxIDs.subtracting(prevInboxIDs).isEmpty
    }

    // MARK: - Message Builders

    private func buildUrgentOrBurstMessages(snapshot: ConductorSnapshot) -> [PetSpeechMessage] {
        var list: [PetSpeechMessage] = []
        if let firstInput = snapshot.needsInputTasks.first {
            let detail = firstInput.pendingActionSummary ?? firstInput.shortTitle(maxLength: 17)
            list.append(PetSpeechMessage(
                text: "ピコン！入力待ち \(snapshot.needsInputTasks.count)件🔔\n\(firstInput.displayTag) \(truncate(detail, maxLength: 18))",
                tone: .urgent
            ))
        }
        if let firstFailed = snapshot.failedTasks.first {
            list.append(PetSpeechMessage(
                text: "失敗タスク \(snapshot.failedTasks.count)件 ⚠️\n\(firstFailed.displayTag) \(firstFailed.shortTitle(maxLength: 17))",
                tone: .urgent
            ))
        }
        if !snapshot.needsReviewTasks.isEmpty || !snapshot.openInboxItems.isEmpty {
            list.append(contentsOf: buildNotifyMessages(snapshot: snapshot))
        }
        if list.isEmpty {
            list.append(PetSpeechMessage(text: "ピコン！新着のお知らせだよ✨", tone: .notify))
        }
        return list
    }

    private func buildWorkingMessages(snapshot: ConductorSnapshot) -> [PetSpeechMessage] {
        var list: [PetSpeechMessage] = []
        let count = snapshot.runningTasks.count
        if let first = snapshot.runningTasks.first {
            list.append(PetSpeechMessage(
                text: "実行中 \(count)件 💻\n\(first.displayTag) \(first.shortTitle(maxLength: 17))",
                tone: .working
            ))
        }
        if snapshot.runningTasks.count >= 2 {
            let second = snapshot.runningTasks[1]
            list.append(PetSpeechMessage(
                text: "並行作業中 ⚡️ (\(count)件)\n\(second.displayTag) \(second.shortTitle(maxLength: 17))",
                tone: .working
            ))
        }
        if !snapshot.needsReviewTasks.isEmpty || !snapshot.openInboxItems.isEmpty {
            var parts: [String] = []
            if !snapshot.needsReviewTasks.isEmpty {
                parts.append("確認待ち \(snapshot.needsReviewTasks.count)件")
            }
            if !snapshot.openInboxItems.isEmpty {
                parts.append("Inbox \(snapshot.openInboxItems.count)件")
            }
            list.append(PetSpeechMessage(
                text: "作業中 \(count)件 💻\n(\(parts.joined(separator: " / ")))",
                tone: .working
            ))
        }
        return list
    }

    private func buildNotifyMessages(snapshot: ConductorSnapshot) -> [PetSpeechMessage] {
        var list: [PetSpeechMessage] = []
        let reviewCount = snapshot.needsReviewTasks.count
        let inboxCount = snapshot.openInboxItems.count

        if reviewCount > 0 && inboxCount > 0 {
            list.append(PetSpeechMessage(
                text: "ピコン！お知らせ🔔\n確認待ち \(reviewCount)件・Inbox \(inboxCount)件",
                tone: .notify
            ))
        }
        if let topReview = snapshot.needsReviewTasks.first {
            list.append(PetSpeechMessage(
                text: "確認待ち \(reviewCount)件 ✨\n\(topReview.displayTag) \(topReview.shortTitle(maxLength: 17))",
                tone: .notify
            ))
        }
        if let topInbox = snapshot.openInboxItems.first {
            let highCount = snapshot.highPriorityInboxCount
            let header = highCount > 0
                ? "Inbox未処理 \(inboxCount)件 (高:\(highCount))📬"
                : "Inbox未処理 \(inboxCount)件 📬"
            list.append(PetSpeechMessage(
                text: "\(header)\n[\(topInbox.source)] \(topInbox.shortTitle(maxLength: 15))",
                tone: .notify
            ))
        }
        if list.isEmpty {
            list.append(PetSpeechMessage(text: "確認待ちがあるよ🔔", tone: .notify))
        }
        return list
    }

    private func makeDirective(
        animation: PetAnimationState,
        messages: [PetSpeechMessage],
        rotationIndex: Int
    ) -> PetBehaviorDirective {
        let safeIndex = abs(rotationIndex) % max(1, messages.count)
        return PetBehaviorDirective(
            animation: animation,
            messages: messages,
            selectedMessage: messages[safeIndex]
        )
    }

    private func truncate(_ text: String, maxLength: Int) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count > maxLength else { return trimmed }
        return String(trimmed.prefix(maxLength - 1)) + "…"
    }
}
