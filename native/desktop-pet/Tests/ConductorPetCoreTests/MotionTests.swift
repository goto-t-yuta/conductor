import AppKit
import ConductorPetApp
import ConductorPetCore

enum MotionTests {
    @MainActor
    static func preferencesAndRendering() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let workspace = DesktopPetWorkspace(rootDirectoryURL: directory)
        try workspace.bootstrapIfNeeded(allowLegacyMigration: false)
        let store = DesktopPetPreferencesStore(configFileURL: workspace.preferencesURL)
        let legacy = try JSONDecoder().decode(DesktopPetPreferences.self, from: Data(#"{"walkEnabled":false}"#.utf8))
        try expectEqual(legacy.walkSpeed, .normal)
        try expectEqual(legacy.idleMotion, .default)
        try expectEqual(legacy.workingMotion, .default)
        var prefs = legacy
        prefs.isPetVisible = false
        prefs.displayMode = .gadgetRoom
        prefs.walkSpeed = .slow
        prefs.idleMotion = .occasionalJump
        try store.save(prefs)
        let controller = PetController(workspace: workspace, stateReader: ConductorStateReader(dataDirectoryURL: directory))
        try expectEqual(controller.buildCurrentPreferencesSnapshot(), prefs)
        prefs.walkSpeed = .fast
        prefs.workingMotion = .still
        try store.save(prefs)
        controller.handleWorkspaceHotReloadDiff(.init(preferencesChanged: true))
        try expectEqual(controller.hotReloadCount, 1)
        try expectEqual(controller.buildCurrentPreferencesSnapshot(), prefs)
        let status = controller.buildRuntimeStatusSnapshot()
        try expectEqual(status.walkSpeed, .fast)
        try expectEqual(status.idleMotion, .occasionalJump)
        try expectEqual(status.workingMotion, .still)

        let encoded = try JSONEncoder().encode(status)
        var json = try JSONSerialization.jsonObject(with: encoded) as! [String: Any]
        try expectEqual(json.removeValue(forKey: "walkSpeed") as? String, "fast")
        try expectEqual(json.removeValue(forKey: "idleMotion") as? String, "occasional_jump")
        try expectEqual(json.removeValue(forKey: "workingMotion") as? String, "still")
        let previousStatus = try JSONSerialization.data(withJSONObject: json)
        try expectEqual(try JSONDecoder().decode(DesktopPetRuntimeStatus.self, from: previousStatus).walkSpeed, nil)

        _ = NSApplication.shared
        controller.setupOverlayWindow()
        let view = controller.canvasView!
        let now = Date()
        let base = view.spriteDrawRect
        for _ in 0..<32 { controller.advanceCanvasAnimation(dt: 0.1, now: now) }
        try expect(view.spriteDrawRect.minY > base.minY)
        for _ in 0..<3 { controller.advanceCanvasAnimation(dt: 0.1, now: now) }
        try expectEqual(view.spriteDrawRect, base)

        let task = ConductorTaskSummary(id: "1", taskNumber: 1, title: "処理中", projectName: nil, status: .running)
        controller.applySnapshot(ConductorSnapshot(runningTasks: [task]), isInitialLoad: true)
        for _ in 0..<10 { controller.advanceCanvasAnimation(dt: 0.1, now: now) }
        try expectEqual(view.animationState, .working)
        try expectEqual(view.frameIndex, 0)
        try expectEqual(view.spriteDrawRect, base)
        prefs.workingMotion = .default
        try store.save(prefs)
        controller.handleWorkspaceHotReloadDiff(.init(preferencesChanged: true))
        controller.advanceCanvasAnimation(dt: 0.1, now: now)
        try expectEqual(view.animationState, .walk)
        let fastDistance = abs(view.characterRoomX - controller.canvasView.viewportLayout.loungeSpotX)
        prefs.walkSpeed = .slow
        try store.save(prefs)
        controller.handleWorkspaceHotReloadDiff(.init(preferencesChanged: true))
        let beforeSlow = view.characterRoomX
        controller.advanceCanvasAnimation(dt: 0.1, now: now)
        try expect(abs(view.characterRoomX - beforeSlow) < fastDistance)

        prefs.workingMotion = .still
        try store.save(prefs)
        controller.handleWorkspaceHotReloadDiff(.init(preferencesChanged: true))
        let stoppedX = view.characterRoomX
        controller.advanceCanvasAnimation(dt: 0.1, now: now)
        try expectEqual(view.animationState, .working)
        try expectEqual(view.characterRoomX, stoppedX)
        let stoppedFrame = view.frameIndex
        for _ in 0..<6 {
            controller.advanceCanvasAnimation(dt: 0.1, now: now)
            try expectEqual(view.frameIndex, stoppedFrame)
        }
        let alert = ConductorTaskSummary(id: "2", taskNumber: 2, title: "入力待ち", projectName: nil, status: .needsInput)
        controller.applySnapshot(ConductorSnapshot(runningTasks: [task], needsInputTasks: [alert]), isInitialLoad: false)
        controller.advanceCanvasAnimation(dt: 0.1, now: now)
        try expectEqual(view.animationState, .notify)
        try expectEqual(controller.activeSpeech?.tone, .urgent)
        try expectEqual(view.jumpHeight, 0)

        let canvas = view
        canvas.bubbleAlpha = 0
        canvas.animationState = .idle
        canvas.frameIndex = 0
        let png = directory.appendingPathComponent("canvas.png")
        for room in [true, false] {
            canvas.showRoom = room
            canvas.jumpHeight = 0
            let resting = canvas.spriteDrawRect
            try controller.exportLiveCanvasSnapshotPNG(to: png)
            let groundedImage = try Data(contentsOf: png)
            canvas.jumpHeight = 4
            try expectEqual(canvas.spriteDrawRect.minX, resting.minX)
            try expect(canvas.spriteDrawRect.minY > resting.minY)
            try controller.exportLiveCanvasSnapshotPNG(to: png)
            let airborneImage = try Data(contentsOf: png)
            try expect(groundedImage != airborneImage)
        }
        let bank = SpriteBank.shared
        let floor = bank.renderMenuBarStageImage(state: .idle, frameIndex: 0, facingRight: false, horizontalFraction: 0.5)
        let hop = bank.renderMenuBarStageImage(state: .idle, frameIndex: 0, facingRight: false, horizontalFraction: 0.5, jumpHeight: 4)
        try expect(floor?.tiffRepresentation != nil && floor?.tiffRepresentation != hop?.tiffRepresentation)
    }
}
