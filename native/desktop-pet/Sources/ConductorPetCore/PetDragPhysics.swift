import CoreGraphics
import Foundation

public enum RoomSurfaceKind: String, CaseIterable, Equatable, Sendable {
    case floor
    case sofa
    case bed
    case kotatsu
    case desk
    case bookshelf
    case aquarium

    public var labelJA: String {
        switch self {
        case .floor: return "床"
        case .sofa: return "ソファ"
        case .bed: return "ベッド"
        case .kotatsu: return "こたつ"
        case .desk: return "デスク"
        case .bookshelf: return "本棚"
        case .aquarium: return "水槽"
        }
    }

    public var isElevatedFurniture: Bool {
        self != .floor
    }
}

public struct RoomLandingSurface: Equatable, Sendable {
    public let kind: RoomSurfaceKind
    public let minX: CGFloat
    public let maxX: CGFloat
    public let footY: CGFloat

    public init(kind: RoomSurfaceKind, minX: CGFloat, maxX: CGFloat, footY: CGFloat) {
        self.kind = kind
        self.minX = minX
        self.maxX = maxX
        self.footY = footY
    }

    public func containsX(_ x: CGFloat, margin: CGFloat = 0.0) -> Bool {
        x >= (minX - margin) && x <= (maxX + margin)
    }
}

public struct RoomLandingTarget: Equatable, Sendable {
    public let x: CGFloat
    public let footY: CGFloat
    public let surfaceKind: RoomSurfaceKind

    public init(x: CGFloat, footY: CGFloat, surfaceKind: RoomSurfaceKind) {
        self.x = x
        self.footY = footY
        self.surfaceKind = surfaceKind
    }
}

public enum RoomLandingPlanner {
    /// Minimum vertical headroom in room grid pixels from ceilingTopY down to the character's shoes
    /// so the 48x48 chibi silhouette + ahoge never clip through the ceiling or menu bar.
    public static let requiredHeadroomPixels: CGFloat = 39.0

    /// Computes safe walkable furniture top surfaces matching `PixelRoomRenderer` geometry.
    public static func elevatedSurfaces(
        layout: RoomViewportLayout,
        config: RoomConfig
    ) -> [RoomLandingSurface] {
        let isFull = layout.isFullWallpaper
        let minHeadroomFootY = CGFloat(layout.ceilingTopY) + requiredHeadroomPixels
        var surfaces: [RoomLandingSurface] = []

        func appendIfValid(kind: RoomSurfaceKind, minX: CGFloat, maxX: CGFloat, footY: CGFloat) {
            let clampedMinX = max(layout.walkMinX, minX)
            let clampedMaxX = min(layout.walkMaxX, maxX)
            guard clampedMaxX - clampedMinX >= 8.0,
                  footY >= minHeadroomFootY,
                  footY < layout.characterFootY - 2.0 else {
                return
            }
            surfaces.append(
                RoomLandingSurface(
                    kind: kind,
                    minX: clampedMinX,
                    maxX: clampedMaxX,
                    footY: footY
                )
            )
        }

        // 1. Lounge furniture (Sofa / Bed / Kotatsu)
        let floorBaseY = CGFloat(layout.floorTopY + (isFull ? 8 : 4))
        let loungeCenterX = round(layout.loungeSpotX)
        switch config.furniture.loungeType {
        case .sofa:
            let sw: CGFloat = isFull ? 52.0 : 36.0
            let sh: CGFloat = isFull ? 25.0 : 21.0
            let sx = loungeCenterX - floor(sw / 2.0)
            let sy = floorBaseY - sh
            let cushionFootY = sy + floor(sh / 2.0) + 2.0
            appendIfValid(kind: .sofa, minX: sx + 6.0, maxX: sx + sw - 6.0, footY: cushionFootY)

        case .bed:
            let bw: CGFloat = isFull ? 54.0 : 38.0
            let bh: CGFloat = isFull ? 27.0 : 23.0
            let bx = loungeCenterX - floor(bw / 2.0)
            let by = floorBaseY - bh
            let mattressFootY = by + 11.0
            appendIfValid(kind: .bed, minX: bx + 10.0, maxX: bx + bw - 5.0, footY: mattressFootY)

        case .kotatsu:
            let kw: CGFloat = isFull ? 48.0 : 36.0
            let kh: CGFloat = isFull ? 20.0 : 16.0
            let kx = loungeCenterX - floor(kw / 2.0)
            let ky = floorBaseY + 4.0 - kh
            appendIfValid(kind: .kotatsu, minX: kx + 6.0, maxX: kx + kw - 6.0, footY: ky + 1.0)

        case .none:
            break
        }

        // 2. PC Desk Workstation
        if config.furniture.hasDesk {
            let dw: CGFloat = isFull ? 50.0 : 34.0
            let legH: CGFloat = isFull ? 22.0 : 18.0
            let dx = round(layout.deskSpotX) - floor(dw / 2.0) + (isFull ? 4.0 : 9.0)
            let dy = floorBaseY - legH - 4.0
            appendIfValid(kind: .desk, minX: dx + 5.0, maxX: dx + dw - 5.0, footY: dy + 1.0)
        }

        // 3. Bookshelf top (only active when room ceiling leaves full headroom, e.g. Full Wallpaper Room)
        if config.furniture.hasBookshelf {
            let bw: CGFloat = isFull ? 38.0 : 26.0
            let bh: CGFloat = isFull ? 66.0 : 50.0
            let bx = round(layout.bookshelfSpotX) - floor(bw / 2.0) - (isFull ? 4.0 : 7.0)
            let by = CGFloat(layout.floorTopY + 2) - bh
            appendIfValid(kind: .bookshelf, minX: bx + 4.0, maxX: bx + bw - 4.0, footY: by + 1.0)
        }

        // 4. Aquarium top
        if config.furniture.hasAquarium {
            let aw: CGFloat = isFull ? 24.0 : 16.0
            let ah: CGFloat = isFull ? 15.0 : 11.0
            let standH: CGFloat = isFull ? 14.0 : 10.0
            let aqX = round(layout.bookshelfSpotX) + (config.furniture.hasBookshelf ? (isFull ? 24.0 : 18.0) : -10.0)
            let aqY = CGFloat(layout.floorTopY + 4) - (ah + standH)
            appendIfValid(kind: .aquarium, minX: aqX + 3.0, maxX: aqX + aw - 3.0, footY: aqY + 1.0)
        }

        return surfaces
    }

