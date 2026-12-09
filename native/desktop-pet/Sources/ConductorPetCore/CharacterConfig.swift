import Foundation

public enum CharacterHairStyle: String, CaseIterable, Codable, Equatable, Sendable {
    case twintails = "twintails"
    case shortBob = "short_bob"
    case longStraight = "long_straight"
    case ponytail = "ponytail"
    case twinBuns = "twin_buns"

    public var labelJA: String {
        switch self {
        case .twintails: return "ツインテール"
        case .shortBob: return "ショートボブ"
        case .longStraight: return "ロングストレート"
        case .ponytail: return "ポニーテール"
        case .twinBuns: return "お団子ヘア"
        }
    }

    public static func parseFlexible(_ raw: String?) -> CharacterHairStyle? {
        guard let cleaned = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              !cleaned.isEmpty else {
            return nil
        }
        if let exact = CharacterHairStyle(rawValue: cleaned) {
            return exact
        }
        switch cleaned {
        case "twin_tails", "twin-tails", "twin", "ツインテ", "ツインテール":
            return .twintails
        case "bob", "short", "short-bob", "shortbob", "ボブ", "ショート", "ショートボブ":
            return .shortBob
        case "long", "straight", "long-straight", "longstraight", "hime", "ロング", "ストレート", "ロングヘア", "ロングストレート":
            return .longStraight
        case "pony", "pony_tail", "side_tail", "sidetail", "ポニテ", "ポニーテール", "サイドテール":
            return .ponytail
        case "bun", "buns", "twin-buns", "odango", "お団子", "おだんご", "お団子ヘア":
            return .twinBuns
        default:
            return nil
        }
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = Self.parseFlexible(raw) ?? .twintails
    }
}

public enum CharacterOutfitStyle: String, CaseIterable, Codable, Equatable, Sendable {
    case conductorUniform = "conductor_uniform"
    case hoodie = "hoodie"
    case maid = "maid"
    case cardigan = "cardigan"
    case sailor = "sailor"

    public var labelJA: String {
        switch self {
        case .conductorUniform: return "コンダクター制服"
        case .hoodie: return "パーカー"
        case .maid: return "メイド服"
        case .cardigan: return "ニットカーディガン"
        case .sailor: return "セーラー服"
        }
    }

    public static func parseFlexible(_ raw: String?) -> CharacterOutfitStyle? {
        guard let cleaned = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              !cleaned.isEmpty else {
            return nil
        }
        if let exact = CharacterOutfitStyle(rawValue: cleaned) {
            return exact
        }
        switch cleaned {
        case "uniform", "default", "blazer", "dress", "制服", "コンダクター制服", "ワンピース":
            return .conductorUniform
        case "parka", "casual", "sweatshirt", "パーカー", "フーディー", "私服":
            return .hoodie
        case "maid_dress", "apron", "メイド", "メイド服":
            return .maid
        case "sweater", "knit", "カーディガン", "ニット", "セーター":
            return .cardigan
        case "sailor_uniform", "school", "セーラー", "セーラー服":
            return .sailor
        default:
            return nil
        }
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = Self.parseFlexible(raw) ?? .conductorUniform
    }
}

public enum CharacterAccessory: String, CaseIterable, Codable, Equatable, Hashable, Sendable {
    case catEars = "cat_ears"
    case headphones = "headphones"
    case glasses = "glasses"
    case beret = "beret"
    case crown = "crown"
    case halo = "halo"
    case flowerClip = "flower_clip"
    case scarf = "scarf"

    public var labelJA: String {
        switch self {
        case .catEars: return "ネコミミ"
        case .headphones: return "ヘッドホン"
        case .glasses: return "メガネ"
        case .beret: return "ベレー帽"
        case .crown: return "ミニ王冠"
        case .halo: return "天使の輪"
        case .flowerClip: return "お花の髪飾り"
        case .scarf: return "マフラー"
        }
    }

