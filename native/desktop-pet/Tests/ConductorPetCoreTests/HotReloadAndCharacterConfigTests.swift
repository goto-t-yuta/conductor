import ConductorPetCore
import CoreGraphics
import Foundation

enum HotReloadAndCharacterConfigTests {
    static func workspaceBootstrapAndAssetResolution() throws {
        let fm = FileManager.default
        let tempRoot = fm.temporaryDirectory
            .appendingPathComponent("ConductorPetWorkspaceTest-\(UUID().uuidString)", isDirectory: true)
        defer { try? fm.removeItem(at: tempRoot) }

        let ws = DesktopPetWorkspace(rootDirectoryURL: tempRoot)
        try ws.bootstrapIfNeeded(allowLegacyMigration: false)

        try expect(fm.fileExists(atPath: ws.rootDirectoryURL.path), "root dir created")
        try expect(fm.fileExists(atPath: ws.customSpritesDirectoryURL.path), "custom_sprites dir created")
        try expect(fm.fileExists(atPath: ws.roomConfigURL.path), "default room_config.json created")
        try expect(fm.fileExists(atPath: ws.characterConfigURL.path), "default character_config.json created")

        let room = try RoomConfigStore(configFileURL: ws.roomConfigURL).load(from: ws.roomConfigURL)
        try expectEqual(room, RoomConfig.defaultRoom())

        let character = try CharacterConfigStore(configFileURL: ws.characterConfigURL).load(from: ws.characterConfigURL)
        try expectEqual(character, CharacterConfig.defaultCharacter())
        try expectEqual(character.isDefaultBuiltInAppearance, true)

        // Verify bootstrap never overwrites existing customized configs
        var editedChar = character
        editedChar.name = "テストちゃん"
        editedChar.hairStyle = .shortBob
        try CharacterConfigStore(configFileURL: ws.characterConfigURL).save(editedChar)
        try ws.bootstrapIfNeeded(allowLegacyMigration: false)
        let reloadedChar = try CharacterConfigStore(configFileURL: ws.characterConfigURL).load(from: ws.characterConfigURL)
        try expectEqual(reloadedChar.name, "テストちゃん")
        try expectEqual(reloadedChar.hairStyle, .shortBob)

        // Asset path resolution (relative to desktop-pet/ vs custom_sprites/)
        let bgRel = ws.resolveAssetURL("backgrounds/night_room.png")
        try expectEqual(bgRel?.path, tempRoot.appendingPathComponent("backgrounds/night_room.png").standardizedFileURL.path)

        let spriteFile = ws.customSpritesDirectoryURL.appendingPathComponent("idle_0.png")
        try Data([0x89, 0x50, 0x4E, 0x47]).write(to: spriteFile)
        let resolvedSprite = ws.resolveAssetURL("idle_0.png", preferCustomSpritesDir: true)
        try expectEqual(resolvedSprite?.path, spriteFile.standardizedFileURL.path)
        try expectEqual(ws.listCustomSpriteFileNames(), ["idle_0.png"])

        // Default canonical path points inside conductor-data/desktop-pet
        let defaultDir = DesktopPetWorkspace.defaultDirectoryURL()
        try expect(defaultDir.path.hasSuffix("/desktop-pet"), "Default directory must end with /desktop-pet: \(defaultDir.path)")
        try expectEqual(RoomConfigStore.defaultConfigFileURL().deletingLastPathComponent().path, defaultDir.path)
        try expectEqual(CharacterConfigStore.defaultConfigFileURL().deletingLastPathComponent().path, defaultDir.path)
    }

