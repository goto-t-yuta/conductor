import ConductorPetCore
import CoreGraphics
import Foundation

enum PetDragPhysicsTests {
    static func clickVsDragThresholdDiscrimination() throws {
        let origin = CGPoint(x: 420.0, y: 260.0)

        // Short micro-tremor movements (< 5.0pt) must stay clicks so summary popover & room pills work reliably
        try expectEqual(
            PetDragPhysicsEngine.shouldBeginDrag(from: origin, to: origin),
            false
        )
        try expectEqual(
            PetDragPhysicsEngine.shouldBeginDrag(
                from: origin,
                to: CGPoint(x: origin.x + 2.8, y: origin.y - 3.9)
            ),
            false
        )

        // Exact 5.0pt (3-4-5 triangle) and larger movements start pinch-dragging
        try expectEqual(
            PetDragPhysicsEngine.shouldBeginDrag(
                from: origin,
                to: CGPoint(x: origin.x + 3.0, y: origin.y + 4.0)
            ),
            true
        )
        try expectEqual(
            PetDragPhysicsEngine.shouldBeginDrag(
                from: origin,
                to: CGPoint(x: origin.x - 18.0, y: origin.y + 12.0)
            ),
            true
        )
    }

    static func pinchCursorFollowBoundsAndDanglingSwayDynamics() throws {
        let layout = RoomViewportLayout.gadget(scaleMultiplier: 3)
        let config = RoomConfig.defaultRoom()
        var engine = PetDragPhysicsEngine(
            initialRoomX: layout.loungeSpotX,
            initialFootY: layout.characterFootY
        )

        engine.beginPickUp(atRoomX: layout.loungeSpotX, footY: layout.characterFootY, layout: layout)
        try expectEqual(engine.phase, .pickedUp)
        try expect(engine.footY < layout.characterFootY, "Pinching up should lift feet slightly off the floor")

        // Sweep cursor rapidly to the right (+90pt = +30 grid pixels at 3x scale) and upward (+60pt)
        engine.updateDrag(screenDelta: CGSize(width: 90.0, height: 60.0), layout: layout)
        try expectEqual(engine.roomX, min(layout.walkMaxX, layout.loungeSpotX + 30.0))
        try expect(engine.footY < layout.characterFootY - 18.0, "Upward drag should lift character into upper room air")

        _ = engine.step(dt: 1.0 / 60.0, layout: layout, config: config)
        try expect(engine.swayOffsetX < -0.2, "Moving cursor right should induce trailing leftward pendulum sway lag")

        // Hold cursor still and verify damped pendulum sway settles smoothly toward 0
        for _ in 0..<75 {
            _ = engine.step(dt: 1.0 / 60.0, layout: layout, config: config)
        }
        try expect(abs(engine.swayOffsetX) < 0.15, "Pendulum sway should damp smoothly when cursor stops")
        try expect(abs(engine.bobOffsetY) <= 0.90, "Struggle bob should remain bounded within subtle pixel range")

        // Extreme out-of-bounds drag clamps safely within walkable X and ceiling/floor headroom
        engine.updateDrag(screenDelta: CGSize(width: -9999.0, height: 9999.0), layout: layout)
        try expectEqual(engine.roomX, layout.walkMinX)
        try expect(
            engine.footY >= CGFloat(layout.ceilingTopY) + 38.0,
            "Headroom clamp must prevent clipping through ceiling"
        )
    }

    static func safeLandingResolutionAcrossFloorAndFurniture() throws {
        let gadget = RoomViewportLayout.gadget(scaleMultiplier: 3)
        var config = RoomConfig.defaultRoom()

        // 1. Open floor area (rug/window) drops onto canonical floor line
        let floorTarget = RoomLandingPlanner.resolveLandingTarget(
            releaseX: gadget.windowSpotX,
            releaseFootY: 54.0,
            layout: gadget,
            config: config
        )
        try expectEqual(floorTarget.surfaceKind, .floor)
        try expectEqual(floorTarget.footY, gadget.characterFootY)

        // 2. Dropping from above Sofa lands on elevated sofa cushion
        let sofaTarget = RoomLandingPlanner.resolveLandingTarget(
            releaseX: gadget.loungeSpotX,
            releaseFootY: 48.0,
            layout: gadget,
            config: config
        )
        try expectEqual(sofaTarget.surfaceKind, .sofa)
        try expect(sofaTarget.footY < gadget.characterFootY - 15.0)

        // 3. Releasing near the floor IN FRONT of the sofa stays on the floor (never snaps upward onto sofa)
        let frontOfSofaTarget = RoomLandingPlanner.resolveLandingTarget(
            releaseX: gadget.loungeSpotX,
            releaseFootY: gadget.characterFootY - 1.0,
            layout: gadget,
            config: config
        )
        try expectEqual(frontOfSofaTarget.surfaceKind, .floor)

        // 4. Bed & Kotatsu lounge variants resolve to their respective safe surfaces
        config.furniture.loungeType = .bed
        let bedTarget = RoomLandingPlanner.resolveLandingTarget(
            releaseX: gadget.loungeSpotX + 4.0,
            releaseFootY: 48.0,
            layout: gadget,
            config: config
        )
        try expectEqual(bedTarget.surfaceKind, .bed)

        config.furniture.loungeType = .kotatsu
        let kotatsuTarget = RoomLandingPlanner.resolveLandingTarget(
            releaseX: gadget.loungeSpotX,
            releaseFootY: 48.0,
            layout: gadget,
            config: config
        )
        try expectEqual(kotatsuTarget.surfaceKind, .kotatsu)

        // 5. Dropping above PC Desk lands on desktop surface
        let deskTarget = RoomLandingPlanner.resolveLandingTarget(
            releaseX: gadget.deskSpotX,
            releaseFootY: 46.0,
            layout: gadget,
            config: config
        )
        try expectEqual(deskTarget.surfaceKind, .desk)
        try expect(deskTarget.footY < gadget.characterFootY - 25.0)

        // 6. Ceiling headroom safety: in compact gadget room, bookshelf top is too close to ceiling -> falls safely to floor;
        //    in tall Full Wallpaper Room, bookshelf top has full headroom -> allows perching on bookshelf!
        let gadgetShelfTarget = RoomLandingPlanner.resolveLandingTarget(
            releaseX: gadget.bookshelfSpotX - 5.0,
            releaseFootY: 20.0,
            layout: gadget,
            config: config
        )
        try expectEqual(gadgetShelfTarget.surfaceKind, .floor)

        let fullLayout = RoomViewportLayout.fullWallpaper(
            screenFrame: CGRect(x: 0, y: 0, width: 1512, height: 982),
            visibleFrame: CGRect(x: 0, y: 54, width: 1512, height: 896),
            scaleMultiplier: 3
        )
        let fullShelfTarget = RoomLandingPlanner.resolveLandingTarget(
            releaseX: fullLayout.bookshelfSpotX - 4.0,
            releaseFootY: CGFloat(fullLayout.ceilingTopY) + 42.0,
            layout: fullLayout,
            config: config
        )
        try expectEqual(fullShelfTarget.surfaceKind, .bookshelf)
        try expect(fullShelfTarget.footY < fullLayout.characterFootY - 50.0)
    }

