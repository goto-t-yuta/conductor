import CoreServices
import Foundation

public struct DesktopPetReloadDiff: Equatable, Sendable {
    public var roomConfigChanged: Bool
    public var characterConfigChanged: Bool
    public var preferencesChanged: Bool
    public var customSpritesChanged: Bool
    public var customBackgroundChanged: Bool
    public var commandFileArrived: Bool

    public init(
        roomConfigChanged: Bool = false,
        characterConfigChanged: Bool = false,
        preferencesChanged: Bool = false,
        customSpritesChanged: Bool = false,
        customBackgroundChanged: Bool = false,
        commandFileArrived: Bool = false
    ) {
        self.roomConfigChanged = roomConfigChanged
        self.characterConfigChanged = characterConfigChanged
        self.preferencesChanged = preferencesChanged
        self.customSpritesChanged = customSpritesChanged
        self.customBackgroundChanged = customBackgroundChanged
        self.commandFileArrived = commandFileArrived
    }

    public var hasAnyChange: Bool {
        roomConfigChanged
            || characterConfigChanged
            || preferencesChanged
            || customSpritesChanged
            || customBackgroundChanged
            || commandFileArrived
    }
}

public struct DesktopPetWorkspaceFingerprint: Equatable, Sendable {
    public let roomConfigHash: UInt64
    public let characterConfigHash: UInt64
    public let preferencesHash: UInt64
    public let customSpritesHash: UInt64
    public let customBackgroundHash: UInt64
    public let commandFileHash: UInt64

    public static func capture(
        workspace: DesktopPetWorkspace,
        trackedCustomBackgroundURL: URL? = nil
    ) -> DesktopPetWorkspaceFingerprint {
        let roomHash = hashFileContents(at: workspace.roomConfigURL)
        let charHash = hashFileContents(at: workspace.characterConfigURL)
        let prefsHash = hashFileContents(at: workspace.preferencesURL)
        let spritesHash = hashCustomSpritesDirectory(at: workspace.customSpritesDirectoryURL)
        let bgHash: UInt64 = {
            if let bgURL = trackedCustomBackgroundURL {
                return hashFileMetadataAndHead(at: bgURL)
            }
            // Also check `customBackgroundImagePath` inside `room_config.json` if readable
            if let data = try? Data(contentsOf: workspace.roomConfigURL),
               let cfg = try? JSONDecoder().decode(RoomConfig.self, from: data),
               let bgURL = workspace.resolveAssetURL(cfg.customBackgroundImagePath) {
                return hashFileMetadataAndHead(at: bgURL)
            }
            return 0
        }()
        let cmdHash = hashFileContents(at: workspace.commandFileURL)

        return DesktopPetWorkspaceFingerprint(
            roomConfigHash: roomHash,
            characterConfigHash: charHash,
            preferencesHash: prefsHash,
            customSpritesHash: spritesHash,
            customBackgroundHash: bgHash,
            commandFileHash: cmdHash
        )
    }

    public func diff(to newer: DesktopPetWorkspaceFingerprint) -> DesktopPetReloadDiff {
        DesktopPetReloadDiff(
            roomConfigChanged: roomConfigHash != newer.roomConfigHash,
            characterConfigChanged: characterConfigHash != newer.characterConfigHash,
            preferencesChanged: preferencesHash != newer.preferencesHash,
            customSpritesChanged: customSpritesHash != newer.customSpritesHash,
            customBackgroundChanged: customBackgroundHash != newer.customBackgroundHash,
            commandFileArrived: newer.commandFileHash != 0 && commandFileHash != newer.commandFileHash
        )
    }

    private static func fnv1a64(_ bytes: UnsafeRawBufferPointer, seed: UInt64 = 14_695_981_039_346_656_037) -> UInt64 {
        var hash = seed
        for byte in bytes {
            hash ^= UInt64(byte)
            hash &*= 1_099_511_628_211
        }
        return hash
    }

    private static func fnv1a64String(_ text: String, seed: UInt64 = 14_695_981_039_346_656_037) -> UInt64 {
        var hash = seed
        for byte in text.utf8 {
            hash ^= UInt64(byte)
            hash &*= 1_099_511_628_211
        }
        return hash
    }

    private static func hashFileContents(at url: URL) -> UInt64 {
        guard FileManager.default.fileExists(atPath: url.path),
              let data = try? Data(contentsOf: url) else {
            return 0
        }
        return data.withUnsafeBytes { buf in
            let h = fnv1a64(buf)
            return h == 0 ? 1 : h
        }
    }

