import AppKit
import ConductorPetCore
import CoreGraphics
import Foundation

@MainActor
public final class DesktopVisibilityMonitor {
    private let ownPID: pid_t

    public init(ownPID: pid_t = ProcessInfo.processInfo.processIdentifier) {
        self.ownPID = ownPID
    }

    public func measureCurrentOcclusion(overlayWindow: NSWindow?) -> DesktopOcclusionMetrics {
        // Fast O(1) kernel occlusion short-circuit: if WindowServer reports our desktop window is 100% occluded
        // (e.g. user is on a dedicated Fullscreen app Space or fully covered), skip window list enumeration altogether.
        if let win = overlayWindow, win.isVisible, !win.occlusionState.contains(.visible) {
            return DesktopOcclusionMetrics(
                screenCoverageRatio: 1.0,
                roomCoverageRatio: 1.0,
                hasFullscreenWindow: true
            )
        }

        let targetScreen = overlayWindow?.screen ?? NSScreen.main ?? NSScreen.screens.first
        guard let screen = targetScreen else {
            return .clear
        }

        let primaryHeight = NSScreen.screens.first?.frame.height ?? screen.frame.height
        let fullScreenFrame = screen.frame
        let visibleFrame = screen.visibleFrame
        let roomFrame = overlayWindow?.frame ?? .zero

        guard let rawList = CGWindowListCopyWindowInfo(
            [.optionOnScreenOnly, .excludeDesktopElements],
            kCGNullWindowID
        ) as? [[String: Any]] else {
            return .clear
        }

        var occludingRects: [CGRect] = []
        for entry in rawList {
            guard let ownerPID = entry[kCGWindowOwnerPID as String] as? pid_t,
                  ownerPID != ownPID else {
                continue
            }

            let layer = entry[kCGWindowLayer as String] as? Int ?? -1
            guard layer == 0 else {
                continue
            }

            let alpha = entry[kCGWindowAlpha as String] as? Double ?? 1.0
            guard alpha > 0.08 else {
                continue
            }

            guard let boundsDict = entry[kCGWindowBounds as String] as? NSDictionary else {
                continue
            }
            var quartzRect = CGRect.zero
            guard CGRectMakeWithDictionaryRepresentation(boundsDict, &quartzRect) else {
                continue
            }
            guard quartzRect.width >= 60.0, quartzRect.height >= 60.0 else {
                continue
            }

            let appKitY = primaryHeight - quartzRect.origin.y - quartzRect.height
            let appKitRect = CGRect(
                x: quartzRect.origin.x,
                y: appKitY,
                width: quartzRect.width,
                height: quartzRect.height
            )

            if appKitRect.intersects(fullScreenFrame) {
                occludingRects.append(appKitRect)
            }
        }

        return MenuBarEvacuationEvaluator.computeOcclusionMetrics(
            windowRects: occludingRects,
            screenVisibleFrame: visibleFrame,
            fullScreenFrame: fullScreenFrame,
            roomFrame: roomFrame
        )
    }
}
