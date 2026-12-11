import AppKit
import ConductorPetCore
import Foundation

public enum PetScale: Int, CaseIterable, Sendable {
    case small = 2
    case medium = 3
    case large = 4
    case xlarge = 5

    public var multiplier: CGFloat {
        CGFloat(rawValue)
    }

    public var spritePointSize: CGSize {
        let side = 48.0 * multiplier
        return CGSize(width: side, height: side)
    }

    public var roomPointSize: CGSize {
        CGSize(
            width: CGFloat(RoomLayoutAnchors.roomPixelWidth) * multiplier,
            height: CGFloat(RoomLayoutAnchors.roomPixelHeight) * multiplier
        )
    }

    public var labelJA: String {
        switch self {
        case .small: return "小 (2x)"
        case .medium: return "中 (3x・標準)"
        case .large: return "大 (4x)"
        case .xlarge: return "特大 (5x)"
        }
    }

    public var shortLabel: String {
        "\(rawValue)x"
    }

    public var next: PetScale {
        let all = Self.allCases
        guard let idx = all.firstIndex(of: self) else { return .medium }
        return all[(idx + 1) % all.count]
    }
}

@MainActor
public final class SpriteBank {
    public static let shared = SpriteBank()

    private var baseFrames: [PetAnimationState: [CGImage]] = [:]
    private var baseMenuBarCG: CGImage?

    private var frames: [PetAnimationState: [CGImage]] = [:]
    public private(set) var menuBarImage: NSImage?
    public private(set) var avatarNSImage: NSImage?
    public private(set) var activeCustomSpriteFiles: [String] = []
    public private(set) var revision: UInt64 = 1

    private init() {
        loadBaseSprites()
        applyCharacterCustomization(
            config: .defaultCharacter(),
            workspace: DesktopPetWorkspace()
        )
    }

    public func frame(for state: PetAnimationState, index: Int) -> CGImage? {
        guard let list = frames[state], !list.isEmpty else {
            return frames[.idle]?.first
        }
        return list[abs(index) % list.count]
    }

    public func frameCount(for state: PetAnimationState) -> Int {
        max(1, frames[state]?.count ?? 1)
    }

