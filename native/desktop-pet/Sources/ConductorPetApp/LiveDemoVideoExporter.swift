import AppKit
import AVFoundation
import ConductorPetCore
import CoreVideo
import Foundation

@MainActor
public enum LiveDemoVideoExporter {
    public static func captureDemoVideo(controller: PetController, outputURL: URL) throws {
        let dir = outputURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let tempOutputURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("conductor_pet_video_\(UUID().uuidString).mp4")
        defer { try? FileManager.default.removeItem(at: tempOutputURL) }

        let originalRoomConfig = controller.roomConfig
        let originalMode = controller.displayMode

        controller.stop()

        let realSnapshot = controller.stateReader.readSnapshot(forceReload: true)
        controller.applySnapshot(realSnapshot, isInitialLoad: true)

        // Full-screen desktop stage dimensions (even multiples of 16 at 2x scale -> 1920x1216 H.264 yuv420p)
        let stageWidth: CGFloat = 960.0
        let stageHeight: CGFloat = 608.0
        let stageSize = NSSize(width: stageWidth, height: stageHeight)
        let menuH: CGFloat = 28.0
        let dockClearance: CGFloat = 38.0
        let fullFrame = NSRect(origin: .zero, size: stageSize)
        let visibleFrame = NSRect(
            x: 0,
            y: dockClearance,
            width: stageWidth,
            height: stageHeight - menuH - dockClearance
        )

        controller.screenGeometryOverride = (frame: fullFrame, visibleFrame: visibleFrame)
        controller.setPetScale(.medium)
        controller.setShowRoomBackground(true)
        controller.setDisplayMode(.fullWallpaperRoom)
        controller.reconfigureWindowGeometryForActiveMode()
        controller.applyMenuBarPlacement(shouldStayInMenuBar: false, reason: .none)

        let cozyDefaultConfig = RoomConfig.defaultRoom()
        let cyberPrompt = "夜のサイバーパンクな書斎、デュアルモニターと猫を追加"
        let cyberConfig = RoomPromptParser.apply(prompt: cyberPrompt, to: cozyDefaultConfig).config
        let washitsuPrompt = "和風の畳とこたつの部屋、猫を追加"
        let washitsuConfig = RoomPromptParser.apply(prompt: washitsuPrompt, to: cozyDefaultConfig).config

        let workingMessage = buildDemoWorkingMessage(from: realSnapshot)

        let petView = controller.canvasView!
        let layout = petView.viewportLayout

        let backingScale = 2
        let pixelWidth = Int(stageWidth) * backingScale
        let pixelHeight = Int(stageHeight) * backingScale

        let fps: Int32 = 30
        let durationSeconds: Double = 9.2
        let totalFrames = Int(round(durationSeconds * Double(fps)))

        let writer = try AVAssetWriter(outputURL: tempOutputURL, fileType: .mp4)
        writer.shouldOptimizeForNetworkUse = true

        let videoSettings: [String: Any] = [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: pixelWidth,
            AVVideoHeightKey: pixelHeight,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: 4_200_000,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
                AVVideoMaxKeyFrameIntervalKey: Int(fps)
            ]
        ]

        let writerInput = AVAssetWriterInput(mediaType: .video, outputSettings: videoSettings)
        writerInput.expectsMediaDataInRealTime = false

