import CoreGraphics
import Foundation

/// Pure pixel-art sprite customizer (48x48 chibi frames + 36x36 @2x menu bar icon).
/// Performs deterministic nearest-neighbor hairstyle silhouette transforms, outfit overlays,
/// multi-tone anime palette replacement, and combinable accessory stamps.
public enum CharacterPixelCustomizer {
    public struct PixelRGBA: Equatable, Hashable, Sendable {
        public var r: UInt8
        public var g: UInt8
        public var b: UInt8
        public var a: UInt8

        public init(_ r: UInt8, _ g: UInt8, _ b: UInt8, _ a: UInt8 = 255) {
            self.r = r
            self.g = g
            self.b = b
            self.a = a
        }

        public static let clear = PixelRGBA(0, 0, 0, 0)

        public func darkened(_ amount: Double) -> PixelRGBA {
            let f = max(0.0, min(1.0, 1.0 - amount))
            return PixelRGBA(
                UInt8(clamping: Int(round(Double(r) * f))),
                UInt8(clamping: Int(round(Double(g) * f))),
                UInt8(clamping: Int(round(Double(b) * f))),
                a
            )
        }

        public func lightened(_ amount: Double) -> PixelRGBA {
            let f = max(0.0, min(1.0, amount))
            return PixelRGBA(
                UInt8(clamping: Int(round(Double(r) + (255.0 - Double(r)) * f))),
                UInt8(clamping: Int(round(Double(g) + (255.0 - Double(g)) * f))),
                UInt8(clamping: Int(round(Double(b) + (255.0 - Double(b)) * f))),
                a
            )
        }

        public func mixed(toward other: PixelRGBA, ratio: Double) -> PixelRGBA {
            let t = max(0.0, min(1.0, ratio))
            return PixelRGBA(
                UInt8(clamping: Int(round(Double(r) * (1.0 - t) + Double(other.r) * t))),
                UInt8(clamping: Int(round(Double(g) * (1.0 - t) + Double(other.g) * t))),
                UInt8(clamping: Int(round(Double(b) * (1.0 - t) + Double(other.b) * t))),
                a
            )
        }

        public func approximatelyMatches(_ target: PixelRGBA, tolerance: Int = 1) -> Bool {
            guard a == target.a else { return false }
            return abs(Int(r) - Int(target.r)) <= tolerance
                && abs(Int(g) - Int(target.g)) <= tolerance
                && abs(Int(b) - Int(target.b)) <= tolerance
        }
    }

    /// Exact base palette colors used by `scripts/generate_sprites.py`.
    public enum BasePalette {
        public static let outlinePlum  = PixelRGBA(54, 30, 56, 255)    // O
        public static let browAccent   = PixelRGBA(108, 64, 92, 255)   // o
        public static let navyOutline  = PixelRGBA(30, 35, 66, 255)    // n
        public static let skinMain     = PixelRGBA(255, 235, 220, 255) // K
        public static let skinShade    = PixelRGBA(244, 202, 182, 255) // k
        public static let cheekBlush   = PixelRGBA(255, 152, 178, 255) // B
        public static let eyelash      = PixelRGBA(40, 22, 50, 255)    // E
        public static let irisUpper    = PixelRGBA(42, 84, 150, 255)   // I
        public static let irisLower    = PixelRGBA(98, 204, 255, 255)  // i
        public static let pureWhite    = PixelRGBA(255, 255, 255, 255) // W
        public static let softWhite    = PixelRGBA(230, 235, 248, 255) // w
        public static let hairMain     = PixelRGBA(236, 148, 160, 255) // H
        public static let hairMid      = PixelRGBA(196, 106, 128, 255) // h
        public static let hairDeep     = PixelRGBA(146, 68, 96, 255)   // d
        public static let hairGloss    = PixelRGBA(255, 220, 228, 255) // L
        public static let cyanMain     = PixelRGBA(78, 210, 248, 255)  // C
        public static let cyanShade    = PixelRGBA(36, 144, 200, 255)  // c
        public static let coralMain    = PixelRGBA(255, 88, 134, 255)  // R
        public static let coralShade   = PixelRGBA(198, 46, 94, 255)   // r
        public static let dressMain    = PixelRGBA(52, 66, 116, 255)   // N
        public static let dressPleat   = PixelRGBA(78, 98, 158, 255)   // u
        public static let dressShadow  = PixelRGBA(36, 44, 84, 255)    // v
        public static let goldMain     = PixelRGBA(255, 218, 98, 255)  // G
        public static let goldShade    = PixelRGBA(230, 152, 48, 255)  // g
        public static let shoeMain     = PixelRGBA(92, 44, 74, 255)    // P
        public static let shoeHighlight = PixelRGBA(144, 80, 118, 255) // p

