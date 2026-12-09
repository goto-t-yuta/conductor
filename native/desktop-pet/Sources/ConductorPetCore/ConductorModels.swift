import Foundation

public enum ConductorTaskStatus: Equatable, Hashable, Sendable {
    case running
    case needsInput
    case needsReview
    case failed
    case queued
    case done
    case other(String)

    public init(rawValue: String) {
        switch rawValue {
        case "running":
            self = .running
        case "needs_input":
            self = .needsInput
        case "needs_review":
            self = .needsReview
        case "failed":
            self = .failed
        case "queued":
            self = .queued
        case "done":
            self = .done
        default:
            self = .other(rawValue)
        }
    }

    public var rawValue: String {
        switch self {
        case .running: return "running"
        case .needsInput: return "needs_input"
        case .needsReview: return "needs_review"
        case .failed: return "failed"
        case .queued: return "queued"
        case .done: return "done"
        case .other(let value): return value
        }
    }

    public var labelJA: String {
        switch self {
        case .running: return "実行中"
        case .needsInput: return "入力待ち"
        case .needsReview: return "確認待ち"
        case .failed: return "失敗"
        case .queued: return "待機中"
        case .done: return "完了"
        case .other(let value): return value
        }
    }
}

public struct ConductorTaskSummary: Identifiable, Equatable, Sendable {
    public let id: String
    public let taskNumber: Int?
    public let title: String
    public let projectName: String?
    public let status: ConductorTaskStatus
    public let currentStep: String?
    public let updatedAt: String?
    public let updatedDate: Date?
    public let pendingActionSummary: String?

    public init(
        id: String,
        taskNumber: Int?,
        title: String,
        projectName: String?,
        status: ConductorTaskStatus,
        currentStep: String? = nil,
        updatedAt: String? = nil,
        updatedDate: Date? = nil,
        pendingActionSummary: String? = nil
    ) {
        self.id = id
        self.taskNumber = taskNumber
        self.title = title
        self.projectName = projectName
        self.status = status
        self.currentStep = currentStep
        self.updatedAt = updatedAt
        self.updatedDate = updatedDate
        self.pendingActionSummary = pendingActionSummary
    }

    public var displayTag: String {
        if let taskNumber {
            return "#\(taskNumber)"
        }
        return String(id.prefix(6))
    }

    public func shortTitle(maxLength: Int = 22) -> String {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count > maxLength else { return trimmed }
        return String(trimmed.prefix(maxLength - 1)) + "…"
    }
}

public enum ConductorInboxPriority: Equatable, Hashable, Sendable {
    case high
    case medium
    case low
    case other(String)

    public init(rawValue: String?) {
        switch (rawValue ?? "medium").lowercased() {
        case "high":
            self = .high
        case "medium":
            self = .medium
        case "low":
            self = .low
        case let other:
            self = .other(other)
        }
    }

    public var sortRank: Int {
        switch self {
        case .high: return 0
        case .medium: return 1
        case .low: return 2
        case .other: return 3
        }
    }

    public var labelJA: String {
        switch self {
        case .high: return "高"
        case .medium: return "中"
        case .low: return "低"
        case .other(let v): return v
        }
    }
}

public enum ConductorInboxStatus: Equatable, Hashable, Sendable {
    case open
    case done
    case dismissed
    case converted
    case other(String)

    public init(rawValue: String?) {
        switch (rawValue ?? "open").lowercased() {
        case "open":
            self = .open
        case "done":
            self = .done
        case "dismissed":
            self = .dismissed
        case "converted":
            self = .converted
        case let other:
            self = .other(other)
        }
    }
}

public struct ConductorInboxItemSummary: Identifiable, Equatable, Sendable {
    public let id: String
    public let source: String
    public let title: String
    public let priority: ConductorInboxPriority
    public let status: ConductorInboxStatus
    public let sender: String?
    public let channel: String?
    public let dueAt: String?
    public let dueDate: Date?
    public let sourceUrl: String?
    public let updatedAt: String?
    public let updatedDate: Date?

    public init(
        id: String,
        source: String,
        title: String,
        priority: ConductorInboxPriority,
        status: ConductorInboxStatus,
        sender: String? = nil,
        channel: String? = nil,
        dueAt: String? = nil,
        dueDate: Date? = nil,
        sourceUrl: String? = nil,
        updatedAt: String? = nil,
        updatedDate: Date? = nil
    ) {
        self.id = id
        self.source = source
        self.title = title
        self.priority = priority
        self.status = status
        self.sender = sender
        self.channel = channel
        self.dueAt = dueAt
        self.dueDate = dueDate
        self.sourceUrl = sourceUrl
        self.updatedAt = updatedAt
        self.updatedDate = updatedDate
    }

    public func shortTitle(maxLength: Int = 24) -> String {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count > maxLength else { return trimmed }
        return String(trimmed.prefix(maxLength - 1)) + "…"
    }
}

public struct ConductorSnapshot: Equatable, Sendable {
    public let fetchedAt: Date
    public let stateRevision: Int?
    public let stateUpdatedAt: String?
    public let runningTasks: [ConductorTaskSummary]
    public let needsInputTasks: [ConductorTaskSummary]
    public let needsReviewTasks: [ConductorTaskSummary]
    public let failedTasks: [ConductorTaskSummary]
    public let queuedTasks: [ConductorTaskSummary]
    public let openInboxItems: [ConductorInboxItemSummary]
    public let enabledScheduledJobCount: Int
    public let isDataAvailable: Bool
    public let loadErrorMessage: String?

    public init(
        fetchedAt: Date = Date(),
        stateRevision: Int? = nil,
        stateUpdatedAt: String? = nil,
        runningTasks: [ConductorTaskSummary] = [],
        needsInputTasks: [ConductorTaskSummary] = [],
        needsReviewTasks: [ConductorTaskSummary] = [],
        failedTasks: [ConductorTaskSummary] = [],
        queuedTasks: [ConductorTaskSummary] = [],
        openInboxItems: [ConductorInboxItemSummary] = [],
        enabledScheduledJobCount: Int = 0,
        isDataAvailable: Bool = true,
        loadErrorMessage: String? = nil
    ) {
        self.fetchedAt = fetchedAt
        self.stateRevision = stateRevision
        self.stateUpdatedAt = stateUpdatedAt
        self.runningTasks = runningTasks
        self.needsInputTasks = needsInputTasks
        self.needsReviewTasks = needsReviewTasks
        self.failedTasks = failedTasks
        self.queuedTasks = queuedTasks
        self.openInboxItems = openInboxItems
        self.enabledScheduledJobCount = enabledScheduledJobCount
        self.isDataAvailable = isDataAvailable
        self.loadErrorMessage = loadErrorMessage
    }

    public static func empty(fetchedAt: Date = Date(), error: String? = nil) -> ConductorSnapshot {
        ConductorSnapshot(
            fetchedAt: fetchedAt,
            isDataAvailable: error == nil,
            loadErrorMessage: error
        )
    }

    public var attentionTasks: [ConductorTaskSummary] {
        needsInputTasks + failedTasks + needsReviewTasks
    }

    public var attentionTaskCount: Int {
        needsInputTasks.count + failedTasks.count + needsReviewTasks.count
    }

    public var totalNotificationCount: Int {
        attentionTaskCount + openInboxItems.count
    }

    public var highPriorityInboxCount: Int {
        openInboxItems.filter { $0.priority == .high }.count
    }

    public var isAllQuiet: Bool {
        runningTasks.isEmpty && attentionTaskCount == 0 && openInboxItems.isEmpty
    }
}
