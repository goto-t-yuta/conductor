import AppKit
import ConductorPetCore
import Foundation
import SwiftUI

@MainActor
public enum LiveScreenshotExporter {
    public static func captureAll(controller: PetController, outputDirectory: URL) throws {
        try FileManager.default.createDirectory(at: outputDirectory, withIntermediateDirectories: true)

        controller.stop()

        let realSnapshot = controller.stateReader.readSnapshot(forceReload: true)
        controller.applySnapshot(realSnapshot, isInitialLoad: true)
        let originalRoomConfig = controller.roomConfig
        let originalMode = controller.displayMode

        // 1. Full Wallpaper Room (Desktop-wide room filling the entire screen behind desktop icons & Dock)
        let fullDesktopImg = try captureFullWallpaperDesktopScene(controller: controller, snapshot: realSnapshot)
        try writePNG(fullDesktopImg, to: outputDirectory.appendingPathComponent("conductor_pet_full_wallpaper_room.png"))

        // 2. Full Wallpaper Room 4-Theme Prompt Makeover Grid
        let fullThemesImg = try captureFullWallpaperPromptGrid(controller: controller, snapshot: realSnapshot)
        try writePNG(fullThemesImg, to: outputDirectory.appendingPathComponent("conductor_pet_full_wallpaper_themes.png"))
        try writePNG(fullThemesImg, to: outputDirectory.appendingPathComponent("conductor_pet_room_prompts_comparison.png"))

        // 3. Gadget Room (Compact Diorama Box Mode)
        controller.screenGeometryOverride = nil
        controller.setDisplayMode(.gadgetRoom)
        controller.setShowRoomBackground(true)
        controller.setPetScale(.medium)
        controller.applyMenuBarPlacement(shouldStayInMenuBar: false, reason: .none)
        controller.updateRoomConfig(.defaultRoom())
        controller.canvasView.roomDateOverride = makeHourDate(hour: 14)
        controller.canvasView.roomAmbientTick = 2
        controller.configurePreviewPose(
            animation: .working,
            frame: 1,
            roomX: controller.canvasView.viewportLayout.deskSpotX,
            facingRight: false,
            speech: buildLiveWorkingSpeech(from: realSnapshot),
            showBubble: true
        )
        pumpRunLoop(seconds: 0.10)
        let gadgetImg = try captureGadgetDesktopScene(controller: controller)
        try writePNG(gadgetImg, to: outputDirectory.appendingPathComponent("conductor_pet_desktop_room.png"))

        // 4. Room Customizer Window (showing 3-mode picker: フル壁紙 / 箱庭ルーム / 前面)
        controller.setDisplayMode(.fullWallpaperRoom)
        let customizerImg = try captureRoomCustomizerWindowScene(controller: controller)
        try writePNG(customizerImg, to: outputDirectory.appendingPathComponent("conductor_pet_room_customizer.png"))

        // 5. Menu Bar Evacuation over Full Wallpaper Room
        let menuBarEvacImg = try captureMenuBarEvacuationOverFullWallpaper(controller: controller, snapshot: realSnapshot)
        try writePNG(menuBarEvacImg, to: outputDirectory.appendingPathComponent("conductor_pet_menubar_evacuation.png"))

        // Restore user state
        controller.screenGeometryOverride = nil
        controller.canvasView.roomDateOverride = nil
        controller.applyMenuBarPlacement(shouldStayInMenuBar: false, reason: .none)
        controller.updateRoomConfig(originalRoomConfig)
        controller.setDisplayMode(originalMode)
    }

    // MARK: - Scene 1: Full Wallpaper Room Spanning Entire Desktop