        public static let symbolicMap: [Character: PixelRGBA] = [
            "O": outlinePlum,
            "o": browAccent,
            "n": navyOutline,
            "K": skinMain,
            "k": skinShade,
            "B": cheekBlush,
            "E": eyelash,
            "I": irisUpper,
            "i": irisLower,
            "W": pureWhite,
            "w": softWhite,
            "H": hairMain,
            "h": hairMid,
            "d": hairDeep,
            "L": hairGloss,
            "C": cyanMain,
            "c": cyanShade,
            "R": coralMain,
            "r": coralShade,
            "N": dressMain,
            "u": dressPleat,
            "v": dressShadow,
            "G": goldMain,
            "g": goldShade,
            "P": shoeMain,
            "p": shoeHighlight
        ]
    }

    public struct FrameAnchor: Equatable, Sendable {
        public let hx: Int
        public let hy: Int
        public let bx: Int
        public let by: Int
        public let isSeated: Bool
    }

    /// Exact `(hx, hy, bx, by)` pixel coordinates from `scripts/generate_sprites.py` for all 32 frames.
    public static func anchor(for state: PetAnimationState, frameIndex: Int) -> FrameAnchor {
        let idx = abs(frameIndex) % 4
        switch state {
        case .idle:
            let dys = [0, 1, 1, 0]
            let dy = dys[idx]
            return FrameAnchor(hx: 24, hy: 8 + dy, bx: 24, by: 26 + dy, isSeated: false)
        case .walk:
            let dys = [0, -1, 0, -1]
            let dy = dys[idx]
            return FrameAnchor(hx: 24, hy: 8 + dy, bx: 24, by: 26 + dy, isSeated: false)
        case .working:
            let bob = (idx == 2) ? 1 : 0
            return FrameAnchor(hx: 26, hy: 10 + bob, bx: 26, by: 28 + bob, isSeated: true)
        case .notify:
            let dys = [-2, -3, -1, 0]
            let dy = dys[idx]
            return FrameAnchor(hx: 22, hy: 8 + dy, bx: 22, by: 26 + dy, isSeated: false)
        case .sleep:
            let breath = (idx == 1 || idx == 2) ? 1 : 0
            return FrameAnchor(hx: 24, hy: 13 + breath, bx: 24, by: 31 + breath, isSeated: true)
        case .pickedUp:
            let coords: [(Int, Int)] = [(23, 25), (24, 24), (25, 25), (24, 24)]
            let (bx, by) = coords[idx]
            return FrameAnchor(hx: bx, hy: by - 18, bx: bx, by: by, isSeated: false)
        case .falling:
            let bobs = [0, 1, 0, 1]
            let bob = bobs[idx]
            return FrameAnchor(hx: 24, hy: 7 + bob, bx: 24, by: 25 + bob, isSeated: false)
        case .landing:
            let dys = [2, 1, -1, 0]
            let dy = dys[idx]
            return FrameAnchor(hx: 24, hy: 8 + dy, bx: 24, by: 26 + dy, isSeated: false)
        }
    }

    public struct PixelGrid: Equatable, Sendable {
        public let width: Int
        public let height: Int
        public var pixels: [PixelRGBA]

        public init(width: Int, height: Int, pixels: [PixelRGBA]? = nil) {
            self.width = width
            self.height = height
            if let pixels, pixels.count == width * height {
                self.pixels = pixels
            } else {
                self.pixels = Array(repeating: .clear, count: width * height)
            }
        }

        public func get(_ x: Int, _ y: Int) -> PixelRGBA {
            guard x >= 0, x < width, y >= 0, y < height else { return .clear }
            return pixels[y * width + x]
        }

        public mutating func set(_ x: Int, _ y: Int, _ color: PixelRGBA) {
            guard x >= 0, x < width, y >= 0, y < height else { return }
            pixels[y * width + x] = color
        }