    private static func hashFileMetadataAndHead(at url: URL) -> UInt64 {
        let fm = FileManager.default
        guard fm.fileExists(atPath: url.path),
              let attrs = try? fm.attributesOfItem(atPath: url.path) else {
            return 0
        }
        let size = (attrs[.size] as? NSNumber)?.uint64Value ?? 0
        let mtime = (attrs[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
        let inode = (attrs[.systemFileNumber] as? NSNumber)?.uint64Value ?? 0
        var seed = fnv1a64String("\(url.path)|\(size)|\(mtime)|\(inode)")
        if size > 0, size <= 2_097_152, let data = try? Data(contentsOf: url, options: [.mappedIfSafe]) {
            seed = data.withUnsafeBytes { fnv1a64($0, seed: seed) }
        }
        return seed == 0 ? 1 : seed
    }

    private static func hashCustomSpritesDirectory(at dirURL: URL) -> UInt64 {
        let fm = FileManager.default
        guard let entries = try? fm.contentsOfDirectory(atPath: dirURL.path) else {
            return 0
        }
        let pngs = entries
            .filter { !$0.hasPrefix(".") && $0.lowercased().hasSuffix(".png") }
            .sorted()
        guard !pngs.isEmpty else { return 0 }

        var hash: UInt64 = 14_695_981_039_346_656_037
        for name in pngs {
            hash = fnv1a64String(name, seed: hash)
            let fileURL = dirURL.appendingPathComponent(name, isDirectory: false)
            let fileDigest = hashFileMetadataAndHead(at: fileURL)
            var le = fileDigest.littleEndian
            withUnsafeBytes(of: &le) { buf in
                hash = fnv1a64(buf, seed: hash)
            }
        }
        return hash == 0 ? 1 : hash
    }
}

/// Real-time recursive watcher for `conductor-data/desktop-pet/` backed by macOS FSEvents
/// (resilient to atomic file replacements / inode swaps) plus a lightweight fallback check
/// for external background PNGs and headless test runners.
public final class DesktopPetDirectoryWatcher: @unchecked Sendable {
    public let workspace: DesktopPetWorkspace
    private let queue = DispatchQueue(label: "com.conductor.app.pet.DirectoryWatcher", qos: .utility)
    private let onDiffDetected: @Sendable (DesktopPetReloadDiff) -> Void

    private var eventStream: FSEventStreamRef?
    private var fallbackTimer: DispatchSourceTimer?
    private var pendingDebounceWorkItem: DispatchWorkItem?
    private var baselineFingerprint: DesktopPetWorkspaceFingerprint
    private var trackedCustomBackgroundURL: URL?
    private var isStarted: Bool = false

    public init(
        workspace: DesktopPetWorkspace,
        trackedCustomBackgroundURL: URL? = nil,
        onDiffDetected: @escaping @Sendable (DesktopPetReloadDiff) -> Void
    ) {
        self.workspace = workspace
        self.trackedCustomBackgroundURL = trackedCustomBackgroundURL
        self.onDiffDetected = onDiffDetected
        self.baselineFingerprint = DesktopPetWorkspaceFingerprint.capture(
            workspace: workspace,
            trackedCustomBackgroundURL: trackedCustomBackgroundURL
        )
    }

    deinit {
        stopSyncIfNeeded()
    }

    public func start() {
        queue.async { [weak self] in
            self?.startOnQueue()
        }
    }

    public func stop() {
        queue.sync {
            stopSyncIfNeeded()
        }
    }

    /// Updates the watcher's baseline after `ConductorPetApp` intentionally writes its own config or consumes `command.json`,
    /// preventing redundant self-trigger reload loops.
    public func syncBaselineAfterSelfWrite(trackedCustomBackgroundURL: URL? = nil) {
        queue.sync {
            if let trackedCustomBackgroundURL {
                self.trackedCustomBackgroundURL = trackedCustomBackgroundURL
            }
            self.baselineFingerprint = DesktopPetWorkspaceFingerprint.capture(
                workspace: self.workspace,
                trackedCustomBackgroundURL: self.trackedCustomBackgroundURL
            )
        }
    }

    public func updateTrackedCustomBackgroundURL(_ url: URL?) {
        queue.async { [weak self] in
            guard let self else { return }
            self.trackedCustomBackgroundURL = url
            self.baselineFingerprint = DesktopPetWorkspaceFingerprint.capture(
                workspace: self.workspace,
                trackedCustomBackgroundURL: url
            )
        }
    }

    /// Forces an immediate synchronous check (useful for deterministic unit tests and manual reload commands).
    @discardableResult
    public func checkNow() -> DesktopPetReloadDiff {
        var detected = DesktopPetReloadDiff()
        queue.sync {
            let latest = DesktopPetWorkspaceFingerprint.capture(
                workspace: workspace,
                trackedCustomBackgroundURL: trackedCustomBackgroundURL
            )
            let diff = baselineFingerprint.diff(to: latest)
            if diff.hasAnyChange {
                baselineFingerprint = latest
                detected = diff
            }
        }
        if detected.hasAnyChange {
            onDiffDetected(detected)
        }
        return detected
    }

    private func startOnQueue() {
        guard !isStarted else { return }
        isStarted = true

        try? FileManager.default.createDirectory(at: workspace.rootDirectoryURL, withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(at: workspace.customSpritesDirectoryURL, withIntermediateDirectories: true)

        baselineFingerprint = DesktopPetWorkspaceFingerprint.capture(
            workspace: workspace,
            trackedCustomBackgroundURL: trackedCustomBackgroundURL
        )

        let pathsToWatch = [workspace.rootDirectoryURL.path] as CFArray
        let unmanagedSelf = Unmanaged.passUnretained(self)
        var context = FSEventStreamContext(
            version: 0,
            info: unmanagedSelf.toOpaque(),
            retain: nil,
            release: nil,
            copyDescription: nil
        )

        let callback: FSEventStreamCallback = { _, clientCallBackInfo, numEvents, eventPathsPtr, _, _ in
            guard let info = clientCallBackInfo else { return }
            let watcher = Unmanaged<DesktopPetDirectoryWatcher>.fromOpaque(info).takeUnretainedValue()
            if numEvents > 0, let pathsArray = unsafeBitCast(eventPathsPtr, to: CFArray.self) as? [String] {
                let statusPath = watcher.workspace.statusFileURL.path
                let hasNonStatusEvent = pathsArray.contains { path in
                    path != statusPath && !path.hasSuffix("/status.json")
                }
                if !hasNonStatusEvent {
                    return
                }
            }
            watcher.scheduleDebouncedEvaluationOnQueue()
        }

        let flags = FSEventStreamCreateFlags(
            kFSEventStreamCreateFlagFileEvents
                | kFSEventStreamCreateFlagNoDefer
                | kFSEventStreamCreateFlagUseCFTypes
        )

        if let stream = FSEventStreamCreate(
            kCFAllocatorDefault,
            callback,
            &context,
            pathsToWatch,
            FSEventStreamEventId(kFSEventStreamEventIdSinceNow),
            0.04,
            flags
        ) {
            FSEventStreamSetDispatchQueue(stream, queue)
            FSEventStreamStart(stream)
            self.eventStream = stream
        }

        // Lightweight fallback poll (catches external customBackgroundImagePath edits outside `desktop-pet/` as well)
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 0.45, repeating: 0.45, leeway: .milliseconds(80))
        timer.setEventHandler { [weak self] in
            self?.evaluateFingerprintsOnQueue()
        }
        timer.resume()
        self.fallbackTimer = timer
    }

    private func scheduleDebouncedEvaluationOnQueue() {
        pendingDebounceWorkItem?.cancel()
        let item = DispatchWorkItem { [weak self] in
            self?.evaluateFingerprintsOnQueue()
        }
        pendingDebounceWorkItem = item
        queue.asyncAfter(deadline: .now() + 0.05, execute: item)
    }

    private func evaluateFingerprintsOnQueue() {
        let latest = DesktopPetWorkspaceFingerprint.capture(
            workspace: workspace,
            trackedCustomBackgroundURL: trackedCustomBackgroundURL
        )
        let diff = baselineFingerprint.diff(to: latest)
        guard diff.hasAnyChange else { return }
        baselineFingerprint = latest
        let handler = onDiffDetected
        handler(diff)
    }

    private func stopSyncIfNeeded() {
        pendingDebounceWorkItem?.cancel()
        pendingDebounceWorkItem = nil

        if let timer = fallbackTimer {
            timer.cancel()
            fallbackTimer = nil
        }

        if let stream = eventStream {
            FSEventStreamStop(stream)
            FSEventStreamInvalidate(stream)
            FSEventStreamRelease(stream)
            eventStream = nil
        }
        isStarted = false
    }
}
