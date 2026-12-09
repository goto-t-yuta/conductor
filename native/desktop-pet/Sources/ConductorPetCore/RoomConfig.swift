import Foundation

public enum RoomTheme: String, CaseIterable, Codable, Equatable, Sendable {
    case cozyWood = "cozy_wood"
    case cafe = "cafe"
    case cyberpunk = "cyberpunk"
    case botanical = "botanical"
    case pastel = "pastel"
    case washitsu = "washitsu"
    case minimal = "minimal"

    public var labelJA: String {
        switch self {
        case .cozyWood: return "ナチュラル木目ルーム"
        case .cafe: return "温かいカフェ風"
        case .cyberpunk: return "サイバーパンク書斎"
        case .botanical: return "ボタニカル植物ルーム"
        case .pastel: return "パステルガーリー"
        case .washitsu: return "和モダン畳ルーム"
        case .minimal: return "北欧ミニマル"
        }
    }
}

public enum RoomTimeOfDay: String, CaseIterable, Codable, Equatable, Sendable {
    case auto = "auto"
    case morning = "morning"
    case day = "day"
    case sunset = "sunset"
    case night = "night"

    public var labelJA: String {
        switch self {
        case .auto: return "自動（現在時刻）"
        case .morning: return "朝"
        case .day: return "昼"
        case .sunset: return "夕方"
        case .night: return "夜"
        }
    }
}

public enum RoomResolvedTime: String, CaseIterable, Equatable, Sendable {
    case morning
    case day
    case sunset
    case night

    public var labelJA: String {
        switch self {
        case .morning: return "朝"
        case .day: return "昼"
        case .sunset: return "夕方"
        case .night: return "夜"
        }
    }
}

public enum RoomWeather: String, CaseIterable, Codable, Equatable, Sendable {
    case clear = "clear"
    case rain = "rain"
    case snow = "snow"

    public var labelJA: String {
        switch self {
        case .clear: return "晴れ"
        case .rain: return "雨"
        case .snow: return "雪"
        }
    }
}

public enum RoomLighting: String, CaseIterable, Codable, Equatable, Sendable {
    case natural = "natural"
    case warm = "warm"
    case neon = "neon"
    case dim = "dim"

    public var labelJA: String {
        switch self {
        case .natural: return "自然光"
        case .warm: return "暖色ランプ"
        case .neon: return "ネオン"
        case .dim: return "間接照明"
        }
    }
}

public enum RoomLoungeType: String, CaseIterable, Codable, Equatable, Sendable {
    case sofa = "sofa"
    case bed = "bed"
    case kotatsu = "kotatsu"
    case none = "none"

    public var labelJA: String {
        switch self {
        case .sofa: return "ソファ"
        case .bed: return "ベッド"
        case .kotatsu: return "こたつ"
        case .none: return "なし"
        }
    }
}

public struct RoomFurnitureSet: Codable, Equatable, Sendable {
    public var hasWindow: Bool
    public var hasDesk: Bool
    public var dualMonitor: Bool
    public var hasBookshelf: Bool
    public var plantLevel: Int // 0..3
    public var hasRug: Bool
    public var loungeType: RoomLoungeType
    public var hasCat: Bool
    public var hasCoffeeCorner: Bool
    public var hasFloorLamp: Bool
    public var hasWallArt: Bool
    public var hasWallClock: Bool
    public var hasAquarium: Bool

    public init(
        hasWindow: Bool = true,
        hasDesk: Bool = true,
        dualMonitor: Bool = false,
        hasBookshelf: Bool = true,
        plantLevel: Int = 1,
        hasRug: Bool = true,
        loungeType: RoomLoungeType = .sofa,
        hasCat: Bool = false,
        hasCoffeeCorner: Bool = true,
        hasFloorLamp: Bool = true,
        hasWallArt: Bool = true,
        hasWallClock: Bool = true,
        hasAquarium: Bool = false
    ) {
        self.hasWindow = hasWindow
        self.hasDesk = hasDesk
        self.dualMonitor = dualMonitor
        self.hasBookshelf = hasBookshelf
        self.plantLevel = min(3, max(0, plantLevel))
        self.hasRug = hasRug
        self.loungeType = loungeType
        self.hasCat = hasCat
        self.hasCoffeeCorner = hasCoffeeCorner
        self.hasFloorLamp = hasFloorLamp
        self.hasWallArt = hasWallArt
        self.hasWallClock = hasWallClock
        self.hasAquarium = hasAquarium
    }
}