        let sourcePixelBufferAttributes: [String: Any] = [
            kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_32ARGB),
            kCVPixelBufferWidthKey as String: pixelWidth,
            kCVPixelBufferHeightKey as String: pixelHeight,
            kCVPixelBufferCGImageCompatibilityKey as String: true,
            kCVPixelBufferCGBitmapContextCompatibilityKey as String: true
        ]

        let adaptor = AVAssetWriterInputPixelBufferAdaptor(
            assetWriterInput: writerInput,
            sourcePixelBufferAttributes: sourcePixelBufferAttributes
        )

        guard writer.canAdd(writerInput) else {
            throw NSError(domain: "LiveDemoVideoExporter", code: 2, userInfo: [
                NSLocalizedDescriptionKey: "Cannot add AVAssetWriterInput"
            ])
        }
        writer.add(writerInput)

        guard writer.startWriting() else {
            throw writer.error ?? NSError(domain: "LiveDemoVideoExporter", code: 3, userInfo: [
                NSLocalizedDescriptionKey: "AVAssetWriter failed to start writing"
            ])
        }
        writer.startSession(atSourceTime: .zero)

        let dayDate = makeHourDate(hour: 13)
        let nightDate = makeHourDate(hour: 23)
        let sunsetDate = makeHourDate(hour: 17)

        for frameIdx in 0..<totalFrames {
            while !writerInput.isReadyForMoreMediaData {
                Thread.sleep(forTimeInterval: 0.004)
            }

            let t = Double(frameIdx) / Double(fps)
            let frameCG = try autoreleasepool { () -> CGImage in
                let st = evaluateChoreography(
                    t: t,
                    layout: layout,
                    cozyConfig: cozyDefaultConfig,
                    cyberConfig: cyberConfig,
                    cyberPrompt: cyberPrompt,
                    washitsuConfig: washitsuConfig,
                    washitsuPrompt: washitsuPrompt,
                    workingMessage: workingMessage,
                    dayDate: dayDate,
                    nightDate: nightDate,
                    sunsetDate: sunsetDate
                )

                petView.roomConfig = st.roomConfig
                petView.roomDateOverride = st.roomDate
                petView.roomAmbientTick = Int(floor(t / 0.25)) % 8
                petView.isEvacuatedToMenuBar = st.inMenuBar
                petView.characterRoomX = st.characterRoomX
                petView.facingRight = st.facingRight
                petView.animationState = st.animation
                petView.frameIndex = st.spriteFrame
                petView.speechMessage = st.speech
                petView.bubbleAlpha = st.bubbleAlpha
                petView.needsDisplay = true
                petView.displayIfNeeded()

                let fullRoomSnapshot = try snapshotView(petView)

                let menuBarImg: NSImage?
                if st.inMenuBar {
                    menuBarImg = SpriteBank.shared.renderMenuBarStageImage(
                        state: st.menuBarAnim,
                        frameIndex: st.spriteFrame,
                        facingRight: st.menuBarFacingRight,
                        horizontalFraction: st.menuBarFraction
                    )
                } else {
                    menuBarImg = SpriteBank.shared.menuBarImage
                }

                return try renderFullDesktopVideoFrame(
                    stageSize: stageSize,
                    backingScale: backingScale,
                    fullRoomImage: fullRoomSnapshot,
                    inMenuBar: st.inMenuBar,
                    menuBarImage: menuBarImg,
                    runningCount: max(1, realSnapshot.runningTasks.count),
                    promptBannerText: st.promptBannerText,
                    promptBannerAlpha: st.promptBannerAlpha,
                    foregroundWindowProgress: st.foregroundWindowProgress
                )
            }

            let pixelBuffer = try makePixelBuffer(
                from: frameCG,
                adaptor: adaptor,
                width: pixelWidth,
                height: pixelHeight
            )
            let presentationTime = CMTime(value: CMTimeValue(frameIdx), timescale: fps)
            guard adaptor.append(pixelBuffer, withPresentationTime: presentationTime) else {
                throw writer.error ?? NSError(domain: "LiveDemoVideoExporter", code: 4, userInfo: [
                    NSLocalizedDescriptionKey: "Failed to append frame \(frameIdx)"
                ])
            }
        }

        writerInput.markAsFinished()

        let finishSemaphore = DispatchSemaphore(value: 0)
        writer.finishWriting {
            finishSemaphore.signal()
        }
        let finishDeadline = Date().addingTimeInterval(15.0)
        while finishSemaphore.wait(timeout: .now()) == .timedOut && Date() < finishDeadline {
            RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.02))
        }

        controller.screenGeometryOverride = nil
        petView.roomDateOverride = nil
        controller.updateRoomConfig(originalRoomConfig)
        controller.setDisplayMode(originalMode)

        if writer.status != .completed {
            throw writer.error ?? NSError(domain: "LiveDemoVideoExporter", code: 5, userInfo: [
                NSLocalizedDescriptionKey: "AVAssetWriter finished with status \(writer.status.rawValue)"
            ])
        }

        if FileManager.default.fileExists(atPath: outputURL.path) {
            try FileManager.default.removeItem(at: outputURL)
        }
        try FileManager.default.moveItem(at: tempOutputURL, to: outputURL)
    }

    // MARK: - Pinch, Drag, Gravity Fall & Safe Landing Demo Video (Driven by Real PetDragPhysicsEngine)

    public static func capturePinchDragDropDemoVideo(controller: PetController, outputURL: URL) throws {
        let dir = outputURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let tempOutputURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("conductor_pet_pickup_video_\(UUID().uuidString).mp4")
        defer { try? FileManager.default.removeItem(at: tempOutputURL) }

        let originalRoomConfig = controller.roomConfig
        let originalMode = controller.displayMode
        controller.stop()

        let realSnapshot = controller.stateReader.readSnapshot(forceReload: true)
        controller.applySnapshot(realSnapshot, isInitialLoad: true)

        let stageWidth: CGFloat = 960.0
        let stageHeight: CGFloat = 608.0
        let stageSize = NSSize(width: stageWidth, height: stageHeight)
        let menuH: CGFloat = 28.0
        let dockClearance: CGFloat = 38.0
        let fullFrame = NSRect(origin: .zero, size: stageSize)
        let visibleFrame = NSRect(
            x: 0,
            y: dockClearance,
            width: stageWidth,
            height: stageHeight - menuH - dockClearance
        )

        controller.screenGeometryOverride = (frame: fullFrame, visibleFrame: visibleFrame)
        controller.setPetScale(.medium)
        controller.setShowRoomBackground(true)
        controller.setDisplayMode(.fullWallpaperRoom)
        controller.reconfigureWindowGeometryForActiveMode()
        controller.applyMenuBarPlacement(shouldStayInMenuBar: false, reason: .none)

        var cozyCatRoom = RoomConfig.defaultRoom()
        cozyCatRoom.furniture.hasCat = true
        controller.updateRoomConfig(cozyCatRoom)

        let petView = controller.canvasView!
        let layout = petView.viewportLayout
        let px = layout.pixelSize
        let dayDate = makeHourDate(hour: 13)

        let backingScale = 2
        let pixelWidth = Int(stageWidth) * backingScale
        let pixelHeight = Int(stageHeight) * backingScale
        let fps: Int32 = 30
        let dt = 1.0 / Double(fps)
        let durationSeconds: Double = 8.4
        let totalFrames = Int(round(durationSeconds * Double(fps)))

        let writer = try AVAssetWriter(outputURL: tempOutputURL, fileType: .mp4)
        writer.shouldOptimizeForNetworkUse = true

        let videoSettings: [String: Any] = [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: pixelWidth,
            AVVideoHeightKey: pixelHeight,
            AVVideoCompressionPropertiesKey: [
                AVVideoAverageBitRateKey: 4_200_000,
                AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel,
                AVVideoMaxKeyFrameIntervalKey: Int(fps)
            ]
        ]

        let writerInput = AVAssetWriterInput(mediaType: .video, outputSettings: videoSettings)
        writerInput.expectsMediaDataInRealTime = false

        let sourcePixelBufferAttributes: [String: Any] = [
            kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_32ARGB),
            kCVPixelBufferWidthKey as String: pixelWidth,
            kCVPixelBufferHeightKey as String: pixelHeight,
            kCVPixelBufferCGImageCompatibilityKey as String: true,
            kCVPixelBufferCGBitmapContextCompatibilityKey as String: true
        ]

        let adaptor = AVAssetWriterInputPixelBufferAdaptor(
            assetWriterInput: writerInput,
            sourcePixelBufferAttributes: sourcePixelBufferAttributes
        )
        guard writer.canAdd(writerInput) else {
            throw NSError(domain: "LiveDemoVideoExporter", code: 20, userInfo: [
                NSLocalizedDescriptionKey: "Cannot add AVAssetWriterInput for pickup demo"
            ])
        }
        writer.add(writerInput)
        guard writer.startWriting() else {
            throw writer.error ?? NSError(domain: "LiveDemoVideoExporter", code: 21, userInfo: nil)
        }
        writer.startSession(atSourceTime: .zero)

        // Drive genuine PetDragPhysicsEngine step-by-step
        var engine = PetDragPhysicsEngine(initialRoomX: layout.deskSpotX, initialFootY: layout.characterFootY)
        var facingRight = false
        var didGrab1 = false
        var didRelease1 = false
        var didGrab2 = false
        var didRelease2 = false
        var activeReactionSpeech: PetSpeechMessage? = buildDemoWorkingMessage(from: realSnapshot)
        var bannerText: String? = nil
        var bannerAlpha: CGFloat = 0.0

        for frameIdx in 0..<totalFrames {
            while !writerInput.isReadyForMoreMediaData {
                Thread.sleep(forTimeInterval: 0.004)
            }

            let t = Double(frameIdx) / Double(fps)
            let frameCG = try autoreleasepool { () -> CGImage in
                var cursorOverlay: (point: NSPoint, isPinching: Bool)? = nil

                // Phase 1 (0.0 .. 0.85s): Working at right PC desk while cursor approaches her
                if t < 0.85 {
                    let u = CGFloat(easeInOutSine(t / 0.85))
                    petView.characterRoomX = engine.roomX
                    petView.characterFootY = engine.footY
                    let targetPt = NSPoint(x: petView.spriteDrawRect.midX + 2.0, y: petView.spriteDrawRect.midY + 6.0)
                    let startPt = NSPoint(x: targetPt.x + 95.0, y: targetPt.y - 35.0)
                    cursorOverlay = (
                        point: NSPoint(x: lerp(startPt.x, targetPt.x, u), y: lerp(startPt.y, targetPt.y, u)),
                        isPinching: false
                    )
                    bannerText = "✨ 女の子をマウスでつまみ上げ → ドラッグで移動 → 重力でふわっと着地"
                    bannerAlpha = smoothEnvelope(t: t, fadeInStart: 0.05, fadeInEnd: 0.25, fadeOutStart: 7.95, fadeOutEnd: 8.30)
                }
                // Phase 2 (0.85 .. 2.35s): Pinch up off desk -> carry leftward with arc & sway above Sofa!
                else if t < 2.35 {
                    if !didGrab1 {
                        didGrab1 = true
                        engine.beginPickUp(atRoomX: engine.roomX, footY: engine.footY, layout: layout)
                        activeReactionSpeech = PetSpeechMessage(text: "ひゃあっ！？ つままれた〜っ💦", tone: .notify)
                    }
                    let u = clamp01((t - 0.85) / 1.50)
                    let smoothU = CGFloat(easeInOutSine(u))
                    let deltaGridX = (layout.loungeSpotX - layout.deskSpotX) * smoothU
                    let liftGridY = 34.0 * CGFloat(sin(u * .pi * 0.72)) + 36.0 * smoothU
                    let prevX = engine.roomX
                    engine.updateDrag(
                        screenDelta: CGSize(width: deltaGridX * px, height: liftGridY * px),
                        layout: layout
                    )
                    if abs(engine.roomX - prevX) > 0.1 {
                        facingRight = (engine.roomX > prevX)
                    }
                    _ = engine.step(dt: dt, layout: layout, config: cozyCatRoom)

                    petView.characterRoomX = engine.roomX
                    petView.characterFootY = engine.footY
                    petView.dragSwayOffsetX = engine.swayOffsetX
                    petView.dragBobOffsetY = engine.bobOffsetY
                    let pinchPt = NSPoint(x: petView.spriteDrawRect.midX + 2.0, y: petView.spriteDrawRect.midY + 6.0)
                    cursorOverlay = (point: pinchPt, isPinching: true)
                    bannerAlpha = 1.0
                }
                // Phase 3 (2.35 .. 3.95s): Release above Sofa -> floaty gravity fall -> land right on Sofa cushion!
                else if t < 3.95 {
                    if !didRelease1 {
                        didRelease1 = true
                        _ = engine.releasePickUp(layout: layout, config: cozyCatRoom)
                        activeReactionSpeech = PetSpeechMessage(text: "ふわぁ〜っ…🍃", tone: .calm)
                    }
                    let ev = engine.step(dt: dt, layout: layout, config: cozyCatRoom)
                    if case .didTouchDown(let surface) = ev {
                        activeReactionSpeech = PetSpeechMessage(
                            text: surface == .sofa ? "ぽふんっ♪ ソファの上に着地✨" : "すとんっ♪ 着地✨",
                            tone: .calm
                        )
                    }
                    let cursorMoveU = CGFloat(easeInOutSine(clamp01((t - 2.35) / 0.55)))
                    petView.characterRoomX = engine.roomX
                    petView.characterFootY = engine.footY
                    let hoverPt = NSPoint(
                        x: petView.spriteDrawRect.maxX + 34.0 * cursorMoveU,
                        y: petView.spriteDrawRect.midY - 8.0 * cursorMoveU
                    )
                    cursorOverlay = (point: hoverPt, isPinching: false)
                    bannerAlpha = 1.0
                }
                // Phase 4 (3.95 .. 5.55s): Pinch again from Sofa -> carry leftward with brisk sway above Rug & Cat!
                else if t < 5.55 {
                    if !didGrab2 {
                        didGrab2 = true
                        engine.beginPickUp(atRoomX: engine.roomX, footY: engine.footY, layout: layout)
                        activeReactionSpeech = PetSpeechMessage(text: "きゃっ！ ぶら〜ん…ジタバタ🐾", tone: .notify)
                    }
                    let u = clamp01((t - 3.95) / 1.60)
                    // Slight playful zig-zag sway while carrying her left toward window/rug
                    let smoothU = CGFloat(easeInOutSine(u))
                    let wiggleX = CGFloat(sin(u * .pi * 2.0)) * 9.0 * CGFloat(1.0 - u)
                    let targetGridX = layout.windowSpotX - 6.0
                    let deltaGridX = (targetGridX - layout.loungeSpotX) * smoothU + wiggleX
                    let liftGridY = 36.0 * CGFloat(sin(min(1.0, u * 1.2) * .pi * 0.62))
                    let prevX = engine.roomX
                    engine.updateDrag(
                        screenDelta: CGSize(width: deltaGridX * px, height: liftGridY * px),
                        layout: layout
                    )
                    if abs(engine.roomX - prevX) > 0.1 {
                        facingRight = (engine.roomX > prevX)
                    }
                    _ = engine.step(dt: dt, layout: layout, config: cozyCatRoom)

                    petView.characterRoomX = engine.roomX
                    petView.characterFootY = engine.footY
                    petView.dragSwayOffsetX = engine.swayOffsetX
                    petView.dragBobOffsetY = engine.bobOffsetY
                    let pinchPt = NSPoint(x: petView.spriteDrawRect.midX + 2.0, y: petView.spriteDrawRect.midY + 6.0)
                    cursorOverlay = (point: pinchPt, isPinching: true)
                    bannerAlpha = 1.0
                }
                // Phase 5 (5.55 .. 8.40s): Release high in air -> floaty fall to Floor -> landing reaction -> autonomous walk!
                else {
                    if !didRelease2 {
                        didRelease2 = true
                        _ = engine.releasePickUp(layout: layout, config: cozyCatRoom)
                        activeReactionSpeech = PetSpeechMessage(text: "ふわぁ〜っ…🍃", tone: .calm)
                    }
                    let ev = engine.step(dt: dt, layout: layout, config: cozyCatRoom)
                    if case .didTouchDown = ev {
                        activeReactionSpeech = PetSpeechMessage(text: "すとんっ♪ ここに着地したよ✨", tone: .calm)
                    }

                    // After landing reaction + brief pause (t >= 7.10s), demonstrate autonomous walking resumption!
                    if t >= 7.10 && engine.phase == .autonomous {
                        facingRight = true
                        let nextX = min(layout.rugCatSpotX + 18.0, engine.roomX + 34.0 * CGFloat(dt))
                        engine.syncAutonomousPosition(roomX: nextX, footY: layout.characterFootY)
                        activeReactionSpeech = PetSpeechMessage(text: "とことこ…お散歩再開っ🐾✨", tone: .calm)
                    }
                    cursorOverlay = nil
                    bannerAlpha = smoothEnvelope(t: t, fadeInStart: 0.05, fadeInEnd: 0.25, fadeOutStart: 7.95, fadeOutEnd: 8.32)
                }

                let anim: PetAnimationState
                let frameCadence: Double
                switch engine.phase {
                case .pickedUp:
                    anim = .pickedUp
                    frameCadence = 0.11
                case .falling:
                    anim = .falling
                    frameCadence = 0.13
                case .landing(_, let rem):
                    anim = .landing
                    let elapsedLanding = max(0.0, PetDragPhysicsEngine.landingReactionDuration - rem)
                    frameCadence = -1.0 // explicit landing frame progression 0..3
                    petView.frameIndex = min(3, Int(floor(elapsedLanding / 0.19)))
                case .autonomous:
                    if t < 0.85 {
                        anim = .working
                        frameCadence = 0.18
                    } else if t >= 7.10 {
                        anim = .walk
                        frameCadence = 0.15
                    } else {
                        anim = .idle
                        frameCadence = 0.45
                    }
                }

                if frameCadence > 0 {
                    petView.frameIndex = Int(floor(t / frameCadence)) % 4
                }

                let projTarget = RoomLandingPlanner.resolveLandingTarget(
                    releaseX: engine.roomX,
                    releaseFootY: engine.footY,
                    layout: layout,
                    config: cozyCatRoom
                )

                petView.roomConfig = cozyCatRoom
                petView.roomDateOverride = dayDate
                petView.roomAmbientTick = Int(floor(t / 0.30)) % 8
                petView.isEvacuatedToMenuBar = false
                petView.characterRoomX = engine.roomX
                petView.characterFootY = engine.footY
                petView.dragSwayOffsetX = engine.swayOffsetX
                petView.dragBobOffsetY = engine.bobOffsetY
                petView.projectedLandingFootY = (projTarget.footY - engine.footY > 1.2) ? projTarget.footY : nil
                petView.facingRight = facingRight
                petView.animationState = anim
                petView.speechMessage = activeReactionSpeech
                petView.bubbleAlpha = activeReactionSpeech == nil ? 0.0 : 0.98
                petView.demoCursorOverlay = cursorOverlay
                petView.needsDisplay = true
                petView.displayIfNeeded()

                let fullRoomSnapshot = try snapshotView(petView)
                return try renderFullDesktopVideoFrame(
                    stageSize: stageSize,
                    backingScale: backingScale,
                    fullRoomImage: fullRoomSnapshot,
                    inMenuBar: false,
                    menuBarImage: SpriteBank.shared.menuBarImage,
                    runningCount: max(1, realSnapshot.runningTasks.count),
                    promptBannerText: bannerText,
                    promptBannerAlpha: bannerAlpha,
                    foregroundWindowProgress: 0.0
                )
            }

            let pixelBuffer = try makePixelBuffer(
                from: frameCG,
                adaptor: adaptor,
                width: pixelWidth,
                height: pixelHeight
            )
            let presentationTime = CMTime(value: CMTimeValue(frameIdx), timescale: fps)
            guard adaptor.append(pixelBuffer, withPresentationTime: presentationTime) else {
                throw writer.error ?? NSError(domain: "LiveDemoVideoExporter", code: 22, userInfo: nil)
            }
        }

        writerInput.markAsFinished()
        let finishSemaphore = DispatchSemaphore(value: 0)
        writer.finishWriting { finishSemaphore.signal() }
        let finishDeadline = Date().addingTimeInterval(15.0)
        while finishSemaphore.wait(timeout: .now()) == .timedOut && Date() < finishDeadline {
            RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.02))
        }

        petView.demoCursorOverlay = nil
        petView.roomDateOverride = nil
        controller.screenGeometryOverride = nil
        controller.updateRoomConfig(originalRoomConfig)
        controller.setDisplayMode(originalMode)

        if writer.status != .completed {
            throw writer.error ?? NSError(domain: "LiveDemoVideoExporter", code: 23, userInfo: nil)
        }
        if FileManager.default.fileExists(atPath: outputURL.path) {
            try FileManager.default.removeItem(at: outputURL)
        }
        try FileManager.default.moveItem(at: tempOutputURL, to: outputURL)
    }

    // MARK: - 9.2s Full Wallpaper Room Demo Choreography

    private struct FrameChoreography {
        let roomConfig: RoomConfig
        let roomDate: Date
        let characterRoomX: CGFloat
        let facingRight: Bool
        let animation: PetAnimationState
        let spriteFrame: Int
        let speech: PetSpeechMessage?
        let bubbleAlpha: CGFloat
        let inMenuBar: Bool
        let menuBarAnim: PetAnimationState
        let menuBarFraction: CGFloat
        let menuBarFacingRight: Bool
        let promptBannerText: String?
        let promptBannerAlpha: CGFloat
        let foregroundWindowProgress: CGFloat
    }

    private static func evaluateChoreography(
        t: Double,
        layout: RoomViewportLayout,
        cozyConfig: RoomConfig,
        cyberConfig: RoomConfig,
        cyberPrompt: String,
        washitsuConfig: RoomConfig,
        washitsuPrompt: String,
        workingMessage: PetSpeechMessage,
        dayDate: Date,
        nightDate: Date,
        sunsetDate: Date
    ) -> FrameChoreography {
        var roomCfg = cozyConfig
        var roomDate = dayDate
        var roomX: CGFloat = layout.deskSpotX
        var facingRight = false
        var anim: PetAnimationState = .working
        var spriteFrame = Int(floor(t / 0.15)) % 4
        var speech: PetSpeechMessage? = nil
        var bubbleAlpha: CGFloat = 0.0
        var inMenuBar = false
        var menuBarAnim: PetAnimationState = .walk
        var menuBarFrac: CGFloat = 0.5
        var menuBarRight = false
        var promptText: String? = nil
        var promptAlpha: CGFloat = 0.0
        var winProgress: CGFloat = 0.0

        if t < 1.80 {
            // Walk across the wide Full Wallpaper Room from window/bookshelf area toward right PC desk
            anim = .walk
            let u = CGFloat(easeInOutSine(t / 1.80))
            roomX = lerp(layout.bookshelfSpotX + 24.0, layout.deskSpotX, u)
            facingRight = true
            speech = PetSpeechMessage(text: "フル壁紙ルームでお散歩中🏠🐾\nデスクトップ全体が広いお部屋だよ♪", tone: .calm)
            bubbleAlpha = smoothEnvelope(t: t, fadeInStart: 0.05, fadeInEnd: 0.25, fadeOutStart: 1.60, fadeOutEnd: 1.78)
        } else if t < 2.85 {
            // Working at PC desk in default sunny Full Wallpaper Room
            anim = .working
            roomX = layout.deskSpotX
            facingRight = false
            speech = workingMessage
            bubbleAlpha = smoothEnvelope(t: t, fadeInStart: 1.82, fadeInEnd: 2.00, fadeOutStart: 2.68, fadeOutEnd: 2.83)
        } else if t < 4.55 {
            // Prompt 1: Entire desktop transforms into Cyberpunk Night Study + Dual Monitors + Black Cat
            roomCfg = cyberConfig
            roomDate = nightDate
            anim = .working
            roomX = layout.deskSpotX
            speech = PetSpeechMessage(text: "壁紙まるごと模様替えっ✨\n夜のサイバーパンク書斎＆黒猫♪", tone: .working)
            bubbleAlpha = smoothEnvelope(t: t, fadeInStart: 2.88, fadeInEnd: 3.06, fadeOutStart: 4.35, fadeOutEnd: 4.52)
            promptText = "🎨 プロンプト: 「\(cyberPrompt)」"
            promptAlpha = smoothEnvelope(t: t, fadeInStart: 2.85, fadeInEnd: 3.02, fadeOutStart: 4.32, fadeOutEnd: 4.52)
        } else if t < 5.95 {
            // Prompt 2: Entire desktop transforms into Washitsu Tatami + Kotatsu + Calico Cat, walking to Kotatsu
            roomCfg = washitsuConfig
            roomDate = sunsetDate
            let walkU = CGFloat(clamp01((t - 4.55) / 0.85))
            roomX = lerp(layout.deskSpotX, layout.loungeSpotX, CGFloat(easeInOutSine(Double(walkU))))
            if walkU < 0.98 {
                anim = .walk
                facingRight = false
            } else {
                anim = .idle
                spriteFrame = 0
                facingRight = false
            }
            speech = PetSpeechMessage(text: "和モダンな畳＆こたつ壁紙に変身🍵\n三毛猫ちゃんとくつろぎタイム♪", tone: .calm)
            bubbleAlpha = smoothEnvelope(t: t, fadeInStart: 4.58, fadeInEnd: 4.76, fadeOutStart: 5.74, fadeOutEnd: 5.92)
            promptText = "🎨 プロンプト: 「\(washitsuPrompt)」"
            promptAlpha = smoothEnvelope(t: t, fadeInStart: 4.55, fadeInEnd: 4.72, fadeOutStart: 5.74, fadeOutEnd: 5.92)
        } else if t < 7.95 {
            // Foreground window covers desktop -> Girl moves up into the macOS Menu Bar!
            roomCfg = washitsuConfig
            roomDate = sunsetDate
            let enterU = clamp01((t - 5.95) / 0.28)
            let exitU = clamp01((t - 7.70) / 0.25)
            winProgress = CGFloat(easeOutCubic(enterU) * (1.0 - easeInOutSine(exitU)))
            inMenuBar = (t >= 6.14 && t < 7.82)

            if t < 7.10 {
                menuBarAnim = .walk
                let cycle = (t - 6.14) / 0.96
                if cycle < 0.55 {
                    menuBarFrac = lerp(0.88, 0.14, CGFloat(cycle / 0.55))
                    menuBarRight = false
                } else {
                    menuBarFrac = lerp(0.14, 0.62, CGFloat((cycle - 0.55) / 0.45))
                    menuBarRight = true
                }
            } else {
                menuBarAnim = .working
                menuBarFrac = 0.5
                menuBarRight = false
            }
        } else {
            // Desktop visible again -> Girl returns to her wide Full Wallpaper Room!
            roomCfg = washitsuConfig
            roomDate = sunsetDate
            anim = .notify
            roomX = layout.loungeSpotX
            speech = PetSpeechMessage(text: "ただいま〜♪ 🏠\n広い壁紙のお部屋に戻ったよ✨", tone: .notify)
            bubbleAlpha = smoothEnvelope(t: t, fadeInStart: 7.96, fadeInEnd: 8.14, fadeOutStart: 9.05, fadeOutEnd: 9.25)
        }

        return FrameChoreography(
            roomConfig: roomCfg,
            roomDate: roomDate,
            characterRoomX: roomX,
            facingRight: facingRight,
            animation: anim,
            spriteFrame: spriteFrame,
            speech: speech,
            bubbleAlpha: bubbleAlpha,
            inMenuBar: inMenuBar,
            menuBarAnim: menuBarAnim,
            menuBarFraction: menuBarFrac,
            menuBarFacingRight: menuBarRight,
            promptBannerText: promptText,
            promptBannerAlpha: promptAlpha,
            foregroundWindowProgress: winProgress
        )
    }

    // MARK: - Full Desktop Frame Compositor

    private static func renderFullDesktopVideoFrame(
        stageSize: NSSize,
        backingScale: Int,
        fullRoomImage: NSImage,
        inMenuBar: Bool,
        menuBarImage: NSImage?,
        runningCount: Int,
        promptBannerText: String?,
        promptBannerAlpha: CGFloat,
        foregroundWindowProgress: CGFloat
    ) throws -> CGImage {
        let pxW = Int(stageSize.width) * backingScale
        let pxH = Int(stageSize.height) * backingScale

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
            throw NSError(domain: "LiveDemoVideoExporter", code: 6, userInfo: [
                NSLocalizedDescriptionKey: "Failed to create frame bitmap rep"
            ])
        }
        rep.size = stageSize

        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }

        guard let nsCtx = NSGraphicsContext(bitmapImageRep: rep) else {
            throw NSError(domain: "LiveDemoVideoExporter", code: 7, userInfo: [
                NSLocalizedDescriptionKey: "Failed to create NSGraphicsContext"
            ])
        }
        NSGraphicsContext.current = nsCtx
        nsCtx.imageInterpolation = .none

        // 1. Full Wallpaper Room covers 100% of the desktop screen
        fullRoomImage.draw(in: NSRect(origin: .zero, size: stageSize))

        // 2. Finder desktop icons floating above the wallpaper layer
        drawDesktopIcons(in: stageSize)

        // 3. Bottom macOS Dock shelf
        let dockW: CGFloat = 460.0
        let dockRect = NSRect(x: floor((stageSize.width - dockW) * 0.5), y: 7.0, width: dockW, height: 26.0)
        let dockPath = NSBezierPath(roundedRect: dockRect, xRadius: 9, yRadius: 9)
        NSColor(calibratedRed: 0.12, green: 0.13, blue: 0.20, alpha: 0.42).setFill()
        dockPath.fill()
        NSColor(calibratedWhite: 1.0, alpha: 0.28).setStroke()
        dockPath.stroke()

        // 4. Prompt input toast banner
        if let pText = promptBannerText, promptBannerAlpha > 0.01 {
            drawPromptToast(text: pText, alpha: promptBannerAlpha, in: stageSize)
        }

        // 5. Sliding Foreground Work Window + 2.5x Menu Bar Zoom Loupe
        if foregroundWindowProgress > 0.01 {
            let slideY = lerp(-440.0, 56.0, foregroundWindowProgress)
            let winRect = NSRect(x: 36.0, y: slideY, width: 664.0, height: 486.0)
            drawForegroundAppWindow(rect: winRect, alpha: min(1.0, foregroundWindowProgress * 1.3))

            if inMenuBar, let mImg = menuBarImage {
                drawLiveMenuBarLoupe(in: stageSize, stageImage: mImg, alpha: foregroundWindowProgress)
            }
        }

        // 6. Top macOS Menu Bar
        let barH: CGFloat = 28.0
        let barRect = NSRect(x: 0, y: stageSize.height - barH, width: stageSize.width, height: barH)
        NSColor(calibratedRed: 0.10, green: 0.11, blue: 0.18, alpha: 0.86).setFill()
        barRect.fill()

        let menuAttrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 12.0, weight: .semibold),
            .foregroundColor: NSColor(calibratedWhite: 0.96, alpha: 0.95)
        ]
        ("   Finder   ファイル   編集   表示   移動" as NSString).draw(
            at: NSPoint(x: 16.0, y: barRect.minY + 6.0),
            withAttributes: menuAttrs
        )
        ("01:15" as NSString).draw(
            at: NSPoint(x: stageSize.width - 54.0, y: barRect.minY + 6.0),
            withAttributes: menuAttrs
        )

        let statusRect = NSRect(
            x: stageSize.width - 144.0,
            y: barRect.minY + 2.0,
            width: inMenuBar ? 74.0 : 50.0,
            height: 24.0
        )
        if inMenuBar {
            let sPill = NSBezierPath(roundedRect: statusRect, xRadius: 6, yRadius: 6)
            NSColor(calibratedRed: 0.22, green: 0.62, blue: 0.92, alpha: 0.34).setFill()
            sPill.fill()
            NSColor(calibratedRed: 0.44, green: 0.86, blue: 1.0, alpha: 0.9).setStroke()
            sPill.lineWidth = 1.3
            sPill.stroke()
        }
        if let mImg = menuBarImage {
            nsCtx.imageInterpolation = .none
            let sz = inMenuBar ? NSSize(width: 42, height: 22) : NSSize(width: 18, height: 18)
            let iy = barRect.minY + (barH - sz.height) * 0.5
            mImg.draw(in: NSRect(x: statusRect.minX + 6.0, y: iy, width: sz.width, height: sz.height))
            ("\(runningCount)" as NSString).draw(
                at: NSPoint(x: statusRect.minX + 10.0 + sz.width, y: barRect.minY + 6.0),
                withAttributes: menuAttrs
            )
        }

        guard let outCG = rep.cgImage else {
            throw NSError(domain: "LiveDemoVideoExporter", code: 8, userInfo: [
                NSLocalizedDescriptionKey: "Failed to extract CGImage from frame rep"
            ])
        }
        return outCG
    }

    private static func drawDesktopIcons(in size: NSSize) {
        let items = [("Macintosh HD", true), ("Documents", false), ("Projects", false)]
        let shadow = NSShadow()
        shadow.shadowColor = NSColor(calibratedWhite: 0.0, alpha: 0.65)
        shadow.shadowBlurRadius = 3.0
        shadow.shadowOffset = NSSize(width: 0, height: -1)

        let labelAttrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 10.5, weight: .semibold),
            .foregroundColor: NSColor.white,
            .shadow: shadow
        ]

        for (i, entry) in items.enumerated() {
            let x: CGFloat = 24.0
            let y: CGFloat = size.height - 92.0 - CGFloat(i) * 78.0
            let iconRect = NSRect(x: x + 8.0, y: y, width: 42.0, height: 32.0)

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
                at: NSPoint(x: iconRect.midX - tSize.width * 0.5, y: y - 16.0),
                withAttributes: labelAttrs
            )
        }
    }

    private static func drawPromptToast(text: String, alpha: CGFloat, in stageSize: NSSize) {
        let attrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 13.5, weight: .bold),
            .foregroundColor: NSColor(calibratedWhite: 0.98, alpha: alpha)
        ]
        let tSize = (text as NSString).size(withAttributes: attrs)
        let w = ceil(tSize.width) + 34.0
        let h: CGFloat = 34.0
        let rect = NSRect(x: floor((stageSize.width - w) * 0.5), y: stageSize.height - 72.0, width: w, height: h)

        let path = NSBezierPath(roundedRect: rect, xRadius: 17, yRadius: 17)
        NSColor(calibratedRed: 0.11, green: 0.12, blue: 0.22, alpha: 0.88 * alpha).setFill()
        path.fill()
        NSColor(calibratedRed: 0.46, green: 0.78, blue: 1.0, alpha: 0.85 * alpha).setStroke()
        path.lineWidth = 1.5
        path.stroke()

        (text as NSString).draw(at: NSPoint(x: rect.minX + 17.0, y: rect.minY + 8.0), withAttributes: attrs)
    }

    private static func drawForegroundAppWindow(rect: NSRect, alpha: CGFloat) {
        let path = NSBezierPath(roundedRect: rect, xRadius: 11, yRadius: 11)
        NSColor(calibratedRed: 0.13, green: 0.14, blue: 0.20, alpha: 0.97 * alpha).setFill()
        path.fill()
        NSColor(calibratedWhite: 1.0, alpha: 0.18 * alpha).setStroke()
        path.stroke()

        let cols: [NSColor] = [.systemRed, .systemYellow, .systemGreen]
        for (i, col) in cols.enumerated() {
            col.withAlphaComponent(alpha).setFill()
            NSBezierPath(ovalIn: NSRect(x: rect.minX + 14 + CGFloat(i) * 18, y: rect.maxY - 22, width: 11, height: 11)).fill()
        }

        let attrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.monospacedSystemFont(ofSize: 11.5, weight: .semibold),
            .foregroundColor: NSColor(calibratedWhite: 0.86, alpha: alpha)
        ]
        ("Editor — 作業ウィンドウ表示中 → メニューバーへ自動移動" as NSString).draw(
            at: NSPoint(x: rect.minX + 78, y: rect.maxY - 23),
            withAttributes: attrs
        )

        for row in 0..<13 {
            let ly = rect.maxY - 56.0 - CGFloat(row) * 30.0
            let lw = CGFloat(150 + ((row * 79) % 340))
            NSColor(calibratedRed: 0.35, green: 0.50, blue: 0.76, alpha: 0.30 * alpha).setFill()
            NSBezierPath(roundedRect: NSRect(x: rect.minX + 24, y: ly, width: lw, height: 9.5), xRadius: 4, yRadius: 4).fill()
        }
    }

    private static func drawLiveMenuBarLoupe(in stageSize: NSSize, stageImage: NSImage, alpha: CGFloat) {
        let cardRect = NSRect(x: stageSize.width - 226.0, y: stageSize.height - 160.0, width: 204.0, height: 116.0)

        let line = NSBezierPath()
        line.move(to: NSPoint(x: stageSize.width - 110.0, y: cardRect.maxY))
        line.line(to: NSPoint(x: stageSize.width - 110.0, y: stageSize.height - 28.0))
        NSColor(calibratedRed: 0.44, green: 0.86, blue: 1.0, alpha: 0.85 * alpha).setStroke()
        line.lineWidth = 2.0
        line.stroke()

        let path = NSBezierPath(roundedRect: cardRect, xRadius: 12, yRadius: 12)
        NSColor(calibratedRed: 0.10, green: 0.11, blue: 0.19, alpha: 0.95 * alpha).setFill()
        path.fill()
        NSColor(calibratedRed: 0.44, green: 0.86, blue: 1.0, alpha: 0.85 * alpha).setStroke()
        path.lineWidth = 1.5
        path.stroke()

        let titleAttrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 11.0, weight: .bold),
            .foregroundColor: NSColor(calibratedWhite: 0.96, alpha: alpha)
        ]
        ("🔍 メニューバー上 (2.5x)" as NSString).draw(
            at: NSPoint(x: cardRect.minX + 14.0, y: cardRect.maxY - 24.0),
            withAttributes: titleAttrs
        )

        NSGraphicsContext.current?.imageInterpolation = .none
        stageImage.draw(
            in: NSRect(x: cardRect.midX - 52.0, y: cardRect.minY + 14.0, width: 105.0, height: 55.0),
            from: .zero,
            operation: .sourceOver,
            fraction: alpha
        )
    }

    // MARK: - Helpers

    private static func makePixelBuffer(
        from cgImage: CGImage,
        adaptor: AVAssetWriterInputPixelBufferAdaptor,
        width: Int,
        height: Int
    ) throws -> CVPixelBuffer {
        var optionalBuffer: CVPixelBuffer?
        if let pool = adaptor.pixelBufferPool {
            CVPixelBufferPoolCreatePixelBuffer(kCFAllocatorDefault, pool, &optionalBuffer)
        } else {
            let attrs: [CFString: Any] = [
                kCVPixelBufferCGImageCompatibilityKey: true,
                kCVPixelBufferCGBitmapContextCompatibilityKey: true
            ]
            CVPixelBufferCreate(
                kCFAllocatorDefault,
                width,
                height,
                kCVPixelFormatType_32ARGB,
                attrs as CFDictionary,
                &optionalBuffer
            )
        }

        guard let pixelBuffer = optionalBuffer else {
            throw NSError(domain: "LiveDemoVideoExporter", code: 9, userInfo: [
                NSLocalizedDescriptionKey: "Failed to allocate CVPixelBuffer"
            ])
        }

        CVPixelBufferLockBaseAddress(pixelBuffer, [])
        defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, []) }

        guard let baseAddress = CVPixelBufferGetBaseAddress(pixelBuffer) else {
            throw NSError(domain: "LiveDemoVideoExporter", code: 10, userInfo: [
                NSLocalizedDescriptionKey: "CVPixelBuffer base address unavailable"
            ])
        }

        let bytesPerRow = CVPixelBufferGetBytesPerRow(pixelBuffer)
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: baseAddress,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: bytesPerRow,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue
        ) else {
            throw NSError(domain: "LiveDemoVideoExporter", code: 11, userInfo: [
                NSLocalizedDescriptionKey: "Failed to create CGContext for CVPixelBuffer"
            ])
        }

        ctx.interpolationQuality = .high
        ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
        return pixelBuffer
    }

    private static func buildDemoWorkingMessage(from snapshot: ConductorSnapshot) -> PetSpeechMessage {
        if let first = snapshot.runningTasks.first {
            return PetSpeechMessage(
                text: "実行中 \(snapshot.runningTasks.count)件 💻\n\(first.displayTag) \(first.shortTitle(maxLength: 17))",
                tone: .working
            )
        }
        return PetSpeechMessage(
            text: "PCデスクで作業中 💻\nConductorタスクを実行中…",
            tone: .working
        )
    }

    private static func makeHourDate(hour: Int) -> Date {
        var comps = Calendar.current.dateComponents([.year, .month, .day], from: Date())
        comps.hour = hour
        comps.minute = 20
        return Calendar.current.date(from: comps) ?? Date()
    }

    private static func snapshotView(_ view: NSView) throws -> NSImage {
        let bounds = view.bounds
        guard let rep = view.bitmapImageRepForCachingDisplay(in: bounds) else {
            throw NSError(domain: "LiveDemoVideoExporter", code: 12, userInfo: [
                NSLocalizedDescriptionKey: "Failed to allocate bitmapImageRepForCachingDisplay"
            ])
        }
        view.cacheDisplay(in: bounds, to: rep)
        let img = NSImage(size: bounds.size)
        img.addRepresentation(rep)
        return img
    }

    private static func clamp01(_ x: Double) -> Double {
        max(0.0, min(1.0, x))
    }

    private static func lerp(_ a: CGFloat, _ b: CGFloat, _ t: CGFloat) -> CGFloat {
        a + (b - a) * t
    }

    private static func easeInOutSine(_ x: Double) -> Double {
        let c = clamp01(x)
        return -(cos(.pi * c) - 1.0) * 0.5
    }

    private static func easeOutCubic(_ x: Double) -> Double {
        let c = clamp01(x)
        return 1.0 - pow(1.0 - c, 3.0)
    }

    private static func smoothEnvelope(
        t: Double,
        fadeInStart: Double,
        fadeInEnd: Double,
        fadeOutStart: Double,
        fadeOutEnd: Double
    ) -> CGFloat {
        if t <= fadeInStart || t >= fadeOutEnd {
            return 0.0
        }
        if t < fadeInEnd {
            return CGFloat(easeOutCubic((t - fadeInStart) / max(0.001, fadeInEnd - fadeInStart)))
        }
        if t > fadeOutStart {
            return CGFloat(1.0 - easeInOutSine((t - fadeOutStart) / max(0.001, fadeOutEnd - fadeOutStart)))
        }
        return 1.0
    }
}