    /// Rebuilds all sprite frames by applying `CharacterConfig` (palette replacement, hairstyle,
    /// outfit style, and accessories) and overlaying any custom PNGs in `custom_sprites/` with top priority.
    public func applyCharacterCustomization(
        config: CharacterConfig,
        workspace: DesktopPetWorkspace
    ) {
        if baseFrames.isEmpty {
            loadBaseSprites()
        }

        var composed: [PetAnimationState: [CGImage]] = [:]
        for state in PetAnimationState.allCases {
            let originals = baseFrames[state] ?? []
            var styled: [CGImage] = []
            styled.reserveCapacity(originals.count)
            for (idx, baseCG) in originals.enumerated() {
                let out = CharacterPixelCustomizer.customizeFrame(
                    baseCG,
                    state: state,
                    frameIndex: idx,
                    config: config
                )
                styled.append(out)
            }
            composed[state] = styled
        }

        var customFilesUsed = Set<String>()

        if config.useCustomSprites {
            // 1. Optional sprite sheet (`customSpriteSheetPath` or `custom_sprites/spritesheet.png`)
            let defaultSheetURL = workspace.customSpritesDirectoryURL.appendingPathComponent("spritesheet.png")
            let sheetURL: URL? = {
                if let raw = config.customSpriteSheetPath,
                   let resolved = workspace.resolveAssetURL(raw, preferCustomSpritesDir: true),
                   FileManager.default.fileExists(atPath: resolved.path) {
                    return resolved
                }
                if FileManager.default.fileExists(atPath: defaultSheetURL.path) {
                    return defaultSheetURL
                }
                return nil
            }()

            if let sheetURL, let sheetCG = Self.loadCGImage(at: sheetURL) {
                let sliced = Self.sliceSpriteSheet(sheetCG)
                if !sliced.isEmpty {
                    customFilesUsed.insert(sheetURL.lastPathComponent)
                    for (st, imgs) in sliced where !imgs.isEmpty {
                        composed[st] = imgs
                    }
                }
            }

            // 2. Universal fallback custom sprite (`custom_sprites/default.png` or `character.png`)
            let universalFallback: (name: String, image: CGImage)? = {
                for candidate in ["default.png", "character.png"] {
                    let url = workspace.customSpritesDirectoryURL.appendingPathComponent(candidate)
                    if let cg = Self.loadCGImage(at: url) {
                        return (candidate, cg)
                    }
                }
                return nil
            }()

            // 3. Per-state custom PNG overrides (highest priority)
            for state in PetAnimationState.allCases {
                if let explicitPaths = config.spriteOverrides?[state.rawValue], !explicitPaths.isEmpty {
                    var loadedExplicit: [CGImage] = []
                    for rawPath in explicitPaths {
                        if let url = workspace.resolveAssetURL(rawPath, preferCustomSpritesDir: true),
                           let cg = Self.loadCGImage(at: url) {
                            loadedExplicit.append(cg)
                            customFilesUsed.insert(url.lastPathComponent)
                        }
                    }
                    if !loadedExplicit.isEmpty {
                        composed[state] = loadedExplicit
                        continue
                    }
                }

                let stateLoaded = Self.loadCustomFramesFromDirectory(
                    for: state,
                    in: workspace.customSpritesDirectoryURL
                )
                if !stateLoaded.images.isEmpty {
                    composed[state] = stateLoaded.images
                    for fname in stateLoaded.fileNames {
                        customFilesUsed.insert(fname)
                    }
                } else if let universalFallback {
                    composed[state] = [universalFallback.image]
                    customFilesUsed.insert(universalFallback.name)
                }
            }
        }

        self.frames = composed
        self.activeCustomSpriteFiles = customFilesUsed.sorted()

        // Menu bar icon: custom_sprites/menubar_icon.png > palette-customized base icon
        let customMenuURL = workspace.customSpritesDirectoryURL.appendingPathComponent("menubar_icon.png")
        if config.useCustomSprites, let customMenuCG = Self.loadCGImage(at: customMenuURL) {
            let image = NSImage(cgImage: customMenuCG, size: NSSize(width: 18, height: 18))
            image.isTemplate = false
            self.menuBarImage = image
            if !self.activeCustomSpriteFiles.contains("menubar_icon.png") {
                self.activeCustomSpriteFiles.append("menubar_icon.png")
                self.activeCustomSpriteFiles.sort()
            }
        } else if let baseMenuBarCG {
            let styledMenu = CharacterPixelCustomizer.customizeMenuBarIcon(baseMenuBarCG, config: config)
            let image = NSImage(cgImage: styledMenu, size: NSSize(width: 18, height: 18))
            image.isTemplate = false
            self.menuBarImage = image
        }

        if let hero = frames[.idle]?.first {
            self.avatarNSImage = Self.makeNearestNeighborNSImage(from: hero, scale: 2)
        }

        self.revision &+= 1
    }

    /// Renders a crisp @2x Retina mini-stage NSImage (42x22 pt = 84x44 px) for the menu bar
    /// when the girl moves from her desktop room up into the macOS status bar.
    public func renderMenuBarStageImage(
        state: PetAnimationState,
        frameIndex: Int,
        facingRight: Bool,
        horizontalFraction: CGFloat,
        jumpHeight: CGFloat = 0
    ) -> NSImage? {
        guard let spriteCG = frame(for: state, index: frameIndex) else {
            return menuBarImage
        }

        let ptW: CGFloat = 42.0
        let ptH: CGFloat = 22.0
        let pxW = 84
        let pxH = 44

        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: pxW,
            height: pxH,
            bitsPerComponent: 8,
            bytesPerRow: pxW * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            return menuBarImage
        }

        ctx.clear(CGRect(x: 0, y: 0, width: pxW, height: pxH))
        ctx.interpolationQuality = .none
        ctx.setShouldAntialias(false)

