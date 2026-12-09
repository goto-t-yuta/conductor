import ConductorPetCore
import Foundation

enum ConductorStateReaderTests {
    static func parseRealisticStateJSON() throws {
        let json = """
        {
          "stateRevision": 6042,
          "stateUpdatedAt": "2026-12-08T12:15:00.000Z",
          "scheduledJobs": [
            { "name": "Slack Poll", "enabled": true },
            { "name": "Old Job", "enabled": false }
          ],
          "tasks": [
            {
              "id": "t-done",
              "taskNumber": 480,
              "title": "完了済みタスク",
              "status": "done",
              "updatedAt": "2026-12-08T10:00:00.000Z"
            },
            {
              "id": "t-run-old",
              "taskNumber": 486,
              "title": "古い実行中タスク",
              "projectName": "omouke",
              "status": "running",
              "currentStep": "テスト実行中",
              "updatedAt": "2026-12-08T12:10:00.000Z"
            },
            {
              "id": "t-run-new",
              "taskNumber": 487,
              "title": "ドット絵デスクトップペット作成",
              "projectName": "desktop-pet",
              "status": "running",
              "currentStep": "SwiftUI 実装中",
              "updatedAt": "2026-12-08T12:14:30.500Z"
            },
            {
              "id": "t-input",
              "taskNumber": 488,
              "title": "AWS 本番反映確認",
              "projectName": "infra",
              "status": "needs_input",
              "updatedAt": "2026-12-08T12:12:00Z",
              "pendingUserAction": {
                "summary": "SSO再ログインが必要です",
                "kind": "login"
              }
            },
            {
              "id": "t-review",
              "taskNumber": 485,
              "title": "月報出力の確認",
              "status": "needs_review",
              "updatedAt": "2026-12-08T11:30:00.000Z"
            },
            {
              "id": "t-failed",
              "taskNumber": 484,
              "title": "API疎通テスト",
              "status": "failed",
              "updatedAt": "2026-12-08T09:00:00.000Z"
            },
            {
              "id": "t-future",
              "taskNumber": 489,
              "title": "未知ステータスの将来互換確認",
              "status": "paused_custom"
            }
          ],
          "inboxItems": [
            {
              "id": "inb-done",
              "source": "Slack",
              "title": "対応済みメンション",
              "priority": "high",
              "status": "done"
            },
            {
              "id": "inb-med",
              "source": "Outlook",
              "title": "来週の定例アジェンダ確認",
              "priority": "medium",
              "status": "open",
              "updatedAt": "2026-12-08T11:00:00.000Z"
            },
            {
              "id": "inb-high-late",
              "source": "Teams",
              "title": "セキュリティ研修提出",
              "priority": "high",
              "status": "open",
              "dueAt": "2026-12-12",
              "updatedAt": "2026-12-08T08:00:00.000Z"
            },
            {
              "id": "inb-high-soon",
              "source": "Slack",
              "title": "緊急レビュー依頼",
              "priority": "high",
              "status": "open",
              "dueAt": "2026-12-09T09:00:00.000Z",
              "updatedAt": "2026-12-08T07:00:00.000Z"
            }
          ]
        }
        """

        let snapshot = try ConductorStateReader.parse(jsonData: Data(json.utf8))
        try expect(snapshot.isDataAvailable, "Snapshot should be marked available")
        try expectEqual(snapshot.stateRevision, 6042)
        try expectEqual(snapshot.enabledScheduledJobCount, 1)

        // Running tasks sorted newest first (#487 before #486)
        try expectEqual(snapshot.runningTasks.compactMap(\.taskNumber), [487, 486])
        try expectEqual(snapshot.runningTasks.first?.currentStep, "SwiftUI 実装中")

        // Attention buckets
        try expectEqual(snapshot.needsInputTasks.count, 1)
        try expectEqual(snapshot.needsInputTasks.first?.pendingActionSummary, "SSO再ログインが必要です")
        try expectEqual(snapshot.needsReviewTasks.count, 1)
        try expectEqual(snapshot.failedTasks.count, 1)
        try expectEqual(snapshot.attentionTaskCount, 3)

        // Open Inbox sorted by priority (high -> medium) and earliest dueAt first
        try expectEqual(snapshot.openInboxItems.map(\.id), ["inb-high-soon", "inb-high-late", "inb-med"])
        try expectEqual(snapshot.highPriorityInboxCount, 2)
    }