public struct RoomCustomColors: Codable, Equatable, Sendable {
    public var wallHex: String?
    public var floorHex: String?
    public var rugHex: String?
    public var accentHex: String?

    public init(
        wallHex: String? = nil,
        floorHex: String? = nil,
        rugHex: String? = nil,
        accentHex: String? = nil
    ) {
        self.wallHex = wallHex
        self.floorHex = floorHex
        self.rugHex = rugHex
        self.accentHex = accentHex
    }

    public var isEmpty: Bool {
        wallHex == nil && floorHex == nil && rugHex == nil && accentHex == nil
    }
}

public struct RoomConfig: Codable, Equatable, Sendable {
    public var version: Int
    public var theme: RoomTheme
    public var timeOfDay: RoomTimeOfDay
    public var weather: RoomWeather
    public var lighting: RoomLighting
    public var furniture: RoomFurnitureSet
    public var customColors: RoomCustomColors?
    public var customBackgroundImagePath: String?
    public var lastPrompt: String?

    public init(
        version: Int = 1,
        theme: RoomTheme = .cozyWood,
        timeOfDay: RoomTimeOfDay = .auto,
        weather: RoomWeather = .clear,
        lighting: RoomLighting = .warm,
        furniture: RoomFurnitureSet = RoomFurnitureSet(),
        customColors: RoomCustomColors? = nil,
        customBackgroundImagePath: String? = nil,
        lastPrompt: String? = nil
    ) {
        self.version = version
        self.theme = theme
        self.timeOfDay = timeOfDay
        self.weather = weather
        self.lighting = lighting
        self.furniture = furniture
        self.customColors = customColors
        self.customBackgroundImagePath = customBackgroundImagePath
        self.lastPrompt = lastPrompt
    }

    public static func defaultRoom() -> RoomConfig {
        RoomConfig()
    }

