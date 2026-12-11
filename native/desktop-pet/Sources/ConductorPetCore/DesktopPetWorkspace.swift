import Foundation

/// Manages the canonical external configuration & custom asset directory at:
/// `~/Library/Application Support/Conductor/conductor-data/desktop-pet/`
/// (honoring `CONDUCTOR_PET_DIR` or `CONDUCTOR_DATA_DIR` environment overrides for testing and CLI tooling).
public struct DesktopPetWorkspace: Equatable, Sendable {
    public let rootDirectoryURL: URL

    public static func defaultDirectoryURL() -> URL {
        let env = ProcessInfo.processInfo.environment
        if let explicit = env["CONDUCTOR_PET_DIR"], !explicit.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let expanded = (explicit as NSString).expandingTildeInPath
            return URL(fileURLWithPath: expanded, isDirectory: true).standardizedFileURL
        }
        return ConductorStateReader.defaultDataDirectoryURL
            .appendingPathComponent("desktop-pet", isDirectory: true)
            .standardizedFileURL
    }

    public init(rootDirectoryURL: URL = DesktopPetWorkspace.defaultDirectoryURL()) {
        self.rootDirectoryURL = rootDirectoryURL.standardizedFileURL
    }

    public var roomConfigURL: URL {
        rootDirectoryURL.appendingPathComponent("room_config.json", isDirectory: false)
    }

    public var characterConfigURL: URL {
        rootDirectoryURL.appendingPathComponent("character_config.json", isDirectory: false)
    }

    public var customSpritesDirectoryURL: URL {
        rootDirectoryURL.appendingPathComponent("custom_sprites", isDirectory: true)
    }

    public var statusFileURL: URL {
        rootDirectoryURL.appendingPathComponent("status.json", isDirectory: false)
    }

    public var commandFileURL: URL {
        rootDirectoryURL.appendingPathComponent("command.json", isDirectory: false)
    }

    public var preferencesURL: URL {
        rootDirectoryURL.appendingPathComponent("preferences.json", isDirectory: false)
    }

    /// Legacy v1 room config path (`~/Library/Application Support/ConductorPet/room_config.json`)
    /// checked once during initial bootstrap so existing user customizations migrate seamlessly.
    public static func legacyRoomConfigFileURL() -> URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/ConductorPet", isDirectory: true)
            .appendingPathComponent("room_config.json", isDirectory: false)
    }

    /// Ensures `desktop-pet/`, `custom_sprites/`, `room_config.json`, and `character_config.json` exist.
    /// Never overwrites existing files.
    public func bootstrapIfNeeded(allowLegacyMigration: Bool = true) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: rootDirectoryURL, withIntermediateDirectories: true)
        try fm.createDirectory(at: customSpritesDirectoryURL, withIntermediateDirectories: true)

        if !fm.fileExists(atPath: roomConfigURL.path) {
            let roomStore = RoomConfigStore(configFileURL: roomConfigURL)
            let legacyURL = Self.legacyRoomConfigFileURL()
            if allowLegacyMigration,
               rootDirectoryURL == Self.defaultDirectoryURL(),
               fm.fileExists(atPath: legacyURL.path),
               let migrated = try? roomStore.load(from: legacyURL) {
                try roomStore.save(migrated)
            } else {
                try roomStore.save(RoomConfig.defaultRoom())
            }
        }

        if !fm.fileExists(atPath: characterConfigURL.path) {
            let charStore = CharacterConfigStore(configFileURL: characterConfigURL)
            try charStore.save(CharacterConfig.defaultCharacter())
        }
    }

    /// Resolves an asset path (`customBackgroundImagePath`, `spriteOverrides`, `customSpriteSheetPath`).
    /// Supports absolute paths, `~/...` paths, and paths relative to `desktop-pet/` (or `custom_sprites/` when `preferCustomSpritesDir` is true).
    public func resolveAssetURL(_ rawPath: String?, preferCustomSpritesDir: Bool = false) -> URL? {
        guard let trimmed = rawPath?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmed.isEmpty else {
            return nil
        }
        let expanded = (trimmed as NSString).expandingTildeInPath
        if expanded.hasPrefix("/") {
            return URL(fileURLWithPath: expanded, isDirectory: false).standardizedFileURL
        }
        if preferCustomSpritesDir {
            let inSprites = customSpritesDirectoryURL
                .appendingPathComponent(expanded, isDirectory: false)
                .standardizedFileURL
            if FileManager.default.fileExists(atPath: inSprites.path) {
                return inSprites
            }
        }
        return rootDirectoryURL
            .appendingPathComponent(expanded, isDirectory: false)
            .standardizedFileURL
    }

    /// Lists PNG files currently placed in `custom_sprites/` (sorted alphabetically).
    public func listCustomSpriteFileNames() -> [String] {
        let fm = FileManager.default
        guard let entries = try? fm.contentsOfDirectory(atPath: customSpritesDirectoryURL.path) else {
            return []
        }
        return entries
            .filter { !$0.hasPrefix(".") && $0.lowercased().hasSuffix(".png") }
            .sorted()
    }
}