    public static func parseFlexible(_ raw: String?) -> CharacterAccessory? {
        guard let cleaned = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
              !cleaned.isEmpty else {
            return nil
        }
        if let exact = CharacterAccessory(rawValue: cleaned) {
            return exact
        }
        switch cleaned {
        case "catears", "cat-ears", "nekomimi", "cat", "ネコミミ", "猫耳", "ねこみみ":
            return .catEars
        case "headphone", "headset", "ヘッドホン", "ヘッドフォン", "ヘッドセット":
            return .headphones
        case "eyeglasses", "megane", "specs", "メガネ", "眼鏡", "めがね":
            return .glasses
        case "hat", "ベレー", "ベレー帽", "帽子":
            return .beret
        case "tiara", "王冠", "クラウン", "ティアラ":
            return .crown
        case "angel_ring", "angel", "天使の輪", "ヘイロー":
            return .halo
        case "flower", "flower-clip", "hairpin", "花", "花飾り", "お花の髪飾り", "ヘアピン":
            return .flowerClip
        case "muffler", "マフラー", "スカーフ":
            return .scarf
        default:
            return nil
        }
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        guard let parsed = Self.parseFlexible(raw) else {
            throw DecodingError.dataCorruptedError(
                in: container,
                debugDescription: "Unknown CharacterAccessory: \(raw)"
            )
        }
        self = parsed
    }
}

public struct CharacterCustomDialogues: Codable, Equatable, Sendable {
    public var greeting: String?
    public var idle: [String]?
    public var working: [String]?
    public var needsInput: [String]?
    public var needsReview: [String]?
    public var failed: [String]?
    public var sleep: [String]?
    public var pickedUp: [String]?
    public var landing: [String]?

    public init(
        greeting: String? = nil,
        idle: [String]? = nil,
        working: [String]? = nil,
        needsInput: [String]? = nil,
        needsReview: [String]? = nil,
        failed: [String]? = nil,
        sleep: [String]? = nil,
        pickedUp: [String]? = nil,
        landing: [String]? = nil
    ) {
        self.greeting = greeting
        self.idle = idle
        self.working = working
        self.needsInput = needsInput
        self.needsReview = needsReview
        self.failed = failed
        self.sleep = sleep
        self.pickedUp = pickedUp
        self.landing = landing
    }

    public var isEmpty: Bool {
        (greeting?.isEmpty ?? true)
            && (idle?.isEmpty ?? true)
            && (working?.isEmpty ?? true)
            && (needsInput?.isEmpty ?? true)
            && (needsReview?.isEmpty ?? true)
            && (failed?.isEmpty ?? true)
            && (sleep?.isEmpty ?? true)
            && (pickedUp?.isEmpty ?? true)
            && (landing?.isEmpty ?? true)
    }
}

public struct CharacterConfig: Codable, Equatable, Sendable {
    public static let defaultName = "コンダクターちゃん"
    public static let defaultHairColor = "#EC94A0"
    public static let defaultEyeColor = "#3A88D8"
    public static let defaultOutfitColor = "#344274"
    public static let defaultRibbonColor = "#4ED2F8"
    public static let defaultCollarBowColor = "#FF5886"

    public var version: Int
    public var name: String
    public var hairStyle: CharacterHairStyle
    public var hairColor: String
    public var eyeColor: String
    public var skinTone: String?
    public var outfitStyle: CharacterOutfitStyle
    public var outfitColor: String
    public var ribbonColor: String
    public var collarBowColor: String?
    public var shoeColor: String?
    public var accessories: [CharacterAccessory]
    public var customDialogues: CharacterCustomDialogues?
    public var useCustomSprites: Bool
    public var spriteOverrides: [String: [String]]?
    public var customSpriteSheetPath: String?
    public var lastPrompt: String?

    public init(
        version: Int = 1,
        name: String = CharacterConfig.defaultName,
        hairStyle: CharacterHairStyle = .twintails,
        hairColor: String = CharacterConfig.defaultHairColor,
        eyeColor: String = CharacterConfig.defaultEyeColor,
        skinTone: String? = nil,
        outfitStyle: CharacterOutfitStyle = .conductorUniform,
        outfitColor: String = CharacterConfig.defaultOutfitColor,
        ribbonColor: String = CharacterConfig.defaultRibbonColor,
        collarBowColor: String? = nil,
        shoeColor: String? = nil,
        accessories: [CharacterAccessory] = [],
        customDialogues: CharacterCustomDialogues? = nil,
        useCustomSprites: Bool = true,
        spriteOverrides: [String: [String]]? = nil,
        customSpriteSheetPath: String? = nil,
        lastPrompt: String? = nil
    ) {
        self.version = version
        self.name = name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? Self.defaultName : name
        self.hairStyle = hairStyle
        self.hairColor = hairColor
        self.eyeColor = eyeColor
        self.skinTone = skinTone
        self.outfitStyle = outfitStyle
        self.outfitColor = outfitColor
        self.ribbonColor = ribbonColor
        self.collarBowColor = collarBowColor
        self.shoeColor = shoeColor
        self.accessories = Self.deduplicated(accessories)
        self.customDialogues = customDialogues
        self.useCustomSprites = useCustomSprites
        self.spriteOverrides = spriteOverrides
        self.customSpriteSheetPath = customSpriteSheetPath
        self.lastPrompt = lastPrompt
    }