    public static func preset(for theme: RoomTheme) -> RoomConfig {
        switch theme {
        case .cozyWood:
            return RoomConfig(
                theme: .cozyWood,
                timeOfDay: .auto,
                weather: .clear,
                lighting: .warm,
                furniture: RoomFurnitureSet(
                    hasWindow: true,
                    hasDesk: true,
                    dualMonitor: false,
                    hasBookshelf: true,
                    plantLevel: 1,
                    hasRug: true,
                    loungeType: .sofa,
                    hasCat: false,
                    hasCoffeeCorner: true,
                    hasFloorLamp: true,
                    hasWallArt: true,
                    hasWallClock: true,
                    hasAquarium: false
                )
            )
        case .cafe:
            return RoomConfig(
                theme: .cafe,
                timeOfDay: .sunset,
                weather: .clear,
                lighting: .warm,
                furniture: RoomFurnitureSet(
                    hasWindow: true,
                    hasDesk: true,
                    dualMonitor: false,
                    hasBookshelf: true,
                    plantLevel: 2,
                    hasRug: true,
                    loungeType: .sofa,
                    hasCat: false,
                    hasCoffeeCorner: true,
                    hasFloorLamp: true,
                    hasWallArt: true,
                    hasWallClock: true,
                    hasAquarium: false
                )
            )
        case .cyberpunk:
            return RoomConfig(
                theme: .cyberpunk,
                timeOfDay: .night,
                weather: .clear,
                lighting: .neon,
                furniture: RoomFurnitureSet(
                    hasWindow: true,
                    hasDesk: true,
                    dualMonitor: true,
                    hasBookshelf: true,
                    plantLevel: 1,
                    hasRug: true,
                    loungeType: .bed,
                    hasCat: false,
                    hasCoffeeCorner: true,
                    hasFloorLamp: true,
                    hasWallArt: true,
                    hasWallClock: true,
                    hasAquarium: false
                )
            )
        case .botanical:
            return RoomConfig(
                theme: .botanical,
                timeOfDay: .day,
                weather: .clear,
                lighting: .natural,
                furniture: RoomFurnitureSet(
                    hasWindow: true,
                    hasDesk: true,
                    dualMonitor: false,
                    hasBookshelf: true,
                    plantLevel: 3,
                    hasRug: true,
                    loungeType: .sofa,
                    hasCat: false,
                    hasCoffeeCorner: true,
                    hasFloorLamp: false,
                    hasWallArt: true,
                    hasWallClock: true,
                    hasAquarium: false
                )
            )
        case .pastel:
            return RoomConfig(
                theme: .pastel,
                timeOfDay: .day,
                weather: .clear,
                lighting: .natural,
                furniture: RoomFurnitureSet(
                    hasWindow: true,
                    hasDesk: true,
                    dualMonitor: false,
                    hasBookshelf: true,
                    plantLevel: 1,
                    hasRug: true,
                    loungeType: .bed,
                    hasCat: true,
                    hasCoffeeCorner: true,
                    hasFloorLamp: true,
                    hasWallArt: true,
                    hasWallClock: true,
                    hasAquarium: false
                )
            )
        case .washitsu:
            return RoomConfig(
                theme: .washitsu,
                timeOfDay: .sunset,
                weather: .clear,
                lighting: .warm,
                furniture: RoomFurnitureSet(
                    hasWindow: true,
                    hasDesk: true,
                    dualMonitor: false,
                    hasBookshelf: true,
                    plantLevel: 2,
                    hasRug: false,
                    loungeType: .kotatsu,
                    hasCat: true,
                    hasCoffeeCorner: true,
                    hasFloorLamp: true,
                    hasWallArt: true,
                    hasWallClock: false,
                    hasAquarium: false
                )
            )
        case .minimal:
            return RoomConfig(
                theme: .minimal,
                timeOfDay: .day,
                weather: .clear,
                lighting: .natural,
                furniture: RoomFurnitureSet(
                    hasWindow: true,
                    hasDesk: true,
                    dualMonitor: false,
                    hasBookshelf: false,
                    plantLevel: 1,
                    hasRug: true,
                    loungeType: .sofa,
                    hasCat: false,
                    hasCoffeeCorner: false,
                    hasFloorLamp: true,
                    hasWallArt: false,
                    hasWallClock: true,
                    hasAquarium: false
                )
            )
        }
    }

    public func resolvedTimeOfDay(at date: Date = Date(), calendar: Calendar = .current) -> RoomResolvedTime {
        switch timeOfDay {
        case .morning: return .morning
        case .day: return .day
        case .sunset: return .sunset
        case .night: return .night
        case .auto:
            let hour = calendar.component(.hour, from: date)
            switch hour {
            case 5...9:
                return .morning
            case 10...15:
                return .day
            case 16...18:
                return .sunset
            default:
                return .night
            }
        }
    }
}

public struct RoomPromptPresetSuggestion: Identifiable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let prompt: String

    public init(id: String, title: String, prompt: String) {
        self.id = id
        self.title = title
        self.prompt = prompt
    }
}

public struct RoomPromptApplyResult: Equatable, Sendable {
    public let config: RoomConfig
    public let changedItems: [String]

    public init(config: RoomConfig, changedItems: [String]) {
        self.config = config
        self.changedItems = changedItems
    }

    public var summaryJA: String {
        if changedItems.isEmpty {
            return "お部屋の雰囲気を微調整したよ✨"
        }
        return changedItems.joined(separator: " / ")
    }
}