        public mutating func stamp(_ ox: Int, _ oy: Int, _ rows: [String], palette: [Character: PixelRGBA] = BasePalette.symbolicMap) {
            for (dy, row) in rows.enumerated() {
                for (dx, ch) in row.enumerated() {
                    guard ch != ".", ch != " " else { continue }
                    if let color = palette[ch] {
                        set(ox + dx, oy + dy, color)
                    }
                }
            }
        }

        /// Stamps pixels only onto currently transparent (`a == 0`) cells (draws behind existing foreground pixels).
        public mutating func stampBehind(_ ox: Int, _ oy: Int, _ rows: [String], palette: [Character: PixelRGBA] = BasePalette.symbolicMap) {
            for (dy, row) in rows.enumerated() {
                for (dx, ch) in row.enumerated() {
                    guard ch != ".", ch != " " else { continue }
                    let tx = ox + dx
                    let ty = oy + dy
                    guard tx >= 0, tx < width, ty >= 0, ty < height else { continue }
                    if get(tx, ty).a == 0, let color = palette[ch] {
                        set(tx, ty, color)
                    }
                }
            }
        }
    }

    // MARK: - Public CGImage Entry Points

    public static func customizeFrame(
        _ baseImage: CGImage,
        state: PetAnimationState,
        frameIndex: Int,
        config: CharacterConfig
    ) -> CGImage {
        if config.isDefaultBuiltInAppearance {
            return baseImage
        }
        guard var grid = decodeGrid(from: baseImage) else {
            return baseImage
        }
        customizeGrid(&grid, state: state, frameIndex: frameIndex, config: config)
        return encodeGrid(grid) ?? baseImage
    }

    public static func customizeMenuBarIcon(
        _ baseIcon: CGImage,
        config: CharacterConfig
    ) -> CGImage {
        if config.isDefaultBuiltInAppearance {
            return baseIcon
        }
        guard var grid = decodeGrid(from: baseIcon) else {
            return baseIcon
        }
        applyPaletteReplacement(&grid, config: config, collarCutoffY: grid.height / 2)
        return encodeGrid(grid) ?? baseIcon
    }

    /// Pure bitmap transformation entry point (unit-tested directly without AppKit window server).
    public static func customizeGrid(
        _ grid: inout PixelGrid,
        state: PetAnimationState,
        frameIndex: Int,
        config: CharacterConfig
    ) {
        guard !config.isDefaultBuiltInAppearance else { return }
        let anc = anchor(for: state, frameIndex: frameIndex)

        // 1. Structural hairstyle silhouette transform (in symbolic base palette before recoloring)
        if config.hairStyle != .twintails && grid.width == 48 && grid.height == 48 {
            applyHairStyleTransform(&grid, style: config.hairStyle, anchor: anc, state: state)
        }

        // 2. Outfit style structural details (in symbolic base palette before recoloring)
        if config.outfitStyle != .conductorUniform && grid.width == 48 && grid.height == 48 {
            applyOutfitStyleOverlay(&grid, style: config.outfitStyle, anchor: anc, state: state)
        }

        // 3. Multi-tone anime palette replacement
        applyPaletteReplacement(&grid, config: config, collarCutoffY: max(16, anc.by - 1))

        // 4. Combinable pixel-art accessories layered cleanly onto head/eyes/neck
        if !config.accessories.isEmpty && grid.width == 48 && grid.height == 48 {
            applyAccessories(&grid, accessories: config.accessories, anchor: anc, state: state, config: config)
        }
    }

    // MARK: - Stage 1: Hairstyle Transforms

