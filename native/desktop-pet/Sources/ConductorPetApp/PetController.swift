import AppKit
import Combine
import ConductorPetCore
import SwiftUI

@MainActor
public final class PetController: NSObject, ObservableObject, NSPopoverDelegate {
    @Published public private(set) var snapshot: ConductorSnapshot = .empty()
    @Published public private(set) var currentAnimation: PetAnimationState = .idle
    @Published public private(set) var activeSpeech: PetSpeechMessage?
    @Published public private(set) var isPetVisible: Bool
    @Published public private(set) var walkEnabled: Bool
    private var walkSpeed: PetWalkSpeed = .normal
    private var idleMotion: PetIdleMotion = .default
    private var workingMotion: PetWorkingMotion = .default
    @Published public private(set) var joinAllSpaces: Bool
    @Published public private(set) var petScale: PetScale
    @Published public private(set) var displayMode: PetDisplayMode
    @Published public private(set) var showRoomBackground: Bool
    @Published public private(set) var roomConfig: RoomConfig
    @Published public private(set) var characterConfig: CharacterConfig
    @Published public private(set) var spriteRevision: UInt64 = 1
    @Published public private(set) var roomAmbientTick: Int = 0
    @Published public private(set) var autoEvacuateToMenuBar: Bool
    @Published public private(set) var manualStayInMenuBar: Bool = false
    @Published public private(set) var isInMenuBar: Bool = false
    @Published public private(set) var evacuationReason: MenuBarEvacuationReason = .none

    public let workspace: DesktopPetWorkspace
    public let stateReader: ConductorStateReader
    public let moodResolver: PetMoodResolver
    public let roomConfigStore: RoomConfigStore
    public let characterConfigStore: CharacterConfigStore
    public let preferencesStore: DesktopPetPreferencesStore
    public let evacuationEvaluator: MenuBarEvacuationEvaluator
    public let visibilityMonitor: DesktopVisibilityMonitor

    public private(set) var overlayWindow: PetOverlayWindow!
    public private(set) var canvasView: PetCanvasView!
    public private(set) var characterHitWindow: PetCharacterHitWindow?
    public private(set) var hitCaptureView: PetHitCaptureView?
    public private(set) var popover: NSPopover!
    public private(set) var statusItem: NSStatusItem?
    private var roomCustomizerController: RoomCustomizerWindowController?

    /// Optional screen geometry override used by deterministic screenshot & demo video exporters.
    public var screenGeometryOverride: (frame: NSRect, visibleFrame: NSRect)?

    private var animationTimer: Timer?
    private var currentAnimationTickInterval: TimeInterval = 0
    private var pollTimer: Timer?
    private var visibilityTimer: Timer?
    private var globalMouseMonitor: Any?
    private var localMouseMonitor: Any?
    private var screenChangeObserver: NSObjectProtocol?
    private var workspaceObservers: [NSObjectProtocol] = []
    private var windowOcclusionObserver: NSObjectProtocol?
    private var visibilityBurstGeneration: UInt64 = 0
    private var directoryWatcher: DesktopPetDirectoryWatcher?
    private var writesRuntimeStatusFile: Bool = false
    public private(set) var hotReloadCount: Int = 0
    public private(set) var lastHotReloadAtISO: String?
    public private(set) var lastReloadError: String?

    // Animation & movement state
    private var desiredDirectiveAnimation: PetAnimationState = .idle
    private var frameIndex: Int = 0
    private var frameElapsed: TimeInterval = 0
    private var idleMotionElapsed: TimeInterval = 0
    private var jumpHeight: CGFloat = 0
    private var ambientElapsed: TimeInterval = 0
    private var lastTickTime: Date = Date()
    private var facingRight: Bool = false
    private var walkVelocityX: CGFloat = -38.0

    // Room life 2D coordinates & pinch/drop physics (in active `viewportLayout` pixel grid space)
    public private(set) var dragPhysics: PetDragPhysicsEngine = PetDragPhysicsEngine()
    private var characterRoomX: CGFloat = 115.0
    private var characterFootY: CGFloat = 99.0
    private var targetRoomX: CGFloat = 115.0
    private var patrolSpotIndex: Int = 0
    private var nextRoomMoveAt: Date = Date().addingTimeInterval(3.5)
    private var pickupReactionIndex: Int = 0

    // Gravity fall state when `showRoomBackground == false` (window-level mascot drop to Dock floor)
    private var isWindowGravityFalling: Bool = false
    private var windowFallVelocityY: CGFloat = 0.0
    private var windowLandingTargetY: CGFloat = 0.0

    // Menu bar mini-stage strolling state
    private var menuBarWalkFraction: CGFloat = 0.5
    private var menuBarWalkDirection: CGFloat = -1.0
    private var lastMenuBarRenderBucket: Int = -1

    private var isWalkingPhase: Bool = true
    private var phaseSwitchTime: Date = Date().addingTimeInterval(9.0)
    private var strollBreakActive: Bool = false
    private var nextStrollTime: Date = Date().addingTimeInterval(20.0)
    private var strollEndTime: Date = .distantPast
    private var pauseWalkUntil: Date = .distantPast
    private var lastActivityOrInteractionAt: Date = Date()
    private var freshAlertUntil: Date = .distantPast

    // Speech bubble timing
    private var messageRotationIndex: Int = 0
    private var bubbleVisibleUntil: Date = Date().addingTimeInterval(7.0)
    private var nextBubbleShowAt: Date = Date().addingTimeInterval(13.0)
    private var transientReactionMessage: PetSpeechMessage?
    private var transientReactionUntil: Date = .distantPast

    private var isPopoverShown: Bool = false
    public var forcedAnimationOverride: PetAnimationState?
    public var forcedSpeechOverride: PetSpeechMessage?

    private enum DefaultsKey {
        static let isVisible = "ConductorPet.isVisible"
        static let walkEnabled = "ConductorPet.walkEnabled"
        static let joinAllSpaces = "ConductorPet.joinAllSpaces"
        static let scale = "ConductorPet.scale"
        static let displayMode = "ConductorPet.displayMode.v2"
        static let showRoomBackground = "ConductorPet.showRoomBackground"
        static let autoEvacuateToMenuBar = "ConductorPet.autoEvacuateToMenuBar"
        static let savedGadgetOriginX = "ConductorPet.savedOriginX"
        static let savedGadgetOriginY = "ConductorPet.savedOriginY"
    }

    public init(
        workspace: DesktopPetWorkspace = DesktopPetWorkspace(),
        stateReader: ConductorStateReader = ConductorStateReader(),
        moodResolver: PetMoodResolver = PetMoodResolver(sleepThresholdSeconds: 45.0),
        roomConfigStore: RoomConfigStore? = nil,
        characterConfigStore: CharacterConfigStore? = nil,
        preferencesStore: DesktopPetPreferencesStore? = nil,
        evacuationEvaluator: MenuBarEvacuationEvaluator = MenuBarEvacuationEvaluator(),
        visibilityMonitor: DesktopVisibilityMonitor? = nil
    ) {
        self.workspace = workspace
        try? workspace.bootstrapIfNeeded()

        let resolvedRoomStore = roomConfigStore ?? RoomConfigStore(configFileURL: workspace.roomConfigURL)
        let resolvedCharStore = characterConfigStore ?? CharacterConfigStore(configFileURL: workspace.characterConfigURL)
        let resolvedPrefsStore = preferencesStore ?? DesktopPetPreferencesStore(configFileURL: workspace.preferencesURL)

        self.stateReader = stateReader
        self.moodResolver = moodResolver
        self.roomConfigStore = resolvedRoomStore
        self.characterConfigStore = resolvedCharStore
        self.preferencesStore = resolvedPrefsStore
        self.evacuationEvaluator = evacuationEvaluator
        self.visibilityMonitor = visibilityMonitor ?? DesktopVisibilityMonitor()

        let defaults = UserDefaults.standard
        if let savedPrefs = resolvedPrefsStore.loadIfExists() {
            self.isPetVisible = savedPrefs.isPetVisible
            self.walkEnabled = savedPrefs.walkEnabled
            self.walkSpeed = savedPrefs.walkSpeed
            self.idleMotion = savedPrefs.idleMotion
            self.workingMotion = savedPrefs.workingMotion
            self.joinAllSpaces = savedPrefs.joinAllSpaces
            self.petScale = PetScale(rawValue: savedPrefs.scale) ?? .medium
            self.displayMode = savedPrefs.displayMode
            self.showRoomBackground = savedPrefs.showRoomBackground
            self.autoEvacuateToMenuBar = savedPrefs.autoEvacuateToMenuBar
            self.manualStayInMenuBar = savedPrefs.manualStayInMenuBar
        } else {
            self.isPetVisible = defaults.object(forKey: DefaultsKey.isVisible) as? Bool ?? true
            self.walkEnabled = defaults.object(forKey: DefaultsKey.walkEnabled) as? Bool ?? true
            self.joinAllSpaces = defaults.object(forKey: DefaultsKey.joinAllSpaces) as? Bool ?? true
            let rawScale = defaults.integer(forKey: DefaultsKey.scale)
            self.petScale = PetScale(rawValue: rawScale) ?? .medium
            // Default recommended display mode: Full Wallpaper Room (.fullWallpaperRoom)
            self.displayMode = PetDisplayMode.fromStoredString(defaults.string(forKey: DefaultsKey.displayMode))
            self.showRoomBackground = defaults.object(forKey: DefaultsKey.showRoomBackground) as? Bool ?? true
            self.autoEvacuateToMenuBar = defaults.object(forKey: DefaultsKey.autoEvacuateToMenuBar) as? Bool ?? true
        }
        self.roomConfig = resolvedRoomStore.loadOrDefault()
        let loadedChar = resolvedCharStore.loadOrDefault()
        self.characterConfig = loadedChar

        super.init()

        SpriteBank.shared.applyCharacterCustomization(config: loadedChar, workspace: workspace)
        self.spriteRevision = SpriteBank.shared.revision
    }

    public func start(setupMenuBar: Bool = true, enableDirectoryWatcher: Bool? = nil) {
        let shouldWatch = enableDirectoryWatcher ?? setupMenuBar
        self.writesRuntimeStatusFile = shouldWatch

        setupOverlayWindow()
        setupPopover()
        if setupMenuBar {
            setupStatusBarItem()
        }
        installMouseMonitors()
        installScreenChangeObserver()
        if setupMenuBar {
            installWorkspaceAndOcclusionObservers()
        }
        if shouldWatch {
            startDirectoryHotReloadWatcher()
        }

        let initial = stateReader.readSnapshot(forceReload: true)
        applySnapshot(initial, isInitialLoad: true)
        if setupMenuBar {
            checkDesktopVisibilityAndUpdatePlacement(immediateDisplay: true)
        }

        startTimers(enableVisibilityMonitor: setupMenuBar)
        if shouldWatch && !FileManager.default.fileExists(atPath: workspace.preferencesURL.path) {
            persistPreferencesAndSyncWatcher()
        }
        writeRuntimeStatusFile(running: true)
    }

    public func stop() {
        directoryWatcher?.stop()
        directoryWatcher = nil
        if writesRuntimeStatusFile {
            writeRuntimeStatusFile(running: false)
        }
        animationTimer?.invalidate()
        animationTimer = nil
        currentAnimationTickInterval = 0
        pollTimer?.invalidate()
        pollTimer = nil
        visibilityTimer?.invalidate()
        visibilityTimer = nil
        characterHitWindow?.orderOut(nil)
        if let globalMouseMonitor {
            NSEvent.removeMonitor(globalMouseMonitor)
            self.globalMouseMonitor = nil
        }
        if let localMouseMonitor {
            NSEvent.removeMonitor(localMouseMonitor)
            self.localMouseMonitor = nil
        }
        if let screenChangeObserver {
            NotificationCenter.default.removeObserver(screenChangeObserver)
            self.screenChangeObserver = nil
        }
        if let windowOcclusionObserver {
            NotificationCenter.default.removeObserver(windowOcclusionObserver)
            self.windowOcclusionObserver = nil
        }
        let wsCenter = NSWorkspace.shared.notificationCenter
        for obs in workspaceObservers {
            wsCenter.removeObserver(obs)
        }
        workspaceObservers.removeAll()
    }

    // MARK: - Viewport Layout & Window Setup

    public func computeActiveViewportLayout() -> RoomViewportLayout {
        if displayMode == .fullWallpaperRoom && showRoomBackground {
            let geom = currentScreenGeometry()
            return RoomViewportLayout.fullWallpaper(
                screenFrame: geom.frame,
                visibleFrame: geom.visibleFrame,
                scaleMultiplier: petScale.rawValue
            )
        } else {
            return RoomViewportLayout.gadget(scaleMultiplier: petScale.rawValue)
        }
    }