public enum RoomPromptParser {
    public static let sampleSuggestions: [RoomPromptPresetSuggestion] = [
        RoomPromptPresetSuggestion(
            id: "cyberpunk_night",
            title: "🌃 夜のサイバーパンク書斎",
            prompt: "夜のサイバーパンクな書斎、デュアルモニターと猫を追加"
        ),
        RoomPromptPresetSuggestion(
            id: "warm_cafe",
            title: "☕ カフェ風の温かい部屋",
            prompt: "カフェ風の温かい部屋、植物多めとコーヒー"
        ),
        RoomPromptPresetSuggestion(
            id: "sunny_botanical",
            title: "🌿 植物多めの明るい部屋",
            prompt: "植物たっぷりの明るい朝の部屋、本棚とソファ"
        ),
        RoomPromptPresetSuggestion(
            id: "rainy_sunset",
            title: "🌇 雨の夕暮れベッドルーム",
            prompt: "雨の夕暮れ、ベッドと本棚がある落ち着いた部屋、猫"
        ),
        RoomPromptPresetSuggestion(
            id: "washitsu_kotatsu",
            title: "🍵 和モダンこたつ部屋",
            prompt: "和風の畳とこたつの部屋、猫と観葉植物"
        ),
        RoomPromptPresetSuggestion(
            id: "pastel_aquarium",
            title: "🎀 パステル＆水槽の部屋",
            prompt: "パステルピンクの可愛い部屋、ベッドと水槽と猫を追加"
        )
    ]

    public static func apply(prompt rawPrompt: String, to current: RoomConfig = .defaultRoom()) -> RoomPromptApplyResult {
        let trimmed = rawPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return RoomPromptApplyResult(config: current, changedItems: [])
        }

        let lower = trimmed.lowercased()

        // Full reset keywords
        if matchesAny(lower, ["リセット", "初期状態", "デフォルトに戻", "reset", "default room"]) {
            var resetCfg = RoomConfig.defaultRoom()
            resetCfg.lastPrompt = trimmed
            return RoomPromptApplyResult(config: resetCfg, changedItems: ["初期のお部屋にリセット"])
        }

        var next = current
        var changes: [String] = []

        // 1. Theme detection (if a theme is named, load its base preset while preserving custom background only if not resetting theme)
        if let detectedTheme = detectTheme(in: lower) {
            let previousCustomBG = current.customBackgroundImagePath
            next = RoomConfig.preset(for: detectedTheme)
            next.customBackgroundImagePath = previousCustomBG
            changes.append("テーマ: \(detectedTheme.labelJA)")
        }

        // 2. Time of day
        if matchesAny(lower, ["自動時間", "時刻連動", "auto time", "リアルタイム時間"]) {
            next.timeOfDay = .auto
            changes.append("時間帯: 自動")
        } else if matchesAny(lower, ["夜", "深夜", "真夜中", "星空", "月夜", "night", "midnight"]) {
            next.timeOfDay = .night
            changes.append("時間帯: 夜")
        } else if matchesAny(lower, ["夕", "夕暮れ", "夕焼け", "黄昏", "sunset", "evening", "dusk"]) {
            next.timeOfDay = .sunset
            changes.append("時間帯: 夕方")
        } else if matchesAny(lower, ["朝", "早朝", "朝日", "morning", "sunrise", "dawn"]) {
            next.timeOfDay = .morning
            changes.append("時間帯: 朝")
        } else if matchesAny(lower, ["昼", "日中", "明るい部屋", "晴れた昼", "daytime", "sunny", "bright"]) {
            next.timeOfDay = .day
            changes.append("時間帯: 昼")
        }

        // 3. Weather
        if matchesAny(lower, ["雨", "レイニー", "rain", "rainy"]) {
            next.weather = .rain
            changes.append("天気: 雨")
        } else if matchesAny(lower, ["雪", "スノー", "snow", "snowy"]) {
            next.weather = .snow
            changes.append("天気: 雪")
        } else if matchesAny(lower, ["晴れ", "快晴", "clear sky"]) {
            next.weather = .clear
            changes.append("天気: 晴れ")
        }

