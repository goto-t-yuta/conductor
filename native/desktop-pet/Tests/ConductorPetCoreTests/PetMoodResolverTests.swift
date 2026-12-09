import ConductorPetCore
import Foundation

enum PetMoodResolverTests {
    private static let resolver = PetMoodResolver(sleepThresholdSeconds: 45.0)

    static func workingWhenTasksRunning() throws {
        let snap = ConductorSnapshot(
            runningTasks: [
                ConductorTaskSummary(id: "1", taskNumber: 487, title: "デスクトップペット開発", projectName: "desktop-pet", status: .running),
                ConductorTaskSummary(id: "2", taskNumber: 488, title: "CIパイプライン高速化", projectName: "omouke", status: .running)
            ],
            needsReviewTasks: [
                ConductorTaskSummary(id: "3", taskNumber: 485, title: "レビュー待ち案件", projectName: "app", status: .needsReview)
            ]
        )

        let d0 = resolver.resolve(snapshot: snap, rotationIndex: 0)
        try expectEqual(d0.animation, .working)
        try expectEqual(d0.selectedMessage.tone, .working)
        try expect(d0.selectedMessage.text.contains("#487"))

        let d1 = resolver.resolve(snapshot: snap, rotationIndex: 1)
        try expectEqual(d1.animation, .working)
        try expect(d1.selectedMessage.text.contains("#488"))
    }

    static func urgentNeedsInputOverridesWorking() throws {
        let snap = ConductorSnapshot(
            runningTasks: [
                ConductorTaskSummary(id: "1", taskNumber: 487, title: "実行中タスク", projectName: nil, status: .running)
            ],
            needsInputTasks: [
                ConductorTaskSummary(
                    id: "2",
                    taskNumber: 490,
                    title: "認証ブロック",
                    projectName: "work",
                    status: .needsInput,
                    pendingActionSummary: "MFAコード入力が必要です"
                )
            ]
        )

        let directive = resolver.resolve(snapshot: snap)
        try expectEqual(directive.animation, .notify)
        try expectEqual(directive.selectedMessage.tone, .urgent)
        try expect(directive.selectedMessage.text.contains("入力待ち 1件"))
        try expect(directive.selectedMessage.text.contains("MFAコード入力"))
    }

    static func notifyWhenReviewOrInboxOpen() throws {
        let snap = ConductorSnapshot(
            needsReviewTasks: [
                ConductorTaskSummary(id: "r1", taskNumber: 485, title: "確認待ちタスク", projectName: nil, status: .needsReview)
            ],
            openInboxItems: [
                ConductorInboxItemSummary(id: "i1", source: "Teams", title: "返信依頼", priority: .high, status: .open)
            ]
        )

        let directive = resolver.resolve(snapshot: snap, rotationIndex: 0)
        try expectEqual(directive.animation, .notify)
        try expectEqual(directive.selectedMessage.tone, .notify)
        try expect(directive.selectedMessage.text.contains("確認待ち 1件"))
        try expect(directive.selectedMessage.text.contains("Inbox 1件"))
    }

    static func quietWalkIdleAndSleepTransitions() throws {
        let quiet = ConductorSnapshot()

        let walking = resolver.resolve(
            snapshot: quiet,
            walkEnabled: true,
            isWalkingPhase: true,
            quietIdleDuration: 10.0
        )
        try expectEqual(walking.animation, .walk)

        let resting = resolver.resolve(
            snapshot: quiet,
            walkEnabled: true,
            isWalkingPhase: false,
            quietIdleDuration: 10.0
        )
        try expectEqual(resting.animation, .idle)

        let sleeping = resolver.resolve(
            snapshot: quiet,
            walkEnabled: true,
            isWalkingPhase: true,
            quietIdleDuration: 50.0
        )
        try expectEqual(sleeping.animation, .sleep)
        try expectEqual(sleeping.selectedMessage.tone, .sleep)
    }

    static func detectNewAttentionItems() throws {
        let base = ConductorSnapshot(
            needsReviewTasks: [
                ConductorTaskSummary(id: "t1", taskNumber: 1, title: "既存", projectName: nil, status: .needsReview)
            ],
            openInboxItems: [
                ConductorInboxItemSummary(id: "i1", source: "Slack", title: "既存Inbox", priority: .medium, status: .open)
            ]
        )

        try expect(!PetMoodResolver.hasNewAttentionItems(previous: nil, current: base))
        try expect(!PetMoodResolver.hasNewAttentionItems(previous: base, current: base))

        let withNewInbox = ConductorSnapshot(
            needsReviewTasks: base.needsReviewTasks,
            openInboxItems: base.openInboxItems + [
                ConductorInboxItemSummary(id: "i2", source: "Teams", title: "新着Inbox", priority: .high, status: .open)
            ]
        )
        try expect(PetMoodResolver.hasNewAttentionItems(previous: base, current: withNewInbox))
    }
}