    public static func defaultCharacter() -> CharacterConfig {
        CharacterConfig()
    }

    private static func deduplicated(_ items: [CharacterAccessory]) -> [CharacterAccessory] {
        var seen = Set<CharacterAccessory>()
        var result: [CharacterAccessory] = []
        for item in items where seen.insert(item).inserted {
            result.append(item)
        }
        return result
    }

    private enum CodingKeys: String, CodingKey {
        case version
        case name
        case hairStyle
        case hairColor
        case eyeColor
        case skinTone
        case outfitStyle
        case outfitColor
        case clothesStyle
        case clothesColor
        case ribbonColor
        case accentColor
        case collarBowColor
        case shoeColor
        case accessories
        case customDialogues
        case customLines
        case useCustomSprites
        case spriteOverrides
        case customSpriteSheetPath
        case lastPrompt
    }

    /// Tolerant decoding so agents/users can write partial JSON files or friendly key aliases
    /// (`clothesColor` / `outfitColor`, `customLines` / `customDialogues`, Japanese/English enum names)
    /// without failing schema validation.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let version = try c.decodeIfPresent(Int.self, forKey: .version) ?? 1
        let rawName = try c.decodeIfPresent(String.self, forKey: .name) ?? Self.defaultName

        let hairStyle: CharacterHairStyle = {
            if let raw = try? c.decodeIfPresent(String.self, forKey: .hairStyle),
               let parsed = CharacterHairStyle.parseFlexible(raw) {
                return parsed
            }
            return .twintails
        }()

        let hairColor = try c.decodeIfPresent(String.self, forKey: .hairColor) ?? Self.defaultHairColor
        let eyeColor = try c.decodeIfPresent(String.self, forKey: .eyeColor) ?? Self.defaultEyeColor
        let skinTone = try c.decodeIfPresent(String.self, forKey: .skinTone)

        let outfitStyle: CharacterOutfitStyle = {
            if let raw = try? c.decodeIfPresent(String.self, forKey: .outfitStyle),
               let parsed = CharacterOutfitStyle.parseFlexible(raw) {
                return parsed
            }
            if let alias = try? c.decodeIfPresent(String.self, forKey: .clothesStyle),
               let parsed = CharacterOutfitStyle.parseFlexible(alias) {
                return parsed
            }
            return .conductorUniform
        }()

        let outfitColor = try c.decodeIfPresent(String.self, forKey: .outfitColor)
            ?? (try c.decodeIfPresent(String.self, forKey: .clothesColor))
            ?? Self.defaultOutfitColor

        let ribbonColor = try c.decodeIfPresent(String.self, forKey: .ribbonColor)
            ?? (try c.decodeIfPresent(String.self, forKey: .accentColor))
            ?? Self.defaultRibbonColor

        let collarBowColor = try c.decodeIfPresent(String.self, forKey: .collarBowColor)
        let shoeColor = try c.decodeIfPresent(String.self, forKey: .shoeColor)

        var parsedAccessories: [CharacterAccessory] = []
        if let rawList = try? c.decodeIfPresent([String].self, forKey: .accessories) {
            for rawItem in rawList {
                if let acc = CharacterAccessory.parseFlexible(rawItem) {
                    parsedAccessories.append(acc)
                }
            }
        }

        let dialogues = try c.decodeIfPresent(CharacterCustomDialogues.self, forKey: .customDialogues)
            ?? (try c.decodeIfPresent(CharacterCustomDialogues.self, forKey: .customLines))

        let useCustomSprites = try c.decodeIfPresent(Bool.self, forKey: .useCustomSprites) ?? true
        let spriteOverrides = try c.decodeIfPresent([String: [String]].self, forKey: .spriteOverrides)
        let customSpriteSheetPath = try c.decodeIfPresent(String.self, forKey: .customSpriteSheetPath)
        let lastPrompt = try c.decodeIfPresent(String.self, forKey: .lastPrompt)

