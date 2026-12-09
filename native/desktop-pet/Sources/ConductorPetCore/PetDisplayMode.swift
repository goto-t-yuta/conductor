import CoreGraphics
import Foundation

public enum PetDisplayMode: String, CaseIterable, Codable, Equatable, Sendable {
    case fullWallpaperRoom = "full_wallpaper_room"
    case gadgetRoom = "gadget_room"
    case floating = "floating"

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        if let exact = PetDisplayMode(rawValue: raw) {
            self = exact
        } else if raw == "desktop_background" {
            self = .gadgetRoom
        } else {
            self = .fullWallpaperRoom
        }
    }

    public static func fromStoredString(_ raw: String?) -> PetDisplayMode {
        guard let raw else { return .fullWallpaperRoom }
        if let exact = PetDisplayMode(rawValue: raw) {
            return exact
        }
        if raw == "desktop_background" {
            return .gadgetRoom
        }
        return .fullWallpaperRoom
    }

    public var labelJA: String {
        switch self {
        case .fullWallpaperRoom:
            return "フル壁紙ルーム（画面全体・デフォルト）"
        case .gadgetRoom:
            return "ガジェットルーム（小さめの箱庭部屋）"
        case .floating:
            return "前面モード（Floating）"
        }
    }

    public var shortLabelJA: String {
        switch self {
        case .fullWallpaperRoom:
            return "フル壁紙"
        case .gadgetRoom:
            return "箱庭"
        case .floating:
            return "前面"
        }
    }

    public var isDesktopBackgroundLayer: Bool {
        switch self {
        case .fullWallpaperRoom, .gadgetRoom:
            return true
        case .floating:
            return false
        }
    }

    public var isFullScreenWallpaper: Bool {
        self == .fullWallpaperRoom
    }

    public var cycled: PetDisplayMode {
        switch self {
        case .fullWallpaperRoom:
            return .gadgetRoom
        case .gadgetRoom:
            return .floating
        case .floating:
            return .fullWallpaperRoom
        }
    }
}

/// Computes exact integer-scaled 1:1 pixel-art room dimensions and furniture station coordinates
/// so pixel art never blurs or stretches across any screen aspect ratio.
public struct RoomViewportLayout: Equatable, Sendable {
    public let isFullWallpaper: Bool
    public let gridWidth: Int
    public let gridHeight: Int
    /// Integer point size of 1 room/sprite pixel (guarantees 1:1 square pixels & crisp nearest-neighbor scaling).
    public let pixelSize: CGFloat
    public let canvasSize: CGSize
    public let roomDrawRectInView: CGRect

    // Vertical architecture lines in top-down pixel grid coordinates (0 ..< gridHeight)
    public let ceilingTopY: Int
    public let floorTopY: Int
    public let floorBottomY: Int
    public let characterFootY: CGFloat

    // Horizontal walking bounds & station anchors in pixel grid coordinates (0 ..< gridWidth)
    public let walkMinX: CGFloat
    public let walkMaxX: CGFloat
    public let bookshelfSpotX: CGFloat
    public let windowSpotX: CGFloat
    public let rugCatSpotX: CGFloat
    public let loungeSpotX: CGFloat
    public let deskSpotX: CGFloat

    public static func gadget(scaleMultiplier: Int) -> RoomViewportLayout {
        let m = CGFloat(max(1, scaleMultiplier))
        let gw = 192
        let gh = 112
        let roomSize = CGSize(width: CGFloat(gw) * m, height: CGFloat(gh) * m)
        let canvasSize = CGSize(width: roomSize.width + 16.0, height: roomSize.height + 16.0)
        let drawRect = CGRect(
            x: floor((canvasSize.width - roomSize.width) * 0.5),
            y: 6.0,
            width: roomSize.width,
            height: roomSize.height
        )
        return RoomViewportLayout(
            isFullWallpaper: false,
            gridWidth: gw,
            gridHeight: gh,
            pixelSize: m,
            canvasSize: canvasSize,
            roomDrawRectInView: drawRect,
            ceilingTopY: 4,
            floorTopY: 76,
            floorBottomY: 107,
            characterFootY: 99.0,
            walkMinX: 28.0,
            walkMaxX: 160.0,
            bookshelfSpotX: 32.0,
            windowSpotX: 70.0,
            rugCatSpotX: 84.0,
            loungeSpotX: 115.0,
            deskSpotX: 154.0
        )
    }