public enum PetWalkSpeed: String, Codable, Sendable {
    case slow, normal, fast

    public var multiplier: Double {
        switch self {
        case .slow: 0.6
        case .normal: 1
        case .fast: 1.6
        }
    }
}

public enum PetIdleMotion: String, Codable, Sendable {
    case `default`
    case occasionalJump = "occasional_jump"
}

public enum PetWorkingMotion: String, Codable, Sendable {
    case `default`, still
}

/// Shared window & behavior preferences persisted in `conductor-data/desktop-pet/preferences.json`
/// so Conductor's Electron Settings UI, MCP tools, CLI, and native menu bar stay 100% synchronized.
public struct DesktopPetPreferences: Codable, Equatable, Sendable {
    public var version: Int
    public var displayMode: PetDisplayMode
    public var isPetVisible: Bool
    public var showRoomBackground: Bool
    public var scale: Int
    public var walkEnabled: Bool
    public var walkSpeed: PetWalkSpeed
    public var idleMotion: PetIdleMotion
    public var workingMotion: PetWorkingMotion
    public var autoEvacuateToMenuBar: Bool
    public var joinAllSpaces: Bool
    public var manualStayInMenuBar: Bool

    public init(
        version: Int = 1,
        displayMode: PetDisplayMode = .fullWallpaperRoom,
        isPetVisible: Bool = true,
        showRoomBackground: Bool = true,
        scale: Int = 3,
        walkEnabled: Bool = true,
        walkSpeed: PetWalkSpeed = .normal,
        idleMotion: PetIdleMotion = .default,
        workingMotion: PetWorkingMotion = .default,
        autoEvacuateToMenuBar: Bool = true,
        joinAllSpaces: Bool = true,
        manualStayInMenuBar: Bool = false
    ) {
        self.version = version
        self.displayMode = displayMode
        self.isPetVisible = isPetVisible
        self.showRoomBackground = showRoomBackground
        self.scale = min(5, max(2, scale))
        self.walkEnabled = walkEnabled
        self.walkSpeed = walkSpeed
        self.idleMotion = idleMotion
        self.workingMotion = workingMotion
        self.autoEvacuateToMenuBar = autoEvacuateToMenuBar
        self.joinAllSpaces = joinAllSpaces
        self.manualStayInMenuBar = manualStayInMenuBar
    }

