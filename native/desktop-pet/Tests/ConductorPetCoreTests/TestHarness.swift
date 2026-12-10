import Foundation

public struct TestFailure: Error, CustomStringConvertible {
    public let message: String
    public let file: String
    public let line: Int

    public var description: String {
        "\(URL(fileURLWithPath: file).lastPathComponent):\(line): \(message)"
    }
}

public func expect(
    _ condition: @autoclosure () -> Bool,
    _ message: String = "Expectation failed",
    file: String = #filePath,
    line: Int = #line
) throws {
    if !condition() {
        throw TestFailure(message: message, file: file, line: line)
    }
}

public func expectEqual<T: Equatable>(
    _ actual: T,
    _ expected: T,
    _ message: String = "",
    file: String = #filePath,
    line: Int = #line
) throws {
    if actual != expected {
        let suffix = message.isEmpty ? "" : " (\(message))"
        throw TestFailure(message: "Expected \(expected), got \(actual)\(suffix)", file: file, line: line)
    }
}

@main
struct ConductorPetTestMain {
    static func main() {
        var passed = 0
        var failed = 0

        let suites: [(String, () throws -> Void)] = [
            ("ConductorStateReader: parse realistic state.json & sorting", ConductorStateReaderTests.parseRealisticStateJSON),
            ("ConductorStateReader: mtime cache & state.json.bak fallback", ConductorStateReaderTests.fallbackAndMissingDirectoryHandling),
            ("ConductorStateReader: read-only live Conductor state smoke check", ConductorStateReaderTests.liveStateSmokeCheckIfPresent),
            ("Motion preferences, hot reload and sprite rendering", MotionTests.preferencesAndRendering),
            ("PetMoodResolver: working animation & message rotation", PetMoodResolverTests.workingWhenTasksRunning),
            ("PetMoodResolver: urgent needs_input priority over working", PetMoodResolverTests.urgentNeedsInputOverridesWorking),
            ("PetMoodResolver: notify on review & open Inbox items", PetMoodResolverTests.notifyWhenReviewOrInboxOpen),
            ("PetMoodResolver: quiet walk / idle / sleep transitions", PetMoodResolverTests.quietWalkIdleAndSleepTransitions),
            ("PetMoodResolver: new attention item transition detection", PetMoodResolverTests.detectNewAttentionItems),
            ("RoomPromptParser: natural language themes, time, weather & furniture", RoomPromptParserTests.themeAndFurniturePromptParsing),
            ("RoomPromptParser: incremental edits, negation, custom colors & reset", RoomPromptParserTests.incrementalEditsNegationColorsAndReset),
            ("RoomConfigStore: auto time-of-day & room_config.json persistence", RoomPromptParserTests.timeResolutionAndJSONPersistence),
            ("PetDisplayMode: 3-mode cycle (Full Wallpaper / Gadget / Floating) & defaults", DisplayModeAndEvacuationTests.displayModeThreeWayCycleAndDefaults),
            ("FullWallpaperLayout: integer 1:1 nearest-neighbor scaling & custom PNG aspect ratio", DisplayModeAndEvacuationTests.fullWallpaperIntegerScalingAndAspectPreservation),
            ("DesktopOcclusion: multi-window union coverage & fullscreen detection", DisplayModeAndEvacuationTests.windowOcclusionUnionMetrics),
            ("MenuBarEvacuation: hysteresis, floating bypass, manual & auto-off", DisplayModeAndEvacuationTests.menuBarEvacuationHysteresisAndModes),
            ("ZeroFlickerPowerPolicy: permanent desktop room layer & hidden redraw suspension", DisplayModeAndEvacuationTests.permanentDesktopRoomAndPowerSavingPolicy),
            ("PetDragPhysics: click vs drag threshold discrimination (<5pt vs >=5pt)", PetDragPhysicsTests.clickVsDragThresholdDiscrimination),
            ("PetDragPhysics: pinch cursor-follow bounds & damped pendulum sway", PetDragPhysicsTests.pinchCursorFollowBoundsAndDanglingSwayDynamics),
            ("RoomLandingPlanner: safe floor & furniture surfaces + headroom safety", PetDragPhysicsTests.safeLandingResolutionAcrossFloorAndFurniture),
            ("PetDragPhysics: floaty gravity fall, landing reaction & furniture-edge drop", PetDragPhysicsTests.gravityFallTouchdownReactionAndFurnitureEdgeDrop),
            ("DesktopPetWorkspace: conductor-data/desktop-pet bootstrap & asset resolution", HotReloadAndCharacterConfigTests.workspaceBootstrapAndAssetResolution),
            ("CharacterConfig: tolerant JSON decoding, aliases & color preset resolution", HotReloadAndCharacterConfigTests.characterConfigTolerantDecodingAndAliases),
            ("CharacterPixelCustomizer: palette swap, hairstyle silhouette, outfit & accessories", HotReloadAndCharacterConfigTests.pixelPaletteSwapHairstyleOutfitAndAccessories),
            ("DesktopPetDirectoryWatcher: live FSEvents atomic JSON & custom_sprites hot-reload", HotReloadAndCharacterConfigTests.fsEventsDirectoryWatcherHotReloadAndSelfWriteSuppression),
            ("SpriteAssets: all 32 pixel-art PNG frames & icons exist and are valid 48x48 PNGs", ConductorStateReaderTests.verifyBundledSpritePNGs)
        ]

        print("Running ConductorPet unit tests (\(suites.count) cases)...")
        for (name, body) in suites {
            do {
                try body()
                passed += 1
                print("  [PASS] \(name)")
            } catch {
                failed += 1
                print("  [FAIL] \(name)\n         \(error)")
            }
        }

        print("\nSummary: \(passed) passed, \(failed) failed")
        if failed > 0 {
            exit(1)
        }
    }
}
