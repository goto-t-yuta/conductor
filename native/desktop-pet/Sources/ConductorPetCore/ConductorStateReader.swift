import Foundation

public final class ConductorStateReader: @unchecked Sendable {
    public let dataDirectoryURL: URL

    private let lock = NSLock()
    private var lastModifiedDate: Date?
    private var lastFileSize: UInt64?
    private var cachedSnapshot: ConductorSnapshot?

    public static var defaultDataDirectoryURL: URL {
        if let override = ProcessInfo.processInfo.environment["CONDUCTOR_DATA_DIR"], !override.isEmpty {
            return URL(fileURLWithPath: override, isDirectory: true)
        }
        return FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/Conductor/conductor-data", isDirectory: true)
    }

    public init(dataDirectoryURL: URL = ConductorStateReader.defaultDataDirectoryURL) {
        self.dataDirectoryURL = dataDirectoryURL
    }

    public var stateFileURL: URL {
        dataDirectoryURL.appendingPathComponent("state.json", isDirectory: false)
    }

    public var backupStateFileURL: URL {
        dataDirectoryURL.appendingPathComponent("state.json.bak", isDirectory: false)
    }

    /// Reads Conductor's `state.json` in strictly read-only mode.
    /// Returns the cached snapshot without re-parsing if file mtime and size have not changed.
    public func readSnapshot(forceReload: Bool = false, now: Date = Date()) -> ConductorSnapshot {
        let primaryPath = stateFileURL.path
        let fm = FileManager.default

        let attrs = try? fm.attributesOfItem(atPath: primaryPath)
        let modDate = attrs?[.modificationDate] as? Date
        let fileSize = (attrs?[.size] as? NSNumber)?.uint64Value

        lock.lock()
        if !forceReload,
           let cached = cachedSnapshot,
           let modDate,
           let fileSize,
           modDate == lastModifiedDate,
           fileSize == lastFileSize {
            lock.unlock()
            return cached
        }
        lock.unlock()

        let candidateURLs = [stateFileURL, backupStateFileURL]
        var lastError: Error?

        for url in candidateURLs where fm.fileExists(atPath: url.path) {
            do {
                let data = try Data(contentsOf: url, options: [.mappedIfSafe])
                let snapshot = try Self.parse(jsonData: data, fetchedAt: now)
                lock.lock()
                self.lastModifiedDate = modDate
                self.lastFileSize = fileSize
                self.cachedSnapshot = snapshot
                lock.unlock()
                return snapshot
            } catch {
                lastError = error
            }
        }

        let message: String
        if let lastError {
            message = "Conductor state 読込失敗: \(lastError.localizedDescription)"
        } else {
            message = "Conductor データが見つかりません (\(primaryPath))"
        }
        return ConductorSnapshot.empty(fetchedAt: now, error: message)
    }

