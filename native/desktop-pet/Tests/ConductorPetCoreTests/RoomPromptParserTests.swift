import ConductorPetCore
import Foundation

enum RoomPromptParserTests {
    static func themeAndFurniturePromptParsing() throws {
        let base = RoomConfig.defaultRoom()

        let cyber = RoomPromptParser.apply(
            prompt: "夜のサイバーパンクな書斎、デュアルモニターと猫を追加",
            to: base
        )
        try expectEqual(cyber.config.theme, .cyberpunk)
        try expectEqual(cyber.config.timeOfDay, .night)
        try expectEqual(cyber.config.lighting, .neon)
        try expectEqual(cyber.config.furniture.dualMonitor, true)
        try expectEqual(cyber.config.furniture.hasCat, true)
        try expectEqual(cyber.config.furniture.hasBookshelf, true)

        let cafe = RoomPromptParser.apply(
            prompt: "カフェ風の温かい部屋、雨の夕暮れ、植物多め",
            to: base
        )
        try expectEqual(cafe.config.theme, .cafe)
        try expectEqual(cafe.config.timeOfDay, .sunset)
        try expectEqual(cafe.config.weather, .rain)
        try expectEqual(cafe.config.lighting, .warm)
        try expectEqual(cafe.config.furniture.plantLevel, 3)

        let washitsu = RoomPromptParser.apply(
            prompt: "和風の畳とこたつの部屋、三毛猫",
            to: base
        )
        try expectEqual(washitsu.config.theme, .washitsu)
        try expectEqual(washitsu.config.furniture.loungeType, .kotatsu)
        try expectEqual(washitsu.config.furniture.hasCat, true)
    }

    static func incrementalEditsNegationColorsAndReset() throws {
        var current = RoomPromptParser.apply(
            prompt: "夜のサイバーパンクな書斎、猫を追加",
            to: .defaultRoom()
        ).config
        try expectEqual(current.furniture.hasCat, true)

        // Incremental prompt without naming a new theme preserves cyberpunk while editing specific items
        current = RoomPromptParser.apply(
            prompt: "猫を消す、ソファと水槽を追加、ピンクのラグ",
            to: current
        ).config
        try expectEqual(current.theme, .cyberpunk)
        try expectEqual(current.furniture.hasCat, false)
        try expectEqual(current.furniture.loungeType, .sofa)
        try expectEqual(current.furniture.hasAquarium, true)
        try expect(current.customColors?.rugHex != nil, "Expected custom pink rug color override")

        // Full reset
        let reset = RoomPromptParser.apply(prompt: "初期状態にリセット", to: current)
        try expectEqual(reset.config.theme, .cozyWood)
        try expectEqual(reset.config.furniture.hasAquarium, false)
        try expect(reset.config.customColors == nil)
    }

    static func timeResolutionAndJSONPersistence() throws {
        let autoRoom = RoomConfig.defaultRoom()
        let cal = Calendar(identifier: .gregorian)

        func dateAtHour(_ h: Int) -> Date {
            cal.date(from: DateComponents(year: 2026, month: 12, day: 9, hour: h, minute: 0))!
        }

        try expectEqual(autoRoom.resolvedTimeOfDay(at: dateAtHour(7), calendar: cal), .morning)
        try expectEqual(autoRoom.resolvedTimeOfDay(at: dateAtHour(13), calendar: cal), .day)
        try expectEqual(autoRoom.resolvedTimeOfDay(at: dateAtHour(17), calendar: cal), .sunset)
        try expectEqual(autoRoom.resolvedTimeOfDay(at: dateAtHour(23), calendar: cal), .night)

        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("ConductorPetRoomTests-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let fileURL = tempDir.appendingPathComponent("room_config.json")
        let store = RoomConfigStore(configFileURL: fileURL)

        var custom = RoomPromptParser.apply(
            prompt: "パステルピンクの可愛い部屋、ベッドと水槽と猫を追加",
            to: .defaultRoom()
        ).config
        custom.customBackgroundImagePath = "/tmp/custom_ai_room.png"

        try store.save(custom)
        let reloaded = store.loadOrDefault()
        try expectEqual(reloaded, custom)
        try expectEqual(reloaded.customBackgroundImagePath, "/tmp/custom_ai_room.png")

        let rawData = try RoomConfigStore.encodeJSON(custom)
        let rawText = String(data: rawData, encoding: .utf8)!
        let parsedDirect = try RoomConfigStore.decodeJSON(rawText)
        try expectEqual(parsedDirect, custom)
    }
}