        self.init(
            version: version,
            name: rawName,
            hairStyle: hairStyle,
            hairColor: hairColor,
            eyeColor: eyeColor,
            skinTone: skinTone,
            outfitStyle: outfitStyle,
            outfitColor: outfitColor,
            ribbonColor: ribbonColor,
            collarBowColor: collarBowColor,
            shoeColor: shoeColor,
            accessories: parsedAccessories,
            customDialogues: dialogues,
            useCustomSprites: useCustomSprites,
            spriteOverrides: spriteOverrides,
            customSpriteSheetPath: customSpriteSheetPath,
            lastPrompt: lastPrompt
        )
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(version, forKey: .version)
        try c.encode(name, forKey: .name)
        try c.encode(hairStyle.rawValue, forKey: .hairStyle)
        try c.encode(hairColor, forKey: .hairColor)
        try c.encode(eyeColor, forKey: .eyeColor)
        try c.encodeIfPresent(skinTone, forKey: .skinTone)
        try c.encode(outfitStyle.rawValue, forKey: .outfitStyle)
        try c.encode(outfitColor, forKey: .outfitColor)
        try c.encode(ribbonColor, forKey: .ribbonColor)
        try c.encodeIfPresent(collarBowColor, forKey: .collarBowColor)
        try c.encodeIfPresent(shoeColor, forKey: .shoeColor)
        try c.encode(accessories.map(\.rawValue), forKey: .accessories)
        try c.encodeIfPresent(customDialogues, forKey: .customDialogues)
        try c.encode(useCustomSprites, forKey: .useCustomSprites)
        try c.encodeIfPresent(spriteOverrides, forKey: .spriteOverrides)
        try c.encodeIfPresent(customSpriteSheetPath, forKey: .customSpriteSheetPath)
        try c.encodeIfPresent(lastPrompt, forKey: .lastPrompt)
    }

    /// True when the character uses the unmodified built-in pixel palette, hairstyle, outfit & zero accessories.
    public var isDefaultBuiltInAppearance: Bool {
        hairStyle == .twintails
            && CharacterColorSpec.resolveHex(hairColor, fallbackHex: Self.defaultHairColor) == Self.defaultHairColor
            && CharacterColorSpec.resolveHex(eyeColor, fallbackHex: Self.defaultEyeColor) == Self.defaultEyeColor
            && (skinTone == nil || skinTone?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == true)
            && outfitStyle == .conductorUniform
            && CharacterColorSpec.resolveHex(outfitColor, fallbackHex: Self.defaultOutfitColor) == Self.defaultOutfitColor
            && CharacterColorSpec.resolveHex(ribbonColor, fallbackHex: Self.defaultRibbonColor) == Self.defaultRibbonColor
            && (collarBowColor == nil || CharacterColorSpec.resolveHex(collarBowColor, fallbackHex: Self.defaultCollarBowColor) == Self.defaultCollarBowColor)
            && (shoeColor == nil || shoeColor?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == true)
            && accessories.isEmpty
    }
}

/// Resolves named color presets (English & Japanese) as well as `#RRGGBB` / `RRGGBB` hex strings.
public enum CharacterColorSpec {
    public static let namedColors: [String: String] = [
        // Hair & general colors
        "sakura": "#EC94A0",
        "sakura_chestnut": "#EC94A0",
        "pink": "#F48FB1",
        "pastel_pink": "#FFB3C6",
        "hot_pink": "#FF5C93",
        "blonde": "#F6CF65",
        "gold": "#F4C44E",
        "golden": "#F4C44E",
        "silver": "#D8DEE9",
        "white": "#F2F4F8",
        "platinum": "#E6ECF5",
        "black": "#353242",
        "raven": "#2A2838",
        "charcoal": "#3F4252",
        "brown": "#8D5B4C",
        "chocolate": "#6E4337",
        "chestnut": "#9C5E4E",
        "mint": "#7CE8C8",
        "emerald": "#2ECC8B",
        "green": "#3EB489",
        "forest": "#2B5B4E",
        "lavender": "#B89AF8",
        "violet": "#8A5CF6",
        "purple": "#7C4DFF",
        "sky_blue": "#68C4FF",
        "cyan": "#4ED2F8",
        "cyber_cyan": "#00E5FF",
        "sapphire": "#3A88D8",
        "blue": "#3B7DDD",
        "navy": "#344274",
        "crimson": "#C93B5B",
        "ruby": "#E03E63",
        "red": "#E24A5F",
        "coral": "#FF5886",
        "amber": "#F29F38",
        "orange": "#F5824A",
        "cream": "#F3E8D6",
        "beige": "#E5D2B8",
        // Skin tones
        "fair": "#FFEBDC",
        "peach": "#FFE1CE",
        "warm": "#F7D3BA",
        "tan": "#DDA782",
        // Japanese aliases
        "桜ピンク": "#EC94A0",
        "ピンク": "#F48FB1",
        "金髪": "#F6CF65",
        "ゴールド": "#F4C44E",
        "銀髪": "#D8DEE9",
        "シルバー": "#D8DEE9",
        "白": "#F2F4F8",
        "黒": "#353242",
        "黒髪": "#353242",
        "茶髪": "#8D5B4C",
        "ブラウン": "#8D5B4C",
        "ミント": "#7CE8C8",
        "エメラルド": "#2ECC8B",
        "緑": "#3EB489",
        "ラベンダー": "#B89AF8",
        "紫": "#8A5CF6",
        "水色": "#68C4FF",
        "シアン": "#4ED2F8",
        "青": "#3B7DDD",
        "ネイビー": "#344274",
        "紺": "#344274",
        "赤": "#C93B5B",
        "ルビー": "#E03E63",
        "琥珀": "#F29F38",
        "オレンジ": "#F5824A",
        "クリーム": "#F3E8D6"
    ]