        // 4. Lighting
        if matchesAny(lower, ["ネオン", "ゲーミング", "レーザー", "neon", "rgb", "cyber"]) {
            next.lighting = .neon
            changes.append("照明: ネオン")
        } else if matchesAny(lower, ["温か", "暖か", "暖色", "電球色", "オレンジの光", "warm", "cozy"]) {
            next.lighting = .warm
            changes.append("照明: 暖色")
        } else if matchesAny(lower, ["暗め", "落ち着いた", "間接照明", "ムーディ", "dim", "moody", "calm"]) {
            next.lighting = .dim
            changes.append("照明: 間接照明")
        } else if matchesAny(lower, ["自然光", "日差し", "明るい光", "natural light", "sunlight"]) {
            next.lighting = .natural
            changes.append("照明: 自然光")
        }

        // 5. Furniture & small items (supports negation like "猫なし" / "no cat" / "猫を消す")
        if isNegated(in: lower, targets: ["猫", "ねこ", "ネコ", "にゃんこ", "cat"]) {
            next.furniture.hasCat = false
            changes.append("猫: なし")
        } else if matchesAny(lower, ["猫", "ねこ", "ネコ", "にゃんこ", "三毛猫", "黒猫", "cat", "kitty", "kitten"]) {
            next.furniture.hasCat = true
            changes.append("猫を追加")
        }

        if isNegated(in: lower, targets: ["本棚", "書棚", "bookshelf", "books"]) {
            next.furniture.hasBookshelf = false
            changes.append("本棚: なし")
        } else if matchesAny(lower, ["本棚", "書棚", "書斎", "本", "読書", "bookshelf", "library", "study"]) {
            next.furniture.hasBookshelf = true
            if !changes.contains(where: { $0.contains("書斎") }) {
                changes.append("本棚あり")
            }
        }

        if isNegated(in: lower, targets: ["植物", "観葉植物", "グリーン", "plant", "plants"]) {
            next.furniture.plantLevel = 0
            changes.append("植物: なし")
        } else if matchesAny(lower, ["植物多め", "植物たっぷり", "植物たくさん", "ジャングル", "緑いっぱい", "観葉植物多め", "lots of plants", "many plants", "botanical"]) {
            next.furniture.plantLevel = 3
            changes.append("観葉植物: 多め")
        } else if matchesAny(lower, ["植物", "観葉植物", "グリーン", "鉢植え", "モンステラ", "plant", "plants", "greenery"]) {
            next.furniture.plantLevel = max(2, next.furniture.plantLevel)
            changes.append("観葉植物を追加")
        }

        if matchesAny(lower, ["デュアルモニター", "マルチモニター", "2画面", "トリプルモニター", "ワイドモニター", "ゲーミングpc", "dual monitor", "multi monitor"]) {
            next.furniture.hasDesk = true
            next.furniture.dualMonitor = true
            changes.append("デュアルモニター")
        } else if matchesAny(lower, ["シングルモニター", "ノートだけ", "single monitor"]) {
            next.furniture.dualMonitor = false
            changes.append("シングルモニター")
        }

        if isNegated(in: lower, targets: ["ベッド", "ソファ", "こたつ", "bed", "sofa"]) &&
            matchesAny(lower, ["ベッドなし", "ソファなし", "ラウンジなし"]) {
            next.furniture.loungeType = .none
            changes.append("くつろぎ家具: なし")
        } else if matchesAny(lower, ["こたつ", "コタツ", "炬燵", "kotatsu"]) {
            next.furniture.loungeType = .kotatsu
            changes.append("こたつを配置")
        } else if matchesAny(lower, ["ベッド", "布団", "寝室", "bed", "bedroom"]) {
            next.furniture.loungeType = .bed
            changes.append("ベッドを配置")
        } else if matchesAny(lower, ["ソファ", "カウチ", "sofa", "couch"]) {
            next.furniture.loungeType = .sofa
            changes.append("ソファを配置")
        }