        // Subtle pixel platform line under her feet in the menu bar
        ctx.setFillColor(CGColor(red: 0.45, green: 0.78, blue: 0.96, alpha: 0.42))
        ctx.fill(CGRect(x: 4, y: 1, width: pxW - 8, height: 2))

        let clampedFrac = min(1.0, max(0.0, horizontalFraction))
        let maxTravel = CGFloat(pxW - 48)
        let drawX = round(clampedFrac * maxTravel)
        // Sprite is 48x48 with feet at y=44 from top (4px from bottom); shift -2px so she stands right on y=2
        let spriteRect = CGRect(x: drawX, y: -2 + jumpHeight, width: 48, height: 48)

        ctx.saveGState()
        let shouldMirror = facingRight && (
            state == .walk || state == .idle || state == .pickedUp || state == .falling || state == .landing
        )
        if shouldMirror {
            ctx.translateBy(x: spriteRect.midX, y: spriteRect.midY)
            ctx.scaleBy(x: -1.0, y: 1.0)
            ctx.translateBy(x: -spriteRect.midX, y: -spriteRect.midY)
        }
        ctx.draw(spriteCG, in: spriteRect)
        ctx.restoreGState()

        guard let outCG = ctx.makeImage() else {
            return menuBarImage
        }
        let image = NSImage(cgImage: outCG, size: NSSize(width: ptW, height: ptH))
        image.isTemplate = false
        return image
    }

    private func loadBaseSprites() {
        guard let spritesDir = Self.resolveSpritesDirectory() else {
            return
        }

        for state in PetAnimationState.allCases {
            var loaded: [CGImage] = []
            for idx in 0..<4 {
                let url = spritesDir.appendingPathComponent("\(state.rawValue)_\(idx).png")
                if let cg = Self.loadCGImage(at: url) {
                    loaded.append(cg)
                }
            }
            baseFrames[state] = loaded
        }

        let menuURL = spritesDir.appendingPathComponent("menubar_icon.png")
        self.baseMenuBarCG = Self.loadCGImage(at: menuURL)
    }

    private static func loadCustomFramesFromDirectory(
        for state: PetAnimationState,
        in dirURL: URL
    ) -> (images: [CGImage], fileNames: [String]) {
        let fm = FileManager.default
        guard fm.fileExists(atPath: dirURL.path) else {
            return ([], [])
        }

        let prefixes: [String] = state == .pickedUp
            ? [state.rawValue, "pickedUp"]
            : [state.rawValue]

        // 1. Numbered multi-frame sequence (`<state>_0.png` .. `<state>_15.png`)
        for prefix in prefixes {
            var images: [CGImage] = []
            var names: [String] = []
            for idx in 0..<16 {
                let fileName = "\(prefix)_\(idx).png"
                let url = dirURL.appendingPathComponent(fileName, isDirectory: false)
                if fm.fileExists(atPath: url.path), let cg = loadCGImage(at: url) {
                    images.append(cg)
                    names.append(fileName)
                } else if idx == 0 {
                    break
                } else {
                    break
                }
            }
            if !images.isEmpty {
                return (images, names)
            }
        }

        // 2. Single-frame state PNG (`<state>.png`)
        for prefix in prefixes {
            let singleName = "\(prefix).png"
            let url = dirURL.appendingPathComponent(singleName, isDirectory: false)
            if fm.fileExists(atPath: url.path), let cg = loadCGImage(at: url) {
                return ([cg], [singleName])
            }
        }

        return ([], [])
    }

    private static func sliceSpriteSheet(_ sheet: CGImage) -> [PetAnimationState: [CGImage]] {
        let w = sheet.width
        let h = sheet.height
        guard w > 0, h > 0 else { return [:] }

        // Case A: 4 columns × R rows of square cells (e.g. 192x384 = 4 cols × 8 states of 48x48)
        if w % 4 == 0 {
            let cell = w / 4
            if cell >= 16, h >= cell, h % cell == 0 {
                let rows = h / cell
                if rows >= 2 && rows <= PetAnimationState.allCases.count {
                    var out: [PetAnimationState: [CGImage]] = [:]
                    let allStates = PetAnimationState.allCases
                    for r in 0..<rows {
                        var rowFrames: [CGImage] = []
                        for c in 0..<4 {
                            let cropRect = CGRect(x: c * cell, y: r * cell, width: cell, height: cell)
                            if let sub = sheet.cropping(to: cropRect) {
                                rowFrames.append(sub)
                            }
                        }
                        if !rowFrames.isEmpty {
                            out[allStates[r]] = rowFrames
                        }
                    }
                    if !out.isEmpty {
                        return out
                    }
                }
            }
        }

        // Case B: Horizontal strip of square frames (`N * H × H`, e.g. 192x48 -> 4 idle frames)
        if w >= h, w % h == 0 {
            let count = min(16, w / h)
            var strip: [CGImage] = []
            for i in 0..<count {
                let cropRect = CGRect(x: i * h, y: 0, width: h, height: h)
                if let sub = sheet.cropping(to: cropRect) {
                    strip.append(sub)
                }
            }
            if !strip.isEmpty {
                return [.idle: strip]
            }
        }

        return [:]
    }

    private static func resolveSpritesDirectory() -> URL? {
        let fm = FileManager.default

        if let resURL = Bundle.main.resourceURL {
            let direct = resURL.appendingPathComponent("Sprites", isDirectory: true)
            if fm.fileExists(atPath: direct.appendingPathComponent("idle_0.png").path) {
                return direct
            }
            let nestedBundle = resURL
                .appendingPathComponent("ConductorPet_ConductorPetApp.bundle/Sprites", isDirectory: true)
            if fm.fileExists(atPath: nestedBundle.appendingPathComponent("idle_0.png").path) {
                return nestedBundle
            }
        }

        let cwd = URL(fileURLWithPath: fm.currentDirectoryPath)
        for rel in [
            "Sources/ConductorPetApp/Resources/Sprites",
            "native/desktop-pet/Sources/ConductorPetApp/Resources/Sprites",
        ] {
            let candidate = cwd.appendingPathComponent(rel, isDirectory: true)
            if fm.fileExists(atPath: candidate.appendingPathComponent("idle_0.png").path) {
                return candidate
            }
        }

        if let moduleSprites = Bundle.module.url(forResource: "Sprites", withExtension: nil),
           fm.fileExists(atPath: moduleSprites.appendingPathComponent("idle_0.png").path) {
            return moduleSprites
        }

        return nil
    }

    public static func loadCGImage(at url: URL) -> CGImage? {
        guard FileManager.default.fileExists(atPath: url.path) else {
            return nil
        }
        if let dataProvider = CGDataProvider(url: url as CFURL),
           let png = CGImage(
               pngDataProviderSource: dataProvider,
               decode: nil,
               shouldInterpolate: false,
               intent: .defaultIntent
           ) {
            return png
        }
        if let nsImage = NSImage(contentsOf: url),
           let cg = nsImage.cgImage(forProposedRect: nil, context: nil, hints: nil) {
            return cg
        }
        return nil
    }

    public static func makeNearestNeighborNSImage(from cgImage: CGImage, scale: Int) -> NSImage {
        let w = cgImage.width * scale
        let h = cgImage.height * scale
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: w,
            height: h,
            bitsPerComponent: 8,
            bytesPerRow: w * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            return NSImage(cgImage: cgImage, size: NSSize(width: w, height: h))
        }
        ctx.interpolationQuality = .none
        ctx.setShouldAntialias(false)
        ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: w, height: h))
        if let scaled = ctx.makeImage() {
            return NSImage(cgImage: scaled, size: NSSize(width: cgImage.width, height: cgImage.height))
        }
        return NSImage(cgImage: cgImage, size: NSSize(width: cgImage.width, height: cgImage.height))
    }
}