    private static func captureFullWallpaperDesktopScene(
        controller: PetController,
        snapshot: ConductorSnapshot
    ) throws -> NSImage {
        let stageSize = NSSize(width: 1120.0, height: 700.0)
        let menuH: CGFloat = 28.0
        let dockClearance: CGFloat = 42.0
        let fullFrame = NSRect(origin: .zero, size: stageSize)
        let visibleFrame = NSRect(
            x: 0,
            y: dockClearance,
            width: stageSize.width,
            height: stageSize.height - menuH - dockClearance
        )

        controller.screenGeometryOverride = (frame: fullFrame, visibleFrame: visibleFrame)
        controller.setPetScale(.medium)
        controller.setShowRoomBackground(true)
        controller.setDisplayMode(.fullWallpaperRoom)
        controller.reconfigureWindowGeometryForActiveMode()
        controller.applyMenuBarPlacement(shouldStayInMenuBar: false, reason: .none)
        controller.updateRoomConfig(.defaultRoom())

        let layout = controller.canvasView.viewportLayout
        controller.canvasView.roomDateOverride = makeHourDate(hour: 13)
        controller.canvasView.roomAmbientTick = 2
        controller.configurePreviewPose(
            animation: .working,
            frame: 1,
            roomX: layout.deskSpotX,
            facingRight: false,
            speech: buildLiveWorkingSpeech(from: snapshot),
            showBubble: true
        )
        pumpRunLoop(seconds: 0.12)

        let fullRoomImg = try snapshotView(controller.canvasView)

        return renderFullScreenCompositedDesktop(
            size: stageSize,
            fullRoomSnapshot: fullRoomImg,
            inMenuBar: false,
            menuBarPetImage: SpriteBank.shared.menuBarImage,
            runningCount: max(1, snapshot.runningTasks.count),
            drawExtraOverlays: {
                // Finder desktop icons rendered ABOVE the Full Wallpaper Room layer (proving icons sit on top)
                drawFinderDesktopIconsOnRightOrLeft(in: stageSize)
            }
        )
    }

    // MARK: - Scene 2: Full Wallpaper Room 2x2 Prompt Comparison