        if isNegated(in: lower, targets: ["ラグ", "カーペット", "絨毯", "rug", "carpet"]) {
            next.furniture.hasRug = false
            changes.append("ラグ: なし")
        } else if matchesAny(lower, ["ラグ", "カーペット", "絨毯", "マット", "rug", "carpet"]) {
            next.furniture.hasRug = true
            changes.append("ラグを配置")
        }

        if isNegated(in: lower, targets: ["水槽", "アクアリウム", "aquarium", "fish"]) {
            next.furniture.hasAquarium = false
            changes.append("水槽: なし")
        } else if matchesAny(lower, ["水槽", "アクアリウム", "熱帯魚", "金魚", "魚", "aquarium", "fish tank"]) {
            next.furniture.hasAquarium = true
            changes.append("水槽を追加")
        }

        if isNegated(in: lower, targets: ["窓", "window"]) {
            next.furniture.hasWindow = false
            changes.append("窓: なし")
        } else if matchesAny(lower, ["窓", "大きな窓", "window"]) {
            next.furniture.hasWindow = true
        }

        if matchesAny(lower, ["コーヒー", "エスプレッソ", "マグカップ", "ティー", "紅茶", "coffee", "tea", "espresso"]) {
            next.furniture.hasCoffeeCorner = true
            changes.append("コーヒーコーナー")
        }

        if isNegated(in: lower, targets: ["ランプ", "フロアランプ", "lamp"]) {
            next.furniture.hasFloorLamp = false
        } else if matchesAny(lower, ["ランプ", "フロアランプ", "スタンドライト", "lamp"]) {
            next.furniture.hasFloorLamp = true
            changes.append("フロアランプ")
        }

        // 6. Color overrides (e.g. "ピンクの壁", "青いラグ", "ミントの部屋", or hex "#3a506b")
        var colors = next.customColors ?? RoomCustomColors()
        applyColorKeywords(in: lower, to: &colors, changes: &changes)
        next.customColors = colors.isEmpty ? nil : colors