    static func gravityFallTouchdownReactionAndFurnitureEdgeDrop() throws {
        let layout = RoomViewportLayout.fullWallpaper(
            screenFrame: CGRect(x: 0, y: 0, width: 1512, height: 982),
            visibleFrame: CGRect(x: 0, y: 54, width: 1512, height: 896),
            scaleMultiplier: 3
        )
        let config = RoomConfig.defaultRoom()
        var engine = PetDragPhysicsEngine(
            initialRoomX: layout.deskSpotX,
            initialFootY: layout.characterFootY
        )

        // Pick up at desk, lift high above Sofa (95 grid pixels = 380pt at 4pt/px), and release
        engine.beginPickUp(atRoomX: layout.deskSpotX, footY: layout.characterFootY, layout: layout)
        let dxPts = (layout.loungeSpotX - layout.deskSpotX) * layout.pixelSize
        engine.updateDrag(screenDelta: CGSize(width: dxPts, height: 380.0), layout: layout)
        let releaseAirY = engine.footY

        let target = engine.releasePickUp(layout: layout, config: config)
        try expectEqual(target.surfaceKind, .sofa)
        try expectEqual(engine.phase, .falling(target: target))
        try expect(releaseAirY < target.footY - 20.0)

        // Step gravity frame-by-frame until touchdown
        var previousY = engine.footY
        var didObserveTouchdown = false
        var fallFrames = 0
        for _ in 0..<90 {
            let ev = engine.step(dt: 1.0 / 60.0, layout: layout, config: config)
            fallFrames += 1
            try expect(engine.footY >= previousY, "Gravity fall must move monotonically downward")
            previousY = engine.footY
            if ev == .didTouchDown(surface: .sofa) {
                didObserveTouchdown = true
                break
            }
        }
        try expect(didObserveTouchdown, "Character should reach sofa surface under gravity")
        try expect(fallFrames >= 8, "Fall should animate across multiple frames rather than teleporting")
        try expectEqual(engine.footY, target.footY)
        try expectEqual(engine.currentSupportSurface, .sofa)

        if case .landing(let landedSurface, _) = engine.phase {
            try expectEqual(landedSurface, .sofa)
        } else {
            throw TestFailure(message: "Expected .landing phase right after touchdown", file: #filePath, line: #line)
        }

        // Complete landing reaction and verify automatic return to .autonomous
        var didFinishLanding = false
        for _ in 0..<70 {
            let ev = engine.step(dt: 1.0 / 60.0, layout: layout, config: config)
            if ev == .didFinishLanding(surface: .sofa) {
                didFinishLanding = true
                break
            }
        }
        try expect(didFinishLanding, "Landing reaction should complete and return to autonomous mode")
        try expectEqual(engine.phase, .autonomous)
        try expect(engine.postLandingHoldRemaining > 0.0)

        // When she later walks horizontally off the edge of the sofa, she must drop gracefully with gravity to the floor
        engine.syncAutonomousPosition(roomX: layout.windowSpotX)
        _ = engine.step(dt: 1.0 / 60.0, layout: layout, config: config)
        if case .falling(let edgeDropTarget) = engine.phase {
            try expectEqual(edgeDropTarget.surfaceKind, .floor)
            try expectEqual(edgeDropTarget.footY, layout.characterFootY)
        } else {
            throw TestFailure(message: "Stepping off elevated furniture must trigger gravity drop to floor", file: #filePath, line: #line)
        }
    }
}