    /// Resolves the safe walkable coordinate (furniture top or room floor) directly beneath `(releaseX, releaseFootY)`.
    public static func resolveLandingTarget(
        releaseX: CGFloat,
        releaseFootY: CGFloat,
        layout: RoomViewportLayout,
        config: RoomConfig
    ) -> RoomLandingTarget {
        let clampedX = min(layout.walkMaxX, max(layout.walkMinX, releaseX))
        let candidates = elevatedSurfaces(layout: layout, config: config)
            .filter { $0.containsX(clampedX) && releaseFootY <= ($0.footY + 3.0) }
            .sorted { $0.footY < $1.footY }

        if let highestBelow = candidates.first {
            return RoomLandingTarget(
                x: clampedX,
                footY: highestBelow.footY,
                surfaceKind: highestBelow.kind
            )
        }

        let floorMaxY = min(
            CGFloat(layout.floorBottomY) - 4.0,
            layout.characterFootY + (layout.isFullWallpaper ? 3.0 : 2.0)
        )
        let targetFloorY: CGFloat
        if releaseFootY <= layout.characterFootY {
            targetFloorY = layout.characterFootY
        } else {
            targetFloorY = min(floorMaxY, releaseFootY)
        }

        return RoomLandingTarget(
            x: clampedX,
            footY: targetFloorY,
            surfaceKind: .floor
        )
    }

    /// Returns the supporting elevated furniture surface if the character is currently standing on one.
    public static func supportingElevatedSurface(
        atX x: CGFloat,
        footY: CGFloat,
        layout: RoomViewportLayout,
        config: RoomConfig
    ) -> RoomLandingSurface? {
        elevatedSurfaces(layout: layout, config: config).first { surface in
            surface.containsX(x, margin: 1.5) && abs(footY - surface.footY) <= 2.0
        }
    }
}

public enum PetInteractionPhase: Equatable, Sendable {
    case autonomous
    case pickedUp
    case falling(target: RoomLandingTarget)
    case landing(surface: RoomSurfaceKind, remaining: TimeInterval)

    public var isUserManipulatingOrAirborne: Bool {
        switch self {
        case .pickedUp, .falling:
            return true
        case .landing, .autonomous:
            return false
        }
    }

    public var isInActiveReaction: Bool {
        switch self {
        case .pickedUp, .falling, .landing:
            return true
        case .autonomous:
            return false
        }
    }
}

public enum PetPhysicsStepEvent: Equatable, Sendable {
    case none
    case didTouchDown(surface: RoomSurfaceKind)
    case didFinishLanding(surface: RoomSurfaceKind)
}

public struct PetDragPhysicsEngine: Sendable {
    /// Minimum screen-space movement (in points) required to treat a press as a pinch-drag rather than a click.
    public static let dragThresholdPoints: CGFloat = 5.0
    public static let landingReactionDuration: TimeInterval = 0.76
    public static let postLandingSettleDuration: TimeInterval = 3.6

    public private(set) var phase: PetInteractionPhase = .autonomous
    public private(set) var roomX: CGFloat
    public private(set) var footY: CGFloat
    public private(set) var currentSupportSurface: RoomSurfaceKind = .floor