    private static func captureFullWallpaperPromptGrid(
        controller: PetController,
        snapshot: ConductorSnapshot
    ) throws -> NSImage {
        let subStage = NSSize(width: 960.0, height: 600.0)
        let fullFrame = NSRect(origin: .zero, size: subStage)
        let visFrame = NSRect(x: 0, y: 38.0, width: subStage.width, height: subStage.height - 28.0 - 38.0)

        controller.screenGeometryOverride = (frame: fullFrame, visibleFrame: visFrame)
        controller.setPetScale(.medium)
        controller.setDisplayMode(.fullWallpaperRoom)
        controller.reconfigureWindowGeometryForActiveMode()
        controller.applyMenuBarPlacement(shouldStayInMenuBar: false, reason: .none)

        struct Spec {
            let label: String
            let prompt: String?
            let hour: Int
            let anim: PetAnimationState
            let frame: Int
            let spotSelector: (RoomViewportLayout) -> CGFloat
            let facingRight: Bool
            let speech: PetSpeechMessage
        }

        let specs: [Spec] = [
            Spec(
                label: "フル壁紙 (標準): ナチュラル木目ルーム",
                prompt: nil,
                hour: 13,
                anim: .walk,
                frame: 1,
                spotSelector: { $0.windowSpotX },
                facingRight: true,
                speech: PetSpeechMessage(text: "画面全体がひろ〜いお部屋🏠✨\nのびのびお散歩パトロール中🐾", tone: .calm)
            ),
            Spec(
                label: "プロンプト: 「夜のサイバーパンクな書斎、デュアルモニターと猫を追加」",
                prompt: "夜のサイバーパンクな書斎、デュアルモニターと猫を追加",
                hour: 23,
                anim: .working,
                frame: 1,
                spotSelector: { $0.deskSpotX },
                facingRight: false,
                speech: buildLiveWorkingSpeech(from: snapshot)
            ),
            Spec(
                label: "プロンプト: 「カフェ風の温かい部屋、雨の夕暮れ、植物多め」",
                prompt: "カフェ風の温かい部屋、雨の夕暮れ、植物多め",
                hour: 17,
                anim: .idle,
                frame: 0,
                spotSelector: { $0.loungeSpotX },
                facingRight: false,
                speech: PetSpeechMessage(text: "雨のカフェ壁紙ルーム☕️\n観葉植物いっぱいで落ち着くね✨", tone: .calm)
            ),
            Spec(
                label: "プロンプト: 「和風の畳とこたつの部屋、猫を追加」",
                prompt: "和風の畳とこたつの部屋、猫を追加",
                hour: 18,
                anim: .sleep,
                frame: 2,
                spotSelector: { $0.loungeSpotX },
                facingRight: false,
                speech: PetSpeechMessage(text: "畳とこたつでぬくぬく…💤\nにゃんこと一緒にお昼寝中", tone: .sleep)
            )
        ]

        var tiles: [(String, NSImage)] = []
        for (idx, spec) in specs.enumerated() {
            let cfg = spec.prompt.map { RoomPromptParser.apply(prompt: $0, to: .defaultRoom()).config } ?? .defaultRoom()
            controller.updateRoomConfig(cfg)
            let layout = controller.canvasView.viewportLayout
            controller.canvasView.roomDateOverride = makeHourDate(hour: spec.hour)
            controller.canvasView.roomAmbientTick = idx * 2
            controller.configurePreviewPose(
                animation: spec.anim,
                frame: spec.frame,
                roomX: spec.spotSelector(layout),
                facingRight: spec.facingRight,
                speech: spec.speech,
                showBubble: true
            )
            pumpRunLoop(seconds: 0.05)
            let roomSnap = try snapshotView(controller.canvasView)
            let desktopTile = renderFullScreenCompositedDesktop(
                size: subStage,
                fullRoomSnapshot: roomSnap,
                inMenuBar: false,
                menuBarPetImage: SpriteBank.shared.menuBarImage,
                runningCount: max(1, snapshot.runningTasks.count),
                drawExtraOverlays: {
                    drawFinderDesktopIconsOnRightOrLeft(in: subStage)
                }
            )
            tiles.append((spec.label, desktopTile))
        }

        let cardW: CGFloat = 580.0
        let cardH: CGFloat = round(cardW * (subStage.height / subStage.width))
        let hGap: CGFloat = 24.0
        let vGap: CGFloat = 46.0
        let margin: CGFloat = 28.0
        let totalW = margin * 2.0 + cardW * 2.0 + hGap
        let totalH = margin * 2.0 + cardH * 2.0 + vGap + 36.0
        let canvasSize = NSSize(width: totalW, height: totalH)

        return renderSimpleBackdrop(size: canvasSize, includeDock: false) {
            let labelAttrs: [NSAttributedString.Key: Any] = [
                .font: NSFont.systemFont(ofSize: 12.5, weight: .bold),
                .foregroundColor: NSColor(calibratedWhite: 0.97, alpha: 0.96)
            ]

            for (index, entry) in tiles.enumerated() {
                let col = index % 2
                let rowFromTop = index / 2
                let x = margin + CGFloat(col) * (cardW + hGap)
                let y = totalH - margin - 32.0 - cardH - CGFloat(rowFromTop) * (cardH + vGap)
                let rect = NSRect(x: x, y: y, width: cardW, height: cardH)

                NSGraphicsContext.saveGraphicsState()
                let clip = NSBezierPath(roundedRect: rect, xRadius: 10, yRadius: 10)
                clip.addClip()
                entry.1.draw(in: rect)
                NSGraphicsContext.restoreGraphicsState()

                NSColor(calibratedWhite: 1.0, alpha: 0.24).setStroke()
                let border = NSBezierPath(roundedRect: rect, xRadius: 10, yRadius: 10)
                border.lineWidth = 1.2
                border.stroke()

                let textSize = (entry.0 as NSString).size(withAttributes: labelAttrs)
                let pillRect = NSRect(
                    x: x + 4.0,
                    y: y + cardH + 6.0,
                    width: min(cardW - 8.0, ceil(textSize.width) + 22.0),
                    height: 24.0
                )
                let pill = NSBezierPath(roundedRect: pillRect, xRadius: 12.0, yRadius: 12.0)
                NSColor(calibratedRed: 0.10, green: 0.11, blue: 0.20, alpha: 0.78).setFill()
                pill.fill()
                (entry.0 as NSString).draw(
                    in: NSRect(x: pillRect.minX + 11.0, y: pillRect.minY + 3.5, width: pillRect.width - 22.0, height: 18.0),
                    withAttributes: labelAttrs
                )
            }
        }
    }

    // MARK: - Scene 3: Gadget Diorama Room