    private static func applyHairStyleTransform(
        _ grid: inout PixelGrid,
        style: CharacterHairStyle,
        anchor: FrameAnchor,
        state: PetAnimationState
    ) {
        let hx = anchor.hx
        let hy = anchor.hy

        // Remove outer twin-tail locks & high temple ribbons (`x <= hx - 9` or `x >= hx + 9`)
        // while keeping the 19px head (`hx - 8 ... hx + 8`), hands, notification badge, and Zzz intact.
        let minY = max(0, hy - 2)
        let maxY = min(grid.height - 1, hy + 18)

        let hairOrRibbonFill: [PixelRGBA] = [
            BasePalette.hairMain,
            BasePalette.hairMid,
            BasePalette.hairDeep,
            BasePalette.hairGloss,
            BasePalette.cyanMain,
            BasePalette.cyanShade
        ]

        for y in minY...maxY {
            for x in 0..<grid.width where (x <= hx - 9 || x >= hx + 9) {
                let px = grid.get(x, y)
                if hairOrRibbonFill.contains(where: { px.approximatelyMatches($0) }) {
                    // Preserve floating sparkle icons in `working` (x <= 13, y >= 21) and `pickedUp`/`falling`
                    if state == .working && x <= 14 && y >= 20 {
                        continue
                    }
                    grid.set(x, y, .clear)
                }
            }
        }

        // Clean up orphaned `O` outline pixels that belonged solely to the removed twin-tails
        var orphanCoords: [(Int, Int)] = []
        for y in minY...maxY {
            for x in 0..<grid.width where (x <= hx - 9 || x >= hx + 9) {
                if state == .working && x <= 14 && y >= 20 {
                    continue
                }
                let px = grid.get(x, y)
                guard px.approximatelyMatches(BasePalette.outlinePlum) else { continue }

                var touchesPreservedFill = false
                for ny in max(0, y - 1)...min(grid.height - 1, y + 1) {
                    for nx in max(0, x - 1)...min(grid.width - 1, x + 1) where !(nx == x && ny == y) {
                        let neighbor = grid.get(nx, ny)
                        if neighbor.a > 0 && !neighbor.approximatelyMatches(BasePalette.outlinePlum) {
                            touchesPreservedFill = true
                            break
                        }
                    }
                    if touchesPreservedFill { break }
                }
                if !touchesPreservedFill {
                    orphanCoords.append((x, y))
                }
            }
        }
        for (ox, oy) in orphanCoords {
            grid.set(ox, oy, .clear)
        }

        // Also clear back-neck deep hair extensions wider than bob width when shortBob is selected
        if style == .shortBob {
            for y in max(0, hy + 12)...min(grid.height - 1, hy + 16) {
                for x in 0..<grid.width where (x <= hx - 7 || x >= hx + 7) {
                    let px = grid.get(x, y)
                    if px.approximatelyMatches(BasePalette.hairDeep) {
                        grid.set(x, y, .clear)
                    }
                }
            }
        }

        switch style {
        case .twintails:
            break

        case .shortBob:
            // Rounded inward-curling bob side locks + small side hair clip
            let leftBob = [
                ".OO",
                "OHO",
                "OHO",
                "OhO",
                "OdO",
                ".OO"
            ]
            let rightBob = [
                "OO.",
                "OHO",
                "OhO",
                "OhO",
                "OdO",
                "OO."
            ]
            grid.stampBehind(hx - 10, hy + 9, leftBob)
            grid.stampBehind(hx + 8, hy + 9, rightBob)
            // Cute cyan hairpin on her left bangs
            grid.set(hx - 6, hy + 6, BasePalette.cyanMain)
            grid.set(hx - 5, hy + 6, BasePalette.cyanShade)

        case .longStraight:
            // Flowing long straight hair cascading smoothly behind her shoulders & torso
            let leftLong = [
                ".OO.",
                "OHhO",
                "OLHO",
                "OHhO",
                "OHdO",
                "OhdO",
                "OhdO",
                "OddO",
                ".OO."
            ]
            let rightLong = [
                ".OO.",
                "OhHO",
                "OHLO",
                "OhHO",
                "OdhO",
                "OdhO",
                "OdhO",
                "OddO",
                ".OO."
            ]
            grid.stampBehind(hx - 11, hy + 10, leftLong)
            grid.stampBehind(hx + 8, hy + 10, rightLong)
            for dy in 15...22 {
                let py = hy + dy
                guard py < grid.height else { continue }
                for dx in -7...7 {
                    let px = hx + dx
                    if grid.get(px, py).a == 0 {
                        let c = (abs(dx) >= 6) ? BasePalette.outlinePlum : BasePalette.hairDeep
                        grid.set(px, py, c)
                    }
                }
            }

        case .ponytail:
            // Jaunty high side-ponytail tied with a ribbon on the right side
            let ribbon = [
                ".OOO.",
                "OCCcO",
                ".OcO."
            ]
            let ponyLocks = [
                ".OOHHhO",
                "OOLHHhO",
                "OHHHhdO",
                ".OHHhdO",
                ".OHhhdO",
                "..OhddO",
                "..OddO.",
                "...OO.."
            ]
            grid.stampBehind(hx + 7, hy + 4, ribbon)
            grid.stampBehind(hx + 8, hy + 7, ponyLocks)

        case .twinBuns:
            // Cute round double odango hair buns with ribbon ties
            let leftBun = [
                ".OOOO.",
                "OHLLHO",
                "OHHHhO",
                "OhhhdO",
                ".OCCO.",
                "..OO.."
            ]
            let rightBun = [
                ".OOOO.",
                "OHLLHO",
                "OhHHHO",
                "OdhhhO",
                ".OCCO.",
                "..OO.."
            ]
            grid.stampBehind(hx - 13, hy + 2, leftBun)
            grid.stampBehind(hx + 8, hy + 2, rightBun)
        }
    }