    /// Dangling spring-damped horizontal lag/pendulum offset in room pixel units.
    public private(set) var swayOffsetX: CGFloat = 0.0
    /// Gentle vertical struggle/dangle bob offset in room pixel units.
    public private(set) var bobOffsetY: CGFloat = 0.0
    /// Downward velocity in room pixel units per second during `.falling`.
    public private(set) var fallVelocityY: CGFloat = 0.0
    /// Remaining linger window at the landed position before autonomous patrol/work movement resumes.
    public private(set) var postLandingHoldRemaining: TimeInterval = 0.0

    private var grabStartRoomX: CGFloat = 0.0
    private var grabStartFootY: CGFloat = 0.0
    private var lastTargetRoomX: CGFloat = 0.0
    private var lastWindowScreenDeltaX: CGFloat = 0.0
    private var swayVelocityX: CGFloat = 0.0
    private var pickupElapsed: TimeInterval = 0.0

    public init(initialRoomX: CGFloat = 115.0, initialFootY: CGFloat = 99.0) {
        self.roomX = initialRoomX
        self.footY = initialFootY
    }

    public static func shouldBeginDrag(
        from startScreenPoint: CGPoint,
        to currentScreenPoint: CGPoint,
        threshold: CGFloat = dragThresholdPoints
    ) -> Bool {
        let dx = currentScreenPoint.x - startScreenPoint.x
        let dy = currentScreenPoint.y - startScreenPoint.y
        return hypot(dx, dy) >= threshold
    }

    public mutating func syncAutonomousPosition(roomX: CGFloat, footY: CGFloat? = nil) {
        self.roomX = roomX
        if let footY {
            self.footY = footY
        }
    }

    public mutating func resetToFloor(roomX: CGFloat, layout: RoomViewportLayout) {
        self.phase = .autonomous
        self.roomX = min(layout.walkMaxX, max(layout.walkMinX, roomX))
        self.footY = layout.characterFootY
        self.currentSupportSurface = .floor
        self.swayOffsetX = 0.0
        self.swayVelocityX = 0.0
        self.bobOffsetY = 0.0
        self.fallVelocityY = 0.0
        self.postLandingHoldRemaining = 0.0
    }

    public mutating func beginPickUp(atRoomX: CGFloat, footY: CGFloat, layout: RoomViewportLayout) {
        let clampedX = min(layout.walkMaxX, max(layout.walkMinX, atRoomX))
        let minAirY = CGFloat(layout.ceilingTopY) + 38.0
        let maxAirY = min(CGFloat(layout.floorBottomY) - 4.0, max(layout.characterFootY + 2.0, footY))
        let clampedY = min(maxAirY, max(minAirY, footY))

        self.phase = .pickedUp
        self.grabStartRoomX = clampedX
        self.grabStartFootY = clampedY
        self.roomX = clampedX
        self.footY = max(minAirY, clampedY - 2.0)
        self.lastTargetRoomX = clampedX
        self.lastWindowScreenDeltaX = 0.0
        self.swayOffsetX = 0.0
        self.swayVelocityX = 0.0
        self.bobOffsetY = 0.0
        self.fallVelocityY = 0.0
        self.pickupElapsed = 0.0
        self.postLandingHoldRemaining = 0.0
    }

    /// Updates cursor-following coordinates during `.pickedUp`.
    /// `screenDelta` uses AppKit screen coordinates (+X right, +Y up).
    public mutating func updateDrag(screenDelta: CGSize, layout: RoomViewportLayout) {
        guard phase == .pickedUp else { return }
        let px = max(1.0, layout.pixelSize)
        let liftPixels: CGFloat = 3.0

        let rawX = grabStartRoomX + screenDelta.width / px
        let rawY = grabStartFootY - screenDelta.height / px - liftPixels

        let minAirY = CGFloat(layout.ceilingTopY) + 38.0
        let maxAirY = min(
            CGFloat(layout.floorBottomY) - 4.0,
            layout.characterFootY + (layout.isFullWallpaper ? 3.0 : 2.0)
        )

        let clampedX = min(layout.walkMaxX, max(layout.walkMinX, rawX))
        let clampedY = min(maxAirY, max(minAirY, rawY))

        let dx = clampedX - lastTargetRoomX
        lastTargetRoomX = clampedX

        // Inject trailing pendulum impulse opposite to horizontal cursor motion
        swayVelocityX = min(140.0, max(-140.0, swayVelocityX - dx * 16.5))

        self.roomX = clampedX
        self.footY = clampedY
    }

    /// Injects horizontal cursor-follow sway when carrying the window-level mascot (`showRoomBackground == false`).
    public mutating func injectWindowDragSway(screenDeltaX: CGFloat, pixelSize: CGFloat) {
        guard phase == .pickedUp else { return }
        let px = max(1.0, pixelSize)
        let dxPixels = (screenDeltaX - lastWindowScreenDeltaX) / px
        lastWindowScreenDeltaX = screenDeltaX
        swayVelocityX = min(140.0, max(-140.0, swayVelocityX - dxPixels * 16.5))
    }