    private enum CodingKeys: String, CodingKey {
        case version
        case displayMode
        case isPetVisible
        case showRoomBackground
        case scale
        case walkEnabled
        case walkSpeed
        case idleMotion
        case workingMotion
        case autoEvacuateToMenuBar
        case joinAllSpaces
        case manualStayInMenuBar
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let version = try c.decodeIfPresent(Int.self, forKey: .version) ?? 1
        let rawMode = try c.decodeIfPresent(String.self, forKey: .displayMode)
        let displayMode = PetDisplayMode.fromStoredString(rawMode)
        let isPetVisible = try c.decodeIfPresent(Bool.self, forKey: .isPetVisible) ?? true
        let showRoomBackground = try c.decodeIfPresent(Bool.self, forKey: .showRoomBackground) ?? true
        let rawScale = try c.decodeIfPresent(Int.self, forKey: .scale) ?? 3
        let walkEnabled = try c.decodeIfPresent(Bool.self, forKey: .walkEnabled) ?? true
        let autoEvacuateToMenuBar = try c.decodeIfPresent(Bool.self, forKey: .autoEvacuateToMenuBar) ?? true
        let joinAllSpaces = try c.decodeIfPresent(Bool.self, forKey: .joinAllSpaces) ?? true
        let manualStayInMenuBar = try c.decodeIfPresent(Bool.self, forKey: .manualStayInMenuBar) ?? false
        self.init(
            version: version,
            displayMode: displayMode,
            isPetVisible: isPetVisible,
            showRoomBackground: showRoomBackground,
            scale: rawScale,
            walkEnabled: walkEnabled,
            walkSpeed: (try? c.decode(PetWalkSpeed.self, forKey: .walkSpeed)) ?? .normal,
            idleMotion: (try? c.decode(PetIdleMotion.self, forKey: .idleMotion)) ?? .default,
            workingMotion: (try? c.decode(PetWorkingMotion.self, forKey: .workingMotion)) ?? .default,
            autoEvacuateToMenuBar: autoEvacuateToMenuBar,
            joinAllSpaces: joinAllSpaces,
            manualStayInMenuBar: manualStayInMenuBar
        )
    }
}

public final class DesktopPetPreferencesStore: @unchecked Sendable {
    public let configFileURL: URL

    public init(configFileURL: URL = DesktopPetWorkspace.defaultDirectoryURL().appendingPathComponent("preferences.json", isDirectory: false)) {
        self.configFileURL = configFileURL
    }

    public func loadIfExists() -> DesktopPetPreferences? {
        guard FileManager.default.fileExists(atPath: configFileURL.path) else {
            return nil
        }
        return try? load(from: configFileURL)
    }

    public func load(from url: URL) throws -> DesktopPetPreferences {
        let data = try Data(contentsOf: url)
        return try JSONDecoder().decode(DesktopPetPreferences.self, from: data)
    }

    public func save(_ prefs: DesktopPetPreferences) throws {
        let dir = configFileURL.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        let data = try encoder.encode(prefs)
        try data.write(to: configFileURL, options: .atomic)
    }
}

/// Live runtime status written to `conductor-data/desktop-pet/status.json` for Conductor & CLI inspection.
public struct DesktopPetRuntimeStatus: Codable, Equatable, Sendable {
    public var running: Bool
    public var pid: Int32
    public var bundlePath: String
    public var updatedAt: String
    public var dataDirectory: String
    public var displayMode: String
    public var isPetVisible: Bool
    public var showRoomBackground: Bool
    public var scale: Int
    public var walkEnabled: Bool
    public var walkSpeed: PetWalkSpeed?
    public var idleMotion: PetIdleMotion?
    public var workingMotion: PetWorkingMotion?
    public var autoEvacuateToMenuBar: Bool
    public var joinAllSpaces: Bool
    public var manualStayInMenuBar: Bool
    public var isInMenuBar: Bool
    public var animationState: String
    public var roomTheme: String
    public var roomTimeOfDay: String
    public var roomWeather: String
    public var customBackgroundImagePath: String?
    public var characterName: String
    public var hairStyle: String
    public var hairColor: String
    public var eyeColor: String
    public var outfitStyle: String
    public var outfitColor: String
    public var accessories: [String]
    public var activeCustomSprites: [String]
    public var hotReloadCount: Int
    public var lastHotReloadAt: String?
    public var lastReloadError: String?