    static func characterConfigTolerantDecodingAndAliases() throws {
        // Minimal agent-authored JSON using friendly aliases + Japanese enum names + color preset names
        let partialJSON = """
        {
          "name": "ネオンメイドちゃん",
          "hairStyle": "ショートボブ",
          "hairColor": "lavender",
          "eyeColor": "エメラルド",
          "clothesStyle": "メイド服",
          "clothesColor": "#2D1B4E",
          "accentColor": "cyber_cyan",
          "accessories": ["ネコミミ", "メガネ", "cat_ears"],
          "customLines": {
            "greeting": "ご主人さま、ホットリロード完了だよ✨",
            "working": ["高速ビルド中だよ💻"],
            "pickedUp": ["にゃあっ！？ つままれた〜🐾"]
          }
        }
        """

        let decoded = try CharacterConfigStore.decodeJSON(partialJSON)
        try expectEqual(decoded.version, 1)
        try expectEqual(decoded.name, "ネオンメイドちゃん")
        try expectEqual(decoded.hairStyle, .shortBob)
        try expectEqual(decoded.outfitStyle, .maid)
        try expectEqual(decoded.outfitColor, "#2D1B4E")
        try expectEqual(decoded.ribbonColor, "cyber_cyan")
        // Deduplicated accessories preserving order
        try expectEqual(decoded.accessories, [.catEars, .glasses])
        try expectEqual(decoded.useCustomSprites, true)
        try expectEqual(decoded.customDialogues?.greeting, "ご主人さま、ホットリロード完了だよ✨")
        try expectEqual(decoded.customDialogues?.working, ["高速ビルド中だよ💻"])
        try expectEqual(decoded.customDialogues?.pickedUp, ["にゃあっ！？ つままれた〜🐾"])
        try expectEqual(decoded.isDefaultBuiltInAppearance, false)

        // Color preset & 3-digit / 6-digit hex resolution
        try expectEqual(CharacterColorSpec.resolveHex("lavender", fallbackHex: "#000000"), "#B89AF8")
        try expectEqual(CharacterColorSpec.resolveHex("エメラルド", fallbackHex: "#000000"), "#2ECC8B")
        try expectEqual(CharacterColorSpec.resolveHex("#0CF", fallbackHex: "#000000"), "#00CCFF")

        // Round-trip encode/decode
        let encoded = try CharacterConfigStore.encodeJSON(decoded)
        let roundTripped = try JSONDecoder().decode(CharacterConfig.self, from: encoded)
        try expectEqual(roundTripped, decoded)
    }

    private static func resolveTestSpritesDir() -> URL {
        let fm = FileManager.default
        let cwd = URL(fileURLWithPath: fm.currentDirectoryPath)
        let direct = cwd.appendingPathComponent("Sources/ConductorPetApp/Resources/Sprites", isDirectory: true)
        if fm.fileExists(atPath: direct.appendingPathComponent("idle_0.png").path) {
            return direct
        }
        let fromRoot = cwd.appendingPathComponent("native/desktop-pet/Sources/ConductorPetApp/Resources/Sprites", isDirectory: true)
        if fm.fileExists(atPath: fromRoot.appendingPathComponent("idle_0.png").path) {
            return fromRoot
        }
        return URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("Sources/ConductorPetApp/Resources/Sprites", isDirectory: true)
    }