    public static func parseRGB(_ raw: String?) -> (r: UInt8, g: UInt8, b: UInt8)? {
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmed.isEmpty else {
            return nil
        }
        let lower = trimmed.lowercased()
        if let presetHex = namedColors[lower] ?? namedColors[trimmed] {
            return parseHexRGB(presetHex)
        }
        return parseHexRGB(trimmed)
    }

    public static func resolveHex(_ raw: String?, fallbackHex: String) -> String {
        if let rgb = parseRGB(raw) {
            return String(format: "#%02X%02X%02X", rgb.r, rgb.g, rgb.b)
        }
        return fallbackHex.uppercased()
    }

    private static func parseHexRGB(_ hexString: String) -> (r: UInt8, g: UInt8, b: UInt8)? {
        var cleaned = hexString.trimmingCharacters(in: .whitespacesAndNewlines)
        if cleaned.hasPrefix("#") {
            cleaned.removeFirst()
        }
        if cleaned.count == 3, let val = UInt32(cleaned, radix: 16) {
            let r = UInt8(((val >> 8) & 0xF) * 17)
            let g = UInt8(((val >> 4) & 0xF) * 17)
            let b = UInt8((val & 0xF) * 17)
            return (r, g, b)
        }
        guard cleaned.count == 6, let val = UInt32(cleaned, radix: 16) else {
            return nil
        }
        return (
            UInt8((val >> 16) & 0xFF),
            UInt8((val >> 8) & 0xFF),
            UInt8(val & 0xFF)
        )
    }
}

public final class CharacterConfigStore: @unchecked Sendable {
    public let configFileURL: URL

    public init(configFileURL: URL = CharacterConfigStore.defaultConfigFileURL()) {
        self.configFileURL = configFileURL
    }

    public static func defaultConfigFileURL() -> URL {
        DesktopPetWorkspace.defaultDirectoryURL()
            .appendingPathComponent("character_config.json", isDirectory: false)
    }

    public func loadOrDefault() -> CharacterConfig {
        guard FileManager.default.fileExists(atPath: configFileURL.path) else {
            let initial = CharacterConfig.defaultCharacter()
            try? save(initial)
            return initial
        }
        do {
            return try load(from: configFileURL)
        } catch {
            return CharacterConfig.defaultCharacter()
        }
    }

    public func load(from url: URL) throws -> CharacterConfig {
        let data = try Data(contentsOf: url)
        return try JSONDecoder().decode(CharacterConfig.self, from: data)
    }

    public func save(_ config: CharacterConfig) throws {
        let dir = configFileURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let data = try Self.encodeJSON(config)
        try data.write(to: configFileURL, options: .atomic)
    }

    public static func encodeJSON(_ config: CharacterConfig) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(config)
    }

    public static func decodeJSON(_ text: String) throws -> CharacterConfig {
        guard let data = text.data(using: .utf8) else {
            throw NSError(domain: "CharacterConfigStore", code: 1, userInfo: [
                NSLocalizedDescriptionKey: "UTF-8 JSON data conversion failed"
            ])
        }
        return try JSONDecoder().decode(CharacterConfig.self, from: data)
    }
}