    // MARK: - Stage 2: Outfit Style Overlays

    private static func applyOutfitStyleOverlay(
        _ grid: inout PixelGrid,
        style: CharacterOutfitStyle,
        anchor: FrameAnchor,
        state: PetAnimationState
    ) {
        let bx = anchor.bx
        let by = anchor.by

        switch style {
        case .conductorUniform:
            break

        case .maid:
            // Crisp white frilled maid headdress band on crown + white ruffled apron over torso & skirt
            grid.stamp(anchor.hx - 5, anchor.hy + 1, [
                "WWWWWWWWWWW",
                ".wW.wW.wW.w"
            ])
            if anchor.isSeated {
                if state != .working {
                    grid.stamp(bx - 4, by + 2, [
                        ".WWWWWWW.",
                        ".WwWWWwW.",
                        "WWWWWWWWW",
                        "WwWWWWWwW"
                    ])
                }
            } else {
                grid.stamp(bx - 4, by + 2, [
                    ".WWWWWWW.",
                    "..WWWWW..",
                    "..WwWwW..",
                    ".WWWWWWW.",
                    "WWWWWWWWW",
                    "WwWWWWWwW",
                    ".wWWWWWw."
                ])
            }

        case .hoodie:
            // Cozy casual hoodie collar, white drawstrings & front pocket detail
            if !(state == .working) {
                grid.stamp(bx - 4, by + 1, [
                    "nNuWWWWuNn",
                    ".nNWNNWNn.",
                    ".nNWNNWNn.",
                    "..nNNNNn..",
                    "..nuuuun..",
                    "..nNuNNn.."
                ].map { String($0.prefix(9)) })
            }

        case .cardigan:
            // Warm V-neck knit cardigan with cream inner shirt & vertical gold buttons
            if !(state == .working) {
                grid.stamp(bx - 3, by + 1, [
                    ".WWWWW.",
                    "NuWWWuN",
                    "NNuWuNN",
                    "NNNGNNN",
                    "NNNNNNN",
                    "NNNGNNN"
                ])
            }

        case .sailor:
            // Classic sailor collar with cyan/white stripe & front kerchief tie
            grid.stamp(bx - 5, by + 1, [
                "nWWWWWWWWWWn",
                "nCCCCCCCCCCn",
                ".nWWWRRWWWn.",
                "..nNNRRNNn..",
                "...nNRRNn..."
            ])
        }
    }

    // MARK: - Stage 3: Multi-Tone Palette Replacement

