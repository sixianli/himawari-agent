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

    public struct Fact: Decodable, Sendable, Equatable, Identifiable {
        public let label: Detail
        public let value: Detail?
        public let at: Date?
        public var id: String { label.zh }

        public init(label: Detail, value: Detail? = nil, at: Date? = nil) {
            self.label = label
            self.value = value
            self.at = at
        }
    }

    public struct Place: Decodable, Sendable, Equatable {
        public let screen: String
        public let id: String

        public init(screen: String, id: String) {
            self.screen = screen
            self.id = id
        }

        public var timerId: String? { screen == "timer" ? id : nil }
    }

    public struct Thing: Decodable, Sendable, Equatable {
        public let text: Detail
        public let before: Detail?
        public let facts: [Fact]
        public var live: Bool
        public let open: Place?

        public init(text: Detail, before: Detail? = nil, facts: [Fact] = [], live: Bool = true, open: Place? = nil) {
            self.text = text
            self.before = before
            self.facts = facts
            self.live = live
            self.open = open
        }
    }

    public struct Source: Decodable, Sendable, Equatable {
        public let label: Detail
        public let at: Date

        public init(label: Detail, at: Date) {
            self.label = label
            self.at = at
        }
    }

    public struct Reason: Decodable, Sendable, Equatable {
        public let text: String
        public let owner: Bool

        public init(text: String, owner: Bool) {
            self.text = text
            self.owner = owner
        }
    }

    public struct UndoAction: Decodable, Sendable, Equatable {
        public let label: Detail
        public let destructive: Bool
        public let done: Detail

        public init(label: Detail, destructive: Bool, done: Detail) {
            self.label = label
            self.destructive = destructive
            self.done = done
        }
    }

    public struct FileLink: Decodable, Sendable, Equatable {
        public enum Change: String, Decodable, Sendable {
            case created, modified, deleted
        }

        public let fileId: String
        public let change: Change

        public init(fileId: String, change: Change) {
            self.fileId = fileId
            self.change = change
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
    public let runId: String?
    public let about: String?
    public let file: FileLink?
    public let name: Detail?
    public var thing: Thing?
    public let source: Source?
    public let reason: Reason?
    public let grant: Detail?
    public let undoAction: UndoAction?
    public let cursor: String
    public var id: String { entryId }

    private enum CodingKeys: String, CodingKey {
        case entryId, threadId, threadTitle, tool, detail, title, preview, state, undo, basis, errorCode, createdAt, settledAt, holdUntil, undoneAt, runId, about, file, name, thing, source, reason, grant, undoAction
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
        runId = try values.decodeIfPresent(String.self, forKey: .runId)
        about = try values.decodeIfPresent(String.self, forKey: .about)
        file = try values.decodeIfPresent(FileLink.self, forKey: .file)
        name = try values.decodeIfPresent(Detail.self, forKey: .name)
        thing = try values.decodeIfPresent(Thing.self, forKey: .thing)
        source = try values.decodeIfPresent(Source.self, forKey: .source)
        reason = try values.decodeIfPresent(Reason.self, forKey: .reason)
        grant = try values.decodeIfPresent(Detail.self, forKey: .grant)
        undoAction = try values.decodeIfPresent(UndoAction.self, forKey: .undoAction)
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
        runId: String? = nil,
        about: String? = nil,
        file: FileLink? = nil,
        name: Detail? = nil,
        thing: Thing? = nil,
        source: Source? = nil,
        reason: Reason? = nil,
        grant: Detail? = nil,
        undoAction: UndoAction? = nil,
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
        self.runId = runId
        self.about = about
        self.file = file
        self.name = name
        self.thing = thing
        self.source = source
        self.reason = reason
        self.grant = grant
        self.undoAction = undoAction
        self.cursor = cursor ?? ISO8601DateFormatter().string(from: createdAt)
    }

    public var at: Date { settledAt ?? createdAt }
    public var shownTitle: String { title ?? detail.text(for: Locale.preferredLanguages) }
    public var canUndo: Bool { undo == .available || undo == .failed }
    public var canTry: Bool { undo == .attempt }
    public var canWithdraw: Bool { undo == .withdrawable }
    public func laterChange(in entries: [DoneAction]) -> DoneAction? {
        guard undo == .changed, let about else { return nil }
        return entries
            .filter { $0.about == about && $0.createdAt > createdAt && $0.state == .done && $0.undo != .undone }
            .max { $0.createdAt < $1.createdAt }
    }

    public var memoryChange: MemoryChange? { MemoryChange(rawValue: tool) }
    public var changedFileId: String? { file?.change == .modified ? file?.fileId : nil }

    public enum MemoryChange: String, Sendable, CaseIterable {
        case saved = "memory_create"
        case updated = "memory_update"
        case forgotten = "memory_delete"
    }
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

    public func followed(by older: DoneActionsSnapshot) -> DoneActionsSnapshot {
        let known = Set(entries.map(\.entryId))
        return DoneActionsSnapshot(
            entries: entries + older.entries.filter { !known.contains($0.entryId) },
            more: older.more,
            holdSeconds: holdSeconds,
            holdChoices: holdChoices,
            generatedAt: generatedAt
        )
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

public struct DoneActionBatch: Sendable, Equatable, Identifiable, Hashable {
    public let runId: String
    public let entries: [DoneAction]
    public var id: String { runId }
    public var first: DoneAction { entries[0] }

    public init(runId: String, entries: [DoneAction]) {
        self.runId = runId
        self.entries = entries
    }
    public var ask: String? { entries.lazy.compactMap { $0.reason?.owner == true ? $0.reason?.text : nil }.first }
    public var createdAt: Date { entries.map(\.createdAt).min() ?? first.createdAt }

    public func count(_ change: DoneAction.MemoryChange) -> Int {
        entries.filter { $0.memoryChange == change }.count
    }

    public func entries(_ change: DoneAction.MemoryChange) -> [DoneAction] {
        entries.filter { $0.memoryChange == change }
    }

    public var undoable: [DoneAction] { entries.filter(\.canUndo) }

    public static func == (left: DoneActionBatch, right: DoneActionBatch) -> Bool {
        left.runId == right.runId && left.entries == right.entries
    }

    public func hash(into hasher: inout Hasher) {
        hasher.combine(runId)
        hasher.combine(entries.map(\.entryId))
    }
}

public enum DoneActionRow: Sendable, Equatable, Identifiable {
    case single(DoneAction)
    case memories(DoneActionBatch)

    public var id: String {
        switch self {
        case let .single(entry): entry.entryId
        case let .memories(batch): "memories:\(batch.runId)"
        }
    }

    public var createdAt: Date {
        switch self {
        case let .single(entry): entry.createdAt
        case let .memories(batch): batch.createdAt
        }
    }

    public func holds(_ entryId: String) -> Bool {
        switch self {
        case let .single(entry): entry.entryId == entryId
        case let .memories(batch): batch.entries.contains { $0.entryId == entryId }
        }
    }
}

public struct DoneActionGroup: Sendable, Equatable, Identifiable {
    public let day: DoneActionDay
    public let entries: [DoneAction]
    public var id: DoneActionDay { day }

    public var rows: [DoneActionRow] {
        var rows: [DoneActionRow] = []
        var batches: [String: Int] = [:]
        for entry in entries {
            guard entry.memoryChange != nil, let runId = entry.runId else {
                rows.append(.single(entry))
                continue
            }
            if let at = batches[runId], case let .memories(batch) = rows[at] {
                rows[at] = .memories(DoneActionBatch(runId: runId, entries: batch.entries + [entry]))
            } else {
                batches[runId] = rows.count
                rows.append(.memories(DoneActionBatch(runId: runId, entries: [entry])))
            }
        }
        return rows
    }
}

public struct DoneRound: Sendable, Equatable, Identifiable {
    public let id: String
    public let entries: [DoneAction]
    public var at: Date { entries.map(\.createdAt).max() ?? .distantPast }
    public var canUndo: Bool { entries.contains { $0.undo == .available } }
}

public enum DoneActionList {
    public static func rounds(_ entries: [DoneAction], on day: Date, calendar: Calendar) -> [DoneRound] {
        let done = entries.filter {
            $0.state == .done && $0.undo != .undone && $0.memoryChange == nil && calendar.isDate($0.createdAt, inSameDayAs: day)
        }
        return Dictionary(grouping: done) { $0.runId ?? $0.entryId }
            .map { DoneRound(id: $0, entries: $1.sorted { $0.createdAt > $1.createdAt }) }
            .sorted { ($0.at, $0.id) > ($1.at, $1.id) }
    }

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
}

public protocol HeldActionsSource: Sendable {
    func held(threadId: String) async throws -> [DoneAction]
    func withdraw(_ entryIds: [String]) async throws
}