    public static func parse(jsonData: Data, fetchedAt: Date = Date()) throws -> ConductorSnapshot {
        let decoder = JSONDecoder()
        let wire = try decoder.decode(WireState.self, from: jsonData)
        let dateParser = ISO8601FlexibleParser()

        var running: [ConductorTaskSummary] = []
        var needsInput: [ConductorTaskSummary] = []
        var needsReview: [ConductorTaskSummary] = []
        var failed: [ConductorTaskSummary] = []
        var queued: [ConductorTaskSummary] = []

        for rawTask in wire.tasks ?? [] {
            let status = ConductorTaskStatus(rawValue: rawTask.status ?? "unknown")
            // Skip completed tasks early before allocating summary fields
            if status == .done {
                continue
            }
            let summary = ConductorTaskSummary(
                id: rawTask.id ?? UUID().uuidString,
                taskNumber: rawTask.taskNumber,
                title: (rawTask.title?.isEmpty == false) ? rawTask.title! : "無題のタスク",
                projectName: rawTask.projectName,
                status: status,
                currentStep: rawTask.currentStep,
                updatedAt: rawTask.updatedAt,
                updatedDate: dateParser.parse(rawTask.updatedAt),
                pendingActionSummary: rawTask.pendingUserAction?.summary
            )
            switch status {
            case .running:
                running.append(summary)
            case .needsInput:
                needsInput.append(summary)
            case .needsReview:
                needsReview.append(summary)
            case .failed:
                failed.append(summary)
            case .queued:
                queued.append(summary)
            case .done, .other:
                break
            }
        }

        let taskSorter: (ConductorTaskSummary, ConductorTaskSummary) -> Bool = { lhs, rhs in
            switch (lhs.updatedDate, rhs.updatedDate) {
            case let (l?, r?) where l != r:
                return l > r
            default:
                return (lhs.taskNumber ?? 0) > (rhs.taskNumber ?? 0)
            }
        }

        running.sort(by: taskSorter)
        needsInput.sort(by: taskSorter)
        needsReview.sort(by: taskSorter)
        failed.sort(by: taskSorter)
        queued.sort(by: taskSorter)

        var openInbox: [ConductorInboxItemSummary] = []
        for rawItem in wire.inboxItems ?? [] {
            let status = ConductorInboxStatus(rawValue: rawItem.status)
            guard status == .open else { continue }
            let item = ConductorInboxItemSummary(
                id: rawItem.id ?? rawItem.sourceKey ?? UUID().uuidString,
                source: (rawItem.source?.isEmpty == false) ? rawItem.source! : "Inbox",
                title: (rawItem.title?.isEmpty == false) ? rawItem.title! : "無題のアイテム",
                priority: ConductorInboxPriority(rawValue: rawItem.priority),
                status: status,
                sender: rawItem.sender,
                channel: rawItem.channel,
                dueAt: rawItem.dueAt,
                dueDate: dateParser.parse(rawItem.dueAt),
                sourceUrl: rawItem.sourceUrl,
                updatedAt: rawItem.updatedAt,
                updatedDate: dateParser.parse(rawItem.updatedAt)
            )
            openInbox.append(item)
        }

        openInbox.sort { lhs, rhs in
            if lhs.priority.sortRank != rhs.priority.sortRank {
                return lhs.priority.sortRank < rhs.priority.sortRank
            }
            switch (lhs.dueDate, rhs.dueDate) {
            case let (l?, r?) where l != r:
                return l < r
            case (_?, nil):
                return true
            case (nil, _?):
                return false
            default:
                break
            }
            switch (lhs.updatedDate, rhs.updatedDate) {
            case let (l?, r?) where l != r:
                return l > r
            default:
                return lhs.title < rhs.title
            }
        }

        let enabledJobs = (wire.scheduledJobs ?? []).filter { $0.enabled == true }.count

        return ConductorSnapshot(
            fetchedAt: fetchedAt,
            stateRevision: wire.stateRevision,
            stateUpdatedAt: wire.stateUpdatedAt,
            runningTasks: running,
            needsInputTasks: needsInput,
            needsReviewTasks: needsReview,
            failedTasks: failed,
            queuedTasks: queued,
            openInboxItems: openInbox,
            enabledScheduledJobCount: enabledJobs,
            isDataAvailable: true,
            loadErrorMessage: nil
        )
    }
}

// MARK: - Lean Wire DTOs (ignores heavy transcripts/activities)

private struct WireState: Decodable {
    let tasks: [WireTask]?
    let inboxItems: [WireInboxItem]?
    let scheduledJobs: [WireScheduledJob]?
    let stateRevision: Int?
    let stateUpdatedAt: String?
}

private struct WireTask: Decodable {
    let id: String?
    let taskNumber: Int?
    let title: String?
    let projectName: String?
    let status: String?
    let currentStep: String?
    let updatedAt: String?
    let pendingUserAction: WirePendingUserAction?
}

private struct WirePendingUserAction: Decodable {
    let summary: String?
    let kind: String?
}

private struct WireInboxItem: Decodable {
    let id: String?
    let sourceKey: String?
    let source: String?
    let title: String?
    let priority: String?
    let status: String?
    let sender: String?
    let channel: String?
    let dueAt: String?
    let sourceUrl: String?
    let updatedAt: String?
}

private struct WireScheduledJob: Decodable {
    let enabled: Bool?
}

private final class ISO8601FlexibleParser {
    private let fractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    private let standard: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()

    private let dateOnly: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(secondsFromGMT: 0)
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    func parse(_ raw: String?) -> Date? {
        guard let raw, !raw.isEmpty else { return nil }
        if let d = fractional.date(from: raw) {
            return d
        }
        if let d = standard.date(from: raw) {
            return d
        }
        return dateOnly.date(from: raw)
    }
}