    private static func applyPaletteReplacement(
        _ grid: inout PixelGrid,
        config: CharacterConfig,
        collarCutoffY: Int
    ) {
        let hairBase = resolveColor(config.hairColor, fallback: BasePalette.hairMain)
        let hairMid = hairBase.darkened(0.18)
        let hairDeep = hairBase.darkened(0.38)
        let hairGloss = hairBase.lightened(0.62)
        let browTint = hairBase.darkened(0.48).mixed(toward: BasePalette.outlinePlum, ratio: 0.35)

        let eyeBase = resolveColor(config.eyeColor, fallback: PixelRGBA(58, 136, 216, 255))
        let irisUpper = eyeBase.darkened(0.34)
        let irisLower = eyeBase.lightened(0.38)

        let outfitBase = resolveColor(config.outfitColor, fallback: BasePalette.dressMain)
        let outfitPleat = outfitBase.lightened(0.22)
        let outfitShadow = outfitBase.darkened(0.28)
        let outfitOutline = outfitBase.darkened(0.48).mixed(toward: BasePalette.outlinePlum, ratio: 0.30)

        let ribbonBase = resolveColor(config.ribbonColor, fallback: BasePalette.cyanMain)
        let ribbonShade = ribbonBase.darkened(0.28)

        let collarBowDefined = config.collarBowColor?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false
        let bowBase = collarBowDefined
            ? resolveColor(config.collarBowColor, fallback: BasePalette.coralMain)
            : BasePalette.coralMain
        let bowShade = bowBase.darkened(0.26)

        let skinCustom: (main: PixelRGBA, shade: PixelRGBA)? = {
            guard let rawSkin = config.skinTone,
                  !rawSkin.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  let rgb = CharacterColorSpec.parseRGB(rawSkin) else {
                return nil
            }
            let base = PixelRGBA(rgb.r, rgb.g, rgb.b, 255)
            return (base, base.darkened(0.14))
        }()

        let shoeCustom: (main: PixelRGBA, highlight: PixelRGBA)? = {
            guard let rawShoe = config.shoeColor,
                  !rawShoe.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  let rgb = CharacterColorSpec.parseRGB(rawShoe) else {
                return nil
            }
            let base = PixelRGBA(rgb.r, rgb.g, rgb.b, 255)
            return (base, base.lightened(0.26))
        }()

        for y in 0..<grid.height {
            for x in 0..<grid.width {
                let px = grid.get(x, y)
                guard px.a == 255 else { continue }

                if px.approximatelyMatches(BasePalette.hairMain) {
                    grid.set(x, y, hairBase)
                } else if px.approximatelyMatches(BasePalette.hairMid) {
                    grid.set(x, y, hairMid)
                } else if px.approximatelyMatches(BasePalette.hairDeep) {
                    grid.set(x, y, hairDeep)
                } else if px.approximatelyMatches(BasePalette.hairGloss) {
                    grid.set(x, y, hairGloss)
                } else if px.approximatelyMatches(BasePalette.browAccent) {
                    grid.set(x, y, browTint)
                } else if px.approximatelyMatches(BasePalette.irisUpper) {
                    grid.set(x, y, irisUpper)
                } else if px.approximatelyMatches(BasePalette.irisLower) {
                    grid.set(x, y, irisLower)
                } else if px.approximatelyMatches(BasePalette.dressMain) {
                    grid.set(x, y, outfitBase)
                } else if px.approximatelyMatches(BasePalette.dressPleat) {
                    grid.set(x, y, outfitPleat)
                } else if px.approximatelyMatches(BasePalette.dressShadow) {
                    grid.set(x, y, outfitShadow)
                } else if px.approximatelyMatches(BasePalette.navyOutline) {
                    grid.set(x, y, outfitOutline)
                } else if px.approximatelyMatches(BasePalette.cyanMain) {
                    grid.set(x, y, ribbonBase)
                } else if px.approximatelyMatches(BasePalette.cyanShade) {
                    grid.set(x, y, ribbonShade)
                } else if collarBowDefined && y >= collarCutoffY && px.approximatelyMatches(BasePalette.coralMain) {
                    grid.set(x, y, bowBase)
                } else if collarBowDefined && y >= collarCutoffY && px.approximatelyMatches(BasePalette.coralShade) {
                    grid.set(x, y, bowShade)
                } else if let skinCustom, px.approximatelyMatches(BasePalette.skinMain) {
                    grid.set(x, y, skinCustom.main)
                } else if let skinCustom, px.approximatelyMatches(BasePalette.skinShade) {
                    grid.set(x, y, skinCustom.shade)
                } else if let shoeCustom, px.approximatelyMatches(BasePalette.shoeMain) {
                    grid.set(x, y, shoeCustom.main)
                } else if let shoeCustom, px.approximatelyMatches(BasePalette.shoeHighlight) {
                    grid.set(x, y, shoeCustom.highlight)
                }
            }
        }
    }

    // MARK: - Stage 4: Combinable Accessories Layering