    /// Releases the character and starts either a floaty gravity fall or an immediate soft touchdown reaction.
    @discardableResult
    public mutating func releasePickUp(
        layout: RoomViewportLayout,
        config: RoomConfig
    ) -> RoomLandingTarget {
        let target = RoomLandingPlanner.resolveLandingTarget(
            releaseX: roomX,
            releaseFootY: footY,
            layout: layout,
            config: config
        )
        self.roomX = target.x

        if footY < target.footY - 1.0 {
            self.phase = .falling(target: target)
            self.fallVelocityY = 12.0
        } else {
            self.footY = target.footY
            self.fallVelocityY = 0.0
            self.currentSupportSurface = target.surfaceKind
            self.phase = .landing(surface: target.surfaceKind, remaining: Self.landingReactionDuration)
            self.postLandingHoldRemaining = Self.postLandingSettleDuration
        }
        return target
    }

    /// Advances sway oscillation, floaty gravity fall, landing timer, and furniture-edge drop checks.
    @discardableResult
    public mutating func step(
        dt: TimeInterval,
        layout: RoomViewportLayout,
        config: RoomConfig
    ) -> PetPhysicsStepEvent {
        let stepDt = min(0.1, max(0.0005, dt))
        let dtCG = CGFloat(stepDt)

        if phase == .pickedUp {
            pickupElapsed += stepDt
            let stiffness: CGFloat = 62.0
            let damping: CGFloat = 9.2
            let accel = -stiffness * swayOffsetX - damping * swayVelocityX
            swayVelocityX += accel * dtCG
            swayOffsetX = min(6.5, max(-6.5, swayOffsetX + swayVelocityX * dtCG))
            bobOffsetY = sin(CGFloat(pickupElapsed) * 11.5) * 0.85
        } else {
            let decay = exp(-14.0 * dtCG)
            swayOffsetX *= decay
            swayVelocityX *= decay
            bobOffsetY *= decay
            if abs(swayOffsetX) < 0.04 { swayOffsetX = 0.0 }
            if abs(swayVelocityX) < 0.04 { swayVelocityX = 0.0 }
            if abs(bobOffsetY) < 0.04 { bobOffsetY = 0.0 }
        }

        switch phase {
        case .pickedUp:
            return .none

        case .falling(let target):
            let heightScale = max(1.0, CGFloat(layout.gridHeight) / 112.0)
            let gravity: CGFloat = 290.0 * heightScale
            let terminalVelocity: CGFloat = 155.0 * heightScale
            fallVelocityY = min(terminalVelocity, fallVelocityY + gravity * dtCG)
            footY += fallVelocityY * dtCG

            if footY >= target.footY {
                footY = target.footY
                fallVelocityY = 0.0
                currentSupportSurface = target.surfaceKind
                phase = .landing(surface: target.surfaceKind, remaining: Self.landingReactionDuration)
                postLandingHoldRemaining = Self.postLandingSettleDuration
                return .didTouchDown(surface: target.surfaceKind)
            }
            return .none

        case .landing(let surface, let remaining):
            let nextRemaining = remaining - stepDt
            if nextRemaining <= 0.0 {
                phase = .autonomous
                return .didFinishLanding(surface: surface)
            } else {
                phase = .landing(surface: surface, remaining: nextRemaining)
                return .none
            }

        case .autonomous:
            if postLandingHoldRemaining > 0.0 {
                postLandingHoldRemaining = max(0.0, postLandingHoldRemaining - stepDt)
            }

            // If perched on elevated furniture and she walks past its edge (or furniture was removed),
            // drop softly with gravity to the surface below instead of floating in mid-air.
            if footY < layout.characterFootY - 1.0 {
                if RoomLandingPlanner.supportingElevatedSurface(
                    atX: roomX,
                    footY: footY,
                    layout: layout,
                    config: config
                ) == nil {
                    let dropTarget = RoomLandingPlanner.resolveLandingTarget(
                        releaseX: roomX,
                        releaseFootY: footY + 3.5,
                        layout: layout,
                        config: config
                    )
                    phase = .falling(target: dropTarget)
                    fallVelocityY = 16.0
                }
            } else if footY > layout.characterFootY && postLandingHoldRemaining <= 0.0 {
                // Smoothly ease back toward canonical patrol line when resuming autonomous walking
                let diff = layout.characterFootY - footY
                if abs(diff) <= 0.5 {
                    footY = layout.characterFootY
                } else {
                    footY += diff * min(1.0, dtCG * 6.0)
                }
                currentSupportSurface = .floor
            }
            return .none
        }
    }
}
