import AppKit
import ConductorPetCore

public enum CanvasHitTarget: Equatable, Sendable {
    case none
    case character
    case customizePill
    case evacuatedPill
    case speechBubble
    case roomBackground
}

public final class PetCanvasView: NSView {
    public var animationState: PetAnimationState = .idle {
        didSet { if oldValue != animationState { needsDisplay = true } }
    }

    public var jumpHeight: CGFloat = 0 {
        didSet { if oldValue != jumpHeight { needsDisplay = true } }
    }

    public var frameIndex: Int = 0 {
        didSet { if oldValue != frameIndex { needsDisplay = true } }
    }

    public var facingRight: Bool = false {
        didSet { if oldValue != facingRight { needsDisplay = true } }
    }

    public var petScale: PetScale = .medium {
        didSet { if oldValue != petScale { needsDisplay = true } }
    }

    public var showRoom: Bool = true {
        didSet { if oldValue != showRoom { needsDisplay = true } }
    }

    public var viewportLayout: RoomViewportLayout = .gadget(scaleMultiplier: 3) {
        didSet { if oldValue != viewportLayout { needsDisplay = true } }
    }

    public var roomConfig: RoomConfig = .defaultRoom() {
        didSet { if oldValue != roomConfig { needsDisplay = true } }
    }

    public var workspace: DesktopPetWorkspace = DesktopPetWorkspace() {
        didSet { if oldValue != workspace { needsDisplay = true } }
    }

    public var spriteRevision: UInt64 = 0 {
        didSet { if oldValue != spriteRevision { needsDisplay = true } }
    }

    public var roomAmbientTick: Int = 0 {
        didSet { if oldValue != roomAmbientTick { needsDisplay = true } }
    }

    public var roomDateOverride: Date? {
        didSet { needsDisplay = true }
    }

    /// Character horizontal center in current `viewportLayout` pixel grid coordinates.
    public var characterRoomX: CGFloat = RoomLayoutAnchors.loungeSpotX {
        didSet {
            if abs(oldValue - characterRoomX) > 0.05 {
                needsDisplay = true
            }
        }
    }

    /// Optional character vertical foot coordinate in top-down `viewportLayout` pixel grid coordinates.
    /// Defaults to `viewportLayout.characterFootY` when `nil`.
    public var characterFootY: CGFloat? {
        didSet {
            if oldValue != characterFootY {
                needsDisplay = true
            }
        }
    }

    /// Cursor-follow horizontal sway lag offset in room pixel units.
    public var dragSwayOffsetX: CGFloat = 0.0 {
        didSet {
            if abs(oldValue - dragSwayOffsetX) > 0.04 {
                needsDisplay = true
            }
        }
    }

    /// Dangling struggle/bob vertical offset in room pixel units.
    public var dragBobOffsetY: CGFloat = 0.0 {
        didSet {
            if abs(oldValue - dragBobOffsetY) > 0.04 {
                needsDisplay = true
            }
        }
    }

    /// Projected landing surface `footY` directly below the character when airborne inside the room.
    public var projectedLandingFootY: CGFloat? {
        didSet {
            if oldValue != projectedLandingFootY {
                needsDisplay = true
            }
        }
    }

    /// Optional animated demo cursor position (in view points) used when rendering interactive demo videos/screenshots.
    public var demoCursorOverlay: (point: NSPoint, isPinching: Bool)? {
        didSet { needsDisplay = true }
    }

    /// When true, the girl has moved up to the macOS menu bar, leaving her room cozy & unattended.
    public var isEvacuatedToMenuBar: Bool = false {
        didSet { if oldValue != isEvacuatedToMenuBar { needsDisplay = true } }
    }

    public var speechMessage: PetSpeechMessage? {
        didSet { if oldValue != speechMessage { needsDisplay = true } }
    }

    public var bubbleAlpha: CGFloat = 0.0 {
        didSet {
            let clamped = max(0.0, min(1.0, bubbleAlpha))
            if abs(oldValue - clamped) > 0.005 {
                bubbleAlpha = clamped
                needsDisplay = true
            }
        }
    }

    // Room-window move callbacks (Gadget / Floating room background drag)
    public var onDragStarted: (() -> Void)?
    public var onDraggedToWindowOrigin: ((NSPoint) -> Void)?
    public var onDragEnded: (() -> Void)?

