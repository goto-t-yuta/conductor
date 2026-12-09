import AppKit
import ConductorPetCore
import CoreGraphics
import Foundation

public struct RoomLayoutAnchors: Sendable {
    public static let roomPixelWidth: Int = 192
    public static let roomPixelHeight: Int = 112

    public static let walkMinX: CGFloat = 28.0
    public static let walkMaxX: CGFloat = 160.0
    public static let characterFootY: CGFloat = 99.0

    public static let bookshelfSpotX: CGFloat = 32.0
    public static let windowSpotX: CGFloat = 70.0
    public static let rugCatSpotX: CGFloat = 84.0
    public static let loungeSpotX: CGFloat = 115.0
    public static let deskSpotX: CGFloat = 154.0
}

private struct RGBA8: Equatable {
    var r: UInt8
    var g: UInt8
    var b: UInt8
    var a: UInt8

    init(_ r: UInt8, _ g: UInt8, _ b: UInt8, _ a: UInt8 = 255) {
        self.r = r
        self.g = g
        self.b = b
        self.a = a
    }

    static let clear = RGBA8(0, 0, 0, 0)

    func withAlpha(_ alpha: UInt8) -> RGBA8 {
        RGBA8(r, g, b, alpha)
    }

    func darkened(_ amount: Double) -> RGBA8 {
        let f = max(0.0, min(1.0, 1.0 - amount))
        return RGBA8(
            UInt8(Double(r) * f),
            UInt8(Double(g) * f),
            UInt8(Double(b) * f),
            a
        )
    }

    func lightened(_ amount: Double) -> RGBA8 {
        let f = max(0.0, min(1.0, amount))
        return RGBA8(
            UInt8(min(255.0, Double(r) + (255.0 - Double(r)) * f)),
            UInt8(min(255.0, Double(g) + (255.0 - Double(g)) * f)),
            UInt8(min(255.0, Double(b) + (255.0 - Double(b)) * f)),
            a
        )
    }

    func tinted(toward target: RGBA8, strength: Double) -> RGBA8 {
        let t = max(0.0, min(1.0, strength))
        return RGBA8(
            UInt8(Double(r) * (1.0 - t) + Double(target.r) * t),
            UInt8(Double(g) * (1.0 - t) + Double(target.g) * t),
            UInt8(Double(b) * (1.0 - t) + Double(target.b) * t),
            a
        )
    }

    static func fromHex(_ hex: String?) -> RGBA8? {
        guard var cleaned = hex?.trimmingCharacters(in: .whitespacesAndNewlines), !cleaned.isEmpty else {
            return nil
        }
        if cleaned.hasPrefix("#") {
            cleaned.removeFirst()
        }
        guard cleaned.count == 6, let val = UInt32(cleaned, radix: 16) else {
            return nil
        }
        return RGBA8(
            UInt8((val >> 16) & 0xFF),
            UInt8((val >> 8) & 0xFF),
            UInt8(val & 0xFF),
            255
        )
    }
}

private struct PixelCanvas {
    let width: Int
    let height: Int
    var pixels: [UInt8]

    init(width: Int, height: Int) {
        self.width = width
        self.height = height
        self.pixels = [UInt8](repeating: 0, count: width * height * 4)
    }

    mutating func set(_ x: Int, _ y: Int, _ c: RGBA8) {
        guard x >= 0, x < width, y >= 0, y < height, c.a > 0 else { return }
        let idx = (y * width + x) * 4
        if c.a == 255 || pixels[idx + 3] == 0 {
            let a = UInt16(c.a)
            pixels[idx]     = UInt8((UInt16(c.r) * a) / 255)
            pixels[idx + 1] = UInt8((UInt16(c.g) * a) / 255)
            pixels[idx + 2] = UInt8((UInt16(c.b) * a) / 255)
            pixels[idx + 3] = c.a
        } else {
            let sa = Double(c.a) / 255.0
            let sr = Double(c.r) * sa
            let sg = Double(c.g) * sa
            let sb = Double(c.b) * sa

            let da = Double(pixels[idx + 3]) / 255.0
            let dr = Double(pixels[idx])
            let dg = Double(pixels[idx + 1])
            let db = Double(pixels[idx + 2])

            let outA = sa + da * (1.0 - sa)
            pixels[idx]     = UInt8(min(255.0, max(0.0, sr + dr * (1.0 - sa))))
            pixels[idx + 1] = UInt8(min(255.0, max(0.0, sg + dg * (1.0 - sa))))
            pixels[idx + 2] = UInt8(min(255.0, max(0.0, sb + db * (1.0 - sa))))
            pixels[idx + 3] = UInt8(min(255.0, max(0.0, outA * 255.0)))
        }
    }

    mutating func fillRect(_ x: Int, _ y: Int, _ w: Int, _ h: Int, _ c: RGBA8) {
        guard w > 0, h > 0 else { return }
        let x0 = max(0, x)
        let y0 = max(0, y)
        let x1 = min(width, x + w)
        let y1 = min(height, y + h)
        guard x0 < x1, y0 < y1 else { return }

        if c.a == 255 {
            for yy in y0..<y1 {
                var idx = (yy * width + x0) * 4
                for _ in x0..<x1 {
                    pixels[idx] = c.r
                    pixels[idx + 1] = c.g
                    pixels[idx + 2] = c.b
                    pixels[idx + 3] = 255
                    idx += 4
                }
            }
        } else {
            for yy in y0..<y1 {
                for xx in x0..<x1 {
                    set(xx, yy, c)
                }
            }
        }
    }

    mutating func strokeRect(_ x: Int, _ y: Int, _ w: Int, _ h: Int, _ c: RGBA8) {
        guard w > 0, h > 0 else { return }
        hline(x, x + w - 1, y, c)
        hline(x, x + w - 1, y + h - 1, c)
        vline(x, y, y + h - 1, c)
        vline(x + w - 1, y, y + h - 1, c)
    }

    mutating func hline(_ x1: Int, _ x2: Int, _ y: Int, _ c: RGBA8) {
        guard y >= 0, y < height else { return }
        let lo = max(0, min(x1, x2))
        let hi = min(width - 1, max(x1, x2))
        guard lo <= hi else { return }
        for x in lo...hi {
            set(x, y, c)
        }
    }

    mutating func vline(_ x: Int, _ y1: Int, _ y2: Int, _ c: RGBA8) {
        guard x >= 0, x < width else { return }
        let lo = max(0, min(y1, y2))
        let hi = min(height - 1, max(y1, y2))
        guard lo <= hi else { return }
        for y in lo...hi {
            set(x, y, c)
        }
    }

    mutating func fillCircle(cx: Int, cy: Int, radius: Int, _ c: RGBA8) {
        let r2 = radius * radius
        for dy in -radius...radius {
            for dx in -radius...radius where dx * dx + dy * dy <= r2 {
                set(cx + dx, cy + dy, c)
            }
        }
    }

    func makeCGImage() -> CGImage? {
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let data = Data(pixels)
        guard let provider = CGDataProvider(data: data as CFData) else { return nil }
        return CGImage(
            width: width,
            height: height,
            bitsPerComponent: 8,
            bitsPerPixel: 32,
            bytesPerRow: width * 4,
            space: colorSpace,
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
            provider: provider,
            decode: nil,
            shouldInterpolate: false,
            intent: .defaultIntent
        )
    }
}

private struct RoomPalette {
    let frameBorder: RGBA8
    let wallMain: RGBA8
    let wallAlt: RGBA8
    let trim: RGBA8
    let floorMain: RGBA8
    let floorPlankLine: RGBA8
    let woodMain: RGBA8
    let woodDark: RGBA8
    let woodLight: RGBA8
    let rugMain: RGBA8
    let rugAccent: RGBA8
    let loungeMain: RGBA8
    let loungeAccent: RGBA8
    let accentGlow: RGBA8
}

@MainActor
public final class PixelRoomRenderer {
    public static let shared = PixelRoomRenderer()

    private struct CacheKey: Equatable {
        let config: RoomConfig
        let isFullWallpaper: Bool
        let gridW: Int
        let gridH: Int
        let floorTopY: Int
        let ceilingTopY: Int
        let footYInt: Int
        let resolvedTime: RoomResolvedTime
        let isWorkingActive: Bool
        let ambientTick: Int
    }