    static func fallbackAndMissingDirectoryHandling() throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("ConductorPetTests-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        // 1. Missing directory returns graceful non-available snapshot
        let reader = ConductorStateReader(dataDirectoryURL: tempDir)
        let missingSnap = reader.readSnapshot()
        try expect(!missingSnap.isDataAvailable, "Missing directory should set isDataAvailable=false")
        try expect(missingSnap.loadErrorMessage != nil, "Missing directory should include error message")

        // 2. Corrupted primary state.json falls back cleanly to state.json.bak
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        try Data("{ invalid json".utf8).write(to: tempDir.appendingPathComponent("state.json"))
        let backupJSON = """
        {
          "stateRevision": 12,
          "tasks": [{ "id": "t1", "taskNumber": 10, "title": "Backup Task", "status": "running" }],
          "inboxItems": []
        }
        """
        try Data(backupJSON.utf8).write(to: tempDir.appendingPathComponent("state.json.bak"))

        let snap = reader.readSnapshot(forceReload: true)
        try expect(snap.isDataAvailable)
        try expectEqual(snap.runningTasks.count, 1)
        try expectEqual(snap.runningTasks.first?.title, "Backup Task")

        // 3. Valid primary state.json caches across unchanged polls
        let primaryJSON = """
        {
          "stateRevision": 15,
          "tasks": [{ "id": "t2", "taskNumber": 11, "title": "Primary Task", "status": "needs_review" }],
          "inboxItems": []
        }
        """
        try Data(primaryJSON.utf8).write(to: tempDir.appendingPathComponent("state.json"))
        let fixedNow = Date(timeIntervalSince1970: 1_700_000_000)
        let first = reader.readSnapshot(forceReload: true, now: fixedNow)
        let second = reader.readSnapshot(forceReload: false, now: fixedNow.addingTimeInterval(5))
        try expectEqual(first.stateRevision, 15)
        try expectEqual(second.fetchedAt, fixedNow, "Unchanged mtime/size should return cached snapshot")
    }

    static func liveStateSmokeCheckIfPresent() throws {
        let liveReader = ConductorStateReader()
        if FileManager.default.fileExists(atPath: liveReader.stateFileURL.path) {
            let snap = liveReader.readSnapshot(forceReload: true)
            try expect(snap.isDataAvailable, "Live Conductor state.json should decode cleanly")
            try expect(snap.stateRevision != nil, "Live Conductor stateRevision should be decoded")
        }
    }

    static func verifyBundledSpritePNGs() throws {
        let fm = FileManager.default
        let cwd = URL(fileURLWithPath: fm.currentDirectoryPath)
        let direct = cwd.appendingPathComponent("Sources/ConductorPetApp/Resources/Sprites", isDirectory: true)
        let fromRoot = cwd.appendingPathComponent("native/desktop-pet/Sources/ConductorPetApp/Resources/Sprites", isDirectory: true)
        let fromFile = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("Sources/ConductorPetApp/Resources/Sprites", isDirectory: true)
        let spritesDir = [direct, fromRoot, fromFile].first(where: {
            fm.fileExists(atPath: $0.appendingPathComponent("idle_0.png").path)
        }) ?? direct

        for state in PetAnimationState.allCases {
            for idx in 0..<4 {
                let file = spritesDir.appendingPathComponent("\(state.rawValue)_\(idx).png")
                let data = try Data(contentsOf: file)
                // PNG header: 8-byte signature + 4-byte len + 'IHDR' + 4-byte width + 4-byte height
                try expect(data.count > 24, "PNG file too small: \(file.lastPathComponent)")
                let sig = Array(data.prefix(8))
                try expectEqual(sig, [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
                let width = data[16..<20].reduce(0) { ($0 << 8) | Int($1) }
                let height = data[20..<24].reduce(0) { ($0 << 8) | Int($1) }
                try expectEqual(width, 48, "Sprite width for \(file.lastPathComponent)")
                try expectEqual(height, 48, "Sprite height for \(file.lastPathComponent)")
            }
        }

        let menuIcon = spritesDir.appendingPathComponent("menubar_icon.png")
        try expect(FileManager.default.fileExists(atPath: menuIcon.path), "menubar_icon.png must exist")
    }
}