        next.lastPrompt = trimmed
        return RoomPromptApplyResult(config: next, changedItems: changes)
    }

    private static func detectTheme(in lower: String) -> RoomTheme? {
        if matchesAny(lower, ["サイバーパンク", "サイバー", "近未来", "SF", "ハッカー", "cyberpunk", "scifi", "sci-fi", "futuristic"]) {
            return .cyberpunk
        }
        if matchesAny(lower, ["カフェ", "喫茶", "コーヒーショップ", "レンガ", "cafe", "coffee shop", "bistro"]) {
            return .cafe
        }
        if matchesAny(lower, ["和風", "和室", "和モダン", "畳", "旅館", "japanese", "tatami", "washitsu", "zen"]) {
            return .washitsu
        }
        if matchesAny(lower, ["パステル", "ゆめかわ", "ガーリー", "姫系", "かわいいピンク", "pastel", "kawaii", "girly"]) {
            return .pastel
        }
        if matchesAny(lower, ["ボタニカル", "温室", "ナチュラル植物", "森の部屋", "botanical", "greenhouse"]) {
            return .botanical
        }
        if matchesAny(lower, ["ミニマル", "シンプル", "北欧", "モダン白", "minimal", "minimalist", "scandinavian", "nordic"]) {
            return .minimal
        }
        if matchesAny(lower, ["木目", "ウッディ", "木の部屋", "ログハウス", "ナチュラルな部屋", "woody", "cozy wood"]) {
            return .cozyWood
        }
        return nil
    }

    private static func applyColorKeywords(
        in lower: String,
        to colors: inout RoomCustomColors,
        changes: inout [String]
    ) {
        let colorPalette: [(keywords: [String], nameJA: String, wall: String, rug: String, accent: String)] = [
            (["ピンク", "桜色", "pink", "sakura"], "ピンク", "#F4DCE4", "#E68AAE", "#FF6FA5"),
            (["青", "ブルー", "ネイビー", "blue", "navy"], "ブルー", "#2A3654", "#4A78B8", "#5EC8F8"),
            (["緑", "グリーン", "ミント", "セージ", "green", "mint", "sage"], "グリーン", "#DCE8DF", "#5E9E7E", "#7AD6A4"),
            (["紫", "パープル", "ラベンダー", "purple", "lavender", "violet"], "ラベンダー", "#E2DCF2", "#8872C8", "#B494FF"),
            (["ベージュ", "アイボリー", "クリーム", "beige", "ivory", "cream"], "アイボリー", "#F3ECE1", "#C9A882", "#E09F67"),
            (["黒", "ダーク", "モノトーン", "black", "dark mode"], "ダーク", "#232530", "#454A60", "#70D6FF")
        ]

        for entry in colorPalette {
            guard matchesAny(lower, entry.keywords) else { continue }
            if matchesAny(lower, ["壁", "クロス", "wall"]) {
                colors.wallHex = entry.wall
                changes.append("壁色: \(entry.nameJA)")
            } else if matchesAny(lower, ["ラグ", "カーペット", "マット", "rug", "carpet"]) {
                colors.rugHex = entry.rug
                changes.append("ラグ色: \(entry.nameJA)")
            } else if !matchesAny(lower, ["パステル", "サイバー", "カフェ", "ボタニカル"]) {
                // General color tint when no specific theme already explained it
                colors.rugHex = entry.rug
                colors.accentHex = entry.accent
                changes.append("アクセント色: \(entry.nameJA)")
            }
        }
    }

    private static func matchesAny(_ text: String, _ patterns: [String]) -> Bool {
        for p in patterns where text.contains(p.lowercased()) {
            return true
        }
        return false
    }

    private static func isNegated(in text: String, targets: [String]) -> Bool {
        let negSuffixes = ["なし", "無し", "を消", "を削除", "撤去", "なくす", "いらない", "オフ"]
        let negPrefixes = ["no ", "without ", "remove "]
        for target in targets {
            let t = target.lowercased()
            guard text.contains(t) else { continue }
            for suf in negSuffixes where text.contains("\(t)\(suf)") || text.contains("\(t)を\(suf)") {
                return true
            }
            for pre in negPrefixes where text.contains("\(pre)\(t)") {
                return true
            }
        }
        return false
    }
}

public final class RoomConfigStore: @unchecked Sendable {
    public let configFileURL: URL

    public init(configFileURL: URL = RoomConfigStore.defaultConfigFileURL()) {
        self.configFileURL = configFileURL
    }

    public static func defaultConfigFileURL() -> URL {
        DesktopPetWorkspace.defaultDirectoryURL()
            .appendingPathComponent("room_config.json", isDirectory: false)
    }

    public func loadOrDefault() -> RoomConfig {
        guard FileManager.default.fileExists(atPath: configFileURL.path) else {
            let initial = RoomConfig.defaultRoom()
            try? save(initial)
            return initial
        }
        do {
            return try load(from: configFileURL)
        } catch {
            return RoomConfig.defaultRoom()
        }
    }

    public func load(from url: URL) throws -> RoomConfig {
        let data = try Data(contentsOf: url)
        let decoder = JSONDecoder()
        return try decoder.decode(RoomConfig.self, from: data)
    }

    public func save(_ config: RoomConfig) throws {
        let dir = configFileURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let data = try Self.encodeJSON(config)
        try data.write(to: configFileURL, options: .atomic)
    }

    public static func encodeJSON(_ config: RoomConfig) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(config)
    }

    public static func decodeJSON(_ text: String) throws -> RoomConfig {
        guard let data = text.data(using: .utf8) else {
            throw NSError(domain: "RoomConfigStore", code: 1, userInfo: [
                NSLocalizedDescriptionKey: "UTF-8 JSON data conversion failed"
            ])
        }
        return try JSONDecoder().decode(RoomConfig.self, from: data)
    }
}