    public static func fullWallpaper(
        screenFrame: CGRect,
        visibleFrame: CGRect,
        scaleMultiplier: Int
    ) -> RoomViewportLayout {
        let safeW = max(640.0, screenFrame.width)
        let safeH = max(420.0, screenFrame.height)

        // Map scale (2x..5x) to crisp integer pixel zoom (3pt..6pt per pixel)
        let zoomInt = max(2, min(7, scaleMultiplier + 1))
        let px = CGFloat(zoomInt)

        // Cover 100% of screenFrame using exact 1:1 square pixels (no stretching)
        let gw = max(200, Int(ceil(safeW / px)))
        let gh = max(130, Int(ceil(safeH / px)))

        let drawnW = CGFloat(gw) * px
        let drawnH = CGFloat(gh) * px
        let drawRect = CGRect(
            x: floor((safeW - drawnW) * 0.5),
            y: floor((safeH - drawnH) * 0.5),
            width: drawnW,
            height: drawnH
        )

        let topMenuBarPts = max(0.0, screenFrame.maxY - visibleFrame.maxY)
        let bottomDockPts = max(0.0, visibleFrame.minY - screenFrame.minY)

        let menuDots = min(20, max(6, Int(ceil(topMenuBarPts / px))))
        let dockDots = min(gh / 4, max(6, Int(ceil(bottomDockPts / px))))

        let usableBottom = gh - dockDots
        let floorDepth = max(40, min(76, Int(round(Double(gh) * 0.27))))
        let floorTop = max(menuDots + 76, usableBottom - floorDepth + 6)
        let footY = CGFloat(min(gh - 5, max(floorTop + 14, usableBottom - 4)))

        let w = CGFloat(gw)
        let margin: CGFloat = 34.0
        let minWalk = margin
        let maxWalk = max(minWalk + 40.0, w - margin)

        return RoomViewportLayout(
            isFullWallpaper: true,
            gridWidth: gw,
            gridHeight: gh,
            pixelSize: px,
            canvasSize: CGSize(width: safeW, height: safeH),
            roomDrawRectInView: drawRect,
            ceilingTopY: menuDots,
            floorTopY: floorTop,
            floorBottomY: gh - 1,
            characterFootY: footY,
            walkMinX: minWalk,
            walkMaxX: maxWalk,
            bookshelfSpotX: round(max(minWalk, w * 0.16)),
            windowSpotX: round(w * 0.36),
            rugCatSpotX: round(w * 0.43),
            loungeSpotX: round(w * 0.61),
            deskSpotX: round(min(maxWalk, w * 0.82))
        )
    }

    public func patrolSpots(for config: RoomConfig) -> [CGFloat] {
        var spots: [CGFloat] = []
        if config.furniture.hasBookshelf || config.furniture.hasAquarium {
            spots.append(bookshelfSpotX)
        }
        if config.furniture.hasWindow {
            spots.append(windowSpotX)
        }
        if config.furniture.hasRug || config.furniture.hasCat {
            spots.append(rugCatSpotX)
        }
        if config.furniture.loungeType != .none {
            spots.append(loungeSpotX)
        }
        if config.furniture.hasDesk {
            spots.append(deskSpotX)
        }
        return spots.isEmpty ? [walkMinX + 24.0, walkMaxX - 24.0] : spots
    }
}

public enum RoomAspectScaler {
    /// Computes an aspect-preserving `Aspect-Fill` rect centered inside `targetRect`
    /// so custom PNG room backgrounds never stretch or distort.
    public static func aspectFillRect(imageSize: CGSize, into targetRect: CGRect) -> CGRect {
        guard imageSize.width > 0, imageSize.height > 0,
              targetRect.width > 0, targetRect.height > 0 else {
            return targetRect
        }
        let scale = max(targetRect.width / imageSize.width, targetRect.height / imageSize.height)
        let scaledW = round(imageSize.width * scale)
        let scaledH = round(imageSize.height * scale)
        let originX = floor(targetRect.midX - scaledW * 0.5)
        let originY = floor(targetRect.midY - scaledH * 0.5)
        return CGRect(x: originX, y: originY, width: scaledW, height: scaledH)
    }
}

public struct DesktopOcclusionMetrics: Equatable, Sendable {
    public let screenCoverageRatio: Double
    public let roomCoverageRatio: Double
    public let hasFullscreenWindow: Bool

    public init(
        screenCoverageRatio: Double,
        roomCoverageRatio: Double,
        hasFullscreenWindow: Bool
    ) {
        self.screenCoverageRatio = min(1.0, max(0.0, screenCoverageRatio))
        self.roomCoverageRatio = min(1.0, max(0.0, roomCoverageRatio))
        self.hasFullscreenWindow = hasFullscreenWindow
    }