    public init(
        running: Bool,
        pid: Int32,
        bundlePath: String,
        updatedAt: String,
        dataDirectory: String,
        displayMode: String,
        isPetVisible: Bool,
        showRoomBackground: Bool,
        scale: Int = 3,
        walkEnabled: Bool = true,
        walkSpeed: PetWalkSpeed = .normal,
        idleMotion: PetIdleMotion = .default,
        workingMotion: PetWorkingMotion = .default,
        autoEvacuateToMenuBar: Bool = true,
        joinAllSpaces: Bool = true,
        manualStayInMenuBar: Bool = false,
        isInMenuBar: Bool,
        animationState: String,
        roomTheme: String,
        roomTimeOfDay: String,
        roomWeather: String,
        customBackgroundImagePath: String?,
        characterName: String,
        hairStyle: String,
        hairColor: String,
        eyeColor: String,
        outfitStyle: String,
        outfitColor: String,
        accessories: [String],
        activeCustomSprites: [String],
        hotReloadCount: Int,
        lastHotReloadAt: String?,
        lastReloadError: String?
    ) {
        self.running = running
        self.pid = pid
        self.bundlePath = bundlePath
        self.updatedAt = updatedAt
        self.dataDirectory = dataDirectory
        self.displayMode = displayMode
        self.isPetVisible = isPetVisible
        self.showRoomBackground = showRoomBackground
        self.scale = scale
        self.walkEnabled = walkEnabled
        self.walkSpeed = walkSpeed
        self.idleMotion = idleMotion
        self.workingMotion = workingMotion
        self.autoEvacuateToMenuBar = autoEvacuateToMenuBar
        self.joinAllSpaces = joinAllSpaces
        self.manualStayInMenuBar = manualStayInMenuBar
        self.isInMenuBar = isInMenuBar
        self.animationState = animationState
        self.roomTheme = roomTheme
        self.roomTimeOfDay = roomTimeOfDay
        self.roomWeather = roomWeather
        self.customBackgroundImagePath = customBackgroundImagePath
        self.characterName = characterName
        self.hairStyle = hairStyle
        self.hairColor = hairColor
        self.eyeColor = eyeColor
        self.outfitStyle = outfitStyle
        self.outfitColor = outfitColor
        self.accessories = accessories
        self.activeCustomSprites = activeCustomSprites
        self.hotReloadCount = hotReloadCount
        self.lastHotReloadAt = lastHotReloadAt
        self.lastReloadError = lastReloadError
    }
}

/// Optional file-based IPC command payload (`conductor-data/desktop-pet/command.json`)
/// allowing Conductor or CLI agents to trigger runtime actions without restarting the app.
public struct DesktopPetCommand: Codable, Equatable, Sendable {
    public var id: String?
    public var action: String
    public var displayMode: String?
    public var visible: Bool?
    public var showRoomBackground: Bool?
    public var scale: Int?
    public var walkEnabled: Bool?
    public var autoEvacuateToMenuBar: Bool?
    public var joinAllSpaces: Bool?
    public var manualStayInMenuBar: Bool?
    public var prompt: String?
    public var text: String?
    public var durationSeconds: Double?
    public var outputPath: String?

    public init(
        id: String? = nil,
        action: String,
        displayMode: String? = nil,
        visible: Bool? = nil,
        showRoomBackground: Bool? = nil,
        scale: Int? = nil,
        walkEnabled: Bool? = nil,
        autoEvacuateToMenuBar: Bool? = nil,
        joinAllSpaces: Bool? = nil,
        manualStayInMenuBar: Bool? = nil,
        prompt: String? = nil,
        text: String? = nil,
        durationSeconds: Double? = nil,
        outputPath: String? = nil
    ) {
        self.id = id
        self.action = action
        self.displayMode = displayMode
        self.visible = visible
        self.showRoomBackground = showRoomBackground
        self.scale = scale
        self.walkEnabled = walkEnabled
        self.autoEvacuateToMenuBar = autoEvacuateToMenuBar
        self.joinAllSpaces = joinAllSpaces
        self.manualStayInMenuBar = manualStayInMenuBar
        self.prompt = prompt
        self.text = text
        self.durationSeconds = durationSeconds
        self.outputPath = outputPath
    }
}