    private static func applyAccessories(
        _ grid: inout PixelGrid,
        accessories: [CharacterAccessory],
        anchor: FrameAnchor,
        state: PetAnimationState,
        config: CharacterConfig
    ) {
        let hx = anchor.hx
        let hy = anchor.hy
        let bx = anchor.bx
        let by = anchor.by

        let hairMain = resolveColor(config.hairColor, fallback: BasePalette.hairMain)
        let hairShade = hairMain.darkened(0.22)
        let accentMain = resolveColor(config.ribbonColor, fallback: BasePalette.cyanMain)
        let accentShade = accentMain.darkened(0.28)
        let outfitMain = resolveColor(config.outfitColor, fallback: BasePalette.dressMain)
        let beretMain = accentMain.mixed(toward: outfitMain, ratio: 0.45)
        let beretHighlight = beretMain.lightened(0.28)

        let pal: [Character: PixelRGBA] = [
            "O": BasePalette.outlinePlum,
            "H": hairMain,
            "h": hairShade,
            "B": BasePalette.cheekBlush,
            "C": accentMain,
            "c": accentShade,
            "A": beretMain,
            "a": beretHighlight,
            "G": BasePalette.goldMain,
            "g": BasePalette.goldShade,
            "W": BasePalette.pureWhite,
            "R": BasePalette.coralMain,
            "D": PixelRGBA(56, 58, 76, 255),
            "F": PixelRGBA(74, 58, 86, 255)
        ]

        for accessory in accessories {
            switch accessory {
            case .beret:
                grid.stamp(hx - 6, max(0, hy - 2), [
                    "....OO.......",
                    "..OOaaAAAOO..",
                    ".OaaAAAAAAAOO",
                    ".OAAAAAAAAcO.",
                    "..OOOOOOOOO.."
                ], palette: pal)

            case .catEars:
                let leftEar = [
                    ".OO..",
                    "OHHO.",
                    "OHBHO",
                    "OHBhO"
                ]
                let rightEar = [
                    "..OO.",
                    ".OHHO",
                    "OHBHO",
                    "OhBHO"
                ]
                grid.stamp(hx - 7, max(0, hy - 2), leftEar, palette: pal)
                grid.stamp(hx + 3, max(0, hy - 2), rightEar, palette: pal)

            case .crown:
                grid.stamp(hx - 3, max(0, hy - 4), [
                    "O..O..O",
                    "OGOGOGO",
                    "OGCRGGO",
                    "OgggggO",
                    ".OOOOO."
                ], palette: pal)

            case .halo:
                grid.stamp(hx - 4, max(0, hy - 5), [
                    "..GGGGGG..",
                    ".GWWWWWWG.",
                    "..GGGGGG.."
                ], palette: pal)

            case .headphones:
                // Sleek top headband + glowing accent earcups snug on temples
                grid.stamp(hx - 7, max(0, hy - 1), [
                    "...OOOOOOOOO...",
                    ".OODDDDDDDDDOO."
                ], palette: pal)
                let leftCup = [
                    ".OO.",
                    "ODCO",
                    "ODCO",
                    "ODcO",
                    ".OO."
                ]
                let rightCup = [
                    ".OO.",
                    "OCDO",
                    "OCDO",
                    "OcDO",
                    ".OO."
                ]
                grid.stamp(hx - 10, hy + 7, leftCup, palette: pal)
                grid.stamp(hx + 7, hy + 7, rightCup, palette: pal)

            case .flowerClip:
                grid.stamp(hx + 3, hy + 4, [
                    ".WW.",
                    "WGGW",
                    "WRGW",
                    ".WW."
                ], palette: pal)

            case .glasses:
                // Crisp anime glasses frame around her eyes (`ey = hy + 9..12`) keeping iris highlights visible
                let ey = hy + 9
                // Top & bottom rims + nose bridge + side temples
                for dx in [-6, -5, -4, -3, 2, 3, 4, 5] {
                    grid.set(hx + dx, ey, pal["F"]!)
                    grid.set(hx + dx, ey + 3, pal["F"]!)
                }
                for dy in 0...3 {
                    grid.set(hx - 7, ey + dy, pal["F"]!)
                    grid.set(hx - 2, ey + dy, pal["F"]!)
                    grid.set(hx + 1, ey + dy, pal["F"]!)
                    grid.set(hx + 6, ey + dy, pal["F"]!)
                }
                grid.set(hx - 1, ey + 1, pal["F"]!)
                grid.set(hx, ey + 1, pal["F"]!)
                // Subtle lens glint
                grid.set(hx - 6, ey + 1, BasePalette.pureWhite)

            case .scarf:
                if state != .working {
                    grid.stamp(bx - 5, by, [
                        ".OOOOOOOOO.",
                        "OCCCCCCCCcO",
                        ".OCCCCCCCO.",
                        ".....OCCO..",
                        ".....OCcO..",
                        "......OO..."
                    ], palette: pal)
                } else {
                    grid.stamp(bx - 5, by, [
                        ".OOOOOOOOO.",
                        "OCCCCCCCCcO",
                        ".OCCCCCCCO."
                    ], palette: pal)
                }
            }
        }
    }