    private static func captureGadgetDesktopScene(controller: PetController) throws -> NSImage {
        let petView = controller.canvasView!
        let petImage = try snapshotView(petView)
        let petSize = petView.bounds.size
        let canvasSize = NSSize(width: petSize.width + 140.0, height: petSize.height + 112.0)

        return renderSimpleBackdrop(size: canvasSize, includeDock: true) {
            drawTopMenuBar(
                in: canvasSize,
                inMenuBar: false,
                menuBarPetImage: SpriteBank.shared.menuBarImage,
                runningCount: max(1, controller.snapshot.runningTasks.count)
            )
            drawFinderDesktopIconsOnRightOrLeft(in: canvasSize)
            let roomOrigin = NSPoint(x: canvasSize.width - petSize.width - 36.0, y: 44.0)
            petImage.draw(in: NSRect(origin: roomOrigin, size: petSize))
        }
    }

    // MARK: - Scene 4: Room Customizer Window

    private static func captureRoomCustomizerWindowScene(controller: PetController) throws -> NSImage {
        _ = controller.applyRoomPrompt("夜のサイバーパンクな書斎、デュアルモニターと猫を追加")
        let hosting = NSHostingController(rootView: RoomCustomizerView(controller: controller))
        let view = hosting.view
        view.frame = NSRect(x: 0, y: 0, width: 472, height: 420)

        let offWindow = NSWindow(
            contentRect: view.frame,
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        offWindow.contentViewController = hosting
        view.layoutSubtreeIfNeeded()
        pumpRunLoop(seconds: 0.12)

        let panelImg = try snapshotView(view)
        let pSize = view.bounds.size
        let canvasSize = NSSize(width: pSize.width + 64.0, height: pSize.height + 64.0)

        return renderSimpleBackdrop(size: canvasSize, includeDock: false) {
            let rect = NSRect(x: 32.0, y: 32.0, width: pSize.width, height: pSize.height)
            let cardPath = NSBezierPath(roundedRect: rect, xRadius: 12, yRadius: 12)
            NSGraphicsContext.saveGraphicsState()
            let shadow = NSShadow()
            shadow.shadowColor = NSColor(calibratedWhite: 0.0, alpha: 0.4)
            shadow.shadowBlurRadius = 20
            shadow.shadowOffset = NSSize(width: 0, height: -6)
            shadow.set()
            NSColor.windowBackgroundColor.setFill()
            cardPath.fill()
            NSGraphicsContext.restoreGraphicsState()

            NSGraphicsContext.saveGraphicsState()
            cardPath.addClip()
            panelImg.draw(in: rect)
            NSGraphicsContext.restoreGraphicsState()
        }
    }

    // MARK: - Scene 5: Menu Bar Evacuation Over Full Wallpaper Room

    private static func captureMenuBarEvacuationOverFullWallpaper(
        controller: PetController,
        snapshot: ConductorSnapshot
    ) throws -> NSImage {
        let stageSize = NSSize(width: 1040.0, height: 650.0)
        let fullFrame = NSRect(origin: .zero, size: stageSize)
        let visFrame = NSRect(x: 0, y: 40.0, width: stageSize.width, height: stageSize.height - 28.0 - 40.0)

        controller.screenGeometryOverride = (frame: fullFrame, visibleFrame: visFrame)
        controller.setDisplayMode(.fullWallpaperRoom)
        controller.reconfigureWindowGeometryForActiveMode()
        controller.updateRoomConfig(.defaultRoom())
        controller.applyMenuBarPlacement(shouldStayInMenuBar: true, reason: .desktopCovered)
        controller.canvasView.roomDateOverride = makeHourDate(hour: 15)
        controller.canvasView.needsDisplay = true
        pumpRunLoop(seconds: 0.08)

        let fullEmptyRoom = try snapshotView(controller.canvasView)
        let stageImg = SpriteBank.shared.renderMenuBarStageImage(
            state: .working,
            frameIndex: 1,
            facingRight: false,
            horizontalFraction: 0.45
        )
        let walkStageImg = SpriteBank.shared.renderMenuBarStageImage(
            state: .walk,
            frameIndex: 1,
            facingRight: true,
            horizontalFraction: 0.72
        )

        return renderFullScreenCompositedDesktop(
            size: stageSize,
            fullRoomSnapshot: fullEmptyRoom,
            inMenuBar: true,
            menuBarPetImage: stageImg,
            runningCount: max(1, snapshot.runningTasks.count),
            drawExtraOverlays: {
                drawFinderDesktopIconsOnRightOrLeft(in: stageSize)
                let appWinRect = NSRect(x: 42.0, y: 64.0, width: 710.0, height: 520.0)
                drawMockForegroundWorkWindow(rect: appWinRect)
                drawMenuBarMagnifierInset(
                    in: stageSize,
                    workingStage: stageImg,
                    walkingStage: walkStageImg,
                    runningCount: max(1, snapshot.runningTasks.count)
                )
            }
        )
    }

    // MARK: - Compositing Helpers

    private static func renderFullScreenCompositedDesktop(
        size: NSSize,
        fullRoomSnapshot: NSImage,
        inMenuBar: Bool,
        menuBarPetImage: NSImage?,
        runningCount: Int,
        drawExtraOverlays: () -> Void
    ) -> NSImage {
        let scale = 2
        let pxW = Int(ceil(size.width)) * scale
        let pxH = Int(ceil(size.height)) * scale

        guard let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: pxW,
            pixelsHigh: pxH,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ) else {
            return NSImage(size: size)
        }
        rep.size = size

        NSGraphicsContext.saveGraphicsState()
        if let ctx = NSGraphicsContext(bitmapImageRep: rep) {
            NSGraphicsContext.current = ctx
            ctx.imageInterpolation = .none

            // 1. Full Wallpaper Room covers 100% of screen.frame
            fullRoomSnapshot.draw(in: NSRect(origin: .zero, size: size))

            // 2. Desktop icons & optional foreground app windows above the wallpaper layer
            drawExtraOverlays()

            // 3. Translucent macOS Dock bar at bottom
            let dockW = min(size.width - 140.0, 520.0)
            let dockRect = NSRect(x: floor((size.width - dockW) * 0.5), y: 8.0, width: dockW, height: 30.0)
            let dockPath = NSBezierPath(roundedRect: dockRect, xRadius: 11, yRadius: 11)
            NSColor(calibratedRed: 0.12, green: 0.13, blue: 0.20, alpha: 0.42).setFill()
            dockPath.fill()
            NSColor(calibratedWhite: 1.0, alpha: 0.28).setStroke()
            dockPath.stroke()

            // Mini Dock app icons inside Dock shelf
            let iconColors: [NSColor] = [
                NSColor(calibratedRed: 0.26, green: 0.64, blue: 0.96, alpha: 0.92),
                NSColor(calibratedRed: 0.36, green: 0.34, blue: 0.88, alpha: 0.92),
                NSColor(calibratedRed: 0.20, green: 0.76, blue: 0.56, alpha: 0.92),
                NSColor(calibratedRed: 0.94, green: 0.52, blue: 0.32, alpha: 0.92),
                NSColor(calibratedRed: 0.88, green: 0.36, blue: 0.58, alpha: 0.92)
            ]
            let startX = dockRect.midX - CGFloat(iconColors.count) * 17.0
            for (i, col) in iconColors.enumerated() {
                let ir = NSRect(x: startX + CGFloat(i) * 34.0, y: dockRect.minY + 5.0, width: 20.0, height: 20.0)
                col.setFill()
                NSBezierPath(roundedRect: ir, xRadius: 5, yRadius: 5).fill()
            }

            // 4. Top macOS Menu Bar
            drawTopMenuBar(
                in: size,
                inMenuBar: inMenuBar,
                menuBarPetImage: menuBarPetImage,
                runningCount: runningCount
            )
        }
        NSGraphicsContext.restoreGraphicsState()

        let out = NSImage(size: size)
        out.addRepresentation(rep)
        return out
    }

