import Foundation

public struct DoneAction: Decodable, Sendable, Equatable, Identifiable {
    public enum State: String, Decodable, Sendable {
        case waiting, running, done, withdrawn
        case notDone = "not_done"
        case unknown
    }

    public enum Undo: String, Decodable, Sendable {
        case withdrawable, available, none, undoing, undone, changed, gone, failed
        case attempt = "try"
    }

    public enum Basis: String, Decodable, Sendable {
        case approved, rule, allowance, option, policy
    }

    public struct Detail: Decodable, Sendable, Equatable {
        public let zh: String
        public let en: String
        public let ja: String

        public init(zh: String, en: String, ja: String) {
            self.zh = zh
            self.en = en
            self.ja = ja
        }

        public func text(for languages: [String]) -> String {
            switch languages.first?.prefix(2) {
            case "ja": ja
            case "en": en
            default: zh
            }
        }
    }

    public let entryId: String
    public let threadId: String
    public let threadTitle: String?
    public let tool: String
    public let detail: Detail
    public let title: String?
    public let preview: String?
    public var state: State
    public var undo: Undo
    public let basis: Basis?
    public let errorCode: String?
    public let createdAt: Date
    public let settledAt: Date?
    public let holdUntil: Date?
    public let undoneAt: Date?
    public let cursor: String
    public var id: String { entryId }

    private enum CodingKeys: String, CodingKey {
        case entryId, threadId, threadTitle, tool, detail, title, preview, state, undo, basis, errorCode, createdAt, settledAt, holdUntil, undoneAt
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        entryId = try values.decode(String.self, forKey: .entryId)
        threadId = try values.decode(String.self, forKey: .threadId)
        threadTitle = try values.decodeIfPresent(String.self, forKey: .threadTitle)
        tool = try values.decode(String.self, forKey: .tool)
        detail = try values.decode(Detail.self, forKey: .detail)
        title = try values.decodeIfPresent(String.self, forKey: .title)
        preview = try values.decodeIfPresent(String.self, forKey: .preview)
        state = try values.decode(State.self, forKey: .state)
        undo = try values.decode(Undo.self, forKey: .undo)
        basis = try values.decodeIfPresent(Basis.self, forKey: .basis)
        errorCode = try values.decodeIfPresent(String.self, forKey: .errorCode)
        cursor = try values.decode(String.self, forKey: .createdAt)
        createdAt = try values.decode(Date.self, forKey: .createdAt)
        settledAt = try values.decodeIfPresent(Date.self, forKey: .settledAt)
        holdUntil = try values.decodeIfPresent(Date.self, forKey: .holdUntil)
        undoneAt = try values.decodeIfPresent(Date.self, forKey: .undoneAt)
    }

    public init(
        entryId: String,
        threadId: String,
        threadTitle: String? = nil,
        tool: String,
        detail: Detail,
        title: String? = nil,
        preview: String? = nil,
        state: State,
        undo: Undo,
        basis: Basis? = nil,
        errorCode: String? = nil,
        createdAt: Date,
        settledAt: Date? = nil,
        holdUntil: Date? = nil,
        undoneAt: Date? = nil,
        cursor: String? = nil
    ) {
        self.entryId = entryId
        self.threadId = threadId
        self.threadTitle = threadTitle
        self.tool = tool
        self.detail = detail
        self.title = title
        self.preview = preview
        self.state = state
        self.undo = undo
        self.basis = basis
        self.errorCode = errorCode
        self.createdAt = createdAt
        self.settledAt = settledAt
        self.holdUntil = holdUntil
        self.undoneAt = undoneAt
        self.cursor = cursor ?? ISO8601DateFormatter().string(from: createdAt)
    }

    public var at: Date { settledAt ?? createdAt }
    public var shownTitle: String { title ?? detail.text(for: Locale.preferredLanguages) }
    public var canUndo: Bool { undo == .available }
    public var canTry: Bool { undo == .attempt }
    public var canWithdraw: Bool { undo == .withdrawable }
    public var counts: Bool { canUndo || canTry || canWithdraw }
}

public struct DoneActionsSnapshot: Decodable, Sendable, Equatable {
    public let entries: [DoneAction]
    public let more: Bool
    public let holdSeconds: Int
    public let holdChoices: [Int]
    public let generatedAt: Date

    public init(entries: [DoneAction], more: Bool = false, holdSeconds: Int, holdChoices: [Int], generatedAt: Date) {
        self.entries = entries
        self.more = more
        self.holdSeconds = holdSeconds
        self.holdChoices = holdChoices
        self.generatedAt = generatedAt
    }

    public static func decode(_ data: Data) throws -> DoneActionsSnapshot {
        struct Envelope: Decodable { let payload: DoneActionsSnapshot }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom(DeviceAPI.timestamp)
        return try decoder.decode(Envelope.self, from: data).payload
    }
}

public enum DoneActionDay: Hashable, Sendable {
    case today
    case yesterday
    case day(month: Int, day: Int)

    public init(_ date: Date, now: Date, calendar: Calendar = .current) {
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: now)).day ?? 0
        switch days {
        case 0: self = .today
        case 1: self = .yesterday
        default:
            let parts = calendar.dateComponents([.month, .day], from: date)
            self = .day(month: parts.month ?? 1, day: parts.day ?? 1)
        }
    }
}

public struct DoneActionGroup: Sendable, Equatable, Identifiable {
    public let day: DoneActionDay
    public let entries: [DoneAction]
    public var id: DoneActionDay { day }
}

public enum DoneActionList {
    public static func groups(_ entries: [DoneAction], now: Date, calendar: Calendar = .current) -> [DoneActionGroup] {
        var groups: [DoneActionGroup] = []
        for entry in entries.sorted(by: { $0.createdAt > $1.createdAt }) {
            let day = DoneActionDay(entry.createdAt, now: now, calendar: calendar)
            if let last = groups.last, last.day == day {
                groups[groups.count - 1] = DoneActionGroup(day: day, entries: last.entries + [entry])
            } else {
                groups.append(DoneActionGroup(day: day, entries: [entry]))
            }
        }
        return groups
    }

    public static func undoableCount(_ entries: [DoneAction]) -> Int {
        entries.filter(\.counts).count
    }
}

public protocol HeldActionsSource: Sendable {
    func held(threadId: String) async throws -> [DoneAction]
    func withdraw(_ entryIds: [String]) async throws
}
