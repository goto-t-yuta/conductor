import AppKit
import ConductorPetCore
import CoreGraphics

public final class PetOverlayWindow: NSPanel {
    private var currentDisplayMode: PetDisplayMode
    private var currentJoinAllSpaces: Bool

    public init(contentRect: NSRect, displayMode: PetDisplayMode, joinAllSpaces: Bool) {
        self.currentDisplayMode = displayMode
        self.currentJoinAllSpaces = joinAllSpaces

        super.init(
            contentRect: contentRect,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )

        self.isOpaque = false
        self.backgroundColor = .clear
        self.hasShadow = false
        self.canHide = false
        self.isFloatingPanel = (displayMode == .floating)
        self.hidesOnDeactivate = false
        self.isExcludedFromWindowsMenu = true
        self.isMovableByWindowBackground = false
        self.acceptsMouseMovedEvents = true
        self.titleVisibility = .hidden
        self.titlebarAppearsTransparent = true
        self.animationBehavior = .none

        self.applyDisplayMode(displayMode)
    }

    public static func characterHitWindowLevelRawValue() -> Int {
        let desktopWallpaperBase = Int(CGWindowLevelForKey(.desktopWindow))
        let desktopIconsLevel = Int(CGWindowLevelForKey(.desktopIconWindow))
        return max(desktopWallpaperBase + 2, desktopIconsLevel + 1)
    }

    public static func fullWallpaperWindowLevelRawValue() -> Int {
        let desktopWallpaperBase = Int(CGWindowLevelForKey(.desktopWindow))
        let desktopIconsLevel = Int(CGWindowLevelForKey(.desktopIconWindow))
        return max(desktopWallpaperBase + 2, desktopIconsLevel - 1)
    }

    public func applyDisplayMode(_ mode: PetDisplayMode) {
        self.currentDisplayMode = mode

        switch mode {
        case .fullWallpaperRoom:
            self.isFloatingPanel = false
            // Strictly above macOS wallpaper (`desktopWindow + 1`), and strictly BELOW Finder desktop icons (`desktopIconWindow`),
            // completely click-through so Finder desktop icons, drag-selection, and right-click context menus work natively.
            self.level = NSWindow.Level(rawValue: Self.fullWallpaperWindowLevelRawValue())
            self.ignoresMouseEvents = true

        case .gadgetRoom:
            self.isFloatingPanel = false
            // Small desktop diorama widget sitting just above desktop icons and strictly below all normal windows (0).
            self.level = NSWindow.Level(rawValue: Self.characterHitWindowLevelRawValue())

        case .floating:
            self.isFloatingPanel = true
            self.level = .floating
        }

        // Refresh collectionBehavior because desktop-layer windows must NOT carry `.fullScreenAuxiliary`
        // (which causes macOS WindowServer to delay re-attaching the window by ~1s when swiping back from fullscreen spaces).
        self.updateSpacesBehavior(joinAllSpaces: currentJoinAllSpaces)
    }

    public func updateSpacesBehavior(joinAllSpaces: Bool) {
        self.currentJoinAllSpaces = joinAllSpaces

        if currentDisplayMode.isDesktopBackgroundLayer {
            // Stationary + ignoresCycle ensures Show Desktop (F11 / 4-finger spread) and Mission Control
            // never push the room offscreen, and omitting `.fullScreenAuxiliary` keeps the room pre-composited
            // on every desktop Space with zero delay when returning to the desktop.
            if joinAllSpaces {
                self.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
            } else {
                self.collectionBehavior = [.moveToActiveSpace, .stationary, .ignoresCycle]
            }
        } else {
            // Floating mode may appear over full-screen apps as an auxiliary overlay
            if joinAllSpaces {
                self.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
            } else {
                self.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary, .stationary, .ignoresCycle]
            }
        }
    }

    override public var canBecomeKey: Bool {
        !currentDisplayMode.isFullScreenWallpaper
    }

    override public var canBecomeMain: Bool {
        false
    }
}

/// Dedicated tiny transparent hit-capture panel used ONLY in `fullWallpaperRoom` mode.
/// Tracks the girl's tight `characterHitRect` strictly above Finder desktop icons and below normal windows,
/// leaving 99% of the desktop wallpaper room completely click-through for Finder icons and desktop right-click.
public final class PetCharacterHitWindow: NSPanel {
    private var currentJoinAllSpaces: Bool
    private var isElevatedForPopover: Bool = false