    // MARK: - Helpers

    private static func resolveColor(_ raw: String?, fallback: PixelRGBA) -> PixelRGBA {
        guard let rgb = CharacterColorSpec.parseRGB(raw) else {
            return fallback
        }
        return PixelRGBA(rgb.r, rgb.g, rgb.b, 255)
    }

    public static func decodeGrid(from cgImage: CGImage) -> PixelGrid? {
        let w = cgImage.width
        let h = cgImage.height
        guard w > 0, h > 0 else { return nil }

        var raw = [UInt8](repeating: 0, count: w * h * 4)
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue

        let ok = raw.withUnsafeMutableBytes { ptr -> Bool in
            guard let base = ptr.baseAddress,
                  let ctx = CGContext(
                      data: base,
                      width: w,
                      height: h,
                      bitsPerComponent: 8,
                      bytesPerRow: w * 4,
                      space: colorSpace,
                      bitmapInfo: bitmapInfo
                  ) else {
                return false
            }
            ctx.clear(CGRect(x: 0, y: 0, width: w, height: h))
            ctx.interpolationQuality = .none
            ctx.setShouldAntialias(false)
            ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: w, height: h))
            return true
        }
        guard ok else { return nil }

        var pixels = [PixelRGBA]()
        pixels.reserveCapacity(w * h)
        for i in 0..<(w * h) {
            let off = i * 4
            let pr = raw[off]
            let pg = raw[off + 1]
            let pb = raw[off + 2]
            let a = raw[off + 3]
            if a == 0 {
                pixels.append(.clear)
            } else if a == 255 {
                pixels.append(PixelRGBA(pr, pg, pb, 255))
            } else {
                // Un-premultiply translucent pixels cleanly
                let ur = UInt8(clamping: Int(round(Double(pr) * 255.0 / Double(a))))
                let ug = UInt8(clamping: Int(round(Double(pg) * 255.0 / Double(a))))
                let ub = UInt8(clamping: Int(round(Double(pb) * 255.0 / Double(a))))
                pixels.append(PixelRGBA(ur, ug, ub, a))
            }
        }
        return PixelGrid(width: w, height: h, pixels: pixels)
    }

    public static func encodeGrid(_ grid: PixelGrid) -> CGImage? {
        let w = grid.width
        let h = grid.height
        guard w > 0, h > 0 else { return nil }

        var raw = [UInt8](repeating: 0, count: w * h * 4)
        for i in 0..<(w * h) {
            let p = grid.pixels[i]
            let off = i * 4
            if p.a == 0 {
                continue
            } else if p.a == 255 {
                raw[off] = p.r
                raw[off + 1] = p.g
                raw[off + 2] = p.b
                raw[off + 3] = 255
            } else {
                let a16 = UInt16(p.a)
                raw[off] = UInt8((UInt16(p.r) * a16) / 255)
                raw[off + 1] = UInt8((UInt16(p.g) * a16) / 255)
                raw[off + 2] = UInt8((UInt16(p.b) * a16) / 255)
                raw[off + 3] = p.a
            }
        }

        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
        return raw.withUnsafeMutableBytes { ptr -> CGImage? in
            guard let base = ptr.baseAddress,
                  let ctx = CGContext(
                      data: base,
                      width: w,
                      height: h,
                      bitsPerComponent: 8,
                      bytesPerRow: w * 4,
                      space: colorSpace,
                      bitmapInfo: bitmapInfo
                  ) else {
                return nil
            }
            return ctx.makeImage()
        }
    }
}