    public static let clear = DesktopOcclusionMetrics(
        screenCoverageRatio: 0.0,
        roomCoverageRatio: 0.0,
        hasFullscreenWindow: false
    )
}

public enum MenuBarEvacuationReason: String, Equatable, Sendable {
    case none
    case manual
    case fullscreen
    case desktopCovered

    public var labelJA: String {
        switch self {
        case .none:
            return "お部屋に滞在"
        case .manual:
            return "手動でメニューバー退避中"
        case .fullscreen:
            return "フルスクリーン作業中のためメニューバー移動中"
        case .desktopCovered:
            return "デスクトップが隠れているためメニューバー移動中"
        }
    }
}

public struct MenuBarPlacementDecision: Equatable, Sendable {
    public let shouldStayInMenuBar: Bool
    public let reason: MenuBarEvacuationReason

    public init(shouldStayInMenuBar: Bool, reason: MenuBarEvacuationReason) {
        self.shouldStayInMenuBar = shouldStayInMenuBar
        self.reason = reason
    }
}

/// Determines whether the desktop room canvas should actively animate or suspend room redraws to save energy
/// while keeping the room window permanently stationed on the desktop layer for 0ms instant reveal.
public struct RoomRenderPowerState: Equatable, Sendable {
    public let keepRoomWindowOrderedOnDesktop: Bool
    public let shouldRenderGirlInRoom: Bool
    public let shouldAnimateRoomCanvas: Bool
    public let animationTickInterval: TimeInterval

    public static func resolve(
        isPetVisible: Bool,
        isInMenuBar: Bool,
        isRoomWindowOccluded: Bool
    ) -> RoomRenderPowerState {
        guard isPetVisible else {
            return RoomRenderPowerState(
                keepRoomWindowOrderedOnDesktop: false,
                shouldRenderGirlInRoom: false,
                shouldAnimateRoomCanvas: false,
                animationTickInterval: 0.25
            )
        }

        // Room window ALWAYS stays ordered on the desktop layer (never orderOut on evacuation)
        // so returning to desktop reveals the cached GPU layer in 0ms without original-wallpaper flash.
        let renderGirlInRoom = !isInMenuBar
        let animateRoom = !isInMenuBar && !isRoomWindowOccluded
        let interval: TimeInterval = animateRoom ? (1.0 / 30.0) : 0.10

        return RoomRenderPowerState(
            keepRoomWindowOrderedOnDesktop: true,
            shouldRenderGirlInRoom: renderGirlInRoom,
            shouldAnimateRoomCanvas: animateRoom,
            animationTickInterval: interval
        )
    }
}

public struct MenuBarEvacuationEvaluator: Sendable {
    public let enterScreenCoverageThreshold: Double
    public let exitScreenCoverageThreshold: Double
    public let enterRoomCoverageThreshold: Double
    public let exitRoomCoverageThreshold: Double

    public init(
        enterScreenCoverageThreshold: Double = 0.72,
        exitScreenCoverageThreshold: Double = 0.60,
        enterRoomCoverageThreshold: Double = 0.65,
        exitRoomCoverageThreshold: Double = 0.45
    ) {
        self.enterScreenCoverageThreshold = enterScreenCoverageThreshold
        self.exitScreenCoverageThreshold = exitScreenCoverageThreshold
        self.enterRoomCoverageThreshold = enterRoomCoverageThreshold
        self.exitRoomCoverageThreshold = exitRoomCoverageThreshold
    }