    private func currentScreenGeometry() -> (frame: NSRect, visibleFrame: NSRect) {
        if let override = screenGeometryOverride {
            return override
        }
        let screen = overlayWindow?.screen ?? NSScreen.main ?? NSScreen.screens.first
        let full = screen?.frame ?? NSRect(x: 0, y: 0, width: 1512, height: 982)
        let vis = screen?.visibleFrame ?? NSRect(x: 0, y: 54, width: 1512, height: 896)
        return (full, vis)
    }

    package func setupOverlayWindow() {
        let layout = computeActiveViewportLayout()
        characterRoomX = layout.loungeSpotX
        characterFootY = layout.characterFootY
        targetRoomX = layout.loungeSpotX
        dragPhysics = PetDragPhysicsEngine(initialRoomX: characterRoomX, initialFootY: characterFootY)

        let windowRect = targetWindowFrame(for: displayMode, layout: layout)
        let panel = PetOverlayWindow(
            contentRect: windowRect,
            displayMode: displayMode,
            joinAllSpaces: joinAllSpaces
        )
        let view = PetCanvasView(frame: NSRect(origin: .zero, size: windowRect.size))
        view.autoresizingMask = [.width, .height]
        view.petScale = petScale
        view.showRoom = showRoomBackground
        view.viewportLayout = layout
        view.workspace = workspace
        view.roomConfig = roomConfig
        view.spriteRevision = spriteRevision
        view.characterRoomX = characterRoomX
        view.characterFootY = characterFootY

        // Room background drag (moves the Gadget / Floating diorama window itself)
        view.onDragStarted = { [weak self] in
            guard let self else { return }
            self.closePopover()
            self.lastActivityOrInteractionAt = Date()
            if !self.isInMenuBar {
                self.showTransientReaction("わわっ♪ お部屋ごと移動中〜", tone: .calm, duration: 2.5)
            }
        }
        view.onDraggedToWindowOrigin = { [weak self] proposedOrigin in
            self?.moveOverlayWindow(to: proposedOrigin)
        }
        view.onDragEnded = { [weak self] in
            guard let self else { return }
            self.saveCurrentGadgetWindowOrigin()
            self.pauseWalkUntil = Date().addingTimeInterval(4.0)
            self.lastActivityOrInteractionAt = Date()
            if !self.isInMenuBar {
                self.showTransientReaction("よいしょっ✨ ここにお部屋を置くね", tone: .calm, duration: 3.2)
            }
        }

        // Character pinch-up & carry (Gadget / Floating girl drag)
        view.onCharacterPinchStarted = { [weak self] initialWinOrigin in
            self?.beginCharacterPinch(initialWindowOrigin: initialWinOrigin)
        }
        view.onCharacterPinchUpdated = { [weak self] delta, initialWinOrigin in
            self?.updateCharacterPinch(screenDelta: delta, initialWindowOrigin: initialWinOrigin)
        }
        view.onCharacterPinchEnded = { [weak self] in
            self?.endCharacterPinch()
        }

        view.onClicked = { [weak self] in
            self?.handleCharacterClick()
        }
        view.onCustomizeRoomRequested = { [weak self] in
            self?.openRoomCustomizer()
        }
        view.onRecallFromMenuBarRequested = { [weak self] in
            self?.returnToRoomManually()
        }
        view.contextMenuProvider = { [weak self] in
            self?.buildControlMenu()
        }

        panel.contentView = view
        self.overlayWindow = panel
        self.canvasView = view

        // Setup small transparent character hit window for `fullWallpaperRoom`
        let initialHitRect = NSRect(x: windowRect.midX - 48, y: windowRect.minY + 40, width: 96, height: 123)
        let hitPanel = PetCharacterHitWindow(contentRect: initialHitRect, joinAllSpaces: joinAllSpaces)
        let hitView = PetHitCaptureView(frame: NSRect(origin: .zero, size: initialHitRect.size))
        hitView.autoresizingMask = [.width, .height]
        hitView.onPinchDragStarted = { [weak self] in
            self?.beginCharacterPinch(initialWindowOrigin: nil)
        }
        hitView.onPinchDragUpdated = { [weak self] delta in
            self?.updateCharacterPinch(screenDelta: delta, initialWindowOrigin: nil)
        }
        hitView.onPinchDragEnded = { [weak self] in
            self?.endCharacterPinch()
        }
        hitView.onClicked = { [weak self] in
            self?.handleCharacterClick()
        }
        hitView.contextMenuProvider = { [weak self] in
            self?.buildControlMenu()
        }
        hitPanel.contentView = hitView
        self.characterHitWindow = hitPanel
        self.hitCaptureView = hitView

        if isPetVisible {
            panel.orderFrontRegardless()
            // Pre-render immediately into the layer-backed GPU surface so the room is cached from frame 0
            view.needsDisplay = true
            view.displayIfNeeded()
        }
        syncCharacterHitWindow()
        syncMouseClickThrough()
    }

    private func targetWindowFrame(for mode: PetDisplayMode, layout: RoomViewportLayout) -> NSRect {
        let geom = currentScreenGeometry()
        if mode == .fullWallpaperRoom && showRoomBackground {
            return geom.frame
        }

        let size = PetCanvasView.recommendedCanvasSize(
            for: petScale,
            showRoom: showRoomBackground,
            layout: layout
        )
        let defaults = UserDefaults.standard
        let origin: NSPoint
        if defaults.object(forKey: DefaultsKey.savedGadgetOriginX) != nil,
           defaults.object(forKey: DefaultsKey.savedGadgetOriginY) != nil {
            let sx = CGFloat(defaults.double(forKey: DefaultsKey.savedGadgetOriginX))
            let sy = CGFloat(defaults.double(forKey: DefaultsKey.savedGadgetOriginY))
            origin = clampedWindowOrigin(NSPoint(x: sx, y: sy), size: size)
        } else {
            origin = NSPoint(
                x: max(geom.visibleFrame.minX + 20, geom.visibleFrame.maxX - size.width - 28),
                y: geom.visibleFrame.minY + 14
            )
        }
        return NSRect(origin: origin, size: size)
    }

    public func reconfigureWindowGeometryForActiveMode() {
        guard let overlayWindow, let canvasView else { return }
        let oldLayout = canvasView.viewportLayout
        let oldSpan = max(1.0, oldLayout.walkMaxX - oldLayout.walkMinX)
        let relativeX = min(1.0, max(0.0, (characterRoomX - oldLayout.walkMinX) / oldSpan))

        let newLayout = computeActiveViewportLayout()
        let newSpan = max(1.0, newLayout.walkMaxX - newLayout.walkMinX)
        characterRoomX = round(newLayout.walkMinX + relativeX * newSpan)
        characterFootY = newLayout.characterFootY
        targetRoomX = characterRoomX
        isWindowGravityFalling = false
        windowFallVelocityY = 0.0
        dragPhysics.resetToFloor(roomX: characterRoomX, layout: newLayout)

        canvasView.petScale = petScale
        canvasView.showRoom = showRoomBackground
        canvasView.viewportLayout = newLayout
        canvasView.characterRoomX = characterRoomX
        canvasView.characterFootY = characterFootY
        canvasView.dragSwayOffsetX = 0.0
        canvasView.dragBobOffsetY = 0.0
        canvasView.projectedLandingFootY = nil

        let targetFrame = targetWindowFrame(for: displayMode, layout: newLayout)
        overlayWindow.applyDisplayMode(displayMode)
        overlayWindow.setFrame(targetFrame, display: true, animate: false)
        canvasView.needsDisplay = true
        syncCharacterHitWindow()
        syncMouseClickThrough()
    }