    private var cachedKey: CacheKey?
    private var cachedImage: CGImage?
    private var customImageCacheKey: String?
    private var customCGImageCache: CGImage?

    private init() {}

    public func invalidateCustomBackgroundCache() {
        customImageCacheKey = nil
        customCGImageCache = nil
    }

    public func loadCustomBackgroundCGImage(
        for config: RoomConfig,
        workspace: DesktopPetWorkspace = DesktopPetWorkspace()
    ) -> CGImage? {
        guard let customPath = config.customBackgroundImagePath,
              !customPath.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let resolvedURL = workspace.resolveAssetURL(customPath) else {
            return nil
        }
        return loadCustomBackground(url: resolvedURL)
    }

    public func renderRoomCGImage(
        config: RoomConfig,
        layout: RoomViewportLayout = .gadget(scaleMultiplier: 3),
        date: Date = Date(),
        isWorkingActive: Bool,
        ambientTick: Int
    ) -> CGImage? {
        if let customCG = loadCustomBackgroundCGImage(for: config) {
            return customCG
        }

        let resolvedTime = config.resolvedTimeOfDay(at: date)
        let tick = abs(ambientTick) % 8
        let key = CacheKey(
            config: config,
            isFullWallpaper: layout.isFullWallpaper,
            gridW: layout.gridWidth,
            gridH: layout.gridHeight,
            floorTopY: layout.floorTopY,
            ceilingTopY: layout.ceilingTopY,
            footYInt: Int(round(layout.characterFootY)),
            resolvedTime: resolvedTime,
            isWorkingActive: isWorkingActive,
            ambientTick: tick
        )
        if key == cachedKey, let cachedImage {
            return cachedImage
        }

        let w = layout.gridWidth
        let h = layout.gridHeight
        var c = PixelCanvas(width: w, height: h)
        let pal = buildPalette(for: config, time: resolvedTime)

        let inset = layout.isFullWallpaper ? 0 : 4
        let floorTop = layout.floorTopY
        let footY = Int(round(layout.characterFootY))

        if !layout.isFullWallpaper {
            c.fillRect(5, h - 4, w - 10, 2, RGBA8(16, 12, 28, 70))
            c.fillRect(7, h - 2, w - 14, 1, RGBA8(16, 12, 28, 38))
        }

        // 1. Walls & Floor across entire room viewport
        drawWallsAndFloor(
            &c,
            layout: layout,
            inset: inset,
            config: config,
            palette: pal,
            time: resolvedTime
        )

        // 2. Ceiling pendant lamps in Full Wallpaper mode
        if layout.isFullWallpaper {
            drawCeilingPendants(&c, layout: layout, config: config, palette: pal, time: resolvedTime)
        }

        // 3. Window & Sky / Weather / Sunbeam
        if config.furniture.hasWindow {
            drawWindow(&c, layout: layout, config: config, palette: pal, time: resolvedTime, tick: tick)
        }

        // 4. Wall Clock, Art & Decorative Wall Shelves
        if config.furniture.hasWallClock {
            let clockX = layout.isFullWallpaper
                ? (Int(round(layout.loungeSpotX)) - 22)
                : (Int(round((layout.windowSpotX + layout.loungeSpotX) * 0.5)) + 11)
            let clockY = layout.isFullWallpaper ? (layout.ceilingTopY + 26) : 20
            drawWallClock(&c, cx: clockX, cy: clockY, big: layout.isFullWallpaper, palette: pal, date: date)
        }
        if config.furniture.hasWallArt {
            let artX = layout.isFullWallpaper
                ? (Int(round(layout.loungeSpotX)) - 2)
                : Int(round(layout.loungeSpotX))
            let artY = layout.isFullWallpaper ? (layout.ceilingTopY + 30) : 17
            drawWallArt(&c, x: artX, y: artY, big: layout.isFullWallpaper, config: config, palette: pal, tick: tick)
        }
        if layout.isFullWallpaper {
            drawDecorativeWallShelves(&c, layout: layout, config: config, palette: pal)
        }

        // 5. Bookshelf & Aquarium (Zone 1: Left)
        if config.furniture.hasBookshelf {
            drawBookshelf(&c, layout: layout, config: config, palette: pal, tick: tick)
        }
        if config.furniture.hasAquarium {
            let aqX: Int
            if config.furniture.hasBookshelf {
                aqX = Int(round(layout.bookshelfSpotX)) + (layout.isFullWallpaper ? 24 : 18)
            } else {
                aqX = Int(round(layout.bookshelfSpotX)) - 10
            }
            let aqH = layout.isFullWallpaper ? 15 : 11
            let standH = layout.isFullWallpaper ? 14 : 10
            let aqY = floorTop + 4 - (aqH + standH)
            drawAquarium(&c, x: aqX, y: aqY, big: layout.isFullWallpaper, palette: pal, tick: tick)
        }

        // 6. Rug on floor (Zone 2: Center)
        if config.furniture.hasRug {
            drawRug(&c, layout: layout, footY: footY, palette: pal)
        }

        // 7. Lounge furniture: Sofa / Bed / Kotatsu (Zone 3: Center-Right)
        if config.furniture.loungeType != .none {
            drawLounge(&c, layout: layout, type: config.furniture.loungeType, config: config, palette: pal)
        }

        // 8. Floor lamp & PC Desk Workstation (Zone 4: Right)
        if config.furniture.hasFloorLamp {
            drawFloorLamp(&c, layout: layout, config: config, palette: pal, time: resolvedTime)
        }
        if config.furniture.hasDesk {
            drawDeskWorkstation(
                &c,
                layout: layout,
                config: config,
                palette: pal,
                isWorkingActive: isWorkingActive,
                tick: tick
            )
        }

        // 9. Plants (level 1..3)
        let plantFloorY = floorTop - 6
        if config.furniture.plantLevel >= 1 {
            let leftPlantX = max(inset + 4, Int(round(layout.bookshelfSpotX)) - (layout.isFullWallpaper ? 36 : 26))
            drawPottedPlant(&c, x: leftPlantX, y: plantFloorY - 6, tall: true, big: layout.isFullWallpaper, cyber: config.theme == .cyberpunk)
        }
        if config.furniture.plantLevel >= 2 {
            let midPlantX = Int(round((layout.windowSpotX + layout.loungeSpotX) * 0.5)) - 4
            drawPottedPlant(&c, x: midPlantX, y: plantFloorY - 2, tall: false, big: layout.isFullWallpaper, cyber: config.theme == .cyberpunk)
            drawHangingVines(&c, x: Int(round(layout.windowSpotX)) - (layout.isFullWallpaper ? 44 : 26), y: layout.ceilingTopY + 3)
        }
        if config.furniture.plantLevel >= 3 {
            drawHangingGarland(&c, minX: inset + 12, maxX: w - inset - 12, topY: layout.ceilingTopY + 2)
            let rightPlantX = min(w - inset - 18, Int(round(layout.deskSpotX)) + (layout.isFullWallpaper ? 32 : 24))
            drawPottedPlant(&c, x: rightPlantX, y: plantFloorY + 4, tall: true, big: false, cyber: config.theme == .cyberpunk)
        }

        // 10. Cat companion on rug
        if config.furniture.hasCat {
            let catX = Int(round(layout.rugCatSpotX)) - 8
            let catY = footY - 10
            drawPixelCat(&c, x: catX, y: catY, config: config, tick: tick)
        }

        // 11. Ambient lighting wash & optional outer diorama border
        applyAmbientLighting(&c, inset: inset, layout: layout, config: config, time: resolvedTime)
        if !layout.isFullWallpaper {
            drawOuterDioramaFrame(&c, palette: pal, isCyber: config.theme == .cyberpunk)
        }

        let cg = c.makeCGImage()
        self.cachedKey = key
        self.cachedImage = cg
        return cg
    }