    // Girl pinch-up & carry callbacks (Gadget / Floating girl drag)
    public var onCharacterPinchStarted: ((NSPoint) -> Void)?
    public var onCharacterPinchUpdated: ((CGSize, NSPoint) -> Void)?
    public var onCharacterPinchEnded: (() -> Void)?

    // Click & menu callbacks
    public var onClicked: (() -> Void)?
    public var onCustomizeRoomRequested: (() -> Void)?
    public var onRecallFromMenuBarRequested: (() -> Void)?
    public var contextMenuProvider: (() -> NSMenu?)?

    private enum CanvasDragKind {
        case none
        case potentialCharacterPinch
        case potentialWindowMove
        case draggingCharacterPinch
        case draggingWindowMove
    }

    private var dragKind: CanvasDragKind = .none
    private var trackingArea: NSTrackingArea?
    private var mouseDownScreenPoint: NSPoint = .zero
    private var mouseDownWindowOrigin: NSPoint = .zero
    private var mouseDownLocalPoint: NSPoint = .zero
    private var currentBubbleRect: NSRect?
    private var currentCustomizePillRect: NSRect?
    private var currentEvacuatedPillRect: NSRect?

    override public init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        // Layer-backed GPU surface keeps the rendered pixel room cached in WindowServer memory
        // even while occluded behind full-screen/maximized apps, enabling 0ms zero-flicker reveal.
        self.wantsLayer = true
        self.layerContentsRedrawPolicy = .onSetNeedsDisplay
    }

    required public init?(coder: NSCoder) {
        super.init(coder: coder)
        self.wantsLayer = true
        self.layerContentsRedrawPolicy = .onSetNeedsDisplay
    }

    /// True whenever either the girl is being pinched/dragged or the room window is being dragged.
    public var isDraggingCharacter: Bool {
        dragKind == .draggingCharacterPinch || dragKind == .draggingWindowMove
    }

    public var isPinchDraggingGirl: Bool {
        dragKind == .draggingCharacterPinch
    }

    public static func recommendedCanvasSize(
        for scale: PetScale,
        showRoom: Bool = true,
        layout: RoomViewportLayout? = nil
    ) -> NSSize {
        if showRoom {
            let resolved = layout ?? .gadget(scaleMultiplier: scale.rawValue)
            return NSSize(width: resolved.canvasSize.width, height: resolved.canvasSize.height)
        } else {
            let sprite = scale.spritePointSize
            return NSSize(
                width: max(272.0, sprite.width + 44.0),
                height: sprite.height + 88.0
            )
        }
    }

    public var effectivePixelSize: CGFloat {
        showRoom ? viewportLayout.pixelSize : petScale.multiplier
    }

    public var effectiveFootY: CGFloat {
        characterFootY ?? viewportLayout.characterFootY
    }

    public var roomDrawRect: NSRect {
        if showRoom {
            if viewportLayout.isFullWallpaper {
                let drawnW = CGFloat(viewportLayout.gridWidth) * viewportLayout.pixelSize
                let drawnH = CGFloat(viewportLayout.gridHeight) * viewportLayout.pixelSize
                return NSRect(
                    x: floor((bounds.width - drawnW) * 0.5),
                    y: floor((bounds.height - drawnH) * 0.5),
                    width: drawnW,
                    height: drawnH
                )
            }
            let roomW = CGFloat(viewportLayout.gridWidth) * viewportLayout.pixelSize
            let roomH = CGFloat(viewportLayout.gridHeight) * viewportLayout.pixelSize
            let x = floor((bounds.width - roomW) * 0.5)
            return NSRect(x: x, y: 6.0, width: roomW, height: roomH)
        }
        return bounds
    }

    /// Exact integer-snapped 1:1 nearest-neighbor draw rect (`48 * px` square) for the chibi sprite.
    public var spriteDrawRect: NSRect {
        let px = effectivePixelSize
        let spriteSide = 48.0 * px
        if showRoom {
            let rr = roomDrawRect
            let clampedRoomX = min(viewportLayout.walkMaxX, max(viewportLayout.walkMinX, characterRoomX))
            let centerX = rr.minX + (clampedRoomX + dragSwayOffsetX) * px
            let renderedFootY = effectiveFootY + dragBobOffsetY - jumpHeight
            let feetFromRoomBottom = CGFloat(viewportLayout.gridHeight) - renderedFootY
            let y = rr.minY + (feetFromRoomBottom - 4.0) * px
            return NSRect(
                x: floor(centerX - spriteSide * 0.5),
                y: floor(y),
                width: spriteSide,
                height: spriteSide
            )
        } else {
            let x = floor((bounds.width - spriteSide) * 0.5 + dragSwayOffsetX * px)
            let y = max(0.0, floor(4.0 + (jumpHeight - dragBobOffsetY) * px))
            return NSRect(x: x, y: y, width: spriteSide, height: spriteSide)
        }
    }

    /// Tight hit-box around the character's actual opaque pixel silhouette.
    public var characterHitRect: NSRect {
        let m = effectivePixelSize
        let sr = spriteDrawRect
        return NSRect(
            x: sr.minX + 8.0 * m,
            y: sr.minY + 3.0 * m,
            width: 32.0 * m,
            height: 41.0 * m
        )
    }

    /// Interactive regions in view coordinates (empty in Full Wallpaper mode so the wallpaper window stays 100% click-through;
    /// character interaction in Full Wallpaper mode is handled by `PetCharacterHitWindow`).
    public var interactiveViewRects: [NSRect] {
        if showRoom && viewportLayout.isFullWallpaper {
            return []
        }
        if showRoom {
            return [roomDrawRect.insetBy(dx: 4.0, dy: 4.0)]
        }
        if isEvacuatedToMenuBar {
            return []
        }
        var rects = [characterHitRect]
        if bubbleAlpha > 0.18, let bubbleRect = currentBubbleRect {
            rects.append(bubbleRect)
        }
        return rects
    }

    public func classifyLocalPoint(_ localPoint: NSPoint) -> CanvasHitTarget {
        if let customRect = currentCustomizePillRect,
           customRect.insetBy(dx: -3.0, dy: -3.0).contains(localPoint) {
            return .customizePill
        }
        if isEvacuatedToMenuBar {
            if let recallRect = currentEvacuatedPillRect,
               recallRect.insetBy(dx: -4.0, dy: -4.0).contains(localPoint) {
                return .evacuatedPill
            }
            if showRoom && roomDrawRect.insetBy(dx: 4.0, dy: 4.0).contains(localPoint) {
                return .roomBackground
            }
            return .none
        }
        if characterHitRect.insetBy(dx: -4.0, dy: -4.0).contains(localPoint) {
            return .character
        }
        if bubbleAlpha > 0.18, let bubbleRect = currentBubbleRect, bubbleRect.contains(localPoint) {
            return .speechBubble
        }
        if showRoom && roomDrawRect.insetBy(dx: 4.0, dy: 4.0).contains(localPoint) {
            return .roomBackground
        }
        return .none
    }

    override public func acceptsFirstMouse(for event: NSEvent?) -> Bool {
        !(showRoom && viewportLayout.isFullWallpaper)
    }

    override public var isOpaque: Bool {
        false
    }

    override public func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let trackingArea {
            removeTrackingArea(trackingArea)
        }
        guard !(showRoom && viewportLayout.isFullWallpaper) else { return }
        let area = NSTrackingArea(
            rect: bounds,
            options: [.mouseMoved, .mouseEnteredAndExited, .activeAlways, .inVisibleRect],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        self.trackingArea = area
    }

    override public func mouseMoved(with event: NSEvent) {
        guard !(showRoom && viewportLayout.isFullWallpaper), !isDraggingCharacter else { return }
        let local = convert(event.locationInWindow, from: nil)
        switch classifyLocalPoint(local) {
        case .character:
            NSCursor.openHand.set()
        case .customizePill, .evacuatedPill:
            NSCursor.pointingHand.set()
        default:
            NSCursor.arrow.set()
        }
    }

    override public func mouseExited(with event: NSEvent) {
        if !isDraggingCharacter {
            NSCursor.arrow.set()
        }
    }

    override public func hitTest(_ point: NSPoint) -> NSView? {
        if showRoom && viewportLayout.isFullWallpaper {
            return nil
        }
        let local = convert(point, from: superview)
        for rect in interactiveViewRects where rect.contains(local) {
            return self
        }
        return nil
    }

    // MARK: - Mouse Interaction (Gadget / Floating Modes: Girl Pinch vs Room Window Drag)

    override public func mouseDown(with event: NSEvent) {
        guard let win = window, !(showRoom && viewportLayout.isFullWallpaper) else { return }
        mouseDownScreenPoint = NSEvent.mouseLocation
        mouseDownWindowOrigin = win.frame.origin
        mouseDownLocalPoint = convert(event.locationInWindow, from: nil)

        let target = classifyLocalPoint(mouseDownLocalPoint)
        if target == .character {
            dragKind = .potentialCharacterPinch
        } else {
            dragKind = .potentialWindowMove
        }
    }

    override public func mouseDragged(with event: NSEvent) {
        guard window != nil, !(showRoom && viewportLayout.isFullWallpaper) else { return }
        let currentScreen = NSEvent.mouseLocation
        let dx = currentScreen.x - mouseDownScreenPoint.x
        let dy = currentScreen.y - mouseDownScreenPoint.y

        if dragKind == .potentialCharacterPinch || dragKind == .potentialWindowMove {
            guard PetDragPhysicsEngine.shouldBeginDrag(
                from: mouseDownScreenPoint,
                to: currentScreen
            ) else {
                return
            }
            if dragKind == .potentialCharacterPinch {
                dragKind = .draggingCharacterPinch
                NSCursor.closedHand.set()
                onCharacterPinchStarted?(mouseDownWindowOrigin)
            } else {
                dragKind = .draggingWindowMove
                onDragStarted?()
            }
        }

        switch dragKind {
        case .draggingCharacterPinch:
            onCharacterPinchUpdated?(CGSize(width: dx, height: dy), mouseDownWindowOrigin)
        case .draggingWindowMove:
            let targetOrigin = NSPoint(
                x: mouseDownWindowOrigin.x + dx,
                y: mouseDownWindowOrigin.y + dy
            )
            onDraggedToWindowOrigin?(targetOrigin)
        default:
            break
        }
    }

    override public func mouseUp(with event: NSEvent) {
        guard !(showRoom && viewportLayout.isFullWallpaper) else { return }
        let upLocal = convert(event.locationInWindow, from: nil)
        let completedKind = dragKind
        dragKind = .none

        switch completedKind {
        case .draggingCharacterPinch:
            if classifyLocalPoint(upLocal) == .character {
                NSCursor.openHand.set()
            } else {
                NSCursor.arrow.set()
            }
            onCharacterPinchEnded?()
            return

        case .draggingWindowMove:
            onDragEnded?()
            return

        case .none, .potentialCharacterPinch, .potentialWindowMove:
            break
        }

        // Click handling (movement stayed strictly below dragThresholdPoints)
        if let customRect = currentCustomizePillRect,
           customRect.insetBy(dx: -3, dy: -3).contains(upLocal) || customRect.contains(mouseDownLocalPoint) {
            onCustomizeRoomRequested?()
            return
        }

        if isEvacuatedToMenuBar,
           let recallRect = currentEvacuatedPillRect,
           recallRect.insetBy(dx: -4, dy: -4).contains(upLocal) {
            onRecallFromMenuBarRequested?()
            return
        }

        if !isEvacuatedToMenuBar {
            if !showRoom || characterHitRect.insetBy(dx: -10, dy: -10).contains(upLocal)
                || (currentBubbleRect?.contains(upLocal) ?? false) {
                onClicked?()
            } else if event.clickCount >= 2 {
                onCustomizeRoomRequested?()
            } else {
                onClicked?()
            }
        }
    }

    override public func menu(for event: NSEvent) -> NSMenu? {
        if showRoom && viewportLayout.isFullWallpaper {
            return nil
        }
        return contextMenuProvider?()
    }

    // MARK: - Drawing

    override public func draw(_ dirtyRect: NSRect) {
        guard let nsCtx = NSGraphicsContext.current else { return }
        let cg = nsCtx.cgContext

        cg.clear(bounds)
        currentCustomizePillRect = nil
        currentEvacuatedPillRect = nil

        // 1. Draw customizable pixel-art room background (aspect-ratio-safe nearest-neighbor scaling)
        if showRoom {
            let rr = roomDrawRect
            if let customCG = PixelRoomRenderer.shared.loadCustomBackgroundCGImage(for: roomConfig, workspace: workspace) {
                cg.saveGState()
                cg.clip(to: rr)
                nsCtx.imageInterpolation = .none
                cg.interpolationQuality = .none
                cg.setShouldAntialias(false)
                let imgSize = CGSize(width: customCG.width, height: customCG.height)
                let fillRect = RoomAspectScaler.aspectFillRect(imageSize: imgSize, into: rr)
                cg.draw(customCG, in: fillRect)
                cg.restoreGState()
            } else if let roomCG = PixelRoomRenderer.shared.renderRoomCGImage(
                config: roomConfig,
                layout: viewportLayout,
                date: roomDateOverride ?? Date(),
                isWorkingActive: !isEvacuatedToMenuBar && animationState == .working,
                ambientTick: roomAmbientTick
            ) {
                cg.saveGState()
                nsCtx.imageInterpolation = .none
                cg.interpolationQuality = .none
                cg.setShouldAntialias(false)
                cg.draw(roomCG, in: rr)
                cg.restoreGState()
            }

            if !viewportLayout.isFullWallpaper {
                currentCustomizePillRect = drawCornerCustomizeBadge(in: rr, cg: cg)
            }

            if isEvacuatedToMenuBar {
                if !viewportLayout.isFullWallpaper {
                    currentEvacuatedPillRect = drawEvacuatedNoticePill(in: rr, cg: cg)
                }
                currentBubbleRect = nil
                return
            }

            // Projected pixel-art shadow on floor / furniture surface while she is lifted in the air
            drawProjectedLandingShadowIfNeeded(in: rr, cg: cg)
        } else if isEvacuatedToMenuBar {
            currentBubbleRect = nil
            return
        }

        // 2. Draw crisp nearest-neighbor pixel-art girl sprite at exact 1:1 pixel ratio with room
        if let spriteCG = SpriteBank.shared.frame(for: animationState, index: frameIndex) {
            let sr = spriteDrawRect
            cg.saveGState()
            nsCtx.imageInterpolation = .none
            cg.interpolationQuality = .none
            cg.setShouldAntialias(false)

            let shouldMirror = facingRight && (
                animationState == .walk ||
                animationState == .idle ||
                animationState == .pickedUp ||
                animationState == .falling ||
                animationState == .landing
            )
            if shouldMirror {
                cg.translateBy(x: sr.midX, y: sr.midY)
                cg.scaleBy(x: -1.0, y: 1.0)
                cg.translateBy(x: -sr.midX, y: -sr.midY)
            }

            cg.draw(spriteCG, in: sr)
            cg.restoreGState()
        }

        // 3. Draw floating speech bubble above her head
        if bubbleAlpha > 0.02, let message = speechMessage {
            currentBubbleRect = drawSpeechBubble(message: message, alpha: bubbleAlpha, in: cg)
        } else {
            currentBubbleRect = nil
        }

        // 4. Optional demo hand-cursor overlay for visual walkthrough exports
        if let cursor = demoCursorOverlay {
            drawDemoHandCursor(at: cursor.point, isPinching: cursor.isPinching, in: cg)
        }
    }

    private func drawProjectedLandingShadowIfNeeded(in roomRect: NSRect, cg: CGContext) {
        guard let shadowFootY = projectedLandingFootY else { return }
        let renderedFootY = effectiveFootY + dragBobOffsetY
        let liftPixels = shadowFootY - renderedFootY
        guard liftPixels > 1.2 else { return }

        let px = effectivePixelSize
        let clampedX = min(viewportLayout.walkMaxX, max(viewportLayout.walkMinX, characterRoomX))
        let shadowGridX = round(clampedX + dragSwayOffsetX * 0.45)
        let shrink = min(5.0, floor(liftPixels / 10.0))
        let halfSpan = max(4.0, 9.0 - shrink)
        let alphaFactor = max(0.35, 1.0 - min(0.60, liftPixels / 75.0))

        let feetFromBottom = CGFloat(viewportLayout.gridHeight) - round(shadowFootY)
        let baseY = floor(roomRect.minY + feetFromBottom * px)
        let centerX = floor(roomRect.minX + shadowGridX * px)

        let mainW = max(3.0 * px, (halfSpan * 2.0 - 4.0) * px)
        let mainRect = NSRect(x: floor(centerX - mainW * 0.5), y: baseY, width: mainW, height: px)
        let softW = max(2.0 * px, (halfSpan * 2.0 - 8.0) * px)
        let softRect = NSRect(x: floor(centerX - softW * 0.5), y: baseY - px, width: softW, height: px)

        cg.saveGState()
        cg.setShouldAntialias(false)
        NSColor(calibratedRed: 28.0 / 255.0, green: 18.0 / 255.0, blue: 44.0 / 255.0, alpha: 0.34 * alphaFactor).setFill()
        cg.fill(mainRect)
        NSColor(calibratedRed: 28.0 / 255.0, green: 18.0 / 255.0, blue: 44.0 / 255.0, alpha: 0.18 * alphaFactor).setFill()
        cg.fill(softRect)
        cg.restoreGState()
    }

    private func drawDemoHandCursor(at pt: NSPoint, isPinching: Bool, in cg: CGContext) {
        cg.saveGState()
        cg.setShouldAntialias(true)

        if isPinching {
            let ringRect = NSRect(x: pt.x - 15.0, y: pt.y - 15.0, width: 30.0, height: 30.0)
            let ring = NSBezierPath(ovalIn: ringRect)
            NSColor(calibratedRed: 1.0, green: 0.56, blue: 0.78, alpha: 0.28).setFill()
            ring.fill()
            NSColor(calibratedRed: 1.0, green: 0.86, blue: 0.42, alpha: 0.92).setStroke()
            ring.lineWidth = 1.8
            ring.stroke()
        }

        // Classic crisp macOS pointer arrow shifted slightly right/down from hotspot `pt`
        // so it points cleanly at her collar without covering the speech bubble above her head.
        let arrow = NSBezierPath()
        arrow.move(to: pt)
        arrow.line(to: NSPoint(x: pt.x, y: pt.y - 19.0))
        arrow.line(to: NSPoint(x: pt.x + 5.0, y: pt.y - 14.5))
        arrow.line(to: NSPoint(x: pt.x + 8.5, y: pt.y - 22.0))
        arrow.line(to: NSPoint(x: pt.x + 11.5, y: pt.y - 20.5))
        arrow.line(to: NSPoint(x: pt.x + 8.0, y: pt.y - 13.2))
        arrow.line(to: NSPoint(x: pt.x + 14.0, y: pt.y - 13.2))
        arrow.close()

        let shadow = NSShadow()
        shadow.shadowColor = NSColor(calibratedWhite: 0.0, alpha: 0.45)
        shadow.shadowBlurRadius = 3.5
        shadow.shadowOffset = NSSize(width: 0, height: -1.5)
        shadow.set()

        NSColor.white.setFill()
        arrow.fill()
        NSColor(calibratedWhite: 0.12, alpha: 0.95).setStroke()
        arrow.lineWidth = 1.4
        arrow.stroke()
        cg.restoreGState()
    }

    private func drawCornerCustomizeBadge(in roomRect: NSRect, cg: CGContext) -> NSRect {
        let label = "🎨 部屋カスタム"
        let attrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 10.0, weight: .semibold),
            .foregroundColor: NSColor(calibratedWhite: 0.98, alpha: 0.94)
        ]
        let size = (label as NSString).size(withAttributes: attrs)
        let pillW = ceil(size.width) + 14.0
        let pillH: CGFloat = 19.0
        let pillRect = NSRect(
            x: roomRect.maxX - pillW - 10.0,
            y: roomRect.maxY - pillH - 9.0,
            width: pillW,
            height: pillH
        )

        cg.saveGState()
        cg.setShouldAntialias(true)
        let path = NSBezierPath(roundedRect: pillRect, xRadius: 9.5, yRadius: 9.5)
        NSColor(calibratedRed: 0.12, green: 0.13, blue: 0.22, alpha: 0.66).setFill()
        path.fill()
        NSColor(calibratedWhite: 1.0, alpha: 0.24).setStroke()
        path.lineWidth = 1.0
        path.stroke()
        (label as NSString).draw(
            at: NSPoint(x: pillRect.minX + 7.0, y: pillRect.minY + 3.0),
            withAttributes: attrs
        )
        cg.restoreGState()
        return pillRect
    }

    private func drawEvacuatedNoticePill(in roomRect: NSRect, cg: CGContext) -> NSRect {
        let label = "🐾 メニューバーへ移動中（クリックで戻る）"
        let attrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 11.0, weight: .bold),
            .foregroundColor: NSColor(calibratedWhite: 0.98, alpha: 0.96)
        ]
        let size = (label as NSString).size(withAttributes: attrs)
        let pillW = ceil(size.width) + 20.0
        let pillH: CGFloat = 24.0
        let pillRect = NSRect(
            x: floor(roomRect.midX - pillW * 0.5),
            y: roomRect.minY + 16.0,
            width: pillW,
            height: pillH
        )

        cg.saveGState()
        cg.setShouldAntialias(true)
        let path = NSBezierPath(roundedRect: pillRect, xRadius: 12.0, yRadius: 12.0)
        NSColor(calibratedRed: 0.14, green: 0.16, blue: 0.28, alpha: 0.84).setFill()
        path.fill()
        NSColor(calibratedRed: 0.38, green: 0.80, blue: 0.98, alpha: 0.85).setStroke()
        path.lineWidth = 1.4
        path.stroke()
        (label as NSString).draw(
            at: NSPoint(x: pillRect.minX + 10.0, y: pillRect.minY + 4.5),
            withAttributes: attrs
        )
        cg.restoreGState()
        return pillRect
    }

    private func drawSpeechBubble(
        message: PetSpeechMessage,
        alpha: CGFloat,
        in cg: CGContext
    ) -> NSRect {
        let lines = message.text
            .split(separator: "\n", omittingEmptySubsequences: false)
            .map(String.init)
        let primaryText = lines.first ?? message.text
        let secondaryText = lines.count > 1 ? lines.dropFirst().joined(separator: " ") : nil

        let isFull = showRoom && viewportLayout.isFullWallpaper
        let titleFont = NSFont.systemFont(ofSize: isFull ? 13.0 : 12.0, weight: .bold)
        let subFont = NSFont.systemFont(ofSize: isFull ? 11.5 : 11.0, weight: .medium)

        let paragraph = NSMutableParagraphStyle()
        paragraph.lineBreakMode = .byTruncatingTail
        paragraph.alignment = .left

        let titleColor = NSColor(calibratedRed: 0.14, green: 0.12, blue: 0.22, alpha: alpha)
        let subColor = NSColor(calibratedRed: 0.28, green: 0.26, blue: 0.38, alpha: alpha)

        let titleAttrs: [NSAttributedString.Key: Any] = [
            .font: titleFont,
            .foregroundColor: titleColor,
            .paragraphStyle: paragraph
        ]
        let subAttrs: [NSAttributedString.Key: Any] = [
            .font: subFont,
            .foregroundColor: subColor,
            .paragraphStyle: paragraph
        ]

        let maxAllowedBubbleW = min(isFull ? 300.0 : 260.0, bounds.width - 28.0)
        let maxTextWidth = maxAllowedBubbleW - 28.0
        let titleSize = (primaryText as NSString).size(withAttributes: titleAttrs)
        let subSize = secondaryText.map { ($0 as NSString).size(withAttributes: subAttrs) } ?? .zero

        let contentWidth = min(maxTextWidth, ceil(max(titleSize.width, subSize.width)) + 10.0)
        let hPad: CGFloat = 12.0
        let vPad: CGFloat = 8.0
        let lineGap: CGFloat = secondaryText == nil ? 0.0 : 3.0
        let textHeight = ceil(titleSize.height) + (secondaryText == nil ? 0.0 : ceil(subSize.height) + lineGap)

        let bubbleWidth = max(116.0, contentWidth + hPad * 2.0)
        let bubbleHeight = textHeight + vPad * 2.0
        let tailHeight: CGFloat = 7.0

        let sr = spriteDrawRect
        let anchorX = sr.midX
        let headTopY = sr.maxY - 4.0 * effectivePixelSize

        let minBoundX: CGFloat = showRoom ? (roomDrawRect.minX + 14.0) : 8.0
        let maxBoundX: CGFloat = showRoom ? (roomDrawRect.maxX - bubbleWidth - 14.0) : (bounds.width - bubbleWidth - 8.0)
        let topMenuClearance: CGFloat = isFull ? 44.0 : 10.0
        let maxBoundY: CGFloat = showRoom ? (roomDrawRect.maxY - bubbleHeight - topMenuClearance) : (bounds.height - bubbleHeight - 6.0)

        let bubbleX = floor(min(max(minBoundX, anchorX - bubbleWidth * 0.5), max(minBoundX, maxBoundX)))
        let bubbleY = min(maxBoundY, headTopY + tailHeight + 2.0)
        let bubbleRect = NSRect(x: bubbleX, y: bubbleY, width: bubbleWidth, height: bubbleHeight)

        let accent = Self.accentColor(for: message.tone, alpha: alpha)
        let bgFill = NSColor(calibratedRed: 0.995, green: 0.99, blue: 1.0, alpha: 0.96 * alpha)

        let path = Self.makeBubblePath(
            rect: bubbleRect,
            cornerRadius: 11.0,
            tailTipX: anchorX,
            tailHeight: tailHeight
        )

        cg.saveGState()
        cg.setShouldAntialias(true)

        let shadow = NSShadow()
        shadow.shadowColor = NSColor(calibratedWhite: 0.08, alpha: 0.24 * alpha)
        shadow.shadowBlurRadius = 9.0
        shadow.shadowOffset = NSSize(width: 0, height: -2)
        shadow.set()

        bgFill.setFill()
        path.fill()
        cg.restoreGState()

        cg.saveGState()
        cg.setShouldAntialias(true)
        accent.setStroke()
        path.lineWidth = 1.8
        path.stroke()

        let stripeRect = NSRect(
            x: bubbleRect.minX + 6.0,
            y: bubbleRect.minY + 7.0,
            width: 3.0,
            height: bubbleRect.height - 14.0
        )
        let stripePath = NSBezierPath(roundedRect: stripeRect, xRadius: 1.5, yRadius: 1.5)
        accent.withAlphaComponent(0.85 * alpha).setFill()
        stripePath.fill()

        let textX = bubbleRect.minX + hPad + 3.0
        let textMaxW = bubbleRect.width - hPad * 2.0 - 2.0
        if let secondaryText {
            let subRect = NSRect(
                x: textX,
                y: bubbleRect.minY + vPad - 1.0,
                width: textMaxW,
                height: ceil(subSize.height) + 2.0
            )
            (secondaryText as NSString).draw(in: subRect, withAttributes: subAttrs)

            let titleRect = NSRect(
                x: textX,
                y: subRect.maxY + lineGap - 2.0,
                width: textMaxW,
                height: ceil(titleSize.height) + 2.0
            )
            (primaryText as NSString).draw(in: titleRect, withAttributes: titleAttrs)
        } else {
            let titleRect = NSRect(
                x: textX,
                y: bubbleRect.minY + floor((bubbleRect.height - ceil(titleSize.height)) * 0.5) - 1.0,
                width: textMaxW,
                height: ceil(titleSize.height) + 2.0
            )
            (primaryText as NSString).draw(in: titleRect, withAttributes: titleAttrs)
        }

        cg.restoreGState()
        return bubbleRect.insetBy(dx: -2, dy: -tailHeight)
    }

    private static func accentColor(for tone: PetBubbleTone, alpha: CGFloat) -> NSColor {
        switch tone {
        case .working:
            return NSColor(calibratedRed: 0.18, green: 0.65, blue: 0.88, alpha: alpha)
        case .notify:
            return NSColor(calibratedRed: 0.95, green: 0.34, blue: 0.54, alpha: alpha)
        case .urgent:
            return NSColor(calibratedRed: 0.92, green: 0.24, blue: 0.30, alpha: alpha)
        case .calm:
            return NSColor(calibratedRed: 0.52, green: 0.48, blue: 0.76, alpha: alpha)
        case .sleep:
            return NSColor(calibratedRed: 0.44, green: 0.56, blue: 0.88, alpha: alpha)
        }
    }

    private static func makeBubblePath(
        rect: NSRect,
        cornerRadius r: CGFloat,
        tailTipX: CGFloat,
        tailHeight: CGFloat
    ) -> NSBezierPath {
        let path = NSBezierPath()
        let minX = rect.minX
        let maxX = rect.maxX
        let minY = rect.minY
        let maxY = rect.maxY
        let tailHalfW: CGFloat = 6.0
        let clampedTipX = max(minX + r + tailHalfW + 4.0, min(maxX - r - tailHalfW - 4.0, tailTipX))

        path.move(to: NSPoint(x: minX + r, y: minY))
        path.line(to: NSPoint(x: clampedTipX - tailHalfW, y: minY))
        path.line(to: NSPoint(x: clampedTipX, y: minY - tailHeight))
        path.line(to: NSPoint(x: clampedTipX + tailHalfW, y: minY))
        path.line(to: NSPoint(x: maxX - r, y: minY))
        path.appendArc(
            withCenter: NSPoint(x: maxX - r, y: minY + r),
            radius: r,
            startAngle: 270,
            endAngle: 360
        )
        path.line(to: NSPoint(x: maxX, y: maxY - r))
        path.appendArc(
            withCenter: NSPoint(x: maxX - r, y: maxY - r),
            radius: r,
            startAngle: 0,
            endAngle: 90
        )
        path.line(to: NSPoint(x: minX + r, y: maxY))
        path.appendArc(
            withCenter: NSPoint(x: minX + r, y: maxY - r),
            radius: r,
            startAngle: 90,
            endAngle: 180
        )
        path.line(to: NSPoint(x: minX, y: minY + r))
        path.appendArc(
            withCenter: NSPoint(x: minX + r, y: minY + r),
            radius: r,
            startAngle: 180,
            endAngle: 270
        )
        path.close()
        return path
    }
}
