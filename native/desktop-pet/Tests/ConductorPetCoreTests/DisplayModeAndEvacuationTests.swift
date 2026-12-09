import ConductorPetCore
import CoreGraphics
import Foundation

enum DisplayModeAndEvacuationTests {
    static func displayModeThreeWayCycleAndDefaults() throws {
        // Default when nil is Full Wallpaper Room
        try expectEqual(PetDisplayMode.fromStoredString(nil), .fullWallpaperRoom)
        // Legacy v1 string maps cleanly to Gadget Room
        try expectEqual(PetDisplayMode.fromStoredString("desktop_background"), .gadgetRoom)

        let m0: PetDisplayMode = .fullWallpaperRoom
        try expectEqual(m0.isFullScreenWallpaper, true)
        try expectEqual(m0.isDesktopBackgroundLayer, true)

        let m1 = m0.cycled
        try expectEqual(m1, .gadgetRoom)
        try expectEqual(m1.isFullScreenWallpaper, false)
        try expectEqual(m1.isDesktopBackgroundLayer, true)

        let m2 = m1.cycled
        try expectEqual(m2, .floating)
        try expectEqual(m2.isDesktopBackgroundLayer, false)

        try expectEqual(m2.cycled, .fullWallpaperRoom)
    }

    static func fullWallpaperIntegerScalingAndAspectPreservation() throws {
        let screens: [(CGRect, CGRect)] = [
            (CGRect(x: 0, y: 0, width: 1512, height: 982), CGRect(x: 0, y: 54, width: 1512, height: 895)),
            (CGRect(x: 0, y: 0, width: 1920, height: 1080), CGRect(x: 0, y: 48, width: 1920, height: 1004)),
            (CGRect(x: 0, y: 0, width: 3440, height: 1440), CGRect(x: 0, y: 48, width: 3440, height: 1364))
        ]

        for (full, vis) in screens {
            let layout = RoomViewportLayout.fullWallpaper(
                screenFrame: full,
                visibleFrame: vis,
                scaleMultiplier: 3
            )
            try expectEqual(layout.isFullWallpaper, true)
            // Integer pixel size guarantees crisp nearest-neighbor scaling without subpixel blur
            try expectEqual(layout.pixelSize, floor(layout.pixelSize))

            // 1:1 square pixel aspect ratio (xScale == yScale)
            let xScale = layout.roomDrawRectInView.width / CGFloat(layout.gridWidth)
            let yScale = layout.roomDrawRectInView.height / CGFloat(layout.gridHeight)
            try expect(abs(xScale - yScale) < 0.0001, "Expected 1:1 square pixels without stretching")

            // Drawn room covers 100% of screen.frame
            try expect(layout.roomDrawRectInView.width >= full.width)
            try expect(layout.roomDrawRectInView.height >= full.height)

            // Station anchors are ordered left-to-right within walkable bounds
            try expect(layout.bookshelfSpotX >= layout.walkMinX)
            try expect(layout.bookshelfSpotX < layout.windowSpotX)
            try expect(layout.windowSpotX < layout.loungeSpotX)
            try expect(layout.loungeSpotX < layout.deskSpotX)
            try expect(layout.deskSpotX <= layout.walkMaxX)
        }

        // Custom PNG aspect-fill check: 16:9 image (320x180) inside 16:10 screen (1512x982)
        let imgSize = CGSize(width: 320, height: 180)
        let target = CGRect(x: 0, y: 0, width: 1512, height: 982)
        let filled = RoomAspectScaler.aspectFillRect(imageSize: imgSize, into: target)
        try expect(filled.width >= target.width && filled.height >= target.height)
        let originalAspect = imgSize.width / imgSize.height
        let filledAspect = filled.width / filled.height
        try expect(abs(originalAspect - filledAspect) < 0.002, "Aspect ratio of custom PNG must be preserved")
    }

    static func windowOcclusionUnionMetrics() throws {
        let fullScreen = CGRect(x: 0, y: 0, width: 1440, height: 900)
        let visibleScreen = CGRect(x: 0, y: 40, width: 1440, height: 830)
        let roomRect = CGRect(x: 820, y: 54, width: 592, height: 352)

        let clearMetrics = MenuBarEvacuationEvaluator.computeOcclusionMetrics(
            windowRects: [],
            screenVisibleFrame: visibleScreen,
            fullScreenFrame: fullScreen,
            roomFrame: roomRect
        )
        try expectEqual(clearMetrics.screenCoverageRatio, 0.0)
        try expectEqual(clearMetrics.roomCoverageRatio, 0.0)
        try expectEqual(clearMetrics.hasFullscreenWindow, false)

        let smallTopLeft = CGRect(x: 30, y: 460, width: 500, height: 360)
        let partialMetrics = MenuBarEvacuationEvaluator.computeOcclusionMetrics(
            windowRects: [smallTopLeft],
            screenVisibleFrame: visibleScreen,
            fullScreenFrame: fullScreen,
            roomFrame: roomRect
        )
        try expect(partialMetrics.screenCoverageRatio < 0.30)
        try expectEqual(partialMetrics.roomCoverageRatio, 0.0)

        let maximizedA = CGRect(x: 0, y: 40, width: 1440, height: 830)
        let overlappingB = CGRect(x: 200, y: 100, width: 900, height: 600)
        let coveredMetrics = MenuBarEvacuationEvaluator.computeOcclusionMetrics(
            windowRects: [maximizedA, overlappingB],
            screenVisibleFrame: visibleScreen,
            fullScreenFrame: fullScreen,
            roomFrame: roomRect
        )
        try expect(coveredMetrics.screenCoverageRatio > 0.95 && coveredMetrics.screenCoverageRatio <= 1.0)
        try expect(coveredMetrics.roomCoverageRatio > 0.95)

        let fullscreenMetrics = MenuBarEvacuationEvaluator.computeOcclusionMetrics(
            windowRects: [fullScreen],
            screenVisibleFrame: visibleScreen,
            fullScreenFrame: fullScreen,
            roomFrame: roomRect
        )
        try expectEqual(fullscreenMetrics.hasFullscreenWindow, true)
    }