    private static func drawTopMenuBar(
        in size: NSSize,
        inMenuBar: Bool,
        menuBarPetImage: NSImage?,
        runningCount: Int
    ) {
        let barHeight: CGFloat = 28.0
        let barRect = NSRect(x: 0, y: size.height - barHeight, width: size.width, height: barHeight)
        NSColor(calibratedRed: 0.10, green: 0.11, blue: 0.18, alpha: 0.84).setFill()
        barRect.fill()
        NSColor(calibratedWhite: 1.0, alpha: 0.16).setFill()
        NSRect(x: 0, y: barRect.minY, width: size.width, height: 1.0).fill()

        let menuAttrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 12.0, weight: .semibold),
            .foregroundColor: NSColor(calibratedWhite: 0.97, alpha: 0.95)
        ]
        ("   Finder   ファイル   編集   表示   移動" as NSString).draw(
            at: NSPoint(x: 16.0, y: barRect.minY + 6.0),
            withAttributes: menuAttrs
        )
        ("12月9日(水) 01:15" as NSString).draw(
            at: NSPoint(x: size.width - 126.0, y: barRect.minY + 6.0),
            withAttributes: menuAttrs
        )

        let statusHighlightRect = NSRect(
            x: size.width - 214.0,
            y: barRect.minY + 2.0,
            width: inMenuBar ? 74.0 : 52.0,
            height: 24.0
        )
        if inMenuBar {
            let pill = NSBezierPath(roundedRect: statusHighlightRect, xRadius: 6, yRadius: 6)
            NSColor(calibratedRed: 0.22, green: 0.62, blue: 0.92, alpha: 0.34).setFill()
            pill.fill()
            NSColor(calibratedRed: 0.42, green: 0.84, blue: 1.0, alpha: 0.88).setStroke()
            pill.lineWidth = 1.2
            pill.stroke()
        }

        if let petImg = menuBarPetImage {
            NSGraphicsContext.current?.imageInterpolation = .none
            let imgSize = inMenuBar ? NSSize(width: 42, height: 22) : NSSize(width: 18, height: 18)
            let iy = barRect.minY + (barHeight - imgSize.height) * 0.5
            petImg.draw(in: NSRect(x: statusHighlightRect.minX + 6.0, y: iy, width: imgSize.width, height: imgSize.height))
            ("\(max(1, runningCount))" as NSString).draw(
                at: NSPoint(x: statusHighlightRect.minX + 10.0 + imgSize.width, y: barRect.minY + 6.0),
                withAttributes: menuAttrs
            )
        }
    }

    private static func drawFinderDesktopIconsOnRightOrLeft(in size: NSSize) {
        let items = [("Macintosh HD", true), ("Documents", false), ("Projects", false)]
        let shadow = NSShadow()
        shadow.shadowColor = NSColor(calibratedWhite: 0.0, alpha: 0.65)
        shadow.shadowBlurRadius = 3.0
        shadow.shadowOffset = NSSize(width: 0, height: -1)

        let labelAttrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 11.0, weight: .semibold),
            .foregroundColor: NSColor.white,
            .shadow: shadow
        ]

        for (i, entry) in items.enumerated() {
            let x: CGFloat = 28.0
            let y: CGFloat = size.height - 96.0 - CGFloat(i) * 82.0
            let iconRect = NSRect(x: x + 8.0, y: y, width: 44.0, height: 34.0)

            NSGraphicsContext.saveGraphicsState()
            shadow.set()
            let path = NSBezierPath(roundedRect: iconRect, xRadius: 6, yRadius: 6)
            if entry.1 {
                NSColor(calibratedWhite: 0.86, alpha: 0.94).setFill()
            } else {
                NSColor(calibratedRed: 0.34, green: 0.69, blue: 0.98, alpha: 0.94).setFill()
            }
            path.fill()
            NSGraphicsContext.restoreGraphicsState()

            let tSize = (entry.0 as NSString).size(withAttributes: labelAttrs)
            (entry.0 as NSString).draw(
                at: NSPoint(x: iconRect.midX - tSize.width * 0.5, y: y - 17.0),
                withAttributes: labelAttrs
            )
        }
    }

    private static func renderSimpleBackdrop(size: NSSize, includeDock: Bool, drawForeground: () -> Void) -> NSImage {
        let scale = 2
        let pxW = Int(ceil(size.width)) * scale
        let pxH = Int(ceil(size.height)) * scale

        guard let rep = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: pxW,
            pixelsHigh: pxH,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ) else {
            return NSImage(size: size)
        }
        rep.size = size

        NSGraphicsContext.saveGraphicsState()
        if let ctx = NSGraphicsContext(bitmapImageRep: rep) {
            NSGraphicsContext.current = ctx
            let rect = NSRect(origin: .zero, size: size)

            let gradient = NSGradient(colors: [
                NSColor(calibratedRed: 0.14, green: 0.16, blue: 0.28, alpha: 1.0),
                NSColor(calibratedRed: 0.22, green: 0.21, blue: 0.36, alpha: 1.0),
                NSColor(calibratedRed: 0.31, green: 0.25, blue: 0.42, alpha: 1.0)
            ])
            gradient?.draw(in: rect, angle: 120)

            if includeDock {
                let dockWidth = min(size.width - 80.0, max(260.0, size.width * 0.62))
                let dockRect = NSRect(
                    x: floor((size.width - dockWidth) * 0.5),
                    y: 8.0,
                    width: dockWidth,
                    height: 24.0
                )
                let dockPath = NSBezierPath(roundedRect: dockRect, xRadius: 9, yRadius: 9)
                NSColor(calibratedWhite: 1.0, alpha: 0.15).setFill()
                dockPath.fill()
                NSColor(calibratedWhite: 1.0, alpha: 0.24).setStroke()
                dockPath.stroke()
            }

            drawForeground()
        }
        NSGraphicsContext.restoreGraphicsState()

        let out = NSImage(size: size)
        out.addRepresentation(rep)
        return out
    }

    private static func drawMockForegroundWorkWindow(rect: NSRect) {
        NSGraphicsContext.saveGraphicsState()
        let shadow = NSShadow()
        shadow.shadowColor = NSColor(calibratedWhite: 0.0, alpha: 0.45)
        shadow.shadowBlurRadius = 22
        shadow.shadowOffset = NSSize(width: 0, height: -8)
        shadow.set()

        let winPath = NSBezierPath(roundedRect: rect, xRadius: 11, yRadius: 11)
        NSColor(calibratedRed: 0.13, green: 0.14, blue: 0.19, alpha: 0.97).setFill()
        winPath.fill()
        NSGraphicsContext.restoreGraphicsState()

        NSColor(calibratedWhite: 1.0, alpha: 0.16).setStroke()
        winPath.lineWidth = 1.0
        winPath.stroke()

        let lights: [NSColor] = [.systemRed, .systemYellow, .systemGreen]
        for (i, col) in lights.enumerated() {
            let cRect = NSRect(x: rect.minX + 14.0 + CGFloat(i) * 18.0, y: rect.maxY - 22.0, width: 11.0, height: 11.0)
            col.setFill()
            NSBezierPath(ovalIn: cRect).fill()
        }

        let titleAttrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.monospacedSystemFont(ofSize: 11.5, weight: .semibold),
            .foregroundColor: NSColor(calibratedWhite: 0.85, alpha: 0.95)
        ]
        ("Code Editor — フル壁紙ルームが作業ウィンドウで隠れると自動でメニューバーへ移動" as NSString).draw(
            at: NSPoint(x: rect.minX + 78.0, y: rect.maxY - 23.0),
            withAttributes: titleAttrs
        )

        for row in 0..<14 {
            let ly = rect.maxY - 56.0 - CGFloat(row) * 31.0
            let lw = CGFloat(160 + ((row * 83) % 380))
            let bar = NSBezierPath(roundedRect: NSRect(x: rect.minX + 26.0, y: ly, width: lw, height: 9.5), xRadius: 4, yRadius: 4)
            NSColor(calibratedRed: 0.34, green: 0.48, blue: 0.72, alpha: 0.32).setFill()
            bar.fill()
        }
    }

    private static func drawMenuBarMagnifierInset(
        in canvasSize: NSSize,
        workingStage: NSImage?,
        walkingStage: NSImage?,
        runningCount: Int
    ) {
        let cardRect = NSRect(x: canvasSize.width - 284.0, y: canvasSize.height - 208.0, width: 262.0, height: 156.0)

        let line = NSBezierPath()
        line.move(to: NSPoint(x: canvasSize.width - 177.0, y: cardRect.maxY))
        line.line(to: NSPoint(x: canvasSize.width - 177.0, y: canvasSize.height - 28.0))
        NSColor(calibratedRed: 0.44, green: 0.85, blue: 1.0, alpha: 0.85).setStroke()
        line.lineWidth = 2.0
        line.stroke()

        let path = NSBezierPath(roundedRect: cardRect, xRadius: 12, yRadius: 12)
        NSColor(calibratedRed: 0.11, green: 0.12, blue: 0.20, alpha: 0.96).setFill()
        path.fill()
        NSColor(calibratedRed: 0.44, green: 0.85, blue: 1.0, alpha: 0.78).setStroke()
        path.lineWidth = 1.5
        path.stroke()

        let headerAttrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 11.5, weight: .bold),
            .foregroundColor: NSColor(calibratedWhite: 0.96, alpha: 0.96)
        ]
        let subAttrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 10.5, weight: .medium),
            .foregroundColor: NSColor(calibratedWhite: 0.78, alpha: 0.95)
        ]

        ("🔍 メニューバー拡大 (2.5x)" as NSString).draw(
            at: NSPoint(x: cardRect.minX + 14.0, y: cardRect.maxY - 26.0),
            withAttributes: headerAttrs
        )

        NSGraphicsContext.current?.imageInterpolation = .none
        if let wImg = workingStage {
            let r1 = NSRect(x: cardRect.minX + 16.0, y: cardRect.minY + 66.0, width: 105.0, height: 55.0)
            NSColor(calibratedWhite: 1.0, alpha: 0.07).setFill()
            NSBezierPath(roundedRect: r1, xRadius: 8, yRadius: 8).fill()
            wImg.draw(in: NSRect(x: r1.minX + 4, y: r1.minY, width: 96, height: 50))
            ("作業中 (\(runningCount)件)" as NSString).draw(at: NSPoint(x: r1.minX + 18, y: r1.minY - 18), withAttributes: subAttrs)
        }
        if let walkImg = walkingStage {
            let r2 = NSRect(x: cardRect.minX + 138.0, y: cardRect.minY + 66.0, width: 105.0, height: 55.0)
            NSColor(calibratedWhite: 1.0, alpha: 0.07).setFill()
            NSBezierPath(roundedRect: r2, xRadius: 8, yRadius: 8).fill()
            walkImg.draw(in: NSRect(x: r2.minX + 4, y: r2.minY, width: 96, height: 50))
            ("お散歩中" as NSString).draw(at: NSPoint(x: r2.minX + 26, y: r2.minY - 18), withAttributes: subAttrs)
        }

        ("デスクトップが見えると広いお部屋へ自動復帰" as NSString).draw(
            at: NSPoint(x: cardRect.minX + 16.0, y: cardRect.minY + 14.0),
            withAttributes: subAttrs
        )
    }

    private static func buildLiveWorkingSpeech(from snapshot: ConductorSnapshot) -> PetSpeechMessage {
        if let first = snapshot.runningTasks.first {
            return PetSpeechMessage(
                text: "実行中 \(snapshot.runningTasks.count)件 💻\n\(first.displayTag) \(first.shortTitle(maxLength: 17))",
                tone: .working
            )
        }
        return PetSpeechMessage(text: "デスクで作業中 💻\nConductorを見守り中✨", tone: .working)
    }

    private static func makeHourDate(hour: Int) -> Date {
        var comps = Calendar.current.dateComponents([.year, .month, .day], from: Date())
        comps.hour = hour
        comps.minute = 15
        return Calendar.current.date(from: comps) ?? Date()
    }

    private static func snapshotView(_ view: NSView) throws -> NSImage {
        let bounds = view.bounds
        guard let rep = view.bitmapImageRepForCachingDisplay(in: bounds) else {
            throw NSError(domain: "LiveScreenshotExporter", code: 2, userInfo: [
                NSLocalizedDescriptionKey: "Failed to allocate bitmapImageRepForCachingDisplay"
            ])
        }
        view.cacheDisplay(in: bounds, to: rep)
        let img = NSImage(size: bounds.size)
        img.addRepresentation(rep)
        return img
    }

    private static func writePNG(_ image: NSImage, to url: URL) throws {
        guard let tiff = image.tiffRepresentation,
              let rep = NSBitmapImageRep(data: tiff),
              let png = rep.representation(using: .png, properties: [:]) else {
            throw NSError(domain: "LiveScreenshotExporter", code: 3, userInfo: [
                NSLocalizedDescriptionKey: "Failed to encode PNG"
            ])
        }
        try png.write(to: url, options: .atomic)
    }

    private static func pumpRunLoop(seconds: TimeInterval) {
        let deadline = Date().addingTimeInterval(seconds)
        while Date() < deadline {
            RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.02))
        }
    }
}