    private func installScreenChangeObserver() {
        screenChangeObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                self?.reconfigureWindowGeometryForActiveMode()
            }
        }
    }

    private func setupPopover() {
        let pop = NSPopover()
        pop.behavior = .transient
        pop.animates = true
        pop.delegate = self
        let hosting = NSHostingController(rootView: SummaryPopoverView(controller: self))
        pop.contentViewController = hosting
        pop.contentSize = NSSize(width: 364, height: 426)
        self.popover = pop
    }

    // MARK: - Character Pinch, Sway, Gravity Fall & Safe Landing

    public func beginCharacterPinch(initialWindowOrigin: NSPoint? = nil) {
        guard !isInMenuBar, let canvasView else { return }
        closePopover()
        lastActivityOrInteractionAt = Date()
        strollBreakActive = false
        isWindowGravityFalling = false
        windowFallVelocityY = 0.0

        let layout = canvasView.viewportLayout
        dragPhysics.beginPickUp(atRoomX: characterRoomX, footY: characterFootY, layout: layout)
        characterRoomX = dragPhysics.roomX
        characterFootY = showRoomBackground ? dragPhysics.footY : layout.characterFootY

        setCurrentAnimationIfNeeded(.pickedUp)

        let defaultPickupLines = [
            "ひゃあっ！？ つままれた〜っ💦",
            "わわっ♪ どこへ連れてくの〜？✨",
            "きゃっ！ ぶら〜ん…ジタバタ🐾"
        ]
        let pickupPool: [String] = {
            if let custom = characterConfig.customDialogues?.pickedUp?.filter({ !$0.isEmpty }), !custom.isEmpty {
                return custom
            }
            return defaultPickupLines
        }()
        let line = pickupPool[pickupReactionIndex % pickupPool.count]
        pickupReactionIndex += 1
        showTransientReaction(line, tone: .notify, duration: 2.8)

        syncCanvasFromPhysics()
        syncCharacterHitWindow()
        syncMouseClickThrough()
        syncAnimationTimerCadence()
    }

    public func updateCharacterPinch(screenDelta: CGSize, initialWindowOrigin: NSPoint? = nil) {
        guard dragPhysics.phase == .pickedUp, let canvasView else { return }
        lastActivityOrInteractionAt = Date()

        if showRoomBackground {
            let previousX = dragPhysics.roomX
            dragPhysics.updateDrag(screenDelta: screenDelta, layout: canvasView.viewportLayout)
            characterRoomX = dragPhysics.roomX
            characterFootY = dragPhysics.footY
            let dx = characterRoomX - previousX
            if abs(dx) > 0.35 {
                updateFacing(goingRight: dx > 0)
            }
        } else {
            if let baseOrigin = initialWindowOrigin {
                let previousWinX = overlayWindow.frame.origin.x
                let targetOrigin = NSPoint(
                    x: baseOrigin.x + screenDelta.width,
                    y: baseOrigin.y + screenDelta.height
                )
                moveOverlayWindow(to: targetOrigin)
                let winDX = overlayWindow.frame.origin.x - previousWinX
                if abs(winDX) > 0.8 {
                    updateFacing(goingRight: winDX > 0)
                }
            }
            // Drive horizontal sway lag inside the floating mascot window as well
            dragPhysics.injectWindowDragSway(
                screenDeltaX: screenDelta.width,
                pixelSize: petScale.multiplier
            )
        }

        syncCanvasFromPhysics()
        syncCharacterHitWindow()
    }

    public func endCharacterPinch() {
        guard dragPhysics.phase == .pickedUp, let canvasView else { return }
        lastActivityOrInteractionAt = Date()

        if showRoomBackground {
            let layout = canvasView.viewportLayout
            let target = dragPhysics.releasePickUp(layout: layout, config: roomConfig)
            characterRoomX = dragPhysics.roomX
            characterFootY = dragPhysics.footY
            targetRoomX = target.x

            switch dragPhysics.phase {
            case .falling:
                setCurrentAnimationIfNeeded(.falling)
                showTransientReaction("ふわぁ〜っ…🍃", tone: .calm, duration: 1.8)
            case .landing(let surface, _):
                handleTouchDownReaction(on: surface)
            default:
                break
            }
        } else {
            let visible = currentScreenGeometry().visibleFrame
            let floorOriginY = visible.minY + 14.0
            let currentOrigin = overlayWindow.frame.origin

            if currentOrigin.y > floorOriginY + 3.0 {
                isWindowGravityFalling = true
                windowFallVelocityY = 36.0
                windowLandingTargetY = floorOriginY
                setCurrentAnimationIfNeeded(.falling)
                showTransientReaction("ふわぁ〜っ…🍃", tone: .calm, duration: 1.8)
            } else {
                overlayWindow.setFrameOrigin(NSPoint(x: currentOrigin.x, y: floorOriginY))
                saveCurrentGadgetWindowOrigin()
                dragPhysics.resetToFloor(roomX: characterRoomX, layout: canvasView.viewportLayout)
                _ = dragPhysics.releasePickUp(layout: canvasView.viewportLayout, config: roomConfig)
                handleTouchDownReaction(on: .floor)
            }
        }

        syncCanvasFromPhysics()
        syncCharacterHitWindow()
        syncMouseClickThrough()
        syncAnimationTimerCadence()
    }

    private func handleTouchDownReaction(on surface: RoomSurfaceKind) {
        let now = Date()
        pauseWalkUntil = now.addingTimeInterval(PetDragPhysicsEngine.postLandingSettleDuration + 0.9)
        nextRoomMoveAt = now.addingTimeInterval(Double.random(in: 4.8...7.8))
        setCurrentAnimationIfNeeded(.landing)

        let text: String
        if let customLanding = characterConfig.customDialogues?.landing?.filter({ !$0.isEmpty }),
           !customLanding.isEmpty {
            text = customLanding[abs(messageRotationIndex) % customLanding.count]
        } else {
            switch surface {
            case .sofa:
                text = "ぽふんっ♪ ソファの上に着地✨"
            case .bed:
                text = "ふわっ♪ ベッドの上ふかふか〜🛏️"
            case .kotatsu:
                text = "よいしょっ♪ こたつの上あったかい🍵"
            case .desk:
                text = "すとんっ✨ デスクの上から見守るね💻"
            case .bookshelf:
                text = "たか〜い！ 本棚の上に着地っ📚✨"
            case .aquarium:
                text = "ぷくぷく…水槽の上に着地っ🐠"
            case .floor:
                text = "すとんっ♪ ここに着地したよ✨"
            }
        }
        showTransientReaction(text, tone: .calm, duration: 3.4)
    }

    private func updateFacing(goingRight: Bool) {
        if facingRight != goingRight {
            facingRight = goingRight
            if !isInMenuBar {
                canvasView?.facingRight = goingRight
            }
        }
    }

    private func syncCanvasFromPhysics() {
        guard let canvasView else { return }
        canvasView.characterRoomX = characterRoomX
        canvasView.characterFootY = showRoomBackground ? characterFootY : nil
        canvasView.dragSwayOffsetX = dragPhysics.swayOffsetX
        canvasView.dragBobOffsetY = dragPhysics.bobOffsetY

        if showRoomBackground && !isInMenuBar {
            let target = RoomLandingPlanner.resolveLandingTarget(
                releaseX: characterRoomX,
                releaseFootY: characterFootY,
                layout: canvasView.viewportLayout,
                config: roomConfig
            )
            if target.footY - characterFootY > 1.2 {
                canvasView.projectedLandingFootY = target.footY
            } else {
                canvasView.projectedLandingFootY = nil
            }
        } else {
            canvasView.projectedLandingFootY = nil
        }
    }

    // MARK: - Status Bar (Menu Bar Resident & Animated Evacuation Stage)

    private func setupStatusBarItem() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = item.button {
            button.imagePosition = .imageLeading
            button.toolTip = "Conductor Pet"
        }
        self.statusItem = item
        refreshStatusBarVisual(forceImageUpdate: true)
        rebuildStatusMenu()
    }

    private func refreshStatusBarVisual(forceImageUpdate: Bool = false) {
        guard let button = statusItem?.button else { return }

        if isInMenuBar {
            let walkBucket = Int(round(menuBarWalkFraction * 20.0))
            let renderBucket = currentAnimation.hashValue &* 131 &+ frameIndex &* 31 &+ walkBucket &+ (facingRight ? 1 : 0)
            let stageBucket = renderBucket &* 5 &+ Int(jumpHeight)
            if forceImageUpdate || stageBucket != lastMenuBarRenderBucket {
                lastMenuBarRenderBucket = stageBucket
                let frac = currentAnimation == .walk ? menuBarWalkFraction : 0.5
                if let stageImg = SpriteBank.shared.renderMenuBarStageImage(
                    state: currentAnimation,
                    frameIndex: frameIndex,
                    facingRight: facingRight,
                    horizontalFraction: frac,
                    jumpHeight: jumpHeight
                ) {
                    button.image = stageImg
                }
            }
        } else if forceImageUpdate || lastMenuBarRenderBucket != -999 {
            lastMenuBarRenderBucket = -999
            if let icon = SpriteBank.shared.menuBarImage {
                button.image = icon
            } else {
                button.title = "🐾"
            }
        }

        let urgent = snapshot.needsInputTasks.count + snapshot.failedTasks.count
        let running = snapshot.runningTasks.count
        let attention = snapshot.totalNotificationCount

        if urgent > 0 {
            button.title = " !\(urgent)"
        } else if running > 0 {
            button.title = " \(running)"
        } else if attention > 0 {
            button.title = " •"
        } else {
            button.title = ""
        }
    }

    private func buildControlMenu() -> NSMenu {
        let menu = NSMenu()

        let summaryText = "Conductor: 実行中 \(snapshot.runningTasks.count) / 要確認 \(snapshot.attentionTaskCount) / Inbox \(snapshot.openInboxItems.count)"
        let headerItem = NSMenuItem(title: summaryText, action: nil, keyEquivalent: "")
        headerItem.isEnabled = false
        menu.addItem(headerItem)

        let placementText = isInMenuBar
            ? "現在地: 🐾 \(evacuationReason.labelJA)"
            : "現在地: 🏠 お部屋で生活中 (\(displayMode.shortLabelJA))"
        let placementItem = NSMenuItem(title: placementText, action: nil, keyEquivalent: "")
        placementItem.isEnabled = false
        menu.addItem(placementItem)

        menu.addItem(.separator())

        let openCard = NSMenuItem(title: "サマリーカードを表示", action: #selector(menuOpenSummaryCard), keyEquivalent: "")
        openCard.target = self
        menu.addItem(openCard)

        let customizeItem = NSMenuItem(title: "お部屋をカスタマイズ（プロンプト）…", action: #selector(menuOpenRoomCustomizer), keyEquivalent: "k")
        customizeItem.target = self
        menu.addItem(customizeItem)

        let bringFront = NSMenuItem(title: "Conductor を前面に表示", action: #selector(menuActivateConductor), keyEquivalent: "")
        bringFront.target = self
        menu.addItem(bringFront)

        menu.addItem(.separator())

        // 3 One-Click Display Mode Items
        let fullWallpaperItem = NSMenuItem(
            title: "フル壁紙ルーム（画面全体・デフォルト）",
            action: #selector(menuSelectFullWallpaperMode),
            keyEquivalent: ""
        )
        fullWallpaperItem.target = self
        fullWallpaperItem.state = (displayMode == .fullWallpaperRoom) ? .on : .off
        menu.addItem(fullWallpaperItem)

        let gadgetModeItem = NSMenuItem(
            title: "ガジェットルーム（小さめの箱庭部屋）",
            action: #selector(menuSelectGadgetRoomMode),
            keyEquivalent: ""
        )
        gadgetModeItem.target = self
        gadgetModeItem.state = (displayMode == .gadgetRoom) ? .on : .off
        menu.addItem(gadgetModeItem)

        let floatingModeItem = NSMenuItem(
            title: "前面モード（Floating）",
            action: #selector(menuSelectFloatingMode),
            keyEquivalent: ""
        )
        floatingModeItem.target = self
        floatingModeItem.state = (displayMode == .floating) ? .on : .off
        menu.addItem(floatingModeItem)

        let roomBgItem = NSMenuItem(
            title: "ドット絵のお部屋を表示",
            action: #selector(menuToggleRoomBackground),
            keyEquivalent: ""
        )
        roomBgItem.target = self
        roomBgItem.state = showRoomBackground ? .on : .off
        menu.addItem(roomBgItem)

        menu.addItem(.separator())

        // Menu bar evacuation controls
        let manualEvacTitle = isInMenuBar ? "お部屋に戻す" : "メニューバーに退避"
        let manualEvacItem = NSMenuItem(title: manualEvacTitle, action: #selector(menuToggleManualMenuBar), keyEquivalent: "")
        manualEvacItem.target = self
        menu.addItem(manualEvacItem)

        let autoEvacItem = NSMenuItem(
            title: "デスクトップ非表示時に自動でメニューバーへ移動",
            action: #selector(menuToggleAutoEvacuate),
            keyEquivalent: ""
        )
        autoEvacItem.target = self
        autoEvacItem.state = autoEvacuateToMenuBar ? .on : .off
        menu.addItem(autoEvacItem)

        menu.addItem(.separator())

        let visibleItem = NSMenuItem(title: "マスコット・お部屋を表示", action: #selector(menuToggleVisible), keyEquivalent: "")
        visibleItem.target = self
        visibleItem.state = isPetVisible ? .on : .off
        menu.addItem(visibleItem)

        let walkItem = NSMenuItem(title: "お散歩モード", action: #selector(menuToggleWalk), keyEquivalent: "")
        walkItem.target = self
        walkItem.state = walkEnabled ? .on : .off
        menu.addItem(walkItem)

        let spacesItem = NSMenuItem(title: "全スペースに表示", action: #selector(menuToggleAllSpaces), keyEquivalent: "")
        spacesItem.target = self
        spacesItem.state = joinAllSpaces ? .on : .off
        menu.addItem(spacesItem)

        let sizeMenu = NSMenu()
        for scaleCase in PetScale.allCases {
            let sItem = NSMenuItem(title: scaleCase.labelJA, action: #selector(menuSelectScale(_:)), keyEquivalent: "")
            sItem.target = self
            sItem.tag = scaleCase.rawValue
            sItem.state = (scaleCase == petScale) ? .on : .off
            sizeMenu.addItem(sItem)
        }
        let sizeRoot = NSMenuItem(title: "サイズ変更 (\(petScale.shortLabel))", action: nil, keyEquivalent: "")
        sizeRoot.submenu = sizeMenu
        menu.addItem(sizeRoot)

        if displayMode != .fullWallpaperRoom {
            let resetPos = NSMenuItem(title: "定位置（右下）に戻す", action: #selector(menuResetPosition), keyEquivalent: "")
            resetPos.target = self
            menu.addItem(resetPos)
        }

        let reloadItem = NSMenuItem(title: "Conductor状態を再読み込み", action: #selector(menuReloadNow), keyEquivalent: "r")
        reloadItem.target = self
        menu.addItem(reloadItem)

        let hotReloadItem = NSMenuItem(
            title: "部屋・キャラ設定を再読込 (Hot Reload)",
            action: #selector(menuReloadExternalConfigsNow),
            keyEquivalent: ""
        )
        hotReloadItem.target = self
        menu.addItem(hotReloadItem)

        let openConfigFolderItem = NSMenuItem(
            title: "設定フォルダを開く (desktop-pet)…",
            action: #selector(menuOpenWorkspaceFolder),
            keyEquivalent: ""
        )
        openConfigFolderItem.target = self
        menu.addItem(openConfigFolderItem)

        menu.addItem(.separator())

        let quitItem = NSMenuItem(title: "終了", action: #selector(menuQuitApp), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        return menu
    }

    private func rebuildStatusMenu() {
        guard let statusItem else { return }
        statusItem.menu = buildControlMenu()
        refreshStatusBarVisual(forceImageUpdate: false)
    }

    // MARK: - Display Mode, Room Customization & Menu Bar Placement Controls

    public func setDisplayMode(_ mode: PetDisplayMode) {
        if mode == displayMode {
            reconfigureWindowGeometryForActiveMode()
            return
        }
        closePopover()
        displayMode = mode
        UserDefaults.standard.set(mode.rawValue, forKey: DefaultsKey.displayMode)

        if mode == .fullWallpaperRoom && !showRoomBackground {
            showRoomBackground = true
            UserDefaults.standard.set(true, forKey: DefaultsKey.showRoomBackground)
        }

        reconfigureWindowGeometryForActiveMode()
        if isPetVisible {
            overlayWindow.orderFrontRegardless()
        }

        checkDesktopVisibilityAndUpdatePlacement()
        let reaction: String
        switch mode {
        case .fullWallpaperRoom:
            reaction = "デスクトップ全体がひろ〜いお部屋になったよ🏠✨"
        case .gadgetRoom:
            reaction = "コンパクトな箱庭お部屋モードにしたよ🪴"
        case .floating:
            reaction = "前面モードに出たよ✨ いつでも見守るね"
        }
        showTransientReaction(reaction, tone: .calm, duration: 3.8)
        rebuildStatusMenu()
        persistPreferencesAndSyncWatcher()
        writeRuntimeStatusFile(running: true)
    }

    public func cycleDisplayMode() {
        setDisplayMode(displayMode.cycled)
    }

    public func setShowRoomBackground(_ show: Bool) {
        guard show != showRoomBackground else { return }
        showRoomBackground = show
        UserDefaults.standard.set(show, forKey: DefaultsKey.showRoomBackground)
        if !show && displayMode == .fullWallpaperRoom {
            displayMode = .gadgetRoom
            UserDefaults.standard.set(displayMode.rawValue, forKey: DefaultsKey.displayMode)
        }
        reconfigureWindowGeometryForActiveMode()
        rebuildStatusMenu()
        persistPreferencesAndSyncWatcher()
        writeRuntimeStatusFile(running: true)
    }

    @discardableResult
    public func applyRoomPrompt(_ prompt: String) -> RoomPromptApplyResult {
        let result = RoomPromptParser.apply(prompt: prompt, to: roomConfig)
        updateRoomConfig(result.config)
        showTransientReaction(
            "模様替え完了っ✨\n\(result.config.theme.labelJA)♪",
            tone: .calm,
            duration: 4.5
        )
        return result
    }

    public func updateRoomConfig(_ newConfig: RoomConfig) {
        roomConfig = newConfig
        PixelRoomRenderer.shared.invalidateCustomBackgroundCache()
        try? roomConfigStore.save(newConfig)
        let bgURL = workspace.resolveAssetURL(newConfig.customBackgroundImagePath)
        directoryWatcher?.syncBaselineAfterSelfWrite(trackedCustomBackgroundURL: bgURL)
        canvasView?.roomConfig = newConfig
        canvasView?.needsDisplay = true
        syncCanvasFromPhysics()
        rebuildStatusMenu()
        writeRuntimeStatusFile(running: true)
    }

    public func updateCharacterConfig(_ newConfig: CharacterConfig, announce: Bool = false) {
        characterConfig = newConfig
        try? characterConfigStore.save(newConfig)
        directoryWatcher?.syncBaselineAfterSelfWrite()
        applyCharacterAppearanceAndSprites(announce: announce)
        writeRuntimeStatusFile(running: true)
    }

    public func resetCharacterToDefault() {
        updateCharacterConfig(.defaultCharacter(), announce: false)
        showTransientReaction("初期のコンダクターちゃん衣装に戻したよ🎀", tone: .calm, duration: 3.5)
    }

    private func applyCharacterAppearanceAndSprites(announce: Bool, customSpritesChanged: Bool = false) {
        SpriteBank.shared.applyCharacterCustomization(config: characterConfig, workspace: workspace)
        spriteRevision = SpriteBank.shared.revision
        let count = SpriteBank.shared.frameCount(for: currentAnimation)
        if frameIndex >= count {
            frameIndex = 0
        }
        canvasView?.frameIndex = frameIndex
        canvasView?.spriteRevision = spriteRevision
        canvasView?.needsDisplay = true
        canvasView?.displayIfNeeded()
        lastMenuBarRenderBucket = -999
        refreshStatusBarVisual(forceImageUpdate: true)
        rebuildStatusMenu()

        if announce {
            if let greeting = characterConfig.customDialogues?.greeting?.trimmingCharacters(in: .whitespacesAndNewlines),
               !greeting.isEmpty {
                showTransientReaction(greeting, tone: .calm, duration: 4.5)
            } else if customSpritesChanged && !SpriteBank.shared.activeCustomSpriteFiles.isEmpty {
                showTransientReaction("カスタムドット絵を反映したよ🎨✨", tone: .calm, duration: 4.0)
            } else {
                showTransientReaction(
                    "お着替え完了っ✨\n\(characterConfig.hairStyle.labelJA)×\(characterConfig.outfitStyle.labelJA)🎀",
                    tone: .calm,
                    duration: 4.2
                )
            }
        }
    }

    // MARK: - FSEvents Hot Reload & Conductor External Control

    private func startDirectoryHotReloadWatcher() {
        directoryWatcher?.stop()
        let bgURL = workspace.resolveAssetURL(roomConfig.customBackgroundImagePath)
        let watcher = DesktopPetDirectoryWatcher(
            workspace: workspace,
            trackedCustomBackgroundURL: bgURL
        ) { [weak self] diff in
            Task { @MainActor [weak self] in
                self?.handleWorkspaceHotReloadDiff(diff)
            }
        }
        self.directoryWatcher = watcher
        watcher.start()
    }

    public func reloadExternalConfigsAndSpritesNow(announce: Bool = true) {
        let diff = DesktopPetReloadDiff(
            roomConfigChanged: true,
            characterConfigChanged: true,
            preferencesChanged: FileManager.default.fileExists(atPath: workspace.preferencesURL.path),
            customSpritesChanged: true,
            customBackgroundChanged: true,
            commandFileArrived: FileManager.default.fileExists(atPath: workspace.commandFileURL.path)
        )
        handleWorkspaceHotReloadDiff(diff, forceAnnounce: announce)
        directoryWatcher?.syncBaselineAfterSelfWrite(
            trackedCustomBackgroundURL: workspace.resolveAssetURL(roomConfig.customBackgroundImagePath)
        )
    }

    public func handleWorkspaceHotReloadDiff(
        _ diff: DesktopPetReloadDiff,
        isRetry: Bool = false,
        forceAnnounce: Bool = false
    ) {
        guard diff.hasAnyChange else { return }

        var appliedRoomUpdate = false
        var appliedCharacterUpdate = false
        var appliedPreferencesUpdate = false
        var parseErrorMessages: [String] = []

        if diff.preferencesChanged {
            do {
                let loadedPrefs = try preferencesStore.load(from: workspace.preferencesURL)
                appliedPreferencesUpdate = applyExternalPreferences(loadedPrefs)
            } catch {
                if !isRetry {
                    let retryDiff = DesktopPetReloadDiff(preferencesChanged: true)
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.11) { [weak self] in
                        self?.handleWorkspaceHotReloadDiff(retryDiff, isRetry: true)
                    }
                } else {
                    parseErrorMessages.append("preferences.json: \(error.localizedDescription)")
                }
            }
        }

        if diff.roomConfigChanged {
            do {
                let loadedRoom = try roomConfigStore.load(from: workspace.roomConfigURL)
                if loadedRoom != roomConfig || diff.customBackgroundChanged || forceAnnounce {
                    roomConfig = loadedRoom
                    PixelRoomRenderer.shared.invalidateCustomBackgroundCache()
                    directoryWatcher?.updateTrackedCustomBackgroundURL(
                        workspace.resolveAssetURL(loadedRoom.customBackgroundImagePath)
                    )
                    canvasView?.roomConfig = loadedRoom
                    syncCanvasFromPhysics()
                    appliedRoomUpdate = true
                }
            } catch {
                if !isRetry {
                    let retryDiff = DesktopPetReloadDiff(roomConfigChanged: true)
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.11) { [weak self] in
                        self?.handleWorkspaceHotReloadDiff(retryDiff, isRetry: true)
                    }
                } else {
                    parseErrorMessages.append("room_config.json: \(error.localizedDescription)")
                }
            }
        } else if diff.customBackgroundChanged {
            PixelRoomRenderer.shared.invalidateCustomBackgroundCache()
            appliedRoomUpdate = true
        }

        if diff.characterConfigChanged {
            do {
                let loadedChar = try characterConfigStore.load(from: workspace.characterConfigURL)
                characterConfig = loadedChar
                appliedCharacterUpdate = true
            } catch {
                if !isRetry {
                    let retryDiff = DesktopPetReloadDiff(
                        characterConfigChanged: true,
                        customSpritesChanged: diff.customSpritesChanged
                    )
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.11) { [weak self] in
                        self?.handleWorkspaceHotReloadDiff(retryDiff, isRetry: true)
                    }
                } else {
                    parseErrorMessages.append("character_config.json: \(error.localizedDescription)")
                }
            }
        }

        if appliedCharacterUpdate || diff.customSpritesChanged {
            applyCharacterAppearanceAndSprites(
                announce: appliedCharacterUpdate || diff.customSpritesChanged || forceAnnounce,
                customSpritesChanged: diff.customSpritesChanged && !appliedCharacterUpdate
            )
        }

        if appliedRoomUpdate {
            canvasView?.needsDisplay = true
            canvasView?.displayIfNeeded()
            if !appliedCharacterUpdate && !diff.customSpritesChanged {
                showTransientReaction(
                    "お部屋をホットリロード反映したよ🏠✨\n(\(roomConfig.theme.labelJA))",
                    tone: .calm,
                    duration: 3.8
                )
            }
        }

        if diff.commandFileArrived {
            consumeAndExecuteCommandFileIfPresent()
        }

        if appliedRoomUpdate || appliedCharacterUpdate || appliedPreferencesUpdate || diff.customSpritesChanged {
            hotReloadCount += 1
            let iso = ISO8601DateFormatter()
            lastHotReloadAtISO = iso.string(from: Date())
        }

        lastReloadError = parseErrorMessages.isEmpty ? nil : parseErrorMessages.joined(separator: " | ")
        rebuildStatusMenu()
        writeRuntimeStatusFile(running: true)
    }

    private func consumeAndExecuteCommandFileIfPresent() {
        let cmdURL = workspace.commandFileURL
        guard FileManager.default.fileExists(atPath: cmdURL.path) else { return }
        guard let data = try? Data(contentsOf: cmdURL) else { return }
        try? FileManager.default.removeItem(at: cmdURL)
        directoryWatcher?.syncBaselineAfterSelfWrite()

        guard let cmd = try? JSONDecoder().decode(DesktopPetCommand.self, from: data) else {
            lastReloadError = "command.json decode failed"
            writeRuntimeStatusFile(running: true)
            return
        }
        executeExternalCommand(cmd)
    }

    public func executeExternalCommand(_ cmd: DesktopPetCommand) {
        switch cmd.action.lowercased() {
        case "reload":
            reloadExternalConfigsAndSpritesNow(announce: true)
        case "say", "speak":
            if let text = cmd.text, !text.isEmpty {
                showTransientReaction(text, tone: .notify, duration: cmd.durationSeconds ?? 5.0)
                canvasView?.needsDisplay = true
                canvasView?.displayIfNeeded()
            }
        case "set_display_mode", "display_mode":
            if let raw = cmd.displayMode {
                setDisplayMode(PetDisplayMode.fromStoredString(raw))
            }
        case "set_visible", "visible":
            if let vis = cmd.visible {
                setPetVisible(vis)
            }
        case "set_show_room", "show_room":
            if let show = cmd.showRoomBackground {
                setShowRoomBackground(show)
            }
        case "set_scale", "scale":
            if let rawScale = cmd.scale, let parsed = PetScale(rawValue: rawScale) {
                setPetScale(parsed)
            }
        case "set_walk_enabled", "walk_enabled":
            if let walk = cmd.walkEnabled {
                setWalkEnabled(walk)
            }
        case "set_auto_evacuate", "auto_evacuate":
            if let autoEvac = cmd.autoEvacuateToMenuBar {
                setAutoEvacuateToMenuBar(autoEvac)
            }
        case "set_join_all_spaces", "join_all_spaces":
            if let spaces = cmd.joinAllSpaces {
                setJoinAllSpaces(spaces)
            }
        case "set_manual_menu_bar", "manual_menu_bar":
            if let stay = cmd.manualStayInMenuBar {
                setManualStayInMenuBar(stay)
            }
        case "update_preferences":
            if let vis = cmd.visible, vis != isPetVisible {
                setPetVisible(vis)
            }
            if let show = cmd.showRoomBackground, show != showRoomBackground {
                setShowRoomBackground(show)
            }
            if let raw = cmd.displayMode {
                let parsedMode = PetDisplayMode.fromStoredString(raw)
                if parsedMode != displayMode {
                    setDisplayMode(parsedMode)
                }
            }
            if let rawScale = cmd.scale, let parsedScale = PetScale(rawValue: rawScale), parsedScale != petScale {
                setPetScale(parsedScale)
            }
            if let walk = cmd.walkEnabled, walk != walkEnabled {
                setWalkEnabled(walk)
            }
            if let autoEvac = cmd.autoEvacuateToMenuBar, autoEvac != autoEvacuateToMenuBar {
                setAutoEvacuateToMenuBar(autoEvac)
            }
            if let spaces = cmd.joinAllSpaces, spaces != joinAllSpaces {
                setJoinAllSpaces(spaces)
            }
            if let stay = cmd.manualStayInMenuBar, stay != manualStayInMenuBar {
                setManualStayInMenuBar(stay)
            }
        case "apply_room_prompt", "room_prompt":
            if let prompt = cmd.prompt, !prompt.isEmpty {
                _ = applyRoomPrompt(prompt)
            }
        case "reset_room":
            resetRoomToDefault()
        case "reset_character":
            resetCharacterToDefault()
        case "open_popover":
            openSummaryPopover(preferStatusItemAnchor: false)
        case "open_room_customizer", "customize_room":
            openRoomCustomizer()
        case "capture_snapshot", "export_snapshot":
            if let rawOut = cmd.outputPath, !rawOut.isEmpty {
                let expanded = (rawOut as NSString).expandingTildeInPath
                let outURL = URL(fileURLWithPath: expanded, isDirectory: false)
                try? exportLiveCanvasSnapshotPNG(to: outURL)
            }
        case "quit", "stop":
            stop()
            NSApplication.shared.terminate(nil)
        default:
            break
        }
        writeRuntimeStatusFile(running: true)
    }

    /// Exports the live `PetCanvasView` of the running app directly to a PNG file without restarting or requiring Screen Recording TCC.
    public func exportLiveCanvasSnapshotPNG(to outputURL: URL) throws {
        guard let canvasView else { return }
        canvasView.needsDisplay = true
        canvasView.displayIfNeeded()
        let bounds = canvasView.bounds
        guard bounds.width > 1, bounds.height > 1,
              let rep = canvasView.bitmapImageRepForCachingDisplay(in: bounds) else {
            return
        }
        canvasView.cacheDisplay(in: bounds, to: rep)
        guard let pngData = rep.representation(using: .png, properties: [:]) else {
            return
        }
        try FileManager.default.createDirectory(
            at: outputURL.deletingLastPathComponent(),
            withIntermediateDirectories: true
        )
        try pngData.write(to: outputURL, options: .atomic)
    }

    public func openWorkspaceFolderInFinder() {
        try? workspace.bootstrapIfNeeded()
        NSWorkspace.shared.activateFileViewerSelecting([
            workspace.roomConfigURL,
            workspace.characterConfigURL
        ])
    }

    public func buildCurrentPreferencesSnapshot() -> DesktopPetPreferences {
        DesktopPetPreferences(
            displayMode: displayMode,
            isPetVisible: isPetVisible,
            showRoomBackground: showRoomBackground,
            scale: petScale.rawValue,
            walkEnabled: walkEnabled,
            walkSpeed: walkSpeed,
            idleMotion: idleMotion,
            workingMotion: workingMotion,
            autoEvacuateToMenuBar: autoEvacuateToMenuBar,
            joinAllSpaces: joinAllSpaces,
            manualStayInMenuBar: manualStayInMenuBar
        )
    }

    private func persistPreferencesAndSyncWatcher() {
        guard writesRuntimeStatusFile else { return }
        try? preferencesStore.save(buildCurrentPreferencesSnapshot())
        directoryWatcher?.syncBaselineAfterSelfWrite()
    }

    @discardableResult
    private func applyExternalPreferences(_ prefs: DesktopPetPreferences) -> Bool {
        let motionChanged = prefs.walkSpeed != walkSpeed || prefs.idleMotion != idleMotion || prefs.workingMotion != workingMotion
        walkSpeed = prefs.walkSpeed
        idleMotion = prefs.idleMotion
        workingMotion = prefs.workingMotion
        var changed = motionChanged
        if prefs.isPetVisible != isPetVisible {
            setPetVisible(prefs.isPetVisible)
            changed = true
        }
        if prefs.showRoomBackground != showRoomBackground {
            setShowRoomBackground(prefs.showRoomBackground)
            changed = true
        }
        if prefs.displayMode != displayMode {
            setDisplayMode(prefs.displayMode)
            changed = true
        }
        if let targetScale = PetScale(rawValue: prefs.scale), targetScale != petScale {
            setPetScale(targetScale)
            changed = true
        }
        if prefs.walkEnabled != walkEnabled {
            // 保存済みの設定を再度書き戻すと、後続のスタジオ・MCP 操作を上書きする可能性がある。
            setWalkEnabled(prefs.walkEnabled, persist: false)
            changed = true
        }
        if prefs.autoEvacuateToMenuBar != autoEvacuateToMenuBar {
            setAutoEvacuateToMenuBar(prefs.autoEvacuateToMenuBar)
            changed = true
        }
        if prefs.joinAllSpaces != joinAllSpaces {
            setJoinAllSpaces(prefs.joinAllSpaces)
            changed = true
        }
        if prefs.manualStayInMenuBar != manualStayInMenuBar {
            setManualStayInMenuBar(prefs.manualStayInMenuBar)
            changed = true
        }
        if motionChanged, canvasView != nil { tickAnimation() }
        return changed
    }

    public func buildRuntimeStatusSnapshot(running: Bool = true) -> DesktopPetRuntimeStatus {
        let iso = ISO8601DateFormatter()
        return DesktopPetRuntimeStatus(
            running: running,
            pid: ProcessInfo.processInfo.processIdentifier,
            bundlePath: Bundle.main.bundlePath,
            updatedAt: iso.string(from: Date()),
            dataDirectory: workspace.rootDirectoryURL.path,
            displayMode: displayMode.rawValue,
            isPetVisible: isPetVisible,
            showRoomBackground: showRoomBackground,
            scale: petScale.rawValue,
            walkEnabled: walkEnabled,
            walkSpeed: walkSpeed,
            idleMotion: idleMotion,
            workingMotion: workingMotion,
            autoEvacuateToMenuBar: autoEvacuateToMenuBar,
            joinAllSpaces: joinAllSpaces,
            manualStayInMenuBar: manualStayInMenuBar,
            isInMenuBar: isInMenuBar,
            animationState: currentAnimation.rawValue,
            roomTheme: roomConfig.theme.rawValue,
            roomTimeOfDay: roomConfig.timeOfDay.rawValue,
            roomWeather: roomConfig.weather.rawValue,
            customBackgroundImagePath: roomConfig.customBackgroundImagePath,
            characterName: characterConfig.name,
            hairStyle: characterConfig.hairStyle.rawValue,
            hairColor: characterConfig.hairColor,
            eyeColor: characterConfig.eyeColor,
            outfitStyle: characterConfig.outfitStyle.rawValue,
            outfitColor: characterConfig.outfitColor,
            accessories: characterConfig.accessories.map(\.rawValue),
            activeCustomSprites: SpriteBank.shared.activeCustomSpriteFiles,
            hotReloadCount: hotReloadCount,
            lastHotReloadAt: lastHotReloadAtISO,
            lastReloadError: lastReloadError
        )
    }

    public func writeRuntimeStatusFile(running: Bool) {
        guard writesRuntimeStatusFile else { return }
        let status = buildRuntimeStatusSnapshot(running: running)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        if let data = try? encoder.encode(status) {
            try? FileManager.default.createDirectory(at: workspace.rootDirectoryURL, withIntermediateDirectories: true)
            try? data.write(to: workspace.statusFileURL, options: .atomic)
        }
    }

    public func resetRoomToDefault() {
        updateRoomConfig(.defaultRoom())
        showTransientReaction("初期のナチュラルなお部屋に戻したよ🏠", tone: .calm, duration: 3.5)
    }

    public func setCustomRoomBackgroundImage(path: String?) {
        var next = roomConfig
        next.customBackgroundImagePath = path
        updateRoomConfig(next)
    }

    public func applyRawRoomConfigJSON(_ jsonText: String) throws {
        let decoded = try RoomConfigStore.decodeJSON(jsonText)
        updateRoomConfig(decoded)
    }

    public func importRoomConfigJSON(from url: URL) throws {
        let loaded = try roomConfigStore.load(from: url)
        updateRoomConfig(loaded)
    }

    public func openRoomCustomizer() {
        if roomCustomizerController == nil {
            roomCustomizerController = RoomCustomizerWindowController(petController: self)
        }
        roomCustomizerController?.showWindow()
    }

    public func setAutoEvacuateToMenuBar(_ enabled: Bool) {
        autoEvacuateToMenuBar = enabled
        UserDefaults.standard.set(enabled, forKey: DefaultsKey.autoEvacuateToMenuBar)
        checkDesktopVisibilityAndUpdatePlacement()
        rebuildStatusMenu()
        persistPreferencesAndSyncWatcher()
        writeRuntimeStatusFile(running: true)
    }

    public func setManualStayInMenuBar(_ stay: Bool) {
        manualStayInMenuBar = stay
        if !stay && displayMode.isDesktopBackgroundLayer {
            let metrics = visibilityMonitor.measureCurrentOcclusion(overlayWindow: overlayWindow)
            if metrics.screenCoverageRatio >= evacuationEvaluator.enterScreenCoverageThreshold {
                autoEvacuateToMenuBar = false
                UserDefaults.standard.set(false, forKey: DefaultsKey.autoEvacuateToMenuBar)
            }
        }
        applyMenuBarPlacement(
            shouldStayInMenuBar: stay,
            reason: stay ? .manual : .none
        )
        rebuildStatusMenu()
        persistPreferencesAndSyncWatcher()
        writeRuntimeStatusFile(running: true)
    }

    public func returnToRoomManually() {
        setManualStayInMenuBar(false)
    }

    public func checkDesktopVisibilityAndUpdatePlacement(immediateDisplay: Bool = false) {
        guard statusItem != nil else { return }
        // Never yank the girl into the menu bar mid-pinch or mid-fall
        if !manualStayInMenuBar && (dragPhysics.phase.isInActiveReaction || isWindowGravityFalling) {
            return
        }
        let metrics = visibilityMonitor.measureCurrentOcclusion(overlayWindow: overlayWindow)
        let decision = evacuationEvaluator.evaluate(
            displayMode: displayMode,
            autoEvacuateEnabled: autoEvacuateToMenuBar,
            manualEvacuateActive: manualStayInMenuBar,
            currentlyInMenuBar: isInMenuBar,
            metrics: metrics
        )
        applyMenuBarPlacement(
            shouldStayInMenuBar: decision.shouldStayInMenuBar,
            reason: decision.reason,
            immediateDisplay: immediateDisplay
        )
    }

    public func applyMenuBarPlacement(
        shouldStayInMenuBar: Bool,
        reason: MenuBarEvacuationReason,
        immediateDisplay: Bool = true
    ) {
        let changed = (shouldStayInMenuBar != isInMenuBar)
        isInMenuBar = shouldStayInMenuBar
        evacuationReason = reason

        // Never orderOut the desktop room window on menu-bar evacuation:
        // keep the room stationed on the desktop layer and only hide/show the girl inside it.
        if isPetVisible, let overlayWindow, !overlayWindow.isVisible {
            overlayWindow.orderFrontRegardless()
        }

        if shouldStayInMenuBar, let canvasView {
            isWindowGravityFalling = false
            windowFallVelocityY = 0.0
            dragPhysics.resetToFloor(roomX: characterRoomX, layout: canvasView.viewportLayout)
            characterFootY = dragPhysics.footY
            syncCanvasFromPhysics()
        }

        if let canvasView, canvasView.isEvacuatedToMenuBar != shouldStayInMenuBar {
            canvasView.isEvacuatedToMenuBar = shouldStayInMenuBar
            canvasView.needsDisplay = true
            if immediateDisplay {
                canvasView.displayIfNeeded()
            }
        }

        if changed {
            if shouldStayInMenuBar {
                closePopover()
            } else {
                lastTickTime = Date()
                canvasView?.animationState = currentAnimation
                canvasView?.frameIndex = frameIndex
                canvasView?.facingRight = facingRight
                showTransientReaction("ただいま〜♪ お部屋に戻ったよ🏠", tone: .calm, duration: 4.0)
                canvasView?.bubbleAlpha = 1.0
                canvasView?.needsDisplay = true
                if immediateDisplay {
                    canvasView?.displayIfNeeded()
                }
            }
            refreshStatusBarVisual(forceImageUpdate: true)
            rebuildStatusMenu()
            syncCharacterHitWindow()
            syncMouseClickThrough()
        } else {
            refreshStatusBarVisual(forceImageUpdate: false)
            syncCharacterHitWindow()
        }

        syncAnimationTimerCadence()
    }

    private func installWorkspaceAndOcclusionObservers() {
        let wsCenter = NSWorkspace.shared.notificationCenter
        let workspaceEvents: [NSNotification.Name] = [
            NSWorkspace.activeSpaceDidChangeNotification,
            NSWorkspace.didActivateApplicationNotification,
            NSWorkspace.didDeactivateApplicationNotification,
            NSWorkspace.didHideApplicationNotification,
            NSWorkspace.didUnhideApplicationNotification,
            NSWorkspace.didTerminateApplicationNotification
        ]

        for name in workspaceEvents {
            let obs = wsCenter.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in
                    self?.handleDesktopEnvironmentTransition()
                }
            }
            workspaceObservers.append(obs)
        }

        if let overlayWindow {
            windowOcclusionObserver = NotificationCenter.default.addObserver(
                forName: NSWindow.didChangeOcclusionStateNotification,
                object: overlayWindow,
                queue: .main
            ) { [weak self] _ in
                Task { @MainActor in
                    self?.handleDesktopEnvironmentTransition()
                }
            }
        }
    }

    private func handleDesktopEnvironmentTransition() {
        // 1. Immediate 0ms synchronous evaluation & draw so girl appears on the very first frame
        checkDesktopVisibilityAndUpdatePlacement(immediateDisplay: true)
        syncAnimationTimerCadence()

        // 2. Short follow-up checks right after macOS space-swipe / window-minimize / Show-Desktop animations settle
        visibilityBurstGeneration &+= 1
        let gen = visibilityBurstGeneration
        for delay in [0.06, 0.20] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                guard let self, self.visibilityBurstGeneration == gen else { return }
                self.checkDesktopVisibilityAndUpdatePlacement(immediateDisplay: true)
                self.syncAnimationTimerCadence()
            }
        }
    }

    private func currentRoomRenderPowerState() -> RoomRenderPowerState {
        let occluded: Bool
        if let overlayWindow, overlayWindow.isVisible {
            occluded = !overlayWindow.occlusionState.contains(.visible)
        } else {
            occluded = !isPetVisible
        }
        return RoomRenderPowerState.resolve(
            isPetVisible: isPetVisible,
            isInMenuBar: isInMenuBar,
            isRoomWindowOccluded: occluded
        )
    }

    private func syncAnimationTimerCadence() {
        // Do not restart timers if stop() was intentionally called and pollTimer is nil
        guard pollTimer != nil else { return }

        let power = currentRoomRenderPowerState()
        if !isPetVisible && !isInMenuBar {
            animationTimer?.invalidate()
            animationTimer = nil
            currentAnimationTickInterval = 0
            return
        }

        let inActivePhysics = dragPhysics.phase.isInActiveReaction || isWindowGravityFalling

        // If she is in the room (e.g. auto-evacuate OFF) yet the room window is 100% occluded behind another app,
        // suspend the animation timer completely until `didChangeOcclusionStateNotification` fires!
        if !isInMenuBar && !inActivePhysics && !power.shouldAnimateRoomCanvas {
            animationTimer?.invalidate()
            animationTimer = nil
            currentAnimationTickInterval = 0
            return
        }

        let desiredInterval = inActivePhysics ? (1.0 / 30.0) : power.animationTickInterval
        if animationTimer == nil || abs(currentAnimationTickInterval - desiredInterval) > 0.005 {
            animationTimer?.invalidate()
            currentAnimationTickInterval = desiredInterval
            lastTickTime = Date()
            let anim = Timer(timeInterval: desiredInterval, repeats: true) { [weak self] _ in
                Task { @MainActor in
                    self?.tickAnimation()
                }
            }
            RunLoop.main.add(anim, forMode: .common)
            self.animationTimer = anim
        }
    }

    // MARK: - Existing User Actions

    public func setPetVisible(_ visible: Bool) {
        isPetVisible = visible
        UserDefaults.standard.set(visible, forKey: DefaultsKey.isVisible)
        if visible {
            overlayWindow.orderFrontRegardless()
            canvasView.needsDisplay = true
            canvasView.displayIfNeeded()
            syncCharacterHitWindow()
            showBubbleImmediately(duration: 5.5)
        } else {
            closePopover()
            if let canvasView {
                isWindowGravityFalling = false
                dragPhysics.resetToFloor(roomX: characterRoomX, layout: canvasView.viewportLayout)
                characterFootY = dragPhysics.footY
                syncCanvasFromPhysics()
            }
            characterHitWindow?.orderOut(nil)
            overlayWindow.orderOut(nil)
        }
        syncAnimationTimerCadence()
        rebuildStatusMenu()
        persistPreferencesAndSyncWatcher()
        writeRuntimeStatusFile(running: true)
    }

    public func setWalkEnabled(_ enabled: Bool, persist: Bool = true) {
        walkEnabled = enabled
        UserDefaults.standard.set(enabled, forKey: DefaultsKey.walkEnabled)
        strollBreakActive = false
        showTransientReaction(
            enabled ? "お部屋のお散歩モード ON 🐾" : "ここでじっと見守るね ✨",
            tone: .calm,
            duration: 3.5
        )
        rebuildStatusMenu()
        if persist { persistPreferencesAndSyncWatcher() }
        writeRuntimeStatusFile(running: true)
    }

    public func setJoinAllSpaces(_ enabled: Bool) {
        joinAllSpaces = enabled
        UserDefaults.standard.set(enabled, forKey: DefaultsKey.joinAllSpaces)
        overlayWindow.updateSpacesBehavior(joinAllSpaces: enabled)
        characterHitWindow?.updateSpacesBehavior(joinAllSpaces: enabled)
        rebuildStatusMenu()
        persistPreferencesAndSyncWatcher()
        writeRuntimeStatusFile(running: true)
    }

    public func setPetScale(_ newScale: PetScale) {
        guard newScale != petScale else { return }
        petScale = newScale
        UserDefaults.standard.set(newScale.rawValue, forKey: DefaultsKey.scale)
        reconfigureWindowGeometryForActiveMode()
        if displayMode != .fullWallpaperRoom {
            saveCurrentGadgetWindowOrigin()
        }
        rebuildStatusMenu()
        persistPreferencesAndSyncWatcher()
        writeRuntimeStatusFile(running: true)
    }

    public func cyclePetScale() {
        setPetScale(petScale.next)
    }

    public func resetToDockPosition() {
        if !isPetVisible {
            setPetVisible(true)
        }
        guard displayMode != .fullWallpaperRoom else { return }
        let size = overlayWindow.frame.size
        let screenFrame = currentScreenGeometry().visibleFrame
        let origin = NSPoint(
            x: max(screenFrame.minX + 20, screenFrame.maxX - size.width - 28),
            y: screenFrame.minY + 14
        )
        isWindowGravityFalling = false
        overlayWindow.setFrameOrigin(origin)
        saveCurrentGadgetWindowOrigin()
        pauseWalkUntil = Date().addingTimeInterval(3.0)
        showTransientReaction("定位置に戻ったよ♪", tone: .calm, duration: 3.5)
    }

    public func reloadConductorNow(showFeedback: Bool = true) {
        let reader = self.stateReader
        Task.detached(priority: .userInitiated) {
            let fresh = reader.readSnapshot(forceReload: true)
            await MainActor.run { [weak self] in
                guard let self else { return }
                self.applySnapshot(fresh, isInitialLoad: false)
                if showFeedback {
                    self.showBubbleImmediately(duration: 6.5)
                }
            }
        }
    }

    public func activateConductorApp() {
        closePopover()
        let bundleID = "com.conductor.app"
        let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
        if let app = running.first {
            app.unhide()
            app.activate(options: [.activateAllWindows])
        }

        let appURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID)
            ?? URL(fileURLWithPath: "/Applications/Conductor.app")
        if FileManager.default.fileExists(atPath: appURL.path) {
            let config = NSWorkspace.OpenConfiguration()
            config.activates = true
            NSWorkspace.shared.openApplication(at: appURL, configuration: config, completionHandler: nil)
        }
    }

    public func openExternalURL(_ raw: String) {
        guard let url = URL(string: raw),
              let scheme = url.scheme?.lowercased(),
              ["http", "https", "slack", "msteams", "mailto"].contains(scheme) else {
            return
        }
        closePopover()
        NSWorkspace.shared.open(url)
    }

    // MARK: - Popover Control

    public func handleCharacterClick() {
        lastActivityOrInteractionAt = Date()
        if isPopoverShown {
            closePopover()
        } else {
            openSummaryPopover(preferStatusItemAnchor: false)
        }
    }

    public func openSummaryPopover(preferStatusItemAnchor: Bool = false) {
        guard !popover.isShown else { return }

        if (isInMenuBar || preferStatusItemAnchor), let statusButton = statusItem?.button {
            popover.show(relativeTo: statusButton.bounds, of: statusButton, preferredEdge: .minY)
            isPopoverShown = true
            return
        }

        if !isPetVisible {
            setPetVisible(true)
        }

        if displayMode == .fullWallpaperRoom && showRoomBackground {
            if let hitWin = characterHitWindow, let hitView = hitCaptureView {
                isPopoverShown = true
                syncCharacterHitWindow()
                hitWin.makeKeyAndOrderFront(nil)
                popover.show(relativeTo: hitView.bounds, of: hitView, preferredEdge: .maxY)
                return
            } else if let statusButton = statusItem?.button {
                popover.show(relativeTo: statusButton.bounds, of: statusButton, preferredEdge: .minY)
                isPopoverShown = true
                return
            }
        }

        overlayWindow.ignoresMouseEvents = false
        overlayWindow.makeKeyAndOrderFront(nil)
        let anchorRect = canvasView.characterHitRect
        popover.show(relativeTo: anchorRect, of: canvasView, preferredEdge: .maxY)
        isPopoverShown = true
    }

    public func closePopover() {
        if popover.isShown {
            popover.performClose(nil)
        }
        isPopoverShown = false
        syncCharacterHitWindow()
        syncMouseClickThrough()
    }

    public func popoverDidClose(_ notification: Notification) {
        isPopoverShown = false
        syncCharacterHitWindow()
        syncMouseClickThrough()
    }

    // MARK: - Polling, Visibility & Animation Loop

    private func startTimers(enableVisibilityMonitor: Bool) {
        lastTickTime = Date()
        let poll = Timer(timeInterval: 6.0, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.pollConductorInBackground()
            }
        }
        RunLoop.main.add(poll, forMode: .common)
        self.pollTimer = poll

        syncAnimationTimerCadence()

        if enableVisibilityMonitor {
            // Fast 0.35s fallback check (zero-cost O(1) when occluded) to catch Show-Desktop gestures immediately
            let vis = Timer(timeInterval: 0.35, repeats: true) { [weak self] _ in
                Task { @MainActor in
                    self?.checkDesktopVisibilityAndUpdatePlacement(immediateDisplay: true)
                }
            }
            RunLoop.main.add(vis, forMode: .common)
            self.visibilityTimer = vis
        }
    }

    private func pollConductorInBackground() {
        let reader = self.stateReader
        Task.detached(priority: .utility) {
            let latest = reader.readSnapshot(forceReload: false)
            await MainActor.run { [weak self] in
                self?.applySnapshot(latest, isInitialLoad: false)
            }
        }
    }

    public func applySnapshot(_ newSnapshot: ConductorSnapshot, isInitialLoad: Bool) {
        let previous = isInitialLoad ? nil : self.snapshot
        let hasNewAlert = PetMoodResolver.hasNewAttentionItems(previous: previous, current: newSnapshot)
        let previousRunningCount = previous?.runningTasks.count ?? 0

        self.snapshot = newSnapshot

        if !newSnapshot.isAllQuiet {
            lastActivityOrInteractionAt = Date()
        }

        if hasNewAlert {
            freshAlertUntil = Date().addingTimeInterval(14.0)
            strollBreakActive = false
            showBubbleImmediately(duration: 8.0)
        } else if newSnapshot.runningTasks.count != previousRunningCount {
            showBubbleImmediately(duration: 7.0)
        }

        evaluateBehaviorAndBubble(now: Date())
        rebuildStatusMenu()
    }

    private func tickAnimation() {
        let now = Date()
        let dt = min(0.12, max(0.001, now.timeIntervalSince(lastTickTime)))
        lastTickTime = now

        guard isPetVisible || isInMenuBar else { return }

        let power = currentRoomRenderPowerState()
        let inActivePhysics = dragPhysics.phase.isInActiveReaction || isWindowGravityFalling

        if isInMenuBar {
            // Energy-saving Menu Bar mode: do NOT redraw or invalidate the hidden desktop room canvas at all.
            updateWalkPhases(now: now)
            evaluateBehaviorAndBubble(now: now)
            stepMenuBarStroll(dt: dt)
            updateIdleJump(dt: dt)
            advanceSpriteFrame(dt: dt)
            refreshStatusBarVisual(forceImageUpdate: false)
            return
        }

        // If the room is completely hidden behind foreground windows and not actively pinched/falling,
        // skip all room redraws to save CPU/GPU power.
        guard power.shouldAnimateRoomCanvas || inActivePhysics else {
            syncAnimationTimerCadence()
            return
        }

        advanceCanvasAnimation(dt: dt, now: now)
    }

    package func advanceCanvasAnimation(dt: TimeInterval, now: Date) {
        ambientElapsed += dt
        if ambientElapsed >= 0.36 {
            ambientElapsed = 0
            roomAmbientTick = (roomAmbientTick + 1) % 8
            canvasView.roomAmbientTick = roomAmbientTick
        }

        // 1. Advance pinch / sway / gravity fall / landing physics
        stepInteractionPhysics(dt: dt)

        // 2. Evaluate autonomous mood & movement when not in active pinch/fall/landing reaction
        updateWalkPhases(now: now)
        evaluateBehaviorAndBubble(now: now)

        if isWindowGravityFalling {
            setCurrentAnimationIfNeeded(.falling)
        } else {
            switch dragPhysics.phase {
            case .pickedUp:
                setCurrentAnimationIfNeeded(.pickedUp)
            case .falling:
                setCurrentAnimationIfNeeded(.falling)
            case .landing:
                setCurrentAnimationIfNeeded(.landing)
            case .autonomous:
                if showRoomBackground {
                    stepRoomStationMovement(dt: dt, now: now)
                } else if currentAnimation == .walk && !canvasView.isDraggingCharacter && now >= pauseWalkUntil {
                    stepHorizontalWindowWalk(dt: dt)
                }
            }
        }

        updateIdleJump(dt: dt)
        canvasView.jumpHeight = jumpHeight

        // 3. Advance sprite frame cadence
        advanceSpriteFrame(dt: dt)

        // 4. Speech bubble alpha fade
        let shouldShowBubble = !isInMenuBar && !isPopoverShown && (now < bubbleVisibleUntil || now < transientReactionUntil)
        let targetAlpha: CGFloat = shouldShowBubble ? 1.0 : 0.0
        let currentAlpha = canvasView.bubbleAlpha
        if abs(targetAlpha - currentAlpha) > 0.01 {
            let speed: CGFloat = targetAlpha > currentAlpha ? 7.5 : 4.5
            let nextAlpha = currentAlpha + (targetAlpha - currentAlpha) * min(1.0, CGFloat(dt) * speed)
            canvasView.bubbleAlpha = nextAlpha
        } else {
            canvasView.bubbleAlpha = targetAlpha
        }

        if now >= nextBubbleShowAt && now >= bubbleVisibleUntil {
            messageRotationIndex += 1
            let stayDuration: TimeInterval = snapshot.isAllQuiet ? 5.5 : 6.8
            let gapDuration: TimeInterval = snapshot.isAllQuiet ? 9.5 : 6.5
            bubbleVisibleUntil = now.addingTimeInterval(stayDuration)
            nextBubbleShowAt = bubbleVisibleUntil.addingTimeInterval(gapDuration)
        }

        syncCanvasFromPhysics()
        syncCharacterHitWindow()
        syncMouseClickThrough()
    }

    private func advanceSpriteFrame(dt: TimeInterval) {
        guard currentAnimation != .working || workingMotion != .still else { return }
        frameElapsed += dt
        let interval = frameDuration(for: currentAnimation, frameIndex: frameIndex)
        if frameElapsed >= interval {
            frameElapsed = 0
            let total = SpriteBank.shared.frameCount(for: currentAnimation)
            if !isInMenuBar && currentAnimation == .landing && frameIndex + 1 >= total {
                frameIndex = max(0, total - 1)
            } else {
                frameIndex = (frameIndex + 1) % max(1, total)
            }
            if !isInMenuBar { canvasView.frameIndex = frameIndex }
        }
    }

    private func stepInteractionPhysics(dt: TimeInterval) {
        if isWindowGravityFalling {
            let dtCG = CGFloat(dt)
            windowFallVelocityY = min(560.0, windowFallVelocityY + 980.0 * dtCG)
            let nextY = overlayWindow.frame.origin.y - windowFallVelocityY * dtCG
            if nextY <= windowLandingTargetY {
                overlayWindow.setFrameOrigin(NSPoint(x: overlayWindow.frame.origin.x, y: windowLandingTargetY))
                isWindowGravityFalling = false
                windowFallVelocityY = 0.0
                saveCurrentGadgetWindowOrigin()
                dragPhysics.resetToFloor(roomX: characterRoomX, layout: canvasView.viewportLayout)
                _ = dragPhysics.releasePickUp(layout: canvasView.viewportLayout, config: roomConfig)
                handleTouchDownReaction(on: .floor)
            } else {
                overlayWindow.setFrameOrigin(NSPoint(x: overlayWindow.frame.origin.x, y: nextY))
                _ = dragPhysics.step(dt: dt, layout: canvasView.viewportLayout, config: roomConfig)
            }
            return
        }

        if dragPhysics.phase == .autonomous {
            dragPhysics.syncAutonomousPosition(roomX: characterRoomX, footY: characterFootY)
        }

        let event = dragPhysics.step(dt: dt, layout: canvasView.viewportLayout, config: roomConfig)
        if showRoomBackground {
            characterRoomX = dragPhysics.roomX
            characterFootY = dragPhysics.footY
        }

        switch event {
        case .didTouchDown(let surface):
            handleTouchDownReaction(on: surface)
        case .didFinishLanding:
            evaluateBehaviorAndBubble(now: Date())
        case .none:
            if case .falling = dragPhysics.phase, currentAnimation != .falling {
                setCurrentAnimationIfNeeded(.falling)
            }
        }
    }

    private func updateWalkPhases(now: Date) {
        guard !dragPhysics.phase.isInActiveReaction, !isWindowGravityFalling else { return }
        let layout = canvasView.viewportLayout
        if snapshot.isAllQuiet {
            strollBreakActive = false
            if now >= phaseSwitchTime {
                isWalkingPhase.toggle()
                let nextDuration = isWalkingPhase
                    ? Double.random(in: 6.5...11.5)
                    : Double.random(in: 4.5...8.0)
                phaseSwitchTime = now.addingTimeInterval(nextDuration)
                if isWalkingPhase && Bool.random() {
                    walkVelocityX = -walkVelocityX
                }
            }
        } else if walkEnabled
                    && !(workingMotion == .still && !snapshot.runningTasks.isEmpty)
                    && snapshot.needsInputTasks.isEmpty
                    && snapshot.failedTasks.isEmpty
                    && now >= freshAlertUntil
                    && now >= pauseWalkUntil {
            if strollBreakActive {
                if now >= strollEndTime {
                    strollBreakActive = false
                    nextStrollTime = now.addingTimeInterval(Double.random(in: 20.0...28.0))
                }
            } else if now >= nextStrollTime {
                strollBreakActive = true
                strollEndTime = now.addingTimeInterval(Double.random(in: 5.0...7.5))
                let spots = layout.patrolSpots(for: roomConfig)
                if let pick = spots.filter({ abs($0 - layout.deskSpotX) > 20.0 }).randomElement() {
                    targetRoomX = pick
                }
            }
        } else {
            strollBreakActive = false
        }
    }

    private func evaluateBehaviorAndBubble(now: Date) {
        let directive = moodResolver.resolve(
            snapshot: snapshot,
            hasFreshAlertBurst: now < freshAlertUntil,
            walkEnabled: walkEnabled && now >= pauseWalkUntil,
            isWalkingPhase: isWalkingPhase,
            quietIdleDuration: now.timeIntervalSince(lastActivityOrInteractionAt),
            rotationIndex: messageRotationIndex
        )

        if let forced = forcedAnimationOverride {
            desiredDirectiveAnimation = forced
            setCurrentAnimationIfNeeded(forced)
        } else if strollBreakActive && walkEnabled && now >= pauseWalkUntil {
            desiredDirectiveAnimation = .walk
        } else {
            desiredDirectiveAnimation = directive.animation
        }

        if (isInMenuBar || !showRoomBackground) && !dragPhysics.phase.isInActiveReaction && !isWindowGravityFalling {
            if forcedAnimationOverride == nil {
                let targetAnim = (strollBreakActive && walkEnabled && now >= pauseWalkUntil) ? .walk : directive.animation
                setCurrentAnimationIfNeeded(targetAnim)
            }
        }

        let displayMsg: PetSpeechMessage
        if let forcedMsg = forcedSpeechOverride {
            displayMsg = forcedMsg
        } else if now < transientReactionUntil, let reaction = transientReactionMessage {
            displayMsg = reaction
        } else if let customOverride = resolveCustomDialogueMessage(for: snapshot, directive: directive) {
            displayMsg = customOverride
        } else if snapshot.isAllQuiet && showRoomBackground && (messageRotationIndex % 3 == 2) {
            displayMsg = cozyRoomAmbientMessage()
        } else {
            displayMsg = directive.selectedMessage
        }

        if activeSpeech != displayMsg {
            activeSpeech = displayMsg
            if !isInMenuBar {
                canvasView.speechMessage = displayMsg
            }
        }
    }

    private func resolveCustomDialogueMessage(
        for snap: ConductorSnapshot,
        directive: PetBehaviorDirective
    ) -> PetSpeechMessage? {
        guard let dialogues = characterConfig.customDialogues else { return nil }
        let idx = abs(messageRotationIndex)

        if !snap.needsInputTasks.isEmpty,
           let list = dialogues.needsInput?.filter({ !$0.isEmpty }), !list.isEmpty {
            return PetSpeechMessage(text: list[idx % list.count], tone: .urgent)
        }
        if !snap.failedTasks.isEmpty,
           let list = dialogues.failed?.filter({ !$0.isEmpty }), !list.isEmpty {
            return PetSpeechMessage(text: list[idx % list.count], tone: .urgent)
        }
        if (!snap.needsReviewTasks.isEmpty || !snap.openInboxItems.isEmpty),
           let list = dialogues.needsReview?.filter({ !$0.isEmpty }), !list.isEmpty {
            return PetSpeechMessage(text: list[idx % list.count], tone: .notify)
        }
        if !snap.runningTasks.isEmpty,
           let list = dialogues.working?.filter({ !$0.isEmpty }), !list.isEmpty {
            return PetSpeechMessage(text: list[idx % list.count], tone: .working)
        }
        if directive.animation == .sleep,
           let list = dialogues.sleep?.filter({ !$0.isEmpty }), !list.isEmpty {
            return PetSpeechMessage(text: list[idx % list.count], tone: .sleep)
        }
        if snap.isAllQuiet,
           let list = dialogues.idle?.filter({ !$0.isEmpty }), !list.isEmpty {
            return PetSpeechMessage(text: list[idx % list.count], tone: .calm)
        }
        return nil
    }

    private func stepRoomStationMovement(dt: TimeInterval, now: Date) {
        guard forcedAnimationOverride == nil else { return }
        let layout = canvasView.viewportLayout

        if workingMotion == .still && desiredDirectiveAnimation == .working {
            setCurrentAnimationIfNeeded(.working)
            return
        }

        // Brief post-landing linger so she enjoys the spot where the user placed her before resuming autonomous patrol/work
        if dragPhysics.postLandingHoldRemaining > 0.0 {
            if desiredDirectiveAnimation == .notify {
                setCurrentAnimationIfNeeded(.notify)
            } else if desiredDirectiveAnimation == .sleep {
                setCurrentAnimationIfNeeded(.sleep)
            } else {
                setCurrentAnimationIfNeeded(.idle)
            }
            return
        }

        // If perched on elevated furniture and about to start desk work, hop down softly to floor first
        if desiredDirectiveAnimation == .working && characterFootY < layout.characterFootY - 1.5 {
            dragPhysics.syncAutonomousPosition(roomX: characterRoomX, footY: layout.characterFootY - 0.5)
            characterFootY = layout.characterFootY
        }

        switch desiredDirectiveAnimation {
        case .working:
            targetRoomX = roomConfig.furniture.hasDesk ? layout.deskSpotX : layout.loungeSpotX
        case .sleep:
            targetRoomX = roomConfig.furniture.loungeType != .none ? layout.loungeSpotX : layout.rugCatSpotX
        case .notify:
            setCurrentAnimationIfNeeded(.notify)
            return
        case .walk, .idle, .pickedUp, .falling, .landing:
            if walkEnabled && now >= pauseWalkUntil && now >= nextRoomMoveAt {
                let spots = layout.patrolSpots(for: roomConfig)
                patrolSpotIndex = (patrolSpotIndex + 1) % max(1, spots.count)
                targetRoomX = spots[patrolSpotIndex]
                nextRoomMoveAt = now.addingTimeInterval(Double.random(in: 5.5...9.5))
            }
        }

        let diff = targetRoomX - characterRoomX
        let baseSpeed: CGFloat = layout.isFullWallpaper ? 42.0 : 25.0
        let speed: CGFloat = (desiredDirectiveAnimation == .working) ? (baseSpeed * 1.25) : baseSpeed

        if abs(diff) > 1.2 && (walkEnabled || desiredDirectiveAnimation == .working || desiredDirectiveAnimation == .sleep) {
            let step = min(abs(diff), speed * walkSpeed.multiplier * CGFloat(dt))
            characterRoomX += (diff > 0 ? step : -step)
            dragPhysics.syncAutonomousPosition(roomX: characterRoomX)
            canvasView.characterRoomX = characterRoomX

            updateFacing(goingRight: diff > 0)
            setCurrentAnimationIfNeeded(.walk)
        } else {
            characterRoomX = targetRoomX
            dragPhysics.syncAutonomousPosition(roomX: characterRoomX)
            canvasView.characterRoomX = characterRoomX
            if desiredDirectiveAnimation == .working {
                updateFacing(goingRight: false)
                setCurrentAnimationIfNeeded(.working)
            } else if desiredDirectiveAnimation == .sleep {
                setCurrentAnimationIfNeeded(.sleep)
            } else {
                setCurrentAnimationIfNeeded(.idle)
            }
        }
    }

    private func updateIdleJump(dt: TimeInterval) {
        guard idleMotion == .occasionalJump, currentAnimation == .idle, desiredDirectiveAnimation == .idle,
              forcedAnimationOverride == nil, !dragPhysics.phase.isInActiveReaction, !isWindowGravityFalling,
              dragPhysics.postLandingHoldRemaining <= 0 else {
            idleMotionElapsed = 0
            jumpHeight = 0
            return
        }
        idleMotionElapsed += dt
        // 待機が3秒続いたら、放物線を描いて短く跳ねる。
        let progress = max(0, (idleMotionElapsed - 3) / 0.45)
        jumpHeight = round(16 * progress * max(0, 1 - progress))
        if progress >= 1 { idleMotionElapsed = 0 }
    }

    private func stepMenuBarStroll(dt: TimeInterval) {
        guard currentAnimation == .walk else { return }
        menuBarWalkFraction += menuBarWalkDirection * CGFloat(dt) * 0.42 * walkSpeed.multiplier
        if menuBarWalkFraction <= 0.04 {
            menuBarWalkFraction = 0.04
            menuBarWalkDirection = 1.0
        } else if menuBarWalkFraction >= 0.96 {
            menuBarWalkFraction = 0.96
            menuBarWalkDirection = -1.0
        }
        updateFacing(goingRight: menuBarWalkDirection > 0)
    }

    private func setCurrentAnimationIfNeeded(_ targetAnim: PetAnimationState) {
        guard targetAnim != currentAnimation else { return }
        currentAnimation = targetAnim
        frameIndex = 0
        frameElapsed = 0
        if !isInMenuBar {
            canvasView?.animationState = targetAnim
            canvasView?.frameIndex = 0
        }
    }

    private func cozyRoomAmbientMessage() -> PetSpeechMessage {
        if roomConfig.furniture.hasCat {
            return PetSpeechMessage(text: "にゃんことお部屋でくつろぎ中🐱\nタスクはぜんぶ順調だよ♪", tone: .calm)
        }
        switch roomConfig.theme {
        case .cyberpunk:
            return PetSpeechMessage(text: "ネオンのお部屋でスタンバイ中⚡️\nいつでもタスク任せてね", tone: .calm)
        case .cafe:
            return PetSpeechMessage(text: "コーヒーいい香り☕️\nカフェ部屋でのんびり待機中", tone: .calm)
        case .washitsu:
            return PetSpeechMessage(text: "畳のお部屋、落ち着くね🍵\nいつでも呼んでね", tone: .calm)
        default:
            return PetSpeechMessage(text: "広いお部屋でのんびり待機中🏠\nプロンプトで模様替えもできるよ✨", tone: .calm)
        }
    }

    private func stepHorizontalWindowWalk(dt: TimeInterval) {
        let screen = currentScreenGeometry().visibleFrame
        let frame = overlayWindow.frame
        let minX = screen.minX + 8.0
        let maxX = max(minX, screen.maxX - frame.width - 8.0)

        var nextX = frame.origin.x + walkVelocityX * walkSpeed.multiplier * CGFloat(dt)
        if nextX <= minX {
            nextX = minX
            walkVelocityX = abs(walkVelocityX)
        } else if nextX >= maxX {
            nextX = maxX
            walkVelocityX = -abs(walkVelocityX)
        }

        updateFacing(goingRight: walkVelocityX > 0)
        overlayWindow.setFrameOrigin(NSPoint(x: nextX, y: frame.origin.y))
    }

    private func frameDuration(for state: PetAnimationState, frameIndex: Int) -> TimeInterval {
        switch state {
        case .idle:
            return frameIndex == 2 ? 0.14 : 0.65
        case .walk:
            return 0.15 / walkSpeed.multiplier
        case .working:
            return frameIndex == 3 ? 0.14 : 0.20
        case .notify:
            return 0.18
        case .sleep:
            return 0.55
        case .pickedUp:
            return 0.11
        case .falling:
            return 0.13
        case .landing:
            return 0.19
        }
    }

    private func showBubbleImmediately(duration: TimeInterval = 6.5) {
        let now = Date()
        bubbleVisibleUntil = now.addingTimeInterval(duration)
        nextBubbleShowAt = bubbleVisibleUntil.addingTimeInterval(6.5)
    }

    private func showTransientReaction(_ text: String, tone: PetBubbleTone, duration: TimeInterval) {
        let now = Date()
        let msg = PetSpeechMessage(text: text, tone: tone)
        transientReactionMessage = msg
        transientReactionUntil = now.addingTimeInterval(duration)
        activeSpeech = msg
        canvasView?.speechMessage = msg
        showBubbleImmediately(duration: duration)
    }

    // MARK: - Window Positioning, Hit Window Tracking & Click-Through

    private func moveOverlayWindow(to proposedOrigin: NSPoint) {
        guard displayMode != .fullWallpaperRoom else { return }
        let clamped = clampedWindowOrigin(proposedOrigin, size: overlayWindow.frame.size)
        overlayWindow.setFrameOrigin(clamped)
    }

    private func saveCurrentGadgetWindowOrigin() {
        guard let overlayWindow, displayMode != .fullWallpaperRoom else { return }
        UserDefaults.standard.set(Double(overlayWindow.frame.origin.x), forKey: DefaultsKey.savedGadgetOriginX)
        UserDefaults.standard.set(Double(overlayWindow.frame.origin.y), forKey: DefaultsKey.savedGadgetOriginY)
    }

    private func clampedWindowOrigin(_ origin: NSPoint, size: NSSize) -> NSPoint {
        let center = NSPoint(x: origin.x + size.width * 0.5, y: origin.y + size.height * 0.5)
        let targetScreen = NSScreen.screens.first(where: { $0.frame.contains(center) })
            ?? overlayWindow?.screen
            ?? NSScreen.main
            ?? NSScreen.screens.first
        let bounds = targetScreen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)

        let minX = bounds.minX - 20.0
        let maxX = max(minX, bounds.maxX - size.width + 20.0)
        let minY = bounds.minY
        let maxY = max(minY, bounds.maxY - size.height + 24.0)

        return NSPoint(
            x: min(max(origin.x, minX), maxX),
            y: min(max(origin.y, minY), maxY)
        )
    }

    private func installMouseMonitors() {
        globalMouseMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.mouseMoved, .leftMouseDragged]) { [weak self] _ in
            Task { @MainActor in
                self?.syncMouseClickThrough()
            }
        }
        localMouseMonitor = NSEvent.addLocalMonitorForEvents(matching: [.mouseMoved]) { [weak self] event in
            Task { @MainActor in
                self?.syncMouseClickThrough()
            }
            return event
        }
    }

    /// Synchronizes the dedicated tiny transparent hit window that tracks solely the girl's silhouette
    /// in `fullWallpaperRoom` mode (above Finder desktop icons, below normal windows).
    public func syncCharacterHitWindow() {
        guard let hitWin = characterHitWindow, let overlayWindow, let canvasView else { return }

        let shouldShowHitWindow = isPetVisible
            && !isInMenuBar
            && displayMode == .fullWallpaperRoom
            && showRoomBackground
            && screenGeometryOverride == nil

        guard shouldShowHitWindow else {
            if hitWin.isVisible {
                hitWin.orderOut(nil)
            }
            return
        }

        hitWin.applyHitWindowLevel(elevatedForPopover: isPopoverShown)

        let localHitRect = canvasView.characterHitRect.insetBy(dx: -3.0, dy: -3.0)
        let winRect = canvasView.convert(localHitRect, to: nil)
        let screenRect = overlayWindow.convertToScreen(winRect).integral

        if hitWin.frame != screenRect {
            hitWin.setFrame(screenRect, display: true, animate: false)
        }
        if !hitWin.isVisible {
            hitWin.orderFrontRegardless()
        }
    }

    public func syncMouseClickThrough() {
        guard let overlayWindow, let canvasView, isPetVisible else { return }

        // Full Wallpaper Room background window is ALWAYS 100% click-through so desktop icons, drag selection
        // & Finder right-click never collide (the girl herself is captured by `characterHitWindow`).
        if displayMode == .fullWallpaperRoom && showRoomBackground {
            if !overlayWindow.ignoresMouseEvents {
                overlayWindow.ignoresMouseEvents = true
            }
            return
        }

        if canvasView.isDraggingCharacter || dragPhysics.phase == .pickedUp || isPopoverShown {
            if overlayWindow.ignoresMouseEvents {
                overlayWindow.ignoresMouseEvents = false
            }
            return
        }

        let mouseScreen = NSEvent.mouseLocation
        let hitOnInteractiveRegion = canvasView.interactiveViewRects.contains { viewRect in
            let winRect = canvasView.convert(viewRect, to: nil)
            let screenRect = overlayWindow.convertToScreen(winRect).insetBy(dx: -3.0, dy: -3.0)
            return screenRect.contains(mouseScreen)
        }

        let shouldIgnore = !hitOnInteractiveRegion
        if overlayWindow.ignoresMouseEvents != shouldIgnore {
            overlayWindow.ignoresMouseEvents = shouldIgnore
        }
    }

    // MARK: - Preview / Screenshot Helpers

    public func configurePreviewPose(
        animation: PetAnimationState,
        frame: Int = 0,
        roomX: CGFloat? = nil,
        footY: CGFloat? = nil,
        swayOffsetX: CGFloat = 0.0,
        bobOffsetY: CGFloat = 0.0,
        projectedLandingFootY: CGFloat? = nil,
        facingRight: Bool = false,
        speech: PetSpeechMessage?,
        showBubble: Bool = true
    ) {
        forcedAnimationOverride = animation
        forcedSpeechOverride = speech
        currentAnimation = animation
        frameIndex = frame
        self.facingRight = facingRight
        if let roomX {
            self.characterRoomX = roomX
            canvasView.characterRoomX = roomX
        }
        if let footY {
            self.characterFootY = footY
            canvasView.characterFootY = footY
        } else {
            self.characterFootY = canvasView.viewportLayout.characterFootY
            canvasView.characterFootY = nil
        }
        canvasView.dragSwayOffsetX = swayOffsetX
        canvasView.dragBobOffsetY = bobOffsetY
        canvasView.projectedLandingFootY = projectedLandingFootY
        canvasView.facingRight = facingRight
        canvasView.animationState = animation
        canvasView.frameIndex = frame
        activeSpeech = speech
        canvasView.speechMessage = speech
        canvasView.bubbleAlpha = (showBubble && speech != nil && !isInMenuBar) ? 1.0 : 0.0
        canvasView.needsDisplay = true
        canvasView.displayIfNeeded()
    }

    // MARK: - NSMenu Selectors

    @objc private func menuOpenSummaryCard() {
        openSummaryPopover(preferStatusItemAnchor: true)
    }

    @objc private func menuOpenRoomCustomizer() {
        openRoomCustomizer()
    }

    @objc private func menuActivateConductor() {
        activateConductorApp()
    }

    @objc private func menuSelectFullWallpaperMode() {
        setDisplayMode(.fullWallpaperRoom)
    }

    @objc private func menuSelectGadgetRoomMode() {
        setDisplayMode(.gadgetRoom)
    }

    @objc private func menuSelectFloatingMode() {
        setDisplayMode(.floating)
    }

    @objc private func menuToggleRoomBackground() {
        setShowRoomBackground(!showRoomBackground)
    }

    @objc private func menuToggleManualMenuBar() {
        setManualStayInMenuBar(!isInMenuBar)
    }

    @objc private func menuToggleAutoEvacuate() {
        setAutoEvacuateToMenuBar(!autoEvacuateToMenuBar)
    }

    @objc private func menuToggleVisible() {
        setPetVisible(!isPetVisible)
    }

    @objc private func menuToggleWalk() {
        setWalkEnabled(!walkEnabled)
    }

    @objc private func menuToggleAllSpaces() {
        setJoinAllSpaces(!joinAllSpaces)
    }

    @objc private func menuSelectScale(_ sender: NSMenuItem) {
        if let scale = PetScale(rawValue: sender.tag) {
            setPetScale(scale)
        }
    }

    @objc private func menuResetPosition() {
        resetToDockPosition()
    }

    @objc private func menuReloadNow() {
        reloadConductorNow(showFeedback: true)
    }

    @objc private func menuReloadExternalConfigsNow() {
        reloadExternalConfigsAndSpritesNow(announce: true)
    }

    @objc private func menuOpenWorkspaceFolder() {
        openWorkspaceFolderInFinder()
    }

    @objc private func menuQuitApp() {
        NSApplication.shared.terminate(nil)
    }
}