    private func loadCustomBackground(url: URL) -> CGImage? {
        let fm = FileManager.default
        guard fm.fileExists(atPath: url.path) else {
            return nil
        }
        let attrs = try? fm.attributesOfItem(atPath: url.path)
        let size = (attrs?[.size] as? NSNumber)?.uint64Value ?? 0
        let mtime = (attrs?[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
        let inode = (attrs?[.systemFileNumber] as? NSNumber)?.uint64Value ?? 0
        let cacheKey = "\(url.path)|\(size)|\(mtime)|\(inode)"

        if cacheKey == customImageCacheKey, let customCGImageCache {
            return customCGImageCache
        }
        guard let cg = SpriteBank.loadCGImage(at: url) else {
            return nil
        }
        customImageCacheKey = cacheKey
        customCGImageCache = cg
        return cg
    }

    // MARK: - Theme Palettes

    private func buildPalette(for config: RoomConfig, time: RoomResolvedTime) -> RoomPalette {
        var pal: RoomPalette
        switch config.theme {
        case .cozyWood:
            pal = RoomPalette(
                frameBorder: RGBA8(62, 44, 52),
                wallMain: RGBA8(240, 228, 212),
                wallAlt: RGBA8(230, 214, 196),
                trim: RGBA8(152, 108, 82),
                floorMain: RGBA8(184, 134, 96),
                floorPlankLine: RGBA8(150, 104, 72),
                woodMain: RGBA8(160, 108, 76),
                woodDark: RGBA8(116, 74, 52),
                woodLight: RGBA8(196, 148, 110),
                rugMain: RGBA8(122, 152, 182),
                rugAccent: RGBA8(236, 224, 206),
                loungeMain: RGBA8(216, 132, 118),
                loungeAccent: RGBA8(246, 232, 218),
                accentGlow: RGBA8(255, 206, 132)
            )
        case .cafe:
            pal = RoomPalette(
                frameBorder: RGBA8(56, 38, 34),
                wallMain: RGBA8(214, 178, 148),
                wallAlt: RGBA8(182, 116, 92),
                trim: RGBA8(94, 58, 44),
                floorMain: RGBA8(138, 92, 66),
                floorPlankLine: RGBA8(102, 66, 46),
                woodMain: RGBA8(112, 72, 52),
                woodDark: RGBA8(76, 46, 34),
                woodLight: RGBA8(154, 106, 78),
                rugMain: RGBA8(168, 92, 78),
                rugAccent: RGBA8(238, 212, 182),
                loungeMain: RGBA8(122, 78, 60),
                loungeAccent: RGBA8(226, 184, 136),
                accentGlow: RGBA8(255, 192, 112)
            )
        case .cyberpunk:
            pal = RoomPalette(
                frameBorder: RGBA8(38, 212, 248),
                wallMain: RGBA8(26, 28, 46),
                wallAlt: RGBA8(36, 40, 64),
                trim: RGBA8(62, 68, 104),
                floorMain: RGBA8(32, 34, 54),
                floorPlankLine: RGBA8(52, 58, 88),
                woodMain: RGBA8(48, 54, 80),
                woodDark: RGBA8(28, 32, 52),
                woodLight: RGBA8(78, 90, 128),
                rugMain: RGBA8(68, 42, 110),
                rugAccent: RGBA8(0, 230, 255),
                loungeMain: RGBA8(56, 62, 96),
                loungeAccent: RGBA8(255, 74, 164),
                accentGlow: RGBA8(0, 228, 255)
            )
        case .botanical:
            pal = RoomPalette(
                frameBorder: RGBA8(54, 72, 58),
                wallMain: RGBA8(224, 236, 222),
                wallAlt: RGBA8(208, 224, 206),
                trim: RGBA8(134, 110, 82),
                floorMain: RGBA8(194, 156, 114),
                floorPlankLine: RGBA8(162, 124, 86),
                woodMain: RGBA8(158, 122, 84),
                woodDark: RGBA8(118, 88, 58),
                woodLight: RGBA8(198, 164, 122),
                rugMain: RGBA8(116, 164, 126),
                rugAccent: RGBA8(238, 242, 226),
                loungeMain: RGBA8(232, 222, 202),
                loungeAccent: RGBA8(122, 172, 130),
                accentGlow: RGBA8(250, 232, 162)
            )
        case .pastel:
            pal = RoomPalette(
                frameBorder: RGBA8(112, 74, 106),
                wallMain: RGBA8(250, 230, 238),
                wallAlt: RGBA8(242, 216, 230),
                trim: RGBA8(228, 178, 204),
                floorMain: RGBA8(232, 206, 196),
                floorPlankLine: RGBA8(210, 180, 170),
                woodMain: RGBA8(238, 226, 232),
                woodDark: RGBA8(196, 172, 188),
                woodLight: RGBA8(252, 246, 250),
                rugMain: RGBA8(244, 162, 194),
                rugAccent: RGBA8(255, 244, 250),
                loungeMain: RGBA8(192, 176, 236),
                loungeAccent: RGBA8(255, 224, 238),
                accentGlow: RGBA8(255, 196, 228)
            )
        case .washitsu:
            pal = RoomPalette(
                frameBorder: RGBA8(64, 48, 38),
                wallMain: RGBA8(226, 218, 196),
                wallAlt: RGBA8(214, 204, 180),
                trim: RGBA8(118, 84, 58),
                floorMain: RGBA8(168, 182, 124),
                floorPlankLine: RGBA8(84, 112, 78),
                woodMain: RGBA8(128, 86, 58),
                woodDark: RGBA8(88, 56, 38),
                woodLight: RGBA8(166, 118, 82),
                rugMain: RGBA8(178, 92, 84),
                rugAccent: RGBA8(236, 220, 194),
                loungeMain: RGBA8(186, 76, 72),
                loungeAccent: RGBA8(234, 196, 142),
                accentGlow: RGBA8(255, 204, 128)
            )
        case .minimal:
            pal = RoomPalette(
                frameBorder: RGBA8(74, 80, 92),
                wallMain: RGBA8(242, 244, 247),
                wallAlt: RGBA8(232, 235, 240),
                trim: RGBA8(188, 194, 204),
                floorMain: RGBA8(212, 194, 172),
                floorPlankLine: RGBA8(186, 168, 146),
                woodMain: RGBA8(194, 176, 154),
                woodDark: RGBA8(146, 132, 114),
                woodLight: RGBA8(226, 212, 194),
                rugMain: RGBA8(168, 176, 188),
                rugAccent: RGBA8(238, 240, 244),
                loungeMain: RGBA8(130, 140, 156),
                loungeAccent: RGBA8(232, 236, 242),
                accentGlow: RGBA8(245, 226, 180)
            )
        }

        if let custom = config.customColors {
            let wall = RGBA8.fromHex(custom.wallHex) ?? pal.wallMain
            let rug = RGBA8.fromHex(custom.rugHex) ?? pal.rugMain
            let glow = RGBA8.fromHex(custom.accentHex) ?? pal.accentGlow
            pal = RoomPalette(
                frameBorder: pal.frameBorder,
                wallMain: wall,
                wallAlt: custom.wallHex != nil ? wall.darkened(0.06) : pal.wallAlt,
                trim: pal.trim,
                floorMain: RGBA8.fromHex(custom.floorHex) ?? pal.floorMain,
                floorPlankLine: pal.floorPlankLine,
                woodMain: pal.woodMain,
                woodDark: pal.woodDark,
                woodLight: pal.woodLight,
                rugMain: rug,
                rugAccent: pal.rugAccent,
                loungeMain: pal.loungeMain,
                loungeAccent: pal.loungeAccent,
                accentGlow: glow
            )
        }

        return pal
    }

    // MARK: - Walls, Ceiling, Floor

    private func drawWallsAndFloor(
        _ c: inout PixelCanvas,
        layout: RoomViewportLayout,
        inset: Int,
        config: RoomConfig,
        palette pal: RoomPalette,
        time: RoomResolvedTime
    ) {
        let w = layout.gridWidth
        let h = layout.gridHeight
        let floorTop = layout.floorTopY
        let ceilTop = layout.ceilingTopY
        let innerW = w - inset * 2

        let nightDim = (time == .night && config.theme != .cyberpunk) ? 0.14 : (time == .sunset ? 0.05 : 0.0)
        let wallBase = pal.wallMain.darkened(nightDim)
        let wallStripe = pal.wallAlt.darkened(nightDim)

        // Fill upper wall from y=inset down to floorTop
        c.fillRect(inset, inset, innerW, floorTop - inset, wallBase)

        // Subtle ceiling beam at top of full wallpaper room
        if layout.isFullWallpaper {
            c.fillRect(0, 0, w, ceilTop + 2, pal.trim.darkened(0.18 + nightDim))
            c.hline(0, w - 1, ceilTop + 2, pal.trim.lightened(0.14))
        }

        let wainscotHeight = layout.isFullWallpaper ? 34 : 18
        let wainscotTop = floorTop - 3 - wainscotHeight

        switch config.theme {
        case .cafe:
            for by in stride(from: ceilTop + 8, to: wainscotTop - 4, by: 7) {
                let offset = ((by / 7) % 2) * 8
                for bx in stride(from: inset + 8 + offset, to: w - inset - 12, by: 18) {
                    if (bx + by) % 5 == 0 {
                        c.fillRect(bx, by, 10, 4, wallStripe.withAlpha(115))
                    }
                }
            }
            c.fillRect(inset, wainscotTop, innerW, wainscotHeight, pal.woodMain.darkened(0.08))
            c.hline(inset, w - inset - 1, wainscotTop, pal.woodLight)
            for x in stride(from: inset + 12, to: w - inset - 4, by: 14) {
                c.vline(x, wainscotTop + 1, floorTop - 4, pal.woodDark.withAlpha(110))
            }

        case .cyberpunk:
            let step = layout.isFullWallpaper ? 36 : 32
            for x in stride(from: inset + 24, to: w - inset - 8, by: step) {
                c.vline(x, ceilTop + 4, floorTop - 4, pal.wallAlt)
            }
            let neonY = ceilTop + 4
            c.hline(inset + 4, w - inset - 5, neonY, RGBA8(0, 226, 255))
            c.hline(inset + 4, w - inset - 5, neonY + 1, RGBA8(0, 226, 255, 95))
            c.hline(inset + 4, w - inset - 5, floorTop - 4, RGBA8(255, 64, 168, 175))

        case .pastel:
            let stripeStep = layout.isFullWallpaper ? 14 : 10
            for x in stride(from: inset + 6, to: w - inset - 4, by: stripeStep) {
                c.fillRect(x, ceilTop + 2, 5, floorTop - ceilTop - 5, wallStripe)
            }

        case .washitsu:
            let beamY = ceilTop + 8
            c.fillRect(inset, beamY, innerW, 3, pal.trim)
            let pillarCount = layout.isFullWallpaper ? 6 : 4
            for i in 0...pillarCount {
                let px = inset + 2 + ((innerW - 8) * i) / pillarCount
                c.fillRect(px, inset, 3, floorTop - inset - 3, pal.trim)
            }

        default:
            let plankStep = layout.isFullWallpaper ? 22 : 16
            for x in stride(from: inset + 16, to: w - inset - 4, by: plankStep) {
                c.vline(x, ceilTop + 3, floorTop - 4, wallStripe.withAlpha(130))
            }
            if layout.isFullWallpaper {
                c.fillRect(inset, wainscotTop + 8, innerW, wainscotHeight - 8, wallStripe.withAlpha(90))
                c.hline(inset, w - inset - 1, wainscotTop + 8, pal.trim.lightened(0.32))
            }
        }

        // Baseboard trim right above floor
        c.fillRect(inset, floorTop - 3, innerW, 3, pal.trim.darkened(nightDim))
        c.hline(inset, w - inset - 1, floorTop - 3, pal.trim.lightened(0.18))

        // Floor region (floorTop .. floorBottom)
        let floorEnd = layout.isFullWallpaper ? h : (h - 4)
        let floorBase = pal.floorMain.darkened(nightDim * 0.8)
        let floorLine = pal.floorPlankLine.darkened(nightDim * 0.8)
        c.fillRect(inset, floorTop, innerW, floorEnd - floorTop, floorBase)

        if config.theme == .washitsu {
            let matW = layout.isFullWallpaper ? 64 : 46
            let matH = max(16, (floorEnd - floorTop) / 2)
            for tx in stride(from: inset, to: w - inset, by: matW) {
                let cw = min(matW, (w - inset) - tx)
                c.strokeRect(tx, floorTop, cw, matH, floorLine)
                c.strokeRect(tx, floorTop + matH, cw, max(4, floorEnd - (floorTop + matH)), floorLine)
            }
            for y in stride(from: floorTop + 2, to: floorEnd - 1, by: 2) {
                c.hline(inset + 1, w - inset - 2, y, floorBase.lightened(0.06).withAlpha(85))
            }
        } else if config.theme == .cyberpunk {
            let rowStep = layout.isFullWallpaper ? 8 : 6
            for y in stride(from: floorTop + 4, to: floorEnd, by: rowStep) {
                c.hline(inset, w - inset - 1, y, floorLine)
            }
            let colStep = layout.isFullWallpaper ? 24 : 20
            for x in stride(from: inset + 14, to: w - inset, by: colStep) {
                c.vline(x, floorTop, floorEnd - 1, floorLine.withAlpha(140))
            }
        } else {
            let plankH = layout.isFullWallpaper ? 7 : 5
            for (rowIdx, y) in stride(from: floorTop + plankH, to: floorEnd, by: plankH).enumerated() {
                c.hline(inset, w - inset - 1, y, floorLine)
                c.hline(inset, w - inset - 1, y + 1, floorBase.lightened(0.08).withAlpha(90))
                let stagger = (rowIdx % 2) * 23
                for x in stride(from: inset + 20 + stagger, to: w - inset - 4, by: 46) {
                    c.vline(x, y - plankH + 1, y, floorLine)
                }
            }
        }
    }

    private func drawCeilingPendants(
        _ c: inout PixelCanvas,
        layout: RoomViewportLayout,
        config: RoomConfig,
        palette pal: RoomPalette,
        time: RoomResolvedTime
    ) {
        let xs = [Int(Double(layout.gridWidth) * 0.22), Int(Double(layout.gridWidth) * 0.68)]
        let topY = layout.ceilingTopY + 2
        let cordLen = 14

        for lx in xs {
            c.vline(lx, topY, topY + cordLen, pal.woodDark)
            let bulbY = topY + cordLen + 3
            let glowR = (time == .night || time == .sunset || config.lighting == .warm) ? 18 : 10
            for dy in -glowR...glowR {
                for dx in -glowR...glowR {
                    let d2 = dx * dx + dy * dy
                    if d2 <= glowR * glowR {
                        let falloff = 1.0 - sqrt(Double(d2)) / Double(glowR)
                        c.set(lx + dx, bulbY + dy, pal.accentGlow.withAlpha(UInt8(falloff * 42.0)))
                    }
                }
            }

            if config.theme == .washitsu {
                c.fillRect(lx - 5, topY + cordLen, 11, 7, RGBA8(248, 238, 212))
                c.hline(lx - 5, lx + 5, topY + cordLen, pal.woodDark)
                c.hline(lx - 5, lx + 5, topY + cordLen + 6, pal.woodDark)
            } else if config.theme == .cyberpunk {
                c.fillRect(lx - 8, topY + cordLen, 17, 3, RGBA8(0, 232, 255))
            } else {
                c.fillRect(lx - 5, topY + cordLen, 11, 4, pal.woodDark)
                c.hline(lx - 3, lx + 3, topY + cordLen - 1, pal.woodDark)
                c.fillRect(lx - 2, topY + cordLen + 4, 5, 2, RGBA8(255, 244, 196))
            }
        }
    }

    private func drawOuterDioramaFrame(_ c: inout PixelCanvas, palette pal: RoomPalette, isCyber: Bool) {
        let w = c.width
        let h = c.height
        let border = pal.frameBorder
        c.hline(5, w - 6, 3, border)
        c.hline(5, w - 6, h - 5, border)
        c.vline(3, 5, h - 7, border)
        c.vline(w - 4, 5, h - 7, border)
        c.set(4, 4, border)
        c.set(w - 5, 4, border)
        c.set(4, h - 6, border)
        c.set(w - 5, h - 6, border)

        if !isCyber {
            c.hline(5, w - 6, 4, RGBA8(255, 255, 255, 95))
        }
    }

    // MARK: - Panoramic / Standard Window

    private func drawWindow(
        _ c: inout PixelCanvas,
        layout: RoomViewportLayout,
        config: RoomConfig,
        palette pal: RoomPalette,
        time: RoomResolvedTime,
        tick: Int
    ) {
        let isFull = layout.isFullWallpaper
        let ww = isFull ? min(116, max(72, layout.gridWidth / 4)) : 36
        let wallSpan = layout.floorTopY - layout.ceilingTopY
        let wh = isFull ? min(78, max(48, Int(Double(wallSpan) * 0.48))) : 36
        let wx = Int(round(layout.windowSpotX)) - ww / 2
        let wy = isFull ? (layout.ceilingTopY + max(18, (wallSpan - wh) / 2 - 10)) : 15

        let skyColors: (top: RGBA8, mid: RGBA8, bot: RGBA8) = {
            switch time {
            case .morning:
                return (RGBA8(116, 186, 242), RGBA8(182, 222, 250), RGBA8(255, 214, 176))
            case .day:
                return (RGBA8(74, 166, 244), RGBA8(126, 202, 252), RGBA8(198, 236, 255))
            case .sunset:
                return (RGBA8(82, 58, 128), RGBA8(198, 96, 122), RGBA8(252, 168, 98))
            case .night:
                return (RGBA8(16, 20, 46), RGBA8(26, 34, 72), RGBA8(44, 52, 98))
            }
        }()

        for dy in 0..<wh {
            let ratio = Double(dy) / Double(max(1, wh - 1))
            let rowColor = ratio < 0.5
                ? skyColors.top.tinted(toward: skyColors.mid, strength: ratio * 2.0)
                : skyColors.mid.tinted(toward: skyColors.bot, strength: (ratio - 0.5) * 2.0)
            c.hline(wx + 2, wx + ww - 3, wy + dy, rowColor)
        }

        let horizonH = isFull ? 9 : 5
        switch time {
        case .morning, .day:
            let sunR = isFull ? 6 : 4
            let sunX = time == .morning ? (wx + ww - ww / 4) : (wx + ww / 4)
            let sunY = time == .morning ? (wy + wh - horizonH - 10) : (wy + wh / 4)
            c.fillCircle(cx: sunX, cy: sunY, radius: sunR, RGBA8(255, 244, 164))

            let cloudSpan = max(10, ww - 22)
            let c1x = wx + 5 + ((tick) % cloudSpan)
            c.fillRect(c1x, wy + wh / 3, isFull ? 15 : 9, 3, RGBA8(255, 255, 255, 225))
            c.fillRect(c1x + 3, wy + wh / 3 - 2, isFull ? 9 : 5, 2, RGBA8(255, 255, 255, 225))
            if isFull {
                let c2x = wx + 8 + ((tick + cloudSpan / 2) % cloudSpan)
                c.fillRect(c2x, wy + wh / 2, 12, 3, RGBA8(255, 255, 255, 200))
            }
            c.fillRect(wx + 2, wy + wh - 2 - horizonH, ww - 4, horizonH, RGBA8(96, 168, 120))

        case .sunset:
            c.fillCircle(cx: wx + ww / 2, cy: wy + wh - horizonH - 4, radius: isFull ? 8 : 5, RGBA8(255, 212, 118))
            c.fillRect(wx + 2, wy + wh - 2 - horizonH, ww - 4, horizonH, RGBA8(58, 42, 76))
            if tick % 2 == 0 {
                c.set(wx + ww / 4, wy + 8, RGBA8(255, 250, 210))
            }

        case .night:
            let moonR = isFull ? 5 : 3
            let mx = wx + ww - (isFull ? 18 : 10)
            let my = wy + (isFull ? 14 : 10)
            c.fillCircle(cx: mx, cy: my, radius: moonR, RGBA8(255, 246, 184))
            c.fillCircle(cx: mx - 2, cy: my - 1, radius: moonR - 1, skyColors.top)

            let starCount = isFull ? 12 : 4
            for i in 0..<starCount {
                let sx = wx + 6 + ((i * 19) % max(8, ww - 14))
                let sy = wy + 6 + ((i * 11) % max(8, wh / 2))
                let bright = ((tick + i) % 3 == 0) ? UInt8(255) : UInt8(145)
                c.set(sx, sy, RGBA8(255, 255, 240, bright))
            }

            if config.theme == .cyberpunk {
                var tx = wx + 4
                var idx = 0
                while tx < wx + ww - 8 {
                    let tw = isFull ? (9 + (idx % 3) * 3) : 6
                    let th = (isFull ? 20 : 12) + ((idx * 7) % (isFull ? 18 : 7))
                    c.fillRect(tx, wy + wh - 2 - th, tw, th, RGBA8(16, 18, 34))
                    let winCol = (idx + tick) % 2 == 0 ? RGBA8(0, 230, 255) : RGBA8(255, 72, 174)
                    for wyOff in stride(from: 3, to: th - 2, by: 5) {
                        c.set(tx + 2, wy + wh - 2 - th + wyOff, winCol)
                        if tw >= 8 {
                            c.set(tx + 5, wy + wh - 2 - th + wyOff + 1, RGBA8(255, 214, 90))
                        }
                    }
                    tx += tw + 2
                    idx += 1
                }
            } else {
                c.fillRect(wx + 2, wy + wh - 2 - horizonH, ww - 4, horizonH, RGBA8(22, 28, 54))
            }
        }

        // Weather particles
        let particleCount = isFull ? 26 : 10
        if config.weather == .rain {
            for i in 0..<particleCount {
                let rx = wx + 4 + ((i * 11 + tick * 3) % max(6, ww - 8))
                let ry = wy + 4 + ((i * 7 + tick * 5) % max(6, wh - 9))
                c.set(rx, ry, RGBA8(170, 224, 255, 215))
                c.set(rx - 1, ry + 1, RGBA8(170, 224, 255, 170))
            }
        } else if config.weather == .snow {
            for i in 0..<particleCount {
                let sx = wx + 4 + ((i * 13 + (tick % 2)) % max(6, ww - 8))
                let sy = wy + 4 + ((i * 9 + tick * 2) % max(6, wh - 8))
                c.set(sx, sy, RGBA8(255, 255, 255, 235))
            }
        }

        // Window frame & mullions
        let frameCol = config.theme == .washitsu ? pal.trim : pal.woodLight
        let frameDark = pal.woodDark
        c.strokeRect(wx, wy, ww, wh, frameDark)
        c.strokeRect(wx + 1, wy + 1, ww - 2, wh - 2, frameCol)

        if isFull {
            c.vline(wx + ww / 3, wy + 2, wy + wh - 3, frameCol)
            c.vline(wx + (ww * 2) / 3, wy + 2, wy + wh - 3, frameCol)
            c.hline(wx + 2, wx + ww - 3, wy + wh / 2, frameCol)
        } else {
            c.vline(wx + ww / 2, wy + 2, wy + wh - 3, frameCol)
            c.hline(wx + 2, wx + ww - 3, wy + wh / 2, frameCol)
        }

        if config.theme == .washitsu {
            let cols = isFull ? 6 : 4
            for k in 1..<cols {
                c.vline(wx + (ww * k) / cols, wy + 2, wy + wh - 3, frameCol)
            }
        } else {
            let cw = isFull ? 8 : 5
            let curtainCol = pal.loungeMain.lightened(0.15)
            let curtainShade = curtainCol.darkened(0.18)
            c.fillRect(wx - cw + 2, wy, cw, wh + 4, curtainCol)
            c.vline(wx - cw / 2 + 2, wy + 1, wy + wh + 3, curtainShade)
            c.fillRect(wx + ww - 2, wy, cw, wh + 4, curtainCol)
            c.vline(wx + ww + cw / 2 - 2, wy + 1, wy + wh + 3, curtainShade)
        }

        // Sill & tiny sill flower pot in full wallpaper mode
        c.fillRect(wx - 4, wy + wh, ww + 8, 3, frameCol)
        c.hline(wx - 4, wx + ww + 3, wy + wh + 2, frameDark)
        if isFull {
            c.fillRect(wx + 12, wy + wh - 4, 4, 4, RGBA8(204, 118, 86))
            c.fillRect(wx + 12, wy + wh - 7, 4, 3, RGBA8(94, 184, 112))
        }

        // Floor sunbeam
        if (time == .morning || time == .day) && config.weather == .clear {
            let beamRows = isFull ? 28 : 18
            let beamW = isFull ? (ww - 12) : 22
            for dy in 0..<beamRows {
                let sy = layout.floorTopY + dy
                let sx = wx + 8 + dy / 2
                c.hline(sx, sx + beamW, sy, RGBA8(255, 248, 210, UInt8(max(6, 32 - dy))))
            }
        }
    }

    // MARK: - Wall Decor & Shelves

    private func drawDecorativeWallShelves(
        _ c: inout PixelCanvas,
        layout: RoomViewportLayout,
        config: RoomConfig,
        palette pal: RoomPalette
    ) {
        let sy = layout.ceilingTopY + 46
        let sx = Int(round(layout.deskSpotX)) - 14
        let sw = 32

        c.fillRect(sx, sy, sw, 2, pal.woodLight)
        c.hline(sx, sx + sw - 1, sy + 2, pal.woodDark)
        // Little books & trailing plant on wall shelf
        c.fillRect(sx + 4, sy - 7, 3, 7, RGBA8(92, 162, 224))
        c.fillRect(sx + 8, sy - 6, 2, 6, RGBA8(232, 112, 116))
        c.fillRect(sx + 11, sy - 8, 3, 8, RGBA8(238, 198, 96))
        c.fillRect(sx + 22, sy - 4, 5, 4, RGBA8(226, 218, 208))
        c.fillCircle(cx: sx + 24, cy: sy - 6, radius: 3, RGBA8(86, 178, 108))
    }

    private func drawWallClock(_ c: inout PixelCanvas, cx: Int, cy: Int, big: Bool, palette pal: RoomPalette, date: Date) {
        let r = big ? 7 : 5
        c.fillCircle(cx: cx, cy: cy, radius: r, pal.woodDark)
        c.fillCircle(cx: cx, cy: cy, radius: r - 1, RGBA8(250, 248, 244))
        c.set(cx, cy, RGBA8(50, 50, 64))
        let hour = Calendar.current.component(.hour, from: date) % 12
        let dx = (hour >= 1 && hour <= 5) ? 2 : ((hour >= 7 && hour <= 11) ? -2 : 0)
        let dy = (hour >= 10 || hour <= 2) ? -2 : 2
        c.set(cx + dx, cy + dy, RGBA8(50, 50, 64))
        c.set(cx + dx, cy, RGBA8(210, 82, 92))
    }

    private func drawWallArt(
        _ c: inout PixelCanvas,
        x ax: Int,
        y ay: Int,
        big: Bool,
        config: RoomConfig,
        palette pal: RoomPalette,
        tick: Int
    ) {
        let aw = big ? 28 : 18
        let ah = big ? 20 : 14

        if config.theme == .cyberpunk {
            c.fillRect(ax, ay, aw, ah, RGBA8(20, 22, 38))
            let neon = (tick % 4 == 0) ? RGBA8(255, 90, 190) : RGBA8(0, 232, 255)
            c.strokeRect(ax, ay, aw, ah, neon)
            c.hline(ax + 4, ax + aw / 2, ay + 6, RGBA8(255, 82, 178))
            c.hline(ax + 6, ax + aw - 5, ay + ah - 6, RGBA8(0, 232, 255))
        } else if config.theme == .cafe {
            c.fillRect(ax, ay, aw, ah, RGBA8(44, 58, 52))
            c.strokeRect(ax, ay, aw, ah, pal.woodLight)
            c.hline(ax + 4, ax + aw - 7, ay + 5, RGBA8(244, 238, 214))
            c.hline(ax + 4, ax + aw - 5, ay + 9, RGBA8(236, 192, 128))
            c.hline(ax + 4, ax + aw / 2, ay + 13, RGBA8(244, 238, 214))
        } else if config.theme == .washitsu {
            let kw = big ? 16 : 12
            let kh = big ? 28 : 20
            c.fillRect(ax + 3, ay - 1, kw, kh, RGBA8(242, 236, 222))
            c.hline(ax + 2, ax + kw + 3, ay - 1, pal.woodDark)
            c.hline(ax + 2, ax + kw + 3, ay + kh - 1, pal.woodDark)
            c.fillCircle(cx: ax + 3 + kw / 2, cy: ay + kh / 3, radius: big ? 3 : 2, RGBA8(208, 78, 78))
            c.hline(ax + 6, ax + kw, ay + (kh * 2) / 3, RGBA8(76, 92, 84))
        } else {
            c.fillRect(ax, ay, aw, ah, RGBA8(248, 244, 238))
            c.strokeRect(ax, ay, aw, ah, pal.woodMain)
            let skyH = (ah - 4) / 2 + 1
            c.fillRect(ax + 2, ay + 2, aw - 4, skyH, RGBA8(146, 198, 234))
            c.fillRect(ax + 2, ay + 2 + skyH, aw - 4, ah - 4 - skyH, RGBA8(122, 182, 136))
            c.fillCircle(cx: ax + aw - 6, cy: ay + 5, radius: big ? 2 : 1, RGBA8(255, 216, 112))
        }
    }

    // MARK: - Furniture Pieces

    private func drawBookshelf(
        _ c: inout PixelCanvas,
        layout: RoomViewportLayout,
        config: RoomConfig,
        palette pal: RoomPalette,
        tick: Int
    ) {
        let isFull = layout.isFullWallpaper
        let bw = isFull ? 38 : 26
        let bh = isFull ? 66 : 50
        let bx = Int(round(layout.bookshelfSpotX)) - bw / 2 - (isFull ? 4 : 7)
        let by = layout.floorTopY + 2 - bh

        c.fillRect(bx, by, bw, bh, pal.woodDark)
        c.strokeRect(bx, by, bw, bh, pal.frameBorder)
        c.fillRect(bx + 2, by + 2, bw - 4, bh - 4, pal.woodMain.darkened(0.22))

        let rows = isFull ? 4 : 3
        let stepY = (bh - 5) / rows
        var shelfYs: [Int] = []
        for r in 1...rows {
            let sy = by + r * stepY
            shelfYs.append(sy)
            c.fillRect(bx + 1, sy, bw - 2, 2, pal.woodLight)
        }

        let bookColors: [RGBA8] = [
            RGBA8(224, 92, 98),
            RGBA8(86, 158, 222),
            RGBA8(102, 188, 132),
            RGBA8(236, 192, 88),
            RGBA8(178, 126, 214),
            RGBA8(240, 236, 228)
        ]

        for (rowIdx, baseY) in shelfYs.enumerated() {
            var x = bx + 3
            var bIdx = rowIdx * 2
            while x < bx + bw - 5 {
                let bookW = (bIdx % 3 == 0) ? 3 : 2
                let bookH = (isFull ? 10 : 8) + ((bIdx * 3 + rowIdx) % 4)
                let col = bookColors[bIdx % bookColors.count]
                c.fillRect(x, baseY - bookH, bookW, bookH, col)
                c.hline(x, x + bookW - 1, baseY - bookH + 1, col.lightened(0.28))
                x += bookW + 1
                bIdx += 1
            }
        }

        if config.theme == .cyberpunk {
            c.fillRect(bx + 6, by - 5, 18, 5, pal.woodDark)
            let led = (tick % 2 == 0) ? RGBA8(0, 240, 255) : RGBA8(255, 72, 174)
            c.set(bx + 9, by - 3, led)
            c.set(bx + 14, by - 3, RGBA8(80, 250, 160))
        } else {
            c.fillRect(bx + bw - 10, by - 5, 5, 5, RGBA8(232, 186, 112))
            c.hline(bx + bw - 9, bx + bw - 7, by - 6, RGBA8(120, 186, 130))
        }
    }

    private func drawAquarium(_ c: inout PixelCanvas, x: Int, y: Int, big: Bool, palette pal: RoomPalette, tick: Int) {
        let aw = big ? 24 : 16
        let ah = big ? 15 : 11
        let standH = big ? 14 : 10

        c.fillRect(x, y + ah, aw, standH, pal.woodMain)
        c.strokeRect(x, y + ah, aw, standH, pal.woodDark)

        c.fillRect(x, y, aw, ah, RGBA8(42, 158, 214))
        c.fillRect(x + 1, y + 1, aw - 2, 3, RGBA8(102, 214, 248))
        c.fillRect(x + 1, y + ah - 2, aw - 2, 2, RGBA8(216, 196, 146))
        c.vline(x + 3, y + 5, y + ah - 3, RGBA8(68, 192, 118))
        c.vline(x + aw - 4, y + 6, y + ah - 3, RGBA8(68, 192, 118))

        let fishX = x + 4 + (tick % max(4, aw - 10))
        c.fillRect(fishX, y + 5, 3, 2, RGBA8(255, 142, 68))
        if big {
            let fish2X = x + aw - 8 - (tick % 8)
            c.fillRect(fish2X, y + 9, 3, 2, RGBA8(255, 224, 92))
        }
        let bubbleY = y + ah - 3 - (tick % max(4, ah - 5))
        c.set(x + aw / 2 + 2, bubbleY, RGBA8(230, 250, 255))
        c.strokeRect(x, y, aw, ah, RGBA8(40, 56, 78))
    }

    private func drawRug(_ c: inout PixelCanvas, layout: RoomViewportLayout, footY: Int, palette pal: RoomPalette) {
        let isFull = layout.isFullWallpaper
        let rw = isFull ? 112 : 66
        let rh = isFull ? 20 : 14
        let center = Int(round((layout.windowSpotX + layout.loungeSpotX) * 0.5)) - (isFull ? 8 : 11)
        let rx = center - rw / 2
        let ry = footY - rh / 2 - 2

        c.fillRect(rx, ry, rw, rh, pal.rugMain)
        c.strokeRect(rx + 2, ry + 2, rw - 4, rh - 4, pal.rugAccent)
        for fy in stride(from: ry + 1, to: ry + rh - 1, by: 2) {
            c.hline(rx - 2, rx - 1, fy, pal.rugAccent)
            c.hline(rx + rw, rx + rw + 1, fy, pal.rugAccent)
        }
        let cx = rx + rw / 2
        let cy = ry + rh / 2
        c.hline(cx - 4, cx + 4, cy, pal.rugAccent)
        c.hline(cx - 2, cx + 2, cy - 1, pal.rugAccent)
        c.hline(cx - 2, cx + 2, cy + 1, pal.rugAccent)
    }

    private func drawLounge(
        _ c: inout PixelCanvas,
        layout: RoomViewportLayout,
        type: RoomLoungeType,
        config: RoomConfig,
        palette pal: RoomPalette
    ) {
        let isFull = layout.isFullWallpaper
        let floorBaseY = layout.floorTopY + (isFull ? 8 : 4)
        let centerX = Int(round(layout.loungeSpotX))

        switch type {
        case .sofa:
            let sw = isFull ? 52 : 36
            let sh = isFull ? 25 : 21
            let sx = centerX - sw / 2
            let sy = floorBaseY - sh

            c.fillRect(sx + 2, sy, sw - 4, sh / 2 + 2, pal.loungeMain)
            c.hline(sx + 3, sx + sw - 4, sy + 1, pal.loungeMain.lightened(0.2))
            c.fillRect(sx, sy + 8, 5, sh - 10, pal.loungeMain.darkened(0.12))
            c.fillRect(sx + sw - 5, sy + 8, 5, sh - 10, pal.loungeMain.darkened(0.12))
            c.fillRect(sx + 4, sy + sh / 2, sw - 8, sh / 2 - 2, pal.loungeMain.lightened(0.08))
            c.strokeRect(sx + 1, sy, sw - 2, sh - 2, pal.frameBorder)

            c.fillRect(sx + 7, sy + 6, 7, 6, pal.loungeAccent)
            c.fillRect(sx + sw - 14, sy + 6, 7, 6, pal.loungeAccent)
            c.fillRect(sx + 3, sy + sh - 2, 2, 3, pal.woodDark)
            c.fillRect(sx + sw - 5, sy + sh - 2, 2, 3, pal.woodDark)

        case .bed:
            let bw = isFull ? 54 : 38
            let bh = isFull ? 27 : 23
            let bx = centerX - bw / 2
            let by = floorBaseY - bh

            c.fillRect(bx, by, 7, bh, pal.woodMain)
            c.strokeRect(bx, by, 7, bh, pal.woodDark)
            c.fillRect(bx + 7, by + 9, bw - 9, bh - 12, RGBA8(248, 246, 250))
            c.fillRect(bx + 16, by + 9, bw - 18, bh - 12, pal.loungeMain)
            c.fillRect(bx + 16, by + 9, 5, bh - 12, pal.loungeAccent)
            c.fillRect(bx + 8, by + 6, 9, 4, pal.loungeAccent)
            c.fillRect(bx + 5, by + bh - 6, bw - 5, 4, pal.woodMain)
            c.fillRect(bx + bw - 3, by + 11, 3, bh - 12, pal.woodDark)

        case .kotatsu:
            let kw = isFull ? 48 : 36
            let kh = isFull ? 20 : 16
            let kx = centerX - kw / 2
            let ky = floorBaseY + 4 - kh

            if isFull {
                c.fillRect(kx - 7, ky + kh - 5, 8, 4, pal.rugMain)
                c.fillRect(kx + kw - 1, ky + kh - 5, 8, 4, pal.rugMain)
            }
            c.fillRect(kx, ky + 3, kw, kh - 3, pal.loungeMain)
            c.fillRect(kx + 2, ky + 5, kw - 4, kh - 5, pal.loungeMain.lightened(0.1))
            c.fillRect(kx + 3, ky, kw - 6, 5, pal.woodMain)
            c.strokeRect(kx + 3, ky, kw - 6, 5, pal.woodDark)
            c.fillRect(kx + kw / 2 - 4, ky - 2, 6, 2, pal.woodLight)
            c.set(kx + kw / 2 - 3, ky - 3, RGBA8(255, 158, 44))
            c.set(kx + kw / 2 - 1, ky - 3, RGBA8(255, 158, 44))
            c.fillRect(kx + kw / 2 + 6, ky - 2, 2, 2, RGBA8(216, 232, 214))

        case .none:
            break
        }
    }

    private func drawFloorLamp(
        _ c: inout PixelCanvas,
        layout: RoomViewportLayout,
        config: RoomConfig,
        palette pal: RoomPalette,
        time: RoomResolvedTime
    ) {
        let isFull = layout.isFullWallpaper
        let lx = Int(round((layout.loungeSpotX + layout.deskSpotX) * 0.5)) + (isFull ? 2 : 4)
        let poleH = isFull ? 44 : 35
        let baseY = layout.floorTopY + (isFull ? 6 : 3)
        let ly = baseY - poleH

        let glowRadius = (time == .night || time == .sunset || config.lighting == .warm || config.lighting == .neon)
            ? (isFull ? 20 : 14)
            : (isFull ? 11 : 8)
        for dy in -glowRadius...glowRadius {
            for dx in -glowRadius...glowRadius {
                let d2 = dx * dx + dy * dy
                if d2 <= glowRadius * glowRadius {
                    let falloff = 1.0 - sqrt(Double(d2)) / Double(glowRadius)
                    let a = UInt8(min(72.0, falloff * 56.0))
                    c.set(lx + 3 + dx, ly + 4 + dy, pal.accentGlow.withAlpha(a))
                }
            }
        }
        c.vline(lx + 3, ly + 7, baseY, pal.woodDark)
        c.hline(lx, lx + 6, baseY, pal.woodDark)
        let shadeCol = config.theme == .cyberpunk ? RGBA8(0, 226, 255) : RGBA8(255, 234, 184)
        c.fillRect(lx, ly + 2, 7, 5, shadeCol)
        c.hline(lx + 1, lx + 5, ly + 1, shadeCol.darkened(0.15))
    }

    private func drawDeskWorkstation(
        _ c: inout PixelCanvas,
        layout: RoomViewportLayout,
        config: RoomConfig,
        palette pal: RoomPalette,
        isWorkingActive: Bool,
        tick: Int
    ) {
        let isFull = layout.isFullWallpaper
        let dw = isFull ? 50 : 34
        let legH = isFull ? 22 : 18
        let dx = Int(round(layout.deskSpotX)) - dw / 2 + (isFull ? 4 : 9)
        let dy = layout.floorTopY + (isFull ? 8 : 4) - legH - 4

        c.fillRect(dx, dy, dw, 4, pal.woodLight)
        c.strokeRect(dx, dy, dw, 4, pal.woodDark)
        c.fillRect(dx + 2, dy + 4, 3, legH, pal.woodDark)
        let drawerW = isFull ? 11 : 7
        c.fillRect(dx + dw - drawerW - 2, dy + 4, drawerW, legH, pal.woodMain)
        c.strokeRect(dx + dw - drawerW - 2, dy + 4, drawerW, legH, pal.woodDark)
        c.hline(dx + dw - drawerW, dx + dw - 5, dy + 9, pal.woodLight)
        c.hline(dx + dw - drawerW, dx + dw - 5, dy + 15, pal.woodLight)

        if config.furniture.dualMonitor {
            let mw = isFull ? 19 : 14
            let mh = isFull ? 13 : 10
            drawMonitor(&c, x: dx + 3, y: dy - mh - 3, w: mw, h: mh, active: isWorkingActive, cyber: config.theme == .cyberpunk, tick: tick)
            drawMonitor(&c, x: dx + 5 + mw, y: dy - mh - 3, w: mw, h: mh, active: isWorkingActive, cyber: config.theme == .cyberpunk, tick: tick + 2)
        } else {
            let mw = isFull ? 24 : 18
            let mh = isFull ? 14 : 11
            drawMonitor(&c, x: dx + (dw - mw) / 2 - 2, y: dy - mh - 3, w: mw, h: mh, active: isWorkingActive, cyber: config.theme == .cyberpunk, tick: tick)
        }

        if config.furniture.hasCoffeeCorner {
            let mx = dx + dw - 6
            let my = dy - 4
            c.fillRect(mx, my, 3, 4, RGBA8(232, 96, 102))
            c.set(mx + 3, my + 1, RGBA8(232, 96, 102))
            let steamOffset = (tick % 2)
            c.set(mx + 1, my - 2 - steamOffset, RGBA8(255, 255, 255, 165))
            c.set(mx + 2, my - 4 - steamOffset, RGBA8(255, 255, 255, 110))
        }
    }

    private func drawMonitor(
        _ c: inout PixelCanvas,
        x: Int,
        y: Int,
        w: Int,
        h: Int,
        active: Bool,
        cyber: Bool,
        tick: Int
    ) {
        let bezel = RGBA8(38, 42, 58)
        c.fillRect(x, y, w, h, bezel)
        let screenBg = active
            ? (cyber ? RGBA8(16, 28, 48) : RGBA8(24, 38, 62))
            : RGBA8(42, 54, 82)
        c.fillRect(x + 1, y + 1, w - 2, h - 2, screenBg)

        if active {
            let c1 = RGBA8(84, 228, 255)
            let c2 = RGBA8(120, 242, 168)
            let c3 = RGBA8(255, 138, 196)
            let shift = tick % 3
            c.hline(x + 2, x + min(w - 3, 9 + shift), y + 3, c1)
            c.hline(x + 2, x + min(w - 3, 13 - shift), y + 5, c2)
            c.hline(x + 2, x + min(w - 3, 8 + shift), y + 7, c3)
            if h >= 13 {
                c.hline(x + 2, x + min(w - 3, 12 + shift), y + 9, c1)
            }
        } else {
            c.set(x + w / 2, y + h / 2, RGBA8(130, 180, 240, 180))
        }
        c.fillRect(x + w / 2 - 1, y + h, 2, 3, bezel)
        c.hline(x + w / 2 - 3, x + w / 2 + 2, y + h + 2, bezel)
    }

    // MARK: - Plants & Cat

    private func drawPottedPlant(_ c: inout PixelCanvas, x: Int, y: Int, tall: Bool, big: Bool, cyber: Bool) {
        let potCol = cyber ? RGBA8(72, 82, 112) : RGBA8(196, 114, 82)
        let potDark = potCol.darkened(0.24)
        let leafMain = RGBA8(78, 168, 102)
        let leafLight = RGBA8(122, 208, 134)
        let leafDark = RGBA8(48, 118, 72)

        let scaleAdd = big ? 4 : 0
        let potY = (tall ? y + 12 : y + 8) + scaleAdd
        let potW = big ? 9 : 7
        let potH = big ? 8 : 6
        c.fillRect(x + 2, potY, potW, potH, potCol)
        c.hline(x + 1, x + 2 + potW, potY, potCol.lightened(0.15))
        c.vline(x + 1 + potW, potY + 1, potY + potH - 1, potDark)

        let r = big ? 4 : 3
        let stemX = x + 2 + potW / 2
        if tall {
            c.vline(stemX, y + 4, potY - 1, leafDark)
            c.fillCircle(cx: stemX - 3, cy: y + 6, radius: r, leafMain)
            c.fillCircle(cx: stemX + 3, cy: y + 5, radius: r, leafMain)
            c.fillCircle(cx: stemX, cy: y + 2, radius: r, leafLight)
        } else {
            c.fillCircle(cx: stemX, cy: y + 5, radius: r, leafMain)
            c.fillCircle(cx: stemX - 1, cy: y + 3, radius: r - 1, leafLight)
        }
    }

    private func drawHangingVines(_ c: inout PixelCanvas, x: Int, y: Int) {
        let leaf = RGBA8(84, 176, 108)
        let light = RGBA8(130, 214, 142)
        for i in 0..<4 {
            let vx = x + i * 3
            let len = 10 + (i % 2) * 6
            for dy in 0..<len {
                c.set(vx + (dy % 2), y + dy, dy % 3 == 0 ? light : leaf)
            }
        }
    }

    private func drawHangingGarland(_ c: inout PixelCanvas, minX: Int, maxX: Int, topY: Int) {
        let leaf = RGBA8(86, 180, 110)
        for x in stride(from: minX, to: maxX, by: 4) {
            let sag = Int(sin(Double(x) * 0.12) * 2.5 + 2.5)
            c.fillRect(x, topY + sag, 2, 2, leaf)
        }
    }

    private func drawPixelCat(_ c: inout PixelCanvas, x: Int, y: Int, config: RoomConfig, tick: Int) {
        let isDarkCat = (config.theme == .cyberpunk || config.theme == .cafe)
        let body = isDarkCat ? RGBA8(46, 44, 58) : RGBA8(244, 236, 224)
        let spot = isDarkCat ? RGBA8(74, 70, 92) : RGBA8(222, 144, 86)
        let outline = RGBA8(38, 28, 42)
        let eye = isDarkCat ? RGBA8(255, 220, 84) : RGBA8(64, 148, 196)

        c.fillRect(x + 2, y + 3, 8, 5, body)
        c.strokeRect(x + 1, y + 2, 10, 6, outline)
        c.fillRect(x + 5, y + 3, 3, 2, spot)

        c.fillRect(x, y, 6, 5, body)
        c.set(x, y - 1, outline)
        c.set(x + 5, y - 1, outline)
        c.set(x + 1, y, spot)
        if tick % 4 != 3 {
            c.set(x + 1, y + 2, eye)
            c.set(x + 4, y + 2, eye)
        }

        let tailUp = (tick / 2) % 2 == 0
        c.set(x + 11, y + 4, outline)
        c.set(x + 12, tailUp ? y + 2 : y + 4, outline)
        c.set(x + 12, tailUp ? y + 3 : y + 5, body)
    }

    private func applyAmbientLighting(
        _ c: inout PixelCanvas,
        inset: Int,
        layout: RoomViewportLayout,
        config: RoomConfig,
        time: RoomResolvedTime
    ) {
        let w = layout.gridWidth - inset * 2
        let h = layout.isFullWallpaper ? layout.gridHeight : (layout.gridHeight - 9)
        switch config.lighting {
        case .warm:
            c.fillRect(inset, inset, w, h, RGBA8(255, 196, 126, time == .night ? 22 : 12))
        case .neon:
            c.fillRect(inset, inset, w / 2, h, RGBA8(0, 220, 255, 18))
            c.fillRect(inset + w / 2, inset, w - w / 2, h, RGBA8(255, 64, 180, 18))
        case .dim:
            c.fillRect(inset, inset, w, h, RGBA8(20, 24, 46, 36))
        case .natural:
            if time == .night {
                c.fillRect(inset, inset, w, h, RGBA8(22, 28, 58, 30))
            }
        }
    }
}