    static func pixelPaletteSwapHairstyleOutfitAndAccessories() throws {
        let spritesDir = resolveTestSpritesDir()

        func loadSpriteCG(_ name: String) throws -> CGImage {
            let url = spritesDir.appendingPathComponent(name)
            guard let provider = CGDataProvider(url: url as CFURL),
                  let cg = CGImage(
                      pngDataProviderSource: provider,
                      decode: nil,
                      shouldInterpolate: false,
                      intent: .defaultIntent
                  ) else {
                throw TestFailure(message: "Failed to load sprite \(name)", file: #filePath, line: #line)
            }
            return cg
        }

        let idleCG = try loadSpriteCG("idle_0.png")
        let notifyCG = try loadSpriteCG("notify_0.png")
        guard let baseIdleGrid = CharacterPixelCustomizer.decodeGrid(from: idleCG),
              let baseNotifyGrid = CharacterPixelCustomizer.decodeGrid(from: notifyCG) else {
            throw TestFailure(message: "Failed to decode sprite grids", file: #filePath, line: #line)
        }

        // 1. Default config keeps pixels 100% unchanged
        var untouched = baseIdleGrid
        CharacterPixelCustomizer.customizeGrid(&untouched, state: .idle, frameIndex: 0, config: .defaultCharacter())
        try expectEqual(untouched, baseIdleGrid, "Default character config must leave pixel grid unchanged")

        // 2. Palette replacement recolors hair, iris, outfit & ribbons while preserving skin and notify alert badge
        let recoloredConfig = CharacterConfig(
            hairStyle: .twintails,
            hairColor: "#7CE8C8",     // Mint hair
            eyeColor: "#E03E63",      // Ruby eyes
            outfitStyle: .conductorUniform,
            outfitColor: "#C93B5B",   // Crimson dress
            ribbonColor: "#F6CF65",   // Golden hair ribbons
            collarBowColor: "#4ED2F8" // Cyan neck bow
        )

        var mintIdle = baseIdleGrid
        CharacterPixelCustomizer.customizeGrid(&mintIdle, state: .idle, frameIndex: 0, config: recoloredConfig)
        let expectedMint = CharacterPixelCustomizer.PixelRGBA(0x7C, 0xE8, 0xC8, 255)
        let expectedCrimson = CharacterPixelCustomizer.PixelRGBA(0xC9, 0x3B, 0x5B, 255)

        let hasOldHair = mintIdle.pixels.contains(where: { $0.approximatelyMatches(CharacterPixelCustomizer.BasePalette.hairMain) })
        let hasNewMintHair = mintIdle.pixels.contains(where: { $0.approximatelyMatches(expectedMint) })
        let hasNewCrimsonDress = mintIdle.pixels.contains(where: { $0.approximatelyMatches(expectedCrimson) })
        try expect(!hasOldHair, "Old sakura hair pixels should all be replaced")
        try expect(hasNewMintHair, "New mint hair pixels should appear")
        try expect(hasNewCrimsonDress, "New crimson outfit pixels should appear")

        // Verify `notify_0.png` top-right '!' alert badge (at x=38..43, y=5..11) keeps its high-contrast coral red even when collarBowColor changes
        var styledNotify = baseNotifyGrid
        CharacterPixelCustomizer.customizeGrid(&styledNotify, state: .notify, frameIndex: 0, config: recoloredConfig)
        let badgeCoralSample = styledNotify.get(38, 5)
        try expect(
            badgeCoralSample.approximatelyMatches(CharacterPixelCustomizer.BasePalette.coralMain),
            "Alert '!' badge at top-right must preserve coral red visibility"
        )

        // 3. Hairstyle silhouette transform (`shortBob`) removes outer twin-tails cleanly & adds bob locks + accessories
        let bobMaidConfig = CharacterConfig(
            hairStyle: .shortBob,
            hairColor: "#B89AF8",
            eyeColor: "emerald",
            outfitStyle: .maid,
            outfitColor: "#2A2838",
            ribbonColor: "#00E5FF",
            accessories: [.catEars, .glasses]
        )
        var bobGrid = baseIdleGrid
        CharacterPixelCustomizer.customizeGrid(&bobGrid, state: .idle, frameIndex: 0, config: bobMaidConfig)

        // Outer left twin-tail tip at x=12, y=22 (present in base twintails) should now be cleared in shortBob
        try expect(baseIdleGrid.get(12, 20).a > 0, "Base twintails should have pixels in outer twin-tail zone")
        try expectEqual(bobGrid.get(12, 20).a, 0, "shortBob should trim outer hanging twin-tail locks")

        // Maid apron should add crisp white pixels on skirt center (x=24, y=32)
        try expectEqual(bobGrid.get(24, 32), CharacterPixelCustomizer.BasePalette.pureWhite, "Maid outfit should stamp white apron")

        // Glasses should stamp frame rim around eye row (hx=24, hy=8 -> ey=17, rim at x=18, y=17)
        try expectEqual(bobGrid.get(18, 17), CharacterPixelCustomizer.PixelRGBA(74, 58, 86, 255), "Glasses rim should be stamped")
    }

    static func fsEventsDirectoryWatcherHotReloadAndSelfWriteSuppression() throws {
        let fm = FileManager.default
        let tempRoot = fm.temporaryDirectory
            .appendingPathComponent("ConductorPetWatcherTest-\(UUID().uuidString)", isDirectory: true)
        defer { try? fm.removeItem(at: tempRoot) }

        let ws = DesktopPetWorkspace(rootDirectoryURL: tempRoot)
        try ws.bootstrapIfNeeded(allowLegacyMigration: false)

        final class DiffBox: @unchecked Sendable {
            private let lock = NSLock()
            private var diffs: [DesktopPetReloadDiff] = []

            func append(_ diff: DesktopPetReloadDiff) {
                lock.lock()
                diffs.append(diff)
                lock.unlock()
            }

            func snapshot() -> [DesktopPetReloadDiff] {
                lock.lock()
                defer { lock.unlock() }
                return diffs
            }

            func clear() {
                lock.lock()
                diffs.removeAll()
                lock.unlock()
            }
        }

        let box = DiffBox()
        let watcher = DesktopPetDirectoryWatcher(workspace: ws) { diff in
            box.append(diff)
        }
        watcher.start()
        defer { watcher.stop() }

        // Give FSEvents stream 80ms to attach on its dispatch queue
        Thread.sleep(forTimeInterval: 0.08)

        // 1. Self-write suppression: saving & immediately syncing baseline produces zero external diff
        let roomStore = RoomConfigStore(configFileURL: ws.roomConfigURL)
        var cafeRoom = RoomConfig.preset(for: .cafe)
        cafeRoom.furniture.hasCat = true
        try roomStore.save(cafeRoom)
        watcher.syncBaselineAfterSelfWrite()
        let selfCheck = watcher.checkNow()
        try expectEqual(selfCheck.hasAnyChange, false, "Self-write synced baseline must not trigger redundant reload")
        box.clear()

        // 2. External atomic edit to `character_config.json` -> automatically detected by live FSEvents/watcher
        let charStore = CharacterConfigStore(configFileURL: ws.characterConfigURL)
        let newChar = CharacterConfig(
            name: "ホットリロードちゃん",
            hairStyle: .ponytail,
            hairColor: "#F6CF65",
            eyeColor: "#2ECC8B",
            outfitStyle: .hoodie,
            outfitColor: "#4ED2F8",
            accessories: [.headphones]
        )
        try charStore.save(newChar)

        let charDeadline = Date().addingTimeInterval(1.5)
        while Date() < charDeadline {
            if box.snapshot().contains(where: { $0.characterConfigChanged }) {
                break
            }
            Thread.sleep(forTimeInterval: 0.04)
        }
        try expect(
            box.snapshot().contains(where: { $0.characterConfigChanged }),
            "FSEvents watcher must detect atomic character_config.json edit without restart"
        )
        box.clear()

        // 3. Dropping a new PNG into `custom_sprites/idle_0.png` -> automatically detected
        let srcSprite = resolveTestSpritesDir().appendingPathComponent("notify_0.png")
        let dstSprite = ws.customSpritesDirectoryURL.appendingPathComponent("idle_0.png")
        try fm.copyItem(at: srcSprite, to: dstSprite)

        let spriteDeadline = Date().addingTimeInterval(1.5)
        while Date() < spriteDeadline {
            if box.snapshot().contains(where: { $0.customSpritesChanged }) {
                break
            }
            Thread.sleep(forTimeInterval: 0.04)
        }
        try expect(
            box.snapshot().contains(where: { $0.customSpritesChanged }),
            "FSEvents watcher must detect new PNG dropped into custom_sprites/"
        )
        box.clear()

        // 4. Writing `command.json` -> automatically detected as IPC command arrival
        let cmd = DesktopPetCommand(id: "cmd-1", action: "say", text: "テスト発話✨")
        let cmdData = try JSONEncoder().encode(cmd)
        try cmdData.write(to: ws.commandFileURL, options: .atomic)

        let cmdDeadline = Date().addingTimeInterval(1.5)
        while Date() < cmdDeadline {
            if box.snapshot().contains(where: { $0.commandFileArrived }) {
                break
            }
            Thread.sleep(forTimeInterval: 0.04)
        }
        // 5. Writing `preferences.json` -> automatically detected as preferences hot-reload
        box.clear()
        let prefsStore = DesktopPetPreferencesStore(configFileURL: ws.preferencesURL)
        try prefsStore.save(
            DesktopPetPreferences(
                displayMode: .floating,
                isPetVisible: true,
                showRoomBackground: true,
                scale: 4,
                walkEnabled: false,
                autoEvacuateToMenuBar: false,
                joinAllSpaces: true,
                manualStayInMenuBar: false
            )
        )
        let loadedPrefs = try prefsStore.load(from: ws.preferencesURL)
        try expectEqual(loadedPrefs.displayMode, .floating)
        try expectEqual(loadedPrefs.scale, 4)
        try expectEqual(loadedPrefs.walkEnabled, false)

        let prefsDeadline = Date().addingTimeInterval(1.5)
        while Date() < prefsDeadline {
            if box.snapshot().contains(where: { $0.preferencesChanged }) {
                break
            }
            Thread.sleep(forTimeInterval: 0.04)
        }
        try expect(
            box.snapshot().contains(where: { $0.preferencesChanged }),
            "FSEvents watcher must detect preferences.json hot-reload"
        )
    }
}