    static func menuBarEvacuationHysteresisAndModes() throws {
        let evaluator = MenuBarEvacuationEvaluator()

        let covered = DesktopOcclusionMetrics(screenCoverageRatio: 0.82, roomCoverageRatio: 0.82, hasFullscreenWindow: false)

        // 1. Full Wallpaper Room evacuates to Menu Bar when desktop is covered
        let dFullEnter = evaluator.evaluate(
            displayMode: .fullWallpaperRoom,
            autoEvacuateEnabled: true,
            manualEvacuateActive: false,
            currentlyInMenuBar: false,
            metrics: covered
        )
        try expectEqual(dFullEnter.shouldStayInMenuBar, true)
        try expectEqual(dFullEnter.reason, .desktopCovered)

        // Hysteresis in Full Wallpaper Room (66% stays in menu bar, 40% returns to full wallpaper room)
        let mid = DesktopOcclusionMetrics(screenCoverageRatio: 0.66, roomCoverageRatio: 0.66, hasFullscreenWindow: false)
        try expectEqual(
            evaluator.evaluate(
                displayMode: .fullWallpaperRoom,
                autoEvacuateEnabled: true,
                manualEvacuateActive: false,
                currentlyInMenuBar: true,
                metrics: mid
            ).shouldStayInMenuBar,
            true
        )

        let uncovered = DesktopOcclusionMetrics(screenCoverageRatio: 0.40, roomCoverageRatio: 0.40, hasFullscreenWindow: false)
        try expectEqual(
            evaluator.evaluate(
                displayMode: .fullWallpaperRoom,
                autoEvacuateEnabled: true,
                manualEvacuateActive: false,
                currentlyInMenuBar: true,
                metrics: uncovered
            ).shouldStayInMenuBar,
            false
        )

        // 2. Gadget Room evacuates when small room box itself is covered even if rest of screen is open
        let roomOnlyCovered = DesktopOcclusionMetrics(screenCoverageRatio: 0.32, roomCoverageRatio: 0.80, hasFullscreenWindow: false)
        let dGadget = evaluator.evaluate(
            displayMode: .gadgetRoom,
            autoEvacuateEnabled: true,
            manualEvacuateActive: false,
            currentlyInMenuBar: false,
            metrics: roomOnlyCovered
        )
        try expectEqual(dGadget.shouldStayInMenuBar, true)

        // 3. Floating mode stays visible on screen over normal windows
        let dFloating = evaluator.evaluate(
            displayMode: .floating,
            autoEvacuateEnabled: true,
            manualEvacuateActive: false,
            currentlyInMenuBar: false,
            metrics: covered
        )
        try expectEqual(dFloating.shouldStayInMenuBar, false)

        // 4. Manual evacuation works in any mode
        let dManual = evaluator.evaluate(
            displayMode: .floating,
            autoEvacuateEnabled: false,
            manualEvacuateActive: true,
            currentlyInMenuBar: false,
            metrics: .clear
        )
        try expectEqual(dManual.shouldStayInMenuBar, true)
        try expectEqual(dManual.reason, .manual)
    }

    static func permanentDesktopRoomAndPowerSavingPolicy() throws {
        // 1. Active visible room: window stays on desktop, girl renders in room, 30fps animation
        let active = RoomRenderPowerState.resolve(
            isPetVisible: true,
            isInMenuBar: false,
            isRoomWindowOccluded: false
        )
        try expectEqual(active.keepRoomWindowOrderedOnDesktop, true)
        try expectEqual(active.shouldRenderGirlInRoom, true)
        try expectEqual(active.shouldAnimateRoomCanvas, true)
        try expect(abs(active.animationTickInterval - (1.0 / 30.0)) < 0.001)

        // 2. Evacuated to menu bar: room window STILL stays ordered on desktop (0ms reveal),
        //    girl skipped in room, room redraw animation suspended, low-power cadence for menu bar
        let inMenuBar = RoomRenderPowerState.resolve(
            isPetVisible: true,
            isInMenuBar: true,
            isRoomWindowOccluded: false
        )
        try expectEqual(inMenuBar.keepRoomWindowOrderedOnDesktop, true)
        try expectEqual(inMenuBar.shouldRenderGirlInRoom, false)
        try expectEqual(inMenuBar.shouldAnimateRoomCanvas, false)
        try expectEqual(inMenuBar.animationTickInterval, 0.10)

        // 3. Room 100% occluded behind foreground windows even with auto-evacuate OFF:
        //    room window stays ordered on desktop, room canvas redraws suspended for power saving
        let occluded = RoomRenderPowerState.resolve(
            isPetVisible: true,
            isInMenuBar: false,
            isRoomWindowOccluded: true
        )
        try expectEqual(occluded.keepRoomWindowOrderedOnDesktop, true)
        try expectEqual(occluded.shouldAnimateRoomCanvas, false)

        // 4. Explicitly hidden by user ("マスコット・お部屋を表示" OFF): window ordered out
        let hidden = RoomRenderPowerState.resolve(
            isPetVisible: false,
            isInMenuBar: false,
            isRoomWindowOccluded: true
        )
        try expectEqual(hidden.keepRoomWindowOrderedOnDesktop, false)
        try expectEqual(hidden.shouldAnimateRoomCanvas, false)
    }
}