    public func evaluate(
        displayMode: PetDisplayMode,
        autoEvacuateEnabled: Bool,
        manualEvacuateActive: Bool,
        currentlyInMenuBar: Bool,
        metrics: DesktopOcclusionMetrics
    ) -> MenuBarPlacementDecision {
        if manualEvacuateActive {
            return MenuBarPlacementDecision(shouldStayInMenuBar: true, reason: .manual)
        }

        guard autoEvacuateEnabled else {
            return MenuBarPlacementDecision(shouldStayInMenuBar: false, reason: .none)
        }

        if metrics.hasFullscreenWindow {
            return MenuBarPlacementDecision(shouldStayInMenuBar: true, reason: .fullscreen)
        }

        // In Floating mode, the overlay sits above normal windows so desktop coverage does not hide it
        guard displayMode.isDesktopBackgroundLayer else {
            return MenuBarPlacementDecision(shouldStayInMenuBar: false, reason: .none)
        }

        if displayMode == .fullWallpaperRoom {
            // In Full Wallpaper Room mode, the room spans the entire desktop; rely cleanly on screenCoverageRatio
            if currentlyInMenuBar {
                if metrics.screenCoverageRatio < exitScreenCoverageThreshold {
                    return MenuBarPlacementDecision(shouldStayInMenuBar: false, reason: .none)
                }
                return MenuBarPlacementDecision(shouldStayInMenuBar: true, reason: .desktopCovered)
            } else {
                if metrics.screenCoverageRatio >= enterScreenCoverageThreshold {
                    return MenuBarPlacementDecision(shouldStayInMenuBar: true, reason: .desktopCovered)
                }
                return MenuBarPlacementDecision(shouldStayInMenuBar: false, reason: .none)
            }
        }

        // Gadget Room mode: evacuate if either screen as a whole or the small diorama box is covered
        if currentlyInMenuBar {
            let desktopVisibleAgain =
                metrics.screenCoverageRatio < exitScreenCoverageThreshold &&
                metrics.roomCoverageRatio < exitRoomCoverageThreshold
            if desktopVisibleAgain {
                return MenuBarPlacementDecision(shouldStayInMenuBar: false, reason: .none)
            } else {
                return MenuBarPlacementDecision(shouldStayInMenuBar: true, reason: .desktopCovered)
            }
        } else {
            let shouldEvacuate =
                metrics.screenCoverageRatio >= enterScreenCoverageThreshold ||
                metrics.roomCoverageRatio >= enterRoomCoverageThreshold
            if shouldEvacuate {
                return MenuBarPlacementDecision(shouldStayInMenuBar: true, reason: .desktopCovered)
            } else {
                return MenuBarPlacementDecision(shouldStayInMenuBar: false, reason: .none)
            }
        }
    }

    /// Computes exact union coverage ratios via uniform grid sampling over `screenVisibleFrame` and `roomFrame`.
    public static func computeOcclusionMetrics(
        windowRects: [CGRect],
        screenVisibleFrame: CGRect,
        fullScreenFrame: CGRect,
        roomFrame: CGRect
    ) -> DesktopOcclusionMetrics {
        guard screenVisibleFrame.width > 1, screenVisibleFrame.height > 1 else {
            return .clear
        }

        let fullArea = max(1.0, fullScreenFrame.width * fullScreenFrame.height)

        var hasFullscreen = false
        for rect in windowRects {
            let interFull = rect.intersection(fullScreenFrame)
            if !interFull.isNull {
                let ratioFull = (interFull.width * interFull.height) / fullArea
                if ratioFull >= 0.96 {
                    hasFullscreen = true
                    break
                }
            }
            if rect.width >= fullScreenFrame.width * 0.98 && rect.height >= fullScreenFrame.height * 0.97 {
                hasFullscreen = true
                break
            }
        }

        let screenCoverage = sampleUnionCoverage(
            targetRect: screenVisibleFrame,
            occluders: windowRects,
            cols: 24,
            rows: 16
        )

        let roomCoverage: Double
        if roomFrame.width > 1 && roomFrame.height > 1 {
            roomCoverage = sampleUnionCoverage(
                targetRect: roomFrame,
                occluders: windowRects,
                cols: 16,
                rows: 10
            )
        } else {
            roomCoverage = screenCoverage
        }

        return DesktopOcclusionMetrics(
            screenCoverageRatio: screenCoverage,
            roomCoverageRatio: roomCoverage,
            hasFullscreenWindow: hasFullscreen
        )
    }

    private static func sampleUnionCoverage(
        targetRect: CGRect,
        occluders: [CGRect],
        cols: Int,
        rows: Int
    ) -> Double {
        let relevant = occluders.compactMap { rect -> CGRect? in
            let inter = rect.intersection(targetRect)
            return (inter.isNull || inter.width <= 0 || inter.height <= 0) ? nil : inter
        }
        guard !relevant.isEmpty else { return 0.0 }

        let stepX = targetRect.width / CGFloat(cols)
        let stepY = targetRect.height / CGFloat(rows)
        var coveredCount = 0
        let totalSamples = cols * rows

        for r in 0..<rows {
            let py = targetRect.minY + (CGFloat(r) + 0.5) * stepY
            for c in 0..<cols {
                let px = targetRect.minX + (CGFloat(c) + 0.5) * stepX
                let pt = CGPoint(x: px, y: py)
                if relevant.contains(where: { $0.contains(pt) }) {
                    coveredCount += 1
                }
            }
        }

        return Double(coveredCount) / Double(max(1, totalSamples))
    }
}