    public init(contentRect: NSRect, joinAllSpaces: Bool) {
        self.currentJoinAllSpaces = joinAllSpaces

        super.init(
            contentRect: contentRect,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )

        self.isOpaque = false
        self.backgroundColor = .clear
        self.hasShadow = false
        self.canHide = false
        self.isFloatingPanel = false
        self.hidesOnDeactivate = false
        self.isExcludedFromWindowsMenu = true
        self.isMovableByWindowBackground = false
        self.acceptsMouseMovedEvents = true
        self.ignoresMouseEvents = false
        self.titleVisibility = .hidden
        self.titlebarAppearsTransparent = true
        self.animationBehavior = .none
        self.applyHitWindowLevel(elevatedForPopover: false)
    }

    public func applyHitWindowLevel(elevatedForPopover: Bool) {
        self.isElevatedForPopover = elevatedForPopover
        if elevatedForPopover {
            self.isFloatingPanel = true
            self.level = .floating
        } else {
            self.isFloatingPanel = false
            self.level = NSWindow.Level(rawValue: PetOverlayWindow.characterHitWindowLevelRawValue())
        }
        self.updateSpacesBehavior(joinAllSpaces: currentJoinAllSpaces)
    }

    public func updateSpacesBehavior(joinAllSpaces: Bool) {
        self.currentJoinAllSpaces = joinAllSpaces
        if isElevatedForPopover {
            if joinAllSpaces {
                self.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
            } else {
                self.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary, .stationary, .ignoresCycle]
            }
        } else {
            // Omit `.fullScreenAuxiliary` on the desktop-layer hit window as well for 0ms Space-swipe reveal
            if joinAllSpaces {
                self.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
            } else {
                self.collectionBehavior = [.moveToActiveSpace, .stationary, .ignoresCycle]
            }
        }
    }

    override public var canBecomeKey: Bool {
        true
    }

    override public var canBecomeMain: Bool {
        false
    }
}

/// Transparent mouse-capture view covering solely the girl's silhouette inside `PetCharacterHitWindow`.
public final class PetHitCaptureView: NSView {
    public var onPinchDragStarted: (() -> Void)?
    public var onPinchDragUpdated: ((CGSize) -> Void)?
    public var onPinchDragEnded: (() -> Void)?
    public var onClicked: (() -> Void)?
    public var contextMenuProvider: (() -> NSMenu?)?

    public private(set) var isPinchDragging: Bool = false
    private var mouseDownScreenPoint: NSPoint = .zero
    private var trackingArea: NSTrackingArea?

    override public var isOpaque: Bool {
        false
    }

    override public func acceptsFirstMouse(for event: NSEvent?) -> Bool {
        true
    }

    override public func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let trackingArea {
            removeTrackingArea(trackingArea)
        }
        let area = NSTrackingArea(
            rect: bounds,
            options: [.mouseEnteredAndExited, .cursorUpdate, .activeAlways, .inVisibleRect],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        self.trackingArea = area
    }

    override public func cursorUpdate(with event: NSEvent) {
        if isPinchDragging {
            NSCursor.closedHand.set()
        } else {
            NSCursor.openHand.set()
        }
    }

    override public func mouseEntered(with event: NSEvent) {
        if !isPinchDragging {
            NSCursor.openHand.set()
        }
    }

    override public func mouseExited(with event: NSEvent) {
        if !isPinchDragging {
            NSCursor.arrow.set()
        }
    }

    override public func mouseDown(with event: NSEvent) {
        mouseDownScreenPoint = NSEvent.mouseLocation
        isPinchDragging = false
    }

    override public func mouseDragged(with event: NSEvent) {
        let currentScreen = NSEvent.mouseLocation
        if !isPinchDragging {
            guard PetDragPhysicsEngine.shouldBeginDrag(
                from: mouseDownScreenPoint,
                to: currentScreen
            ) else {
                return
            }
            isPinchDragging = true
            NSCursor.closedHand.set()
            onPinchDragStarted?()
        }

        let delta = CGSize(
            width: currentScreen.x - mouseDownScreenPoint.x,
            height: currentScreen.y - mouseDownScreenPoint.y
        )
        onPinchDragUpdated?(delta)
    }

    override public func mouseUp(with event: NSEvent) {
        if isPinchDragging {
            isPinchDragging = false
            NSCursor.openHand.set()
            onPinchDragEnded?()
        } else {
            onClicked?()
        }
    }

    override public func menu(for event: NSEvent) -> NSMenu? {
        contextMenuProvider?()
    }

    override public func draw(_ dirtyRect: NSRect) {
        // Draw an imperceptible alpha=0.014 fill so macOS WindowServer (> 1/255 alpha threshold)
        // reliably delivers mouse events across the girl's tight hit rectangle.
        NSColor(calibratedWhite: 0.5, alpha: 0.014).setFill()
        NSBezierPath(roundedRect: bounds, xRadius: 10.0, yRadius: 10.0).fill()
    }
}
