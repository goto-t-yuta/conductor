import AppKit
import Foundation

@MainActor
public final class AppDelegate: NSObject, NSApplicationDelegate {
    private var controller: PetController?

    public func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)

        let args = CommandLine.arguments
        let captureOutputDir: URL? = {
            if let idx = args.firstIndex(of: "--capture-screenshots"), idx + 1 < args.count {
                return URL(fileURLWithPath: args[idx + 1], isDirectory: true)
            }
            return nil
        }()
        let captureVideoURL: URL? = {
            if let idx = args.firstIndex(of: "--capture-demo-video"), idx + 1 < args.count {
                return URL(fileURLWithPath: args[idx + 1], isDirectory: false)
            }
            return nil
        }()
        let capturePickupVideoURL: URL? = {
            if let idx = args.firstIndex(of: "--capture-pickup-demo-video"), idx + 1 < args.count {
                return URL(fileURLWithPath: args[idx + 1], isDirectory: false)
            }
            return nil
        }()

        let petController = PetController()
        self.controller = petController
        petController.start(
            setupMenuBar: captureOutputDir == nil && captureVideoURL == nil && capturePickupVideoURL == nil
        )

        if let outputDir = captureOutputDir {
            do {
                try LiveScreenshotExporter.captureAll(controller: petController, outputDirectory: outputDir)
                print("Captured live UI screenshots to \(outputDir.path)")
                petController.stop()
                exit(0)
            } catch {
                fputs("Screenshot capture failed: \(error)\n", stderr)
                petController.stop()
                exit(1)
            }
        }

        if let videoURL = captureVideoURL {
            do {
                try LiveDemoVideoExporter.captureDemoVideo(controller: petController, outputURL: videoURL)
                print("Captured live UI demo video to \(videoURL.path)")
                petController.stop()
                exit(0)
            } catch {
                fputs("Demo video capture failed: \(error)\n", stderr)
                petController.stop()
                exit(1)
            }
        }

        if let pickupVideoURL = capturePickupVideoURL {
            do {
                try LiveDemoVideoExporter.capturePinchDragDropDemoVideo(
                    controller: petController,
                    outputURL: pickupVideoURL
                )
                print("Captured live pickup/drag/drop demo video to \(pickupVideoURL.path)")
                petController.stop()
                exit(0)
            } catch {
                fputs("Pickup demo video capture failed: \(error)\n", stderr)
                petController.stop()
                exit(1)
            }
        }

        if args.contains("--open-popover") {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak petController] in
                petController?.openSummaryPopover()
            }
        }
    }

    public func applicationWillTerminate(_ notification: Notification) {
        controller?.stop()
    }
}
